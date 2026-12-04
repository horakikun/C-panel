# SSL / TLS management

Certbot + OpenSSL, driven from the panel. Everything is read from **real files**
on the server — there is no mock certificate data anywhere in the UI.

Paths the module owns:

| Source | Directory | Trusted |
|---|---|---|
| Let's Encrypt (production / staging) | `/etc/letsencrypt/live/<domain>/` | yes, except `--staging` |
| Local self-signed | `/etc/ssl/horeki/<domain>/` | no |
| nginx vhosts it edits | `/etc/nginx/sites-available/<domain>.conf` | — |

---

## 1. API

| Method | Path | What it does |
|---|---|---|
| `GET` | `/api/ssl` | Scans `/etc/letsencrypt/live` + `/etc/ssl/horeki` + tracked domains. Returns `certificates[]` (domain, issuer, notBefore/notAfter, `daysRemaining`, `percentRemaining`, `autoRenew`, `status`), `summary`, `tools` (certbot/openssl/nginx presence + versions), `nat` (private-IP analysis) and `scheduled` (certbot.timer / cron / deploy hook). |
| `POST` | `/api/ssl/issue` | `{ domain, email?, mode, includeWww?, force?, dryRun? }` — `mode` is `production` \| `staging` \| `self-signed`. |
| `POST` | `/api/ssl/renew` | `{ domain }` for one, `{}` (or `"*"`) for all → `certbot renew [--cert-name d] --non-interactive`, then `nginx -t && reload`. |
| `DELETE` | `/api/ssl/:domain` | Revoke + `certbot delete --cert-name` (or removes `/etc/ssl/horeki/<domain>`), comments TLS out of the vhost, reloads nginx. |
| `GET` | `/api/ssl/:domain/details` | Parses the live certificate with `openssl x509` (subject, issuer, serial, SANs, chain length, key type). |

### Status model

| Status | Meaning |
|---|---|
| `active` | valid, more than 30 days left |
| `expiring` | ≤ 30 days left (certbot normally renews at 30) |
| `expired` | `notAfter` in the past |
| `missing` | a tracked/hosted domain with no certificate on disk |

`daysRemaining` and `percentRemaining` are computed from the certificate's own
`notBefore`/`notAfter`, not from an assumed 90-day lifetime — a staging cert, a
self-signed cert and a 90-day LE cert all display correctly.

### Domain validation (before anything touches a shell)

`^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$` plus structural checks. Rejected:

* shell metacharacters — `example.com; rm -rf /`, `$(id)`, backticks, `|`, `&`, newlines
* traversal — `../../etc/passwd`, `example.com/../../etc`
* schemes, ports, paths, spaces, `*.wildcard`, trailing/leading hyphens
* IPv4 literals (`203.0.113.10`), single-label names (`localhost`), bad TLDs

Commands are then built as **argv arrays** and executed with `execFile` — never
through a shell string — so even a hypothetical bad domain could not run a
second command. Both layers are unit-tested.

---

## 2. Modes

### Let's Encrypt production / staging

```
certbot --nginx --cert-name <domain> -d <domain> [-d www.<domain>] \
        --non-interactive --agree-tos -m <email> [--staging] [--redirect]
```

`--nginx` writes the TLS server block and reloads nginx itself; the panel then
re-runs `nginx -t` + reload and **reports the real output**, including when
nginx rejects the config.

Staging is the safe way to test: same ACME flow, no rate limits, certificate
not trusted by browsers.

### Local self-signed (NAT / LXD dev)

```
openssl req -x509 -nodes -sha256 -days 825 \
  -subj /CN=<domain> -addext subjectAltName=DNS:<domain>,DNS:www.<domain> \
  -keyout /etc/ssl/horeki/<domain>/privkey.pem (0600) \
  -out    /etc/ssl/horeki/<domain>/fullchain.pem (0644)
```

then a `listen 443 ssl` block is appended to the existing HTTP vhost. Use it when
the container cannot be reached from the internet on port 80 — the certificate
still encrypts traffic, browsers just warn.

### NAT detection

