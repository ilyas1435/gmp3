# syntax=docker/dockerfile:1

# ─── Build stage: install workspace deps, fetch yt-dlp and build UI + API ───
FROM node:22-bookworm-slim AS builder

ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl python3 \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g pnpm@10.26.1

WORKDIR /app

# Copy workspace manifests first for a cache-friendly dependency layer.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc tsconfig.base.json tsconfig.json VERSION ./
COPY lib ./lib
COPY artifacts/api-server/package.json ./artifacts/api-server/package.json
COPY artifacts/yt-mp3/package.json ./artifacts/yt-mp3/package.json

RUN pnpm install --frozen-lockfile

# Copy application sources and build the production bundles.
COPY artifacts ./artifacts
RUN bash artifacts/api-server/update-yt-dlp.sh \
 && pnpm build

# ─── Runtime stage: slim image with only runtime tools and built assets ─────
FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production \
    PORT=8080 \
    HOST=0.0.0.0 \
    GMP3_WEB_DIST=/app/artifacts/yt-mp3/dist/public

# External tools required by the app:
# ffmpeg (also provides ffprobe), aria2 (aria2c), python3, unzip, curl.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      ffmpeg \
      aria2 \
      python3 \
      unzip \
      tini \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Built server bundle (self-contained), web UI, version file and yt-dlp binary.
COPY --from=builder /app/VERSION ./VERSION
COPY --from=builder /app/artifacts/api-server/dist ./artifacts/api-server/dist
COPY --from=builder /app/artifacts/api-server/bin/yt-dlp ./artifacts/api-server/bin/yt-dlp
COPY --from=builder /app/artifacts/yt-mp3/dist/public ./artifacts/yt-mp3/dist/public

# Writable runtime directories for persisted state, uploads and cookies.
RUN mkdir -p artifacts/api-server/data artifacts/api-server/uploads \
 && chown -R node:node /app

USER node

# The server resolves state/uploads/bin paths relative to this cwd by default.
WORKDIR /app/artifacts/api-server

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/api/healthz').then((r) => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1));"

ENTRYPOINT ["tini", "--"]
CMD ["node", "--enable-source-maps", "dist/index.mjs"]