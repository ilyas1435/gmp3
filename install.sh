#!/usr/bin/env bash
# install.sh — app build/deploy entry point. Invokes setup-server.sh for
# infrastructure by default; pass --skip-infra for app-only redeploys.
set -euo pipefail
SCRIPT_DIR="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SKIP_INFRA=false
for arg in "$@"; do
  [[ "$arg" == "--skip-infra" ]] && SKIP_INFRA=true
done

if ! $SKIP_INFRA; then
  bash "$SCRIPT_DIR/scripts/setup-server.sh"
fi

cd "$SCRIPT_DIR"
export PATH="$HOME/.local/bin:$PATH"
bash "$SCRIPT_DIR/scripts/ensure-pnpm.sh"
pnpm install --frozen-lockfile
pnpm build
echo "Install complete."
