# Horeki c-Panel

Dark glass UI wala hosting control panel — domains, SSL/TLS, databases, files, AI assistant attach karne wala panel.

> **Kya real hai:** login (token auth + forced first password change), SSL/TLS (certbot/openssl — issue, renew, delete), SFTP users (folder + read-only/read-write), file manager, terminal aur system metrics — ye sab asli server par kaam karte hain.
> **Kya abhi UI-only hai:** domains/DNS wizard, databases, mail, PHP install, Cron/backup ke kuch buttons — ye demo data dikhate hain, panel unhe server par apply nahi karta. Jahan aisa hai wahan saaf likha hai.

---

## 1. Server par lagao (Ubuntu 22.04 / 24.04) — 2 minute

```bash
# apne laptop par: code ko GitHub par push karo (ek baar)
git init && git add . && git commit -m "first"
git remote add origin https://github.com/YOUR-USER/horeki-cpanel.git
git push -u origin main

# server par (fresh Ubuntu, root ya sudo wala user):
git clone https://github.com/YOUR-USER/horeki-cpanel.git
cd horeki-cpanel
sudo bash deploy.sh          # = deploy/install.sh (same script ka shim)
```

Installer karta hai: nginx + Node.js 22 install → code `/opt/horeki/app` me → build → nginx site → API service → firewall (sirf agar ufw already on hai). End me URL print hota hai: `http://SERVER_IP`.

**Pehla login:** koi default password nahi hai. Install ke waqt
`/opt/horeki/data/initial-admin-password` generate hota hai (0600):

```bash
sudo cat /opt/horeki/data/initial-admin-password   # user: admin
```

Us password se sign in karo — panel khud 12+ characters ka naya password set
karwayega, uske baad hi baaki pages khulte hain.

Installer **non-destructive** hai: dobara chalane par `/opt/horeki/data`
(state, SFTP accounts, password file) aur maujooda `/etc/horeki/api.env` nahi
chhedta. Optional tools (`certbot`, `openssl`, `ss`, `runuser`, `systemctl`)
detect hote hain — minimal container me bhi install rukta nahi, summary batati
hai kya missing hai.

Bina clone kiye (URL me apna repo daalo):

```bash
curl -fsSL https://raw.githubusercontent.com/YOUR-USER/horeki-cpanel/main/deploy/install.sh \
  | sudo REPO_URL=https://github.com/YOUR-USER/horeki-cpanel.git bash
```

### Domain + HTTPS ke saath

DNS me pehle A record banao (`panel.example.com → server IP`), phir:

```bash
sudo bash deploy/install.sh --domain panel.example.com
```

Let's Encrypt certificate auto-issue hota hai, HTTP → HTTPS force, auto-renew hook bhi lag jata hai. Options: `--port 8080`, `--email you@example.com`, `--branch`, `--help`.

### Server par yehi cheezein milti hain (1Panel ke `1pctl` jaisa)

| Command | Kaam |
|---|---|
| `sudo horeki status` | version, commit, URL, paths, API health |
| `sudo horeki update` / `sync` | safe pull → tests → build → **API restart** → nginx reload (details: [`docs/SFTP-AND-DEPLOY.md`](docs/SFTP-AND-DEPLOY.md)) |
| `sudo horeki build` | maujooda code se rebuild, pull nahi |
| `sudo horeki restart` | `horeki-api` restart + nginx reload |
| `sudo horeki rollback` | pichle build par wapas (1 second) |
| `sudo horeki logs [N]` | panel ke nginx + API logs |
| `sudo horeki sftp` | SFTP accounts, folders aur permission mode list |
| `sudo horeki uninstall` | sab hatana (nginx aur certificates rehte hain) |

**SSL / TLS:** panel ke **SSL / TLS** page par sab kuch real hai — `GET /api/ssl`
`/etc/letsencrypt/live` aur `/etc/ssl/horeki` scan karta hai, aur issue / renew /
delete asli `certbot` / `openssl` chalate hain (koi mock data nahi). Teen modes:
**Let's Encrypt Production**, **Staging** (rate-limit safe test), aur
**Local Self-Signed (NAT / LXD Dev)** — jo bina public port 80 ke kaam karta hai.
NAT/private IP ho to panel warning banner aur port-forward command dikhata hai
(IP wahi dikhta hai jo server khud report karta hai — koi hardcoded address nahi). Detail + verification commands:
[`docs/SSL.md`](docs/SSL.md).

