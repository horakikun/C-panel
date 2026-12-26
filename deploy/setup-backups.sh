#!/usr/bin/env bash
# Installs rclone for automated S3 / Backblaze B2 / Google Drive remote backups
set -euo pipefail

[[ ${EUID} -eq 0 ]] || { echo "Run as root: sudo bash deploy/setup-backups.sh" >&2; exit 1; }

if command -v rclone >/dev/null 2>&1; then
  rclone version | head -n 2
  exit 0
fi

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null
if apt-get install -y -qq rclone >/dev/null 2>&1; then
  rclone version | head -n 2
  exit 0
fi

curl -fsSL https://rclone.org/install.sh | bash
rclone version | head -n 2
