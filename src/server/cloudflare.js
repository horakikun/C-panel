/**
 * Horeki c-Panel — Cloudflare (CDN proxy + Tunnel) primitives.
 *
 * Pure functions only: token/hostname/DNS validation, Cloudflare API payload
 * building, cloudflared config rendering and credential decoding. Nothing here
 * touches the filesystem, the network or a shell, which is what makes the whole
 * module unit-testable — `index.js` is the only place that talks to
 * api.cloudflare.com or runs `cloudflared`, always with an argv array.
 *
 * Security notes baked into this file:
 *   • an API token is validated, masked for display (`maskToken`) and never
 *     included in a response object produced here;
 *   • a tunnel may only point at a **loopback** address, so a panel user cannot
 *     turn the server into a proxy for arbitrary third-party hosts;
 *   • DNS payloads only accept record types this panel can reason about, and
 *     `proxied` is only allowed on A/AAAA/CNAME (Cloudflare rejects it elsewhere).
 *
 * Unit tested in `tests/cloudflare.test.js`.
 */

export const CF_API_BASE = 'https://api.cloudflare.com/client/v4';
export const CF_TOKEN_FILE = 'cloudflare-token';
export const CF_TIMEOUT_MS = 15_000;

/** Tokens Cloudflare issues are 40 chars; accept a sane wider window. */
export const TOKEN_MIN = 20;
export const TOKEN_MAX = 200;

/** Record types the panel lists and toggles. */
export const DNS_TYPES = ['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'NS', 'SRV', 'CAA'];

/** Only these can carry Cloudflare's orange-cloud proxy. */
export const PROXYABLE_TYPES = ['A', 'AAAA', 'CNAME'];

export const TTL_AUTO = 1;

const ok = (extra = {}) => ({ ok: true, ...extra });
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });

const HOST_LABEL_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

/* ─────────────────────────────── API token ─────────────────────────────── */

/**
 * Validate the *shape* of a Cloudflare API token. A token is never echoed back;
 * the caller stores it server-side and only keeps `maskToken()` of it.
 */
export function validateApiToken(input) {
  if (typeof input !== 'string') return fail('Paste the Cloudflare API token');
  const token = input.trim();
  if (!token) return fail('Paste the Cloudflare API token');
  if (token.length < TOKEN_MIN) return fail(`That token is too short (${token.length} chars) — Cloudflare tokens are at least ${TOKEN_MIN}`);
  if (token.length > TOKEN_MAX) return fail(`That token is too long (${token.length} chars)`);
  if (/\s/.test(token)) {
    return fail('The token contains a space or newline — copy it again from the Cloudflare dashboard');
  }
  if (!/^[A-Za-z0-9_-]+$/.test(token)) {
    return fail('The token contains characters a Cloudflare token never has — check for a stray quote or HTML entity');
  }
  return ok({ token });
}

/**
 * Display form of a token: first/last four characters only, and never enough
 * characters to reconstruct it. Short tokens collapse to a bare ellipsis.
 */
export function maskToken(token) {
  const value = typeof token === 'string' ? token.trim() : '';
  if (!value) return '';
  if (value.length < 16) return '…';
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

/** Does this token look like one we stored (used for "configured" badges)? */
export function looksLikeStoredToken(value) {
  return typeof value === 'string' && value.trim().length >= TOKEN_MIN;
}

/** The scopes the panel actually needs — shown in the UI, not enforced here. */
export const TOKEN_SCOPES = [
  { scope: 'Zone', permission: 'Zone: Read', why: 'list zones and their settings' },
  { scope: 'Zone', permission: 'DNS: Edit', why: 'read records and toggle the CDN proxy' },
  { scope: 'Account', permission: 'Cloudflare Tunnel: Edit', why: 'create/delete tunnels and their DNS routes' }
];

/* ─────────────────────────────── hostnames ─────────────────────────────── */

/**
 * A tunnel/zone hostname: a plain DNS name, lowercased, no scheme/port/path.
 * Deliberately stricter than "anything goes": every label is checked, so the
 * value can be interpolated into cloudflared YAML or a URL safely.
 */
export function validateHostname(input) {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) return fail('Hostname is required');
  const host = raw.toLowerCase().replace(/\.$/, '');
  if (host.length > 253) return fail('Hostname is too long (max 253 characters)');
  if (host.includes('*')) return fail('Wildcards are not supported here — enter one hostname, e.g. panel.example.com');
  if (host.includes('..')) return fail('Hostname contains an empty label ("..")');
  const labels = host.split('.');
  if (labels.length < 2) return fail('Enter a full hostname such as panel.example.com');
  for (const label of labels) {
    if (!HOST_LABEL_RE.test(label)) {
      return fail(`"${label}" is not a valid DNS label — letters, digits and hyphens only, no leading/trailing hyphen`);
    }
  }
  if (!/^[a-z]{2,}$/.test(labels[labels.length - 1])) {
    return fail('The last part of the hostname must be a real TLD, e.g. .com or .net');
  }
  if (IPV4_RE.test(host)) return fail('That is an IP address — tunnels and zones are keyed by hostname');
  return ok({ hostname: host });
}

