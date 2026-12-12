// Real Linux telemetry collector — ZERO synthetic data.
// Reads only /proc, /sys, cgroup files and fs.statfs(). Rates (CPU%, net B/s,
// disk B/s & IOPS) are computed from deltas between consecutive samples held
// in module memory. On a cold start the first sample returns null rates with
// deltaValid=false instead of inventing numbers.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

const USER_HZ = 100; // standard Linux USER_HZ on x86_64/aarch64
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const readText = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const readNum = (p) => { const t = readText(p); if (t === null) return null; const n = Number(t.trim()); return Number.isFinite(n) ? n : null; };
const exists = (p) => { try { fs.accessSync(p); return true; } catch { return false; } };

function execFileP(cmd, args, timeout = 3000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      resolve({ ok: !err, stdout: String(stdout || ''), error: err ? String(err.message || err) : null });
    });
  });
}

/* ───────────────────────── CPU ───────────────────────── */
function parseProcStat() {
  const raw = readText('/proc/stat');
  if (!raw) return { total: null, perCore: [] };
  const parse = (line) => {
    const f = line.split(/\s+/).slice(1).map(Number);
    const [user, nice, system, idle, iowait = 0, irq = 0, softirq = 0, steal = 0] = f;
    const total = user + nice + system + idle + iowait + irq + softirq + steal;
    return { user, nice, system, idle, iowait, irq, softirq, steal, total };
  };
  let total = null; const perCore = [];
  for (const line of raw.split('\n')) {
    if (/^cpu\s/.test(line)) total = parse(line);
    else if (/^cpu\d+\s/.test(line)) perCore.push(parse(line));
  }
  const ctxt = /^ctxt\s+(\d+)/m.exec(raw)?.[1];
  return { total, perCore, ctxt: ctxt ? Number(ctxt) : null };
}
function diffPct(prev, cur) {
  if (!prev || !cur) return null;
  const dt = cur.total - prev.total;
  if (dt <= 0) return null;
  const pct = (field) => Number((((cur[field] - prev[field]) / dt) * 100).toFixed(2));
  return {
    usagePercent: Number((100 - ((cur.idle - prev.idle) / dt) * 100).toFixed(2)),
    user: pct('user'), system: pct('system'), iowait: pct('iowait'), idle: pct('idle'),
    nice: pct('nice'), irq: pct('irq'), softirq: pct('softirq'), steal: pct('steal'),
  };
}
function cpuInfo() {
  const raw = readText('/proc/cpuinfo') || '';
  const model = /model name\s*:\s*(.+)/.exec(raw)?.[1]?.trim() || os.cpus()[0]?.model || null;
  const mhzList = [...raw.matchAll(/cpu MHz\s*:\s*([0-9.]+)/g)].map((m) => Number(m[1]));
  const phys = new Set([...raw.matchAll(/(?:physical id|core id)\s*:\s*(\d+)/g)].map((m) => m[0]));
  const logical = os.cpus().length;
  let freqGHz = null;
  const cur = readNum('/sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq');
  const maxF = readNum('/sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_max_freq');
  if (cur) freqGHz = Number((cur / 1e6).toFixed(2));
  else if (mhzList.length) freqGHz = Number((Math.max(...mhzList) / 1000).toFixed(2));
  else if (maxF) freqGHz = Number((maxF / 1e6).toFixed(2));
  return {
    model,
    physicalCores: phys.size ? phys.size : logical,
    logicalCores: logical,
    freqGHz,
  };
}
function cgroupLimits() {
  let memLimit = null, memCurrent = null, cpuQuotaCores = null;
  const maxRaw = (readText('/sys/fs/cgroup/memory.max') || '').trim();
  if (maxRaw && maxRaw !== 'max') memLimit = num(maxRaw, null);
  else {
    const v1 = readNum('/sys/fs/cgroup/memory/memory.limit_in_bytes');
    if (v1 && v1 < 1e15) memLimit = v1;
  }
  memCurrent = readNum('/sys/fs/cgroup/memory.current') ?? readNum('/sys/fs/cgroup/memory/memory.usage_in_bytes');
  const cpuMax = (readText('/sys/fs/cgroup/cpu.max') || '').trim().split(/\s+/);
  if (cpuMax.length === 2 && cpuMax[0] !== 'max') {
    const q = Number(cpuMax[0]), p = Number(cpuMax[1]);
    if (q > 0 && p > 0) cpuQuotaCores = Number((q / p).toFixed(2));
  }
  return { memLimit, memCurrent, cpuQuotaCores };
}

