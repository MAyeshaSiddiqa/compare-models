from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import logging
import os
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse

from compare_models.engine import (
    PRESETS,
    SETTINGS,
    RELIABILITY,
    eligibility,
    fixture_catalog,
    generate,
    load_catalog_snapshot,
    profiles,
    recommend,
    replay_evidence,
    task_of,
)
from compare_models.ranker.artifact import load_ranker_artifact
from compare_models.ranker.schema import RECORD_KIND_COMPARE_RUN, build_compare_run
from compare_models.records import RecordConflict, RecordStore, open_records

PUBLIC_DIR = Path(__file__).resolve().parent.parent / "public"
FILES = {
    "/": ("index.html", "text/html"),
    "/app.js": ("app.js", "text/javascript"),
    "/style.css": ("style.css", "text/css"),
}

LIMITS = {
    "maxConcurrentRuns": 3,
    "maxStartsPerMinute": 12,
    "perModelTimeoutMs": 30000,
}
SERVER_VERSION = "poc-python-1"
logger = logging.getLogger("compare_models")


class Problem(Exception):
    def __init__(self, status: int, message: str):
        self.status = status
        super().__init__(message)


def _digest(s: str) -> bytes:
    return hashlib.sha256(s.encode("utf-8")).digest()


def classify_failure(error: Exception, canceled: bool, timed_out: bool) -> dict:
    if canceled:
        return {"kind": "canceled", "message": "Canceled"}
    if timed_out:
        return {"kind": "timeout", "message": "Deadline exceeded"}
    kind = getattr(error, "kind", None)
    msg = str(error) or "Service unavailable"
    if kind == "rate_limited":
        return {"kind": "rate_limited", "message": msg}
    if kind == "network_error":
        return {"kind": "network_error", "message": msg}
    if kind == "timeout":
        return {"kind": "timeout", "message": msg}
    if kind == "canceled":
        return {"kind": "canceled", "message": msg}
    if msg.startswith("Provider HTTP "):
        return {"kind": "upstream_error", "message": msg}
    return {"kind": "upstream_error", "message": "Incomplete or failed response"}


