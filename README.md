# Horeki c-Panel v4.1 — Open-Source Self-Hosted Linux Control Panel

**Horeki c-Panel** is a modern, lightweight, production-ready Linux web hosting control panel built with **React 19, TypeScript, Tailwind CSS v4**, and a zero-bloat **Node.js / Express** system agent (`horeki-api`). It gives you full root control over websites, Nginx virtual hosts, SSL/TLS certificates, databases, Telegram bots & custom apps, real-time `/proc` telemetry, Cloudflare & Google Analytics style monitoring, backups, firewall rules, and Bring-Your-Own-AI assistants.


---

## What's New in v4.1 — Ultimate Customization Engine

- **Theme Engine & Skins Marketplace:** 8 one-click visual skins (Horeki Violet, OLED True Black, Midnight Cyber, Terminal Matrix, Aurora Ocean, Sunset Neon, Paper Minimal, Pastel Glass) + full semantic color pickers, auto-shade generator, and live **WCAG AA/AAA contrast checker**.
- **Typography, Shape & Surface Controls:** Dynamic Google Fonts loader, global font scale, border-radius slider (`0px–24px`), card surface styles (`glass`, `solid`, `bordered`, `flat`), background patterns (`grid`, `dots`, `mesh`, `none`), film grain opacity, and animation speed controls.
- **Layout & Navigation Builder:** Left/Right sidebar toggle, resizable sidebar width (`220px–320px`), sticky/compact header modes, header quick-action toggles, content density & max-width presets, and custom external sidebar links.
- **Agency White-Label Branding:** Custom logo URL, live favicon override, brand name, tagline, plan/storage labels, and optional branded footer bar.
- **Module Toggle & Alert Webhooks:** Show/hide individual panel modules cleanly and configure Discord, Slack, Telegram, or Custom HTTP webhooks with a live **Test Delivery** endpoint (`/api/customization/test-webhook`).
- **Accessibility & i18n:** High-contrast mode, color-blind vision filters (Deuteranopia, Protanopia, Tritanopia), and full RTL (`dir="rtl"`) layout support.
- **Live Custom CSS & Theme Versioning:** Real-time `<style>` injection escape hatch, server-side named Theme Snapshots (`/api/customization/snapshots`), and `.json` / `.css` theme export & import.

---

## Key Features

### Core Hosting & Server Management
- **Websites & Domains:** Automated Nginx virtual host provisioning, PHP-FPM / reverse-proxy support, DNS zone editor (`A, AAAA, CNAME, MX, TXT, NS`), Force HTTPS, and HSTS controls.
- **File Manager & SFTP:** Full directory browser confined safely to `/var/www` and `/opt/horeki/apps`, syntax-friendly code editor, upload/download, `chmod` permissions editor, `.tar.gz` / `.zip` compress & extract, and SFTP-only Linux user provisioning.
- **Database Management:** Provision and manage **MySQL 8.0, MariaDB 10.11, PostgreSQL 16**, and local **SQLite** databases, manage users/privileges, run live queries in the built-in Web SQL Console, and import/export `.sql` dumps.
- **SSL / TLS Manager:** Issue and renew Let's Encrypt ACME v2 certificates (with automatic local OpenSSL certificate fallback for private/testing IPs) and configure TLS policies.
- **Email & Cron Jobs:** Manage domain email accounts, quotas, forwarders, and real server cron jobs synced directly to `/etc/cron.d/horeki-jobs` with one-click manual execution.
- **Backups & Restore:** Generate real compressed `.tar.gz` full, database, or file snapshots, download archives directly, restore in one click, and schedule automated daily/weekly/monthly retention policies.

### Advanced Modules
- **Apps & Telegram Bot Hosting Manager:** Dedicated process supervisor under `/opt/horeki/projects` for **Node.js apps, Python apps, AI services, and Telegram Bots**. Includes an encrypted `.env` editor (`0600`), live SSE console log streaming (`stdout`/`stderr`), per-process RAM/PID tracking, auto-restart on crash, and GitHub webhook auto-redeploy URLs.
- **Traffic, Edge & Security Analytics (GA + Cloudflare Style):** Real-time active visitors, page views, unique visitors, bounce rate, top pages, referrers, device/browser breakdown, bandwidth usage, cached vs. uncached ratio, HTTP `2xx/3xx/4xx/5xx` breakdown, firewall threat events, **Under Attack Mode** (strict Nginx rate-limiting), and **Purge Cache**.
- **Security Center & Crash Diagnostics:** IP Blocker (UFW integration), Firewall Port Manager, OpenSSH `authorized_keys` manager, and automatic frontend/backend crash report logging.
- **Bring-Your-Own-AI Assistants:** Live server-side LLM proxy supporting **NVIDIA NIM (`nvapi-...`), OpenAI, Anthropic, Google Gemini, OpenRouter, Groq, Ollama**, and custom OpenAI-compatible endpoints with live server telemetry context injection.
- **Panel Customization:** White-label your panel name, tagline, plan label, storage badge, footer, and accent color live.
- **Real Web Terminal & `/proc` Telemetry:** Persistent multi-tab PTY bash terminal over SSE and zero-fake-data Linux CPU, RAM, Disk I/O, Network, Process, and Nginx log monitoring.

