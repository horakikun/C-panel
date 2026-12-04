import express from 'express';
import cors from 'cors';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execSync, execFileSync, spawn } from 'node:child_process';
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
  hashPassword,
  needsRehash,
  validateNewPassword,
  verifyPassword
} from './auth.js';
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
      ssl: { trackedDomains: [], lastRenewAt: null, lastIssueAt: null }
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
