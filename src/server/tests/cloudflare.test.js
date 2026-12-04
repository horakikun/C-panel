/**
 * Cloudflare module: token handling, zone matching, DNS/proxy rules and the
 * tunnel pieces (origin validation, credentials, YAML, systemd unit).
 *
 * All pure — no network, no filesystem, no shell — so these run anywhere.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  CF_API_BASE,
  PROXYABLE_TYPES,
  buildDnsRecord,
  buildProxyPatch,
  buildTunnelRunArgs,
  canToggleProxy,
  cloudflaredDebUrl,
  cloudflaredInstallHint,
  credentialsFromToken,
  describeApiErrors,
  describeProxyState,
  explainHttpStatus,
  hostnamesInZone,
  isTunnelRecord,
  maskToken,
  mergeLocalState,
  normalizeAccount,
  normalizeDnsRecord,
  normalizeTunnel,
  normalizeZone,
  parseCloudflaredVersion,
  pickZone,
  renderTunnelConfig,
  renderTunnelUnit,
  sortDnsRecords,
  sortZones,
  tunnelDnsRecord,
  tunnelHealth,
  tunnelPaths,
  validateApiToken,
  validateHostname,
  validateLocalService,
  validateTunnelRequest,
  zoneCandidates
} from '../cloudflare.js';

const TOKEN = 'A'.repeat(20) + 'abcdefghijklmnopqrstuvwxyz0123456789';
const ZONE_ID = 'a'.repeat(32);
const RECORD_ID = 'b'.repeat(32);
const TUNNEL_ID = crypto.randomUUID();

/* ───────────────────────────── API token ───────────────────────────── */

test('a plausible Cloudflare token is accepted', () => {
  const check = validateApiToken(TOKEN);
  assert.equal(check.ok, true);
  assert.equal(check.token, TOKEN);
  // surrounding whitespace from a copy/paste is trimmed, the token is returned
  assert.equal(validateApiToken(`  ${TOKEN}\n`).token, TOKEN);
});

test('token validation rejects empty, short, long and malformed values', () => {
  for (const bad of ['', '   ', null, undefined, 42, {}, 'short', 'a'.repeat(201)]) {
    assert.equal(validateApiToken(bad).ok, false, String(bad));
  }
  assert.equal(validateApiToken('has space inside token value').ok, false);
  assert.equal(validateApiToken('token\nwith\nnewlines-and-more-chars').ok, false);
  // characters a real token never carries — quote / html entity / shell
  for (const bad of [`${'A'.repeat(20)}"`, `${'A'.repeat(20)}&amp;`, `${'A'.repeat(20)}$()`]) {
    assert.equal(validateApiToken(bad).ok, false, bad);
  }
});

test('maskToken never reveals enough of the token to reuse it', () => {
  const masked = maskToken(TOKEN);
  assert.equal(masked, `${TOKEN.slice(0, 4)}…${TOKEN.slice(-4)}`);
  assert.ok(!masked.includes(TOKEN.slice(4, -4)));
  assert.equal(maskToken(''), '');
  assert.equal(maskToken('short'), '…');
});

/* ───────────────────────────── hostnames ───────────────────────────── */

test('validateHostname accepts real names and normalises case/trailing dot', () => {
  assert.equal(validateHostname('Panel.Example.COM').hostname, 'panel.example.com');
  assert.equal(validateHostname('example.com.').hostname, 'example.com');
  assert.equal(validateHostname('a-b.c-d.example.co.uk').ok, true);
});

test('validateHostname rejects injection, wildcards, IPs and bad labels', () => {
  const bad = [
    'example.com; rm -rf /',
    '$(id).example.com',
    '`id`.example.com',
    'exa mple.com',
    'https://example.com',
    'example.com/path',
    'example.com:8443',
    '*.example.com',
    '..example.com',
    'example..com',
    '-example.com',
    'example-.com',
    'localhost',
    '203.0.113.10',
    'example.c',
    ''
  ];
  for (const value of bad) {
    assert.equal(validateHostname(value).ok, false, value);
  }
});

