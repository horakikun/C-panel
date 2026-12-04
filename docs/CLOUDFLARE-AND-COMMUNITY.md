# Cloudflare, Community Installer, DNS & Services

This page covers four things that used to be decorative in the panel and are now
real. Each section says what runs on the server, what the panel stores, and what
happens when a tool is missing.

---

## 1. Cloudflare (CDN + Tunnel)

**Where:** sidebar → Network → Cloudflare. Backend: `src/server/cloudflare.js`
(pure helpers) and the `/api/cloudflare/*` routes in `src/server/index.js`.

### Connecting an account

1. Cloudflare dashboard → **My Profile → API Tokens → Create Token**.
2. Permissions needed:

   | Scope | Permission |
   | --- | --- |
   | Zone | `Zone:Read`, `DNS:Edit` |
   | Account | `Cloudflare Tunnel:Edit` |

3. Paste the token in the panel. The API calls `GET /user/tokens/verify` first
   and only stores the token when Cloudflare accepts it.

### Where the token lives

| Variable | Default | Notes |
| --- | --- | --- |
| `HOREKI_CLOUDFLARE_TOKEN_FILE` | `/etc/horeki/cloudflare-token` | written `0600`; falls back to `$DATA_DIR/cloudflare-token` when `/etc` is not writable |

Rules the code follows:

- the token is **never** returned to the browser — only a mask such as `smok…aaaa`;
- the token is **never** written to `state.json`, a log line or the audit trail;
- a failed verification deletes nothing and stores nothing;
- `HOREKI_CLOUDFLARE_API_BASE` exists so a runbook (or a local mock) can point
  the panel at another endpoint. Production leaves it unset.

### DNS records and the proxy toggle

`GET /api/cloudflare/zones/:zoneId/records` lists a zone. Only `A`, `AAAA` and
`CNAME` records can be proxied — the toggle is disabled with an explanation for
everything else, and the API refuses it too (`PATCH …/dns_records/:id` with
`{ proxied }`). Records that route a tunnel are read-only in the record table;
delete the tunnel instead so cloudflared and DNS stay in sync.

### Tunnels (no public IP, works behind NAT/LXD)

Creating a tunnel does three things in order:

1. `POST /accounts/{accountId}/cfd_tunnel` — the tunnel itself;
2. `POST /zones/{zoneId}/dns_records` — a **proxied CNAME** to
   `<tunnelId>.cfargotunnel.com`, `ttl: 1`;
3. locally, if it can: `/etc/cloudflared/<name>.yml` + `<name>.json` (credentials,
   `0600`) and the `horeki-tunnel-<name>.service` unit.

The service you expose must be **on this machine** (`127.0.0.1`, `localhost`,
`::1`). A tunnel that could point at `10.x` or any remote host would turn the
panel into an open proxy, so that request is rejected with a 400.

When `cloudflared` is not installed the tunnel and DNS are still created and the
response says exactly that: nothing serves the tunnel yet. The panel then shows
the install commands (official `.deb` for the host architecture) instead of
pretending it is live.

### What still needs the user

```bash
# install the binary (the panel shows this command with the right URL)
curl -fsSL -o /tmp/cloudflared.deb \
  "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-$(dpkg --print-architecture).deb"
sudo dpkg -i /tmp/cloudflared.deb

# systemd unit the panel could not write (API not root, or /etc not writable)
sudo systemctl status horeki-tunnel-<name>
sudo journalctl -u horeki-tunnel-<name> -n 50
```

---

## 2. Community Installer

**Where:** sidebar → Server → Community Installer. Backend:
`src/server/community.js` (catalog as data) and `/api/community*`.

The catalog is **data, not code**: every entry is a list of argv steps
(`cmd` + `args`), optional files with absolute paths and explicit modes, and a
`verify` command. `npm run test:api` validates all of it, so a typo fails CI
instead of a user's server.

Guarantees:

- **argv only** — no shell, no string interpolation, no `sh -c` for anything the
  panel composes itself;
- **real preconditions** — `planInstall()` refuses when the API is not root, when
  `apt-get` is missing, when another install is running, or when a dependency
  (`wp-cli` for WordPress) is not verified yet;
