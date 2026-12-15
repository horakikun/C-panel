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

  if (!res.ok || payload.success === false) {
    const msg = cfError?.message
      ? `${cfError.message}${cfError.code ? ` (code ${cfError.code})` : ''}`
      : `Cloudflare API error (HTTP ${res.status})`;
    return {
      ok: false,
      status: res.status >= 400 && res.status < 500 ? res.status : 502,
      code: cfError?.code ?? res.status,
      message: msg,
    };
  }

  return { ok: true, status: res.status, result: payload.result ?? null, payload };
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
