#!/usr/bin/env bash
# Installs and enables Redis Server for per-site object caching
set -euo pipefail

[[ ${EUID} -eq 0 ]] || { echo "Run as root: sudo bash deploy/setup-cache.sh" >&2; exit 1; }

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null
apt-get install -y -qq redis-server >/dev/null
systemctl enable --now redis-server
redis-cli ping
