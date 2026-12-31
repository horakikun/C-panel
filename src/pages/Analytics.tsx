import { useEffect, useState } from "react";
import { Activity, BarChart3, Globe, RefreshCw, ShieldAlert, Trash2, Users, Zap } from "lucide-react";
import { usePanel } from "../store";
import { apiFetch } from "../utils/api";
import { fmtBytes } from "../lib/monitoring";
import { Badge, Button, Card, CardHeader, CopyButton, PageHeader, Progress, Stat, Td, Th, Toggle } from "../components/ui";
import { BarChart } from "../components/charts";
import { CloudflareTrafficCard } from "../components/CloudflareTrafficCard";

interface AnalyticsSummary {
  traffic: {
    activeVisitors: number;
    pageViews: number;
    uniqueVisitors: number;
    bounceRate: number;
    topPages: { name: string; count: number }[];
    referrers: { name: string; count: number }[];
    devices: { name: string; count: number }[];
    browsers: { name: string; count: number }[];
    countries: { name: string; count: number }[];
    hourly: { hour: string; requests: number; threats: number }[];
  };
  edge: {
    bandwidthBytes: number;
    cachedRequests: number;
    uncachedRequests: number;
    cacheHitRatio: number;
    status: { s2xx: number; s3xx: number; s4xx: number; s5xx: number };
    threatsBlocked: number;
    firewallEvents: { time: string; ip: string; method: string; path: string; status: number; reason: string }[];
    underAttackMode: boolean;
    lastCachePurge: string | null;
  };
}

