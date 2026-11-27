#!/usr/bin/env bash
set -euo pipefail

for command_name in node pnpm python3 ffmpeg aria2c curl; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "Missing required command: $command_name. Run ./scripts/cloudshell-setup.sh first." >&2
    exit 1
  fi
done

API_PORT="${GMP3_API_PORT:-8081}"
WEB_PORT="${GMP3_WEB_PORT:-8080}"

PORT="$API_PORT" pnpm --filter @workspace/api-server run dev &
API_PID=$!

cleanup() {
  kill "$API_PID" 2>/dev/null || true
  wait "$API_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

ready=0
for _ in $(seq 1 90); do
  if ! kill -0 "$API_PID" 2>/dev/null; then
    wait "$API_PID"
    echo "The API server stopped before becoming ready." >&2
    exit 1
  fi
  if curl --fail --silent "http://127.0.0.1:${API_PORT}/api/healthz" >/dev/null; then
    ready=1
    break
  fi
  sleep 1
done

if [[ "$ready" -ne 1 ]]; then
  echo "The API server did not become ready on port ${API_PORT}." >&2
  exit 1
fi

echo "API ready on ${API_PORT}; open Google Cloud Shell Web Preview on ${WEB_PORT}."
PORT="$WEB_PORT" BASE_PATH=/ API_PROXY_TARGET="http://127.0.0.1:${API_PORT}" \
  pnpm --filter @workspace/yt-mp3 run dev
