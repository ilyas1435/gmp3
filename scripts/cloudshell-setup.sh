#!/usr/bin/env bash
set -euo pipefail

if ! command -v apt-get >/dev/null 2>&1; then
  echo "This setup script requires an Ubuntu/Debian environment with apt-get." >&2
  exit 1
fi

if [[ "$(id -u)" -eq 0 ]]; then
  APT=(apt-get)
elif command -v sudo >/dev/null 2>&1; then
  APT=(sudo apt-get)
else
  echo "Run this setup in Google Cloud Shell or use an account with sudo." >&2
  exit 1
fi

"${APT[@]}" update
"${APT[@]}" install -y curl ffmpeg aria2 python3

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 20+ is required. Install it, then rerun this script." >&2
  exit 1
fi

if ! node -e 'const [major, minor] = process.versions.node.split(".").map(Number); const supported = (major === 20 && minor >= 19) || (major >= 22 && (major !== 22 || minor >= 12)); process.exit(supported ? 0 : 1)'; then
  echo "Node.js 20.19+ or 22.12+ is required; found $(node --version)." >&2
  exit 1
fi

if command -v corepack >/dev/null 2>&1; then
  corepack enable
  corepack prepare pnpm@10.26.1 --activate
elif ! command -v pnpm >/dev/null 2>&1; then
  npm install --global pnpm@10.26.1
fi

pnpm install --frozen-lockfile
bash scripts/cleanup-generated.sh

echo "Setup finished for gmp3 $(pnpm version:show). Start the app with: pnpm dev"
