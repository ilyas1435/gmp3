#!/usr/bin/env bash
# scripts/setup-server.sh — environment-aware, cross-distro infrastructure setup.
# Idempotent. Supports apt/dnf/yum/pacman/apk, systemd or non-systemd, root/sudo
# or user-space fallback (Cloud Shell / containers).
set -euo pipefail

SCRIPT_DIR="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DRY_RUN=false
for arg in "$@"; do
  case "$arg" in --dry-run) DRY_RUN=true ;; esac
done

log() { echo "[setup-server] $*"; }
run() { if $DRY_RUN; then echo "[dry-run] $*"; else eval "$@"; fi; }

# --- Privilege / environment detection ---
IS_ROOT=false
[[ "$(id -u)" -eq 0 ]] && IS_ROOT=true
SUDO=""
if ! $IS_ROOT && command -v sudo >/dev/null 2>&1; then SUDO="sudo"; fi
AS_ROOT() { if $IS_ROOT; then "$@"; elif [[ -n "$SUDO" ]]; then sudo "$@"; else "$@"; fi; }

# Detect distro family
DISTRO="unknown"
if [[ -f /etc/os-release ]]; then
  . /etc/os-release
  DISTRO="${ID:-unknown}"
fi
PKG_MGR="unknown"
for m in apt-get dnf yum pacman apk; do
  if command -v "$m" >/dev/null 2>&1; then PKG_MGR="$m"; break; fi
done

IS_CLOUD_SHELL=false
[[ -n "${CLOUD_SHELL:-}" ]] && IS_CLOUD_SHELL=true
[[ -d /google ]] && IS_CLOUD_SHELL=true

IS_CONTAINER=false
[[ -f /.dockerenv ]] && IS_CONTAINER=true
if command -v systemd-detect-virt >/dev/null 2>&1 && systemd-detect-virt -c >/dev/null 2>&1; then IS_CONTAINER=true; fi

HAS_SYSTEMD=false
if pidof systemd >/dev/null 2>&1; then HAS_SYSTEMD=true; fi

USER_BIN="$HOME/.local/bin"
mkdir -p "$USER_BIN"
export PATH="$USER_BIN:$PATH"

install_pkgs() {
  case "$PKG_MGR" in
    apt-get) run "$SUDO apt-get update -qq" && run "$SUDO apt-get install -y -qq $*" ;;
    dnf)     run "$SUDO dnf install -y -q $*" ;;
    yum)     run "$SUDO yum install -y -q $*" ;;
    pacman)  run "$SUDO pacman -Sy --noconfirm $*" ;;
    apk)     run "$SUDO apk add --no-cache $*" ;;
    *) log "No supported package manager found; skipping system packages." ;;
  esac
}

CORE_PKGS="curl git ffmpeg aria2 privoxy python3 unzip"
# distro-specific package names
case "$PKG_MGR" in
  apt-get) CORE_PKGS="curl git ffmpeg aria2 privoxy python3 unzip ca-certificates gnupg" ;;
  dnf|yum) CORE_PKGS="curl git ffmpeg aria2 privoxy python3 unzip" ;;
  pacman)  CORE_PKGS="curl git ffmpeg aria2 privoxy python unzip" ;;
  apk)     CORE_PKGS="curl git ffmpeg aria2 privoxy python3 unzip" ;;
esac

log "Distro=$DISTRO pkg=$PKG_MGR cloud_shell=$IS_CLOUD_SHELL container=$IS_CONTAINER systemd=$HAS_SYSTEMD"
if ! $DRY_RUN; then install_pkgs $CORE_PKGS; fi

# --- Node.js 22 ---
if ! command -v node >/dev/null 2>&1 || [[ "$(node -v 2>/dev/null)" != v22* ]]; then
  log "Installing Node.js 22..."
  case "$PKG_MGR" in
    apt-get)
      run "curl -fsSL https://deb.nodesource.com/setup_22.x | $SUDO bash -"
      run "$SUDO apt-get install -y -qq nodejs"
      ;;
    *)
      # fallback via nvm/fnm
      if command -v nvm >/dev/null 2>&1; then
        run "nvm install 22 && nvm use 22"
      elif command -v fnm >/dev/null 2>&1; then
        run "fnm install 22 && fnm use 22"
      else
        run "curl -fsSL https://fnm.vercel.app/install | bash"
        export PATH="$HOME/.local/share/fnm:$PATH"
        run "fnm install 22 && fnm use 22"
      fi
      ;;
  esac
fi
log "Node: $(node -v 2>/dev/null || echo missing)"

# --- pnpm ---
if ! command -v pnpm >/dev/null 2>&1; then
  log "Installing pnpm@10.26.1..."
  if $IS_ROOT || [[ -n "$SUDO" ]]; then
    run "$SUDO npm install -g pnpm@10.26.1"
  else
    run "npm install -g pnpm@10.26.1 --prefix \"$HOME/.local\" 2>/dev/null || npm install -g pnpm@10.26.1"
  fi
fi
log "pnpm: $(pnpm --version 2>/dev/null || echo missing)"

# --- pm2 ---
if ! command -v pm2 >/dev/null 2>&1; then
  log "Installing pm2..."
  run "npm install -g pm2"
fi
if $HAS_SYSTEMD; then
  TARGET_USER="${SUDO_USER:-$USER}"
  run "pm2 startup systemd -u $TARGET_USER --hp /home/$TARGET_USER >/dev/null 2>&1 || pm2 startup systemd -u root --hp /root >/dev/null 2>&1 || true"
fi

# --- deno (yt-dlp JS runtime) ---
if ! command -v deno >/dev/null 2>&1; then
  log "Installing deno..."
  run "curl -fsSL https://deno.land/install.sh | sh -s -- -y"
  if [[ -x "$HOME/.deno/bin/deno" ]]; then
    ln -sf "$HOME/.deno/bin/deno" "$USER_BIN/deno" 2>/dev/null || true
  fi