`GET /api/ssl` classifies the server address (RFC1918 / CGNAT / loopback) from
what the box itself reports — nothing is hardcoded. On a private address it
returns `nat.private = true` and the panel shows a banner explaining that
HTTP-01 needs a public port-80 forward plus a DNS A record, with the exact
`iptables … DNAT` command (including that address) to copy.

---

## 3. Panel

**SSL / TLS** page (`src/pages/SSL.tsx`):

* live table — domain, issuer, expiry with progress bar, auto-renew, status badge
* tool badges (certbot / openssl / nginx / certbot.timer / deploy hook)
* NAT banner with copy-able port-forward command
* **Issue certificate** modal — domain input + quick-pick of hosted domains, admin
  e-mail, mode selector (production / staging / self-signed), *also cover www*,
  *redirect to HTTPS*, **Preview command** (`dryRun: true` → shows the exact argv
  without running it), and an inline output log with exit code, steps and hints
* **Renew** per certificate or **Renew all**
* **Details** drawer — live `openssl` parse, file paths, renewal config, checks
* **Delete** with a confirm dialog; the vhost is switched back to plain HTTP

Domains page: “Issue SSL” now hands the domain to this page instead of faking a
certificate locally.

---

## 4. Tests

```bash
cd /opt/horeki/app && npm run test:api        # 57 tests
node --test "src/server/tests/ssl.test.js"    # 32 of them are SSL
```

Covers: domain validation (injection, traversal, IPs, wildcards, bad labels),
e-mail validation, mode aliases, `daysRemaining` / `classifyCertificate` /
`remainingPercent` boundary maths (0, exactly 30, negative), argv construction
for issue/renew/delete/revoke/self-signed (including unsafe-argument refusal),
`openssl x509` parsing (both SAN output shapes), nginx config surgery
(`stripSslFromConfig`, `referencesCertificate`), NAT description and record
derivation.

---

## 5. On the server — verify

```bash
# 0. deploy the branch (see docs/SFTP-AND-DEPLOY.md)
cd /opt/horeki/app && sudo bash deploy/sync.sh
```

### 5.1 Tools and current state

The installer reports these in its summary and never installs certbot unless
`--domain` was given. On a fresh minimal box, check them yourself:

```bash
which certbot openssl nginx; certbot --version; systemctl is-active certbot.timer nginx
sudo certbot certificates
ls -l /etc/letsencrypt/live /etc/ssl/horeki 2>&1
```

The panel's `/api/ssl` reads exactly these; if `certbot certificates` lists a
domain, the panel lists it too. If `certbot` is missing, `GET /api/ssl` still
answers — `tools.certbot` is `false`, the page says so, and only *production* /
*staging* issuance is disabled. Self-signed mode only needs `openssl`, which the
installer installs from apt.

### 5.2 Through the API (same checks the UI performs)

```bash
  # admin / first-boot password (change it in the panel right after signing in)
  PW=${HOREKI_ADMIN_PASSWORD:-$(sudo cat /opt/horeki/data/initial-admin-password)}
  TOKEN=$(curl -s -X POST http://127.0.0.1:8091/api/auth/login \
    -H "content-type: application/json" \
    -d "{\"username\":\"admin\",\"password\":\"$PW\"}" | jq -r .token)
  echo "--- state ---"
  curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8091/api/ssl | jq "{summary, tools, nat: .nat|{ip,private}}"
  echo "--- validation (all must fail with a clear message) ---"
  for d in "example.com; rm -rf /" "../../etc/passwd" "203.0.113.10" "*.example.com"; do
    curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
      -d "{\"domain\":\"$d\",\"mode\":\"production\"}" http://127.0.0.1:8091/api/ssl/issue | jq -r .error
  done
  echo "--- dry run (no changes) ---"
  curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
    -d "{\"domain\":\"panel.example.com\",\"email\":\"admin@example.com\",\"dryRun\":true}" \
    http://127.0.0.1:8091/api/ssl/issue | jq -r .command
```

