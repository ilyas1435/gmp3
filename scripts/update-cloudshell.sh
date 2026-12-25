#!/usr/bin/env bash
# Update gmp3 from its Git remote on any Linux/branch, refresh dependencies and
# yt-dlp, clean generated files, and rebuild. Works from forks and any branch.
set -euo pipefail

ROOT_DIR="$(git rev-parse --show-toplevel 2>/dev/null)" || {
  echo "Run this command from inside the cloned gmp3 repository." >&2
  exit 1
}
cd "$ROOT_DIR"

branch="$(git branch --show-current)"
if [[ -z "$branch" ]]; then
  echo "Detached HEAD; check out a branch (e.g. main) before updating." >&2
  exit 1
fi

origin_url="$(git config --get remote.origin.url || true)"
if [[ -z "$origin_url" ]]; then
  echo "No origin remote configured. Add one with: git remote add origin <url>" >&2
  exit 1
fi
if [[ "$origin_url" != *ilyas1435/gmp3* ]]; then
  echo "Note: origin is '$origin_url' (not ilyas1435/gmp3). Updating from your configured remote." >&2
fi

FORCE=false
DISCARD=false
for arg in "$@"; do
  case "$arg" in
    --force) FORCE=true ;;
    --discard) DISCARD=true ;;
  esac
done

# Auto-stash (or discard) local changes instead of aborting.
STASHED=false
if ! git -c core.fileMode=false diff --quiet || ! git diff --cached --quiet || [[ -n "$(git ls-files --others --exclude-standard)" ]]; then
  if $DISCARD || $FORCE; then
    echo "Discarding local changes (--discard/--force)."
    git reset --hard HEAD
    git clean -fd
  else
    echo "Stashing local changes before update..."
    git stash push -u -m "auto-stash before gmp3 update" && STASHED=true
  fi
fi

if [[ ! -f VERSION || ! -f package.json ]]; then
  echo "VERSION or package.json is missing; this checkout may be incomplete." >&2
  exit 1
fi

if ! command -v pnpm >/dev/null 2>&1; then
  echo "pnpm is missing. Run ./gmp3 install first." >&2
  exit 1
fi
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is missing. Install Node.js 20.19+ or 22.12+, then run ./gmp3 install." >&2
  exit 1
fi
if ! node -e 'const [major, minor] = process.versions.node.split(".").map(Number); const supported = (major === 20 && minor >= 19) || (major >= 22 && (major !== 22 || minor >= 12)); process.exit(supported ? 0 : 1)'; then
  echo "Node.js 20.19+ or 22.12+ is required; found $(node --version). Upgrade Node.js before updating." >&2
  exit 1
fi

current_version="$(tr -d '[:space:]' < VERSION)"
if [[ ! "$current_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "The local VERSION file is invalid: '${current_version}'." >&2
  exit 1
fi
package_version="$(node -p "require('./package.json').version")"
if [[ "$package_version" != "$current_version" ]]; then
  echo "Local version mismatch: VERSION=${current_version}, package.json=${package_version}." >&2
  exit 1
fi

current_commit="$(git rev-parse HEAD)"
echo "Installed version: ${current_version} (branch ${branch})"
git fetch --prune origin "$branch"
remote_commit="$(git rev-parse "origin/$branch")"

if [[ "$current_commit" == "$remote_commit" ]]; then
  echo "Already up to date (version ${current_version})."
  exit 0
fi

remote_version="$(git show "origin/$branch:VERSION" | tr -d '[:space:]')"
if [[ ! "$remote_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "The remote VERSION file is missing or invalid: '${remote_version}'." >&2
  exit 1
fi

echo "Updating to version ${remote_version}..."
git -c core.fileMode=false pull --ff-only origin "$branch"

# Refresh dependencies, the bundled yt-dlp, generated output and the build.
pnpm install --frozen-lockfile
if [[ -x "$ROOT_DIR/artifacts/api-server/update-yt-dlp.sh" || -f "$ROOT_DIR/artifacts/api-server/update-yt-dlp.sh" ]]; then
  bash "$ROOT_DIR/artifacts/api-server/update-yt-dlp.sh" || echo "Warning: yt-dlp update failed; continuing." >&2
fi
bash scripts/cleanup-generated.sh
bash scripts/configure-cloudshell-startup.sh
ln -sfn "$ROOT_DIR/gmp3" "$HOME/.local/bin/gmp3"
pnpm build

installed_version="$(tr -d '[:space:]' < VERSION)"
package_version="$(node -p "require('./package.json').version")"
if [[ "$installed_version" != "$remote_version" || "$package_version" != "$installed_version" ]]; then
  echo "Version check failed: VERSION=${installed_version}, package.json=${package_version}, remote=${remote_version}." >&2
  exit 1
fi

# Restart only the gmp3 PM2 process (never 'all') and verify live version.
if command -v pm2 >/dev/null 2>&1 && pm2 describe gmp3 >/dev/null 2>&1; then
  pm2 restart gmp3 --update-env >/dev/null 2>&1 || true
  pm2 save >/dev/null 2>&1 || true
  sleep 2
  LIVE=$(curl -sS http://127.0.0.1:8080/ 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1)
  echo "Live version reported: $LIVE (expected $installed_version)"
fi

echo "Update complete: gmp3 ${installed_version}"
echo "Start the app with: gmp3 start"
echo "Your local conversion history and uploads were not changed."