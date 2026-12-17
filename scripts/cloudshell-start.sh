#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT_DIR"
export PATH="$HOME/.local/bin:$PATH"

if ! command -v ffmpeg >/dev/null 2>&1 || ! command -v aria2c >/dev/null 2>&1; then
  echo "Preparing ffmpeg and aria2 (the first start may take a moment)..."
  bash "$SCRIPT_DIR/cloudshell-system-dependencies.sh"
fi

for command_name in node pnpm python3 ffmpeg aria2c curl; do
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

MODE="${GMP3_MODE:-production}"
API_PORT="${GMP3_API_PORT:-8081}"
WEB_PORT="${GMP3_WEB_PORT:-8080}"
LOG_REQUESTS="${GMP3_LOG_REQUESTS:-0}"

API_PID=""
WEB_PID=""

cleanup() {
  if [[ -n "$WEB_PID" ]]; then
    kill "$WEB_PID" 2>/dev/null || true
    wait "$WEB_PID" 2>/dev/null || true
  fi
  if [[ -n "$API_PID" ]]; then
    kill "$API_PID" 2>/dev/null || true
    wait "$API_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

wait_for_api() {
  local port="$1"
  local attempts="${2:-90}"
  local ready=0
  for _ in $(seq 1 "$attempts"); do
    if ! kill -0 "$API_PID" 2>/dev/null; then
      wait "$API_PID"
      echo "The API server stopped before becoming ready." >&2
      exit 1
    fi
    if curl --fail --silent "http://127.0.0.1:${port}/api/healthz" >/dev/null; then
      ready=1
      break
    fi
    sleep 1
  done
  if [[ "$ready" -ne 1 ]]; then
    echo "The API server did not become ready on port ${port}." >&2
    exit 1
  fi
}

if [[ "$MODE" == "dev" ]]; then
  # Development: Vite serves the UI and proxies /api to the API server.
  GMP3_LOG_REQUESTS="$LOG_REQUESTS" PORT="$API_PORT" pnpm --filter @workspace/api-server run dev &
  API_PID=$!

  wait_for_api "$API_PORT"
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
else
  # Production: build the UI once, then serve it and the API from a single
  # process on the web port. No Vite dev server, no proxy, much faster UI.
  echo "Building web UI..."
  pnpm --filter @workspace/yt-mp3 run build

  echo "Building API..."
  ( cd "$ROOT_DIR/artifacts/api-server" && bash ./setup.sh && pnpm run build )

  # Run from the API package dir so state/uploads paths and the default web
  # dist location resolve exactly like the development server.
  ( cd "$ROOT_DIR/artifacts/api-server" && exec env \
      PORT="$WEB_PORT" \
      GMP3_LOG_REQUESTS="$LOG_REQUESTS" \
      GMP3_WEB_DIST="$ROOT_DIR/artifacts/yt-mp3/dist/public" \
      node "$ROOT_DIR/artifacts/api-server/dist/index.mjs" ) &
  API_PID=$!

  wait_for_api "$WEB_PORT"
fi

is_private_ipv4() {
  local ip="$1"
  [[ "$ip" =~ ^10\. ]] && return 0
  [[ "$ip" =~ ^192\.168\. ]] && return 0
  [[ "$ip" =~ ^172\.(1[6-9]|2[0-9]|3[0-1])\. ]] && return 0
  [[ "$ip" =~ ^100\.(6[4-9]|[7-9][0-9]|1[0-1][0-9]|12[0-7])\. ]] && return 0 # CGNAT
  [[ "$ip" =~ ^127\. ]] && return 0
  [[ "$ip" =~ ^169\.254\. ]] && return 0
  return 1
}

detect_public_url() {
  local ip=""

  # Explicit override
  if [[ -n "${GMP3_PUBLIC_URL:-}" ]]; then
    echo "${GMP3_PUBLIC_URL}"
    return 0
  fi

  # Google Cloud Shell web preview host
  if [[ -n "${WEB_HOST:-}" ]]; then
    echo "https://${WEB_PORT}-${WEB_HOST}"
    return 0
  fi

  # Oracle Cloud (IMDS v2 then v1)
  ip="$(curl -fsS -m 1 -H "Authorization: Bearer Oracle" \
    "http://169.254.169.254/opc/v2/vnics/" 2>/dev/null \
    | python3 -c 'import json,sys
try:
  data=json.load(sys.stdin)
  v=data[0] if isinstance(data,list) and data else data
  print((v.get("publicIp") or "").strip())
except Exception:
  print("")' 2>/dev/null || true)"
  if [[ -n "$ip" && "$ip" != "null" ]] && ! is_private_ipv4 "$ip"; then
    echo "http://${ip}:${WEB_PORT}"
    return 0
  fi

  ip="$(curl -fsS -m 1 "http://169.254.169.254/opc/v1/vnics/" 2>/dev/null \
    | python3 -c 'import json,sys
try:
  data=json.load(sys.stdin)
  v=data[0] if isinstance(data,list) and data else data
  print((v.get("publicIp") or "").strip())
except Exception:
  print("")' 2>/dev/null || true)"
  if [[ -n "$ip" && "$ip" != "null" ]] && ! is_private_ipv4 "$ip"; then
    echo "http://${ip}:${WEB_PORT}"
    return 0
  fi

  # Generic cloud metadata (GCE/AWS-style public IPv4 endpoints)
  ip="$(curl -fsS -m 1 -H "Metadata-Flavor: Google" \
    "http://169.254.169.254/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip" 2>/dev/null || true)"
  if [[ -n "$ip" && "$ip" != "null" && "$ip" != *"<"* ]] && ! is_private_ipv4 "$ip"; then
    echo "http://${ip}:${WEB_PORT}"
    return 0
  fi

  ip="$(curl -fsS -m 1 "http://169.254.169.254/latest/meta-data/public-ipv4" 2>/dev/null || true)"
  if [[ -n "$ip" && "$ip" != "null" && "$ip" != *"<"* ]] && ! is_private_ipv4 "$ip"; then
    echo "http://${ip}:${WEB_PORT}"
    return 0
  fi

  return 1
}

detect_local_ip() {
  hostname -I 2>/dev/null | awk '{for(i=1;i<=NF;i++) if ($i !~ /^127\./ && $i !~ /^169\.254\./ && $i !~ /^::1$/ && $i !~ /^fe80:/) {print $i; exit}}' || true
}

VERSION_NUMBER="$(tr -d '[:space:]' < VERSION)"
echo "gmp3 is ready (v${VERSION_NUMBER})."
if [[ "$MODE" == "dev" ]]; then
  echo "Mode: development (Vite dev server + API)."
else
  echo "Mode: production (fast pre-built UI served by the API)."
fi
echo "Local URL: http://localhost:${WEB_PORT}"

LOCAL_IP="$(detect_local_ip)"
if [[ -n "$LOCAL_IP" ]]; then
  echo "Network URL (this machine): http://${LOCAL_IP}:${WEB_PORT}"
fi

if [[ -n "${GMP3_PUBLIC_URL:-}" ]]; then
  echo "Public URL: ${GMP3_PUBLIC_URL}"
elif [[ -n "${WEB_HOST:-}" ]]; then
  echo "Cloud Shell temporary URL: https://${WEB_PORT}-${WEB_HOST}"
  echo "Choose Web Preview > Preview on port ${WEB_PORT} in Cloud Shell."
else
  PUBLIC_URL="$(detect_public_url || true)"
  if [[ -n "$PUBLIC_URL" ]]; then
    echo "Public URL: ${PUBLIC_URL}"
    echo "If it does not open, allow inbound TCP port ${WEB_PORT} in your cloud firewall/security list and VM firewall (iptables/firewalld/ufw)."
  else
    echo "No public IP detected (the VM may only have a private IP)."
    echo "To access it over the internet: assign a public IP to the VM, open inbound TCP ${WEB_PORT} in the cloud security list/NSG and VM firewall, then use http://<public-ip>:${WEB_PORT}"
    echo "Or set GMP3_PUBLIC_URL=http://<public-ip>:${WEB_PORT} to force the printed URL."
  fi
fi

if [[ "$LOG_REQUESTS" == "1" ]]; then
  echo "HTTP request logging is on."
else
  echo "HTTP request logging is off. Run gmp3 logs to show GET/POST entries."
fi

if [[ -n "$WEB_PID" ]]; then
  wait "$WEB_PID"
else
  wait "$API_PID"
fi
