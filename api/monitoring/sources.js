import { cors, requireUser, fail } from '../_lib/http.js';
import { getLogSources } from '../_lib/monitoring.js';

export default async function handler(req, res) {
  if (cors(req, res)) return;
  try {
    if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
    const user = await requireUser(req, res);
    if (!user) return;
    return res.status(200).json(await getLogSources());
  } catch (err) { return fail(res, err); }
}
