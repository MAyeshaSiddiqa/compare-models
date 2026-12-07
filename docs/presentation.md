---
title: "Compare Models on DigitalOcean Inference"
subtitle: "Production-Focused PoC for Model Selection Confidence"
author: "AI/ML Engineer Take-Home"
date: "\\today"
theme: "metropolis"
fontsize: 10pt
aspectratio: 169
section-titles: true
header-includes:
  - "\\usepackage{booktabs}"
  - "\\usepackage{array}"
  - "\\usepackage{amsmath}"
  - "\\usepackage{amssymb}"
  - "\\usepackage{appendixnumberbeamer}"
---

# Problem and Goal

\begin{block}{Problem}
Customers face model-selection uncertainty ("Model FOMO"): for a given prompt, they are unsure whether they chose the right model for quality, cost, and latency.
\end{block}

\begin{block}{PoC Goal}
Build an experience that compares multiple models for the same prompt and provides an explainable, combined view to support decision making.
\end{block}

\begin{alertblock}{Design Principle}
Prefer transparent and debuggable behavior over black-box ranking confidence in a time-boxed PoC.
\end{alertblock}

::: notes
Set context quickly: decision confidence is the product problem, not model novelty.
:::

---

# Scope in This Iteration

\begin{columns}[T]
\begin{column}{0.48\textwidth}
\begin{block}{Implemented}
\begin{itemize}
\item Side-by-side multi-model comparison
\item Pick my models and Suggest models flows
\item Streaming NDJSON lifecycle events
\item Eligibility and recommendation scoring
\item Offline learning-to-rank (hybrid suggest mode)
\item Reliability and observability hardening
\end{itemize}
\end{block}
\end{column}
\begin{column}{0.48\textwidth}
\begin{block}{Out of Scope}
\begin{itemize}
\item Full experiment backend
\item Long-horizon analytics warehouse
\item Multi-tenant RBAC and governance portal
\item Online bandit exploration in live traffic
\end{itemize}
\end{block}
\end{column}
\end{columns}

::: notes
Clarify what was intentionally deferred to roadmap to show prioritization discipline.
:::

---

# End-to-End User Flow

\begin{enumerate}
\item User enters prompt and objective weights.
\item System computes model eligibility and recommendation ranking.
\item UI renders deterministic ``Why these models'' evidence for top candidates.
\item User selects models (Pick my models or Suggest models).
\item Service streams per-model output and metrics.
\item User records preference and ratings (optional).
\item Data feeds future recommendation improvements.
\end{enumerate}

\begin{block}{Key UX Outcome}
The user sees useful partial results even when some models fail or timeout.
\end{block}

---

# UI Snapshot: Selection and Evidence

![Selection and evidence view](screenshots/ui-selection-evidence.png){ width=95% }

---

# UI Snapshot: Comparison Output

![Comparison results view](screenshots/ui-comparison-results.png){ width=95% }

---

# System Architecture (HLD)

\begin{block}{Core Components}
\begin{itemize}
\item SPA frontend (`public/`) for prompt, selection, and result interpretation
\item Python API service (`compare_models/server.py`) for validation, orchestration, and streaming
\item Engine module (`compare_models/engine.py`) for eligibility, ranking, and provider adapters
\item Persistence layer (`compare_models/records.py`) for idempotent request/feedback records
\item External providers: DigitalOcean Inference APIs and docs-based catalog snapshot
\end{itemize}
\end{block}

\begin{block}{Deployment Shape}
Single service container, environment-injected secrets, optional managed Postgres, structured JSON logs.
\end{block}

---

# API and Stream Contract (LLD)

\begin{block}{HTTP API}
\begin{itemize}
\item `GET /api/config`: mode, limits, reliability, catalog + ranking metadata
\item `POST /api/inspect`: eligibility + ranking
\item `POST /api/compare`: NDJSON stream
\item `POST /api/request`: idempotent model request logging
\item `POST /api/feedback`: idempotent rating/preference logging
\end{itemize}
\end{block}

\begin{block}{NDJSON Events}
`start`, `dispatch`, `delta`, `result`, `failed`, `done`
\end{block}

---

# Recommendation Methodology

\begin{block}{Eligibility Gate}
Model is eligible only if access, text capability, and context/token constraints pass.
\end{block}

\begin{block}{Weighted Scoring}
\[
\text{score}_i = \frac{w_q \cdot q_i + w_c \cdot c_i + w_s \cdot s_i}{w_q + w_c + w_s}
\]
\begin{itemize}
\item \(q_i\): quality evidence signal
\item \(c_i\): transformed cost signal
\item \(s_i\): transformed speed signal
\end{itemize}
\end{block}

\begin{alertblock}{Trust Constraint}
If a requested signal is missing, the composite is explicitly marked unmeasured.
\end{alertblock}

\begin{block}{User Confidence Layer}
Top recommendations include deterministic explanation fields: constraint pass, evidence coverage, signal breakdown, weight impact, and rank reason. Hybrid mode adds ML attributions and marks fallback when no artifact is loaded.
\end{block}

---

# Learning-to-Rank Layer (Hybrid Default)

\begin{block}{Training Signal}
Pairwise preferences from blended workflow evidence (0.55) and compare feedback choices (0.45), joined via anonymous compare-run records.
\end{block}

