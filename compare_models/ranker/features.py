from __future__ import annotations

from compare_models.suite import CASES

FEATURE_NAMES = [
    "context_millions",
    "token_margin",
    "est_cost_usd",
    "evidence_quality",
    "evidence_latency_s",
    "weight_quality",
    "weight_cost",
    "weight_speed",
    "task_workflow",
    "task_guide",
    "task_incident",
    "prompt_len_k",
    "heuristic_norm",
]

TASK_INDEX = {"workflow": 0, "guide": 1, "incident": 2, "general": 3}


def model_evidence_stats(model_id: str, evidence: list) -> dict:
    rows = [r for r in evidence if r.get("model") == model_id and r.get("suite") == "workflow-v1"]
    if not rows:
        return {"quality": None, "latency_ms": None, "passes": 0, "total": 0}
    passes = sum(1 for r in rows if r.get("pass") is True)
    quality = (passes + 1) / (len(rows) + 2) if rows else None
    ms = (
        sum(r["ms"] for r in rows) / len(rows)
        if rows and all(isinstance(r.get("ms"), (int, float)) for r in rows)
        else None
    )
    return {"quality": quality, "latency_ms": ms, "passes": passes, "total": len(rows)}


def wilson_lower(passes: int, total: int, z: float = 1.96) -> float | None:
    if total <= 0:
        return None
    p = passes / total
    denom = 1 + z * z / total
    center = p + z * z / (2 * total)
    margin = z * ((p * (1 - p) / total + z * z / (4 * total * total)) ** 0.5)
    return max(0.0, (center - margin) / denom)


def normalize_weights(weights: list) -> list[float]:
    s = sum(w for w in weights if w > 0) or 1
    return [w / s if w > 0 else 0.0 for w in weights]


def heuristic_score_for_model(model: dict, task: str, evidence: list, weights: list) -> float | None:
    if model.get("status") != "pass":
        return None
    records = (
        [r for r in evidence if r.get("suite") == "workflow-v1" and r.get("model") == model["id"]]
        if task == "workflow"
        else []
    )
    complete = all(any(r.get("case") == c["id"] for r in records) for c in CASES)
    rows = [next(r for r in records if r["case"] == c["id"]) for c in CASES] if complete else []
    passes = sum(1 for r in rows if r.get("pass") is True)
    quality = (passes + 1) / (len(rows) + 2) if rows else None
    elapsed = (
        sum(r["ms"] for r in rows) / len(rows)
        if rows and all(isinstance(r.get("ms"), (int, float)) for r in rows)
        else None
    )
    inp, out = model.get("input"), model.get("output")
    cost = (
        (model["tokens"] * inp + 512 * out) / 1e6
        if isinstance(inp, (int, float)) and isinstance(out, (int, float))
        else None
    )
    values = [
        quality,
        None if cost is None else 1 / (1 + cost / 0.01),
        None if elapsed is None else 1 / (1 + elapsed / 1000),
    ]
    covered = all(not weights[i] or values[i] is not None for i in range(3))
    if not covered:
        return None
    return sum(weights[i] * (values[i] or 0) for i in range(3)) / sum(
        w for w in weights if w > 0
    )


def candidate_features(
    *, model: dict, task: str, weights: list, prompt_len: int, evidence: list, heuristic_score
) -> dict:
    w = normalize_weights(weights)
    stats = model_evidence_stats(model["id"], evidence)
    quality_wilson = wilson_lower(stats["passes"], stats["total"]) if stats["total"] else stats["quality"]
    context = model["context"] if isinstance(model.get("context"), (int, float)) else 0
    tokens = model["tokens"] if isinstance(model.get("tokens"), (int, float)) else 0
    margin = max(0.0, (context - tokens - 512) / context) if context > 0 else 0.0
    inp, out = model.get("input"), model.get("output")
    cost = (
        (tokens * inp + 512 * out) / 1e6
        if isinstance(inp, (int, float)) and isinstance(out, (int, float))
        else None
    )
    task_flags = [0, 0, 0, 0]
    task_flags[TASK_INDEX.get(task, 3)] = 1
    return {
        "context_millions": context / 1e6,
        "token_margin": margin,
        "est_cost_usd": cost or 0,
        "evidence_quality": quality_wilson or 0,
        "evidence_latency_s": (stats["latency_ms"] or 0) / 1000,
        "weight_quality": w[0],
        "weight_cost": w[1],
        "weight_speed": w[2],
        "task_workflow": task_flags[0],
        "task_guide": task_flags[1],
        "task_incident": task_flags[2],
        "prompt_len_k": (prompt_len or 0) / 1000,
        "heuristic_norm": heuristic_score or 0,
    }


def feature_vector(ctx: dict) -> list[float]:
    return [ctx.get(n, 0) for n in FEATURE_NAMES]


def diff_features(a: list[float], b: list[float]) -> list[float]:
    return [x - y for x, y in zip(a, b)]