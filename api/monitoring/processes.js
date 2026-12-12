import { cors, requireUser, fail } from '../_lib/http.js';
import { collectProcesses, collectServices } from '../_lib/monitoring.js';

export default async function handler(req, res) {
  if (cors(req, res)) return;
  try {
    if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
    const user = await requireUser(req, res);
    if (!user) return;
    const limit = Number(req.query.limit || 25);
    const [proc, services] = await Promise.all([
      Promise.resolve(collectProcesses(limit)),
      collectServices().catch(() => []),
    ]);
    return res.status(200).json({ ...proc, services });
  } catch (err) { return fail(res, err); }
}
