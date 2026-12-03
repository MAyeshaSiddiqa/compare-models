# Learning-to-Rank Rollout and Evaluation

## Modes (`RANKER_MODE`)
- `heuristic` (default): existing weighted evidence scorer.
- `hybrid`: 60% ML dot-product score + 40% heuristic composite.
- `ml`: artifact-only ranking (falls back to heuristic when artifact missing).

## Artifact (`RANKER_ARTIFACT`)
JSON v1 with `featureNames`, `coefficients` (bias + weights), `trainedAt`, and offline `metrics`.

Train locally:

    node train_ranker.mjs
    RANKER_ARTIFACT=data/ranker-artifact.json RANKER_MODE=hybrid node server.mjs

Build a training set from SQLite compare runs + feedback:

    node build_training_set.mjs
    TRAINING_SET=training_set.json node train_ranker.mjs

## Acceptance gates (offline)
Run:

    node eval_ranker.mjs

- **NDCG@3** on preset prompt families must be `>=` heuristic baseline (`minGain: 0` initially).
- **Determinism**: identical inputs + artifact ⇒ identical ranking (covered in tests).
- **Fallback**: `RANKER_MODE=ml` without artifact marks `fallback_used` and keeps heuristic order semantics.

## Promotion path
1. `heuristic` in production until artifact trained on project data.
2. `hybrid` in staging after `eval_ranker.mjs` passes.
3. `ml` after stability window and reviewer sign-off.

Phase 2 (not enabled by default): contextual bandit exploration on top-3 with epsilon cap and ineligible-model guardrails.