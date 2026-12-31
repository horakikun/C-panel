import { useCallback, useEffect, useState } from "react";
import { Activity, Globe, RefreshCw, ShieldAlert, Zap } from "lucide-react";
import { apiFetch, errorMessage } from "../utils/api";
import { fmtBytes } from "../lib/monitoring";
import { Badge, Button, Card, CardHeader, Progress, Select, Stat } from "./ui";
import { BarChart } from "./charts";

interface CfTrafficResponse {
  connected: boolean;
  reason?: string;
  zone?: { id: string; name: string };
  summary?: {
    requests: number;
    cachedRequests: number;
    cacheHitRatio: number;
    bytes: number;
    threats: number;
    pageViews: number;
    uniques: number;
    status: { s2xx: number; s3xx: number; s4xx: number; s5xx: number };
  } | null;
  countries?: Array<{ name: string; count: number }>;
  series?: Array<{ date: string; requests: number; cachedRequests: number; bytes: number; threats: number }>;
}

export function CloudflareTrafficCard({
  domain,
  domains = [],
}: {
  domain?: string;
  domains?: string[];
}) {
  const [selected, setSelected] = useState(domain || domains[0] || "");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<CfTrafficResponse | null>(null);

  useEffect(() => {
    if (domain) setSelected(domain);
    else if (domains.length > 0 && !domains.includes(selected)) setSelected(domains[0]);
  }, [domain, domains, selected]);

  const activeDom = domain || selected;

  const loadTraffic = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = activeDom ? `?domain=${encodeURIComponent(activeDom)}` : "";
      const res = await apiFetch<CfTrafficResponse>(`/api/analytics/cloudflare${qs}`);
      setData(res);
    } catch (err) {
      setError(errorMessage(err, "Could not fetch Cloudflare GraphQL Analytics"));
    } finally {
      setLoading(false);
    }
  }, [activeDom]);

  useEffect(() => {
    void loadTraffic();
  }, [loadTraffic]);

  const s = data?.summary;
  const chartGroups = (data?.series || []).map((pt) => ({
    label: pt.date.slice(5),
    values: [pt.requests, pt.threats],
  }));
  const maxCountry = Math.max(1, ...(data?.countries || []).map((c) => c.count));

  return (
    <Card className="p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-fg flex items-center gap-2">
            <Activity className="h-4 w-4 text-accent" /> Cloudflare Edge Traffic Monitoring (7d)
          </h3>
          <p className="text-xs text-fg-3 mt-0.5">
            {data?.zone ? `Live Cloudflare GraphQL Analytics for ${data.zone.name}` : "Live edge requests, cache ratio, bandwidth & blocked threats from Cloudflare."}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {domains.length > 1 && !domain && (
            <Select
              ariaLabel="Cloudflare traffic domain"
              h="sm"
              value={activeDom}
              onChange={setSelected}
              options={domains.map((d) => ({ value: d, label: d }))}
              className="w-48"
            />
          )}
          <Button size="sm" variant="outline" icon={RefreshCw} loading={loading} onClick={() => void loadTraffic()}>
            Refresh
          </Button>
        </div>
      </div>

      {error && <div className="rounded-xl border border-bad/40 bg-bad/10 px-3 py-2 text-xs text-bad">{error}</div>}

      {!loading && data && !data.connected ? (
        <p className="text-xs text-fg-3 rounded-xl border border-line bg-field p-3">
          {data.reason || "Connect a Cloudflare API token with Analytics:Read permission to view live edge traffic."}
        </p>
      ) : s ? (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label="Edge Requests (7d)" value={s.requests.toLocaleString()} sub={`${s.uniques.toLocaleString()} unique visitors`} icon={Globe} tone="accent" />
            <Stat label="Cached Hit Ratio" value={`${s.cacheHitRatio}%`} sub={`${s.cachedRequests.toLocaleString()} cached hits`} icon={Zap} tone="ok" />
            <Stat label="Edge Bandwidth" value={fmtBytes(s.bytes)} sub="served via Cloudflare CDN" icon={Activity} tone="info" />
            <Stat label="Threats Mitigated" value={s.threats.toLocaleString()} sub="WAF / Bot / DDoS blocks" icon={ShieldAlert} tone={s.threats > 0 ? "warn" : "ok"} />
          </div>

          <div className="grid gap-4 xl:grid-cols-3">
            <div className="xl:col-span-2 rounded-xl border border-line bg-field p-3">
              {chartGroups.length > 0 ? (
                <BarChart
                  groups={chartGroups}
                  series={[
                    { name: "Requests", color: "var(--accent)" },
                    { name: "Threats", color: "#fb7185" },
                  ]}
                  height={200}
                />
              ) : (
                <p className="text-xs text-fg-3 py-12 text-center">No Cloudflare traffic data recorded in the past 7 days.</p>
              )}
            </div>

            <div className="rounded-xl border border-line bg-field p-4 space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold text-fg">Top Countries &amp; Status</p>
                <Badge tone="neutral">Edge</Badge>
              </div>
              <div className="grid grid-cols-2 gap-1.5 text-[11px] font-mono">
                <span className="text-ok">2xx: {s.status.s2xx.toLocaleString()}</span>
                <span className="text-info">3xx: {s.status.s3xx.toLocaleString()}</span>
                <span className="text-warn">4xx: {s.status.s4xx.toLocaleString()}</span>
                <span className="text-bad">5xx: {s.status.s5xx.toLocaleString()}</span>
              </div>
              <div className="space-y-2 pt-1 border-t border-line">
                {(data?.countries || []).slice(0, 5).map((c) => (
                  <div key={c.name}>
                    <div className="flex justify-between text-[11px] mb-0.5">
                      <span className="text-fg truncate">{c.name}</span>
                      <span className="tabular text-fg-3">{c.count.toLocaleString()}</span>
                    </div>
                    <Progress value={(c.count / maxCountry) * 100} size="sm" tone="accent" />
                  </div>
                ))}
                {(data?.countries || []).length === 0 && <p className="text-[11px] text-fg-3">No country breakdown yet.</p>}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </Card>
  );
}
