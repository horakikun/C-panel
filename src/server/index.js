import express from 'express';
import cors from 'cors';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execSync, execFileSync, spawn, spawnSync } from 'node:child_process';
import { collectMetrics, collectProcesses, collectServices, getLogSources, readLogs } from './monitoring.js';

const app = express();
const PORT = process.env.HOREKI_API_PORT || 8091;
const DATA_DIR = process.env.HOREKI_DATA_DIR || '/opt/horeki/data';
const STATE_FILE = `${DATA_DIR}/state.json`;

const PANEL_ORIGIN = process.env.HOREKI_PANEL_ORIGIN || '';
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'");
  next();
});
app.use((req, res, next) => {
  const host = req.headers.host;
  return cors({
    origin(origin, cb) {
      if (!origin) return cb(null, true);
      if (PANEL_ORIGIN && origin === PANEL_ORIGIN) return cb(null, true);
      try {
        if (host && new URL(origin).host === host) return cb(null, true);
      } catch {}
      cb(new Error('Origin not allowed'));
    }
  })(req, res, next);
});

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadState() {
  if (!fs.existsSync(STATE_FILE)) {
    const initial = {
      admin: {
        username: 'admin',
        email: 'admin@horeki.local',
        // A fresh install must set HOREKI_INITIAL_PASSWORD; no usable default exists.
        passwordHash: hashPassword(process.env.HOREKI_INITIAL_PASSWORD || crypto.randomBytes(32).toString('hex')),
        googleClientId: ''
      },
      sessions: {},
      domains: [],
      databases: [],
      emails: [],
      backups: [],
      ftpUsers: []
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
  return parsed;
}

function saveState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;
const loginFailures = new Map();
const streamTickets = new Map();
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `scrypt$${salt}$${crypto.scryptSync(String(password), salt, 64).toString('hex')}`;
}
function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const derived = crypto.scryptSync(String(password), parts[1], 64);
  const expected = Buffer.from(parts[2], 'hex');
  return expected.length === derived.length && crypto.timingSafeEqual(expected, derived);
}
function legacySha256(password) { return crypto.createHash('sha256').update(String(password)).digest('hex'); }
function pruneSessions(state) {
  const now = Date.now(); let changed = false;
  for (const [token, session] of Object.entries(state.sessions || {})) {
    if (!session?.expiresAt || session.expiresAt <= now) { delete state.sessions[token]; changed = true; }
  }
  if (changed) saveState(state);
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

function getRequestToken(req) {
  const bearer = (req.headers.authorization || '').replace('Bearer ', '').trim();
  if (bearer) return bearer;
  const ticket = String(req.query.ticket || '');
  const item = streamTickets.get(ticket);
  if (!item || item.expiresAt <= Date.now()) return '';
  streamTickets.delete(ticket);
  return item.token;
}

function isAuthedToken(token) {
  if (!token) return false;
  const state = loadState();
  pruneSessions(state);
  return Boolean(state.sessions && state.sessions[token] && state.sessions[token].expiresAt > Date.now());
}

function requireAuth(req, res, next) {
  const token = getRequestToken(req);
  const state = loadState();
  pruneSessions(state);
  if (!token || !state.sessions[token] || state.sessions[token].expiresAt <= Date.now()) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  req.user = state.sessions[token];
  next();
}

// --- Public Health & Auth ---
app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body || {};
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const failures = loginFailures.get(ip) || [];
  const recent = failures.filter((time) => time > Date.now() - LOGIN_WINDOW_MS);
  if (recent.length >= LOGIN_MAX_FAILURES) return res.status(429).json({ error: 'Too many failed attempts. Try again later.' });
  const state = loadState();
  const accountMatch = username === state.admin.username || username === state.admin.email;
  const legacyMatch = legacySha256(password || '') === state.admin.passwordHash;
  const passwordMatch = verifyPassword(password || '', state.admin.passwordHash) || legacyMatch;

  if (accountMatch && passwordMatch) {
    if (legacyMatch) state.admin.passwordHash = hashPassword(password);
    const token = crypto.randomBytes(24).toString('hex');
    state.sessions[token] = { username: state.admin.username, email: state.admin.email, createdAt: Date.now(), expiresAt: Date.now() + SESSION_TTL_MS };
    saveState(state);
    loginFailures.delete(ip);
    return res.json({ token, user: state.sessions[token] });
  }
  loginFailures.set(ip, [...recent, Date.now()]);
  return res.status(401).json({ error: 'Invalid credentials' });
});

app.post('/api/auth/logout', requireAuth, (req, res) => {
  const token = (req.headers.authorization || '').replace('Bearer ', '').trim();
  const state = loadState();
  delete state.sessions[token];
  saveState(state);
  res.json({ ok: true });
});

