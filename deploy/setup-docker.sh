#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  Horeki c-Panel — Docker Engine setup for VPS / LXC / Proxmox containers
#  Installs Docker + Compose v2, starts the daemon (systemd → service →
#  direct dockerd), and diagnoses the classic "daemon won't start in LXC"
#  case: missing `nesting=1,keyctl=1` on the Proxmox host.
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail

[[ ${EUID} -eq 0 ]] || { echo "Run as root: sudo bash deploy/setup-docker.sh" >&2; exit 1; }
export DEBIAN_FRONTEND=noninteractive

# ── Virtualization / nesting diagnosis ──────────────────────────────────────
VIRT="$(systemd-detect-virt -c 2>/dev/null || true)"
if [[ -z "$VIRT" || "$VIRT" == "none" ]]; then
  VIRT="$(tr '\0' '\n' </proc/1/environ 2>/dev/null | sed -n 's/^container=//p' | head -1 || true)"
fi
case "$VIRT" in
  lxc*)
    echo "LXC container detected."
    echo "Docker-in-LXC REQUIRES nesting on the Proxmox host (cannot be fixed from inside):"
    echo "    pct set <VMID> -features nesting=1,keyctl=1"
    echo "then restart this container (pct restart <VMID>) and re-run this script."
    echo "Unprivileged LXC: storage driver may need fuse-overlayfs — if 'docker info' fails"
    echo "with overlay errors, set storage-driver=vfs in /etc/docker/daemon.json."
    ;;
  docker|podman|containerd)
    echo "Container runtime detected ($VIRT): Docker daemon inside another container"
    echo "needs a privileged container with cgroup access — expect overlay/cgroup failures"
    echo "unless the host was started that way on purpose."
    ;;
  *) echo "Virtualization: ${VIRT:-bare-metal/unknown}" ;;
esac

# ── Install ─────────────────────────────────────────────────────────────────
if ! command -v docker >/dev/null 2>&1; then
  echo "Installing Docker Engine (docker.io + docker-compose-v2)..."
  apt-get update -qq >/dev/null
  apt-get install -y -qq docker.io docker-compose-v2 >/dev/null || \
    apt-get install -y -qq docker.io docker-compose-plugin >/dev/null || \
    apt-get install -y -qq docker.io >/dev/null
fi
command -v docker >/dev/null 2>&1 || { echo "ERROR: Docker installation failed." >&2; exit 1; }
docker --version

# ── Start the daemon: systemd → service → direct dockerd ───────────────────
start_daemon() {
  docker info >/dev/null 2>&1 && return 0
  systemctl start docker >/dev/null 2>&1 || true
  sleep 2; docker info >/dev/null 2>&1 && return 0
  service docker start >/dev/null 2>&1 || true
  sleep 2; docker info >/dev/null 2>&1 && return 0
  if command -v dockerd >/dev/null 2>&1; then
    nohup dockerd >/var/log/horeki-dockerd.log 2>&1 &
    sleep 3; docker info >/dev/null 2>&1 && return 0
  fi
  return 1
}

if start_daemon; then
  systemctl enable docker >/dev/null 2>&1 || true
  echo "Docker daemon is UP: $(docker --version)"
  docker compose version 2>/dev/null || echo "NOTE: docker compose plugin not available (v1 'docker-compose' may still work)."
  # Smoke test (skipped silently if the registry is unreachable)
  if timeout 60 docker run --rm hello-world >/dev/null 2>&1; then
    echo "Smoke test OK: hello-world ran successfully."
  else
    echo "NOTE: hello-world smoke test failed (registry unreachable, or nesting/cgroup limits on this host)."
  fi
else
  echo "ERROR: Docker daemon did not start. Recent dockerd log:" >&2
  tail -n 20 /var/log/horeki-dockerd.log >&2 2>/dev/null || true
  journalctl -u docker -n 20 --no-pager >&2 2>/dev/null || true
  case "$VIRT" in
    lxc*) echo "Most likely cause in LXC: nesting is disabled on the host — see instructions above." >&2 ;;
  esac
  exit 1
fi
