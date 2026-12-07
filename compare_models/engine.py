from __future__ import annotations

import asyncio
import json
import re
import time
from typing import Awaitable, Callable

import httpx

from compare_models.ranker.score import blend_hybrid, rank_with_ml
from compare_models.suite import CASES, CONTRACT, case_prompt

ENDPOINT = "https://inference.do-ai.run/v1"
SETTINGS = {"max_tokens": 512, "stream": True}
RELIABILITY = {"maxAttempts": 3, "baseBackoffMs": 180, "maxBackoffMs": 1200}

PROFILES = [
    {"id": "mistral-3-14B", "name": "Ministral 3 14B", "provider": "Mistral", "input": 0.20, "output": 0.20},
    {"id": "minimax-m2.5", "name": "MiniMax M2.5", "provider": "MiniMax", "input": 0.30, "output": 1.20},
    {"id": "kimi-k2.6", "name": "Kimi K2.6", "provider": "Moonshot", "input": 0.95, "output": 4},
]
for _p in PROFILES:
    _p.update(text=True, context=16000)

DOCS_MODELS_URL = "https://docs.digitalocean.com/products/inference/details/models/index.html.md"
DOCS_PRICING_URL = "https://docs.digitalocean.com/products/inference/details/pricing/index.html.md"
PROVIDER_ALIAS = {
    "alibaba": "Alibaba",
    "anthropic": "Anthropic",
    "deepseek": "DeepSeek",
    "meta": "Meta",
    "moonshot": "Moonshot AI",
    "nvidia": "NVIDIA",
    "openai": "OpenAI",
    "reflection": "Reflection AI",
    "typesafe": "TypeSafe AI",
    "mistral": "Mistral AI",
    "z.ai": "Z.ai",
    "google": "Google",
    "minimax": "MiniMax",
}


def normalize_label(s: str) -> str:
    return (
        re.sub(r"\s+", " ", s.lower().replace("`", "").replace("'", "").replace('"', "").replace("(", "").replace(")", ""))
        .replace("public preview", "")
        .strip()
    )


def numeric(text) -> int | float | None:
    n = str(text).replace(",", "").strip()
    if n in ("Not published", "Not Applicable", "") or not n:
        return None
    value = float(n)
    return value if __import__("math").isfinite(value) else None


def split_row(line: str) -> list[str]:
    return [c.strip() for c in line.strip()[1:-1].split("|")]


def extract_price_cell(text: str):
    m = re.search(r"Input \$([0-9.]+).*?Output \$([0-9.]+)", text, re.I)
    return {"input": float(m.group(1)), "output": float(m.group(2))} if m else None


def parse_pricing(md: str) -> dict:
    rates = {}
    for line in md.split("\n"):
        if not line.startswith("|") or "---" in line:
            continue
        cells = split_row(line)
        if len(cells) < 2 or cells[0] == "Model":
            continue
        price = extract_price_cell(cells[1])
        if price:
            rates[normalize_label(cells[0])] = price
    return rates


def infer_text(name, model_id, notes) -> bool:
    hint = f"{name} {model_id} {notes}".lower()
    if re.search(
        r"image|audio|video|tts|speech|diarization|diffusion|system one|not openai-compatible", hint
    ):
        return False
    return True


