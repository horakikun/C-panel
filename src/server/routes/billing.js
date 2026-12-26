import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { applySubUserCgroupQuotas } from '../lib/cgroups.js';

const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function registerBillingRoutes(app, { requireAuth, loadState, saveState, hashPasswordScrypt, DATA_DIR }) {
  // ── Admin-Only Billing API Key Management ──
  app.get('/api/billing/keys', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const state = loadState();
    res.json({
      ok: true,
      keys: (state.billingKeys || []).map(({ id, name, prefix, createdAt, lastUsedAt }) => ({
        id,
        name,
        prefix,
        createdAt,
        lastUsedAt,
      })),
    });
  });

  app.post('/api/billing/keys', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const name = String(req.body?.name || 'FOSSBilling / WHMCS').trim().slice(0, 60);
    const plainKey = `hkb_${crypto.randomBytes(24).toString('hex')}`;
    const hash = crypto.createHash('sha256').update(plainKey).digest('hex');

    const record = {
      id: crypto.randomUUID(),
      name,
      prefix: `${plainKey.slice(0, 10)}…${plainKey.slice(-4)}`,
      hash,
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
    };
    const state = loadState();
    if (!Array.isArray(state.billingKeys)) state.billingKeys = [];
    state.billingKeys.unshift(record);
    saveState(state);

    res.status(201).json({
      ok: true,
      key: { id: record.id, name: record.name, prefix: record.prefix, createdAt: record.createdAt },
      plainKey,
    });
  });

  app.delete('/api/billing/keys/:id', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const state = loadState();
    state.billingKeys = (state.billingKeys || []).filter((k) => k.id !== req.params.id);
    saveState(state);
    res.json({ ok: true });
  });

  // ── X-Horeki-Api-Key Authentication Middleware ──
  function requireBillingKey(req, res, next) {
    const rawKey = String(req.get('x-horeki-api-key') || '').trim();
    if (!rawKey) {
      return res.status(401).json({ error: 'Missing X-Horeki-Api-Key header' });
    }
    const state = loadState();
    const keys = Array.isArray(state.billingKeys) ? state.billingKeys : [];
    const actualBuf = crypto.createHash('sha256').update(rawKey).digest();

    let matched = null;
    for (const k of keys) {
      if (!k?.hash || !/^[a-f0-9]{64}$/i.test(k.hash)) continue;
      const expBuf = Buffer.from(k.hash, 'hex');
      if (actualBuf.length === expBuf.length && crypto.timingSafeEqual(actualBuf, expBuf)) {
        matched = k;
        break;
      }
    }
    if (!matched) {
      return res.status(401).json({ error: 'Invalid X-Horeki-Api-Key' });
    }
    matched.lastUsedAt = new Date().toISOString();
    saveState(state);
    next();
  }

  function toggleTenantVhosts(domains, suspend) {
    if (!fs.existsSync('/etc/nginx')) return;
    let changed = false;
    for (const domName of domains) {
      if (!DOMAIN_RE.test(domName)) continue;
      const avail = `/etc/nginx/sites-available/${domName}.conf`;
      const enabled = `/etc/nginx/sites-enabled/${domName}.conf`;
      try {
        if (suspend && fs.existsSync(enabled)) {
          fs.unlinkSync(enabled);
          changed = true;
        } else if (!suspend && fs.existsSync(avail) && !fs.existsSync(enabled)) {
          fs.symlinkSync(avail, enabled);
          changed = true;
        }
      } catch { /* ignore */ }
    }
    if (changed) {
      try {
        execFileSync('nginx', ['-t'], { timeout: 5000 });
        execFileSync('systemctl', ['reload', 'nginx'], { timeout: 5000 });
      } catch { /* ignore */ }
    }
  }

  // ── 1. POST /api/v1/billing/provision ──
  app.post('/api/v1/billing/provision', requireBillingKey, (req, res) => {
    const b = req.body || {};
    const username = String(b.username || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 24);
    const password = String(b.password || crypto.randomBytes(12).toString('hex')).trim();
    const email = String(b.email || `${username}@tenant.local`).trim().slice(0, 80);
    const domain = b.domain ? String(b.domain).trim().toLowerCase() : '';

    if (!username || username.length < 3 || ['root', 'admin', 'horeki', 'www-data'].includes(username)) {
      return res.status(400).json({ error: 'Valid non-reserved username (3-24 chars) required' });
    }
    if (domain && !DOMAIN_RE.test(domain)) {
      return res.status(400).json({ error: 'Invalid primary domain name' });
    }

    const state = loadState();
    if (!Array.isArray(state.subUsers)) state.subUsers = [];
    if (state.subUsers.some((u) => u.username === username)) {
      return res.status(409).json({ error: `Tenant '${username}' already exists` });
    }

    const q = b.quotas || {};
    const workspaceDir = b.workspaceDir ? String(b.workspaceDir) : `/var/www/tenants/${username}`;
    const quotas = {
      cpuPct: Math.max(5, Math.min(100, Number(q.cpuPct) || 25)),
      ramMB: Math.max(128, Math.min(65536, Number(q.ramMB) || 512)),
      diskMB: Math.max(256, Math.min(1048576, Number(q.diskMB) || 5120)),
      inodeLimit: Math.max(1000, Math.min(5000000, Number(q.inodeLimit) || 50000)),
      tasksMax: Math.max(32, Math.min(4096, Number(q.tasksMax) || 256)),
      maxSites: Math.max(1, Math.min(100, Number(q.maxSites) || 3)),
      maxDbs: Math.max(0, Math.min(100, Number(q.maxDbs) || 3)),
    };

    const scopedDomains = domain ? [domain] : [];
    const scopedDatabases = [];

    // Provision Linux sandbox user + workspace dir (non-fatal in container/non-root tests)
    let linuxProvisioned = false;
    const linuxUser = `hk_${username}`;
    try {
      fs.mkdirSync(workspaceDir, { recursive: true, mode: 0o750 });
      const check = spawnSync('id', ['-u', linuxUser], { encoding: 'utf8' });
      if (check.status !== 0) {
        spawnSync('useradd', ['-m', '-d', workspaceDir, '-s', '/usr/sbin/nologin', linuxUser], { timeout: 6000 });
      }
      spawnSync('chown', ['-R', `${linuxUser}:${linuxUser}`, workspaceDir], { timeout: 6000 });
      linuxProvisioned = spawnSync('id', ['-u', linuxUser]).status === 0;
    } catch { /* non-root test mode */ }

    // Create primary domain record & Nginx vhost
    if (domain) {
      const webRoot = path.join(workspaceDir, domain);
      try {
        fs.mkdirSync(webRoot, { recursive: true, mode: 0o755 });
        const idxFile = path.join(webRoot, 'index.html');
        if (!fs.existsSync(idxFile)) {
          fs.writeFileSync(idxFile, `<h1>${domain} provisioned by Horeki</h1>`);
        }
        if (fs.existsSync('/etc/nginx')) {
          const vhost = `server {\n    listen 80;\n    server_name ${domain} www.${domain};\n    root ${webRoot};\n    index index.php index.html;\n    location / { try_files $uri $uri/ /index.html; }\n}\n`;
          const avail = `/etc/nginx/sites-available/${domain}.conf`;
          const enabled = `/etc/nginx/sites-enabled/${domain}.conf`;
          fs.writeFileSync(avail, vhost, 'utf8');
          if (!fs.existsSync(enabled)) fs.symlinkSync(avail, enabled);
          execFileSync('nginx', ['-t'], { timeout: 5000 });
          execFileSync('systemctl', ['reload', 'nginx'], { timeout: 5000 });
        }
      } catch { /* ignore if non-root */ }
      if (!Array.isArray(state.domains)) state.domains = [];
      state.domains.push({
        id: crypto.randomUUID(),
        domain,
        root: webRoot,
        phpVersion: String(b.phpVersion || '8.3'),
        ssl: false,
        status: 'active',
        owner: username,
        createdAt: new Date().toISOString(),
      });
    }

    // Auto-create primary database if requested (default true)
    if (b.createDb !== false) {
      const dbName = `${username}_db`.replace(/[^a-z0-9_]/g, '_').slice(0, 48);
      scopedDatabases.push(dbName);
      if (!Array.isArray(state.databases)) state.databases = [];
      if (!state.databases.some((d) => d.name === dbName)) {
        const dbDir = path.join(DATA_DIR, 'databases');
        try {
          fs.mkdirSync(dbDir, { recursive: true, mode: 0o700 });
          fs.writeFileSync(path.join(dbDir, `${dbName}.sqlite`), '');
        } catch { /* ignore */ }
        state.databases.unshift({
          id: crypto.randomUUID(),
          name: dbName,
          kind: 'MariaDB 10.11',
          backend: 'sqlite',
          charset: 'utf8mb4_unicode_ci',
          size: 0.05,
          status: 'running',
          owner: username,
          users: [{ name: `${username}_u`.slice(0, 30), privileges: ['ALL PRIVILEGES'] }],
          tables: [],
          hosts: ['localhost'],
          createdAt: new Date().toISOString(),
        });
      }
    }

    const subUser = {
      id: crypto.randomUUID(),
      username,
      displayName: String(b.displayName || username).trim().slice(0, 40),
      email,
      passwordHash: hashPasswordScrypt(password),
      status: 'active',
      workspaceDir,
      scopedDomains,
      scopedDatabases,
      allowedModules: Array.isArray(b.allowedModules) && b.allowedModules.length
        ? b.allowedModules.map(String)
        : ['overview', 'domains', 'databases', 'files', 'ssl', 'backups', 'email', 'cloudflare'],
      terminalPolicy: b.terminalPolicy === 'jailed' ? 'jailed' : 'disabled',
      quotas,
      panelTitle: String(b.panelTitle || `${username} Cloud`).trim().slice(0, 40),
      accentColor: '#8b5cf6',
      linuxProvisioned,
      createdAt: new Date().toISOString(),
    };

    state.subUsers.unshift(subUser);
    saveState(state);
    const cgroup = applySubUserCgroupQuotas(subUser);

    const { passwordHash, ...safeUser } = subUser;
    res.status(201).json({ ok: true, tenant: safeUser, cgroup });
  });

  // ── 2. POST /api/v1/billing/suspend & /unsuspend ──
  function handleSuspend(suspend) {
    return (req, res) => {
      const username = String(req.body?.username || '').trim().toLowerCase();
      if (!username) return res.status(400).json({ error: 'username required' });
      const state = loadState();
      const sub = (state.subUsers || []).find((u) => u.username === username || u.id === req.body?.id);
      if (!sub) return res.status(404).json({ error: 'Tenant not found' });

      sub.status = suspend ? 'suspended' : 'active';
      const tenantDomains = (state.domains || [])
        .filter((d) => d.owner === sub.username || (sub.scopedDomains || []).includes(d.domain))
        .map((d) => {
          d.status = suspend ? 'suspended' : 'active';
          return d.domain;
        });

      if (suspend && state.sessions) {
        for (const [tok, sess] of Object.entries(state.sessions)) {
          if (sess?.role === 'subuser' && sess.username === sub.username) delete state.sessions[tok];
        }
      }
      toggleTenantVhosts(tenantDomains, suspend);
      saveState(state);
      res.json({ ok: true, username: sub.username, status: sub.status, affectedDomains: tenantDomains });
    };
  }

  app.post('/api/v1/billing/suspend', requireBillingKey, handleSuspend(true));
  app.post('/api/v1/billing/unsuspend', requireBillingKey, handleSuspend(false));

  // ── 3. POST /api/v1/billing/upgrade ──
  app.post('/api/v1/billing/upgrade', requireBillingKey, (req, res) => {
    const b = req.body || {};
    const username = String(b.username || '').trim().toLowerCase();
    if (!username) return res.status(400).json({ error: 'username required' });
    const state = loadState();
    const sub = (state.subUsers || []).find((u) => u.username === username || u.id === b.id);
    if (!sub) return res.status(404).json({ error: 'Tenant not found' });

    const q = b.quotas || {};
    sub.quotas = {
      cpuPct: Math.max(5, Math.min(100, Number(q.cpuPct ?? sub.quotas?.cpuPct) || 25)),
      ramMB: Math.max(128, Math.min(65536, Number(q.ramMB ?? sub.quotas?.ramMB) || 512)),
      diskMB: Math.max(256, Math.min(1048576, Number(q.diskMB ?? sub.quotas?.diskMB) || 5120)),
      inodeLimit: Math.max(1000, Math.min(5000000, Number(q.inodeLimit ?? sub.quotas?.inodeLimit) || 50000)),
      tasksMax: Math.max(32, Math.min(4096, Number(q.tasksMax ?? sub.quotas?.tasksMax) || 256)),
      maxSites: Math.max(1, Math.min(100, Number(q.maxSites ?? sub.quotas?.maxSites) || 3)),
      maxDbs: Math.max(0, Math.min(100, Number(q.maxDbs ?? sub.quotas?.maxDbs) || 3)),
    };
    if (state.sessions) {
      for (const sess of Object.values(state.sessions)) {
        if (sess?.role === 'subuser' && sess.username === sub.username) {
          sess.quotas = sub.quotas;
        }
      }
    }
    saveState(state);
    const cgroup = applySubUserCgroupQuotas(sub);
    res.json({ ok: true, username: sub.username, quotas: sub.quotas, cgroup });
  });

  // ── 4. DELETE /api/v1/billing/terminate ──
  app.delete('/api/v1/billing/terminate', requireBillingKey, (req, res) => {
    const username = String(req.body?.username || req.query?.username || '').trim().toLowerCase();
    if (!username) return res.status(400).json({ error: 'username required' });
    const state = loadState();
    const idx = (state.subUsers || []).findIndex((u) => u.username === username || u.id === req.body?.id);
    if (idx === -1) return res.status(404).json({ error: 'Tenant not found' });

    const [sub] = state.subUsers.splice(idx, 1);
    const tenantDomains = (state.domains || []).filter(
      (d) => d.owner === sub.username || (sub.scopedDomains || []).includes(d.domain)
    );

    let archivePath = null;
    if (req.body?.archiveBackup !== false && sub.workspaceDir && fs.existsSync(sub.workspaceDir)) {
      try {
        const backupsDir = path.join(DATA_DIR, 'backups');
        fs.mkdirSync(backupsDir, { recursive: true, mode: 0o700 });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        archivePath = path.join(backupsDir, `terminated-${sub.username}-${stamp}.tar.gz`);
        execFileSync('tar', ['-czf', archivePath, '--ignore-failed-read', sub.workspaceDir], { timeout: 120000 });
      } catch { archivePath = null; }
    }

    toggleTenantVhosts(tenantDomains.map((d) => d.domain), true);
    if (fs.existsSync('/etc/nginx')) {
      for (const d of tenantDomains) {
        try { fs.unlinkSync(`/etc/nginx/sites-available/${d.domain}.conf`); } catch { /* ignore */ }
      }
    }
    state.domains = (state.domains || []).filter((d) => d.owner !== sub.username);
    state.databases = (state.databases || []).filter((db) => db.owner !== sub.username);

    if (state.sessions) {
      for (const [tok, sess] of Object.entries(state.sessions)) {
        if (sess?.role === 'subuser' && sess.username === sub.username) delete state.sessions[tok];
      }
    }
    try { spawnSync('userdel', [`hk_${sub.username}`], { timeout: 5000 }); } catch { /* ignore */ }

    saveState(state);
    res.json({ ok: true, terminated: sub.username, archivePath });
  });
}
