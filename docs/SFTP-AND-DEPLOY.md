# SFTP / FTP accounts & safe deploys

Two things this document covers, because they are the two things that break on
a minimal container or a NATed box (for example an LXD container with no public IP):

1. [SFTP users — folders, permissions, honest connection details](#1-sftp-users)
2. [Pulling a GitHub push without breaking the server](#2-safe-deploy)

Everything here is run **inside the container**, as root, from
`/opt/horeki/app`.

---

## 0. One-time setup (do this once per container)

```bash
# on the host — pull the new code into the checkout
sudo -u horeki git -C /opt/horeki/app pull --ff-only      # or: sudo bash /opt/horeki/app/deploy/sync.sh

# install / refresh the API service
sudo bash /opt/horeki/app/deploy/install-api.sh
```

`install-api.sh` is idempotent: it installs `horeki-api.service` (root, listening
on `127.0.0.1:8091`), creates `/opt/horeki/data`, seeds `/etc/horeki/api.env`,
and checks the SFTP prerequisites (`/usr/sbin/nologin`, `sftpusers` group,
`Subsystem sftp internal-sftp`).

nginx is already configured to proxy `/api/` → `127.0.0.1:8091`, so the browser
talks to the panel and the API on one origin.

Verify:

```bash
sudo horeki status
curl -s http://127.0.0.1:8091/api/health
sudo journalctl -u horeki-api -n 30 --no-pager
```

---

## 1. SFTP users

### What an account actually is

| Piece | Value | Why |
|---|---|---|
| Linux user | created via `useradd`, home = the assigned folder | real POSIX account |
| Login shell | `/usr/sbin/nologin` | no shell access, ever |
| SFTP | OpenSSH `internal-sftp` | survives nologin — SFTP has no shell |
| Primary group | `sftpusers` | easy to audit: `getent group sftpusers` |
| Root dir allow-list | `/var/www`, `/srv`, `/home`, `/opt/horeki/shared` | change in `/etc/horeki/api.env` → `HOREKI_SFTP_ALLOWED_ROOTS` |

**FTP (plain, port 21) is not used.** The panel says so instead of pretending.
vsftpd is only shown as "available" when the service is actually running.

### Permission levels

Chosen per account in the panel (**File Manager → FTP / SFTP Users**):

| Level | On disk | The account can | The account cannot |
|---|---|---|---|
| `read-write` | owned by the user, group `www-data`; dirs `2775`, files `0664` | upload, edit, rename, delete | touch anything outside its folder |
| `read-only` | owned by `root`, group `www-data`; dirs `0755`, files `0644` | browse + download | write **or** `chmod` its way to write (not the owner) |

Switching an existing account from `read-write` to `read-only` really does take
write access away — this was verified on a real account:

```
before: siteuser:www-data 2775   → touch OK
after:  root:www-data     0755   → touch: Permission denied
                                   chmod: Operation not permitted
                                   read:  OK
```

### Path validation (server-side, not just in the UI)

`src/server/sftp.js → sanitizeSftpPath()` rejects, with a specific message:

* relative paths — `var/www/site`
* traversal — `/var/www/../../etc`, `/var/www/../etc/passwd`
* the filesystem root — `/`, `///`
* system paths — `/etc`, `/root`, `/var/log`, `/opt/horeki/app` (the panel's own code)
* anything outside the allow-list — `/tmp/uploads`
* control characters, NUL bytes, backslashes, `..` after normalisation
* prefix tricks — `/var/www-evil` is **not** inside `/var/www`

Then, after the directory exists, `checkRealPathContained()` re-checks
`fs.realpath()`, so a symlink pointing outside the allow-list is refused too.
Shell calls use `execFile`/argv arrays — no string interpolation — and passwords
are piped to `chpasswd` on stdin, so a username or password can never become a
command.

Run the tests:

```bash
cd /opt/horeki/app && node --test "src/server/tests/*.test.js"
```

### API

```
POST   /api/sftp/validate        { directory, permission }   → dry-run check
GET    /api/sftp/environment     → host, port, sshd/sftp/vsftpd state, modes, roots
POST   /api/ftp/users            { username, password, directory, permission }
PATCH  /api/ftp/users/:username  { directory?, permission?, password? }  (password optional)
GET    /api/ftp/users            → accounts + live connection details
DELETE /api/ftp/users/:username  → removes the login, keeps the files
```

`permission` accepts `read-only` / `read-write` (aliases: `ro`, `rw`, `readonly`,
`read_only`, …) and anything else is a `400` — never a silent default.

### Connection details — no misleading defaults

The panel shows what is *measured*: protocol (`SFTP`), host, port (read from
`sshd_config`, not hard-coded 22), username, assigned folder, permission label,
and the real on-disk owner/mode.

Because the box has only a private/bridge address, the panel flags it:

> `10.x.x.x` is a private/bridge address — reachable from your LAN and from the
> host, not from the public internet. From outside, tunnel first:
> `ssh -L 2222:10.x.x.x:22 you@your-host` then connect the client to `localhost:2222`.

Set the address users should really use (e.g. the host's LAN IP plus the
forwarded port) in `/etc/horeki/api.env`:

```bash
sudo tee -a /etc/horeki/api.env >/dev/null <<'EOF'
HOREKI_SFTP_HOST=10.10.10.5
HOREKI_SFTP_PORT=2222
EOF
sudo systemctl restart horeki-api
```

### Manual check of an account

```bash
sudo horeki sftp                                   # list accounts + folders + mode
getent passwd | grep sftpusers                     # what Linux thinks
namei -l /var/www/site                             # every path component's owner/mode
sudo -u siteuser test -w /var/www/site && echo writable || echo read-only
sudo -u siteuser sftp siteuser@127.0.0.1           # end-to-end SFTP login
```

---

## 2. Safe deploy

`deploy/sync.sh` is the supported way to apply a GitHub push on the server.
`sudo horeki update` and `sudo horeki sync` call it.

### From your laptop

```bash
cd C-panel
git add -A && git commit -m "sftp: folders + permissions, safe deploy"
git push origin main
```

### On the server (inside the container)

```bash
sudo bash /opt/horeki/app/deploy/sync.sh --check    # inspect, changes nothing
sudo bash /opt/horeki/app/deploy/sync.sh           # deploy
```

or, once inside the container:

```bash
sudo horeki sync                 # = deploy/sync.sh
sudo horeki sync --ref origin/main
sudo horeki sync --no-pull       # rebuild what is already on disk
sudo horeki status               # version, commit, API health, data dir
sudo horeki rollback             # previous panel build (dist.prev)
sudo horeki logs 80              # nginx + API logs
```

### What it does, in order

| Step | Why it exists |
|---|---|
| `git config --global --add safe.directory` + `chown` source to `horeki` | `fatal: detected dubious ownership` — root-owned checkout, build runs as `horeki` |
| inspect tree, **never** `git clean` | untracked = your uploads, `.env`, server-side edits |
| back up `.env*` to `/opt/horeki/data/backups/` | configs are recoverable even if something goes very wrong |
| stash **tracked** edits only, then re-apply | server hotfixes no longer block `git pull` |
| on untracked conflicts → stop and *name the files* | the pull used to die with a cryptic message |
| `npm ci` only when `package-lock.json` changed | faster, and no surprise dependency churn |
| backend `npm ci --omit=dev` in `src/server` | express/cors present after every deploy |
| `node --test src/server/tests/*.test.js` gates the build | a broken path/permission rule never reaches production (`HOREKI_SKIP_TESTS=1` bypasses) |
| build into `dist.new`, then swap `dist` → `dist.prev` | a failed build cannot take the panel down |
| `systemctl restart horeki-api` + `/api/health` probe | forgetting the restart was the classic "pulled but nothing changed" |
| `nginx -t` then reload | config errors leave nginx on the old config |

`/opt/horeki/data` (state, SFTP accounts, backups) and `/etc/horeki` are never
touched by a code sync.

### Verification after a deploy

```bash
sudo horeki status
curl -s http://127.0.0.1:8091/api/health
curl -sI http://127.0.0.1/ | head -3            # panel through nginx
sudo journalctl -u horeki-api -n 30 --no-pager
cd /opt/horeki/app && git log --oneline -1
```

In the browser: hard refresh (**Ctrl+Shift+R**), then
**File Manager → FTP / SFTP Users** and check the badges
(`sshd running`, `internal-sftp enabled`, host/port, allowed roots).

### If something goes wrong

| Symptom | Fix |
|---|---|
| `dubious ownership` | `sudo bash deploy/sync.sh` handles it; or `git config --global --add safe.directory /opt/horeki/app` |
| `untracked working tree files would be overwritten` | the script names the files; `mv` them to `/opt/horeki/data/backups/conflicts/`, re-run |
| tests fail, deploy stops | `cat /tmp/horeki-test.log`; fix, then re-run. Old panel still serving |
| API down after deploy | `sudo journalctl -u horeki-api -n 50`; rollback the panel with `sudo horeki rollback` |
| panel fine, SFTP login fails | `systemctl status ssh`, `grep Subsystem /etc/ssh/sshd_config`, `sudo horeki sftp` |
| SFTP connects but cannot write | account is `read-only`, or the folder is owned by root on purpose — switch the level in the panel |
| `read-only` user can still write | run `sudo bash deploy/sync.sh --no-pull`; the profile is re-applied on create/update only |