def parse_catalog(md: str, pricing: dict) -> list[dict]:
    out = []
    section = ""
    for line in md.split("\n"):
        if line.startswith("## "):
            section = line[3:].strip()
        if not line.startswith("|") or "---" in line:
            continue
        cells = split_row(line)
        if len(cells) < 5 or "Model ID" in cells:
            continue
        notes = ""
        if section == "DigitalOcean-Hosted Models":
            provider, name, id_cell, _, context, _, serverless, _, _, notes = (
                cells + [""] * (10 - len(cells))
            )[:10]
        elif section.endswith("Models"):
            provider = section.replace(" Models", "")
            name, id_cell, context, _, serverless, notes = (cells + [""] * 6)[:6]
        else:
            continue
        if "`" not in id_cell or "✔" not in serverless:
            continue
        m = re.search(r"`([^`]+)`", id_cell)
        if not m:
            continue
        model_id = m.group(1)
        clean_name = name.replace("`", "").strip()
        label = normalize_label(clean_name)
        rate = pricing.get(label)
        pfx = model_id.split("-")[0].lower()
        out.append(
            {
                "id": model_id,
                "name": clean_name,
                "provider": PROVIDER_ALIAS.get(pfx) or PROVIDER_ALIAS.get(provider.lower()) or provider,
                "text": infer_text(clean_name, model_id, notes),
                "context": numeric(context),
                "input": rate["input"] if rate else None,
                "output": rate["output"] if rate else None,
            }
        )
    dedup = {}
    for model in out:
        prev = dedup.get(model["id"])
        if prev:
            dedup[model["id"]] = {
                **prev,
                **model,
                "text": prev["text"] and model["text"],
                "context": prev.get("context") if prev.get("context") is not None else model.get("context"),
                "input": prev.get("input") if prev.get("input") is not None else model.get("input"),
                "output": prev.get("output") if prev.get("output") is not None else model.get("output"),
            }
        else:
            dedup[model["id"]] = model
    return list(dedup.values())


async def load_catalog_snapshot(
    *, fetcher: Callable | None = None, models_url=DOCS_MODELS_URL, pricing_url=DOCS_PRICING_URL
) -> dict:
    from datetime import datetime, timezone

    refreshed_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    fetch = fetcher or httpx.AsyncClient(timeout=6.0).get
    try:
        if asyncio.iscoroutinefunction(fetch):
            models_res, pricing_res = await asyncio.gather(fetch(models_url), fetch(pricing_url))
        else:
            async with httpx.AsyncClient(timeout=6.0) as client:
                models_res, pricing_res = await asyncio.gather(
                    client.get(models_url), client.get(pricing_url)
                )
        if models_res.status_code != 200 or pricing_res.status_code != 200:
            raise OSError("catalog docs unavailable")
        parsed = parse_catalog(models_res.text, parse_pricing(pricing_res.text))
        meta = {
            "source": "docs",
            "modelsURL": models_url,
            "pricingURL": pricing_url,
            "modelCount": len(parsed),
            "refreshedAt": refreshed_at,
            "fallback": False,
        }
        if parsed:
            return {"profiles": parsed, "metadata": meta}
        return {
            "profiles": [dict(p) for p in PROFILES],
            "metadata": {**meta, "source": "static-fallback", "modelCount": len(PROFILES), "fallback": True},
        }
    except Exception:
        return {
            "profiles": [dict(p) for p in PROFILES],
            "metadata": {
                "source": "static-fallback",
                "modelsURL": models_url,
                "pricingURL": pricing_url,
                "modelCount": len(PROFILES),
                "refreshedAt": refreshed_at,
                "fallback": True,
            },
        }


PRESETS = [
    {
        "name": "Workato · Enterprise automation",
        "task": "workflow",
        "prompt": (
            "Create a workflow that pages the on-call engineer only when a support ticket is both "
            "urgent and about a production outage. Use fields urgent and production_outage and action page. "
            + CONTRACT
        ),
    },
    {
        "name": "Scribe · Workflow documentation",
        "task": "guide",
        "prompt": (
            "Turn this activity log into a guide for a new teammate: open Settings, select Members, "
            "invite Priya as Viewer. The invitation expires, so resend it. Separate the normal flow "
            "from the recovery step."
        ),
    },
    {
        "name": "Traversal · Incident investigation",
        "task": "incident",
        "prompt": (
            "Summarize impact, cite evidence for a leading hypothesis, and suggest the next check. "
            "09:00 deployment begins. 09:02 upstream timeouts rise. 09:03 checkout errors increase. "
            "No per-version breakdown is available."
        ),
    },
]

