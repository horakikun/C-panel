import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import dns from 'node:dns/promises';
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isPrivateIpv4(ip) {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(String(ip || ''));
  if (!m) return false;
  const a = Number(m[1]); const b = Number(m[2]);
  if (a === 10 || a === 127) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

function tcpProbe(host, port, timeoutMs = 800) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; try { socket.destroy(); } catch { /* ignore */ } resolve(v); };
    const socket = net.connect({ host, port });
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

async function dnsWithTimeout(fn, ms = 3500) {
  let timer;
  const timeout = new Promise((res) => { timer = setTimeout(() => res(null), ms); });
  try {
    return await Promise.race([fn(), timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Minimal SMTP client for loopback Postfix submission: captures the real
// server response + queue id instead of blindly trusting sendmail's exit 0
// (which only means "accepted into the local queue" — the old code reported
// that as delivered even when the mail sat deferred forever).
function smtpDialogue(from, to, raw) {
  return new Promise((resolve) => {
    let step = 0;
    let buf = '';
    let queueId = '';
    let finished = false;
    const socket = net.connect({ host: '127.0.0.1', port: 25 });
    socket.setTimeout(10000);
    const done = (result) => {
      if (finished) return;
      finished = true;
      try { socket.destroy(); } catch { /* ignore */ }
      resolve(result);
    };
    const send = (line) => socket.write(`${line}\r\n`);
    const dotStuffed = raw.split(/\r?\n/).map((l) => (l.startsWith('.') ? `.${l}` : l)).join('\r\n');
    const dataPayload = `${dotStuffed.endsWith('\r\n') ? dotStuffed : `${dotStuffed}\r\n`}.\r\n`;
    socket.on('timeout', () => done({ ok: false, error: 'SMTP timeout talking to Postfix (127.0.0.1:25)' }));
    socket.on('error', (err) => done({ ok: false, error: `SMTP connect to 127.0.0.1:25 failed: ${err.message}` }));
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line.length < 3) continue;
        const code = parseInt(line.slice(0, 3), 10);
        if (line[3] === '-') continue; // multi-line reply continues
        if (step === 0) {
          if (code !== 220) return done({ ok: false, error: `SMTP greeting rejected: ${line}` });
          send('EHLO horeki.local'); step = 1;
        } else if (step === 1) {
          if (code >= 400) return done({ ok: false, error: `EHLO rejected: ${line}` });
          send(`MAIL FROM:<${from}>`); step = 2;
        } else if (step === 2) {
          if (code >= 400) return done({ ok: false, error: `MAIL FROM rejected: ${line}` });
          send(`RCPT TO:<${to}>`); step = 3;
        } else if (step === 3) {
          if (code >= 400) return done({ ok: false, error: `RCPT TO rejected — recipient not accepted: ${line}` });
          send('DATA'); step = 4;
        } else if (step === 4) {
          if (code >= 400) return done({ ok: false, error: `DATA rejected: ${line}` });
          socket.write(dataPayload); step = 5;
        } else if (step === 5) {
          if (code >= 400) return done({ ok: false, error: `Message rejected by Postfix: ${line}` });
          const m = /queued as ([0-9A-F]+)/i.exec(line);
          if (m) queueId = m[1];
          send('QUIT');
          return done({ ok: true, queueId });
        }
      }
    });
  });
}

function sendmailInject(from, raw) {
  const bin = fs.existsSync('/usr/sbin/sendmail') ? '/usr/sbin/sendmail' : (hasBin('sendmail') ? 'sendmail' : null);
  if (!bin) return { ok: false, error: 'sendmail binary not found' };
  const r = spawnSync(bin, ['-t', '-i', '-f', from], { input: raw, encoding: 'utf8', timeout: 15000 });
  if (r.status === 0) return { ok: true };
  return { ok: false, error: String(r.stderr || r.stdout || 'sendmail failed').trim() };
}

// Parse `postqueue -p` into entries with deferred reasons — this is how we
// detect "accepted but stuck" mail (e.g. outbound port 25 blocked by VPS).
function getQueueEntries() {
  if (!hasBin('postqueue')) return [];
  let out = '';
  try {
    out = execFileSync('postqueue', ['-p'], { encoding: 'utf8', timeout: 5000 });
  } catch (err) {
    out = String(err.stdout || '');
  }
  if (!out || /Mail queue is empty/.test(out)) return [];
  const entries = [];
  let cur = null;
  for (const line of out.split('\n')) {
    const idm = /^([0-9A-F]{8,})([*!])?\s+(\d+)\s+/.exec(line);
    if (idm) {
      const toks = line.trim().split(/\s+/);
      cur = { id: idm[1], active: idm[2] === '*', size: Number(idm[3]), sender: toks[toks.length - 1] || '', to: [], reasons: [] };
      entries.push(cur);
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('-Queue') || trimmed.startsWith('--')) { cur = null; continue; }
    if (cur) {
      if (trimmed.startsWith('(')) cur.reasons.push(trimmed.replace(/^\(|\)$/g, ''));
      else if (trimmed.includes('@')) cur.to.push(trimmed);
    }
  }
  return entries;
}

function scanPostfixLog(queueId) {
  const none = { status: '', detail: '' };
  if (!queueId) return none;
  try {
    const out = execFileSync('journalctl', ['-u', 'postfix', '--no-pager', '-n', '400'], { encoding: 'utf8', timeout: 6000 });
    let status = '';
    let detail = '';
    for (const line of out.split('\n')) {
      if (!line.includes(queueId)) continue;
      // "... status=bounced (host gmail... said: 550-5.7.26 ...)"
      const m = /status=(sent|bounced|deferred)(?: \(([^)]+)\))?/.exec(line);
      if (m) {
        status = m[1];
        if (m[2]) detail = m[2];
      }
    }
    return { status, detail };
  } catch {
    return none;
  }
}

function encodeMimeWord(str) {
  const s = String(str || '');
  // eslint-disable-next-line no-control-regex
  if (/[^\x00-\x7F]/.test(s)) return `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`;
  return s;
}