/**
 * Public suffixes that are two labels long. Not an exhaustive PSL — just enough
 * that `example.co.uk` is recognised as its own zone instead of `co.uk`.
 */
export const MULTI_LABEL_SUFFIXES = [
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'ltd.uk', 'plc.uk',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
  'co.nz', 'net.nz', 'org.nz',
  'co.za', 'org.za', 'net.za',
  'co.in', 'net.in', 'org.in', 'firm.in', 'gen.in', 'ind.in',
  'com.br', 'com.mx', 'com.ar', 'com.tr', 'com.sg', 'com.hk', 'com.my',
  'co.jp', 'ne.jp', 'or.jp',
  'co.kr', 'or.kr',
  'com.cn', 'net.cn', 'org.cn',
  'com.pk', 'com.bd', 'com.np', 'com.sa', 'com.eg',
  'github.io', 'pages.dev', 'workers.dev', 'vercel.app', 'netlify.app'
];

/**
 * Zone names that could own `host`: longest first, public suffix excluded.
 * `a.b.example.co.uk` → ['a.b.example.co.uk', 'b.example.co.uk', 'example.co.uk']
 */
export function zoneCandidates(hostnameInput) {
  const checked = validateHostname(hostnameInput);
  if (!checked.ok) return [];
  const labels = checked.hostname.split('.');
  const suffixLen = MULTI_LABEL_SUFFIXES.includes(labels.slice(-2).join('.')) ? 2 : 1;
  const minLabels = suffixLen + 1;
  const candidates = [];
  for (let i = 0; i <= labels.length - minLabels; i += 1) {
    candidates.push(labels.slice(i).join('.'));
  }
  return candidates;
}

/**
 * Pick the Cloudflare zone that actually owns a hostname.
 * Exact label-boundary matching only — `notexample.com` must never match
 * `example.com`, which a naive `endsWith` would allow.
 */
export function pickZone(hostnameInput, zones = []) {
  const hostCheck = validateHostname(hostnameInput);
  if (!hostCheck.ok) return { ok: false, error: hostCheck.error };
  const host = hostCheck.hostname;
  const usable = (Array.isArray(zones) ? zones : [])
    .map((zone) => ({ ...zone, name: String(zone?.name || '').toLowerCase() }))
    .filter((zone) => zone.id && zone.name);
  const matches = usable
    .filter((zone) => host === zone.name || host.endsWith(`.${zone.name}`))
    .sort((a, b) => b.name.length - a.name.length);
  if (!matches.length) {
    return fail(
      `No Cloudflare zone in this account owns ${host}. Add the domain to Cloudflare first, or pick another hostname.`
    );
  }
  return ok({ zone: matches[0], candidates: zoneCandidates(host) });
}

/* ─────────────────────────────── zones ─────────────────────────────── */

/** Trim a Cloudflare zone object down to what the panel displays. */
export function normalizeZone(zone) {
  if (!zone || typeof zone !== 'object') return null;
  const name = String(zone.name || '').toLowerCase();
  if (!zone.id || !name) return null;
  return {
    id: String(zone.id),
    name,
    status: String(zone.status || 'unknown'),
    paused: zone.paused === true,
    type: zone.type || null,
    plan: zone.plan?.name || zone.plan?.legacy_id || null,
    developmentMode: zone.development_mode === true,
    nameServers: Array.isArray(zone.name_servers) ? zone.name_servers : [],
    createdOn: zone.created_on || null,
    modifiedOn: zone.modified_on || null
  };
}

