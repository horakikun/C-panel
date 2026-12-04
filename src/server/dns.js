/**
 * DNS answers → a plain-language verdict.
 *
 * The Domains page used to fake this with a timer. The lookup itself needs a
 * resolver, so it stays in the API (getent); the *judgement* — does this
 * hostname point at this server, at Cloudflare, or somewhere else — lives here
 * where it can be unit-tested without a network.
 */

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/**
 * Cloudflare's published IPv4 edge ranges
 * (https://www.cloudflare.com/ips-v4). Kept as CIDR so a /13 is one line.
 */
export const CLOUDFLARE_IPV4_RANGES = [
  '173.245.48.0/20',
  '103.21.244.0/22',
  '103.22.200.0/22',
  '103.31.4.0/22',
  '141.101.64.0/18',
  '108.162.192.0/18',
  '190.93.240.0/20',
  '188.114.96.0/20',
  '197.234.240.0/22',
  '198.41.128.0/17',
  '162.158.0.0/15',
  '104.16.0.0/13',
  '104.24.0.0/14',
  '172.64.0.0/13',
  '131.0.72.0/22'
];

/** RFC 5737 documentation ranges — used by tests and examples, never real. */
export const DOCUMENTATION_IPV4_RANGES = ['192.0.2.0/24', '198.51.100.0/24', '203.0.113.0/24'];

/** Dotted-quad → unsigned 32-bit int, or null when it is not an IPv4 address. */
export function ipv4ToInt(address) {
  const value = String(address || '').trim();
  if (!IPV4_RE.test(value)) return null;
  const parts = value.split('.').map((part) => Number.parseInt(part, 10));
  if (parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

/** Is `address` inside `cidr`? Non-IPv4 input is simply never a match. */
export function inCidr(address, cidr) {
  const target = ipv4ToInt(address);
  if (target === null) return false;
  const [base, bitsRaw] = String(cidr || '').split('/');
  const baseInt = ipv4ToInt(base);
  const bits = Number.parseInt(bitsRaw, 10);
  if (baseInt === null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  if (bits === 0) return true;
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  return (target & mask) === (baseInt & mask);
}

export function normalizeAddresses(list) {
  const seen = new Set();
  const out = [];
  for (const value of Array.isArray(list) ? list : []) {
    const address = String(value || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (!address) continue;
    if (ipv4ToInt(address) === null && !address.includes(':')) continue;
    if (seen.has(address)) continue;
    seen.add(address);
    out.push(address);
  }
  return out;
}

export function isCloudflareAddress(address) {
  return CLOUDFLARE_IPV4_RANGES.some((cidr) => inCidr(address, cidr));
}

export function isDocumentationAddress(address) {
  return DOCUMENTATION_IPV4_RANGES.some((cidr) => inCidr(address, cidr));
}

/**
 * Classify a lookup.
 *
 * @param {{hostname?: string, addresses?: string[], expected?: string[], lookupOk?: boolean}} input
 * @returns {{status: 'points-here'|'cloudflare'|'elsewhere'|'not-found'|'unknown', message: string, matched: string[]}}
 */
export function classifyAddresses(input = {}) {
  const { hostname = '', addresses = [], expected = [], lookupOk = true } = input || {};
  const host = String(hostname || '').trim().toLowerCase() || 'this hostname';
  const found = normalizeAddresses(addresses);
  const mine = normalizeAddresses(expected);
  const matched = found.filter((address) => mine.includes(address));

  if (matched.length > 0) {
    return {
      status: 'points-here',
      matched,
      message: `${host} resolves to ${matched[0]}, which is this server.`
    };
  }
  if (found.length === 0) {
    return {
      status: lookupOk ? 'not-found' : 'unknown',
      matched: [],
      message: lookupOk
        ? `No DNS record answered for ${host}. Create the A record at your registrar, then check again — propagation can take a few minutes.`
        : `The lookup for ${host} failed, so this is not proof the record is missing. Check outbound DNS on the server, then try again.`
    };
  }
  // The published list is IPv4-only, so the verdict is decided by the A
  // records; a Cloudflare name also returns IPv6 edge addresses.
  const ipv4 = found.filter((address) => ipv4ToInt(address) !== null);
  if (ipv4.length > 0 && ipv4.every(isCloudflareAddress)) {
    return {
      status: 'cloudflare',
      matched: [],
      message: `${host} resolves to a Cloudflare edge address (${ipv4[0]}). Traffic reaches this server through the Cloudflare proxy or a tunnel, not a plain A record — see the Cloudflare page.`
    };
  }
  return {
    status: 'elsewhere',
    matched: [],
    message: `${host} resolves to ${found.slice(0, 3).join(', ')}, which is not this server (${mine.join(' / ') || 'no address known'}). Update the A record, or connect the domain through Cloudflare.`
  };
}
