import supabase from '../db-client.js';

export function cors(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') { res.status(204).end(); return true; }
  return false;
}

/** Verify Supabase session token (Bearer header or ?token= for SSE). Returns user or null. */
export async function verifyUser(req) {
  const token = (req.headers.authorization || '').replace('Bearer ', '').trim() || req.query?.token || '';
  if (!token) return null;
  try {
    const { data: { user }, error } = await supabase.auth.getUser(token);
    if (error || !user) return null;
    return user;
  } catch { return null; }
}

export async function requireUser(req, res) {
  const user = await verifyUser(req);
  if (!user) { res.status(401).json({ error: 'Unauthorized — sign in to Horeki c-Panel first' }); return null; }
  return user;
}

export function fail(res, err) {
  console.error('API error:', err);
  res.status(err?.status || 500).json({ error: err?.message || 'Internal server error' });
}
