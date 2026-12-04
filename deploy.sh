#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  Horeki c-Panel — one command to install, on a fresh clone.
#
#      sudo bash deploy.sh                                  # → http://SERVER_IP
#      sudo bash deploy.sh --domain panel.example.com        # → https://panel.example.com
#
#  This is a thin wrapper: the real installer is deploy/install.sh, and this
#  file only exists so a fresh clone works with either entry point. Both are the
#  same script, so there is nothing to keep in sync.
#
#  The installer is idempotent and non-destructive:
#    • /opt/horeki/data (state, SFTP accounts, first-boot admin password) is kept
#    • an existing /etc/horeki/api.env is never overwritten
#    • certbot is installed only when --domain is given
#    • optional tools (openssl, ss, runuser, systemctl) are detected, not required
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]:-$0}")" && pwd)"
target="$here/deploy/install.sh"

if [[ ! -f "$target" ]]; then
  printf '  ✗ deploy/install.sh not found next to deploy.sh (%s)\n' "$here" >&2
  printf '    Clone the whole repository, not just this file:\n' >&2
  printf '      git clone <repo> && cd <repo> && sudo bash deploy.sh\n' >&2
  exit 1
fi

exec bash "$target" "$@"