test('zoneCandidates understands public suffixes', () => {
  assert.deepEqual(zoneCandidates('panel.example.com'), ['panel.example.com', 'example.com']);
  assert.deepEqual(zoneCandidates('a.b.example.co.uk'), ['a.b.example.co.uk', 'b.example.co.uk', 'example.co.uk']);
  assert.deepEqual(zoneCandidates('not a host'), []);
});

test('pickZone matches label boundaries only, never partial labels', () => {
  const zones = [
    { id: '1', name: 'example.com' },
    { id: '2', name: 'notexample.com' },
    { id: '3', name: 'sub.example.com' }
  ];
  const picked = pickZone('panel.example.com', zones);
  assert.equal(picked.ok, true);
  assert.equal(picked.zone.id, '1');

  // "notexample.com" must not be matched by endsWith on "example.com"
  assert.equal(pickZone('notexample.com', [{ id: '9', name: 'example.com' }]).ok, false);
  // the longest (most specific) zone wins
  assert.equal(pickZone('a.sub.example.com', zones).zone.id, '3');
  // a domain the token cannot see is a clear error, not a silent empty result
  const missing = pickZone('elsewhere.net', zones);
  assert.equal(missing.ok, false);
  assert.match(missing.error, /No Cloudflare zone/);
  // invalid hostname propagates the validation error
  assert.equal(pickZone('example.com; id', zones).ok, false);
});

/* ───────────────────────────── zones / records ───────────────────────────── */

test('normalizeZone trims the payload and drops junk', () => {
  const zone = normalizeZone({
    id: ZONE_ID,
    name: 'Example.COM',
    status: 'active',
    paused: false,
    plan: { name: 'Free Website' },
    name_servers: ['a.ns.cloudflare.com']
  });
  assert.equal(zone.name, 'example.com');
  assert.equal(zone.plan, 'Free Website');
  assert.deepEqual(zone.nameServers, ['a.ns.cloudflare.com']);
  assert.equal(normalizeZone(null), null);
  assert.equal(normalizeZone({ name: 'example.com' }), null);
});

test('normalizeDnsRecord marks the proxyable types only', () => {
  const a = normalizeDnsRecord({ id: RECORD_ID, type: 'A', name: 'example.com', content: '203.0.113.10', proxied: true, ttl: 1 });
  assert.equal(a.proxiable, true);
  assert.equal(a.proxied, true);

  const txt = normalizeDnsRecord({ id: RECORD_ID, type: 'TXT', name: 'example.com', content: 'v=spf1 -all', ttl: 120 });
  assert.equal(txt.proxiable, false);
  assert.equal(txt.proxied, false);

  assert.equal(normalizeDnsRecord({ type: 'A' }), null);
  assert.equal(normalizeDnsRecord(undefined), null);
});

/* ───────────────────────────── proxy toggling ───────────────────────────── */

test('proxy is allowed for A/AAAA/CNAME and refused for everything else', () => {
  for (const type of PROXYABLE_TYPES) {
    const gate = canToggleProxy({ id: RECORD_ID, type, content: '203.0.113.10', proxied: false });
    assert.equal(gate.ok, true, type);
    assert.equal(gate.next, true);
  }
  const txt = canToggleProxy({ id: RECORD_ID, type: 'TXT', content: 'v=spf1' });
  assert.equal(txt.ok, false);
  assert.match(txt.error, /cannot be proxied/);
});

test('a tunnel CNAME cannot be un-proxied', () => {
  const tunnelRecord = { id: RECORD_ID, type: 'CNAME', content: `${TUNNEL_ID}.cfargotunnel.com`, proxied: true };
  const gate = canToggleProxy(tunnelRecord);
  assert.equal(gate.ok, false);
  assert.match(gate.error, /Tunnel/);
  assert.equal(buildProxyPatch(tunnelRecord, false).ok, false);
});

test('locked records are refused with an explanation', () => {
  const locked = canToggleProxy({ id: RECORD_ID, type: 'A', content: '203.0.113.10', locked: true });
  assert.equal(locked.ok, false);
  assert.match(locked.error, /locked/);
});

