import { cors, requireUser, fail } from '../_lib/http.js';
import { readLogs } from '../_lib/monitoring.js';

export default async function handler(req, res) {
  if (cors(req, res)) return;
  try {
    if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
    const user = await requireUser(req, res);
    if (!user) return;
    const data = await readLogs({
      source: String(req.query.source || 'access'),
      vhost: String(req.query.vhost || ''),
      lines: Number(req.query.lines || 200),
      level: String(req.query.level || 'all'),
      statusClass: String(req.query.status || ''),
      q: String(req.query.q || ''),
    });
    return res.status(200).json(data);
  } catch (err) { return fail(res, err); }
}
