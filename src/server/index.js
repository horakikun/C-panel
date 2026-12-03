import express from 'express';
import cors from 'cors';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';

const app = express();
const PORT = process.env.HOREKI_API_PORT || 8091;
const DATA_DIR = process.env.HOREKI_DATA_DIR || '/opt/horeki/data';
const STATE_FILE = `${DATA_DIR}/state.json`;

app.use(cors());
app.use(express.json({ limit: '5mb' }));

// Ensure persistent data directory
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
      backups: []
    };
    fs.writeFileSync(STATE_FILE, JSON.stringify(initial, null, 2));
    return initial;
  }
  return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
}

function saveState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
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
    return Number((os.loadavg()[0] * 100 / Math.max(cpus.length, 1)).toFixed(1));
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

// Auth Middleware
function requireAuth(req, res, next) {
  const token = (req.headers.authorization || '').replace('Bearer ', '').trim();
  const state = loadState();
  if (!token || !state.sessions[token]) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  req.user = state.sessions[token];
  next();
}

// --- Public Health & Auth Routes ---
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, hostname: os.hostname(), uptime: os.uptime() });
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

// --- Real Live System Stats ---
app.get('/api/stats', requireAuth, (_req, res) => {
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;
  const cpus = os.cpus();
  const disk = getDiskStats();
  const net = getNetworkStats();

  res.json({
    hostname: os.hostname(),
    platform: `${os.type()} ${os.release()} (${os.arch()})`,
    uptimeSeconds: Math.floor(os.uptime()),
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
    disk,
    network: net,
    timestamp: Date.now()
  });
});

// --- Real Domain & Nginx Management ---
app.get('/api/domains', requireAuth, (_req, res) => {
  const state = loadState();
  res.json({ domains: state.domains });
});

app.post('/api/domains', requireAuth, (req, res) => {
  const { domain, phpVersion = '8.3', proxyPort } = req.body || {};
  const cleanDomain = String(domain || '').trim().toLowerCase().replace(/[^a-z0-9.-]/g, '');
  if (!cleanDomain || !cleanDomain.includes('.')) {
    return res.status(400).json({ error: 'Valid domain required' });
  }

  const webRoot = `/var/www/${cleanDomain}`;
  const nginxAvail = `/etc/nginx/sites-available/${cleanDomain}.conf`;
  const nginxEnabled = `/etc/nginx/sites-enabled/${cleanDomain}.conf`;

  try {
    fs.mkdirSync(webRoot, { recursive: true });
    const indexFile = `${webRoot}/index.html`;
    if (!fs.existsSync(indexFile)) {
      fs.writeFileSync(
        indexFile,
        `<h1>${cleanDomain} is live on Horeki c-Panel!</h1><p>Root: ${webRoot}</p>`
      );
    }

    const vhost = proxyPort
      ? `server {\n    listen 80;\n    server_name ${cleanDomain};\n    location / {\n        proxy_pass http://127.0.0.1:${Number(proxyPort)};\n        proxy_set_header Host $host;\n        proxy_set_header X-Real-IP $remote_addr;\n    }\n}\n`
      : `server {\n    listen 80;\n    server_name ${cleanDomain};\n    root ${webRoot};\n    index index.html index.php;\n    location / {\n        try_files $uri $uri/ /index.html;\n    }\n}\n`;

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

app.listen(PORT, '127.0.0.1', () => {
  console.log(`Horeki Backend Agent listening on 127.0.0.1:${PORT}`);
});