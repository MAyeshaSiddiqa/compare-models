# High-Level Design (HLD)

## Objective
Help users reduce model-selection uncertainty by comparing multiple model outputs for the same prompt and surfacing quality/cost/latency guidance.

## System Overview

```mermaid
flowchart LR
  user[Reviewer/User Browser] --> ui[Single-Page UI]
  ui --> api[Node HTTP Service]
  api --> infer[DigitalOcean Inference API]
  api --> catalog[Docs-Based Catalog Loader]
  api --> store[(SQLite or Postgres)]
  api --> logs[Structured JSON Logs]
```

## Main Components
- **Frontend (`public/`)**
  - Prompt entry, model selection, recommendation toggles, streaming result cards.
  - Displays run health (trace, mode, capacity), failure reasons, and metadata badges.
- **API Service (`server.mjs`)**
  - Serves static app files and JSON/NDJSON endpoints.
  - Enforces request validation, admission/capacity limits, and cancellation handling.
- **Model/Ranking Engine (`engine.mjs`)**
  - Eligibility checks (access, context, token budget, text capability).
  - Recommendation scoring with quality/cost/latency signal weighting.
  - Live generation adapter with bounded transient retries.
- **Persistence (`records.mjs`)**
  - Idempotent write path for model requests and opt-in feedback records.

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
