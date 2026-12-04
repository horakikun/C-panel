/**
 * Horeki c-Panel — SSL / Certbot primitives.
 *
 * Pure functions only (no fs, no shell): domain validation, expiry maths,
 * command-argument construction, openssl/nginx text parsing. `index.js` is the
 * only place that executes anything, and it always uses an argv array so a
 * domain name can never turn into a shell command.
 *
 * Unit tested in `tests/ssl.test.js`.
 */
import { isPrivateAddress } from './sftp.js';

/** The only shape of name we will ever hand to certbot or openssl. */
export const DOMAIN_RE = /^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

/** Let's Encrypt renews at 30 days; anything at/below that is "expiring". */
export const EXPIRING_THRESHOLD_DAYS = 30;

export const ISSUE_MODES = ['production', 'staging', 'self-signed'];

export const MODE_LABELS = {
  production: "Let's Encrypt Production",
  staging: "Let's Encrypt Staging",
  'self-signed': 'Local Self-Signed (NAT / LXD Dev)'
};

const DAY_MS = 86_400_000;

const ok = (extra = {}) => ({ ok: true, ...extra });
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });

/* ─────────────────────────────── domains ─────────────────────────────────── */

/**
 * Strict domain validation.
 *
 * Accepts: example.com, sub.example.co.uk, my-site.example.io
 * Rejects: IPs, wildcards, ports, schemes, paths, `.`/`..`, underscores,
 *          leading/trailing hyphens, empty labels, over-long names, and every
 *          shell-hostile character (`;`, `|`, `$()`, backticks, newlines, ...)
 *          because the allow-list regex only permits [a-zA-Z0-9.-].
 */
export function validateDomain(input) {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) return fail('Domain is required');
  const domain = raw.toLowerCase().replace(/\.$/, ''); // tolerate a trailing root dot

  if (domain.length > 253) return fail('Domain is too long (max 253 characters)');
  if (domain.includes('*')) {
    return fail('Wildcard certificates need DNS-01 validation, which this panel does not automate. Add the single hostname instead.');
  }
  if (domain.startsWith('.')) return fail('Domain must not start with a dot');
  if (domain.includes('..')) return fail('Domain contains an empty label ("..")');

  // An IPv4 literal passes no TLD check but give a precise message anyway.
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(domain)) {
    return fail('That is an IP address — certificates are issued for hostnames, not IPs');
  }
  if (!DOMAIN_RE.test(domain)) {
    return fail(
      'Invalid domain. Use a hostname like example.com (letters, digits, dots and hyphens only — no scheme, port, path or spaces)'
    );
  }

  const labels = domain.split('.');
  if (labels.length < 2) return fail('Domain needs at least one dot (example.com)');
  for (const label of labels) {
    if (!label) return fail('Domain contains an empty label');
    if (label.length > 63) return fail(`Label "${label.slice(0, 20)}…" is longer than 63 characters`);
    if (label.startsWith('-') || label.endsWith('-')) {
      return fail(`Label "${label}" must not start or end with a hyphen`);
    }
  }
  const tld = labels[labels.length - 1];
  if (tld.length < 2) return fail('Top-level domain is too short');
  if (!/^[a-z]{2,}$/.test(tld)) return fail('Top-level domain must be letters only (e.g. .com, .dev, .pk)');

  return ok({ domain, sans: [domain] });
}

/** Optional ACME account e-mail. Rejects control chars so it cannot break argv lines. */
export function validateEmail(input) {
  if (input === undefined || input === null || String(input).trim() === '') return ok({ email: null });
  const email = String(input).trim();
  if (email.length > 254) return fail('E-mail is too long');
  if (/[\u0000-\u001f\u007f\s]/.test(email)) return fail('E-mail must not contain spaces or control characters');
  if (!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email)) return fail('Enter a valid e-mail address');
  return ok({ email });
}

/** Normalise the issue mode; `undefined` means production. */
export function normalizeMode(input) {
  if (input === undefined || input === null || input === '') return 'production';
  const value = String(input).trim().toLowerCase().replace(/_/g, '-');
  const aliases = {
    production: 'production',
    prod: 'production',
    live: 'production',
    'letsencrypt': 'production',
    'lets-encrypt': 'production',
    staging: 'staging',
    stage: 'staging',
    test: 'staging',
    'self-signed': 'self-signed',
    selfsigned: 'self-signed',
    local: 'self-signed',
    openssl: 'self-signed',
    nat: 'self-signed'
  };
  return aliases[value] ?? null;
}

/* ──────────────────────────── expiry arithmetic ──────────────────────────── */

/** Whole days until `notAfter` (negative once expired). `null` when unparseable. */
export function daysRemaining(notAfter, now = Date.now()) {
  const end = notAfter instanceof Date ? notAfter.getTime() : Date.parse(String(notAfter));
  if (!Number.isFinite(end)) return null;
  return Math.floor((end - now) / DAY_MS);
}

