# Learning-to-Rank Rollout and Evaluation

## Modes (`RANKER_MODE`)
- `heuristic`: weighted evidence scorer only (local dev without artifact).
- `hybrid` (**Docker/CI default**): 60% ML dot-product score + 40% heuristic composite.
- `ml`: artifact-only ranking (falls back to heuristic when artifact missing).

## Artifact (`RANKER_ARTIFACT`)
JSON v1 with `featureNames`, `coefficients` (bias + weights), `trainedAt`, and offline `metrics`.

Train locally:

    python train_ranker.py
    RANKER_ARTIFACT=data/ranker-artifact.json RANKER_MODE=hybrid python -m compare_models

Build a training set from SQLite compare runs + feedback:

    python build_training_set.py
    TRAINING_SET=training_set.json python train_ranker.py

## Acceptance gates (offline)
Run:

    python eval_ranker.py

Optional: `HELD_OUT_TASKS=incident` (comma-separated task tags) and `DATA_DIR=./data` for real feedback alignment.

Report sections:

- **NDCG@3 (all presets)** — `ml` and `hybrid` must be `>=` heuristic (`minNdcgGain: 0`).
- **NDCG@3 (held-out)** — default hold-out task `incident`; same non-regression gate on the fold.
- **Winner alignment (proxy)** — workflow uses best evidence pass count; other tasks use heuristic top-1; `hybrid` top-1 and Success@3 rates must match or beat heuristic.
- **Winner alignment (feedback)** — when SQLite has `/api/compare-run` + `/api/feedback` joins, compares modes on actual `choice`.
- **Cost-priority** — weights `[0,100,0]`; `hybrid` top-1 cost utility must not regress vs heuristic.
- **Determinism / fallback** — covered in `tests/test_backend.py`.

## Promotion path
1. `heuristic` in production until artifact trained on project data.
2. `hybrid` in staging after `eval_ranker.py` passes.
3. `ml` after stability window and reviewer sign-off.

Phase 2 (not enabled by default): contextual bandit exploration on top-3 with epsilon cap and ineligible-model guardrails.