/** Trim a DNS record object. `proxiable` mirrors Cloudflare's own flag. */
export function normalizeDnsRecord(record) {
  if (!record || typeof record !== 'object') return null;
  if (!record.id) return null;
  const type = String(record.type || '').toUpperCase();
  return {
    id: String(record.id),
    zoneId: record.zone_id ? String(record.zone_id) : null,
    zoneName: record.zone_name || null,
    name: String(record.name || ''),
    type,
    content: record.content === undefined || record.content === null ? '' : String(record.content),
    proxied: record.proxied === true,
    proxiable: PROXYABLE_TYPES.includes(type),
    ttl: Number.isFinite(Number(record.ttl)) ? Number(record.ttl) : TTL_AUTO,
    priority: record.priority === undefined ? null : Number(record.priority),
    locked: record.locked === true,
    comments: record.comment || null,
    createdOn: record.created_on || null,
    modifiedOn: record.modified_on || null
  };
}

/* ─────────────────────────── DNS records / proxy ─────────────────────────── */

/** Validate the record a user wants to create (used by the tunnel route). */
export function buildDnsRecord({ name, type = 'A', content, proxied = false, ttl = TTL_AUTO, priority } = {}) {
  const hostCheck = validateHostname(name);
  if (!hostCheck.ok) return fail(hostCheck.error, { field: 'name' });

  const recordType = String(type).toUpperCase();
  if (!DNS_TYPES.includes(recordType)) {
    return fail(`Unsupported record type "${type}" — this panel handles ${PROXYABLE_TYPES.join(', ')}`, { field: 'type' });
  }

  const value = String(content ?? '').trim();
  if (!value) return fail('Record content is required', { field: 'content' });

  if (recordType === 'A' && !IPV4_RE.test(value)) {
    return fail('An A record needs an IPv4 address such as 203.0.113.10', { field: 'content' });
  }
  if (recordType === 'AAAA' && !/^[0-9a-f:]+$/i.test(value)) {
    return fail('An AAAA record needs an IPv6 address', { field: 'content' });
  }
  if (recordType === 'CNAME') {
    const target = validateHostname(value);
    if (!target.ok) return fail(`CNAME target: ${target.error}`, { field: 'content' });
  }
  if ((recordType === 'MX' || recordType === 'NS' || recordType === 'SRV') && !HOST_LABEL_RE.test(value.split('.')[0])) {
    return fail(`${recordType} content must be a hostname`, { field: 'content' });
  }

  const isProxied = proxied === true;
  if (isProxied && !PROXYABLE_TYPES.includes(recordType)) {
    return fail(`Cloudflare can only proxy ${PROXYABLE_TYPES.join('/')} records — ${recordType} must stay DNS-only`, { field: 'proxied' });
  }

  const ttlValue = Number(ttl);
  if (!Number.isInteger(ttlValue) || (ttlValue !== TTL_AUTO && (ttlValue < 60 || ttlValue > 86_400))) {
    return fail('TTL must be "auto" (1) or between 60 and 86400 seconds', { field: 'ttl' });
  }

  const payload = {
    type: recordType,
    name: hostCheck.hostname,
    content: value,
    ttl: isProxied ? TTL_AUTO : ttlValue,
    proxied: isProxied
  };
  if (recordType === 'MX' || recordType === 'SRV') {
    const prio = Number(priority);
    if (!Number.isInteger(prio) || prio < 0 || prio > 65_535) {
      return fail(`${recordType} records need a priority between 0 and 65535`, { field: 'priority' });
    }
    payload.priority = prio;
  }
  return ok({ payload });
}

/**
 * Decide whether a proxy toggle is allowed for one record, and explain why not.
 * A CNAME that points at a tunnel must stay proxied or the tunnel stops working.
 */
export function canToggleProxy(record) {
  if (!record || !record.id) return fail('Unknown DNS record');
  if (!PROXYABLE_TYPES.includes(record.type)) {
    return fail(`${record.type} records cannot be proxied by Cloudflare — DNS-only by design`);
  }
  if (String(record.content || '').endsWith('.cfargotunnel.com')) {
    return fail('This record routes a Cloudflare Tunnel — it must stay proxied, otherwise the tunnel cannot be reached');
  }
  if (record.locked === true) {
    return fail('Cloudflare reports this record as locked — unlock it in the dashboard first');
  }
  return ok({ current: record.proxied === true, next: !(record.proxied === true) });
}