/* ───────────────────────── Memory ───────────────────────── */
function parseMeminfo() {
  const raw = readText('/proc/meminfo') || '';
  const m = {};
  for (const line of raw.split('\n')) {
    const mm = /^([A-Za-z(]+\(\d+\)):\s*(\d+)\s*kB/.exec(line) || /^(\w+):\s*(\d+)\s*kB/.exec(line);
    if (mm) m[mm[1]] = Number(mm[2]) * 1024;
  }
  return m;
}

/* ───────────────────────── Network ───────────────────────── */
function parseNetDev() {
  const raw = readText('/proc/net/dev') || '';
  const ifaces = [];
  for (const line of raw.split('\n').slice(2)) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const name = line.slice(0, idx).trim();
    const f = line.slice(idx + 1).trim().split(/\s+/).map(Number);
    if (!name || f.length < 16) continue;
    ifaces.push({
      name, rxBytes: f[0], rxPackets: f[1], rxErrors: f[2], rxDrops: f[3],
      txBytes: f[8], txPackets: f[9], txErrors: f[10], txDrops: f[11],
    });
  }
  return ifaces;
}
function countConnections() {
  const count = (file) => { const t = readText(file); return t ? Math.max(0, t.trim().split('\n').length - 1) : 0; };
  const established = (file) => {
    const t = readText(file); if (!t) return 0;
    return t.split('\n').slice(1).filter((l) => /\s01\s/.test(l)).length;
  };
  const tcpTotal = count('/proc/net/tcp') + count('/proc/net/tcp6');
  const udpTotal = count('/proc/net/udp') + count('/proc/net/udp6');
  return {
    tcpTotal, udpTotal, total: tcpTotal + udpTotal,
    tcpEstablished: established('/proc/net/tcp') + established('/proc/net/tcp6'),
  };
}

