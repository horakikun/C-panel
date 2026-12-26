#!/usr/bin/env node
// Standalone scheduled backup runner invoked by /etc/cron.d/horeki-backups
// Usage: node /opt/horeki/app/src/server/run-backup.js [--owner <username|__admin__>]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';

const DATA_DIR = process.env.HOREKI_DATA_DIR || '/opt/horeki/data';
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const BACKUPS_DIR = path.join(DATA_DIR, 'backups');

const ownerIdx = process.argv.indexOf('--owner');
const owner = ownerIdx !== -1 ? String(process.argv[ownerIdx + 1] || '__admin__').trim() : '__admin__';

if (!fs.existsSync(STATE_FILE)) {
  console.error('State file not found:', STATE_FILE);
  process.exit(1);
}

const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
if (!Array.isArray(state.backups)) state.backups = [];
fs.mkdirSync(BACKUPS_DIR, { recursive: true, mode: 0o700 });

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const isTenant = owner !== '__admin__';
const subUser = isTenant ? (state.subUsers || []).find((u) => u.username === owner) : null;

if (isTenant && !subUser) {
  console.error('Sub-user not found:', owner);
  process.exit(1);
}

const name = isTenant ? `auto-${owner}-${stamp}` : `auto-full-${stamp}`;
const archivePath = path.join(BACKUPS_DIR, `${name}.tar.gz`);
const targets = [];

if (isTenant) {
  if (subUser.workspaceDir && fs.existsSync(subUser.workspaceDir)) {
    targets.push(subUser.workspaceDir);
  }
  const dbDir = path.join(DATA_DIR, 'databases');
  for (const dbName of subUser.scopedDatabases || []) {
    const sqliteFile = path.join(dbDir, `${dbName}.sqlite`);
    if (fs.existsSync(sqliteFile)) targets.push(sqliteFile);
  }
} else {
  if (fs.existsSync('/var/www')) targets.push('/var/www');
  if (fs.existsSync('/opt/horeki/apps')) targets.push('/opt/horeki/apps');
  const dbDir = path.join(DATA_DIR, 'databases');
  if (fs.existsSync(dbDir)) targets.push(dbDir);
  targets.push(STATE_FILE);
}

if (targets.length === 0) {
  console.log('Nothing to back up for', owner);
  process.exit(0);
}

execFileSync('tar', ['-czf', archivePath, '--ignore-failed-read', ...targets], { timeout: 120000 });
const sizeMb = Number((fs.statSync(archivePath).size / (1024 * 1024)).toFixed(2));

let remotePath = null;
let storage = 'Local NVMe';

const remoteCfg = (state.backupRemotes || {})[owner];
const rcloneConf = path.join(DATA_DIR, 'rclone', `${owner}.conf`);
const sched = isTenant ? (state.tenantBackupSchedules || {})[owner] : state.backupSchedule;

if (remoteCfg?.provider && remoteCfg.provider !== 'none' && sched?.uploadRemote !== false && fs.existsSync(rcloneConf)) {
  const dest = `${remoteCfg.remoteName || 'horeki_remote'}:${remoteCfg.bucketPath || ''}/${name}.tar.gz`.replace(/\/+/g, '/').replace(':/', ':');
  const up = spawnSync('rclone', ['copyto', archivePath, dest, '--config', rcloneConf], { encoding: 'utf8', timeout: 300000 });
  if (up.status === 0) {
    remotePath = dest;
    storage = `Remote (${remoteCfg.provider})`;
  } else {
    console.error('rclone upload failed:', up.stderr);
  }
}

state.backups.unshift({
  id: crypto.randomUUID(),
  name,
  type: isTenant ? 'files' : 'full',
  owner: isTenant ? owner : 'admin',
  size: sizeMb,
  createdAt: new Date().toISOString(),
  status: 'completed',
  storage,
  filePath: archivePath,
  remotePath,
});

// Prune old backups past retentionDays
const retentionDays = Math.max(1, Number(sched?.retentionDays) || 14);
const cutoff = Date.now() - retentionDays * 86400 * 1000;
state.backups = state.backups.filter((b) => {
  if ((b.owner || 'admin') !== (isTenant ? owner : 'admin')) return true;
  if (new Date(b.createdAt).getTime() >= cutoff) return true;
  try { if (b.filePath && fs.existsSync(b.filePath)) fs.unlinkSync(b.filePath); } catch { /* ignore */ }
  return false;
});

fs.writeFileSync(`${STATE_FILE}.tmp.${process.pid}`, JSON.stringify(state, null, 2), { mode: 0o600 });
fs.renameSync(`${STATE_FILE}.tmp.${process.pid}`, STATE_FILE);
console.log(`Backup ${name}.tar.gz completed (${sizeMb} MB, ${storage})`);