/** Payload for PATCH /zones/:id/dns_records/:record — only what changed. */
export function buildProxyPatch(record, proxied) {
  const gate = canToggleProxy(record);
  if (!gate.ok) return fail(gate.error);
  if (proxied !== true && proxied !== false) return fail('proxied must be true or false');
  return ok({
    payload: { proxied },
    command: `PATCH ${CF_API_BASE}/zones/${record.zoneId || '<zone>'}/dns_records/${record.id}`,
    from: record.proxied === true,
    to: proxied
  });
}

/** Human summary used by the UI after a toggle. */
export function describeProxyState(proxied) {
  return proxied === true
    ? { label: 'Proxied', tone: 'accent', detail: 'Traffic goes through Cloudflare (CDN, TLS, caching, WAF).' }
    : { label: 'DNS only', tone: 'neutral', detail: 'Cloudflare only answers DNS; browsers connect straight to the origin.' };
}

/* ─────────────────────────────── account ─────────────────────────────── */

export function normalizeAccount(account) {
  if (!account || typeof account !== 'object' || !account.id) return null;
  return { id: String(account.id), name: account.name || 'Cloudflare account', type: account.type || null };
}

/** Turn a Cloudflare API error list into one readable sentence. */
export function describeApiErrors(errors, fallback = 'Cloudflare rejected the request') {
  const list = Array.isArray(errors) ? errors : [];
  const parts = list
    .map((error) => {
      if (!error) return null;
      if (typeof error === 'string') return error;
      const code = error.code ? `(${error.code}) ` : '';
      return `${code}${error.message || ''}`.trim();
    })
    .filter(Boolean);
  return parts.length ? parts.slice(0, 3).join(' · ') : fallback;
}

/** Map an HTTP status from the Cloudflare API to a message a user can act on. */
export function explainHttpStatus(status) {
  if (status === 401) return 'Cloudflare says the token is invalid or was revoked — create a new one and paste it again.';
  if (status === 403) return 'The token is valid but lacks a permission this page needs (Zone:Read, DNS:Edit, Cloudflare Tunnel:Edit).';
  if (status === 404) return 'Cloudflare could not find that zone or record — it may have been deleted, or the token cannot see it.';
  if (status === 429) return 'Cloudflare is rate-limiting this account — wait a minute and retry.';
  if (status >= 500) return `Cloudflare returned a server error (HTTP ${status}) — retry shortly.`;
  return `Cloudflare returned HTTP ${status}.`;
}

/* ─────────────────────────────── tunnels ─────────────────────────────── */

export const TUNNEL_NAME_RE = /^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$/;

/** Cloudflare tunnel ids are UUIDs (8-4-4-4-12 hex, either case). */
export const TUNNEL_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isTunnelId = (value) => TUNNEL_ID_RE.test(String(value ?? '').trim());

/** Hostnames that mean "this machine" and nothing else. */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/**
 * Validate a local origin for a tunnel. Only loopback targets are accepted:
 * a panel user must not be able to expose `http://some-other-host:5432`.
 */
export function validateLocalService(input) {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) return fail('Local service is required, e.g. http://127.0.0.1:8091');

  // Accept a bare port as a shortcut.
  const asPort = Number(raw);
  const candidate = Number.isInteger(asPort) && asPort > 0 ? `http://127.0.0.1:${asPort}` : raw;

  let url;
  try {
    url = new URL(candidate);
  } catch {
    return fail('Use a full URL such as http://127.0.0.1:8091 or just the port number');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    return fail('The tunnel target must be http:// or https://');
  }
  if (!LOOPBACK_HOSTS.has(url.hostname)) {
    return fail(`${url.hostname} is not on this server — a tunnel may only expose a local service (127.0.0.1, localhost or ::1)`);
  }
  if (url.username || url.password) return fail('Credentials in the URL are not supported — use the panel login instead');
  if (url.search || url.hash) return fail('Remove the query string or fragment from the tunnel target');
  if (url.pathname !== '/' && url.pathname !== '') {
    return fail('The tunnel target must be a host and port — remove the path');
  }
  // Require the port in the input itself: the WHATWG URL parser normalises the
  // scheme's default port away, so "http://127.0.0.1" and "http://127.0.0.1:80"
  // would look identical afterwards. A tunnel must always state its port.
  const authority = candidate.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/)[0];
  const portMatch = authority.match(/:(\d{1,5})$/);
  if (!portMatch) {
    return fail('Add the port that the local service listens on, e.g. http://127.0.0.1:8091');
  }
  const port = Number(portMatch[1]);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    return fail('Add the port that the local service listens on, e.g. http://127.0.0.1:8091');
  }
  return ok({
    service: `${url.protocol}//${url.hostname.includes(':') ? `[${url.hostname.replace(/^\[|\]$/g, '')}]` : url.hostname}:${port}`,
    port,
    host: url.hostname.replace(/^\[|\]$/g, ''),
    protocol: url.protocol.replace(':', '')
  });
}