- **honest status** — "installed" means the `verify` command actually passed;
  exit codes and output lines are shown verbatim;
- **nothing is uninstalled** — clearing a failed status only forgets the record.

`GET /api/community` also reports the environment (`root`, `apt`, `dpkg`) so the
page can say *why* an install is unavailable.

---

## 3. DNS check (Domains page)

`GET /api/dns/hostname?hostname=…` resolves the name with `getent ahosts` /
`ahosts6` and classifies the answer (`src/server/dns.js`, fully unit-tested):

| Status | Meaning |
| --- | --- |
| `points-here` | an address matched this server |
| `cloudflare` | every IPv4 answer is in Cloudflare's published edge ranges |
| `elsewhere` | the name resolves, but to another machine — the message prints both |
| `not-found` | the resolver answered, the name does not exist |
| `unknown` | the lookup itself failed (no DNS egress) — **not** proof the record is missing |

The old button ran a `setTimeout`; it now makes this call.

---

## 4. Services (Software page)

`GET /api/services` reads `systemctl list-units`; `POST /api/services/:key/:action`
runs `systemctl <start|stop|restart> <unit>`. The browser sends a **key** from the
allow-list in `src/server/services.js` (13 keys), never a unit name, so a request
can never become an arbitrary `systemctl` call. Unit names, actions and sudo
wrapping are built as argv and covered by unit tests.

If systemd is not reachable (`systemctl` prints *Failed to connect to bus* inside
a container), the page says so and disables the buttons instead of showing a
fake "running" state. Without root, states are shown read-only.

---

## 5. Deploying this to the box (no remote access needed)

The containers behind LXD/NAT are not reachable from outside, so nothing here is
pushed remotely. On the server itself:

```bash
# 1. once, on a machine that can reach the repo (or on the box itself)
cd /opt/horeki/app
sudo git fetch origin
sudo git checkout arena/f0614216-c-panel     # or main, after the PR is merged

# 2. safe pull → tests → build → API restart → nginx reload
sudo bash deploy/sync.sh --ref origin/arena/f0614216-c-panel
sudo bash deploy/sync.sh --check             # inspect only, changes nothing

# 3. API only came back up? check it
sudo systemctl status horeki-api
sudo journalctl -u horeki-api -n 50
```

`deploy/sync.sh` never touches `/opt/horeki/data` (state, SFTP accounts, admin
password) or `/etc/horeki` (api.env, cloudflare-token), and it swaps `dist` only
after a successful build, keeping one rollback step.

After the restart:

| Check | Command / page |
| --- | --- |
| API alive | `curl -s localhost:8091/api/health` |
| Catalog | Network/Services pages load; `curl -s -H "Authorization: Bearer …" localhost:8091/api/community` |
| systemd visible | the Software page shows real units, not "systemd unavailable" |
| Cloudflare | connect the token on the Cloudflare page; `ls -l /etc/horeki/cloudflare-token` → `-rw-------` |
| Tunnel | create one, then `sudo systemctl status horeki-tunnel-<name>` |

If `cloudflared` was installed by hand before, the panel reuses it: it only reads
`cloudflared --version` and writes configs under `HOREKI_CLOUDFLARED_DIR`
(default `/etc/cloudflared`).

---

## 6. Why the Cloudflare page froze (and what keeps it fixed)

**Symptom:** opening *Network → Cloudflare*, clicking **Connect account**, or
switching tabs made the browser show *"This page is slowing down"*.

Two independent causes, both fixed:

### a) Always-on `backdrop-filter` over a page that re-renders every 2 s

`.glass` is on every card and used `backdrop-filter: blur(16px)`. The panel polls
`/api/stats` every 2 s, so the compositor re-blurred two dozen stacked surfaces
on every poll — forever. `.glass` now paints a pre-composited gradient
(`--card-fill`); the only remaining blur is inside an overlay that is open and
has stopped changing. No full-viewport scrim blurs any more (modal, drawer,
mobile nav, command palette), and while a dialog is open the app root gets
`content-visibility: hidden`, so the page behind it stops painting altogether.

