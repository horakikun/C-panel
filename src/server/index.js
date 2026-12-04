import express from 'express';
import cors from 'cors';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execSync, execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  EXPIRING_THRESHOLD_DAYS,
  certificateRecord,
  describeNat,
  isSelfSignedIssuer,
  normalizeMode,
  parseOpensslX509,
  referencesCertificate,
  serverBlockMatchesDomain,
  renderSelfSignedVhost,
  renderVhost,
  stripSslFromConfig,
  validateDomain,
  validateEmail,
  buildCertbotDeleteArgs,
  buildCertbotIssueArgs,
  buildCertbotRenewArgs,
  buildCertbotRevokeArgs,
  buildSelfSignedArgs
} from './ssl.js';
import {
  CF_API_BASE,
  CF_TIMEOUT_MS,
  CF_TOKEN_FILE,
  DNS_TYPES,
  PROXYABLE_TYPES,
  TOKEN_SCOPES,
  buildDnsRecord,
  buildProxyPatch,
  buildTunnelRunArgs,
  canToggleProxy,
  cloudflaredInstallHint,
  credentialsFromToken,
  describeApiErrors,
  describeProxyState,
  explainHttpStatus,
  hostnamesInZone,
  isTunnelRecord,
  maskToken,
  mergeLocalState,
  normalizeAccount,
  normalizeDnsRecord,
  normalizeTunnel,
  normalizeZone,
  isTunnelId,
  parseCloudflaredVersion,
  pickZone,
  renderTunnelConfig,
  renderTunnelUnit,
  sortDnsRecords,
  sortZones,
  tunnelDnsRecord,
  tunnelPaths,
  validateApiToken,
  validateHostname,
  validateLocalService,
  validateTunnelRequest
} from './cloudflare.js';
import {
  SERVICE_ACTIONS,
  SERVICE_KEYS,
  buildServiceCommand,
  describeUnitState,
  isServiceKey,
  parseUnitList,
  pickUnit,
  unitsFor
} from './services.js';
import {
  COMMUNITY_CATALOG,
  findCommunityApp,
  groupCatalog,
  planInstall,
  publicCommunityEntry,
  summarizeCatalog
} from './community.js';
import {
  hashPassword,
  needsRehash,
  validateNewPassword,
  verifyPassword
} from './auth.js';
import { classifyAddresses, normalizeAddresses } from './dns.js';
import {
  DEFAULT_ALLOWED_ROOTS,
  resolveRuntimePaths,
  PERMISSION_MODES,
  buildConnectionInfo,
  checkRealPathContained,
  decorateFtpUsers,
  describePermissionMode,
  normalizePermissionMode,
  permissionProfile,
  sanitizeSftpPath,
  validatePassword,
  validateUsername
} from './sftp.js';

const app = express();
const PORT = Number(process.env.HOREKI_API_PORT) || 8091;
// Resolved in sftp.js so the API, the `horeki` CLI and the installers agree.
const PATHS = resolveRuntimePaths();
const DATA_DIR = PATHS.dataDir;
const STATE_FILE = PATHS.stateFile;
/**
 * Temporary password for a brand-new installation, when the operator did not
 * supply one. It is generated per install, never committed, and only used while
 * `admin.mustChangePassword` is true. See ensureSeedAdmin().
 */
const SEED_PASSWORD = String(process.env.HOREKI_ADMIN_PASSWORD || '').trim();

/**
 * Where SFTP accounts may be rooted. Comma separated, overridable per server:
 *   HOREKI_SFTP_ALLOWED_ROOTS=/var/www,/srv,/home/storage
 * Anything outside these roots is rejected by sanitizeSftpPath().
 */
const SFTP_ROOTS = String(process.env.HOREKI_SFTP_ALLOWED_ROOTS || '')
  .split(',')
  .map((entry) => entry.trim())
  .filter(Boolean);
const SFTP_ALLOWED_ROOTS = SFTP_ROOTS.length ? SFTP_ROOTS : DEFAULT_ALLOWED_ROOTS;

/** Group used for the writable-permission profile (nginx/PHP must be able to read). */
const WEB_GROUP = process.env.HOREKI_WEB_GROUP || 'www-data';
/** Shell for SFTP-only accounts: no login shell, SFTP served by OpenSSH internal-sftp. */
const SFTP_NOLOGIN_SHELL = '/usr/sbin/nologin';

app.use(cors());
app.use(express.json({ limit: '50mb' }));

/**
 * While the admin is still on the generated first-boot password, every API call
 * except login/health/logout/change-password is refused. This is what makes
 * shipping "no default password" usable: you cannot skip the change step.
 */
const PASSWORD_GATE_ALLOWLIST = new Set([
  '/api/health',
  '/api/auth/login',
  '/api/auth/logout',
  '/api/auth/change-password'
]);
app.use((req, res, next) => {
  if (PASSWORD_GATE_ALLOWLIST.has(req.path)) return next();
  return requirePasswordChanged(req, res, next);
});

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o750 });
}

/**
 * First-boot admin account.
 *
 * There is deliberately no default password in the repository. On a fresh
 * install the password is either HOREKI_ADMIN_PASSWORD (set by the installer)
 * or a random one written to <data>/initial-admin-password (0600) and printed
 * once to the journal. Either way the account starts in
 * `mustChangePassword` state and the panel blocks everything else until it is
 * changed.
 */
function ensureSeedAdmin() {
  const seededPassword = SEED_PASSWORD || crypto.randomBytes(18).toString('base64url');
  const admin = {
    username: 'admin',
    email: 'admin@horeki.local',
    passwordHash: hashPassword(seededPassword),
    googleClientId: '',
    mustChangePassword: true
  };
  if (!SEED_PASSWORD) {
    const file = `${DATA_DIR}/initial-admin-password`;
    try {
      fs.writeFileSync(file, `${seededPassword}\n`, { encoding: 'utf8', mode: 0o600 });
      fs.chmodSync(file, 0o600);
      console.log(
        `Horeki: generated an initial admin password (user "admin").\n` +
          `        It is stored in ${file} (0600) and must be changed after the first sign-in.\n` +
          `        Read it with:  sudo cat ${file}`
      );
    } catch (err) {
      console.error(`Horeki: could not write ${file}: ${err.message}`);
      console.log(`Horeki: initial admin password: ${seededPassword}`);
    }
  }
  return admin;
}

function loadState() {
  if (!fs.existsSync(STATE_FILE)) {
    const initial = {
      admin: ensureSeedAdmin(),
      sessions: {},
      domains: [],
      databases: [],
      emails: [],
      backups: [],
      ftpUsers: [],
      sftp: {},
      ssl: { trackedDomains: [], lastRenewAt: null, lastIssueAt: null },
      cloudflare: { configuredAt: null, account: null, lastVerifiedAt: null, lastError: null, tunnels: [] },
      community: {}
    };
    fs.writeFileSync(STATE_FILE, JSON.stringify(initial, null, 2));
    return initial;
  }
  const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  if (!parsed.emails) parsed.emails = [];
  if (!parsed.domains) parsed.domains = [];
  if (!parsed.databases) parsed.databases = [];
  if (!parsed.backups) parsed.backups = [];
  if (!parsed.ftpUsers) parsed.ftpUsers = [];
  if (!parsed.sftp) parsed.sftp = {};
  if (!parsed.ssl) parsed.ssl = { trackedDomains: [] };
  if (!parsed.cloudflare) parsed.cloudflare = { tunnels: [] };
  if (!Array.isArray(parsed.cloudflare.tunnels)) parsed.cloudflare.tunnels = [];
  if (!parsed.community) parsed.community = {};
  if (!parsed.admin) parsed.admin = ensureSeedAdmin();
  if (typeof parsed.admin.mustChangePassword !== 'boolean') parsed.admin.mustChangePassword = false;
  if (!Array.isArray(parsed.ssl.trackedDomains)) parsed.ssl.trackedDomains = [];
  // Accounts created before permission levels existed were effectively read-write.
  parsed.ftpUsers = parsed.ftpUsers.map((u) => ({
    ...u,
    permission: normalizePermissionMode(u.permission) ?? 'read-write',
    protocol: 'SFTP',
    shell: u.shell || SFTP_NOLOGIN_SHELL
  }));
  return parsed;
}

function saveState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

// --- Real Server IPv4 Detection (Cached) ---
let cachedIps = null;
let lastIpCheck = 0;
function getServerIps() {
  const now = Date.now();
  if (cachedIps && now - lastIpCheck < 300_000) return cachedIps;

  let localIpv4 = '127.0.0.1';
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        localIpv4 = net.address;
        break;
      }
    }
  }

  let publicIpv4 = localIpv4;
  try {
    const out = execSync('curl -4 -s --max-time 2 https://api.ipify.org || curl -4 -s --max-time 2 https://ifconfig.me').toString().trim();
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(out)) {
      publicIpv4 = out;
    }
  } catch {
    // Fallback to localIpv4 if offline/NAT without outbound
  }

  cachedIps = { publicIpv4, localIpv4 };
  lastIpCheck = now;
  return cachedIps;
}

// --- Real Linux System Telemetry ---
let prevCpu = null;
function getCpuPercent() {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    for (const type in cpu.times) total += cpu.times[type];
    idle += cpu.times.idle;
  }
  if (!prevCpu) {
    prevCpu = { idle, total };
    return Number(((os.loadavg()[0] * 100) / Math.max(cpus.length, 1)).toFixed(1));
  }
  const idleDiff = idle - prevCpu.idle;
  const totalDiff = total - prevCpu.total;
  prevCpu = { idle, total };
  return totalDiff > 0 ? Number(((1 - idleDiff / totalDiff) * 100).toFixed(1)) : 0;
}

function getDiskStats() {
  try {
    const out = execSync("df -B1 / | tail -1 | awk '{print $2,$3,$4}'").toString().trim();
    const [total, used, free] = out.split(/\s+/).map(Number);
    return {
      totalBytes: total || 0,
      usedBytes: used || 0,
      freeBytes: free || 0,
      percent: total ? Number(((used / total) * 100).toFixed(1)) : 0
    };
  } catch {
    return { totalBytes: 0, usedBytes: 0, freeBytes: 0, percent: 0 };
  }
}

function getNetworkStats() {
  try {
    const raw = fs.readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2);
    let rx = 0;
    let tx = 0;
    for (const line of raw) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('lo:')) continue;
      const parts = trimmed.split(/[:\s]+/);
      rx += Number(parts[1] || 0);
      tx += Number(parts[9] || 0);
    }
    return { rxBytes: rx, txBytes: tx };
  } catch {
    return { rxBytes: 0, txBytes: 0 };
  }
}

function requireAuth(req, res, next) {
  const token = (req.headers.authorization || '').replace('Bearer ', '').trim();
  const state = loadState();
  if (!token || !state.sessions[token]) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  req.user = state.sessions[token];
  next();
}

// --- Public Health & Auth ---
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, hostname: os.hostname(), uptime: os.uptime(), ips: getServerIps() });
});

/**
 * What a DNS A record for this hostname should point at — a real resolver
 * lookup, classified by dns.js, instead of the old simulated check.
 */
app.get('/api/dns/hostname', requireAuth, async (req, res) => {
  const raw = String(req.query.hostname || req.query.name || '').trim().toLowerCase();
  if (!raw) return res.status(400).json({ error: 'A hostname is required', field: 'hostname' });
  const hostCheck = validateHostname(raw);
  if (!hostCheck.ok) return res.status(400).json({ error: hostCheck.error, field: 'hostname' });

  const ips = getServerIps();
  const expected = normalizeAddresses([ips.publicIpv4, ips.localIpv4]);

  const lookup = (command) =>
    new Promise((resolve) => {
      const child = spawn('getent', [command, hostCheck.hostname], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let done = false;
      const finish = (payload) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(payload);
      };
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        finish({ ok: false, answered: false, addresses: [], error: 'the lookup timed out' });
      }, 6000);
      child.stdout.on('data', (chunk) => {
        out += chunk;
      });
      child.on('error', (err) =>
        finish({
          ok: false,
          answered: false,
          addresses: [],
          error: err.code === 'ENOENT' ? 'getent is not available on this server' : err.message
        })
      );
      child.on('close', (code) => {
        const addresses = out
          .split('\n')
          .map((line) => line.split(/\s+/)[0])
          .filter((value) => value && /^[0-9a-f.:]+$/i.test(value));
        // getent exits 2 when the answer is "no such name" — the resolver did
        // reply, which is different from a resolver that could not be reached.
        finish({ ok: code === 0 && addresses.length > 0, answered: code === 0 || code === 2, addresses, exitCode: code, error: null });
      });
    });

  const [a, aaaa] = await Promise.all([lookup('ahosts'), lookup('ahosts6')]);
  const answered = a.answered || aaaa.answered;
  const verdict = classifyAddresses({
    hostname: hostCheck.hostname,
    addresses: [...a.addresses, ...aaaa.addresses],
    expected,
    lookupOk: answered
  });

  res.json({
    hostname: hostCheck.hostname,
    status: verdict.status,
    message: verdict.message,
    matched: verdict.matched,
    addresses: normalizeAddresses([...a.addresses, ...aaaa.addresses]),
    expected,
    lookupOk: answered,
    error: answered ? null : a.error || aaaa.error || null,
    checkedAt: new Date().toISOString()
  });
});

app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body || {};
  const state = loadState();
  const admin = state.admin || {};

  if ((username === admin.username || username === admin.email) && verifyPassword(password, admin.passwordHash)) {
    // Upgrading from the old unsalted-SHA-256 install: re-hash on next login.
    if (needsRehash(admin.passwordHash)) admin.passwordHash = hashPassword(password);
    const token = crypto.randomBytes(24).toString('hex');
    state.sessions[token] = { username: admin.username, email: admin.email, createdAt: Date.now() };
    saveState(state);
    return res.json({
      token,
      user: state.sessions[token],
      mustChangePassword: admin.mustChangePassword === true
    });
  }
  return res.status(401).json({ error: 'Invalid credentials' });
});

/** Everything except this route is refused while the seed password is in use. */
function requirePasswordChanged(req, res, next) {
  const state = loadState();
  if (state.admin?.mustChangePassword === true) {
    return res.status(403).json({
      error: 'Set a new admin password before using the panel',
      code: 'PASSWORD_CHANGE_REQUIRED'
    });
  }
  next();
}

app.post('/api/auth/change-password', requireAuth, (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  const state = loadState();
  if (!verifyPassword(currentPassword, state.admin.passwordHash)) {
    return res.status(401).json({ error: 'Current password is incorrect', field: 'currentPassword' });
  }
  const check = validateNewPassword(newPassword, currentPassword);
  if (!check.ok) {
    return res.status(400).json({ error: check.error, field: check.field });
  }

  state.admin.passwordHash = hashPassword(newPassword);
  state.admin.mustChangePassword = false;
  state.admin.passwordChangedAt = new Date().toISOString();
  // Sign every other session out; keep the caller's token so the UI stays logged in.
  const keep = (req.headers.authorization || '').replace('Bearer ', '').trim();
  for (const token of Object.keys(state.sessions || {})) {
    if (token !== keep) delete state.sessions[token];
  }
  saveState(state);

  // The generated password file has served its purpose.
  const seedFile = `${DATA_DIR}/initial-admin-password`;
  if (fs.existsSync(seedFile)) {
    try {
      fs.unlinkSync(seedFile);
    } catch {
      /* best effort */
    }
  }

  res.json({ ok: true, mustChangePassword: false, passwordChangedAt: state.admin.passwordChangedAt });
});

