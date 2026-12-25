#!/usr/bin/env bash
# scripts/setup-server.sh — idempotent 1:1 server infrastructure replication.
# Installs system binaries, runtimes, services, and proxy/WARP stack matching
# the gmp3 production environment. Safe to re-run.
set -euo pipefail

DRY_RUN=false
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=true ;;
  esac
done

run() {
  if $DRY_RUN; then echo "[dry-run] $*"; else eval "$@"; fi
}

log() { echo "[setup-server] $*"; }

# --- OS check ---
if ! grep -qiE "ubuntu|debian" /etc/os-release 2>/dev/null; then
  echo "This script targets Ubuntu/Debian." >&2
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive

# --- System packages ---
log "Installing system packages..."
run "apt-get update -qq"
run "apt-get install -y -qq curl git ffmpeg aria2 privoxy fail2ban ca-certificates gnupg lsb-release software-properties-common unzip"

# --- Node.js 22 ---
if ! command -v node >/dev/null 2>&1 || [[ "$(node -v)" != v22* ]]; then
  log "Installing Node.js 22..."
  run "curl -fsSL https://deb.nodesource.com/setup_22.x | bash -"
  run "apt-get install -y -qq nodejs"
fi
log "Node: $(node -v)"

# --- pnpm 10.26.1 ---
if ! command -v pnpm >/dev/null 2>&1; then
  log "Installing pnpm..."
  run "npm install -g pnpm@10.26.1"
fi
log "pnpm: $(pnpm --version)"

# --- PM2 ---
if ! command -v pm2 >/dev/null 2>&1; then
  log "Installing pm2..."
  run "npm install -g pm2"
fi
run "pm2 startup systemd -u root --hp /root >/dev/null 2>&1 || true"

# --- yt-dlp + JS runtime (deno) ---
if ! command -v deno >/dev/null 2>&1; then
  log "Installing deno (yt-dlp JS runtime)..."
  run "curl -fsSL https://deno.land/install.sh | sh"
  run "ln -sf /root/.deno/bin/deno /usr/local/bin/deno"
fi
if ! command -v yt-dlp >/dev/null 2>&1; then
  log "Installing yt-dlp..."
  run "curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp"
  run "chmod a+rx /usr/local/bin/yt-dlp"
fi
run "yt-dlp -U || true"

# --- Cloudflare WARP ---
if ! command -v warp-cli >/dev/null 2>&1; then
  log "Installing cloudflare-warp..."
  run "curl -fsSL https://pkg.cloudflareclient.com/pubkey.gpg | gpg --dearmor -o /usr/share/keyrings/cloudflare-warp-archive-keyring.gpg"
  run "echo 'deb [signed-by=/usr/share/keyrings/cloudflare-warp-archive-keyring.gpg] https://pkg.cloudflareclient.com/ $(lsb_release -cs) main' > /etc/apt/sources.list.d/cloudflare-client.list"
  run "apt-get update -qq"
  run "apt-get install -y -qq cloudflare-warp"
fi
# register if needed
if ! warp-cli registration show >/dev/null 2>&1; then
  log "Registering WARP..."
  run "warp-cli registration new || true"
fi
run "warp-cli mode proxy || true"
run "warp-cli proxy port 40000 || true"
run "warp-cli connect || true"

# --- Privoxy bridge ---
PRIVOXY_CFG="/etc/privoxy/config"
if ! grep -q "listen-address  127.0.0.1:8118" "$PRIVOXY_CFG" 2>/dev/null; then
  log "Configuring privoxy listen-address..."
  run "sed -i 's/^listen-address.*/listen-address  127.0.0.1:8118/' $PRIVOXY_CFG"
fi
if ! grep -q "forward-socks5t / 127.0.0.1:40000" "$PRIVOXY_CFG" 2>/dev/null; then
  log "Adding forward-socks5t rule..."
  run "echo 'forward-socks5t / 127.0.0.1:40000 .' >> $PRIVOXY_CFG"
fi
run "systemctl enable privoxy"
run "systemctl restart privoxy"

# --- Fail2ban ---
cat > /etc/fail2ban/jail.local <<'EOF'
[DEFAULT]
bantime = 24h
findtime = 10m
maxretry = 3

[sshd]
enabled = true
port = ssh
logpath = %(sshd_log)s
backend = %(sshd_backend)s

[recidive]
enabled = true
logpath = /var/log/fail2ban.log
banaction = %(banaction_allports)s
bantime = 30d
findtime = 1d
maxretry = 2
EOF
run "systemctl enable fail2ban"
run "systemctl restart fail2ban"

# --- Health check ---
log "Running health checks..."
for bin in node pnpm pm2 ffmpeg yt-dlp aria2c privoxy curl git; do
  if command -v "$bin" >/dev/null 2>&1; then echo "  OK: $bin"; else echo "  MISSING: $bin" >&2; fi
done
if curl -sS --max-time 10 --proxy http://127.0.0.1:8118 https://www.cloudflare.com/cdn-cgi/trace 2>/dev/null | grep -qE "warp=(on|plus)"; then
  echo "  OK: WARP bridge reports warp=on/plus"
else
  echo "  WARN: WARP bridge not reporting warp=on/plus" >&2
fi

log "Done."