test('buildProxyPatch only sends `proxied` and reports the direction', () => {
  const record = { id: RECORD_ID, zoneId: ZONE_ID, type: 'A', content: '203.0.113.10', proxied: false };
  const patch = buildProxyPatch(record, true);
  assert.equal(patch.ok, true);
  assert.deepEqual(patch.payload, { proxied: true });
  assert.equal(patch.from, false);
  assert.equal(patch.to, true);
  assert.ok(patch.command.includes(ZONE_ID));
  // non-boolean input is rejected
  assert.equal(buildProxyPatch(record, 'yes').ok, false);
  // and the gate still applies
  assert.equal(buildProxyPatch({ id: RECORD_ID, type: 'MX', content: 'mail.example.com' }, true).ok, false);
});

test('describeProxyState explains what actually changes', () => {
  assert.equal(describeProxyState(true).label, 'Proxied');
  assert.equal(describeProxyState(false).label, 'DNS only');
  assert.match(describeProxyState(false).detail, /origin/);
});

/* ───────────────────────────── DNS creation ───────────────────────────── */

test('buildDnsRecord validates type, content, proxy and TTL', () => {
  const a = buildDnsRecord({ name: 'www.example.com', type: 'A', content: '203.0.113.10', proxied: true });
  assert.equal(a.ok, true);
  assert.equal(a.payload.type, 'A');
  assert.equal(a.payload.proxied, true);
  assert.equal(a.payload.ttl, 1); // proxied records must use auto TTL

  const cname = buildDnsRecord({ name: 'blog.example.com', type: 'CNAME', content: 'example.com', ttl: 300 });
  assert.equal(cname.ok, true);
  assert.equal(cname.payload.ttl, 300);

  const mx = buildDnsRecord({ name: 'example.com', type: 'MX', content: 'mail.example.com', priority: 10 });
  assert.equal(mx.ok, true);
  assert.equal(mx.payload.priority, 10);
  assert.equal(buildDnsRecord({ name: 'example.com', type: 'MX', content: 'mail.example.com' }).ok, false);

  assert.equal(buildDnsRecord({ name: 'bad host', type: 'A', content: '203.0.113.10' }).ok, false);
  assert.equal(buildDnsRecord({ name: 'example.com', type: 'A', content: 'not-an-ip' }).ok, false);
  assert.equal(buildDnsRecord({ name: 'example.com', type: 'AAAA', content: 'zzzz::1' }).ok, false);
  assert.equal(buildDnsRecord({ name: 'example.com', type: 'CNAME', content: 'nope' }).ok, false);
  assert.equal(buildDnsRecord({ name: 'example.com', type: 'TXT', content: 'v=spf1', proxied: true }).ok, false);
  assert.equal(buildDnsRecord({ name: 'example.com', type: 'A', content: '203.0.113.10', ttl: 5 }).ok, false);
  assert.equal(buildDnsRecord({ name: 'example.com', type: 'AXFR', content: 'x' }).ok, false);
});

/* ───────────────────────────── local services ───────────────────────────── */

test('a bare port becomes a loopback http URL', () => {
  const check = validateLocalService('8091');
  assert.equal(check.ok, true);
  assert.equal(check.service, 'http://127.0.0.1:8091');
  assert.equal(check.port, 8091);
});

test('only loopback targets are allowed — no lateral proxying', () => {
  for (const ok of ['http://127.0.0.1:8091', 'http://localhost:3000', 'https://127.0.0.1:443', 'http://[::1]:8091']) {
    assert.equal(validateLocalService(ok).ok, true, ok);
  }
  const outside = validateLocalService('http://10.0.0.5:80');
  assert.equal(outside.ok, false);
  assert.match(outside.error, /not on this server/);

  for (const bad of [
    'http://example.com:80',
    'http://169.254.169.254/latest/meta-data',
    'ftp://127.0.0.1:21',
    'http://127.0.0.1:8091/admin',
    'http://127.0.0.1:8091?a=b',
    'http://user:pass@127.0.0.1:8091',
    'http://127.0.0.1',
    'not a url',
    ''
  ]) {
    assert.equal(validateLocalService(bad).ok, false, bad);
  }
});