/* ───────────────────────── Disks ───────────────────────── */
function parseDiskstats() {
  const raw = readText('/proc/diskstats') || '';
  const map = new Map();
  for (const line of raw.split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length < 14) continue;
    map.set(f[2], {
      readsCompleted: num(f[3]), sectorsRead: num(f[5]), msReading: num(f[6]),
      writesCompleted: num(f[7]), sectorsWritten: num(f[9]), msWriting: num(f[10]),
      ioMs: num(f[12]),
    });
  }
  return map;
}
let lsblkCache = { at: 0, byDevice: null };
async function getLsblk() {
  if (lsblkCache.byDevice && Date.now() - lsblkCache.at < 30000) return lsblkCache.byDevice;
  const { ok, stdout } = await execFileP('lsblk', ['-J', '-b', '-o', 'NAME,TYPE,SIZE,MODEL,ROTA,TRAN,MOUNTPOINT,FSTYPE'], 3000);
  let byDevice = null;
  if (ok && stdout.trim()) {
    try {
      byDevice = new Map();
      const walk = (nodes) => {
        for (const n of nodes || []) {
          byDevice.set(n.name, {
            type: n.type || null, sizeBytes: num(n.size, null), model: n.model || null,
            rota: n.rota === null || n.rota === undefined ? null : Number(n.rota),
            transport: n.tran || null, mountpoint: n.mountpoint || null, fstype: n.fstype || null,
          });
          walk(n.children);
        }
      };
      walk(JSON.parse(stdout).blockdevices);
    } catch { byDevice = null; }
  }
  lsblkCache = { at: Date.now(), byDevice };
  return byDevice;
}
function baseDevice(source) {
  if (!source || !source.startsWith('/dev/')) return null;
  const name = source.slice(5).replace(/^mapper\//, '');
  const nvme = /^nvme\d+n\d+(?:p\d+)?$/.exec(name);
  if (nvme) return name.replace(/p\d+$/, '');
  const sd = /^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|hd[a-z]+)\d+$/.exec(name);
  if (sd) return sd[1];
  return name;
}
function sysBlockInfo(base) {
  if (!base) return {};
  const rota = readNum(`/sys/block/${base}/queue/rotational`);
  const modelRaw = readText(`/sys/block/${base}/device/model`) || readText(`/sys/block/${base}/device/vendor`);
  const transport = (readText(`/sys/block/${base}/device/transport`) || '').trim() || null;
  return { rota, model: modelRaw ? modelRaw.trim() : null, transport };
}
function nvmeTempC(base) {
  if (!base || !/^nvme/.test(base)) return null;
  try {
    const hwmon = fs.readdirSync('/sys/class/hwmon');
    for (const h of hwmon) {
      const name = (readText(`/sys/class/hwmon/${h}/name`) || '').trim();
      if (name !== 'nvme') continue;
      const t = readNum(`/sys/class/hwmon/${h}/temp1_input`);
      if (t !== null) return Number((t / 1000).toFixed(1));
    }
  } catch { /* unavailable in container — honest null */ }
  return null;
}
function classifyDrive({ base, rota, transport, fstype, source }) {
  if (transport === 'nvme' || (base && /^nvme/.test(base))) return 'NVMe';
  if (!source || !source.startsWith('/dev/') || fstype === 'overlay' || source === 'overlay') return 'Virtual / Container Volume';
  if (rota === 0) return 'SSD';
  if (rota === 1) return 'HDD';
  return 'Unknown';
}
const PSEUDO_FS = new Set(['proc', 'sysfs', 'devtmpfs', 'devpts', 'mqueue', 'cgroup', 'cgroup2', 'pstore', 'bpf', 'tracefs', 'debugfs', 'securityfs', 'tmpfs', 'ramfs', 'configfs', 'fusectl', 'hugetlbfs']);
function parseMounts() {
  const raw = readText('/proc/mounts') || '';
  const mounts = [];
  for (const line of raw.split('\n')) {
    const f = line.split(/\s+/);
    if (f.length < 3) continue;
    const [source, target, fstype] = f;
    const cleanTarget = target.replace(/\\040/g, ' ');
    if (PSEUDO_FS.has(fstype)) continue;
    if (/^\/(run|sys|proc|dev)(\/|$)/.test(cleanTarget) && cleanTarget !== '/') continue;
    try { if (!fs.statSync(cleanTarget).isDirectory()) continue; } catch { continue; }
    mounts.push({ source, mount: cleanTarget, fstype });
  }
  // Shortest mount path wins per source (bind mounts of the same fs reported once, prefer '/').
  mounts.sort((a, b) => a.mount.length - b.mount.length || a.mount.localeCompare(b.mount));
  const seenSource = new Set(); const seenTarget = new Set(); const out = [];
  for (const m of mounts) {
    const key = `${m.source}|${m.fstype}`;
    if (seenSource.has(key) || seenTarget.has(m.mount)) continue;
    seenSource.add(key); seenTarget.add(m.mount);
    out.push(m);
  }
  out.sort((a, b) => (a.mount === '/' ? -1 : b.mount === '/' ? 1 : a.mount.localeCompare(b.mount)));
  return out;
}

/* ───────────────────────── Sample state (deltas) ───────────────────────── */
let prev = null; // {at, statTotal, statPerCore, ctxt, net:Map, disk:Map}
const clampRate = (v) => (v === null || !Number.isFinite(v) || v < 0 ? null : Number(v.toFixed(2)));

/**
 * collectMetrics(requestedIface?)
 * Returns real telemetry. Rates are null on the very first sample after a
 * cold start (deltaValid=false) — the UI must show "collecting…", never fake.
 */
