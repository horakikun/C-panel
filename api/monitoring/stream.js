import { cors, verifyUser } from '../_lib/http.js';
import { collectMetrics } from '../_lib/monitoring.js';

// SSE stream of real /proc samples (1s). Frontend polls as a fallback;
// EventSource cannot send Authorization headers, so ?token= is accepted.
export default async function handler(req, res) {
  if (cors(req, res)) return;
  const user = await verifyUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  const send = async () => {
    try {
      const m = await collectMetrics(req.query.iface || undefined);
      res.write(`data: ${JSON.stringify(m)}\n\n`);
    } catch (e) {
      res.write(`event: error\ndata: ${JSON.stringify({ error: String(e?.message || e) })}\n\n`);
    }
  };
  await send();
  const timer = setInterval(send, 1000);
  req.on('close', () => clearInterval(timer));
}
