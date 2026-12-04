#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(git rev-parse --show-toplevel 2>/dev/null)" || {
  echo "Run this command from inside the cloned gmp3 repository." >&2
  exit 1
}
cd "$ROOT_DIR"

branch="$(git branch --show-current)"
if [[ "$branch" != "main" ]]; then
  echo "The updater only updates the main branch; current branch is '$branch'." >&2
  exit 1
fi

origin_url="$(git config --get remote.origin.url)"
case "$origin_url" in
  *github.com:ilyas1435/gmp3|*github.com:ilyas1435/gmp3.git|*github.com/ilyas1435/gmp3|*github.com/ilyas1435/gmp3.git)
    ;;
  *)
    echo "The origin remote is not ilyas1435/gmp3; refusing to update the wrong repository." >&2
    exit 1
    ;;
esac

# Permission-only changes (for example a manual chmod +x) are ignored so they
# never block an update; tracked content changes still stop the update.
if ! git -c core.fileMode=false diff --quiet || ! git diff --cached --quiet || [[ -n "$(git ls-files --others --exclude-standard)" ]]; then
  echo "There are local source changes. Commit or save them before updating." >&2
  exit 1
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

echo "Installed version: ${current_version}"
git fetch --prune origin main
remote_commit="$(git rev-parse origin/main)"

if [[ "$current_commit" == "$remote_commit" ]]; then
  echo "Already up to date (version ${current_version})."
  exit 0
fi

remote_version="$(git show origin/main:VERSION | tr -d '[:space:]')"
if [[ ! "$remote_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "The GitHub VERSION file is missing or invalid: '${remote_version}'." >&2
  exit 1
fi

echo "Updating to version ${remote_version}..."
git -c core.fileMode=false pull --ff-only origin main
pnpm install --frozen-lockfile
bash scripts/cleanup-generated.sh
bash scripts/configure-cloudshell-startup.sh
bash scripts/cloudshell-system-dependencies.sh
if ! bash artifacts/api-server/build-newpipe-helper.sh; then
  echo "NewPipe helper build failed; gmp3 will continue with yt-dlp for YouTube."
fi

installed_version="$(tr -d '[:space:]' < VERSION)"
package_version="$(node -p "require('./package.json').version")"
if [[ "$installed_version" != "$remote_version" || "$package_version" != "$installed_version" ]]; then
  echo "Version check failed: VERSION=${installed_version}, package.json=${package_version}, GitHub=${remote_version}." >&2
  exit 1
fi

echo "Update complete: gmp3 ${installed_version}"
echo "Start the app with: gmp3 start"
echo "Your local conversion history and uploads were not changed."
