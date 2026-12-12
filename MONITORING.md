# Logs & Monitoring — real Linux telemetry (zero fake data)

The Logs & Monitoring page and the `horeki-api` collector were rebuilt so that
**100% of metrics and log lines come from the host's real Ubuntu `/proc`,
`/sys`, cgroup and log files**. There are no mock generators, no seeded demo
logs and no fallback values anywhere in this path:

- empty log file → the UI shows *“No entries in this log yet”*;
- first sample after a cold start → rates are `null` (`deltaValid:false`) and
  the UI shows *“collecting…”* until a second real sample exists;
- unavailable hardware (SMART/NVMe temperature inside LXC) → `null` +
  `smartNote: "Unavailable in container"`, never an invented number.

## Backend — `horeki-api` endpoints (`src/server/`)

| Endpoint | Source of truth |
|---|---|
| `GET /api/monitoring/metrics?iface=eth0` | `/proc/stat` deltas (user/system/iowait/idle + per-core), `/proc/cpuinfo` + cpufreq, `/proc/loadavg`, `/proc/uptime`, `/proc/stat` ctxt, `/proc/meminfo` + cgroup v2 `memory.max/current`, `cpu.max` quota, `/proc/net/dev` deltas, `/sys/class/net/<iface>/speed`, `/proc/net/tcp(6)/udp(6)` connection counts, `/proc/mounts` + `statfs()` + `/proc/diskstats` deltas (read/write B/s, IOPS, I/O-active %), `/sys/block/*` rotational/model/transport (& cached `lsblk -J -b` when present) |
| `GET /api/monitoring/processes?limit=25` | `/proc/<pid>/stat|status|cmdline` (CPU% from utime+stime deltas) + `systemctl is-active` for nginx, horeki-api, mariadb/mysql, php*-fpm, sshd/ssh, fail2ban, docker, redis |
| `GET /api/monitoring/logs?source=access\|error\|panel\|system&vhost=&lines=&level=&status=&q=` | Tail of `/var/log/nginx/*.log` (auto-discovered vhosts, path-validated against that directory only), `journalctl -u horeki-api`, `/var/log/syslog` / `auth.log` / `journalctl`. Returns parsed entries + real window counts. Clear in the UI only clears the display buffer — it never touches server files. |
| `GET /api/monitoring/logs/sources` | Discovered log files per source (path, size, mtime) for the vhost picker |
| `GET /api/monitoring/stream` (SSE, `?token=` accepted) | Same collector pushed every 1s |
| `GET /api/stats` | Legacy repo endpoint, same fields as before, enriched with perCore/breakdown/rates |

Collector overhead: plain `fs.readFileSync` on `/proc`+`/sys` files and
`fs.statfsSync` — no shell pipelines per poll. `lsblk` (cached 30s),
`systemctl` (cached 5s) and `journalctl` (cached 3s) are the only child
processes, each with a timeout and graceful degradation.

### Nginx wiring (Ubuntu host)

The panel is served as static files; proxy the API to the agent:

```nginx
location /api/ {
    proxy_pass http://127.0.0.1:8091;
    proxy_set_header Authorization $http_authorization;
    proxy_read_timeout 60s;
}
# SSE (optional — the UI polls, this is for external consumers):
# location /api/monitoring/stream { proxy_pass http://127.0.0.1:8091; proxy_buffering off; }
```

Run the agent with the existing service: `horeki-api` on `127.0.0.1:8091`
(`src/server/package.json` → `node index.js`). It needs read access to
`/var/log/nginx`, `/var/log/syslog|auth.log` and permission to run
`journalctl` for the `horeki-api` unit (same user is enough on Ubuntu;
`systemd-journal` group also works).

### LXC notes

- cgroup v2 limits win over host RAM/CPU when they are lower
  (`memory.max`, `cpu.max` are reported as `cgroupLimited` / quota fields).
- Raw `/dev/nvme*` is usually blocked in LXC → SMART/temperature return
  `null` gracefully; disk rates still come from `/proc/diskstats`.
- Overlay filesystems are labelled **Virtual / Container Volume**.

## Frontend — `src/pages/Monitoring.tsx`

Windows-Task-Manager-style left rail (CPU / Memory / Disk / Network /
Processes & Services) with detail panes, live charts sampled from the
endpoints above (1s/2s/5s selectable, Pause/Resume), per-core grid toggle,
disk cards per mount with NVMe/SSD/HDD/LXC badges, auto-scaled network
axis (B/s → Gb/s from the real magnitude), sortable process table, service
health pills, and a real log viewer (source tabs, vhost filter,
severity/status-class filters, search, syntax-highlighted lines with
colour-coded HTTP status, Export `.log` of the actually-loaded lines, and
“Explain errors with AI” sending the visible error lines verbatim).

## Deployed preview (Vercel mirror)

`api/monitoring/*.js` mirrors the same collector against the serverless
Linux runtime's real `/proc` (behind Supabase session auth). Log endpoints
return the honest empty state there because the preview runtime has no
`/var/log/nginx` — on your Ubuntu host the same code tails the real files.
Throttled real snapshots (≤1/min/instance) are written to the
`monitoring_snapshots` table; telemetry itself is always read live.
