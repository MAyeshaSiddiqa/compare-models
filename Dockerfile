FROM node:22-alpine
WORKDIR /app
RUN apk add --no-cache postgresql-client
RUN mkdir -p /app/data && chown node:node /app/data
COPY package.json engine.mjs server.mjs records.mjs evaluate.mjs ./
COPY public ./public
USER node
ENV PORT=8080
EXPOSE 8080
CMD ["node","server.mjs"]
