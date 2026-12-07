from __future__ import annotations

import json
import math
import sqlite3
from pathlib import Path

from compare_models.engine import PRESETS, fixture_catalog, recommend, replay_evidence
from compare_models.ranker.features import heuristic_score_for_model, model_evidence_stats

ACCEPTANCE = {
    "minNdcgGain": 0,
    "minHeldoutNdcgGain": 0,
    "hybridWinnerTop1MinRateAgainstHeuristic": 1,
    "hybridSuccessAt3MinVsHeuristic": 1,
    "costPriorityNoRegression": True,
}

COST_WEIGHTS = [0, 100, 0]
QUALITY_WEIGHTS = [100, 0, 0]
SUGGEST_K = 3


def ndcg_at_k(ranking, relevance, k=3) -> float:
    rel_map = {r["id"]: r["rel"] for r in relevance}
    dcg = sum((rel_map.get(r["id"], 0) / math.log2(i + 2)) for i, r in enumerate(ranking[:k]))
    ideal = sorted(relevance, key=lambda r: -r["rel"])[:k]
    idcg = sum(r["rel"] / math.log2(i + 2) for i, r in enumerate(ideal))
    return dcg / idcg if idcg else 0


def relevance_from_heuristic(models, task, evidence):
    ranked = recommend(models, task, evidence, QUALITY_WEIGHTS, {"rankerMode": "heuristic"})
    n = len(ranked)
    return [{"id": r["id"], "rel": (n - i) / n} for i, r in enumerate(ranked)]


def proxy_winner_for_preset(preset, models, evidence):
    if preset["task"] == "workflow":
        best, best_passes = None, -1
        for m in models:
            stats = model_evidence_stats(m["id"], evidence)
            if stats["passes"] > best_passes or (stats["passes"] == best_passes and best and m["id"] < best):
                best_passes = stats["passes"]
                best = m["id"]
        return best
    ranked = recommend(
        models,
        preset["task"],
        evidence,
        QUALITY_WEIGHTS,
        {"rankerMode": "heuristic", "promptLen": len(preset["prompt"])},
    )
    return ranked[0]["id"] if ranked else None


def winner_alignment(ranking, winner_id, k=3):
    if not winner_id:
        return {"top1_hit": False, "success_at_3": False}
    top_k = {r["id"] for r in ranking[:k]}
    return {"top1_hit": ranking[0]["id"] == winner_id if ranking else False, "success_at_3": winner_id in top_k}


def estimate_cost_usd(model):
    if not all(isinstance(model.get(k), (int, float)) for k in ("input", "output", "tokens")):
        return None
    return (model["tokens"] * model["input"] + 512 * model["output"]) / 1e6


def cost_utility_score(model):
    cost = estimate_cost_usd(model)
    return None if cost is None else 1 / (1 + cost / 0.01)


def cost_priority_metrics(ranking, models):
    top = ranking[0] if ranking else None
    model = next((m for m in models if m["id"] == top["id"]), None) if top else None
    cost = estimate_cost_usd(model) if model else None
    return {"top1_id": top["id"] if top else None, "top1_cost_usd": cost, "top1_utility": cost_utility_score(model) if model else None}


def split_held_out_presets(held_out_tasks):
    held = set(held_out_tasks or [])
    train, test = [], []
    for p in PRESETS:
        (test if p["task"] in held else train).append(p)
    if not test:
        test = list(PRESETS)
    return train, test


