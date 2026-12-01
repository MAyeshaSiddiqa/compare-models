# Compare Models - Interview Slide Deck (Markdown)

Use this as speaker notes or convert to your preferred slide tool.

---

## Slide 1 - Problem
- Customers face model-selection uncertainty ("Model FOMO").
- Choosing one model without comparison risks quality, cost, or latency mismatch.
- Goal: make model selection evidence-driven and fast.

---

## Slide 2 - PoC Goal
- Compare multiple models for the same prompt in one workflow.
- Show combined view of outputs + practical decision signals.
- Keep design production-aware while time-boxed.

---

## Slide 3 - User Experience
- Prompt input and model eligibility checks.
- Pick my models or Suggest models shortlist.
- Deterministic "Why these models" evidence panel explains ranking under current weights.
- Streaming side-by-side outputs with per-model statuses.
- Optional feedback capture for learning loop.

---

## Slide 4 - Architecture
- Single Node service + SPA frontend.
- Live mode integrated with DigitalOcean Inference API.
- Replay mode for deterministic demos/tests.
- Structured logs and trace IDs for operability.

---

## Slide 5 - Reliability and Safety
- Bounded worker pool and admission limits.
- Per-model timeouts and cancellation handling.
- Transient-failure retries with backoff + jitter.
- Classified failures: timeout/rate-limited/network/upstream/canceled.

---

## Slide 6 - Recommendation Approach
- Eligibility gate first (access, modality, context, token budget).
- Weighted ranking across quality, cost, and speed.
- Explicit measured vs unmeasured evidence to avoid false confidence.

---

## Slide 7 - Tradeoffs
- Chose transparency and debuggability over heavy ML complexity.
- Small evidence suite supports explainability, not full statistical certainty.
- Limited scope for take-home; roadmap covers scale-up path.

---

## Slide 8 - Roadmap
- Phase 1: stronger benchmark coverage + confidence-aware ranking.
- Phase 2: feedback-driven policy learning and controlled experiments.
- Phase 3: policy-based routing and enterprise governance controls.

---

## Slide 9 - Demo Path
- Run tests: `node --test test.mjs`
- Start app: `node server.mjs`
- Open `http://localhost:8080`
- Compare 2+ models on default preset, then in Suggest models mode.
