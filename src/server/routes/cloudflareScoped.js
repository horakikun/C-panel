import { cfFetch, discoverCloudflareIds } from '../lib/cloudflare.js';

const FQDN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const ALLOWED_DNS_TYPES = new Set(['A', 'AAAA', 'CNAME', 'TXT', 'MX']);
const CF_ID_RE = /^[a-fA-F0-9]{16,64}$/;

export function normalizeHost(raw) {
  return String(raw || '').trim().toLowerCase().replace(/\.+$/, '');
}

export function isAllowedDomainForUser(user, targetDomain) {
  const host = normalizeHost(targetDomain);
  if (!FQDN_RE.test(host)) return false;
  if (user?.role !== 'subuser') return true;

  const scoped = Array.isArray(user.scopedDomains)
    ? user.scopedDomains.map(normalizeHost).filter(Boolean)
    : [];
  if (scoped.length === 0) return false;
  return scoped.some((sd) => host === sd || host.endsWith(`.${sd}`));
}

function buildRecordFqdn(nameInput, domain) {
  const cleanDomain = normalizeHost(domain);
  const rawName = normalizeHost(nameInput);
  if (!rawName || rawName === '@') return cleanDomain;
  if (rawName === cleanDomain || rawName.endsWith(`.${cleanDomain}`)) return rawName;
  return `${rawName}.${cleanDomain}`;
}

function validateLocalService(rawService, user, port) {
  const s = String(rawService || '').trim();
  let targetUrl = s;
  if (/^\d{1,5}$/.test(s)) {
    targetUrl = `http://127.0.0.1:${s}`;
  }
  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return { ok: false, error: 'Service must be a valid loopback URL (e.g. http://127.0.0.1:3000) or port number' };
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return { ok: false, error: 'Only http:// and https:// local loopback services are allowed' };
  }
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname)) {
    return { ok: false, error: 'Tunnel service hostname must be 127.0.0.1 or localhost' };
  }
  const portNum = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    return { ok: false, error: 'Service port must be between 1 and 65535' };
  }
  // Never let a subuser expose the Horeki root control panel API port or SSH
  if (user?.role === 'subuser' && (portNum === Number(port) || portNum === 22 || portNum === 8091)) {
    return { ok: false, error: 'Access denied: cannot map tunnel to internal panel or SSH port' };
  }
  return { ok: true, service: `${parsed.protocol}//127.0.0.1:${portNum}` };
}

async function resolveZoneForDomain(token, targetDomain) {
  const host = normalizeHost(targetDomain);
  const res = await cfFetch('/zones?per_page=50', { token });
  if (!res.ok) return res;
  const zones = Array.isArray(res.result) ? res.result : [];
  // Longest suffix match (e.g. sub.example.com -> example.com)
  const matches = zones
    .filter((z) => {
      const zn = normalizeHost(z.name);
      return host === zn || host.endsWith(`.${zn}`);
    })
    .sort((a, b) => b.name.length - a.name.length);
  if (matches.length === 0) {
    return { ok: false, status: 404, message: `No Cloudflare zone found for ${host}` };
  }
  return { ok: true, zone: matches[0] };
}