/**
 * Map a certificate to one of the four states the panel shows.
 * `missing` is for a tracked domain with no certificate at all.
 */
export function classifyCertificate({ notAfter, days, threshold = EXPIRING_THRESHOLD_DAYS, now = Date.now() } = {}) {
  const left = typeof days === 'number' ? days : daysRemaining(notAfter, now);
  if (left === null) return 'missing';
  if (left <= 0) return 'expired';
  if (left <= threshold) return 'expiring';
  return 'active';
}

/** Percentage of the certificate lifetime that is still left (0-100). */
export function remainingPercent({ notBefore, notAfter, now = Date.now() }) {
  const start = Date.parse(String(notBefore));
  const end = Date.parse(String(notAfter));
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  const pct = ((end - now) / (end - start)) * 100;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

/* ─────────────────────────── command construction ────────────────────────── */

/**
 * Assemble `certbot` argv for issuing a certificate.
 * Every element is a separate argv entry — nothing is ever concatenated into a
 * shell string, so `domain`/`email` cannot inject flags or commands.
 */
export function buildCertbotIssueArgs({ domain, email, mode = 'production', includeWww = false, redirect = false, webroot } = {}) {
  const d = validateDomain(domain);
  if (!d.ok) return fail(d.error);
  const e = validateEmail(email);
  if (!e.ok) return fail(e.error);
  const m = normalizeMode(mode);
  if (!m) return fail(`Unknown mode "${mode}". Use ${ISSUE_MODES.join(', ')}`);
  if (m === 'self-signed') return fail('self-signed mode uses openssl, not certbot');

  const args = ['--nginx', '--cert-name', d.domain, '-d', d.domain];
  if (includeWww) args.push('-d', `www.${d.domain}`);
  args.push('--non-interactive', '--agree-tos');
  args.push(e.email ? '-m' : '--register-unsafely-without-email');
  if (e.email) args.push(e.email);
  if (m === 'staging') args.push('--staging');
  if (redirect) args.push('--redirect');
  if (webroot) args.push('--webroot', '-w', String(webroot));

  // Belt and braces: no argument may contain whitespace, quotes or shell syntax.
  for (const arg of args) {
    if (/[\u0000-\u001f\u007f"'`$\\|;&<>]/.test(arg)) {
      return fail(`Refusing to build a certbot command with unsafe argument: ${JSON.stringify(arg)}`);
    }
  }
  return ok({ args, mode: m, staging: m === 'staging', domain: d.domain, email: e.email });
}

/** `certbot renew` for one certificate (`--cert-name`) or all of them. */
export function buildCertbotRenewArgs({ domain, certName, staging = false, all = false } = {}) {
  if (all) {
    const args = ['renew', '--non-interactive'];
    if (staging) args.push('--staging');
    return ok({ args, all: true });
  }
  const name = certName || domain;
  const d = validateDomain(name);
  if (!d.ok) return fail(d.error);
  const args = ['renew', '--cert-name', d.domain, '--non-interactive'];
  if (staging) args.push('--staging');
  return ok({ args, domain: d.domain, all: false });
}

export function buildCertbotDeleteArgs({ domain, certName } = {}) {
  const d = validateDomain(certName || domain);
  if (!d.ok) return fail(d.error);
  return ok({ args: ['delete', '--cert-name', d.domain, '--non-interactive'], domain: d.domain });
}

export function buildCertbotRevokeArgs({ domain, certName, staging = false } = {}) {
  const d = validateDomain(certName || domain);
  if (!d.ok) return fail(d.error);
  const args = ['revoke', '--cert-name', d.domain, '--non-interactive'];
  if (staging) args.push('--staging');
  return ok({ args, domain: d.domain });
}

/**
 * `openssl req -x509` argv for a local self-signed certificate.
 * Used when the container sits behind NAT and port 80 is not reachable from
 * the internet, so ACME HTTP-01 validation can never succeed.
 */
export function buildSelfSignedArgs({ domain, includeWww = true, days = 825, keyType = 'rsa' } = {}) {
  const d = validateDomain(domain);
  if (!d.ok) return fail(d.error);
  const sanNames = includeWww ? [d.domain, `www.${d.domain}`] : [d.domain];
  const san = sanNames.map((n) => `DNS:${n}`).join(',');
  const safeDays = Math.min(Math.max(Number(days) || 825, 1), 3650);
  const isEc = String(keyType).toLowerCase().startsWith('ec');

  const args = ['req', '-x509', '-nodes', '-sha256', '-days', String(safeDays), '-subj', `/CN=${d.domain}`, '-addext', `subjectAltName=${san}`];
  if (isEc) args.push('-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1');
  else args.push('-newkey', 'rsa:2048');

  for (const arg of args) {
    if (/[\u0000-\u001f\u007f"'`$\\|;&<>]/.test(arg)) {
      return fail(`Refusing to build an openssl command with unsafe argument: ${JSON.stringify(arg)}`);
    }
  }
  return ok({ args, domain: d.domain, sans: sanNames, days: safeDays, keyType: isEc ? 'ECDSA P-256' : 'RSA 2048' });
}

/* ────────────────────────────── parsing ──────────────────────────────────── */

/**
 * Parse `openssl x509 -noout -subject -issuer -startdate -enddate -serial -ext subjectAltName`
 * output into the fields the panel renders.
 */
export function parseOpensslX509(text) {
  const raw = String(text || '');
  const grab = (label) => {
    const line = raw.split('\n').find((l) => l.trim().startsWith(`${label}=`));
    return line ? line.slice(line.indexOf('=') + 1).trim() : null;
  };
  const toIso = (value) => {
    if (!value) return null;
    const parsed = Date.parse(value.replace(/\s+/g, ' ').trim());
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
  };

  const subjectRaw = grab('subject') || '';
  const cnMatch = subjectRaw.match(/CN\s*=\s*([^,]+)/);
  const issuerRaw = grab('issuer') || '';
  const sanLine = raw.split('\n').find((l) => /X509v3 Subject Alternative Name/i.test(l));
  let sans = [];
  if (sanLine) {
    // The SAN values are on the line after the header (same line when -ext is compact).
    const lines = raw.split('\n');
    const idx = lines.findIndex((l) => /X509v3 Subject Alternative Name/i.test(l));
    const values = (lines[idx + 1] || '').trim();
    sans = values
      .split(',')
      .map((v) => v.trim())
      .filter((v) => v.startsWith('DNS:'))
      .map((v) => v.slice(4));
  }
  if (!sans.length && cnMatch) sans = [cnMatch[1].trim()];

  return {
    subject: subjectRaw ? subjectRaw.replace(/^.*?CN\s*=\s*/, '').split(',')[0].trim() : null,
    commonName: cnMatch ? cnMatch[1].trim() : null,
    issuer: issuerRaw || null,
    notBefore: toIso(grab('notBefore')),
    notAfter: toIso(grab('notAfter')),
    serial: grab('serial'),
    sans
  };
}

/** True when the issuer indicates a local/self-signed certificate. */
export function isSelfSignedIssuer(issuer, subject) {
  const i = String(issuer || '').toLowerCase();
  const s = String(subject || '').toLowerCase();
  if (!i) return false;
  return i.includes('horeki') || (!!s && i === s);
}

/* ─────────────────────────── nginx config surgery ────────────────────────── */

const SSL_DIRECTIVE_RE =
  /^\s*(ssl_certificate|ssl_certificate_key|ssl_trusted_certificate|ssl_dhparam|ssl_protocols|ssl_ciphers|ssl_prefer_server_ciphers|ssl_session_cache|ssl_session_timeout|ssl_session_tickets|ssl_stapling|ssl_stapling_verify|ssl_ecdh_curve|ssl_early_data)\b/;

/**
 * Comment out everything that makes an nginx server block serve HTTPS, so a
 * vhost keeps working after its certificate is deleted.
 * Returns the new text plus the lines that were changed (for the audit log).
 */
export function stripSslFromConfig(text) {
  const removed = [];
  const out = String(text || '')
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return line;
      const is443 = /^\s*listen\s+[^;]*\b443\b/.test(line);
      const isHttp2 = /^\s*http2\s+(on|off)\s*;/.test(line);
      const isSslDirective = SSL_DIRECTIVE_RE.test(line);
      const isForceHttps = /^\s*return\s+301\s+https:\/\//.test(line);
      if (is443 || isSslDirective || isHttp2) {
        removed.push(trimmed);
        return `# horeki: ssl removed — ${line.trim()}`;
      }
      if (isForceHttps) {
        removed.push(trimmed);
        return `# horeki: https redirect disabled — ${line.trim()}`;
      }
      return line;
    })
    .join('\n');
  return { text: out, changed: removed.length > 0, removed };
}

/**
 * Does this nginx file reference the certificate for `domain`?
 * `certDir` lets the caller use its configured path (e.g. LE_LIVE_DIR) instead
 * of the compiled-in default, so custom installs are handled too.
 */
export function referencesCertificate(text, domain, { selfSigned = false, certDir } = {}) {
  const body = String(text || '');
  const target = String(domain || '').toLowerCase();
  if (certDir) return body.includes(`${String(certDir).replace(/\/+$/, '')}/${target}`);
  if (selfSigned) return body.includes(`/etc/ssl/horeki/${target}`);
  return body.includes(`/etc/letsencrypt/live/${target}`);
}

/**
 * A server block is "for" this domain if any `server_name` line lists it.
 * Used as a fallback when the certificate path in the vhost is not the one
 * Horeki expects (custom path, re-keyed install, hand-edited file).
 */
export function serverBlockMatchesDomain(text, domain) {
  const target = String(domain || '').toLowerCase();
  if (!target) return false;
  const names = [...String(text || '').matchAll(/^\s*server_name\s+([^;]+);/gim)]
    .flatMap((m) => m[1].trim().split(/\s+/))
    .map((n) => n.toLowerCase());
  return names.includes(target) || names.includes(`www.${target}`);
}

/** The plain-HTTP vhost Horeki generates (shared by /api/domains and SSL cleanup). */
export function renderVhost({ domain, root, proxyPort } = {}) {
  const name = String(domain || '').toLowerCase();
  if (proxyPort) {
    return `# Horeki c-Panel — managed vhost (HTTP)
server {
    listen 80;
    server_name ${name} www.${name};
    location / {
        proxy_pass http://127.0.0.1:${Number(proxyPort)};
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
`;
  }
  return `# Horeki c-Panel — managed vhost (HTTP)
server {
    listen 80;
    server_name ${name} www.${name};
    root ${root};
    index index.html index.php;
    location / {
        try_files $uri $uri/ /index.html;
    }
}
`;
}

/** HTTPS vhost used for locally-trusted-less (self-signed) certificates. */
export function renderSelfSignedVhost({ domain, root, certDir } = {}) {
  const name = String(domain || '').toLowerCase();
  const docRoot = root || `/var/www/${name}`;
  const dir = certDir || `/etc/ssl/horeki/${name}`;
  return `# Horeki c-Panel — self-signed HTTPS vhost (NAT / LXD dev)
# Browsers will warn: this certificate is not publicly trusted.
server {
    listen 443 ssl;
    http2 on;
    server_name ${name} www.${name};

    ssl_certificate     ${dir}/fullchain.pem;
    ssl_certificate_key ${dir}/privkey.pem;
    ssl_protocols       TLSv1.2 TLSv1.3;
    ssl_session_cache   shared:HorekiSSL:10m;
    ssl_session_timeout 1d;

    add_header Strict-Transport-Security "max-age=0" always;

    root ${docRoot};
    index index.html index.php;
    location / {
        try_files $uri $uri/ /index.html;
    }
}
`;
}

/* ──────────────────────────── environment / NAT ──────────────────────────── */

/**
 * Explain why Let's Encrypt may not work for this host, and what to do.
 * Used by GET /api/ssl and shown as a banner in the panel.
 */
export function describeNat({ publicIp, localIp, port80Public = false } = {}) {
  const candidates = [publicIp, localIp].filter(Boolean);
  const ip = candidates[0] || 'unknown';
  const priv = candidates.length > 0 && candidates.every((c) => isPrivateAddress(c));
  const notes = [];
  if (priv) {
    notes.push(
      `${ip} is a private address (RFC1918/CGNAT). Let's Encrypt validates over HTTP-01 on port 80 from the public internet, ` +
        'so it will fail until ports 80/443 are forwarded to this container.'
    );
    notes.push(
      'On the LXD host, forward the public IP to this container, e.g.: ' +
        `sudo iptables -t nat -A PREROUTING -p tcp --dport 80 -j DNAT --to-destination ${ip}:80 ` +
        `(repeat for 443). Persist it with iptables-persistent or an LXD proxy device.`
    );
    notes.push('While DNS/port forwarding is unavailable, use “Local Self-Signed (NAT / LXD Dev)” — it works offline and browsers only show a warning.');
  } else if (!port80Public) {
    notes.push(`Confirm that ${ip}:80 is reachable from the internet and that the domain’s A/AAAA records point here before issuing.`);
  }
  return { ip, private: priv, publicOk: !priv, notes };
}

/** One row of the panel's certificate table. */
export function certificateRecord({
  domain,
  source,
  issuer,
  notBefore,
  notAfter,
  serial,
  sans,
  keyType,
  autoRenew = false,
  mode = 'production',
  now = Date.now()
}) {
  const days = daysRemaining(notAfter, now);
  const status = classifyCertificate({ days });
  return {
    domain,
    source, // "letsencrypt" | "self-signed" | "missing"
    issuer: issuer || (source === 'self-signed' ? 'Horeki self-signed' : null),
    notBefore,
    notAfter,
    serial: serial || null,
    sans: Array.isArray(sans) && sans.length ? sans : [domain],
    keyType: keyType || null,
    daysRemaining: days,
    percentRemaining: remainingPercent({ notBefore, notAfter, now }),
    autoRenew,
    mode,
    status,
    trusted: source === 'letsencrypt'
  };
}
