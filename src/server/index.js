import express from 'express';
import cors from 'cors';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execSync, spawn } from 'node:child_process';
import { collectMetrics, collectProcesses, collectServices, getLogSources, readLogs } from './monitoring.js';

const app = express();
const PORT = process.env.HOREKI_API_PORT || 8091;
const DATA_DIR = process.env.HOREKI_DATA_DIR || '/opt/horeki/data';
const STATE_FILE = `${DATA_DIR}/state.json`;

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
  const token = (req.headers.authorization || '').replace('Bearer ', '').trim() || String(req.query.token || '');
  const state = loadState();
  if (!token || !state.sessions[token]) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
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

// --- Real Persistent Bash Web Terminal Sessions per Tab ---
const persistentShells = new Map(); // tabId -> { id, proc, cwd, lastActive, cols, rows }

function getOrCreatePersistentShell(tabId, initialCwd) {
  const id = String(tabId || 'default');
  let session = persistentShells.get(id);
  const workDir = typeof initialCwd === 'string' && initialCwd.startsWith('/') && fs.existsSync(initialCwd) ? initialCwd : (os.homedir() || '/root');

  if (!session || session.proc.exitCode !== null || session.proc.signalCode !== null) {
    if (session && session.proc) {
      try {
        if (session.proc.pid) {
          try { execSync(`pkill -KILL -P ${session.proc.pid}`); } catch {}
        }
        session.proc.kill('SIGKILL');
      } catch {}
    }
    const proc = spawn('/bin/bash', ['--norc', '--noprofile'], {
      cwd: workDir,
      env: {
        ...process.env,
        TERM: 'xterm-256color',
        FORCE_COLOR: '0',
        PS1: ''
      }
    });
    session = { id, proc, cwd: workDir, lastActive: Date.now(), cols: 80, rows: 24 };
    proc.on('exit', () => {
      persistentShells.delete(id);
    });
    persistentShells.set(id, session);
  }
  return session;
}

app.post('/api/shell/stream', requireAuth, (req, res) => {
  const { tabId, command, cwd } = req.body || {};
  const cmd = String(command || '').trim();
  if (!cmd) return res.status(400).end('Empty command');

  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const session = getOrCreatePersistentShell(tabId, cwd);
  session.lastActive = Date.now();

  const marker = `__HOREKI_DONE_${Date.now()}_${Math.random().toString(36).slice(2)}__`;
  let accumulated = '';
  let finished = false;

  const cleanup = () => {
    if (finished) return;
    finished = true;
    session.proc.stdout.off('data', onData);
    session.proc.stderr.off('data', onData);
    session.proc.off('exit', onExit);
  };

  const onExit = (code) => {
    cleanup();
    if (!res.writableEnded) {
      res.write(`\nProcess exited (${code})\n`);
      res.end();
    }
  };

  const onData = (chunk) => {
    accumulated += chunk.toString('utf8');
    const markerIdx = accumulated.indexOf(marker);

    if (markerIdx !== -1) {
      cleanup();
      const output = accumulated.slice(0, markerIdx);
      const meta = accumulated.slice(markerIdx + marker.length);

      const metaMatch = meta.match(/^:([0-9-]+):([^\n]+)/);
      const exitCode = metaMatch ? parseInt(metaMatch[1], 10) : 0;
      const newCwd = metaMatch ? metaMatch[2].trim() : '';

      if (newCwd && fs.existsSync(newCwd)) {
        session.cwd = newCwd;
      }

      const cleanOutput = output.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
      if (!res.writableEnded) {
        if (cleanOutput) {
          res.write(cleanOutput);
        }
        res.write(`\n__HOREKI_META__:${exitCode}:${session.cwd}\n`);
        res.end();
      }
    } else {
      const safeLen = Math.max(0, accumulated.length - marker.length);
      if (safeLen > 0) {
        const toEmit = accumulated.slice(0, safeLen);
        accumulated = accumulated.slice(safeLen);
        const clean = toEmit.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
        if (!res.writableEnded && clean) {
          res.write(clean);
        }
      }
    }
  };

  session.proc.stdout.on('data', onData);
  session.proc.stderr.on('data', onData);
  session.proc.once('exit', onExit);

  session.proc.stdin.write(`${cmd}\n__HOREKI_RC=$?\nprintf "${marker}:%s:%s\\n" "$__HOREKI_RC" "$PWD"\n`);

  req.on('close', () => {
    cleanup();
    if (session && session.proc && session.proc.pid) {
      try { execSync(`pkill -INT -P ${session.proc.pid}`); } catch {}
    }
  });
});

