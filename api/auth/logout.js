import supabase from '../db-client.js';
import { cors } from '../_lib/http.js';

// Best-effort server-side session revoke. The panel (src/server) keeps its own
// session store and deletes the token there; this Vercel/Supabase variant
// invalidates the access token so a copied Bearer token cannot be replayed
// after logout. Logout must never fail from the user's point of view — the
// frontend always clears its local token — so every error is swallowed and
// the response is still 200.
export default async function handler(req, res) {
  if (cors(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  try {
    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    if (token && supabase?.auth?.admin?.signOut) {
      await supabase.auth.admin.signOut(token).catch(() => {});
    }
  } catch {
    /* ignore — local token is already being discarded by the client */
  }
  return res.status(200).json({ ok: true });
}
