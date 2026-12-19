#!/usr/bin/env bash
# Make the gmp3 tools available on PATH and, on Google Cloud Shell only, reinstall
# system dependencies when a new session starts. On other Linux systems this just
# ensures ~/.local/bin is on PATH (no Cloud Shell-specific hook is written).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOCAL_BIN="$HOME/.local/bin"
LOCAL_LIB="$HOME/.local/lib/gmp3"
STATE_DIR="$HOME/.local/state/gmp3"
mkdir -p "$LOCAL_BIN" "$LOCAL_LIB" "$STATE_DIR"

install -m 755 "$SCRIPT_DIR/cloudshell-system-dependencies.sh" \
  "$LOCAL_LIB/cloudshell-system-dependencies.sh"

PROFILE="$HOME/.bashrc"
PATH_LINE='export PATH="$HOME/.local/bin:$PATH"'
touch "$PROFILE"
if ! grep -Fqx "$PATH_LINE" "$PROFILE"; then
  printf '\n# gmp3 tools\n%s\n' "$PATH_LINE" >> "$PROFILE"
fi

# Cloud Shell exposes COS_HOST / a markers file; other distros do not.
is_cloudshell() {
  [[ -n "${COS_HOST:-}" ]] && return 0
  [[ -f /etc/cloudshell/cloudshell-environment ]] && return 0
  [[ -n "${CODESPACE_NAME:-}" ]] && return 0
  return 1
}

if is_cloudshell; then
  CUSTOMIZE="$HOME/.customize_environment"
  BEGIN_MARKER="# >>> gmp3 managed Cloud Shell dependencies >>>"
  END_MARKER="# <<< gmp3 managed Cloud Shell dependencies <<<"
  TEMP_FILE="$(mktemp "$HOME/.customize_environment.XXXXXX")"
  trap 'rm -f "$TEMP_FILE"' EXIT

  if [[ -f "$CUSTOMIZE" ]]; then
    awk -v begin="$BEGIN_MARKER" -v end="$END_MARKER" '
      $0 == begin { skip = 1; next }
      $0 == end { skip = 0; next }
      !skip { print }
    ' "$CUSTOMIZE" > "$TEMP_FILE"
  else
    printf '#!/usr/bin/env bash\n' > "$TEMP_FILE"
  fi

  if ! head -n 1 "$TEMP_FILE" | grep -q '^#!'; then
    sed -i '1i#!/usr/bin/env bash' "$TEMP_FILE"
  fi

  printf -v QUOTED_HOME '%q' "$HOME"
  cat >> "$TEMP_FILE" <<EOF

$BEGIN_MARKER
GMP3_HOME=$QUOTED_HOME
export PATH="\$GMP3_HOME/.local/bin:\$PATH"
"\$GMP3_HOME/.local/lib/gmp3/cloudshell-system-dependencies.sh"
$END_MARKER
EOF

  chmod 755 "$TEMP_FILE"
  mv "$TEMP_FILE" "$CUSTOMIZE"
  trap - EXIT

  echo "Cloud Shell startup hook is ready (deps reinstall on boot)."
else
  echo "Non-Cloud-Shell Linux: ensured ~/.local/bin is on PATH; no Cloud Shell startup hook written."
fi

echo "  pnpm and the gmp3 shortcut use $LOCAL_BIN"
echo "  PATH is configured in $PROFILE"