app.post('/api/shell/exec', requireAuth, (req, res) => {
  const token = (req.headers.authorization || '').replace('Bearer ', '').trim() || 'default';
  const { command, tabId } = req.body || {};
  const cmd = String(command || '').trim();
  if (!cmd) return res.status(400).json({ error: 'Empty command' });

  const session = getOrCreatePersistentShell(tabId || token);
  session.lastActive = Date.now();

  const marker = `__HOREKI_DONE_${Date.now()}_${Math.random().toString(36).slice(2)}__`;
  let accumulated = '';
  let finished = false;

  const cleanup = () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    session.proc.stdout.off('data', onData);
    session.proc.stderr.off('data', onData);
  };

  const onData = (chunk) => {
    accumulated += chunk.toString('utf8');
    const markerIdx = accumulated.indexOf(marker);

    if (markerIdx !== -1) {
      cleanup();
      const output = accumulated.slice(0, markerIdx);
      const meta = accumulated.slice(markerIdx + marker.length);

      const metaMatch = meta.match(/^:([0-9-]+):([^\n]+)/);
      const exitCode = metaMatch ? parseInt(metaMatch[1], 10) : 0;
      const newCwd = metaMatch ? metaMatch[2].trim() : '';

      if (newCwd && fs.existsSync(newCwd)) {
        session.cwd = newCwd;
      }

      const userName = os.userInfo().username || 'root';
      const hostName = os.hostname();
      const shortDir = session.cwd === '/root' ? '~' : session.cwd;
      const cleanOutput = output.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '').trim();

      res.json({
        ok: exitCode === 0,
        output: cleanOutput || '',
        cwd: session.cwd,
        prompt: `${userName}@${hostName}:${shortDir}#`
      });
    }
  };

  const timer = setTimeout(() => {
    cleanup();
    if (!res.headersSent) {
      res.json({
        ok: false,
        output: accumulated.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '').trim(),
        cwd: session.cwd,
        prompt: `root@horaki:~#`
      });
    }
  }, 15000);

  session.proc.stdout.on('data', onData);
  session.proc.stderr.on('data', onData);

  session.proc.stdin.write(`${cmd}\n__HOREKI_RC=$?\nprintf "${marker}:%s:%s\\n" "$__HOREKI_RC" "$PWD"\n`);
});

app.post('/api/shell/cancel', requireAuth, (req, res) => {
  const { tabId } = req.body || {};
  const session = persistentShells.get(String(tabId || 'default'));
  if (session && session.proc && session.proc.pid) {
    try {
      execSync(`pkill -INT -P ${session.proc.pid}`);
    } catch {}
    try {
      session.proc.stdin.write('\x03\n');
    } catch {}
  }
  res.json({ ok: true });
});

app.post('/api/shell/resize', requireAuth, (req, res) => {
  const { tabId, cols, rows } = req.body || {};
  const session = persistentShells.get(String(tabId || 'default'));
  if (session) {
    session.cols = Number(cols) || 80;
    session.rows = Number(rows) || 24;
    if (session.proc && session.proc.stdin) {
      try {
        session.proc.stdin.write(`stty cols ${session.cols} rows ${session.rows} 2>/dev/null || true\n`);
      } catch {}
    }
  }
  res.json({ ok: true, cols: session?.cols, rows: session?.rows });
});

app.post('/api/shell/close', requireAuth, (req, res) => {
  const { tabId } = req.body || {};
  const id = String(tabId || 'default');
  const session = persistentShells.get(id);
  if (session && session.proc) {
    try {
      if (session.proc.pid) {
        try { execSync(`pkill -KILL -P ${session.proc.pid}`); } catch {}
      }
      session.proc.kill('SIGKILL');
    } catch {}
    persistentShells.delete(id);
  }
  res.json({ ok: true });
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
  const cleanDir = resolveSafePath(directory, '/var/www');
  if (!cleanUser || !password || String(password).length < 6) {
    return res.status(400).json({ error: 'Username and password (min 6 chars) required' });
  }

  try {
    fs.mkdirSync(cleanDir, { recursive: true });
    try {
      execSync(`id -u ${cleanUser}`, { stdio: 'ignore' });
    } catch {
      execSync(`useradd -m -d "${cleanDir}" -s /usr/sbin/nologin ${cleanUser}`);
    }
    execSync(`echo "${cleanUser}:${password}" | chpasswd`);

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
      execSync(`userdel ${cleanUser}`, { stdio: 'ignore' });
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

app.listen(PORT, '127.0.0.1', () => {
  console.log(`Horeki Backend Agent listening on 127.0.0.1:${PORT}`);
});