| Where | Before | Now |
| --- | --- | --- |
| `.glass` (every card) | `backdrop-filter: blur(16px)` | static `--card-fill` gradient |
| modal scrim | `backdrop-blur-sm` + fade | flat `bg-black/65` |
| drawer | `glass-2` + blur | blur set to `none` inline |
| mobile nav / palette scrim | `backdrop-blur-sm` | flat scrim |
| page behind a dialog | still painting + polling | `content-visibility: hidden` |

### b) Requests that could never settle

`apiFetch` used `fetch` with no timeout and no cancellation, and the page started
overlapping requests on every click. With an unreachable API (NAT box, API
stopped, Cloudflare hanging) the promise never settled, the spinner never
stopped, and each click added another in-flight request.

Now, in `src/utils/api.ts`:

| Concern | Behaviour |
| --- | --- |
| reads | 20 s default (`DEFAULT_TIMEOUT_MS`) |
| writes (installs, tunnels, certbot) | 180 s (`WRITE_TIMEOUT_MS`) |
| per call | `timeoutMs:` override |
| cancellation | `signal:` — page unmount, tab switch, dialog close |
| failure shape | `ApiError` with `timeout` / `aborted` / `status` / `field` / `hints` |

And in the page: the status read keeps one `AbortController` (a second Refresh
cancels the first), the DNS tab uses a generation counter so a slow zone fetch
can never overwrite a newer one, and every tab aborts on unmount. An aborted
request is never reported as an error to the user.

### Tests that keep it fixed

- `src/tests/api-client.test.mjs` — real HTTP servers that hang: reads and writes
  give up, caller aborts settle as "cancelled", already-aborted signals never hit
  the network, normal/error responses are unchanged.
- `src/tests/ui-budget.test.mjs` — fails if `.glass` regains a `backdrop-filter`,
  if a scrim blurs the viewport, or if dialogs stop hiding the page behind them.
- `src/tests/cloudflare-page.test.mjs` — every `apiFetch` in the page must pass a
  `signal` or a `timeoutMs`; tabs must abort on unmount; aborts must not toast.

`npm run test:api` runs all of them.

---

## 7. The "Aw, Snap! / Out of memory" crash

The freeze fixed in §6 was jank; this one was a genuine heap explosion. Four
independent growth paths, all fixed:

### a) The terminal transcript never stopped growing (biggest one)

`WebTerminal` appended every command's full stdout to `logs` and re-rendered all
of it. `journalctl`, `ls -R`, `apt upgrade` output is routinely hundreds of KB
per command, held in JS state *and* as `<pre>` text nodes.

| Commands (4 KB output each) | Before | After |
| --- | --- | --- |
| 100 | 398 KB | 398 KB |
| 500 | 1.9 MB | 478 KB |
| 2000 | **7.8 MB and climbing** | **478 KB, flat** |

Now (`src/utils/terminalLog.ts`): the last **120** entries are kept, each entry's
output is capped at **20 000** characters (with a "… N more characters trimmed"
note), and only the newest **40** are in the DOM with a line saying how many were
trimmed from view. A single 2 MB command now costs 20 KB instead of 2 MB.
The refocus timer is also a single reused handle instead of one per command.

### b) The stats poll republished identical data every 2 s

The store called `setLiveStats(s)` unconditionally, so every poll re-rendered
*every* subscriber — the whole dashboard — even when nothing had changed. On top
of that, the charts rebuilt their `smoothPath` strings and gradient `<defs>` on
every one of those renders, and each caller passes a fresh `series` array so a
plain `memo` would never have helped.

- `setLiveStats`/`setMetrics` now publish only on a real change (`sameStats`).
- `LineChart`, `BarChart`, `Sparkline`, `CoresBars`, `Donut` are `memo`ised with
  comparators that look at the *numbers*, and `LineChart` memoises its path
  strings on the data key.
- Measured: 30 identical poll ticks now cause **0** chart rebuilds (was 60).

### c) `useSize` could start an observer → render → observer loop

