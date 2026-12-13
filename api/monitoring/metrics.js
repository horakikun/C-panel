import supabase from '../db-client.js';
import { cors, requireUser, fail } from '../_lib/http.js';
import { collectMetrics } from '../_lib/monitoring.js';

// Throttled REAL snapshot persistence (at most 1 row/min per warm instance).
// Telemetry itself is always served live from /proc — the DB row is a copy.
let lastSnapshotAt = 0;
async function persistSnapshot(m) {
  const now = Date.now();
  if (now - lastSnapshotAt < 60000) return;
  lastSnapshotAt = now;
  try {
    const primaryDisk = m.disks.find((d) => d.mount === '/') || m.disks[0];
    await supabase.from('monitoring_snapshots').insert({
      cpu_percent: m.cpu.usagePercent,
      mem_percent: m.memory.usedPercent,
      rx_bps: m.network.rxBps,
      tx_bps: m.network.txBps,
      disk_read_bps: primaryDisk?.readBps ?? null,
      disk_write_bps: primaryDisk?.writeBps ?? null,
      hostname: m.hostname,
    });
  } catch { /* persistence is best-effort; live /proc read already succeeded */ }
}

export default async function handler(req, res) {
  if (cors(req, res)) return;
  try {
    if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
    const user = await requireUser(req, res);
    if (!user) return;
    const iface = typeof req.query.iface === 'string' ? req.query.iface : undefined;
    const metrics = await collectMetrics(iface);
    persistSnapshot(metrics);
    return res.status(200).json(metrics);
  } catch (err) { return fail(res, err); }
}
