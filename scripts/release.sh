#!/usr/bin/env bash
# scripts/release.sh — always: bump version, build, pm2 restart, commit+push
set -euo pipefail

if [ "${1:-}" != "patch" ] && [ "${1:-}" != "minor" ] && [ "${1:-}" != "major" ]; then
  echo "Usage: ./scripts/release.sh <patch|minor|major>"
  exit 1
fi

PART="${1:-patch}"

echo "== [release] typecheck =="
pnpm run typecheck >/dev/null 2>&1 || {
  echo "typecheck failed — aborting release"; exit 1;
}

echo "== [release] bump version ($PART) =="
CURRENT=$(cat VERSION)
# parse x.y.z
MAJOR=$(echo "$CURRENT" | cut -d. -f1)
MINOR=$(echo "$CURRENT" | cut -d. -f2)
PATCH=$(echo "$CURRENT" | cut -d. -f3)

case "$PART" in
  patch) PATCH=$((PATCH+1)) ;;
  minor) MINOR=$((MINOR+1)); PATCH=0 ;;
  major) MAJOR=$((MAJOR+1)); MINOR=0; PATCH=0 ;;
esac
NEW="$MAJOR.$MINOR.$PATCH"
echo "$NEW" > VERSION
node -e "const fs=require('fs');const p=JSON.parse(fs.readFileSync('package.json'));p.version='$NEW';fs.writeFileSync('package.json',JSON.stringify(p,null,2)+'\n');"

echo "== [release] build =="
pnpm build

echo "== [release] pm2 restart gmp3 (by name, never 'all') =="
if command -v pm2 >/dev/null 2>&1 && pm2 describe gmp3 >/dev/null 2>&1; then
  pm2 restart gmp3 --update-env >/dev/null 2>&1 && echo "pm2 gmp3 restarted" || echo "pm2 restart skipped (not running)"
  sleep 2
  LIVE=$(curl -sS http://127.0.0.1:8080/ 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1)
  echo "Live version reported: $LIVE (expected $NEW)"
  if [[ "$LIVE" != "$NEW" ]]; then
    echo "WARNING: live version mismatch" >&2
  fi
else
  echo "pm2 not available or gmp3 app not managed — skipping restart"
fi

echo "== [release] git commit + push =="
git add VERSION package.json artifacts lib
if git diff --cached --quiet; then
  echo "No changes staged to commit."
else
  git commit -m "Release $NEW"
fi
git push origin main

echo "== [release] done: $NEW =="
