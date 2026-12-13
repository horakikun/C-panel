import { cors } from './_lib/http.js';

export default async function handler(req, res) {
  if (cors(req, res)) return;
  return res.status(200).json({ ok: true });
}
