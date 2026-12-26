import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { isAllowedDomainForUser, normalizeHost } from './cloudflareScoped.js';

function hasBin(bin) {
  try {
    execFileSync('which', [bin], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function isSvcActive(units) {
  for (const u of units) {
    try {
      const out = execFileSync('systemctl', ['is-active', u], {
        stdio: ['ignore', 'pipe', 'ignore'],
        encoding: 'utf8',
        timeout: 2500,
      }).trim();
      if (out === 'active') return true;
    } catch { /* ignore */ }
  }
  return false;
}

export function detectInstalledRuntimes() {
  // 1. PHP-FPM versions
  const phpSet = new Set();
  try {
    if (fs.existsSync('/etc/php')) {
      for (const d of fs.readdirSync('/etc/php')) {
        if (/^\d+\.\d+$/.test(d) && fs.existsSync(`/etc/php/${d}/fpm`)) {
          phpSet.add(d);
        }
      }
    }
    if (fs.existsSync('/run/php')) {
      for (const f of fs.readdirSync('/run/php')) {
        const m = f.match(/^php(\d+\.\d+)-fpm\.sock$/);
        if (m) phpSet.add(m[1]);
      }
    }
  } catch { /* ignore */ }
  const php = Array.from(phpSet)
    .sort((a, b) => Number(b) - Number(a))
    .map((v) => ({
      version: v,
      socket: `/run/php/php${v}-fpm.sock`,
      socketReady: fs.existsSync(`/run/php/php${v}-fpm.sock`),
    }));

  // 2. Node.js versions (system + nvm + fnm)
  const nodeVersions = [];
  const sysNode = spawnSync('node', ['-v'], { encoding: 'utf8', timeout: 2500 });
  if (sysNode.status === 0 && sysNode.stdout) {
    nodeVersions.push({ version: sysNode.stdout.trim().replace(/^v/, ''), bin: 'node', source: 'system' });
  }
  for (const nvmRoot of ['/root/.nvm/versions/node', '/opt/horeki/.nvm/versions/node', '/usr/local/share/fnm/node-versions']) {
    try {
      if (fs.existsSync(nvmRoot)) {
        for (const dir of fs.readdirSync(nvmRoot)) {
          const clean = dir.replace(/^v/, '');
          if (/^\d+\.\d+/.test(clean) && !nodeVersions.some((n) => n.version === clean)) {
            nodeVersions.push({ version: clean, bin: path.join(nvmRoot, dir, 'bin', 'node'), source: 'nvm/fnm' });
          }
        }
      }
    } catch { /* ignore */ }
  }

  // 3. Python versions & venvs
  const pythonVersions = [];
  const pySys = spawnSync('python3', ['--version'], { encoding: 'utf8', timeout: 2500 });
  if (pySys.status === 0 && pySys.stdout) {
    pythonVersions.push({ version: pySys.stdout.trim().replace(/^Python\s+/i, ''), bin: 'python3', source: 'system' });
  }
  for (const venvDir of ['/opt/horeki/venvs']) {
    try {
      if (fs.existsSync(venvDir)) {
        for (const v of fs.readdirSync(venvDir)) {
          const pyBin = path.join(venvDir, v, 'bin', 'python');
          if (fs.existsSync(pyBin)) {
            pythonVersions.push({ version: `venv:${v}`, bin: pyBin, source: 'venv' });
          }
        }
      }
    } catch { /* ignore */ }
  }

  return { php, node: nodeVersions, python: pythonVersions };
}

function writeNginxVhostAtomic(domain, vhostContent) {
  const nginxAvail = `/etc/nginx/sites-available/${domain}.conf`;
  const nginxEnabled = `/etc/nginx/sites-enabled/${domain}.conf`;
  const tmpAvail = `${nginxAvail}.tmp.${Date.now()}`;
  const hadAvail = fs.existsSync(nginxAvail);
  const prevAvail = hadAvail ? fs.readFileSync(nginxAvail, 'utf8') : null;
  const hadEnabled = fs.existsSync(nginxEnabled);

  if (!fs.existsSync('/etc/nginx')) return;

  try {
    if (hadAvail && !fs.existsSync(`${nginxAvail}.bak`)) {
      fs.writeFileSync(`${nginxAvail}.bak`, prevAvail, 'utf8');
    }
    fs.writeFileSync(tmpAvail, vhostContent, 'utf8');
    fs.renameSync(tmpAvail, nginxAvail);
    if (!hadEnabled) fs.symlinkSync(nginxAvail, nginxEnabled);
    execFileSync('nginx', ['-t'], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
    execFileSync('systemctl', ['reload', 'nginx'], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  } catch (err) {
    try {
      if (fs.existsSync(tmpAvail)) fs.unlinkSync(tmpAvail);
      if (!hadEnabled && fs.existsSync(nginxEnabled)) fs.unlinkSync(nginxEnabled);
      if (hadAvail && prevAvail !== null) fs.writeFileSync(nginxAvail, prevAvail, 'utf8');
      else if (!hadAvail && fs.existsSync(nginxAvail)) fs.unlinkSync(nginxAvail);
    } catch { /* ignore */ }
    throw new Error(err.stderr?.toString?.() || err.message || 'Nginx validation failed');
  }
}

function renderSiteVhost({ domain, webRoot, runtimeType, runtimeVersion, proxyPort }) {
  if ((runtimeType === 'node' || runtimeType === 'python') && proxyPort) {
    return [
      'server {',
      '    listen 80;',
      `    server_name ${domain} www.${domain};`,
      '    location ~ \\.php$ { return 404; }',
      '    location / {',
      `        proxy_pass http://127.0.0.1:${Number(proxyPort)};`,
      '        proxy_http_version 1.1;',
      '        proxy_set_header Host $host;',
      '        proxy_set_header X-Real-IP $remote_addr;',
      '        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;',
      '        proxy_set_header Upgrade $http_upgrade;',
      '        proxy_set_header Connection "upgrade";',
      '    }',
      '}',
      '',
    ].join('\n');
  }

  if (runtimeType === 'php' && /^\d+\.\d+$/.test(String(runtimeVersion || ''))) {
    return [
      'server {',
      '    listen 80;',
      `    server_name ${domain} www.${domain};`,
      `    root ${webRoot};`,
      '    index index.php index.html;',
      '    location / {',
      '        try_files $uri $uri/ /index.php?$query_string;',
      '    }',
      '    location ~ \\.php$ {',
      '        include fastcgi_params;',
      '        fastcgi_param SCRIPT_FILENAME $document_root$fastcgi_script_name;',
      `        fastcgi_pass unix:/run/php/php${runtimeVersion}-fpm.sock;`,
      '    }',
      '}',
      '',
    ].join('\n');
  }

  return [
    'server {',
    '    listen 80;',
    `    server_name ${domain} www.${domain};`,
    `    root ${webRoot};`,
    '    index index.html;',
    '    location ~ \\.php$ { return 404; }',
    '    location / {',
    '        try_files $uri $uri/ /index.html;',
    '    }',
    '}',
    '',
  ].join('\n');
}

function runSiteGitDeploy(dom) {
  const gitCfg = dom.git || {};
  const repoUrl = String(gitCfg.repoUrl || '').trim();
  const branch = String(gitCfg.branch || 'main').trim();
  if (!repoUrl) throw new Error('Git repository URL is not configured for this site');

  const logLines = [];
  const log = (msg) => logLines.push(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);

  fs.mkdirSync(dom.root, { recursive: true });
  const gitDir = path.join(dom.root, '.git');
  if (!fs.existsSync(gitDir)) {
    log(`Cloning ${repoUrl} (${branch}) into ${dom.root}`);
    // Clone into temp then sync if existing index.html is inside dom.root
    const entries = fs.readdirSync(dom.root);
    if (entries.length === 0) {
      execFileSync('git', ['clone', '--depth', '1', '--branch', branch, repoUrl, dom.root], {
        encoding: 'utf8',
        timeout: 120000,
      });
    } else {
      execFileSync('git', ['init'], { cwd: dom.root, encoding: 'utf8', timeout: 10000 });
      execFileSync('git', ['remote', 'add', 'origin', repoUrl], { cwd: dom.root, encoding: 'utf8', timeout: 10000 });
      execFileSync('git', ['fetch', '--depth', '1', 'origin', branch], { cwd: dom.root, encoding: 'utf8', timeout: 120000 });
      execFileSync('git', ['checkout', '-B', branch, `origin/${branch}`], { cwd: dom.root, encoding: 'utf8', timeout: 30000 });
    }
  } else {
    log(`Pulling origin/${branch}`);
    execFileSync('git', ['fetch', 'origin', branch], { cwd: dom.root, encoding: 'utf8', timeout: 120000 });
    execFileSync('git', ['reset', '--hard', `origin/${branch}`], { cwd: dom.root, encoding: 'utf8', timeout: 30000 });
  }

  if (gitCfg.buildCommand && String(gitCfg.buildCommand).trim()) {
    log(`Running build: ${gitCfg.buildCommand}`);
    const bRes = spawnSync('/bin/bash', ['-lc', String(gitCfg.buildCommand)], {
      cwd: dom.root,
      encoding: 'utf8',
      timeout: 180000,
    });
    if (bRes.stdout) logLines.push(bRes.stdout.trim().slice(-1500));
    if (bRes.status !== 0) {
      throw new Error((bRes.stderr || bRes.stdout || `Build exited with ${bRes.status}`).trim());
    }
  }

  if (gitCfg.restartCommand && String(gitCfg.restartCommand).trim()) {
    log(`Running restart: ${gitCfg.restartCommand}`);
    const rRes = spawnSync('/bin/bash', ['-lc', String(gitCfg.restartCommand)], {
      cwd: dom.root,
      encoding: 'utf8',
      timeout: 60000,
    });
    if (rRes.status !== 0) {
      throw new Error((rRes.stderr || rRes.stdout || `Restart exited with ${rRes.status}`).trim());
    }
  } else if (fs.existsSync('/etc/nginx')) {
    log('Reloading Nginx (zero-downtime)');
    execFileSync('nginx', ['-t'], { timeout: 5000 });
    execFileSync('systemctl', ['reload', 'nginx'], { timeout: 5000 });
  }

  log('Deploy completed successfully');
  return logLines.join('\n');
}

export function registerDevToolsRoutes(app, { requireAuth, loadState, saveState, DATA_DIR }) {
  function assertOwnedDomain(req, res, state) {
    const id = String(req.params.id || '').trim();
    const dom = (state.domains || []).find((d) => d.id === id || d.domain === id);
    if (!dom) {
      res.status(404).json({ error: 'Domain not found' });
      return null;
    }
    if (req.user?.role === 'subuser') {
      if (dom.owner !== req.user.username && !isAllowedDomainForUser(req.user, dom.domain)) {
        res.status(403).json({ error: 'Forbidden: domain is outside your scopedDomains' });
        return null;
      }
      const ws = path.resolve(req.user.workspaceDir || `/var/www/tenants/${req.user.username}`);
      const resolvedRoot = path.resolve(dom.root || '');
      if (resolvedRoot !== ws && !resolvedRoot.startsWith(`${ws}${path.sep}`)) {
        res.status(403).json({ error: 'Forbidden: site root is outside your workspaceDir' });
        return null;
      }
    }
    return dom;
  }

  // ── 1. Git Auto-Deploy & HMAC Webhook ──
  app.get('/api/domains/:id/git', requireAuth, (req, res) => {
    const state = loadState();
    const dom = assertOwnedDomain(req, res, state);
    if (!dom) return;
    res.json({
      ok: true,
      git: dom.git || {
        repoUrl: '',
        branch: 'main',
        buildCommand: '',
        restartCommand: '',
        webhookSecret: '',
        lastDeployAt: null,
        lastStatus: 'idle',
        logs: [],
      },
    });
  });

  app.put('/api/domains/:id/git', requireAuth, (req, res) => {
    const state = loadState();
    const dom = assertOwnedDomain(req, res, state);
    if (!dom) return;
    const b = req.body || {};
    const repoUrl = String(b.repoUrl ?? dom.git?.repoUrl ?? '').trim();
    const branch = String(b.branch ?? dom.git?.branch ?? 'main').trim();

    if (repoUrl && !/^(https:\/\/|git@)[a-zA-Z0-9._:/@-]+(?:\.git)?$/.test(repoUrl)) {
      return res.status(400).json({ error: 'Valid https:// or git@ repository URL required' });
    }
    if (!/^[a-zA-Z0-9._/-]{1,80}$/.test(branch) || branch.startsWith('-')) {
      return res.status(400).json({ error: 'Invalid branch name' });
    }

    const secret = b.regenerateSecret || !dom.git?.webhookSecret
      ? crypto.randomBytes(24).toString('hex')
      : dom.git.webhookSecret;

    dom.git = {
      repoUrl,
      branch,
      buildCommand: String(b.buildCommand ?? dom.git?.buildCommand ?? '').trim().slice(0, 300),
      restartCommand: String(b.restartCommand ?? dom.git?.restartCommand ?? '').trim().slice(0, 300),
      webhookSecret: secret,
      webhookPath: `/api/webhooks/git/${dom.id}`,
      lastDeployAt: dom.git?.lastDeployAt || null,
      lastStatus: dom.git?.lastStatus || 'idle',
      logs: Array.isArray(dom.git?.logs) ? dom.git.logs : [],
    };
    saveState(state);
    res.json({ ok: true, git: dom.git });
  });

  app.post('/api/domains/:id/git/deploy', requireAuth, (req, res) => {
    const state = loadState();
    const dom = assertOwnedDomain(req, res, state);
    if (!dom) return;
    try {
      const output = runSiteGitDeploy(dom);
      dom.git.lastDeployAt = new Date().toISOString();
      dom.git.lastStatus = 'ok';
      dom.git.logs = [{ time: dom.git.lastDeployAt, status: 'ok', output }, ...(dom.git.logs || [])].slice(0, 10);
      saveState(state);
      res.json({ ok: true, output, git: dom.git });
    } catch (err) {
      const now = new Date().toISOString();
      if (!dom.git) dom.git = {};
      dom.git.lastDeployAt = now;
      dom.git.lastStatus = 'failed';
      dom.git.logs = [{ time: now, status: 'failed', output: err.message }, ...(dom.git.logs || [])].slice(0, 10);
      saveState(state);
      res.status(500).json({ error: err.message, git: dom.git });
    }
  });

  // Public Webhook Receiver — HMAC SHA-256 (GitHub) or X-Gitlab-Token verification
  app.post('/api/webhooks/git/:siteId', (req, res) => {
    const state = loadState();
    const dom = (state.domains || []).find((d) => d.id === req.params.siteId);
    if (!dom || !dom.git?.webhookSecret) {
      return res.status(404).json({ error: 'Webhook target not found' });
    }

    const secret = dom.git.webhookSecret;
    const ghSig = String(req.headers['x-hub-signature-256'] || '').trim();
    const glTok = String(req.headers['x-gitlab-token'] || '').trim();

    let verified = false;
    if (ghSig.startsWith('sha256=')) {
      const rawBuf = req.rawBody || Buffer.from(JSON.stringify(req.body || {}));
      const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBuf).digest('hex')}`;
      const a = Buffer.from(ghSig, 'utf8');
      const b = Buffer.from(expected, 'utf8');
      verified = a.length === b.length && crypto.timingSafeEqual(a, b);
    } else if (glTok) {
      const a = Buffer.from(glTok, 'utf8');
      const b = Buffer.from(secret, 'utf8');
      verified = a.length === b.length && crypto.timingSafeEqual(a, b);
    }

    if (!verified) {
      return res.status(403).json({ error: 'Forbidden: invalid webhook HMAC signature or token' });
    }

    try {
      const output = runSiteGitDeploy(dom);
      dom.git.lastDeployAt = new Date().toISOString();
      dom.git.lastStatus = 'ok';
      dom.git.logs = [{ time: dom.git.lastDeployAt, status: 'ok', trigger: 'webhook', output }, ...(dom.git.logs || [])].slice(0, 10);
      saveState(state);
      res.json({ ok: true, domain: dom.domain });
    } catch (err) {
      const now = new Date().toISOString();
      dom.git.lastDeployAt = now;
      dom.git.lastStatus = 'failed';
      dom.git.logs = [{ time: now, status: 'failed', trigger: 'webhook', output: err.message }, ...(dom.git.logs || [])].slice(0, 10);
      saveState(state);
      res.status(500).json({ error: err.message });
    }
  });

  // ── 2. Per-Site Isolated PHP / Node / Python Runtime Switcher ──
  app.get('/api/runtimes', requireAuth, (_req, res) => {
    res.json({ ok: true, ...detectInstalledRuntimes() });
  });

  app.put('/api/domains/:id/runtime', requireAuth, (req, res) => {
    const state = loadState();
    const dom = assertOwnedDomain(req, res, state);
    if (!dom) return;

    const b = req.body || {};
    const runtimeType = ['php', 'node', 'python', 'static'].includes(b.runtimeType) ? b.runtimeType : 'php';
    const runtimeVersion = String(b.version || '').trim();
    const proxyPort = b.proxyPort ? Number(b.proxyPort) : null;

    if (runtimeType === 'php') {
      if (!/^\d+\.\d+$/.test(runtimeVersion)) {
        return res.status(400).json({ error: 'Valid PHP version required (e.g. 8.3)' });
      }
      if (fs.existsSync('/etc/nginx') && !fs.existsSync(`/run/php/php${runtimeVersion}-fpm.sock`)) {
        return res.status(400).json({ error: `PHP ${runtimeVersion}-FPM socket not found (/run/php/php${runtimeVersion}-fpm.sock)` });
      }
    } else if (runtimeType === 'node' || runtimeType === 'python') {
      if (!Number.isInteger(proxyPort) || proxyPort < 1024 || proxyPort > 65535 || proxyPort === 8091) {
        return res.status(400).json({ error: 'Valid application port (1024-65535, excluding 8091) required for Node/Python proxy' });
      }
    }

    try {
      const vhost = renderSiteVhost({
        domain: dom.domain,
        webRoot: dom.root,
        runtimeType,
        runtimeVersion,
        proxyPort,
      });
      writeNginxVhostAtomic(dom.domain, vhost);
      dom.runtimeType = runtimeType;
      dom.runtimeVersion = runtimeVersion || 'static';
      dom.phpVersion = runtimeType === 'php' ? runtimeVersion : 'None';
      dom.proxyPort = proxyPort || null;
      saveState(state);
      res.json({ ok: true, domain: dom });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // ── 3. 1-Click Staging & Cloning + Push Staging to Live ──
  app.post('/api/domains/:id/staging', requireAuth, (req, res) => {
    const state = loadState();
    const liveDom = assertOwnedDomain(req, res, state);
    if (!liveDom) return;
    if (liveDom.domain.startsWith('staging.') || liveDom.stagingOf) {
      return res.status(400).json({ error: 'Cannot create staging from an existing staging site' });
    }

    const stagingDomain = `staging.${liveDom.domain}`;
    if ((state.domains || []).some((d) => d.domain === stagingDomain)) {
      return res.status(409).json({ error: `Staging site ${stagingDomain} already exists` });
    }

    if (req.user?.role === 'subuser') {
      const maxSites = Number(req.user.quotas?.maxSites) || 3;
      const ownedCount = (state.domains || []).filter(
        (d) => d.owner === req.user.username || (req.user.scopedDomains || []).includes(d.domain)
      ).length;
      if (ownedCount >= maxSites) {
        return res.status(403).json({ error: `Site quota reached (${ownedCount}/${maxSites})` });
      }
    }

    const stagingRoot = req.user?.role === 'subuser'
      ? path.join(path.resolve(req.user.workspaceDir), stagingDomain)
      : `/var/www/${stagingDomain}`;

    try {
      fs.mkdirSync(stagingRoot, { recursive: true });
      if (fs.existsSync(liveDom.root)) {
        fs.cpSync(liveDom.root, stagingRoot, { recursive: true, force: true });
      }

      // Clone matching SQLite database if present in DATA_DIR/databases
      const dbDir = path.join(DATA_DIR, 'databases');
      const dbBase = liveDom.domain.replace(/[^a-z0-9]/g, '_');
      const liveSqlite = path.join(dbDir, `${dbBase}.sqlite`);
      const stageSqlite = path.join(dbDir, `${dbBase}_staging.sqlite`);
      let clonedDb = null;
      if (fs.existsSync(liveSqlite)) {
        fs.copyFileSync(liveSqlite, stageSqlite);
        clonedDb = `${dbBase}_staging`;
      }

      const vhost = renderSiteVhost({
        domain: stagingDomain,
        webRoot: stagingRoot,
        runtimeType: liveDom.runtimeType || (liveDom.phpVersion === 'None' ? 'static' : 'php'),
        runtimeVersion: liveDom.runtimeVersion || liveDom.phpVersion,
        proxyPort: liveDom.proxyPort ? Number(liveDom.proxyPort) + 1 : null,
      });
      writeNginxVhostAtomic(stagingDomain, vhost);

      const rec = {
        id: crypto.randomUUID(),
        domain: stagingDomain,
        root: stagingRoot,
        phpVersion: liveDom.phpVersion || '8.3',
        runtimeType: liveDom.runtimeType || 'php',
        runtimeVersion: liveDom.runtimeVersion || liveDom.phpVersion || '8.3',
        proxyPort: liveDom.proxyPort ? Number(liveDom.proxyPort) + 1 : null,
        ssl: false,
        status: 'active',
        owner: liveDom.owner || 'admin',
        stagingOf: liveDom.id,
        clonedDb,
        createdAt: new Date().toISOString(),
      };
      state.domains.push(rec);
      if (req.user?.role === 'subuser' && Array.isArray(state.subUsers)) {
        const sub = state.subUsers.find((u) => u.id === req.user.id || u.username === req.user.username);
        if (sub) {
          if (!Array.isArray(sub.scopedDomains)) sub.scopedDomains = [];
          if (!sub.scopedDomains.includes(stagingDomain)) sub.scopedDomains.push(stagingDomain);
        }
      }
      saveState(state);
      res.status(201).json({ ok: true, stagingDomain: rec });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/domains/:id/staging/push', requireAuth, (req, res) => {
    const state = loadState();
    const stageDom = assertOwnedDomain(req, res, state);
    if (!stageDom) return;
    const liveDom = (state.domains || []).find((d) => d.id === stageDom.stagingOf || `staging.${d.domain}` === stageDom.domain);
    if (!liveDom) return res.status(404).json({ error: 'Live parent domain not found for this staging site' });

    if (req.user?.role === 'subuser' && liveDom.owner !== req.user.username && !isAllowedDomainForUser(req.user, liveDom.domain)) {
      return res.status(403).json({ error: 'Forbidden: live domain is outside your scopedDomains' });
    }

    try {
      // 1. Auto-snapshot live site before pushing staging -> live
      const backupsDir = path.join(DATA_DIR, 'backups');
      fs.mkdirSync(backupsDir, { recursive: true, mode: 0o700 });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const backupName = `pre-push-${liveDom.domain}-${stamp}`;
      const archivePath = path.join(backupsDir, `${backupName}.tar.gz`);
      if (fs.existsSync(liveDom.root)) {
        execFileSync('tar', ['-czf', archivePath, '--ignore-failed-read', liveDom.root], { timeout: 120000 });
        const sizeMb = Number((fs.statSync(archivePath).size / (1024 * 1024)).toFixed(2));
        if (!Array.isArray(state.backups)) state.backups = [];
        state.backups.unshift({
          id: crypto.randomUUID(),
          name: backupName,
          type: 'files',
          owner: liveDom.owner || 'admin',
          size: sizeMb,
          createdAt: new Date().toISOString(),
          status: 'completed',
          storage: 'Local NVMe (Pre-Push Snapshot)',
          filePath: archivePath,
        });
      }

      // 2. Sync staging files -> live root cleanly
      fs.mkdirSync(liveDom.root, { recursive: true });
      for (const item of fs.readdirSync(liveDom.root)) {
        fs.rmSync(path.join(liveDom.root, item), { recursive: true, force: true });
      }
      if (fs.existsSync(stageDom.root)) {
        fs.cpSync(stageDom.root, liveDom.root, { recursive: true, force: true });
      }

      if (fs.existsSync('/etc/nginx')) {
        execFileSync('nginx', ['-t'], { timeout: 5000 });
        execFileSync('systemctl', ['reload', 'nginx'], { timeout: 5000 });
      }
      saveState(state);
      res.json({ ok: true, backupName, pushedTo: liveDom.domain });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── 4. Redis / Memcached Per-Site Object Cache Toggle & Flush ──
  app.get('/api/domains/:id/cache', requireAuth, (req, res) => {
    const state = loadState();
    const dom = assertOwnedDomain(req, res, state);
    if (!dom) return;

    const redisRunning = isSvcActive(['redis-server', 'redis']);
    const memcachedRunning = isSvcActive(['memcached']);
    const wpConfig = path.join(dom.root || '', 'wp-config.php');
    const isWordPress = Boolean(dom.root && fs.existsSync(wpConfig));
    let wpCacheDefined = false;
    if (isWordPress) {
      try {
        wpCacheDefined = fs.readFileSync(wpConfig, 'utf8').includes('WP_REDIS_HOST');
      } catch { /* ignore */ }
    }

    res.json({
      ok: true,
      redisInstalled: hasBin('redis-server') || hasBin('redis-cli'),
      redisRunning,
      memcachedRunning,
      isWordPress,
      wpCacheDefined,
      enabled: Boolean(dom.cache?.enabled),
      provider: dom.cache?.provider || 'redis',
      prefix: `${dom.domain}:`,
    });
  });

  app.put('/api/domains/:id/cache', requireAuth, (req, res) => {
    const state = loadState();
    const dom = assertOwnedDomain(req, res, state);
    if (!dom) return;

    const enabled = Boolean(req.body?.enabled);
    const provider = req.body?.provider === 'memcached' ? 'memcached' : 'redis';

    const wpConfig = path.join(dom.root || '', 'wp-config.php');
    if (fs.existsSync(wpConfig)) {
      try {
        const raw = fs.readFileSync(wpConfig, 'utf8');
        if (!fs.existsSync(`${wpConfig}.bak`)) fs.writeFileSync(`${wpConfig}.bak`, raw, 'utf8');
        const cleaned = raw
          .replace(/\n?\/\/ Horeki Redis Cache[\s\S]*?\/\/ End Horeki Redis Cache\n?/g, '\n')
          .trimEnd();
        const block = enabled && provider === 'redis'
          ? `\n// Horeki Redis Cache\ndefine('WP_CACHE', true);\ndefine('WP_REDIS_HOST', '127.0.0.1');\ndefine('WP_REDIS_PORT', 6379);\ndefine('WP_CACHE_KEY_SALT', '${dom.domain}:');\n// End Horeki Redis Cache\n`
          : '\n';
        fs.writeFileSync(wpConfig, `${cleaned}${block}`, 'utf8');
      } catch { /* ignore if read-only */ }
    }

    dom.cache = { enabled, provider, prefix: `${dom.domain}:` };
    saveState(state);
    res.json({ ok: true, cache: dom.cache });
  });

  app.post('/api/domains/:id/cache/flush', requireAuth, (req, res) => {
    const state = loadState();
    const dom = assertOwnedDomain(req, res, state);
    if (!dom) return;

    if (!hasBin('redis-cli') || !isSvcActive(['redis-server', 'redis'])) {
      return res.status(400).json({ error: 'redis-server is not running on this host' });
    }
    try {
      const scan = execFileSync('redis-cli', ['--scan', '--pattern', `${dom.domain}:*`], { encoding: 'utf8', timeout: 5000 });
      const keys = scan.split('\n').map((k) => k.trim()).filter(Boolean);
      let deleted = 0;
      for (let i = 0; i < keys.length; i += 100) {
        const chunk = keys.slice(i, i + 100);
        execFileSync('redis-cli', ['del', ...chunk], { timeout: 5000 });
        deleted += chunk.length;
      }
      res.json({ ok: true, flushedKeys: deleted, prefix: `${dom.domain}:` });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/cache/install-redis', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const script = path.resolve(process.cwd(), 'deploy/setup-cache.sh');
    const alt = '/opt/horeki/app/deploy/setup-cache.sh';
    const target = fs.existsSync(script) ? script : (fs.existsSync(alt) ? alt : '');
    if (!target) return res.status(404).json({ error: 'deploy/setup-cache.sh not found' });
    const r = spawnSync('bash', [target], { encoding: 'utf8', timeout: 120000 });
    if (r.error || r.status !== 0) {
      return res.status(500).json({ error: (r.stderr || r.stdout || r.error?.message || 'Redis setup failed').trim() });
    }
    res.json({ ok: true, output: String(r.stdout || '').trim() });
  });
}