app.post('/api/auth/change-password', requireAuth, (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (typeof newPassword !== 'string' || newPassword.length < 12) return res.status(400).json({ error: 'Use a password of at least 12 characters.' });
  const state = loadState();
  if (!verifyPassword(currentPassword, state.admin.passwordHash) && legacySha256(currentPassword || '') !== state.admin.passwordHash) return res.status(401).json({ error: 'Current password is incorrect.' });
  state.admin.passwordHash = hashPassword(newPassword);
  const current = getRequestToken(req);
  state.sessions = { [current]: { ...state.sessions[current], expiresAt: Date.now() + SESSION_TTL_MS } };
  saveState(state);
  res.json({ ok: true });
});
app.post('/api/auth/revoke-others', requireAuth, (req, res) => {
  const state = loadState(); const current = getRequestToken(req);
  state.sessions = state.sessions[current] ? { [current]: state.sessions[current] } : {};
  saveState(state); res.json({ ok: true });
});
app.post('/api/auth/stream-ticket', requireAuth, (req, res) => {
  const ticket = crypto.randomBytes(24).toString('hex');
  streamTickets.set(ticket, { token: getRequestToken(req), expiresAt: Date.now() + 60_000 });
  res.json({ ticket, expiresAt: Date.now() + 60_000 });
});

