#!/usr/bin/env bash
# Install gmp3 and its prerequisites on any Linux distribution.
# Usage: ./gmp3 install  (or: bash scripts/cloudshell-setup.sh)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT_DIR"

# Install any missing prerequisites (ffmpeg, aria2, python3, unzip, curl) using
# the detected package manager. Exits if none is available or a dependency
# cannot be installed.
bash "$SCRIPT_DIR/cloudshell-system-dependencies.sh"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 20.19+ or 22.12+ is required. Install a supported version, then rerun this script." >&2
  echo "  Debian/Ubuntu: sudo apt install nodejs npm   (or use nvm/fnm)" >&2
  echo "  Fedora:        sudo dnf install nodejs npm" >&2
  echo "  Arch:          sudo pacman -S nodejs npm" >&2
  echo "  Alpine:        sudo apk add nodejs npm" >&2
  exit 1
fi

if ! node -e 'const [major, minor] = process.versions.node.split(".").map(Number); const supported = (major === 20 && minor >= 19) || (major >= 22 && (major !== 22 || minor >= 12)); process.exit(supported ? 0 : 1)'; then
  echo "Node.js 20.19+ or 22.12+ is required; found $(node --version). Use a supported Node version (nvm/fnm recommended). Re-run this script after upgrading." >&2
  exit 1
fi

LOCAL_BIN="$HOME/.local/bin"
mkdir -p "$LOCAL_BIN"
export PATH="$LOCAL_BIN:$PATH"

bash "$SCRIPT_DIR/ensure-pnpm.sh"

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
echo
bash "$SCRIPT_DIR/doctor.sh" || true