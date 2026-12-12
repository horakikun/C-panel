import supabase from './db-client.js';
import { cors, requireUser, fail } from './_lib/http.js';

const shape = (r) => ({ id: String(r.id), domain: r.domain, root: r.root, phpVersion: r.php_version, ssl: r.ssl, status: r.status, createdAt: r.created_at });

export default async function handler(req, res) {
  if (cors(req, res)) return;
  try {
    const user = await requireUser(req, res);
    if (!user) return;
    if (req.method === 'GET') {
      const { data, error } = await supabase.from('domains').select('*').order('id', { ascending: false });
      if (error) throw error;
      return res.status(200).json({ domains: (data || []).map(shape) });
    }
    if (req.method === 'POST') {
      const { domain, root, phpVersion = '8.3', proxyPort } = req.body || {};
      const clean = String(domain || '').trim().toLowerCase().replace(/[^a-z0-9.-]/g, '');
      if (!clean || !clean.includes('.')) return res.status(400).json({ error: 'Valid domain required' });
      const { data, error } = await supabase.from('domains').insert({
        domain: clean,
        root: String(root || `/var/www/${clean}`),
        php_version: String(phpVersion),
        ssl: false, status: 'active', proxy_port: proxyPort ? Number(proxyPort) : null,
      }).select('*').single();
      if (error) throw error;
      return res.status(201).json({ domain: shape(data) });
    }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) { return fail(res, err); }
}
