import supabase from '../db-client.js';
import { cors, requireUser, fail } from '../_lib/http.js';

export default async function handler(req, res) {
  if (cors(req, res)) return;
  try {
    const user = await requireUser(req, res);
    if (!user) return;
    if (req.method !== 'DELETE') return res.status(405).json({ error: 'Method not allowed' });
    const { error } = await supabase.from('domains').delete().eq('id', req.query.id);
    if (error) throw error;
    return res.status(200).json({ ok: true });
  } catch (err) { return fail(res, err); }
}
