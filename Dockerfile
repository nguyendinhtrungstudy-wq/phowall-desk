FROM node:24-bookworm-slim AS frontend
WORKDIR /build
COPY redesign/package*.json ./
RUN npm ci --omit=dev
COPY redesign/ .
RUN node worker/build.mjs

FROM python:3.12-slim-bookworm
RUN apt-get update \
    && apt-get install -y --no-install-recommends poppler-utils ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY --from=frontend /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY . .
COPY --from=frontend /build/dist /app/redesign/dist
COPY --from=frontend /build/node_modules /app/redesign/node_modules
ENV HOST=0.0.0.0 MALLOC_ARENA_MAX=2
EXPOSE 8080
CMD ["node", "redesign/worker/production.mjs"]