FIXTURE_CATALOG = [
    {"id": "deepseek-v4.1-flash", "name": "DeepSeek V4.1 Flash", "provider": "DeepSeek", "text": True, "context": 1048576, "access": True},
    {"id": "gemini-2.5-pro", "name": "Gemini 2.5 Pro", "provider": "Google", "text": True, "context": 1048576, "access": True},
    {"id": "anthropic-claude-opus-5.5", "name": "Claude Opus 5.5", "provider": "Anthropic", "text": True, "context": 1000000, "access": True},
    {"id": "anthropic-claude-sonnet-5.5", "name": "Claude Sonnet 5.5", "provider": "Anthropic", "text": True, "context": 1000000, "access": True},
    {"id": "openai-gpt-6.2-sol", "name": "GPT-6.2 Sol", "provider": "OpenAI", "text": True, "context": 1050000, "access": True},
]


def grade(text: str, c: dict) -> bool:
    try:
        x = json.loads(text)
        if (
            len(x) != 3
            or x.get("op") not in ("all", "any")
            or x.get("action") != c["action"]
            or not isinstance(x.get("fields"), list)
            or len(x["fields"]) != 2
            or not all(f in x["fields"] for f in c["fields"])
        ):
            return False
        for bits in ([False, False], [True, False], [False, True], [True, True]):
            x_val = all(bits) if x["op"] == "all" else any(bits)
            c_val = all(bits) if c["op"] == "all" else any(bits)
            if x_val != c_val:
                return False
        return True
    except Exception:
        return False


def task_of(p: str) -> str:
    if re.search(r"workflow", p, re.I) and re.search(r"JSON", p):
        return "workflow"
    if re.search(r"guide|step.by.step", p, re.I):
        return "guide"
    if re.search(r"incident|hypothesis|timeout", p, re.I):
        return "incident"
    return "general"


def eligibility(model: dict, count: int) -> tuple[str, str]:
    if model.get("access") is False:
        return "fail", "Key lacks access"
    if not model.get("access"):
        return "unknown", "Project access unverified"
    if model.get("text") is False:
        return "fail", "Text chat unsupported"
    if model.get("text") is not True or not model.get("context"):
        return "unknown", "Chat profile unverified"
    if count > 15000 or count + SETTINGS["max_tokens"] > model["context"]:
        return "fail", "Input or context budget exceeded"
    return "pass", "Access, text chat and context verified"


def _dominant_weight(weights) -> str:
    labels = ["quality", "cost", "speed"]
    mx = max(weights)
    if mx <= 0:
        return "none"
    leaders = [labels[i] for i in range(3) if weights[i] == mx and weights[i] > 0]
    return leaders[0] if len(leaders) == 1 else "balanced"


def _explanation_for(*, model, rows, passes, quality, elapsed, cost, values, weights, covered, ml=None):
    missing = [
        s
        for s, w, v in zip(["quality", "cost", "speed"], weights, [quality, cost, elapsed])
        if w and v is None
    ]
    measured = len(rows) > 0
    dominant = _dominant_weight(weights)
    rank_reason = (
        f"{passes}/{len(rows)} workflow checks passed; "
        + (
            "multiple priorities" if dominant == "balanced" else f"ranking influenced mostly by {dominant}"
        )
        + "."
        if measured
        else "Task quality evidence is unmeasured; ranking uses compatible available signals."
    )
    expl = {
        "constraint_pass": {
            "ok": model.get("status") == "pass",
            "reason": model.get("reason"),
            "tokens": model.get("tokens"),
            "context": model.get("context"),
        },
        "evidence_coverage": (
            {"measured": True, "suite": "workflow-v1", "passed": passes, "total": len(rows)}
            if measured
            else {"measured": False, "reason": "Task-specific quality evidence unavailable"}
        ),
        "signal_breakdown": {
            "quality": {"value": quality, "normalized": values[0], "weight": weights[0], "missing": quality is None},
            "cost": {"estimated_usd": cost, "normalized": values[1], "weight": weights[1], "missing": cost is None},
            "speed": {"latency_ms": elapsed, "normalized": values[2], "weight": weights[2], "missing": elapsed is None},
            "covered": covered,
        },
        "weight_impact": {
            "dominant": dominant,
            "active": [
                s for s, w in zip(["quality", "cost", "speed"], weights) if w > 0
            ],
        },
        "missing_signals": missing,
        "rank_reason": rank_reason,
    }
    if ml:
        expl.update(
            {
                "ranking_method": ml.get("ranking_method"),
                "ml_score": ml.get("ml_score"),
                "ml_confidence": ml.get("ml_confidence"),
                "feature_attribution_top": ml.get("feature_attribution_top"),
                "fallback_used": ml.get("fallback_used"),
            }
        )
    return expl


