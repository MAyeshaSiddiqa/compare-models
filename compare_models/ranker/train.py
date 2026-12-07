from __future__ import annotations

from compare_models.ranker.bootstrap import build_evidence_pairs
from compare_models.ranker.features import (
    candidate_features,
    diff_features,
    feature_vector,
    heuristic_score_for_model,
)
from compare_models.ranker.schema import prompt_family


def _confidence_from_ratings(ratings, loser_id: str, winner_id: str) -> float:
    ratings = ratings or []
    w = next((r for r in ratings if r.get("id") == winner_id), None)
    l = next((r for r in ratings if r.get("id") == loser_id), None)

    def score(r):
        parts = [r.get("correctness"), r.get("clarity")]
        parts = [v for v in parts if isinstance(v, int)]
        return sum(parts) / (len(parts) * 5) if parts else 0.5

    return 0.5 + 0.5 * max(0.0, score(w) - score(l))


def build_feedback_pairs(run: dict, prompt: str, feedback_by_run: dict) -> list:
    fb = feedback_by_run.get(run["run"])
    if not fb or fb.get("choice") in ("abstain", "tie"):
        return []
    winner = fb["choice"]
    losers = [mid for mid in run["models"] if mid != winner]
    task, weights, prompt_len = run["task"], run["weights"], run["prompt_len"]
    eligible = run.get("catalog_snapshot") or []
    evidence = run.get("evidence") or []
    wm = next((m for m in eligible if m.get("id") == winner), None)
    if not wm:
        return []
    w_vec = feature_vector(
        candidate_features(
            model=wm,
            task=task,
            weights=weights,
            prompt_len=prompt_len,
            evidence=evidence,
            heuristic_score=heuristic_score_for_model(wm, task, evidence, weights),
        )
    )
    pairs = []
    for mid in losers:
        m = next((x for x in eligible if x.get("id") == mid), None)
        if not m:
            continue
        conf = _confidence_from_ratings(fb.get("ratings"), mid, winner)
        o_vec = feature_vector(
            candidate_features(
                model=m,
                task=task,
                weights=weights,
                prompt_len=prompt_len,
                evidence=evidence,
                heuristic_score=heuristic_score_for_model(m, task, evidence, weights),
            )
        )
        pairs.append(
            {
                "diff": diff_features(w_vec, o_vec),
                "label": 1,
                "weight": 0.45 * conf,
                "source": "feedback",
                "group": prompt_family(prompt),
            }
        )
    return pairs


def bootstrap_pairs_from_replay() -> list:
    from compare_models.engine import fixture_catalog, replay_evidence

    evidence = replay_evidence()
    models = [{**m, "status": "pass", "tokens": 800, "input": 0.3, "output": 1.0} for m in fixture_catalog]
    pairs = []
    for preset in (
        {"task": "workflow", "weights": [100, 0, 0], "prompt_len": 400},
        {"task": "guide", "weights": [50, 50, 0], "prompt_len": 200},
        {"task": "incident", "weights": [0, 0, 100], "prompt_len": 180},
    ):
        pairs.extend(
            build_evidence_pairs(
                models, preset["task"], evidence, preset["weights"], preset["prompt_len"]
            )
        )
    return pairs


__all__ = ["build_feedback_pairs", "build_evidence_pairs", "bootstrap_pairs_from_replay"]