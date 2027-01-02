import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, execSync, spawn, spawnSync } from 'node:child_process';
import { collectMetrics, collectProcesses, collectServices, getLogSources, readLogs } from './monitoring.js';
import { sanitizeToken, validateToken, cfFetch, discoverCloudflareIds } from './lib/cloudflare.js';
import { detectDropCaches, dropPageCaches } from './lib/dropCaches.js';
import { registerAiRoutes } from './routes/ai.js';
import { registerDatabaseRoutes } from './routes/databases.js';
import { registerBackupRoutes } from './routes/backups.js';
import { registerProjectRoutes } from './routes/projects.js';
import { registerAnalyticsRoutes } from './routes/analytics.js';
import { registerCoreOpsRoutes } from './routes/coreOps.js';
import { registerScopedCloudflareRoutes } from './routes/cloudflareScoped.js';
import { registerMailRoutes } from './routes/mailOps.js';
import { registerDevToolsRoutes } from './routes/devTools.js';
import { registerAppInstallerRoutes } from './routes/appInstaller.js';
import { registerBillingRoutes } from './routes/billing.js';
import { registerAccountRoutes } from './routes/account.js';
import { getWorkspaceInodeStats } from './lib/cgroups.js';


const PORT = Number(process.env.HOREKI_API_PORT || 8091);
const DATA_DIR = process.env.HOREKI_DATA_DIR || '/opt/horeki/data';
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const STREAM_TICKET_TTL_MS = 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILS = 10;
const APPROVED_FILE_ROOTS = ['/var/www', '/opt/horeki/apps'];
const APPS_BASE_DIR = '/opt/horeki/apps';

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
}

// --- Password Hashing (scrypt + per-user salt, with seamless SHA-256 migration) ---
function hashPasswordScrypt(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPassword(password, storedHash) {
  const pw = String(password || '');
  const stored = String(storedHash || '');
  if (!pw || !stored) return { ok: false, needsMigration: false };

  if (stored.startsWith('scrypt$')) {
    const parts = stored.split('$');
    if (parts.length !== 3) return { ok: false, needsMigration: false };
    const [, salt, hashHex] = parts;
    if (!salt || !/^[a-f0-9]+$/i.test(hashHex)) return { ok: false, needsMigration: false };
    try {
      const expectedBuf = Buffer.from(hashHex, 'hex');
      const derivedBuf = crypto.scryptSync(pw, salt, expectedBuf.length);
      if (derivedBuf.length !== expectedBuf.length) return { ok: false, needsMigration: false };
      return { ok: crypto.timingSafeEqual(derivedBuf, expectedBuf), needsMigration: false };
    } catch {
      return { ok: false, needsMigration: false };
    }
  }

  // Legacy unsalted SHA-256 verification (one-time migration on successful login)
  if (/^[a-f0-9]{64}$/i.test(stored)) {
    const expectedBuf = Buffer.from(stored, 'hex');
    const actualBuf = crypto.createHash('sha256').update(pw).digest();
    const ok = actualBuf.length === expectedBuf.length && crypto.timingSafeEqual(actualBuf, expectedBuf);
    return { ok, needsMigration: ok };
  }

  return { ok: false, needsMigration: false };
}

function loadState() {
  if (!fs.existsSync(STATE_FILE)) {
    const initialPassword = process.env.HOREKI_INITIAL_PASSWORD || process.env.HOREKI_ADMIN_PASSWORD || 'horeki1234';
    const initial = {
      admin: {
        username: 'admin',
        email: 'admin@horeki.local',
        passwordHash: hashPasswordScrypt(initialPassword),
        googleClientId: ''
      },
      sessions: {},
      domains: [],
      databases: [],
      emails: [],
      backups: [],
      ftpUsers: [],
      cloudflare: { token: '', tunnels: [] }
    };
    fs.writeFileSync(STATE_FILE, JSON.stringify(initial, null, 2), { mode: 0o600 });
    return initial;
  }
  const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  if (!parsed.sessions) parsed.sessions = {};
  if (!parsed.emails) parsed.emails = [];
  if (!parsed.domains) parsed.domains = [];
  if (!parsed.databases) parsed.databases = [];
  if (!parsed.backups) parsed.backups = [];
  if (!parsed.ftpUsers) parsed.ftpUsers = [];
  if (!parsed.cloudflare) parsed.cloudflare = { token: '', tunnels: [] };
  if (!parsed.assistants) parsed.assistants = [];
  if (!parsed.projects) parsed.projects = [];
  if (!parsed.crons) parsed.crons = [];
  if (!parsed.certs) parsed.certs = [];
  if (!parsed.crashes) parsed.crashes = [];
  if (!parsed.analyticsEvents) parsed.analyticsEvents = [];
  return parsed;
}

function saveState(state) {
  const tmpFile = `${STATE_FILE}.tmp.${process.pid}`;
  fs.writeFileSync(tmpFile, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(tmpFile, STATE_FILE);
}

function pruneExpiredSessions(state) {
  if (!state.sessions || typeof state.sessions !== 'object') {
    state.sessions = {};
    return false;
  }
  const now = Date.now();
  let changed = false;
  for (const [tok, sess] of Object.entries(state.sessions)) {
    const expiresAt = sess?.expiresAt ?? ((sess?.createdAt || 0) + SESSION_TTL_MS);
    if (!sess || !sess.createdAt || now > expiresAt) {
      delete state.sessions[tok];
      changed = true;
    }
  }
  return changed;
}

// --- Safe CLI Password Reset (--reset-password) ---
const resetArgIdx = process.argv.indexOf('--reset-password');
if (resetArgIdx !== -1) {
  const nextPw = process.argv[resetArgIdx + 1] || process.env.HOREKI_NEW_PASSWORD || '';
  if (!nextPw || nextPw.length < 8) {
    console.error('Usage: node src/server/index.js --reset-password <new-password-min-8-chars>');
    process.exit(1);
  }
  const state = loadState();
  state.admin.passwordHash = hashPasswordScrypt(nextPw);
  state.sessions = {};
  saveState(state);
  console.log(`Password updated for admin user '${state.admin.username}'. All existing sessions cleared.`);
  process.exit(0);
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // Real client IP behind Nginx reverse proxy for rate limiting

// --- Security Headers Middleware ---
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' https://api.github.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  );
  next();
});

// --- Restricted Same-Origin / Configured Origin CORS ---
const configuredOrigins = new Set(
  String(process.env.HOREKI_ALLOWED_ORIGIN || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
);

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin) {
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    let originHostMatches = false;
    try {
      if (host && new URL(origin).host === host) originHostMatches = true;
    } catch {
      originHostMatches = false;
    }
    const allowed = configuredOrigins.has(origin) || originHostMatches;

    if (!allowed) {
      if (req.method === 'OPTIONS') return res.status(403).end();
      return res.status(403).json({ error: 'CORS origin denied' });
    }
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  }
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});

// DO NOT REMOVE — login & API routes depend on express.json() body parsing
// Tightened JSON Body Limits (2MB default, 50MB only for /api/files/upload)
const defaultJsonParser = express.json({
  limit: '2mb',
  verify: (req, _res, buf) => {
    if (req.path.startsWith('/api/webhooks/')) req.rawBody = buf;
  },
});
const uploadJsonParser = express.json({ limit: '50mb' });
app.use((req, res, next) => {
  if (req.path === '/api/files/upload') {
    return uploadJsonParser(req, res, next);
  }
  return defaultJsonParser(req, res, next);
});

// Periodic session pruning
setInterval(() => {
  try {
    const state = loadState();
    if (pruneExpiredSessions(state)) saveState(state);
  } catch {
    // ignore
  }
}, 15 * 60 * 1000).unref();

// --- Real Server IPv4 Detection (Cached, no shell interpolation) ---
let cachedIps = null;
let lastIpCheck = 0;
function getServerIps() {
  const now = Date.now();
  if (cachedIps && now - lastIpCheck < 300_000) return cachedIps;

  // Explicit override wins: behind NAT/LXC the container IP is not the
  // public one, and a wrong IP silently breaks MX/SPF for mail.
  const envIp = String(process.env.HOREKI_PUBLIC_IP || '').trim();
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(envIp)) {
    let envLocal = '127.0.0.1';
    const nets0 = os.networkInterfaces();
    outer0: for (const name of Object.keys(nets0)) {
      for (const net of nets0[name] || []) {
        if (net.family === 'IPv4' && !net.internal) { envLocal = net.address; break outer0; }
      }
    }
    cachedIps = { publicIpv4: envIp, localIpv4: envLocal };
    lastIpCheck = now;
    return cachedIps;
  }

  let localIpv4 = '127.0.0.1';
  const nets = os.networkInterfaces();
  outer: for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        localIpv4 = net.address;
        break outer;
      }
    }
  }

  let publicIpv4 = localIpv4;
  for (const url of ['https://api.ipify.org', 'https://ifconfig.me']) {
    try {
      const out = execFileSync('curl', ['-4', '-s', '--max-time', '2', url], {
        stdio: ['ignore', 'pipe', 'ignore'],
        encoding: 'utf8',
        timeout: 3000
      }).trim();
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(out)) {
        publicIpv4 = out;
        break;
      }
    } catch {
      // try next
    }
  }

  cachedIps = { publicIpv4, localIpv4 };
  lastIpCheck = now;
  return cachedIps;
}

// --- Auth Helpers, Rate Limiter & Stream Tickets ---
const loginFailures = new Map(); // ip -> { count, resetAt }
const streamTickets = new Map(); // ticket -> { user, token, expiresAt }

function getClientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.ip || req.socket?.remoteAddress || 'unknown';
}

function getBearerToken(req) {
  const auth = String(req.headers.authorization || '');
  if (!auth.toLowerCase().startsWith('bearer ')) return '';
  return auth.slice(7).trim();
}

function hydrateSessionUser(state, sess) {
  if (!sess || sess.role !== 'subuser') return sess;
  const sub = Array.isArray(state.subUsers)
    ? state.subUsers.find((u) => u.id === sess.id || u.username === sess.username)
    : null;
  if (!sub || sub.status === 'suspended') return null;
  return {
    ...sess,
    id: sub.id,
    username: sub.username,
    name: sub.displayName || sub.username,
    email: sub.email,
    role: 'subuser',
    terminalPolicy: sub.terminalPolicy || 'disabled',
    allowedModules: Array.isArray(sub.allowedModules) ? sub.allowedModules : ['overview', 'domains', 'databases', 'files', 'ssl', 'backups'],
    scopedDomains: Array.isArray(sub.scopedDomains) ? sub.scopedDomains : [],
    scopedDatabases: Array.isArray(sub.scopedDatabases) ? sub.scopedDatabases : [],
    workspaceDir: sub.workspaceDir || `/var/www/tenants/${sub.username}`,
    quotas: sub.quotas || { cpuPct: 25, ramMB: 512, diskMB: 5120, maxSites: 3, maxDbs: 3 },
    panelTitle: sub.panelTitle || `${sub.username} Cloud`,
    accentColor: sub.accentColor || '#8b5cf6',
  };
}

function isAuthedToken(token) {
  if (!token) return false;
  const state = loadState();
  const pruned = pruneExpiredSessions(state);
  const sess = state.sessions && state.sessions[token];
  if (!sess) {
    if (pruned) saveState(state);
    return false;
  }
  const hydrated = hydrateSessionUser(state, sess);
  if (!hydrated) {
    delete state.sessions[token];
    saveState(state);
    return false;
  }
  if (pruned) saveState(state);
  return true;
}

