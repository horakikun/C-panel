<div align="center">

# Horeki c-Panel v4.2

### The Lightweight, Open-Source Linux Control Panel Built for Speed, Isolation & Total Control

[![Version](https://img.shields.io/badge/version-v4.2-8b5cf6?style=for-the-badge)](https://github.com/horakikun/C-panel)
[![License](https://img.shields.io/badge/license-MIT-10b981?style=for-the-badge)](LICENSE)
[![Stack](https://img.shields.io/badge/stack-React%20%7C%20TypeScript%20%7C%20Node.js-38bdf8?style=for-the-badge)](#architecture)
[![Ubuntu](https://img.shields.io/badge/OS-Ubuntu%20%2F%20Debian%20%2F%20LXC-f97316?style=for-the-badge)](#quick-deploy-one-line-install)

**Stop paying monthly per-account taxes or burning gigabytes of RAM just to manage your own servers.**  
Horeki c-Panel gives developers, homelab builders, and hosting agencies a modern, glass-crafted control plane with **scoped multi-tenant sub-users**, **deep ROM-level theme customization**, **live server telemetry**, and **zero vendor lock-in**.

[Quick Deploy](#-quick-deploy-one-line-install) • [Why Horeki](#-why-developers--agencies-switch-to-horeki) • [Key Features](#-core-capabilities) • [Comparison](#-horeki-vs-legacy-panels) • [Architecture](#-architecture)

</div>

---

## Why Developers & Agencies Switch to Horeki

Most server control panels force an unfair trade-off: either you pay recurring license fees for bloated legacy software, or you run heavy multi-container stacks that eat half your RAM before a single website even loads.

**Horeki c-Panel was engineered from first principles to remove that friction:**

* **Zero Bloat, Maximum Density:** Runs on a lean Node.js + Vite/React footprint so your CPU and RAM stay dedicated to your clients' websites, databases, and apps—not the control panel itself.
* **Safe Multi-Tenant Sub-Users (v4.2):** Host multiple clients on a single server without spinning up separate heavy VMs for every account. Assign scoped domains, custom CPU/RAM/Disk quotas, per-module access toggles, and non-root OS sandboxes (`/usr/sbin/nologin` or jailed `/bin/rbash`).
* **True White-Label & ROM-Level Skinning (v4.1):** Make the panel unmistakably yours. Switch between 8 built-in skins (including OLED True Black, Midnight Cyber, and Terminal Matrix), inject live CSS, override logos/favicons, and save server-side theme snapshots.
* **Built for Real Linux Operations:** Manage Nginx vhosts, Let's Encrypt SSL, MariaDB/PostgreSQL, Cron jobs, UFW firewall rules, Cloudflare Tunnels, real-time logs, and web terminal sessions from one unified interface.
* **100% Open Source & Self-Hosted:** No telemetry, no hidden paywalls, no forced cloud accounts. Your server, your data, your rules.

---

## Horeki vs. Legacy Panels

| Capability | **Horeki c-Panel v4.2** | aaPanel | cPanel / Plesk |
|---|:---:|:---:|:---:|
| **Pricing** | **100% Free & Open Source** | Freemium (Paid Plugins) | Expensive Monthly / Per-Account |
| **Memory Footprint** | **Ultra-Light (Node + Nginx)** | Medium–Heavy | Heavy |
| **White-Label & Skin Engine** | **Built-in 8-Tab Studio + Live CSS** | Limited | Paid Add-on / Rigid |
| **Scoped Non-Root Sub-Users** | **Built-in Quotas + OS Sandbox** | Paid / Limited | Built-in (High License Cost) |
| **Cloudflare Tunnel Native** | **First-Class Integration** | Manual | Manual |
| **Modern UI/UX** | **React 19 + TypeScript + Glass UI** | Legacy Admin UI | Dated UI |
| **AI Operations Assistant** | **Built-in BYOK AI Drawer** | None | None |

---

## Core Capabilities

### 1. Safe Sub-Users & Resource Quotas *(New in v4.2)*
* **Private-Feeling Client Environments:** Each sub-user gets a dedicated workspace (`/var/www/tenants/<username>`), scoped domain list, and custom accent/title.
* **Granular Feature Control:** Enable or disable individual modules (`domains`, `databases`, `files`, `ssl`, `backups`, `cron`, etc.) per client.
* **Hard Security Boundaries:** Terminal access is **disabled by default** (`/usr/sbin/nologin`) with an optional **Jailed Non-Root Workspace** (`/bin/rbash`). Admin routes (`/api/security`, `/api/subusers`, `/api/customization`) are strictly blocked with `403 Forbidden`.
* **One-Click OS Sandbox Provisioning:** Automatically creates the non-root Linux user (`hk_<username>`) and locks directory permissions (`chmod 750`).

### 2. Ultimate Customization Studio *(v4.1)*
* **8 Pre-Built Skins:** Horeki Violet, OLED True Black, Midnight Cyber, Terminal Matrix, Aurora Ocean, Sunset Neon, Paper Minimal, and Pastel Glass.
* **Typography & Surface Controls:** Dynamic Google Fonts loader, global font scale, border-radius slider (`0px–24px`), card styles (`glass`, `solid`, `bordered`, `flat`), background patterns, and film-grain opacity.
* **Layout & Navigation Builder:** Left/Right sidebar toggle, resizable sidebar width, content density presets, sticky/compact topbar, and custom external sidebar links.
* **Agency Branding & Webhooks:** Custom logo/favicon URLs, branded footer, Discord/Slack/Telegram alert webhooks with live delivery testing, WCAG AA/AAA contrast checker, RTL support, and `.json`/`.css` theme export & snapshots.

### 3. Full-Stack Server Management
* **Websites, Domains & SSL:** Automated Nginx virtual hosts, reverse proxies, and Let's Encrypt SSL/TLS management.
* **Databases & Backups:** Create, inspect, and back up databases with scheduled retention.
* **Apps, Bots & File Manager:** Deploy Node.js/Astro/Python apps and Telegram bots, edit files directly in the browser, and monitor live CPU/RAM/Disk/Network telemetry.
* **Security & Diagnostics:** UFW firewall management, IP blocking, SSH key manager, and automatic frontend/backend crash diagnostics.

---

## Quick Deploy (One-Line Install)

Works on **Ubuntu 22.04 / 24.04**, **Debian 12**, bare-metal servers, VPS, and **LXC containers**.

### Standard Install (`main` branch)
```bash
curl -fsSL https://raw.githubusercontent.com/horakikun/C-panel/main/deploy/install.sh   | sudo REPO_URL=https://github.com/horakikun/C-panel.git BRANCH=main bash
```

### Install with Custom Domain + Free HTTPS
*(Point your domain's `A` record to your server IP first)*
```bash
curl -fsSL https://raw.githubusercontent.com/horakikun/C-panel/main/deploy/install.sh   | sudo REPO_URL=https://github.com/horakikun/C-panel.git BRANCH=main DOMAIN=panel.yourdomain.com bash
```

### Docker Compose (Fast Evaluation)
```bash
git clone -b main https://github.com/horakikun/C-panel.git
cd C-panel
docker compose up -d --build
```

### Updating an Existing Installation
```bash
sudo horeki update
```

---

## Architecture

```text
Browser (React 19 + TypeScript + Tailwind + Theme Engine)
        │
        ▼
Nginx Reverse Proxy / Cloudflare Tunnel
        │
        ├── Static Frontend (/opt/horeki/app/dist)
        └── Horeki API Engine (Node.js / Express on :8091)
                ├── Auth & Scoped Tenant RBAC Guard
                ├── System Telemetry & Log Streamer
                ├── Nginx / SSL / Database / Backup Ops
                └── Non-Root Linux Sub-User Sandbox (/var/www/tenants/*)
```

---

## Contributing & Support

Found a bug or want to request a module? Open an [Issue](https://github.com/horakikun/C-panel/issues) or submit a Pull Request on the `main` branch.

If Horeki c-Panel saved you time, RAM, or monthly licensing costs, **give this repository a Star** so more self-hosters and developers can discover it.