app.post('/api/auth/logout', requireAuth, (req, res) => {
  const token = (req.headers.authorization || '').replace('Bearer ', '').trim();
  const state = loadState();
  delete state.sessions[token];
  saveState(state);
  res.json({ ok: true });
});

// --- Real Live System Stats + Real IPs ---
app.get('/api/stats', requireAuth, (_req, res) => {
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;
  const cpus = os.cpus();

  res.json({
    hostname: os.hostname(),
    platform: `${os.type()} ${os.release()} (${os.arch()})`,
    uptimeSeconds: Math.floor(os.uptime()),
    ips: getServerIps(),
    cpu: {
      model: cpus[0]?.model || 'vCPU',
      cores: cpus.length,
      usagePercent: getCpuPercent(),
      loadAvg: os.loadavg().map((n) => Number(n.toFixed(2)))
    },
    memory: {
      totalBytes: totalMem,
      usedBytes: usedMem,
      freeBytes: freeMem,
      percent: Number(((usedMem / totalMem) * 100).toFixed(1))
    },
    disk: getDiskStats(),
    network: getNetworkStats(),
    timestamp: Date.now()
  });
});

// --- Persistent Bash Web Terminal ---
const shellSessions = new Map();

function getOrCreateShell(sessionKey) {
  let entry = shellSessions.get(sessionKey);
  if (entry) return entry;

  const proc = spawn('/bin/bash', ['--noprofile', '--norc', '-i'], {
    cwd: '/root',
    env: { ...process.env, TERM: 'xterm-256color', PS1: `${os.userInfo().username || 'root'}@${os.hostname()}:\\w# ` }
  });

  entry = { proc, cwd: '/root', lastActive: Date.now() };
  proc.on('exit', () => shellSessions.delete(sessionKey));
  shellSessions.set(sessionKey, entry);
  return entry;
}

app.post('/api/shell/exec', requireAuth, (req, res) => {
  const token = (req.headers.authorization || '').replace('Bearer ', '').trim() || 'default';
  const { command } = req.body || {};
  const cmd = String(command || '').trim();
  if (!cmd) return res.status(400).json({ error: 'Empty command' });

  const session = getOrCreateShell(token);
  session.lastActive = Date.now();

  const marker = `__HOREKI_END_${Date.now()}_${Math.random().toString(36).slice(2)}__`;
  let stdout = '';
  let stderr = '';
  let finished = false;

  const cleanupAndRespond = () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    session.proc.stdout.off('data', onData);
    session.proc.stderr.off('data', onErr);

    const cleaned = stdout
      .split(marker)[0]
      .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
      .split('\n')
      .filter((line) => !line.includes(marker) && !line.includes('pwd;echo __HOREKI_END_'))
      .join('\n')
      .trim();

    const lines = cleaned.split('\n');
    const lastLine = (lines[lines.length - 1] || '').trim();
    if (lastLine.startsWith('/')) {
      session.cwd = lastLine;
      lines.pop();
    }

    const userName = os.userInfo().username || 'root';
    const hostName = os.hostname();
    const shortDir = session.cwd === '/root' ? '~' : session.cwd;
    const finalOut = (lines.join('\n').trim() + (stderr.trim() ? `\n${stderr.trim()}` : '')).trim();

    res.json({
      ok: !stderr.trim(),
      output: finalOut || '(ok)',
      cwd: session.cwd,
      prompt: `${userName}@${hostName}:${shortDir}#`
    });
  };

  const onData = (chunk) => {
    stdout += chunk.toString('utf8');
    if (stdout.includes(marker)) {
      cleanupAndRespond();
    }
  };

  const onErr = (chunk) => {
    stderr += chunk.toString('utf8');
  };

  const timer = setTimeout(cleanupAndRespond, 12000);
  session.proc.stdout.on('data', onData);
  session.proc.stderr.on('data', onErr);
  session.proc.stdin.write(`${cmd}; pwd; echo ${marker}\n`);
});

// --- Real Domain & Nginx Management ---
app.get('/api/domains', requireAuth, (_req, res) => {
  const state = loadState();
  res.json({ domains: state.domains });
});