/** Validate a whole tunnel-creation request before anything is created. */
export function validateTunnelRequest({ name, hostname, service } = {}) {
  const hostCheck = validateHostname(hostname);
  if (!hostCheck.ok) return fail(hostCheck.error, { field: 'hostname' });

  const serviceCheck = validateLocalService(service);
  if (!serviceCheck.ok) return fail(serviceCheck.error, { field: 'service' });

  const tunnelName = String(name || hostCheck.hostname.replace(/\./g, '-')).trim().toLowerCase();
  if (!TUNNEL_NAME_RE.test(tunnelName)) {
    return fail('Tunnel name must be 1–32 characters: lowercase letters, digits and dashes', { field: 'name' });
  }

  return ok({
    name: tunnelName,
    hostname: hostCheck.hostname,
    service: serviceCheck.service,
    port: serviceCheck.port
  });
}

/** The CNAME Cloudflare needs so a hostname reaches a tunnel. */
export function tunnelDnsRecord({ tunnelId, hostname }) {
  const hostCheck = validateHostname(hostname);
  if (!hostCheck.ok) return fail(hostCheck.error);
  if (!isTunnelId(tunnelId)) {
    return fail('Tunnel id looks wrong — Cloudflare returns a UUID for every tunnel');
  }
  return ok({
    payload: {
      type: 'CNAME',
      name: hostCheck.hostname,
      content: `${tunnelId}.cfargotunnel.com`,
      proxied: true,
      ttl: TTL_AUTO
    }
  });
}

/**
 * cloudflared credentials file, derived from the tunnel token Cloudflare returns.
 * The token is base64 JSON {a: account tag, t: tunnel id, s: tunnel secret}.
 */
export function credentialsFromToken(token) {
  const value = typeof token === 'string' ? token.trim() : '';
  if (!value) return fail('Cloudflare did not return a tunnel token');
  let decoded;
  try {
    decoded = JSON.parse(Buffer.from(value, 'base64').toString('utf8'));
  } catch {
    return fail('The tunnel token from Cloudflare could not be decoded');
  }
  const accountTag = decoded.a || decoded.accountTag;
  const tunnelId = decoded.t || decoded.tunnelId;
  const secret = decoded.s || decoded.secret;
  if (!accountTag || !tunnelId || !secret) {
    return fail('The tunnel token from Cloudflare is missing fields (a/t/s)');
  }
  if (!/^[0-9a-f]{32,64}$/i.test(String(accountTag))) {
    return fail('The tunnel token contains an unexpected account tag');
  }
  if (!/^[A-Za-z0-9+/=_-]{20,}$/.test(String(secret))) {
    return fail('The tunnel token contains an unexpected tunnel secret');
  }
  if (!isTunnelId(tunnelId)) {
    return fail('The tunnel token contains an unexpected tunnel id');
  }
  return ok({
    accountTag: String(accountTag),
    tunnelId: String(tunnelId),
    secret: String(secret),
    file: {
      AccountTag: String(accountTag),
      TunnelID: String(tunnelId),
      TunnelSecret: String(secret)
    }
  });
}

/**
 * Render `/etc/cloudflared/<name>.yml`.
 *
 * Every interpolated value has already been validated (hostname letters/digits/
 * dots/hyphens, service a loopback URL, ids from Cloudflare UUIDs), so there are
 * no quotes to escape and no YAML injection surface left.
 */