function requireAuth(req, res, next) {
  const token = getBearerToken(req);
  const state = loadState();
  const pruned = pruneExpiredSessions(state);
  if (!token || !state.sessions[token]) {
    if (pruned) saveState(state);
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const hydrated = hydrateSessionUser(state, state.sessions[token]);
  if (!hydrated) {
    delete state.sessions[token];
    saveState(state);
    return res.status(401).json({ error: 'Account suspended or removed' });
  }
  state.sessions[token] = hydrated;
  if (pruned) saveState(state);
  req.user = hydrated;
  req.authToken = token;
  next();
}

function pruneStreamTickets() {
  const now = Date.now();
  for (const [k, v] of streamTickets.entries()) {
    if (now > v.expiresAt) streamTickets.delete(k);
  }
}

function requireStreamAuth(req, res) {
  pruneStreamTickets();
  const bearer = getBearerToken(req);
  if (bearer && isAuthedToken(bearer)) {
    return true;
  }
  const ticket = String(req.query.ticket || '').trim();
  if (ticket && streamTickets.has(ticket)) {
    const entry = streamTickets.get(ticket);
    streamTickets.delete(ticket); // one-time use
    if (Date.now() <= entry.expiresAt && isAuthedToken(entry.token)) {
      return true;
    }
  }
  res.status(401).json({ error: 'Unauthorized' });
  return false;
}

// --- Public Health (minimized) & Auth ---
app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.post('/api/auth/login', (req, res) => {
  const ip = getClientIp(req);
  const now = Date.now();
  let failRec = loginFailures.get(ip);
  if (failRec && now > failRec.resetAt) {
    loginFailures.delete(ip);
    failRec = undefined;
  }
  if (failRec && failRec.count >= LOGIN_MAX_FAILS) {
    const retryAfter = Math.max(1, Math.ceil((failRec.resetAt - now) / 1000));
    res.setHeader('Retry-After', String(retryAfter));
    return res.status(429).json({ error: 'Too many failed login attempts. Try again in 15 minutes.' });
  }

  const { username, password } = req.body || {};
  const state = loadState();
  pruneExpiredSessions(state);

  const userMatch = username === state.admin.username || username === state.admin.email;
  const pwCheck = verifyPassword(password, state.admin.passwordHash);

  if (userMatch && pwCheck.ok) {
    loginFailures.delete(ip);
    if (pwCheck.needsMigration) {
      state.admin.passwordHash = hashPasswordScrypt(String(password));
    }
    const token = crypto.randomBytes(32).toString('hex');
    const createdAt = Date.now();
    state.sessions[token] = {
      username: state.admin.username,
      email: state.admin.email,
      createdAt,
      expiresAt: createdAt + SESSION_TTL_MS,
      ip
    };
    saveState(state);
    return res.json({
      token,
      user: { username: state.admin.username, email: state.admin.email, createdAt, expiresAt: createdAt + SESSION_TTL_MS }
    });
  }

  const sub = Array.isArray(state.subUsers)
    ? state.subUsers.find((u) => (u.username === username || u.email === username) && u.status !== 'suspended')
    : null;
  if (sub && verifyPassword(password, sub.passwordHash).ok) {
    loginFailures.delete(ip);
    const token = crypto.randomBytes(32).toString('hex');
    const createdAt = Date.now();
    const sessionUser = {
      id: sub.id,
      username: sub.username,
      name: sub.displayName || sub.username,
      email: sub.email,
      role: 'subuser',
      terminalPolicy: sub.terminalPolicy || 'disabled',
      allowedModules: Array.isArray(sub.allowedModules) ? sub.allowedModules : ['overview', 'domains', 'databases', 'files', 'ssl', 'backups'],
      scopedDomains: Array.isArray(sub.scopedDomains) ? sub.scopedDomains : [],
      scopedDatabases: Array.isArray(sub.scopedDatabases) ? sub.scopedDatabases : [],
      workspaceDir: sub.workspaceDir || `/var/www/tenants/${sub.username}`,
      quotas: sub.quotas || { cpuPct: 25, ramMB: 512, diskMB: 5120, maxSites: 3, maxDbs: 3 },
      panelTitle: sub.panelTitle || `${sub.username} Cloud`,
      accentColor: sub.accentColor || '#8b5cf6',
      createdAt,
      expiresAt: createdAt + SESSION_TTL_MS,
      ip
    };
    state.sessions[token] = sessionUser;
    saveState(state);
    return res.json({ token, user: sessionUser });
  }

  const nextCount = (failRec?.count || 0) + 1;
  const resetAt = failRec?.resetAt || (now + LOGIN_WINDOW_MS);
  loginFailures.set(ip, { count: nextCount, resetAt });
  if (nextCount >= LOGIN_MAX_FAILS) {
    const retryAfter = Math.max(1, Math.ceil((resetAt - now) / 1000));
    res.setHeader('Retry-After', String(retryAfter));
    return res.status(429).json({ error: 'Too many failed login attempts. Try again in 15 minutes.' });
  }
  return res.status(401).json({ error: 'Invalid credentials' });
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

app.post('/api/auth/logout', requireAuth, (req, res) => {
  const state = loadState();
  delete state.sessions[req.authToken];
  saveState(state);
  res.json({ ok: true });
});

app.post('/api/auth/stream-ticket', requireAuth, (req, res) => {
  pruneStreamTickets();
  const ticket = crypto.randomBytes(24).toString('hex');
  streamTickets.set(ticket, {
    user: req.user,
    token: req.authToken,
    expiresAt: Date.now() + STREAM_TICKET_TTL_MS
  });
  res.json({ ticket, expiresIn: Math.floor(STREAM_TICKET_TTL_MS / 1000) });
});

app.get('/api/auth/sessions', requireAuth, (req, res) => {
  const state = loadState();
  const pruned = pruneExpiredSessions(state);
  if (pruned) saveState(state);
  const sessions = Object.entries(state.sessions).map(([tok, s]) => ({
    id: tok.slice(0, 8),
    ip: s.ip || 'unknown',
    createdAt: s.createdAt,
    expiresAt: s.expiresAt || (s.createdAt + SESSION_TTL_MS),
    current: tok === req.authToken
  }));
  res.json({ sessions });
});

app.post('/api/auth/change-password', requireAuth, (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!currentPassword || !newPassword || String(newPassword).length < 8) {
    return res.status(400).json({ error: 'Current password and new password (min 8 characters) required' });
  }
  const state = loadState();
  const check = verifyPassword(currentPassword, state.admin.passwordHash);
  if (!check.ok) {
    return res.status(400).json({ error: 'Current password is incorrect' });
  }
  state.admin.passwordHash = hashPasswordScrypt(String(newPassword));
  let revokedCount = 0;
  for (const tok of Object.keys(state.sessions)) {
    if (tok !== req.authToken) {
      delete state.sessions[tok];
      revokedCount++;
    }
  }
  saveState(state);
  res.json({ ok: true, revokedCount });
});

app.post('/api/auth/revoke-others', requireAuth, (req, res) => {
  const state = loadState();
  let revokedCount = 0;
  for (const tok of Object.keys(state.sessions)) {
    if (tok !== req.authToken) {
      delete state.sessions[tok];
      revokedCount++;
    }
  }
  saveState(state);
  res.json({ ok: true, revokedCount });
});

// --- Real Live System Stats + Real IPs ---
app.get('/api/stats', requireAuth, async (req, res) => {
  try {
    const m = await collectMetrics();
    const primaryDisk = m.disks.find((d) => d.mount === '/') || m.disks[0];
    const rxTotal = m.network.interfaces.filter((i) => i.name !== 'lo').reduce((a, i) => a + i.rxBytes, 0);
    const txTotal = m.network.interfaces.filter((i) => i.name !== 'lo').reduce((a, i) => a + i.txBytes, 0);
    const isSub = req.user?.role === 'subuser';
    const q = req.user?.quotas || {};
    if (isSub) {
      const hostCores = m.cpu.logicalCores || 1;
      const cpuPct = Math.max(5, Math.min(100, Number(q.cpuPct) || 25));
      const allocatedCores = Math.max(1, Math.round((cpuPct / 100) * hostCores));
      const ramTotal = Math.max(128, Number(q.ramMB) || 512) * 1024 * 1024;
      const diskTotal = Math.max(256, Number(q.diskMB) || 5120) * 1024 * 1024;
      const hostMemPct = typeof m.memory.usedPercent === 'number' ? m.memory.usedPercent : 0;
      const ramUsed = Math.min(ramTotal, Math.round(ramTotal * (hostMemPct / 100)));
      let diskUsed = 0;
      try {
        const ws = req.user.workspaceDir;
        if (ws && fs.existsSync(ws)) {
          const du = spawnSync('du', ['-sb', ws], { encoding: 'utf8', timeout: 3000 });
          diskUsed = Number(String(du.stdout || '').split(/\s+/)[0]) || 0;
        }
      } catch { /* ignore */ }
      const inodeStats = getWorkspaceInodeStats(req.user.workspaceDir, q.inodeLimit);
      const perCore = Array.isArray(m.cpu.perCore) ? m.cpu.perCore.slice(0, allocatedCores) : [];
      return res.json({
        hostname: req.user.panelTitle || req.user.username,
        platform: 'Scoped Tenant Sandbox',
        uptimeSeconds: m.uptimeSeconds,
        ips: getServerIps(),
        cpu: {
          model: `Allocated Quota (${cpuPct}% of ${hostCores} vCPU)`,
          cores: allocatedCores,
          usagePercent: m.cpu.usagePercent ?? 0,
          loadAvg: m.cpu.loadAvg || [0, 0, 0],
          perCore,
        },
        memory: {
          totalBytes: ramTotal,
          usedBytes: ramUsed,
          freeBytes: Math.max(0, ramTotal - ramUsed),
          percent: Number(((ramUsed / Math.max(1, ramTotal)) * 100).toFixed(1)),
        },
        disk: {
          totalBytes: diskTotal,
          usedBytes: Math.min(diskTotal, diskUsed),
          freeBytes: Math.max(0, diskTotal - diskUsed),
          percent: Number(((Math.min(diskTotal, diskUsed) / Math.max(1, diskTotal)) * 100).toFixed(1)),
          mount: req.user.workspaceDir || '/',
          inodes: {
            used: inodeStats.usedInodes,
            limit: inodeStats.inodeLimit,
            percent: inodeStats.inodePercent,
            warning: inodeStats.warning,
          },
        },
        cgroup: {
          cpuPct,
          ramMB: Math.max(128, Number(q.ramMB) || 512),
          tasksMax: Math.max(32, Number(q.tasksMax) || 256),
        },
        network: {
          rxBytes: rxTotal,
          txBytes: txTotal,
          rxBps: m.network.rxBps,
          txBps: m.network.txBps,
          selectedInterface: m.network.selectedInterface,
        },
        timestamp: m.timestamp,
      });
    }
    res.json({
      hostname: m.hostname,
      platform: m.platform,
      uptimeSeconds: m.uptimeSeconds,
      ips: getServerIps(),
      cpu: {
        model: m.cpu.model || 'Unknown CPU',
        cores: m.cpu.logicalCores,
        usagePercent: m.cpu.usagePercent ?? 0,
        loadAvg: m.cpu.loadAvg,
        perCore: m.cpu.perCore,
        breakdown: { user: m.cpu.user, system: m.cpu.system, iowait: m.cpu.iowait, idle: m.cpu.idle },
        physicalCores: m.cpu.physicalCores,
        freqGHz: m.cpu.freqGHz,
        load1m: m.cpu.loadAvg[0],
      },
      memory: {
        totalBytes: m.memory.totalBytes,
        usedBytes: m.memory.usedBytes,
        freeBytes: m.memory.freeBytes,
        percent: m.memory.usedPercent,
        breakdown: m.memory,
      },
      disk: primaryDisk
        ? { totalBytes: primaryDisk.totalBytes, usedBytes: primaryDisk.usedBytes, freeBytes: primaryDisk.availableBytes, percent: primaryDisk.usedPercent }
        : { totalBytes: 0, usedBytes: 0, freeBytes: 0, percent: 0 },
      network: { rxBytes: rxTotal, txBytes: txTotal, rxBps: m.network.rxBps, txBps: m.network.txBps, selectedInterface: m.network.selectedInterface },
      timestamp: m.timestamp,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Real Linux / LXC Monitoring (ZERO synthetic data — /proc + /sys only) ---
app.get('/api/monitoring/metrics', requireAuth, async (req, res) => {
  try {
    const [data, dropCaches] = await Promise.all([
      collectMetrics(req.query.iface || undefined),
      detectDropCaches(),
    ]);
    if (req.user?.role === 'subuser') {
      const tenantInodes = getWorkspaceInodeStats(req.user.workspaceDir, req.user.quotas?.inodeLimit);
      const disks = Array.isArray(data.disks)
        ? data.disks.map((d, i) => (i === 0 ? { ...d, inodeUsedPercent: tenantInodes.inodePercent } : d))
        : [];
      return res.json({ ...data, disks, tenantInodes, dropCaches });
    }
    res.json({ ...data, dropCaches });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/monitoring/clear-cache', requireAuth, async (_req, res) => {
  const result = await dropPageCaches();
  const status = result.ok ? 200 : result.restricted ? 403 : 500;
  return res.status(status).json(result);
});

app.get('/api/monitoring/processes', requireAuth, async (req, res) => {
  try {
    const [proc, services] = await Promise.all([
      Promise.resolve(collectProcesses(Number(req.query.limit || 25))),
      collectServices().catch(() => []),
    ]);
    res.json({ ...proc, services });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/monitoring/logs/sources', requireAuth, async (_req, res) => {
  try {
    res.json(await getLogSources());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/monitoring/logs', requireAuth, async (req, res) => {
  try {
    const data = await readLogs({
      source: String(req.query.source || 'access'),
      vhost: String(req.query.vhost || ''),
      lines: Number(req.query.lines || 200),
      level: String(req.query.level || 'all'),
      statusClass: String(req.query.status || ''),
      q: String(req.query.q || ''),
    });
    res.json(data);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// SSE live stream (1s) — authenticated via one-time stream ticket or Bearer header.
app.get('/api/monitoring/stream', (req, res) => {
  if (!requireStreamAuth(req, res)) return;
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  const send = async () => {
    try {
      const m = await collectMetrics(req.query.iface || undefined);
      res.write(`data: ${JSON.stringify(m)}\n\n`);
    } catch (e) {
      res.write(`event: error\ndata: ${JSON.stringify({ error: String(e?.message || e) })}\n\n`);
    }
  };
  send();
  const timer = setInterval(send, 1000);
  req.on('close', () => clearInterval(timer));
});

// --- Real Persistent PTY Shell over SSE + HTTP (Zero External Dependencies) ---
const ptySessions = new Map();

const PYTHON_PTY_BRIDGE = [
  'import errno, fcntl, os, pty, select, signal, struct, sys, termios',
  'ESC = chr(27)',
  'BS = chr(92)',
  'NL = chr(10)',
  'BNL = bytes([10])',
  'cols = max(20, min(500, int(sys.argv[1]))) if len(sys.argv) > 1 else 100',
  'rows = max(5, min(200, int(sys.argv[2]))) if len(sys.argv) > 2 else 30',
  'start_cwd = sys.argv[3] if len(sys.argv) > 3 and os.path.isdir(sys.argv[3]) else "/root"',
  'if not os.path.isdir(start_cwd):',
  '    start_cwd = os.path.expanduser("~")',
  'pid, fd = pty.fork()',
  'if pid == 0:',
  '    try:',
  '        os.chdir(start_cwd)',
  '    except Exception:',
  '        os.chdir("/")',
  '    env = os.environ.copy()',
  '    env.setdefault("PATH", "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin")',
  '    env.setdefault("HOME", start_cwd if os.path.isdir(start_cwd) else "/root")',
  '    env["TERM"] = "xterm-256color"',
  '    env["COLORTERM"] = "truecolor"',
  '    env["HISTCONTROL"] = "ignoreboth"',
  '    env["PS1"] = f"{BS}[{ESC}[1;32m{BS}]{BS}u@{BS}h:{BS}w{BS}[{ESC}[0m{BS}]{BS}$ "',
  '    os.execvpe("/bin/bash", ["/bin/bash", "--norc", "--noprofile", "-i"], env)',
  'try:',
  '    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))',
  'except Exception:',
  '    pass',
  'sys.stderr.write(f"__PID__:{pid}{NL}")',
  'sys.stderr.flush()',
  'def write_all(target_fd, payload):',
  '    mv = memoryview(payload)',
  '    while mv:',
  '        n = os.write(target_fd, mv)',
  '        mv = mv[n:]',
  'def cleanup(*_args):',
  '    try:',
  '        os.killpg(pid, signal.SIGHUP)',
  '    except Exception:',
  '        pass',
  '    try:',
  '        os.kill(pid, signal.SIGTERM)',
  '    except Exception:',
  '        pass',
  '    os._exit(0)',
  'signal.signal(signal.SIGTERM, cleanup)',
  'signal.signal(signal.SIGINT, cleanup)',
  'ctrl_fd = 3',
  'ctrl_buf = b""',
  'watch = [fd, 0, ctrl_fd]',
  'try:',
  '    while True:',
  '        try:',
  '            r, _, _ = select.select(watch, [], [], 0.25)',
  '        except InterruptedError:',
  '            continue',
  '        except ValueError:',
  '            break',
  '        if fd in r:',
  '            try:',
  '                chunk = os.read(fd, 4096)',
  '                if not chunk:',
  '                    break',
  '                write_all(1, chunk)',
  '            except OSError as e:',
  '                if e.errno == errno.EIO:',
  '                    break',
  '                raise',
  '        if 0 in r:',
  '            try:',
  '                chunk = os.read(0, 4096)',
  '                if not chunk:',
  '                    break',
  '                write_all(fd, chunk)',
  '            except OSError:',
  '                break',
  '        if ctrl_fd in r:',
  '            try:',
  '                cchunk = os.read(ctrl_fd, 1024)',
  '                if not cchunk:',
  '                    watch.remove(ctrl_fd)',
  '                else:',
  '                    ctrl_buf += cchunk',
  '                    while BNL in ctrl_buf:',
  '                        line, ctrl_buf = ctrl_buf.split(BNL, 1)',
  '                        parts = line.decode("utf-8", "ignore").strip().split()',
  '                        if len(parts) == 3 and parts[0] == "RESIZE":',
  '                            try:',
  '                                c = max(20, min(500, int(parts[1])))',
  '                                rw = max(5, min(200, int(parts[2])))',
  '                                fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rw, c, 0, 0))',
  '                                os.killpg(pid, signal.SIGWINCH)',
  '                            except Exception:',
  '                                pass',
  '            except OSError:',
  '                if ctrl_fd in watch:',
  '                    watch.remove(ctrl_fd)',
  '        wpid, _status = os.waitpid(pid, os.WNOHANG)',
  '        if wpid == pid:',
  '            while True:',
  '                try:',
  '                    r2, _, _ = select.select([fd], [], [], 0.05)',
  '                    if not r2:',
  '                        break',
  '                    rem = os.read(fd, 4096)',
  '                    if not rem:',
  '                        break',
  '                    write_all(1, rem)',
  '                except OSError:',
  '                    break',
  '            break',
  'finally:',
  '    try:',
  '        os.close(fd)',
  '    except Exception:',
  '        pass',
  '    try:',
  '        os.killpg(pid, signal.SIGHUP)',
  '    except Exception:',
  '        pass'
].join('\n');

let hasPython3 = null;
function checkPython3() {
  if (hasPython3 !== null) return hasPython3;
  try {
    execFileSync('python3', ['-c', 'import pty'], { stdio: 'ignore' });
    hasPython3 = true;
  } catch {
    hasPython3 = false;
  }
  return hasPython3;
}

function readProcessCwd(pid, fallback) {
  if (!pid) return fallback;
  try {
    return fs.readlinkSync(`/proc/${pid}/cwd`) || fallback;
  } catch {
    return fallback;
  }
}

function sseSend(res, payload) {
  if (!res || res.writableEnded) return;
  try {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  } catch {
    // Ignore closed socket writes
  }
}

function destroyPtySession(sessionId) {
  const session = ptySessions.get(sessionId);
  if (!session) return;
  ptySessions.delete(sessionId);
  if (session.orphanTimer) clearTimeout(session.orphanTimer);
  if (session.heartbeatTimer) clearInterval(session.heartbeatTimer);
  if (session.cwdTimer) clearInterval(session.cwdTimer);
  try {
    if (session.ctrlPipe && !session.ctrlPipe.destroyed) session.ctrlPipe.end();
  } catch {
    // ignore
  }
  try {
    if (session.shellPid) process.kill(-session.shellPid, 'SIGHUP');
  } catch {
    // ignore
  }
  try {
    if (session.proc && !session.proc.killed) session.proc.kill('SIGTERM');
  } catch {
    // ignore
  }
  try {
    if (session.res && !session.res.writableEnded) session.res.end();
  } catch {
    // ignore
  }
}

function createPtySession({ cols = 100, rows = 30, cwd = '/root' }) {
  const id = crypto.randomBytes(12).toString('hex');
  const startCwd = typeof cwd === 'string' && cwd.startsWith('/') && fs.existsSync(cwd)
    ? cwd
    : (fs.existsSync('/root') ? '/root' : os.homedir());

  const usePty = checkPython3();
  const safeCols = Math.max(20, Math.min(500, Number(cols) || 100));
  const safeRows = Math.max(5, Math.min(200, Number(rows) || 30));

  let proc;
  let ctrlPipe = null;
  if (usePty) {
    proc = spawn('python3', ['-u', '-c', PYTHON_PTY_BRIDGE, String(safeCols), String(safeRows), startCwd], {
      cwd: startCwd,
      env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
      stdio: ['pipe', 'pipe', 'pipe', 'pipe']
    });
    ctrlPipe = proc.stdio[3];
  } else {
    proc = spawn('/bin/bash', ['--norc', '--noprofile', '-i'], {
      cwd: startCwd,
      env: { ...process.env, TERM: 'xterm-256color' },
      stdio: ['pipe', 'pipe', 'pipe']
    });
  }

  const session = {
    id,
    proc,
    ctrlPipe,
    usePty,
    shellPid: usePty ? null : proc.pid,
    cwd: startCwd,
    backlog: '',
    exited: false,
    exitCode: null,
    res: null,
    orphanTimer: null,
    heartbeatTimer: null,
    cwdTimer: null,
    lastActive: Date.now()
  };

  const emitOutput = (chunkStr) => {
    session.lastActive = Date.now();
    if (session.res && !session.res.writableEnded) {
      sseSend(session.res, { type: 'output', data: chunkStr });
    } else {
      session.backlog += chunkStr;
      if (session.backlog.length > 65536) {
        session.backlog = session.backlog.slice(-65536);
      }
    }
  };

  proc.stdout.on('data', (buf) => {
    emitOutput(buf.toString('utf8'));
  });

  proc.stderr.on('data', (buf) => {
    const text = buf.toString('utf8');
    if (usePty) {
      const m = text.match(/__PID__:(\d+)/);
      if (m) {
        session.shellPid = Number(m[1]);
        const rest = text.replace(/__PID__:\d+\r?\n?/, '');
        if (rest) emitOutput(rest);
        return;
      }
    }
    emitOutput(text);
  });

  proc.on('exit', (code) => {
    session.exited = true;
    session.exitCode = code ?? 0;
    if (session.res && !session.res.writableEnded) {
      sseSend(session.res, { type: 'exit', code: session.exitCode });
      session.res.end();
    }
    setTimeout(() => destroyPtySession(id), 5000);
  });

  proc.on('error', (err) => {
    emitOutput(`\r\n[shell error: ${err.message}]\r\n`);
    session.exited = true;
    session.exitCode = 1;
    if (session.res && !session.res.writableEnded) {
      sseSend(session.res, { type: 'exit', code: 1 });
      session.res.end();
    }
    setTimeout(() => destroyPtySession(id), 5000);
  });

  session.cwdTimer = setInterval(() => {
    if (session.exited) return;
    const nextCwd = readProcessCwd(session.shellPid, session.cwd);
    if (nextCwd && nextCwd !== session.cwd) {
      session.cwd = nextCwd;
      if (session.res && !session.res.writableEnded) {
        sseSend(session.res, { type: 'cwd', cwd: nextCwd });
      }
    }
  }, 400);

  session.orphanTimer = setTimeout(() => {
    if (!session.res) destroyPtySession(id);
  }, 30000);

  ptySessions.set(id, session);
  return session;
}

app.post('/api/shell/pty/create', requireAuth, (req, res) => {
  const { cols, rows, cwd } = req.body || {};
  try {
    const session = createPtySession({ cols, rows, cwd });
    res.json({
      sessionId: session.id,
      cwd: session.cwd,
      pty: session.usePty,
      hostname: os.hostname(),
      user: os.userInfo().username || 'root'
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/shell/pty/stream', (req, res) => {
  if (!requireStreamAuth(req, res)) return;
  const sessionId = String(req.query.sessionId || '').trim();
  const session = ptySessions.get(sessionId);
  if (!session) {
    return res.status(404).json({ error: 'Terminal session not found' });
  }

  if (session.orphanTimer) {
    clearTimeout(session.orphanTimer);
    session.orphanTimer = null;
  }
  if (session.heartbeatTimer) {
    clearInterval(session.heartbeatTimer);
    session.heartbeatTimer = null;
  }
  if (session.res && !session.res.writableEnded) {
    try {
      session.res.end();
    } catch {
      // ignore
    }
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  session.res = res;
  session.lastActive = Date.now();

  sseSend(res, { type: 'ready', cwd: session.cwd, pty: session.usePty });
  if (session.backlog) {
    sseSend(res, { type: 'output', data: session.backlog });
    session.backlog = '';
  }
  if (session.exited) {
    sseSend(res, { type: 'exit', code: session.exitCode ?? 0 });
    res.end();
    return;
  }

  session.heartbeatTimer = setInterval(() => {
    if (!res.writableEnded) {
      try {
        res.write(': ping\n\n');
      } catch {
        // ignore
      }
    }
  }, 20000);

  req.on('close', () => {
    if (session.heartbeatTimer) {
      clearInterval(session.heartbeatTimer);
      session.heartbeatTimer = null;
    }
    if (session.res === res) {
      session.res = null;
      session.orphanTimer = setTimeout(() => {
        if (!session.res) destroyPtySession(sessionId);
      }, 25000);
    }
  });
});

app.post('/api/shell/pty/input', requireAuth, (req, res) => {
  const { sessionId, data } = req.body || {};
  const session = ptySessions.get(String(sessionId || ''));
  if (!session || session.exited) {
    return res.status(404).json({ error: 'Terminal session not active' });
  }
  const text = String(data ?? '');
  if (!text) return res.json({ ok: true });

  session.lastActive = Date.now();
  try {
    if (!session.usePty && text === '\x03') {
      session.proc.kill('SIGINT');
    } else if (session.proc.stdin && !session.proc.stdin.destroyed) {
      session.proc.stdin.write(text);
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/shell/pty/resize', requireAuth, (req, res) => {
  const { sessionId, cols, rows } = req.body || {};
  const session = ptySessions.get(String(sessionId || ''));
  if (!session || session.exited) {
    return res.json({ ok: false });
  }
  const c = Math.max(20, Math.min(500, Number(cols) || 100));
  const r = Math.max(5, Math.min(200, Number(rows) || 30));
  try {
    if (session.ctrlPipe && !session.ctrlPipe.destroyed) {
      session.ctrlPipe.write(`RESIZE ${c} ${r}\n`);
    }
    res.json({ ok: true });
  } catch {
    res.json({ ok: false });
  }
});

app.post('/api/shell/pty/close', requireAuth, (req, res) => {
  const sessionId = String(req.body?.sessionId || req.query.sessionId || '').trim();
  if (sessionId) destroyPtySession(sessionId);
  res.json({ ok: true });
});

function cleanupAllPtys() {
  for (const id of Array.from(ptySessions.keys())) {
    destroyPtySession(id);
  }
}
process.on('SIGTERM', () => {
  cleanupAllPtys();
  process.exit(0);
});
process.on('SIGINT', () => {
  cleanupAllPtys();
  process.exit(0);
});

// --- File Boundary & Symlink Validation ---
function isWithinRoot(targetPath, root) {
  return targetPath === root || targetPath.startsWith(`${root}/`);
}

function isWithinAllowedRoots(targetPath, roots = APPROVED_FILE_ROOTS) {
  return roots.some((r) => isWithinRoot(targetPath, r));
}

function resolveRealAncestor(targetPath) {
  let cur = targetPath;
  while (cur && cur !== '/') {
    if (fs.existsSync(cur)) {
      return fs.realpathSync(cur);
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return '/';
}

function resolveUserSafePath(rawPath, defaultRoot, user) {
  if (user?.role === 'subuser') {
    const ws = path.resolve(user.workspaceDir || `/var/www/tenants/${user.username}`);
    try { fs.mkdirSync(ws, { recursive: true, mode: 0o750 }); } catch { /* ignore */ }
    return resolveSafePath(rawPath || ws, ws, [ws]);
  }
  return resolveSafePath(rawPath, defaultRoot);
}

function resolveSafePath(inputPath, fallback = '/var/www', allowedRoots = APPROVED_FILE_ROOTS) {
  const raw = String(inputPath || '').trim() || fallback;
  if (!raw || raw.includes('\0')) {
    const err = new Error('Invalid path');
    err.status = 400;
    throw err;
  }
  const resolved = path.resolve(raw);
  if (!isWithinAllowedRoots(resolved, allowedRoots)) {
    const err = new Error(`Access denied: path must stay within ${allowedRoots.join(' or ')}`);
    err.status = 403;
    throw err;
  }

  const realRoots = allowedRoots.map((r) => {
    try { return fs.existsSync(r) ? fs.realpathSync(r) : r; } catch { return r; }
  });

  // Symlink boundary check against existing target or nearest existing ancestor inside allowedRoots
  if (fs.existsSync(resolved)) {
    const real = fs.realpathSync(resolved);
    if (!isWithinAllowedRoots(real, realRoots)) {
      const err = new Error('Access denied: symlink resolves outside allowed directories');
      err.status = 403;
      throw err;
    }
  } else {
    let cur = path.dirname(resolved);
    while (cur && isWithinAllowedRoots(cur, allowedRoots)) {
      if (fs.existsSync(cur)) {
        const realAncestor = fs.realpathSync(cur);
        if (!isWithinAllowedRoots(realAncestor, realRoots)) {
          const err = new Error('Access denied: ancestor resolves outside allowed directories');
          err.status = 403;
          throw err;
        }
        break;
      }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  return resolved;
}

// --- Real Domain & Nginx Management (Strict Validation + Atomic Writes with Rollback) ---
const DOMAIN_REGEX = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const NGINX_INJECT_RE = /[;{}\r\n\0"$']/;

app.get('/api/domains', requireAuth, (req, res) => {
  const state = loadState();
  if (req.user?.role === 'subuser') {
    const allowed = new Set(req.user.scopedDomains || []);
    const scoped = (state.domains || []).filter((d) => allowed.has(d.domain) || d.owner === req.user.username);
    return res.json({ domains: scoped });
  }
  res.json({ domains: state.domains });
});

app.post('/api/domains', requireAuth, (req, res) => {
  const { domain, root, phpVersion = '8.3', proxyPort } = req.body || {};
  const cleanDomain = String(domain || '').trim().toLowerCase();
  if (!DOMAIN_REGEX.test(cleanDomain) || NGINX_INJECT_RE.test(cleanDomain)) {
    return res.status(400).json({ error: 'Valid domain name required (e.g. example.com)' });
  }

  if (root !== undefined && NGINX_INJECT_RE.test(String(root))) {
    return res.status(400).json({ error: 'Invalid characters in document root path' });
  }

  let webRoot;
  try {
    if (req.user?.role === 'subuser') {
      const stateCheck = loadState();
      const maxSites = Number(req.user.quotas?.maxSites) || 3;
      const ownedCount = (stateCheck.domains || []).filter(
        (d) => d.owner === req.user.username || (req.user.scopedDomains || []).includes(d.domain)
      ).length;
      if (ownedCount >= maxSites) {
        return res.status(403).json({ error: `Site quota reached (${ownedCount}/${maxSites} domains)` });
      }
      const ws = path.resolve(req.user.workspaceDir || `/var/www/tenants/${req.user.username}`);
      fs.mkdirSync(ws, { recursive: true, mode: 0o750 });
      webRoot = resolveSafePath(root || path.join(ws, cleanDomain), path.join(ws, cleanDomain), [ws]);
    } else {
      webRoot = resolveSafePath(root || `/var/www/${cleanDomain}`, `/var/www/${cleanDomain}`, ['/var/www']);
    }
  } catch (err) {
    return res.status(err.status || 400).json({ error: err.message });
  }

  let portNum = null;
  if (proxyPort !== undefined && proxyPort !== null && proxyPort !== '') {
    portNum = Number(proxyPort);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      return res.status(400).json({ error: 'proxyPort must be an integer between 1 and 65535' });
    }
  }

  const nginxAvail = `/etc/nginx/sites-available/${cleanDomain}.conf`;
  const nginxEnabled = `/etc/nginx/sites-enabled/${cleanDomain}.conf`;
  const tmpAvail = `${nginxAvail}.tmp.${Date.now()}`;

  const hadPrevAvail = fs.existsSync(nginxAvail);
  const prevAvailContent = hadPrevAvail ? fs.readFileSync(nginxAvail, 'utf8') : null;
  const hadPrevEnabled = fs.existsSync(nginxEnabled);

  try {
    fs.mkdirSync(webRoot, { recursive: true });
    const indexFile = path.join(webRoot, 'index.html');
    if (!fs.existsSync(indexFile)) {
      fs.writeFileSync(indexFile, `<h1>${cleanDomain} is live on Horeki c-Panel!</h1><p>Root: ${webRoot}</p>`);
    }

    const phpClean = String(phpVersion || '8.3').trim();
    const usePhp = phpClean.toLowerCase() !== 'none' && /^\d+\.\d+$/.test(phpClean);
    const phpSockVer = usePhp
      ? (fs.existsSync(`/run/php/php${phpClean}-fpm.sock`) ? phpClean : detectInstalledPhpVersion())
      : null;
    const phpSockPath = phpSockVer ? `/run/php/php${phpSockVer}-fpm.sock` : '';
    if (usePhp && !portNum && fs.existsSync('/etc/nginx') && !fs.existsSync(phpSockPath)) {
      return res.status(400).json({
        error: `PHP-FPM socket not found (${phpSockPath}). Install/start PHP-FPM or choose "None" for static hosting.`
      });
    }
    const phpBlock = usePhp
      ? `    location ~ \\.php$ {\n        include fastcgi_params;\n        fastcgi_param SCRIPT_FILENAME $document_root$fastcgi_script_name;\n        fastcgi_pass unix:${phpSockPath};\n    }\n`
      : `    location ~ \\.php$ {\n        return 404;\n    }\n`;

    const vhost = portNum
      ? `server {\n    listen 80;\n    server_name ${cleanDomain} www.${cleanDomain};\n    location / {\n        proxy_pass http://127.0.0.1:${portNum};\n        proxy_set_header Host $host;\n        proxy_set_header X-Real-IP $remote_addr;\n    }\n}\n`
      : `server {\n    listen 80;\n    server_name ${cleanDomain} www.${cleanDomain};\n    root ${webRoot};\n    index ${usePhp ? 'index.php index.html' : 'index.html'};\n    location / {\n        try_files $uri $uri/ ${usePhp ? '/index.php?$query_string' : '/index.html'};\n    }\n${phpBlock}}\n`;

    fs.writeFileSync(tmpAvail, vhost, 'utf8');
    fs.renameSync(tmpAvail, nginxAvail);
    if (!hadPrevEnabled) {
      fs.symlinkSync(nginxAvail, nginxEnabled);
    }

    execFileSync('nginx', ['-t'], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
    execFileSync('systemctl', ['reload', 'nginx'], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });

    const state = loadState();
    const record = {
      id: crypto.randomUUID(),
      domain: cleanDomain,
      root: webRoot,
      phpVersion: String(phpVersion || '8.3').replace(/[^0-9.]/g, '') || '8.3',
      proxyPort: portNum,
      ssl: false,
      status: 'active',
      owner: req.user?.role === 'subuser' ? req.user.username : 'admin',
      createdAt: new Date().toISOString()
    };
    state.domains.push(record);
    if (req.user?.role === 'subuser' && Array.isArray(state.subUsers)) {
      const subRec = state.subUsers.find((u) => u.id === req.user.id || u.username === req.user.username);
      if (subRec) {
        if (!Array.isArray(subRec.scopedDomains)) subRec.scopedDomains = [];
        if (!subRec.scopedDomains.includes(cleanDomain)) subRec.scopedDomains.push(cleanDomain);
      }
    }
    saveState(state);
    res.json({ domain: record });
  } catch (err) {
    // Rollback Nginx config and symlink on failure
    try {
      if (fs.existsSync(tmpAvail)) fs.unlinkSync(tmpAvail);
      if (!hadPrevEnabled && fs.existsSync(nginxEnabled)) {
        fs.unlinkSync(nginxEnabled);
      }
      if (hadPrevAvail && prevAvailContent !== null) {
        fs.writeFileSync(nginxAvail, prevAvailContent, 'utf8');
      } else if (!hadPrevAvail && fs.existsSync(nginxAvail)) {
        fs.unlinkSync(nginxAvail);
      }
    } catch {
      // ignore rollback errors
    }
    const detail = err.stderr?.toString?.() || err.message || 'Nginx configuration failed';
    res.status(400).json({ error: detail });
  }
});

app.delete('/api/domains/:id', requireAuth, (req, res) => {
  const state = loadState();
  const idx = state.domains.findIndex((d) => d.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Domain not found' });

  const removed = state.domains[idx];
  if (req.user?.role === 'subuser') {
    const allowed = new Set(req.user.scopedDomains || []);
    if (removed.owner !== req.user.username && !allowed.has(removed.domain)) {
      return res.status(403).json({ error: 'Access denied: domain belongs to another tenant' });
    }
  }
  if (DOMAIN_REGEX.test(removed.domain)) {
    const avail = `/etc/nginx/sites-available/${removed.domain}.conf`;
    const enabled = `/etc/nginx/sites-enabled/${removed.domain}.conf`;
    const hadAvail = fs.existsSync(avail);
    const prevAvail = hadAvail ? fs.readFileSync(avail, 'utf8') : null;
    const hadEnabled = fs.existsSync(enabled);

    try {
      if (hadEnabled) fs.unlinkSync(enabled);
      if (hadAvail) fs.unlinkSync(avail);
      if (fs.existsSync('/etc/nginx')) {
        execFileSync('nginx', ['-t'], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
        execFileSync('systemctl', ['reload', 'nginx'], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
      }
    } catch (err) {
      try {
        if (hadAvail && prevAvail !== null && !fs.existsSync(avail)) {
          fs.writeFileSync(avail, prevAvail, 'utf8');
        }
        if (hadEnabled && !fs.existsSync(enabled) && fs.existsSync(avail)) {
          fs.symlinkSync(avail, enabled);
        }
      } catch {
        // ignore rollback failure
      }
      const detail = err.stderr?.toString?.() || err.message || 'Nginx reload failed after removing vhost';
      return res.status(500).json({ error: detail });
    }
  }
  state.domains.splice(idx, 1);
  saveState(state);
  res.json({ ok: true, removedVhost: true, keptDocumentRoot: true, root: removed.root });
});

// --- Mail Stack Routes registered via registerMailRoutes ---

// --- Real File Manager API (Strictly confined to /var/www and /opt/horeki/apps) ---
app.get('/api/files/list', requireAuth, (req, res) => {
  try {
    const targetDir = resolveUserSafePath(req.query.path, '/var/www', req.user);
    if (!fs.existsSync(targetDir)) {
      return res.status(404).json({ error: 'Directory not found' });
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

    res.json({ path: targetDir, roots: req.user?.role === 'subuser' ? [req.user.workspaceDir] : APPROVED_FILE_ROOTS, items: entries });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

app.get('/api/files/read', requireAuth, (req, res) => {
  try {
    if (!req.query.path) return res.status(400).json({ error: 'Path required' });
    const filePath = resolveUserSafePath(req.query.path, '', req.user);
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'File not found' });
    }
    const s = fs.statSync(filePath);
    if (s.isDirectory()) return res.status(400).json({ error: 'Cannot read directory' });
    if (s.size > 2 * 1024 * 1024) {
      return res.status(400).json({ error: 'File larger than 2MB — use Download instead' });
    }
    const rawBuf = fs.readFileSync(filePath);
    if (rawBuf.includes(0)) {
      return res.status(400).json({ error: 'Binary file — use Download instead' });
    }
    const content = rawBuf.toString('utf8');
    res.json({ path: filePath, content, size: s.size });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

app.get('/api/files/download', requireAuth, (req, res) => {
  try {
    if (!req.query.path) return res.status(400).json({ error: 'Path required' });
    const filePath = resolveUserSafePath(req.query.path, '', req.user);
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'File not found' });
    }
    const s = fs.statSync(filePath);
    if (s.isDirectory()) return res.status(400).json({ error: 'Cannot download directory directly' });
    res.download(filePath, path.basename(filePath));
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

app.post('/api/files/save', requireAuth, (req, res) => {
  try {
    if (!req.body?.path) return res.status(400).json({ error: 'Path required' });
    const filePath = resolveUserSafePath(req.body.path, '', req.user);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, String(req.body?.content ?? ''), 'utf8');
    res.json({ ok: true });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

app.post('/api/files/upload', requireAuth, (req, res) => {
  try {
    if (!req.body?.path) return res.status(400).json({ error: 'File path required' });
    const filePath = resolveUserSafePath(req.body.path, '', req.user);
    const base64Data = String(req.body?.base64 ?? '');
    if (!base64Data) return res.status(400).json({ error: 'Empty file payload' });
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const buffer = Buffer.from(base64Data, 'base64');
    fs.writeFileSync(filePath, buffer);
    res.json({ ok: true, path: filePath, size: buffer.length });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

app.post('/api/files/mkdir', requireAuth, (req, res) => {
  try {
    if (!req.body?.path) return res.status(400).json({ error: 'Path required' });
    const dirPath = resolveUserSafePath(req.body.path, '', req.user);
    fs.mkdirSync(dirPath, { recursive: true });
    res.json({ ok: true });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

app.post('/api/files/rename', requireAuth, (req, res) => {
  try {
    if (!req.body?.oldPath || !req.body?.newPath) {
      return res.status(400).json({ error: 'Both oldPath and newPath required' });
    }
    const oldPath = resolveUserSafePath(req.body.oldPath, '', req.user);
    const newPath = resolveUserSafePath(req.body.newPath, '', req.user);
    fs.renameSync(oldPath, newPath);
    res.json({ ok: true });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

app.post('/api/files/delete', requireAuth, (req, res) => {
  try {
    if (!req.body?.path) return res.status(400).json({ error: 'Path required' });
    const target = resolveUserSafePath(req.body.path, '', req.user);
    const wsRoot = req.user?.role === 'subuser' ? path.resolve(req.user.workspaceDir || `/var/www/tenants/${req.user.username}`) : null;
    if (APPROVED_FILE_ROOTS.includes(target) || target === '/' || (wsRoot && target === wsRoot)) {
      return res.status(400).json({ error: 'Refusing to delete protected root directory' });
    }
    fs.rmSync(target, { recursive: true, force: true });
    res.json({ ok: true });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// --- Real SFTP User Management (Zero Shell Interpolation) ---
const RESERVED_SYS_USERS = new Set(['root', 'horeki', 'www-data', 'ubuntu', 'admin', 'nobody', 'sshd', 'daemon', 'bin', 'sys']);

function ensureSftpOnlyMatchConfig() {
  try {
    const sshdDropInDir = '/etc/ssh/sshd_config.d';
    if (!fs.existsSync(sshdDropInDir)) return;
    try {
      execFileSync('getent', ['group', 'horeki-sftp'], { stdio: 'ignore' });
    } catch {
      execFileSync('groupadd', ['horeki-sftp'], { stdio: 'ignore' });
    }
    const confPath = path.join(sshdDropInDir, 'horeki-sftp.conf');
    const desired = [
      '# Managed by Horeki c-Panel — SFTP-only access for /usr/sbin/nologin accounts',
      'Match Group horeki-sftp',
      '    ForceCommand internal-sftp',
      '    AllowTcpForwarding no',
      '    X11Forwarding no',
      '    PasswordAuthentication yes',
      ''
    ].join('\n');
    if (!fs.existsSync(confPath) || fs.readFileSync(confPath, 'utf8') !== desired) {
      fs.writeFileSync(confPath, desired, 'utf8');
      try {
        execFileSync('sshd', ['-t'], { stdio: 'ignore' });
        execFileSync('systemctl', ['reload', 'ssh'], { stdio: 'ignore' });
      } catch {
        try { execFileSync('systemctl', ['reload', 'sshd'], { stdio: 'ignore' }); } catch {}
      }
    }
  } catch {
    // Non-fatal on containers without sshd
  }
}

app.get('/api/ftp/users', requireAuth, (req, res) => {
  if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
  const state = loadState();
  let vsftpdActive = false;
  try {
    execFileSync('systemctl', ['is-active', '--quiet', 'vsftpd'], { stdio: 'ignore' });
    vsftpdActive = true;
  } catch {
    vsftpdActive = false;
  }
  res.json({ users: state.ftpUsers || [], vsftpdActive, ips: getServerIps() });
});

app.post('/api/ftp/users', requireAuth, (req, res) => {
  if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
  const { username, password, directory = '/var/www' } = req.body || {};
  const cleanUser = String(username || '').trim().toLowerCase();
  if (!/^[a-z_][a-z0-9_-]{1,30}$/.test(cleanUser) || RESERVED_SYS_USERS.has(cleanUser)) {
    return res.status(400).json({ error: 'Valid non-system username required (lowercase letters, digits, _ or -)' });
  }
  const pwStr = String(password || '');
  if (pwStr.length < 6 || /[\r\n\0]/.test(pwStr)) {
    return res.status(400).json({ error: 'Password must be at least 6 characters and cannot contain newlines' });
  }

  let cleanDir;
  try {
    cleanDir = resolveSafePath(directory, '/var/www');
  } catch (err) {
    return res.status(err.status || 400).json({ error: err.message });
  }

  try {
    fs.mkdirSync(cleanDir, { recursive: true });
    ensureSftpOnlyMatchConfig();

    let exists = false;
    try {
      execFileSync('id', ['-u', cleanUser], { stdio: 'ignore' });
      exists = true;
    } catch {
      exists = false;
    }

    if (!exists) {
      execFileSync('useradd', ['-m', '-d', cleanDir, '-s', '/usr/sbin/nologin', cleanUser], {
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8'
      });
    } else {
      execFileSync('usermod', ['-d', cleanDir, '-s', '/usr/sbin/nologin', cleanUser], {
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8'
      });
    }

    try {
      execFileSync('usermod', ['-aG', 'horeki-sftp', cleanUser], { stdio: 'ignore' });
    } catch {
      // group may not exist in dev environment
    }

    const pwRes = spawnSync('chpasswd', [], {
      input: `${cleanUser}:${pwStr}\n`,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe']
    });
    if (pwRes.error) throw pwRes.error;
    if (pwRes.status !== 0) {
      throw new Error(pwRes.stderr?.trim() || `chpasswd failed with exit code ${pwRes.status}`);
    }

    const state = loadState();
    if (!state.ftpUsers) state.ftpUsers = [];
    const existingIdx = state.ftpUsers.findIndex((u) => u.username === cleanUser);
    const record = {
      username: cleanUser,
      directory: cleanDir,
      protocol: 'SFTP-only (OpenSSH internal-sftp, /usr/sbin/nologin)',
      port: 22,
      createdAt: new Date().toISOString()
    };
    if (existingIdx >= 0) state.ftpUsers[existingIdx] = record;
    else state.ftpUsers.push(record);
    saveState(state);

    res.json({ ok: true, user: record });
  } catch (err) {
    res.status(500).json({ error: err.stderr?.toString?.() || err.message });
  }
});

app.delete('/api/ftp/users/:username', requireAuth, (req, res) => {
  if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
  const cleanUser = String(req.params.username || '').trim().toLowerCase();
  if (!/^[a-z_][a-z0-9_-]{1,30}$/.test(cleanUser) || RESERVED_SYS_USERS.has(cleanUser)) {
    return res.status(400).json({ error: 'Cannot remove system user' });
  }
  try {
    try {
      execFileSync('userdel', [cleanUser], { stdio: 'ignore' });
    } catch {
      // Ignore if already absent on OS
    }
    const state = loadState();
    state.ftpUsers = (state.ftpUsers || []).filter((u) => u.username !== cleanUser);
    saveState(state);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- App & Module Store & Manager Backend (Strict Allowlist + Dynamic Detection + Rollback) ---
const APP_CATALOG = [
  { id: 'nginx', name: 'Nginx Web Server', category: 'Web Server', desc: 'High-performance web server & reverse proxy', icon: 'server' },
  { id: 'php-fpm', name: 'PHP-FPM', category: 'Runtime', desc: 'PHP FastCGI Process Manager', icon: 'code' },
  { id: 'mysql', name: 'MySQL / MariaDB', category: 'Database', desc: 'Relational database server', icon: 'database' },
  { id: 'postgresql', name: 'PostgreSQL', category: 'Database', desc: 'Advanced open source database', icon: 'database' },
  { id: 'redis', name: 'Redis', category: 'Database', desc: 'In-memory data store & cache', icon: 'zap' },
  { id: 'nodejs', name: 'Node.js', category: 'Runtime', desc: 'JavaScript runtime', icon: 'layers' },
  { id: 'python', name: 'Python 3', category: 'Runtime', desc: 'Python programming language', icon: 'file-code' },
  { id: 'docker', name: 'Docker Engine', category: 'DevOps', desc: 'Container platform', icon: 'wrench' },
  { id: 'pm2', name: 'PM2 Process Manager', category: 'DevOps', desc: 'Production process manager for Node.js', icon: 'bot' },
  { id: 'ollama', name: 'Ollama AI', category: 'AI & Automation', desc: 'Run local LLMs', icon: 'bot' },
];

const SERVICES_MAP = {
  nginx: { bin: 'nginx', service: 'nginx', ports: ['80', '443'] },
  'php-fpm': { bin: 'php-fpm', service: 'php8.3-fpm', ports: ['9000'] },
  mysql: { bin: 'mysqld', service: 'mysql', ports: ['3306'] },
  mariadb: { bin: 'mariadbd', service: 'mariadb', ports: ['3306'] },
  postgresql: { bin: 'postgres', service: 'postgresql', ports: ['5432'] },
  redis: { bin: 'redis-server', service: 'redis-server', ports: ['6379'] },
  nodejs: { bin: 'node', service: 'node', ports: [] },
  python: { bin: 'python3', service: 'python3', ports: [] },
  docker: { bin: 'dockerd', service: 'docker', ports: ['2375'] },
  pm2: { bin: 'pm2', service: 'pm2', ports: [] },
  ollama: { bin: 'ollama', service: 'ollama', ports: ['11434'] },
};

function runExecFile(bin, args, timeout = 8000) {
  try {
    return execFileSync(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout }).trim();
  } catch {
    return '';
  }
}

function detectInstalledPhpVersion() {
  try {
    if (fs.existsSync('/etc/php')) {
      const vers = fs.readdirSync('/etc/php')
        .filter((d) => /^\d+\.\d+$/.test(d) && fs.existsSync(`/etc/php/${d}/fpm`))
        .sort((a, b) => Number(b) - Number(a));
      if (vers.length) return vers[0];
    }
  } catch { /* ignore */ }
  for (const v of ['8.4', '8.3', '8.2', '8.1', '8.0', '7.4']) {
    const unit = runExecFile('systemctl', ['list-unit-files', `php${v}-fpm.service`]);
    if (unit.includes(`php${v}-fpm`)) return v;
    if (runExecFile('which', [`php-fpm${v}`])) return v;
  }
  return '8.3';
}

function detectInstalledPostgresVersion() {
  try {
    if (fs.existsSync('/etc/postgresql')) {
      const vers = fs.readdirSync('/etc/postgresql')
        .filter((d) => /^\d+$/.test(d) && fs.existsSync(`/etc/postgresql/${d}/main/postgresql.conf`))
        .sort((a, b) => Number(b) - Number(a));
      if (vers.length) return vers[0];
    }
  } catch { /* ignore */ }
  return null;
}

function resolveServiceUnit(key) {
  if (key === 'php-fpm') {
    const v = detectInstalledPhpVersion();
    return {
      bin: runExecFile('which', [`php-fpm${v}`]) ? `php-fpm${v}` : 'php-fpm',
      service: `php${v}-fpm`,
      ports: SERVICES_MAP['php-fpm'].ports,
      phpVersion: v
    };
  }
  if (key === 'postgresql') {
    const v = detectInstalledPostgresVersion();
    const unit = v ? `postgresql@${v}-main` : 'postgresql';
    const hasInstance = runExecFile('systemctl', ['list-unit-files', `${unit}.service`]).includes(unit);
    return {
      bin: 'postgres',
      service: hasInstance ? unit : 'postgresql',
      ports: SERVICES_MAP.postgresql.ports,
      pgVersion: v
    };
  }
  return SERVICES_MAP[key] || null;
}

function appConfigPath(name) {
  switch (name) {
    case 'nginx':
      return '/etc/nginx/nginx.conf';
    case 'php-fpm': {
      const v = detectInstalledPhpVersion();
      return `/etc/php/${v}/fpm/php.ini`;
    }
    case 'mysql':
    case 'mariadb':
      if (fs.existsSync('/etc/mysql/my.cnf')) return '/etc/mysql/my.cnf';
      if (fs.existsSync('/etc/mysql/mariadb.conf.d/50-server.cnf')) return '/etc/mysql/mariadb.conf.d/50-server.cnf';
      return '/etc/mysql/my.cnf';
    case 'postgresql': {
      const v = detectInstalledPostgresVersion() || '16';
      return `/etc/postgresql/${v}/main/postgresql.conf`;
    }
    case 'redis':
      return '/etc/redis/redis.conf';
    case 'ollama':
      return '/etc/systemd/system/ollama.service';
    case 'docker':
      return '/etc/docker/daemon.json';
    default:
      return null;
  }
}

function getListeningPortsSet() {
  const out = runExecFile('ss', ['-tlnH']);
  const ports = new Set();
  for (const line of out.split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 4) continue;
    const localAddr = parts[3] || '';
    const idx = localAddr.lastIndexOf(':');
    if (idx !== -1) {
      const p = localAddr.slice(idx + 1).trim();
      if (/^\d+$/.test(p)) ports.add(p);
    }
  }
  return ports;
}

function formatUptimeFromTimestamp(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  const diff = Math.floor((Date.now() - d.getTime()) / 1000);
  if (diff < 60) return `${diff}s`;
  const m = Math.floor(diff / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  if (h < 24) return `${h}h ${remM}m`;
  const days = Math.floor(h / 24);
  const remH = h % 24;
  return `${days}d ${remH}h`;
}

function detectService(key, listeningSet) {
  const cfg = resolveServiceUnit(key);
  if (!cfg) return null;

  const which = runExecFile('which', [cfg.bin]);
  let rawVersion = which ? runExecFile(cfg.bin, ['--version']) : '';
  if (!rawVersion && which && key === 'php-fpm') rawVersion = runExecFile('php', ['--version']);
  const firstLine = rawVersion.split('\n')[0] || '';
  const m = firstLine.match(/\d+\.\d+(\.\d+)?/);
  const version = m ? m[0] : (firstLine ? firstLine.split(/\s+/)[0] : '');

  let status = 'inactive';
  let enabled = 'no';
  let pid = '-';
  let uptime = '—';

  const sys = runExecFile('systemctl', ['is-active', cfg.service]);
  status = sys === 'active' ? 'active' : 'inactive';
  const en = runExecFile('systemctl', ['is-enabled', cfg.service]);
  enabled = en === 'enabled' ? 'yes' : 'no';

  const pidOut = runExecFile('systemctl', ['show', '-p', 'MainPID', '--value', cfg.service]);
  if (pidOut && pidOut !== '0') pid = pidOut;

  if (status === 'active') {
    const ts = runExecFile('systemctl', ['show', '-p', 'ActiveEnterTimestamp', '--value', cfg.service]);
    uptime = formatUptimeFromTimestamp(ts);
  }

  if (status === 'inactive' && which) {
    const proc = runExecFile('pgrep', ['-x', path.basename(cfg.bin)]);
    if (proc) {
      status = 'active';
      pid = proc.split('\n')[0];
    }
  }

  const expectedPorts = cfg.ports || [];
  const ports = expectedPorts.filter((p) => listeningSet.has(p));
  const portOk = expectedPorts.length === 0 || ports.length > 0;
  const healthy = status === 'active' && portOk;

  const appDir = key === 'nginx' ? '/var/www' : '/opt/horeki/apps';

  return {
    id: key,
    name: key,
    unit: cfg.service,
    bin: cfg.bin,
    version,
    status,
    enabled,
    pid,
    uptime,
    expectedPorts,
    ports,
    portOk,
    healthy,
    configPath: appConfigPath(key),
    appDir,
  };
}

function getRegisteredCustomApps() {
  const apps = [];
  try {
    if (fs.existsSync(APPS_BASE_DIR)) {
      for (const entry of fs.readdirSync(APPS_BASE_DIR, { withFileTypes: true })) {
        if (entry.isDirectory() && /^[a-z0-9][a-z0-9_-]{0,39}$/.test(entry.name)) {
          apps.push(entry.name);
        }
      }
    }
  } catch { /* ignore */ }
  return apps;
}

function resolveAllowedService(id) {
  const cleanId = String(id || '').trim();
  if (!cleanId) return null;
  if (SERVICES_MAP[cleanId]) {
    const resolved = resolveServiceUnit(cleanId);
    return { id: cleanId, unit: resolved.service, isCustom: false };
  }
  if (/^[a-z0-9][a-z0-9_-]{0,39}$/.test(cleanId)) {
    const appDir = path.join(APPS_BASE_DIR, cleanId);
    if (fs.existsSync(appDir) && fs.statSync(appDir).isDirectory()) {
      return { id: cleanId, unit: `${cleanId}.service`, isCustom: true };
    }
  }
  return null;
}

const DOCKER_APPS_DIR = '/opt/horeki/docker';
const REGISTRY_URL = process.env.HOREKI_REGISTRY_URL ||
  'https://raw.githubusercontent.com/horakikun/C-panel/hotaro-2nd/apps-registry.json';
const LOCAL_REGISTRY_FILE = new URL('../../apps-registry.json', import.meta.url);

let cachedRegistry = null;
let registryFetchedAt = 0;

async function getActiveCatalog(forceRefresh = false) {
  if (!forceRefresh && cachedRegistry && Date.now() - registryFetchedAt < 15 * 60 * 1000) {
    return { list: cachedRegistry, source: 'cache' };
  }
  try {
    const resp = await fetch(REGISTRY_URL, { signal: AbortSignal.timeout(5000) });
    if (resp.ok) {
      const remote = await resp.json();
      if (Array.isArray(remote) && remote.length > 0) {
        cachedRegistry = remote;
        registryFetchedAt = Date.now();
        return { list: remote, source: 'remote' };
      }
    }
  } catch { /* fallback to local registry */ }

  try {
    if (fs.existsSync(LOCAL_REGISTRY_FILE)) {
      const local = JSON.parse(fs.readFileSync(LOCAL_REGISTRY_FILE, 'utf8'));
      if (Array.isArray(local) && local.length > 0) {
        cachedRegistry = local;
        registryFetchedAt = Date.now();
        return { list: local, source: 'local-registry' };
      }
    }
  } catch { /* fallback to builtin */ }

  return { list: APP_CATALOG, source: 'builtin' };
}

function getInstalledDockerApps() {
  const apps = [];
  try {
    if (fs.existsSync(DOCKER_APPS_DIR)) {
      for (const entry of fs.readdirSync(DOCKER_APPS_DIR, { withFileTypes: true })) {
        if (entry.isDirectory() && /^[a-z0-9][a-z0-9_.-]{0,48}$/i.test(entry.name)) {
          const composeFile = path.join(DOCKER_APPS_DIR, entry.name, 'docker-compose.yml');
          if (fs.existsSync(composeFile)) apps.push(entry.name);
        }
      }
    }
  } catch { /* ignore */ }
  return apps;
}

app.get('/api/apps/store/catalog', requireAuth, async (req, res) => {
  const listeningSet = getListeningPortsSet();
  const { list, source } = await getActiveCatalog(req.query.refresh === '1');
  const items = list.map((item) => {
    if (item.type === 'docker') {
      const installed = fs.existsSync(path.join(DOCKER_APPS_DIR, item.id, 'docker-compose.yml'));
      return { ...item, installed, version: installed ? 'docker' : '' };
    }
    const svc = detectService(item.id, listeningSet);
    const binFound = item.bin ? Boolean(runExecFile('which', [item.bin])) : false;
    const installed = Boolean((svc && (svc.version || svc.status === 'active')) || binFound);
    return { ...item, installed, version: svc?.version || (binFound ? 'installed' : '') };
  });
  res.json({ items, source });
});

app.delete('/api/apps/:id', requireAuth, async (req, res) => {
  const id = String(req.params.id || '').trim();
  if (!/^[a-z0-9][a-z0-9_.-]{0,48}$/i.test(id)) {
    return res.status(400).json({ error: 'Invalid module id' });
  }
  try {
    // 1. Custom GitHub App
    const customDir = path.join(APPS_BASE_DIR, id);
    if (fs.existsSync(customDir) && fs.statSync(customDir).isDirectory()) {
      runExecFile('systemctl', ['stop', `${id}.service`], 10000);
      runExecFile('systemctl', ['disable', `${id}.service`], 10000);
      try { fs.unlinkSync(`/etc/systemd/system/${id}.service`); } catch { /* ignore */ }
      runExecFile('systemctl', ['daemon-reload'], 8000);
      fs.rmSync(customDir, { recursive: true, force: true });
      return res.json({ ok: true, id, message: `Custom app ${id} deleted.` });
    }

    // 2. Docker Compose App
    const dockerDir = path.join(DOCKER_APPS_DIR, id);
    if (fs.existsSync(dockerDir)) {
      runExecFile('docker', ['compose', '-f', path.join(dockerDir, 'docker-compose.yml'), 'down', '-v'], 30000);
      fs.rmSync(dockerDir, { recursive: true, force: true });
      return res.json({ ok: true, id, message: `Docker app ${id} removed.` });
    }

    // 3. Registry / APT / npm Module
    const { list } = await getActiveCatalog(false);
    const entry = list.find((x) => x.id === id);
    if (entry?.type === 'npm') {
      execFileSync('npm', ['uninstall', '-g', entry.pkg || id], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 });
      return res.json({ ok: true, id, message: `npm package ${id} uninstalled.` });
    }
    const svc = resolveServiceUnit(id);
    const unitName = svc?.service || entry?.service || '';
    if (unitName) {
      runExecFile('systemctl', ['stop', unitName], 10000);
      runExecFile('systemctl', ['disable', unitName], 10000);
    }
    const pkgName = entry?.pkg || (id === 'php-fpm' ? `php${detectInstalledPhpVersion()}-fpm` : id);
    execFileSync('apt-get', ['remove', '-y', pkgName], {
      env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 120000
    });
    runExecFile('apt-get', ['autoremove', '-y'], 60000);
    return res.json({ ok: true, id, message: `Module ${id} uninstalled.` });
  } catch (err) {
    return res.status(500).json({ error: err.stderr?.toString?.().trim() || err.message || 'Uninstall failed' });
  }
});

app.get('/api/apps/services', requireAuth, (_req, res) => {
  const listeningSet = getListeningPortsSet();
  const results = Object.keys(SERVICES_MAP).map((k) => detectService(k, listeningSet)).filter(Boolean);

  for (const dirName of getRegisteredCustomApps()) {
    const svc = `${dirName}.service`;
    const status = runExecFile('systemctl', ['is-active', svc]) === 'active' ? 'active' : 'inactive';
    const enabled = runExecFile('systemctl', ['is-enabled', svc]) === 'enabled' ? 'yes' : 'no';
    const pid = runExecFile('systemctl', ['show', '-p', 'MainPID', '--value', svc]) || '-';
    const ts = status === 'active' ? runExecFile('systemctl', ['show', '-p', 'ActiveEnterTimestamp', '--value', svc]) : '';
    results.push({
      id: dirName,
      name: dirName,
      unit: svc,
      version: 'custom',
      status,
      enabled,
      pid: pid === '0' ? '-' : pid,
      uptime: formatUptimeFromTimestamp(ts),
      expectedPorts: [],
      ports: [],
      portOk: true,
      healthy: status === 'active',
      configPath: `/etc/systemd/system/${dirName}.service`,
      appDir: path.join(APPS_BASE_DIR, dirName),
    });
  }
  for (const dName of getInstalledDockerApps()) {
    const composePath = path.join(DOCKER_APPS_DIR, dName, 'docker-compose.yml');
    const psOut = runExecFile('docker', ['compose', '-f', composePath, 'ps', '--status', 'running', '-q'], 6000);
    const active = Boolean(psOut);
    results.push({
      id: dName,
      name: dName,
      unit: `docker:${dName}`,
      version: 'docker',
      status: active ? 'active' : 'inactive',
      enabled: 'yes',
      pid: '-',
      uptime: '-',
      expectedPorts: [],
      ports: [],
      portOk: true,
      healthy: active,
      configPath: composePath,
      appDir: path.join(DOCKER_APPS_DIR, dName),
    });
  }
  res.json({ services: results });
});

const ALLOWED_ACTIONS = new Set(['start', 'stop', 'restart', 'reload', 'enable', 'disable']);

app.post('/api/apps/:id/action', requireAuth, (req, res) => {
  const allowed = resolveAllowedService(req.params.id);
  if (!allowed) {
    return res.status(403).json({ error: 'Service not in allowlist' });
  }
  const action = String(req.body?.action || '').trim().toLowerCase();
  if (!ALLOWED_ACTIONS.has(action)) {
    return res.status(400).json({ error: `Invalid action. Allowed: ${Array.from(ALLOWED_ACTIONS).join(', ')}` });
  }
  try {
    execFileSync('systemctl', [action, allowed.unit], {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: 15000
    });
    res.json({ ok: true, id: allowed.id, unit: allowed.unit, action });
  } catch (err) {
    const msg = err.stderr?.toString?.().trim() || err.message || `systemctl ${action} ${allowed.unit} failed`;
    res.status(500).json({ error: msg });
  }
});

app.get('/api/apps/:id/config', requireAuth, (req, res) => {
  const allowed = resolveAllowedService(req.params.id);
  if (!allowed) return res.status(403).json({ error: 'Service not in allowlist' });
  const cfgPath = allowed.isCustom ? `/etc/systemd/system/${allowed.id}.service` : appConfigPath(allowed.id);
  if (!cfgPath) return res.status(400).json({ error: 'No editable config path for this service' });
  if (!fs.existsSync(cfgPath)) return res.json({ path: cfgPath, content: '' });
  try {
    res.json({ path: cfgPath, content: fs.readFileSync(cfgPath, 'utf8') });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/apps/:id/config', requireAuth, (req, res) => {
  const allowed = resolveAllowedService(req.params.id);
  if (!allowed) return res.status(403).json({ error: 'Service not in allowlist' });
  const content = req.body?.content;
  if (typeof content !== 'string') return res.status(400).json({ error: 'content string required' });

  const cfgPath = allowed.isCustom ? `/etc/systemd/system/${allowed.id}.service` : appConfigPath(allowed.id);
  if (!cfgPath) return res.status(400).json({ error: 'Unsupported config target' });

  if (allowed.id === 'docker') {
    try {
      JSON.parse(content);
    } catch (e) {
      return res.status(400).json({ error: `Invalid JSON for daemon.json: ${e.message}` });
    }
  }

  const hadPrev = fs.existsSync(cfgPath);
  const prevContent = hadPrev ? fs.readFileSync(cfgPath, 'utf8') : null;
  const backupPath = `${cfgPath}.bak`;
  const tmpPath = `${cfgPath}.tmp.${Date.now()}`;

  try {
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
    if (hadPrev && prevContent !== null) {
      fs.writeFileSync(backupPath, prevContent, 'utf8');
    }
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, cfgPath);

    if (allowed.id === 'nginx') {
      execFileSync('nginx', ['-t'], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
    }
    if (allowed.id === 'ollama' || allowed.isCustom) {
      execFileSync('systemctl', ['daemon-reload'], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
    }
    execFileSync('systemctl', ['reload-or-restart', allowed.unit], {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: 15000
    });

    res.json({ ok: true, path: cfgPath });
  } catch (err) {
    // Restore previous config on validation or reload failure
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      if (hadPrev && prevContent !== null) {
        fs.writeFileSync(cfgPath, prevContent, 'utf8');
      } else if (!hadPrev && fs.existsSync(cfgPath)) {
        fs.unlinkSync(cfgPath);
      }
    } catch {
      // ignore rollback errors
    }
    const detail = err.stderr?.toString?.().trim() || err.message || 'Config validation failed';
    res.status(400).json({ error: detail });
  }
});

app.get('/api/apps/:id/logs', requireAuth, (req, res) => {
  const allowed = resolveAllowedService(req.params.id);
  if (!allowed) return res.status(403).json({ error: 'Service not in allowlist' });
  const lines = Math.max(1, Math.min(1000, Number(req.query.lines || 200) || 200));
  try {
    const out = execFileSync('journalctl', ['-u', allowed.unit, '-n', String(lines), '--no-pager'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: 8000
    });
    res.json({ logs: out });
  } catch (err) {
    res.json({ logs: err.stdout?.toString?.() || '' });
  }
});

// Safe package install stream (stream ticket auth, dynamic registry for APT / npm / Docker)
app.get('/api/apps/install/stream', async (req, res) => {
  if (!requireStreamAuth(req, res)) return;
  const id = String(req.query.id || '').trim();
  const { list } = await getActiveCatalog(false);
  const regEntry = list.find((x) => x.id === id);

  const fallbackSpec = {
    nginx: { type: 'apt', pkg: 'nginx' },
    'php-fpm': { type: 'apt', pkg: `php${detectInstalledPhpVersion()}-fpm` },
    mysql: { type: 'apt', pkg: 'mysql-server' },
    postgresql: { type: 'apt', pkg: 'postgresql' },
    redis: { type: 'apt', pkg: 'redis-server' },
    nodejs: { type: 'apt', pkg: 'nodejs' },
    python: { type: 'apt', pkg: 'python3' },
    docker: { type: 'apt', pkg: 'docker.io' },
    pm2: { type: 'npm', pkg: 'pm2' },
    ollama: { type: 'unsupported', pkg: 'ollama' },
  }[id];

  const pkgSpec = regEntry
    ? {
        type: regEntry.type || 'apt',
        pkg: id === 'php-fpm' ? `php${detectInstalledPhpVersion()}-fpm` : (regEntry.pkg || id),
        service: regEntry.service || '',
        image: regEntry.image || '',
        ports: Array.isArray(regEntry.ports) ? regEntry.ports : [],
        command: regEntry.command || '',
      }
    : fallbackSpec;

  if (!pkgSpec) return res.status(400).json({ error: `Unknown package ${id}` });

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const send = (msg) => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify({ message: msg })}\n\n`);
  };

  if (pkgSpec.type === 'unsupported') {
    send('Ollama requires official installer review; install manually via server terminal.');
    res.write('event: done\ndata: {}\n\n');
    return res.end();
  }

  let closed = false;
  req.on('close', () => { closed = true; });

  const runCmd = (bin, args) => new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    child.stdout.on('data', (d) => send(d.toString('utf8').trimEnd()));
    child.stderr.on('data', (d) => send(d.toString('utf8').trimEnd()));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${bin} ${args.join(' ')} exited with code ${code}`));
    });
  });

  (async () => {
    try {
      send(`Preparing installation for ${id}`);
      if (pkgSpec.type === 'docker') {
        if (!runExecFile('which', ['docker'])) {
          throw new Error('Docker is not installed. Please install "Docker Engine" from the Store first.');
        }
        const appDir = path.join(DOCKER_APPS_DIR, id);
        fs.mkdirSync(appDir, { recursive: true });
        const portsBlock = pkgSpec.ports.length
          ? `    ports:\n${pkgSpec.ports.map((p) => `      - "${p}"`).join('\n')}\n`
          : '';
        const cmdBlock = pkgSpec.command ? `    command: ${pkgSpec.command}\n` : '';
        const composeYml = `services:\n  ${id}:\n    image: ${pkgSpec.image}\n    container_name: horeki-${id}\n    restart: unless-stopped\n${portsBlock}${cmdBlock}`;
        const composePath = path.join(appDir, 'docker-compose.yml');
        fs.writeFileSync(composePath, composeYml, 'utf8');
        send(`Generated ${composePath}`);
        send(`Running: docker compose up -d (${pkgSpec.image})`);
        await runCmd('docker', ['compose', '-f', composePath, 'up', '-d']);
      } else if (pkgSpec.type === 'npm') {
        send(`Running: npm install -g ${pkgSpec.pkg}`);
        await runCmd('npm', ['install', '-g', pkgSpec.pkg]);
      } else {
        send('Running: apt-get update -y');
        await runCmd('apt-get', ['update', '-y']);
        send(`Running: apt-get install -y ${pkgSpec.pkg}`);
        await runCmd('apt-get', ['install', '-y', pkgSpec.pkg]);
      }
      const resolved = resolveServiceUnit(id);
      const svcName = resolved?.service || pkgSpec.service;
      if (pkgSpec.type === 'apt' && svcName && !['nodejs', 'python', 'pm2', 'golang', 'certbot', 'rclone', 'htop'].includes(id)) {
        send(`Enabling service ${svcName}`);
        await runCmd('systemctl', ['enable', svcName]);
        await runCmd('systemctl', ['restart', svcName]);
      }
      send('Installation complete');
      if (!closed && !res.writableEnded) {
        res.write('event: done\ndata: {}\n\n');
        res.end();
      }
    } catch (err) {
      send(`Error: ${err.message}`);
      if (!closed && !res.writableEnded) {
        res.write('event: done\ndata: {}\n\n');
        res.end();
      }
    }
  })();
});

// --- Safe GitHub Deploy (POST /api/apps/github/deploy -> jobId -> SSE /api/apps/jobs/:jobId/stream) ---
const deployJobs = new Map(); // jobId -> { id, logs: string[], done: boolean, error: string|null, createdAt, listeners: Set<res> }

function pruneDeployJobs() {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [id, job] of deployJobs.entries()) {
    if (job.done && job.createdAt < cutoff) deployJobs.delete(id);
  }
}

function pushJobLog(job, message) {
  const line = String(message || '').trimEnd();
  if (!line) return;
  job.logs.push(line);
  if (job.logs.length > 2000) job.logs.shift();
  for (const res of job.listeners) {
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify({ message: line })}\n\n`);
    }
  }
}

function finishJob(job, errorMsg = null) {
  job.done = true;
  job.error = errorMsg;
  for (const res of job.listeners) {
    if (!res.writableEnded) {
      if (errorMsg) res.write(`data: ${JSON.stringify({ message: `Error: ${errorMsg}` })}\n\n`);
      res.write(`event: done\ndata: ${JSON.stringify({ ok: !errorMsg, error: errorMsg })}\n\n`);
      res.end();
    }
  }
  job.listeners.clear();
}

function runSpawnStep(job, bin, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      cwd: opts.cwd,
      env: opts.env || process.env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    child.stdout.on('data', (d) => pushJobLog(job, d.toString('utf8')));
    child.stderr.on('data', (d) => pushJobLog(job, d.toString('utf8')));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${bin} exited with code ${code}`));
    });
  });
}

app.post('/api/apps/github/deploy', requireAuth, (req, res) => {
  pruneDeployJobs();
  const { repo, name, branch = 'main', port = 3000, githubToken, env } = req.body || {};

  const cleanRepo = String(repo || '').trim();
  const cleanName = String(name || 'app').trim().toLowerCase();
  const cleanBranch = String(branch || 'main').trim();
  const portNum = Number(port || 3000);

  if (!/^https:\/\/[a-zA-Z0-9._:/-]+(?:\.git)?$/.test(cleanRepo)) {
    return res.status(400).json({ error: 'Valid https:// repository URL required' });
  }
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(cleanName)) {
    return res.status(400).json({ error: 'App name must be lowercase alphanumeric and hyphens (max 40 chars)' });
  }
  if (!/^[a-zA-Z0-9._/-]{1,80}$/.test(cleanBranch) || cleanBranch.startsWith('-')) {
    return res.status(400).json({ error: 'Invalid branch name' });
  }
  if (!Number.isInteger(portNum) || portNum < 80 || portNum > 65535) {
    return res.status(400).json({ error: 'Port must be an integer between 80 and 65535' });
  }

  const jobId = crypto.randomBytes(16).toString('hex');
  const job = {
    id: jobId,
    logs: [],
    done: false,
    error: null,
    createdAt: Date.now(),
    listeners: new Set()
  };
  deployJobs.set(jobId, job);

  res.status(202).json({ jobId });

  // Run deployment asynchronously using argument arrays (zero shell interpolation, zero secrets in URLs/logs)
  (async () => {
    const appDir = path.join(APPS_BASE_DIR, cleanName);
    try {
      pushJobLog(job, `Deploying ${cleanName} from ${cleanRepo} (branch ${cleanBranch})`);
      fs.mkdirSync(APPS_BASE_DIR, { recursive: true });
      fs.rmSync(appDir, { recursive: true, force: true });

      const cloneArgs = ['clone', '--depth', '1', '--branch', cleanBranch];
      const cloneEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
      if (githubToken && typeof githubToken === 'string' && githubToken.trim()) {
        const basicAuth = Buffer.from(`x-access-token:${githubToken.trim()}`).toString('base64');
        cloneArgs.push('-c', `http.extraHeader=Authorization: Basic ${basicAuth}`);
      }
      cloneArgs.push(cleanRepo, appDir);

      await runSpawnStep(job, 'git', cloneArgs, { env: cloneEnv });

      if (env && typeof env === 'string' && env.trim()) {
        const envPath = path.join(appDir, '.env');
        fs.writeFileSync(envPath, env, { mode: 0o600 });
        pushJobLog(job, 'Wrote .env configuration (0600)');
      }

      if (fs.existsSync(path.join(appDir, 'package.json'))) {
        pushJobLog(job, 'Installing Node.js dependencies (npm install)');
        await runSpawnStep(job, 'npm', ['install', '--no-audit', '--no-fund'], { cwd: appDir });

        const pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
        if (pkg?.scripts?.build) {
          pushJobLog(job, 'Building project (npm run build)');
          await runSpawnStep(job, 'npm', ['run', 'build'], { cwd: appDir });
        }
      }

      pushJobLog(job, `Writing systemd unit /etc/systemd/system/${cleanName}.service`);
      const npmBin = runExecFile('which', ['npm']) || '/usr/bin/npm';
      const unit = [
        '[Unit]',
        `Description=Horeki App ${cleanName}`,
        'After=network.target',
        '',
        '[Service]',
        `WorkingDirectory=${appDir}`,
        `ExecStart=${npmBin} start`,
        'Restart=always',
        `Environment=PORT=${portNum}`,
        '',
        '[Install]',
        'WantedBy=multi-user.target',
        ''
      ].join('\n');
      fs.writeFileSync(`/etc/systemd/system/${cleanName}.service`, unit, 'utf8');

      await runSpawnStep(job, 'systemctl', ['daemon-reload']);
      await runSpawnStep(job, 'systemctl', ['enable', `${cleanName}.service`]);
      await runSpawnStep(job, 'systemctl', ['restart', `${cleanName}.service`]);

      pushJobLog(job, `Deployment complete — ${cleanName} started on port ${portNum}`);
      finishJob(job, null);
    } catch (err) {
      finishJob(job, err.message);
    }
  })();
});

app.get('/api/apps/jobs/:jobId/stream', (req, res) => {
  if (!requireStreamAuth(req, res)) return;
  const job = deployJobs.get(String(req.params.jobId || '').trim());
  if (!job) return res.status(404).json({ error: 'Job not found or expired' });

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  for (const line of job.logs) {
    res.write(`data: ${JSON.stringify({ message: line })}\n\n`);
  }

  if (job.done) {
    res.write(`event: done\ndata: ${JSON.stringify({ ok: !job.error, error: job.error })}\n\n`);
    return res.end();
  }

  job.listeners.add(res);
  req.on('close', () => {
    job.listeners.delete(res);
  });
});

// --- Cloudflare Integration API (prevents 404 + real CF API & cloudflared check) ---
async function cfApi(token, apiPath, options = {}) {
  const result = await cfFetch(apiPath, {
    token,
    method: options.method || 'GET',
    body: options.body,
  });
  if (!result.ok) {
    const e = new Error(result.message);
    e.status = result.status;
    e.code = result.code;
    throw e;
  }
  return result.payload || { success: true, result: result.result };
}

function getCloudflaredInfo() {
  const bin = runExecFile('which', ['cloudflared']);
  const version = bin ? runExecFile('cloudflared', ['--version']).split('\n')[0] : null;
  const serviceActive = runExecFile('systemctl', ['is-active', 'cloudflared']) === 'active';
  let canWrite = false;
  try {
    fs.accessSync('/etc/cloudflared', fs.constants.W_OK);
    canWrite = true;
  } catch {
    canWrite = false;
  }
  return { cloudflared: Boolean(bin), version, serviceActive, canWrite };
}

app.get('/api/cloudflare', requireAuth, async (req, res) => {
  const state = loadState();
  const cfToken = state.cloudflare?.token || '';
  const accountId = state.cloudflare?.accountId || '';
  const tunnelId = state.cloudflare?.tunnelId || '';
  const tunnelConfigured = Boolean(cfToken && accountId && tunnelId);

  if (req.user?.role === 'subuser') {
    return res.json({
      connected: Boolean(cfToken),
      tunnelConfigured,
      scopedDomains: req.user.scopedDomains || [],
      zones: [],
      tunnels: [],
      tunnelsConfigured: [],
      tools: {}
    });
  }

  const tools = getCloudflaredInfo();
  if (!cfToken) {
    return res.json({
      connected: false,
      tokenMask: null,
      accountId,
      tunnelId,
      tunnelConfigured: false,
      verified: false,
      zones: [],
      tunnels: [],
      tunnelsConfigured: state.cloudflare?.tunnels || [],
      tools
    });
  }

  const tokenMask = `${cfToken.slice(0, 4)}…${cfToken.slice(-4)}`;
  try {
    await cfApi(cfToken, '/user/tokens/verify');
    const zonesRes = await cfApi(cfToken, '/zones?per_page=50');
    const zones = (zonesRes.result || []).map((z) => ({ id: z.id, name: z.name, status: z.status }));

    // Auto-discover Account ID + Tunnel ID when missing. Discovery errors are
    // returned to the panel (discoveryErrors) instead of being swallowed, so
    // blank Shared Tunnel fields always come with an actionable reason
    // (usually a missing Account/Tunnel permission on the token).
    const discovered = await discoverCloudflareIds(cfToken, { accountId, tunnelId });
    const resolvedAccountId = discovered.accountId;
    const resolvedTunnelId = discovered.tunnelId;
    if (resolvedAccountId !== accountId || resolvedTunnelId !== tunnelId) {
      state.cloudflare = { ...(state.cloudflare || {}), accountId: resolvedAccountId, tunnelId: resolvedTunnelId };
      saveState(state);
    }

    const mergedTunnels = discovered.tunnels.length ? discovered.tunnels : (state.cloudflare?.tunnels || []);
    return res.json({
      connected: true,
      tokenMask,
      accountId: resolvedAccountId,
      tunnelId: resolvedTunnelId,
      tunnelConfigured: Boolean(cfToken && resolvedAccountId && resolvedTunnelId),
      discoveryErrors: discovered.errors,
      verified: true,
      zones,
      tunnels: mergedTunnels,
      tunnelsConfigured: mergedTunnels,
      tools
    });
  } catch (err) {
    return res.json({
      connected: true,
      tokenMask,
      accountId,
      tunnelId,
      tunnelConfigured,
      verified: false,
      verifyError: err.message,
      zones: [],
      tunnels: state.cloudflare?.tunnels || [],
      tunnelsConfigured: state.cloudflare?.tunnels || [],
      tools
    });
  }
});

app.post('/api/cloudflare/token', requireAuth, async (req, res) => {
  if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
  const token = sanitizeToken(req.body?.apiToken ?? req.body?.token ?? '');
  const accountId = String(req.body?.accountId ?? '').trim().replace(/[^a-zA-Z0-9-]/g, '');
  const tunnelId = String(req.body?.tunnelId ?? '').trim().replace(/[^a-zA-Z0-9-]/g, '');
  const check = validateToken(token);
  if (!check.ok) {
    return res.status(400).json({ ok: false, code: check.code, error: check.message, message: check.message });
  }
  if (token.length < 12) {
    return res.status(400).json({ ok: false, code: 'TOKEN_TOO_SHORT', error: 'Valid Cloudflare API token required', message: 'Valid Cloudflare API token required' });
  }
  try {
    await cfApi(token, '/user/tokens/verify');
    const zonesRes = await cfApi(token, '/zones?per_page=50').catch(() => ({ result: [] }));
    const discovered = await discoverCloudflareIds(token, { accountId, tunnelId });
    const resolvedAccountId = discovered.accountId;
    const resolvedTunnelId = discovered.tunnelId;

    // Permission probes: a token can verify yet lack DNS:Edit / Tunnel edit,
    // which used to surface only later as silently-failing DNS writes.
    // Probe read access now and warn upfront (frontend toast shows `warning`).
    const warnings = [...discovered.errors];
    const firstZone = (zonesRes.result || [])[0];
    if (firstZone) {
      const dnsProbe = await cfFetch(`/zones/${encodeURIComponent(firstZone.id)}/dns_records?per_page=1`, { token });
      if (!dnsProbe.ok) {
        warnings.push(`DNS access probe failed (${dnsProbe.message}) — token needs DNS:Edit permission for zone ${firstZone.name}; DNS records will be read-only until then`);
      }
    } else if (warnings.length === 0) {
      warnings.push('Token verified but no zones are accessible — token needs Zone:Read permission');
    }

    const state = loadState();
    state.cloudflare = {
      ...(state.cloudflare || {}),
      token,
      ...(resolvedAccountId ? { accountId: resolvedAccountId } : {}),
      ...(resolvedTunnelId ? { tunnelId: resolvedTunnelId } : {}),
    };
    saveState(state);
    res.json({
      ok: true,
      tokenMask: `${token.slice(0, 4)}…${token.slice(-4)}`,
      accountId: state.cloudflare.accountId || '',
      tunnelId: state.cloudflare.tunnelId || '',
      tunnels: discovered.tunnels,
      discoveryErrors: discovered.errors,
      warning: warnings.length ? warnings.join(' · ') : undefined,
      warnings,
      zoneCount: (zonesRes.result || []).length
    });
  } catch (err) {
    res.status(err.status || 400).json({ ok: false, code: err.code || err.status || 400, error: err.message, message: err.message });
  }
});

app.put('/api/cloudflare/tunnel-config', requireAuth, async (req, res) => {
  if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
  const accountId = String(req.body?.accountId ?? '').trim().replace(/[^a-zA-Z0-9-]/g, '');
  const tunnelId = String(req.body?.tunnelId ?? '').trim().replace(/[^a-zA-Z0-9-]/g, '');
  const state = loadState();
  // Blank fields must never wipe IDs that were auto-discovered/saved earlier
  // (the panel used to save empty strings over good ones). Blank = keep the
  // stored value, then try auto-discovery with the stored token.
  let resolvedAccountId = accountId || String(state.cloudflare?.accountId || '');
  let resolvedTunnelId = tunnelId || String(state.cloudflare?.tunnelId || '');
  let discoveryErrors = [];
  const cfToken = String(state.cloudflare?.token || '').trim();
  if (cfToken && (!resolvedAccountId || !resolvedTunnelId)) {
    const discovered = await discoverCloudflareIds(cfToken, { accountId: resolvedAccountId, tunnelId: resolvedTunnelId });
    resolvedAccountId = discovered.accountId;
    resolvedTunnelId = discovered.tunnelId;
    discoveryErrors = discovered.errors;
  }
  state.cloudflare = { ...(state.cloudflare || {}), accountId: resolvedAccountId, tunnelId: resolvedTunnelId };
  saveState(state);
  res.json({
    ok: true,
    accountId: resolvedAccountId,
    tunnelId: resolvedTunnelId,
    tunnelConfigured: Boolean(cfToken && resolvedAccountId && resolvedTunnelId),
    discoveryErrors,
  });
});

app.post('/api/cloudflare/verify', requireAuth, async (req, res) => {
  if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
  const state = loadState();
  const rawToken = req.body?.apiToken ?? req.body?.token ?? state.cloudflare?.token ?? '';
  const token = sanitizeToken(rawToken);
  if (!token) return res.status(400).json({ ok: false, code: 'TOKEN_MISSING', error: 'No Cloudflare token stored', message: 'No Cloudflare token stored' });
  const check = validateToken(token);
  if (!check.ok) {
    return res.status(400).json({ ok: false, code: check.code, error: check.message, message: check.message });
  }
  try {
    await cfApi(token, '/user/tokens/verify');
    const zonesRes = await cfApi(token, '/zones?per_page=50');
    res.json({ ok: true, zones: (zonesRes.result || []).map((z) => ({ id: z.id, name: z.name, status: z.status })) });
  } catch (err) {
    res.status(err.status || 400).json({ ok: false, code: err.code || err.status || 400, error: err.message, message: err.message });
  }
});

app.delete('/api/cloudflare/token', requireAuth, (req, res) => {
  if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
  const state = loadState();
  state.cloudflare = { ...(state.cloudflare || {}), token: '' };
  saveState(state);
  res.json({ ok: true });
});

app.get('/api/cloudflare/zones/:zoneId/records', requireAuth, async (req, res) => {
  if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Use /api/cf/dns?domain= for scoped DNS access' });
  const state = loadState();
  const token = state.cloudflare?.token || '';
  if (!token) return res.status(400).json({ error: 'Cloudflare not connected' });
  const zoneId = String(req.params.zoneId || '').replace(/[^a-zA-Z0-9]/g, '');
  try {
    const body = await cfApi(token, `/zones/${zoneId}/dns_records?per_page=100`);
    res.json({ records: body.result || [] });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

app.post('/api/cloudflare/zones/:zoneId/records/:recordId/proxy', requireAuth, async (req, res) => {
  if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Use PATCH /api/cf/dns/:recordId for scoped DNS access' });
  const state = loadState();
  const token = state.cloudflare?.token || '';
  if (!token) return res.status(400).json({ error: 'Cloudflare not connected' });
  const zoneId = String(req.params.zoneId || '').replace(/[^a-zA-Z0-9]/g, '');
  const recordId = String(req.params.recordId || '').replace(/[^a-zA-Z0-9]/g, '');
  try {
    const body = await cfApi(token, `/zones/${zoneId}/dns_records/${recordId}`, {
      method: 'PATCH',
      body: JSON.stringify({ proxied: Boolean(req.body?.proxied) })
    });
    res.json({ ok: true, record: body.result });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

app.post('/api/cloudflare/tunnels', requireAuth, async (req, res) => {
  if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Use /api/cf/tunnel/routes for scoped tunnel routes' });
  const state = loadState();
  const token = String(state.cloudflare?.token || '').trim();
  if (!token) return res.status(400).json({ error: 'Cloudflare API token not connected' });

  const hostname = String(req.body?.hostname || '').trim().toLowerCase().replace(/\.+$/, '');
  const service = String(req.body?.service || 'http://127.0.0.1:8091').trim();
  const name = String(req.body?.name || `horeki-${Date.now()}`).trim().slice(0, 48);

  if (!hostname || !hostname.includes('.')) return res.status(400).json({ error: 'Valid public hostname required' });
  if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/.test(service)) {
    return res.status(400).json({ error: 'Local service must be http://127.0.0.1:<port> or http://localhost:<port>' });
  }

  try {
    let accountId = state.cloudflare?.accountId || '';
    if (!accountId) {
      const accRes = await cfApi(token, '/accounts?per_page=10');
      accountId = accRes.result?.[0]?.id || '';
      if (!accountId) return res.status(400).json({ error: 'Could not auto-detect Cloudflare Account ID — enter it manually in Tunnel Configuration' });
    }

    let tunnelId = state.cloudflare?.tunnelId || '';
    let tunnelCreated = false;
    if (!tunnelId || req.body?.createNew) {
      const created = await cfApi(token, `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel`, {
        method: 'POST',
        body: JSON.stringify({ name, config_src: 'cloudflare' }),
      });
      tunnelId = created.result?.id || '';
      tunnelCreated = true;
    }

    const cfgRes = await cfApi(token, `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(tunnelId)}/configurations`).catch(() => ({ result: { config: {} } }));
    const existingCfg = cfgRes.result?.config || {};
    const existingIngress = Array.isArray(existingCfg.ingress) ? existingCfg.ingress : [];
    const catchAll = existingIngress.find((r) => !r?.hostname) || { service: 'http_status:404' };
    const others = existingIngress.filter((r) => r?.hostname && r.hostname.toLowerCase() !== hostname);
    const mergedIngress = [{ hostname, service }, ...others, catchAll];

    await cfApi(token, `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(tunnelId)}/configurations`, {
      method: 'PUT',
      body: JSON.stringify({ config: { ...existingCfg, ingress: mergedIngress } }),
    });

    // Upsert CNAME in matching Cloudflare zone
    const zonesRes = await cfApi(token, '/zones?per_page=50').catch(() => ({ result: [] }));
    const zone = (zonesRes.result || [])
      .filter((z) => hostname === z.name || hostname.endsWith(`.${z.name}`))
      .sort((a, b) => b.name.length - a.name.length)[0];
    let dnsMsg = '';
    if (zone) {
      const targetCname = `${tunnelId}.cfargotunnel.com`;
      const listRes = await cfApi(token, `/zones/${zone.id}/dns_records?name=${encodeURIComponent(hostname)}`).catch(() => ({ result: [] }));
      const existingRec = listRes.result?.[0];
      if (existingRec?.id) {
        await cfApi(token, `/zones/${zone.id}/dns_records/${existingRec.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ type: 'CNAME', name: hostname, content: targetCname, proxied: true, ttl: 1 }),
        });
      } else {
        await cfApi(token, `/zones/${zone.id}/dns_records`, {
          method: 'POST',
          body: JSON.stringify({ type: 'CNAME', name: hostname, content: targetCname, proxied: true, ttl: 1 }),
        });
      }
      dnsMsg = `CNAME ${hostname} -> ${targetCname} synced`;
    }

    state.cloudflare = { ...(state.cloudflare || {}), accountId, tunnelId };
    saveState(state);

    res.status(201).json({
      ok: true,
      tunnelId,
      accountId,
      note: tunnelCreated ? `Created Cloudflare Tunnel ${name} (${tunnelId}) and routed ${hostname}` : `Routed ${hostname} -> ${service} on tunnel ${tunnelId}`,
      steps: [
        `Ingress updated on tunnel ${tunnelId}`,
        ...(dnsMsg ? [dnsMsg] : ['Create CNAME manually if zone is external']),
      ],
    });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

app.delete('/api/cloudflare/tunnels/:id', requireAuth, async (req, res) => {
  if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
  const state = loadState();
  const id = String(req.params.id || '').replace(/[^a-zA-Z0-9-]/g, '');
  const token = state.cloudflare?.token || '';
  const accountId = state.cloudflare?.accountId || '';
  if (token && accountId && id) {
    await cfApi(token, `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});
  }
  state.cloudflare.tunnels = (state.cloudflare?.tunnels || []).filter((t) => t.id !== id);
  if (state.cloudflare.tunnelId === id) state.cloudflare.tunnelId = '';
  saveState(state);
  res.json({ ok: true });
});


// --- Production Modular Routes (AI, Databases, Backups, Projects/Bots, Analytics, Core Ops) ---
registerAiRoutes(app, { requireAuth, loadState, saveState, collectMetrics });
registerDatabaseRoutes(app, { requireAuth, loadState, saveState, DATA_DIR });
registerBackupRoutes(app, { requireAuth, loadState, saveState, DATA_DIR });
registerProjectRoutes(app, { requireAuth, requireStreamAuth, loadState, saveState });
registerAnalyticsRoutes(app, { requireAuth, loadState, saveState });
registerCoreOpsRoutes(app, { requireAuth, loadState, saveState, resolveSafePath, resolveUserSafePath });
registerScopedCloudflareRoutes(app, { requireAuth, loadState, saveState, panelPort: PORT });
registerMailRoutes(app, { requireAuth, loadState, saveState, getServerIps, DATA_DIR });
registerDevToolsRoutes(app, { requireAuth, loadState, saveState, DATA_DIR });
registerAppInstallerRoutes(app, { requireAuth, loadState, saveState, DATA_DIR });
registerBillingRoutes(app, { requireAuth, loadState, saveState, hashPasswordScrypt, DATA_DIR });
// Account/security routes (SSL audit, 2FA TOTP, IP allow-list, API tokens,
// /api/panel/info). NOTE: account.js no longer registers /api/mail/* —
// mailOps (registered above) owns the mail stack, so mail routes exist in
// exactly one place. This registration was previously missing entirely.
registerAccountRoutes(app, { requireAuth, loadState, saveState, getClientIp });

function recordBackendCrash(source, err) {
  try {
    const state = loadState();
    if (!Array.isArray(state.crashes)) state.crashes = [];
    state.crashes.unshift({
      id: crypto.randomUUID(),
      source,
      message: String(err?.message || err || 'Backend exception').slice(0, 400),
      stack: String(err?.stack || '').slice(0, 2000),
      page: 'backend',
      time: new Date().toISOString(),
    });
    state.crashes = state.crashes.slice(0, 100);
    saveState(state);
  } catch { /* ignore */ }
}
process.on('uncaughtException', (err) => { console.error('[Crash]', err); recordBackendCrash('backend:uncaughtException', err); });
process.on('unhandledRejection', (err) => { console.error('[Rejection]', err); recordBackendCrash('backend:unhandledRejection', err); });

// Clean JSON error handler (prevents Express HTML error pages / stack traces on 413/400/500)
app.use((err, _req, res, _next) => {
  if (err?.type === 'entity.too.large' || err?.status === 413) {
    return res.status(413).json({ error: 'Payload too large (2 MB default API limit; 35 MB file / 50 MB encoded upload limit)' });
  }
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Malformed JSON request body' });
  }
  res.status(err?.status || 500).json({ error: err?.message || 'Internal server error' });
});

app.listen(PORT, '127.0.0.1', () => {
  console.log(`Horeki Backend Agent listening on 127.0.0.1:${PORT}`);
});
