#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  Horeki c-Panel — one-shot installer (Ubuntu 22.04 / 24.04, Debian 12 ok)
#
#    git clone https://github.com/USER/horeki-cpanel.git
#    cd horeki-cpanel
#    sudo bash deploy/install.sh                              # → http://SERVER_IP
#    sudo bash deploy/install.sh --domain panel.example.com   # → https://panel.example.com
#
#    # or without cloning (edit the URL first):
#    curl -fsSL https://raw.githubusercontent.com/USER/horeki-cpanel/main/deploy/install.sh \
#      | sudo REPO_URL=https://github.com/USER/horeki-cpanel.git bash
#
#  After every `git push`:   sudo horeki update
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail
umask 022

DOMAIN="${DOMAIN:-}"; PORT="${PORT:-80}"; REPO_URL="${REPO_URL:-}"; BRANCH="${BRANCH:-}"
EMAIL="${EMAIL:-}"; APP_DIR="${APP_DIR:-/opt/horeki/app}"; YES="${YES:-0}"
API_PORT="${HOREKI_API_PORT:-8091}"
WEB_GROUP="${HOREKI_WEB_GROUP:-www-data}"
APP_HOME="/opt/horeki"; APP_USER="horeki"; NODE_MAJOR=22; CREATED_USER=0
SITE="/etc/nginx/sites-available/horeki.conf"; SITE_LINK="/etc/nginx/sites-enabled/horeki.conf"
SNIPPET="/etc/nginx/snippets/horeki-static.conf"; CONF="/etc/horeki.conf"

# ── output ──
c_g='' c_y='' c_r='' c_b='' c_0=''
if [[ -t 1 ]] && tput setaf 2 >/dev/null 2>&1; then
  c_g=$'\e[32m'; c_y=$'\e[33m'; c_r=$'\e[31m'; c_b=$'\e[1m'; c_0=$'\e[0m'
