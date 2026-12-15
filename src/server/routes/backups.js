import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

export function registerBackupRoutes(app, { requireAuth, loadState, saveState, DATA_DIR }) {
  const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
  fs.mkdirSync(BACKUPS_DIR, { recursive: true, mode: 0o700 });

  function getSchedule(state) {
    if (!state.backupSchedule) {
      state.backupSchedule = { daily: false, weekly: true, monthly: false, retentionDays: 14 };
    }
    return state.backupSchedule;
  }

  function syncBackupCron(schedule) {
    try {
      const lines = ['# Managed by Horeki c-Panel Backup Scheduler'];
      const cmd = `tar -czf ${BACKUPS_DIR}/auto-$(date +\\%Y\\%m\\%d-\\%H\\%M).tar.gz /var/www /opt/horeki/data/state.json 2>/dev/null; find ${BACKUPS_DIR} -name "auto-*.tar.gz" -mtime +${Number(schedule.retentionDays) || 14} -delete`;
      if (schedule.daily) lines.push(`0 3 * * * root ${cmd}`);
      if (schedule.weekly) lines.push(`0 4 * * 0 root ${cmd}`);
      if (schedule.monthly) lines.push(`0 5 1 * * root ${cmd}`);
      if (fs.existsSync('/etc/cron.d')) {
        fs.writeFileSync('/etc/cron.d/horeki-backups', lines.join('\n') + '\n', { mode: 0o644 });
      }
    } catch { /* non-root or container without cron.d */ }
  }

  app.get('/api/backups', requireAuth, (_req, res) => {
    const state = loadState();
    const list = (state.backups || []).map((b) => {
      const fp = b.filePath || path.join(BACKUPS_DIR, `${b.name}.tar.gz`);
      const exists = fs.existsSync(fp);
      const size = exists ? Number((fs.statSync(fp).size / (1024 * 1024)).toFixed(2)) : (b.size || 0);
      return { ...b, size, exists };
    });
    res.json({ backups: list, schedule: getSchedule(state), directory: BACKUPS_DIR });
  });

  app.post('/api/backups', requireAuth, (req, res) => {
    const b = req.body || {};
    const type = ['full', 'database', 'files'].includes(b.type) ? b.type : 'full';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const name = `${type}-${stamp}`;
    const archivePath = path.join(BACKUPS_DIR, `${name}.tar.gz`);

    const targets = [];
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

    try {
      if (targets.length === 0) {
        const marker = path.join(DATA_DIR, 'state.json');
        if (fs.existsSync(marker)) targets.push(marker);
      }
      execFileSync('tar', ['-czf', archivePath, '--ignore-failed-read', ...targets], {
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 120000,
      });
      const sizeBytes = fs.existsSync(archivePath) ? fs.statSync(archivePath).size : 0;
      const sizeMb = Number((sizeBytes / (1024 * 1024)).toFixed(2));
      const record = {
        id: crypto.randomUUID(),
        name,
        type,
        size: sizeMb,
        createdAt: new Date().toISOString(),
        status: 'completed',
        storage: String(b.storage || 'Local NVMe'),
        filePath: archivePath,
      };
      const state = loadState();
      state.backups.unshift(record);
      saveState(state);
      res.status(201).json({ ok: true, backup: record });
    } catch (err) {
      res.status(500).json({ error: err.stderr?.toString?.() || err.message || 'Backup archive creation failed' });
    }
  });

  app.get('/api/backups/:id/download', requireAuth, (req, res) => {
    const state = loadState();
    const b = (state.backups || []).find((x) => x.id === req.params.id);
    if (!b) return res.status(404).json({ error: 'Backup not found' });
    const fp = b.filePath || path.join(BACKUPS_DIR, `${b.name}.tar.gz`);
    if (!fs.existsSync(fp)) return res.status(404).json({ error: 'Backup archive file missing on disk' });
    res.download(fp, `${b.name}.tar.gz`);
  });

  app.post('/api/backups/:id/restore', requireAuth, (req, res) => {
    const state = loadState();
    const b = (state.backups || []).find((x) => x.id === req.params.id);
    if (!b) return res.status(404).json({ error: 'Backup not found' });
    const fp = b.filePath || path.join(BACKUPS_DIR, `${b.name}.tar.gz`);
    if (!fs.existsSync(fp)) return res.status(404).json({ error: 'Backup archive file missing on disk' });
    try {
      execFileSync('tar', ['-xzf', fp, '-C', '/'], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 });
      res.json({ ok: true, message: `Restored ${b.name} successfully` });
    } catch (err) {
      res.status(500).json({ error: err.stderr?.toString?.() || err.message || 'Restore failed' });
    }
  });

  app.delete('/api/backups/:id', requireAuth, (req, res) => {
    const state = loadState();
    const idx = (state.backups || []).findIndex((x) => x.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Backup not found' });
    const [removed] = state.backups.splice(idx, 1);
    const fp = removed.filePath || path.join(BACKUPS_DIR, `${removed.name}.tar.gz`);
    try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch { /* ignore */ }
    saveState(state);
    res.json({ ok: true });
  });

  app.put('/api/backups/schedule', requireAuth, (req, res) => {
    const state = loadState();
    const cur = getSchedule(state);
    const b = req.body || {};
    state.backupSchedule = {
      daily: Boolean(b.daily ?? cur.daily),
      weekly: Boolean(b.weekly ?? cur.weekly),
      monthly: Boolean(b.monthly ?? cur.monthly),
      retentionDays: Math.max(1, Math.min(365, Number(b.retentionDays ?? cur.retentionDays) || 14)),
    };
    saveState(state);
    syncBackupCron(state.backupSchedule);
    res.json({ ok: true, schedule: state.backupSchedule });
  });
}
