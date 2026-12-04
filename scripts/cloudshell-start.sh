#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT_DIR"
export PATH="$HOME/.local/bin:$PATH"

JAVA_MAJOR=0
if command -v java >/dev/null 2>&1; then
  JAVA_MAJOR="$(java -version 2>&1 | sed -nE '1s/.*version "([0-9]+).*/\1/p')"
  JAVA_MAJOR="${JAVA_MAJOR:-0}"
fi

if ! command -v ffmpeg >/dev/null 2>&1 \
  || ! command -v aria2c >/dev/null 2>&1 \
  || ! command -v mvn >/dev/null 2>&1 \
  || (( JAVA_MAJOR < 17 )); then
  echo "Preparing system dependencies (the first Cloud Shell start may take a moment)..."
  bash "$SCRIPT_DIR/cloudshell-system-dependencies.sh"
fi

for command_name in node pnpm python3 ffmpeg aria2c curl java mvn; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "Missing required command: $command_name. Run ./gmp3 install first." >&2
    exit 1
  fi
done

if ! node -e 'const [major, minor] = process.versions.node.split(".").map(Number); const supported = (major === 20 && minor >= 19) || (major >= 22 && (major !== 22 || minor >= 12)); process.exit(supported ? 0 : 1)'; then
  echo "Node.js 20.19+ or 22.12+ is required; found $(node --version). Install a supported Node.js version, then run ./gmp3 install." >&2
  exit 1
fi

if ! (cd "$ROOT_DIR/artifacts/api-server" && node -e 'require.resolve("esbuild")') >/dev/null 2>&1; then
  echo "The API dependencies are missing or incomplete. Run ./gmp3 install, then start again." >&2
  exit 1
fi
if ! (cd "$ROOT_DIR/artifacts/yt-mp3" && node -e 'require.resolve("vite")') >/dev/null 2>&1; then
  echo "The web dependencies are missing or incomplete. Run ./gmp3 install, then start again." >&2
  exit 1
fi

API_PORT="${GMP3_API_PORT:-8081}"
WEB_PORT="${GMP3_WEB_PORT:-8080}"
LOG_REQUESTS="${GMP3_LOG_REQUESTS:-0}"

GMP3_LOG_REQUESTS="$LOG_REQUESTS" PORT="$API_PORT" pnpm --filter @workspace/api-server run dev &
API_PID=$!
WEB_PID=""

cleanup() {
  if [[ -n "$WEB_PID" ]]; then
    kill "$WEB_PID" 2>/dev/null || true
    wait "$WEB_PID" 2>/dev/null || true
  fi
  kill "$API_PID" 2>/dev/null || true
  wait "$API_PID" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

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

echo "API ready on ${API_PORT}."
PORT="$WEB_PORT" BASE_PATH=/ API_PROXY_TARGET="http://127.0.0.1:${API_PORT}" \
  pnpm --filter @workspace/yt-mp3 run dev &
WEB_PID=$!

ready=0
for _ in $(seq 1 60); do
  if ! kill -0 "$WEB_PID" 2>/dev/null; then
    wait "$WEB_PID"
    echo "The web server stopped before becoming ready." >&2
    exit 1
  fi
  if curl --fail --silent "http://127.0.0.1:${WEB_PORT}/" >/dev/null; then
    ready=1
    break
  fi
  sleep 1
done

if [[ "$ready" -ne 1 ]]; then
  echo "The web server did not become ready on port ${WEB_PORT}." >&2
  exit 1
fi

VERSION_NUMBER="$(tr -d '[:space:]' < VERSION)"
echo "gmp3 is ready (v${VERSION_NUMBER})."
echo "Local URL: http://localhost:${WEB_PORT}"
if [[ -n "${WEB_HOST:-}" ]]; then
  echo "Cloud Shell temporary URL: https://${WEB_PORT}-${WEB_HOST}"
else
  echo "Choose Web Preview > Preview on port ${WEB_PORT} in Cloud Shell."
fi
if [[ "$LOG_REQUESTS" == "1" ]]; then
  echo "HTTP request logging is on."
else
    echo "HTTP request logging is off. Run gmp3 logs to show GET/POST entries."
fi

wait "$WEB_PID"