export function AnalyticsPage() {
  const p = usePanel();
  const [data, setData] = useState<AnalyticsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [purging, setPurging] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<AnalyticsSummary>("/api/analytics/summary");
      setData(res);
    } catch (err: unknown) {
      p.toast("Analytics error", err instanceof Error ? err.message : "Failed to load analytics", "bad");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    const id = setInterval(() => void load(), 10000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleUam = async (enabled: boolean) => {
    try {
      await apiFetch("/api/analytics/under-attack", { method: "POST", body: JSON.stringify({ enabled }) });
      p.toast(enabled ? "Under Attack Mode ENABLED" : "Under Attack Mode disabled", enabled ? "Strict Nginx rate-limiting active" : "Normal traffic policy restored", enabled ? "warn" : "ok");
      await load();
    } catch (err: unknown) {
      p.toast("Failed to toggle Under Attack Mode", err instanceof Error ? err.message : "Unknown error", "bad");
    }
  };

  const purgeCache = async () => {
    setPurging(true);
    try {
      await apiFetch("/api/analytics/purge-cache", { method: "POST" });
      p.toast("Edge & Nginx cache purged", "All cached responses cleared", "ok");
      await load();
    } catch (err: unknown) {
      p.toast("Cache purge failed", err instanceof Error ? err.message : "Unknown error", "bad");
    } finally {
      setPurging(false);
    }
  };

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const snippet = `<script>fetch("${origin}/api/analytics/collect",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({site:location.hostname,path:location.pathname,referrer:document.referrer||"Direct"})});</script>`;

  const t = data?.traffic;
  const e = data?.edge;
  const hourlyGroups = (t?.hourly || []).filter((_, i) => i % 2 === 0).map((h) => ({
    label: h.hour.slice(0, 2) + "h",
    values: [h.requests, h.threats],
  }));

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Analytics & Edge"
        title="Traffic, Edge & Security Analytics"
        subtitle="Google Analytics style visitor telemetry combined with Cloudflare style bandwidth, cache hit ratio, HTTP status codes, and threat mitigation."
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            <Button size="sm" variant="outline" icon={Trash2} loading={purging} onClick={() => void purgeCache()}>Purge Cache</Button>
            <Button size="sm" variant="outline" icon={RefreshCw} loading={loading} onClick={() => void load()}>Refresh</Button>
          </div>
        }
      />

      {/* KPI Row 1: Traffic */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Active Visitors (5m)" value={t?.activeVisitors ?? 0} sub="live beacon sessions" icon={Users} tone="ok" />
        <Stat label="Total Page Views" value={(t?.pageViews ?? 0).toLocaleString()} sub={`${t?.uniqueVisitors ?? 0} unique visitors · ${t?.bounceRate ?? 0}% bounce`} icon={BarChart3} tone="accent" />
        <Stat label="Edge Bandwidth" value={fmtBytes(e?.bandwidthBytes ?? 0)} sub={`Cache hit ratio ${e?.cacheHitRatio ?? 0}%`} icon={Zap} tone="info" />
        <Stat label="Threats Blocked" value={e?.threatsBlocked ?? 0} sub={e?.underAttackMode ? "Under Attack Mode ON" : "Standard WAF rules"} icon={ShieldAlert} tone={e?.threatsBlocked ? "warn" : "ok"} />
      </div>

      {/* Edge Controls + Chart */}
      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="24h Requests & Threat Activity" subtitle="Parsed live from Nginx access logs + visitor beacons" icon={Activity} />
          <div className="px-4 pb-4">
            <BarChart
              groups={hourlyGroups}
              series={[
                { name: "Requests", color: "var(--accent)" },
                { name: "Threats / Blocked", color: "#fb7185" },
              ]}
              height={220}
            />
          </div>
        </Card>

        <Card>
          <CardHeader title="Cloudflare-Style Edge Controls" subtitle="Real-time DDoS mitigation & HTTP status" icon={ShieldAlert} />
          <div className="px-5 pb-5 space-y-4">
            <div className="rounded-xl border border-line bg-field px-4 py-2">
              <Toggle
                checked={Boolean(e?.underAttackMode)}
                onChange={(v) => void toggleUam(v)}
                label="Under Attack Mode"
                description="Enforces strict 5 req/s per-IP Nginx rate limiting"
              />
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-xl border border-line bg-field p-3">
                <p className="text-fg-3">2xx OK</p>
                <p className="text-lg font-semibold text-ok tabular">{e?.status.s2xx ?? 0}</p>
              </div>
              <div className="rounded-xl border border-line bg-field p-3">
                <p className="text-fg-3">3xx Redirect</p>
                <p className="text-lg font-semibold text-info tabular">{e?.status.s3xx ?? 0}</p>
              </div>
              <div className="rounded-xl border border-line bg-field p-3">
                <p className="text-fg-3">4xx Client</p>
                <p className="text-lg font-semibold text-warn tabular">{e?.status.s4xx ?? 0}</p>
              </div>
              <div className="rounded-xl border border-line bg-field p-3">
                <p className="text-fg-3">5xx Server</p>
                <p className="text-lg font-semibold text-bad tabular">{e?.status.s5xx ?? 0}</p>
              </div>
            </div>
            <div>
              <div className="flex justify-between text-xs mb-1">
                <span className="text-fg-3">Cached vs Uncached</span>
                <span className="tabular text-fg">{e?.cachedRequests ?? 0} / {e?.uncachedRequests ?? 0}</span>
              </div>
              <Progress value={e?.cacheHitRatio ?? 0} tone="ok" size="sm" />
            </div>
          </div>
        </Card>
      </div>

      {/* GA-style Breakdowns */}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <BreakdownCard title="Top Visited Pages" items={t?.topPages || []} />
        <BreakdownCard title="Referral Sources" items={t?.referrers || []} />
        <BreakdownCard title="Devices & Browsers" items={[...(t?.devices || []), ...(t?.browsers || [])].slice(0, 8)} />
      </div>

      {/* Firewall Events + Tracking Beacon */}
      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="Firewall & Threat Events" subtitle="Blocked probes, 403/429 responses, and bot activity" icon={ShieldAlert} />
          <div className="overflow-x-auto">
            <table className="w-full min-w-[600px]">
              <thead><tr><Th>IP</Th><Th>Request</Th><Th>Status</Th><Th>Reason</Th></tr></thead>
              <tbody>
                {(e?.firewallEvents || []).slice(0, 10).map((ev, i) => (
                  <tr key={i} className="hover:bg-hover/60">
                    <Td className="font-mono text-xs">{ev.ip}</Td>
                    <Td className="font-mono text-xs truncate max-w-[260px]">{ev.method} {ev.path}</Td>
                    <Td><Badge tone={ev.status >= 500 ? "bad" : "warn"}>{ev.status}</Badge></Td>
                    <Td className="text-xs">{ev.reason}</Td>
                  </tr>
                ))}
                {(!e?.firewallEvents || e.firewallEvents.length === 0) && (
                  <tr><Td colSpan={4} className="text-center text-xs text-fg-3 py-6">No suspicious requests or firewall blocks detected in recent logs.</Td></tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>

        <Card>
          <CardHeader title="Site Visitor Tracking Snippet" subtitle="Paste in your website <head> for GA-style stats" icon={Globe} />
          <div className="px-5 pb-5 space-y-3">
            <p className="text-xs text-fg-3">Collects real-time active visitors, bounce rate, referrers, and country breakdown directly on your Horeki server.</p>
            <pre className="rounded-xl border border-line bg-[#0b0f17] p-3 font-mono text-[11px] text-[#d7deeb] overflow-x-auto whitespace-pre-wrap break-all">{snippet}</pre>
            <CopyButton text={snippet} size="sm" label="Copy Tracking Tag" />
          </div>
        </Card>
      </div>

      {/* Live Cloudflare GraphQL Traffic Monitoring */}
      <CloudflareTrafficCard domains={p.user.role === "subuser" ? (p.user.scopedDomains || []) : p.domains.map((d) => d.name)} />
    </div>
  );
}

function BreakdownCard({ title, items }: { title: string; items: { name: string; count: number }[] }) {
  const max = Math.max(1, ...items.map((x) => x.count));
  return (
    <Card>
      <CardHeader title={title} />
      <div className="px-5 pb-5 space-y-2.5">
        {items.length === 0 && <p className="text-xs text-fg-3 py-4 text-center">No traffic data yet.</p>}
        {items.map((it) => (
          <div key={it.name}>
            <div className="flex justify-between text-xs mb-1">
              <span className="font-mono text-fg truncate max-w-[200px]">{it.name}</span>
              <span className="tabular text-fg-3">{it.count}</span>
            </div>
            <Progress value={(it.count / max) * 100} size="sm" tone="accent" />
          </div>
        ))}
      </div>
    </Card>
  );
}
