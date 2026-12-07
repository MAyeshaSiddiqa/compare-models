# CI/CD and deployment

## Pipeline (`Validate and deploy`)

Triggered on pull requests and pushes to `main`.

### Test job
1. `python -m pytest tests/test_backend.py -q`
2. `python train_ranker.py` then `python eval_ranker.py` (NDCG@3, held-out fold, proxy/feedback winner alignment, cost-priority regression gate)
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
| `PORT` | `8080` |
| `RANKER_MODE` | `hybrid` |
| `RANKER_ARTIFACT` | `/app/data/ranker-artifact.json` |
| `MODEL_CATALOG_SOURCE` | `static` (fixture catalog at build; live deploy should override or load docs) |

## Local parity

```bash
python -m pytest tests/test_backend.py -q
python train_ranker.py && python eval_ranker.py
docker build -t model-trial .
```