app.post('/api/domains', requireAuth, (req, res) => {
  const { domain, root, phpVersion = '8.3', proxyPort } = req.body || {};
  const cleanDomain = String(domain || '').trim().toLowerCase().replace(/[^a-z0-9.-]/g, '');
  if (!cleanDomain || !cleanDomain.includes('.')) {
    return res.status(400).json({ error: 'Valid domain required' });
  }

  const webRoot = root ? String(root).trim() : `/var/www/${cleanDomain}`;
  const nginxAvail = path.join(NGINX_SITES, `${cleanDomain}.conf`);
  const nginxEnabled = path.join(NGINX_ENABLED, `${cleanDomain}.conf`);

  try {
    fs.mkdirSync(webRoot, { recursive: true });
    fs.mkdirSync(NGINX_SITES, { recursive: true });
    fs.mkdirSync(NGINX_ENABLED, { recursive: true });
    const indexFile = `${webRoot}/index.html`;
    if (!fs.existsSync(indexFile)) {
      fs.writeFileSync(indexFile, `<h1>${cleanDomain} is live on Horeki c-Panel!</h1><p>Root: ${webRoot}</p>`);
    }

    const vhost = renderVhost({ domain: cleanDomain, root: webRoot, proxyPort });

    fs.writeFileSync(nginxAvail, vhost);
    if (!fs.existsSync(nginxEnabled)) {
      fs.symlinkSync(nginxAvail, nginxEnabled);
    }
    // Write the vhost first, then validate: a broken config is reported instead
    // of leaving the panel with a domain it thinks is live.
    const reload = nginxTestAndReload();
    if (!reload.ok) {
      return res.status(500).json({
        error: `nginx rejected the new vhost: ${reload.output.slice(0, 3).join(' ')}`,
        domain: cleanDomain,
        vhost: nginxAvail
      });
    }

    const state = loadState();
    const record = {
      id: crypto.randomUUID(),
      domain: cleanDomain,
      root: webRoot,
      phpVersion,
      proxyPort: proxyPort || null,
      ssl: false,
      status: 'active',
      createdAt: new Date().toISOString()
    };
    state.domains.push(record);
    if (!state.ssl.trackedDomains.includes(cleanDomain)) state.ssl.trackedDomains.push(cleanDomain);
    saveState(state);
    res.json({ domain: record });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/domains/:id', requireAuth, (req, res) => {
  const state = loadState();
  const idx = state.domains.findIndex((d) => d.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Domain not found' });

  const [removed] = state.domains.splice(idx, 1);
  try {
    const avail = path.join(NGINX_SITES, `${removed.domain}.conf`);
    const enabled = path.join(NGINX_ENABLED, `${removed.domain}.conf`);
    if (fs.existsSync(enabled)) fs.unlinkSync(enabled);
    if (fs.existsSync(avail)) fs.unlinkSync(avail);
    nginxTestAndReload();
  } catch {
    // Ignore if already removed manually
  }
  saveState(state);
  res.json({ ok: true });
});

// ════════════════════════════════════════════════════════════════════════════
//  SSL / Certbot management
//
//  Certificates are real files on disk:
//    Let's Encrypt / staging → /etc/letsencrypt/live/<domain>/{fullchain,privkey}.pem
//    Local self-signed       → /etc/ssl/horeki/<domain>/{fullchain,privkey}.pem
//
//  Everything that reaches a shell goes through execFile with an argv array;
//  the args are built by the tested helpers in ssl.js, and the domain always
//  passes validateDomain() first, so no option or command can be injected.
// ════════════════════════════════════════════════════════════════════════════

// Overridable so the module can be exercised in a container/CI without root;
// on a real install these are the standard absolute paths.
const LE_LIVE_DIR = process.env.HOREKI_LE_LIVE_DIR || '/etc/letsencrypt/live';
const SELF_SIGNED_DIR = process.env.HOREKI_SELF_SIGNED_DIR || '/etc/ssl/horeki';
const NGINX_SITES = process.env.HOREKI_NGINX_SITES_DIR || '/etc/nginx/sites-available';
const NGINX_ENABLED = process.env.HOREKI_NGINX_ENABLED_DIR || '/etc/nginx/sites-enabled';
// Must match the first line of renderSelfSignedVhost() in ssl.js.
const HOREKI_SSL_MARKER = '# Horeki c-Panel — self-signed HTTPS vhost';

/** Run certbot/openssl and stream stdout+stderr into one log array. */
function runLogged(cmd, args, { timeout = 120_000 } = {}) {
  const result = { cmd: [cmd, ...args].join(' '), code: 0, ok: true, log: [] };
  try {
    const out = execFileSync(cmd, args, {
      encoding: 'utf8',
      timeout,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, LANG: 'C', LC_ALL: 'C' }
    });
    result.log = String(out || '').split('\n').filter(Boolean);
  } catch (err) {
    if (err.code === 'ENOENT') {
      result.code = 127;
      result.ok = false;
      result.log = [`${cmd}: command not found`];
      return result;
    }
    result.code = typeof err.status === 'number' ? err.status : 1;
    result.ok = false;
    const stdout = String(err.stdout || '').split('\n').filter(Boolean);
    const stderr = String(err.stderr || '').split('\n').filter(Boolean);
    result.log = [...stdout, ...stderr];
    if (!result.log.length) result.log = [String(err.message || 'command failed')];
  }
  return result;
}

function sslTools() {
  const certbot = tryRun('certbot', ['--version']).ok;
  const openssl = tryRun('openssl', ['version']).ok;
  const nginx = tryRun('nginx', ['-v']).ok;
  const nginxActive = tryRun('systemctl', ['is-active', '--quiet', 'nginx']).ok;
  const certbotVersion = certbot ? tryRun('certbot', ['--version']).out : null;
  return { certbot, openssl, nginx, nginxActive, certbotVersion };
}

function lastRenewalLine(domain) {
  // certbot writes one line per renewal attempt here.
  const file = '/var/log/letsencrypt/letsencrypt.log';
  try {
    const lines = fs.readFileSync(file, 'utf8').split('\n').reverse();
    const hit = lines.find((l) => l.includes(domain) && /renew/i.test(l));
    return hit ? hit.trim().slice(0, 300) : null;
  } catch {
    return null;
  }
}

/** Read issuer/dates/SANs straight from the certificate file. */
function inspectCertificate(certPath) {
  const base = tryRun('openssl', ['x509', '-in', certPath, '-noout', '-subject', '-issuer', '-startdate', '-enddate', '-serial']);
  if (!base.ok) return null;
  // Newer openssl prints "-noout -ext subjectAltName" as "subjectAltName=DNS:...";
  // older builds / `-text` use the "X509v3 Subject Alternative Name:" block.
  // Translate the flat form so one parser handles both.
  const ext = tryRun('openssl', ['x509', '-in', certPath, '-noout', '-ext', 'subjectAltName']);
  let sanText = '';
  if (ext.ok && ext.out) {
    sanText = ext.out
      .split('\n')
      .map((line) => {
        const match = line.match(/^\s*subjectAltName\s*=\s*(.+)$/i);
        return match ? `  X509v3 Subject Alternative Name:\n    ${match[1]}` : '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return parseOpensslX509(`${base.out}\n${sanText}`);
}

function keyTypeOf(privkeyPath) {
  const res = tryRun('openssl', ['pkey', '-in', privkeyPath, '-text', '-noout']);
  if (!res.ok) return null;
  if (/prime256v1|id-ecPublicKey/i.test(res.out)) return 'ECDSA P-256';
  const bits = res.out.match(/Private-Key:\s*\((\d+)\s*bit/);
  return bits ? `RSA ${bits[1]}` : 'unknown';
}

/** Does /etc/letsencrypt/renewal/<domain>.conf ask certbot to keep renewing? */
function autoRenewFor(domain) {
  const renewal = `/etc/letsencrypt/renewal/${domain}.conf`;
  try {
    const text = fs.readFileSync(renewal, 'utf8');
    return !/^\s*autorenew\s*=\s*false/im.test(text);
  } catch {
    return false;
  }
}

function renewalConfigFor(domain) {
  const renewal = `/etc/letsencrypt/renewal/${domain}.conf`;
  try {
    const text = fs.readFileSync(renewal, 'utf8');
    return {
      path: renewal,
      authenticator: (text.match(/^\s*authenticator\s*=\s*(\S+)/m) || [])[1] || null,
      server: (text.match(/^\s*server\s*=\s*(\S+)/m) || [])[1] || null
    };
  } catch {
    return null;
  }
}

/** Every certificate directory certbot knows about. */
function readLetsEncryptCerts() {
  if (!fs.existsSync(LE_LIVE_DIR)) return [];
  let names = [];
  try {
    names = fs.readdirSync(LE_LIVE_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
  return names
    .filter((name) => validateDomain(name).ok) // never surface junk directories
    .map((name) => {
      const dir = path.join(LE_LIVE_DIR, name);
      const certPath = path.join(dir, 'fullchain.pem');
      const keyPath = path.join(dir, 'privkey.pem');
      if (!fs.existsSync(certPath)) return null;
      const info = inspectCertificate(certPath);
      if (!info) return null;
      const staging = /staging/i.test(String(info.issuer || ''));
      return certificateRecord({
        domain: name,
        source: 'letsencrypt',
        issuer: info.issuer,
        notBefore: info.notBefore,
        notAfter: info.notAfter,
        serial: info.serial,
        sans: info.sans,
        keyType: fs.existsSync(keyPath) ? keyTypeOf(keyPath) : null,
        autoRenew: autoRenewFor(name),
        mode: staging ? 'staging' : 'production',
        now: Date.now()
      });
    })
    .filter(Boolean);
}

function readSelfSignedCerts() {
  if (!fs.existsSync(SELF_SIGNED_DIR)) return [];
  let names = [];
  try {
    names = fs.readdirSync(SELF_SIGNED_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
  return names
    .filter((name) => validateDomain(name).ok)
    .map((name) => {
      const dir = path.join(SELF_SIGNED_DIR, name);
      const certPath = path.join(dir, 'fullchain.pem');
      if (!fs.existsSync(certPath)) return null;
      const info = inspectCertificate(certPath);
      if (!info) return null;
      const selfSigned = isSelfSignedIssuer(info.issuer, info.subject);
      return certificateRecord({
        domain: name,
        source: 'self-signed',
        issuer: selfSigned ? 'Horeki self-signed' : info.issuer,
        notBefore: info.notBefore,
        notAfter: info.notAfter,
        serial: info.serial,
        sans: info.sans,
        keyType: fs.existsSync(path.join(dir, 'privkey.pem')) ? keyTypeOf(path.join(dir, 'privkey.pem')) : null,
        autoRenew: false, // self-signed certs are re-issued by hand / on demand
        mode: 'self-signed',
        now: Date.now()
      });
    })
    .filter(Boolean);
}

/** Domains the panel knows about (from /api/domains) plus anything it issued. */
function trackedDomains(state) {
  const fromDomains = (state.domains || []).map((d) => d.domain).filter((d) => validateDomain(d).ok);
  const tracked = (state.ssl?.trackedDomains || []).filter((d) => validateDomain(d).ok);
  return [...new Set([...fromDomains, ...tracked])];
}

function findCertificate(domain) {
  const name = String(domain || '').toLowerCase();
  const le = path.join(LE_LIVE_DIR, name, 'fullchain.pem');
  const self = path.join(SELF_SIGNED_DIR, name, 'fullchain.pem');
  if (fs.existsSync(le)) return { source: 'letsencrypt', dir: path.join(LE_LIVE_DIR, name), cert: le };
  if (fs.existsSync(self)) return { source: 'self-signed', dir: path.join(SELF_SIGNED_DIR, name), cert: self };
  return null;
}

function nginxTestAndReload() {
  const test = tryRun('nginx', ['-t']);
  if (!test.ok && /ENOENT/.test(test.err || '')) {
    // nginx is not installed at all — the config was written but cannot be loaded.
    return { ok: true, skipped: true, step: 'nginx not installed — config written, nothing to reload', output: [] };
  }
  if (!test.ok) {
    return { ok: false, step: 'nginx -t', output: (test.err || test.out || 'config test failed').split('\n') };
  }
  const reload = tryRun('systemctl', ['reload', 'nginx']);
  if (!reload.ok) {
    const sx = tryRun('nginx', ['-s', 'reload']);
    if (!sx.ok) return { ok: false, step: 'reload nginx', output: (reload.err || sx.err || 'reload failed').split('\n') };
  }
  return { ok: true, skipped: false, step: 'nginx -t && reload', output: ['nginx: configuration file test is successful'] };
}

/** Write the self-signed HTTPS block for a domain, keeping the HTTP vhost. */
function writeSelfSignedVhost(domain, root) {
  const avail = path.join(NGINX_SITES, `${domain}.conf`);
  const enabled = path.join(NGINX_ENABLED, `${domain}.conf`);
  let existing = '';
  try {
    existing = fs.readFileSync(avail, 'utf8');
  } catch {
    existing = renderVhost({ domain, root: root || `/var/www/${domain}` });
  }
  if (existing.includes(HOREKI_SSL_MARKER)) return { path: avail, created: false };
  const next = `${existing.trimEnd()}\n\n${renderSelfSignedVhost({
    domain,
    root: root || `/var/www/${domain}`,
    certDir: path.join(SELF_SIGNED_DIR, domain)
  })}`;
  fs.writeFileSync(avail, next);
  if (!fs.existsSync(enabled)) {
    try {
      fs.symlinkSync(avail, enabled);
    } catch {
      /* already enabled */
    }
  }
  return { path: avail, created: true };
}

/** Remove Horeki's self-signed block from the vhost (and its credentials). */
function removeSelfSignedVhost(domain) {
  const avail = path.join(NGINX_SITES, `${domain}.conf`);
  const enabled = path.join(NGINX_ENABLED, `${domain}.conf`);
  let changed = [];
  if (fs.existsSync(avail)) {
    const text = fs.readFileSync(avail, 'utf8');
    const idx = text.indexOf(HOREKI_SSL_MARKER);
    if (idx >= 0) {
      fs.writeFileSync(avail, text.slice(0, idx).trimEnd() + '\n');
      changed.push(`removed self-signed HTTPS block from ${avail}`);
    }
  }
  return { path: avail, enabled, changed };
}

/**
 * After a certificate is deleted, keep the vhost serving plain HTTP.
 *
 * Two triggers, because a vhost may point at the certificate from anywhere:
 *   1. the file references this domain's certificate path (the normal case), or
 *   2. the config has a server block for this domain *and* TLS directives
 *      (hand-edited / custom path) — then the TLS parts are commented out.
 */
function stripCertificateFromVhost(domain, { selfSigned = false, certDir } = {}) {
  const avail = path.join(NGINX_SITES, `${domain}.conf`);
  const enabled = path.join(NGINX_ENABLED, `${domain}.conf`);
  if (!fs.existsSync(avail)) return { changed: false, path: avail };
  const text = fs.readFileSync(avail, 'utf8');
  const byPath = referencesCertificate(text, domain, { selfSigned, certDir });
  const byServerName = serverBlockMatchesDomain(text, domain);
  if (!byPath && !byServerName) return { changed: false, path: avail };
  const stripped = stripSslFromConfig(text);
  if (!stripped.changed) return { changed: false, path: avail };
  // Safety net: only rewrite if nginx still understands the result.
  const backup = `${avail}.horeki-${Date.now()}.bak`;
  fs.copyFileSync(avail, backup);
  fs.writeFileSync(avail, stripped.text);
  return { changed: true, path: avail, enabled, backup, removed: stripped.removed, reason: byPath ? 'certificate path' : 'server_name' };
}

/* ─────────────────────────────── GET /api/ssl ─────────────────────────────── */

app.get('/api/ssl', requireAuth, (_req, res) => {
  const state = loadState();
  const tools = sslTools();
  const ips = getServerIps();
  const nat = describeNat({ publicIp: ips.publicIpv4, localIp: ips.localIpv4 });

  const letsencrypt = readLetsEncryptCerts();
  const selfSigned = readSelfSignedCerts();
  const known = trackedDomains(state);
  const covered = new Set([...letsencrypt, ...selfSigned].map((c) => c.domain));

  // A tracked domain with no certificate still deserves a row (status: missing).
  const missing = known
    .filter((domain) => !covered.has(domain))
    .map((domain) => ({
      ...certificateRecord({ domain, source: 'missing', now: Date.now() }),
      autoRenew: false
    }));

  const certificates = [...letsencrypt, ...selfSigned, ...missing].map((cert) => ({
    ...cert,
    renewal: cert.source === 'letsencrypt' ? renewalConfigFor(cert.domain) : null,
    paths:
      cert.source === 'missing'
        ? null
        : {
            dir: cert.source === 'letsencrypt' ? path.join(LE_LIVE_DIR, cert.domain) : path.join(SELF_SIGNED_DIR, cert.domain),
            fullchain: cert.source === 'letsencrypt'
              ? path.join(LE_LIVE_DIR, cert.domain, 'fullchain.pem')
              : path.join(SELF_SIGNED_DIR, cert.domain, 'fullchain.pem'),
            privkey: cert.source === 'letsencrypt'
              ? path.join(LE_LIVE_DIR, cert.domain, 'privkey.pem')
              : path.join(SELF_SIGNED_DIR, cert.domain, 'privkey.pem')
          },
    lastRenewalLog: cert.source === 'letsencrypt' ? lastRenewalLine(cert.domain) : null
  }));

  const summary = {
    total: certificates.length,
    active: certificates.filter((c) => c.status === 'active').length,
    expiring: certificates.filter((c) => c.status === 'expiring').length,
    expired: certificates.filter((c) => c.status === 'expired').length,
    missing: certificates.filter((c) => c.status === 'missing').length,
    letsencrypt: letsencrypt.length,
    selfSigned: selfSigned.length,
    trusted: letsencrypt.length,
    expiringThresholdDays: EXPIRING_THRESHOLD_DAYS,
    coverage: known.length
      ? Math.round((known.filter((d) => letsencrypt.some((c) => c.domain === d)).length / known.length) * 100)
      : 0
  };

  res.json({
    certificates,
    summary,
    domains: known,
    tools,
    nat,
    ips,
    scheduled: {
      timer: tryRun('systemctl', ['is-active', '--quiet', 'certbot.timer']).ok ? 'certbot.timer' : null,
      cron: fs.existsSync('/etc/cron.d/certbot') || fs.existsSync('/etc/cron.daily/certbot'),
      renewalHook: fs.existsSync('/etc/letsencrypt/renewal-hooks/deploy/horeki-reload.sh')
    },
    lastRenewAt: state.ssl?.lastRenewAt || null,
    lastIssueAt: state.ssl?.lastIssueAt || null
  });
});

/* ─────────────────────────── POST /api/ssl/issue ─────────────────────────── */

app.post('/api/ssl/issue', requireAuth, (req, res) => {
  const { domain: domainInput, email: emailInput, mode: modeInput, includeWww = true, staging, force, dryRun } = req.body || {};

  const domainCheck = validateDomain(domainInput);
  if (!domainCheck.ok) return res.status(400).json({ error: domainCheck.error, field: 'domain' });
  const domain = domainCheck.domain;

  const emailCheck = validateEmail(emailInput);
  if (!emailCheck.ok) return res.status(400).json({ error: emailCheck.error, field: 'email' });

  const mode = normalizeMode(modeInput ?? (staging ? 'staging' : 'production'));
  if (!mode) {
    return res.status(400).json({ error: 'mode must be "production", "staging" or "self-signed"', field: 'mode' });
  }

  const tools = sslTools();
  const rootCheck = ensureRunningAsRoot('issue certificates (certbot/openssl write to /etc)');
  if (!rootCheck.ok) return res.status(500).json({ error: rootCheck.error });
  const stateBefore = loadState();

  if (dryRun) {
    const plan = mode === 'self-signed'
      ? buildSelfSignedArgs({ domain, includeWww })
      : buildCertbotIssueArgs({ domain, email: emailCheck.email, mode, includeWww, redirect: !!force });
    return res.json({
      ok: plan.ok,
      error: plan.ok ? undefined : plan.error,
      dryRun: true,
      mode,
      domain,
      args: plan.args,
      command: plan.ok ? [mode === 'self-signed' ? 'openssl' : 'certbot', ...plan.args].join(' ') : null,
      tools
    });
  }

  if (mode !== 'self-signed' && !tools.certbot) {
    return res.status(503).json({
      error: 'certbot is not installed on this server. Install it with: sudo apt-get install -y certbot python3-certbot-nginx — or use "Local Self-Signed (NAT / LXD Dev)".',
      tools
    });
  }
  if (mode === 'self-signed' && !tools.openssl) {
    return res.status(503).json({ error: 'openssl is not installed — cannot create a self-signed certificate.', tools });
  }

  const steps = [];
  let log = [];

  try {
    if (mode === 'self-signed') {
      const plan = buildSelfSignedArgs({ domain, includeWww });
      if (!plan.ok) return res.status(400).json({ error: plan.error });

      const dir = path.join(SELF_SIGNED_DIR, domain);
      fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
      fs.chmodSync(dir, 0o755);
      const keyPath = path.join(dir, 'privkey.pem');
      const certPath = path.join(dir, 'fullchain.pem');

      const gen = runLogged('openssl', [...plan.args, '-keyout', keyPath, '-out', certPath]);
      log = gen.log;
      if (!gen.ok) {
        return res.status(500).json({
          error: `openssl failed (exit ${gen.code}). ${gen.log.slice(-3).join(' ')}`,
          mode,
          domain,
          steps,
          log,
          command: gen.cmd
        });
      }
      fs.chmodSync(keyPath, 0o600);
      fs.chmodSync(certPath, 0o644);
      steps.push(`openssl wrote ${certPath}`);

      const vhost = writeSelfSignedVhost(domain, (stateBefore.domains || []).find((d) => d.domain === domain)?.root);
      if (vhost.created) steps.push(`added HTTPS server block to ${vhost.path}`);

      const reload = nginxTestAndReload();
      steps.push(reload.step);
      if (!reload.ok) {
        log = [...log, ...reload.output];
        return res.status(500).json({
          error: 'Certificate created, but nginx rejected the configuration. Open the log below, fix it, then reload nginx manually.',
          mode,
          domain,
          steps,
          log
        });
      }

      const state = loadState();
      if (!state.ssl.trackedDomains.includes(domain)) state.ssl.trackedDomains.push(domain);
      state.ssl.lastIssueAt = new Date().toISOString();
      saveState(state);

      const info = inspectCertificate(certPath);
      return res.json({
        ok: true,
        mode,
        domain,
        certificate: certificateRecord({
          domain,
          source: 'self-signed',
          issuer: 'Horeki self-signed',
          notBefore: info?.notBefore,
          notAfter: info?.notAfter,
          serial: info?.serial,
          sans: info?.sans,
          keyType: plan.keyType,
          mode
        }),
        steps,
        log,
        warning: 'Browsers and API clients will NOT trust this certificate. It exists so HTTPS works inside your LAN / LXD dev setup.',
        command: gen.cmd
      });
    }

    /* Let's Encrypt (production or staging) */
    const plan = buildCertbotIssueArgs({ domain, email: emailCheck.email, mode, includeWww, redirect: !!force });
    if (!plan.ok) return res.status(400).json({ error: plan.error });

    if (!tools.nginx) {
      return res.status(503).json({
        error: 'nginx is not installed — certbot --nginx needs it. Use "Local Self-Signed" or install nginx first.',
        tools
      });
    }

    const run = runLogged('certbot', plan.args, { timeout: 180_000 });
    log = run.log;

    const ipsNow = getServerIps();
    const nat = describeNat({ publicIp: ipsNow.publicIpv4, localIp: ipsNow.localIpv4 });
    const failed = !run.ok;
    const failureText = log.join('\n');
    const hints = [];
    if (failed) {
      if (/Could not bind to IPv4|address already in use/i.test(failureText)) {
        hints.push('Port 80 is already in use — stop the conflicting service or free nginx.');
      }
      if (/Timeout during connect|Connection refused|DNS problem|No valid IP/i.test(failureText)) {
        hints.push(
          `Let's Encrypt could not reach ${domain} on port 80. ${nat.private ? `This container is behind NAT (${nat.ip}) — a public port-80 forward plus a DNS A record pointing at the public IP is required.` : 'Check the DNS A record and your firewall.'}`
        );
      }
      if (/too many certificates|rate/i.test(failureText)) {
        hints.push('Rate limit reached. Use staging mode to keep testing, then retry production later.');
      }
      if (/unauthorized|Invalid response/i.test(failureText)) {
        hints.push('HTTP-01 challenge failed: the /.well-known/acme-challenge/ file was not served. Check the vhost root and that the domain resolves to this server.');
      }
      hints.push(`Fallback that always works offline: mode "self-signed" → ${path.join(SELF_SIGNED_DIR, domain)}`);

      return res
        .status(mode === 'staging' ? 400 : 422)
        .json({
          error: `certbot failed (exit ${run.code}). ${hints[0] || 'See the log below.'}`,
          mode,
          domain,
          steps,
          log,
          hints,
          command: run.cmd,
          tools,
          nat: nat.notes
        });
    }

    // certbot --nginx reloads nginx itself, but verify before telling the user it worked.
    const reload = nginxTestAndReload();
    steps.push(reload.step);
    if (!reload.ok) log = [...log, ...reload.output];

    const state = loadState();
    if (!state.ssl.trackedDomains.includes(domain)) state.ssl.trackedDomains.push(domain);
    state.ssl.lastIssueAt = new Date().toISOString();
    saveState(state);
    const records = readLetsEncryptCerts();
    const created = records.find((c) => c.domain === domain) || null;

    res.json({
      ok: reload.ok,
      mode,
      domain,
      certificate: created,
      steps,
      log,
      command: run.cmd,
      renewHook: fs.existsSync('/etc/letsencrypt/renewal-hooks/deploy/horeki-reload.sh'),
      lastIssueAt: state.ssl.lastIssueAt,
      warning: reload.ok ? undefined : 'Certificate issued, but nginx did not reload — run: sudo nginx -t && sudo systemctl reload nginx',
      stagingNote: mode === 'staging' ? 'Staging certificates are not trusted by browsers. Re-issue in production mode when DNS is ready.' : undefined
    });
  } catch (err) {
    res.status(500).json({ error: err.message, mode, domain, steps, log });
  }
});

/* ─────────────────────────── POST /api/ssl/renew ─────────────────────────── */

app.post('/api/ssl/renew', requireAuth, (req, res) => {
  const { domain: domainInput, staging, dryRun } = req.body || {};
  const all = !domainInput || String(domainInput).trim() === '' || domainInput === '*';

  let domain = null;
  if (!all) {
    const check = validateDomain(domainInput);
    if (!check.ok) return res.status(400).json({ error: check.error, field: 'domain' });
    domain = check.domain;
    const found = findCertificate(domain);
    if (!found) {
      return res.status(404).json({ error: `No certificate found for ${domain}. Issue one first.`, domain });
    }
    if (found.source === 'self-signed') {
      return res.status(400).json({
        error: `${domain} uses a local self-signed certificate. Re-issue it from the Issue dialog (self-signed mode) instead of certbot renew.`,
        domain,
        source: found.source
      });
    }
  }

  const tools = sslTools();
  if (!tools.certbot) return res.status(503).json({ error: 'certbot is not installed on this server.', tools });
  const rootCheck = ensureRunningAsRoot('renew certificates');
  if (!rootCheck.ok) return res.status(500).json({ error: rootCheck.error });

  const plan = buildCertbotRenewArgs({ domain, all, staging: !!staging });
  if (!plan.ok) return res.status(400).json({ error: plan.error });

  if (dryRun) {
    return res.json({ ok: true, dryRun: true, all, domain, command: ['certbot', ...plan.args].join(' '), tools });
  }

  const run = runLogged('certbot', [...plan.args, ...(process.env.HOREKI_CERTBOT_RENEW_DRY_RUN === '1' ? ['--dry-run'] : [])], {
    timeout: 300_000
  });

  const reload = nginxTestAndReload();

  const state = loadState();
  if (run.ok) state.ssl.lastRenewAt = new Date().toISOString();
  saveState(state);

  // certbot renew exits 0 when a certificate is not yet due, so say that explicitly.
  const notDue = /not yet due for renewal|certificate not due/i.test(run.log.join('\n'));
  const certificates = readLetsEncryptCerts();

  res.status(run.ok ? 200 : 422).json({
    ok: run.ok && reload.ok,
    all,
    domain,
    command: run.cmd,
    log: [...run.log, ...(reload.ok ? [] : reload.output)],
    certbotExit: run.code,
    notDue,
    nginxReloaded: reload.ok,
    certificates,
    lastRenewAt: run.ok ? state.ssl.lastRenewAt : state.ssl.lastRenewAt || null,
    error: run.ok ? undefined : `certbot renew failed (exit ${run.code}) — see the log below.`,
    hint: run.ok && notDue ? 'Nothing was due for renewal; certbot renews automatically at 30 days before expiry.' : undefined
  });
});

/* ────────────────────────── DELETE /api/ssl/:domain ───────────────────────── */

app.delete('/api/ssl/:domain', requireAuth, (req, res) => {
  const domainParam = decodeURIComponent(req.params.domain || '');
  const check = validateDomain(domainParam);
  if (!check.ok) return res.status(400).json({ error: check.error, field: 'domain' });
  const domain = check.domain;

  const rootCheck = ensureRunningAsRoot('delete certificates');
  if (!rootCheck.ok) return res.status(500).json({ error: rootCheck.error });

  const found = findCertificate(domain);
  if (!found) {
    return res.status(404).json({ error: `No certificate found for ${domain} — nothing to delete.`, domain });
  }

  const steps = [];
  let log = [];
  const tools = sslTools();

  try {
    if (found.source === 'self-signed') {
      fs.rmSync(found.dir, { recursive: true, force: true });
      steps.push(`removed ${found.dir}`);
      log.push(`deleted self-signed certificate directory ${found.dir}`);
      const vhost = removeSelfSignedVhost(domain);
      steps.push(...vhost.changed);
    } else {
      // Revoke is best-effort: an expired or already-revoked cert cannot be revoked again.
      const revokePlan = buildCertbotRevokeArgs({ domain });
      if (revokePlan.ok && tools.certbot) {
        const revoke = runLogged('certbot', revokePlan.args);
        log = [...log, ...revoke.log];
        steps.push(revoke.ok ? `certbot revoke ${domain}` : `revoke skipped (exit ${revoke.code}) — continuing with delete`);
      } else {
        steps.push('certbot unavailable — skipping revoke, deleting files only');
      }

      const deletePlan = buildCertbotDeleteArgs({ domain });
      if (!deletePlan.ok) return res.status(400).json({ error: deletePlan.error });
      if (tools.certbot) {
        const del = runLogged('certbot', deletePlan.args);
        log = [...log, ...del.log];
        steps.push(del.ok ? `certbot delete --cert-name ${domain}` : `certbot delete failed (exit ${del.code})`);
        if (!del.ok) {
          return res.status(422).json({ error: `certbot could not delete ${domain}. ${del.log.slice(-2).join(' ')}`, domain, steps, log });
        }
      } else {
        fs.rmSync(path.join(LE_LIVE_DIR, domain), { recursive: true, force: true });
        fs.rmSync(path.join('/etc/letsencrypt/archive', domain), { recursive: true, force: true });
        try {
          fs.unlinkSync(path.join('/etc/letsencrypt/renewal', `${domain}.conf`));
        } catch {
          /* already gone */
        }
        steps.push(`removed ${path.join(LE_LIVE_DIR, domain)} and its archive/renewal files`);
      }

      const strip = stripCertificateFromVhost(domain, { selfSigned: false, certDir: LE_LIVE_DIR });
      if (strip.changed) {
        steps.push(`commented out TLS in ${strip.path} (${strip.removed.length} directives, matched by ${strip.reason})`);
        if (strip.backup) steps.push(`backup saved to ${strip.backup}`);
      }
    }

    let reload = nginxTestAndReload();
    if (!reload.ok) {
      // Restore the vhost exactly as it was, so a bad strip never takes the site down.
      const avail = path.join(NGINX_SITES, `${domain}.conf`);
      const backups = fs
        .readdirSync(NGINX_SITES)
        .filter((f) => f.startsWith(`${domain}.conf.horeki-`) && f.endsWith('.bak'))
        .sort();
      const newest = backups[backups.length - 1];
      if (newest) {
        fs.copyFileSync(path.join(NGINX_SITES, newest), avail);
        steps.push(`restored ${avail} from ${newest} after nginx rejected the edited config`);
        reload = nginxTestAndReload();
      }
    }
    steps.push(reload.step);
    if (!reload.ok) log = [...log, ...reload.output];

    const state = loadState();
    state.ssl.trackedDomains = (state.ssl.trackedDomains || []).filter((d) => d !== domain);
    saveState(state);

    res.json({
      ok: reload.ok,
      domain,
      removed: found.dir,
      source: found.source,
      steps,
      log,
      nginxReloaded: reload.ok,
      note:
        found.source === 'self-signed'
          ? 'Self-signed certificate deleted. HTTP still works; browsers will warn until you issue a new one.'
          : 'Certificate deleted. The vhost keeps serving HTTP; re-issue any time.',
      warning: reload.ok ? undefined : 'nginx did not reload cleanly — run: sudo nginx -t'
    });
  } catch (err) {
    res.status(500).json({ error: err.message, domain, steps, log });
  }
});

/* ─────────────────────── GET /api/ssl/:domain/details ─────────────────────── */

app.get('/api/ssl/:domain/details', requireAuth, (req, res) => {
  const check = validateDomain(decodeURIComponent(req.params.domain || ''));
  if (!check.ok) return res.status(400).json({ error: check.error });
  const domain = check.domain;
  const found = findCertificate(domain);
  if (!found) return res.status(404).json({ error: `No certificate for ${domain}` });

  const info = inspectCertificate(found.cert);
  const chain = tryRun('openssl', ['crl2pkcs7', '-nocrl', '-certfile', found.cert]);
  let chainCount = null;
  if (chain.ok && /BEGIN CERTIFICATE/g.test(chain.out)) {
    chainCount = (chain.out.match(/BEGIN CERTIFICATE/g) || []).length;
  }
  res.json({
    domain,
    source: found.source,
    info,
    keyType: fs.existsSync(path.join(found.dir, 'privkey.pem')) ? keyTypeOf(path.join(found.dir, 'privkey.pem')) : null,
    chainCount,
    renewal: found.source === 'letsencrypt' ? renewalConfigFor(domain) : null,
    record: certificateRecord({
      domain,
      source: found.source,
      issuer: info?.issuer,
      notBefore: info?.notBefore,
      notAfter: info?.notAfter,
      serial: info?.serial,
      sans: info?.sans,
      autoRenew: found.source === 'letsencrypt' ? autoRenewFor(domain) : false,
      mode: found.source === 'self-signed' ? 'self-signed' : 'production'
    })
  });
});

// --- Real Mailbox Accounts ---
app.get('/api/mail', requireAuth, (_req, res) => {
  const state = loadState();
  res.json({ emails: state.emails });
});

app.post('/api/mail', requireAuth, (req, res) => {
  const { address, quota = 1024 } = req.body || {};
  const cleanAddr = String(address || '').trim().toLowerCase();
  if (!cleanAddr.includes('@')) return res.status(400).json({ error: 'Valid email address required' });

  const state = loadState();
  const record = {
    id: crypto.randomUUID(),
    address: cleanAddr,
    quota: Number(quota) || 1024,
    used: 0,
    forwarders: [],
    status: 'active',
    createdAt: new Date().toISOString()
  };
  state.emails.push(record);
  saveState(state);
  res.json({ email: record });
});

app.delete('/api/mail/:id', requireAuth, (req, res) => {
  const state = loadState();
  state.emails = state.emails.filter((e) => e.id !== req.params.id);
  saveState(state);
  res.json({ ok: true });
});

// --- Real File Manager API ---
function resolveSafePath(inputPath, fallback = '/var/www') {
  const raw = String(inputPath || '').trim();
  const base = raw || fallback;
  return path.resolve('/', base.replace(/^\/+/, ''));
}

app.get('/api/files/list', requireAuth, (req, res) => {
  const targetDir = resolveSafePath(req.query.path, '/var/www');
  try {
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }
    const stat = fs.statSync(targetDir);
    if (!stat.isDirectory()) {
      return res.status(400).json({ error: 'Not a directory' });
    }

    const entries = fs.readdirSync(targetDir, { withFileTypes: true }).map((dirent) => {
      const fullPath = path.join(targetDir, dirent.name);
      let s;
      try {
        s = fs.lstatSync(fullPath);
      } catch {
        return null;
      }
      const isDir = s.isDirectory();
      const modeNum = s.mode & 0o777;
      const perms = (isDir ? 'd' : '-') +
        ((modeNum & 0o400) ? 'r' : '-') + ((modeNum & 0o200) ? 'w' : '-') + ((modeNum & 0o100) ? 'x' : '-') +
        ((modeNum & 0o040) ? 'r' : '-') + ((modeNum & 0o020) ? 'w' : '-') + ((modeNum & 0o010) ? 'x' : '-') +
        ((modeNum & 0o004) ? 'r' : '-') + ((modeNum & 0o002) ? 'w' : '-') + ((modeNum & 0o001) ? 'x' : '-');

      return {
        name: dirent.name,
        type: isDir ? 'dir' : 'file',
        size: isDir ? 0 : s.size,
        modified: s.mtime.toISOString(),
        perms
      };
    }).filter(Boolean);

    res.json({ path: targetDir, items: entries });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/files/read', requireAuth, (req, res) => {
  const filePath = resolveSafePath(req.query.path, '');
  if (!filePath || !fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'File not found' });
  }
  const s = fs.statSync(filePath);
  if (s.isDirectory()) return res.status(400).json({ error: 'Cannot read directory' });
  if (s.size > 2 * 1024 * 1024) {
    return res.status(400).json({ error: 'File larger than 2MB — download instead' });
  }
  const content = fs.readFileSync(filePath, 'utf8');
  res.json({ path: filePath, content, size: s.size });
});

app.post('/api/files/save', requireAuth, (req, res) => {
  const filePath = resolveSafePath(req.body?.path, '');
  if (!filePath) return res.status(400).json({ error: 'Path required' });
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, String(req.body?.content ?? ''), 'utf8');
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/files/upload', requireAuth, (req, res) => {
  const filePath = resolveSafePath(req.body?.path, '');
  const base64Data = String(req.body?.base64 ?? '');
  if (!filePath) return res.status(400).json({ error: 'File path required' });
  if (!base64Data) return res.status(400).json({ error: 'Empty file payload' });
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const buffer = Buffer.from(base64Data, 'base64');
    fs.writeFileSync(filePath, buffer);
    res.json({ ok: true, path: filePath, size: buffer.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/files/mkdir', requireAuth, (req, res) => {
  const dirPath = resolveSafePath(req.body?.path, '');
  if (!dirPath) return res.status(400).json({ error: 'Path required' });
  try {
    fs.mkdirSync(dirPath, { recursive: true });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/files/rename', requireAuth, (req, res) => {
  const oldPath = resolveSafePath(req.body?.oldPath, '');
  const newPath = resolveSafePath(req.body?.newPath, '');
  if (!oldPath || !newPath) return res.status(400).json({ error: 'Both oldPath and newPath required' });
  try {
    fs.renameSync(oldPath, newPath);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/files/delete', requireAuth, (req, res) => {
  const target = resolveSafePath(req.body?.path, '');
  if (!target || target === '/' || target === '/var/www' || target === '/opt/horeki/app') {
    return res.status(400).json({ error: 'Refusing to delete protected root directory' });
  }
  try {
    fs.rmSync(target, { recursive: true, force: true });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Both the SFTP and SSL modules need root (useradd/chown/certbot write to
 * /etc). The message names the action so it is not misleading.
 */
function ensureRunningAsRoot(action = 'manage system accounts') {
  if (typeof process.getuid === 'function' && process.getuid() === 0) return { ok: true };
  return {
    ok: false,
    error:
      `The Horeki API must run as root to ${action}. ` +
      'Run it from systemd with User=root (see deploy/horeki-api.service).'
  };
}

// ════════════════════════════════════════════════════════════════════════════
//  SFTP / FTP account management
//
//  Accounts are real Linux users:
//    - shell  /usr/sbin/nologin   → no shell login, ever
//    - SFTP   served by OpenSSH   → "Subsystem sftp internal-sftp"
//    - root   their assigned directory (validated against SFTP_ALLOWED_ROOTS)
//    - mode   read-write (user owns the tree) or read-only (root owns it)
//
//  Every shell call goes through execFile/spawn with an argv array — no string
//  interpolation, so a username or path can never become a command.
// ════════════════════════════════════════════════════════════════════════════

function run(cmd, args, options = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options }).trim();
}

function tryRun(cmd, args, options = {}) {
  try {
    return { ok: true, out: run(cmd, args, options) };
  } catch (err) {
    return { ok: false, out: String(err.stdout || '').trim(), err: String(err.stderr || err.message || '').trim() };
  }
}

function sshdPort() {
  // Respect a custom `Port` in sshd_config, otherwise 22.
  try {
    const out = fs.readFileSync('/etc/ssh/sshd_config', 'utf8');
    const match = out.match(/^\s*Port\s+(\d{1,5})\s*$/m);
    if (match) return Number(match[1]);
  } catch {
    /* no sshd_config — fall through */
  }
  return 22;
}

function sftpHostKeyInfo() {
  const state = loadState();
  return {
    host: String(process.env.HOREKI_SFTP_HOST || '').trim() || state.sftp?.host || '',
    port: Number(process.env.HOREKI_SFTP_PORT || 0) || state.sftp?.port || sshdPort()
  };
}

/** Live facts about sshd/vsftpd that the panel displays instead of guessing. */
function detectSftpEnvironment() {
  const sshdActive = tryRun('systemctl', ['is-active', '--quiet', 'sshd']).ok;
  let sftpSubsystem = false;
  try {
    const cfg = fs.readFileSync('/etc/ssh/sshd_config', 'utf8');
    sftpSubsystem = /^\s*Subsystem\s+sftp(?:-server)?\s+.*internal-sftp/m.test(cfg);
    // also accept a drop-in that enables it and the commented default
    if (!sftpSubsystem) {
      const dropInDir = '/etc/ssh/sshd_config.d';
      if (fs.existsSync(dropInDir)) {
        for (const file of fs.readdirSync(dropInDir)) {
          const text = fs.readFileSync(path.join(dropInDir, file), 'utf8');
          if (/^\s*Subsystem\s+sftp(?:-server)?\s+.*internal-sftp/m.test(text)) sftpSubsystem = true;
        }
      }
    }
  } catch {
    sftpSubsystem = false;
  }
  const ftpAvailable = tryRun('systemctl', ['is-active', '--quiet', 'vsftpd']).ok;
  const { host, port } = sftpHostKeyInfo();
  return { sshdActive, sftpSubsystem, ftpAvailable, hostOverride: host, port };
}

function sftpPort() {
  return sftpHostKeyInfo().port;
}

function sftpHost() {
  const ips = getServerIps();
  return sftpHostFor(ips.publicIpv4, ips.localIpv4);
}

function sftpHostFor(publicIpv4, localIpv4) {
  const { hostOverride } = detectSftpEnvironment();
  return hostOverride || publicIpv4 || localIpv4 || 'unknown';
}

/** All SFTP accounts live in the `sftpusers` group (handy for Match blocks). */
function ensureSftpGroup() {
  const existing = tryRun('getent', ['group', 'sftpusers']);
  if (!existing.ok) {
    const created = tryRun('groupadd', ['--system', 'sftpusers']);
    if (!created.ok) throw new Error(`Could not create the sftpusers group: ${created.err}`);
  }
}

function systemUserExists(username) {
  return tryRun('id', ['-u', username]).ok;
}

function primaryGroupOf(username) {
  const res = tryRun('id', ['-gn', username]);
  return res.ok ? res.out : username;
}

/** Make sure a directory exists, is a directory, and is not a symlink escape. */
function ensureTargetDirectory(targetPath) {
  if (fs.existsSync(targetPath)) {
    const stat = fs.lstatSync(targetPath);
    if (stat.isSymbolicLink()) {
      throw new Error(`${targetPath} is a symlink — assign the real directory instead`);
    }
    if (!stat.isDirectory()) throw new Error(`${targetPath} exists but is not a directory`);
  } else {
    fs.mkdirSync(targetPath, { recursive: true, mode: 0o2775 });
  }
  const real = fs.realpathSync(targetPath);
  const contained = checkRealPathContained(real, { allowedRoots: SFTP_ALLOWED_ROOTS });
  if (!contained.ok) throw new Error(contained.error);
  return real;
}

function webGroupExists() {
  return tryRun('getent', ['group', WEB_GROUP]).ok;
}

/** `chown -R owner:group` over a path, without following symlinks out of the tree. */
function chownTree(targetPath, owner, group) {
  run('chown', ['-R', '-h', `${owner}:${group}`, targetPath]);
}

/** Apply the read-write / read-only profile to an existing tree. */
function applyPermissionProfile(targetPath, account, mode) {
  const group = webGroupExists() ? WEB_GROUP : primaryGroupOf(account);
  const profile = permissionProfile(mode, { owner: account, webGroup: group });

  try {
    if (mode === 'read-only') {
      // Hand ownership back to root so the SFTP user cannot chmod its way to write.
      run('chown', ['-R', '-h', `root:${group}`, targetPath]);
      run('chmod', ['-R', profile.chmod.expression, targetPath]);
      // drop the inherited setgid bit so the folder matches the documented 0755
      run('find', [targetPath, '-type', 'd', '-exec', 'chmod', 'g-s', '{}', '+']);
    } else {
      chownTree(targetPath, account, group);
      run('chmod', ['-R', profile.chmod.expression, targetPath]);
      // Directories need the setgid bit + group write so nginx/PHP keeps reading
      // whatever the SFTP user uploads later.
      run('find', [targetPath, '-type', 'd', '-exec', 'chmod', '2775', '{}', '+']);
    }
  } catch (err) {
    throw new Error(`Could not set ${mode} ownership on ${targetPath}: ${err.message}`);
  }
  return { ...profile, group, owner: mode === 'read-only' ? 'root' : account };
}

/** Reads back what is really on disk so the panel shows the truth, not intent. */
function describeDirectory(targetPath, account) {
  try {
    const stat = fs.statSync(targetPath);
    const owner = tryRun('stat', ['-c', '%U', targetPath]).out || String(stat.uid);
    const group = tryRun('stat', ['-c', '%G', targetPath]).out || String(stat.gid);
    const mode = (stat.mode & 0o7777).toString(8).padStart(4, '0');
    const isOwner = owner === account;
    return {
      owner,
      group,
      mode,
      userCanWrite: isOwner && (stat.mode & 0o200) !== 0,
      exists: true
    };
  } catch {
    return { owner: null, group: null, mode: null, userCanWrite: false, exists: false };
  }
}

function findSftpRecord(state, username) {
  return (state.ftpUsers || []).find((u) => u.username === username) || null;
}

/** Static facts the panel needs before a user is created. */
app.get('/api/sftp/environment', requireAuth, (_req, res) => {
  const env = detectSftpEnvironment();
  const ips = getServerIps();
  const host = sftpHostFor(ips.publicIpv4, ips.localIpv4);
  res.json({
    host,
    port: env.port,
    sshdActive: env.sshdActive,
    sftpSubsystem: env.sftpSubsystem,
    ftpAvailable: env.ftpAvailable,
    allowedRoots: SFTP_ALLOWED_ROOTS,
    webGroup: WEB_GROUP,
    shell: SFTP_NOLOGIN_SHELL,
    modes: PERMISSION_MODES.map(describePermissionMode),
    preview: buildConnectionInfo({
      host,
      port: env.port,
      username: '',
      directory: '',
      mode: 'read-write',
      sshdActive: env.sshdActive,
      sftpSubsystem: env.sftpSubsystem,
      ftpAvailable: env.ftpAvailable
    })
  });
});

/** Validate a path/mode without touching the system — powers live UI feedback. */
app.post('/api/sftp/validate', requireAuth, (req, res) => {
  const { directory, permission = 'read-write', username } = req.body || {};
  const pathResult = sanitizeSftpPath(directory, { allowedRoots: SFTP_ALLOWED_ROOTS });
  const mode = normalizePermissionMode(permission) ?? 'read-write';
  const userResult = username === undefined ? { ok: true } : validateUsername(username);

  if (!pathResult.ok) {
    return res.status(400).json({
      ok: false,
      error: pathResult.error,
      allowedRoots: pathResult.allowedRoots ?? SFTP_ALLOWED_ROOTS
    });
  }
  const exists = fs.existsSync(pathResult.path);
  res.json({
    ok: userResult.ok,
    error: userResult.ok ? undefined : userResult.error,
    path: pathResult.path,
    root: pathResult.root,
    relative: pathResult.relative,
    exists,
    willCreate: !exists,
    permission: mode,
    permissionLabel: describePermissionMode(mode).label,
    allowedRoots: SFTP_ALLOWED_ROOTS,
    username: userResult.ok ? userResult.username : undefined
  });
});

app.get('/api/ftp/users', requireAuth, (_req, res) => {
  const state = loadState();
  const env = detectSftpEnvironment();
  const ips = getServerIps();
  const host = sftpHostFor(ips.publicIpv4, ips.localIpv4);
  res.json({
    users: decorateFtpUsers(state.ftpUsers || [], {
      host,
      port: env.port,
      sshdActive: env.sshdActive,
      sftpSubsystem: env.sftpSubsystem,
      ftpAvailable: env.ftpAvailable
    }),
    host,
    port: env.port,
    sshdActive: env.sshdActive,
    sftpSubsystem: env.sftpSubsystem,
    vsftpdActive: env.ftpAvailable,
    ftpAvailable: env.ftpAvailable,
    allowedRoots: SFTP_ALLOWED_ROOTS,
    modes: PERMISSION_MODES.map(describePermissionMode),
    ips
  });
});

/**
 * Create *or* update an SFTP account.
 *   { username, password?, directory, permission: 'read-only' | 'read-write' }
 * Omitting `password` on an existing account keeps the current one (used by the
 * "change folder / permissions" action).
 */
app.post('/api/ftp/users', requireAuth, (req, res) => {
  const body = req.body || {};
  const userResult = validateUsername(body.username);
  if (!userResult.ok) return res.status(400).json({ error: userResult.error });
  const username = userResult.username;

  const pathResult = sanitizeSftpPath(body.directory, { allowedRoots: SFTP_ALLOWED_ROOTS });
  if (!pathResult.ok) {
    return res.status(400).json({ error: pathResult.error, allowedRoots: pathResult.allowedRoots ?? SFTP_ALLOWED_ROOTS });
  }

  const mode = normalizePermissionMode(body.permission);
  if (!mode) {
    return res.status(400).json({
      error: 'permission must be "read-only" or "read-write"',
      modes: PERMISSION_MODES
    });
  }

  const existed = systemUserExists(username);
  const passResult = validatePassword(body.password, { required: !existed });
  if (!passResult.ok) return res.status(400).json({ error: passResult.error });

  const rootCheck = ensureRunningAsRoot('manage SFTP accounts');
  if (!rootCheck.ok) return res.status(500).json({ error: rootCheck.error });

  const steps = [];
  try {
    ensureSftpGroup();

    const target = ensureTargetDirectory(pathResult.path);
    steps.push(`directory ${target} ready`);

    if (!existed) {
      run('useradd', [
        '--create-home',
        '--home-dir', target,
        '--shell', SFTP_NOLOGIN_SHELL,
        '--gid', 'sftpusers',
        '--comment', 'Horeki SFTP account',
        username
      ]);
      steps.push('linux user created');
    } else {
      run('usermod', ['--home', target, '--shell', SFTP_NOLOGIN_SHELL, '--gid', 'sftpusers', username]);
      steps.push('linux user updated');
    }

    if (passResult.password) {
      // Password goes over stdin — never through a shell string or /proc cmdline.
      execFileSync('chpasswd', [], { input: `${username}:${passResult.password}\n`, stdio: ['pipe', 'ignore', 'pipe'] });
      run('chage', ['--maxdays', '99999', username]);
      steps.push('password set');
    }

    // Lock the account to SFTP only: nologin shell, no shell binaries reachable.
    run('usermod', ['--shell', SFTP_NOLOGIN_SHELL, username]);

    const profile = applyPermissionProfile(target, username, mode);
    steps.push(`permissions ${mode} (${profile.owner}:${profile.group})`);

    const state = loadState();
    if (!state.ftpUsers) state.ftpUsers = [];
    const previous = findSftpRecord(state, username);
    const record = {
      username,
      directory: target,
      permission: mode,
      permissionLabel: describePermissionMode(mode).label,
      protocol: 'SFTP',
      port: sftpPort(),
      host: sftpHost(),
      shell: SFTP_NOLOGIN_SHELL,
      group: 'sftpusers',
      diskMode: describeDirectory(target, username).mode,
      createdAt: previous?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      passwordChangedAt: passResult.password ? new Date().toISOString() : previous?.passwordChangedAt || null
    };
    const idx = state.ftpUsers.findIndex((u) => u.username === username);
    if (idx >= 0) state.ftpUsers[idx] = record;
    else state.ftpUsers.push(record);
    saveState(state);

    const env = detectSftpEnvironment();
    const decorated = decorateFtpUsers([record], {
      host: record.host,
      port: record.port,
      sshdActive: env.sshdActive,
      sftpSubsystem: env.sftpSubsystem,
      ftpAvailable: env.ftpAvailable
    })[0];

    res.json({ ok: true, user: decorated, steps, existed });
  } catch (err) {
    res.status(500).json({ error: err.message, steps });
  }
});

/** Change only the folder and/or permission level of an existing account. */
app.patch('/api/ftp/users/:username', requireAuth, (req, res) => {
  const userResult = validateUsername(req.params.username);
  if (!userResult.ok) return res.status(400).json({ error: userResult.error });
  const username = userResult.username;

  const body = req.body || {};
  const pathResult = sanitizeSftpPath(body.directory, { allowedRoots: SFTP_ALLOWED_ROOTS });
  if (!pathResult.ok) return res.status(400).json({ error: pathResult.error });

  const mode = normalizePermissionMode(body.permission ?? 'read-write');
  if (!mode) return res.status(400).json({ error: 'permission must be "read-only" or "read-write"' });
  if (!systemUserExists(username)) return res.status(404).json({ error: `No such SFTP account: ${username}` });

  const passResult = validatePassword(body.password, { required: false });
  if (!passResult.ok) return res.status(400).json({ error: passResult.error });

  try {
    const target = ensureTargetDirectory(pathResult.path);
    run('usermod', ['--home', target, '--shell', SFTP_NOLOGIN_SHELL, '--gid', 'sftpusers', username]);
    if (passResult.password) {
      execFileSync('chpasswd', [], { input: `${username}:${passResult.password}\n`, stdio: ['pipe', 'ignore', 'pipe'] });
    }
    applyPermissionProfile(target, username, mode);

    const state = loadState();
    const idx = (state.ftpUsers || []).findIndex((u) => u.username === username);
    const previous = idx >= 0 ? state.ftpUsers[idx] : {};
    const env = detectSftpEnvironment();
    const host = sftpHostFor(getServerIps().publicIpv4, getServerIps().localIpv4);
    const record = {
      ...previous,
      username,
      directory: target,
      permission: mode,
      permissionLabel: describePermissionMode(mode).label,
      protocol: 'SFTP',
      port: env.port,
      host,
      shell: SFTP_NOLOGIN_SHELL,
      group: 'sftpusers',
      diskMode: describeDirectory(target, username).mode,
      createdAt: previous.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    if (idx >= 0) state.ftpUsers[idx] = record;
    else {
      if (!state.ftpUsers) state.ftpUsers = [];
      state.ftpUsers.push(record);
    }
    saveState(state);

    res.json({
      ok: true,
      user: decorateFtpUsers([record], {
        host,
        port: env.port,
        sshdActive: env.sshdActive,
        sftpSubsystem: env.sftpSubsystem,
        ftpAvailable: env.ftpAvailable
      })[0]
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/ftp/users/:username', requireAuth, (req, res) => {
  const userResult = validateUsername(req.params.username);
  if (!userResult.ok) return res.status(400).json({ error: userResult.error });
  const username = userResult.username;

  const state = loadState();
  const record = findSftpRecord(state, username);

  try {
    if (systemUserExists(username)) {
      // -r would delete the home directory — which may be a live website root.
      // Files are always kept; only the login goes away.
      tryRun('pkill', ['-u', username]);
      run('userdel', [username]);
    }
    state.ftpUsers = (state.ftpUsers || []).filter((u) => u.username !== username);
    saveState(state);
    res.json({
      ok: true,
      keptFiles: record?.directory || null,
      message: record?.directory
        ? `Login removed. Files in ${record.directory} were kept.`
        : 'Login removed.'
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// ════════════════════════════════════════════════════════════════════════════
//  Cloudflare — user account token, zones, DNS proxy, Tunnel (cloudflared)
//
//  The API token is the user's own, stored server-side only:
//    • /etc/horeki/cloudflare-token  (mode 0600, root) when it can be written
//    • otherwise the data dir, which lives outside the git checkout
//  No route ever returns the token — only `maskToken()` of it. Validation and
//  payload building live in cloudflare.js (pure, unit tested); this block is
//  only HTTP + filesystem + argv-array command execution.
// ════════════════════════════════════════════════════════════════════════════

// HOREKI_CLOUDFLARE_API_BASE exists so a runbook (or a test doubles file) can
// point the panel at a local mock — production always uses the real endpoint.
const CF_API = (process.env.HOREKI_CLOUDFLARE_API_BASE || CF_API_BASE).replace(/\/+$/, '');
const CF_SECURE_FILE = process.env.HOREKI_CLOUDFLARE_TOKEN_FILE || '/etc/horeki/cloudflare-token';
const CF_FALLBACK_FILE = path.join(DATA_DIR, CF_TOKEN_FILE);
const CLOUDFLARED_DIR = process.env.HOREKI_CLOUDFLARED_DIR || '/etc/cloudflared';
const CLOUDFLARED_BIN = process.env.HOREKI_CLOUDFLARED_BIN || 'cloudflared';

/** Where the token lives, first writable location wins. */
function cfTokenPath({ forWrite = false } = {}) {
  if (!forWrite) {
    if (fs.existsSync(CF_SECURE_FILE)) return CF_SECURE_FILE;
    if (fs.existsSync(CF_FALLBACK_FILE)) return CF_FALLBACK_FILE;
    return CF_SECURE_FILE;
  }
  try {
    fs.mkdirSync(path.dirname(CF_SECURE_FILE), { recursive: true, mode: 0o750 });
    fs.accessSync(path.dirname(CF_SECURE_FILE), fs.constants.W_OK);
    return CF_SECURE_FILE;
  } catch {
    return CF_FALLBACK_FILE; // data dir is owned by the API user and git-ignored
  }
}

function readCfToken() {
  for (const file of [CF_SECURE_FILE, CF_FALLBACK_FILE]) {
    try {
      const value = fs.readFileSync(file, 'utf8').trim();
      if (value) return { token: value, path: file };
    } catch {
      /* try the next location */
    }
  }
  return { token: null, path: null };
}

function writeCfToken(token) {
  const target = cfTokenPath({ forWrite: true });
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o750 });
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, target);
  // Never leave a stale copy behind in the other location.
  const other = target === CF_SECURE_FILE ? CF_FALLBACK_FILE : CF_SECURE_FILE;
  if (fs.existsSync(other)) {
    try {
      fs.unlinkSync(other);
    } catch {
      /* best effort */
    }
  }
  return target;
}

function cfState() {
  const state = loadState();
  if (!state.cloudflare) {
    state.cloudflare = { configuredAt: null, account: null, lastVerifiedAt: null, lastError: null, tunnels: [] };
  }
  if (!Array.isArray(state.cloudflare.tunnels)) state.cloudflare.tunnels = [];
  return state;
}

/**
 * Call the Cloudflare API. `fetch` with an AbortController gives us a hard
 * timeout; the token only ever appears in the Authorization header.
 */
async function cfFetch(token, endpointPath, { method = 'GET', body } = {}) {
  const url = `${CF_API}${endpointPath}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CF_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal
    });
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (!response.ok || (payload && payload.success === false)) {
      return {
        ok: false,
        status: response.status,
        error: describeApiErrors(payload?.errors, explainHttpStatus(response.status)),
        errors: payload?.errors || [],
        result: payload?.result ?? null,
        resultInfo: payload?.result_info ?? null
      };
    }
    return { ok: true, status: response.status, result: payload?.result ?? null, resultInfo: payload?.result_info ?? null };
  } catch (err) {
    const aborted = err?.name === 'AbortError';
    return {
      ok: false,
      status: 0,
      error: aborted
        ? `Cloudflare did not answer within ${Math.round(CF_TIMEOUT_MS / 1000)}s — check outbound HTTPS from this server (NAT/LXD boxes still need egress).`
        : `Could not reach api.cloudflare.com: ${err?.message || err}. A NAT/LXD container needs outbound HTTPS access.`
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Zones visible to the token; cached in state for the panel's pickers. */
async function cfListZones(token) {
  const res = await cfFetch(token, '/zones?per_page=50&page=1');
  if (!res.ok) return res;
  const zones = sortZones((Array.isArray(res.result) ? res.result : []).map(normalizeZone).filter(Boolean));
  return { ok: true, zones, resultInfo: res.resultInfo };
}

async function cfAccounts(token) {
  const res = await cfFetch(token, '/accounts?per_page=50');
  if (!res.ok) return res;
  const accounts = (Array.isArray(res.result) ? res.result : []).map(normalizeAccount).filter(Boolean);
  return { ok: true, accounts };
}

/** Everything the UI needs to know about the token + its reach. */
async function cfStatusPayload() {
  const state = cfState();
  const stored = readCfToken();
  const tools = cfTools();
  if (!stored.token) {
    return {
      connected: false,
      tokenMask: null,
      tokenPath: null,
      scopes: TOKEN_SCOPES,
      tools,
      account: null,
      zones: [],
      tunnels: [],
      local: mergeLocalState({ tunnels: [], local: tools }),
      tunnelsConfigured: state.cloudflare.tunnels
    };
  }
  const [zones, accounts] = await Promise.all([cfListZones(stored.token), cfAccounts(stored.token)]);
  return {
    connected: true,
    tokenMask: maskToken(stored.token),
    tokenPath: stored.path,
    scopes: TOKEN_SCOPES,
    tools,
    verified: zones.ok,
    verifyError: zones.ok ? null : zones.error,
    account: accounts.ok ? accounts.accounts[0] || null : state.cloudflare.account || null,
    accounts: accounts.ok ? accounts.accounts : [],
    zones: zones.ok ? zones.zones : [],
    tunnels: state.cloudflare.tunnels,
    local: mergeLocalState({ tunnels: [], local: tools }),
    tunnelsConfigured: state.cloudflare.tunnels
  };
}

/** Can the API create files in this directory (or its nearest existing parent)? */
function dirWritable(target) {
  let dir = target;
  for (let i = 0; i < 6 && dir !== path.dirname(dir); i += 1) {
    try {
      if (fs.existsSync(dir)) {
        fs.accessSync(dir, fs.constants.W_OK);
        return true;
      }
    } catch {
      return false;
    }
    dir = path.dirname(dir);
  }
  return false;
}

/** cloudflared presence + systemd state, without ever failing. */
function cfTools() {
  const version = tryRun(CLOUDFLARED_BIN, ['--version']);
  const binary = version.ok;
  const serviceActive = tryRun('systemctl', ['is-active', '--quiet', 'cloudflared']).ok;
  return {
    cloudflared: binary,
    version: binary ? parseCloudflaredVersion(version.out) : null,
    serviceActive,
    serviceUnit: binary ? 'cloudflared' : null,
    install: binary ? null : cloudflaredInstallHint(),
    // Root can always write; a deployment may also chown /etc/cloudflared to the
    // API user, which we detect rather than assume.
    canWrite: (typeof process.getuid === 'function' && process.getuid() === 0) || dirWritable(CLOUDFLARED_DIR)
  };
}

/* ─────────────────────────── token connect / verify ─────────────────────────── */

app.get('/api/cloudflare', requireAuth, async (_req, res) => {
  try {
    res.json(await cfStatusPayload());
  } catch (err) {
    res.status(500).json({ error: `Could not read Cloudflare state: ${err.message}` });
  }
});

app.post('/api/cloudflare/token', requireAuth, async (req, res) => {
  const check = validateApiToken(req.body?.token);
  if (!check.ok) return res.status(400).json({ error: check.error, field: 'token' });

  // Verify before storing: an unverified token is worse than no token.
  const verify = await cfFetch(check.token, '/user/tokens/verify');
  if (!verify.ok) {
    return res.status(verify.status === 401 || verify.status === 403 ? 400 : 502).json({
      error: verify.error,
      field: 'token',
      hints: verify.status === 403 ? ['Edit the token in Cloudflare → My Profile → API Tokens and add Zone:Read + DNS:Edit.'] : undefined
    });
  }
  const tokenStatus = verify.result?.status || 'active';
  if (String(tokenStatus).toLowerCase() !== 'active') {
    return res.status(400).json({ error: `Cloudflare reports this token as "${tokenStatus}" — create an active token.`, field: 'token' });
  }

  const zones = await cfListZones(check.token);
  const accounts = await cfAccounts(check.token);

  let savedTo;
  try {
    savedTo = writeCfToken(check.token);
  } catch (err) {
    return res.status(500).json({ error: `The token is valid but could not be stored: ${err.message}` });
  }

  const state = cfState();
  state.cloudflare.account = accounts.ok ? accounts.accounts[0] || null : null;
  state.cloudflare.configuredAt = state.cloudflare.configuredAt || new Date().toISOString();
  state.cloudflare.lastVerifiedAt = new Date().toISOString();
  state.cloudflare.lastError = zones.ok ? null : zones.error;
  saveState(state);

  res.json({
    ok: true,
    tokenMask: maskToken(check.token),
    tokenPath: savedTo,
    account: state.cloudflare.account,
    zoneCount: zones.ok ? zones.zones.length : 0,
    zones: zones.ok ? zones.zones : [],
    warning: zones.ok ? undefined : `Token verified, but listing zones failed: ${zones.error}`,
    scopes: TOKEN_SCOPES
  });
});

app.post('/api/cloudflare/verify', requireAuth, async (_req, res) => {
  const stored = readCfToken();
  if (!stored.token) return res.status(400).json({ error: 'No Cloudflare token is configured yet' });
  const [verify, zones] = await Promise.all([cfFetch(stored.token, '/user/tokens/verify'), cfListZones(stored.token)]);
  const state = cfState();
  state.cloudflare.lastVerifiedAt = new Date().toISOString();
  state.cloudflare.lastError = verify.ok ? null : verify.error;
  saveState(state);
  if (!verify.ok) {
    return res.status(502).json({ ok: false, error: verify.error, tokenMask: maskToken(stored.token) });
  }
  res.json({
    ok: true,
    status: verify.result?.status || 'active',
    tokenMask: maskToken(stored.token),
    zones: zones.ok ? zones.zones : [],
    zoneError: zones.ok ? undefined : zones.error
  });
});

app.delete('/api/cloudflare/token', requireAuth, (req, res) => {
  let removed = 0;
  for (const file of [CF_SECURE_FILE, CF_FALLBACK_FILE]) {
    try {
      if (fs.existsSync(file)) {
        fs.unlinkSync(file);
        removed += 1;
      }
    } catch {
      /* already gone */
    }
  }
  const state = cfState();
  state.cloudflare.account = null;
  state.cloudflare.lastError = null;
  saveState(state);
  res.json({ ok: true, removed, note: 'Zones and tunnels on Cloudflare itself were not changed.' });
});

/* ─────────────────────────── zones ─────────────────────────── */

app.get('/api/cloudflare/zones', requireAuth, async (_req, res) => {
  const stored = readCfToken();
  if (!stored.token) return res.status(400).json({ error: 'Connect a Cloudflare API token first' });
  const zones = await cfListZones(stored.token);
  if (!zones.ok) return res.status(502).json({ error: zones.error });
  res.json({ zones: zones.zones, total: zones.resultInfo?.total_count ?? zones.zones.length, tokenMask: maskToken(stored.token) });
});

app.get('/api/cloudflare/zones/:zoneId/records', requireAuth, async (req, res) => {
  const stored = readCfToken();
  if (!stored.token) return res.status(400).json({ error: 'Connect a Cloudflare API token first' });
  const zoneId = String(req.params.zoneId || '');
  if (!/^[0-9a-f]{32}$/i.test(zoneId)) return res.status(400).json({ error: 'Invalid zone id' });

  const perPage = Math.min(Math.max(Number(req.query.perPage) || 100, 1), 100);
  const type = String(req.query.type || '').toUpperCase();
  const name = String(req.query.name || '').trim();
  let endpoint = `/zones/${zoneId}/dns_records?per_page=${perPage}&page=${Math.max(Number(req.query.page) || 1, 1)}`;
  if (DNS_TYPES.includes(type)) endpoint += `&type=${type}`;
  if (name) endpoint += `&name=${encodeURIComponent(name.toLowerCase())}`;

  const records = await cfFetch(stored.token, endpoint);
  if (!records.ok) return res.status(502).json({ error: records.error });

  const list = sortDnsRecords((Array.isArray(records.result) ? records.result : []).map(normalizeDnsRecord).filter(Boolean));
  res.json({
    zoneId,
    records: list,
    total: records.resultInfo?.total_count ?? list.length,
    proxied: list.filter((r) => r.proxied).length,
    proxiable: list.filter((r) => r.proxiable).length
  });
});

app.post('/api/cloudflare/zones/:zoneId/records', requireAuth, async (req, res) => {
  const stored = readCfToken();
  if (!stored.token) return res.status(400).json({ error: 'Connect a Cloudflare API token first' });
  const zoneId = String(req.params.zoneId || '');
  if (!/^[0-9a-f]{32}$/i.test(zoneId)) return res.status(400).json({ error: 'Invalid zone id' });

  const built = buildDnsRecord(req.body || {});
  if (!built.ok) return res.status(400).json({ error: built.error, field: built.field });

  const created = await cfFetch(stored.token, `/zones/${zoneId}/dns_records`, { method: 'POST', body: built.payload });
  if (!created.ok) return res.status(502).json({ error: created.error, payload: built.payload });
  res.status(201).json({ ok: true, record: normalizeDnsRecord(created.result), payload: built.payload });
});

app.post('/api/cloudflare/zones/:zoneId/records/:recordId/proxy', requireAuth, async (req, res) => {
  const stored = readCfToken();
  if (!stored.token) return res.status(400).json({ error: 'Connect a Cloudflare API token first' });
  const zoneId = String(req.params.zoneId || '');
  const recordId = String(req.params.recordId || '');
  if (!/^[0-9a-f]{32}$/i.test(zoneId) || !/^[0-9a-f]{32}$/i.test(recordId)) {
    return res.status(400).json({ error: 'Invalid zone or record id' });
  }
  if (typeof req.body?.proxied !== 'boolean') {
    return res.status(400).json({ error: 'Send { "proxied": true } or { "proxied": false }', field: 'proxied' });
  }

  // Read the record first: the proxy gate depends on its type and content.
  const current = await cfFetch(stored.token, `/zones/${zoneId}/dns_records/${recordId}`);
  if (!current.ok) return res.status(502).json({ error: current.error });
  const record = normalizeDnsRecord(current.result);
  if (!record) return res.status(502).json({ error: 'Cloudflare returned an unexpected record payload' });

  const gate = canToggleProxy(record);
  const patch = buildProxyPatch(record, req.body.proxied);
  if (!patch.ok) {
    return res.status(400).json({ error: patch.error || gate.error, record });
  }

  const updated = await cfFetch(stored.token, `/zones/${zoneId}/dns_records/${recordId}`, { method: 'PATCH', body: patch.payload });
  if (!updated.ok) return res.status(502).json({ error: updated.error });

  const after = normalizeDnsRecord(updated.result) || { ...record, proxied: patch.to };
  const state = cfState();
  state.cloudflare.lastVerifiedAt = new Date().toISOString();
  saveState(state);
  res.json({
    ok: true,
    record: after,
    from: describeProxyState(patch.from),
    to: describeProxyState(patch.to),
    note: patch.to
      ? 'Cloudflare now proxies this record — TLS is terminated at the edge and your origin sees Cloudflare IPs.'
      : 'DNS-only: browsers connect straight to the origin, so the origin needs its own certificate.'
  });
});

app.delete('/api/cloudflare/zones/:zoneId/records/:recordId', requireAuth, async (req, res) => {
  const stored = readCfToken();
  if (!stored.token) return res.status(400).json({ error: 'Connect a Cloudflare API token first' });
  const zoneId = String(req.params.zoneId || '');
  const recordId = String(req.params.recordId || '');
  if (!/^[0-9a-f]{32}$/i.test(zoneId) || !/^[0-9a-f]{32}$/i.test(recordId)) {
    return res.status(400).json({ error: 'Invalid zone or record id' });
  }
  const current = await cfFetch(stored.token, `/zones/${zoneId}/dns_records/${recordId}`);
  if (!current.ok) return res.status(502).json({ error: current.error });
  const record = normalizeDnsRecord(current.result);
  if (record && isTunnelRecord(record)) {
    return res.status(409).json({
      error: 'This record routes a Cloudflare Tunnel — delete the tunnel instead so cloudflared and DNS stay in sync.',
      code: 'TUNNEL_RECORD',
      record
    });
  }
  const removed = await cfFetch(stored.token, `/zones/${zoneId}/dns_records/${recordId}`, { method: 'DELETE' });
  if (!removed.ok) return res.status(502).json({ error: removed.error });
  res.json({ ok: true, note: 'DNS record deleted. The record may stay in resolver caches until its TTL expires.' });
});

/* ─────────────────────────── tunnels ─────────────────────────── */

app.get('/api/cloudflare/tunnels', requireAuth, async (_req, res) => {
  const stored = readCfToken();
  const tools = cfTools();
  const state = cfState();
  if (!stored.token) {
    return res.json({ tunnels: [], configured: state.cloudflare.tunnels, local: mergeLocalState({ tunnels: [], local: tools }) });
  }
  const accounts = await cfAccounts(stored.token);
  if (!accounts.ok || !accounts.accounts.length) {
    return res.status(502).json({
      error: accounts.ok ? 'The token cannot see any Cloudflare account, so tunnels cannot be listed.' : accounts.error,
      local: mergeLocalState({ tunnels: [], local: tools }),
      configured: state.cloudflare.tunnels
    });
  }
  const accountId = accounts.accounts[0].id;
  const listed = await cfFetch(stored.token, `/accounts/${accountId}/cfd_tunnel?is_deleted=false&per_page=50`);
  if (!listed.ok) return res.status(502).json({ error: listed.error, accountId });
  const tunnels = (Array.isArray(listed.result) ? listed.result : []).map(normalizeTunnel).filter(Boolean);
  res.json({
    accountId,
    account: accounts.accounts[0],
    tunnels,
    configured: state.cloudflare.tunnels,
    local: mergeLocalState({ tunnels, local: tools }),
    tools
  });
});

app.post('/api/cloudflare/tunnels', requireAuth, async (req, res) => {
  const stored = readCfToken();
  if (!stored.token) return res.status(400).json({ error: 'Connect a Cloudflare API token first' });

  const request = validateTunnelRequest(req.body || {});
  if (!request.ok) return res.status(400).json({ error: request.error, field: request.field });

  const zones = await cfListZones(stored.token);
  if (!zones.ok) return res.status(502).json({ error: zones.error });
  const zoneMatch = pickZone(request.hostname, zones.zones);
  if (!zoneMatch.ok) return res.status(400).json({ error: zoneMatch.error, field: 'hostname', zones: zones.zones });

  const accounts = await cfAccounts(stored.token);
  if (!accounts.ok || !accounts.accounts.length) {
    return res.status(502).json({ error: accounts.ok ? 'The token cannot see a Cloudflare account' : accounts.error });
  }
  const accountId = accounts.accounts[0].id;

  // 1. create the tunnel
  const secret = crypto.randomBytes(32).toString('base64');
  const created = await cfFetch(stored.token, `/accounts/${accountId}/cfd_tunnel`, {
    method: 'POST',
    body: { name: request.name, tunnel_secret: secret, config_src: 'local' }
  });
  if (!created.ok) return res.status(502).json({ error: `Tunnel creation failed: ${created.error}` });
  const tunnel = normalizeTunnel(created.result);
  if (!tunnel) return res.status(502).json({ error: 'Cloudflare created a tunnel but returned no id' });

  const steps = [`cloudflare: tunnel ${tunnel.name} (${tunnel.id}) created in account ${accountId}`];

  // 2. point the hostname at it (proxied CNAME)
  const dns = tunnelDnsRecord({ tunnelId: tunnel.id, hostname: request.hostname });
  if (!dns.ok) return res.status(400).json({ error: dns.error });
  const record = await cfFetch(stored.token, `/zones/${zoneMatch.zone.id}/dns_records`, { method: 'POST', body: dns.payload });
  if (!record.ok) {
    // Roll the tunnel back so a half-created state is not left behind.
    await cfFetch(stored.token, `/accounts/${accountId}/cfd_tunnel/${tunnel.id}`, { method: 'DELETE' });
    return res.status(502).json({
      error: `Tunnel created, but the DNS record for ${request.hostname} failed, so the tunnel was removed again: ${record.error}`,
      hints: ['Check that a record with this name does not already exist in the zone.']
    });
  }
  steps.push(`dns: ${request.hostname} → ${dns.payload.content} (proxied)`);

  const recordId = record.result?.id ? String(record.result.id) : null;
  const paths = tunnelPaths(tunnel.name, { etcDir: CLOUDFLARED_DIR, tunnelId: tunnel.id });
  if (!paths.ok) return res.status(400).json({ error: paths.error });

  const config = renderTunnelConfig({
    tunnelId: tunnel.id,
    credentialsFile: paths.credentialsPath,
    hostname: request.hostname,
    service: request.service
  });
  if (!config.ok) return res.status(400).json({ error: config.error });

  const credentials = credentialsFromToken(
    Buffer.from(JSON.stringify({ a: accountId, t: tunnel.id, s: secret }), 'utf8').toString('base64')
  );

  // 3. write config + credentials + systemd unit (only if we can, and only if
  //    cloudflared is installed — otherwise we keep the plan for the UI to copy)
  const tools = cfTools();
  const local = { written: false, reason: null, files: [], unitInstalled: false };
  if (!tools.cloudflared) {
    local.reason = 'cloudflared is not installed on this server — the tunnel is routed at Cloudflare, but nothing serves it yet.';
  } else if (!tools.canWrite) {
    local.reason = `The API cannot write to ${CLOUDFLARED_DIR} — run the API as root, or chown that directory to the API user.`;
  } else {
    try {
      fs.mkdirSync(CLOUDFLARED_DIR, { recursive: true, mode: 0o700 });
      fs.writeFileSync(paths.credentialsPath, `${JSON.stringify(credentials.file, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      fs.chmodSync(paths.credentialsPath, 0o600);
      fs.writeFileSync(paths.configPath, config.yaml, { encoding: 'utf8', mode: 0o644 });
      local.files = [paths.configPath, paths.credentialsPath];
      steps.push(`local: wrote ${paths.configPath} and its credentials file (0600)`);

      // The systemd unit is optional: without write access to /etc/systemd the
      // tunnel still works, it just will not survive a reboot until the unit is
      // installed — so report that honestly instead of failing the request.
      const unit = renderTunnelUnit({
        name: tunnel.name,
        configPath: paths.configPath,
        binary: CLOUDFLARED_BIN === 'cloudflared' ? '/usr/bin/cloudflared' : CLOUDFLARED_BIN
      });
      if (unit.ok && dirWritable(path.dirname(paths.unitPath))) {
        fs.writeFileSync(paths.unitPath, unit.unit, { encoding: 'utf8', mode: 0o644 });
        local.files.push(paths.unitPath);
        local.unitInstalled = true;
        tryRun('systemctl', ['daemon-reload']);
        const started = tryRun('systemctl', ['enable', '--now', unit.unitName]);
        if (started.ok) {
          steps.push(`systemd: enabled and started ${unit.unitName}`);
        } else {
          local.reason = `Config and unit written, but systemd could not start ${unit.unitName}: ${started.err}`;
          steps.push(`systemd: ${local.reason}`);
        }
      } else {
        local.reason = `Config and credentials written. The systemd unit was not installed (${path.dirname(paths.unitPath)} is not writable by the API), so the tunnel will not restart after a reboot until you add it.`;
        steps.push(`systemd: skipped — ${path.dirname(paths.unitPath)} not writable`);
      }
      local.written = true;
    } catch (err) {
      local.written = false;
      local.reason = `Could not write the tunnel config: ${err.message}`;
    }
  }
  if (!local.written) {
    steps.push(`local: skipped — ${local.reason}`);
  }

  const state = cfState();
  state.cloudflare.lastVerifiedAt = new Date().toISOString();
  state.cloudflare.tunnels = [
    ...state.cloudflare.tunnels.filter((t) => t.id !== tunnel.id),
    {
      id: tunnel.id,
      name: tunnel.name,
      accountId,
      hostname: request.hostname,
      zoneId: zoneMatch.zone.id,
      zoneName: zoneMatch.zone.name,
      service: request.service,
      recordId,
      configPath: paths.configPath,
      credentialsPath: paths.credentialsPath,
      unitName: paths.unitName,
      configYaml: config.yaml,
      createdAt: new Date().toISOString()
    }
  ];
  saveState(state);

  res.status(201).json({
    ok: true,
    tunnel: { ...tunnel, hostname: request.hostname, service: request.service },
    dns: { hostname: request.hostname, recordId, target: dns.payload.content },
    steps,
    local,
    config: config.yaml,
    tools,
    commands: local.unitInstalled
      ? [`sudo systemctl status ${paths.unitName}`, `sudo journalctl -u ${paths.unitName} -n 50`]
      : local.written
        ? [`${CLOUDFLARED_BIN} tunnel --config ${paths.configPath} run`, `sudo systemctl status cloudflared`]
        : [cloudflaredInstallHint().commands[0], 'sudo dpkg -i /tmp/cloudflared.deb'],
    note: 'Cloudflare routes the hostname as soon as cloudflared is connected. Until then the DNS record exists but nothing answers.'
  });
});

app.post('/api/cloudflare/tunnels/:tunnelId/route', requireAuth, async (req, res) => {
  const stored = readCfToken();
  if (!stored.token) return res.status(400).json({ error: 'Connect a Cloudflare API token first' });
  const tunnelId = String(req.params.tunnelId || '');
  if (!isTunnelId(tunnelId)) return res.status(400).json({ error: 'Invalid tunnel id' });

  const request = validateTunnelRequest({ ...(req.body || {}), name: (req.body?.name || 'route'), hostname: req.body?.hostname, service: req.body?.service });
  if (!request.ok) return res.status(400).json({ error: request.error, field: request.field });

  const zones = await cfListZones(stored.token);
  if (!zones.ok) return res.status(502).json({ error: zones.error });
  const zoneMatch = pickZone(request.hostname, zones.zones);
  if (!zoneMatch.ok) return res.status(400).json({ error: zoneMatch.error, field: 'hostname' });

  const dns = tunnelDnsRecord({ tunnelId, hostname: request.hostname });
  if (!dns.ok) return res.status(400).json({ error: dns.error });
  const record = await cfFetch(stored.token, `/zones/${zoneMatch.zone.id}/dns_records`, { method: 'POST', body: dns.payload });
  if (!record.ok) return res.status(502).json({ error: record.error });

  const state = cfState();
  const known = state.cloudflare.tunnels.find((t) => t.id === tunnelId);
  if (known) {
    const config = renderTunnelConfig({
      tunnelId,
      credentialsFile: known.credentialsPath,
      hostname: known.hostname,
      service: known.service,
      extraRoutes: [{ hostname: request.hostname, service: request.service }]
    });
    if (config.ok) {
      known.configYaml = config.yaml;
      known.extraRoutes = [...(known.extraRoutes || []), { hostname: request.hostname, service: request.service }];
      if (known.configPath && cfTools().canWrite) {
        try {
          fs.writeFileSync(known.configPath, config.yaml, { encoding: 'utf8', mode: 0o644 });
          tryRun('systemctl', ['restart', known.unitName]);
        } catch {
          /* the DNS route exists either way; the UI shows the config to paste */
        }
      }
    }
  }
  saveState(state);
  res.status(201).json({
    ok: true,
    hostname: request.hostname,
    service: request.service,
    record: normalizeDnsRecord(record.result),
    note: 'Route added. cloudflared picks up a new ingress rule after a restart.'
  });
});

app.delete('/api/cloudflare/tunnels/:tunnelId', requireAuth, async (req, res) => {
  const stored = readCfToken();
  if (!stored.token) return res.status(400).json({ error: 'Connect a Cloudflare API token first' });
  const tunnelId = String(req.params.tunnelId || '');
  if (!isTunnelId(tunnelId)) return res.status(400).json({ error: 'Invalid tunnel id' });

  const state = cfState();
  const known = state.cloudflare.tunnels.find((t) => t.id === tunnelId);
  const steps = [];

  // Stop the local unit first so cloudflared stops reconnecting.
  if (known?.unitName && cfTools().cloudflared) {
    tryRun('systemctl', ['disable', '--now', known.unitName]);
    steps.push(`systemd: stopped ${known.unitName}`);
  }

  // Remove the DNS route we created (only if it really points at this tunnel).
  if (known?.zoneId && known?.recordId) {
    const current = await cfFetch(stored.token, `/zones/${known.zoneId}/dns_records/${known.recordId}`);
    if (current.ok && isTunnelRecord(normalizeDnsRecord(current.result), tunnelId)) {
      const removed = await cfFetch(stored.token, `/zones/${known.zoneId}/dns_records/${known.recordId}`, { method: 'DELETE' });
      steps.push(removed.ok ? `dns: removed ${known.hostname}` : `dns: could not remove ${known.hostname} — ${removed.error}`);
    }
  }

  const accounts = await cfAccounts(stored.token);
  const accountId = known?.accountId || (accounts.ok ? accounts.accounts[0]?.id : null);
  if (!accountId) return res.status(502).json({ error: 'Could not determine the Cloudflare account for this tunnel' });

  const removed = await cfFetch(stored.token, `/accounts/${accountId}/cfd_tunnel/${tunnelId}`, { method: 'DELETE' });
  if (!removed.ok) return res.status(502).json({ error: removed.error, steps });
  steps.push(`cloudflare: tunnel ${tunnelId} deleted`);

  if (known) {
    for (const file of [known.configPath, known.credentialsPath, known.unitPath]) {
      if (!file) continue;
      try {
        if (fs.existsSync(file)) {
          fs.unlinkSync(file);
          steps.push(`local: removed ${file}`);
        }
      } catch {
        /* leave it; harmless without the tunnel */
      }
    }
  }

  state.cloudflare.tunnels = state.cloudflare.tunnels.filter((t) => t.id !== tunnelId);
  saveState(state);
  res.json({ ok: true, steps, note: 'The tunnel is gone. Any other DNS records you created by hand were left untouched.' });
});

app.post('/api/cloudflare/tunnels/:tunnelId/restart', requireAuth, (req, res) => {
  const tunnelId = String(req.params.tunnelId || '');
  if (!isTunnelId(tunnelId)) return res.status(400).json({ error: 'Invalid tunnel id' });
  if (!cfTools().cloudflared) {
    return res.status(400).json({
      error: 'cloudflared is not installed on this server',
      hints: cloudflaredInstallHint().commands
    });
  }
  const known = cfState().cloudflare.tunnels.find((t) => t.id === tunnelId);
  if (!known?.unitName) {
    return res.status(400).json({ error: 'This tunnel was not created by Horeki, so the panel does not know its systemd unit.' });
  }
  const result = tryRun('systemctl', ['restart', known.unitName]);
  if (!result.ok) return res.status(500).json({ error: `systemctl restart ${known.unitName} failed: ${result.err}` });
  res.json({ ok: true, unit: known.unitName, status: tryRun('systemctl', ['is-active', known.unitName]).out || 'unknown' });
});

/** Hostnames the panel already hosts — quick picks for tunnel/record forms. */
app.get('/api/cloudflare/hints', requireAuth, (_req, res) => {
  const state = loadState();
  const domains = trackedDomains(state);
  const tools = cfTools();
  res.json({
    domains,
    services: [
      { label: 'Horeki panel (this API)', value: `http://127.0.0.1:${PORT}` },
      { label: 'Panel through nginx', value: 'http://127.0.0.1:80' },
      { label: 'Local HTTPS', value: 'https://127.0.0.1:443' }
    ],
    tools,
    install: tools.cloudflared ? null : cloudflaredInstallHint(),
    proxyableTypes: PROXYABLE_TYPES,
    dnsTypes: DNS_TYPES,
    scopes: TOKEN_SCOPES,
    examples: {
      ssh: 'Cloudflare Tunnel can also reach sshd, but this panel only exposes HTTP(S) services.',
      nat: 'On a NAT/LXD box without a public IP, a tunnel gives you a public hostname without port forwarding.'
    }
  });
});

/* ─────────────────────────── community catalog ─────────────────────────── */

/**
 * Community Installer catalog. Each entry runs install/host commands as argv
 * arrays (never a shell string), records its status in state.community and
 * reports the real exit codes. Nothing here is simulated.
 */
/** Is the tool already on this box? Reads the verify command, never guesses. */
function communityDetect(entry) {
  const binary = entry.verify ? entry.verify.cmd : entry.steps?.[0]?.cmd;
  const present = binary ? tryRun('which', [binary]).ok : false;
  const verify = entry.verify ? tryRun(entry.verify.cmd, entry.verify.args) : { ok: false, out: '', err: '' };
  return {
    binary,
    present,
    verified: verify.ok,
    output: (verify.ok ? verify.out : verify.err || '').split('\n').filter(Boolean).slice(0, 3).join('\n')
  };
}

/** Verified-installed map, used by planInstall() for dependency checks. */
function communityInstalledMap() {
  const map = {};
  for (const entry of COMMUNITY_CATALOG) map[entry.id] = communityDetect(entry).verified;
  return map;
}

/**
 * Software page: real systemd state. The frontend sends a catalog key, never a
 * unit name, so the API can only ever touch units in services.js.
 */
function serviceSnapshot() {
  // A container often ships the systemctl binary without systemd as PID 1;
  // /run/systemd/system only exists when systemd is actually running.
  const hasBinary = fs.existsSync('/run/systemd/system') && tryRun('systemctl', ['--version']).ok;
  const list = hasBinary
    ? tryRun('systemctl', ['list-units', '--type=service', '--all', '--no-pager', '--no-legend', '--plain'])
    : { ok: false, out: '', err: '' };
  // `list-units` fails with "Failed to connect to bus" inside a container that
  // ships systemd tools without running it — that is "unreachable", not "empty".
  const systemd = hasBinary && list.ok;
  const units = list.ok ? parseUnitList(list.out) : [];
  const byName = new Map(units.map((unit) => [unit.unit, unit]));
  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;

  const services = SERVICE_KEYS.map((key) => {
    const name = pickUnit(key, units);
    const found = name ? byName.get(name) : null;
    const state = systemd ? describeUnitState(found) : { status: 'unknown', label: 'systemd unavailable', tone: 'neutral' };
    return {
      key,
      unit: systemd ? name ?? null : null,
      candidates: unitsFor(key),
      status: state.status,
      label: state.label,
      tone: state.tone,
      subState: found?.subState ?? null,
      description: found?.description ?? null,
      controllable: systemd && Boolean(found) && isRoot
    };
  });
  return { services, systemd };
}

app.get('/api/services', requireAuth, (_req, res) => {
  const { services, systemd: systemctl } = serviceSnapshot();
  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  res.json({
    services,
    systemd: systemctl,
    managed: services.filter((s) => s.unit && s.status !== 'not-installed').length,
    running: services.filter((s) => s.status === 'running').length,
    canControl: systemctl && isRoot,
    note: systemctl
      ? null
      : "'systemctl' cannot reach a systemd bus on this host (a container without systemd as PID 1?) — service state cannot be read or changed here. The panel still runs; start services with your container supervisor."
  });
});

app.post('/api/services/:key/:action', requireAuth, (req, res) => {
  const key = String(req.params.key || '');
  const action = String(req.params.action || '');
  if (!isServiceKey(key)) return res.status(404).json({ error: `"${key}" is not a service this panel manages` });
  if (!SERVICE_ACTIONS.includes(action)) {
    return res.status(400).json({ error: `"${action}" is not supported — use ${SERVICE_ACTIONS.join(', ')}` });
  }
  if (typeof process.getuid === 'function' && process.getuid() !== 0) {
    return res.status(403).json({
      error: 'The Horeki API is not running as root, so it cannot change systemd units.',
      hints: ['Run the API service as root (deploy/horeki-api.service already does).']
    });
  }
  const snapshot = serviceSnapshot();
  if (!snapshot.systemd) {
    return res.status(409).json({
      error: 'systemd is not reachable on this host — nothing was changed.',
      hints: ['Start the service from the container supervisor, or run systemctl in a host shell.']
    });
  }

  const current = snapshot.services.find((service) => service.key === key);
  if (!current?.unit || current.status === 'not-installed') {
    return res.status(404).json({ error: `${key} is not installed on this server — nothing to ${action}.` });
  }

  const command = buildServiceCommand(action, current.unit);
  if (!command.ok) return res.status(400).json({ error: command.error });
  const result = runCatalogStep({ cmd: command.cmd, args: command.args, timeout: 60_000 });
  const after = serviceSnapshot().services.find((service) => service.key === key);
  if (!result.ok) {
    return res.status(500).json({
      error: `systemctl ${action} ${current.unit}.service failed${result.exitCode === null ? '' : ` (exit ${result.exitCode})`}: ${(result.err || result.out || 'no output').split('\n').filter(Boolean).slice(-2).join(' ')}`,
      command: [command.cmd, ...command.args].join(' '),
      service: after
    });
  }
  res.json({
    ok: true,
    action,
    command: [command.cmd, ...command.args].join(' '),
    output: (result.out || '').split('\n').filter(Boolean).slice(0, 5),
    service: after,
    note: `Ran \`${[command.cmd, ...command.args].join(' ')}\` on this server.`
  });
});

app.get('/api/community', requireAuth, (_req, res) => {
  const state = cfState();
  const records = state.community || {};
  const catalog = COMMUNITY_CATALOG.map((entry) => {
    const detect = communityDetect(entry);
    return {
      ...publicCommunityEntry(entry, records[entry.id] || null),
      installed: detect.verified,
      present: detect.present,
      detectOutput: detect.output
    };
  });
  res.json({
    catalog,
    groups: groupCatalog(catalog),
    summary: summarizeCatalog(catalog),
    environment: {
      root: typeof process.getuid === 'function' && process.getuid() === 0,
      apt: tryRun('which', ['apt-get']).ok,
      dpkg: tryRun('which', ['dpkg']).ok,
      supported: tryRun('which', ['apt-get']).ok
    }
  });
});

function runCatalogStep(step, { timeout = 300_000 } = {}) {
  const cmd = String(step.cmd || '');
  const args = Array.isArray(step.args) ? step.args : [];
  if (!cmd) return { ok: false, err: 'empty command', out: '', exitCode: null };
  try {
    const result = spawnSync(cmd, args, {
      encoding: 'utf8',
      timeout,
      // pipe the environment so apt/dpkg behave in a non-TTY service context
      env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive', LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 8 * 1024 * 1024
    });
    const out = `${result.stdout || ''}`.trim();
    // A few apt/curl messages land on stderr; only treat real diagnostics as
    // errors once the exit code says the step failed.
    const errText = `${result.stderr || ''}`.trim();
    if (result.error) {
      const missing = result.error.code === 'ENOENT';
      return {
        ok: false,
        out,
        err: missing ? `${cmd}: command not found` : result.error.message,
        exitCode: null,
        missing
      };
    }
    return { ok: result.status === 0, out, err: errText, exitCode: result.status };
  } catch (err) {
    return { ok: false, out: '', err: err.message, exitCode: null };
  }
}

/** Write a catalog entry's files without a shell, with an explicit mode. */
function writeCatalogFiles(entry) {
  const written = [];
  for (const file of entry.files || []) {
    if (!file.path || !file.path.startsWith('/') || file.path.includes('..')) {
      return { ok: false, error: `Refusing to write "${file.path}" — the path must be absolute and cannot contain ".."` };
    }
    try {
      fs.mkdirSync(path.dirname(file.path), { recursive: true });
      fs.writeFileSync(file.path, file.content ?? '', { encoding: 'utf8', mode: Number.parseInt(file.mode || '0644', 8) });
      fs.chmodSync(file.path, Number.parseInt(file.mode || '0644', 8));
      written.push(file.path);
    } catch (err) {
      return { ok: false, error: `Could not write ${file.path}: ${err.message}`, written };
    }
  }
  return { ok: true, written };
}

app.post('/api/community/:id/install', requireAuth, async (req, res) => {
  const id = String(req.params.id || '');
  const entry = findCommunityApp(id);
  if (!entry) return res.status(404).json({ error: `Unknown community app "${id}"` });

  const state = cfState();
  if (!state.community) state.community = {};

  // Every precondition is decided by planInstall() — pure, unit tested, and it
  // runs before anything on the system is touched.
  const plan = planInstall(entry, {
    isRoot: ensureRunningAsRoot().ok,
    hasApt: tryRun('which', ['apt-get']).ok,
    installed: communityInstalledMap(),
    running: Object.fromEntries(Object.entries(state.community).map(([key, value]) => [key, value?.status === 'running']))
  });
  if (!plan.ok) return res.status(plan.status).json({ error: plan.error, code: plan.code, dependency: plan.dependency });

  const startedAt = new Date().toISOString();
  state.community[id] = { status: 'running', startedAt, steps: [] };
  saveState(state);

  const steps = [];
  const recordStep = (line, tone = 'info') => {
    const text = String(line || '').slice(0, 2000);
    if (!text) return;
    steps.push({ time: new Date().toISOString(), tone, line: text });
  };
  const finish = (payload, httpStatus = 200) => {
    state.community[id] = {
      status: payload.status,
      startedAt,
      finishedAt: new Date().toISOString(),
      installedAt: payload.status === 'installed' ? new Date().toISOString() : state.community[id]?.installedAt || null,
      exitCode: payload.exitCode ?? null,
      lastError: payload.ok ? null : payload.error,
      steps
    };
    saveState(state);
    res.status(httpStatus).json({ ...payload, steps });
  };

  recordStep(`install ${entry.name} (${id}) as uid ${process.getuid?.() ?? 'n/a'}`);

  // 1. packages
  if (entry.packages?.length) {
    recordStep(`apt-get install -y ${entry.packages.join(' ')}`);
    const apt = runCatalogStep({ cmd: 'apt-get', args: ['install', '-y', ...entry.packages] });
    (apt.out || apt.err || '').split('\n').slice(-8).forEach((line) => recordStep(line, apt.ok ? 'out' : 'error'));
    if (!apt.ok) {
      return finish(
        {
          ok: false,
          status: 'failed',
          exitCode: apt.exitCode,
          error: `Package installation failed: ${(apt.err || apt.out || 'apt-get returned an error').split('\n').slice(-3).join(' ')}`,
          hints: ['Run `sudo apt-get update` on the server and try again.', 'The full log is in /var/log/apt/term.log.']
        },
        500
      );
    }
    recordStep('packages installed', 'ok');
  }

  // 2. files
  if (entry.files?.length) {
    const written = writeCatalogFiles(entry);
    written.written?.forEach((file) => recordStep(`wrote ${file}`, 'out'));
    if (!written.ok) return finish({ ok: false, status: 'failed', exitCode: 1, error: written.error }, 500);
    recordStep(`${written.written.length} file(s) written`, 'ok');
  }

  // 3. commands
  for (const step of entry.steps || []) {
    const command = [step.cmd, ...(step.args || [])].join(' ');
    recordStep(`${step.label}: ${command}`);
    const result = runCatalogStep(step);
    (result.ok ? result.out : `${result.err}\n${result.out}`)
      .trim()
      .split('\n')
      .slice(0, 12)
      .forEach((line) => line && recordStep(line, result.ok ? 'out' : 'error'));
    if (!result.ok) {
      const detail = (result.err || result.out || 'no output').split('\n').filter(Boolean).slice(-2).join(' ');
      const hints = result.missing
        ? [`"${step.cmd}" is not installed on this server — install it first or pick another app.`]
        : step.cmd === 'apt-get' || step.cmd === 'dpkg'
          ? ['A package step failed — see /var/log/apt/term.log on the server.']
          : undefined;
      return finish(
        {
          ok: false,
          status: 'failed',
          exitCode: result.exitCode,
          failedStep: step.label,
          error: `${step.label} failed${result.exitCode === null ? '' : ` (exit ${result.exitCode})`}: ${detail}`,
          hints
        },
        500
      );
    }
    recordStep(`${step.label} ok`, 'ok');
  }

  // 4. verify — the install is only "done" when the check passes
  const detect = communityDetect(entry);
  detect.output && detect.output.split('\n').forEach((line) => recordStep(line, 'out'));
  if (entry.verify && !detect.verified) {
    return finish(
      {
        ok: false,
        status: 'failed',
        exitCode: 2,
        error: `Commands finished, but the check \`${[entry.verify.cmd, ...entry.verify.args].join(' ')}\` still fails.`,
        output: detect.output,
        hints: ['The commands ran without a fatal error but the binary is not usable yet — read the output above.']
      },
      500
    );
  }

  recordStep(`verified with ${entry.verify ? [entry.verify.cmd, ...entry.verify.args].join(' ') : 'an existence check'}`, 'ok');
  return finish(
    {
      ok: true,
      status: 'installed',
      exitCode: 0,
      detected: detect,
      followUp: entry.followUp || null,
      note: 'Every command above ran on this server — nothing here is simulated.'
    },
    200
  );
});

app.get('/api/community/:id', requireAuth, (req, res) => {
  const entry = findCommunityApp(req.params.id);
  if (!entry) return res.status(404).json({ error: 'Unknown community app' });
  const record = cfState().community?.[entry.id] || null;
  const detect = communityDetect(entry);
  res.json({
    app: { ...publicCommunityEntry(entry, record), installed: detect.verified, present: detect.present },
    output: detect.output,
    log: record?.steps || []
  });
});

/** Forget the stored status of one app (does not uninstall anything). */
app.delete('/api/community/:id', requireAuth, (req, res) => {
  const id = String(req.params.id || '');
  if (!findCommunityApp(id)) return res.status(404).json({ error: 'Unknown community app' });
  const state = cfState();
  if (state.community) delete state.community[id];
  saveState(state);
  res.json({ ok: true, note: 'Status cleared. Nothing was uninstalled — the app is still on disk if it was installed.' });
});

/**
 * Optional: serve the built single-file panel from the same origin as the API.
 * When `HOREKI_DIST_DIR` points at the built `dist/` folder, the browser loads
 * the panel from here and every `/api/...` call is relative — no CORS, no proxy.
 */
const DIST_DIR = process.env.HOREKI_DIST_DIR || '';
if (DIST_DIR && fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
  app.use(express.static(DIST_DIR, { index: false, etag: true, maxAge: '1h' }));
  app.get(/^\/(?!api\/).*/, (_req, res) => {
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
  console.log(`Horeki: serving the panel UI from ${DIST_DIR}`);
}

app.listen(PORT, '127.0.0.1', () => {
  console.log(`Horeki Backend Agent listening on 127.0.0.1:${PORT}`);
});
