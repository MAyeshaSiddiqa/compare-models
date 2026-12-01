# Interview Notes: Design Choices, Tradeoffs, and Roadmap

## Problem Framing
Customers face model-selection uncertainty ("Model FOMO"): they want confidence they picked an appropriate model for a prompt without manually testing many options. This PoC focuses on fast side-by-side comparisons, lightweight recommendation guidance, and explicit visibility into quality/cost/latency signals.

## What This PoC Demonstrates
- A reviewer can run the same prompt across multiple eligible models and inspect streamed outputs, latency, and cost signals in one view.
- The system provides explainable suggestions (not black-box picks) and marks where evidence is measured vs unmeasured.
- Operational guardrails are explicit: bounded concurrency, per-model timeouts, transient retries, and structured failure reasons.

## Why This PoC Architecture
- **Single Node service with streaming NDJSON**: minimal operational complexity while still supporting low-latency incremental rendering and per-model lifecycle events.
- **Dual mode (fixture + live)**: deterministic replay for reliable demos/tests plus real provider calls for realism.
- **Eligibility gate before dispatch**: prevents obviously invalid runs (access/context/token bounds) and avoids unnecessary spend.
- **Pool-based bounded concurrency**: protects service stability and avoids a slow model blocking all comparisons.

## Key Design Choices and Tradeoffs

### 1) Streaming and Partial Results
- **Choice**: stream per-model deltas/results instead of waiting for all models.
- **Benefit**: faster perceived performance and usable partial outcomes under failures.
- **Tradeoff**: more frontend state complexity (interleaved events, interrupted runs, per-model status transitions).

### 2) Bounded Retry for Live Inference
- **Choice**: retry transient failures (rate limits, network, 5xx class) with capped exponential backoff + jitter.
- **Benefit**: improves robustness against temporary provider instability.
- **Tradeoff**: slight increase in tail latency; mitigated by strict per-model timeout budget.

### 3) Explainable Recommendation Signal
- **Choice**: expose quality/cost/speed weighting with explicit "measured vs unmeasured" behavior.
- **Benefit**: users understand why a model is suggested and where evidence is weak.
- **Tradeoff**: recommendation quality depends on evidence freshness and suite coverage; unknowns are surfaced rather than hidden.
- **Implementation detail**: the UI now renders a deterministic **Why these models** panel using structured explanation fields (constraint pass, evidence coverage, signal breakdown, weight impact, rank reason).

### 4) Catalog Source Strategy
- **Choice**: parse public DigitalOcean docs for model/pricing context at startup, with static fallback.
- **Benefit**: better realism than a fixed local list and no manual sync burden.
- **Tradeoff**: docs format drift can break parsing; fallback metadata is surfaced in config/UI.

### 5) Persistence and Privacy
- **Choice**: persist feedback/preferences and model requests, not raw prompt/output content.
- **Benefit**: lowers data sensitivity while preserving enough signal for product learning.
- **Tradeoff**: reduced ability to do deep qualitative offline analysis without additional consent pathways.

## Reliability and Observability in This Iteration
- Per-run trace IDs included in stream start events and server logs.
- Structured JSON lifecycle logs for start, per-model completion/failure, and done.
- Failure classification (`timeout`, `rate_limited`, `network_error`, `upstream_error`, `canceled`) for clearer user messaging and operator triage.
- Config metadata includes catalog source/fallback status and operational limits.
- Recommendation payloads include deterministic explanation metadata that is visible in UI and export JSON for reviewer traceability.

## Why These Choices Fit a Time-Boxed PoC
- They increase confidence without adding heavy infrastructure dependencies.
- They make behavior debuggable during demos and screening review.
- They preserve a straightforward path from prototype to production service decomposition.

## Known Limitations
- Recommendation confidence is still heuristic, not statistically calibrated.
- Evidence suite is intentionally small; it demonstrates mechanism, not full production validity.
- No multi-tenant authorization model yet (single reviewer credential pattern in PoC).
- No long-term telemetry warehouse or experiment analysis pipeline.

## Longer-Term Product Roadmap

### Phase 1 (0-4 Weeks): Safer Decision Support
- Expand benchmark suites by prompt family and risk class.
- Add confidence intervals and "insufficient evidence" handling to rankings.
- Enforce evidence freshness windows and stale-data warnings.

### Phase 2 (1-3 Months): Product Learning Loop
- Add anonymized outcome analytics (acceptance, tie rate, follow-up correction rate).
- Learn recommendation policy by prompt cluster and user objective.
- Run controlled experiments vs baselines (cost-first, latency-first, fixed shortlist).

### Phase 3 (3-6 Months): Production Routing Capability
- Add policy-driven recommendations (budget ceilings, latency SLOs, compliance constraints).
- Introduce shadow comparisons and safe rollout controls.
- Support team-scoped governance and auditability for enterprise usage.

## What I Would Build Next With More Time
- Confidence-calibrated ranking model trained on offline eval + human preference data.
- Better multimodal task support and modality-aware eligibility/ranking.
- First-class observability dashboards for run health, provider reliability, and recommendation outcomes.

## Explicit Out-of-Scope for This Pass
- Full experimentation backend and long-horizon analytics store.
- Multi-tenant authorization and enterprise policy administration.
- Online-learning recommendation updates in production traffic.
