# Low-Level Design (LLD)

## Module Boundaries
- `server.mjs`
  - HTTP server, endpoint routing, auth checks, stream orchestration, capacity controls.
- `engine.mjs`
  - Catalog parsing/loading, eligibility logic, recommendation scoring, generation adapters.
- `records.mjs`
  - Idempotent persistence for requests and feedback payloads.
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

### `POST /api/compare`
Request:
- `prompt: string`
- `models: string[]` (2+ unique eligible model IDs)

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

## Reliability Behavior
- Per-model generation timeout via `AbortSignal.timeout`.
- Bounded transient retry for live calls:
  - Retries on rate-limit, network, and temporary upstream failure classes.
  - Exponential backoff with jitter and max attempts cap.
- Failure categories emitted to stream and logs:
  - `timeout`, `rate_limited`, `network_error`, `upstream_error`, `canceled`

## Data Model (Persistence)
- Logical record shape:
  - `id` (submission UUID)
  - `endpoint` (`/api/request` or `/api/feedback`)
  - `payload` (validated JSON body)
  - created timestamp
- Idempotent insert:
  - same ID + same payload accepted
  - same ID + different payload rejected (conflict)

## Frontend State Notes
- Selection mode is explicit (`Pick my models` vs `Suggest models`) using segmented controls.
- A dedicated **Why these models** panel renders explanation fields for top recommendations.
- Compare run state tracks:
  - per-model queue/start/result/failure
  - timing metrics
  - stream interruption handling
- Run health panel displays trace + capacity to aid debugging during review.
