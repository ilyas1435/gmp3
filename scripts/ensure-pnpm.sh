#!/usr/bin/env bash
set -euo pipefail

LOCAL_ROOT="$HOME/.local"
LOCAL_BIN="$LOCAL_ROOT/bin"
PNPM_BIN="$LOCAL_BIN/pnpm"
mkdir -p "$LOCAL_BIN"
export PATH="$LOCAL_BIN:$PATH"

pnpm_is_10_26_1() {
  local candidate="$1"
  [[ -x "$candidate" ]] && [[ "$("$candidate" --version 2>/dev/null || true)" == "10.26.1" ]]
}

find_pnpm() {
  local candidate
  for candidate in \
    "$LOCAL_ROOT/node_modules/.bin/pnpm" \
    "$LOCAL_ROOT/lib/node_modules/pnpm/bin/pnpm.cjs" \
    "$PNPM_BIN"; do
    if pnpm_is_10_26_1 "$candidate"; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

PNPM_SOURCE="$(find_pnpm || true)"
if [[ -z "$PNPM_SOURCE" ]]; then
  if ! command -v npm >/dev/null 2>&1; then
    echo "npm is required to install pnpm 10.26.1 into persistent Cloud Shell storage." >&2
    exit 1
  fi
  if [[ -L "$PNPM_BIN" ]] && ! pnpm_is_10_26_1 "$PNPM_BIN"; then
    rm -f "$PNPM_BIN"
  fi
  npm install --prefix "$LOCAL_ROOT" --no-fund --no-audit pnpm@10.26.1
  PNPM_SOURCE="$(find_pnpm || true)"
fi

if [[ -z "$PNPM_SOURCE" ]]; then
  echo "Could not find pnpm 10.26.1 under $LOCAL_ROOT after installation." >&2
  exit 1
fi

if [[ "$PNPM_SOURCE" != "$PNPM_BIN" ]]; then
  ln -sfn "$PNPM_SOURCE" "$PNPM_BIN"
fi

if ! pnpm_is_10_26_1 "$PNPM_BIN"; then
  echo "Could not activate pnpm 10.26.1 at $PNPM_BIN." >&2
  exit 1
fi
