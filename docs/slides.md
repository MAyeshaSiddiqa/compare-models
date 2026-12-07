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
- Pick my models or **Suggest models** shortlist (top-3 preselect).
- **Why these models**: heuristic breakdown + hybrid LTR rationale (*ML blend applied*).
- Streaming side-by-side outputs with per-model statuses.
- Compare-run and feedback capture for offline ranker retraining.

---

## Slide 4 - Architecture
- Single Node service + SPA frontend.
- **Hybrid ranker**: heuristic gate + optional LTR artifact (`ranker/`).
- Live mode integrated with DigitalOcean Inference API.
- Replay mode for deterministic demos/tests.
- Structured logs, trace IDs, CI train/eval on deploy.

---

## Slide 5 - Reliability and Safety
- Bounded worker pool and admission limits.
- Per-model timeouts and cancellation handling.
- Transient-failure retries with backoff + jitter.
- Classified failures: timeout/rate-limited/network/upstream/canceled.

---

## Slide 6 - Recommendation Approach
- Eligibility gate first (access, modality, context, token budget).
- **Layer 1**: weighted heuristic (quality, cost, speed; unmeasured explicit).
- **Layer 2**: pairwise LTR (blended evidence + feedback labels); default **hybrid** 60/40.
- Explainability preserved: attributions + `fallback_used` if artifact missing.

---

## Slide 7 - Tradeoffs
- Hybrid balances learned ordering with inspectable heuristic guardrails.
- Small bootstrap training set until real compare/feedback volume.
- Docs/catalog + SQLite/Postgres kept simple for take-home scope.

---

## Slide 8 - Roadmap
- **Now**: production compare-run logging, CI eval gates, Docker hybrid default.
- **Near**: more evidence suites, calibrated confidence, weekly retrain.
- **Later**: policy routing, enterprise governance, optional bandit exploration.

---

## Slide 9 - Demo Path
- Run tests: `python -m pytest tests/test_backend.py -q`
- Hybrid locally: `RANKER_MODE=hybrid RANKER_ARTIFACT=data/ranker-artifact.json python -m compare_models`
- Open `http://localhost:8080` → **Suggest models** → inspect **Why these models**
- Ops: `python train_ranker.py` → `python eval_ranker.py` (see [ranker-rollout.md](ranker-rollout.md))