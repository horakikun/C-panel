import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';

function ownerKey(user) {
  return user?.role === 'subuser' ? String(user.username || '') : '__admin__';
}

function getRcloneInfo() {
  const res = spawnSync('rclone', ['version'], { encoding: 'utf8', timeout: 3000 });
  if (res.error || res.status !== 0) {
    return { installed: false, version: '' };
  }
  const firstLine = String(res.stdout || '').split('\n')[0] || 'rclone installed';
  return { installed: true, version: firstLine.trim() };
}

function sanitizeRcloneVal(v) {
  return String(v || '').replace(/[\r\n\0]/g, '').trim();
}

function writeRcloneConfigFile(confDir, owner, cfg) {
  fs.mkdirSync(confDir, { recursive: true, mode: 0o700 });
  const confPath = path.join(confDir, `${owner}.conf`);
  const remoteName = 'horeki_remote';

  if (!cfg || cfg.provider === 'none') {
    try { if (fs.existsSync(confPath)) fs.unlinkSync(confPath); } catch { /* ignore */ }
    return confPath;
  }

  let lines = [`[${remoteName}]`];
  if (cfg.provider === 's3') {
    lines.push('type = s3');
    lines.push(`provider = ${sanitizeRcloneVal(cfg.s3Provider || 'AWS')}`);
    lines.push(`access_key_id = ${sanitizeRcloneVal(cfg.accessKeyId)}`);
    lines.push(`secret_access_key = ${sanitizeRcloneVal(cfg.secretAccessKey)}`);
    if (cfg.region) lines.push(`region = ${sanitizeRcloneVal(cfg.region)}`);
    if (cfg.endpoint) lines.push(`endpoint = ${sanitizeRcloneVal(cfg.endpoint)}`);
  } else if (cfg.provider === 'b2') {
    lines.push('type = b2');
    lines.push(`account = ${sanitizeRcloneVal(cfg.accountId)}`);
    lines.push(`key = ${sanitizeRcloneVal(cfg.applicationKey)}`);
  } else if (cfg.provider === 'gdrive') {
    lines.push('type = drive');
    lines.push('scope = drive.file');
    if (cfg.clientId) lines.push(`client_id = ${sanitizeRcloneVal(cfg.clientId)}`);
    if (cfg.clientSecret) lines.push(`client_secret = ${sanitizeRcloneVal(cfg.clientSecret)}`);
    if (cfg.rootFolderId) lines.push(`root_folder_id = ${sanitizeRcloneVal(cfg.rootFolderId)}`);
    lines.push(`token = ${sanitizeRcloneVal(cfg.tokenJson)}`);
  }

  fs.writeFileSync(confPath, `${lines.join('\n')}\n`, { mode: 0o600 });
  return confPath;
}

function maskRemoteOut(cfg) {
  if (!cfg || cfg.provider === 'none') {
    return { configured: false, provider: 'none', bucketPath: '' };
  }
  return {
    configured: true,
    provider: cfg.provider,
    bucketPath: cfg.bucketPath || '',
    region: cfg.region || '',
    endpoint: cfg.endpoint || '',
    accountLabel: cfg.accessKeyId
      ? `${cfg.accessKeyId.slice(0, 4)}…`
      : cfg.accountId
        ? `${cfg.accountId.slice(0, 4)}…`
        : cfg.rootFolderId || 'Google Drive',
  };
}

