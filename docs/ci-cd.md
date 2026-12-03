# CI/CD and deployment

## Pipeline (`Validate and deploy`)

Triggered on pull requests and pushes to `main`.

### Test job
1. `node --test test.mjs`
2. `node train_ranker.mjs` then `node eval_ranker.mjs` (NDCG@3, held-out fold, proxy/feedback winner alignment, cost-priority regression gate)
3. `docker build` — image rebuilds the ranker artifact at build time and runs eval inside the image
4. Container smoke: health check, `/api/config` confirms `ranking.mode=hybrid` and `ranking.artifactLoaded=true`
5. Playwright fixture browser smoke (`tests/browser_smoke.py`)

### Deploy job (push to `main` only)
Requires repository variables `DO_APP_ID`, `DO_APP_URL` and secrets `DIGITALOCEAN_ACCESS_TOKEN`, `REVIEW_PASSWORD`.

1. Advance `release` branch to tested commit
2. DigitalOcean App Platform deployment via `doctl`
3. Verify deployment SHA, `/healthz`, and authenticated `/api/config` ranking metadata
4. Live billable smoke (`tests/live_smoke.py`) and artifact upload

## Container defaults

| Variable | Default in image |
|----------|------------------|
| `RANKER_MODE` | `hybrid` |
| `RANKER_ARTIFACT` | `/app/data/ranker-artifact.json` |

Override in App Platform if you promote to `ml` after review. Image rebuild retrains the bootstrap ranker unless you mount a custom artifact volume.

## Operator checklist before first deploy
- App listens on port **8080**, health path `/healthz`
- Set `REVIEW_PASSWORD` (required for live mode; config check uses basic auth on deploy)
- Optional live: `DO_INFERENCE_KEY`, `EVIDENCE_FILE`, `RECORD_STORE=postgres` + `PG*`