export function renderTunnelConfig({ tunnelId, credentialsFile, hostname, service, extraRoutes = [] } = {}) {
  if (!isTunnelId(tunnelId)) return fail('Invalid tunnel id');
  const hostCheck = validateHostname(hostname);
  if (!hostCheck.ok) return fail(hostCheck.error);
  const serviceCheck = validateLocalService(service);
  if (!serviceCheck.ok) return fail(serviceCheck.error);
  if (!credentialsFile || !credentialsFile.startsWith('/')) return fail('credentials-file must be an absolute path');

  const routes = [{ hostname: hostCheck.hostname, service: serviceCheck.service }];
  for (const route of Array.isArray(extraRoutes) ? extraRoutes : []) {
    const h = validateHostname(route?.hostname);
    const s = validateLocalService(route?.service);
    if (!h.ok || !s.ok) return fail(`Extra route is invalid: ${h.error || s.error}`);
    routes.push({ hostname: h.hostname, service: s.service });
  }

  const lines = [
    '# Managed by Horeki c-Panel — edits are overwritten when the tunnel is updated.',
    `tunnel: ${tunnelId}`,
    `credentials-file: ${credentialsFile}`,
    '',
    'ingress:'
  ];
  for (const route of routes) {
    lines.push(`  - hostname: ${route.hostname}`);
    lines.push(`    service: ${route.service}`);
  }
  lines.push('  - service: http_status:404');
  return ok({ yaml: `${lines.join('\n')}\n`, routes });
}

/** Trim a Cloudflare tunnel object for the UI. Never includes the secret/token. */
export function normalizeTunnel(tunnel) {
  if (!tunnel || typeof tunnel !== 'object' || !tunnel.id) return null;
  return {
    id: String(tunnel.id),
    name: tunnel.name || String(tunnel.id).slice(0, 8),
    status: tunnel.status || 'unknown',
    createdAt: tunnel.created_at || null,
    connections: Array.isArray(tunnel.connections)
      ? tunnel.connections.map((c) => ({
          id: c.id || null,
          coloName: c.colo_name || null,
          clientVersion: c.client_version || null,
          openedAt: c.opened_at || null,
          originIp: c.origin_ip || null
        }))
      : []
  };
}

/** Is a tunnel actually connected right now? Cloudflare uses `healthy|degraded|down`. */
export function tunnelHealth(tunnel) {
  const status = String(tunnel?.status || '').toLowerCase();
  const connections = Array.isArray(tunnel?.connections) ? tunnel.connections.length : 0;
  if (status === 'healthy') return { healthy: true, tone: 'ok', label: 'Connected' };
  if (status === 'degraded') return { healthy: false, tone: 'warn', label: 'Degraded — some edge connections are down' };
  if (status === 'down' || status === 'inactive') {
    return { healthy: false, tone: 'bad', label: 'Not connected — cloudflared is not running on this server' };
  }
  if (connections > 0) return { healthy: true, tone: 'ok', label: `Connected (${connections} edge connection${connections === 1 ? '' : 's'})` };
  return { healthy: false, tone: 'neutral', label: 'Unknown — Cloudflare has not reported this tunnel yet' };
}

/** Compare what Cloudflare knows with what is running locally. */
export function mergeLocalState({ tunnels = [], local = null } = {}) {
  const unitActive = local?.serviceActive === true;
  const binary = local?.binary === true;
  return {
    binary,
    binaryVersion: local?.version || null,
    serviceActive: unitActive,
    serviceUnit: local?.serviceUnit || null,
    hint: binary
      ? unitActive
        ? null
        : 'cloudflared is installed but its service is not running — start it from the tunnel row.'
      : 'cloudflared is not installed on this server — tunnels can still be created and routed, but no traffic flows until the binary is installed.',
    tunnels: (Array.isArray(tunnels) ? tunnels : []).map((tunnel) => ({
      ...tunnel,
      health: tunnelHealth(tunnel),
      local: { serviceActive: unitActive && binary, binary }
    }))
  };
}

/* ─────────────────────────────── cloudflared ─────────────────────────────── */

/** Version string from `cloudflared --version`, e.g. "cloudflared version 2024.8.3". */
export function parseCloudflaredVersion(text) {
  const match = String(text || '').match(/(\d{4}\.\d{1,2}\.\d)/);
  return match ? match[1] : null;
}

/** Debian package URL for this machine, used by the installer and the catalog. */
export function cloudflaredDebUrl(arch = process.arch) {
  const map = { x64: 'amd64', arm64: 'arm64', arm: 'arm', ia32: '386' };
  const debArch = map[arch] || 'amd64';
  return `https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${debArch}.deb`;
}

