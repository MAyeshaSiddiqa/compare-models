FROM python:3.12-slim
WORKDIR /app
RUN apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client \
 && rm -rf /var/lib/apt/lists/*
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY compare_models ./compare_models
COPY public ./public
COPY train_ranker.py eval_ranker.py build_training_set.py evaluate.py ./
RUN mkdir -p /app/data \
 && python train_ranker.py \
 && python eval_ranker.py
ENV PORT=8080
ENV RANKER_MODE=hybrid
ENV RANKER_ARTIFACT=/app/data/ranker-artifact.json
ENV MODEL_CATALOG_SOURCE=static
EXPOSE 8080
CMD ["python", "-m", "compare_models"]