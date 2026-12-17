#!/usr/bin/env bash
set -euo pipefail

GMP3_HOME="${GMP3_HOME:-$HOME}"
LOCK_DIR="$GMP3_HOME/.local/state/gmp3"
LOCK_FILE="$LOCK_DIR/system-dependencies.lock"
mkdir -p "$LOCK_DIR"
touch "$LOCK_FILE"
chmod 666 "$LOCK_FILE"

exec 9>"$LOCK_FILE"
if ! flock -w 240 9; then
  echo "Timed out waiting for the Cloud Shell system dependency setup." >&2
  exit 1
fi

if command -v ffmpeg >/dev/null 2>&1 && command -v aria2c >/dev/null 2>&1 && command -v python3 >/dev/null 2>&1 && command -v unzip >/dev/null 2>&1; then
  echo "ffmpeg, aria2, unzip and Python 3 are ready."
  exit 0
fi

if ! command -v apt-get >/dev/null 2>&1; then
  echo "This installer requires Google Cloud Shell or a Debian/Ubuntu system with apt-get." >&2
  exit 1
fi

if [[ "$(id -u)" -eq 0 ]]; then
  export DEBIAN_FRONTEND=noninteractive
  APT=(apt-get)
elif command -v sudo >/dev/null 2>&1; then
  APT=(sudo env DEBIAN_FRONTEND=noninteractive apt-get)
else
  echo "Administrator privileges are required to install ffmpeg and aria2." >&2
  exit 1
fi

"${APT[@]}" update
"${APT[@]}" install -y --no-install-recommends ffmpeg aria2 unzip python3

command -v ffmpeg >/dev/null 2>&1
command -v aria2c >/dev/null 2>&1
command -v unzip >/dev/null 2>&1
command -v python3 >/dev/null 2>&1
echo "ffmpeg, aria2, unzip and Python 3 are ready."