**SFTP/FTP accounts:** panel ke **File Manager → FTP / SFTP Users** se banao.
Har account ka ek folder hota hai aur ek permission level — **read-only** ya
**read & write**. Path validate hota hai (`..` traversal, `/etc`, allow-list se
bahar — sab reject), shell `/usr/sbin/nologin`, aur SFTP OpenSSH `internal-sftp`
se chalta hai. Panel sirf wahi host/port dikhata hai jo measued hai; private
bridge address ho to "tunnel karo" warning bhi dikhti hai. Poora detail:
[`docs/SFTP-AND-DEPLOY.md`](docs/SFTP-AND-DEPLOY.md).

**Cloudflare (CDN + Tunnel):** sidebar → **Network → Cloudflare**. Apna API token
paste karo (scopes: Zone:Read, DNS:Edit, Account:Cloudflare Tunnel:Edit) — token
sirf server par `/etc/horeki/cloudflare-token` (0600) me rehta hai, kabhi browser
response me nahi, kabhi log me nahi. Zones/DNS records list hote hain aur A/AAAA/
CNAME ka **proxied** toggle asli `PATCH` chalata hai. Tunnel NAT/LXD boxes ke liye
hai: panel tunnel + proxied CNAME banata hai, phir local config likhta hai; agar
`cloudflared` install nahi hai to wo saaf-saaf batata hai aur install commands
deta hai (fake "connected" nahi). Detail:
[`docs/CLOUDFLARE-AND-COMMUNITY.md`](docs/CLOUDFLARE-AND-COMMUNITY.md).

**Community Installer:** sidebar → **Server → Community Installer**. Catalog data
ke roop me hai (argv steps + verified check), `planInstall()` root / apt /
dependency pehle check karta hai, aur "installed" tabhi kehta hai jab verify
command pass ho. Koi simulated progress nahi — exit code aur output asli.
**Domains → Check DNS** ab real `getent` lookup hai, aur **Software** page
systemd units ko asli `systemctl` se start/stop karta hai (koi simulation nahi).

---

## 2. Update kaise laate hain

**Tarika A — manual (recommended, sabse simple):**

1. Mujhe bolo kya badalna hai → main code badalta hoon
2. Laptop par: `git add . && git commit -m "update" && git push`
3. Server par: `sudo horeki update` → browser me `Ctrl+Shift+R`

`horeki update` = `deploy/sync.sh`, jo ye sab khud handle karta hai:

```
ownership (dubious ownership) → .env backup → tracked edits stash
→ untracked uploads safe → tests → atomic build (dist.new → dist, purana dist.prev)
→ horeki-api restart + health check → nginx -t && reload
```

Kuch toot jaye to `sudo horeki rollback` (panel) ya
`sudo journalctl -u horeki-api -n 50` (API).

**Backend API ek baar install karna zaroori hai** (fresh server par):

```bash
sudo bash deploy/install-api.sh    # horeki-api.service + /etc/horeki/api.env + /opt/horeki/data
```

Iske baad nginx `/api/` ko `127.0.0.1:8091` par proxy karta hai — panel aur API
ek hi origin par, koi CORS/proxy config browser me nahi.

**Tarika B — auto-deploy (push = live):** `.github/workflows/deploy.yml` har push par build karta hai. Deploy target chuno — repo me **Settings → Secrets and variables → Actions**:

| `DEPLOY_METHOD` variable | Kya chahiye |
|---|---|
| `pages` | kuch nahi — Settings → Pages → Source: *GitHub Actions*. URL: `https://<user>.github.io/<repo>/` |
| `ssh` | Secret `SSH_PRIVATE_KEY` (deploy user ki private key) + Variables `DEPLOY_USER`, `DEPLOY_HOST`, `DEPLOY_PATH` (e.g. `/opt/horeki/app/dist`) |