export function registerScopedCloudflareRoutes(app, { requireAuth, loadState, saveState, panelPort }) {
  // ── Helper to fetch admin-configured CF token + optional Account/Tunnel IDs ──
  function getCfCreds(state) {
    const cf = state.cloudflare || {};
    return {
      token: String(cf.token || '').trim(),
      accountId: String(cf.accountId || '').trim(),
      tunnelId: String(cf.tunnelId || '').trim(),
    };
  }

  // When the admin never filled the Shared Tunnel Configuration (Account ID /
  // Tunnel ID blank), scoped routes used to fail hard. Try auto-discovery
  // from the stored token first and persist whatever was found, so tenant
  // tunnel mapping works as soon as the token has Account/Tunnel read access.
  async function ensureCfCreds(state) {
    const creds = getCfCreds(state);
    if (creds.token && (!creds.accountId || !creds.tunnelId)) {
      const discovered = await discoverCloudflareIds(creds.token, creds);
      if (discovered.accountId !== creds.accountId || discovered.tunnelId !== creds.tunnelId) {
        state.cloudflare = {
          ...(state.cloudflare || {}),
          accountId: discovered.accountId,
          tunnelId: discovered.tunnelId,
        };
        saveState(state);
      }
      return {
        token: creds.token,
        accountId: discovered.accountId,
        tunnelId: discovered.tunnelId,
        discoveryErrors: discovered.errors,
      };
    }
    return { ...creds, discoveryErrors: [] };
  }

  function tunnelNotConfiguredError(discoveryErrors) {
    const detail = Array.isArray(discoveryErrors) && discoveryErrors.length
      ? ` Auto-detect: ${discoveryErrors.join(' · ')}`
      : ' Enter them under Cloudflare → Shared Tunnel Configuration.';
    return `Cloudflare Account ID and Tunnel ID are not configured.${detail} The token also needs Account/Tunnel read permission for auto-detection.`;
  }

  // ── 1. GET /api/cf/dns?domain=<domain> ──
  app.get('/api/cf/dns', requireAuth, async (req, res) => {
    const domain = normalizeHost(req.query.domain);
    if (!FQDN_RE.test(domain)) {
      return res.status(400).json({ error: 'Valid domain query parameter required (?domain=example.com)' });
    }
    if (!isAllowedDomainForUser(req.user, domain)) {
      return res.status(403).json({ error: 'Forbidden: domain is outside your scopedDomains' });
    }

    const state = loadState();
    const { token } = getCfCreds(state);
    if (!token) {
      return res.status(400).json({ error: 'Cloudflare is not configured by the server administrator yet' });
    }

    const zRes = await resolveZoneForDomain(token, domain);
    if (!zRes.ok) {
      return res.status(zRes.status || 400).json({ error: zRes.message });
    }

    const recRes = await cfFetch(`/zones/${encodeURIComponent(zRes.zone.id)}/dns_records?per_page=100`, { token });
    if (!recRes.ok) {
      return res.status(recRes.status || 400).json({ error: recRes.message });
    }

    const allRecords = Array.isArray(recRes.result) ? recRes.result : [];
    const scopedRecords =
      req.user?.role === 'subuser'
        ? allRecords.filter((r) => isAllowedDomainForUser(req.user, r.name))
        : domain === normalizeHost(zRes.zone.name)
          ? allRecords
          : allRecords.filter((r) => {
              const rn = normalizeHost(r.name);
              return rn === domain || rn.endsWith(`.${domain}`);
            });

    res.json({
      ok: true,
      domain,
      zone: { id: zRes.zone.id, name: zRes.zone.name },
      records: scopedRecords,
    });
  });

  // ── 2. POST /api/cf/dns ──
  app.post('/api/cf/dns', requireAuth, async (req, res) => {
    const b = req.body || {};
    const domain = normalizeHost(b.domain);
    const type = String(b.type || '').trim().toUpperCase();
    const content = String(b.content || '').trim();
    const ttl = Number(b.ttl) || 1;
    const proxied = Boolean(b.proxied);

    if (!FQDN_RE.test(domain)) {
      return res.status(400).json({ error: 'Valid domain required' });
    }
    if (!ALLOWED_DNS_TYPES.has(type)) {
      return res.status(400).json({ error: `Invalid record type. Allowed: ${Array.from(ALLOWED_DNS_TYPES).join(', ')}` });
    }
    if (!content) {
      return res.status(400).json({ error: 'Record content is required' });
    }

    const fqdn = buildRecordFqdn(b.name, domain);
    if (!FQDN_RE.test(fqdn)) {
      return res.status(400).json({ error: 'Invalid record host/name' });
    }
    if (!isAllowedDomainForUser(req.user, domain) || !isAllowedDomainForUser(req.user, fqdn)) {
      return res.status(403).json({ error: 'Forbidden: domain or record name is outside your scopedDomains' });
    }

    const state = loadState();
    const { token } = getCfCreds(state);
    if (!token) {
      return res.status(400).json({ error: 'Cloudflare is not configured by the server administrator yet' });
    }

    const zRes = await resolveZoneForDomain(token, domain);
    if (!zRes.ok) {
      return res.status(zRes.status || 400).json({ error: zRes.message });
    }

    const payload = {
      type,
      name: fqdn,
      content,
      ttl: ttl === 1 || (ttl >= 60 && ttl <= 86400) ? ttl : 1,
      proxied: ['A', 'AAAA', 'CNAME'].includes(type) ? proxied : false,
    };
    if (type === 'MX') {
      payload.priority = Math.max(0, Math.min(65535, Number(b.priority) || 10));
    }

    const createRes = await cfFetch(`/zones/${encodeURIComponent(zRes.zone.id)}/dns_records`, {
      token,
      method: 'POST',
      body: payload,
    });
    if (!createRes.ok) {
      return res.status(createRes.status || 400).json({ error: createRes.message });
    }

    res.status(201).json({ ok: true, record: createRes.result });
  });

  // ── 3. PATCH /api/cf/dns/:recordId ──
  app.patch('/api/cf/dns/:recordId', requireAuth, async (req, res) => {
    const recordId = String(req.params.recordId || '').trim();
    const b = req.body || {};
    const domain = normalizeHost(b.domain);

    if (!CF_ID_RE.test(recordId)) {
      return res.status(400).json({ error: 'Invalid Cloudflare recordId' });
    }
    if (!FQDN_RE.test(domain)) {
      return res.status(400).json({ error: 'Valid domain required' });
    }
    if (!isAllowedDomainForUser(req.user, domain)) {
      return res.status(403).json({ error: 'Forbidden: domain is outside your scopedDomains' });
    }

    const state = loadState();
    const { token } = getCfCreds(state);
    if (!token) {
      return res.status(400).json({ error: 'Cloudflare is not configured by the server administrator yet' });
    }

    const zRes = await resolveZoneForDomain(token, domain);
    if (!zRes.ok) {
      return res.status(zRes.status || 400).json({ error: zRes.message });
    }

    // Anti-IDOR: fetch existing record and confirm it belongs to user's scopedDomains
    const existingRes = await cfFetch(`/zones/${encodeURIComponent(zRes.zone.id)}/dns_records/${encodeURIComponent(recordId)}`, { token });
    if (!existingRes.ok || !existingRes.result) {
      return res.status(existingRes.status || 404).json({ error: existingRes.message || 'DNS record not found' });
    }
    const existing = existingRes.result;
    if (!isAllowedDomainForUser(req.user, existing.name)) {
      return res.status(403).json({ error: 'Forbidden: record belongs to a domain outside your scope' });
    }

    const nextType = b.type !== undefined ? String(b.type).trim().toUpperCase() : existing.type;
    if (!ALLOWED_DNS_TYPES.has(nextType)) {
      return res.status(400).json({ error: 'Invalid record type' });
    }
    const nextFqdn = b.name !== undefined ? buildRecordFqdn(b.name, domain) : existing.name;
    if (!FQDN_RE.test(nextFqdn) || !isAllowedDomainForUser(req.user, nextFqdn)) {
      return res.status(403).json({ error: 'Forbidden: updated record name is outside your scope' });
    }

    const patchBody = {
      type: nextType,
      name: nextFqdn,
      content: b.content !== undefined ? String(b.content).trim() : existing.content,
      ttl: b.ttl !== undefined ? Number(b.ttl) || 1 : existing.ttl,
      proxied: ['A', 'AAAA', 'CNAME'].includes(nextType)
        ? (b.proxied !== undefined ? Boolean(b.proxied) : Boolean(existing.proxied))
        : false,
    };
    if (nextType === 'MX') {
      patchBody.priority = b.priority !== undefined ? Number(b.priority) || 10 : (existing.priority ?? 10);
    }

    const patchRes = await cfFetch(`/zones/${encodeURIComponent(zRes.zone.id)}/dns_records/${encodeURIComponent(recordId)}`, {
      token,
      method: 'PATCH',
      body: patchBody,
    });
    if (!patchRes.ok) {
      return res.status(patchRes.status || 400).json({ error: patchRes.message });
    }

    res.json({ ok: true, record: patchRes.result });
  });

  // ── 4. DELETE /api/cf/dns/:recordId ──
  app.delete('/api/cf/dns/:recordId', requireAuth, async (req, res) => {
    const recordId = String(req.params.recordId || '').trim();
    const domain = normalizeHost(req.query.domain || req.body?.domain);

    if (!CF_ID_RE.test(recordId)) {
      return res.status(400).json({ error: 'Invalid Cloudflare recordId' });
    }
    if (!FQDN_RE.test(domain)) {
      return res.status(400).json({ error: 'Valid domain required (?domain=...)' });
    }
    if (!isAllowedDomainForUser(req.user, domain)) {
      return res.status(403).json({ error: 'Forbidden: domain is outside your scopedDomains' });
    }

    const state = loadState();
    const { token } = getCfCreds(state);
    if (!token) {
      return res.status(400).json({ error: 'Cloudflare is not configured by the server administrator yet' });
    }

    const zRes = await resolveZoneForDomain(token, domain);
    if (!zRes.ok) {
      return res.status(zRes.status || 400).json({ error: zRes.message });
    }

    // Anti-IDOR check
    const existingRes = await cfFetch(`/zones/${encodeURIComponent(zRes.zone.id)}/dns_records/${encodeURIComponent(recordId)}`, { token });
    if (!existingRes.ok || !existingRes.result) {
      return res.status(existingRes.status || 404).json({ error: existingRes.message || 'DNS record not found' });
    }
    if (!isAllowedDomainForUser(req.user, existingRes.result.name)) {
      return res.status(403).json({ error: 'Forbidden: record belongs to a domain outside your scope' });
    }

    const delRes = await cfFetch(`/zones/${encodeURIComponent(zRes.zone.id)}/dns_records/${encodeURIComponent(recordId)}`, {
      token,
      method: 'DELETE',
    });
    if (!delRes.ok) {
      return res.status(delRes.status || 400).json({ error: delRes.message });
    }

    res.json({ ok: true });
  });

  // ── 5. GET /api/cf/tunnel/routes ──
  app.get('/api/cf/tunnel/routes', requireAuth, async (req, res) => {
    const state = loadState();
    const { token, accountId, tunnelId, discoveryErrors } = await ensureCfCreds(state);
    if (!token) {
      return res.json({ ok: true, configured: false, routes: [], reason: 'Cloudflare token not configured' });
    }
    if (!accountId || !tunnelId) {
      return res.json({
        ok: true,
        configured: false,
        routes: [],
        accountId,
        tunnelId,
        discoveryErrors,
        reason: tunnelNotConfiguredError(discoveryErrors),
      });
    }

    const cfgRes = await cfFetch(
      `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(tunnelId)}/configurations`,
      { token }
    );
    if (!cfgRes.ok) {
      return res.status(cfgRes.status || 502).json({ error: cfgRes.message });
    }

    const ingress = Array.isArray(cfgRes.result?.config?.ingress) ? cfgRes.result.config.ingress : [];
    const routes = ingress
      .filter((r) => Boolean(r?.hostname))
      .filter((r) => isAllowedDomainForUser(req.user, r.hostname))
      .map((r) => ({
        hostname: normalizeHost(r.hostname),
        service: String(r.service || ''),
        path: r.path || undefined,
      }));

    res.json({ ok: true, configured: true, tunnelId, routes });
  });

  // ── 6. POST /api/cf/tunnel/routes (Safely merge tenant ingress rules) ──
  app.post('/api/cf/tunnel/routes', requireAuth, async (req, res) => {
    const b = req.body || {};
    const hostname = normalizeHost(b.hostname);
    if (!FQDN_RE.test(hostname)) {
      return res.status(400).json({ error: 'Valid public hostname required (e.g. app.example.com)' });
    }
    if (!isAllowedDomainForUser(req.user, hostname)) {
      return res.status(403).json({ error: 'Forbidden: hostname is outside your scopedDomains' });
    }

    const svcCheck = validateLocalService(b.service, req.user, panelPort);
    if (!svcCheck.ok) {
      return res.status(400).json({ error: svcCheck.error });
    }

    const state = loadState();
    const { token, accountId, tunnelId, discoveryErrors } = await ensureCfCreds(state);
    if (!token) {
      return res.status(400).json({ error: 'Cloudflare API token is not connected by the server administrator yet' });
    }
    if (!accountId || !tunnelId) {
      return res.status(400).json({ error: tunnelNotConfiguredError(discoveryErrors) });
    }

    const cfgRes = await cfFetch(
      `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(tunnelId)}/configurations`,
      { token }
    );
    if (!cfgRes.ok) {
      return res.status(cfgRes.status || 502).json({ error: cfgRes.message });
    }

    const existingConfig = cfgRes.result?.config || {};
    const existingIngress = Array.isArray(existingConfig.ingress) ? existingConfig.ingress : [];

    // Separate existing rules: keep ALL other hostnames intact, preserve catch-all at the end
    const catchAll = existingIngress.find((r) => !r?.hostname) || { service: 'http_status:404' };
    const others = existingIngress.filter((r) => r?.hostname && normalizeHost(r.hostname) !== hostname);

    const newRule = { hostname, service: svcCheck.service };
    const mergedIngress = [newRule, ...others, catchAll];

    const putRes = await cfFetch(
      `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(tunnelId)}/configurations`,
      {
        token,
        method: 'PUT',
        body: { config: { ...existingConfig, ingress: mergedIngress } },
      }
    );
    if (!putRes.ok) {
      return res.status(putRes.status || 502).json({ error: putRes.message });
    }

    // Best-effort CNAME upsert (<hostname> -> <tunnelId>.cfargotunnel.com) when matching zone exists.
    // The result is checked now: previously a failed upsert (e.g. token without
    // DNS:Edit) still reported "Created CNAME", hiding the real problem.
    let dnsNote = '';
    let dnsOk = true;
    let dnsError = '';
    if (b.createDns !== false) {
      const zRes = await resolveZoneForDomain(token, hostname);
      if (zRes.ok) {
        const targetCname = `${tunnelId}.cfargotunnel.com`;
        const listRes = await cfFetch(
          `/zones/${encodeURIComponent(zRes.zone.id)}/dns_records?name=${encodeURIComponent(hostname)}`,
          { token }
        );
        const existingRec = listRes.ok && Array.isArray(listRes.result) ? listRes.result[0] : null;
        const upsertRes = existingRec?.id
          ? await cfFetch(`/zones/${encodeURIComponent(zRes.zone.id)}/dns_records/${encodeURIComponent(existingRec.id)}`, {
              token,
              method: 'PATCH',
              body: { type: 'CNAME', name: hostname, content: targetCname, proxied: true, ttl: 1 },
            })
          : await cfFetch(`/zones/${encodeURIComponent(zRes.zone.id)}/dns_records`, {
              token,
              method: 'POST',
              body: { type: 'CNAME', name: hostname, content: targetCname, proxied: true, ttl: 1 },
            });
        if (upsertRes.ok) {
          dnsNote = `${existingRec?.id ? 'Updated' : 'Created'} CNAME → ${targetCname}`;
        } else {
          dnsOk = false;
          dnsError = `CNAME ${existingRec?.id ? 'update' : 'create'} failed: ${upsertRes.message} — token needs DNS:Edit permission for this zone`;
          dnsNote = dnsError;
        }
      } else {
        dnsNote = `No matching Cloudflare zone for ${hostname} — create the CNAME → ${tunnelId}.cfargotunnel.com manually`;
      }
    }

    saveState(state);
    res.status(201).json({ ok: true, route: newRule, dnsNote, dnsOk, dnsError: dnsError || undefined });
  });

  // ── 7. DELETE /api/cf/tunnel/routes?hostname=<host> ──
  app.delete('/api/cf/tunnel/routes', requireAuth, async (req, res) => {
    const hostname = normalizeHost(req.query.hostname || req.body?.hostname);
    if (!FQDN_RE.test(hostname)) {
      return res.status(400).json({ error: 'Valid hostname required' });
    }
    if (!isAllowedDomainForUser(req.user, hostname)) {
      return res.status(403).json({ error: 'Forbidden: hostname is outside your scopedDomains' });
    }

    const state = loadState();
    const { token, accountId, tunnelId, discoveryErrors } = await ensureCfCreds(state);
    if (!token) {
      return res.status(400).json({ error: 'Cloudflare API token is not connected by the server administrator yet' });
    }
    if (!accountId || !tunnelId) {
      return res.status(400).json({ error: tunnelNotConfiguredError(discoveryErrors) });
    }

    const cfgRes = await cfFetch(
      `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(tunnelId)}/configurations`,
      { token }
    );
    if (!cfgRes.ok) {
      return res.status(cfgRes.status || 502).json({ error: cfgRes.message });
    }

    const existingConfig = cfgRes.result?.config || {};
    const existingIngress = Array.isArray(existingConfig.ingress) ? existingConfig.ingress : [];
    const catchAll = existingIngress.find((r) => !r?.hostname) || { service: 'http_status:404' };
    const remaining = existingIngress.filter((r) => r?.hostname && normalizeHost(r.hostname) !== hostname);

    if (remaining.length === existingIngress.filter((r) => r?.hostname).length) {
      return res.status(404).json({ error: `Tunnel route for ${hostname} not found` });
    }

    const putRes = await cfFetch(
      `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(tunnelId)}/configurations`,
      {
        token,
        method: 'PUT',
        body: { config: { ...existingConfig, ingress: [...remaining, catchAll] } },
      }
    );
    if (!putRes.ok) {
      return res.status(putRes.status || 502).json({ error: putRes.message });
    }

    res.json({ ok: true });
  });
}