export async function collectMetrics(requestedIface) {
  const now = Date.now();
  const stat = parseProcStat();
  const loadRaw = (readText('/proc/loadavg') || '0 0 0 0/0 0').trim().split(/\s+/);
  const loadAvg = [num(loadRaw[0]), num(loadRaw[1]), num(loadRaw[2])];
  const uptimeSeconds = Math.floor(num((readText('/proc/uptime') || '0').split(/\s+/)[0]));
  const info = cpuInfo();
  const cg = cgroupLimits();
  const mem = parseMeminfo();
  const netNow = parseNetDev();
  const diskNow = parseDiskstats();
  const lsblk = await getLsblk();

  const p = prev;
  const dt = p ? Math.max(0.1, (now - p.at) / 1000) : 0;
  const deltaValid = Boolean(p && dt >= 0.1 && dt <= 30);
  const rate = (cur, old, scale = 1) => (deltaValid && old !== undefined ? clampRate(((cur - old) * scale) / dt) : null);

  const cpuDiff = p && stat.total ? diffPct(p.statTotal, stat.total) : null;
  const perCore = stat.perCore.map((c, i) => {
    const d = p && p.statPerCore[i] ? diffPct(p.statPerCore[i], c) : null;
    return d ? d.usagePercent : null;
  });
  const ctxtPerSec = deltaValid && stat.ctxt !== null && p.ctxt !== null ? clampRate((stat.ctxt - p.ctxt) / dt) : null;

  // Network interfaces with real delta rates
  const nic = os.networkInterfaces();
  const interfaces = netNow.map((n) => {
    const o = p?.net.get(n.name);
    const addrs = nic[n.name] || [];
    return {
      name: n.name,
      rxBytes: n.rxBytes, txBytes: n.txBytes,
      rxPackets: n.rxPackets, txPackets: n.txPackets,
      rxErrors: n.rxErrors, txErrors: n.txErrors, rxDrops: n.rxDrops, txDrops: n.txDrops,
      rxBps: o ? rate(n.rxBytes, o.rxBytes) : null,
      txBps: o ? rate(n.txBytes, o.txBytes) : null,
      ipv4: addrs.filter((a) => a.family === 'IPv4').map((a) => a.address),
      ipv6: addrs.filter((a) => a.family === 'IPv6').map((a) => a.address),
      linkSpeedMbps: (() => { const s = readNum(`/sys/class/net/${n.name}/speed`); return s && s > 0 ? s : null; })(),
      operState: (readText(`/sys/class/net/${n.name}/operstate`) || '').trim() || null,
    };
  });
  const nonLo = interfaces.filter((i) => i.name !== 'lo');
  let selected = nonLo.find((i) => i.name === requestedIface) || null;
  if (!selected) {
    selected = [...nonLo].sort((a, b) => (b.rxBytes + b.txBytes) - (a.rxBytes + a.txBytes))[0] || interfaces[0] || null;
  }

  // Disks / mounts
  const disks = parseMounts().map((mnt) => {
    let totalBytes = 0, availableBytes = 0, inodeUsedPercent = null;
    try {
      const s = fs.statfsSync(mnt.mount);
      totalBytes = Number(s.blocks) * Number(s.bsize);
      availableBytes = Number(s.bavail) * Number(s.bsize);
      if (Number(s.files) > 0) inodeUsedPercent = Number((((Number(s.files) - Number(s.ffree)) / Number(s.files)) * 100).toFixed(2));
    } catch { /* keep zeros — frontend shows unavailable */ }
    const usedBytes = Math.max(0, totalBytes - availableBytes);
    const base = baseDevice(mnt.source);
    const sys = sysBlockInfo(base);
    const blk = base && lsblk ? lsblk.get(base) : null;
    const rota = blk?.rota ?? sys.rota ?? null;
    const transport = blk?.transport || sys.transport || null;
    const dNow = base ? diskNow.get(base) : null;
    const dPrev = base && p ? p.disk.get(base) : null;
    const io = deltaValid && dNow && dPrev ? {
      readBps: rate(dNow.sectorsRead * 512, dPrev.sectorsRead * 512),
      writeBps: rate(dNow.sectorsWritten * 512, dPrev.sectorsWritten * 512),
      readIops: rate(dNow.readsCompleted, dPrev.readsCompleted),
      writeIops: rate(dNow.writesCompleted, dPrev.writesCompleted),
      activePercent: clampRate(Math.min(100, ((dNow.ioMs - dPrev.ioMs) / (dt * 1000)) * 100)),
    } : { readBps: null, writeBps: null, readIops: null, writeIops: null, activePercent: null };
    return {
      device: base, source: mnt.source, mount: mnt.mount, fstype: mnt.fstype,
      totalBytes, usedBytes, availableBytes,
      usedPercent: totalBytes ? Number(((usedBytes / totalBytes) * 100).toFixed(2)) : 0,
      inodeUsedPercent,
      driveType: classifyDrive({ base, rota, transport, fstype: mnt.fstype, source: mnt.source }),
      model: blk?.model || sys.model || null,
      rota, transport,
      temperatureC: nvmeTempC(base),
      smart: null,
      smartNote: 'Unavailable in container',
      ...io,
    };
  });

  // Memory (cgroup-aware: if LXC limit < host RAM, report the limit honestly)
  const hostTotal = mem.MemTotal || 0;
  const cgroupLimited = Boolean(cg.memLimit && cg.memLimit > 0 && cg.memLimit < hostTotal);
  const effTotal = cgroupLimited ? cg.memLimit : hostTotal;
  const usedBytes = Math.max(0, effTotal - (mem.MemAvailable || mem.MemFree || 0));
  const swapTotal = mem.SwapTotal || 0;
  const swapFree = mem.SwapFree || 0;

  // Save sample for next delta
  prev = {
    at: now, statTotal: stat.total, statPerCore: stat.perCore, ctxt: stat.ctxt,
    net: new Map(netNow.map((n) => [n.name, n])),
    disk: diskNow,
  };

  return {
    timestamp: now,
    hostname: os.hostname(),
    platform: `${os.type()} ${os.release()} ${os.arch()}`,
    sampleIntervalMs: p ? now - p.at : null,
    deltaValid,
    source: 'linux-proc',
    cpu: {
      usagePercent: cpuDiff ? cpuDiff.usagePercent : null,
      user: cpuDiff ? cpuDiff.user : null,
      system: cpuDiff ? cpuDiff.system : null,
      iowait: cpuDiff ? cpuDiff.iowait : null,
      idle: cpuDiff ? cpuDiff.idle : null,
      nice: cpuDiff ? cpuDiff.nice : null,
      irq: cpuDiff ? cpuDiff.irq : null,
      softirq: cpuDiff ? cpuDiff.softirq : null,
      steal: cpuDiff ? cpuDiff.steal : null,
      perCore,
      model: info.model,
      physicalCores: info.physicalCores,
      logicalCores: info.logicalCores,
      freqGHz: info.freqGHz,
      loadAvg,
      runningProcesses: num(loadRaw[3]?.split('/')[0]),
      totalProcesses: num(loadRaw[3]?.split('/')[1]),
      contextSwitchesPerSec: ctxtPerSec,
      cgroupCpuQuotaCores: cg.cpuQuotaCores,
    },
    uptimeSeconds,
    memory: {
      totalBytes: effTotal, hostTotalBytes: hostTotal,
      usedBytes, availableBytes: mem.MemAvailable || 0, freeBytes: mem.MemFree || 0,
      buffersBytes: mem.Buffers || 0, cacheBytes: mem.Cached || 0, slabBytes: mem.Slab || 0,
      usedPercent: effTotal ? Number(((usedBytes / effTotal) * 100).toFixed(2)) : 0,
      cgroupLimited, cgroupLimitBytes: cgroupLimited ? cg.memLimit : null,
      cgroupCurrentBytes: cg.memCurrent,
      swap: { totalBytes: swapTotal, usedBytes: Math.max(0, swapTotal - swapFree), freeBytes: swapFree },
    },
    disks,
    network: {
      selectedInterface: selected?.name || null,
      interfaces,
      rxBps: selected?.rxBps ?? null,
      txBps: selected?.txBps ?? null,
      rxTotalBytes: selected?.rxBytes ?? 0,
      txTotalBytes: selected?.txBytes ?? 0,
      connections: countConnections(),
    },
  };
}

