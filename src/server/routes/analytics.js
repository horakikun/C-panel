import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { cfFetch } from '../lib/cloudflare.js';
import { isAllowedDomainForUser, normalizeHost } from './cloudflareScoped.js';

const NGINX_LOG_DIR = '/var/log/nginx';

function parseNginxAccessLogs(maxLines = 4000) {
  const stats = {
    totalRequests: 0,
    bandwidthBytes: 0,
    cachedRequests: 0,
    uncachedRequests: 0,
    status: { s2xx: 0, s3xx: 0, s4xx: 0, s5xx: 0 },
    uniqueIps: new Set(),
    pages: new Map(),
    referrers: new Map(),
    devices: { Desktop: 0, Mobile: 0, Bot: 0 },
    browsers: new Map(),
    hourly: Array.from({ length: 24 }, (_, h) => ({ hour: `${String(h).padStart(2, '0')}:00`, requests: 0, threats: 0 })),
    threatsBlocked: 0,
    firewallEvents: [],
  };

  let files = [];
  try {
    files = fs.readdirSync(NGINX_LOG_DIR)
      .filter((f) => f.endsWith('.log') && /access/i.test(f))
      .map((f) => path.join(NGINX_LOG_DIR, f));
  } catch {
    return stats;
  }

  const lineRe = /^(\S+)\s+\S+\s+\S+\s+\[([^\]]+)\]\s+"(\S+)\s+([^"\s]+)[^"]*"\s+(\d{3})\s+(\d+)\s+"([^"]*)"\s+"([^"]*)"/;
  for (const fp of files.slice(0, 6)) {
    let raw = '';
    try {
      const sz = fs.statSync(fp).size;
      const fd = fs.openSync(fp, 'r');
      const len = Math.min(sz, 1024 * 1024);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, Math.max(0, sz - len));
      fs.closeSync(fd);
      raw = buf.toString('utf8');
    } catch { continue; }

    const lines = raw.split('\n').slice(-maxLines);
    for (const line of lines) {
      const m = lineRe.exec(line);
      if (!m) continue;
      const [, ip, timeStr, method, reqPath, statusStr, bytesStr, ref, ua] = m;
      const code = Number(statusStr);
      const bytes = Number(bytesStr) || 0;
      stats.totalRequests++;
      stats.bandwidthBytes += bytes;
      stats.uniqueIps.add(ip);

      if (code >= 200 && code < 300) stats.status.s2xx++;
      else if (code >= 300 && code < 400) stats.status.s3xx++;
      else if (code >= 400 && code < 500) stats.status.s4xx++;
      else if (code >= 500) stats.status.s5xx++;

      if (/\.(js|css|png|jpg|jpeg|svg|webp|woff2?|ico)(\?|$)/i.test(reqPath) || code === 304) {
        stats.cachedRequests++;
      } else {
        stats.uncachedRequests++;
      }

      const cleanPath = reqPath.split('?')[0].slice(0, 80);
      stats.pages.set(cleanPath, (stats.pages.get(cleanPath) || 0) + 1);

      if (ref && ref !== '-') {
        try {
          const host = new URL(ref).hostname;
          stats.referrers.set(host, (stats.referrers.get(host) || 0) + 1);
        } catch { /* ignore */ }
      } else {
        stats.referrers.set('Direct', (stats.referrers.get('Direct') || 0) + 1);
      }

      const uaL = ua.toLowerCase();
      if (/bot|crawl|spider|curl|wget|python|scanner|sqlmap|nikto/.test(uaL)) {
        stats.devices.Bot++;
      } else if (/mobile|android|iphone|ipad/.test(uaL)) {
        stats.devices.Mobile++;
      } else {
        stats.devices.Desktop++;
      }

      const browser = /edg/i.test(ua) ? 'Edge' : /chrome|crios/i.test(ua) ? 'Chrome' : /firefox/i.test(ua) ? 'Firefox' : /safari/i.test(ua) ? 'Safari' : /bot|curl|wget/i.test(ua) ? 'Bot / CLI' : 'Other';
      stats.browsers.set(browser, (stats.browsers.get(browser) || 0) + 1);

      const hm = /:(\d{2}):\d{2}:\d{2}/.exec(timeStr);
      const hourIdx = hm ? Number(hm[1]) % 24 : 0;
      stats.hourly[hourIdx].requests++;

      const suspicious = code === 403 || code === 429 || /\.(env|git|php~|bak)|wp-login|xmlrpc|union\+select|\.\.\//i.test(reqPath);
      if (suspicious) {
        stats.threatsBlocked++;
        stats.hourly[hourIdx].threats++;
        if (stats.firewallEvents.length < 40) {
          stats.firewallEvents.unshift({
            time: timeStr,
            ip,
            method,
            path: cleanPath,
            status: code,
            reason: code === 429 ? 'Rate limit' : code === 403 ? 'WAF / Denied' : 'Suspicious probe',
          });
        }
      }
    }
  }
  return stats;
}

