# syntax=docker/dockerfile:1
# The Hamlet: one container runs the world, the brain and the API, and serves the built client.

# ---- build: client bundle + server bundle ----
FROM node:20-bookworm-slim AS build
WORKDIR /app
# Toolchain in case a native module has no prebuilt binary for this platform (some arm64 boards).
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm run build:server

# ---- deps: production node_modules only (native: better-sqlite3, @resvg/resvg-js) ----
FROM node:20-bookworm-slim AS deps
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# ---- runtime ----
FROM node:20-bookworm-slim
# Which commit is running (deploy/deploy.sh passes it), shown in /api/review.
ARG GIT_COMMIT=unknown
ENV NODE_ENV=production PORT=8787 DB_PATH=/app/data/world.db STATIC_DIR=/app/dist GIT_COMMIT=$GIT_COMMIT
# The island's time zone. Its days, the daily cap's reset, day and night, and the Sunday look-back all follow it.
# A container otherwise runs on UTC. Override with TZ in .env (keep it in step with .env.example).
ENV TZ=America/Los_Angeles
WORKDIR /app
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/build ./build
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./
COPY --chown=node:node deploy/backup.mjs ./deploy/backup.mjs
# The bundled font (OFL) for PDFs and covers: the image has no system fonts.
COPY --chown=node:node server/assets ./server/assets
RUN mkdir -p /app/data /app/backups && chown node:node /app/data /app/backups
USER node
VOLUME ["/app/data"]
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/api/wallet').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "build/server.js"]
