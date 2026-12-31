// Cloudflare token hygiene + API client (Pure ESM).
const CF_BASE = 'https://api.cloudflare.com/client/v4';
const TOKEN_ALLOWED = /^[\x21-\x7E]+$/;

export function sanitizeToken(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/^Bearer\s+/i, '')
    .replace(/[\r\n"']/g, '');
}

export function validateToken(token) {
  if (!token) {
    return { ok: false, code: 'TOKEN_MISSING', message: 'Cloudflare API token is required.' };
  }
  if (!TOKEN_ALLOWED.test(token)) {
    return {
      ok: false,
      code: 'TOKEN_FORMAT',
      message: 'Invalid token format — check for extra spaces or hidden characters',
    };
  }
  return { ok: true };
}

export function readToken(req) {
  const candidates = [req.body?.apiToken, req.body?.token, req.get?.('authorization')];
  for (const c of candidates) {
    const t = sanitizeToken(c);
    if (t) return t;
  }
  return '';
}

export function requireToken(req, res) {
  const token = readToken(req);
  const check = validateToken(token);
  if (!check.ok) {
    res.status(400).json({ ok: false, code: check.code, error: check.message, message: check.message });
    return null;
  }
  return token;
}

export async function cfFetch(apiPath, { token, method = 'GET', body } = {}) {
  const clean = sanitizeToken(token);
  const check = validateToken(clean);
  if (!check.ok) {
    return { ok: false, status: 400, code: check.code, message: check.message };
  }

  const init = {
    method,
    headers: {
      Authorization: `Bearer ${clean}`,
      'Content-Type': 'application/json',
    },
  };
  if (body !== undefined) {
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }

  let res;
  try {
    res = await fetch(`${CF_BASE}${apiPath}`, init);
  } catch (err) {
    return {
      ok: false,
      status: 502,
      code: 'UPSTREAM_UNREACHABLE',
      message: `Could not reach Cloudflare API: ${err.message}`,
    };
  }

  const text = await res.text();
  let payload = {};
  try { payload = text ? JSON.parse(text) : {}; } catch { payload = {}; }

  const cfError = Array.isArray(payload.errors) && payload.errors.length ? payload.errors[0] : null;

  // GraphQL (Analytics) answers HTTP 200 with an `errors` array and null data
  // when the token lacks a permission (e.g. Analytics:Read) — treating that as
  // success made traffic monitoring silently show all-zero data. REST errors
  // also always carry a non-empty `errors` array, so check it unconditionally.
  if (!res.ok || payload.success === false || cfError) {
    const rawMsg = cfError?.message || `Cloudflare API error (HTTP ${res.status})`;
    const msg = cfError?.code && !rawMsg.includes(String(cfError.code))
      ? `${rawMsg} (code ${cfError.code})`
      : rawMsg;
    return {
      ok: false,
      status: res.status >= 400 && res.status < 500 ? res.status : 502,
      code: cfError?.code ?? res.status,
      message: msg,
    };
  }

  return { ok: true, status: res.status, result: payload.result ?? null, payload };
}

// Auto-discover Cloudflare Account ID + Tunnel ID from the stored token.
// Keeps any IDs the admin already saved (never overwrites with blanks) and
// REPORTS per-step errors instead of silently returning empty strings — the
// old `.catch(() => ({ result: [] }))` behaviour left the Shared Tunnel
// Configuration fields blank with no explanation when the token lacked
// Account/Tunnel read permission.
export async function discoverCloudflareIds(token, existing = {}) {
  let accountId = String(existing.accountId || '').trim();
  let tunnelId = String(existing.tunnelId || '').trim();
  const tunnels = [];
  const errors = [];

  if (!accountId) {
    const accRes = await cfFetch('/accounts?per_page=10', { token });
    if (accRes.ok) {
      accountId = accRes.result?.[0]?.id || '';
      if (!accountId) errors.push('No Cloudflare account is accessible with this token');
    } else {
      errors.push(`Account ID auto-detect failed (${accRes.message}) — token needs Account:Read permission, or enter the Account ID manually`);
    }
  }

  if (accountId) {
    const tunRes = await cfFetch(
      `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel?is_deleted=false&per_page=20`,
      { token }
    );
    if (tunRes.ok) {
      for (const t of tunRes.result || []) {
        tunnels.push({ id: t.id, name: t.name, status: t.status || 'active' });
      }
      if (!tunnelId && tunnels.length > 0) tunnelId = tunnels[0].id;
      if (!tunnelId) errors.push('No Cloudflare Tunnel found on this account — create one from the Tunnel modal or the Cloudflare dashboard, then paste its ID here');
    } else {
      errors.push(`Tunnel list failed (${tunRes.message}) — token needs Cloudflare Tunnel:Read/Edit permission, or enter the Tunnel ID manually`);
    }
  }

  return { accountId, tunnelId, tunnels, errors };
}

export function sendCfResult(res, result) {
  if (!result.ok) {
    return res.status(result.status).json({
      ok: false,
      code: result.code,
      error: result.message,
      message: result.message,
    });
  }
  return res.json({ ok: true, result: result.result });
}