/**
 * How to install cloudflared, shown verbatim in the UI when the binary is
 * missing. Kept honest: these are the commands, the panel does not run them
 * behind your back unless you press Install.
 */
export function cloudflaredInstallHint(arch = process.arch) {
  return {
    url: cloudflaredDebUrl(arch),
    commands: [
      `curl -fsSL -o /tmp/cloudflared.deb ${cloudflaredDebUrl(arch)}`,
      'sudo dpkg -i /tmp/cloudflared.deb',
      'cloudflared --version'
    ],
    alt: 'sudo apt-get install cloudflared   # after adding Cloudflare’s apt repository'
  };
}

/** Argv for `cloudflared tunnel run` with an explicit config file. */
export function buildTunnelRunArgs(configPath, tunnelId) {
  if (!configPath || !configPath.startsWith('/')) return fail('configPath must be absolute');
  if (!isTunnelId(tunnelId)) return fail('Invalid tunnel id');
  return ok({ cmd: 'cloudflared', args: ['tunnel', '--config', configPath, 'run', String(tunnelId)] });
}

/** Where a tunnel's config lives, derived from its name (already validated). */
export function tunnelPaths(name, { etcDir = '/etc/cloudflared', tunnelId } = {}) {
  const safe = String(name || '').toLowerCase();
  if (!TUNNEL_NAME_RE.test(safe)) return fail('Invalid tunnel name');
  return ok({
    configDir: etcDir,
    configPath: `${etcDir}/${safe}.yml`,
    credentialsPath: `${etcDir}/${safe}.json`,
    unitName: `horeki-tunnel-${safe}`,
    unitPath: `/etc/systemd/system/horeki-tunnel-${safe}.service`,
    tunnelId: tunnelId || null
  });
}

/** systemd unit that keeps one tunnel running after a reboot. */
export function renderTunnelUnit({ name, configPath, binary = '/usr/bin/cloudflared', user = 'root' } = {}) {
  const safe = String(name || '').toLowerCase();
  if (!TUNNEL_NAME_RE.test(safe)) return fail('Invalid tunnel name');
  if (!configPath || !configPath.startsWith('/')) return fail('configPath must be absolute');
  const unit = [
    '[Unit]',
    `Description=Horeki Cloudflare Tunnel (${safe})`,
    'After=network-online.target',
    'Wants=network-online.target',
    '',
    '[Service]',
    `User=${user}`,
    `ExecStart=${binary} --no-autoupdate tunnel --config ${configPath} run`,
    'Restart=always',
    'RestartSec=5',
    'TimeoutStopSec=20',
    '',
    '[Install]',
    'WantedBy=multi-user.target',
    ''
  ].join('\n');
  return ok({ unit, unitName: `horeki-tunnel-${safe}` });
}

/**
 * Is this DNS record the automatic CNAME for a tunnel? Used before deleting a
 * tunnel so the panel can offer to clean the record up as well.
 */
export function isTunnelRecord(record, tunnelId) {
  if (!record || String(record.type).toUpperCase() !== 'CNAME') return false;
  const content = String(record.content || '').toLowerCase();
  if (!content.endsWith('.cfargotunnel.com')) return false;
  if (!tunnelId) return true;
  return content === `${String(tunnelId).toLowerCase()}.cfargotunnel.com`;
}

/** Sort zones/records predictably for the UI. */
export function sortZones(zones = []) {
  return [...(Array.isArray(zones) ? zones : [])].sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

export function sortDnsRecords(records = []) {
  const weight = (record) => (PROXYABLE_TYPES.includes(record.type) ? 0 : 1);
  return [...(Array.isArray(records) ? records : [])].sort((a, b) => {
    const byWeight = weight(a) - weight(b);
    if (byWeight !== 0) return byWeight;
    return String(a.name).localeCompare(String(b.name)) || String(a.type).localeCompare(String(b.type));
  });
}

/** Which of the panel's own hostnames live in this zone (used for quick picks). */
export function hostnamesInZone(hostnames = [], zoneName = '') {
  const zone = String(zoneName || '').toLowerCase();
  if (!zone) return [];
  return (Array.isArray(hostnames) ? hostnames : [])
    .filter((host) => typeof host === 'string')
    .map((host) => validateHostname(host))
    .filter((check) => check.ok)
    .map((check) => check.hostname)
    .filter((host) => host === zone || host.endsWith(`.${zone}`));
}