Expected: a rejected-domain line for each bad input, and the dry run prints the
exact `certbot …` command **without executing it**.

### 5.3 Self-signed end-to-end (works with no public IP)

```bash
  PW=${HOREKI_ADMIN_PASSWORD:-$(sudo cat /opt/horeki/data/initial-admin-password)}
  TOKEN=$(curl -s -X POST http://127.0.0.1:8091/api/auth/login -H "content-type: application/json" \
    -d "{\"username\":\"admin\",\"password\":\"$PW\"}" | jq -r .token)
  curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
    -d "{\"domain\":\"dev.example.test\",\"mode\":\"self-signed\"}" \
    http://127.0.0.1:8091/api/ssl/issue | jq "{ok, steps, certificate: .certificate|{domain,status,daysRemaining}}"
```

Then verify on disk and over the wire:

```bash
sudo ls -l /etc/ssl/horeki/dev.example.test
sudo openssl x509 -in /etc/ssl/horeki/dev.example.test/fullchain.pem -noout -subject -dates -ext subjectAltName
sudo openssl s_client -connect 127.0.0.1:443 -servername dev.example.test </dev/null 2>/dev/null | openssl x509 -noout -issuer -dates
curl -k https://127.0.0.1/ -H 'Host: dev.example.test'   # add --resolve if you test from another host
```

### 5.4 Let's Encrypt (only once port 80 is public)

Preconditions — check them before wasting a rate-limited attempt:

```bash
# DNS must resolve to the *public* address, not a private one
dig +short panel.example.com
# port 80 must reach the container from outside
curl -I http://panel.example.com/.well-known/acme-challenge/test
```

Then either from the panel (Mode = *Let's Encrypt Production*) or:

```bash
sudo certbot --nginx -d panel.example.com --non-interactive --agree-tos -m you@example.com
```

If DNS/port 80 are not ready, use Staging to test the flow:

```bash
sudo certbot --nginx -d panel.example.com --staging --non-interactive --agree-tos -m you@example.com
```

### 5.5 Renewal

```bash
sudo certbot renew --dry-run            # safe rehearsal
sudo certbot renew --non-interactive; sudo nginx -t && sudo systemctl reload nginx
systemctl list-timers certbot.timer      # or /etc/cron.d/certbot
```

Install the reload hook once so renewed certificates are actually served:

```bash
sudo mkdir -p /etc/letsencrypt/renewal-hooks/deploy
printf '#!/bin/sh\nnginx -t && systemctl reload nginx\n' | sudo tee /etc/letsencrypt/renewal-hooks/deploy/horeki-reload.sh
sudo chmod 755 /etc/letsencrypt/renewal-hooks/deploy/horeki-reload.sh
```

### 5.6 Delete

```bash
sudo certbot delete --cert-name panel.example.com --non-interactive
sudo nginx -t && sudo systemctl reload nginx
grep -n "ssl_certificate" /etc/nginx/sites-available/panel.example.com.conf || echo "no TLS directives left"
```

The panel's Delete button runs the same sequence (revoke → delete → strip TLS
from the vhost → reload) and returns every command's output.

---

## 6. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `certbot is not installed` (503) | `sudo apt-get install -y certbot python3-certbot-nginx` |
| Issue fails with “Timeout during connect” | DNS A record missing or port 80 not forwarded. On a NATed box (LXD/Proxmox): DNAT 80/443 from the host, then retry. Use Staging while iterating. |
| `too many certificates` | Rate limit. Switch to Staging mode, or wait for the weekly window. |
| Certificate issued but browser still shows the old one | No reload hook. Install `horeki-reload.sh` (5.5) or `sudo systemctl reload nginx`. |
| Panel shows a cert that `certbot certificates` does not | A stale directory under `/etc/letsencrypt/live`; Delete it from the panel (it removes the files). |
| `daysRemaining` looks wrong | It is parsed from the certificate itself; check `openssl x509 -noout -enddate -in <file>`. |
| nginx config test fails after a delete | The panel prints the nginx error and leaves the file on disk — fix the reported line, then `sudo nginx -t`. |
