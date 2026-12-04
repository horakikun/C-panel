#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  Install / refresh the Horeki backend API as a systemd service.
#  Safe to re-run — it only rewrites the unit, the env file and node_modules
#  inside /opt/horeki/app/src/server.
#
#      sudo bash deploy/install-api.sh
#
#  What it does:
#    • creates /opt/horeki/data (state.json — SFTP accounts live here, never
#      touched by a code sync) and /etc/horeki
#    • installs /etc/horeki/api.env from deploy/api.env.example (only if absent)
#    • installs + enables horeki-api.service bound to 127.0.0.1:8091
#    • verifies the SFTP prerequisites: OpenSSH internal-sftp, /usr/sbin/nologin,
#      the sftpusers group
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

APP_DIR="${HOREKI_APP_DIR:-/opt/horeki/app}"
DATA_DIR="${HOREKI_DATA_DIR:-/opt/horeki/data}"
API_USER="${HOREKI_APP_USER:-horeki}"
UNIT_SRC="$(cd -- "$(dirname -- "${BASH_SOURCE[0]:-$0}")" && pwd)/horeki-api.service"

c_g='' c_y='' c_r='' c_b='' c_0=''
if [[ -t 1 ]] && tput setaf 2 >/dev/null 2>&1; then
  c_g=$'\e[32m'; c_y=$'\e[33m'; c_r=$'\e[31m'; c_b=$'\e[1m'; c_0=$'\e[0m'
fi
info() { printf '\n%s\n' "${c_b}==>${c_0} $*"; }
step() { printf '    %s\n' "$*"; }
ok()   { printf '%s\n' "${c_g}  ✓${c_0} $*"; }
warn() { printf '%s\n' "${c_y}  !${c_0} $*" >&2; }
die()  { printf '%s\n' "${c_r}  ✗ $*${c_0}" >&2; exit 1; }

[[ ${EUID} -eq 0 ]] || die "Run with sudo:  sudo bash deploy/install-api.sh"
[[ -f "$APP_DIR/src/server/index.js" ]] || die "$APP_DIR/src/server/index.js not found — install the app first (deploy/install.sh)"
[[ -f "$UNIT_SRC" ]] || die "horeki-api.service not found next to this script"

info "Preparing directories"
mkdir -p "$DATA_DIR" /etc/horeki
if id -u "$API_USER" >/dev/null 2>&1; then
  chown -R "$API_USER:$(id -gn "$API_USER")" "$DATA_DIR"
fi
chmod 750 "$DATA_DIR"
ok "$DATA_DIR ready (state.json is never deleted by a code deploy)"

info "Environment"
if [[ -f /etc/horeki/api.env ]]; then
  step "/etc/horeki/api.env exists — left untouched"
else
  install -m 640 "$(dirname "$UNIT_SRC")/api.env.example" /etc/horeki/api.env 2>/dev/null \
    || { printf '# Horeki API settings\nHOREKI_SFTP_ALLOWED_ROOTS=/var/www,/srv,/home/storage\n' > /etc/horeki/api.env; chmod 640 /etc/horeki/api.env; }
  ok "created /etc/horeki/api.env from the example"
fi

info "Backend dependencies"
( cd "$APP_DIR/src/server" && npm install --omit=dev --no-audit --no-fund --loglevel=error )
ok "express + cors installed"

info "SFTP prerequisites"
if [[ -x /usr/sbin/nologin ]]; then ok "/usr/sbin/nologin present"; else
  warn "/usr/sbin/nologin missing — install openssh-server"; fi
getent group sftpusers >/dev/null || groupadd --system sftpusers
ok "group sftpusers exists"
if grep -qE '^\s*Subsystem\s+sftp(-server)?\s+' /etc/ssh/sshd_config 2>/dev/null; then
  ok "sshd has an sftp subsystem"
else
  warn "No 'Subsystem sftp' line in /etc/ssh/sshd_config — SFTP logins will fail."
  warn "Add and reload:  echo 'Subsystem sftp internal-sftp' >> /etc/ssh/sshd_config && systemctl reload ssh"
fi

info "Installing $UNIT_SRC"
install -m 644 "$UNIT_SRC" /etc/systemd/system/horeki-api.service
systemctl daemon-reload
systemctl enable --now horeki-api >/dev/null 2>&1 || systemctl restart horeki-api
sleep 1
systemctl is-active --quiet horeki-api && ok "horeki-api active (127.0.0.1:8091)" || {
  journalctl -u horeki-api -n 30 --no-pager >&2 || true
  die "horeki-api failed to start"
}

if curl -fsS -m 5 http://127.0.0.1:8091/api/health >/dev/null 2>&1; then
  ok "health check passed"
else
  warn "health check did not answer — journalctl -u horeki-api -n 50"
fi

printf '\nNext steps\n'
printf '    sudo bash deploy/sync.sh          # pull + build + restart (after every push)\n'
printf '    sudo horeki status                # version, URL, paths\n'
printf '    journalctl -u horeki-api -f       # follow the API log\n\n'
