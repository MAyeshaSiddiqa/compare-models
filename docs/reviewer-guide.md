# Reviewer Guide

This guide is intended for interview reviewers so the project can be evaluated quickly.

## What To Review First
- Product and tradeoffs: [interview-notes.md](interview-notes.md)
- System architecture: [hld.md](hld.md)
- Request/response behavior and internals: [lld.md](lld.md)
- Presentation source (LaTeX-style beamer markdown): [presentation.md](presentation.md)
- Slide headlines only: [slides.md](slides.md)

## Presentation Build (Optional)
If you want a PDF version of the deck:

```bash
pandoc docs/presentation.md -t beamer -o docs/presentation.pdf
```

## Fast Local Run (Replay Mode)
1. Use Node 22+.
2. Run:
   - `node --test test.mjs`
   - `node server.mjs`
3. Open `http://localhost:8080`.
4. Use default preset prompt, select 2+ models, then run comparison.

Replay mode is deterministic and requires no inference key.

## Live Mode Run (Optional)
1. Export:
   - `DO_INFERENCE_KEY=<your_key>`
   - `REVIEW_PASSWORD=<your_password>`
2. Run `node server.mjs`.
3. Open app and authenticate as `reviewer` with `REVIEW_PASSWORD`.

Live mode uses DigitalOcean Inference and incurs billable provider usage.

## Suggested Evaluation Checklist
- **UX clarity**: Can users understand recommendation confidence and failure reasons?
- **Reliability**: Are partial failures isolated? Do retries/timeouts behave safely?
- **Observability**: Are trace IDs and structured logs available for debugging?
- **Pragmatism**: Are tradeoffs explicit for PoC scope and production evolution?

## Public Repository Notes
- No secrets are committed; runtime credentials are environment-only.
- Feedback persistence intentionally excludes raw prompt/output content.
- The PoC prioritizes clarity and debuggability over full production hardening.