test('validateTunnelRequest checks hostname, service and tunnel name together', () => {
  const good = validateTunnelRequest({ hostname: 'panel.example.com', service: 'http://127.0.0.1:8091' });
  assert.equal(good.ok, true);
  assert.equal(good.name, 'panel-example-com');

  const named = validateTunnelRequest({ name: 'panel', hostname: 'panel.example.com', service: '8091' });
  assert.equal(named.name, 'panel');

  assert.equal(validateTunnelRequest({ name: 'Bad Name!', hostname: 'panel.example.com', service: '8091' }).field, 'name');
  assert.equal(validateTunnelRequest({ hostname: 'nope', service: '8091' }).field, 'hostname');
  assert.equal(validateTunnelRequest({ hostname: 'panel.example.com', service: 'http://8.8.8.8:80' }).field, 'service');
});

/* ───────────────────────────── tunnels ───────────────────────────── */

test('tunnelDnsRecord builds the proxied cfargotunnel CNAME', () => {
  const record = tunnelDnsRecord({ tunnelId: TUNNEL_ID, hostname: 'Panel.Example.com' });
  assert.equal(record.ok, true);
  assert.equal(record.payload.type, 'CNAME');
  assert.equal(record.payload.name, 'panel.example.com');
  assert.equal(record.payload.content, `${TUNNEL_ID}.cfargotunnel.com`);
  assert.equal(record.payload.proxied, true);
  assert.equal(tunnelDnsRecord({ tunnelId: '../../../etc', hostname: 'panel.example.com' }).ok, false);
  assert.equal(tunnelDnsRecord({ tunnelId: TUNNEL_ID, hostname: 'bad host' }).ok, false);
});

test('isTunnelRecord only matches the right tunnel', () => {
  const record = { type: 'CNAME', content: `${TUNNEL_ID}.cfargotunnel.com` };
  assert.equal(isTunnelRecord(record), true);
  assert.equal(isTunnelRecord(record, TUNNEL_ID), true);
  assert.equal(isTunnelRecord(record, crypto.randomUUID()), false);
  assert.equal(isTunnelRecord({ type: 'A', content: '203.0.113.10' }), false);
  assert.equal(isTunnelRecord(null), false);
});

test('credentialsFromToken decodes Cloudflare tunnel tokens and rejects junk', () => {
  const accountTag = 'c'.repeat(32);
  const secret = crypto.randomBytes(32).toString('base64');
  const token = Buffer.from(JSON.stringify({ a: accountTag, t: TUNNEL_ID, s: secret })).toString('base64');
  const decoded = credentialsFromToken(token);
  assert.equal(decoded.ok, true);
  assert.equal(decoded.file.AccountTag, accountTag);
  assert.equal(decoded.file.TunnelID, TUNNEL_ID);
  assert.equal(decoded.file.TunnelSecret, secret);

  assert.equal(credentialsFromToken('not base64 json').ok, false);
  assert.equal(credentialsFromToken('').ok, false);
  const missing = Buffer.from(JSON.stringify({ a: accountTag })).toString('base64');
  assert.equal(credentialsFromToken(missing).ok, false);
});

