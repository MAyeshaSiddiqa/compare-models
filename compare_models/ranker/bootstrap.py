from __future__ import annotations

"""Offline ranker training helpers (bootstrap artifact for fixture mode)."""

from compare_models.engine import fixture_catalog, replay_evidence, task_of
from compare_models.ranker.artifact import ARTIFACT_VERSION, create_artifact
from compare_models.ranker.features import (
    candidate_features,
    diff_features,
    feature_vector,
    heuristic_score_for_model,
)


def build_evidence_pairs(models, task, evidence, weights, prompt_len) -> list:
    eligible = [m for m in models if m.get("status") == "pass"]
    scored = []
    for m in eligible:
        h = heuristic_score_for_model(m, task, evidence, weights)
        q = h if h is not None else candidate_features(
            model=m,
            task=task,
            weights=weights,
            prompt_len=prompt_len,
            evidence=evidence,
            heuristic_score=0,
        )["evidence_quality"]
        scored.append({"id": m["id"], "q": q})
    pairs = []
    for i in range(len(scored)):
        for j in range(i + 1, len(scored)):
            better, worse = (
                (scored[i], scored[j])
                if scored[i]["q"] >= scored[j]["q"]
                else (scored[j], scored[i])
            )
            if abs(better["q"] - worse["q"]) < 1e-4:
                continue
            am = next(m for m in eligible if m["id"] == better["id"])
            bm = next(m for m in eligible if m["id"] == worse["id"])
            fa = feature_vector(
                candidate_features(
                    model=am,
                    task=task,
                    weights=weights,
                    prompt_len=prompt_len,
                    evidence=evidence,
                    heuristic_score=next(s["q"] for s in scored if s["id"] == am["id"]),
                )
            )
            fb = feature_vector(
                candidate_features(
                    model=bm,
                    task=task,
                    weights=weights,
                    prompt_len=prompt_len,
                    evidence=evidence,
                    heuristic_score=next(s["q"] for s in scored if s["id"] == bm["id"]),
                )
            )
            pairs.append(
                {
                    "diff": diff_features(fa, fb),
                    "label": 1,
                    "weight": 0.55,
                    "source": "evidence",
                    "group": f"{task}|{','.join(str(w) for w in weights)}",
                }
            )
    return pairs


def train_logistic_pairwise(pairs, *, epochs=400, lr=0.08, l2=0.02, dim=None) -> list[float]:
    d = dim if dim is not None else (len(pairs[0]["diff"]) if pairs else 0)
    w = [0.0] * (d + 1)
    for _ in range(epochs):
        for p in pairs:
            x = p["diff"]
            z = w[0] + sum(w[i + 1] * x[i] for i in range(d))
            pred = 1 / (1 + __import__("math").exp(-z))
            err = (pred - p["label"]) * p["weight"]
            w[0] -= lr * err
            for i in range(d):
                w[i + 1] -= lr * (err * x[i] + l2 * w[i + 1])
    return w


def train_ranker_from_pairs(pairs, metrics=None) -> dict:
    if not pairs:
        raise ValueError("No training pairs")
    dim = len(pairs[0]["diff"])
    coef = train_logistic_pairwise(pairs, dim=dim)
    return create_artifact(
        coefficients=coef,
        metrics={**(metrics or {}), "pairs": len(pairs), "version": ARTIFACT_VERSION},
    )


def synthetic_training_bundle() -> dict:
    models = [{**m, "status": "pass", "tokens": 900, "input": 0.25, "output": 0.8} for m in fixture_catalog]
    evidence = replay_evidence()
    pairs = []
    prompts = [
        "Create a workflow JSON urgent production_outage",
        "Turn this activity log into a guide for Settings Members",
        "deployment checkout errors hypothesis timeout",
    ]
    for prompt in prompts:
        task = task_of(prompt)
        weights = [100, 0, 0]
        pairs.extend(build_evidence_pairs(models, task, evidence, weights, len(prompt.encode("utf-8"))))
    return train_ranker_from_pairs(pairs, {"bootstrap": "replay", "ndcg3": None})