def log_event(event: str, payload: dict | None = None):
    from datetime import datetime, timezone

    logger.info(
        json.dumps(
            {"time": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"), "event": event, **(payload or {})}
        )
    )


class WorkerPool:
    def __init__(self, limit: int):
        self._limit = limit
        self._sem: asyncio.Semaphore | None = None
        self._loop: asyncio.AbstractEventLoop | None = None

    async def run(self, coro):
        loop = asyncio.get_running_loop()
        if self._loop is not loop:
            self._loop = loop
            self._sem = asyncio.Semaphore(self._limit)
        async with self._sem:
            return await coro


class AppState:
    def __init__(
        self,
        *,
        key: str = "",
        password: str = "",
        fetcher: httpx.AsyncClient | None = None,
        dir_path: str = "./data",
        managed_store: bool = False,
        workers: int = 3,
        registry: list | None = None,
        catalog_meta: dict | None = None,
        count_tokens=None,
        evidence: list | None = None,
        show_catalog_in_fixture: bool = False,
        ranker=None,
        ranker_mode: str = "heuristic",
    ):
        if key and not password:
            raise ValueError("Live access requires REVIEW_PASSWORD.")
        if not isinstance(workers, int) or workers < 1:
            raise ValueError("Invalid worker count.")
        self.key = key
        self.password = password
        self.fetcher = fetcher
        self.dir_path = dir_path
        self.managed_store = managed_store
        self.workers = workers
        self.registry = registry if registry is not None else profiles
        self.catalog_meta = catalog_meta
        self.count_tokens = count_tokens
        self.evidence = evidence or []
        self.show_catalog_in_fixture = show_catalog_in_fixture
        self.ranker = ranker
        self.ranker_mode = ranker_mode
        self.records: RecordStore | None = None
        self.pool = WorkerPool(workers)
        self.runs = 0
        self.starts: list[float] = []

    def registry_meta(self) -> dict:
        from datetime import datetime, timezone

        return self.catalog_meta or {
            "source": "runtime",
            "modelCount": len(self.registry),
            "refreshedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "fallback": False,
        }

    async def catalog(self) -> list[dict]:
        if not self.key:
            if not self.show_catalog_in_fixture:
                return [dict(m) for m in fixture_catalog]
            merged = {m["id"]: {**m, "access": False} for m in self.registry}
            for model in fixture_catalog:
                merged[model["id"]] = {
                    **model,
                    "name": model["name"] + " (Replay)",
                    "provider": "Synthetic Replay",
                    "access": True,
                }
            return list(merged.values())

        client = self.fetcher or httpx.AsyncClient(timeout=5.0)
        own = self.fetcher is None
        try:
            r = await client.get(
                "https://inference.do-ai.run/v1/models",
                headers={"Authorization": f"Bearer {self.key}"},
            )
        finally:
            if own:
                await client.aclose()
        if r.status_code != 200:
            raise Problem(503, "Cannot verify project catalog.")
        data = r.json().get("data")
        if not isinstance(data, list):
            raise Problem(503, "Unexpected catalog.")
        merged = {m["id"]: {**m, "access": False} for m in self.registry}
        for item in data:
            mid = item.get("id")
            owned = item.get("owned_by")
            base = merged.get(mid, {"id": mid, "name": mid, "provider": owned})
            merged[mid] = {**base, "id": mid, "name": mid, "provider": owned, "access": True}
        return list(merged.values())

    async def inspect_models(self, body: dict) -> list[dict]:
        prompt = body.get("prompt", "")
        if not isinstance(prompt, str) or not prompt.strip():
            raise Problem(400, "Enter a prompt.")
        models = await self.catalog()
        out = []
        for m in models:
            tokens = len(prompt.encode("utf-8")) + 64
            if self.count_tokens and m.get("access") and m.get("text"):
                try:
                    tokens = await self.count_tokens(m["id"], prompt)
                except Exception:
                    out.append({**m, "tokens": None, "status": "unknown", "reason": "Model tokenizer unavailable"})
                    continue
            if not isinstance(tokens, int) or tokens < 1:
                raise Problem(503, "Token count unavailable.")
            status, reason = eligibility(m, tokens)
            out.append({**m, "tokens": tokens, "status": status, "reason": reason})
        return out


def create_app(state: AppState) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI):
        state.records = await open_records(state.dir_path, state.managed_store)
        yield
        state.records.close()

    app = FastAPI(lifespan=lifespan)

    def problem_response(e: Problem) -> JSONResponse:
        return JSONResponse({"error": str(e)}, status_code=e.status)

    def check_auth(request: Request):
        if not state.password:
            return
        auth = request.headers.get("authorization", "")
        expected = "Basic " + base64.b64encode(f"reviewer:{state.password}".encode()).decode()
        if not hmac_compare(_digest(auth), _digest(expected)):
            raise Problem(401, "Authentication required")

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'"
        )
        return response

    @app.exception_handler(Problem)
    async def handle_problem(_request: Request, exc: Problem):
        resp = JSONResponse({"error": str(exc)}, status_code=exc.status)
        if exc.status == 401:
            resp.headers["WWW-Authenticate"] = 'Basic realm="Compare Models"'
        return resp

    @app.get("/healthz")
    async def healthz():
        return {"ok": True}

    @app.get("/api/config")
    async def api_config(request: Request):
        check_auth(request)
        meta = state.registry_meta()
        return {
            "mode": "live" if state.key else "fixture",
            "presets": PRESETS,
            "counting": (
                "Model tokenizer"
                if state.count_tokens
                else "Conservative UTF-8 byte bound + 64 template tokens"
            ),
            "limits": LIMITS,
            "reliability": RELIABILITY,
            "catalog": meta,
            "serverVersion": SERVER_VERSION,
            "ranking": {
                "mode": state.ranker_mode,
                "artifactLoaded": bool(state.ranker),
                "artifactVersion": state.ranker.get("version") if state.ranker else None,
                "trainedAt": state.ranker.get("trainedAt") if state.ranker else None,
                "acceptance": {"metric": "NDCG@3", "minGain": 0, "hybridAlpha": 0.6},
            },
        }

    @app.get("/", include_in_schema=False)
    async def static_index():
        return FileResponse(PUBLIC_DIR / "index.html", media_type="text/html; charset=utf-8")

    @app.get("/app.js", include_in_schema=False)
    async def static_app_js():
        return FileResponse(PUBLIC_DIR / "app.js", media_type="text/javascript; charset=utf-8")

    @app.get("/style.css", include_in_schema=False)
    async def static_style():
        return FileResponse(PUBLIC_DIR / "style.css", media_type="text/css; charset=utf-8")

    async def read_json_body(request: Request, max_size=1024 * 1024) -> dict:
        if not request.headers.get("content-type", "").startswith("application/json"):
            raise Problem(415, "Expected JSON")
        origin = request.headers.get("origin")
        host = request.headers.get("host")
        if origin and __import__("urllib.parse", fromlist=["urlparse"]).urlparse(origin).netloc != host:
            raise Problem(403, "Origin mismatch")
        raw = await request.body()
        if len(raw) > max_size:
            raise Problem(413, "Request too large")
        try:
            b = json.loads(raw)
        except json.JSONDecodeError:
            raise Problem(400, "Malformed JSON") from None
        if not isinstance(b, dict):
            raise Problem(400, "Expected object")
        return b

    async def handle_deduped(id_val: str, kind: str, payload: dict):
        import re

        if not isinstance(id_val, str) or not re.match(r"^[\da-f-]{36}$", id_val, re.I):
            raise Problem(400, "Invalid submission ID")
        try:
            await state.records.save(id_val, kind, json.dumps(payload))
        except RecordConflict:
            raise Problem(409, "Submission ID already used") from None
        return {"id": id_val, "saved": True}

    @app.post("/api/request")
    async def api_request(request: Request):
        check_auth(request)
        b = await read_json_body(request)
        model = b.get("model", "")
        use_case = b.get("useCase", "")
        if not isinstance(model, str) or not model.strip() or len(model) > 150:
            raise Problem(400, "Invalid request")
        if not isinstance(use_case, str) or len(use_case) > 500:
            raise Problem(400, "Invalid request")
        return await handle_deduped(b.get("id"), "/api/request", {"model": model.strip(), "useCase": use_case})

    @app.post("/api/feedback")
    async def api_feedback(request: Request):
        check_auth(request)
        b = await read_json_body(request)
        if b.get("consent") is not True:
            raise Problem(400, "Invalid feedback")
        ratings = b.get("ratings")
        if (
            not isinstance(b.get("run"), str)
            or not isinstance(b.get("choice"), str)
            or not isinstance(ratings, list)
        ):
            raise Problem(400, "Invalid feedback")
        cleaned = []
        for r in ratings:
            if not isinstance(r.get("id"), str):
                raise Problem(400, "Invalid feedback")
            for key in ("correctness", "clarity"):
                v = r.get(key)
                if v is not None and (not isinstance(v, int) or v < 1 or v > 5):
                    raise Problem(400, "Invalid feedback")
            cleaned.append({"id": r["id"], "correctness": r.get("correctness"), "clarity": r.get("clarity")})
        return await handle_deduped(
            b.get("id"),
            "/api/feedback",
            {"run": b["run"], "choice": b["choice"], "ratings": cleaned},
        )

    @app.post("/api/inspect")
    async def api_inspect(request: Request):
        check_auth(request)
        b = await read_json_body(request)
        models = await state.inspect_models(b)
        weights = b.get("weights", [1, 0, 0])
        if (
            not isinstance(weights, list)
            or len(weights) != 3
            or not all(isinstance(n, (int, float)) and 0 <= n <= 100 for n in weights)
            or not any(weights)
        ):
            raise Problem(400, "Choose at least one positive priority.")
        task = task_of(b["prompt"])
        ev = state.evidence if state.key else replay_evidence()
        ranking = recommend(
            models,
            task,
            ev,
            weights,
            {"ranker": state.ranker, "rankerMode": state.ranker_mode, "promptLen": len(b["prompt"].encode("utf-8"))},
        )
        return {"models": models, "task": task, "ranking": ranking}

    @app.post("/api/compare")
    async def api_compare(request: Request):
        check_auth(request)
        b = await read_json_body(request)
        models = await state.inspect_models(b)
        cmp_weights = b.get("weights")
        if cmp_weights is not None and (
            not isinstance(cmp_weights, list)
            or len(cmp_weights) != 3
            or not all(isinstance(n, (int, float)) and 0 <= n <= 100 for n in cmp_weights)
        ):
            raise Problem(400, "Invalid compare weights.")
        selected = b.get("models")
        if (
            not isinstance(selected, list)
            or len(selected) < 2
            or len(set(selected)) != len(selected)
            or not all(any(m["id"] == mid and m["status"] == "pass" for m in models) for mid in selected)
        ):
            raise Problem(400, "Select at least two distinct eligible models.")
        if not state.key and not any(p["prompt"] == b["prompt"] for p in PRESETS):
            raise Problem(400, "Replay supports the supplied prompts. Configure live inference for custom prompts.")

        now = time.time()
        state.starts = [t for t in state.starts if t > now - 60]
        if state.runs >= LIMITS["maxConcurrentRuns"] or len(state.starts) >= LIMITS["maxStartsPerMinute"]:
            raise Problem(429, "Comparison capacity reached.")
        state.runs += 1
        state.starts.append(now)

        async def stream():
            cancel = asyncio.Event()
            run_id = str(uuid.uuid4())
            trace = str(uuid.uuid4())
            entered = time.perf_counter()
            task = task_of(b["prompt"])
            weights = cmp_weights if cmp_weights is not None else [100, 0, 0]
            ranking_ids = (
                [x for x in b.get("ranking_ids", []) if isinstance(x, str)]
                if isinstance(b.get("ranking_ids"), list)
                else None
            )
            start_evt = {
                "type": "start",
                "run": run_id,
                "trace": trace,
                "settings": SETTINGS,
                "mode": "live" if state.key else "fixture",
                "capacity": {
                    "activeRuns": state.runs,
                    "maxConcurrentRuns": LIMITS["maxConcurrentRuns"],
                    "recentStarts": len(state.starts),
                    "maxStartsPerMinute": LIMITS["maxStartsPerMinute"],
                    "workers": state.workers,
                },
            }
            yield json.dumps(start_evt) + "\n"
            log_event(
                "comparison.start",
                {
                    "trace": trace,
                    "run": run_id,
                    "mode": start_evt["mode"],
                    "models": len(selected),
                    "activeRuns": state.runs,
                    "recentStarts": len(state.starts),
                },
            )
            outcomes: dict[str, Any] = {}

            async def run_model(mid: str) -> list[str]:
                if cancel.is_set():
                    return []
                queue_ms = (time.perf_counter() - entered) * 1000
                lines: list[str] = []

                def emit(evt):
                    lines.append(json.dumps(evt) + "\n")

                emit({"type": "dispatch", "id": mid, "queue_ms": queue_ms})
                model = next(m for m in models if m["id"] == mid)
                timed_out = False
                try:
                    result = await asyncio.wait_for(
                        generate(
                            model=model,
                            prompt=b["prompt"],
                            key=state.key,
                            fetcher=state.fetcher,
                            canceled=cancel,
                            on_text=lambda text: emit({"type": "delta", "id": mid, "text": text}),
                        ),
                        timeout=LIMITS["perModelTimeoutMs"] / 1000,
                    )
                    emit({"type": "result", "id": mid, "result": result})
                    outcomes[mid] = {
                        "state": "complete",
                        "completion_ms": round(result["completion_ms"]),
                        "cost_available": result["cost_usd"] is not None,
                    }
                    log_event(
                        "comparison.model_complete",
                        {
                            "trace": trace,
                            "run": run_id,
                            "id": mid,
                            "attempts": result["attempts"],
                            "queue_ms": round(queue_ms),
                            "ttft_ms": None
                            if result["backend_ttft_ms"] is None
                            else round(result["backend_ttft_ms"]),
                            "completion_ms": round(result["completion_ms"]),
                            "input_tokens": result["input"],
                            "output_tokens": result["output"],
                            "cost_available": result["cost_usd"] is not None,
                        },
                    )
                except asyncio.TimeoutError:
                    timed_out = True
                    failure = classify_failure(Exception(), cancel.is_set(), True)
                    emit({"type": "failed", "id": mid, "error": failure["message"], "error_kind": failure["kind"]})
                    outcomes[mid] = {"state": "failed", "error_kind": failure["kind"]}
                except Exception as e:
                    failure = classify_failure(e, cancel.is_set(), timed_out)
                    emit({"type": "failed", "id": mid, "error": failure["message"], "error_kind": failure["kind"]})
                    outcomes[mid] = {"state": "failed", "error_kind": failure["kind"]}
                    log_event(
                        "comparison.model_failed",
                        {
                            "trace": trace,
                            "run": run_id,
                            "id": mid,
                            "error_kind": failure["kind"],
                            "error": failure["message"],
                            "queue_ms": round(queue_ms),
                        },
                    )
                return lines

            try:
                if await request.is_disconnected():
                    cancel.set()
                for batch in await asyncio.gather(*(state.pool.run(run_model(mid)) for mid in selected)):
                    for line in batch:
                        yield line
                        if await request.is_disconnected():
                            cancel.set()
                run_payload = build_compare_run(
                    run=run_id,
                    trace=trace,
                    mode="live" if state.key else "fixture",
                    task=task,
                    prompt_len=len(b["prompt"].encode("utf-8")),
                    weights=weights,
                    guided=bool(b.get("guided")),
                    models=selected,
                    ranking_ids=ranking_ids,
                    outcomes=outcomes,
                )
                try:
                    await state.records.save(run_id, RECORD_KIND_COMPARE_RUN, json.dumps(run_payload))
                except Exception as e:
                    log_event("comparison.run_record_failed", {"trace": trace, "run": run_id, "error": str(e)})
                yield json.dumps({"type": "done"}) + "\n"
                log_event("comparison.done", {"trace": trace, "run": run_id})
            finally:
                state.runs -= 1

        return StreamingResponse(stream(), media_type="application/x-ndjson", headers={"X-Accel-Buffering": "no"})

    return app


