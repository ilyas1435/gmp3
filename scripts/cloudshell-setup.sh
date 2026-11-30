#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT_DIR"

if ! command -v apt-get >/dev/null 2>&1; then
  echo "This setup script requires an Ubuntu/Debian environment with apt-get." >&2
  exit 1
fi

if ! command -v curl >/dev/null 2>&1 || ! command -v python3 >/dev/null 2>&1; then
  if [[ "$(id -u)" -eq 0 ]]; then
    APT=(apt-get)
  elif command -v sudo >/dev/null 2>&1; then
    APT=(sudo apt-get)
  else
    echo "Run this setup in Google Cloud Shell or use an account with sudo." >&2
    exit 1
  fi
  "${APT[@]}" update
  "${APT[@]}" install -y curl python3
fi

bash "$SCRIPT_DIR/cloudshell-system-dependencies.sh"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 20.19+ or 22.12+ is required. Install a supported version, then rerun this script." >&2
  exit 1
fi

if ! node -e 'const [major, minor] = process.versions.node.split(".").map(Number); const supported = (major === 20 && minor >= 19) || (major >= 22 && (major !== 22 || minor >= 12)); process.exit(supported ? 0 : 1)'; then
  echo "Node.js 20.19+ or 22.12+ is required; found $(node --version)." >&2
  exit 1
fi

LOCAL_BIN="$HOME/.local/bin"
mkdir -p "$LOCAL_BIN"
export PATH="$LOCAL_BIN:$PATH"

if ! command -v npm >/dev/null 2>&1; then
  echo "npm is required to install pnpm into persistent Cloud Shell storage." >&2
  exit 1
fi

if [[ ! -x "$LOCAL_BIN/pnpm" ]] || [[ "$("$LOCAL_BIN/pnpm" --version 2>/dev/null || true)" != "10.26.1" ]]; then
  npm install --prefix "$HOME/.local" --no-fund --no-audit pnpm@10.26.1
fi

if [[ ! -x "$LOCAL_BIN/pnpm" ]] || [[ "$("$LOCAL_BIN/pnpm" --version 2>/dev/null || true)" != "10.26.1" ]]; then
  echo "Could not activate the required pnpm 10.26.1." >&2
  exit 1
fi

if [[ -e "$LOCAL_BIN/gmp3" && ! -L "$LOCAL_BIN/gmp3" ]]; then
  echo "Cannot install the gmp3 shortcut: $LOCAL_BIN/gmp3 already exists and is not a symlink." >&2
  exit 1
fi

pnpm install --frozen-lockfile
bash scripts/cleanup-generated.sh
bash scripts/configure-cloudshell-startup.sh
ln -sfn "$PWD/gmp3" "$LOCAL_BIN/gmp3"

echo
echo "gmp3 $(pnpm version:show) is installed."
echo "The command shortcut is: $LOCAL_BIN/gmp3"
echo "For this terminal, run: source ~/.bashrc"
echo "Then start with: gmp3 start"
echo "On the next Cloud Shell boot, ffmpeg and aria2 are reinstalled automatically."
