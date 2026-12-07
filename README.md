# Compare Models
A runnable Inference Engine comparison workbench for model-selection decisions.

## Python backend (recommended)
Python 3.9+ with a thin static UI in `public/` (`app.js` calls the same JSON / NDJSON API).

```bash
python3 -m pip install -r requirements.txt
python3 train_ranker.py data/ranker-artifact.json   # optional; fixture mode works without it
export MODEL_CATALOG_SOURCE=static                  # offline fixture catalog
python3 -m compare_models                           # or: python3 -m uvicorn compare_models.server:app --port 8080
python3 -m pytest tests/test_backend.py -q
python3 tests/browser_smoke.py                      # server must be running on :8080
```

One-shot E2E (pytest + server + Playwright): `bash scripts/run_python_e2e.sh`

## Node backend (legacy)
Node 22.13+ (or Node 24). No npm install required for replay or the core server.

    node --test test.mjs
    node server.mjs

Open http://localhost:8080. Start with the Workato-inspired ticket rule. Select at least two eligible models and run a comparison. Use **Pick my models** to choose models yourself or **Suggest models** to preselect recommended candidates for the prompt. Replay answers come from authored fixtures (no real-model performance or billing claims); live mode accepts arbitrary prompts and uses your inference key.

**Reproducibility note**
- Replay mode is fully reproducible with no secrets.
- Live integration is reproducible with credentials (`DO_INFERENCE_KEY` and `REVIEW_PASSWORD`).

Recommendations include a deterministic **Why these models** evidence panel that explains eligibility, measured versus unmeasured quality evidence, and how your selected quality/cost/speed weights influenced ordering. Optional learning-to-rank ranking uses `RANKER_MODE` (`heuristic`, `hybrid`, `ml`) and `RANKER_ARTIFACT` (see [ranker rollout](docs/ranker-rollout.md)); train with `npm run train-ranker`.

For interview reviewers: see [Design choices, tradeoffs, and roadmap](docs/interview-notes.md).

![Runtime architecture](docs/architecture.png) — source: [architecture.dot](docs/architecture.dot) (includes LTR path; regenerate with `dot -Tpng docs/architecture.dot -o docs/architecture.png` if Graphviz is installed).

## Public review package
- [Reviewer guide](docs/reviewer-guide.md)
- [Interview notes: design choices and roadmap](docs/interview-notes.md)
- [Learning-to-rank rollout and evaluation](docs/ranker-rollout.md)
- [CI/CD and deployment](docs/ci-cd.md)
- [Interview presentation pack (scripts + speaker notes)](docs/presentation.md)
- [High-level design (HLD)](docs/hld.md)
- [Low-level design (LLD)](docs/lld.md)
- [Slide deck (markdown)](docs/slides.md)

## UI snapshots
Selection and evidence explanation view:

![Selection and evidence view](docs/screenshots/ui-selection-evidence.png)

Completed comparison view:

![Comparison results view](docs/screenshots/ui-comparison-results.png)

## Live mode and configuration
Set DO_INFERENCE_KEY and REVIEW_PASSWORD privately and use HTTPS outside localhost. Authenticate as reviewer. The app fetches GET /v1/models for access and joins it to model profiles. It forwards incremental text from POST /v1/chat/completions to the browser via NDJSON. Server URL: https://inference.do-ai.run/v1. Docs: https://docs.digitalocean.com/products/inference/how-to/use-chat-completions-api/

By default, the app loads a model/profile snapshot from DigitalOcean docs at startup with a static fallback. You can override with MODEL_PROFILES (JSON array of {id,name,provider,text,context,input,output}, where input/output are USD per million tokens) or force static defaults with MODEL_CATALOG_SOURCE=static. Unprofiled accessible IDs are visible as unverified; inaccessible profiled models cannot be selected. Keep inference keys scoped to the test project.

15,000 input and 512 reserved output tokens per call. Default preflight uses UTF-8 bytes plus a 64-token template allowance as a conservative estimate; long or multilingual inputs can be excluded early. For exact counts install transformers and the models’ pinned local tokenizer files, set TOKENIZER_MODULE=./tokenizer.mjs and TOKENIZER_PATHS to a JSON map from model IDs to local tokenizer directories. The adapter applies the chat template with generation prompt. The optional Python runtime/tokenizer files are deployment inputs, absent from the base container. Provider template drift requires verification. Unknown usage/cost is displayed as unavailable.

