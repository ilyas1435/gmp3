#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$SCRIPT_DIR/newpipe"
CACHE_DIR="${GMP3_CACHE_DIR:-$HOME/.cache/gmp3}"
JAR_PATH="$CACHE_DIR/newpipe-audio-probe.jar"
HASH_PATH="$CACHE_DIR/newpipe-audio-probe.sha256"
SOURCE_HASH="$(find "$PROJECT_DIR/src" -type f -name '*.java' -print0 | sort -z | xargs -0 sha256sum; sha256sum "$PROJECT_DIR/pom.xml")"
SOURCE_HASH="$(printf '%s' "$SOURCE_HASH" | sha256sum | cut -d' ' -f1)"

if [[ -s "$JAR_PATH" && -f "$HASH_PATH" && "$(cat "$HASH_PATH")" == "$SOURCE_HASH" ]]; then
  exit 0
fi

if ! command -v java >/dev/null 2>&1 || ! command -v mvn >/dev/null 2>&1; then
  echo "Java 17+ and Maven are required to build the NewPipe audio helper." >&2
  exit 1
fi

mkdir -p "$CACHE_DIR"
echo "[newpipe] Building the audio helper (first build downloads its Java dependencies)..."
mvn --batch-mode --no-transfer-progress -q -f "$PROJECT_DIR/pom.xml" -DskipTests package
install -m 644 "$PROJECT_DIR/target/gmp3-newpipe-audio-probe.jar" "$JAR_PATH.tmp"
mv "$JAR_PATH.tmp" "$JAR_PATH"
printf '%s\n' "$SOURCE_HASH" > "$HASH_PATH"
echo "[newpipe] Audio helper is ready."
