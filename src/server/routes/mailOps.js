import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { cfFetch } from '../lib/cloudflare.js';
import { isAllowedDomainForUser, normalizeHost } from './cloudflareScoped.js';

const VMAIL_ROOT = '/var/mail/vhosts';
const DOVECOT_USERS = '/etc/dovecot/users';
const POSTFIX_DOMAINS = '/etc/postfix/virtual_mailbox_domains';
const POSTFIX_MAPS = '/etc/postfix/virtual_mailbox_maps';
const POSTFIX_ALIASES = '/etc/postfix/virtual_alias_maps';
const POSTFIX_SASL = '/etc/postfix/sasl_passwd';
const OPENDKIM_KEYS = '/etc/opendkim/keys';
const WEBMAIL_DIR = '/var/www/webmail';
const NGINX_SNIPPET = '/etc/nginx/snippets/horeki-static.conf';

function hasBin(bin) {
  try {
    execFileSync('which', [bin], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function svcState(units) {
  for (const name of units) {
    try {
      const out = execFileSync('systemctl', ['is-active', name], {
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
        timeout: 3000,
      }).trim();
      if (out === 'active') return 'running';
      if (out === 'inactive' || out === 'failed') return out;
    } catch (err) {
      const out = String(err.stdout || '').trim();
      if (out === 'inactive' || out === 'failed') return out;
    }
  }
  return 'not installed';
}

function hashMailPassword(plainPassword) {
  const pw = String(plainPassword || '');
  if (hasBin('doveadm')) {
    try {
      return execFileSync('doveadm', ['pw', '-s', 'SHA512-CRYPT'], {
        input: `${pw}\n`,
        encoding: 'utf8',
        timeout: 6000,
      }).trim();
    } catch { /* fallback below */ }
  }
  if (hasBin('openssl')) {
    try {
      return execFileSync('openssl', ['passwd', '-6', '-stdin'], {
        input: `${pw}\n`,
        encoding: 'utf8',
        timeout: 6000,
      }).trim();
    } catch { /* fallback below */ }
  }
  const salt = crypto.randomBytes(8).toString('hex');
  return `{SHA512-CRYPT}$6$${salt}$${crypto.scryptSync(pw, salt, 32).toString('hex')}`;
}

function syncDovecotAndPostfix(emails) {
  const notes = [];
  const activeEmails = (emails || []).filter((e) => e.address && e.address.includes('@'));

  // 1. Sync /etc/dovecot/users + Maildir folders
  try {
    const dovecotDir = path.dirname(DOVECOT_USERS);
    if (fs.existsSync(dovecotDir)) {
      if (fs.existsSync(DOVECOT_USERS) && !fs.existsSync(`${DOVECOT_USERS}.bak`)) {
        fs.copyFileSync(DOVECOT_USERS, `${DOVECOT_USERS}.bak`);
      }
      let existingLines = [];
      try {
        if (fs.existsSync(DOVECOT_USERS)) {
          existingLines = fs.readFileSync(DOVECOT_USERS, 'utf8').split('\n').filter(Boolean);
        }
      } catch { /* ignore */ }
      const existingHashes = new Map();
      for (const l of existingLines) {
        const idx = l.indexOf(':');
        if (idx > 0) {
          const addr = l.slice(0, idx);
          const rest = l.slice(idx + 1).split(':')[0];
          if (rest) existingHashes.set(addr, rest);
        }
      }

      const dovecotRows = [];
      for (const acc of activeEmails) {
        if (acc.status === 'suspended') continue;
        const [local, dom] = acc.address.split('@');
        const maildir = path.join(VMAIL_ROOT, dom, local);
        try {
          for (const sub of ['cur', 'new', 'tmp']) {
            fs.mkdirSync(path.join(maildir, sub), { recursive: true, mode: 0o700 });
          }
          spawnSync('chown', ['-R', 'vmail:vmail', path.join(VMAIL_ROOT, dom)], { timeout: 4000 });
        } catch { /* non-root */ }

        const hash = acc._passwordHash || existingHashes.get(acc.address) || '';
        if (hash) {
          const quotaRule = acc.quota ? `userdb_quota_rule=*:storage=${Number(acc.quota)}M` : '';
          dovecotRows.push(`${acc.address}:${hash}:5000:5000::${maildir}::${quotaRule}`);
        }
      }

      fs.writeFileSync(DOVECOT_USERS, dovecotRows.length ? `${dovecotRows.join('\n')}\n` : '', { mode: 0o640 });
      notes.push(`Dovecot users synced (${dovecotRows.length})`);
    } else {
      notes.push('Dovecot not installed on this host — click "Setup Webmail" (or run sudo bash deploy/setup-mail.sh) so real mailbox login works');
    }
  } catch (err) {
    notes.push(`Dovecot sync skipped: ${err.message}`);
  }

  // 2. Sync Postfix virtual maps
  try {
    if (fs.existsSync('/etc/postfix')) {
      const domains = Array.from(new Set(activeEmails.filter((e) => e.status !== 'suspended').map((e) => e.domain).filter(Boolean)));
      const domainLines = domains.map((d) => `${d} OK`);
      const mapLines = activeEmails
        .filter((e) => e.status !== 'suspended')
        .map((e) => {
          const [local, dom] = e.address.split('@');
          return `${e.address} ${dom}/${local}/`;
        });
      const aliasLines = activeEmails
        .filter((e) => e.status !== 'suspended' && Array.isArray(e.forwarders) && e.forwarders.length > 0)
        .map((e) => `${e.address} ${e.address} ${e.forwarders.join(' ')}`);

      fs.writeFileSync(POSTFIX_DOMAINS, domainLines.length ? `${domainLines.join('\n')}\n` : '', { mode: 0o644 });
      fs.writeFileSync(POSTFIX_MAPS, mapLines.length ? `${mapLines.join('\n')}\n` : '', { mode: 0o644 });
      fs.writeFileSync(POSTFIX_ALIASES, aliasLines.length ? `${aliasLines.join('\n')}\n` : '', { mode: 0o644 });

      if (hasBin('postmap')) {
        execFileSync('postmap', [POSTFIX_DOMAINS], { timeout: 6000 });
        execFileSync('postmap', [POSTFIX_MAPS], { timeout: 6000 });
        execFileSync('postmap', [POSTFIX_ALIASES], { timeout: 6000 });
        notes.push('Postfix virtual maps compiled');
      }
      spawnSync('systemctl', ['reload', 'postfix'], { timeout: 5000 });
      spawnSync('systemctl', ['reload', 'dovecot'], { timeout: 5000 });
    } else {
      notes.push('Postfix not installed on this host — run Setup Webmail to install the full mail stack');
    }
  } catch (err) {
    notes.push(`Postfix sync skipped: ${err.message}`);
  }

  return notes;
}

function getOrCreateDkimKey(domain) {
  const clean = normalizeHost(domain);
  const domDir = path.join(OPENDKIM_KEYS, clean);
  const privFile = path.join(domDir, 'default.private');
  const txtFile = path.join(domDir, 'default.txt');

  // 1. Check existing OpenDKIM txt file
  if (fs.existsSync(txtFile)) {
    const raw = fs.readFileSync(txtFile, 'utf8');
    const pMatch = raw.match(/p=([A-Za-z0-9+/=\s"]+)/);
    if (pMatch) {
      const cleanPub = pMatch[1].replace(/["\s()]/g, '');
      return { selector: 'default', publicKeyB64: cleanPub, source: txtFile };
    }
  }

  // 2. Try opendkim-genkey on Linux host
  if (hasBin('opendkim-genkey')) {
    try {
      fs.mkdirSync(domDir, { recursive: true, mode: 0o750 });
      execFileSync('opendkim-genkey', ['-b', '2048', '-h', 'sha256', '-r', '-s', 'default', '-d', clean, '-D', domDir], { timeout: 10000 });
      spawnSync('chown', ['-R', 'opendkim:opendkim', domDir], { timeout: 4000 });
      if (fs.existsSync(txtFile)) {
        const raw = fs.readFileSync(txtFile, 'utf8');
        const pMatch = raw.match(/p=([A-Za-z0-9+/=\s"]+)/);
        if (pMatch) {
          return { selector: 'default', publicKeyB64: pMatch[1].replace(/["\s()]/g, ''), source: txtFile };
        }
      }
    } catch { /* fall back to Node crypto */ }
  }

  // 3. Fallback: Node crypto RSA-2048 keygen (persisted under domDir or fallback data dir)
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const pubB64 = Buffer.from(publicKey).toString('base64');
  try {
    fs.mkdirSync(domDir, { recursive: true, mode: 0o750 });
    fs.writeFileSync(privFile, privateKey, { mode: 0o600 });
    fs.writeFileSync(txtFile, `default._domainkey IN TXT ( "v=DKIM1; h=sha256; k=rsa; p=${pubB64}" )\n`, { mode: 0o644 });
  } catch { /* non-root */ }
  return { selector: 'default', publicKeyB64: pubB64, source: 'generated' };
}

export function registerMailRoutes(app, { requireAuth, loadState, saveState, getServerIps, DATA_DIR }) {
  function getDkimRecordForDomain(domain) {
    const clean = normalizeHost(domain);
    const fallbackDir = path.join(DATA_DIR, 'dkim', clean);
    const fallbackTxt = path.join(fallbackDir, 'default.txt');

    if (fs.existsSync(path.join(OPENDKIM_KEYS, clean, 'default.txt')) || fs.existsSync('/etc/opendkim')) {
      return getOrCreateDkimKey(clean);
    }
    if (fs.existsSync(fallbackTxt)) {
      const b64 = fs.readFileSync(fallbackTxt, 'utf8').trim();
      return { selector: 'default', publicKeyB64: b64, source: fallbackTxt };
    }
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'der' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const pubB64 = Buffer.from(publicKey).toString('base64');
    try {
      fs.mkdirSync(fallbackDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(fallbackDir, 'default.private'), privateKey, { mode: 0o600 });
      fs.writeFileSync(fallbackTxt, pubB64, { mode: 0o644 });
    } catch { /* ignore */ }
    return { selector: 'default', publicKeyB64: pubB64, source: fallbackTxt };
  }

  // ── 1. Live Mail Stack Status ──
  app.get('/api/mail/status', requireAuth, (_req, res) => {
    const state = loadState();
    const postfix = hasBin('postconf') || hasBin('postqueue') ? svcState(['postfix']) : 'not installed';
    const dovecot = hasBin('doveadm') || hasBin('dovecot') ? svcState(['dovecot']) : 'not installed';
    const rspamd = hasBin('rspamd') || hasBin('rspamadm') ? svcState(['rspamd']) : 'not installed';
    const opendkim = hasBin('opendkim') || hasBin('opendkim-genkey') ? svcState(['opendkim']) : 'not installed';

    let queue = 0;
    if (hasBin('postqueue')) {
      try {
        const out = execFileSync('postqueue', ['-p'], { encoding: 'utf8', timeout: 4000 });
        const m = /--\s+\d+\s+Kbytes\s+in\s+(\d+)\s+Request/.exec(out);
        queue = m ? Number(m[1]) : 0;
      } catch { queue = 0; }
    }

    const snappymailInstalled = fs.existsSync(path.join(WEBMAIL_DIR, 'index.php'));
    let nginxWebmailRoute = false;
    try {
      if (fs.existsSync(NGINX_SNIPPET)) {
        nginxWebmailRoute = fs.readFileSync(NGINX_SNIPPET, 'utf8').includes('/webmail/');
      }
    } catch { /* ignore */ }

    const relay = state.mailRelay || {};
    res.json({
      ok: true,
      postfix,
      dovecot,
      rspamd,
      opendkim,
      webmail: snappymailInstalled ? 'snappymail' : 'not installed',
      webmailUrl: '/webmail/',
      nginxWebmailRoute,
      queue,
      vmailRoot: VMAIL_ROOT,
      ips: getServerIps(),
      relay: {
        configured: Boolean(relay.host && relay.provider !== 'none'),
        provider: relay.provider || 'none',
        host: relay.host || '',
        port: relay.port || 587,
        username: relay.username || '',
        passwordMask: relay.passwordMask || '',
      },
    });
  });

  // ── 2. Scoped Mailbox List / Create / Delete ──
  app.get('/api/mail', requireAuth, (req, res) => {
    const state = loadState();
    const list = (state.emails || []).map(({ _passwordHash, ...safe }) => safe);
    if (req.user?.role === 'subuser') {
      return res.json({ emails: list.filter((e) => isAllowedDomainForUser(req.user, e.domain)) });
    }
    res.json({ emails: list });
  });

  app.post('/api/mail', requireAuth, (req, res) => {
    const { address, password, quota = 2048, forwarders = [] } = req.body || {};
    const cleanAddr = String(address || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanAddr)) {
      return res.status(400).json({ error: 'Valid email address required' });
    }
    const domain = cleanAddr.split('@')[1] || '';
    if (!isAllowedDomainForUser(req.user, domain)) {
      return res.status(403).json({ error: 'Forbidden: domain is outside your scopedDomains' });
    }

    const state = loadState();
    if ((state.emails || []).some((e) => e.address === cleanAddr)) {
      return res.status(409).json({ error: `Mailbox ${cleanAddr} already exists` });
    }

    const pwStr = String(password || '');
    if (pwStr && pwStr.length < 6) {
      return res.status(400).json({ error: 'Mailbox password must be at least 6 characters' });
    }

    const cleanForwarders = Array.isArray(forwarders)
      ? forwarders.map((f) => String(f).trim().toLowerCase()).filter((f) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f))
      : [];

    const record = {
      id: crypto.randomUUID(),
      address: cleanAddr,
      domain,
      quota: Number(quota) || 0,
      used: 0,
      forwarders: cleanForwarders,
      status: 'active',
      createdAt: new Date().toISOString(),
    };

    const forSync = [...(state.emails || []), { ...record, _passwordHash: pwStr ? hashMailPassword(pwStr) : undefined }];
    const syncNotes = syncDovecotAndPostfix(forSync);

    state.emails.push(record);
    saveState(state);
    res.status(201).json({ email: record, syncNotes });
  });

  app.delete('/api/mail/:id', requireAuth, (req, res) => {
    const state = loadState();
    const target = (state.emails || []).find((e) => e.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'Mailbox not found' });
    if (!isAllowedDomainForUser(req.user, target.domain)) {
      return res.status(403).json({ error: 'Forbidden: mailbox belongs to another domain' });
    }

    state.emails = (state.emails || []).filter((e) => e.id !== req.params.id);
    const syncNotes = syncDovecotAndPostfix(state.emails);
    saveState(state);
    res.json({ ok: true, syncNotes });
  });

  // ── 2b. Built-In Webmail Inbox Reader & Outbound Mail Sender ──
  function parseMaildirFile(raw, filename) {
    const splitIdx = raw.search(/\r?\n\r?\n/);
    const headerBlock = splitIdx >= 0 ? raw.slice(0, splitIdx) : raw;
    const body = splitIdx >= 0 ? raw.slice(splitIdx).replace(/^\r?\n\r?\n/, '') : '';
    const getHeader = (name) => {
      const m = new RegExp(`^${name}:\\s*(.+)$`, 'im').exec(headerBlock);
      return m ? m[1].trim() : '';
    };
    return {
      id: filename,
      from: getHeader('From') || 'unknown',
      to: getHeader('To') || '',
      subject: getHeader('Subject') || '(no subject)',
      date: getHeader('Date') || '',
      body: body.slice(0, 16000),
      snippet: body.replace(/\s+/g, ' ').trim().slice(0, 140),
    };
  }

  app.get('/api/mail/:id/messages', requireAuth, (req, res) => {
    const state = loadState();
    const acc = (state.emails || []).find((e) => e.id === req.params.id);
    if (!acc) return res.status(404).json({ error: 'Mailbox not found' });
    if (!isAllowedDomainForUser(req.user, acc.domain)) {
      return res.status(403).json({ error: 'Forbidden: mailbox belongs to another domain' });
    }

    const [local, dom] = acc.address.split('@');
    const messages = [];
    for (const baseRoot of [VMAIL_ROOT, '/var/vmail']) {
      for (const box of ['new', 'cur', 'sent']) {
        const dir = path.join(baseRoot, dom, local, box);
        if (!fs.existsSync(dir)) continue;
        try {
          const files = fs.readdirSync(dir)
            .map((name) => ({ name, full: path.join(dir, name), mtime: fs.statSync(path.join(dir, name)).mtimeMs }))
            .sort((a, b) => b.mtime - a.mtime)
            .slice(0, 30);
          for (const f of files) {
            try {
              const raw = fs.readFileSync(f.full, 'utf8');
              messages.push({ ...parseMaildirFile(raw, f.name), folder: box === 'sent' ? 'Sent' : 'Inbox' });
            } catch { /* skip unreadable */ }
          }
        } catch { /* skip */ }
      }
    }
    res.json({ ok: true, address: acc.address, messages: messages.slice(0, 50) });
  });

  app.post('/api/mail/:id/send', requireAuth, (req, res) => {
    const state = loadState();
    const acc = (state.emails || []).find((e) => e.id === req.params.id);
    if (!acc) return res.status(404).json({ error: 'Mailbox not found' });
    if (!isAllowedDomainForUser(req.user, acc.domain)) {
      return res.status(403).json({ error: 'Forbidden: mailbox belongs to another domain' });
    }
    if (acc.status === 'suspended') {
      return res.status(403).json({ error: 'Mailbox is suspended' });
    }

    const to = String(req.body?.to || '').trim();
    const subject = String(req.body?.subject || '(no subject)').replace(/[\r\n]/g, ' ').trim();
    const textBody = String(req.body?.body || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      return res.status(400).json({ error: 'Valid recipient email address required' });
    }
    if (!textBody) return res.status(400).json({ error: 'Message body required' });

    const rfcMsg = [
      `From: <${acc.address}>`,
      `To: <${to}>`,
      `Subject: ${subject}`,
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: <${crypto.randomUUID()}@${acc.domain}>`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      '',
      textBody,
      '',
    ].join('\r\n');

    let method = 'local-sent-copy';
    let delivered = false;
    const sendmailBin = hasBin('sendmail') ? 'sendmail' : (fs.existsSync('/usr/sbin/sendmail') ? '/usr/sbin/sendmail' : null);
    if (sendmailBin) {
      const r = spawnSync(sendmailBin, ['-t', '-i', '-f', acc.address], { input: rfcMsg, encoding: 'utf8', timeout: 10000 });
      if (r.status === 0) {
        delivered = true;
        method = 'postfix-sendmail';
      } else {
        return res.status(502).json({ error: (r.stderr || r.stdout || 'sendmail failed').trim() });
      }
    }

    // Store sent copy in Maildir/sent so Webmail UI displays Sent history
    try {
      const [local, dom] = acc.address.split('@');
      const sentDir = path.join(VMAIL_ROOT, dom, local, 'sent');
      fs.mkdirSync(sentDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(sentDir, `${Date.now()}.${crypto.randomBytes(4).toString('hex')}.eml`), rfcMsg, { mode: 0o600 });
    } catch { /* non-root */ }

    res.json({ ok: true, delivered, method, to, subject });
  });

  // ── 3. Install SnappyMail + Configure Nginx /webmail/ + Dovecot/Postfix/Rspamd ──
  app.post('/api/mail/setup-webmail', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    // Resolve relative to THIS file (src/server/routes/mailOps.js ->
    // repo-root/deploy/setup-mail.sh). The old process.cwd() lookup broke
    // because the systemd unit runs the api with WorkingDirectory=src/server,
    // so cwd/deploy/setup-mail.sh never existed outside /opt/horeki/app.
    const here = path.dirname(new URL(import.meta.url).pathname);
    const candidates = [
      path.resolve(here, '../../../deploy/setup-mail.sh'),
      path.resolve(process.cwd(), 'deploy/setup-mail.sh'),
      '/opt/horeki/app/deploy/setup-mail.sh',
      '/var/www/horeki/deploy/setup-mail.sh',
    ];
    const target = candidates.find((c) => fs.existsSync(c)) || '';
    if (!target) {
      return res.status(404).json({
        error: `deploy/setup-mail.sh not found (looked in: ${candidates.join(', ')}). Run it manually on the server: sudo bash deploy/setup-mail.sh`,
      });
    }
    // apt installs (postfix/dovecot/rspamd) + SnappyMail download routinely
    // exceed the old 120s cap — allow 10 minutes and return the tail output.
    const r = spawnSync('bash', [target], { encoding: 'utf8', timeout: 600000, maxBuffer: 8 * 1024 * 1024 });
    if (r.error || r.status !== 0) {
      const detail = (r.stderr || r.stdout || r.error?.message || 'Setup failed').trim();
      return res.status(500).json({ error: detail.slice(-3000) });
    }
    res.json({ ok: true, output: String(r.stdout || '').trim().slice(-3000) });
  });

  // ── 4. External SMTP Relay (Brevo / Amazon SES / Mailgun / Custom) ──
  app.get('/api/mail/relay', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const state = loadState();
    const relay = state.mailRelay || {};
    res.json({
      configured: Boolean(relay.host && relay.provider !== 'none'),
      provider: relay.provider || 'none',
      host: relay.host || '',
      port: relay.port || 587,
      username: relay.username || '',
      passwordMask: relay.passwordMask || '',
    });
  });

  app.put('/api/mail/relay', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const b = req.body || {};
    const provider = ['none', 'brevo', 'ses', 'mailgun', 'custom'].includes(b.provider) ? b.provider : 'custom';
    const host = String(b.host || '').trim().toLowerCase().replace(/[^a-z0-9.-]/g, '');
    const port = Math.max(1, Math.min(65535, Number(b.port) || 587));
    const username = String(b.username || '').trim();
    const password = String(b.password || '');

    const state = loadState();
    if (provider === 'none' || !host) {
      state.mailRelay = { provider: 'none', host: '', port: 587, username: '', passwordMask: '' };
      if (hasBin('postconf')) {
        try {
          execFileSync('postconf', ['-e', 'relayhost ='], { timeout: 5000 });
          spawnSync('systemctl', ['reload', 'postfix'], { timeout: 5000 });
        } catch { /* ignore */ }
      }
      saveState(state);
      return res.json({ ok: true, relay: state.mailRelay });
    }

    if (!username || (!password && !state.mailRelay?.passwordMask)) {
      return res.status(400).json({ error: 'Relay host, username, and password/API key are required' });
    }

    if (fs.existsSync('/etc/postfix') && hasBin('postconf')) {
      try {
        if (fs.existsSync(POSTFIX_SASL) && !fs.existsSync(`${POSTFIX_SASL}.bak`)) {
          fs.copyFileSync(POSTFIX_SASL, `${POSTFIX_SASL}.bak`);
        }
        if (password) {
          fs.writeFileSync(POSTFIX_SASL, `[${host}]:${port} ${username}:${password}\n`, { mode: 0o600 });
          if (hasBin('postmap')) execFileSync('postmap', [POSTFIX_SASL], { timeout: 6000 });
        }
        execFileSync('postconf', ['-e', `relayhost = [${host}]:${port}`], { timeout: 5000 });
        execFileSync('postconf', ['-e', 'smtp_sasl_auth_enable = yes'], { timeout: 5000 });
        execFileSync('postconf', ['-e', `smtp_sasl_password_maps = hash:${POSTFIX_SASL}`], { timeout: 5000 });
        execFileSync('postconf', ['-e', 'smtp_sasl_security_options = noanonymous'], { timeout: 5000 });
        execFileSync('postconf', ['-e', 'smtp_tls_security_level = encrypt'], { timeout: 5000 });
        spawnSync('systemctl', ['reload', 'postfix'], { timeout: 5000 });
      } catch (err) {
        return res.status(500).json({ error: `Postfix relay setup failed: ${err.message}` });
      }
    }

    state.mailRelay = {
      provider,
      host,
      port,
      username,
      passwordMask: password ? `${password.slice(0, 3)}…${password.slice(-3)}` : (state.mailRelay?.passwordMask || '***'),
    };
    saveState(state);
    res.json({ ok: true, relay: { configured: true, ...state.mailRelay } });
  });

  // ── 5. Rspamd Toggle ──
  app.post('/api/mail/rspamd/toggle', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const enable = Boolean(req.body?.enable);
    if (!hasBin('rspamd') && !hasBin('rspamadm')) {
      return res.status(400).json({ error: 'rspamd is not installed on this host' });
    }
    try {
      execFileSync('systemctl', [enable ? 'enable' : 'disable', '--now', 'rspamd'], { timeout: 8000 });
      if (hasBin('postconf')) {
        execFileSync('postconf', ['-e', enable ? 'smtpd_milters = inet:127.0.0.1:11332' : 'smtpd_milters ='], { timeout: 5000 });
        spawnSync('systemctl', ['reload', 'postfix'], { timeout: 5000 });
      }
      res.json({ ok: true, rspamd: enable ? 'running' : 'inactive' });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── 6. Auto DNS Auth Generator (MX, A, SPF, DKIM, DMARC) + 1-Click Scoped Cloudflare Push ──
  function buildAuthRecords(domain, serverIp, relayProvider) {
    const clean = normalizeHost(domain);
    const dkim = getDkimRecordForDomain(clean);
    let spfInclude = '';
    if (relayProvider === 'brevo') spfInclude = ' include:spf.brevo.com';
    else if (relayProvider === 'ses') spfInclude = ' include:amazonses.com';
    else if (relayProvider === 'mailgun') spfInclude = ' include:mailgun.org';

    return [
      { type: 'MX', name: clean, host: '@', content: `mail.${clean}`, priority: 10, proxied: false, ttl: 3600 },
      { type: 'A', name: `mail.${clean}`, host: 'mail', content: serverIp, proxied: false, ttl: 3600 },
      { type: 'TXT', name: clean, host: '@', content: `v=spf1 mx a ip4:${serverIp}${spfInclude} ~all`, proxied: false, ttl: 3600 },
      { type: 'TXT', name: `${dkim.selector}._domainkey.${clean}`, host: `${dkim.selector}._domainkey`, content: `v=DKIM1; h=sha256; k=rsa; p=${dkim.publicKeyB64}`, proxied: false, ttl: 3600 },
      { type: 'TXT', name: `_dmarc.${clean}`, host: '_dmarc', content: `v=DMARC1; p=quarantine; rua=mailto:postmaster@${clean}; adkim=r; aspf=r`, proxied: false, ttl: 3600 },
    ];
  }

  app.get('/api/mail/dns-auth', requireAuth, (req, res) => {
    const domain = normalizeHost(req.query.domain);
    if (!domain || !domain.includes('.')) {
      return res.status(400).json({ error: 'Valid domain required (?domain=example.com)' });
    }
    if (!isAllowedDomainForUser(req.user, domain)) {
      return res.status(403).json({ error: 'Forbidden: domain is outside your scopedDomains' });
    }

    const state = loadState();
    const ips = getServerIps();
    const serverIp = ips.publicIpv4 || ips.localIpv4 || '127.0.0.1';
    const records = buildAuthRecords(domain, serverIp, state.mailRelay?.provider);
    res.json({
      ok: true,
      domain,
      cloudflareConnected: Boolean(state.cloudflare?.token),
      records,
    });
  });

  app.post('/api/mail/dns-auth/push', requireAuth, async (req, res) => {
    const domain = normalizeHost(req.body?.domain);
    if (!domain || !domain.includes('.')) {
      return res.status(400).json({ error: 'Valid domain required' });
    }
    if (!isAllowedDomainForUser(req.user, domain)) {
      return res.status(403).json({ error: 'Forbidden: domain is outside your scopedDomains' });
    }

    const state = loadState();
    const cfToken = String(state.cloudflare?.token || '').trim();
    if (!cfToken) {
      return res.status(400).json({ error: 'Cloudflare API token is not connected by the server administrator' });
    }

    const zonesRes = await cfFetch('/zones?per_page=50', { token: cfToken });
    if (!zonesRes.ok) {
      return res.status(zonesRes.status || 502).json({ error: zonesRes.message });
    }
    const zones = Array.isArray(zonesRes.result) ? zonesRes.result : [];
    const zone = zones
      .filter((z) => {
        const zn = normalizeHost(z.name);
        return domain === zn || domain.endsWith(`.${zn}`);
      })
      .sort((a, b) => b.name.length - a.name.length)[0];

    if (!zone) {
      return res.status(404).json({ error: `No Cloudflare zone found matching ${domain}` });
    }

    const ips = getServerIps();
    const serverIp = ips.publicIpv4 || ips.localIpv4 || '127.0.0.1';
    const authRecords = buildAuthRecords(domain, serverIp, state.mailRelay?.provider);

    const existingRes = await cfFetch(`/zones/${encodeURIComponent(zone.id)}/dns_records?per_page=100`, { token: cfToken });
    const existingList = existingRes.ok && Array.isArray(existingRes.result) ? existingRes.result : [];

    const results = [];
    for (const rec of authRecords) {
      const match = existingList.find((e) => {
        if (e.type !== rec.type || normalizeHost(e.name) !== normalizeHost(rec.name)) return false;
        if (rec.type === 'TXT') {
          if (rec.content.startsWith('v=spf1')) return String(e.content || '').startsWith('v=spf1');
          if (rec.content.startsWith('v=DKIM1')) return String(e.content || '').startsWith('v=DKIM1');
          if (rec.content.startsWith('v=DMARC1')) return String(e.content || '').startsWith('v=DMARC1');
        }
        return true;
      });

      const body = {
        type: rec.type,
        name: rec.name,
        content: rec.content,
        ttl: rec.ttl,
        proxied: false,
        ...(rec.type === 'MX' ? { priority: rec.priority } : {}),
      };

      const opRes = match?.id
        ? await cfFetch(`/zones/${encodeURIComponent(zone.id)}/dns_records/${encodeURIComponent(match.id)}`, {
            token: cfToken,
            method: 'PATCH',
            body,
          })
        : await cfFetch(`/zones/${encodeURIComponent(zone.id)}/dns_records`, {
            token: cfToken,
            method: 'POST',
            body,
          });

      results.push({
        type: rec.type,
        name: rec.name,
        action: match?.id ? 'updated' : 'created',
        ok: opRes.ok,
        error: opRes.ok ? undefined : opRes.message,
      });
    }

    const allOk = results.every((r) => r.ok);
    res.status(allOk ? 200 : 207).json({ ok: allOk, zone: zone.name, results });
  });
}
