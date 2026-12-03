FROM node:22-alpine
WORKDIR /app
RUN apk add --no-cache postgresql-client
RUN mkdir -p /app/data && chown node:node /app/data
COPY package.json engine.mjs server.mjs records.mjs evaluate.mjs suite.mjs ./
COPY train_ranker.mjs eval_ranker.mjs build_training_set.mjs ./
COPY ranker ./ranker
COPY public ./public
RUN node train_ranker.mjs && node eval_ranker.mjs
ENV PORT=8080
ENV RANKER_MODE=hybrid
ENV RANKER_ARTIFACT=/app/data/ranker-artifact.json
EXPOSE 8080
USER node
CMD ["node","server.mjs"]