/* ───────────────────────── Processes ───────────────────────── */
let prevProc = new Map();
const passwdUsers = (() => {
  const map = new Map();
  const raw = readText('/etc/passwd') || '';
  for (const line of raw.split('\n')) {
    const f = line.split(':');
    if (f.length >= 3) map.set(Number(f[2]), f[0]);
  }
  return map;
})();

export function collectProcesses(limit = 25) {
  const now = Date.now();
  const pageSize = os.constants?.PAGE_SIZE || 4096;
  let pids = [];
  try { pids = fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)).map(Number); } catch { return { timestamp: now, processes: [], totalProcesses: 0 }; }
  const totalMem = num(parseMeminfo().MemTotal) || os.totalmem();
  const nextPrev = new Map();
  const procs = [];
  let threadTotal = 0;
  for (const pid of pids) {
    const statRaw = readText(`/proc/${pid}/stat`);
    if (!statRaw) continue;
    const close = statRaw.lastIndexOf(')');
    if (close === -1) continue;
    const comm = statRaw.slice(statRaw.indexOf('(') + 1, close);
    const rest = statRaw.slice(close + 2).split(/\s+/);
    const state = rest[0];
    const utime = num(rest[11]), stime = num(rest[12]);
    const threads = num(rest[17]);
    threadTotal += threads;
    const ticks = utime + stime;
    nextPrev.set(pid, ticks);
    const old = prevProc.get(pid);
    const cpuPercent = old !== undefined && now > 0 ? clampRate(((ticks - old) / USER_HZ) * 100) : null;
    // cpuPercent above is per-sample-interval normalised by caller delta time below
    const statusRaw = readText(`/proc/${pid}/status`) || '';
    const uid = Number(/^Uid:\s+(\d+)/m.exec(statusRaw)?.[1] ?? -1);
    const vmRssKb = Number(/^VmRSS:\s+(\d+)/m.exec(statusRaw)?.[1] || 0);
    let ramBytes = vmRssKb * 1024;
    if (!ramBytes) {
      const statm = readText(`/proc/${pid}/statm`);
      if (statm) ramBytes = num(statm.trim().split(/\s+/)[1]) * pageSize;
    }
    const cmdRaw = readText(`/proc/${pid}/cmdline`);
    const command = cmdRaw ? cmdRaw.replace(/\0/g, ' ').trim() : comm;
    procs.push({
      pid, name: comm, command: command || comm,
      user: passwdUsers.get(uid) || String(uid),
      cpuPercentRaw: cpuPercent,
      ramBytes, ramPercent: totalMem ? Number(((ramBytes / totalMem) * 100).toFixed(2)) : 0,
      state, threads,
    });
  }
  const dt = collectProcesses._lastAt ? Math.max(0.1, (now - collectProcesses._lastAt) / 1000) : 0;
  for (const pr of procs) {
    pr.cpuPercent = pr.cpuPercentRaw !== null && dt > 0 && dt <= 30 ? clampRate(pr.cpuPercentRaw / dt) : null;
    delete pr.cpuPercentRaw;
  }
  prevProc = nextPrev;
  collectProcesses._lastAt = now;
  procs.sort((a, b) => (b.cpuPercent ?? -1) - (a.cpuPercent ?? -1) || b.ramBytes - a.ramBytes);
  return {
    timestamp: now, totalProcesses: pids.length, threadTotal,
    processes: procs.slice(0, Math.min(100, Math.max(1, Number(limit) || 25))),
  };
}

