# Horeki c-Panel — Implementation Changelog

All previously announced-but-stubbed ("Coming Soon" / "Preview only" / "Not Configured")
features are now implemented against real backend routes, and all hard-coded demo data
has been removed in favour of live API data.

## Backend (new / extended)

### `src/server/lib/totp.js` (new)
- RFC 6238 TOTP (SHA-1, 6 digits, 30 s) implemented natively — no dependencies.
- Base32 encode/decode, `otpauth://` URI generator, ±1 step drift tolerance.

### `src/server/routes/account.js` (new)
| Route | What it really does |
|---|---|
| `GET /api/ssl/audit?domain=` | Live TLS handshake via `node:tls` — protocol, cipher, chain trust, SANs, expiry, latency + letter grade |
| `GET /api/ssl/acme` | Real binary detection (certbot / openssl) → reports the actual ACME client |
| `GET /api/mail/status` | Probes Postfix/Dovecot via `systemctl`, webmail dir, live `postqueue` depth |
| `POST /api/mail/provision/:id` | Provisions real Maildir + Dovecot passwd-file (`doveadm pw` SHA512-CRYPT) + Postfix virtual alias map; graceful notes when daemons are absent |
| `POST /api/security/2fa/setup\|enable\|disable`, `GET /api/security/2fa` | Full TOTP 2FA lifecycle |
| `GET\|PUT /api/security/ip-allowlist` | IP / CIDR allow-list (IPv4 CIDR matching) |
| `GET\|POST\|DELETE /api/security/tokens` | Long-lived API tokens (`hki_…`), stored as SHA-256 hashes, TTL support |
| `GET /api/panel/info` | Real host facts (hostname, OS, CPU, RAM, Node) for the login screen |

### `src/server/index.js`
- `requireAuth` now accepts **API tokens** (`hki_…`) in addition to session tokens, and
  enforces the **IP allow-list** on every authenticated route.
- Login enforces the IP allow-list and **2FA TOTP** (`{ username, password, totp }`;
  returns `needsTotp: true` when a code is required).
- Apps/projects roots are env-overridable (`HOREKI_APPS_DIR`, `HOREKI_PROJECTS_DIR`).

### `src/server/routes/coreOps.js`
- Cron manual runs now record `lastExitCode` / `lastRunOk` telemetry.

## Frontend (placeholder → working)

- **SSL page** — "Run audit" button performs a real TLS probe with grade breakdown;
  ACME client / Certbot / OpenSSL status read live from the server; "Preview only"
  replaced by "Ready to issue".
- **Domains page** — "ACME / Certbot not wired" toast replaced by real issuance through
  `POST /api/ssl/issue` (certbot when available, OpenSSL fallback); "Create backup draft"
  replaced by real `POST /api/backups` `.tar.gz` snapshots; suspend/activate now synced
  to server state via `PATCH /api/domains/:id`.
- **Email page** — live Mail Queue (`postqueue`), real Postfix/Dovecot/Webmail status card,
  per-mailbox **Provision** action (Maildir + Dovecot passwd-file + Postfix aliases).
- **Cron page** — "Preview / Not Configured" badge → "Live · /etc/cron.d/horeki-jobs";
  failed-run counter driven by real exit codes.
- **Databases page** — "phpMyAdmin not configured" disabled button → working **Web SQL
  Console** picker backed by `POST /api/databases/:id/query` (mysql/psql/sqlite3 CLI);
  connection tab shows the real server IP (no more `SPECS.ipv4`).
- **Settings → Security** — 2FA setup/enable/disable with real TOTP codes; IP allow-list
  management (add/remove CIDR, enable/disable enforcement).
- **Settings → API** — real API token lifecycle (generate → show once → revoke).
- **AI page** — "Local preview only" copy corrected: profiles & keys live in the server
  vault (`/api/ai/assistants`, masked on read), chat runs through the `/api/ai/chat` proxy.
- **Login page** — fake sparkline/hard-coded stats replaced with real `/api/panel/info`
  host facts; 2FA code field appears automatically when 2FA is enabled.
- **AI helper strings** — all "Coming Soon / Not Configured" answers updated to reflect
  the working features.

## Fake data removed
`src/data/mock.ts` no longer contains demo server specs, domains, certificates,
databases, mailboxes, cron jobs, backups, notifications, PHP versions or software lists —
they were dead code and are gone. Only pure formatting helpers, the DNS starter
template and the provider catalog remain. Every screen reads live data from
`/api/domains`, `/api/ssl`, `/api/databases`, `/api/mail`, `/api/crons`, `/api/backups`,
`/api/stats`, `/api/monitoring/*` and `/api/panel/info`.

## Verification
- `npm run build` → TypeScript **0 errors**, Vite bundle built.
- Backend smoke test against the running API: **22/22 checks passed**, including a live
  TLS probe of github.com (grade A+, TLSv1.3), full 2FA cycle (enable → enforced login →
  disable), IP allow-list enforcement, API token create/use/revoke, certificate issuance
  and real bash cron execution.