def evaluate_ranker(
    *, artifact, models, evidence, presets_list=None, held_out_tasks=None, feedback_cases=None
) -> dict:
    presets_list = presets_list or PRESETS
    feedback_cases = feedback_cases or []
    modes = ["heuristic", "ml", "hybrid"]
    ndcg = {"all": {}, "heldout": {}}
    winner = {
        "proxy": {m: None for m in modes},
        "feedback": {"count": len(feedback_cases), **{m: None for m in modes}},
    }
    cost = {"weights": COST_WEIGHTS, "heuristic": None, "hybrid": None}

    for mode in modes:
        all_sum, top1, at3, n = 0, 0, 0, 0
        _, test = split_held_out_presets(held_out_tasks or ["incident"])
        for preset in presets_list:
            rel = relevance_from_heuristic(models, preset["task"], evidence)
            ranked = recommend(
                models,
                preset["task"],
                evidence,
                QUALITY_WEIGHTS,
                {"rankerMode": mode, "ranker": artifact, "promptLen": len(preset["prompt"])},
            )
            all_sum += ndcg_at_k(ranked, rel, SUGGEST_K)
            winner_id = proxy_winner_for_preset(preset, models, evidence)
            align = winner_alignment(ranked, winner_id, SUGGEST_K)
            top1 += 1 if align["top1_hit"] else 0
            at3 += 1 if align["success_at_3"] else 0
            n += 1
        ndcg["all"][mode] = all_sum / len(presets_list)
        h_sum = 0
        for preset in test:
            rel = relevance_from_heuristic(models, preset["task"], evidence)
            ranked = recommend(
                models,
                preset["task"],
                evidence,
                QUALITY_WEIGHTS,
                {"rankerMode": mode, "ranker": artifact, "promptLen": len(preset["prompt"])},
            )
            h_sum += ndcg_at_k(ranked, rel, SUGGEST_K)
        ndcg["heldout"][mode] = {
            "ndcg3": h_sum / len(test),
            "tasks": list({p["task"] for p in test}),
            "fold_size": len(test),
        }
        winner["proxy"][mode] = {
            "top1_hit_rate": top1 / n if n else 0,
            "success_at_3_rate": at3 / n if n else 0,
            "samples": n,
        }

    if feedback_cases:
        fb_top1 = {m: 0 for m in modes}
        fb_at3 = {m: 0 for m in modes}
        for fb in feedback_cases:
            scoped = [m for m in models if m["id"] in fb["models"] and m.get("status") == "pass"]
            if len(scoped) < 2:
                continue
            plen = fb.get("prompt_len") or 400
            for mode in modes:
                ranked = recommend(
                    scoped,
                    fb["task"],
                    evidence,
                    fb["weights"],
                    {"rankerMode": mode, "ranker": artifact, "promptLen": plen},
                )
                align = winner_alignment(ranked, fb["winner"], SUGGEST_K)
                fb_top1[mode] += 1 if align["top1_hit"] else 0
                fb_at3[mode] += 1 if align["success_at_3"] else 0
        for mode in modes:
            winner["feedback"][mode] = {
                "top1_hit_rate": fb_top1[mode] / len(feedback_cases),
                "success_at_3_rate": fb_at3[mode] / len(feedback_cases),
            }

    for mode in ("heuristic", "hybrid"):
        ranked = recommend(
            models,
            "general",
            evidence,
            COST_WEIGHTS,
            {"rankerMode": mode, "ranker": artifact, "promptLen": 800},
        )
        cost[mode] = cost_priority_metrics(ranked, models)

    checks = {
        "ndcg3_ml_not_worse": ndcg["all"]["ml"] >= ndcg["all"]["heuristic"] + ACCEPTANCE["minNdcgGain"],
        "ndcg3_hybrid_not_worse": ndcg["all"]["hybrid"] >= ndcg["all"]["heuristic"] + ACCEPTANCE["minNdcgGain"],
        "heldout_ml_not_worse": ndcg["heldout"]["ml"]["ndcg3"]
        >= ndcg["heldout"]["heuristic"]["ndcg3"] + ACCEPTANCE["minHeldoutNdcgGain"],
        "heldout_hybrid_not_worse": ndcg["heldout"]["hybrid"]["ndcg3"]
        >= ndcg["heldout"]["heuristic"]["ndcg3"] + ACCEPTANCE["minHeldoutNdcgGain"],
        "hybrid_proxy_top1_vs_heuristic": winner["proxy"]["hybrid"]["top1_hit_rate"]
        >= winner["proxy"]["heuristic"]["top1_hit_rate"] * ACCEPTANCE["hybridWinnerTop1MinRateAgainstHeuristic"],
        "hybrid_proxy_success_at_3_vs_heuristic": winner["proxy"]["hybrid"]["success_at_3_rate"]
        >= winner["proxy"]["heuristic"]["success_at_3_rate"] * ACCEPTANCE["hybridSuccessAt3MinVsHeuristic"],
        "cost_priority_no_regression": (
            not ACCEPTANCE["costPriorityNoRegression"]
            or (
                cost["hybrid"]["top1_utility"] is not None
                and cost["heuristic"]["top1_utility"] is not None
                and cost["hybrid"]["top1_utility"] >= cost["heuristic"]["top1_utility"]
            )
            or (cost["hybrid"]["top1_cost_usd"] or float("inf"))
            <= (cost["heuristic"]["top1_cost_usd"] or float("inf"))
        ),
    }
    if feedback_cases:
        checks["feedback_hybrid_top1_vs_heuristic"] = (
            winner["feedback"]["hybrid"]["top1_hit_rate"] >= winner["feedback"]["heuristic"]["top1_hit_rate"]
        )

    return {
        "acceptance": {"pass": all(checks.values()), "checks": checks},
        "ndcg3": ndcg,
        "winner_alignment": winner,
        "cost_priority": cost,
        "rollout": {"heuristic": "baseline", "hybrid": "default_staging", "ml": "reviewer_signoff"},
    }


