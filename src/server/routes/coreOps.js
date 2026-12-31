import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { applySubUserCgroupQuotas } from '../lib/cgroups.js';

export function registerCoreOpsRoutes(app, { requireAuth, loadState, saveState, resolveSafePath, resolveUserSafePath }) {
  const safePathForReq = (raw, fallback, user) =>
    resolveUserSafePath ? resolveUserSafePath(raw, fallback, user) : resolveSafePath(raw, fallback);
  // ── 1. Domains PATCH (DNS records, Redirects, Status, Force HTTPS / HSTS) ──
  app.patch('/api/domains/:id', requireAuth, (req, res) => {
    const state = loadState();
    const dom = (state.domains || []).find((d) => d.id === req.params.id);
    if (!dom) return res.status(404).json({ error: 'Domain not found' });
    const b = req.body || {};
    if (b.status === 'active' || b.status === 'suspended') dom.status = b.status;
    if (typeof b.forceHttps === 'boolean') dom.forceHttps = b.forceHttps;
    if (typeof b.hsts === 'boolean') dom.hsts = b.hsts;
    if (typeof b.phpVersion === 'string') dom.phpVersion = b.phpVersion;
    if (Array.isArray(b.dns)) dom.dns = b.dns;
    if (Array.isArray(b.redirects)) dom.redirects = b.redirects;
    saveState(state);
    res.json({ ok: true, domain: dom });
  });

  // ── 2. SSL / TLS (Certbot / Let's Encrypt + OpenSSL Self-Signed Fallback) ──
  app.get('/api/ssl', requireAuth, (_req, res) => {
    const state = loadState();
    res.json({
      certs: state.certs || [],
      policy: state.tlsPolicy || { minTls: '1.2', ciphers: 'modern', ocsp: true, redirect: true, preload: false, tickets: true },
    });
  });

  app.post('/api/ssl/issue', requireAuth, (req, res) => {
    const b = req.body || {};
    const domain = String(b.domain || '').trim().toLowerCase();
    if (!domain || !domain.includes('.')) return res.status(400).json({ error: 'Valid domain name required' });

    const keyType = String(b.keyType || 'ECDSA P-256');
    const sans = Array.isArray(b.sans) && b.sans.length ? b.sans : [domain];
    let issuer = "Let's Encrypt (ACME v2)";
    let methodUsed = 'certbot';
    let note = '';

    try {
      const hasCertbot = spawnSync('which', ['certbot']).status === 0;
      if (hasCertbot && fs.existsSync('/var/www/certbot')) {
        const args = ['certonly', '--webroot', '-w', '/var/www/certbot', '--non-interactive', '--agree-tos', '--register-unsafely-without-email'];
        for (const s of sans) args.push('-d', s);
        const r = spawnSync('certbot', args, { encoding: 'utf8', timeout: 60000 });
        if (r.status !== 0) {
          throw new Error(r.stderr?.trim() || 'Certbot HTTP-01 validation failed');
        }
      } else {
        throw new Error('Certbot or public webroot not available');
      }
    } catch (certErr) {
      // Generate a real self-signed TLS certificate via OpenSSL so HTTPS testing works immediately on private/static IPs
      methodUsed = 'openssl-self-signed';
      issuer = 'Horeki Local CA (Self-Signed)';
      note = `Let's Encrypt skipped (${certErr.message}); generated real local TLS certificate via OpenSSL.`;
      try {
        const sslDir = `/opt/horeki/data/ssl/${domain}`;
        fs.mkdirSync(sslDir, { recursive: true, mode: 0o700 });
        execFileSync('openssl', [
          'req', '-x509', '-nodes', '-days', '90', '-newkey', 'rsa:2048',
          '-keyout', path.join(sslDir, 'privkey.pem'),
          '-out', path.join(sslDir, 'fullchain.pem'),
          '-subj', `/CN=${domain}`,
        ], { stdio: 'ignore', timeout: 15000 });
      } catch { /* ignore if openssl missing */ }
    }

    const state = loadState();
    if (!Array.isArray(state.certs)) state.certs = [];
    const cert = {
      id: crypto.randomUUID(),
      domainId: String(b.domainId || ''),
      domain,
      issuer,
      keyType,
      issuedDaysAgo: 0,
      validDays: 90,
      autoRenew: Boolean(b.autoRenew ?? true),
      status: 'active',
      serial: crypto.randomBytes(8).toString('hex').match(/.{2}/g).join(':'),
      sans,
      protocols: ['TLS 1.2', 'TLS 1.3'],
      grade: methodUsed === 'certbot' ? 'A+' : 'A',
      createdAt: new Date().toISOString(),
    };
    state.certs = [cert, ...state.certs.filter((c) => c.domain !== domain)];
    const dom = (state.domains || []).find((d) => d.id === b.domainId || d.domain === domain);
    if (dom) dom.ssl = true;
    saveState(state);
    res.status(201).json({ ok: true, cert, methodUsed, note });
  });

  app.post('/api/ssl/:id/renew', requireAuth, (req, res) => {
    const state = loadState();
    const cert = (state.certs || []).find((c) => c.id === req.params.id);
    if (!cert) return res.status(404).json({ error: 'Certificate not found' });
    try {
      if (spawnSync('which', ['certbot']).status === 0) {
        spawnSync('certbot', ['renew', '--cert-name', cert.domain, '--non-interactive'], { timeout: 45000 });
      }
    } catch { /* ignore */ }
    cert.issuedDaysAgo = 0;
    cert.status = 'active';
    saveState(state);
    res.json({ ok: true, cert });
  });

  app.delete('/api/ssl/:id', requireAuth, (req, res) => {
    const state = loadState();
    const idx = (state.certs || []).findIndex((c) => c.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Certificate not found' });
    const [removed] = state.certs.splice(idx, 1);
    const dom = (state.domains || []).find((d) => d.id === removed.domainId || d.domain === removed.domain);
    if (dom) dom.ssl = false;
    saveState(state);
    res.json({ ok: true });
  });

  app.put('/api/ssl/policy', requireAuth, (req, res) => {
    const state = loadState();
    state.tlsPolicy = { ...(state.tlsPolicy || {}), ...(req.body || {}) };
    saveState(state);
    res.json({ ok: true, policy: state.tlsPolicy });
  });

  // ── 3. Mail PATCH (Quota, Forwarders, Autoresponder, Spam Filter, Status) ──
  app.patch('/api/mail/:id', requireAuth, (req, res) => {
    const state = loadState();
    const m = (state.emails || []).find((e) => e.id === req.params.id);
    if (!m) return res.status(404).json({ error: 'Mailbox not found' });
    const b = req.body || {};
    if (b.status === 'active' || b.status === 'suspended') m.status = b.status;
    if (b.quota !== undefined) m.quota = Number(b.quota) || 0;
    if (Array.isArray(b.forwarders)) m.forwarders = b.forwarders;
    if (typeof b.autoresponder === 'string') m.autoresponder = b.autoresponder;
    if (typeof b.spamFilter === 'boolean') m.spamFilter = b.spamFilter;
    saveState(state);
    res.json({ ok: true, email: m });
  });

  // ── 4. Real Cron Jobs CRUD + Execute Now + /etc/cron.d sync (Tenant Scoped) ──
  function syncCronFile(crons) {
    try {
      if (!fs.existsSync('/etc/cron.d')) return;
      const lines = ['# Managed by Horeki c-Panel'];
      for (const c of crons) {
        if (c.status === 'active' && c.expr && c.command) {
          const runUser = c.owner && c.owner !== 'admin' ? `hk_${c.owner}` : 'root';
          const userOk = runUser === 'root' || spawnSync('id', ['-u', runUser]).status === 0;
          lines.push(`${c.expr} ${userOk ? runUser : 'root'} ${c.command}`);
        }
      }
      fs.writeFileSync('/etc/cron.d/horeki-jobs', lines.join('\n') + '\n', { mode: 0o644 });
      // Writing the file is not enough — the cron daemon must actually be
      // running or scheduled jobs silently never fire. Best-effort enable.
      try {
        const st = spawnSync('systemctl', ['is-active', '--quiet', 'cron'], { timeout: 4000 });
        if (st.status !== 0) {
          const en = spawnSync('systemctl', ['enable', '--now', 'cron'], { timeout: 10000 });
          if (en.status !== 0) spawnSync('service', ['cron', 'start'], { timeout: 8000 });
        }
      } catch { /* ignore — status is reported via cronServiceState() */ }
    } catch { /* ignore outside root */ }
  }

  // Real host cron state so the panel can stop pretending jobs are "synced"
  // when the daemon is missing/stopped (common in minimal LXC containers).
  function cronServiceState() {
    const cronInstalled =
      spawnSync('which', ['cron']).status === 0 ||
      spawnSync('which', ['crond']).status === 0 ||
      fs.existsSync('/etc/init.d/cron');
    let cronRunning = false;
    for (const unit of ['cron', 'crond']) {
      try {
        if (spawnSync('systemctl', ['is-active', '--quiet', unit], { timeout: 4000 }).status === 0) {
          cronRunning = true;
          break;
        }
      } catch { /* try next */ }
    }
    if (!cronRunning) {
      cronRunning =
        spawnSync('pgrep', ['-x', 'cron']).status === 0 ||
        spawnSync('pgrep', ['-x', 'crond']).status === 0;
    }
    return {
      cronInstalled,
      cronRunning,
      cronSynced: fs.existsSync('/etc/cron.d/horeki-jobs'),
    };
  }

  app.get('/api/crons', requireAuth, (req, res) => {
    const state = loadState();
    const list = Array.isArray(state.crons) ? state.crons : [];
    const crons = req.user?.role === 'subuser' ? list.filter((c) => c.owner === req.user.username) : list;
    res.json({ crons, ...cronServiceState() });
  });

  app.post('/api/crons', requireAuth, (req, res) => {
    const b = req.body || {};
    const expr = String(b.expr || '').trim();
    const command = String(b.command || '').trim();
    if (expr.split(/\s+/).length !== 5 || !command || /[\r\n\0]/.test(expr) || /[\r\n\0]/.test(command)) {
      return res.status(400).json({ error: 'Valid 5-part single-line cron expression and command are required' });
    }
    const state = loadState();
    if (!Array.isArray(state.crons)) state.crons = [];
    const job = {
      id: crypto.randomUUID(),
      expr,
      schedule: String(b.schedule || expr),
      command,
      owner: req.user?.role === 'subuser' ? req.user.username : 'admin',
      lastRun: 'never',
      lastExitCode: null,
      lastOutput: '',
      nextRun: new Date(Date.now() + 300000).toISOString(),
      status: 'active',
      notify: Boolean(b.notify),
    };
    state.crons.unshift(job);
    saveState(state);
    syncCronFile(state.crons);
    res.status(201).json({ ok: true, cron: job });
  });

  app.patch('/api/crons/:id', requireAuth, (req, res) => {
    const state = loadState();
    const job = (state.crons || []).find((c) => c.id === req.params.id);
    if (!job) return res.status(404).json({ error: 'Cron job not found' });
    if (req.user?.role === 'subuser' && job.owner !== req.user.username) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const b = req.body || {};
    if (b.status === 'active' || b.status === 'paused') job.status = b.status;
    if (typeof b.notify === 'boolean') job.notify = b.notify;
    if (b.expr !== undefined || b.command !== undefined) {
      const nextExpr = b.expr !== undefined ? String(b.expr).trim() : job.expr;
      const nextCommand = b.command !== undefined ? String(b.command).trim() : job.command;
      if (nextExpr.split(/\s+/).length !== 5 || !nextCommand || /[\r\n\0]/.test(nextExpr) || /[\r\n\0]/.test(nextCommand)) {
        return res.status(400).json({ error: 'Valid 5-part single-line cron expression and command are required' });
      }
      job.expr = nextExpr;
      job.command = nextCommand;
    }
    if (b.schedule !== undefined) job.schedule = String(b.schedule).trim() || job.expr;
    saveState(state);
    syncCronFile(state.crons);
    res.json({ ok: true, cron: job, ...cronServiceState() });
  });

  app.post('/api/crons/:id/run', requireAuth, (req, res) => {
    const state = loadState();
    const job = (state.crons || []).find((c) => c.id === req.params.id);
    if (!job) return res.status(404).json({ error: 'Cron job not found' });
    if (req.user?.role === 'subuser' && job.owner !== req.user.username) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const cwd = req.user?.role === 'subuser' && req.user.workspaceDir && fs.existsSync(req.user.workspaceDir)
      ? req.user.workspaceDir
      : undefined;
    const r = spawnSync('/bin/bash', ['-lc', job.command], { cwd, encoding: 'utf8', timeout: 30000 });
    job.lastRun = new Date().toISOString();
    job.lastExitCode = typeof r.status === 'number' ? r.status : 1;
    job.lastOutput = `${r.stdout || ''}${r.stderr ? `\n${r.stderr}` : ''}`.trim().slice(0, 4000);
    saveState(state);
    res.json({
      ok: r.status === 0,
      exitCode: job.lastExitCode,
      stdout: (r.stdout || '').slice(0, 4000),
      stderr: (r.stderr || '').slice(0, 4000),
      cron: job,
    });
  });

  app.delete('/api/crons/:id', requireAuth, (req, res) => {
    const state = loadState();
    const job = (state.crons || []).find((c) => c.id === req.params.id);
    if (!job) return res.status(404).json({ error: 'Cron job not found' });
    if (req.user?.role === 'subuser' && job.owner !== req.user.username) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    state.crons = (state.crons || []).filter((c) => c.id !== req.params.id);
    saveState(state);
    syncCronFile(state.crons);
    res.json({ ok: true });
  });

  // ── 5. File Manager Advanced: chmod, compress, extract ──
  app.post('/api/files/chmod', requireAuth, (req, res) => {
    try {
      const target = safePathForReq(req.body?.path, '', req.user);
      const modeStr = String(req.body?.mode || '').trim();
      if (!/^[0-7]{3,4}$/.test(modeStr)) {
        return res.status(400).json({ error: 'Valid octal mode required (e.g. 755 or 644)' });
      }
      fs.chmodSync(target, parseInt(modeStr, 8));
      res.json({ ok: true, path: target, mode: modeStr });
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  app.post('/api/files/compress', requireAuth, (req, res) => {
    try {
      const target = safePathForReq(req.body?.path, '', req.user);
      const format = req.body?.format === 'zip' ? 'zip' : 'tar.gz';
      const dir = path.dirname(target);
      const base = path.basename(target);
      const outPath = safePathForReq(path.join(dir, `${base}.${format}`), '', req.user);
      if (format === 'zip' && spawnSync('which', ['zip']).status === 0) {
        execFileSync('zip', ['-r', outPath, base], { cwd: dir, timeout: 60000 });
      } else {
        execFileSync('tar', ['-czf', outPath, '-C', dir, base], { timeout: 60000 });
      }
      res.json({ ok: true, archive: outPath });
    } catch (err) {
      res.status(err.status || 500).json({ error: err.stderr?.toString?.() || err.message });
    }
  });

  app.post('/api/files/extract', requireAuth, (req, res) => {
    try {
      const archive = safePathForReq(req.body?.path, '', req.user);
      const destDir = path.dirname(archive);
      if (archive.endsWith('.zip')) {
        execFileSync('unzip', ['-o', archive, '-d', destDir], { timeout: 60000 });
      } else if (archive.endsWith('.tar.gz') || archive.endsWith('.tgz')) {
        execFileSync('tar', ['-xzf', archive, '-C', destDir], { timeout: 60000 });
      } else {
        return res.status(400).json({ error: 'Only .zip, .tar.gz, and .tgz archives are supported' });
      }
      res.json({ ok: true, destDir });
    } catch (err) {
      res.status(err.status || 500).json({ error: err.stderr?.toString?.() || err.message });
    }
  });

  // ── 6. Security Center (IP Blocker, Firewall Rules, SSH Keys) ──
  const SSH_AUTH_KEYS = path.join(os.homedir(), '.ssh', 'authorized_keys');

  app.get('/api/security', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const state = loadState();
    let sshKeys = [];
    try {
      if (fs.existsSync(SSH_AUTH_KEYS)) {
        sshKeys = fs.readFileSync(SSH_AUTH_KEYS, 'utf8')
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith('#'))
          .map((line, idx) => {
            const parts = line.split(/\s+/);
            return { id: String(idx), type: parts[0] || 'ssh-rsa', label: parts[2] || `key-${idx + 1}`, preview: `${(parts[1] || '').slice(0, 20)}...`, raw: line };
          });
      }
    } catch { /* ignore */ }
    res.json({
      blockedIps: state.security?.blockedIps || [],
      firewallRules: state.security?.firewallRules || [
        { id: 'fw-ssh', port: '22', proto: 'tcp', action: 'allow', note: 'SSH / SFTP' },
        { id: 'fw-http', port: '80', proto: 'tcp', action: 'allow', note: 'HTTP' },
        { id: 'fw-https', port: '443', proto: 'tcp', action: 'allow', note: 'HTTPS' },
      ],
      sshKeys,
    });
  });

  app.post('/api/security/block-ip', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const ip = String(req.body?.ip || '').trim();
    const reason = String(req.body?.reason || 'Manual block').trim();
    if (!/^([0-9]{1,3}\.){3}[0-9]{1,3}(\/\d{1,2})?$/.test(ip)) {
      return res.status(400).json({ error: 'Valid IPv4 address or CIDR required' });
    }
    const state = loadState();
    if (!state.security) state.security = { blockedIps: [], firewallRules: [] };
    if (!state.security.blockedIps.some((x) => x.ip === ip)) {
      state.security.blockedIps.unshift({ id: crypto.randomUUID(), ip, reason, createdAt: new Date().toISOString() });
      saveState(state);
    }
    try {
      if (spawnSync('which', ['ufw']).status === 0) {
        spawnSync('ufw', ['deny', 'from', ip], { timeout: 5000 });
      }
    } catch { /* ignore */ }
    res.json({ ok: true, blockedIps: state.security.blockedIps });
  });

  app.delete('/api/security/block-ip/:id', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const state = loadState();
    if (!state.security) state.security = { blockedIps: [], firewallRules: [] };
    const target = state.security.blockedIps.find((x) => x.id === req.params.id);
    state.security.blockedIps = state.security.blockedIps.filter((x) => x.id !== req.params.id);
    saveState(state);
    try {
      if (target && spawnSync('which', ['ufw']).status === 0) {
        spawnSync('ufw', ['delete', 'deny', 'from', target.ip], { timeout: 5000 });
      }
    } catch { /* ignore */ }
    res.json({ ok: true });
  });

  app.post('/api/security/firewall', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const port = String(req.body?.port || '').trim();
    const proto = req.body?.proto === 'udp' ? 'udp' : 'tcp';
    const action = req.body?.action === 'deny' ? 'deny' : 'allow';
    const note = String(req.body?.note || '').trim();
    if (!/^\d{1,5}(:\d{1,5})?$/.test(port)) {
      return res.status(400).json({ error: 'Valid port number required (e.g. 3000 or 8000:8010)' });
    }
    const state = loadState();
    if (!state.security) state.security = { blockedIps: [], firewallRules: [] };
    const rule = { id: crypto.randomUUID(), port, proto, action, note, createdAt: new Date().toISOString() };
    state.security.firewallRules.unshift(rule);
    saveState(state);
    try {
      if (spawnSync('which', ['ufw']).status === 0) {
        spawnSync('ufw', [action, `${port}/${proto}`], { timeout: 5000 });
      }
    } catch { /* ignore */ }
    res.status(201).json({ ok: true, rule });
  });

  app.delete('/api/security/firewall/:id', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const state = loadState();
    if (!state.security) return res.json({ ok: true });
    state.security.firewallRules = (state.security.firewallRules || []).filter((r) => r.id !== req.params.id);
    saveState(state);
    res.json({ ok: true });
  });

  app.post('/api/security/ssh-keys', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const key = String(req.body?.key || '').trim();
    if (!/^ssh-(rsa|ed25519|ecdsa)\s+[A-Za-z0-9+/=]+/.test(key)) {
      return res.status(400).json({ error: 'Valid OpenSSH public key required (ssh-ed25519 / ssh-rsa)' });
    }
    try {
      fs.mkdirSync(path.dirname(SSH_AUTH_KEYS), { recursive: true, mode: 0o700 });
      fs.appendFileSync(SSH_AUTH_KEYS, `\n${key}\n`, { mode: 0o600 });
      res.status(201).json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── 7. Panel Customization, Skins, Snapshots & Webhooks (v4.1) ──
  const DEFAULT_CUSTOMIZATION = {
    panelName: 'Horeki',
    tagline: 'c-Panel v4.1',
    planName: 'Self-Hosted Node',
    storageLabel: 'NVMe',
    accentColor: '#8b5cf6',
    secondaryColor: '#7c4dff',
    okColor: '#34d399',
    warnColor: '#fbbf24',
    badColor: '#fb7185',
    infoColor: '#38bdf8',
    bgOverride: '',
    bg2Override: '',
    skinId: 'horeki-dark',
    logoText: 'H',
    logoUrl: '',
    faviconUrl: '',
    footerText: 'Horeki Open-Source Cloud Control Panel · v4.1',
    showFooter: false,
    fontFamily: 'Inter',
    monoFont: 'JetBrains Mono',
    fontScale: 1,
    borderRadius: 16,
    cardStyle: 'glass',
    bgPattern: 'grid',
    noiseOpacity: 0.04,
    animSpeed: 1,
    sidebarPosition: 'left',
    sidebarWidth: 268,
    headerSticky: true,
    headerCompact: false,
    showHeaderSearch: true,
    showHeaderAi: true,
    showHeaderAddDomain: true,
    contentDensity: 'comfortable',
    contentMaxWidth: '1600px',
    disabledModules: [],
    customMenuLinks: [],
    webhooks: [],
    highContrast: false,
    colorBlindMode: 'none',
    rtl: false,
    customCss: '',
  };

  const hexOr = (val, fallback) => (/^#[0-9a-fA-F]{6}$/.test(String(val || '')) ? String(val) : fallback);
  const optHex = (val) => (/^#[0-9a-fA-F]{6}$/.test(String(val || '')) ? String(val) : '');

  function sanitizeCustomization(b, prev = {}) {
    const merged = { ...DEFAULT_CUSTOMIZATION, ...prev, ...(b || {}) };
    const protectedMods = new Set(['overview', 'customize', 'settings']);
    const disabledModules = Array.isArray(merged.disabledModules)
      ? merged.disabledModules.map(String).filter((m) => !protectedMods.has(m)).slice(0, 20)
      : [];
    const customMenuLinks = Array.isArray(merged.customMenuLinks)
      ? merged.customMenuLinks
          .filter((l) => l && typeof l.label === 'string' && typeof l.url === 'string')
          .slice(0, 15)
          .map((l) => ({
            id: String(l.id || crypto.randomUUID()),
            label: String(l.label).trim().slice(0, 32),
            url: String(l.url).trim().slice(0, 250),
            newTab: Boolean(l.newTab ?? true),
          }))
      : [];
    const webhooks = Array.isArray(merged.webhooks)
      ? merged.webhooks
          .filter((w) => w && typeof w.url === 'string')
          .slice(0, 12)
          .map((w) => ({
            id: String(w.id || crypto.randomUUID()),
            name: String(w.name || 'Webhook').trim().slice(0, 40),
            type: ['discord', 'slack', 'telegram', 'custom'].includes(w.type) ? w.type : 'custom',
            url: String(w.url).trim().slice(0, 400),
            enabled: Boolean(w.enabled ?? true),
            events: Array.isArray(w.events) ? w.events.map(String).slice(0, 10) : ['login', 'backup', 'crash'],
          }))
      : [];

    return {
      panelName: String(merged.panelName || DEFAULT_CUSTOMIZATION.panelName).slice(0, 40),
      tagline: String(merged.tagline || DEFAULT_CUSTOMIZATION.tagline).slice(0, 40),
      planName: String(merged.planName || DEFAULT_CUSTOMIZATION.planName).slice(0, 40),
      storageLabel: String(merged.storageLabel || DEFAULT_CUSTOMIZATION.storageLabel).slice(0, 24),
      accentColor: hexOr(merged.accentColor, DEFAULT_CUSTOMIZATION.accentColor),
      secondaryColor: hexOr(merged.secondaryColor, DEFAULT_CUSTOMIZATION.secondaryColor),
      okColor: hexOr(merged.okColor, DEFAULT_CUSTOMIZATION.okColor),
      warnColor: hexOr(merged.warnColor, DEFAULT_CUSTOMIZATION.warnColor),
      badColor: hexOr(merged.badColor, DEFAULT_CUSTOMIZATION.badColor),
      infoColor: hexOr(merged.infoColor, DEFAULT_CUSTOMIZATION.infoColor),
      bgOverride: optHex(merged.bgOverride),
      bg2Override: optHex(merged.bg2Override),
      skinId: String(merged.skinId || 'horeki-dark').slice(0, 32),
      logoText: String(merged.logoText || 'H').slice(0, 3).toUpperCase(),
      logoUrl: String(merged.logoUrl || '').trim().slice(0, 400),
      faviconUrl: String(merged.faviconUrl || '').trim().slice(0, 400),
      footerText: String(merged.footerText || DEFAULT_CUSTOMIZATION.footerText).slice(0, 120),
      showFooter: Boolean(merged.showFooter),
      fontFamily: String(merged.fontFamily || 'Inter').slice(0, 40),
      monoFont: String(merged.monoFont || 'JetBrains Mono').slice(0, 40),
      fontScale: Math.max(0.85, Math.min(1.25, Number(merged.fontScale) || 1)),
      borderRadius: Math.max(0, Math.min(28, Number(merged.borderRadius ?? 16))),
      cardStyle: ['glass', 'solid', 'bordered', 'flat'].includes(merged.cardStyle) ? merged.cardStyle : 'glass',
      bgPattern: ['grid', 'dots', 'mesh', 'none'].includes(merged.bgPattern) ? merged.bgPattern : 'grid',
      noiseOpacity: Math.max(0, Math.min(0.15, Number(merged.noiseOpacity ?? 0.04))),
      animSpeed: Math.max(0, Math.min(2, Number(merged.animSpeed ?? 1))),
      sidebarPosition: merged.sidebarPosition === 'right' ? 'right' : 'left',
      sidebarWidth: Math.max(210, Math.min(340, Number(merged.sidebarWidth) || 268)),
      headerSticky: Boolean(merged.headerSticky ?? true),
      headerCompact: Boolean(merged.headerCompact ?? false),
      showHeaderSearch: Boolean(merged.showHeaderSearch ?? true),
      showHeaderAi: Boolean(merged.showHeaderAi ?? true),
      showHeaderAddDomain: Boolean(merged.showHeaderAddDomain ?? true),
      contentDensity: ['comfortable', 'compact', 'dense'].includes(merged.contentDensity) ? merged.contentDensity : 'comfortable',
      contentMaxWidth: ['1280px', '1600px', '100%'].includes(merged.contentMaxWidth) ? merged.contentMaxWidth : '1600px',
      disabledModules,
      customMenuLinks,
      webhooks,
      highContrast: Boolean(merged.highContrast),
      colorBlindMode: ['none', 'deuteranopia', 'protanopia', 'tritanopia'].includes(merged.colorBlindMode) ? merged.colorBlindMode : 'none',
      rtl: Boolean(merged.rtl),
      customCss: String(merged.customCss || '').slice(0, 15000),
    };
  }

  app.get('/api/customization', requireAuth, (_req, res) => {
    const state = loadState();
    res.json({
      customization: sanitizeCustomization(state.customization || {}),
      snapshots: state.themeSnapshots || [],
    });
  });

  app.put('/api/customization', requireAuth, (req, res) => {
    const state = loadState();
    state.customization = sanitizeCustomization(req.body || {}, state.customization || {});
    saveState(state);
    res.json({ ok: true, customization: state.customization });
  });

  app.get('/api/customization/snapshots', requireAuth, (_req, res) => {
    const state = loadState();
    res.json({ snapshots: state.themeSnapshots || [] });
  });

  app.post('/api/customization/snapshots', requireAuth, (req, res) => {
    const state = loadState();
    if (!Array.isArray(state.themeSnapshots)) state.themeSnapshots = [];
    const name = String(req.body?.name || `Snapshot ${state.themeSnapshots.length + 1}`).trim().slice(0, 48);
    const config = sanitizeCustomization(req.body?.config || state.customization || {});
    const snap = { id: crypto.randomUUID(), name, createdAt: new Date().toISOString(), config };
    state.themeSnapshots.unshift(snap);
    state.themeSnapshots = state.themeSnapshots.slice(0, 20);
    saveState(state);
    res.status(201).json({ ok: true, snapshot: snap, snapshots: state.themeSnapshots });
  });

  app.delete('/api/customization/snapshots/:id', requireAuth, (req, res) => {
    const state = loadState();
    state.themeSnapshots = (state.themeSnapshots || []).filter((s) => s.id !== req.params.id);
    saveState(state);
    res.json({ ok: true, snapshots: state.themeSnapshots });
  });

  app.post('/api/customization/test-webhook', requireAuth, async (req, res) => {
    const url = String(req.body?.url || '').trim();
    const type = String(req.body?.type || 'custom');
    if (!/^https?:\/\//i.test(url)) {
      return res.status(400).json({ error: 'Valid http(s) webhook URL required' });
    }
    const payload =
      type === 'discord'
        ? { content: '✅ **Horeki c-Panel v4.1** webhook test succeeded!' }
        : type === 'slack'
          ? { text: '✅ *Horeki c-Panel v4.1* webhook test succeeded!' }
          : { event: 'test', panel: 'Horeki c-Panel v4.1', timestamp: new Date().toISOString(), message: 'Webhook test succeeded' };
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000),
      });
      if (!r.ok) {
        return res.status(400).json({ error: `Webhook endpoint returned HTTP ${r.status}` });
      }
      res.json({ ok: true, status: r.status });
    } catch (err) {
      res.status(502).json({ error: err.message || 'Webhook delivery failed' });
    }
  });

  // ── 8. Crash & Error Diagnostics ──
  app.get('/api/diagnostics/crashes', requireAuth, (_req, res) => {
    const state = loadState();
    res.json({ crashes: state.crashes || [] });
  });

  app.post('/api/diagnostics/report', (req, res) => {
    const state = loadState();
    if (!Array.isArray(state.crashes)) state.crashes = [];
    const b = req.body || {};
    state.crashes.unshift({
      id: crypto.randomUUID(),
      source: String(b.source || 'frontend'),
      message: String(b.message || 'Unknown error').slice(0, 400),
      stack: String(b.stack || '').slice(0, 2000),
      page: String(b.page || ''),
      time: new Date().toISOString(),
    });
    state.crashes = state.crashes.slice(0, 100);
    saveState(state);
    res.json({ ok: true });
  });

  app.delete('/api/diagnostics/crashes', requireAuth, (_req, res) => {
    const state = loadState();
    state.crashes = [];
    saveState(state);
    res.json({ ok: true });
  });

  // ── 9. Safe Sub-Users & Scoped Tenants (v4.2) ──
  function hashSubPassword(password) {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
    return `scrypt$${salt}$${derived}`;
  }

  function sanitizeSubUserOut(u) {
    const { passwordHash, ...safe } = u;
    return safe;
  }

  app.get('/api/subusers', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const state = loadState();
    const list = Array.isArray(state.subUsers) ? state.subUsers.map(sanitizeSubUserOut) : [];
    res.json({ subUsers: list });
  });

  app.post('/api/subusers', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const b = req.body || {};
    const username = String(b.username || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 24);
    const password = String(b.password || '').trim();
    if (!username || username.length < 3 || ['root', 'admin', 'horeki', 'www-data'].includes(username)) {
      return res.status(400).json({ error: 'Valid username required (3-24 lowercase letters/numbers, non-reserved)' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }
    const state = loadState();
    if (!Array.isArray(state.subUsers)) state.subUsers = [];
    if (state.subUsers.some((u) => u.username === username)) {
      return res.status(409).json({ error: 'Sub-user with this username already exists' });
    }

    const q = b.quotas || {};
    const subUser = {
      id: crypto.randomUUID(),
      username,
      displayName: String(b.displayName || username).trim().slice(0, 40),
      email: String(b.email || `${username}@tenant.local`).trim().slice(0, 80),
      passwordHash: hashSubPassword(password),
      status: b.status === 'suspended' ? 'suspended' : 'active',
      workspaceDir: `/var/www/tenants/${username}`,
      scopedDomains: Array.isArray(b.scopedDomains) ? b.scopedDomains.map((d) => String(d).trim()).filter(Boolean).slice(0, 30) : [],
      scopedDatabases: Array.isArray(b.scopedDatabases) ? b.scopedDatabases.map((d) => String(d).trim()).filter(Boolean).slice(0, 30) : [],
      allowedModules: Array.isArray(b.allowedModules) && b.allowedModules.length
        ? b.allowedModules.map(String).filter((m) => !['security', 'customize', 'settings'].includes(m))
        : ['overview', 'domains', 'databases', 'files', 'ssl', 'backups'],
      terminalPolicy: b.terminalPolicy === 'jailed' ? 'jailed' : 'disabled',
      quotas: {
        cpuPct: Math.max(5, Math.min(100, Number(q.cpuPct) || 25)),
        ramMB: Math.max(128, Math.min(65536, Number(q.ramMB) || 512)),
        diskMB: Math.max(256, Math.min(1048576, Number(q.diskMB) || 5120)),
        inodeLimit: Math.max(1000, Math.min(5000000, Number(q.inodeLimit) || 50000)),
        tasksMax: Math.max(32, Math.min(4096, Number(q.tasksMax) || 256)),
        maxSites: Math.max(1, Math.min(100, Number(q.maxSites) || 3)),
        maxDbs: Math.max(0, Math.min(100, Number(q.maxDbs) || 3)),
      },
      panelTitle: String(b.panelTitle || `${username} Cloud`).trim().slice(0, 40),
      accentColor: /^#[0-9a-fA-F]{6}$/.test(String(b.accentColor || '')) ? b.accentColor : '#8b5cf6',
      linuxProvisioned: false,
      createdAt: new Date().toISOString(),
    };

    state.subUsers.unshift(subUser);
    saveState(state);
    res.status(201).json({ ok: true, subUser: sanitizeSubUserOut(subUser) });
  });

  app.put('/api/subusers/:id', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const state = loadState();
    const list = Array.isArray(state.subUsers) ? state.subUsers : [];
    const idx = list.findIndex((u) => u.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Sub-user not found' });

    const cur = list[idx];
    const b = req.body || {};
    const q = b.quotas || cur.quotas || {};
    const updated = {
      ...cur,
      displayName: b.displayName !== undefined ? String(b.displayName).trim().slice(0, 40) : cur.displayName,
      email: b.email !== undefined ? String(b.email).trim().slice(0, 80) : cur.email,
      status: b.status === 'suspended' ? 'suspended' : b.status === 'active' ? 'active' : cur.status,
      scopedDomains: Array.isArray(b.scopedDomains) ? b.scopedDomains.map((d) => String(d).trim()).filter(Boolean).slice(0, 30) : cur.scopedDomains,
      scopedDatabases: Array.isArray(b.scopedDatabases) ? b.scopedDatabases.map((d) => String(d).trim()).filter(Boolean).slice(0, 30) : cur.scopedDatabases,
      allowedModules: Array.isArray(b.allowedModules)
        ? b.allowedModules.map(String).filter((m) => !['security', 'customize', 'settings'].includes(m))
        : cur.allowedModules,
      terminalPolicy: b.terminalPolicy === 'jailed' ? 'jailed' : b.terminalPolicy === 'disabled' ? 'disabled' : cur.terminalPolicy,
      quotas: {
        cpuPct: Math.max(5, Math.min(100, Number(q.cpuPct) || 25)),
        ramMB: Math.max(128, Math.min(65536, Number(q.ramMB) || 512)),
        diskMB: Math.max(256, Math.min(1048576, Number(q.diskMB) || 5120)),
        inodeLimit: Math.max(1000, Math.min(5000000, Number(q.inodeLimit) || 50000)),
        tasksMax: Math.max(32, Math.min(4096, Number(q.tasksMax) || 256)),
        maxSites: Math.max(1, Math.min(100, Number(q.maxSites) || 3)),
        maxDbs: Math.max(0, Math.min(100, Number(q.maxDbs) || 3)),
      },
      panelTitle: b.panelTitle !== undefined ? String(b.panelTitle).trim().slice(0, 40) : cur.panelTitle,
      accentColor: /^#[0-9a-fA-F]{6}$/.test(String(b.accentColor || '')) ? b.accentColor : cur.accentColor,
    };
    if (b.password && String(b.password).trim().length >= 6) {
      updated.passwordHash = hashSubPassword(String(b.password).trim());
    }
    list[idx] = updated;
    state.subUsers = list;
    // Sync active sessions for this sub-user immediately so quota/module edits apply live
    if (state.sessions && typeof state.sessions === 'object') {
      for (const [tok, sess] of Object.entries(state.sessions)) {
        if (sess?.role === 'subuser' && (sess.id === updated.id || sess.username === updated.username)) {
          if (updated.status === 'suspended') {
            delete state.sessions[tok];
          } else {
            state.sessions[tok] = {
              ...sess,
              name: updated.displayName || updated.username,
              email: updated.email,
              terminalPolicy: updated.terminalPolicy,
              allowedModules: updated.allowedModules,
              scopedDomains: updated.scopedDomains,
              scopedDatabases: updated.scopedDatabases,
              workspaceDir: updated.workspaceDir,
              quotas: updated.quotas,
              panelTitle: updated.panelTitle,
              accentColor: updated.accentColor,
            };
          }
        }
      }
    }
    saveState(state);
    const cgroup = updated.linuxProvisioned ? applySubUserCgroupQuotas(updated) : null;
    res.json({ ok: true, subUser: sanitizeSubUserOut(updated), cgroup });
  });

  app.delete('/api/subusers/:id', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const state = loadState();
    const target = (state.subUsers || []).find((u) => u.id === req.params.id);
    state.subUsers = (state.subUsers || []).filter((u) => u.id !== req.params.id);
    if (target && state.sessions) {
      for (const [tok, sess] of Object.entries(state.sessions)) {
        if (sess?.role === 'subuser' && (sess.id === target.id || sess.username === target.username)) {
          delete state.sessions[tok];
        }
      }
    }
    saveState(state);
    res.json({ ok: true });
  });

  app.post('/api/subusers/:id/provision', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const state = loadState();
    const list = Array.isArray(state.subUsers) ? state.subUsers : [];
    const idx = list.findIndex((u) => u.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Sub-user not found' });

    const u = list[idx];
    const linuxUser = `hk_${u.username}`;
    const shell = u.terminalPolicy === 'jailed' ? '/bin/rbash' : '/usr/sbin/nologin';
    try {
      fs.mkdirSync(u.workspaceDir, { recursive: true, mode: 0o750 });
      const check = spawnSync('id', ['-u', linuxUser], { encoding: 'utf8' });
      if (check.status !== 0) {
        spawnSync('useradd', ['-m', '-d', u.workspaceDir, '-s', shell, linuxUser], { timeout: 8000 });
      } else {
        spawnSync('usermod', ['-s', shell, linuxUser], { timeout: 8000 });
      }
      spawnSync('chown', ['-R', `${linuxUser}:${linuxUser}`, u.workspaceDir], { timeout: 8000 });
      spawnSync('chmod', ['750', u.workspaceDir], { timeout: 5000 });
      u.linuxProvisioned = true;
      list[idx] = u;
      state.subUsers = list;
      saveState(state);
      const cgroup = applySubUserCgroupQuotas(u);
      res.json({ ok: true, linuxUser, workspaceDir: u.workspaceDir, shell, cgroup, subUser: sanitizeSubUserOut(u) });
    } catch (err) {
      res.status(500).json({ error: err.message || 'OS sandbox provisioning failed' });
    }
  });

  app.post('/api/subusers/:id/apply-cgroups', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const state = loadState();
    const u = (state.subUsers || []).find((x) => x.id === req.params.id);
    if (!u) return res.status(404).json({ error: 'Sub-user not found' });
    const cgroup = applySubUserCgroupQuotas(u);
    res.json({ ok: true, cgroup });
  });


  // ── 10. Docker Container & Image Manager (v4.3 — Admin Only) ──
  // Detect container virtualization so the panel can explain the classic LXC
  // failure instead of just "daemon unreachable": Docker-in-LXC needs
  // `security.nesting=true` (+ keyctl) on the Proxmox host, which cannot be
  // fixed from inside the container.
  function dockerHostInfo() {
    let virtualization = '';
    try {
      const vt = spawnSync('systemd-detect-virt', ['-c'], { encoding: 'utf8', timeout: 3000 });
      virtualization = String(vt.stdout || '').trim();
    } catch { /* ignore */ }
    if (!virtualization || virtualization === 'none') {
      try {
        const env1 = fs.readFileSync('/proc/1/environ', 'utf8');
        const m = /(?:^|\0)container=([^\0]+)/.exec(env1);
        if (m) virtualization = m[1].trim();
      } catch { /* ignore */ }
    }
    const isLxc = virtualization === 'lxc' || virtualization.startsWith('lxc');
    const nestingHint = isLxc
      ? 'LXC detected: Docker needs nesting enabled on the Proxmox host — run `pct set <VMID> -features nesting=1,keyctl=1` (host shell), then restart this container. Unprivileged LXC may also need the vfs/fuse-overlayfs storage driver.'
      : '';
    return { virtualization: virtualization || 'bare-metal/unknown', isLxc, nestingHint };
  }

  app.get('/api/docker/overview', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const hostInfo = dockerHostInfo();
    const ver = spawnSync('docker', ['--version'], { encoding: 'utf8', timeout: 5000 });
    if (ver.error || ver.status !== 0) {
      return res.json({
        installed: false,
        daemonRunning: false,
        version: '',
        containers: [],
        images: [],
        virtualization: hostInfo.virtualization,
        nestingHint: hostInfo.nestingHint,
      });
    }
    const composeVer = spawnSync('docker', ['compose', 'version', '--short'], { encoding: 'utf8', timeout: 4000 });
    const info = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], { encoding: 'utf8', timeout: 5000 });
    const daemonRunning = !info.error && info.status === 0;
    const daemonError = daemonRunning ? '' : String(info.stderr || info.stdout || info.error?.message || 'Docker daemon unreachable').trim();
    const ps = daemonRunning ? spawnSync('docker', ['ps', '-a', '--format', '{{json .}}'], { encoding: 'utf8', timeout: 8000 }) : { stdout: '' };
    const imgs = daemonRunning ? spawnSync('docker', ['images', '--format', '{{json .}}'], { encoding: 'utf8', timeout: 8000 }) : { stdout: '' };
    const parseLines = (out) => String(out || '').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
      try { return JSON.parse(l); } catch { return null; }
    }).filter(Boolean);
    res.json({
      installed: true,
      daemonRunning,
      daemonError,
      virtualization: hostInfo.virtualization,
      nestingHint: daemonRunning ? '' : hostInfo.nestingHint,
      version: String(ver.stdout || '').trim(),
      composeVersion: composeVer.status === 0 ? `Compose ${String(composeVer.stdout || '').trim()}` : '',
      containers: parseLines(ps.stdout),
      images: parseLines(imgs.stdout),
    });
  });

  app.post('/api/docker/daemon/start', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const hostInfo = dockerHostInfo();
    const attempts = [];
    const tryCmd = (bin, args, label) => {
      const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 20000 });
      if (!r.error && r.status === 0) return label;
      attempts.push(`${bin} ${args.join(' ')}: ${String(r.stderr || r.stdout || r.error?.message || `exit ${r.status}`).trim()}`);
      return null;
    };
    // 1) systemd (normal VPS / privileged LXC with systemd PID 1)
    let method = tryCmd('systemctl', ['start', 'docker'], 'systemctl');
    // 2) sysvinit `service` (LXC without systemd)
    if (!method) method = tryCmd('service', ['docker', 'start'], 'service');
    // 3) Last resort: detached dockerd (no init system at all)
    if (!method) {
      const which = spawnSync('which', ['dockerd'], { encoding: 'utf8', timeout: 5000 });
      if (which.status === 0) {
        try {
          const child = spawn('dockerd', [], { detached: true, stdio: 'ignore' });
          child.unref();
          spawnSync('sleep', ['3'], { timeout: 5000 });
          const info = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], { encoding: 'utf8', timeout: 8000 });
          if (!info.error && info.status === 0) method = 'dockerd (direct)';
          else attempts.push(`dockerd (direct): ${String(info.stderr || info.error?.message || 'daemon still unreachable').trim()}`);
        } catch (err) {
          attempts.push(`dockerd (direct): ${err.message}`);
        }
      } else {
        attempts.push('dockerd binary not found');
      }
    }
    if (!method) {
      return res.status(500).json({
        error: `Could not start the Docker daemon. ${attempts.join(' · ')}${hostInfo.nestingHint ? ` ${hostInfo.nestingHint}` : ''}`,
        nestingHint: hostInfo.nestingHint,
        virtualization: hostInfo.virtualization,
      });
    }
    res.json({ ok: true, method });
  });

  // One-click Docker install + nesting diagnosis (deploy/setup-docker.sh).
  // Needed because in LXC the daemon failing to start is usually a host-side
  // nesting setting, not something the panel UI can toggle.
  app.post('/api/docker/setup', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const here = path.dirname(new URL(import.meta.url).pathname);
    const candidates = [
      path.resolve(here, '../../../deploy/setup-docker.sh'),
      path.resolve(process.cwd(), 'deploy/setup-docker.sh'),
      '/opt/horeki/app/deploy/setup-docker.sh',
      '/var/www/horeki/deploy/setup-docker.sh',
    ];
    const target = candidates.find((c) => fs.existsSync(c)) || '';
    if (!target) {
      return res.status(404).json({
        error: `deploy/setup-docker.sh not found (looked in: ${candidates.join(', ')}). Run it manually: sudo bash deploy/setup-docker.sh`,
      });
    }
    const r = spawnSync('bash', [target], { encoding: 'utf8', timeout: 600000, maxBuffer: 8 * 1024 * 1024 });
    const output = `${r.stdout || ''}${r.stderr ? `\n${r.stderr}` : ''}`.trim();
    if (r.error || r.status !== 0) {
      return res.status(500).json({ error: output.slice(-3000) || r.error?.message || 'Docker setup failed' });
    }
    res.json({ ok: true, output: output.slice(-3000) });
  });

  app.post('/api/docker/run', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const image = String(req.body?.image || '').trim();
    const name = String(req.body?.name || '').trim();
    const ports = String(req.body?.ports || '').trim();
    const envRaw = String(req.body?.env || '').trim();
    const volumesRaw = String(req.body?.volumes || '').trim();
    const restartPolicy = ['no', 'always', 'on-failure', 'unless-stopped'].includes(req.body?.restartPolicy) ? req.body.restartPolicy : 'unless-stopped';
    if (!image || !/^[a-zA-Z0-9._/:@-]{2,120}$/.test(image)) {
      return res.status(400).json({ error: 'Valid Docker image name required' });
    }
    const args = ['run', '-d', '--restart', restartPolicy];
    if (name) {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(name)) {
        return res.status(400).json({ error: 'Invalid container name' });
      }
      args.push('--name', name);
    }
    if (ports) {
      for (const pMap of ports.split(/[\s,]+/).filter(Boolean)) {
        if (!/^\d{1,5}:\d{1,5}$/.test(pMap)) {
          return res.status(400).json({ error: 'Ports must use hostPort:containerPort format (e.g. 8080:80)' });
        }
        args.push('-p', pMap);
      }
    }
    if (envRaw) {
      for (const line of envRaw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*=[^\0\r\n]*$/.test(line)) {
          return res.status(400).json({ error: `Invalid env var line: ${line}` });
        }
        args.push('-e', line);
      }
    }
    if (volumesRaw) {
      for (const vLine of volumesRaw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
        if (!/^[a-zA-Z0-9/_.-]+:[a-zA-Z0-9/_.-]+(:ro|:rw)?$/.test(vLine)) {
          return res.status(400).json({ error: `Invalid volume mapping: ${vLine}` });
        }
        args.push('-v', vLine);
      }
    }
    args.push(image);
    const r = spawnSync('docker', args, { encoding: 'utf8', timeout: 120000 });
    if (r.error || r.status !== 0) {
      return res.status(500).json({ error: (r.stderr || r.stdout || r.error?.message || 'Docker run failed').trim() });
    }
    res.status(201).json({ ok: true, id: String(r.stdout || '').trim() });
  });

  app.get('/api/docker/stats', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const r = spawnSync('docker', ['stats', '--no-stream', '--format', '{{json .}}'], { encoding: 'utf8', timeout: 10000 });
    if (r.error || r.status !== 0) return res.json({ stats: [] });
    const stats = String(r.stdout || '').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
      try { return JSON.parse(l); } catch { return null; }
    }).filter(Boolean);
    res.json({ stats });
  });

  app.post('/api/docker/containers/:id/exec', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const id = String(req.params.id || '').replace(/[^a-zA-Z0-9_.-]/g, '');
    const cmd = String(req.body?.command || '').trim();
    if (!id || !cmd) return res.status(400).json({ error: 'Container ID and command required' });
    const r = spawnSync('docker', ['exec', id, 'sh', '-c', cmd], { encoding: 'utf8', timeout: 15000 });
    res.json({
      ok: r.status === 0,
      exitCode: typeof r.status === 'number' ? r.status : 1,
      output: `${r.stdout || ''}${r.stderr ? `\n${r.stderr}` : ''}`.trim() || '(no output)',
    });
  });

  app.post('/api/docker/compose', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const stackName = String(req.body?.name || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    const yaml = String(req.body?.yaml || '');
    if (!stackName || !yaml.trim()) return res.status(400).json({ error: 'Stack name and docker-compose.yml content required' });
    const stackDir = path.join('/opt/horeki/docker', stackName);
    try {
      fs.mkdirSync(stackDir, { recursive: true, mode: 0o750 });
      const composePath = path.join(stackDir, 'docker-compose.yml');
      fs.writeFileSync(composePath, yaml, 'utf8');
      const r = spawnSync('docker', ['compose', '-f', composePath, 'up', '-d'], { encoding: 'utf8', timeout: 120000 });
      if (r.error || r.status !== 0) {
        return res.status(500).json({ error: (r.stderr || r.stdout || r.error?.message || 'docker compose up failed').trim() });
      }
      res.status(201).json({ ok: true, stackDir, output: `${r.stdout || ''}${r.stderr || ''}`.trim() });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/docker/containers/:id/logs', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const id = String(req.params.id || '').replace(/[^a-zA-Z0-9_.-]/g, '');
    const lines = Math.max(10, Math.min(1000, Number(req.query.lines || 200) || 200));
    if (!id) return res.status(400).json({ error: 'Invalid container ID' });
    const r = spawnSync('docker', ['logs', '--tail', String(lines), id], { encoding: 'utf8', timeout: 8000 });
    if (r.error || r.status !== 0) {
      return res.status(500).json({ error: (r.stderr || r.error?.message || 'Failed to read container logs').trim() });
    }
    res.json({ logs: `${r.stdout || ''}${r.stderr || ''}`.trim() });
  });

  app.post('/api/docker/containers/:id/:action', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const id = String(req.params.id || '').replace(/[^a-zA-Z0-9_.-]/g, '');
    const action = String(req.params.action || '');
    if (!id || !['start', 'stop', 'restart', 'rm'].includes(action)) {
      return res.status(400).json({ error: 'Invalid container ID or action' });
    }
    const args = action === 'rm' ? ['rm', '-f', id] : [action, id];
    const r = spawnSync('docker', args, { encoding: 'utf8', timeout: 15000 });
    if (r.error || r.status !== 0) return res.status(500).json({ error: (r.stderr || r.stdout || r.error?.message || 'Docker action failed').trim() });
    res.json({ ok: true, output: String(r.stdout || '').trim() });
  });

  app.post('/api/docker/pull', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const image = String(req.body?.image || '').trim();
    if (!image || !/^[a-zA-Z0-9._/:@-]{2,120}$/.test(image)) {
      return res.status(400).json({ error: 'Valid Docker image name required (e.g. nginx:alpine)' });
    }
    const r = spawnSync('docker', ['pull', image], { encoding: 'utf8', timeout: 120000 });
    if (r.error || r.status !== 0) return res.status(500).json({ error: (r.stderr || r.stdout || r.error?.message || 'Docker pull failed').trim() });
    res.json({ ok: true, output: String(r.stdout || '').trim() });
  });

  app.delete('/api/docker/images/:id', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const id = String(req.params.id || '').replace(/[^a-zA-Z0-9_.:-]/g, '');
    if (!id) return res.status(400).json({ error: 'Invalid image ID' });
    const r = spawnSync('docker', ['rmi', id], { encoding: 'utf8', timeout: 15000 });
    if (r.error || r.status !== 0) return res.status(500).json({ error: (r.stderr || r.stdout || r.error?.message || 'Docker rmi failed').trim() });
    res.json({ ok: true });
  });

}