test('renderTunnelConfig writes valid ingress with a 404 catch-all', () => {
  const config = renderTunnelConfig({
    tunnelId: TUNNEL_ID,
    credentialsFile: '/etc/cloudflared/panel.json',
    hostname: 'panel.example.com',
    service: 'http://127.0.0.1:8091'
  });
  assert.equal(config.ok, true);
  assert.match(config.yaml, new RegExp(`tunnel: ${TUNNEL_ID}`));
  assert.match(config.yaml, /credentials-file: \/etc\/cloudflared\/panel\.json/);
  assert.match(config.yaml, /- hostname: panel\.example\.com\n {4}service: http:\/\/127\.0\.0\.1:8091/);
  assert.match(config.yaml, /- service: http_status:404/);

  const withExtra = renderTunnelConfig({
    tunnelId: TUNNEL_ID,
    credentialsFile: '/etc/cloudflared/panel.json',
    hostname: 'panel.example.com',
    service: '8091',
    extraRoutes: [{ hostname: 'api.example.com', service: 'http://127.0.0.1:3000' }]
  });
  assert.equal(withExtra.ok, true);
  assert.equal(withExtra.routes.length, 2);
  assert.match(withExtra.yaml, /api\.example\.com/);

  // invalid inputs cannot produce a config
  assert.equal(renderTunnelConfig({ tunnelId: 'x', credentialsFile: '/a', hostname: 'a.example.com', service: '80' }).ok, false);
  assert.equal(renderTunnelConfig({ tunnelId: TUNNEL_ID, credentialsFile: 'rel.json', hostname: 'a.example.com', service: '80' }).ok, false);
  assert.equal(
    renderTunnelConfig({ tunnelId: TUNNEL_ID, credentialsFile: '/a.json', hostname: 'a.example.com', service: '80', extraRoutes: [{ hostname: 'x y', service: '80' }] }).ok,
    false
  );
});

test('renderTunnelUnit produces a restarting systemd unit', () => {
  const unit = renderTunnelUnit({ name: 'panel', configPath: '/etc/cloudflared/panel.yml' });
  assert.equal(unit.ok, true);
  assert.equal(unit.unitName, 'horeki-tunnel-panel');
  assert.match(unit.unit, /ExecStart=\/usr\/bin\/cloudflared --no-autoupdate tunnel --config \/etc\/cloudflared\/panel\.yml run/);
  assert.match(unit.unit, /Restart=always/);
  assert.match(unit.unit, /WantedBy=multi-user\.target/);
  assert.equal(renderTunnelUnit({ name: 'Bad Name', configPath: '/x.yml' }).ok, false);
  assert.equal(renderTunnelUnit({ name: 'panel', configPath: 'x.yml' }).ok, false);
});

test('tunnelPaths is derived from a validated name', () => {
  const paths = tunnelPaths('panel');
  assert.equal(paths.ok, true);
  assert.equal(paths.configPath, '/etc/cloudflared/panel.yml');
  assert.equal(paths.credentialsPath, '/etc/cloudflared/panel.json');
  assert.equal(paths.unitPath, '/etc/systemd/system/horeki-tunnel-panel.service');
  assert.equal(tunnelPaths('../evil').ok, false);
});

test('buildTunnelRunArgs uses an argv array, never a string', () => {
  const args = buildTunnelRunArgs('/etc/cloudflared/panel.yml', TUNNEL_ID);
  assert.equal(args.ok, true);
  assert.deepEqual(args.args, ['tunnel', '--config', '/etc/cloudflared/panel.yml', 'run', TUNNEL_ID]);
  assert.equal(buildTunnelRunArgs('relative.yml', TUNNEL_ID).ok, false);
});

test('normalizeTunnel never leaks the tunnel secret', () => {
  const tunnel = normalizeTunnel({
    id: TUNNEL_ID,
    name: 'panel',
    status: 'healthy',
    tunnel_secret: 'super-secret',
    connections: [{ id: 'x', colo_name: 'FRA', client_version: '2024.8.3' }]
  });
  assert.equal(tunnel.name, 'panel');
  assert.equal(tunnel.connections.length, 1);
  assert.equal(tunnel.connections[0].coloName, 'FRA');
  assert.ok(!JSON.stringify(tunnel).includes('super-secret'));
  assert.equal(normalizeTunnel(null), null);
});

test('tunnelHealth maps Cloudflare status to something readable', () => {
  assert.equal(tunnelHealth({ status: 'healthy' }).tone, 'ok');
  assert.equal(tunnelHealth({ status: 'degraded' }).tone, 'warn');
  const down = tunnelHealth({ status: 'down' });
  assert.equal(down.tone, 'bad');
  assert.match(down.label, /cloudflared is not running/);
  assert.equal(tunnelHealth({}).healthy, false);
});

