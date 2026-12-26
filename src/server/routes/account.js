import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { generateTotpSecret, otpauthUri, verifyTotp } from '../lib/totp.js';

/* ───────────────────────── helpers shared with login/auth ───────────────────────── */

export function ipAllowed(state, ip) {
  const list = state?.security?.ipAllowlist;
  if (!list || !list.enabled || !Array.isArray(list.entries) || list.entries.length === 0) return true;
  const clean = normalizeIp(String(ip || ''));
  return list.entries.some((entry) => ipMatchesEntry(clean, entry));
}

function normalizeIp(ip) {
  let v = ip.trim();
  if (v.startsWith('::ffff:') && /^\d+\.\d+\.\d+\.\d+$/.test(v.slice(7))) v = v.slice(7);
  return v;
}

function ipMatchesEntry(ip, entryRaw) {
  const entry = String(entryRaw || '').trim();
  if (!entry) return false;
  if (entry.includes('/')) {
    // CIDR match (IPv4 only for simplicity)
    const [base, bitsStr] = entry.split('/');
    const bits = Number(bitsStr);
    if (!net.isIPv4(ip) || !net.isIPv4(base) || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
    const toInt = (a) => a.split('.').reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (toInt(ip) & mask) === (toInt(base) & mask);
  }
  return ip === entry;
}

/** Returns { ok } or { ok: false, error, needsTotp? } for the login handler. */
export function checkLoginSecondFactor(state, code) {
  const tfa = state?.security?.twoFactor;
  if (!tfa?.enabled || !tfa.secret) return { ok: true };
  if (verifyTotp(tfa.secret, code)) return { ok: true };
  return { ok: false, error: 'Two-factor code required or invalid', needsTotp: true };
}

/** Resolves a Bearer token to a session-like record (session token OR API token). */
export function resolveApiToken(state, token) {
  if (!token || !token.startsWith('hki_') || !Array.isArray(state?.security?.apiTokens)) return null;
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  const rec = state.security.apiTokens.find((t) => t.hash === hash);
  if (!rec) return null;
  if (rec.expiresAt && Date.now() > new Date(rec.expiresAt).getTime()) return null;
  rec.lastUsed = new Date().toISOString();
  return { username: state.admin?.username || 'admin', kind: 'api-token', tokenId: rec.id, scopes: rec.scopes || ['*'] };
}

function sha256Token(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function ensureSecurity(state) {
  if (!state.security) state.security = {};
  if (!state.security.twoFactor) state.security.twoFactor = { enabled: false, secret: null, pendingSecret: null, enabledAt: null };
  if (!state.security.ipAllowlist) state.security.ipAllowlist = { enabled: false, entries: [] };
  if (!Array.isArray(state.security.apiTokens)) state.security.apiTokens = [];
  return state.security;
}

const hasBin = (bin) => {
  try {
    execFileSync('which', [bin], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

/* ───────────────────────── routes ───────────────────────── */

export function registerAccountRoutes(app, { requireAuth, loadState, saveState, getClientIp }) {
  /* ── Live TLS audit (real handshake against the domain) ── */
  app.get('/api/ssl/audit', requireAuth, (req, res) => {
    const host = String(req.query.domain || '').trim().toLowerCase();
    if (!host || !/^[a-z0-9.-]+$/.test(host)) return res.status(400).json({ error: 'Valid domain required (?domain=example.com)' });
    const port = Number(req.query.port || 443);

    const started = Date.now();
    let settled = false;
    const socket = tls.connect(
      { host, port, servername: host, rejectUnauthorized: false, timeout: 8000 },
      () => {
        if (settled) return;
        settled = true;
        const cert = socket.getPeerCertificate(true) || {};
        const proto = socket.getProtocol?.() || null;
        const cipher = socket.getCipher?.() || null;
        const authorized = socket.authorized === true;
        socket.end();

        const validTo = cert.valid_to ? new Date(cert.valid_to) : null;
        const daysLeft = validTo ? Math.round((validTo.getTime() - Date.now()) / 86400000) : null;
        const sans = (cert.subjectaltname || '')
          .split(',')
          .map((s) => s.trim().replace(/^DNS:/, ''))
          .filter(Boolean);

        // Grade: protocol + cipher strength + cert trust + validity
        let score = 100;
        const parts = [];
        const tlsOk = proto === 'TLSv1.3' ? 20 : proto === 'TLSv1.2' ? 16 : 8;
        parts.push({ label: `Protocol ${proto || 'unknown'}`, score: tlsOk });
        score -= 20 - tlsOk;
        const aead = /GCM|CHACHA20|CCM/i.test(cipher?.name || '');
        const ciphScore = aead ? 20 : 12;
        parts.push({ label: `Cipher ${cipher?.name || 'unknown'}`, score: ciphScore });
        score -= 20 - ciphScore;
        const trustScore = authorized ? 20 : 12;
        parts.push({ label: authorized ? 'Chain trusted' : 'Chain not trusted (self-signed / incomplete)', score: trustScore });
        score -= 20 - trustScore;
        const validScore = daysLeft !== null && daysLeft > 15 ? 20 : daysLeft !== null && daysLeft > 0 ? 12 : 0;
        parts.push({ label: daysLeft !== null ? `Validity ${daysLeft} day(s) left` : 'Validity unknown', score: validScore });
        score -= 20 - validScore;
        score = Math.max(0, Math.min(100, score));
        const grade = score >= 95 ? 'A+' : score >= 85 ? 'A' : score >= 75 ? 'B' : score >= 60 ? 'C' : score >= 45 ? 'D' : 'F';

        res.json({
          ok: true,
          host,
          port,
          latencyMs: Date.now() - started,
          protocol: proto,
          cipher: cipher?.name || null,
          authorized,
          issuer: cert.issuer || null,
          subject: cert.subject || null,
          validFrom: cert.valid_from || null,
          validTo: cert.valid_to || null,
          daysLeft,
          sans,
          serial: cert.serialNumber || null,
          fingerprint256: cert.fingerprint256 || null,
          grade,
          score,
          parts,
        });
      }
    );
    socket.on('error', (err) => {
      if (settled) return;
      settled = true;
      res.status(502).json({ error: `TLS probe failed: ${err.message}`, host, port });
    });
    socket.on('timeout', () => {
      if (settled) return;
      settled = true;
      socket.destroy();
      res.status(504).json({ error: 'TLS probe timed out', host, port });
    });
  });

  /* ── ACME / cert tooling availability (real binary detection) ── */
  app.get('/api/ssl/acme', requireAuth, (_req, res) => {
    res.json({
      ok: true,
      certbot: hasBin('certbot'),
      openssl: hasBin('openssl'),
      client: hasBin('certbot') ? "Certbot (Let's Encrypt ACME v2)" : hasBin('openssl') ? 'OpenSSL (local self-signed fallback)' : 'none',
      renewHook: 'systemctl reload nginx',
    });
  });

  /* ── Mail server status (real Postfix / Dovecot probing) ── */
  app.get('/api/mail/status', requireAuth, (_req, res) => {
    const svc = (name) => {
      try {
        const out = execFileSync('systemctl', ['is-active', name], { encoding: 'utf8', timeout: 4000 }).trim();
        return out === 'active' ? 'running' : out || 'unknown';
      } catch (err) {
        const out = String(err.stdout || '').trim();
        return out === 'inactive' || out === 'failed' ? out : 'not installed';
      }
    };
    const postfix = hasBin('postconf') || hasBin('postqueue') ? svc('postfix') : 'not installed';
    const dovecot = hasBin('doveadm') || hasBin('dovecot') ? svc('dovecot') : 'not installed';

    let queue = null;
    if (hasBin('postqueue')) {
      try {
        const out = execFileSync('postqueue', ['-p'], { encoding: 'utf8', timeout: 5000 });
        const m = /--\s+(\d+)\s+Kbytes\s+in\s+(\d+)\s+Request/.exec(out);
        queue = m ? Number(m[2]) : 0;
      } catch {
        queue = null;
      }
    }

    let webmail = 'not installed';
    for (const wm of ['roundcube', 'snappymail', 'rainloop']) {
      if (fs.existsSync(`/var/www/${wm}`) || fs.existsSync(`/opt/horeki/apps/${wm}`)) {
        webmail = wm;
        break;
      }
    }

    const vmailRoot = '/var/vmail';
    res.json({
      ok: true,
      postfix,
      dovecot,
      webmail,
      queue,
      vmailRoot,
      vmailReady: fs.existsSync(vmailRoot),
      provisioner: dovecot === 'running' ? 'dovecot' : postfix === 'running' ? 'postfix-alias' : 'unavailable',
    });
  });

  /* ── Mailbox provisioning: real system/vmail users when MTA present ── */
  app.post('/api/mail/provision/:id', requireAuth, (req, res) => {
    const state = loadState();
    const acc = (state.emails || []).find((e) => e.id === req.params.id);
    if (!acc) return res.status(404).json({ error: 'Mailbox not found' });
    if (req.user?.role === 'subuser') {
      const domain = String(acc.domain || '').toLowerCase();
      if (!Array.isArray(req.user.scopedDomains) || !req.user.scopedDomains.includes(domain)) {
        return res.status(403).json({ error: 'Access denied: mailbox belongs to another tenant' });
      }
    }

    const notes = [];
    const [local, domain] = String(acc.address || '').split('@');
    if (!local || !domain) return res.status(400).json({ error: 'Mailbox address is malformed' });

    const vmailRoot = '/var/vmail';
    const maildir = path.join(vmailRoot, domain, local);
    try {
      fs.mkdirSync(maildir, { recursive: true, mode: 0o700 });
      notes.push(`Maildir ready at ${maildir}`);
    } catch (err) {
      notes.push(`Maildir creation skipped: ${err.message}`);
    }

    // Password: set/update via doveadm when available, otherwise mark pending.
    let passwordSet = false;
    const doveadm = hasBin('doveadm');
    if (doveadm && req.body?.password) {
      try {
        const hash = execFileSync('doveadm', ['pw', '-s', 'SHA512-CRYPT'], {
          input: String(req.body.password),
          encoding: 'utf8',
          timeout: 8000,
        }).trim();
        const passwdFile = path.join(vmailRoot, 'passwd');
        const line = `${acc.address}:${hash}::${vmailRoot}::${maildir}::`;
        let existing = fs.existsSync(passwdFile) ? fs.readFileSync(passwdFile, 'utf8') : '';
        const lines = existing.split('\n').filter(Boolean).filter((l) => !l.startsWith(`${acc.address}:`));
        lines.push(line);
        fs.writeFileSync(passwdFile, lines.join('\n') + '\n', { mode: 0o600 });
        passwordSet = true;
        notes.push('Dovecot passwd-file entry written');
      } catch (err) {
        notes.push(`doveadm pw failed: ${err.message}`);
      }
    } else if (doveadm) {
      notes.push('No password supplied — pass { password } to set credentials');
    }

    // Postfix virtual alias/forwarder sync
    if (hasBin('postconf') && Array.isArray(acc.forwarders) && acc.forwarders.length) {
      try {
        const aliasFile = path.join(vmailRoot, 'virtual');
        const rows = [`${acc.address} ${acc.address}${acc.forwarders.map((f) => ` ${f}`).join('')}`];
        fs.mkdirSync(vmailRoot, { recursive: true });
        fs.writeFileSync(aliasFile, rows.join('\n') + '\n', { mode: 0o640 });
        execFileSync('postmap', [aliasFile], { timeout: 8000 });
        notes.push('Postfix virtual alias map updated');
      } catch (err) {
        notes.push(`postmap failed: ${err.message}`);
      }
    }

    acc.provisioned = true;
    acc.provisionedAt = new Date().toISOString();
    saveState(state);
    res.json({
      ok: true,
      mailbox: acc,
      passwordSet,
      provisioner: doveadm ? 'dovecot' : 'maildir-only',
      notes,
    });
  });

  /* ── Two-factor authentication (TOTP) ── */
  app.get('/api/security/2fa', requireAuth, (req, res) => {
    const state = loadState();
    const sec = ensureSecurity(state);
    res.json({
      ok: true,
      enabled: Boolean(sec.twoFactor.enabled),
      method: sec.twoFactor.enabled ? 'totp' : null,
      enabledAt: sec.twoFactor.enabledAt || null,
      pending: Boolean(sec.twoFactor.pendingSecret),
    });
  });

  app.post('/api/security/2fa/setup', requireAuth, (req, res) => {
    const state = loadState();
    const sec = ensureSecurity(state);
    const secret = generateTotpSecret();
    sec.twoFactor.pendingSecret = secret;
    saveState(state);
    res.json({
      ok: true,
      secret,
      otpauth: otpauthUri({ secret, account: req.body?.account || state.admin?.username || 'admin' }),
      hint: 'Scan with Google Authenticator / Aegis / 1Password, then confirm with a 6-digit code.',
    });
  });

  app.post('/api/security/2fa/enable', requireAuth, (req, res) => {
    const state = loadState();
    const sec = ensureSecurity(state);
    const secret = sec.twoFactor.pendingSecret;
    if (!secret) return res.status(400).json({ error: 'Run 2FA setup first to generate a secret' });
    if (!verifyTotp(secret, req.body?.code)) return res.status(400).json({ error: 'Invalid 2FA code — check your authenticator app' });
    sec.twoFactor = { enabled: true, secret, pendingSecret: null, enabledAt: new Date().toISOString() };
    saveState(state);
    res.json({ ok: true, enabled: true, method: 'totp' });
  });

  app.post('/api/security/2fa/disable', requireAuth, (req, res) => {
    const state = loadState();
    const sec = ensureSecurity(state);
    if (sec.twoFactor.enabled && !verifyTotp(sec.twoFactor.secret, req.body?.code)) {
      return res.status(400).json({ error: 'Valid 2FA code required to disable' });
    }
    sec.twoFactor = { enabled: false, secret: null, pendingSecret: null, enabledAt: null };
    saveState(state);
    res.json({ ok: true, enabled: false });
  });

  /* ── IP allow-list ── */
  app.get('/api/security/ip-allowlist', requireAuth, (req, res) => {
    const state = loadState();
    const sec = ensureSecurity(state);
    saveState(state);
    res.json({ ok: true, ...sec.ipAllowlist, currentIp: getClientIp(req) });
  });

  app.put('/api/security/ip-allowlist', requireAuth, (req, res) => {
    const state = loadState();
    const sec = ensureSecurity(state);
    const entries = Array.isArray(req.body?.entries) ? req.body.entries.map((e) => String(e).trim()).filter(Boolean) : [];
    for (const e of entries) {
      const isCidr = net.isIPv4(e.split('/')[0]) && /^\d{1,2}$/.test(e.split('/')[1] || '');
      if (!net.isIP(e) && !isCidr) return res.status(400).json({ error: `Invalid IP / CIDR entry: ${e}` });
    }
    sec.ipAllowlist = { enabled: Boolean(req.body?.enabled), entries };
    saveState(state);
    res.json({ ok: true, ...sec.ipAllowlist });
  });

  /* ── API tokens ── */
  app.get('/api/security/tokens', requireAuth, (req, res) => {
    const state = loadState();
    const sec = ensureSecurity(state);
    saveState(state);
    res.json({
      ok: true,
      tokens: sec.apiTokens.map((t) => ({
        id: t.id,
        name: t.name,
        scopes: t.scopes,
        createdAt: t.createdAt,
        lastUsed: t.lastUsed || null,
        expiresAt: t.expiresAt || null,
        prefix: t.prefix,
      })),
    });
  });

  app.post('/api/security/tokens', requireAuth, (req, res) => {
    const state = loadState();
    const sec = ensureSecurity(state);
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Token name required' });
    const raw = `hki_${crypto.randomBytes(24).toString('base64url')}`;
    const ttlDays = Number(req.body?.ttlDays || 0);
    const rec = {
      id: crypto.randomUUID(),
      name,
      hash: sha256Token(raw),
      prefix: raw.slice(0, 12),
      scopes: Array.isArray(req.body?.scopes) && req.body.scopes.length ? req.body.scopes : ['*'],
      createdAt: new Date().toISOString(),
      lastUsed: null,
      expiresAt: ttlDays > 0 ? new Date(Date.now() + ttlDays * 86400000).toISOString() : null,
    };
    sec.apiTokens.push(rec);
    saveState(state);
    res.status(201).json({ ok: true, token: raw, id: rec.id, hint: 'Copy this token now — it is shown only once.' });
  });

  app.delete('/api/security/tokens/:id', requireAuth, (req, res) => {
    const state = loadState();
    const sec = ensureSecurity(state);
    const before = sec.apiTokens.length;
    sec.apiTokens = sec.apiTokens.filter((t) => t.id !== req.params.id);
    if (sec.apiTokens.length === before) return res.status(404).json({ error: 'Token not found' });
    saveState(state);
    res.json({ ok: true });
  });

  /* ── Host facts for the login screen / overview (no auth required) ── */
  app.get('/api/panel/info', (_req, res) => {
    const state = loadState();
    const cpus = os.cpus();
    res.json({
      ok: true,
      hostname: os.hostname(),
      os: `${os.type()} ${os.release()}`,
      arch: os.arch(),
      cpu: cpus[0]?.model?.trim() || 'unknown',
      cores: cpus.length,
      ramGb: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
      node: process.version,
      panel: 'v4.1',
      twoFactor: Boolean(state.security?.twoFactor?.enabled),
    });
  });
}