export function registerAnalyticsRoutes(app, { requireAuth, loadState, saveState }) {
  // Public lightweight GA-style beacon for hosted sites
  app.post('/api/analytics/collect', (req, res) => {
    const state = loadState();
    if (!Array.isArray(state.analyticsEvents)) state.analyticsEvents = [];
    const b = req.body || {};
    const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
    const country = String(req.headers['cf-ipcountry'] || b.country || 'Unknown').toUpperCase().slice(0, 4);
    const ua = String(req.headers['user-agent'] || '');
    const device = /mobile|android|iphone|ipad/i.test(ua) ? 'Mobile' : 'Desktop';
    const browser = /edg/i.test(ua) ? 'Edge' : /chrome/i.test(ua) ? 'Chrome' : /firefox/i.test(ua) ? 'Firefox' : /safari/i.test(ua) ? 'Safari' : 'Other';

    state.analyticsEvents.push({
      ts: Date.now(),
      site: String(b.site || req.headers.host || 'panel').slice(0, 80),
      path: String(b.path || '/').slice(0, 120),
      referrer: String(b.referrer || 'Direct').slice(0, 80),
      visitorId: String(b.visitorId || ip).slice(0, 64),
      country,
      device,
      browser,
      durationMs: Math.min(3600000, Number(b.durationMs) || 0),
    });
    if (state.analyticsEvents.length > 5000) {
      state.analyticsEvents = state.analyticsEvents.slice(-5000);
    }
    saveState(state);
    res.status(204).end();
  });

  app.get('/api/analytics/summary', requireAuth, (_req, res) => {
    const state = loadState();
    const edge = state.edgeConfig || { underAttackMode: false, lastCachePurge: null };
    const nginx = parseNginxAccessLogs();
    const events = Array.isArray(state.analyticsEvents) ? state.analyticsEvents : [];
    const now = Date.now();

    const activeVisitors = new Set(events.filter((e) => now - e.ts <= 5 * 60 * 1000).map((e) => e.visitorId)).size;
    const beaconVisitors = new Set(events.map((e) => e.visitorId));
    const uniqueVisitors = Math.max(nginx.uniqueIps.size, beaconVisitors.size);
    const pageViews = nginx.totalRequests + events.length;

    // Compute bounce rate from beacon sessions with single hit
    const hitsPerVisitor = new Map();
    const countries = new Map();
    for (const ev of events) {
      hitsPerVisitor.set(ev.visitorId, (hitsPerVisitor.get(ev.visitorId) || 0) + 1);
      countries.set(ev.country || 'Unknown', (countries.get(ev.country || 'Unknown') || 0) + 1);
      nginx.pages.set(ev.path, (nginx.pages.get(ev.path) || 0) + 1);
      nginx.referrers.set(ev.referrer || 'Direct', (nginx.referrers.get(ev.referrer || 'Direct') || 0) + 1);
    }
    const bounced = Array.from(hitsPerVisitor.values()).filter((c) => c === 1).length;
    const bounceRate = hitsPerVisitor.size ? Number(((bounced / hitsPerVisitor.size) * 100).toFixed(1)) : 0;

    const topMap = (m, limit = 8) => Array.from(m.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([name, count]) => ({ name, count }));

    res.json({
      traffic: {
        activeVisitors,
        pageViews,
        uniqueVisitors,
        bounceRate,
        topPages: topMap(nginx.pages, 8),
        referrers: topMap(nginx.referrers, 8),
        devices: Object.entries(nginx.devices).map(([name, count]) => ({ name, count })),
        browsers: topMap(nginx.browsers, 6),
        countries: topMap(countries, 8),
        hourly: nginx.hourly,
      },
      edge: {
        bandwidthBytes: nginx.bandwidthBytes,
        cachedRequests: nginx.cachedRequests,
        uncachedRequests: nginx.uncachedRequests,
        cacheHitRatio: nginx.totalRequests ? Number(((nginx.cachedRequests / nginx.totalRequests) * 100).toFixed(1)) : 0,
        status: nginx.status,
        threatsBlocked: nginx.threatsBlocked,
        firewallEvents: nginx.firewallEvents,
        underAttackMode: Boolean(edge.underAttackMode),
        lastCachePurge: edge.lastCachePurge || null,
      },
    });
  });

  app.post('/api/analytics/under-attack', requireAuth, (req, res) => {
    const enabled = Boolean(req.body?.enabled);
    const state = loadState();
    state.edgeConfig = { ...(state.edgeConfig || {}), underAttackMode: enabled };
    saveState(state);

    const confPath = '/etc/nginx/conf.d/horeki-under-attack.conf';
    try {
      if (fs.existsSync('/etc/nginx/conf.d')) {
        if (enabled) {
          fs.writeFileSync(
            confPath,
            '# Horeki Under Attack Mode — strict per-IP rate limiting\nlimit_req_zone $binary_remote_addr zone=horeki_uam:10m rate=5r/s;\nlimit_conn_zone $binary_remote_addr zone=horeki_conn:10m;\n',
            'utf8'
          );
        } else if (fs.existsSync(confPath)) {
          fs.unlinkSync(confPath);
        }
        execFileSync('nginx', ['-t'], { stdio: 'ignore' });
        execFileSync('systemctl', ['reload', 'nginx'], { stdio: 'ignore' });
      }
    } catch { /* non-fatal outside root nginx */ }
    res.json({ ok: true, underAttackMode: enabled });
  });

  app.post('/api/analytics/purge-cache', requireAuth, (_req, res) => {
    const state = loadState();
    const nowIso = new Date().toISOString();
    state.edgeConfig = { ...(state.edgeConfig || {}), lastCachePurge: nowIso };
    saveState(state);
    try {
      if (fs.existsSync('/var/cache/nginx')) {
        for (const entry of fs.readdirSync('/var/cache/nginx')) {
          fs.rmSync(path.join('/var/cache/nginx', entry), { recursive: true, force: true });
        }
      }
      if (fs.existsSync('/etc/nginx')) {
        execFileSync('systemctl', ['reload', 'nginx'], { stdio: 'ignore' });
      }
    } catch { /* ignore */ }
    res.json({ ok: true, purgedAt: nowIso });
  });

  // ── Cloudflare Edge Traffic Monitoring (GraphQL Analytics API — Tenant Scoped) ──
  app.get('/api/analytics/cloudflare', requireAuth, async (req, res) => {
    const state = loadState();
    const cfToken = String(state.cloudflare?.token || '').trim();
    if (!cfToken) {
      return res.json({ ok: true, connected: false, reason: 'Cloudflare API token not configured', series: [], summary: null });
    }

    const reqDomain = normalizeHost(req.query.domain || '');
    const reqZoneId = String(req.query.zoneId || '').trim().replace(/[^a-zA-Z0-9]/g, '');

    if (req.user?.role === 'subuser') {
      const target = reqDomain || normalizeHost((req.user.scopedDomains || [])[0] || '');
      if (!target || !isAllowedDomainForUser(req.user, target)) {
        return res.status(403).json({ error: 'Forbidden: domain is outside your scopedDomains' });
      }
    }

    const zonesRes = await cfFetch('/zones?per_page=50', { token: cfToken });
    if (!zonesRes.ok) {
      return res.status(zonesRes.status || 502).json({ error: zonesRes.message });
    }
    const zones = Array.isArray(zonesRes.result) ? zonesRes.result : [];
    let zone = null;
    if (reqZoneId && req.user?.role !== 'subuser') {
      zone = zones.find((z) => z.id === reqZoneId) || null;
    } else if (reqDomain) {
      zone = zones
        .filter((z) => {
          const zn = normalizeHost(z.name);
          return reqDomain === zn || reqDomain.endsWith(`.${zn}`);
        })
        .sort((a, b) => b.name.length - a.name.length)[0] || null;
    } else if (req.user?.role === 'subuser') {
      const firstDom = normalizeHost((req.user.scopedDomains || [])[0] || '');
      zone = zones.find((z) => firstDom === normalizeHost(z.name) || firstDom.endsWith(`.${normalizeHost(z.name)}`)) || null;
    } else {
      zone = zones[0] || null;
    }

    if (!zone) {
      return res.status(404).json({ error: 'No matching Cloudflare zone found' });
    }

    const sinceDate = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
    const untilDate = new Date().toISOString().slice(0, 10);
    const gqlQuery = `query($zoneTag: String!, $since: Date!, $until: Date!) {
      viewer {
        zones(filter: { zoneTag: $zoneTag }) {
          httpRequests1dGroups(limit: 14, filter: { date_geq: $since, date_leq: $until }, orderBy: [date_ASC]) {
            dimensions { date }
            sum {
              requests
              cachedRequests
              bytes
              cachedBytes
              threats
              pageViews
              countryMap { clientCountryName requests threats }
              responseStatusMap { edgeResponseStatus requests }
            }
            uniq { uniques }
          }
        }
      }
    }`;

    const gqlRes = await cfFetch('/graphql', {
      token: cfToken,
      method: 'POST',
      body: { query: gqlQuery, variables: { zoneTag: zone.id, since: sinceDate, until: untilDate } },
    });

    if (!gqlRes.ok) {
      // Surface the real reason (this used to be swallowed as empty series):
      // GraphQL answers 200+errors when the token lacks Analytics:Read, and
      // cfFetch now converts that into !ok — tell the admin exactly what to fix.
      const needsAnalytics = /auth|permission|forbidden|10000|9109|unauthorized/i.test(gqlRes.message || '');
      return res.status(gqlRes.status || 502).json({
        error: needsAnalytics
          ? `${gqlRes.message} — this token is missing Analytics:Read permission. Re-create the Cloudflare API token with Zone:Read + DNS:Edit + Account:Cloudflare Tunnel:Edit + Analytics:Read, then reconnect it under Cloudflare → Connect account.`
          : gqlRes.message,
        code: gqlRes.code,
      });
    }

    const groups = gqlRes.payload?.data?.viewer?.zones?.[0]?.httpRequests1dGroups || [];
    let requests = 0;
    let cachedRequests = 0;
    let bytes = 0;
    let cachedBytes = 0;
    let threats = 0;
    let pageViews = 0;
    let uniques = 0;
    const countriesMap = new Map();
    const statusBuckets = { s2xx: 0, s3xx: 0, s4xx: 0, s5xx: 0 };

    const series = groups.map((g) => {
      const sum = g.sum || {};
      const reqCount = Number(sum.requests) || 0;
      const cached = Number(sum.cachedRequests) || 0;
      const thr = Number(sum.threats) || 0;
      requests += reqCount;
      cachedRequests += cached;
      bytes += Number(sum.bytes) || 0;
      cachedBytes += Number(sum.cachedBytes) || 0;
      threats += thr;
      pageViews += Number(sum.pageViews) || 0;
      uniques += Number(g.uniq?.uniques) || 0;

      for (const c of sum.countryMap || []) {
        const cn = c.clientCountryName || 'Unknown';
        countriesMap.set(cn, (countriesMap.get(cn) || 0) + (Number(c.requests) || 0));
      }
      for (const st of sum.responseStatusMap || []) {
        const code = Number(st.edgeResponseStatus) || 0;
        const cnt = Number(st.requests) || 0;
        if (code >= 200 && code < 300) statusBuckets.s2xx += cnt;
        else if (code >= 300 && code < 400) statusBuckets.s3xx += cnt;
        else if (code >= 400 && code < 500) statusBuckets.s4xx += cnt;
        else if (code >= 500) statusBuckets.s5xx += cnt;
      }

      return {
        date: g.dimensions?.date || '',
        requests: reqCount,
        cachedRequests: cached,
        bytes: Number(sum.bytes) || 0,
        threats: thr,
      };
    });

    const countries = Array.from(countriesMap.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([name, count]) => ({ name, count }));

    res.json({
      ok: true,
      connected: true,
      zone: { id: zone.id, name: zone.name },
      summary: {
        requests,
        cachedRequests,
        cacheHitRatio: requests ? Number(((cachedRequests / requests) * 100).toFixed(1)) : 0,
        bytes,
        cachedBytes,
        threats,
        pageViews,
        uniques,
        status: statusBuckets,
      },
      countries,
      series,
    });
  });
}
