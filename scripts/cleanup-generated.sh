#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT_DIR"

# These are reproducible build outputs and caches, not user data.
rm -rf \
  artifacts/api-server/dist \
  artifacts/yt-mp3/dist \
  lib/api-client-react/dist \
  lib/api-zod/dist \
  artifacts/yt-mp3/node_modules/.vite \
  node_modules/.cache

find artifacts lib -type f -name '*.tsbuildinfo' -delete
rm -f artifacts/api-server/bin/yt-dlp.tmp

# Keep packages required by this repo; remove only unreferenced pnpm store entries.
pnpm store prune

echo "Removed generated build output and unused pnpm cache entries."
echo "Conversion data, uploaded MP3s, cookies, credentials, and yt-dlp were kept."
