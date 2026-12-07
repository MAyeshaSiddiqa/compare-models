from __future__ import annotations

from compare_models.ranker.artifact import dot
from compare_models.ranker.features import (
    FEATURE_NAMES,
    candidate_features,
    feature_vector,
    heuristic_score_for_model,
)


def sigmoid(x: float) -> float:
    return 1 / (1 + __import__("math").exp(-x))


def score_candidate(ctx: dict, artifact: dict) -> dict:
    vector = feature_vector(ctx)
    raw = dot(artifact["coefficients"], vector)
    return {"ml_score": raw, "ml_confidence": sigmoid(raw), "vector": vector}


def top_attributions(vector: list[float], coefficients: list[float], limit: int = 4) -> list:
    items = []
    for i in range(len(FEATURE_NAMES)):
        contrib = coefficients[i + 1] * vector[i]
        if abs(contrib) < 1e-6:
            continue
        items.append({"feature": FEATURE_NAMES[i], "contribution": contrib})
    items.sort(key=lambda x: abs(x["contribution"]), reverse=True)
    return items[:limit]


def rank_with_ml(
    *, models, task, evidence, weights, prompt_len, artifact, heuristic_ranking=None
) -> list:
    heuristic_by_id = {r["id"]: r["score"] for r in (heuristic_ranking or [])}
    rows = []
    for m in models:
        if m.get("status") != "pass":
            continue
        h = heuristic_by_id.get(m["id"])
        if h is None:
            h = heuristic_score_for_model(m, task, evidence, weights)
        ctx = candidate_features(
            model=m,
            task=task,
            weights=weights,
            prompt_len=prompt_len,
            evidence=evidence,
            heuristic_score=h,
        )
        scored = score_candidate(ctx, artifact)
        rows.append(
            {
                "id": m["id"],
                "ml_score": scored["ml_score"],
                "ml_confidence": scored["ml_confidence"],
                "heuristic_score": h,
                "attributions": top_attributions(scored["vector"], artifact["coefficients"]),
            }
        )
    rows.sort(key=lambda r: (-r["ml_score"], r["id"]))
    return rows


def blend_hybrid(heuristic_rows: list, ml_rows: list, alpha: float = 0.6) -> list:
    ml_map = {r["id"]: r for r in ml_rows}
    out = []
    for h in heuristic_rows:
        m = ml_map.get(h["id"])
        h_norm = h["score"] if h["score"] is not None else 0
        ml = m["ml_score"] if m else 0
        blend = alpha * ml + (1 - alpha) * h_norm
        out.append(
            {
                **h,
                "score": blend,
                "ml_score": m["ml_score"] if m else None,
                "ml_confidence": m["ml_confidence"] if m else None,
                "feature_attribution_top": m["attributions"] if m else [],
                "ranking_method": "hybrid",
                "fallback_used": False,
            }
        )
    out.sort(key=lambda a: (-(a["score"] if a["score"] is not None else -1), a["id"]))
    return out