\begin{block}{Model and Serving}
\begin{itemize}
\item Regularized logistic pairwise model on 13 features (cost, evidence, task, weights, heuristic norm)
\item Deploy: \texttt{RANKER\_MODE=hybrid} — $0.6 \cdot s_{\mathrm{ml}} + 0.4 \cdot s_{\mathrm{heuristic}}$
\item CI: \texttt{eval\_ranker.py} — NDCG@3, held-out task fold, winner alignment, cost regression
\end{itemize}
\end{block}

\begin{alertblock}{PoC Constraint}
Bootstrap artifact from replay until production feedback volume supports full retrain.
\end{alertblock}

---

# Reliability Design

\begin{block}{Controls}
\begin{itemize}
\item Bounded worker pool
\item Active run cap and starts/minute cap
\item Strict per-model timeout
\item Retry with capped backoff + jitter for transient failures
\end{itemize}
\end{block}

\begin{block}{Failure Taxonomy}
`timeout`, `rate_limited`, `network_error`, `upstream_error`, `canceled`
\end{block}

\begin{alertblock}{Outcome}
Failures are isolated per model; partial comparison remains usable.
\end{alertblock}

---

# Observability and Operability

\begin{block}{What Is Emitted}
\begin{itemize}
\item Run ID + trace ID in stream start event
\item Structured lifecycle logs: run start, per-model success/failure, run done
\item Capacity metadata exposed in UI and config
\end{itemize}
\end{block}

\begin{block}{Operator Value}
Fast triage of reliability issues without reproducing full user sessions.
\end{block}

---

# Security and Data Handling

\begin{itemize}
\item Live mode protected by reviewer authentication
\item Origin checks, request size limits, strict JSON/content-type validation
\item CSP and defensive response headers
\item Persistence intentionally excludes raw prompt/output text
\end{itemize}

\begin{block}{Privacy Tradeoff}
Lower sensitivity data footprint vs reduced depth for qualitative offline analysis.
\end{block}

---

# Tradeoffs in a 3-Hour Window

\begin{table}
\centering
\begin{tabular}{>{\raggedright\arraybackslash}p{0.24\linewidth} >{\raggedright\arraybackslash}p{0.34\linewidth} >{\raggedright\arraybackslash}p{0.34\linewidth}}
\toprule
Decision & Benefit & Tradeoff \\
\midrule
Simple service topology & Fast build, easy review, low ops overhead & Not yet decomposed for large-scale multi-tenant traffic \\
Hybrid heuristic + LTR & Learned suggest order with interpretable guardrails & Bootstrap training data; not yet calibrated online \\
Docs-based catalog snapshot & Better realism than static list & Parser drift risk; requires fallback path \\
Strict timeout with bounded retry & Resilience without runaway runtime & Slight tail-latency increase on transient errors \\
\bottomrule
\end{tabular}
\end{table}

---

# Results and Review Value

\begin{block}{What the Reviewer Can Validate Quickly}
\begin{itemize}
\item Reproducible replay mode and passing tests
\item Real integration path through live mode
\item Clear recommendation rationale and explicit uncertainty handling
\item Production-minded controls: retries, limits, traceability, structured logs
\end{itemize}
\end{block}

---

# Roadmap

\begin{columns}[T]
\begin{column}{0.32\textwidth}
\begin{block}{0-4 Weeks}
\begin{itemize}
\item Expand prompt-family benchmarks
\item Weekly retrain from compare/feedback volume
\item Evidence freshness SLAs
\end{itemize}
\end{block}
\end{column}
\begin{column}{0.32\textwidth}
\begin{block}{1-3 Months}
\begin{itemize}
\item Outcome feedback analytics
\item Prompt-cluster policy tuning
\item Controlled baseline experiments
\end{itemize}
\end{block}
\end{column}
\begin{column}{0.32\textwidth}
\begin{block}{3-6 Months}
\begin{itemize}
\item Policy-based routing
\item Enterprise governance controls
\item Shadow rollout and safety gating
\end{itemize}
\end{block}
\end{column}
\end{columns}

---

# How to Run the Demo

\begin{block}{Replay Mode}
\texttt{python -m pytest tests/test\_backend.py -q} \\
\texttt{python -m compare\_models} \\
Open \texttt{http://localhost:8080}
\end{block}

\begin{block}{Live Mode (Optional)}
Set \texttt{DO\_INFERENCE\_KEY} and \texttt{REVIEW\_PASSWORD}, then run \texttt{python -m compare\_models}.
\end{block}

---

# Closing

\begin{block}{Summary}
This PoC turns model selection into an explicit, testable workflow: compare, interpret, decide, and capture preference signal.
\end{block}

\begin{alertblock}{Interview Claim}
The implementation is intentionally scoped for reviewability today, with a concrete path to production-grade decision support.
\end{alertblock}

---

# Appendix: Anticipated Reviewer Questions

\begin{itemize}
\item How does hybrid LTR differ from pure heuristic in the demo?
\item Why pairwise linear model instead of LambdaMART?
\item How are transient provider failures handled safely?
\item How do you prevent false confidence when evidence is sparse?
\item What first metric validates product value post-launch?
\item How does this evolve into policy-based auto-routing?
\end{itemize}

::: notes
Use this slide only if Q and A time is available.
:::