/* ───────────────────────── Services ───────────────────────── */
const SERVICE_DEFS = [
  { name: 'Nginx', units: ['nginx'] },
  { name: 'Horeki API', units: ['horeki-api'] },
  { name: 'MariaDB / MySQL', units: ['mariadb', 'mysql'] },
  { name: 'PHP-FPM', units: ['php8.3-fpm', 'php8.2-fpm', 'php8.1-fpm', 'php8.4-fpm', 'php-fpm'] },
  { name: 'SSH', units: ['sshd', 'ssh'] },
  { name: 'Fail2ban', units: ['fail2ban'] },
  { name: 'Docker', units: ['docker'] },
  { name: 'Redis', units: ['redis-server', 'redis'] },
];
let svcCache = { at: 0, data: null };
export async function collectServices() {
  if (svcCache.data && Date.now() - svcCache.at < 5000) return svcCache.data;
  const results = await Promise.all(SERVICE_DEFS.map(async (def) => {
    for (const unit of def.units) {
      const { stdout } = await execFileP('systemctl', ['is-active', unit], 1800);
      const state = stdout.trim();
      if (state === 'active') return { name: def.name, unit, status: 'running' };
      if (state === 'failed' || state === 'inactive') return { name: def.name, unit, status: state === 'failed' ? 'failed' : 'stopped' };
      // 'unknown' / empty → unit not present, try next alias
    }
    return { name: def.name, unit: def.units[0], status: 'unknown' };
  }));
  svcCache = { at: Date.now(), data: results };
  return results;
}