// Full send pipeline: SMTP to loopback Postfix → queue poll → log verdict.
// Returns honest delivery state (delivered vs deferred-with-reason vs bounced).
async function deliverViaPostfix({ from, to, subject, text }) {
  const domain = String(from).split('@')[1] || 'localhost';
  const messageId = `${crypto.randomUUID()}@${domain}`;
  const raw = [
    `From: <${from}>`,
    `To: <${to}>`,
    `Subject: ${encodeMimeWord(String(subject || '(no subject)').replace(/[\r\n]/g, ' '))}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${messageId}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    String(text || ''),
    '',
  ].join('\r\n');

  let method = 'smtp';
  let via = await smtpDialogue(from, to, raw);
  if (!via.ok) {
    const sm = sendmailInject(from, raw);
    if (sm.ok) {
      via = { ok: true, queueId: '' };
      method = 'sendmail';
    } else {
      return {
        ok: false, method, messageId, raw,
        error: `Postfix SMTP failed (${via.error}); sendmail fallback also failed (${sm.error}). Is Postfix running? Panel → Email → Setup Webmail installs the full stack.`,
      };
    }
  }

  // Poll the mail queue: accepted-into-queue is NOT delivered. If the entry
  // is still there with a defer reason (port 25 blocked, DNS fail, remote
  // greylist...), surface the reason instead of pretending success.
  let lastHit = null;
  for (let i = 0; i < 3; i += 1) {
    await sleep(2000);
    const entries = getQueueEntries();
    const hit = entries.find((e) => (via.queueId && e.id === via.queueId) || e.to.includes(to));
    lastHit = hit || null;
    if (!hit) break;
  }
  if (lastHit) {
    const reason = lastHit.reasons.join(' ').trim() || 'Still sitting in the Postfix queue';
    return { ok: true, delivered: false, deferred: true, reason, queueId: via.queueId, method, messageId, raw };
  }
  const log = scanPostfixLog(via.queueId);
  if (log.status === 'bounced') {
    return { ok: true, delivered: false, bounced: true, reason: log.detail ? `Remote server rejected the message: ${log.detail}` : 'Remote server rejected/bounced the message — see Mail Logs for the exact SMTP reply', queueId: via.queueId, method, messageId, raw };
  }
  return { ok: true, delivered: true, deferred: false, confirmed: log.status === 'sent', queueId: via.queueId, method, messageId, raw };
}

function storeSentCopy(acc, raw) {
  try {
    const [local, dom] = acc.address.split('@');
    // Real Dovecot Maildir folder (.Sent/cur with ":2,S") so SnappyMail and
    // IMAP clients actually see it — the old plain "sent/" dir was invisible
    // to everything except this panel's own reader.
    const curDir = path.join(VMAIL_ROOT, dom, local, '.Sent', 'cur');
    fs.mkdirSync(curDir, { recursive: true, mode: 0o700 });
    const file = path.join(curDir, `${Date.now()}.${crypto.randomBytes(6).toString('hex')}:2,S`);
    fs.writeFileSync(file, raw, { mode: 0o600 });
    spawnSync('chown', ['-R', 'vmail:vmail', path.join(VMAIL_ROOT, dom)], { timeout: 4000 });
  } catch { /* non-root */ }
}

function maildirUsedMb(address) {
  try {
    const [local, dom] = String(address || '').split('@');
    if (!local || !dom) return 0;
    const root = path.join(VMAIL_ROOT, dom, local);
    if (!fs.existsSync(root)) return 0;
    let bytes = 0;
    let count = 0;
    const stack = [root];
    while (stack.length && count < 4000) {
      const dir = stack.pop();
      let ents = [];
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const ent of ents) {
        if (count >= 4000) break;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) stack.push(full);
        else if (ent.isFile()) {
          try { bytes += fs.statSync(full).size; count += 1; } catch { /* ignore */ }
        }
      }
    }
    return Math.round((bytes / 1048576) * 100) / 100;
  } catch {
    return 0;
  }
}

async function checkDomainDns(domain, serverIp) {
  const clean = normalizeHost(domain);
  const joinTxt = (arr) => (Array.isArray(arr) ? arr.map((parts) => parts.join('')).join(' ') : '');
  const [mx, mailA, txtRoot, txtDkim, txtDmarc] = await Promise.all([
    dnsWithTimeout(() => dns.resolveMx(clean)),
    dnsWithTimeout(() => dns.resolve4(`mail.${clean}`)),
    dnsWithTimeout(() => dns.resolveTxt(clean)),
    dnsWithTimeout(() => dns.resolveTxt(`default._domainkey.${clean}`)),
    dnsWithTimeout(() => dns.resolveTxt(`_dmarc.${clean}`)),
  ]);
  const mxList = Array.isArray(mx) ? mx.map((r) => `${r.priority} ${String(r.exchange).replace(/\.$/, '')}`) : [];
  let mxOk = false;
  let mxDetail = 'No MX record found — inbound mail has nowhere to go';
  if (Array.isArray(mx) && mx.length) {
    const exchanges = [...new Set(mx.map((r) => String(r.exchange).replace(/\.$/, '').toLowerCase()))];
    if (exchanges.includes(`mail.${clean}`)) {
      const aVals = Array.isArray(mailA) ? mailA : [];
      mxOk = aVals.includes(serverIp);
      mxDetail = mxOk
        ? `MX → mail.${clean} → ${serverIp}`
        : `MX → mail.${clean}, but mail.${clean} A = ${aVals.join(', ') || 'missing'} (expected ${serverIp})`;
    } else {
      const resolved = await Promise.all(exchanges.slice(0, 3).map((ex) => dnsWithTimeout(() => dns.resolve4(ex))));
      mxOk = resolved.some((r) => Array.isArray(r) && r.includes(serverIp));
      mxDetail = mxOk
        ? `MX → ${exchanges.join(', ')} → ${serverIp}`
        : `MX points to ${exchanges.join(', ')} — not this server (${serverIp})`;
    }
  }
  const spfValue = (Array.isArray(txtRoot) ? txtRoot.map((parts) => parts.join('')) : []).find((t) => t.startsWith('v=spf1')) || '';
  const spfOk = Boolean(spfValue) && (spfValue.includes(serverIp) || /\bmx\b/.test(spfValue) || /\ba\b/.test(spfValue) || spfValue.includes('include:'));
  return {
    domain: clean,
    mx: { ok: mxOk, records: mxList, detail: mxDetail },
    mailA: { ok: Array.isArray(mailA) && mailA.includes(serverIp), values: Array.isArray(mailA) ? mailA : [] },
    spf: { ok: spfOk, value: spfValue || null },
    dkim: { ok: /v=DKIM1/i.test(joinTxt(txtDkim)) },
    dmarc: { ok: /v=DMARC1/i.test(joinTxt(txtDmarc)) },
  };
}

// Keep /etc/opendkim/{KeyTable,SigningTable} in sync with mailbox domains so
// outgoing mail is actually DKIM-signed (previously OpenDKIM was installed
// but never configured, so DNS DKIM records existed yet nothing was signed).
function syncDkimTables(domains) {
  try {
    if (!fs.existsSync('/etc/opendkim')) return;
    ensureOpenDkimConfig();
    fs.mkdirSync(OPENDKIM_KEYS, { recursive: true, mode: 0o750 });
    const cleanDomains = [...new Set((domains || []).map((d) => normalizeHost(d)).filter((d) => d && d.includes('.')))];
    for (const d of cleanDomains) {
      try { getOrCreateDkimKey(d); } catch { /* best effort */ }
    }
    // Union with existing entries so single-domain calls never clobber others.
    const existing = new Set();
    try {
      const cur = fs.readFileSync('/etc/opendkim/SigningTable', 'utf8');
      for (const m of cur.matchAll(/@([a-z0-9.-]+)\s+/gi)) existing.add(m[1].toLowerCase());
    } catch { /* ignore */ }
    const all = [...new Set([...cleanDomains, ...existing])];
    if (!all.length) return;
    const keyLines = [];
    const signLines = [];
    for (const d of all) {
      const priv = path.join(OPENDKIM_KEYS, d, 'default.private');
      if (fs.existsSync(priv)) {
        keyLines.push(`default._domainkey.${d} ${d}:default:${priv}`);
        signLines.push(`*@${d} default._domainkey.${d}`);
      }
    }
    if (!keyLines.length) return;
    fs.writeFileSync('/etc/opendkim/KeyTable', `${keyLines.join('\n')}\n`, { mode: 0o640 });
    fs.writeFileSync('/etc/opendkim/SigningTable', `${signLines.join('\n')}\n`, { mode: 0o640 });
    spawnSync('chown', ['root:opendkim', '/etc/opendkim/KeyTable', '/etc/opendkim/SigningTable'], { timeout: 3000 });
    const r = spawnSync('systemctl', ['reload', 'opendkim'], { timeout: 8000 });
    if (r.status !== 0) spawnSync('systemctl', ['restart', 'opendkim'], { timeout: 10000 });
  } catch { /* best effort */ }
}

// Milter chain: Rspamd (optional, first) → OpenDKIM (signing). Replaces the
// old toggle that overwrote smtpd_milters with rspamd only, killing DKIM.
function applyMilterConfig(rspamdEnabled) {
  if (!hasBin('postconf')) return false;
  const chain = [];
  if (rspamdEnabled) chain.push('inet:127.0.0.1:11332');
  if (fs.existsSync('/etc/opendkim.conf') && fs.existsSync('/etc/opendkim/SigningTable')) chain.push('inet:127.0.0.1:8891');
  try {
    execFileSync('postconf', ['-e', `smtpd_milters = ${chain.join(', ')}`], { timeout: 5000 });
    execFileSync('postconf', ['-e', `non_smtpd_milters = ${chain.join(', ')}`], { timeout: 5000 });
    execFileSync('postconf', ['-e', 'milter_default_action = accept'], { timeout: 5000 });
    execFileSync('postconf', ['-e', 'milter_protocol = 6'], { timeout: 5000 });
    spawnSync('systemctl', ['reload', 'postfix'], { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

function postconfGet(name) {
  try {
    return String(execFileSync('postconf', [name], { encoding: 'utf8', timeout: 4000 }))
      .replace(new RegExp(`^${name}\\s*=\\s*`), '').trim();
  } catch {
    return null;
  }
}

function postconfSet(name, value) {
  execFileSync('postconf', ['-e', `${name} = ${value}`], { timeout: 5000 });
}

// Write a known-good /etc/opendkim.conf when OpenDKIM is installed but was
// never configured (the old setup script only installed the package, so
// DKIM DNS records existed while nothing ever signed). Idempotent: only
// fills in MISSING pieces, never overwrites an existing admin config.
function ensureOpenDkimConfig() {
  try {
    if (!fs.existsSync('/etc/opendkim')) return;
    if (!fs.existsSync('/etc/opendkim.conf') || fs.statSync('/etc/opendkim.conf').size === 0) {
      fs.writeFileSync('/etc/opendkim.conf', [
        '# Managed by Horeki c-Panel',
        'AutoRestart Yes',
        'AutoRestartRate 10/1h',
        'UMask 002',
        'Syslog yes',
        'SyslogFacility mail',
        'Canonicalization relaxed/simple',
        'Mode sv',
        'SubDomains no',
        'OversignHeaders From',
        'ExternalIgnoreList /etc/opendkim/TrustedHosts',
        'InternalHosts refile:/etc/opendkim/TrustedHosts',
        'KeyTable refile:/etc/opendkim/KeyTable',
        'SigningTable refile:/etc/opendkim/SigningTable',
        'Socket inet:8891@127.0.0.1',
        'PidFile /run/opendkim/opendkim.pid',
        '',
      ].join('\n'));
    }
    if (!fs.existsSync('/etc/opendkim/TrustedHosts')) {
      fs.writeFileSync('/etc/opendkim/TrustedHosts', '127.0.0.1\nlocalhost\n');
    }
    for (const f of ['KeyTable', 'SigningTable']) {
      if (!fs.existsSync(path.join('/etc/opendkim', f))) fs.writeFileSync(path.join('/etc/opendkim', f), '');
    }
    spawnSync('mkdir', ['-p', '/run/opendkim'], { timeout: 3000 });
    spawnSync('chown', ['opendkim:opendkim', '/run/opendkim'], { timeout: 3000 });
  } catch { /* best effort */ }
}

// Enable submission (587) + smtps (465) in master.cf when they are still in
// their commented-out Debian/Ubuntu default state. Mirrors setup-mail.sh;
// runs from the panel so mail works even if the script was never re-run.
function ensureSubmissionServices() {
  try {
    const masterCf = '/etc/postfix/master.cf';
    if (!fs.existsSync(masterCf)) return false;
    let src = fs.readFileSync(masterCf, 'utf8');
    const orig = src;
    const blocks = {
      submission: [
        'submission inet n - y - - smtpd',
        ' -o syslog_name=postfix/submission',
        ' -o smtpd_tls_security_level=encrypt',
        ' -o smtpd_sasl_auth_enable=yes',
        ' -o smtpd_sasl_type=dovecot',
        ' -o smtpd_sasl_path=private/auth',
        ' -o smtpd_client_restrictions=permit_sasl_authenticated,reject',
        ' -o milter_macro_daemon_name=ORIGINATING',
      ].join('\n'),
      smtps: [
        'smtps inet n - y - - smtpd',
        ' -o syslog_name=postfix/smtps',
        ' -o smtpd_tls_wrappermode=yes',
        ' -o smtpd_sasl_auth_enable=yes',
        ' -o smtpd_sasl_type=dovecot',
        ' -o smtpd_sasl_path=private/auth',
        ' -o smtpd_client_restrictions=permit_sasl_authenticated,reject',
        ' -o milter_macro_daemon_name=ORIGINATING',
      ].join('\n'),
    };
    for (const [name, block] of Object.entries(blocks)) {
      if (new RegExp(`^${name} inet `, 'm').test(src)) continue; // already enabled
      const commented = new RegExp(`^#\\s*${name} inet [^\\n]*(?:\\n#\\s*-o[^\\n]*)*`, 'm');
      if (commented.test(src)) {
        src = src.replace(commented, block);
      } else if (new RegExp(`^#\\s*${name} inet `, 'm').test(src)) {
        src = src.replace(new RegExp(`^#\\s*${name} inet [^\\n]*`, 'm'), block);
      } else {
        src = `${src.replace(/\\s*$/, '\n')}${block}\n`;
      }
    }
    if (src !== orig) {
      try { fs.copyFileSync(masterCf, `${masterCf}.horeki-bak`); } catch { /* ignore */ }
      fs.writeFileSync(masterCf, src);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

// Self-heal the classic broken Postfix delivery config: an older setup
// pointed virtual_transport / transport_maps at a "dovecot" pipe service
// that no longer exists in master.cf. Every message then defers forever
// with:  connect to transport private/dovecot: No such file or directory
// Fix = Dovecot LMTP (the socket the setup script configures), purge stale
// transport_maps dovecot lines, reload, and retry the stuck queue.
// /var/mail/vhosts must be traversable by the vmail user. When the panel
// creates the tree first (mkdir recursive mode 0700 as root) and only the
// per-domain subdirs get chowned, LMTP delivery dies with Permission
// denied and every local delivery stalls in the queue. Heal root + domains.
function ensureMaildirPermissions(notes, domains = []) {
  let wrong = false;
  try {
    if (fs.existsSync(VMAIL_ROOT)) {
      const before = fs.statSync(VMAIL_ROOT);
      const mode = before.mode & 0o777;
      if (before.uid !== 5000) wrong = true;
      spawnSync('chown', ['vmail:vmail', VMAIL_ROOT], { timeout: 3000 });
      try { fs.chmodSync(VMAIL_ROOT, 0o750); } catch { /* ignore */ }
      if (wrong && notes) {
        notes.push(`Fixed ${VMAIL_ROOT} ownership/permissions (was uid ${before.uid} mode 0${mode.toString(8)} — Dovecot/LMTP got Permission denied, local delivery stalled)`);
      }
      for (const d of domains) {
        const domDir = path.join(VMAIL_ROOT, normalizeHost(d));
        if (fs.existsSync(domDir)) spawnSync('chown', ['-R', 'vmail:vmail', domDir], { timeout: 8000 });
      }
    }
  } catch { /* ignore */ }
  try {
    if (fs.existsSync(DOVECOT_USERS)) {
      spawnSync('chown', ['root:dovecot', DOVECOT_USERS], { timeout: 3000 });
      fs.chmodSync(DOVECOT_USERS, 0o640);
    }
  } catch { /* ignore */ }
  return wrong;
}

function ensurePostfixLmtpTransport(notes, domains = [], rspamdEnabled = false) {
  if (!hasBin('postconf')) return false;
  let changed = false;
  const panelDomains = [...new Set((domains || []).map((d) => normalizeHost(d)).filter(Boolean))];
  const domainMatches = (raw) => {
    const d = normalizeHost(String(raw || '').replace(/^\./, ''));
    return panelDomains.includes(d);
  };

  // 1) Delivery transport must be Dovecot LMTP (old setups used a dead
  //    "dovecot" pipe service -> "connect to transport private/dovecot").
  try {
    const cur = postconfGet('virtual_transport') || '';
    if (!/lmtp/i.test(cur)) {
      postconfSet('virtual_transport', 'lmtp:unix:private/lmtp');
      changed = true;
      if (notes) notes.push(`Fixed Postfix virtual_transport ("${cur || '(empty/default)'}" -> lmtp:unix:private/lmtp)`);
    }
  } catch { /* ignore */ }

  // 2) Virtual mailbox config must point at the panel-managed files. If an
  //    old main.cf references different paths (or none), Postfix does not
  //    consider mailbox domains local at all and sends their mail OUT via
  //    MX to mail.<domain> — exactly the "connect to mail.<domain>:25 timed
  //    out" symptom for mail addressed to our own mailboxes.
  try {
    const desired = {
      virtual_mailbox_domains: `hash:${POSTFIX_DOMAINS}`,
      virtual_mailbox_maps: `hash:${POSTFIX_MAPS}`,
      virtual_alias_maps: `hash:${POSTFIX_ALIASES}`,
      virtual_mailbox_base: VMAIL_ROOT,
    };
    for (const [name, want] of Object.entries(desired)) {
      const cur = postconfGet(name);
      if (cur !== null && cur !== want) {
        postconfSet(name, want);
        changed = true;
        if (notes) notes.push(`Fixed Postfix ${name} ("${cur || '(empty)'}" -> ${want})`);
      }
    }
  } catch { /* ignore */ }

  // 3) Mailbox domains must NOT be in mydestination — otherwise Postfix
  //    tries local(8) unix delivery instead of virtual LMTP delivery.
  if (panelDomains.length) {
    try {
      const md = postconfGet('mydestination');
      if (md !== null) {
        const parts = md.split(',').map((x) => x.trim()).filter(Boolean);
        const kept = parts.filter((x) => !domainMatches(x));
        if (kept.length !== parts.length) {
          postconfSet('mydestination', kept.length ? kept.join(', ') : 'localhost');
          changed = true;
          if (notes) notes.push('Removed mailbox domains from Postfix mydestination (they must route via virtual LMTP, not local delivery)');
        }
      }
    } catch { /* ignore */ }
  }

  // 4) transport_maps overrides virtual_transport per-domain: purge dead
  //    "dovecot" pipe entries AND any entry that sends a panel mailbox
  //    domain out via smtp/other instead of local LMTP. Other domains'
  //    entries (relays etc.) are left untouched.
  try {
    const tm = postconfGet('transport_maps') || '';
    if (tm) {
      for (const part of tm.split(/[,\s]+/).filter(Boolean)) {
        const file = part.replace(/^hash:/, '');
        if (!fs.existsSync(file)) continue;
        const lines = fs.readFileSync(file, 'utf8').split('\n');
        const kept = lines.filter((l) => {
          const m = /^\s*(\S+)\s+(\S+)/.exec(l);
          if (!m || l.trim().startsWith('#')) return true;
          const dom = m[1];
          const transport = m[2].toLowerCase();
          if (/^dovecot:/.test(transport) || transport === 'dovecot') return false;
          if (domainMatches(dom) && !/lmtp/.test(transport)) return false;
          return true;
        });
        if (kept.length !== lines.length) {
          try { fs.copyFileSync(file, `${file}.horeki-bak`); } catch { /* ignore */ }
          fs.writeFileSync(file, kept.join('\n'));
          if (hasBin('postmap')) spawnSync('postmap', [file], { timeout: 5000 });
          changed = true;
          if (notes) notes.push(`Removed stale transport_maps entries routing panel domains away from local delivery in ${file} (backup: ${file}.horeki-bak)`);
        }
      }
    }
  } catch { /* ignore */ }

  // 5) Submission (587) + smtps (465) services in master.cf.
  try {
    if (ensureSubmissionServices()) {
      changed = true;
      if (notes) notes.push('Enabled Postfix submission (587) + smtps (465) in master.cf');
    }
  } catch { /* ignore */ }

  // 6) DKIM signing must actually be wired: opendkim.conf present, tables
  //    registered for panel domains, milter chain includes 8891. Without
  //    this, outgoing mail is unsigned and Gmail rejects it on DMARC.
  try {
    ensureOpenDkimConfig();
    if (panelDomains.length) syncDkimTables(panelDomains);
    applyMilterConfig(!!rspamdEnabled);
  } catch { /* ignore */ }

  // 7) Maildir tree permissions (LMTP runs as vmail; a root-owned 0700
  //    /var/mail/vhosts makes every local delivery fail Permission denied).
  try {
    if (ensureMaildirPermissions(notes, panelDomains)) changed = true;
  } catch { /* ignore */ }

  // 8) HELO identity: Gmail rejects mail whose HELO is not a resolving FQDN
  //    (common on LXC where hostname is a bare word like "horaki"). Pin
  //    myhostname to mail.<panel-domain> when it has no dot.
  try {
    const mh = postconfGet('myhostname') || '';
    if (mh && !mh.includes('.') && panelDomains.length) {
      const want = `mail.${panelDomains[0]}`;
      postconfSet('myhostname', want);
      changed = true;
      if (notes) notes.push(`Fixed Postfix myhostname/HELO ("${mh}" -> ${want}) — Gmail rejects non-FQDN HELO`);
    }
  } catch { /* ignore */ }

  if (changed) {
    spawnSync('systemctl', ['reload', 'postfix'], { timeout: 5000 });
    spawnSync('postqueue', ['-f'], { timeout: 10000 }); // retry mail stuck behind broken routing
  }
  return changed;
}

let outbound25Cache = { at: 0, value: null };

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
  // No doveadm/openssl available: do NOT invent a fake hash format Dovecot
  // can never verify. Return null — sync then warns loudly instead of
  // silently creating a mailbox nobody can log into.
  return null;
}

function syncDovecotAndPostfix(emails, rspamdEnabled = false) {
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
      let missingHashes = 0;
      for (const acc of activeEmails) {
        if (acc.status === 'suspended') continue;
        const [local, dom] = acc.address.split('@');
        const maildir = path.join(VMAIL_ROOT, dom, local);
        try {
          for (const sub of ['cur', 'new', 'tmp', '.Sent/cur', '.Sent/new', '.Sent/tmp', '.Drafts/cur', '.Drafts/new', '.Drafts/tmp', '.Trash/cur', '.Trash/new', '.Trash/tmp', '.Junk/cur', '.Junk/new', '.Junk/tmp', '.Archive/cur', '.Archive/new', '.Archive/tmp']) {
            fs.mkdirSync(path.join(maildir, sub), { recursive: true, mode: 0o700 });
          }
          spawnSync('chown', ['-R', 'vmail:vmail', path.join(VMAIL_ROOT, dom)], { timeout: 4000 });
        } catch { /* non-root */ }

        const hash = acc._passwordHash || existingHashes.get(acc.address) || '';
        if (hash) {
          const quotaRule = acc.quota ? `userdb_quota_rule=*:storage=${Number(acc.quota)}M` : '';
          dovecotRows.push(`${acc.address}:${hash}:5000:5000::${maildir}::${quotaRule}`);
        } else if (acc.status !== 'suspended') {
          missingHashes += 1;
        }
      }

      fs.writeFileSync(DOVECOT_USERS, dovecotRows.length ? `${dovecotRows.join('\n')}\n` : '', { mode: 0o640 });
      // Dovecot's auth process runs as user "dovecot" — root:root 0640 would
      // make EVERY mailbox login fail. Force root:dovecot 0640 on each sync.
      try {
        spawnSync('chown', ['root:dovecot', DOVECOT_USERS], { timeout: 3000 });
        fs.chmodSync(DOVECOT_USERS, 0o640);
      } catch { /* non-root */ }
      notes.push(`Dovecot users synced (${dovecotRows.length})`);
      if (missingHashes > 0) {
        notes.push(`${missingHashes} mailbox(es) have no password hash (doveadm/openssl missing?) — IMAP/webmail login will NOT work for them until fixed`);
      }
    } else {
      notes.push('Dovecot not installed on this host — click "Setup Webmail" (or run sudo bash deploy/setup-mail.sh) so real mailbox login works');
    }
  } catch (err) {
    notes.push(`Dovecot sync skipped: ${err.message}`);
  }

  // 1b. Self-heal stale 'dovecot' pipe-transport config (see helper).
  try {
    ensurePostfixLmtpTransport(notes, [...new Set(activeEmails.map((e) => e.domain).filter(Boolean))], rspamdEnabled);
  } catch { /* best effort */ }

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

  // DKIM tables + milter chain are handled by ensurePostfixLmtpTransport
  // above (step 6) so every heal path (sync / Fix / Setup Webmail) wires
  // signing the same way.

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
    // OpenDKIM daemon runs as "opendkim" — a root-owned 0600 key is unreadable.
    spawnSync('chown', ['-R', 'opendkim:opendkim', domDir], { timeout: 4000 });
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

  // Public IP used for MX/SPF generation: panel override (state) wins,
  // then env, then detection. A private/container IP here silently breaks
  // inbound mail (MX points at an unroutable address), so it is overrideable.
  function effectiveServerIp(state) {
    return state?.mailPublicIp || process.env.HOREKI_PUBLIC_IP || getServerIps().publicIpv4 || getServerIps().localIpv4 || '127.0.0.1';
  }

  // ── 1. Live Mail Stack Status ──
  app.get('/api/mail/status', requireAuth, async (req, res) => {
    const state = loadState();
    const postfix = hasBin('postconf') || hasBin('postqueue') ? svcState(['postfix']) : 'not installed';
    const dovecot = hasBin('doveadm') || hasBin('dovecot') ? svcState(['dovecot']) : 'not installed';
    const rspamd = hasBin('rspamd') || hasBin('rspamadm') ? svcState(['rspamd']) : 'not installed';
    const opendkim = hasBin('opendkim') || hasBin('opendkim-genkey') ? svcState(['opendkim']) : 'not installed';

    const queueEntries = getQueueEntries();

    const snappymailInstalled = fs.existsSync(path.join(WEBMAIL_DIR, 'index.php'));
    let nginxWebmailRoute = false;
    try {
      // nginx -T dumps the effective config regardless of which snippet
      // file this install uses — the reliable way to detect the route.
      nginxWebmailRoute = String(execFileSync('nginx', ['-T'], { encoding: 'utf8', timeout: 5000 })).includes('/webmail/');
    } catch { /* fall back to snippet file below */ }
    if (!nginxWebmailRoute) {
      try {
        if (fs.existsSync(NGINX_SNIPPET)) {
          nginxWebmailRoute = fs.readFileSync(NGINX_SNIPPET, 'utf8').includes('/webmail/');
        }
      } catch { /* ignore */ }
    }

    const relay = state.mailRelay || {};
    const effectiveIp = effectiveServerIp(state);

    // Which mail ports actually accept connections on loopback?
    const listenerPorts = [25, 587, 465, 143, 993];
    const probeResults = await Promise.all(listenerPorts.map((port) => tcpProbe('127.0.0.1', port, 700)));
    const listeners = {};
    listenerPorts.forEach((port, i) => { listeners[String(port)] = probeResults[i]; });

    // Can this host even reach the internet on port 25? (Many VPS/LXC
    // providers block outbound 25 → direct delivery stalls in the queue
    // forever; the fix is an SMTP relay.) Cached 2 minutes.
    let outboundPort25 = null;
    if (!relay.host || relay.provider === 'none') {
      if (!outbound25Cache.value || Date.now() - outbound25Cache.at > 120000) {
        outbound25Cache = { at: Date.now(), value: await tcpProbe('gmail-smtp-in.l.google.com', 25, 4000) };
      }
      outboundPort25 = outbound25Cache.value;
    }

    // Live DNS health per mailbox domain (MX / mail A / SPF / DKIM / DMARC).
    let dnsDomains = [...new Set((state.emails || []).map((e) => e.domain).filter(Boolean))];
    if (req.user?.role === 'subuser') dnsDomains = dnsDomains.filter((d) => isAllowedDomainForUser(req.user, d));
    const dnsChecks = await Promise.all(dnsDomains.slice(0, 5).map((d) => checkDomainDns(d, effectiveIp)));

    let dkimSigning = false;
    try {
      dkimSigning = fs.existsSync('/etc/opendkim/SigningTable')
        && String(execFileSync('postconf', ['smtpd_milters'], { encoding: 'utf8', timeout: 4000 })).includes('8891');
    } catch { /* ignore */ }
    let virtualTransport = '';
    try {
      virtualTransport = String(execFileSync('postconf', ['virtual_transport'], { encoding: 'utf8', timeout: 4000 }))
        .replace(/^virtual_transport\s*=\s*/, '').trim();
    } catch { /* postfix missing */ }
    const transportOk = /lmtp/i.test(virtualTransport);
    let virtualDomains = '';
    try { virtualDomains = postconfGet('virtual_mailbox_domains') || ''; } catch { /* ignore */ }
    const routingOk = transportOk && virtualDomains.includes('/etc/postfix/virtual_mailbox_domains');

    let maildirPermsOk = false;
    try {
      const st = fs.statSync(VMAIL_ROOT);
      const vUid = Number(execFileSync('id', ['-u', 'vmail'], { encoding: 'utf8', timeout: 3000 }).trim());
      const vGid = Number(execFileSync('id', ['-g', 'vmail'], { encoding: 'utf8', timeout: 3000 }).trim());
      maildirPermsOk = st.uid === vUid || (st.gid === vGid && (st.mode & 0o050) === 0o050) || (st.mode & 0o005) === 0o005;
    } catch { /* vmail/root missing */ }
    // PTR (reverse DNS): Gmail heavily penalizes/rejects mail from IPs
    // without forward-confirmed PTR. We cannot set PTR from the panel
    // (that's the VPS provider's job), but we can show the truth so the
    // admin knows when an SMTP relay is the only reliable path.
    let ptr = { present: false, name: null, resolvesToIp: false };
    try {
      const names = await dnsWithTimeout(() => dns.reverse(effectiveIp));
      if (Array.isArray(names) && names.length) {
        const name = String(names[0]).replace(/\.$/, '');
        const back = await dnsWithTimeout(() => dns.resolve4(name));
        ptr = { present: true, name, resolvesToIp: Array.isArray(back) && back.includes(effectiveIp) };
      }
    } catch { /* keep defaults */ }

    let milterChain = '';
    try { milterChain = postconfGet('smtpd_milters') || ''; } catch { /* ignore */ }

    let vmailUser = false;
    try { execFileSync('id', ['-u', 'vmail'], { stdio: 'ignore' }); vmailUser = true; } catch { /* not created yet */ }

    res.json({
      ok: true,
      postfix,
      dovecot,
      rspamd,
      opendkim,
      webmail: snappymailInstalled ? 'snappymail' : 'not installed',
      webmailUrl: '/webmail/',
      nginxWebmailRoute,
      queue: queueEntries.length,
      queueInfo: {
        count: queueEntries.length,
        entries: queueEntries.slice(0, 5).map((e) => ({ id: e.id, sender: e.sender, to: e.to, reasons: e.reasons.slice(0, 2) })),
      },
      listeners,
      outboundPort25,
      dns: dnsChecks,
      dkimSigning,
      virtualTransport,
      transportOk,
      virtualDomains,
      routingOk,
      maildirPermsOk,
      milterChain,
      ptr,
      vmailUser,
      publicIp: effectiveIp,
      publicIpOverride: state.mailPublicIp || '',
      ipLooksPrivate: isPrivateIpv4(effectiveIp),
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
    const list = (state.emails || []).map(({ _passwordHash, ...safe }) => ({ ...safe, used: maildirUsedMb(safe.address) }));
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

    // Persist the password HASH (never the plain password) server-side so a
    // suspend→activate cycle or users-file rewrite can never lose the login.
    // GET /api/mail strips _passwordHash before responding.
    const pwHash = pwStr ? hashMailPassword(pwStr) : null;
    if (pwStr && !pwHash) {
      return res.status(500).json({ error: 'Could not hash the mailbox password (doveadm/openssl missing on host) — run Setup Webmail first, then create the mailbox' });
    }
    const stored = { ...record, ...(pwHash ? { _passwordHash: pwHash } : {}) };
    const syncNotes = syncDovecotAndPostfix([...(state.emails || []), stored], Boolean(state.mailRspamdEnabled));

    state.emails.push(stored);
    saveState(state);
    const { _passwordHash, ...safeRecord } = stored;
    res.status(201).json({ email: safeRecord, syncNotes });
  });

  app.delete('/api/mail/:id', requireAuth, (req, res) => {
    const state = loadState();
    const target = (state.emails || []).find((e) => e.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'Mailbox not found' });
    if (!isAllowedDomainForUser(req.user, target.domain)) {
      return res.status(403).json({ error: 'Forbidden: mailbox belongs to another domain' });
    }

    state.emails = (state.emails || []).filter((e) => e.id !== req.params.id);
    const syncNotes = syncDovecotAndPostfix(state.emails, Boolean(state.mailRspamdEnabled));
    saveState(state);
    res.json({ ok: true, syncNotes });
  });

  // ── 2b. Built-In Webmail Inbox Reader & Outbound Mail Sender ──
  function decodeMimeHeader(str) {
    return String(str || '').replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_m, _charset, enc, text) => {
      try {
        if (enc.toLowerCase() === 'b') return Buffer.from(text, 'base64').toString('utf8');
        const bytes = [];
        const clean = String(text).replace(/_/g, ' ');
        for (let i = 0; i < clean.length; i += 1) {
          if (clean[i] === '=' && /^[0-9A-F]{2}$/i.test(clean.slice(i + 1, i + 3))) {
            bytes.push(parseInt(clean.slice(i + 1, i + 3), 16)); i += 2;
          } else bytes.push(clean.charCodeAt(i) & 0xff);
        }
        return Buffer.from(bytes).toString('utf8');
      } catch {
        return text;
      }
    });
  }

  function decodeBodyPart(text, encoding) {
    const enc = String(encoding || '').toLowerCase().trim();
    try {
      if (enc === 'base64') return Buffer.from(String(text).replace(/\s+/g, ''), 'base64').toString('utf8');
      if (enc === 'quoted-printable') {
        const bytes = [];
        const clean = String(text).replace(/=\r?\n/g, '');
        for (let i = 0; i < clean.length; i += 1) {
          if (clean[i] === '=' && /^[0-9A-F]{2}$/i.test(clean.slice(i + 1, i + 3))) {
            bytes.push(parseInt(clean.slice(i + 1, i + 3), 16)); i += 2;
          } else bytes.push(clean.charCodeAt(i) & 0xff);
        }
        return Buffer.from(bytes).toString('utf8');
      }
    } catch { /* fall through */ }
    return text;
  }

  function extractTextBody(rawBody, contentType, encoding) {
    const ct = String(contentType || '').toLowerCase();
    if (ct.includes('multipart/')) {
      const m = /boundary="?([^"\r\n]+)"?/i.exec(contentType);
      if (m) {
        const parts = rawBody.split(`--${m[1]}`);
        let html = '';
        for (const part of parts) {
          const splitIdx = part.search(/\r?\n\r?\n/);
          if (splitIdx < 0) continue;
          const head = part.slice(0, splitIdx);
          const pbody = part.slice(splitIdx).replace(/^\r?\n\r?\n/, '').replace(/\r?\n--$/, '');
          const pct = (/^content-type:\s*(.+)$/im.exec(head) || [])[1] || '';
          const penc = (/^content-transfer-encoding:\s*(.+)$/im.exec(head) || [])[1] || '';
          if (/text\/plain/i.test(pct)) {
            const t = decodeBodyPart(pbody, penc).trim();
            if (t) return t;
          }
          if (/text\/html/i.test(pct) && !html) html = decodeBodyPart(pbody, penc);
        }
        if (html) {
          return html
            .replace(/<style[\s\S]*?<\/style>/gi, ' ')
            .replace(/<script[\s\S]*?<\/script>/gi, ' ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/&nbsp;/gi, ' ')
            .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
            .replace(/[ \t]+/g, ' ')
            .trim();
        }
        return '';
      }
    }
    return decodeBodyPart(rawBody, encoding);
  }

  function parseMaildirFile(raw, filename) {
    const splitIdx = raw.search(/\r?\n\r?\n/);
    const headerBlock = (splitIdx >= 0 ? raw.slice(0, splitIdx) : raw).replace(/\r?\n[ \t]+/g, ' ');
    const bodyRaw = splitIdx >= 0 ? raw.slice(splitIdx).replace(/^\r?\n\r?\n/, '') : '';
    const getHeader = (name) => {
      const m = new RegExp(`^${name}:\\s*(.+)$`, 'im').exec(headerBlock);
      return m ? decodeMimeHeader(m[1].trim()) : '';
    };
    const body = extractTextBody(bodyRaw, getHeader('Content-Type'), getHeader('Content-Transfer-Encoding')).slice(0, 16000);
    return {
      id: filename,
      from: getHeader('From') || 'unknown',
      to: getHeader('To') || '',
      subject: getHeader('Subject') || '(no subject)',
      date: getHeader('Date') || '',
      body,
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
      const folderDefs = [
        { rel: 'new', folder: 'Inbox' },
        { rel: 'cur', folder: 'Inbox' },
        { rel: path.join('.Sent', 'cur'), folder: 'Sent' },
        { rel: path.join('.Sent', 'new'), folder: 'Sent' },
        { rel: 'sent', folder: 'Sent' },
      ];
      for (const { rel, folder } of folderDefs) {
        const dir = path.join(baseRoot, dom, local, rel);
        if (!fs.existsSync(dir)) continue;
        try {
          const files = fs.readdirSync(dir)
            .filter((name) => !name.startsWith('.') && !name.includes('dovecot-uidlist'))
            .map((name) => ({ name, full: path.join(dir, name), mtime: fs.statSync(path.join(dir, name)).mtimeMs }))
            .sort((a, b) => b.mtime - a.mtime)
            .slice(0, 30);
          for (const f of files) {
            try {
              const raw = fs.readFileSync(f.full, 'utf8');
              messages.push({ ...parseMaildirFile(raw, f.name), folder });
            } catch { /* skip unreadable */ }
          }
        } catch { /* skip */ }
      }
    }
    res.json({ ok: true, address: acc.address, messages: messages.slice(0, 50) });
  });

  app.post('/api/mail/:id/send', requireAuth, async (req, res) => {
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

    const result = await deliverViaPostfix({ from: acc.address, to, subject, text: textBody });
    if (result.raw) storeSentCopy(acc, result.raw);
    if (!result.ok) {
      return res.status(502).json({ error: result.error || 'Mail delivery failed', method: result.method });
    }
    // delivered=false + deferred=true means Postfix accepted it but the mail
    // is stuck in the queue (usually outbound port 25 blocked / remote down).
    // The UI must show that honestly instead of a green "sent".
    res.json({
      ok: true,
      delivered: Boolean(result.delivered),
      deferred: Boolean(result.deferred),
      bounced: Boolean(result.bounced),
      confirmed: Boolean(result.confirmed),
      reason: result.reason || '',
      queueId: result.queueId || '',
      method: result.method,
      to,
      subject,
    });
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
    const transportNotes = [];
    try {
      const st = loadState();
      ensurePostfixLmtpTransport(transportNotes, [...new Set((st.emails || []).map((e) => e.domain).filter(Boolean))], Boolean(st.mailRspamdEnabled));
    } catch { /* best effort */ }
    res.json({ ok: true, output: String(r.stdout || '').trim().slice(-3000), transportNotes });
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
          spawnSync('postqueue', ['-f'], { timeout: 10000 });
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
        // Retry everything stuck in the queue through the new relay right away.
        spawnSync('postqueue', ['-f'], { timeout: 10000 });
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
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
    const state = loadState();
    state.mailRspamdEnabled = enable;
    saveState(state);
    applyMilterConfig(enable); // chains rspamd + opendkim (was: rspamd overwrote DKIM)
    res.json({ ok: true, rspamd: enable ? 'running' : 'inactive' });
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
    const serverIp = effectiveServerIp(state);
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
      const permHint = /10000|auth|403|forbidden/i.test(zonesRes.message || '')
        ? ' — Cloudflare token ko is zone par Zone:Read + DNS:Edit permissions chahiye. Cloudflare dashboard me token edit karke DNS:Edit add karo, phir panel me token dobara save karo.'
        : '';
      return res.status(zonesRes.status || 502).json({ error: zonesRes.message + permHint });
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

    const serverIp = effectiveServerIp(state);
    const authRecords = buildAuthRecords(domain, serverIp, state.mailRelay?.provider);

    const existingRes = await cfFetch(`/zones/${encodeURIComponent(zone.id)}/dns_records?per_page=500`, { token: cfToken });
    const existingList = existingRes.ok && Array.isArray(existingRes.result) ? existingRes.result : [];

    const txtKindMatches = (existingContent, wantedContent) => {
      const c = String(existingContent || '');
      if (wantedContent.startsWith('v=spf1')) return c.startsWith('v=spf1');
      if (wantedContent.startsWith('v=DKIM1')) return c.startsWith('v=DKIM1');
      if (wantedContent.startsWith('v=DMARC1')) return c.startsWith('v=DMARC1');
      return true;
    };

    const results = [];
    for (const rec of authRecords) {
      // Targeted type+name lookup first: on zones with >100 records the
      // bulk list can miss existing MX/SPF/A records, and creating a second
      // SPF TXT silently invalidates SPF — a classic "push doesn't work".
      let match = null;
      try {
        const q = new URLSearchParams({ type: rec.type, name: rec.name });
        const exRes = await cfFetch(`/zones/${encodeURIComponent(zone.id)}/dns_records?${q.toString()}`, { token: cfToken });
        if (exRes.ok && Array.isArray(exRes.result)) {
          match = exRes.result.find((e) => rec.type !== 'TXT' || txtKindMatches(e.content, rec.content)) || null;
        }
      } catch { /* fall back to bulk list below */ }
      if (!match) {
        match = existingList.find((e) => e.type === rec.type
          && normalizeHost(e.name) === normalizeHost(rec.name)
          && (rec.type !== 'TXT' || txtKindMatches(e.content, rec.content))) || null;
      }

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
  // ── 7. Mailbox PATCH (status/quota/forwarders) — the panel UI has called
  // this for suspend/activate, but the route never existed (404 every time).
  app.patch('/api/mail/:id', requireAuth, (req, res) => {
    const state = loadState();
    const acc = (state.emails || []).find((e) => e.id === req.params.id);
    if (!acc) return res.status(404).json({ error: 'Mailbox not found' });
    if (!isAllowedDomainForUser(req.user, acc.domain)) {
      return res.status(403).json({ error: 'Forbidden: mailbox belongs to another domain' });
    }
    const b = req.body || {};
    if (b.status && ['active', 'suspended'].includes(b.status)) acc.status = b.status;
    if (b.quota !== undefined) acc.quota = Math.max(0, Number(b.quota) || 0);
    if (Array.isArray(b.forwarders)) {
      acc.forwarders = b.forwarders
        .map((f) => String(f).trim().toLowerCase())
        .filter((f) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f));
    }
    if (typeof b.autoresponder === 'string') acc.autoresponder = b.autoresponder;
    if (typeof b.spamFilter === 'boolean') acc.spamFilter = b.spamFilter;
    const syncNotes = syncDovecotAndPostfix(state.emails, Boolean(state.mailRspamdEnabled));
    saveState(state);
    const { _passwordHash, ...safeAcc } = acc;
    res.json({ ok: true, email: safeAcc, syncNotes });
  });

  // ── 8. End-to-end delivery test (panel → Postfix → queue verdict, and
  // local Maildir arrival check when testing to the mailbox itself) ──
  app.post('/api/mail/test', requireAuth, async (req, res) => {
    const state = loadState();
    const all = state.emails || [];
    let acc = req.body?.fromId ? all.find((e) => e.id === req.body.fromId) : null;
    if (!acc) {
      acc = req.user?.role === 'subuser'
        ? all.find((e) => isAllowedDomainForUser(req.user, e.domain) && e.status !== 'suspended')
        : all.find((e) => e.status !== 'suspended');
    }
    if (!acc) return res.status(400).json({ error: 'Create a mailbox first, then send a test email' });
    if (!isAllowedDomainForUser(req.user, acc.domain)) {
      return res.status(403).json({ error: 'Forbidden: mailbox belongs to another domain' });
    }
    const to = String(req.body?.to || acc.address).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      return res.status(400).json({ error: 'Valid recipient email address required' });
    }
    const token = `horeki-test-${Date.now()}`;
    const result = await deliverViaPostfix({
      from: acc.address,
      to,
      subject: `Horeki mail test ${token}`,
      text: `This is a Horeki panel mail delivery test (${token}).\nIf you can read this outside the panel, the full chain works: panel → Postfix → ${to === acc.address ? 'Dovecot LMTP → Maildir' : 'remote MX'}.`,
    });
    if (result.raw) storeSentCopy(acc, result.raw);
    if (!result.ok) {
      return res.status(502).json({ ok: false, error: result.error, from: acc.address, to, token });
    }
    let localDelivered = null;
    if (to === acc.address) {
      await sleep(1500);
      try {
        const [local, dom] = acc.address.split('@');
        for (const sub of ['new', 'cur']) {
          const dir = path.join(VMAIL_ROOT, dom, local, sub);
          if (!fs.existsSync(dir)) continue;
          for (const f of fs.readdirSync(dir).filter((n) => !n.startsWith('.')).slice(0, 25)) {
            try {
              if (fs.readFileSync(path.join(dir, f), 'utf8').includes(result.messageId)) { localDelivered = true; break; }
            } catch { /* ignore */ }
          }
          if (localDelivered) break;
        }
        if (localDelivered === null) localDelivered = false;
      } catch {
        localDelivered = false;
      }
    }
    const { raw, ...verdict } = result;
    res.json({ ok: true, ...verdict, from: acc.address, to, token, localDelivered });
  });

  // ── 9. Postfix/Dovecot logs (admin) — the first place to look when mail
  // "doesn't arrive": defer reasons, LMTP errors, SASL failures. ──
  app.get('/api/mail/logs', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const lines = Math.min(200, Math.max(10, Number(req.query.lines) || 80));
    let out = [];
    try {
      const s2 = execFileSync('journalctl', ['-u', 'postfix', '-u', 'dovecot', '--no-pager', '-n', String(lines)], { encoding: 'utf8', timeout: 8000 });
      out = s2.split('\n').filter(Boolean);
    } catch (err) {
      try {
        const raw = fs.readFileSync('/var/log/mail.log', 'utf8');
        out = raw.split('\n').filter(Boolean).slice(-lines);
      } catch {
        out = [String(err.stdout || err.message || 'No logs available')].filter(Boolean);
      }
    }
    res.json({ ok: true, lines: out });
  });

  // ── 10. Queue operations (admin): flush retries + delete stuck entries ──
  app.post('/api/mail/flush', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    if (!hasBin('postqueue')) return res.status(400).json({ error: 'postqueue not found — Postfix is not installed on this host' });
    const r = spawnSync('postqueue', ['-f'], { encoding: 'utf8', timeout: 15000 });
    if (r.status !== 0) {
      return res.status(500).json({ error: String(r.stderr || r.stdout || 'postqueue -f failed').trim() });
    }
    res.json({ ok: true, output: String(r.stdout || '').trim() });
  });

  app.delete('/api/mail/queue/:queueId', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const id = String(req.params.queueId || '');
    if (!/^[0-9A-Fa-f]{6,}$/.test(id)) return res.status(400).json({ error: 'Invalid queue ID' });
    const r = spawnSync('postsuper', ['-d', id], { encoding: 'utf8', timeout: 10000 });
    if (r.status !== 0) {
      return res.status(500).json({ error: String(r.stderr || r.stdout || 'postsuper failed').trim() });
    }
    res.json({ ok: true, output: String(r.stdout || '').trim() });
  });

  // ── 11. Public IP override (admin) — MX/SPF must point at the REAL public
  // IP; behind NAT/LXC the detected container IP is wrong. ──
  app.put('/api/mail/public-ip', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    const ip = String(req.body?.ip || '').trim();
    if (ip && !/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) {
      return res.status(400).json({ error: 'Valid IPv4 address required (or empty to clear)' });
    }
    const state = loadState();
    if (ip) state.mailPublicIp = ip; else delete state.mailPublicIp;
    saveState(state);
    res.json({ ok: true, publicIp: ip || null, effectiveIp: effectiveServerIp(state) });
  });

  // ── 12. Fix broken Postfix transport (admin) — rescues servers where an
  // old setup left virtual_transport/transport_maps pointing at the dead
  // "dovecot" pipe service ("connect to transport private/dovecot" +
  // everything deferred). Sets LMTP, purges stale entries, retries queue.
  app.post('/api/mail/fix-transport', requireAuth, (req, res) => {
    if (req.user?.role === 'subuser') return res.status(403).json({ error: 'Admin access required' });
    if (!hasBin('postconf')) {
      return res.status(400).json({ error: 'Postfix is not installed on this host — run Setup Webmail first' });
    }
    const notes = [];
    const st2 = loadState();
    const changed = ensurePostfixLmtpTransport(notes, [...new Set((st2.emails || []).map((e) => e.domain).filter(Boolean))], Boolean(st2.mailRspamdEnabled));
    spawnSync('postqueue', ['-f'], { timeout: 10000 });
    let virtualTransport = '';
    try {
      virtualTransport = String(execFileSync('postconf', ['virtual_transport'], { encoding: 'utf8', timeout: 4000 })).trim();
    } catch { /* ignore */ }
    res.json({ ok: true, changed, notes, virtualTransport });
  });

}