`ResizeObserver` calls `setSize` with a brand-new object even when the box moved
by nothing, and fractional widths can oscillate by <1px forever. It now rounds to
whole pixels and returns the previous state when nothing changed.

### d) Unbounded-ish small lists

- AI drawer messages: capped at 200 (it grew with every message in a drawer that
  cannot show more than a few).
- Toasts: at most 4 tracked, and their dismiss timers are collected and cleared
  on unmount instead of leaking one closure per toast.
- The domains/mail effect no longer depends on the `liveStats` object (the poll
  handed it a new object every 2 s); it depends on the two IP *strings*.

### Verified

`npm run test:api` → **183/183**, including the new
`src/tests/memory-bounds.test.mjs` (13 tests: transcript cap, per-entry cap,
DOM tail, timer clearing, poll de-duplication, chart memoisation, observer
rounding). `npx tsc --noEmit` clean · `npm run build` ok.

Detached DOM was also audited: every `addEventListener` in the app (palette,
`mousedown`, `keydown`, AI prompt bus) and both observers are removed/disconnected
in their cleanup; the only retainers left were the unbounded arrays above.

## 8. The real cause of the crash: a component that rendered itself

§7 fixed real memory leaks, but the tab kept dying on the Cloudflare page. The
leak hunting was misdirected: this was not a leak at all. The page *never
finished rendering*.

`src/pages/Cloudflare.tsx` declared a small copy button:

```tsx
function Copy({ text, label = "Copy" }) {
  return <IconBtn icon={Copy} label={label} … />;   // ← Copy is this function
}
```

`Copy` is also the name of the icon imported from `lucide-react`, and a function
declaration shadows an import of the same name. So `icon={Copy}` passed the
component to itself. `IconBtn` renders `<Icon />`, which is `Copy`, which renders
`IconBtn` with `icon={Copy}`… React recursed until the tab hit its heap limit:
**"Aw, Snap! Error code: Out of memory"**.

Why nothing caught it:

- **TypeScript cannot.** A React component and a lucide icon are both
  `(props) => JSX.Element`, so `icon={Copy}` type-checks perfectly. `tsc` was green.
- **The existing tests could not.** They read the file as text or import pure
  helper functions; none of them rendered the page.
- **The API was innocent.** `/api/cloudflare` answers **1166 bytes in ~10 ms**
  and, with no stored token, returns early without any outbound call. Blaming
  the payload would have been wrong.

### Reproduction

Mounting the real page in jsdom with an unconnected panel
(`tools.cloudflared: false`, which is what gates the install block containing
`<Copy>`):

| code | result |
| --- | --- |
| `icon={Copy}` (the bug) | `FATAL ERROR: Ineffective mark-compacts near heap limit — JavaScript heap out of memory`, **~1.9 GB in 28 s** |
| `CopyButton` (the fix) | page HTML in ~1.5 s, 7,630 chars, 0 console errors |

That is the browser tab's crash reproduced deterministically on the server, so
it can never be "fixed" by guessing again.

### The fix

- The local component is now a thin wrapper around the shared `CopyButton`; no
  icon is ever passed by a name this file declares.
- `src/components/ui.tsx`: `CopyButton` now keeps one `resetTimeout` ref instead
  of stacking a `setTimeout` per click, and clears it on unmount.
- **New guard, `src/tests/render-recursion.test.mjs`** (3 tests):
  1. no `icon={Name}` may name a component the same file declares;
  2. no component may be declared under the name of a lucide icon the file
     imports — alias it (`Copy as CopyIcon`) instead;
  3. **the page is actually mounted** in jsdom and must render its connect
     affordance, real `<svg>` icons, and the install block, with zero React
     errors and bounded HTML.

Tests 1 and 2 fail on the old code; test 3 does not merely fail, it *runs out of
memory*, which is the honest signal. All three pass now.

### Verified

`npm run test:api` → **186/186** · `npx tsc --noEmit` clean · `npm run build` ok
(914.54 kB / 398.60 kB gzip). Live check on the dev server: the unconnected
account returns `cloudflared: false` with 3 install commands, i.e. the exact
state that used to crash, and the page renders.
