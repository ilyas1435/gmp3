#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BIN_DIR="$SCRIPT_DIR/bin"
YTDLP_BIN="$BIN_DIR/yt-dlp"
TEMP_BIN="$BIN_DIR/yt-dlp.tmp.$$"

cleanup() {
  rm -f "$TEMP_BIN"
}
trap cleanup EXIT

if ! command -v curl >/dev/null 2>&1; then
  echo "curl is required. Run ./scripts/cloudshell-setup.sh first." >&2
  exit 1
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "Python 3 is required. Run ./scripts/cloudshell-setup.sh first." >&2
  exit 1
fi

mkdir -p "$BIN_DIR"
MASTER_URL="https://github.com/yt-dlp/yt-dlp-master-builds/releases/latest/download/yt-dlp"
STABLE_URL="https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp"

echo "Downloading the latest yt-dlp master build..."
if ! curl -fLsS --retry 2 --connect-timeout 15 --max-time 180 "$MASTER_URL" -o "$TEMP_BIN"; then
  echo "Master build unavailable; trying the latest stable release..."
  curl -fLsS --retry 2 --connect-timeout 15 --max-time 180 "$STABLE_URL" -o "$TEMP_BIN"
fi

chmod +x "$TEMP_BIN"
VERSION="$(python3 "$TEMP_BIN" --version 2>/dev/null || true)"
if [[ ! "$VERSION" =~ ^[0-9]+(\.[0-9]+){2,3}$ ]]; then
  echo "Downloaded yt-dlp did not report a valid version; keeping the installed copy." >&2
  exit 1
fi

mv -f "$TEMP_BIN" "$YTDLP_BIN"
trap - EXIT
echo "yt-dlp updated to ${VERSION}."
