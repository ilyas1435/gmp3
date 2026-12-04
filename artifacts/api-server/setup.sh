#!/bin/bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BIN_DIR="$SCRIPT_DIR/bin"
YTDLP_BIN="$BIN_DIR/yt-dlp"

mkdir -p "$BIN_DIR"

# Build the optional NewPipeExtractor helper once and cache it outside the repo.
# If this runtime lacks Java/Maven, existing yt-dlp paths remain available.
if command -v java >/dev/null 2>&1 && command -v mvn >/dev/null 2>&1; then
  if ! bash "$SCRIPT_DIR/build-newpipe-helper.sh"; then
    echo "[setup] NewPipe helper could not be built; YouTube downloads will use yt-dlp."
  fi
else
  echo "[setup] Java/Maven unavailable; YouTube downloads will use yt-dlp only."
fi

# Use the stable workspace Python runtime. Modern yt-dlp supports Python 3.11+.
# Only install a stable Python 3 package if the workflow environment has none.
if ! command -v python3 &>/dev/null; then
  echo "[setup] Installing stable Python 3 via nix..."
  nix-env -iA nixpkgs.python3 2>&1 | tail -3
fi
PYTHON_BIN="$(command -v python3)"

if [[ ! -x "$YTDLP_BIN" || "${GMP3_UPDATE_YTDLP:-0}" == "1" ]]; then
  echo "[setup] Installing yt-dlp..."
  bash "$SCRIPT_DIR/update-yt-dlp.sh"
else
  echo "[setup] Using cached yt-dlp: $("${PYTHON_BIN}" "$YTDLP_BIN" --version 2>/dev/null)"
fi