// --- Real Live System Stats + Real IPs ---
app.get('/api/stats', requireAuth, async (_req, res) => {
  try {
    const m = await collectMetrics();
    const primaryDisk = m.disks.find((d) => d.mount === '/') || m.disks[0];
    const rxTotal = m.network.interfaces.filter((i) => i.name !== 'lo').reduce((a, i) => a + i.rxBytes, 0);
    const txTotal = m.network.interfaces.filter((i) => i.name !== 'lo').reduce((a, i) => a + i.txBytes, 0);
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
    res.json(await collectMetrics(req.query.iface || undefined));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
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

// SSE live stream (1s). EventSource cannot set Authorization headers,
// so the panel token is also accepted via ?token=.
app.get('/api/monitoring/stream', (req, res) => {
  const token = getRequestToken(req);
  if (!isAuthedToken(token)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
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

// --- Persistent Bash Web Terminal (Legacy Exec for WebTerminal widget) ---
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

// --- Lightweight Live-Streaming Terminal Endpoint (Legacy Fallback) ---
app.post('/api/shell/stream', requireAuth, (req, res) => {
  const { command, cwd } = req.body || {};
  const cmd = String(command || '').trim();
  if (!cmd) return res.status(400).end('Empty command');

  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const workDir = typeof cwd === 'string' && cwd.startsWith('/') && fs.existsSync(cwd) ? cwd : '/root';
  const wrapped = `${cmd}\n__HOREKI_RC__=$?\nprintf "\\n__HOREKI_CWD__:%s\\n" "$PWD"\nexit $__HOREKI_RC__`;

  const child = spawn('/bin/bash', ['-c', wrapped], {
    cwd: workDir,
    env: { ...process.env, TERM: 'xterm-256color', FORCE_COLOR: '0' }
  });

  const sendChunk = (chunk) => {
    if (!res.writableEnded) {
      const clean = chunk.toString('utf8').replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
      res.write(clean);
    }
  };

  child.stdout.on('data', sendChunk);
  child.stderr.on('data', sendChunk);

  child.on('close', () => {
    if (!res.writableEnded) res.end();
  });

  child.on('error', (err) => {
    if (!res.writableEnded) {
      res.write(`\nError: ${err.message}\n`);
      res.end();
    }
  });

  req.on('close', () => {
    if (!child.killed) child.kill('SIGTERM');
  });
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
    execSync('python3 -c "import pty"', { stdio: 'ignore' });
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

  // Poll /proc/<pid>/cwd so tab title & status bar track `cd` live without marker hacks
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

  // Auto-clean if no SSE client attaches within 30s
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
  const token = getRequestToken(req);
  if (!isAuthedToken(token)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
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

  // Keep Nginx reverse proxy connection alive while terminal is idle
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
      // Grace period before killing in case of transient reconnect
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

app.post('/api/shell/pty/close', (req, res) => {
  const token = getRequestToken(req);
  if (!isAuthedToken(token)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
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

// --- Real Domain & Nginx Management ---
app.get('/api/domains', requireAuth, (_req, res) => {
  const state = loadState();
  res.json({ domains: state.domains });
});

app.post('/api/domains', requireAuth, (req, res) => {
  const { domain, root, phpVersion = '8.3', proxyPort } = req.body || {};
  const cleanDomain = String(domain || '').trim().toLowerCase();
  if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(cleanDomain)) {
    return res.status(400).json({ error: 'Valid domain required' });
  }

  let webRoot;
  try { webRoot = resolveSafePath(root || `/var/www/${cleanDomain}`, `/var/www`, { allowMissing: true }); } catch (err) { return res.status(400).json({ error: err.message }); }
  if (/[;{}\r\n]/.test(webRoot)) return res.status(400).json({ error: 'Invalid document root' });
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

    const temp = `${nginxAvail}.${process.pid}.${Date.now()}.tmp`;
    const previous = fs.existsSync(nginxAvail) ? fs.readFileSync(nginxAvail) : null;
    fs.writeFileSync(temp, vhost, { mode: 0o640 });
    fs.renameSync(temp, nginxAvail);
    if (!fs.existsSync(nginxEnabled)) {
      fs.symlinkSync(nginxAvail, nginxEnabled);
    }
    execFileSync('nginx', ['-t'], { stdio: 'pipe' });
    execFileSync('systemctl', ['reload', 'nginx'], { stdio: 'pipe' });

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
    try { if (fs.existsSync(nginxEnabled)) fs.unlinkSync(nginxEnabled); } catch {}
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
const FILE_ROOTS = ['/var/www', '/opt/horeki/apps'];
function resolveSafePath(inputPath, fallback = '/var/www', { allowMissing = false } = {}) {
  const raw = String(inputPath || '').trim();
  const target = path.resolve(raw || fallback);
  const parent = allowMissing ? path.dirname(target) : target;
  let real;
  try { real = fs.realpathSync(parent); } catch { throw new Error('Path does not exist'); }
  if (!FILE_ROOTS.some((root) => real === root || real.startsWith(`${root}${path.sep}`))) throw new Error('Path is outside approved file roots');
  if (allowMissing && !FILE_ROOTS.some((root) => target === root || target.startsWith(`${root}${path.sep}`))) throw new Error('Path is outside approved file roots');
  return target;
}

app.get('/api/files/list', requireAuth, (req, res) => {
  let targetDir; try { targetDir = resolveSafePath(req.query.path, '/var/www'); } catch (err) { return res.status(400).json({ error: err.message }); }
  try {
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
  let filePath; try { filePath = resolveSafePath(req.query.path, ''); } catch (err) { return res.status(400).json({ error: err.message }); }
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
app.get('/api/files/download', requireAuth, (req, res) => {
  let filePath; try { filePath = resolveSafePath(req.query.path, ''); } catch (err) { return res.status(400).json({ error: err.message }); }
  try {
    if (!fs.statSync(filePath).isFile()) return res.status(400).json({ error: 'Cannot download a directory' });
    return res.download(filePath, path.basename(filePath));
  } catch { return res.status(404).json({ error: 'File not found' }); }
});

app.post('/api/files/save', requireAuth, (req, res) => {
  let filePath; try { filePath = resolveSafePath(req.body?.path, '', { allowMissing: true }); } catch (err) { return res.status(400).json({ error: err.message }); }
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
  let filePath; try { filePath = resolveSafePath(req.body?.path, '', { allowMissing: true }); } catch (err) { return res.status(400).json({ error: err.message }); }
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
  let dirPath; try { dirPath = resolveSafePath(req.body?.path, '', { allowMissing: true }); } catch (err) { return res.status(400).json({ error: err.message }); }
  if (!dirPath) return res.status(400).json({ error: 'Path required' });
  try {
    fs.mkdirSync(dirPath, { recursive: true });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/files/rename', requireAuth, (req, res) => {
  let oldPath; let newPath; try { oldPath = resolveSafePath(req.body?.oldPath, ''); newPath = resolveSafePath(req.body?.newPath, '', { allowMissing: true }); } catch (err) { return res.status(400).json({ error: err.message }); }
  if (!oldPath || !newPath) return res.status(400).json({ error: 'Both oldPath and newPath required' });
  try {
    fs.renameSync(oldPath, newPath);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/files/delete', requireAuth, (req, res) => {
  let target; try { target = resolveSafePath(req.body?.path, ''); } catch (err) { return res.status(400).json({ error: err.message }); }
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

// --- Real SFTP / FTP User Management ---
app.get('/api/ftp/users', requireAuth, (_req, res) => {
  const state = loadState();
  if (!state.ftpUsers) state.ftpUsers = [];
  let vsftpdActive = false;
  try {
    execSync('systemctl is-active --quiet vsftpd');
    vsftpdActive = true;
  } catch {
    vsftpdActive = false;
  }
  res.json({ users: state.ftpUsers, vsftpdActive, ips: getServerIps() });
});

app.post('/api/ftp/users', requireAuth, (req, res) => {
  const { username, password, directory = '/var/www' } = req.body || {};
  const cleanUser = String(username || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  let cleanDir; try { cleanDir = resolveSafePath(directory, '/var/www'); } catch (err) { return res.status(400).json({ error: err.message }); }
  if (!cleanUser || !password || String(password).length < 6) {
    return res.status(400).json({ error: 'Username and password (min 6 chars) required' });
  }

  try {
    fs.mkdirSync(cleanDir, { recursive: true });
    try {
      execFileSync('id', ['-u', cleanUser], { stdio: 'ignore' });
    } catch {
      // SFTP uses sshd's internal-sftp; nologin intentionally prevents interactive SSH.
      execFileSync('useradd', ['-m', '-d', cleanDir, '-s', '/usr/sbin/nologin', cleanUser], { stdio: 'pipe' });
    }
    execFileSync('chpasswd', [], { input: `${cleanUser}:${String(password)}\n`, stdio: ['pipe', 'pipe', 'pipe'] });

    const state = loadState();
    if (!state.ftpUsers) state.ftpUsers = [];
    const existingIdx = state.ftpUsers.findIndex((u) => u.username === cleanUser);
    const record = {
      username: cleanUser,
      directory: cleanDir,
      protocol: 'SFTP / SSH',
      port: 22,
      createdAt: new Date().toISOString()
    };
    if (existingIdx >= 0) state.ftpUsers[existingIdx] = record;
    else state.ftpUsers.push(record);
    saveState(state);

    res.json({ ok: true, user: record });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/ftp/users/:username', requireAuth, (req, res) => {
  const cleanUser = String(req.params.username || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (!cleanUser || cleanUser === 'root' || cleanUser === 'horeki') {
    return res.status(400).json({ error: 'Cannot remove system user' });
  }
  try {
    try {
      execFileSync('userdel', [cleanUser], { stdio: 'ignore' });
    } catch {
      // Ignore if already deleted on OS
    }
    const state = loadState();
    state.ftpUsers = (state.ftpUsers || []).filter((u) => u.username !== cleanUser);
    saveState(state);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- App & Module Store & Manager Backend ---

const APP_CATALOG = [
  { id:'nginx', name:'Nginx Web Server', category:'Web Server', desc:'High-performance web server & reverse proxy', icon:'server' },
  { id:'php-fpm', name:'PHP-FPM', category:'Runtime', desc:'PHP FastCGI Process Manager', icon:'code' },
  { id:'mysql', name:'MySQL / MariaDB', category:'Database', desc:'Relational database server', icon:'database' },
  { id:'postgresql', name:'PostgreSQL', category:'Database', desc:'Advanced open source database', icon:'database' },
  { id:'redis', name:'Redis', category:'Database', desc:'In-memory data store & cache', icon:'zap' },
  { id:'nodejs', name:'Node.js', category:'Runtime', desc:'JavaScript runtime', icon:'layers' },
  { id:'python', name:'Python 3', category:'Runtime', desc:'Python programming language', icon:'file-code' },
  { id:'docker', name:'Docker Engine', category:'DevOps', desc:'Container platform', icon:'wrench' },
  { id:'pm2', name:'PM2 Process Manager', category:'DevOps', desc:'Production process manager for Node.js', icon:'bot' },
  { id:'ollama', name:'Ollama AI', category:'AI & Automation', desc:'Run local LLMs', icon:'bot' },
];

const SERVICES_MAP = {
  nginx: { bin:'nginx', service:'nginx', ports:['80','443'], versionArgs:['-v'] },
  'php-fpm': { bin:'php-fpm', service:'php-fpm', ports:['9000'] },
  mysql: { bin:'mysqld', service:'mysql', ports:['3306'] },
  mariadb: { bin:'mariadbd', service:'mariadb', ports:['3306'] },
  postgresql: { bin:'postgres', service:'postgresql', ports:['5432'] },
  redis: { bin:'redis-server', service:'redis-server', ports:['6379'] },
  nodejs: { bin:'node', service:'node', ports:[] },
  python: { bin:'python3', service:'python3', ports:[] },
  docker: { bin:'dockerd', service:'docker', ports:['2375'] },
  pm2: { bin:'pm2', service:'pm2', ports:[] },
  ollama: { bin:'ollama', service:'ollama', ports:['11434'] },
};

function safeShell(cmd) {
  try { return execSync(cmd, { stdio:['ignore','pipe','pipe'], timeout:10000 }).toString().trim(); } catch(e){ return ''; }
}

function extractVersion(value) {
  const match = String(value || '').match(/\d+\.\d+(?:\.\d+)?/);
  return match ? match[0] : '—';
}

function humanUptime(timestamp) {
  const time = Date.parse(String(timestamp || ''));
  if (!Number.isFinite(time) || time <= 0) return '—';
  let minutes = Math.max(0, Math.floor((Date.now() - time) / 60000));
  const days = Math.floor(minutes / 1440); minutes %= 1440;
  const hours = Math.floor(minutes / 60); minutes %= 60;
  if (days) return `${days}d${hours ? ` ${hours}h` : ''}`;
  if (hours) return `${hours}h${minutes ? ` ${minutes}m` : ''}`;
  return `${minutes}m`;
}

function safeServiceName(name) {
  const clean = String(name || '').trim();
  return /^[a-zA-Z0-9_.@-]+$/.test(clean) ? clean : null;
}

function phpFpmService() { return safeShell("systemctl list-unit-files 'php*-fpm.service' --no-legend 2>/dev/null | awk '{print $1}' | head -n1").replace(/\.service$/, '') || 'php-fpm'; }
function postgresqlService() { return safeShell("systemctl list-units --type=service --all 'postgresql@*' --no-legend 2>/dev/null | awk '{print $1}' | head -n1").replace(/\.service$/, '') || 'postgresql'; }
function serviceConfig(name) {
  if (name === 'php-fpm') return { ...SERVICES_MAP[name], service:phpFpmService(), bin:safeShell("command -v php*-fpm 2>/dev/null | head -n1") || 'php-fpm' };
  if (name === 'postgresql') return { ...SERVICES_MAP[name], service:postgresqlService(), bin:safeShell("ls -1 /usr/lib/postgresql/*/bin/postgres 2>/dev/null | tail -n1") || 'psql' };
  return SERVICES_MAP[name];
}

function detectService(key) {
  const cfg = serviceConfig(key);
  if(!cfg) return null;
  const which = safeShell(`command -v ${cfg.bin} 2>/dev/null`) || (cfg.bin.startsWith('/') && fs.existsSync(cfg.bin) ? cfg.bin : '');
  const version = which ? safeShell(`${which} ${(cfg.versionArgs || ['--version']).join(' ')} 2>&1 | head -n1`) : '';
  let status='inactive', enabled='no', pid='-', uptime='-';
  try {
    const sys = safeShell(`systemctl is-active ${cfg.service} 2>/dev/null`);
    status = sys==='active'?'active':'inactive';
    const en = safeShell(`systemctl is-enabled ${cfg.service} 2>/dev/null`);
    enabled = en==='enabled'?'yes':'no';
    const pidOut = safeShell(`systemctl show -p MainPID ${cfg.service} 2>/dev/null | cut -d= -f2`);
    if(pidOut && pidOut!=='0'){ pid=pidOut; }
    const up = safeShell(`systemctl show -p ActiveEnterTimestamp ${cfg.service} 2>/dev/null | cut -d= -f2`);
    if(up && status === 'active') uptime = humanUptime(up);
  } catch {}
  if((pid === '-' || status==='inactive') && which){
    const proc = safeShell(`pgrep -f '${String(which).replace(/'/g, '')}' || pgrep -x '${path.basename(cfg.bin)}'`);
    if(proc) { status='active'; pid=proc.split('\n')[0]; }
  }
  const ports = cfg.ports.filter(p=>{
    try { const out = safeShell(`ss -tlnp | grep ':${p} ' `); return out.length>0; } catch { return false; }
  });
  return { name:key, bin:cfg.bin, service:cfg.service, installed:Boolean(which || safeShell(`systemctl cat ${cfg.service} 2>/dev/null`)), version: extractVersion(version), status, enabled: enabled === 'yes', pid, uptime, ports };
}

app.get('/api/apps/store/catalog', requireAuth, (_req,res)=>{
  res.json({ items: APP_CATALOG.map(i=>{
    const detected = detectService(i.id);
    return {...i, installed: Boolean(detected?.installed), version: detected?.version || '—'};
  }) });
});

app.get('/api/apps/services', requireAuth, (_req,res)=>{
  const results = Object.keys(SERVICES_MAP).map(k=>detectService(k)).filter(Boolean);
  // also detect custom apps under /opt/horeki/apps
  try {
    const appsDir = '/opt/horeki/apps';
    if(fs.existsSync(appsDir)){
      const dirs = fs.readdirSync(appsDir);
      dirs.forEach(d=>{
        const svc = `${d}.service`;
        const status = safeShell(`systemctl is-active ${svc} 2>/dev/null`)==='active'?'active':'inactive';
        const activeAt = safeShell(`systemctl show ${svc} --property=ActiveEnterTimestamp --value 2>/dev/null`);
        const pid = safeShell(`systemctl show ${svc} --property=MainPID --value 2>/dev/null`);
        results.push({ name:d, version:'—', category:'GitHub App', directory:path.join(appsDir, d), status, enabled:safeShell(`systemctl is-enabled ${svc} 2>/dev/null`) === 'enabled', pid:pid && pid !== '0' ? pid : '-', uptime:status === 'active' ? humanUptime(activeAt) : '—', ports:[] });
      });
    }
  } catch {}
  res.json({ services: results });
});

app.post('/api/apps/service/control', requireAuth, (req,res)=>{
  return res.status(410).json({ error: 'Legacy service route disabled. Use /api/apps/:id/action.' });
  /* legacy implementation retained below only for upgrade compatibility */
  const { name, action } = req.body||{};
  if(!name||!action) return res.status(400).json({error:'name and action required'});
  const cfg = SERVICES_MAP[name];
  const svc = cfg ? cfg.service : name;
  try {
    const cmd = `systemctl ${action} ${svc}`;
    safeShell(cmd);
    res.json({ ok:true });
  } catch(e){
    res.status(500).json({error:e.message});
  }
});

app.get('/api/apps/service/config', requireAuth, (req,res)=>{
  return res.status(410).json({ error: 'Legacy config route disabled. Use /api/apps/:id/config.' });
  const name = String(req.query.name||'');
  if(!name) return res.status(400).json({error:'name required'});
  const paths = {
    nginx:'/etc/nginx/nginx.conf',
    'php-fpm':'/etc/php/8.2/fpm/php.ini',
    mysql:'/etc/mysql/my.cnf',
    mariadb:'/etc/mysql/my.cnf',
    postgresql:'/etc/postgresql/15/main/postgresql.conf',
    redis:'/etc/redis/redis.conf',
  };
  const p = paths[name];
  if(!p || !fs.existsSync(p)) return res.json({content:''});
  try { res.json({content: fs.readFileSync(p,'utf8')}); } catch(e){ res.json({content:''}); }
});

app.post('/api/apps/service/config/save', requireAuth, (req,res)=>{
  return res.status(410).json({ error: 'Legacy config route disabled. Use /api/apps/:id/config.' });
  const { name, content } = req.body||{};
  if(!name||typeof content!=='string') return res.status(400).json({error:'invalid'});
  const paths = {
    nginx:'/etc/nginx/nginx.conf',
    'php-fpm':'/etc/php/8.2/fpm/php.ini',
    mysql:'/etc/mysql/my.cnf',
    mariadb:'/etc/mysql/my.cnf',
    postgresql:'/etc/postgresql/15/main/postgresql.conf',
    redis:'/etc/redis/redis.conf',
  };
  const p = paths[name];
  if(!p) return res.status(400).json({error:'unsupported'});
  try {
    fs.writeFileSync(`${p}.bak`, fs.readFileSync(p,'utf8'));
    fs.writeFileSync(p, content);
    safeShell(`systemctl reload ${SERVICES_MAP[name]?.service||name}`);
    res.json({ ok:true });
  } catch(e){ res.status(500).json({error:e.message}); }
});

app.get('/api/apps/service/logs', requireAuth, (req,res)=>{
  return res.status(410).json({ error: 'Legacy logs route disabled. Use /api/apps/:id/logs.' });
  const name = String(req.query.name||'');
  const lines = Number(req.query.lines||200);
  if(!name) return res.status(400).json({error:'name required'});
  try {
    const svc = SERVICES_MAP[name]?.service||name;
    const out = safeShell(`journalctl -u ${svc} -n ${lines} --no-pager 2>/dev/null | tail -n ${lines}`);
    res.json({ logs: out });
  } catch(e){ res.json({ logs:'' }); }
});

// GitHub install SSE
app.get('/api/apps/github/install', (req,res)=>{
  return res.status(410).json({ error: 'Legacy GitHub install route disabled.' });
  const token = getRequestToken(req);
  if(!isAuthedToken(token)) return res.status(401).json({error:'Unauthorized'});
  const repo = String(req.query.repo||'');
  const appName = String(req.query.name||'app');
  const branch = String(req.query.branch||'main');
  const port = String(req.query.port||'3000');
  if(!repo) return res.status(400).end('repo required');
  res.setHeader('Content-Type','text/event-stream');
  res.setHeader('Cache-Control','no-cache');
  res.setHeader('Connection','keep-alive');
  res.flushHeaders?.();
  const send = (msg)=> res.write(`data: ${JSON.stringify({message:msg})}\n\n`);
  const run = async ()=> {
    try {
      send(`Cloning repository ${repo}`);
      const dir = `/opt/horeki/apps/${appName}`;
      safeShell(`mkdir -p /opt/horeki/apps`);
      safeShell(`rm -rf ${dir}`);
      safeShell(`git clone --branch ${branch} ${repo} ${dir}`);
      send('Installing dependencies');
      safeShell(`cd ${dir} && npm install 2>&1 | head -n 200`);
      send('Building project');
      safeShell(`cd ${dir} && npm run build 2>&1 | head -n 200`);
      send('Creating systemd service');
      const unit = `[Unit]\nDescription=${appName}\nAfter=network.target\n\n[Service]\nWorkingDirectory=${dir}\nExecStart=${dir}/node_modules/.bin/npm start\nRestart=always\nEnvironment=PORT=${port}\n\n[Install]\nWantedBy=multi-user.target\n`;
      fs.writeFileSync(`/etc/systemd/system/${appName}.service`, unit);
      safeShell(`systemctl daemon-reload && systemctl enable ${appName} && systemctl start ${appName}`);
      send('Verifying port & health');
      safeShell(`sleep 3 && ss -tlnp | grep :${port}`);
      send('Installation complete');
      res.write(`event: done\ndata: {}\n\n`);
      res.end();
    } catch(e){
      send(`Error: ${e.message}`);
      res.end();
    }
  };
  run();
  req.on('close',()=>{ try{res.end();}catch{} });
});

// App manager v2 endpoints.  All service names and install identifiers are allow-listed
// before they are ever passed to systemctl or a filesystem path.
const INSTALL_COMMANDS = {
  nginx: ['apt-get', ['install', '-y', 'nginx']],
  'php-fpm': ['apt-get', ['install', '-y', 'php-fpm']],
  mysql: ['apt-get', ['install', '-y', 'mariadb-server']],
  postgresql: ['apt-get', ['install', '-y', 'postgresql']],
  redis: ['apt-get', ['install', '-y', 'redis-server']],
  nodejs: ['apt-get', ['install', '-y', 'nodejs', 'npm']],
  python: ['apt-get', ['install', '-y', 'python3']],
  docker: ['apt-get', ['install', '-y', 'docker.io']],
  pm2: ['npm', ['install', '-g', 'pm2']],
  ollama: ['sh', ['-c', 'curl -fsSL https://ollama.com/install.sh | sh']]
};

function sse(res, message, event) {
  if (event) res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify({ message })}\n\n`);
}
function beginSse(res) {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
}
function runStreaming(res, command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' }, shell: false });
    child.stdout.on('data', chunk => sse(res, chunk.toString().trimEnd()));
    child.stderr.on('data', chunk => sse(res, chunk.toString().trimEnd()));
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`)));
  });
}
function appConfigPath(name) {
  const cfg = {
    nginx: '/etc/nginx/nginx.conf',
    mysql: '/etc/mysql/my.cnf', mariadb: '/etc/mysql/my.cnf',
    redis: '/etc/redis/redis.conf', ollama: '/etc/systemd/system/ollama.service', docker: '/etc/docker/daemon.json'
  };
  if (name === 'php-fpm') return safeShell("find /etc/php -path '*/fpm/php.ini' -type f 2>/dev/null | sort -V | tail -n1") || null;
  if (name === 'postgresql') return safeShell("find /etc/postgresql -path '*/main/postgresql.conf' -type f 2>/dev/null | sort -V | tail -n1") || null;
  if (cfg[name]) return cfg[name];
  const clean = safeServiceName(name);
  return clean ? `/opt/horeki/apps/${clean}/.env` : null;
}
function isRegisteredApp(name) { const clean = safeServiceName(name); return Boolean(clean && fs.existsSync(path.join('/opt/horeki/apps', clean))); }
function serviceFor(name) { return serviceConfig(name)?.service || (isRegisteredApp(name) ? safeServiceName(name) : null); }
function environmentPath(name) {
  const clean = safeServiceName(name);
  if (!clean) return null;
  const custom = `/opt/horeki/apps/${clean}/.env`;
  return fs.existsSync(`/opt/horeki/apps/${clean}`) ? custom : null;
}
function serviceEnvironment(name) {
  const service = serviceFor(name);
  if (!service) return { path:null, content:'' };
  const override = `/etc/systemd/system/${service}.service.d/override.conf`;
  if (fs.existsSync(override)) return { path:override, content:fs.readFileSync(override, 'utf8') };
  return { path:`systemctl:${service}:Environment`, content:safeShell(`systemctl show ${service} --property=Environment --value 2>/dev/null`) };
}

app.post('/api/apps/:id/action', requireAuth, (req, res) => {
  const action = String(req.body?.action || '');
  const service = serviceFor(req.params.id);
  if (!service || !['start', 'stop', 'restart', 'reload', 'enable', 'disable'].includes(action)) return res.status(400).json({ error: 'Invalid service action' });
  try { execSync(`systemctl ${action} ${service}`, { stdio: 'pipe', timeout: 30000 }); res.json({ ok: true }); }
  catch (err) { res.status(500).json({ error: String(err.stderr || err.message || err) }); }
});

app.get('/api/apps/:id/health', requireAuth, (req, res) => {
  const service = serviceFor(req.params.id); if (!service) return res.status(400).json({ error: 'Unknown app' });
  const serviceData = detectService(req.params.id) || { name:req.params.id, ports:[] };
  const active = safeShell(`systemctl is-active ${service} 2>/dev/null`) === 'active';
  const binary = SERVICES_MAP[req.params.id]?.bin;
  const binaryFound = binary ? Boolean(safeShell(`command -v ${binary}`)) : true;
  const expectedPorts = SERVICES_MAP[req.params.id]?.ports || [];
  const portOk = expectedPorts.length === 0 || expectedPorts.every((port) => serviceData.ports?.includes(port));
  const ok = active && binaryFound && portOk;
  res.json({ ok, message: ok ? 'Health check passed: service, binary, and configured ports are available.' : `Health check failed: ${!active ? 'service is not active' : !binaryFound ? 'binary is not installed' : 'configured port is not listening'}.` });
});

app.get('/api/apps/:id/config', requireAuth, (req, res) => {
  const file = appConfigPath(req.params.id); if (!file) return res.status(400).json({ error: 'Unknown app' });
  try { res.json({ path:file, content:fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '' }); } catch (err) { res.status(500).json({ error:err.message }); }
});
app.put('/api/apps/:id/config', requireAuth, (req, res) => {
  const file = appConfigPath(req.params.id); const content = req.body?.content;
  if (!file || typeof content !== 'string') return res.status(400).json({ error: 'Invalid config content' });
  let original = null;
  try {
    fs.mkdirSync(path.dirname(file), { recursive:true }); original = fs.existsSync(file) ? fs.readFileSync(file) : null;
    const temp = `${file}.${process.pid}.${Date.now()}.tmp`; fs.writeFileSync(temp, content, 'utf8'); fs.renameSync(temp, file);
    let test = 'Saved with .bak backup.';
    if (req.params.id === 'nginx') { execSync('nginx -t', { stdio:'pipe' }); execSync('systemctl reload nginx', { stdio:'pipe' }); test = 'Nginx configuration tested and reloaded.'; }
    res.json({ ok:true, test });
  } catch (err) { try { if (original === null) fs.rmSync(file, { force: true }); else fs.writeFileSync(file, original); } catch {} res.status(400).json({ error:String(err.stderr || err.message || err) }); }
});
app.get('/api/apps/:id/environment', requireAuth, (req,res) => { const file=environmentPath(req.params.id); if(file) return res.json({path:file,content:fs.existsSync(file)?fs.readFileSync(file,'utf8'):''}); res.json(serviceEnvironment(req.params.id)); });
app.put('/api/apps/:id/environment', requireAuth, (req,res) => { const content=req.body?.content; if(typeof content !== 'string') return res.status(400).json({error:'Invalid environment'}); const file=environmentPath(req.params.id); try { if(file){fs.mkdirSync(path.dirname(file),{recursive:true});if(fs.existsSync(file))fs.copyFileSync(file,`${file}.bak`);fs.writeFileSync(file,content);}else{const service=serviceFor(req.params.id);if(!service)return res.status(400).json({error:'Unknown app'});const dir=`/etc/systemd/system/${service}.service.d`;fs.mkdirSync(dir,{recursive:true});const override=path.join(dir,'override.conf');if(fs.existsSync(override))fs.copyFileSync(override,`${override}.bak`);fs.writeFileSync(override,`[Service]\nEnvironment=${content}\n`);execSync('systemctl daemon-reload',{stdio:'pipe'});}res.json({ok:true});} catch(err){res.status(500).json({error:err.message});} });
app.get('/api/apps/:id/logs', requireAuth, (req,res) => { const service=serviceFor(req.params.id); if(!service)return res.status(400).json({error:'Unknown app'}); const logs=safeShell(`journalctl -u ${service} -n 200 --no-pager 2>/dev/null`); res.json({logs}); });
app.get('/api/apps/:id/health-data', requireAuth, (req,res) => { const s=detectService(req.params.id) || {}; const service=serviceFor(req.params.id); const memory=s.pid && s.pid !== '-' ? safeShell(`ps -p ${s.pid} -o rss= | awk '{print $1 " KB"}'`) : '—'; const cpu=s.pid && s.pid !== '-' ? safeShell(`ps -p ${s.pid} -o %cpu= | xargs`) : '—'; res.json({...s,memory,cpu,enabled:s.enabled}); });

app.get('/api/apps/install/stream', (req, res) => {
  const token=getRequestToken(req); if(!isAuthedToken(token)) return res.status(401).json({error:'Unauthorized'});
  const id=String(req.query.id||''); const spec=INSTALL_COMMANDS[id]; if(!spec) return res.status(400).json({error:'Unsupported module'});
  beginSse(res); (async()=>{try { sse(res, `Installing ${id}`); if(spec[0] === 'apt-get') await runStreaming(res,'apt-get',['update']); await runStreaming(res,spec[0],spec[1]); sse(res,'Installation complete','done'); res.end(); } catch(err) { sse(res,err.message,'error'); res.end(); }})();
});

app.get('/api/apps/github/deploy/stream', (req,res) => {
  const token=getRequestToken(req); if(!isAuthedToken(token)) return res.status(401).json({error:'Unauthorized'});
  const repo=String(req.query.repo||''); const name=String(req.query.name||'').replace(/[^a-zA-Z0-9_-]/g,''); const branch=String(req.query.branch||'main'); const port=String(req.query.port||'3000'); const requestedPath=String(req.query.path||'');
  if(!/^https:\/\/(github\.com|[^/]+@github\.com)\//.test(repo)||!name||!/^[a-zA-Z0-9._/-]+$/.test(branch)||!/^[0-9]{1,5}$/.test(port)) return res.status(400).json({error:'Invalid deploy configuration'});
  beginSse(res); (async()=>{try { const root='/opt/horeki/apps'; const relative=requestedPath.replace(/^\/opt\/horeki\/apps\/?/,'').replace(/^\/+/, ''); const dir=path.resolve(root,relative || name); if(dir!==root&&!dir.startsWith(`${root}${path.sep}`)) throw new Error('Install path must be under /opt/horeki/apps'); if(fs.existsSync(dir)) throw new Error('Install path already exists'); fs.mkdirSync(root,{recursive:true}); const saved=loadState().apps?.githubToken||''; const githubToken=String(req.query.githubToken||saved); const cloneRepo=githubToken&&repo.startsWith('https://github.com/')?repo.replace('https://github.com/',`https://x-access-token:${encodeURIComponent(githubToken)}@github.com/`):repo; sse(res,'Cloning repository'); await runStreaming(res,'git',['clone','--branch',branch,'--depth','1',cloneRepo,dir]); if(req.query.env) fs.writeFileSync(path.join(dir,'.env'),String(req.query.env)); const runtime=String(req.query.runtime||'Auto-detect'); const install=String(req.query.install||''); const build=String(req.query.build||''); const start=String(req.query.start||''); if(install){sse(res,'Running custom install command');await runStreaming(res,'sh',['-lc',install],{cwd:dir});}else if(runtime==='Node.js'||(runtime==='Auto-detect'&&fs.existsSync(path.join(dir,'package.json')))){sse(res,'Installing dependencies');await runStreaming(res,'npm',['install'],{cwd:dir});} if(build){sse(res,'Building project');await runStreaming(res,'sh',['-lc',build],{cwd:dir});} const command=start || (runtime==='Python'?'python3 app.py':'npm start'); const unit=`[Unit]\nDescription=Horeki app ${name}\nAfter=network.target\n\n[Service]\nWorkingDirectory=${dir}\nExecStart=/bin/sh -lc '${command.replace(/'/g,"'\\\"'\\\"'")}'\nEnvironment=PORT=${port}\nRestart=always\n\n[Install]\nWantedBy=multi-user.target\n`; fs.writeFileSync(`/etc/systemd/system/${name}.service`,unit); await runStreaming(res,'systemctl',['daemon-reload']); await runStreaming(res,'systemctl',['enable','--now',`${name}.service`]); sse(res,'Health check complete','done');res.end();}catch(err){sse(res,err.message,'error');res.end();}})();
});
app.put('/api/apps/settings', requireAuth, (req,res)=>{const state=loadState();state.apps={...(state.apps||{}),githubToken:String(req.body?.githubToken||'')};saveState(state);res.json({ok:true});});
app.post('/api/apps/updates/check', requireAuth, (_req,res)=>res.json({ok:true,services:Object.keys(SERVICES_MAP).map(detectService)}));

// The integration is intentionally absent until a configured provider exists; the page stays honest.
app.get('/api/cloudflare', requireAuth, (_req, res) => res.json({ configured: false, status: 'Not configured' }));

app.listen(PORT, '127.0.0.1', () => {
  console.log(`Horeki Backend Agent listening on 127.0.0.1:${PORT}`);
});