WORKERS (default 3) bounds provider concurrency across all runs. Limit: 3 active comparisons and 12 starts/minute per instance. Timeout: 30 seconds per dispatched model call. Live mode includes bounded retries for transient failures (rate limits, network issues, and temporary upstream failures) with capped backoff. Disconnect stops queued dispatch and cancels active calls. The browser exports queue time, backend TTFT, client first-text animation-frame timing (a display proxy), per-model completion and time to two completed answers. Replay timings are local simulation timings.

The stream start event includes a run ID, trace ID, and capacity metadata for observability. Per-model failures are classified (`timeout`, `rate_limited`, `network_error`, `upstream_error`, `canceled`) for clearer triage.

## Evidence and feedback
With a live key, run `node evaluate.mjs MODEL_ID_1 MODEL_ID_2`. This makes three billable calls per model and writes evidence.json atomically. Set EVIDENCE_FILE to that path at server startup. Evidence is task-specific and suite-versioned. Compare only models with all three shared cases; the guided score uses (passes+1)/(cases+2). Unknown quality remains selectable. Cases are too few to establish production lift. Ties use stable ID order. Custom weights combine quality with 1/(1+cost/0.01) and 1/(1+latency_ms/1000); a missing requested signal leaves the composite unmeasured. Estimated cost uses the input estimate and maximum output allowance; measured usage supports post-run cost. Refresh evidence and rates when providers change their model aliases.

Requests and opt-in feedback are deduplicated by submission ID in SQLite (DATA_DIR, default ./data). One deployment corresponds to one reviewer project. For private cloud deployment set RECORD_STORE=postgres and configure PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSWORD and PGSSLMODE with your managed PostgreSQL connection and trusted CA. The image includes psql. The app creates comparison_records at startup and uses an atomic, idempotent insert for each submission. SQLite is the local default. Use managed PostgreSQL to retain records across container replacements. The PoC has no cross-project account system.

## Private Git and release
Place the project root in a private GitHub repository. Push reviewed main and initialize release at the reviewed commit. Connect the release branch to a single DigitalOcean App Platform Docker service on port 8080 with /healthz, encrypted runtime secrets and automatic deploy-on-push disabled. Configure Actions variables DO_APP_ID, DO_APP_URL and secrets DIGITALOCEAN_ACCESS_TOKEN, REVIEW_PASSWORD. CI tests code, trains/evaluates the LTR artifact, builds the image (artifact baked in at `RANKER_MODE=hybrid`), and exercises the fixture browser flows. The deployment job advances the release branch, deploys via doctl, verifies the active source revision, checks ranking metadata on `/api/config`, and runs a real, billable two-model browser smoke test. It uploads a redacted private latency record. See [CI/CD notes](docs/ci-cd.md). Release verification failures require operator investigation and restoration of the last verified deployment. Use separate credentials for management and inference. Source-branch deployment rebuilds from the tested commit; immutable image-digest promotion is a production improvement.

Browser test locally: start the fixture server, install Python Playwright and Chromium, then run `python tests/browser_smoke.py`. CHROMIUM_PATH can select an installed browser. For private staging, supply APP_URL and REVIEW_PASSWORD and run tests/live_smoke.py. It verifies rendered streaming and records five latency metrics in private-latency.json.

## Trade-offs and roadmap
One bounded worker pool isolates slow candidates and preserves partial results. Token streaming permits immediate reading. Explicit task tags and a small evidence suite make ranking inspectable; unsupported tasks fall back to editable, unmeasured suggestions. **Suggest models** uses a hybrid ranker (heuristic + offline-trained LTR) with explainable **Why these models** output; `eval_ranker.mjs` gates NDCG@3, held-out folds, winner alignment, and cost-priority regression in CI. Next: richer training data from compare/feedback, calibrated confidence, team-owned prompt suites, shadow comparisons, and measured GA ramps. Prompt optimization is future work: compare a user-approved paraphrase with the original on the same models and held-out rubric.
