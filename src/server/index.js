import express from 'express';
import cors from 'cors';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execSync, execFileSync, spawn } from 'node:child_process';
import {
  DEFAULT_ALLOWED_ROOTS,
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
const PORT = process.env.HOREKI_API_PORT || 8091;
const DATA_DIR = process.env.HOREKI_DATA_DIR || '/opt/horeki/data';
const STATE_FILE = `${DATA_DIR}/state.json`;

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

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadState() {
  if (!fs.existsSync(STATE_FILE)) {
    const initial = {
      admin: {
        username: 'admin',
        email: 'admin@horeki.local',
        passwordHash: crypto.createHash('sha256').update('horeki1234').digest('hex'),
        googleClientId: ''
      },
      sessions: {},
      domains: [],
      databases: [],
      emails: [],
      backups: [],
      ftpUsers: [],
      sftp: {}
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
  const hash = crypto.createHash('sha256').update(String(password || '')).digest('hex');

  if ((username === state.admin.username || username === state.admin.email) && hash === state.admin.passwordHash) {
    const token = crypto.randomBytes(24).toString('hex');
    state.sessions[token] = { username: state.admin.username, email: state.admin.email, createdAt: Date.now() };
    saveState(state);
    return res.json({ token, user: state.sessions[token] });
  }
  return res.status(401).json({ error: 'Invalid credentials' });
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
  const nginxAvail = `/etc/nginx/sites-available/${cleanDomain}.conf`;
  const nginxEnabled = `/etc/nginx/sites-enabled/${cleanDomain}.conf`;

  try {
    fs.mkdirSync(webRoot, { recursive: true });
    const indexFile = `${webRoot}/index.html`;
    if (!fs.existsSync(indexFile)) {
      fs.writeFileSync(indexFile, `<h1>${cleanDomain} is live on Horeki c-Panel!</h1><p>Root: ${webRoot}</p>`);
    }

    const vhost = proxyPort
      ? `server {\n    listen 80;\n    server_name ${cleanDomain} www.${cleanDomain};\n    location / {\n        proxy_pass http://127.0.0.1:${Number(proxyPort)};\n        proxy_set_header Host $host;\n        proxy_set_header X-Real-IP $remote_addr;\n    }\n}\n`
      : `server {\n    listen 80;\n    server_name ${cleanDomain} www.${cleanDomain};\n    root ${webRoot};\n    index index.html index.php;\n    location / {\n        try_files $uri $uri/ /index.html;\n    }\n}\n`;

    fs.writeFileSync(nginxAvail, vhost);
    if (!fs.existsSync(nginxEnabled)) {
      fs.symlinkSync(nginxAvail, nginxEnabled);
    }
    execSync('nginx -t && systemctl reload nginx');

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
    const avail = `/etc/nginx/sites-available/${removed.domain}.conf`;
    const enabled = `/etc/nginx/sites-enabled/${removed.domain}.conf`;
    if (fs.existsSync(enabled)) fs.unlinkSync(enabled);
    if (fs.existsSync(avail)) fs.unlinkSync(avail);
    execSync('nginx -t && systemctl reload nginx');
  } catch {
    // Ignore if already removed manually
  }
  saveState(state);
  res.json({ ok: true });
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

function ensureRunningAsRoot() {
  if (typeof process.getuid === 'function' && process.getuid() === 0) return { ok: true };
  return {
    ok: false,
    error:
      'The Horeki API must run as root to manage SFTP accounts. ' +
      'Run it from systemd with User=root (see deploy/horeki-api.service).'
  };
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

  const rootCheck = ensureRunningAsRoot();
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