/* ───────────────────────── Logs ───────────────────────── */
const NGINX_DIR = '/var/log/nginx';
function listLogFiles(dir) {
  try {
    return fs.readdirSync(dir)
      .filter((f) => f.endsWith('.log'))
      .map((f) => {
        const p = path.join(dir, f);
        try { const s = fs.statSync(p); return { name: f, path: p, sizeBytes: s.size, modifiedAt: s.mtime.toISOString() }; }
        catch { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch { return []; }
}
const fileInfo = (p) => {
  try { const s = fs.statSync(p); return { path: p, exists: true, sizeBytes: s.size, modifiedAt: s.mtime.toISOString() }; }
  catch { return { path: p, exists: false, sizeBytes: 0, modifiedAt: null }; }
};
let journalCache = { at: 0, panel: null, system: null };
async function journalLines(unit, n = 300) {
  const args = unit ? ['-u', unit, '-n', String(n), '--no-pager', '-o', 'short-iso'] : ['-n', String(n), '--no-pager', '-o', 'short-iso'];
  const { stdout } = await execFileP('journalctl', args, 4000);
  return stdout ? stdout.split('\n').filter(Boolean) : [];
}
export async function getLogSources() {
  const all = listLogFiles(NGINX_DIR);
  const access = all.filter((f) => /access/i.test(f.name));
  const error = all.filter((f) => /error/i.test(f.name));
  // Other *.log in nginx dir that match neither go to error bucket only if named error.log variants; keep honest buckets.
  const panelFile = ['/var/log/horeki-api.log', '/opt/horeki/data/api.log', '/var/log/horeki/api.log'].map(fileInfo).find((f) => f.exists) || fileInfo('/var/log/horeki-api.log');
  const systemFiles = ['/var/log/syslog', '/var/log/auth.log'].map(fileInfo);
  return {
    timestamp: Date.now(),
    sources: {
      access: { label: 'Access Log', files: access },
      error: { label: 'Error Log', files: error },
      panel: { label: 'Panel / API', files: panelFile.exists ? [panelFile] : [], journalUnit: 'horeki-api' },
      system: { label: 'System / Auth', files: systemFiles.filter((f) => f.exists), journal: true },
    },
  };
}
function safeVhostFile(vhost, bucketFiles) {
  const clean = String(vhost || '').trim().toLowerCase();
  if (!clean || !/^[a-z0-9._-]+$/.test(clean) || clean.includes('..')) return null;
  return bucketFiles.find((f) => f.name.toLowerCase() === clean || f.name.toLowerCase() === `${clean}.log` || f.name.toLowerCase().replace(/\.log$/, '') === clean) || null;
}
function tailLines(filePath, maxLines = 1500) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const size = fs.fstatSync(fd).size;
    const CHUNK = 512 * 1024;
    const start = Math.max(0, size - CHUNK);
    const len = size - start;
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, start);
    let text = buf.toString('utf8');
    if (start > 0) { const nl = text.indexOf('\n'); if (nl !== -1) text = text.slice(nl + 1); }
    const lines = text.split('\n').filter((l) => l.length > 0);
    return lines.slice(-maxLines);
  } catch { return []; } finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch {} } }
}
function parseLogLine(raw, source) {
  const statusM = /"\s(\d{3})\b/.exec(raw) || /\s(\d{3})\s+\d+\s/.exec(raw);
  const status = statusM ? Number(statusM[1]) : null;
  const methodM = /"(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/.exec(raw);
  const pathM = /"(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+([^"\s]+)/.exec(raw);
  const ipM = /\b(\d{1,3}(?:\.\d{1,3}){3})\b/.exec(raw);
  const timeM = /\[([^\]]+)\]/.exec(raw) || /^(\d{4}[/-]\d{2}[/-]\d{2}[ T][0-9:.-]+(?:Z|[+-]\d{2}:?\d{2})?)/.exec(raw);
  let severity = 'info';
  const sevM = /\b(emerg|alert|crit|error|warn|notice|info|debug)\b/i.exec(raw);
  if (source === 'error' || source === 'panel' || source === 'system') {
    if (sevM) {
      const w = sevM[1].toLowerCase();
      severity = w === 'emerg' || w === 'alert' || w === 'crit' || w === 'error' ? 'error' : w === 'warn' ? 'warn' : 'info';
    }
  }
  if (status !== null) {
    if (status >= 500) severity = 'error';
    else if (status >= 400 && severity === 'info') severity = 'warn';
  }
  return {
    raw,
    time: timeM ? timeM[1] : null,
    ip: ipM ? ipM[1] : null,
    method: methodM ? methodM[1] : null,
    path: pathM ? pathM[1] : null,
    status, severity,
  };
}
/**
 * readLogs({source, vhost, lines, level, statusClass, q})
 * Unknown vhost → throws {status:400}. Missing file → entries:[] (never dummy).
 */
