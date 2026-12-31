import { useCallback, useEffect, useState } from "react";
import { Pencil, Plus, RefreshCw, Route, Trash2 } from "lucide-react";
import { apiFetch, errorMessage } from "../utils/api";
import { usePanel } from "../store";
import { Badge, Button, Card, ConfirmModal, EmptyState, Field, IconBtn, Input, Modal, Select, Td, Th, Toggle } from "./ui";

export interface ScopedCfRecord {
  id: string;
  type: string;
  name: string;
  content: string;
  ttl: number;
  proxied?: boolean;
  proxiable?: boolean;
  priority?: number;
}

export interface ScopedTunnelRoute {
  hostname: string;
  service: string;
  path?: string;
}

const DNS_TYPES = ["A", "AAAA", "CNAME", "TXT", "MX"];
const TTL_OPTIONS = [
  { value: "1", label: "Auto" },
  { value: "60", label: "1 min" },
  { value: "300", label: "5 min" },
  { value: "3600", label: "1 hour" },
  { value: "86400", label: "24 hours" },
];

export function CloudflareScopedPanel({
  domain: fixedDomain,
  domains = [],
  showDomainSelector = true,
}: {
  domain?: string;
  domains?: string[];
  showDomainSelector?: boolean;
}) {
  const { toast } = usePanel();
  const [selectedDomain, setSelectedDomain] = useState(fixedDomain || domains[0] || "");

  useEffect(() => {
    if (fixedDomain) {
      setSelectedDomain(fixedDomain);
    } else if (domains.length > 0 && !domains.includes(selectedDomain)) {
      setSelectedDomain(domains[0]);
    }
  }, [fixedDomain, domains, selectedDomain]);

  const activeDomain = fixedDomain || selectedDomain;

  const [records, setRecords] = useState<ScopedCfRecord[]>([]);
  const [loadingDns, setLoadingDns] = useState(false);
  const [dnsError, setDnsError] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editingRec, setEditingRec] = useState<ScopedCfRecord | null>(null);
  const [recType, setRecType] = useState("A");
  const [recName, setRecName] = useState("@");
  const [recContent, setRecContent] = useState("");
  const [recTtl, setRecTtl] = useState("1");
  const [recProxied, setRecProxied] = useState(true);
  const [recPriority, setRecPriority] = useState("10");
  const [savingRec, setSavingRec] = useState(false);
  const [delRec, setDelRec] = useState<ScopedCfRecord | null>(null);

  const [tunnelConfigured, setTunnelConfigured] = useState(false);
  const [tunnelReason, setTunnelReason] = useState("");
  const [routes, setRoutes] = useState<ScopedTunnelRoute[]>([]);
  const [loadingTunnel, setLoadingTunnel] = useState(false);
  const [tunnelHost, setTunnelHost] = useState("");
  const [tunnelService, setTunnelService] = useState("http://127.0.0.1:3000");
  const [savingTunnel, setSavingTunnel] = useState(false);

  const loadDns = useCallback(async () => {
    if (!activeDomain) {
      setRecords([]);
      return;
    }
    setLoadingDns(true);
    setDnsError(null);
    try {
      const res = await apiFetch<{ records: ScopedCfRecord[] }>(`/api/cf/dns?domain=${encodeURIComponent(activeDomain)}`);
      setRecords(Array.isArray(res.records) ? res.records : []);
    } catch (err) {
      setRecords([]);
      setDnsError(errorMessage(err, "Could not load Cloudflare DNS records"));
    } finally {
      setLoadingDns(false);
    }
  }, [activeDomain]);

  const loadTunnelRoutes = useCallback(async () => {
    setLoadingTunnel(true);
    try {
      const res = await apiFetch<{ configured: boolean; reason?: string; routes: ScopedTunnelRoute[] }>("/api/cf/tunnel/routes");
      setTunnelConfigured(Boolean(res.configured));
      setTunnelReason(res.reason || "");
      setRoutes(Array.isArray(res.routes) ? res.routes : []);
    } catch (err) {
      setTunnelReason(errorMessage(err, "Failed to load tunnel routes"));
    } finally {
      setLoadingTunnel(false);
    }
  }, []);

  useEffect(() => {
    void loadDns();
  }, [loadDns]);

  useEffect(() => {
    void loadTunnelRoutes();
  }, [loadTunnelRoutes]);

  useEffect(() => {
    if (activeDomain && !tunnelHost) {
      setTunnelHost(`app.${activeDomain}`);
    }
  }, [activeDomain, tunnelHost]);

  const openAddModal = () => {
    setEditingRec(null);
    setRecType("A");
    setRecName("@");
    setRecContent("");
    setRecTtl("1");
    setRecProxied(true);
    setRecPriority("10");
    setFormOpen(true);
  };

  const openEditModal = (r: ScopedCfRecord) => {
    setEditingRec(r);
    setRecType(r.type);
    setRecName(r.name);
    setRecContent(r.content);
    setRecTtl(String(r.ttl || 1));
    setRecProxied(Boolean(r.proxied));
    setRecPriority(String(r.priority ?? 10));
    setFormOpen(true);
  };

  const handleSaveRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeDomain || savingRec) return;
    setSavingRec(true);
    try {
      const body = {
        domain: activeDomain,
        type: recType,
        name: recName.trim() || "@",
        content: recContent.trim(),
        ttl: Number(recTtl) || 1,
        proxied: ["A", "AAAA", "CNAME"].includes(recType) ? recProxied : false,
        priority: recType === "MX" ? Number(recPriority) || 10 : undefined,
      };
      if (editingRec) {
        await apiFetch(`/api/cf/dns/${encodeURIComponent(editingRec.id)}`, {
          method: "PATCH",
          body: JSON.stringify(body),
        });
        toast("DNS record updated", `${recType} ${recName}`, "ok");
      } else {
        await apiFetch("/api/cf/dns", {
          method: "POST",
          body: JSON.stringify(body),
        });
        toast("DNS record created", `${recType} ${recName}`, "ok");
      }
      setFormOpen(false);
      await loadDns();
    } catch (err) {
      toast("DNS save failed", errorMessage(err), "bad");
    } finally {
      setSavingRec(false);
    }
  };

  const handleToggleProxy = async (r: ScopedCfRecord) => {
    if (!activeDomain || !["A", "AAAA", "CNAME"].includes(r.type)) return;
    setTogglingId(r.id);
    try {
      await apiFetch(`/api/cf/dns/${encodeURIComponent(r.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ domain: activeDomain, proxied: !r.proxied }),
      });
      setRecords((prev) => prev.map((x) => (x.id === r.id ? { ...x, proxied: !r.proxied } : x)));
      toast(`${r.name}`, !r.proxied ? "Cloudflare Proxy ON" : "DNS Only", "ok");
    } catch (err) {
      toast("Proxy toggle failed", errorMessage(err), "bad");
    } finally {
      setTogglingId(null);
    }
  };

  const handleDeleteRecord = async (r: ScopedCfRecord) => {
    if (!activeDomain) return;
    try {
      await apiFetch(`/api/cf/dns/${encodeURIComponent(r.id)}?domain=${encodeURIComponent(activeDomain)}`, {
        method: "DELETE",
      });
      toast("DNS record deleted", `${r.type} ${r.name}`, "info");
      await loadDns();
    } catch (err) {
      toast("Delete failed", errorMessage(err), "bad");
    }
  };

  const handleAddTunnelRoute = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tunnelHost.trim() || !tunnelService.trim() || savingTunnel) return;
    setSavingTunnel(true);
    try {
      const res = await apiFetch<{ ok: boolean; dnsNote?: string; dnsOk?: boolean; dnsError?: string }>("/api/cf/tunnel/routes", {
        method: "POST",
        body: JSON.stringify({ hostname: tunnelHost.trim(), service: tunnelService.trim() }),
      });
      if (res.dnsOk === false) {
        toast("Tunnel route mapped, DNS CNAME failed", res.dnsError || res.dnsNote || "Token ko DNS:Edit permission do, ya CNAME manually banao", "warn");
      } else {
        toast("Tunnel route mapped", res.dnsNote || `${tunnelHost.trim()} → ${tunnelService.trim()}`, "ok");
      }
      await Promise.all([loadTunnelRoutes(), loadDns()]);
    } catch (err) {
      toast("Tunnel mapping failed", errorMessage(err), "bad");
    } finally {
      setSavingTunnel(false);
    }
  };

  const handleDeleteTunnelRoute = async (hostname: string) => {
    try {
      await apiFetch(`/api/cf/tunnel/routes?hostname=${encodeURIComponent(hostname)}`, { method: "DELETE" });
      toast("Tunnel route removed", hostname, "info");
      await loadTunnelRoutes();
    } catch (err) {
      toast("Remove failed", errorMessage(err), "bad");
    }
  };

  const fmtTtl = (ttl: number) => (ttl === 1 ? "Auto" : ttl >= 3600 ? `${ttl / 3600}h` : ttl >= 60 ? `${ttl / 60}m` : `${ttl}s`);

  return (
    <div className="space-y-5">
      {/* DNS Records Card */}
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-fg">Cloudflare DNS Records</h3>
            <p className="text-xs text-fg-3 mt-0.5">
              {activeDomain ? `Scoped records for ${activeDomain}` : "Select one of your scoped domains to manage DNS."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {showDomainSelector && domains.length > 0 && (
              <Select
                ariaLabel="Select scoped domain"
                h="sm"
                value={activeDomain}
                onChange={setSelectedDomain}
                options={domains.map((d) => ({ value: d, label: d }))}
                className="w-52"
              />
            )}
            <Button size="sm" variant="outline" icon={RefreshCw} loading={loadingDns} onClick={() => void loadDns()} disabled={!activeDomain}>
              Refresh
            </Button>
            <Button size="sm" icon={Plus} onClick={openAddModal} disabled={!activeDomain}>
              Add Record
            </Button>
          </div>
        </div>

        {dnsError && <div className="rounded-xl border border-bad/40 bg-bad/10 px-3 py-2 text-xs text-bad">{dnsError}</div>}

        {!activeDomain ? (
          <EmptyState compact title="No scoped domains assigned" description="Ask the server administrator to assign domains to your tenant account." />
        ) : records.length === 0 && !loadingDns ? (
          <EmptyState compact title="No DNS records found" description={`Add an A, AAAA, CNAME, TXT, or MX record for ${activeDomain}.`} />
        ) : (
          <div className="overflow-x-auto rounded-xl border border-line">
            <table className="w-full min-w-[680px]">
              <thead>
                <tr>
                  <Th>Type</Th>
                  <Th>Name</Th>
                  <Th>Content</Th>
                  <Th>Proxy</Th>
                  <Th>TTL</Th>
                  <Th className="text-right">Actions</Th>
                </tr>
              </thead>
              <tbody>
                {records.map((r) => {
                  const proxiable = ["A", "AAAA", "CNAME"].includes(r.type);
                  return (
                    <tr key={r.id} className="hover:bg-hover/50">
                      <Td><Badge tone={r.type === "A" || r.type === "CNAME" ? "accent" : "neutral"}>{r.type}</Badge></Td>
                      <Td className="font-mono text-xs text-fg">{r.name}</Td>
                      <Td className="font-mono text-xs text-fg-2 max-w-[240px] truncate">{r.content}</Td>
                      <Td>
                        {proxiable ? (
                          <Toggle
                            aria-label={`Toggle Cloudflare proxy for ${r.name}`}
                            size="sm"
                            checked={Boolean(r.proxied)}
                            disabled={togglingId === r.id}
                            onChange={() => void handleToggleProxy(r)}
                          />
                        ) : (
                          <span className="text-xs text-fg-3">DNS only</span>
                        )}
                      </Td>
                      <Td className="text-xs tabular">{fmtTtl(r.ttl)}</Td>
                      <Td className="text-right">
                        <div className="inline-flex items-center gap-1">
                          <IconBtn icon={Pencil} label={`Edit ${r.name}`} className="h-8 w-8" onClick={() => openEditModal(r)} />
                          <IconBtn icon={Trash2} label={`Delete ${r.name}`} className="h-8 w-8 hover:text-bad" onClick={() => setDelRec(r)} />
                        </div>
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Tunnel Subdomain Mapper Card */}
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-fg flex items-center gap-2">
              <Route className="h-4 w-4 text-accent" /> Tunnel Subdomain Mapper
            </h3>
            <p className="text-xs text-fg-3 mt-0.5">
              Map a subdomain under your scoped domain to a local Nginx vhost or app port via Cloudflare Tunnel.
            </p>
          </div>
          <Badge tone={tunnelConfigured ? "ok" : "warn"} dot>
            {tunnelConfigured ? "Tunnel Connected" : "Not Configured"}
          </Badge>
        </div>

        {!tunnelConfigured ? (
          <p className="text-xs text-fg-3 rounded-xl border border-line bg-field p-3">
            {tunnelReason || "Administrator needs to set Cloudflare Token, Account ID, and Tunnel ID."}
          </p>
        ) : (
          <>
            <form onSubmit={handleAddTunnelRoute} className="grid gap-2 sm:grid-cols-[1.2fr_1.2fr_auto] items-end">
              <Field label="Public Subdomain">
                <Input
                  value={tunnelHost}
                  onChange={(e) => setTunnelHost(e.target.value)}
                  placeholder={activeDomain ? `app.${activeDomain}` : "app.example.com"}
                  className="font-mono text-xs"
                  required
                />
              </Field>
              <Field label="Local Service / Port">
                <Input
                  value={tunnelService}
                  onChange={(e) => setTunnelService(e.target.value)}
                  placeholder="http://127.0.0.1:3000"
                  className="font-mono text-xs"
                  required
                />
              </Field>
              <Button type="submit" size="sm" icon={Plus} loading={savingTunnel} className="h-10">
                Map Route
              </Button>
            </form>

            <div className="overflow-x-auto rounded-xl border border-line">
              <table className="w-full">
                <thead>
                  <tr>
                    <Th>Hostname</Th>
                    <Th>Local Target</Th>
                    <Th className="text-right">Remove</Th>
                  </tr>
                </thead>
                <tbody>
                  {routes
                    .filter((rt) => !fixedDomain || rt.hostname === fixedDomain || rt.hostname.endsWith(`.${fixedDomain}`))
                    .map((rt) => (
                      <tr key={rt.hostname}>
                        <Td className="font-mono text-xs text-fg">{rt.hostname}</Td>
                        <Td className="font-mono text-xs text-fg-2">{rt.service}</Td>
                        <Td className="text-right">
                          <IconBtn icon={Trash2} label={`Remove ${rt.hostname}`} className="h-8 w-8 hover:text-bad" onClick={() => void handleDeleteTunnelRoute(rt.hostname)} />
                        </Td>
                      </tr>
                    ))}
                  {!loadingTunnel && routes.filter((rt) => !fixedDomain || rt.hostname === fixedDomain || rt.hostname.endsWith(`.${fixedDomain}`)).length === 0 && (
                    <tr>
                      <Td colSpan={3} className="text-center text-xs text-fg-3 py-5">
                        No tunnel routes mapped for {fixedDomain || "your scoped domains"} yet.
                      </Td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Card>

      {/* Add / Edit DNS Modal */}
      <Modal
        open={formOpen}
        onClose={() => !savingRec && setFormOpen(false)}
        title={editingRec ? `Edit ${editingRec.type} Record` : `Add DNS Record · ${activeDomain}`}
        size="sm"
        footer={
          <>
            <Button variant="ghost" disabled={savingRec} onClick={() => setFormOpen(false)}>Cancel</Button>
            <Button loading={savingRec} onClick={handleSaveRecord} disabled={!recContent.trim()}>
              {editingRec ? "Save changes" : "Create record"}
            </Button>
          </>
        }
      >
        <form onSubmit={handleSaveRecord} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Type">
              <Select ariaLabel="DNS Record Type" value={recType} onChange={setRecType} options={DNS_TYPES.map((t) => ({ value: t, label: t }))} />
            </Field>
            <Field label="TTL">
              <Select ariaLabel="DNS Record TTL" value={recTtl} onChange={setRecTtl} options={TTL_OPTIONS} />
            </Field>
          </div>
          <Field label="Name / Subdomain" hint={`Use @ for root (${activeDomain}) or prefix like "app"`}>
            <Input value={recName} onChange={(e) => setRecName(e.target.value)} placeholder="@" className="font-mono text-xs" required />
          </Field>
          <Field label={recType === "A" ? "IPv4 Address" : recType === "CNAME" ? "Target Hostname" : "Content"}>
            <Input value={recContent} onChange={(e) => setRecContent(e.target.value)} placeholder={recType === "A" ? "203.0.113.10" : "value"} className="font-mono text-xs" required />
          </Field>
          {recType === "MX" && (
            <Field label="Priority">
              <Input type="number" value={recPriority} onChange={(e) => setRecPriority(e.target.value)} className="font-mono text-xs" />
            </Field>
          )}
          {["A", "AAAA", "CNAME"].includes(recType) && (
            <Toggle size="sm" checked={recProxied} onChange={setRecProxied} label="Cloudflare Proxy (Orange Cloud)" description="Masks origin IP and enables Cloudflare WAF/TLS" />
          )}
        </form>
      </Modal>

      <ConfirmModal
        open={!!delRec}
        onClose={() => setDelRec(null)}
        onConfirm={() => {
          if (delRec) void handleDeleteRecord(delRec);
          setDelRec(null);
        }}
        title={`Delete ${delRec?.type ?? ""} record?`}
        description={`Removes ${delRec?.name ?? ""} (${delRec?.content ?? ""}) from Cloudflare DNS.`}
      />
    </div>
  );
}
