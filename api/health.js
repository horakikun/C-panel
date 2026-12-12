import os from 'node:os';
import { cors } from './_lib/http.js';

export default async function handler(req, res) {
  if (cors(req, res)) return;
  let localIpv4 = '127.0.0.1';
  const nets = os.networkInterfaces();
  outer: for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) { localIpv4 = net.address; break outer; }
    }
  }
  return res.status(200).json({ ok: true, hostname: os.hostname(), uptime: Math.floor(os.uptime()), ips: { publicIpv4: localIpv4, localIpv4 } });
}