---

## Requirements

- **OS:** Ubuntu 22.04 LTS / 24.04 LTS or Debian 12 (root or `sudo` privileges)
- **Runtime:** Node.js `>= 20.19` or `22.x LTS`
- **Web Server:** Nginx (installed automatically by `deploy/install.sh`)
- **Optional:** Python 3 (for PTY terminal & Python bots), Certbot (Let's Encrypt), MySQL / MariaDB / PostgreSQL / SQLite3, UFW, Docker Engine

---

## Quick Start (Ubuntu One-Command Install)

```bash
git clone https://github.com/horakikun/C-panel.git
cd C-panel
sudo bash deploy/install.sh
```

To enable HTTPS automatically with Let's Encrypt on a custom domain (ensure your DNS `A` record points to your server's static IPv4 first):

```bash
sudo bash deploy/install.sh --domain panel.yourdomain.com
```

The installer builds the frontend, installs `src/server` dependencies, configures Nginx + `horeki-api.service` on `127.0.0.1:8091`, and prints your initial `admin` credentials.

---

## Local Development Setup

### 1. Start the Backend Agent (`horeki-api`)
```bash
cd src/server
npm install
HOREKI_DATA_DIR=./data HOREKI_API_PORT=8091 node index.js
```

### 2. Start the Frontend (Vite)
```bash
npm install
npm run dev
```

### 3. Production Build
```bash
npm run build
```

---

## Docker Deployment

```bash
docker compose up -d --build
```

The panel will be served on port `8080` by default (override with `HOREKI_PORT=9090 docker compose up -d`).

---

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `HOREKI_API_PORT` | `8091` | Local port for the `horeki-api` backend daemon |
| `HOREKI_DATA_DIR` | `/opt/horeki/data` | Persistent directory for state, SQLite DBs, backups, and SSL |
| `HOREKI_INITIAL_PASSWORD` | `horeki1234` | Initial admin password generated on first boot |
| `HOREKI_ALLOWED_ORIGIN` | *(same-origin)* | Optional comma-separated CORS allowlist |
| `HOREKI_REGISTRY_URL` | GitHub raw JSON | Custom App Store catalog URL |

---

## CLI Utilities

Reset the admin password safely without touching domains, databases, or backups:
```bash
node /opt/horeki/app/src/server/index.js --reset-password 'YourNewStrongPassword'
sudo systemctl restart horeki-api
```

---

## Architecture Overview

```text
├── src/
│   ├── App.tsx                 # Routing + Global ErrorBoundary & Crash Reporter
│   ├── store.tsx               # Panel state + Live /api/* hydration
│   ├── pages/
│   │   ├── Shell.tsx           # Sidebar, Topbar, ⌘K Command Palette
│   │   ├── Overview.tsx        # Real-time KPI & host telemetry
│   │   ├── Domains.tsx         # Nginx vHosts & DNS manager
│   │   ├── Projects.tsx        # App & Telegram Bot supervisor + .env + Webhooks
│   │   ├── Analytics.tsx       # Google Analytics + Cloudflare style edge engine
│   │   ├── Databases.tsx       # MySQL / MariaDB / PostgreSQL / SQLite + SQL Console
│   │   ├── Files.tsx           # File Manager, Code Editor, chmod, Zip/Extract, SFTP
│   │   ├── AI.tsx              # BYO-AI Providers (NVIDIA NIM, OpenAI, Gemini, Ollama)
│   │   ├── SSL.tsx             # Let's Encrypt ACME + OpenSSL TLS manager
│   │   ├── Security.tsx        # IP Blocker, UFW Firewall, SSH Keys, Crash Reports
│   │   ├── Customize.tsx       # White-label panel branding & theme customization
│   │   ├── Monitoring.tsx      # Task-Manager /proc telemetry & live log viewer
│   │   ├── Terminal.tsx        # Multi-tab persistent PTY Web Terminal
│   │   └── Extras.tsx          # Email, Software & PHP, Cron Jobs, Backups, Settings
│   └── server/
│       ├── index.js            # Core Express API, Auth, PTY, Files, Nginx, Apps
│       └── routes/
│           ├── ai.js           # Server-side LLM proxy (NVIDIA, OpenAI, Anthropic, Gemini)
│           ├── databases.js    # Real SQL engine CRUD, query runner, import/export
│           ├── backups.js      # Real .tar.gz snapshots, download, restore, scheduler
│           ├── projects.js     # Process supervisor for Bots/Apps + SSE logs + Webhooks
│           ├── analytics.js    # Nginx log & beacon analytics + Under Attack Mode
│           └── coreOps.js      # SSL, Crons, chmod/zip, Security, Customization, Crashes
└── deploy/
    └── install.sh              # One-shot Ubuntu/Debian production installer
```

---

## Security Notes

- Admin passwords are hashed with salted `scrypt` (`crypto.scryptSync` + timing-safe verification).
- Login endpoints enforce IP-based rate limiting and 24-hour expiring session tokens.
- File Manager operations enforce strict canonical path + symlink boundary checks.
- Project `.env` files and `state.json` are written with `0600` permissions.

---

## License

MIT License — free for personal and commercial self-hosted deployments.