SSH tarika installer ke saath use karne ke liye server par ek baar:
```bash
sudo usermod -aG horeki DEPLOY_USER
sudo chmod 2775 /opt/horeki/app /opt/horeki/app/dist
```

Variable set na ho to sirf build hota hai, deploy nahi (safe default).

---

## 3. Docker tarika (jab server par pehle se aaPanel / 1Panel ho)

Dono panels apna nginx rakhte hain, isliye apt wala installer unke saath takrayega. Docker me panel alag port par chalta hai:

```bash
git clone https://github.com/YOUR-USER/horeki-cpanel.git && cd horeki-cpanel
docker compose up -d --build          # http://SERVER_IP:8080
# update:
git pull && docker compose up -d --build
```

Port badalna ho: `HOREKI_PORT=9090 docker compose up -d --build`.

> **Dhyan rahe:** Docker image sirf **static UI** hai (nginx, koi Node runtime nahi) —
> `/api` routes nahi chalte, na login, na SSL/SFTP/terminal. Full panel ke liye
> `deploy.sh` (upar §1) hi use karo. Isliye aaPanel/1Panel wale server par bhi
> better option hai: unka nginx chhod do, panel ko `/opt/horeki` me `deploy.sh`
> se install karo aur port 8080 par point karo.

---

## 4. Customization — kahan kya hai

Code jaan-boojh kar chhote files me toda gaya hai taaki ek request = ek file.

| Aap kya bolenge | Main kahan badlunga |
|---|---|
| Login page, username/password fields, branding | `src/pages/Login.tsx` |
| Colour, glass effect, corner radius, dark/light theme | `src/index.css` (sab upar tokens me) |
| Sidebar pages, topbar, ⌘K search | `src/pages/Shell.tsx` |
| Overview dashboard, KPIs, charts | `src/pages/Overview.tsx` |
| Domain add wizard, DNS editor, domain drawer | `src/pages/Domains.tsx` |
| SSL wizard, TLS policy, certificate details | `src/pages/SSL.tsx` |
| Database wizard, users, query console | `src/pages/Databases.tsx` |
| AI providers, attach flow, chat UI | `src/pages/AI.tsx`, `src/components/ai.tsx` |
| AI ke jawab / behaviour | `src/components/ai.tsx` → `buildReply()` |
| Naya AI provider (xAI, DeepSeek…) | `src/data/mock.ts` → `PROVIDERS` + `src/types.ts` → `ProviderId` |
| Server ka naam, IP, plan, specs, demo data | `src/data/mock.ts` → `SPECS` |
| Naya page add karna | `src/types.ts` (Page) + `src/pages/Shell.tsx` (PAGE_META/NAV) + `src/App.tsx` |
| Buttons, modals, tables, toggles (design system) | `src/components/ui.tsx` |
| **Backend jodna (real nginx/SSL/DB)** | `src/store.tsx` — saare panel actions (`addDomain`, `addCert`, `addDb`…) yahin hain, yahin se `fetch('/api/…')` aayega |
| Installer / update script | `deploy/install.sh`, `deploy/horeki`, `deploy/sync.sh` |
| SFTP path/permission rules | `src/server/sftp.js` (+ `src/server/tests/sftp.test.js`) |
| SSL domain/expiry/command rules | `src/server/ssl.js` (+ `src/server/tests/ssl.test.js`) |
| SSL API endpoints | `src/server/index.js` → `// SSL / Certbot management` |
| SSL page (issue modal, live table) | `src/pages/SSL.tsx` · types in `src/types.ts` |
| SFTP account UI | `src/pages/Files.tsx` → "FTP / SFTP Users" modal |
| SFTP allow-list, host, port | `/etc/horeki/api.env` (server par) |

Naye chat me mujhe sirf ye do cheezein do: repo ka latest code (ya project folder) + "kya badalna hai". Main pichli baat yaad nahi rakhta, isliye code hi source of truth hai.

---

## 5. Agla step: real panel (backend)

Abhi sab kuch browser me simulate hota hai. Real banane ke liye chahiye:

1. **API service** (Node/Fastify ya Go) — `src/store.tsx` ke actions ko `/api/domains`, `/api/ssl`, `/api/databases`… se replace karna
2. **Privileged agent** — nginx config likhna, `certbot`, `mysql`/`psql`, systemd — sab shell commands, sudo rules ke saath
3. **Real login** — username + password hash, session, 2FA
4. **WebSocket** — live metrics/logs

Front-end pehle se isi structure me hai, isliye backend ka kaam ek jagah se shuru hoga. Bolo to backend ka scaffold agle step me bana doon.

---

## 6. Tests

```bash
node --test "src/server/tests/*.test.js"    # or: npm run test:api
```

Path traversal, system-path refusal, allow-list containment, symlink escapes,
permission profiles, username/password rules and connection-info honesty are all
covered — no root, no container, no network needed.

## 7. Troubleshooting

| Problem | Fix |
|---|---|
| `Port 80 is already used` | `sudo bash deploy/install.sh --port 8080` |
| `nginx that didn't come from apt` | aaPanel/1Panel wala nginx hai → Docker tarika |
| Certificate failed | DNS A record check karo, cloud firewall me 80/443 kholo, installer ko `--domain` ke saath dobara chalao |
| 502 / blank page | `sudo horeki logs`, aur `sudo horeki rollback` |
| `dubious ownership` git error | `sudo bash deploy/sync.sh` (safe.directory khud set karta hai) |
| API down (`502` on `/api/`) | `sudo journalctl -u horeki-api -n 50`, phir `sudo bash deploy/install-api.sh` |
| SFTP login fail | `systemctl status ssh`, `grep Subsystem /etc/ssh/sshd_config`, `sudo horeki sftp` |
| SFTP read-only user write kar raha | panel me account edit karke level re-save karo |
| SSL issue fail ("Timeout during connect") | DNS A record + public port 80 forward chahiye; ya **Staging** se test karo, ya **Self-Signed** use karo |
| `certbot missing` | `sudo apt-get install -y certbot python3-certbot-nginx` |
| Renew hua par browser purana cert dikha raha | reload hook install karo: `docs/SSL.md` §5.5 |
| Login kaam nahi karta | User `admin`; password `sudo cat /opt/horeki/data/initial-admin-password` (state reset: `rm -f /opt/horeki/data/state.json && systemctl restart horeki-api`) |
| Password bhool gaye | `sudo rm -f /opt/horeki/data/state.json && sudo systemctl restart horeki-api` — naya password file phir se banta hai (admin password scrypt hash ke roop me state.json me rehta hai) |
| Panel kaha data rakhta hai | `/opt/horeki/data` (state.json, SFTP accounts, first-boot password) — update/re-install ise nahi chhedta |

---

## Files

```
src/            React app (pages, components, store, data)
  server/       backend agent (Express) — nginx/SSL/DB/SFTP/file APIs
    sftp.js     pure path + permission + connection-info logic (unit tested)
    ssl.js      pure domain/expiry/command/nginx logic (unit tested)
    tests/      node --test tests, no server needed
deploy/
  deploy.sh     root shim → deploy/install.sh (same script)
  install.sh    Ubuntu installer (nginx + Node + build + site + API)
  install-api.sh installs/refreshes horeki-api.service (idempotent)
  horeki-api.service
  api.env.example  -> /etc/horeki/api.env (SFTP roots, host, port)
  sync.sh       safe pull→test→build→restart→reload (used by `horeki update`)
  horeki        server CLI → /usr/local/bin/horeki
  build-info.mjs writes dist/version.json (panel's "Deploy & updates" page reads it)
  docker.nginx.conf
docs/SFTP-AND-DEPLOY.md   SFTP folders/permissions + deploy runbook + verification
docs/SSL.md               SSL/Certbot modes, endpoints, server verification
docs/CLOUDFLARE-AND-COMMUNITY.md  Cloudflare token/DNS/tunnels, Community Installer, DNS check, services
Dockerfile · docker-compose.yml
.github/workflows/deploy.yml   build + optional pages/ssh deploy
```
