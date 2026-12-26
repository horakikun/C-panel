import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { isAllowedDomainForUser } from './cloudflareScoped.js';

function hasBin(bin) {
  try {
    execFileSync('which', [bin], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function isMysqlRunning() {
  for (const u of ['mariadb', 'mysql']) {
    const r = spawnSync('systemctl', ['is-active', u], { encoding: 'utf8', timeout: 2500 });
    if (r.status === 0 && String(r.stdout || '').trim() === 'active') return true;
  }
  return false;
}

function provisionAppDatabase({ state, DATA_DIR, baseSlug, owner }) {
  const cleanSlug = String(baseSlug || 'app').toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 32);
  const dbName = `${cleanSlug}_db`.slice(0, 48);
  const dbUser = `${cleanSlug}_u`.slice(0, 30);
  const dbPass = crypto.randomBytes(16).toString('hex');

  let backend = 'sqlite';
  const mysqlBin = hasBin('mariadb') ? 'mariadb' : (hasBin('mysql') ? 'mysql' : null);
  if (mysqlBin && isMysqlRunning()) {
    try {
      execFileSync(mysqlBin, ['-e', `CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`], { timeout: 6000 });
      execFileSync(mysqlBin, ['-e', `CREATE USER IF NOT EXISTS '${dbUser}'@'localhost' IDENTIFIED BY '${dbPass}'; GRANT ALL PRIVILEGES ON \`${dbName}\`.* TO '${dbUser}'@'localhost'; FLUSH PRIVILEGES;`], { timeout: 6000 });
      backend = 'mariadb';
    } catch { /* fallback to sqlite below */ }
  }

  if (backend === 'sqlite') {
    const dbDir = path.join(DATA_DIR, 'databases');
    fs.mkdirSync(dbDir, { recursive: true, mode: 0o700 });
    const fp = path.join(dbDir, `${dbName}.sqlite`);
    if (!fs.existsSync(fp)) fs.writeFileSync(fp, '');
  }

  if (!Array.isArray(state.databases)) state.databases = [];
  if (!state.databases.some((d) => d.name === dbName)) {
    state.databases.unshift({
      id: crypto.randomUUID(),
      name: dbName,
      kind: backend === 'mariadb' ? 'MariaDB 10.11' : 'MySQL 8.0',
      backend,
      charset: 'utf8mb4_unicode_ci',
      size: 0.05,
      status: 'running',
      owner: owner || 'admin',
      users: [{ name: dbUser, privileges: ['ALL PRIVILEGES'] }],
      tables: [],
      hosts: ['localhost'],
      createdAt: new Date().toISOString(),
    });
  }

  if (owner && owner !== 'admin' && Array.isArray(state.subUsers)) {
    const sub = state.subUsers.find((u) => u.username === owner);
    if (sub) {
      if (!Array.isArray(sub.scopedDatabases)) sub.scopedDatabases = [];
      if (!sub.scopedDatabases.includes(dbName)) sub.scopedDatabases.push(dbName);
    }
  }

  return { dbName, dbUser, dbPass, backend };
}

function hardenWordPressNginx(domain, webRoot, phpVer = '8.3') {
  if (!fs.existsSync('/etc/nginx')) return;
  const nginxAvail = `/etc/nginx/sites-available/${domain}.conf`;
  const nginxEnabled = `/etc/nginx/sites-enabled/${domain}.conf`;
  const tmpAvail = `${nginxAvail}.tmp.${Date.now()}`;
  const hadAvail = fs.existsSync(nginxAvail);
  const prevAvail = hadAvail ? fs.readFileSync(nginxAvail, 'utf8') : null;
  const hadEnabled = fs.existsSync(nginxEnabled);

  const sockVer = fs.existsSync(`/run/php/php${phpVer}-fpm.sock`) ? phpVer : '8.3';
  const vhost = [
    'server {',
    '    listen 80;',
    `    server_name ${domain} www.${domain};`,
    `    root ${webRoot};`,
    '    index index.php index.html;',
    '    # Hardening: block XML-RPC & wp-config.php access',
    '    location = /xmlrpc.php { deny all; return 403; }',
    '    location ~* wp-config\\.php { deny all; }',
    '    location / {',
    '        try_files $uri $uri/ /index.php?$args;',
    '    }',
    '    location ~ \\.php$ {',
    '        include fastcgi_params;',
    '        fastcgi_param SCRIPT_FILENAME $document_root$fastcgi_script_name;',
    `        fastcgi_pass unix:/run/php/php${sockVer}-fpm.sock;`,
    '    }',
    '}',
    '',
  ].join('\n');

  try {
    if (hadAvail && !fs.existsSync(`${nginxAvail}.bak`)) fs.writeFileSync(`${nginxAvail}.bak`, prevAvail, 'utf8');
    fs.writeFileSync(tmpAvail, vhost, 'utf8');
    fs.renameSync(tmpAvail, nginxAvail);
    if (!hadEnabled) fs.symlinkSync(nginxAvail, nginxEnabled);
    execFileSync('nginx', ['-t'], { timeout: 5000 });
    execFileSync('systemctl', ['reload', 'nginx'], { timeout: 5000 });
  } catch (err) {
    try {
      if (fs.existsSync(tmpAvail)) fs.unlinkSync(tmpAvail);
      if (!hadEnabled && fs.existsSync(nginxEnabled)) fs.unlinkSync(nginxEnabled);
      if (hadAvail && prevAvail !== null) fs.writeFileSync(nginxAvail, prevAvail, 'utf8');
    } catch { /* ignore */ }
    throw new Error(`Nginx vhost update failed: ${err.message}`);
  }
}

export function registerAppInstallerRoutes(app, { requireAuth, loadState, saveState, DATA_DIR }) {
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
      const rootResolved = path.resolve(dom.root || '');
      if (rootResolved !== ws && !rootResolved.startsWith(`${ws}${path.sep}`)) {
        res.status(403).json({ error: 'Forbidden: domain root is outside your workspaceDir' });
        return null;
      }
    }
    return dom;
  }

  // ── 1. One-Click App Catalog ──
  app.get('/api/apps/one-click/catalog', requireAuth, (_req, res) => {
    res.json({
      ok: true,
      apps: [
        { id: 'wordpress', name: 'WordPress', runtime: 'PHP + MariaDB', desc: 'Auto DB, wp-config hardening, XML-RPC block & Auto-Update toggle' },
        { id: 'ghost', name: 'Ghost CMS', runtime: 'Node.js + MySQL/SQLite', desc: 'Headless publishing stack with Nginx reverse proxy' },
        { id: 'nextcloud', name: 'Nextcloud', runtime: 'PHP + MariaDB', desc: 'Private cloud drive & team collaboration suite' },
      ],
    });
  });

  // ── 2. Inspect Installed App + WordPress Plugins/Themes/Auto-Update Status ──
  app.get('/api/domains/:id/app', requireAuth, (req, res) => {
    const state = loadState();
    const dom = assertOwnedDomain(req, res, state);
    if (!dom) return;

    const root = dom.root || '';
    const wpConfigPath = path.join(root, 'wp-config.php');
    const wpVersionPath = path.join(root, 'wp-includes', 'version.php');
    const hasWp = Boolean(root && fs.existsSync(wpConfigPath));
    const hasGhost = Boolean(root && fs.existsSync(path.join(root, 'config.production.json')));
    const hasNextcloud = Boolean(root && fs.existsSync(path.join(root, 'config', 'config.php')));

    let wordpress = null;
    if (hasWp) {
      let version = '6.x';
      let autoUpdate = Boolean(dom.installedApp?.autoUpdate);
      try {
        if (fs.existsSync(wpVersionPath)) {
          const vRaw = fs.readFileSync(wpVersionPath, 'utf8');
          const m = vRaw.match(/\$wp_version\s*=\s*['"]([^'"]+)['"]/);
          if (m) version = m[1];
        }
        const cfgRaw = fs.readFileSync(wpConfigPath, 'utf8');
        if (/define\(\s*['"]WP_AUTO_UPDATE_CORE['"]\s*,\s*(?:true|['"]minor['"])\s*\)/i.test(cfgRaw)) {
          autoUpdate = true;
        } else if (/define\(\s*['"]WP_AUTO_UPDATE_CORE['"]\s*,\s*false\s*\)/i.test(cfgRaw)) {
          autoUpdate = false;
        }
      } catch { /* ignore */ }

      const listDirNames = (dir) => {
        try {
          if (!fs.existsSync(dir)) return [];
          return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
        } catch { return []; }
      };

      wordpress = {
        version,
        autoUpdate,
        xmlRpcBlocked: Boolean(dom.installedApp?.xmlRpcBlocked ?? true),
        plugins: listDirNames(path.join(root, 'wp-content', 'plugins')),
        themes: listDirNames(path.join(root, 'wp-content', 'themes')),
      };
    }

    const detectedId = hasWp ? 'wordpress' : hasGhost ? 'ghost' : hasNextcloud ? 'nextcloud' : (dom.installedApp?.id || null);
    res.json({
      ok: true,
      installedApp: detectedId ? { ...(dom.installedApp || {}), id: detectedId } : null,
      wordpress,
    });
  });

  // ── 3. 1-Click Install App (WordPress / Ghost / Nextcloud) ──
  app.post('/api/domains/:id/install-app', requireAuth, (req, res) => {
    const state = loadState();
    const dom = assertOwnedDomain(req, res, state);
    if (!dom) return;

    const b = req.body || {};
    const appId = String(b.app || '').trim().toLowerCase();
    if (!['wordpress', 'ghost', 'nextcloud'].includes(appId)) {
      return res.status(400).json({ error: 'Supported apps: wordpress, ghost, nextcloud' });
    }

    const dryRun = Boolean(b.dryRun);
    const owner = dom.owner || (req.user?.role === 'subuser' ? req.user.username : 'admin');
    const dbInfo = provisionAppDatabase({
      state,
      DATA_DIR,
      baseSlug: `${dom.domain.split('.')[0]}_${appId.slice(0, 3)}`,
      owner,
    });

    try {
      fs.mkdirSync(dom.root, { recursive: true, mode: 0o755 });

      if (appId === 'wordpress') {
        if (!dryRun && hasBin('curl') && hasBin('tar')) {
          const tmpTgz = `/tmp/wp-${dom.id}.tar.gz`;
          execFileSync('curl', ['-fsSL', '-o', tmpTgz, 'https://wordpress.org/latest.tar.gz'], { timeout: 120000 });
          execFileSync('tar', ['-xzf', tmpTgz, '-C', dom.root, '--strip-components=1'], { timeout: 60000 });
          try { fs.unlinkSync(tmpTgz); } catch { /* ignore */ }
        }
        const salt = () => crypto.randomBytes(24).toString('hex');
        const wpConfig = [
          '<?php',
          `define('DB_NAME', '${dbInfo.dbName}');`,
          `define('DB_USER', '${dbInfo.dbUser}');`,
          `define('DB_PASSWORD', '${dbInfo.dbPass}');`,
          `define('DB_HOST', 'localhost');`,
          `define('DB_CHARSET', 'utf8mb4');`,
          `define('AUTH_KEY', '${salt()}');`,
          `define('SECURE_AUTH_KEY', '${salt()}');`,
          `define('LOGGED_IN_KEY', '${salt()}');`,
          `define('NONCE_KEY', '${salt()}');`,
          `define('DISALLOW_FILE_EDIT', true);`,
          `define('WP_AUTO_UPDATE_CORE', 'minor');`,
          `$table_prefix = 'wp_';`,
          `if (!defined('ABSPATH')) { define('ABSPATH', __DIR__ . '/'); }`,
          `require_once ABSPATH . 'wp-settings.php';`,
          '',
        ].join('\n');
        fs.writeFileSync(path.join(dom.root, 'wp-config.php'), wpConfig, { mode: 0o640 });
        if (!dryRun) hardenWordPressNginx(dom.domain, dom.root, dom.phpVersion || '8.3');
      } else if (appId === 'ghost') {
        const ghostPort = dom.proxyPort || 2368;
        const ghostCfg = {
          url: `https://${dom.domain}`,
          server: { port: ghostPort, host: '127.0.0.1' },
          database: dbInfo.backend === 'mariadb'
            ? {
                client: 'mysql',
                connection: { host: '127.0.0.1', user: dbInfo.dbUser, password: dbInfo.dbPass, database: dbInfo.dbName },
              }
            : {
                client: 'sqlite3',
                connection: { filename: path.join(dom.root, 'content', 'data', 'ghost.db') },
              },
        };
        fs.mkdirSync(path.join(dom.root, 'content', 'data'), { recursive: true });
        fs.writeFileSync(path.join(dom.root, 'config.production.json'), JSON.stringify(ghostCfg, null, 2), { mode: 0o640 });
        if (!dryRun && hasBin('ghost')) {
          spawnSync('ghost', ['install', 'local', '--no-prompt'], { cwd: dom.root, timeout: 120000 });
        }
      } else if (appId === 'nextcloud') {
        if (!dryRun && hasBin('curl') && hasBin('tar')) {
          const tmpBz2 = `/tmp/nc-${dom.id}.tar.bz2`;
          execFileSync('curl', ['-fsSL', '-o', tmpBz2, 'https://download.nextcloud.com/server/releases/latest.tar.bz2'], { timeout: 180000 });
          execFileSync('tar', ['-xjf', tmpBz2, '-C', dom.root, '--strip-components=1'], { timeout: 90000 });
          try { fs.unlinkSync(tmpBz2); } catch { /* ignore */ }
        }
        fs.mkdirSync(path.join(dom.root, 'config'), { recursive: true, mode: 0o750 });
        const autoCfg = [
          '<?php',
          '$AUTOCONFIG = [',
          `  "dbtype" => "${dbInfo.backend === 'mariadb' ? 'mysql' : 'sqlite'}",`,
          `  "dbname" => "${dbInfo.dbName}",`,
          `  "dbuser" => "${dbInfo.dbUser}",`,
          `  "dbpass" => "${dbInfo.dbPass}",`,
          '  "dbhost" => "localhost",',
          `  "directory" => "${path.join(dom.root, 'data')}",`,
          '];',
          '',
        ].join('\n');
        fs.writeFileSync(path.join(dom.root, 'config', 'autoconfig.php'), autoCfg, { mode: 0o640 });
      }

      dom.installedApp = {
        id: appId,
        installedAt: new Date().toISOString(),
        dbName: dbInfo.dbName,
        dbUser: dbInfo.dbUser,
        dbBackend: dbInfo.backend,
        autoUpdate: true,
        xmlRpcBlocked: appId === 'wordpress',
      };
      saveState(state);

      res.status(201).json({
        ok: true,
        installedApp: dom.installedApp,
        database: { name: dbInfo.dbName, user: dbInfo.dbUser, backend: dbInfo.backend },
      });
    } catch (err) {
      res.status(500).json({ error: err.message || '1-Click App install failed' });
    }
  });

  // ── 4. WordPress Auto-Update & Security Hardening Toggle ──
  app.put('/api/domains/:id/app/wordpress', requireAuth, (req, res) => {
    const state = loadState();
    const dom = assertOwnedDomain(req, res, state);
    if (!dom) return;

    const autoUpdate = Boolean(req.body?.autoUpdate);
    const wpConfigPath = path.join(dom.root || '', 'wp-config.php');
    if (fs.existsSync(wpConfigPath)) {
      const raw = fs.readFileSync(wpConfigPath, 'utf8');
      if (!fs.existsSync(`${wpConfigPath}.bak`)) fs.writeFileSync(`${wpConfigPath}.bak`, raw, 'utf8');
      const val = autoUpdate ? `'minor'` : 'false';
      const next = /WP_AUTO_UPDATE_CORE/.test(raw)
        ? raw.replace(/define\(\s*['"]WP_AUTO_UPDATE_CORE['"]\s*,\s*[^)]+\);/, `define('WP_AUTO_UPDATE_CORE', ${val});`)
        : raw.replace('<?php', `<?php\ndefine('WP_AUTO_UPDATE_CORE', ${val});`);
      fs.writeFileSync(wpConfigPath, next, { mode: 0o640 });
    }
    dom.installedApp = { ...(dom.installedApp || { id: 'wordpress' }), autoUpdate };
    saveState(state);
    res.json({ ok: true, autoUpdate });
  });
}