fi
info() { printf '\n%s\n' "${c_b}==>${c_0} $*"; }
step() { printf '    %s\n' "$*"; }
ok()   { printf '%s\n' "${c_g}  ✓${c_0} $*"; }
warn() { printf '%s\n' "${c_y}  !${c_0} $*" >&2; }
die()  { printf '%s\n' "${c_r}  ✗ $*${c_0}" >&2; exit 1; }
usage() {
  cat <<'EOF'
Horeki c-Panel — installer

  sudo bash deploy/install.sh [options]

Options (or the env var in brackets, when running through curl):
  --domain <host>  [DOMAIN]    panel.example.com → HTTPS via Let's Encrypt (A record must point here)
  --port <n>       [PORT]      HTTP port when no domain is set (default 80)
  --repo <url>     [REPO_URL]  git URL — only needed when running through curl
  --branch <name>  [BRANCH]    branch to clone (default: the repo's default branch)
  --email <mail>   [EMAIL]     Let's Encrypt account e-mail (optional)
  --dir <path>     [APP_DIR]   install directory (default /opt/horeki/app)
  --yes            [YES=1]     skip the confirmation prompt
  -h, --help                   show this help

Optional tools are detected, never forced. certbot is installed only when
--domain is given; nginx/openssl/ss/runuser/systemctl/cloudflared are reported
in the summary so a minimal container shows what is missing instead of failing
late. cloudflared is never installed here — connect a tunnel from the panel.
Re-running the installer never touches /opt/horeki/data (state, SFTP accounts,
the first-boot admin password) or an existing /etc/horeki/api.env.
EOF
}
trap 'rc=$?; if [[ $rc -ne 0 ]]; then printf "\n%s\n" "Install stopped (exit $rc). Fix the message above and run the same command again — re-running is safe." >&2; fi' EXIT

# ── options ──
while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain) [[ $# -ge 2 ]] || die "$1 needs a value"; DOMAIN="$2"; shift 2 ;;
    --port)   [[ $# -ge 2 ]] || die "$1 needs a value"; PORT="$2"; shift 2 ;;
    --repo)   [[ $# -ge 2 ]] || die "$1 needs a value"; REPO_URL="$2"; shift 2 ;;
    --branch) [[ $# -ge 2 ]] || die "$1 needs a value"; BRANCH="$2"; shift 2 ;;
    --email)  [[ $# -ge 2 ]] || die "$1 needs a value"; EMAIL="$2"; shift 2 ;;
    --dir)    [[ $# -ge 2 ]] || die "$1 needs a value"; APP_DIR="$2"; shift 2 ;;
    --yes|-y) YES=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "Unknown option: $1  (try --help)" ;;
  esac
done

DOMAIN="$(printf '%s' "$DOMAIN" | tr '[:upper:]' '[:lower:]' | tr -d ' \t')"
[[ "$PORT" =~ ^[0-9]+$ ]] && (( PORT >= 1 && PORT <= 65535 )) || die "Port must be a number between 1 and 65535 (got '$PORT')"
if [[ -n "$DOMAIN" ]]; then
  [[ "$DOMAIN" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$ ]] || die "'$DOMAIN' doesn't look like a domain name"
  PORT=80
fi
APP_DIR="${APP_DIR%/}"
[[ "$APP_DIR" == /* && "$APP_DIR" != "/" && -n "$APP_DIR" ]] || die "--dir must be an absolute path such as /opt/horeki/app"
case "$APP_DIR" in
  /home/*) warn "Installing under /home: nginx must be able to read it. If you ever get 403, move the app to /opt/horeki/app." ;;
esac

# ── helpers ──
as_app() { runuser -u "$APP_USER" -- env HOME="$APP_HOME" "$@"; }
server_ip() { hostname -I 2>/dev/null | awk '{print $1}'; }
node_ok() {
  command -v node >/dev/null 2>&1 &&
    node -e 'const [M,m]=process.versions.node.split(".").map(Number);process.exit((M===20&&m>=19)||(M===22&&m>=12)||M>22?0:1)' >/dev/null 2>&1
}
port_busy() {  # 0 = something other than nginx already listens on $1
  local l
  l="$(ss -ltnpH "sport = :$1" 2>/dev/null || true)"
  [[ -n "$l" ]] && ! grep -q '"nginx"' <<<"$l"
}
nginx_ctl() {
  nginx -t >/dev/null 2>&1 || { nginx -t 2>&1 | tail -n 5 >&2; die "nginx configuration test failed"; }
  if command -v systemctl >/dev/null 2>&1 && systemctl reload-or-restart nginx >/dev/null 2>&1; then
    systemctl enable nginx >/dev/null 2>&1 || true
    return 0
  fi
  nginx -s reload >/dev/null 2>&1 || nginx >/dev/null 2>&1 || die "Could not start nginx"
}

# ── steps ──
need_root() {
  if [[ ${EUID} -ne 0 ]]; then
    if [[ -n "${BASH_SOURCE[0]:-}" && -r "${BASH_SOURCE[0]}" ]] && command -v sudo >/dev/null 2>&1; then
      exec sudo env DOMAIN="$DOMAIN" PORT="$PORT" REPO_URL="$REPO_URL" BRANCH="$BRANCH" EMAIL="$EMAIL" APP_DIR="$APP_DIR" YES="$YES" \
        bash "${BASH_SOURCE[0]}" "$@"
    fi
    die "Run as root:  sudo bash deploy/install.sh"
  fi
}
check_os() {
  [[ -r /etc/os-release ]] && . /etc/os-release
  case "${ID:-}" in
    ubuntu|debian) ;;
    *) warn "Written for Ubuntu 22.04/24.04 — this machine is ${PRETTY_NAME:-unknown}. Continuing; report anything odd." ;;
  esac
  if [[ "${ID:-}" == "ubuntu" ]]; then
    case "${VERSION_ID:-}" in 22.04|24.04) ;; *) warn "Tested on Ubuntu 22.04 and 24.04 — this is ${VERSION_ID:-unknown}. Continuing." ;; esac
  fi
}
have() { command -v "$1" >/dev/null 2>&1; }
report_tools() {
  local missing=() line="" t
  for t in nginx git curl openssl ss runuser systemctl certbot cloudflared; do
    if have "$t"; then line+=" $(printf '%s' "$t")"; else missing+=("$t"); fi
  done
  step "detected:${line:- (none)}"
  if [[ ${#missing[@]} -gt 0 ]]; then
    step "not installed: ${missing[*]}"
    for t in "${missing[@]}"; do
      case "$t" in
        nginx|git|curl) step "  $t is required — this installer installs it from apt" ;;
        openssl|ss|runuser) warn "$t is missing — SSL details / port checks degrade gracefully, the panel still runs" ;;
        systemctl) warn "systemd is not running here — the API must be started by hand (the summary prints the command)" ;;
        certbot) [[ -n "$DOMAIN" ]] && step "  certbot will be installed for --domain $DOMAIN" || step "  certbot is optional: install it when you want Let's Encrypt (SSL page stays self-signed capable)" ;;
        cloudflared) step "  cloudflared is optional: needed only for Cloudflare Tunnels — install it from the panel's Community Installer, or see the Cloudflare page for the exact command" ;;
      esac
    done
  fi
}
preflight() {
  report_tools
  if command -v nginx >/dev/null 2>&1; then
    if ! dpkg -s nginx 2>/dev/null | grep -q 'Status: install ok installed' || [[ ! -d /etc/nginx/sites-available ]]; then
      die "An nginx that didn't come from apt is already installed ($(command -v nginx)) — aaPanel / 1Panel / OpenResty? Two nginx servers can't share ports 80/443. Use the Docker route on its own port instead (README → Docker)."
    fi
  fi
  if port_busy "$PORT"; then die "Port $PORT is already used by another program. Stop it, or pick another port: --port 8080"; fi
  if [[ -n "$DOMAIN" ]] && port_busy 443; then die "Port 443 is already used by another program."; fi
}
confirm() {
  if [[ "$YES" == "1" || ! -t 0 ]]; then return; fi
  local what="Install Horeki c-Panel: nginx + Node.js ${NODE_MAJOR}, app in $APP_DIR"
  if [[ -n "$DOMAIN" ]]; then what="$what, HTTPS for $DOMAIN"; fi
  read -r -p "$what. Continue? [Y/n] " ans
  case "${ans,,}" in n|no) info "Cancelled."; exit 0 ;; esac
}
install_packages() {
  info "Installing system packages"
  step "apt: nginx git curl ca-certificates openssl iproute2 util-linux"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq >/dev/null
  apt-get install -y -qq nginx git curl ca-certificates openssl iproute2 util-linux >/dev/null
}
install_node() {
  if node_ok; then step "Node.js $(node -v) already installed"; return; fi
  step "Installing Node.js ${NODE_MAJOR}.x (NodeSource)"
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
  node_ok || die "Node.js install did not give a usable node (need ≥ 20.19 or ≥ 22.12)"
}
setup_user() {
  if ! id -u "$APP_USER" >/dev/null 2>&1; then
    useradd --system --home-dir "$APP_HOME" --shell /usr/sbin/nologin "$APP_USER"
    CREATED_USER=1
  fi
  mkdir -p "$APP_HOME" "$APP_DIR"
  chown "$APP_USER:$APP_USER" "$APP_HOME"
  chown -R "$APP_USER:$APP_USER" "$APP_DIR"
}
fetch_code() {
  info "Getting the code"
  if [[ -d "$APP_DIR/.git" ]]; then
    step "Existing git checkout in $APP_DIR — pulling"
    as_app git -C "$APP_DIR" pull --ff-only --quiet || warn "Could not pull (offline, or local changes) — continuing with what is there"
  elif [[ -n "$LOCAL_SRC" && "$LOCAL_SRC" == "$APP_DIR" ]]; then
    step "Running from $APP_DIR — using it in place"
  elif [[ -n "$LOCAL_SRC" ]]; then
    step "Copying from $LOCAL_SRC"
    tar -C "$LOCAL_SRC" --exclude=node_modules --exclude=dist --exclude=dist.new --exclude=dist.prev --exclude='.env*' -cf - . | tar -C "$APP_DIR" -xf -
  else
    [[ -n "$REPO_URL" ]] || die "No source code found. Run this from inside the repo, or set REPO_URL=https://github.com/USER/REPO.git"
    [[ -z "$(ls -A "$APP_DIR" 2>/dev/null)" ]] || die "$APP_DIR exists and is not empty — remove it first, or run the installer from inside the repo"
    step "Cloning $REPO_URL"
    local args=()
    if [[ -n "$BRANCH" ]]; then args=(--branch "$BRANCH"); fi
    as_app git clone --quiet "${args[@]}" "$REPO_URL" "$APP_DIR"
  fi
  if [[ -z "$BRANCH" ]]; then BRANCH="$(as_app git -C "$APP_DIR" rev-parse --abbrev-ref HEAD 2>/dev/null || echo main)"; fi
  chown -R "$APP_USER:$APP_USER" "$APP_DIR"
  [[ -f "$APP_DIR/package.json" && -f "$APP_DIR/vite.config.ts" ]] || die "No Horeki app found in $APP_DIR (no package.json / vite.config.ts)"
}
build_app() {
  info "Building the panel (as $APP_USER)"
  as_app env APP_DIR="$APP_DIR" bash -c '
    set -euo pipefail
    cd "$APP_DIR"
    if [[ -f package-lock.json ]]; then npm ci --no-audit --no-fund --loglevel=error
    else npm install --no-audit --no-fund --loglevel=error; fi
    npm run build -- --logLevel warn
    node deploy/build-info.mjs dist 2>/dev/null || true
  '
  [[ -f "$APP_DIR/dist/index.html" ]] || die "Build finished without dist/index.html"
  ok "Built dist/index.html ($(du -h "$APP_DIR/dist/index.html" | cut -f1))"
}

# ── nginx ──
write_site() {  # plain | acme | tls
  local mode="$1" v6="" v6t="" name="_" extra=""
  if [[ -f /proc/net/if_inet6 ]]; then v6="    listen [::]:$PORT;"; v6t="    listen [::]:443;"; fi
  if [[ -n "$DOMAIN" ]]; then name="$DOMAIN"; fi
  mkdir -p /etc/nginx/snippets
  cat > "$SNIPPET" <<EOF
# Horeki c-Panel — shared static config (managed by deploy/install.sh)
root $APP_DIR/dist;
index index.html;

gzip on;
gzip_comp_level 5;
gzip_min_length 1024;
gzip_types text/css application/javascript application/json image/svg+xml;

add_header X-Content-Type-Options nosniff always;
add_header X-Frame-Options DENY always;
add_header Referrer-Policy no-referrer always;

location = /index.html {
    expires -1;
    try_files \$uri =404;
}
# Backend agent (systemd: horeki-api). Same origin → no CORS, no proxy config
# in the browser, and SFTP provisioning works from the panel.
location /api/ {
    proxy_pass http://127.0.0.1:$API_PORT;
    proxy_http_version 1.1;
    proxy_set_header Host \$host;
    proxy_set_header X-Real-IP \$remote_addr;
    proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto \$scheme;
    proxy_read_timeout 120s;
    client_max_body_size 64m;
}
location / {
    try_files \$uri \$uri/ /index.html;
}
location ~ /\. {
    deny all;
}
EOF
  case "$mode" in
    plain|acme)
      if [[ "$mode" == "acme" ]]; then extra=$'\n    location ^~ /.well-known/acme-challenge/ { root /var/www/certbot; }'; fi
      cat > "$SITE" <<EOF
# Horeki c-Panel — managed by deploy/install.sh
server {
    listen $PORT;
    ${v6}
    server_name $name;

    access_log /var/log/nginx/horeki.access.log;
    error_log  /var/log/nginx/horeki.error.log;
${extra}
    include $SNIPPET;
}
EOF
      ;;
    tls)
      cat > "$SITE" <<EOF
# Horeki c-Panel — managed by deploy/install.sh
server {
    listen 80;
    ${v6}
    server_name $DOMAIN;

    location ^~ /.well-known/acme-challenge/ { root /var/www/certbot; }
    location / { return 301 https://\$host\$request_uri; }
}

server {
    listen 443 ssl http2;
    ${v6t}
    server_name $DOMAIN;

    ssl_certificate     /etc/letsencrypt/live/$DOMAIN/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/$DOMAIN/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_prefer_server_ciphers off;
    ssl_session_cache shared:HorekiSSL:10m;
    ssl_session_timeout 1d;
    ssl_session_tickets off;

    access_log /var/log/nginx/horeki.access.log;
    error_log  /var/log/nginx/horeki.error.log;

    add_header Strict-Transport-Security "max-age=31536000" always;

    include $SNIPPET;
}
EOF
      ;;
  esac
}
enable_site() {
  ln -sfn "$SITE" "$SITE_LINK"
  if [[ "$PORT" == "80" && -L /etc/nginx/sites-enabled/default ]]; then
    step "Disabling Ubuntu's default nginx site (frees port 80)"
    rm -f /etc/nginx/sites-enabled/default
  fi
  nginx_ctl
}
enable_tls() {
  info "Enabling HTTPS for $DOMAIN"
  step "Installing certbot"
  export DEBIAN_FRONTEND=noninteractive
  apt-get install -y -qq certbot >/dev/null
  mkdir -p /var/www/certbot/.well-known/acme-challenge
  write_site acme
  enable_site
  step "Requesting a Let's Encrypt certificate (webroot)"
  local args=(--register-unsafely-without-email) log
  if [[ -n "$EMAIL" ]]; then args=(--email "$EMAIL"); fi
  log="$(mktemp)"
  if certbot certonly --webroot -w /var/www/certbot -d "$DOMAIN" --non-interactive --agree-tos --keep-until-expiring "${args[@]}" >"$log" 2>&1; then
    write_site tls
    enable_site
    mkdir -p /etc/letsencrypt/renewal-hooks/deploy
    cat > /etc/letsencrypt/renewal-hooks/deploy/horeki-reload.sh <<'EOF'
#!/bin/sh
# Reload nginx after each certificate renewal (created by the Horeki installer)
nginx -t && (systemctl reload nginx 2>/dev/null || nginx -s reload)
EOF
    chmod 755 /etc/letsencrypt/renewal-hooks/deploy/horeki-reload.sh
    rm -f "$log"
    ok "HTTPS enabled — https://$DOMAIN"
  else
    tail -n 15 "$log" >&2
    rm -f "$log"
    warn "Certificate request failed. The panel keeps working on http://$DOMAIN:$PORT"
    warn "Check that the DNS A record of $DOMAIN points to $(server_ip) and port 80 is open in your cloud firewall, then re-run this installer with the same --domain."
  fi
}
firewall() {
  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q 'Status: active'; then
    if [[ -n "$DOMAIN" ]]; then ufw allow 'Nginx Full' >/dev/null; step "ufw: allowed Nginx Full (80, 443)"
    else ufw allow "$PORT/tcp" >/dev/null; step "ufw: allowed $PORT/tcp"; fi
  fi
}
install_api() {
  info "Installing the backend API (systemd: horeki-api)"
  mkdir -p /opt/horeki/data /etc/horeki
  # Never recreate, never clean: state.json, the first-boot admin password file
  # and the SFTP account records live here and must survive a re-install.
  chown -R "$APP_USER:$APP_USER" /opt/horeki/data 2>/dev/null || true
  chmod 750 /opt/horeki/data
  if [[ -f /opt/horeki/data/state.json ]]; then step "keeping existing /opt/horeki/data/state.json"; fi
  if [[ ! -f /etc/horeki/api.env ]]; then
    if [[ -f "$APP_DIR/deploy/api.env.example" ]]; then
      install -m 640 "$APP_DIR/deploy/api.env.example" /etc/horeki/api.env
    else
      printf 'HOREKI_SFTP_ALLOWED_ROOTS=/var/www,/srv,/home/storage\nHOREKI_WEB_GROUP=%s\n' "${WEB_GROUP:-www-data}" > /etc/horeki/api.env
      chmod 640 /etc/horeki/api.env
    fi
    step "created /etc/horeki/api.env (edit it to change SFTP roots)"
  fi
  if [[ -d "$APP_DIR/src/server" ]]; then
    ( cd "$APP_DIR/src/server" && npm install --omit=dev --no-audit --no-fund --loglevel=error ) || warn "backend npm install failed — the API may not start"
  fi
  if [[ -f "$APP_DIR/deploy/horeki-api.service" ]] && command -v systemctl >/dev/null 2>&1; then
    install -m 644 "$APP_DIR/deploy/horeki-api.service" /etc/systemd/system/horeki-api.service
    systemctl daemon-reload
    systemctl enable --now horeki-api >/dev/null 2>&1 || systemctl restart horeki-api >/dev/null 2>&1 || true
    sleep 1
    if systemctl is-active --quiet horeki-api; then
      ok "horeki-api running on 127.0.0.1:$API_PORT (nginx proxies /api/)"
    else
      warn "horeki-api did not start — check: journalctl -u horeki-api -n 40"
    fi
  else
    warn "systemd not available — start the API manually: HOREKI_DIST_DIR=$APP_DIR/dist node $APP_DIR/src/server/index.js"
  fi
  # SFTP prerequisites — checked, never assumed
  if ! getent passwd nobody >/dev/null 2>&1; then
    warn "user 'nobody' is missing — SFTP accounts are created with a nologin shell; apt-get install -y passwd"
  fi
  if ! have sshd && ! have ssh; then
    warn "No OpenSSH server found — SFTP logins need it: apt-get install -y openssh-server"
  fi
  getent group sftpusers >/dev/null || groupadd --system sftpusers
  if ! grep -qE '^[[:space:]]*Subsystem[[:space:]]+sftp(-server)?[[:space:]]+' /etc/ssh/sshd_config 2>/dev/null; then
    warn "sshd has no 'Subsystem sftp' line — SFTP logins will fail."
    warn "Fix: echo 'Subsystem sftp internal-sftp' >> /etc/ssh/sshd_config && systemctl reload ssh"
  fi
}

install_cli() {
  if [[ -f "$APP_DIR/deploy/horeki" ]]; then
    cp "$APP_DIR/deploy/horeki" /usr/local/bin/horeki.new && chmod 755 /usr/local/bin/horeki.new && mv -f /usr/local/bin/horeki.new /usr/local/bin/horeki
  fi
  cat > "$CONF" <<EOF
# Written by deploy/install.sh — read by the "horeki" command
APP_HOME="$APP_HOME"
APP_DIR="$APP_DIR"
DATA_DIR="/opt/horeki/data"
APP_USER="$APP_USER"
DOMAIN="$DOMAIN"
PORT="$PORT"
BRANCH="$BRANCH"
CREATED_USER=$CREATED_USER
API_PORT="$API_PORT"
EOF
}
verify() {
  if curl -fsS -m 5 -H "Host: ${DOMAIN:-_}" -o /dev/null "http://127.0.0.1:$PORT/" 2>/dev/null; then
    ok "nginx is serving the panel on port $PORT"
  else
    warn "Could not fetch http://127.0.0.1:$PORT/ locally — have a look at: sudo horeki logs"
  fi
  if curl -fsS -m 5 "http://127.0.0.1:$API_PORT/api/health" >/dev/null 2>&1; then
    ok "backend API answers on 127.0.0.1:$API_PORT"
  else
    warn "backend API did not answer on 127.0.0.1:$API_PORT — journalctl -u horeki-api -n 40"
  fi
}
summary() {
  local url="http://$(server_ip)"
  if [[ "$PORT" != "80" ]]; then url="$url:$PORT"; fi
  if [[ -n "$DOMAIN" ]]; then url="https://$DOMAIN"; fi
  info "${c_g}Horeki c-Panel is installed${c_0}"
  cat <<EOF

    Panel      $url
    Code       $APP_DIR   (branch $BRANCH)
    Web root   $APP_DIR/dist
    API        systemd horeki-api → 127.0.0.1:$API_PORT   (sudo journalctl -u horeki-api -f)
    Nginx      $SITE
    Data       /opt/horeki/data   (state, SFTP accounts — never overwritten)
    First login
               user: admin
               password: sudo cat /opt/horeki/data/initial-admin-password
               (generated at first boot; the panel forces you to change it)

  Keep it current — after every \`git push\` on the server:

    sudo horeki update       # pull + build + reload (previous build is kept)
    sudo horeki rollback     # if an update ever misbehaves
    sudo horeki status | logs | uninstall

EOF
}

# ── main ──
SCRIPT_SOURCE="${BASH_SOURCE[0]:-}"; LOCAL_SRC=""
if [[ -n "$SCRIPT_SOURCE" && -f "$SCRIPT_SOURCE" ]]; then
  SCRIPT_DIR="$(cd -- "$(dirname -- "$SCRIPT_SOURCE")" && pwd)"
  if [[ -f "$SCRIPT_DIR/../package.json" && -f "$SCRIPT_DIR/../vite.config.ts" ]]; then LOCAL_SRC="$(cd -- "$SCRIPT_DIR/.." && pwd)"; fi
fi
need_root "$@"
check_os
preflight
confirm
install_packages
install_node
setup_user
fetch_code
build_app
install_api
info "Configuring nginx"
if [[ -n "$DOMAIN" ]]; then enable_tls; else write_site plain; enable_site; fi
firewall
install_cli
verify
summary