export function registerBackupRoutes(app, { requireAuth, loadState, saveState, DATA_DIR }) {
  const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
  const RCLONE_DIR = path.join(DATA_DIR, 'rclone');
  fs.mkdirSync(BACKUPS_DIR, { recursive: true, mode: 0o700 });
  fs.mkdirSync(RCLONE_DIR, { recursive: true, mode: 0o700 });

  function getSchedule(state, user) {
    if (user?.role === 'subuser') {
      if (!state.tenantBackupSchedules) state.tenantBackupSchedules = {};
      if (!state.tenantBackupSchedules[user.username]) {
        state.tenantBackupSchedules[user.username] = {
          daily: false,
          weekly: false,
          monthly: false,
          retentionDays: 14,
          uploadRemote: true,
        };
      }
      return state.tenantBackupSchedules[user.username];
    }
    if (!state.backupSchedule) {
      state.backupSchedule = { daily: false, weekly: true, monthly: false, retentionDays: 14, uploadRemote: true };
    }
    return state.backupSchedule;
  }

  function syncAllBackupCrons(state) {
    try {
      if (!fs.existsSync('/etc/cron.d')) return;
      const runner = path.resolve(process.cwd(), 'src/server/run-backup.js');
      const runnerPath = fs.existsSync(runner) ? runner : '/opt/horeki/app/src/server/run-backup.js';
      const nodeBin = process.execPath || '/usr/bin/node';

      const lines = ['# Managed by Horeki c-Panel Backup Scheduler'];
      const addEntries = (sched, owner) => {
        if (!sched) return;
        const cmd = `HOREKI_DATA_DIR=${DATA_DIR} ${nodeBin} ${runnerPath} --owner ${owner} >> /var/log/horeki-backup.log 2>&1`;
        if (sched.daily) lines.push(`0 3 * * * root ${cmd}`);
        if (sched.weekly) lines.push(`0 4 * * 0 root ${cmd}`);
        if (sched.monthly) lines.push(`0 5 1 * * root ${cmd}`);
      };

      addEntries(state.backupSchedule, '__admin__');
      for (const [uname, sched] of Object.entries(state.tenantBackupSchedules || {})) {
        if (/^[a-z0-9_-]{3,24}$/.test(uname)) {
          addEntries(sched, uname);
        }
      }

      fs.writeFileSync('/etc/cron.d/horeki-backups', `${lines.join('\n')}\n`, { mode: 0o644 });
    } catch { /* non-root or container without cron.d */ }
  }

  // ── 1. List Backups + Schedule + Rclone Status (Tenant Scoped) ──
  app.get('/api/backups', requireAuth, (req, res) => {
    const state = loadState();
    const isSub = req.user?.role === 'subuser';
    const oKey = ownerKey(req.user);

    const visible = (state.backups || [])
      .filter((b) => (!isSub ? true : b.owner === req.user.username))
      .map((b) => {
        const fp = b.filePath || path.join(BACKUPS_DIR, `${b.name}.tar.gz`);
        const exists = fs.existsSync(fp);
        const size = exists ? Number((fs.statSync(fp).size / (1024 * 1024)).toFixed(2)) : (b.size || 0);
        return { ...b, size, exists, remote: Boolean(b.remotePath) };
      });

    const rclone = getRcloneInfo();
    const remoteCfg = (state.backupRemotes || {})[oKey] || null;
    res.json({
      backups: visible,
      schedule: getSchedule(state, req.user),
      directory: BACKUPS_DIR,
      rclone,
      remoteConfig: maskRemoteOut(remoteCfg),
    });
  });

  // ── 2. Install rclone (Admin Only) ──
  app.post('/api/backups/install-rclone', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const script = path.resolve(process.cwd(), 'deploy/setup-backups.sh');
    const alt = '/opt/horeki/app/deploy/setup-backups.sh';
    const target = fs.existsSync(script) ? script : (fs.existsSync(alt) ? alt : '');
    if (!target) return res.status(404).json({ error: 'deploy/setup-backups.sh not found' });

    const r = spawnSync('bash', [target], { encoding: 'utf8', timeout: 120000 });
    if (r.error || r.status !== 0) {
      return res.status(500).json({ error: (r.stderr || r.stdout || r.error?.message || 'rclone install failed').trim() });
    }
    res.json({ ok: true, rclone: getRcloneInfo(), output: String(r.stdout || '').trim() });
  });

  // ── 3. Remote Storage Config (S3 / Backblaze B2 / Google Drive) ──
  app.get('/api/backups/remote', requireAuth, (req, res) => {
    const state = loadState();
    const oKey = ownerKey(req.user);
    const cfg = (state.backupRemotes || {})[oKey] || null;
    res.json({ ok: true, rclone: getRcloneInfo(), remoteConfig: maskRemoteOut(cfg) });
  });

  app.put('/api/backups/remote', requireAuth, (req, res) => {
    const b = req.body || {};
    const provider = ['none', 's3', 'b2', 'gdrive'].includes(b.provider) ? b.provider : 'none';
    const oKey = ownerKey(req.user);
    const state = loadState();
    if (!state.backupRemotes) state.backupRemotes = {};

    if (provider === 'none') {
      delete state.backupRemotes[oKey];
      writeRcloneConfigFile(RCLONE_DIR, oKey, { provider: 'none' });
      saveState(state);
      return res.json({ ok: true, remoteConfig: maskRemoteOut(null) });
    }

    const prev = state.backupRemotes[oKey] || {};
    const bucketPath = sanitizeRcloneVal(b.bucketPath || prev.bucketPath || '').replace(/^\/+/, '');
    if (provider !== 'gdrive' && !bucketPath) {
      return res.status(400).json({ error: 'Bucket / path name is required for S3 or Backblaze B2' });
    }

    let cfg = { provider, remoteName: 'horeki_remote', bucketPath };
    if (provider === 's3') {
      const accessKeyId = sanitizeRcloneVal(b.accessKeyId || prev.accessKeyId);
      const secretAccessKey = sanitizeRcloneVal(b.secretAccessKey || prev.secretAccessKey);
      if (!accessKeyId || !secretAccessKey) {
        return res.status(400).json({ error: 'S3 Access Key ID and Secret Access Key required' });
      }
      cfg = {
        ...cfg,
        s3Provider: sanitizeRcloneVal(b.s3Provider || prev.s3Provider || 'AWS'),
        accessKeyId,
        secretAccessKey,
        region: sanitizeRcloneVal(b.region || prev.region || 'us-east-1'),
        endpoint: sanitizeRcloneVal(b.endpoint ?? prev.endpoint ?? ''),
      };
    } else if (provider === 'b2') {
      const accountId = sanitizeRcloneVal(b.accountId || prev.accountId);
      const applicationKey = sanitizeRcloneVal(b.applicationKey || prev.applicationKey);
      if (!accountId || !applicationKey) {
        return res.status(400).json({ error: 'Backblaze B2 Account ID and Application Key required' });
      }
      cfg = { ...cfg, accountId, applicationKey };
    } else if (provider === 'gdrive') {
      const tokenJson = sanitizeRcloneVal(b.tokenJson || prev.tokenJson);
      if (!tokenJson) {
        return res.status(400).json({ error: 'Google Drive rclone OAuth token JSON is required' });
      }
      cfg = {
        ...cfg,
        clientId: sanitizeRcloneVal(b.clientId ?? prev.clientId ?? ''),
        clientSecret: sanitizeRcloneVal(b.clientSecret ?? prev.clientSecret ?? ''),
        rootFolderId: sanitizeRcloneVal(b.rootFolderId ?? prev.rootFolderId ?? ''),
        tokenJson,
      };
    }

    writeRcloneConfigFile(RCLONE_DIR, oKey, cfg);
    state.backupRemotes[oKey] = cfg;
    saveState(state);
    res.json({ ok: true, remoteConfig: maskRemoteOut(cfg) });
  });

  app.post('/api/backups/remote/test', requireAuth, (req, res) => {
    const rclone = getRcloneInfo();
    if (!rclone.installed) {
      return res.status(400).json({ error: 'rclone is not installed on this host' });
    }
    const oKey = ownerKey(req.user);
    const state = loadState();
    const cfg = (state.backupRemotes || {})[oKey];
    const confPath = path.join(RCLONE_DIR, `${oKey}.conf`);
    if (!cfg || cfg.provider === 'none' || !fs.existsSync(confPath)) {
      return res.status(400).json({ error: 'No remote storage configured yet' });
    }

    const target = cfg.bucketPath ? `horeki_remote:${cfg.bucketPath}` : 'horeki_remote:';
    const r = spawnSync('rclone', ['lsd', target, '--config', confPath, '--max-depth', '1'], {
      encoding: 'utf8',
      timeout: 15000,
    });
    if (r.error || r.status !== 0) {
      return res.status(502).json({ error: (r.stderr || r.stdout || r.error?.message || 'Remote connection test failed').trim() });
    }
    res.json({ ok: true, message: `Connected to ${cfg.provider} (${target})` });
  });

  // ── 4. Create Backup (Local + Optional Remote Cloud Upload) ──
  app.post('/api/backups', requireAuth, (req, res) => {
    const b = req.body || {};
    const isSub = req.user?.role === 'subuser';
    const oKey = ownerKey(req.user);
    const type = ['full', 'database', 'files'].includes(b.type) ? b.type : 'full';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const name = isSub ? `${req.user.username}-${type}-${stamp}` : `${type}-${stamp}`;
    const archivePath = path.join(BACKUPS_DIR, `${name}.tar.gz`);

    const targets = [];
    if (isSub) {
      const ws = req.user.workspaceDir;
      if ((type === 'files' || type === 'full') && ws && fs.existsSync(ws)) {
        targets.push(ws);
      }
      if (type === 'database' || type === 'full') {
        const dbDir = path.join(DATA_DIR, 'databases');
        for (const dbName of req.user.scopedDatabases || []) {
          const sqlitePath = path.join(dbDir, `${dbName}.sqlite`);
          if (fs.existsSync(sqlitePath)) targets.push(sqlitePath);
        }
      }
      if (targets.length === 0 && ws) {
        fs.mkdirSync(ws, { recursive: true, mode: 0o750 });
        targets.push(ws);
      }
    } else {
      if (type === 'files' || type === 'full') {
        if (fs.existsSync('/var/www')) targets.push('/var/www');
        if (fs.existsSync('/opt/horeki/apps')) targets.push('/opt/horeki/apps');
      }
      if (type === 'database' || type === 'full') {
        const dbDir = path.join(DATA_DIR, 'databases');
        if (fs.existsSync(dbDir)) targets.push(dbDir);
        const stateFile = path.join(DATA_DIR, 'state.json');
        if (fs.existsSync(stateFile)) targets.push(stateFile);
      }
      if (targets.length === 0) {
        const marker = path.join(DATA_DIR, 'state.json');
        if (fs.existsSync(marker)) targets.push(marker);
      }
    }

    try {
      execFileSync('tar', ['-czf', archivePath, '--ignore-failed-read', ...targets], {
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 120000,
      });
      const sizeBytes = fs.existsSync(archivePath) ? fs.statSync(archivePath).size : 0;
      const sizeMb = Number((sizeBytes / (1024 * 1024)).toFixed(2));

      const state = loadState();
      let remotePath = null;
      let storageLabel = 'Local NVMe';
      const wantRemote = b.uploadRemote === true || String(b.storage || '').toLowerCase().includes('remote');
      const remoteCfg = (state.backupRemotes || {})[oKey];
      const confPath = path.join(RCLONE_DIR, `${oKey}.conf`);

      if (wantRemote) {
        if (!remoteCfg || remoteCfg.provider === 'none' || !fs.existsSync(confPath)) {
          return res.status(400).json({ error: 'Remote storage is not configured yet' });
        }
        const dest = `${remoteCfg.remoteName || 'horeki_remote'}:${remoteCfg.bucketPath || ''}/${name}.tar.gz`
          .replace(/\/+/g, '/')
          .replace(':/', ':');
        execFileSync('rclone', ['copyto', archivePath, dest, '--config', confPath], {
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 300000,
        });
        remotePath = dest;
        storageLabel = `Local + ${remoteCfg.provider.toUpperCase()}`;
      }

      const record = {
        id: crypto.randomUUID(),
        name,
        type,
        owner: isSub ? req.user.username : 'admin',
        size: sizeMb,
        createdAt: new Date().toISOString(),
        status: 'completed',
        storage: storageLabel,
        filePath: archivePath,
        remotePath,
      };
      state.backups.unshift(record);
      saveState(state);
      res.status(201).json({ ok: true, backup: { ...record, exists: true, remote: Boolean(remotePath) } });
    } catch (err) {
      res.status(500).json({ error: err.stderr?.toString?.() || err.message || 'Backup archive creation failed' });
    }
  });

  // ── 5. Download Backup ──
  app.get('/api/backups/:id/download', requireAuth, (req, res) => {
    const state = loadState();
    const b = (state.backups || []).find((x) => x.id === req.params.id);
    if (!b) return res.status(404).json({ error: 'Backup not found' });
    if (req.user?.role === 'subuser' && b.owner !== req.user.username) {
      return res.status(403).json({ error: 'Forbidden: backup belongs to another tenant' });
    }
    const fp = b.filePath || path.join(BACKUPS_DIR, `${b.name}.tar.gz`);
    if (!fs.existsSync(fp)) return res.status(404).json({ error: 'Backup archive file missing on disk' });
    res.download(fp, `${b.name}.tar.gz`);
  });

  // ── 6. 1-Click Restore (Supports Local + Remote Pull + Strict Tenant Boundary Check) ──
  app.post('/api/backups/:id/restore', requireAuth, (req, res) => {
    const state = loadState();
    const b = (state.backups || []).find((x) => x.id === req.params.id);
    if (!b) return res.status(404).json({ error: 'Backup not found' });
    if (req.user?.role === 'subuser' && b.owner !== req.user.username) {
      return res.status(403).json({ error: 'Forbidden: backup belongs to another tenant' });
    }

    const fp = b.filePath || path.join(BACKUPS_DIR, `${b.name}.tar.gz`);
    const oKey = ownerKey(req.user);
    const confPath = path.join(RCLONE_DIR, `${oKey}.conf`);

    try {
      // Pull from remote via rclone if local file is missing
      if (!fs.existsSync(fp)) {
        if (!b.remotePath || !fs.existsSync(confPath)) {
          return res.status(404).json({ error: 'Backup archive missing locally and no remote source configured' });
        }
        execFileSync('rclone', ['copyto', b.remotePath, fp, '--config', confPath], {
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 300000,
        });
      }

      // Inspect archive entries before extraction (anti-traversal & strict tenant scoping)
      const listOut = execFileSync('tar', ['-tzf', fp], { encoding: 'utf8', timeout: 30000 });
      const entries = listOut.split('\n').map((l) => l.trim()).filter(Boolean);
      const wsRel = req.user?.role === 'subuser'
        ? path.resolve(req.user.workspaceDir || `/var/www/tenants/${req.user.username}`).replace(/^\/+/, '')
        : null;
      const dbDirRel = path.join(DATA_DIR, 'databases').replace(/^\/+/, '');
      const allowedDbs = new Set(req.user?.scopedDatabases || []);

      for (const entry of entries) {
        const cleanEntry = entry.replace(/^\/+/, '').replace(/\/+$/, '');
        if (cleanEntry.includes('..')) {
          return res.status(400).json({ error: `Unsafe path traversal detected in archive: ${entry}` });
        }
        if (wsRel) {
          const inWs = cleanEntry === wsRel || cleanEntry.startsWith(`${wsRel}/`);
          const inScopedDb =
            cleanEntry.startsWith(`${dbDirRel}/`) &&
            allowedDbs.has(path.basename(cleanEntry, '.sqlite'));
          if (!inWs && !inScopedDb) {
            return res.status(403).json({ error: `Archive contains path outside your tenant scope: ${entry}` });
          }
        }
      }

      execFileSync('tar', ['-xzf', fp, '-C', '/'], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 });
      res.json({ ok: true, message: `Restored ${b.name} successfully` });
    } catch (err) {
      res.status(500).json({ error: err.stderr?.toString?.() || err.message || 'Restore failed' });
    }
  });

  // ── 7. Delete Backup ──
  app.delete('/api/backups/:id', requireAuth, (req, res) => {
    const state = loadState();
    const idx = (state.backups || []).findIndex((x) => x.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Backup not found' });
    const target = state.backups[idx];
    if (req.user?.role === 'subuser' && target.owner !== req.user.username) {
      return res.status(403).json({ error: 'Forbidden: backup belongs to another tenant' });
    }

    const [removed] = state.backups.splice(idx, 1);
    const fp = removed.filePath || path.join(BACKUPS_DIR, `${removed.name}.tar.gz`);
    try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch { /* ignore */ }
    saveState(state);
    res.json({ ok: true });
  });

  // ── 8. Update Automated Cron Schedule ──
  app.put('/api/backups/schedule', requireAuth, (req, res) => {
    const state = loadState();
    const cur = getSchedule(state, req.user);
    const b = req.body || {};
    const updated = {
      daily: Boolean(b.daily ?? cur.daily),
      weekly: Boolean(b.weekly ?? cur.weekly),
      monthly: Boolean(b.monthly ?? cur.monthly),
      retentionDays: Math.max(1, Math.min(365, Number(b.retentionDays ?? cur.retentionDays) || 14)),
      uploadRemote: b.uploadRemote !== undefined ? Boolean(b.uploadRemote) : Boolean(cur.uploadRemote ?? true),
    };
    if (req.user?.role === 'subuser') {
      if (!state.tenantBackupSchedules) state.tenantBackupSchedules = {};
      state.tenantBackupSchedules[req.user.username] = updated;
    } else {
      state.backupSchedule = updated;
    }
    saveState(state);
    syncAllBackupCrons(state);
    res.json({ ok: true, schedule: updated });
  });
}
