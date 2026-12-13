import supabase from './db-client.js';
import { cors, requireUser, fail } from './_lib/http.js';

const shape = (r) => ({
  id: String(r.id), address: r.address, domain: String(r.address).split('@')[1] || '',
  quota: r.quota, used: r.used || 0, forwarders: Array.isArray(r.forwarders) ? r.forwarders : [], status: r.status,
});

export default async function handler(req, res) {
  if (cors(req, res)) return;
  try {
    const user = await requireUser(req, res);
    if (!user) return;
    if (req.method === 'GET') {
      const { data, error } = await supabase.from('emails').select('*').order('id', { ascending: false });
      if (error) throw error;
      return res.status(200).json({ emails: (data || []).map(shape) });
    }
    if (req.method === 'POST') {
      const { address, quota = 1024 } = req.body || {};
      const clean = String(address || '').trim().toLowerCase();
      if (!clean.includes('@')) return res.status(400).json({ error: 'Valid email address required' });
      const { data, error } = await supabase.from('emails').insert({ address: clean, quota: Number(quota) || 1024, used: 0, forwarders: [], status: 'active' }).select('*').single();
      if (error) throw error;
      return res.status(201).json({ email: shape(data) });
    }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) { return fail(res, err); }
}