export async function readLogs({ source = 'access', vhost = '', lines = 200, level = 'all', statusClass = '', q = '' } = {}) {
  const src = ['access', 'error', 'panel', 'system'].includes(source) ? source : 'access';
  let rawLines = [];
  let file = null;
  let via = 'file';
  if (src === 'access' || src === 'error') {
    const all = listLogFiles(NGINX_DIR);
    const bucket = all.filter((f) => (src === 'access' ? /access/i.test(f.name) : /error/i.test(f.name)));
    let chosen = null;
    if (vhost) {
      chosen = safeVhostFile(vhost, bucket);
      if (!chosen) { const e = new Error(`Unknown ${src} log file "${vhost}". Available: ${bucket.map((f) => f.name).join(', ') || 'none'}`); e.status = 400; throw e; }
    } else {
      chosen = bucket.find((f) => f.name === (src === 'access' ? 'access.log' : 'error.log')) || bucket[0] || null;
    }
    if (chosen) { file = fileInfo(chosen.path); rawLines = tailLines(chosen.path); }
    else file = { path: path.join(NGINX_DIR, src === 'access' ? 'access.log' : 'error.log'), exists: false, sizeBytes: 0, modifiedAt: null };
  } else if (src === 'panel') {
    const now = Date.now();
    if (!journalCache.panel || now - journalCache.at > 3000) {
      journalCache.panel = await journalLines('horeki-api', 300);
      journalCache.at = now;
    }
    if (journalCache.panel && journalCache.panel.length) { rawLines = journalCache.panel; via = 'journalctl -u horeki-api'; file = { path: 'journalctl -u horeki-api -n 300 --no-pager', exists: true, sizeBytes: null, modifiedAt: new Date().toISOString() }; }
    else {
      const cand = ['/var/log/horeki-api.log', '/opt/horeki/data/api.log', '/var/log/horeki/api.log'].map(fileInfo).find((f) => f.exists);
      file = cand || fileInfo('/var/log/horeki-api.log');
      rawLines = cand ? tailLines(cand.path) : [];
    }
  } else {
    const now = Date.now();
    if (!journalCache.system || now - journalCache.at > 3000) {
      journalCache.system = await journalLines(null, 300);
      journalCache.at = now;
    }
    const sysFile = ['/var/log/syslog', '/var/log/auth.log'].map(fileInfo).find((f) => f.exists);
    if (sysFile) { file = sysFile; rawLines = tailLines(sysFile.path); via = 'file'; }
    else if (journalCache.system && journalCache.system.length) { rawLines = journalCache.system; via = 'journalctl'; file = { path: 'journalctl -n 300 --no-pager', exists: true, sizeBytes: null, modifiedAt: new Date().toISOString() }; }
    else file = fileInfo('/var/log/syslog');
  }

  let entries = rawLines.map((l) => parseLogLine(l, src));
  const windowCounts = {
    total: entries.length,
    error: entries.filter((e) => e.severity === 'error').length,
    warn: entries.filter((e) => e.severity === 'warn').length,
    info: entries.filter((e) => e.severity === 'info').length,
    status2xx: entries.filter((e) => e.status && e.status >= 200 && e.status < 300).length,
    status3xx: entries.filter((e) => e.status && e.status >= 300 && e.status < 400).length,
    status4xx: entries.filter((e) => e.status && e.status >= 400 && e.status < 500).length,
    status5xx: entries.filter((e) => e.status && e.status >= 500).length,
  };
  if (level && level !== 'all') entries = entries.filter((e) => e.severity === level);
  if (statusClass) {
    const base = Number(statusClass[0]) * 100;
    entries = entries.filter((e) => e.status !== null && e.status >= base && e.status < base + 100);
  }
  if (q) { const needle = String(q).toLowerCase(); entries = entries.filter((e) => e.raw.toLowerCase().includes(needle)); }
  const limit = Math.min(500, Math.max(1, Number(lines) || 200));
  entries = entries.slice(-limit);
  return {
    timestamp: Date.now(), source: src, vhost: vhost || null, via,
    file: file || { path: '', exists: false, sizeBytes: 0, modifiedAt: null },
    windowCounts, entries,
  };
}
