import os from 'node:os';
import { cors, requireUser, fail } from './_lib/http.js';
import { collectMetrics } from './_lib/monitoring.js';

// Back-compat with the repo store (/api/stats) — same fields as horeki-api,
// now enriched with per-core CPU, memory breakdown and real net rates.
export default async function handler(req, res) {
  if (cors(req, res)) return;
  try {
    if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
    const user = await requireUser(req, res);
    if (!user) return;
    const m = await collectMetrics();
    let localIpv4 = '127.0.0.1';
    const nets = os.networkInterfaces();
    outer: for (const name of Object.keys(nets)) for (const net of nets[name] || []) if (net.family === 'IPv4' && !net.internal) { localIpv4 = net.address; break outer; }
    const primaryDisk = m.disks.find((d) => d.mount === '/') || m.disks[0];
    const rxTotal = m.network.interfaces.filter((i) => i.name !== 'lo').reduce((a, i) => a + i.rxBytes, 0);
    const txTotal = m.network.interfaces.filter((i) => i.name !== 'lo').reduce((a, i) => a + i.txBytes, 0);
    return res.status(200).json({
      hostname: m.hostname,
      platform: m.platform,
      uptimeSeconds: m.uptimeSeconds,
      ips: { publicIpv4: localIpv4, localIpv4 },
      cpu: {
        model: m.cpu.model || 'Unknown CPU',
        cores: m.cpu.logicalCores,
        usagePercent: m.cpu.usagePercent ?? 0,
        loadAvg: m.cpu.loadAvg,
        perCore: m.cpu.perCore,
        breakdown: { user: m.cpu.user, system: m.cpu.system, iowait: m.cpu.iowait, idle: m.cpu.idle },
      },
      memory: { totalBytes: m.memory.totalBytes, usedBytes: m.memory.usedBytes, freeBytes: m.memory.freeBytes, percent: m.memory.usedPercent, breakdown: m.memory },
      disk: primaryDisk ? { totalBytes: primaryDisk.totalBytes, usedBytes: primaryDisk.usedBytes, freeBytes: primaryDisk.availableBytes, percent: primaryDisk.usedPercent } : { totalBytes: 0, usedBytes: 0, freeBytes: 0, percent: 0 },
      network: { rxBytes: rxTotal, txBytes: txTotal, rxBps: m.network.rxBps, txBps: m.network.txBps, selectedInterface: m.network.selectedInterface },
      timestamp: m.timestamp,
    });
  } catch (err) { return fail(res, err); }
}
