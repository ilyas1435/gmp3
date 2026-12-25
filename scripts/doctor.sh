#!/usr/bin/env bash
# Check that gmp3 can run: Node/pnpm versions and the tools it shells out to.
# Exit code 0 when every critical tool is present; 1 otherwise.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

FAILED=0
ok()   { printf '  [ok]      %s\n' "$1"; }
warn() { printf '  [warning] %s\n' "$1"; }
bad()  { printf '  [missing] %s\n' "$1"; FAILED=1; }

check_node() {
  if ! command -v node >/dev/null 2>&1; then
    bad "node (Node.js 20.19+ or 22.12+)"
    return
  fi
  if node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit((major === 20 && minor >= 19) || (major >= 22 && (major !== 22 || minor >= 12)) ? 0 : 1)' 2>/dev/null; then
    ok "node $(node --version)"
  else
    bad "node $(node --version) (need 20.19+ or 22.12+)"
  fi
}

check_pnpm() {
  if ! command -v pnpm >/dev/null 2>&1; then
    bad "pnpm 10.26.1"
    return
  fi
  local version
  version="$(pnpm --version 2>/dev/null || true)"
  if [[ "$version" == "10.26.1" ]]; then
    ok "pnpm $version"
  else
    warn "pnpm $version (expected 10.26.1; run ./gmp3 install)"
  fi
}

check_tool() {
  local bin="$1" label="$2"
  if command -v "$bin" >/dev/null 2>&1; then
    ok "$label ($bin)"
  else
    bad "$label ($bin)"
  fi
}

echo "gmp3 doctor"
echo "  repo: $ROOT_DIR"
echo "  version: $(cat VERSION 2>/dev/null || echo unknown)"
echo
check_node
check_pnpm
check_tool ffmpeg "ffmpeg"
check_tool aria2c "aria2"
check_tool python3 "Python 3"
check_tool unzip "unzip"
check_tool curl "curl"
check_tool edge-tts "edge-tts"
check_tool deno "deno"
check_tool privoxy "privoxy"
check_tool warp-cli "warp-cli"
if command -v yt-dlp >/dev/null 2>&1; then
  ok "yt-dlp ($(yt-dlp --version 2>/dev/null || echo present))"
else
  warn "yt-dlp not on PATH (the app uses its bundled binary)"
fi

# WARP routing through privoxy bridge
if curl -sS --max-time 10 --proxy http://127.0.0.1:8118 https://www.cloudflare.com/cdn-cgi/trace 2>/dev/null | grep -qE "warp=(on|plus)"; then
  ok "Cloudflare WARP routing via privoxy bridge (warp=on/plus)"
else
  warn "Cloudflare WARP not reporting warp=on/plus through 127.0.0.1:8118"
fi

if [[ "$FAILED" -eq 0 ]]; then
  echo
  echo "All critical tools are present."
  exit 0
else
  echo
  echo "Missing critical tools. Run ./gmp3 install (it installs system deps), or install them manually." >&2
  exit 1
fi