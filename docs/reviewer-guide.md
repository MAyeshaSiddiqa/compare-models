# Reviewer Guide

This guide is intended for interview reviewers so the project can be evaluated quickly.

## What To Review First
- Product and tradeoffs: [interview-notes.md](interview-notes.md)
- System architecture: [hld.md](hld.md)
- Request/response behavior and internals: [lld.md](lld.md)
- **Learning-to-rank rollout and evaluation**: [ranker-rollout.md](ranker-rollout.md)
- **CI/CD and deploy defaults**: [ci-cd.md](ci-cd.md)
- Presentation source (LaTeX-style beamer markdown): [presentation.md](presentation.md)
- Slide headlines only: [slides.md](slides.md)

## Presentation Build (Optional)
If you want a PDF version of the deck:

```bash
pandoc docs/presentation.md -t beamer -o docs/presentation.pdf
```

## Fast Local Run (Replay Mode)
1. Python 3.9+.
2. Run:
   - `python -m pip install -r requirements.txt`
   - `python -m pytest tests/test_backend.py -q`
   - `python train_ranker.py` (optional; server also works heuristic-only)
   - `export MODEL_CATALOG_SOURCE=static`
   - `RANKER_MODE=hybrid RANKER_ARTIFACT=data/ranker-artifact.json python -m compare_models`
3. Open `http://localhost:8080`.
4. Click **Suggest models** and review **Why these models** (look for *ML blend applied*).
5. Select 2+ models, then run comparison.

Replay mode is deterministic and requires no inference key. `GET /api/config` should show `ranking.mode: hybrid` when artifact loads.

## Live Mode Run (Optional)
1. Export:
   - `DO_INFERENCE_KEY=<your_key>`
   - `REVIEW_PASSWORD=<your_password>`
2. Run `python -m compare_models`.
3. Open app and authenticate as `reviewer` with `REVIEW_PASSWORD`.

Live mode uses DigitalOcean Inference and incurs billable provider usage.

## Suggested Evaluation Checklist
- **UX clarity**: Can users understand recommendation confidence and failure reasons?
- **LTR behavior**: Does hybrid suggest differ from pure heuristic when weights emphasize cost? Does fallback work without artifact?
- **Offline quality**: Does `python eval_ranker.py` pass (NDCG, held-out, winner proxy, cost regression)?
- **Reliability**: Are partial failures isolated? Do retries/timeouts behave safely?
- **Observability**: Are trace IDs and structured logs available for debugging?
- **Pragmatism**: Are tradeoffs explicit for PoC scope and production evolution?

## Public Repository Notes
- No secrets are committed; runtime credentials are environment-only.
- Feedback persistence intentionally excludes raw prompt/output content.
- The PoC prioritizes clarity and debuggability over full production hardening.