test('mergeLocalState is honest about a missing binary', () => {
  const missing = mergeLocalState({ tunnels: [], local: { binary: false } });
  assert.equal(missing.binary, false);
  assert.match(missing.hint, /not installed/);
  const installed = mergeLocalState({ tunnels: [{ id: TUNNEL_ID, status: 'healthy' }], local: { binary: true, serviceActive: true, version: '2024.8.3' } });
  assert.equal(installed.hint, null);
  assert.equal(installed.tunnels[0].local.serviceActive, true);
});

/* ───────────────────────────── cloudflared helpers ───────────────────────────── */

test('parseCloudflaredVersion reads the year-based version', () => {
  assert.equal(parseCloudflaredVersion('cloudflared version 2024.8.3 (built 2024-08-12)'), '2024.8.3');
  assert.equal(parseCloudflaredVersion('cloudflared version 2025.11.1'), '2025.11.1');
  assert.equal(parseCloudflaredVersion('nothing here'), null);
  assert.equal(parseCloudflaredVersion(undefined), null);
});

test('cloudflaredDebUrl maps CPU architectures to the official deb names', () => {
  assert.match(cloudflaredDebUrl('x64'), /cloudflared-linux-amd64\.deb$/);
  assert.match(cloudflaredDebUrl('arm64'), /cloudflared-linux-arm64\.deb$/);
  assert.match(cloudflaredDebUrl('arm'), /cloudflared-linux-arm\.deb$/);
  assert.match(cloudflaredDebUrl('mips'), /cloudflared-linux-amd64\.deb$/); // default
  const hint = cloudflaredInstallHint('arm64');
  assert.equal(hint.commands.length, 3);
  assert.match(hint.commands[0], /^curl .*cloudflared-linux-arm64\.deb$/);
  assert.match(hint.commands[1], /^sudo dpkg -i /);
  assert.match(hint.commands[2], /cloudflared --version/);
});

/* ───────────────────────────── errors / helpers ───────────────────────────── */

test('describeApiErrors turns Cloudflare error objects into one sentence', () => {
  assert.equal(describeApiErrors([{ code: 10000, message: 'Authentication error' }]), '(10000) Authentication error');
  assert.match(describeApiErrors([{ message: 'a' }, { message: 'b' }, { message: 'c' }, { message: 'd' }]), /^\(?a|^a/);
  assert.equal(describeApiErrors([], 'fallback'), 'fallback');
  assert.equal(describeApiErrors(null), 'Cloudflare rejected the request');
});

test('explainHttpStatus gives actionable advice per status', () => {
  assert.match(explainHttpStatus(401), /invalid or was revoked/);
  assert.match(explainHttpStatus(403), /lacks a permission/);
  assert.match(explainHttpStatus(429), /rate-limit/);
  assert.match(explainHttpStatus(500), /server error/);
  assert.match(explainHttpStatus(418), /HTTP 418/);
});

test('normalizeAccount keeps only usable accounts', () => {
  assert.deepEqual(normalizeAccount({ id: 'acc', name: 'Team' }), { id: 'acc', name: 'Team', type: null });
  assert.equal(normalizeAccount({ name: 'no id' }), null);
});

test('sorting is stable and readable', () => {
  const zones = sortZones([{ name: 'b.com' }, { name: 'a.com' }]);
  assert.deepEqual(zones.map((z) => z.name), ['a.com', 'b.com']);

  const records = sortDnsRecords([
    { name: 'b.example.com', type: 'TXT' },
    { name: 'a.example.com', type: 'A' },
    { name: 'a.example.com', type: 'CNAME' }
  ]);
  assert.deepEqual(records.map((r) => `${r.type}:${r.name}`), ['A:a.example.com', 'CNAME:a.example.com', 'TXT:b.example.com']);
});

test('hostnamesInZone only returns panel hostnames inside the zone', () => {
  const hosts = ['panel.example.com', 'api.example.com', 'notexample.com', 'other.net', 'bad host'];
  assert.deepEqual(hostnamesInZone(hosts, 'example.com'), ['panel.example.com', 'api.example.com']);
  assert.deepEqual(hostnamesInZone(hosts, ''), []);
});

test('the API base is the documented Cloudflare endpoint', () => {
  assert.equal(CF_API_BASE, 'https://api.cloudflare.com/client/v4');
});
