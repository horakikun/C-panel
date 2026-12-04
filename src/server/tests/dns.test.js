/**
 * DNS verdicts: the Domains page's "Check DNS" is a real lookup now, so the
 * part that turns addresses into a sentence has to be right without a network.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLOUDFLARE_IPV4_RANGES,
  DOCUMENTATION_IPV4_RANGES,
  classifyAddresses,
  inCidr,
  ipv4ToInt,
  isCloudflareAddress,
  isDocumentationAddress,
  normalizeAddresses
} from '../dns.js';

/* ─────────────────────────────── address maths ─────────────────────────────── */

test('ipv4ToInt handles the edges and rejects non-addresses', () => {
  assert.equal(ipv4ToInt('0.0.0.0'), 0);
  assert.equal(ipv4ToInt('255.255.255.255'), 0xffffffff);
  assert.equal(ipv4ToInt('203.0.113.10'), ((203 << 24) >>> 0) + (0 << 16) + (113 << 8) + 10);
  for (const bad of ['', '256.1.1.1', '1.2.3', 'a.b.c.d', '::1', '1.2.3.4.5', null, undefined]) {
    assert.equal(ipv4ToInt(bad), null, `${bad} must not parse`);
  }
});

test('inCidr respects the mask, not just the prefix string', () => {
  assert.equal(inCidr('104.16.5.5', '104.16.0.0/13'), true);
  assert.equal(inCidr('104.23.5.5', '104.16.0.0/13'), true); // 104.16/13 runs to 104.23
  assert.equal(inCidr('104.24.0.1', '104.16.0.0/13'), false);
  assert.equal(inCidr('203.0.113.10', '203.0.113.0/24'), true);
  assert.equal(inCidr('203.0.114.10', '203.0.113.0/24'), false);
  assert.equal(inCidr('203.0.113.10', '0.0.0.0/0'), true);
  for (const bad of ['', 'nonsense', '1.2.3.4/33', '1.2.3.4/-1', null]) {
    assert.equal(inCidr('203.0.113.10', bad), false, `${bad} must not match`);
  }
  assert.equal(inCidr('not-an-ip', '104.16.0.0/13'), false);
});

test('the Cloudflare list only holds well-formed CIDRs', () => {
  assert.ok(CLOUDFLARE_IPV4_RANGES.length >= 10);
  for (const cidr of CLOUDFLARE_IPV4_RANGES) {
    const [base, bits] = cidr.split('/');
    assert.ok(ipv4ToInt(base) !== null, `${cidr} has a bad base`);
    assert.ok(Number(bits) >= 8 && Number(bits) <= 32, `${cidr} has a bad mask`);
  }
  assert.equal(isCloudflareAddress('104.16.132.229'), true);
  assert.equal(isCloudflareAddress('172.67.1.1'), true);
  assert.equal(isCloudflareAddress('203.0.113.10'), false);
  assert.equal(isCloudflareAddress('2001:db8::1'), false);
  assert.equal(isCloudflareAddress(''), false);
});

/* ─────────────────────────────── normalization ─────────────────────────────── */

test('normalizeAddresses de-duplicates, trims and drops junk', () => {
  const got = normalizeAddresses([' 203.0.113.10 ', '203.0.113.10', '2001:DB8::1', 'nope', '', null, '10.0.0.5']);
  assert.deepEqual(got, ['203.0.113.10', '2001:db8::1', '10.0.0.5']);
  assert.deepEqual(normalizeAddresses(undefined), []);
  assert.deepEqual(normalizeAddresses('203.0.113.10'), []);
  assert.deepEqual(normalizeAddresses(['[2001:db8::1]']), ['2001:db8::1']);
});

test('documentation ranges are recognised and are never also Cloudflare', () => {
  for (const cidr of DOCUMENTATION_IPV4_RANGES) {
    assert.equal(isDocumentationAddress(cidr.replace(/\.0\/24$/, '.7')), true, cidr);
  }
  assert.equal(isDocumentationAddress('104.16.1.1'), false);
  assert.equal(isCloudflareAddress('203.0.113.10'), false);
});

/* ──────────────────────────────── verdicts ────────────────────────────────── */

test('an address that matches this server points here', () => {
  const verdict = classifyAddresses({
    hostname: 'Shop.Example.com',
    addresses: ['203.0.113.10'],
    expected: ['203.0.113.10', '10.0.0.5']
  });
  assert.equal(verdict.status, 'points-here');
  assert.deepEqual(verdict.matched, ['203.0.113.10']);
  assert.match(verdict.message, /shop\.example\.com resolves to 203\.0\.113\.10/);
});

test('only Cloudflare edge addresses means the proxy/tunnel is in front', () => {
  const verdict = classifyAddresses({
    hostname: 'panel.example.com',
    addresses: ['104.16.1.1', '172.67.2.2'],
    expected: ['203.0.113.10']
  });
  assert.equal(verdict.status, 'cloudflare');
  assert.match(verdict.message, /Cloudflare edge address/);
  assert.match(verdict.message, /tunnel/i);
});

test('a mix of Cloudflare and foreign addresses is reported as elsewhere', () => {
  const verdict = classifyAddresses({
    hostname: 'panel.example.com',
    addresses: ['104.16.1.1', '198.51.100.9'],
    expected: ['203.0.113.10']
  });
  assert.equal(verdict.status, 'elsewhere');
  assert.match(verdict.message, /198\.51\.100\.9/);
  assert.match(verdict.message, /203\.0\.113\.10/, 'the message tells the user what it expected to see');
});

test('no answer is "not-found" when the resolver worked, "unknown" when it did not', () => {
  const missing = classifyAddresses({ hostname: 'nope.example.com', addresses: [], expected: ['203.0.113.10'], lookupOk: true });
  assert.equal(missing.status, 'not-found');
  assert.match(missing.message, /No DNS record answered/);

  const failed = classifyAddresses({ hostname: 'nope.example.com', addresses: [], expected: [], lookupOk: false });
  assert.equal(failed.status, 'unknown');
  assert.match(failed.message, /not proof the record is missing/);
});

test('a server with no known address still gives a usable answer', () => {
  const verdict = classifyAddresses({ hostname: 'example.com', addresses: ['198.51.100.9'], expected: [] });
  assert.equal(verdict.status, 'elsewhere');
  assert.match(verdict.message, /no address known/);
});

test('classification never throws on junk input', () => {
  for (const input of [undefined, null, {}, { addresses: 'nope' }, { hostname: 42, addresses: [null, {}] }]) {
    const verdict = classifyAddresses(input);
    assert.ok(['points-here', 'cloudflare', 'elsewhere', 'not-found', 'unknown'].includes(verdict.status));
    assert.equal(typeof verdict.message, 'string');
  }
});
