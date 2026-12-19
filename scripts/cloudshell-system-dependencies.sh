#!/usr/bin/env bash
# Ensure runtime dependencies are installed on any Linux distribution.
# Supports apt (Debian/Ubuntu), dnf (Fedora), pacman (Arch), zypper (openSUSE) and apk (Alpine).
set -euo pipefail

GMP3_HOME="${GMP3_HOME:-$HOME}"
LOCK_DIR="$GMP3_HOME/.local/state/gmp3"
LOCK_FILE="$LOCK_DIR/system-dependencies.lock"
mkdir -p "$LOCK_DIR"
touch "$LOCK_FILE"
chmod 666 "$LOCK_FILE" 2>/dev/null || true

# flock is not present on every minimal image; fall back to an mkdir lock.
if command -v flock >/dev/null 2>&1; then
  exec 9>"$LOCK_FILE"
  if ! flock -w 240 9; then
    echo "Timed out waiting for the system dependency setup." >&2
    exit 1
  fi
  LOCK_HELD=1
else
  LOCK_HELD=0
  while ! mkdir "$LOCK_DIR/system-dependencies.lock.d" 2>/dev/null; do
    sleep 2
  done
  trap 'rmdir "$LOCK_DIR/system-dependencies.lock.d" 2>/dev/null || true' EXIT
fi

needed() {
  local bin
  for bin in ffmpeg aria2c python3 unzip curl; do
    command -v "$bin" >/dev/null 2>&1 || return 1
  done
  return 0
}

if needed; then
  echo "ffmpeg, aria2, unzip, curl and Python 3 are ready."
  exit 0
fi

# Detect the native package manager.
PM=""
if command -v apt-get >/dev/null 2>&1; then
  PM=apt
elif command -v dnf >/dev/null 2>&1; then
  PM=dnf
elif command -v pacman >/dev/null 2>&1; then
  PM=pacman
elif command -v zypper >/dev/null 2>&1; then
  PM=zypper
elif command -v apk >/dev/null 2>&1; then
  PM=apk
else
  echo "No supported package manager found (tried apt, dnf, pacman, zypper, apk)." >&2
  echo "Install ffmpeg, aria2, Python 3, unzip and curl manually, then rerun this script." >&2
  exit 1
fi

if [[ "$(id -u)" -eq 0 ]]; then
  SUDO=()
elif command -v sudo >/dev/null 2>&1; then
  SUDO=(sudo)
else
  echo "Administrator privileges are required to install dependencies." >&2
  echo "Run this script as root or grant your user passwordless sudo, then retry." >&2
  exit 1
fi

install_packages() {
  case "$PM" in
    apt)
      "${SUDO[@]}" env DEBIAN_FRONTEND=noninteractive apt-get update -y
      "${SUDO[@]}" env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$@"
      ;;
    dnf)
      "${SUDO[@]}" dnf install -y "$@"
      ;;
    pacman)
      "${SUDO[@]}" pacman -Sy --noconfirm "$@"
      ;;
    zypper)
      "${SUDO[@]}" zypper --non-interactive install "$@"
      ;;
    apk)
      "${SUDO[@]}" apk add --no-cache "$@"
      ;;
  esac
}

echo "Installing system dependencies with $PM (ffmpeg, aria2, python3, unzip, curl)..."
install_packages ffmpeg aria2 python3 unzip curl

for bin in ffmpeg aria2c python3 unzip curl; do
  if ! command -v "$bin" >/dev/null 2>&1; then
    echo "Failed to install '$bin'. Check your package manager and network, then rerun." >&2
    exit 1
  fi
done

echo "ffmpeg, aria2, unzip, curl and Python 3 are ready."