def load_feedback_cases(data_dir: str | None) -> list:
    if not data_dir:
        return []
    db_path = Path(data_dir) / "records.sqlite"
    if not db_path.is_file():
        return []
    from compare_models.ranker.schema import validate_compare_run, validate_feedback_payload

    db = sqlite3.connect(db_path)
    try:
        rows = db.execute("SELECT kind, payload FROM comparison_records").fetchall()
    finally:
        db.close()
    runs = [
        json.loads(payload)
        for kind, payload in rows
        if kind == "/api/compare-run" and validate_compare_run(json.loads(payload))
    ]
    feedback_by_run = {}
    for kind, payload in rows:
        if kind != "/api/feedback" or not validate_feedback_payload(payload):
            continue
        p = json.loads(payload)
        feedback_by_run[p["run"]] = p
    cases = []
    for run in runs:
        fb = feedback_by_run.get(run["run"])
        if not fb or fb.get("choice") in ("abstain", "tie"):
            continue
        if fb["choice"] not in run["models"]:
            continue
        cases.append(
            {
                "task": run["task"],
                "weights": run["weights"],
                "prompt_len": run["prompt_len"],
                "winner": fb["choice"],
                "models": run["models"],
            }
        )
    return cases


def main(argv: list[str] | None = None) -> int:
    import os
    import sys

    from compare_models.ranker.artifact import load_ranker_artifact

    artifact = load_ranker_artifact(os.environ.get("RANKER_ARTIFACT", "data/ranker-artifact.json"))
    if not artifact:
        print("No artifact", file=sys.stderr)
        return 1
    models = [{**m, "status": "pass", "tokens": 800, "input": 0.25, "output": 0.8} for m in fixture_catalog]
    held_out = [t.strip() for t in os.environ.get("HELD_OUT_TASKS", "incident").split(",") if t.strip()]
    feedback = load_feedback_cases(os.environ.get("DATA_DIR", "./data"))
    report = evaluate_ranker(
        artifact=artifact,
        models=models,
        evidence=replay_evidence(),
        held_out_tasks=held_out,
        feedback_cases=feedback,
    )
    print(json.dumps(report, indent=2))
    return 0 if report["acceptance"]["pass"] else 2


if __name__ == "__main__":
    raise SystemExit(main())