def hmac_compare(a: bytes, b: bytes) -> bool:
    import hmac

    return hmac.compare_digest(a, b)


def build_state_from_env() -> AppState:
    ranker_mode = os.environ.get("RANKER_MODE", "heuristic")
    if ranker_mode not in ("heuristic", "ml", "hybrid"):
        ranker_mode = "heuristic"
    registry, catalog_meta = profiles, None
    if os.environ.get("MODEL_PROFILES"):
        registry = json.loads(Path(os.environ["MODEL_PROFILES"]).read_text())
        catalog_meta = {
            "source": "env-file",
            "modelCount": len(registry),
            "refreshedAt": __import__("datetime").datetime.now(__import__("datetime").timezone.utc)
            .isoformat()
            .replace("+00:00", "Z"),
            "fallback": False,
        }
    elif os.environ.get("MODEL_CATALOG_SOURCE") == "static":
        catalog_meta = {
            "source": "static",
            "modelCount": len(registry),
            "refreshedAt": __import__("datetime").datetime.now(__import__("datetime").timezone.utc)
            .isoformat()
            .replace("+00:00", "Z"),
            "fallback": False,
        }

    async def _load_catalog():
        snap = await load_catalog_snapshot()
        return snap["profiles"], snap["metadata"]

    # synchronous bootstrap for default path
    import asyncio as _asyncio

    if not os.environ.get("MODEL_PROFILES") and os.environ.get("MODEL_CATALOG_SOURCE") != "static":
        loop = _asyncio.new_event_loop()
        try:
            registry, catalog_meta = loop.run_until_complete(_load_catalog())
        finally:
            loop.close()

    evidence_path = os.environ.get("EVIDENCE_FILE")
    evidence = json.loads(Path(evidence_path).read_text()) if evidence_path and Path(evidence_path).is_file() else []
    ranker = load_ranker_artifact(os.environ.get("RANKER_ARTIFACT"))

    return AppState(
        key=os.environ.get("DO_INFERENCE_KEY", ""),
        password=os.environ.get("REVIEW_PASSWORD", ""),
        dir_path=os.environ.get("DATA_DIR", "./data"),
        managed_store=os.environ.get("RECORD_STORE") == "postgres",
        workers=int(os.environ.get("WORKERS", "3")),
        registry=registry,
        catalog_meta=catalog_meta,
        evidence=evidence,
        show_catalog_in_fixture=os.environ.get("SHOW_DOCS_CATALOG_IN_FIXTURE", "1") != "0",
        ranker=ranker,
        ranker_mode=ranker_mode,
    )


app = create_app(build_state_from_env())


def main():
    import uvicorn

    logging.basicConfig(level=logging.INFO)
    port = int(os.environ.get("PORT", "8080"))
    uvicorn.run("compare_models.server:app", host="0.0.0.0", port=port, log_level="info")


if __name__ == "__main__":
    main()