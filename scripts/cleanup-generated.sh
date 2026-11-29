#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT_DIR"

# This script removes only reproducible build output and TypeScript metadata.
# Runtime temporary files are cleaned from MP3Coffee's Advanced Settings panel,
# which checks active jobs before it deletes anything.
rm -rf \
  artifacts/api-server/dist \
  artifacts/yt-mp3/dist \
  lib/api-client-react/dist \
  lib/api-zod/dist

find artifacts lib -type f -name '*.tsbuildinfo' -delete

echo "Removed generated build output and TypeScript metadata."
echo "Runtime data, active files, node_modules, the pnpm store, cookies, credentials, and yt-dlp were kept."