fi
export PATH="$HOME/.deno/bin:$PATH"

# --- yt-dlp ---
if ! command -v yt-dlp >/dev/null 2>&1; then
  log "Installing yt-dlp to user-space..."
  run "curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o \"$USER_BIN/yt-dlp\""
  run "chmod a+rx \"$USER_BIN/yt-dlp\""
fi
run "yt-dlp -U >/dev/null 2>&1 || true"

# --- Cloudflare WARP ---
WARP_AVAILABLE=false
if command -v warp-cli >/dev/null 2>&1; then WARP_AVAILABLE=true; fi
if ! $WARP_AVAILABLE; then
  log "Installing cloudflare-warp (best effort)..."
  case "$PKG_MGR" in
    apt-get)
      run "curl -fsSL https://pkg.cloudflareclient.com/pubkey.gpg | gpg --yes --dearmor -o /usr/share/keyrings/cloudflare-warp-archive-keyring.gpg"
      run "echo 'deb [signed-by=/usr/share/keyrings/cloudflare-warp-archive-keyring.gpg] https://pkg.cloudflareclient.com/ $(lsb_release -cs 2>/dev/null || echo jammy) main' > /etc/apt/sources.list.d/cloudflare-client.list"
      run "apt-get update -qq"
      run "apt-get install -y -qq cloudflare-warp || true"
      ;;
    *) log "WARP install not supported on this distro; skipping." ;;
  esac
  command -v warp-cli >/dev/null 2>&1 && WARP_AVAILABLE=true
fi

if $WARP_AVAILABLE; then
  if ! warp-cli registration show >/dev/null 2>&1; then
    log "Registering WARP..."
    run "warp-cli registration new || true"
  fi
  run "warp-cli mode proxy || true"
  run "warp-cli proxy port 40000 || true"
  if $HAS_SYSTEMD; then
    run "systemctl enable warp-svc 2>/dev/null || true"
    run "systemctl restart warp-svc 2>/dev/null || true"
  fi
  run "warp-cli connect || true"
else
  if $IS_CLOUD_SHELL || $IS_CONTAINER; then
    log "WARNING: Cloudflare WARP daemon not available in this environment; archive.org downloads will not be tunneled."
  else
    log "WARNING: warp-cli missing; WARP not configured."
  fi
fi

# --- Privoxy bridge ---
PRIVOXY_CFG="/etc/privoxy/config"
if [[ -f "$PRIVOXY_CFG" ]]; then
  if ! grep -q "listen-address  127.0.0.1:8118" "$PRIVOXY_CFG" 2>/dev/null; then
    # try to set listen-address
    if grep -q "^listen-address" "$PRIVOXY_CFG"; then
      run "$SUDO sed -i 's/^listen-address.*/listen-address  127.0.0.1:8118/' $PRIVOXY_CFG"
    else
      run "echo 'listen-address  127.0.0.1:8118' | $SUDO tee -a $PRIVOXY_CFG >/dev/null"
    fi
  fi
  if ! grep -q "forward-socks5t / 127.0.0.1:40000" "$PRIVOXY_CFG" 2>/dev/null; then
    run "echo 'forward-socks5t / 127.0.0.1:40000 .' | $SUDO tee -a $PRIVOXY_CFG >/dev/null"
  fi
fi

if $HAS_SYSTEMD; then
  run "$SUDO systemctl enable privoxy 2>/dev/null || true"
  run "$SUDO systemctl restart privoxy 2>/dev/null || true"
else
  # start privoxy in background if not running
  if ! pgrep -x privoxy >/dev/null 2>&1; then
    if command -v privoxy >/dev/null 2>&1; then
      run "privoxy $PRIVOXY_CFG >/tmp/privoxy.log 2>&1 &"
    fi
  fi
fi

# --- Python + edge-tts ---
run "$SUDO apt-get install -y -qq python3 python3-pip python3-venv 2>/dev/null || $SUDO dnf install -y python3 python3-pip 2>/dev/null || $SUDO yum install -y python3 python3-pip 2>/dev/null || $SUDO pacman -S --noconfirm python python-pip 2>/dev/null || $SUDO apk add --no-cache python3 py3-pip 2>/dev/null || true"
# global edge-tts
run "python3 -m pip install --upgrade edge-tts 2>/dev/null || pip3 install --upgrade edge-tts 2>/dev/null || true"
# project venv
if [[ -d "$SCRIPT_DIR/../artifacts/api-server" ]]; then
  VENV_DIR="$SCRIPT_DIR/../artifacts/api-server/.venv"
  if [[ ! -d "$VENV_DIR" ]]; then
    run "python3 -m venv \"$VENV_DIR\""
  fi
  run "\"$VENV_DIR/bin/pip\" install --upgrade edge-tts 2>/dev/null || true"
fi
# fail2ban removed (SSH hardening is separate from app setup)

# --- Health checks ---
log "Running health checks..."
for bin in node pnpm pm2 ffmpeg yt-dlp aria2c privoxy curl git; do
  if command -v "$bin" >/dev/null 2>&1; then echo "  OK: $bin"; else echo "  MISSING: $bin" >&2; fi
done
sleep 3
if curl -sS --max-time 10 --proxy http://127.0.0.1:8118 https://www.cloudflare.com/cdn-cgi/trace 2>/dev/null | grep -qE "warp=(on|plus)"; then
  echo "  OK: WARP bridge reports warp=on/plus"
else
  echo "  WARN: WARP bridge not reporting warp=on/plus (may be unsupported in this environment)" >&2
fi

log "Done."
keep-alive-timeout 30
socket-timeout 60
