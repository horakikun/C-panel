import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const inodeCache = new Map(); // dir -> { usedInodes, ts }
const INODE_CACHE_TTL_MS = 30_000;

export function getWorkspaceInodeStats(workspaceDir, inodeLimit = 50000) {
  const limit = Math.max(1000, Number(inodeLimit) || 50000);
  if (!workspaceDir || !fs.existsSync(workspaceDir)) {
    return { usedInodes: 0, inodeLimit: limit, inodePercent: 0, warning: false };
  }

  const now = Date.now();
  const cached = inodeCache.get(workspaceDir);
  if (cached && now - cached.ts < INODE_CACHE_TTL_MS) {
    const pct = Number(((cached.usedInodes / limit) * 100).toFixed(1));
    return { usedInodes: cached.usedInodes, inodeLimit: limit, inodePercent: pct, warning: pct >= 90 };
  }

  let usedInodes = 0;
  try {
    const res = spawnSync('find', [workspaceDir], { encoding: 'utf8', timeout: 4000, maxBuffer: 8 * 1024 * 1024 });
    if (res.status === 0 && typeof res.stdout === 'string') {
      const lines = res.stdout.split('\n').filter(Boolean);
      usedInodes = lines.length;
    }
  } catch {
    usedInodes = cached?.usedInodes || 0;
  }

  inodeCache.set(workspaceDir, { usedInodes, ts: now });
  const inodePercent = Number(((usedInodes / limit) * 100).toFixed(1));
  return { usedInodes, inodeLimit: limit, inodePercent, warning: inodePercent >= 90 };
}

export function applySubUserCgroupQuotas(subUser) {
  const warnings = [];
  const q = subUser?.quotas || {};
  const hostCores = Math.max(1, os.cpus().length || 1);
  const cpuPct = Math.max(5, Math.min(100, Number(q.cpuPct) || 25));
  const ramMB = Math.max(128, Math.min(65536, Number(q.ramMB) || 512));
  const tasksMax = Math.max(32, Math.min(4096, Number(q.tasksMax) || 256));

  // Scale percentage of host cores to systemd CPUQuota (100% = 1 core)
  const cpuQuotaVal = `${Math.max(10, Math.round((cpuPct / 100) * hostCores * 100))}%`;
  const memMaxVal = `${ramMB}M`;
  const memHighVal = `${Math.max(96, Math.round(ramMB * 0.85))}M`;
  const rules = {
    CPUQuota: cpuQuotaVal,
    MemoryMax: memMaxVal,
    MemoryHigh: memHighVal,
    TasksMax: String(tasksMax),
  };

  const cleanUser = String(subUser?.username || '').replace(/[^a-z0-9_-]/g, '');
  if (!cleanUser) {
    return { ok: false, applied: false, method: 'none', uid: null, slice: null, rules, warnings: ['Invalid sub-user username'] };
  }

  const linuxUser = `hk_${cleanUser}`;
  let uid = null;
  try {
    const idRes = spawnSync('id', ['-u', linuxUser], { encoding: 'utf8', timeout: 3000 });
    if (idRes.status === 0 && /^\d+$/.test(String(idRes.stdout || '').trim())) {
      uid = String(idRes.stdout).trim();
    }
  } catch { /* ignore */ }

  let applied = false;
  let method = 'planned';
  const tenantSliceName = `horeki-tenant-${cleanUser}.slice`;

  // 1. Write tenant systemd slice + user-<uid>.slice drop-in when systemd unit dir is writable
  try {
    const systemdDir = '/etc/systemd/system';
    if (fs.existsSync(systemdDir)) {
      const sliceContent = [
        '# Managed by Horeki c-Panel — Hard cgroup v2 tenant quota',
        '[Unit]',
        `Description=Horeki Tenant Slice (${linuxUser})`,
        '',
        '[Slice]',
        'CPUAccounting=yes',
        'MemoryAccounting=yes',
        'TasksAccounting=yes',
        `CPUQuota=${rules.CPUQuota}`,
        `MemoryMax=${rules.MemoryMax}`,
        `MemoryHigh=${rules.MemoryHigh}`,
        `TasksMax=${rules.TasksMax}`,
        '',
      ].join('\n');
      fs.writeFileSync(path.join(systemdDir, tenantSliceName), sliceContent, { mode: 0o644 });

      if (uid) {
        const dropInDir = path.join(systemdDir, `user-${uid}.slice.d`);
        fs.mkdirSync(dropInDir, { recursive: true, mode: 0o755 });
        fs.writeFileSync(path.join(dropInDir, '50-horeki-quota.conf'), [
          '# Managed by Horeki c-Panel',
          '[Slice]',
          'CPUAccounting=yes',
          'MemoryAccounting=yes',
          'TasksAccounting=yes',
          `CPUQuota=${rules.CPUQuota}`,
          `MemoryMax=${rules.MemoryMax}`,
          `MemoryHigh=${rules.MemoryHigh}`,
          `TasksMax=${rules.TasksMax}`,
          '',
        ].join('\n'), { mode: 0o644 });
      }

      const reload = spawnSync('systemctl', ['daemon-reload'], { encoding: 'utf8', timeout: 6000 });
      if (reload.status === 0) {
        applied = true;
        method = 'systemd-slice';
      } else {
        warnings.push((reload.stderr || 'systemctl daemon-reload skipped').trim());
      }

      if (uid) {
        const setProp = spawnSync(
          'systemctl',
          [
            'set-property',
            `user-${uid}.slice`,
            `CPUQuota=${rules.CPUQuota}`,
            `MemoryMax=${rules.MemoryMax}`,
            `TasksMax=${rules.TasksMax}`,
          ],
          { encoding: 'utf8', timeout: 6000 }
        );
        if (setProp.status === 0) {
          applied = true;
          method = 'systemd-live';
        }
      }
    }
  } catch (err) {
    warnings.push(`systemd slice write skipped: ${err.message}`);
  }

  // 2. Direct cgroup v2 sysfs fallback if active user-<uid>.slice exists in /sys/fs/cgroup
  if (uid) {
    const cgBase = `/sys/fs/cgroup/user.slice/user-${uid}.slice`;
    try {
      if (fs.existsSync(cgBase)) {
        const periodUs = 100000;
        const quotaUs = Math.max(10000, Math.round((cpuPct / 100) * hostCores * periodUs));
        if (fs.existsSync(path.join(cgBase, 'cpu.max'))) {
          fs.writeFileSync(path.join(cgBase, 'cpu.max'), `${quotaUs} ${periodUs}\n`);
        }
        if (fs.existsSync(path.join(cgBase, 'memory.max'))) {
          fs.writeFileSync(path.join(cgBase, 'memory.max'), `${ramMB * 1024 * 1024}\n`);
        }
        if (fs.existsSync(path.join(cgBase, 'pids.max'))) {
          fs.writeFileSync(path.join(cgBase, 'pids.max'), `${tasksMax}\n`);
        }
        applied = true;
        method = method === 'systemd-live' ? 'systemd+cgroupv2' : 'cgroupv2-sysfs';
      }
    } catch (err) {
      warnings.push(`cgroup v2 sysfs write skipped: ${err.message}`);
    }
  } else {
    warnings.push(`Linux OS user ${linuxUser} not provisioned yet — click Provision to activate live OS cgroups.`);
  }

  return {
    ok: true,
    applied,
    method,
    uid,
    linuxUser,
    slice: uid ? `user-${uid}.slice` : tenantSliceName,
    rules,
    warnings,
  };
}