def _recommend_heuristic(models, task, evidence, weights):
    eligible = [m for m in models if m.get("status") == "pass"]
    records = (
        [r for r in evidence if r.get("suite") == "workflow-v1" and any(m["id"] == r.get("model") for m in eligible)]
        if task == "workflow"
        else []
    )
    complete = [
        m
        for m in eligible
        if all(any(r.get("model") == m["id"] and r.get("case") == c["id"] for r in records) for c in CASES)
    ]
    scored = []
    for m in eligible:
        rows = (
            [next(r for r in records if r["model"] == m["id"] and r["case"] == c["id"]) for c in CASES]
            if m in complete
            else []
        )
        passes = sum(1 for r in rows if r.get("pass") is True)
        quality = (passes + 1) / (len(rows) + 2) if rows else None
        elapsed = (
            sum(r["ms"] for r in rows) / len(rows)
            if rows and all(isinstance(r.get("ms"), (int, float)) for r in rows)
            else None
        )
        cost = (
            (m["tokens"] * m["input"] + 512 * m["output"]) / 1e6
            if isinstance(m.get("input"), (int, float)) and isinstance(m.get("output"), (int, float))
            else None
        )
        values = [
            quality,
            None if cost is None else 1 / (1 + cost / 0.01),
            None if elapsed is None else 1 / (1 + elapsed / 1000),
        ]
        covered = all(not weights[i] or values[i] is not None for i in range(3))
        score = (
            sum(weights[i] * (values[i] or 0) for i in range(3)) / sum(w for w in weights if w > 0)
            if covered
            else None
        )
        scored.append(
            {
                "id": m["id"],
                "score": score,
                "reason": (
                    f"{passes}/{len(rows)} workflow checks passed · small sample"
                    if rows
                    else "Text chat compatible · task quality unmeasured"
                ),
                "cost": cost,
                "explanation": _explanation_for(
                    model=m,
                    rows=rows,
                    passes=passes,
                    quality=quality,
                    elapsed=elapsed,
                    cost=cost,
                    values=values,
                    weights=weights,
                    covered=covered,
                ),
            }
        )
    scored.sort(key=lambda a: (-(a["score"] if a["score"] is not None else -1), a["id"]))
    return scored


