# High-Level Design (HLD)

## Objective
Help users reduce model-selection uncertainty by comparing multiple model outputs for the same prompt and surfacing quality/cost/latency guidance.

## System Overview

```mermaid
flowchart LR
  user[Reviewer/User Browser] --> ui[Single-Page UI]
  ui --> api[Python FastAPI Service]
  api --> engine[Engine + Ranker]
  engine --> heuristic[Heuristic scorer]
  engine --> ltr[LTR artifact scorer]
  api --> infer[DigitalOcean Inference API]
  api --> catalog[Docs-Based Catalog Loader]
  api --> store[(SQLite or Postgres)]
  api --> logs[Structured JSON Logs]
  evidence[(evidence.json)] --> train[Offline train/eval]
  store --> train
  train --> ltr
```

## Main Components
- **Frontend (`public/`)**
  - Prompt entry, model selection, recommendation toggles, streaming result cards.
  - Displays run health (trace, mode, capacity), failure reasons, and metadata badges.
- **API Service (`compare_models/server.py`)**
  - Serves static app files and JSON/NDJSON endpoints.
  - Enforces request validation, admission/capacity limits, and cancellation handling.
- **Model/Ranking Engine (`compare_models/engine.py` + `compare_models/ranker/`)**
  - Eligibility checks (access, context, token budget, text capability).
  - **Heuristic** composite: quality/cost/latency with explicit unmeasured handling.
  - **Learning-to-rank**: pairwise-trained linear model (`train_ranker.py`); default deploy mode **hybrid** (60% LTR + 40% heuristic) with heuristic-only fallback if artifact missing.
  - Live generation adapter with bounded transient retries.
- **Offline ML pipeline** (`build_training_set.py`, `train_ranker.py`, `eval_ranker.py`)
  - Blended labels from workflow evidence + compare feedback; CI gates on NDCG, winner alignment, and cost-priority regression (see [ranker-rollout.md](ranker-rollout.md)).
- **Persistence (`compare_models/records.py`)**
  - Idempotent writes for model requests, opt-in feedback, and anonymous **compare-run** rows used for LTR training joins.

## External Integrations
- **DigitalOcean Inference** (`/v1/models`, `/v1/chat/completions`) for live model calls.
- **DigitalOcean docs pages** for startup catalog/profile snapshot (with static fallback).

## Key Runtime Flows
1. **Inspect flow**
   - UI submits prompt + weights.
   - API computes eligible models and ranking.
   - UI renders candidates and recommendation rationale.
2. **Compare flow**
   - UI submits selected model IDs.
   - API streams lifecycle events (`start`, `dispatch`, `delta`, `result`, `failed`, `done`).
   - UI shows incremental text and per-model metrics.
3. **Feedback flow**
   - User optionally submits preference/ratings.
   - API writes idempotent record without raw prompt/output content.
4. **Ranker refresh flow (offline)**
   - Operator runs `build_training_set` → `train_ranker` → `eval_ranker`.
   - Container image bakes a bootstrap artifact at build time; live retrain uses project `DATA_DIR` + `EVIDENCE_FILE`.

## Non-Functional Priorities
- **Reliability**
  - Bounded worker pool, rate/start caps, per-model deadlines, retry only on transient failures.
- **Observability**
  - Run trace IDs + structured logs for run and per-model lifecycle.
- **Safety**
  - Auth required for live mode, input validation, CSP and origin checks.
- **Cost awareness**
  - Preflight eligibility and token-budget checks before dispatch.

## Deployment View
- Single container service (port 8080), suitable for DigitalOcean App Platform.
- Runtime secrets injected by environment variables.
- Optional managed Postgres for durable persistence.
- Default ranking env: `RANKER_MODE=hybrid`, `RANKER_ARTIFACT=/app/data/ranker-artifact.json` (see [ci-cd.md](ci-cd.md)).
