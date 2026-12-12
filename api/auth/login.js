import { createClient } from '@supabase/supabase-js';
import { cors, fail } from '../_lib/http.js';

function anonClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
  return createClient(url, key);
}

// Repo login contract: POST {username,password} -> {token,user}
// username may be a full email or a bare username (mapped to <name>@horeki.local).
export default async function handler(req, res) {
  if (cors(req, res)) return;
  try {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const { username, password } = req.body || {};
    const raw = String(username || '').trim();
    const email = raw.includes('@') ? raw : `${raw}@horeki.local`;
    const supabase = anonClient();
    const { data, error } = await supabase.auth.signInWithPassword({ email, password: String(password || '') });
    if (error || !data.session) return res.status(401).json({ error: 'Invalid credentials' });
    return res.status(200).json({
      token: data.session.access_token,
      user: { username: raw.includes('@') ? email.split('@')[0] : raw, email },
    });
  } catch (err) { return fail(res, err); }
}