def _heuristic_explain_payload(base, models, task, evidence, weights):
    if not base:
        return {
            "model": {"status": "pass"},
            "rows": [],
            "passes": 0,
            "quality": None,
            "elapsed": None,
            "cost": None,
            "values": [None, None, None],
            "weights": weights,
            "covered": False,
        }
    m = next(x for x in models if x["id"] == base["id"])
    eligible = [x for x in models if x.get("status") == "pass"]
    records = (
        [r for r in evidence if r.get("suite") == "workflow-v1" and any(x["id"] == r.get("model") for x in eligible)]
        if task == "workflow"
        else []
    )
    complete = [
        x
        for x in eligible
        if all(any(r.get("model") == x["id"] and r.get("case") == c["id"] for r in records) for c in CASES)
    ]
    rows = (
        [next(r for r in records if r["model"] == m["id"] and r["case"] == c["id"]) for c in CASES]
        if m in complete
        else []
    )
    passes = sum(1 for r in rows if r.get("pass") is True)
    quality = (passes + 1) / (len(rows) + 2) if rows else None
    elapsed = (
        sum(r["ms"] for r in rows) / len(rows)
        if rows and all(isinstance(r.get("ms"), (int, float)) for r in rows)
        else None
    )
    cost = base.get("cost")
    sb = base.get("explanation", {}).get("signal_breakdown")
    if sb:
        values = [sb["quality"]["value"], sb["cost"]["normalized"], sb["speed"]["normalized"]]
        covered = sb.get("covered", True)
    else:
        values = [
            quality,
            None if cost is None else 1 / (1 + cost / 0.01),
            None if elapsed is None else 1 / (1 + elapsed / 1000),
        ]
        covered = all(not weights[i] or values[i] is not None for i in range(3))
    return {
        "model": m,
        "rows": rows,
        "passes": passes,
        "quality": quality,
        "elapsed": elapsed,
        "cost": cost,
        "values": values,
        "weights": weights,
        "covered": covered,
    }


def recommend(models, task, evidence, weights, opts=None) -> list:
    opts = opts or {}
    ranker = opts.get("ranker")
    ranker_mode = opts.get("rankerMode", "heuristic")
    prompt_len = opts.get("promptLen", 0)
    heuristic = _recommend_heuristic(models, task, evidence, weights)
    if ranker_mode == "heuristic" or not ranker:
        return [
            {
                **r,
                "explanation": {
                    **r["explanation"],
                    "ranking_method": "heuristic",
                    "fallback_used": not ranker and ranker_mode != "heuristic",
                },
            }
            for r in heuristic
        ]
    ml_rows = rank_with_ml(
        models=models,
        task=task,
        evidence=evidence,
        weights=weights,
        prompt_len=prompt_len,
        artifact=ranker,
        heuristic_ranking=heuristic,
    )
    if ranker_mode == "ml":
        by_id = {r["id"]: r for r in heuristic}
        out = []
        for m in ml_rows:
            base = by_id.get(m["id"])
            hp = _heuristic_explain_payload(base, models, task, evidence, weights)
            out.append(
                {
                    "id": m["id"],
                    "score": m["ml_score"],
                    "reason": (base["reason"] if base else "ML ranking") + " · learning-to-rank score",
                    "cost": base["cost"] if base else None,
                    "explanation": _explanation_for(
                        **hp,
                        ml={
                            "ranking_method": "ml",
                            "ml_score": m["ml_score"],
                            "ml_confidence": m["ml_confidence"],
                            "feature_attribution_top": m["attributions"],
                            "fallback_used": False,
                        },
                    ),
                }
            )
        return out
    blended = blend_hybrid(heuristic, ml_rows, 0.6)
    result = []
    for r in blended:
        base = next(h for h in heuristic if h["id"] == r["id"])
        result.append(
            {
                **r,
                "reason": (base.get("reason") or "") + " · hybrid heuristic+ML",
                "explanation": {
                    **base["explanation"],
                    "ranking_method": "hybrid",
                    "ml_score": r.get("ml_score"),
                    "ml_confidence": r.get("ml_confidence"),
                    "feature_attribution_top": r.get("feature_attribution_top"),
                    "fallback_used": False,
                    "rank_reason": base["explanation"]["rank_reason"] + " ML blend applied.",
                },
            }
        )
    return result


