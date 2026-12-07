# Low-Level Design (LLD)

## Module Boundaries
- `compare_models/server.py`
  - HTTP server, endpoint routing, auth checks, stream orchestration, capacity controls.
- `compare_models/engine.py`
  - Catalog parsing/loading, eligibility logic, heuristic + hybrid + ml `recommend`, generation adapters.
- `compare_models/ranker/`
  - `features.py`, `score.py`, `train.py`, `artifact.py`, `schema.py`, `bootstrap.py` — features, inference, training, compare-run schema.
- `train_ranker.py`, `build_training_set.py`, `eval_ranker.py`
  - Offline dataset build, artifact training, acceptance reporting (CLI wrappers under repo root).
- `compare_models/records.py`
  - Idempotent persistence for requests, feedback, and `/api/compare-run` LTR events.
- `public/app.js`
  - Client state machine for inspect/compare flows, NDJSON stream consumption.

## API Surface

### `GET /api/config`
Returns runtime mode and metadata:
- mode (`fixture` or `live`)
- presets
- counting method
- limits (concurrency/rate/timeout)
- reliability settings
- catalog metadata
- `ranking`: `mode`, `artifactLoaded`, `artifactVersion`, `trainedAt`, acceptance metadata

### `POST /api/inspect`
Request:
- `prompt: string`
- `weights: [quality, cost, speed]`

Response:
- `models[]` with eligibility status/reason and token estimate
- inferred `task`
- ranked recommendations with rationale and deterministic `explanation` payload:
  - `constraint_pass`
  - `evidence_coverage`
  - `signal_breakdown`
  - `weight_impact`
  - `rank_reason`
  - when LTR active: `ranking_method`, `ml_score`, `ml_confidence`, `feature_attribution_top`, `fallback_used`

### `POST /api/compare`
Request:
- `prompt: string`
- `models: string[]` (2+ unique eligible model IDs)
- optional `weights: [quality, cost, speed]` (stored for LTR training joins)
- optional `guided: boolean`, `ranking_ids: string[]` (suggest-mode context, no prompt text stored)

Response (NDJSON stream):
- `start` (run ID, trace ID, mode, capacity, settings)
- `dispatch` (queued model started)
- `delta` (incremental text)
- `result` (final model output + metrics)
- `failed` (classified error + message)
- `done` (run complete)

### `POST /api/request`
Persists requested missing model (`model`, `useCase`) with idempotent submission ID.

### `POST /api/feedback`
Persists opt-in ratings/preference (without prompt/output text) with idempotent submission ID.

## Recommendation Logic
- Eligibility requires:
  - model access verification
  - text capability
  - sufficient context window
  - token budget fit (`<=15000` input plus output reserve)
- Ranking combines:
  - quality signal from evidence where available
  - cost and speed transforms
  - user-provided weights
- Missing requested signal marks score as unmeasured.
- Optional learning-to-rank (`RANKER_MODE`, `RANKER_ARTIFACT`):
  - Pairwise logistic trainer (`train_ranker.py`) on blended evidence + feedback labels.
  - Feature vector includes context margin, cost, evidence quality/latency, task flags, weights, heuristic norm.
  - Inference in `recommend()` via `compare_models/ranker/score.py`; explanations add `ml_score`, `ml_confidence`, `feature_attribution_top`.
  - Rollout details: [ranker-rollout.md](ranker-rollout.md).

## LTR Training Data
- `POST /api/compare` persists anonymous `compare-run-v1` rows (`/api/compare-run`) keyed by run UUID.
- Payload: task, weights, guided flag, model IDs, optional `ranking_ids`, per-model outcomes (no prompt text).
- Feedback rows join on `payload.run` for pairwise preference construction (`build_training_set.py`).

## Reliability Behavior
- Per-model generation timeout via `AbortSignal.timeout`.
- Bounded transient retry for live calls:
  - Retries on rate-limit, network, and temporary upstream failure classes.
  - Exponential backoff with jitter and max attempts cap.
- Failure categories emitted to stream and logs:
  - `timeout`, `rate_limited`, `network_error`, `upstream_error`, `canceled`

## Data Model (Persistence)
- Logical record shape:
  - `id` (submission UUID, or compare **run** UUID for compare-run rows)
  - `endpoint` (`/api/request`, `/api/feedback`, or `/api/compare-run`)
  - `payload` (validated JSON body)
  - created timestamp
- Idempotent insert:
  - same ID + same payload accepted
  - same ID + different payload rejected (conflict)

## Frontend State Notes
- Selection mode is explicit (`Pick my models` vs `Suggest models`) using segmented controls.
- A dedicated **Why these models** panel renders explanation fields for top recommendations; hybrid mode appends **ML blend applied** to rank reason when active.
- Compare run state tracks:
  - per-model queue/start/result/failure
  - timing metrics
  - stream interruption handling
- Run health panel displays trace + capacity to aid debugging during review.
