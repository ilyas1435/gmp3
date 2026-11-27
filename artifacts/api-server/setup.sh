#!/bin/bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BIN_DIR="$SCRIPT_DIR/bin"
YTDLP_BIN="$BIN_DIR/yt-dlp"

mkdir -p "$BIN_DIR"

if ! command -v python3 &>/dev/null; then
  echo "[setup] Python 3 is required. Run ./scripts/cloudshell-setup.sh first." >&2
  exit 1
fi
PYTHON_BIN="$(command -v python3)"

download_ytdlp() {
  local url="$1"
  local label="$2"

  if curl -fsSL "$url" -o "${YTDLP_BIN}.tmp"; then
    chmod +x "${YTDLP_BIN}.tmp"
    if "$PYTHON_BIN" "${YTDLP_BIN}.tmp" --version >/dev/null 2>&1; then
      mv "${YTDLP_BIN}.tmp" "$YTDLP_BIN"
      echo "[setup] yt-dlp ${label}: $("${PYTHON_BIN}" "$YTDLP_BIN" --version)"
      return 0
    fi
  fi

  rm -f "${YTDLP_BIN}.tmp"
  return 1
}

echo "[setup] Updating yt-dlp..."
if ! download_ytdlp "https://github.com/yt-dlp/yt-dlp-master-builds/releases/latest/download/yt-dlp" "master"; then
  echo "[setup] Master download failed; trying stable fallback..."
  if ! download_ytdlp "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp" "stable"; then
    if [ -x "$YTDLP_BIN" ] && "$PYTHON_BIN" "$YTDLP_BIN" --version >/dev/null 2>&1; then
      echo "[setup] Using cached yt-dlp: $("${PYTHON_BIN}" "$YTDLP_BIN" --version)"
    else
      echo "[setup] Could not download yt-dlp. Check the internet connection and retry." >&2
      exit 1
    fi
  fi
fi