def fixture_text(prompt: str, model_id: str) -> str:
    i = next(idx for idx, x in enumerate(FIXTURE_CATALOG) if x["id"] == model_id)
    c = next((c for c in CASES if case_prompt(c) == prompt), None)
    if c or prompt == PRESETS[0]["prompt"]:
        rule = c or {"op": "all", "fields": ["urgent", "production_outage"], "action": "page"}
        return json.dumps({"op": "any" if i == 1 else rule["op"], "fields": rule["fields"], "action": rule["action"]})
    if prompt == PRESETS[1]["prompt"]:
        return (
            "Invite Priya as Editor in Settings → Members."
            if i == 1
            else "Open Settings → Members. Invite Priya as Viewer.\nRecovery: if the invitation expires, resend it."
        )
    if prompt == PRESETS[2]["prompt"]:
        return (
            "The deployment caused the checkout errors."
            if i == 1
            else "Checkout errors increased at 09:03. Upstream timeouts rose one minute earlier. Compare error rates across deployed and previous versions before assigning cause."
        )
    raise ValueError("Use a supplied preset in synthetic replay.")


def replay_evidence() -> list:
    return [
        {
            "model": model["id"],
            "case": c["id"],
            "suite": "workflow-v1",
            "pass": grade(fixture_text(case_prompt(c), model["id"]), c),
            "ms": None,
        }
        for model in FIXTURE_CATALOG
        for c in CASES
    ]


class EngineError(Exception):
    def __init__(self, message, kind=None, **extra):
        super().__init__(message)
        self.kind = kind
        self.__dict__.update(extra)


def _transient_status(status: int) -> bool:
    return status in (429, 408, 409, 425) or status >= 500


def _classify_abort(signal) -> EngineError:
    # signal is optional asyncio Event or similar; timeout handled upstream
    return EngineError("Canceled", kind="canceled")


async def _parse_sse_result(response, start, returned, answer, first, finish, usage, on_text):
    model = returned
    buffer = ""
    text = answer
    ttft = first
    reason = finish
    stats = usage
    async for chunk in response.aiter_text():
        buffer += chunk
        while "\n" in buffer:
            line, buffer = buffer.split("\n", 1)
            line = line.rstrip("\r")
            if not line.startswith("data:"):
                continue
            raw = line[5:].strip()
            if raw == "[DONE]":
                return {
                    "answer": text,
                    "backend_ttft_ms": ttft,
                    "finish": reason,
                    "usage": stats,
                    "returned": model,
                }
            event = json.loads(raw)
            model = event.get("model") or model
            if event.get("error"):
                raise EngineError("Provider stream error", kind="upstream_error")
            choice = (event.get("choices") or [None])[0] or {}
            delta = (choice.get("delta") or {}).get("content")
            if isinstance(delta, str) and delta:
                ttft = ttft if ttft is not None else (time.perf_counter() - start) * 1000
                text += delta
                on_text(delta)
            reason = choice.get("finish_reason") or reason
            stats = event.get("usage") or stats
    if not reason:
        raise EngineError("Incomplete provider stream", kind="upstream_error")
    return {
        "answer": text,
        "backend_ttft_ms": ttft,
        "finish": reason,
        "usage": stats,
        "returned": model,
    }


async def generate(
    *,
    model: dict,
    prompt: str,
    key: str = "",
    fetcher: httpx.AsyncClient | None = None,
    canceled: asyncio.Event | None = None,
    on_text: Callable[[str], None] | None = None,
) -> dict:
    start = time.perf_counter()
    answer = ""
    first = None
    finish = None
    usage = {}
    returned = model["id"]
    attempt = 0
    on_text = on_text or (lambda _s: None)

    def delta(s):
        nonlocal answer, first
        if isinstance(s, str) and s:
            if first is None:
                first = (time.perf_counter() - start) * 1000
            answer += s
            on_text(s)

    if not key:
        text = fixture_text(prompt, model["id"])
        parts = re.findall(r".{1,14}", text, flags=re.S)
        for part in parts:
            if canceled and canceled.is_set():
                raise EngineError("Canceled", kind="canceled")
            await asyncio.sleep(0.028)
            delta(part)
        finish = "fixture"
        attempt = 1
    else:
        client = fetcher
        own_client = client is None
        if own_client:
            client = httpx.AsyncClient(timeout=30.0)
        try:
            for attempt in range(1, RELIABILITY["maxAttempts"] + 1):
                if canceled and canceled.is_set():
                    raise EngineError("Canceled", kind="canceled")
                try:
                    async with client.stream(
                        "POST",
                        f"{ENDPOINT}/chat/completions",
                        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                        json={
                            "model": model["id"],
                            "messages": [{"role": "user", "content": prompt}],
                            **SETTINGS,
                            "stream_options": {"include_usage": True},
                        },
                    ) as response:
                        if response.status_code != 200:
                            kind = "rate_limited" if response.status_code == 429 else "upstream_error"
                            err = EngineError(f"Provider HTTP {response.status_code}", kind=kind, status=response.status_code)
                            if _transient_status(response.status_code) and attempt < RELIABILITY["maxAttempts"]:
                                jitter = __import__("random").randint(0, 79)
                                backoff = min(
                                    RELIABILITY["baseBackoffMs"] * (2 ** (attempt - 1)) + jitter,
                                    RELIABILITY["maxBackoffMs"],
                                )
                                await asyncio.sleep(backoff / 1000)
                                continue
                            raise err
                        parsed = await _parse_sse_result(
                            response, start, returned, answer, first, finish, usage, delta
                        )
                        answer = parsed["answer"]
                        first = parsed["backend_ttft_ms"]
                        finish = parsed["finish"]
                        usage = parsed["usage"]
                        returned = parsed["returned"]
                        break
                except EngineError:
                    raise
                except Exception as e:
                    if canceled and canceled.is_set():
                        raise EngineError("Canceled", kind="canceled") from e
                    known = e if isinstance(e, EngineError) else EngineError(str(e) or "Network request failed", kind="network_error")
                    transient_kinds = ("rate_limited", "network_error", "upstream_error")
                    if known.kind in transient_kinds and attempt < RELIABILITY["maxAttempts"]:
                        jitter = __import__("random").randint(0, 79)
                        backoff = min(
                            RELIABILITY["baseBackoffMs"] * (2 ** (attempt - 1)) + jitter,
                            RELIABILITY["maxBackoffMs"],
                        )
                        await asyncio.sleep(backoff / 1000)
                        continue
                    raise known
        finally:
            if own_client:
                await client.aclose()

    if not answer.strip():
        raise EngineError("Empty provider response")
    rubric = None
    if prompt == PRESETS[1]["prompt"]:
        rubric = {
            "viewerRole": bool(re.search(r"\bViewer\b", answer)) and not bool(re.search(r"\bEditor\b", answer)),
            "recoveryReference": bool(re.search(r"expir", answer, re.I)) and bool(re.search(r"resend", answer, re.I)),
        }
    inp = usage.get("prompt_tokens")
    out_tok = usage.get("completion_tokens")
    cost_usd = None
    if inp is not None and out_tok is not None and isinstance(model.get("input"), (int, float)) and isinstance(model.get("output"), (int, float)):
        cost_usd = (inp * model["input"] + out_tok * model["output"]) / 1e6
    workflow_check = None
    if prompt == PRESETS[0]["prompt"]:
        workflow_check = grade(answer, {"op": "all", "fields": ["urgent", "production_outage"], "action": "page"})
    return {
        "answer": answer,
        "finish": finish,
        "input": inp,
        "output": out_tok,
        "returned": returned,
        "rubric": rubric,
        "backend_ttft_ms": first,
        "completion_ms": (time.perf_counter() - start) * 1000,
        "cost_usd": cost_usd,
        "check": workflow_check,
        "attempts": attempt,
    }


# module aliases for imports matching JS names
profiles = PROFILES
fixture_catalog = FIXTURE_CATALOG
presets = PRESETS
settings = SETTINGS
reliability = RELIABILITY