import { useCallback, useEffect, useState } from "react";
import { apiFetch, copyText, errorHints, errorMessage } from "../utils/api";
import { sanitizeToken, validateToken } from "../lib/cfToken";
import { usePanel } from "../store";
import { Badge, Button, Card, EmptyState, Input, Modal, SectionHeader } from "../components/ui";
import { CloudflareScopedPanel } from "../components/CloudflareScopedPanel";
import { CloudflareTrafficCard } from "../components/CloudflareTrafficCard";

interface CfZone {
  id: string;
  name: string;
  status: string;
}

interface CfDnsRecord {
  id: string;
  name: string;
  type: string;
  content: string;
  proxied: boolean;
  proxiable: boolean;
  locked?: boolean;
}

interface CfTunnel {
  id: string;
  name: string;
  status: string;
  hostname?: string;
  service?: string;
}

interface CfStatusResponse {
  connected: boolean;
  tokenMask?: string | null;
  accountId?: string;
  tunnelId?: string;
  tunnelConfigured?: boolean;
  discoveryErrors?: string[];
  scopedDomains?: string[];
  verified?: boolean;
  verifyError?: string | null;
  account?: { id: string; name: string } | null;
  zones?: CfZone[];
  tunnels?: CfTunnel[];
  tunnelsConfigured?: CfTunnel[];
  tools?: {
    cloudflared?: boolean;
    version?: string | null;
    serviceActive?: boolean;
    canWrite?: boolean;
    install?: { commands?: string[] } | null;
  };
}

export function CloudflarePage() {
  const { user, toast, addActivity } = usePanel();
  const isSubuser = user.role === "subuser";

  const [loading, setLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);
  const [status, setStatus] = useState<CfStatusResponse | null>(null);

  const [connectOpen, setConnectOpen] = useState(false);
  const [tokenInput, setTokenInput] = useState("");
  const [accountIdInput, setAccountIdInput] = useState("");
  const [tunnelIdInput, setTunnelIdInput] = useState("");
  const [savingTunnelCfg, setSavingTunnelCfg] = useState(false);
  const [submittingToken, setSubmittingToken] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [tokenHints, setTokenHints] = useState<string[]>([]);

  const [selectedZoneId, setSelectedZoneId] = useState<string>("");

  const [tunnelOpen, setTunnelOpen] = useState(false);
  const [tunnelName, setTunnelName] = useState("");
  const [tunnelHostname, setTunnelHostname] = useState("");
  const [tunnelService, setTunnelService] = useState("http://127.0.0.1:8091");
  const [creatingTunnel, setCreatingTunnel] = useState(false);
  const [tunnelError, setTunnelError] = useState<string | null>(null);
  const [tunnelResult, setTunnelResult] = useState<{ steps?: string[]; config?: string; note?: string } | null>(null);

  const loadStatus = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      setPageError(null);
      try {
        const data = await apiFetch<CfStatusResponse>("/api/cloudflare");
        const safeData: CfStatusResponse = {
          connected: Boolean(data?.connected),
          tokenMask: data?.tokenMask ?? null,
          accountId: data?.accountId || "",
          tunnelId: data?.tunnelId || "",
          tunnelConfigured: Boolean(data?.tunnelConfigured),
          discoveryErrors: Array.isArray(data?.discoveryErrors) ? data.discoveryErrors : [],
          scopedDomains: Array.isArray(data?.scopedDomains) ? data.scopedDomains : [],
          verified: data?.verified,
          verifyError: data?.verifyError ?? null,
          account: data?.account ?? null,
          zones: Array.isArray(data?.zones) ? data.zones : [],
          tunnels: Array.isArray(data?.tunnels) ? data.tunnels : [],
          tunnelsConfigured: Array.isArray(data?.tunnelsConfigured) ? data.tunnelsConfigured : [],
          tools: data?.tools ?? {},
        };
        setStatus(safeData);
        // Always sync the Shared Tunnel inputs from the server (found via
        // auto-discovery or previously saved) — only setting non-empty values
        // left stale blanks on screen and a later Save could wipe good IDs.
        setAccountIdInput(safeData.accountId || "");
        setTunnelIdInput(safeData.tunnelId || "");

        const zoneList = safeData.zones ?? [];
        const activeZone = zoneList.find((z) => z.id === selectedZoneId)?.id || zoneList[0]?.id || "";
        setSelectedZoneId(activeZone);
      } catch (err) {
        setPageError(errorMessage(err, "Failed to load Cloudflare status"));
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [selectedZoneId]
  );

  useEffect(() => {
    void loadStatus(false);
  }, [loadStatus]);

  const openConnectModal = () => {
    setTokenError(null);
    setTokenHints([]);
    setTokenInput("");
    setConnectOpen(true);
  };

  const handleSaveToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setTokenError(null);
    setTokenHints([]);
    const cleanToken = sanitizeToken(tokenInput);
    const check = validateToken(cleanToken);
    if (!check.ok) {
      setTokenError(check.message || "Invalid token format — check for extra spaces or hidden characters");
      return;
    }
    setSubmittingToken(true);
    try {
      const res = await apiFetch<{ ok?: boolean; tokenMask?: string; zoneCount?: number; warning?: string; warnings?: string[]; discoveryErrors?: string[]; accountId?: string; tunnelId?: string }>(
        "/api/cloudflare/token",
        {
          method: "POST",
          body: JSON.stringify({
            token: cleanToken,
            accountId: accountIdInput.trim() || undefined,
            tunnelId: tunnelIdInput.trim() || undefined,
          }),
        }
      );
      setConnectOpen(false);
      setTokenInput("");
      const warnText = res?.warning || (res?.warnings?.length ? res.warnings.join(" · ") : "") || (res?.discoveryErrors?.length ? res.discoveryErrors.join(" · ") : "");
      toast(
        "Cloudflare connected",
        warnText || `Token (${res?.tokenMask || "saved"}) verified · ${res?.zoneCount ?? 0} zone(s)${res?.tunnelId ? " · Tunnel auto-detected" : ""}`,
        warnText ? "warn" : "ok"
      );
      addActivity(`Connected Cloudflare account (${res?.tokenMask || "token"})`, "ok");
      await loadStatus(true);
    } catch (err) {
      setTokenError(errorMessage(err, "Could not verify Cloudflare token"));
      setTokenHints(errorHints(err));
    } finally {
      setSubmittingToken(false);
    }
  };

  const handleVerifyToken = async () => {
    try {
      const res = await apiFetch<{ ok?: boolean; zones?: CfZone[]; zoneError?: string }>("/api/cloudflare/verify", {
        method: "POST",
      });
      toast(
        "Cloudflare token verified",
        res?.zoneError || `${Array.isArray(res?.zones) ? res.zones.length : 0} zone(s) accessible`,
        res?.zoneError ? "warn" : "ok"
      );
      await loadStatus(true);
    } catch (err) {
      toast("Token check failed", errorMessage(err), "bad");
    }
  };

  const handleDisconnectToken = async () => {
    try {
      await apiFetch("/api/cloudflare/token", { method: "DELETE" });
      toast("Cloudflare disconnected", "Stored token removed from server", "info");
      addActivity("Disconnected Cloudflare API token", "warn");
      await loadStatus(true);
    } catch (err) {
      toast("Disconnect failed", errorMessage(err), "bad");
    }
  };

  const handleCreateTunnel = async (e: React.FormEvent) => {
    e.preventDefault();
    setTunnelError(null);
    setTunnelResult(null);
    setCreatingTunnel(true);
    try {
      const res = await apiFetch<{ ok?: boolean; steps?: string[]; config?: string; note?: string }>(
        "/api/cloudflare/tunnels",
        {
          method: "POST",
          body: JSON.stringify({
            name: tunnelName.trim() || undefined,
            hostname: tunnelHostname.trim(),
            service: tunnelService.trim(),
          }),
        }
      );
      setTunnelResult({ steps: res?.steps, config: res?.config, note: res?.note });
      setTunnelName("");
      setTunnelHostname("");
      toast("Cloudflare Tunnel created", `Routed ${tunnelHostname.trim() || "hostname"} -> ${tunnelService.trim()}`, "ok");
      addActivity(`Created Cloudflare Tunnel for ${tunnelHostname.trim()}`, "ok");
      await loadStatus(true);
    } catch (err) {
      setTunnelError(errorMessage(err, "Could not create tunnel"));
    } finally {
      setCreatingTunnel(false);
    }
  };

  const handleDeleteTunnel = async (tunnelId: string, name?: string) => {
    try {
      await apiFetch(`/api/cloudflare/tunnels/${encodeURIComponent(tunnelId)}`, { method: "DELETE" });
      toast("Tunnel deleted", name ? `Removed ${name}` : `Removed ${tunnelId}`, "info");
      addActivity(`Deleted Cloudflare Tunnel ${name || tunnelId}`, "warn");
      await loadStatus(true);
    } catch (err) {
      toast("Delete tunnel failed", errorMessage(err), "bad");
    }
  };

  const handleSaveTunnelConfig = async () => {
    setSavingTunnelCfg(true);
    try {
      await apiFetch("/api/cloudflare/tunnel-config", {
        method: "PUT",
        body: JSON.stringify({ accountId: accountIdInput.trim(), tunnelId: tunnelIdInput.trim() }),
      });
      toast("Tunnel IDs saved", "Shared Cloudflare Tunnel ingress management updated", "ok");
      await loadStatus(true);
    } catch (err) {
      toast("Save failed", errorMessage(err), "bad");
    } finally {
      setSavingTunnelCfg(false);
    }
  };

  const zones = status?.zones ?? [];
  const configuredTunnels = status?.tunnelsConfigured?.length ? status.tunnelsConfigured : status?.tunnels ?? [];
  const cloudflaredInstalled = Boolean(status?.tools?.cloudflared);
  const installCmds =
    status?.tools?.install?.commands ?? [
      'curl -fsSL -o /tmp/cloudflared.deb "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-$(dpkg --print-architecture).deb"',
      "sudo dpkg -i /tmp/cloudflared.deb",
      "cloudflared --version",
    ];

  if (isSubuser) {
    const scopedDomains = status?.scopedDomains?.length ? status.scopedDomains : (user.scopedDomains || []);
    return (
      <div className="space-y-6">
        <SectionHeader
          title="Cloudflare DNS, Tunnel & Traffic"
          subtitle="Manage DNS records, Cloudflare Tunnel subdomain routes, and edge traffic monitoring for your assigned domains."
          actions={
            <Button variant="ghost" onClick={() => void loadStatus(false)} disabled={loading}>
              {loading ? "Refreshing..." : "Refresh"}
            </Button>
          }
        />
        {!loading && !status?.connected ? (
          <Card className="p-6">
            <EmptyState
              title="Cloudflare not configured"
              description="Ask the server administrator to connect a Cloudflare API token in the root panel."
            />
          </Card>
        ) : (
          <>
            <CloudflareScopedPanel domains={scopedDomains} showDomainSelector />
            <CloudflareTrafficCard domains={scopedDomains} />
          </>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Cloudflare"
        subtitle="Manage your Cloudflare API token, DNS proxy records, and Cloudflare Tunnels."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="ghost" onClick={() => void loadStatus(false)} disabled={loading}>
              {loading ? "Refreshing..." : "Refresh"}
            </Button>
            {status?.connected && (
              <Button variant="ghost" onClick={() => void handleVerifyToken()}>
                Verify token
              </Button>
            )}
            <Button onClick={openConnectModal}>
              {status?.connected ? `Connected (${status.tokenMask || "Token"})` : "Connect account"}
            </Button>
          </div>
        }
      />

      {pageError && (
        <Card className="p-4 border border-red-500/40">
          <p className="text-sm font-medium text-red-400">Cloudflare status error</p>
          <p className="text-xs text-fg-3 mt-1">{pageError}</p>
        </Card>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Card className="lg:col-span-2 p-5 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3 className="text-base font-semibold text-fg">
                {status?.connected ? "Cloudflare account connected" : "No Cloudflare account connected"}
              </h3>
              <p className="text-xs text-fg-3 mt-1">
                {status?.connected
                  ? `Token ${status.tokenMask || ""} stored on server${status.account?.name ? ` · Account: ${status.account.name}` : ""}`
                  : "Add a Cloudflare API token with Zone:Read, DNS:Edit, Cloudflare Tunnel:Edit, and Analytics:Read permissions."}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Badge tone={status?.connected ? (status.verified === false ? "warn" : "ok") : "neutral"}>
                {status?.connected ? (status.verified === false ? "unverified" : "connected") : "not configured"}
              </Badge>
              {status?.connected && (
                <Button variant="ghost" onClick={() => void handleDisconnectToken()}>
                  Disconnect
                </Button>
              )}
            </div>
          </div>

          {status?.verifyError && (
            <div className="rounded-xl p-3 bg-amber-500/10 border border-amber-500/30 text-xs text-amber-300">
              {status.verifyError}
            </div>
          )}

          {!status?.connected && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div className="rounded-xl p-3.5 bg-surface-2/60">
                <p className="font-semibold text-fg">1. Create API Token</p>
                <p className="text-fg-3 mt-1">Cloudflare → My Profile → API Tokens → Create Token.</p>
              </div>
              <div className="rounded-xl p-3.5 bg-surface-2/60">
                <p className="font-semibold text-fg">2. Required Scopes</p>
                <p className="text-fg-3 mt-1">Zone:Read, DNS:Edit, Account:Cloudflare Tunnel:Edit, and Analytics:Read (traffic monitoring).</p>
              </div>
              <div className="rounded-xl p-3.5 bg-surface-2/60">
                <p className="font-semibold text-fg">3. Server Storage</p>
                <p className="text-fg-3 mt-1">Paste token in the modal — saved server-side, never exposed raw.</p>
              </div>
            </div>
          )}

          {status?.connected && (
            <div className="space-y-4 pt-2 border-t border-border/50">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium text-fg-3">Active Zone:</span>
                  <select
                    aria-label="Cloudflare zone"
                    className="rounded-lg px-3 py-1.5 text-xs bg-surface-2 text-fg border border-border"
                    value={selectedZoneId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setSelectedZoneId(nextId);
                    }}
                  >
                    {zones.length === 0 && <option value="">No zones found</option>}
                    {zones.map((z) => (
                      <option key={z.id} value={z.id}>
                        {z.name} ({z.status})
                      </option>
                    ))}
                  </select>
                </div>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setTunnelError(null);
                    setTunnelResult(null);
                    setTunnelOpen(true);
                  }}
                >
                  + Create / Route Tunnel
                </Button>
              </div>
              <p className="text-xs text-fg-3">
                Account ID and Tunnel ID auto-detect on connect. Manage full DNS records, tunnel subdomain mappings, and live Cloudflare GraphQL traffic below.
              </p>
            </div>
          )}
        </Card>

        <Card className="p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold text-fg">cloudflared (this server)</h3>
            <Badge tone={cloudflaredInstalled ? "ok" : "warn"}>{cloudflaredInstalled ? "installed" : "not installed"}</Badge>
          </div>

          <div className="space-y-2 text-xs">
            <div className="flex justify-between">
              <span className="text-fg-3">Binary</span>
              <span className="font-medium text-fg">
                {cloudflaredInstalled ? status?.tools?.version || "installed" : "not installed"}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-fg-3">Service</span>
              <span className="font-medium text-fg">{status?.tools?.serviceActive ? "running" : "not running"}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-fg-3">Can write config</span>
              <span className="font-medium text-fg">{status?.tools?.canWrite ? "yes" : "check permissions"}</span>
            </div>
          </div>

          {!cloudflaredInstalled && (
            <div className="rounded-xl p-3.5 bg-surface-2/70 space-y-2.5 text-xs">
              <p className="text-fg-3">
                Tunnels can be created and routed at Cloudflare, but traffic only flows once <span className="font-mono text-fg">cloudflared</span> is installed:
              </p>
              <pre className="p-2.5 rounded-lg bg-black/40 text-[11px] font-mono text-fg overflow-x-auto whitespace-pre-wrap">
                {installCmds.join("\n")}
              </pre>
              <Button
                variant="ghost"
                onClick={() => {
                  void copyText(installCmds.join("\n"));
                  toast("Copied", "Install commands copied to clipboard", "ok");
                }}
              >
                Copy install commands
              </Button>
            </div>
          )}

          {status?.connected && (
            <div className="space-y-3 pt-2 border-t border-border/50">
              <p className="text-xs font-semibold text-fg">Shared Tunnel Configuration (for Admin &amp; Scoped Sub-Users)</p>
              <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] items-end">
                <Input
                  label="Cloudflare Account ID"
                  placeholder="32-char Account ID"
                  value={accountIdInput}
                  onChange={(e) => setAccountIdInput(e.target.value)}
                  className="font-mono text-xs"
                />
                <Input
                  label="Cloudflare Tunnel ID"
                  placeholder="UUID Tunnel ID"
                  value={tunnelIdInput}
                  onChange={(e) => setTunnelIdInput(e.target.value)}
                  className="font-mono text-xs"
                />
                <Button size="sm" variant="outline" loading={savingTunnelCfg} onClick={() => void handleSaveTunnelConfig()} className="h-10">
                  Save Tunnel IDs
                </Button>
              </div>
              {status.tunnelConfigured ? (
                <p className="text-[11px] text-fg-3">Account + Tunnel auto-detected/saved — scoped sub-users can map tunnel routes now. Blank fields are re-detected from the token on Save.</p>
              ) : (
                <div className="rounded-xl p-3 bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200/90 space-y-1">
                  <p className="font-semibold">Tunnel IDs not configured yet — scoped tunnel routes are blocked until these are set.</p>
                  {(status.discoveryErrors || []).map((e, i) => (
                    <p key={i}>• {e}</p>
                  ))}
                  {(!status.discoveryErrors || status.discoveryErrors.length === 0) && (
                    <p>Token ko Account:Read + Cloudflare Tunnel:Read/Edit permission do taaki IDs auto-detect hon, ya Account ID aur Tunnel ID manually daal kar “Save Tunnel IDs” dabao. Tunnel Cloudflare dashboard me pehle bana lo agar koi tunnel exist nahi karta.</p>
                  )}
                </div>
              )}
            </div>
          )}

          {configuredTunnels.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-border/50">
              <p className="text-xs font-semibold text-fg">Configured Tunnels</p>
              {configuredTunnels.map((t) => (
                <div key={t.id} className="rounded-lg p-2.5 bg-surface-2/60 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <p className="font-medium text-fg truncate">{t.name}</p>
                    <p className="text-fg-3 font-mono truncate">
                      {t.hostname || t.id} {t.service ? `→ ${t.service}` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      variant="ghost"
                      onClick={() => {
                        setTunnelIdInput(t.id);
                        if (status?.accountId) setAccountIdInput(status.accountId);
                        toast("Tunnel selected", `${t.name || t.id} — Save Tunnel IDs dabao taaki scoped routes is tunnel par map hon`, "info");
                      }}
                    >
                      Use
                    </Button>
                    <Button variant="ghost" onClick={() => void handleDeleteTunnel(t.id, t.name)}>
                      Delete
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {status?.connected && zones.length > 0 && (
        <>
          <CloudflareScopedPanel
            domain={zones.find((z) => z.id === selectedZoneId)?.name || zones[0]?.name}
            domains={zones.map((z) => z.name)}
            showDomainSelector
          />
          <CloudflareTrafficCard
            domain={zones.find((z) => z.id === selectedZoneId)?.name || zones[0]?.name}
            domains={zones.map((z) => z.name)}
          />
        </>
      )}

      <Modal
        open={connectOpen}
        onClose={() => {
          if (!submittingToken) setConnectOpen(false);
        }}
        title="Connect Cloudflare Account"
      >
        <form onSubmit={handleSaveToken} className="space-y-4">
          <p className="text-xs text-fg-3">
            Paste a Cloudflare API token with <span className="font-mono text-fg">Zone:Read</span>,{" "}
            <span className="font-mono text-fg">DNS:Edit</span>,{" "}
            <span className="font-mono text-fg">Cloudflare Tunnel:Edit</span>, and{" "}
            <span className="font-mono text-fg">Analytics:Read</span> (traffic monitoring). Account ID / Tunnel ID auto-detect from the token when it has Account/Tunnel read access.
          </p>

          <Input
            label="Cloudflare API Token"
            type="password"
            placeholder="Paste token here..."
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            required
          />
          <Input
            label="Account ID (optional — needed for Tunnel routes)"
            placeholder="e.g. 9f1a2b3c4d..."
            value={accountIdInput}
            onChange={(e) => setAccountIdInput(e.target.value)}
            className="font-mono text-xs"
          />
          <Input
            label="Tunnel ID (optional — needed for Tunnel routes)"
            placeholder="e.g. xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
            value={tunnelIdInput}
            onChange={(e) => setTunnelIdInput(e.target.value)}
            className="font-mono text-xs"
          />

          {tokenError && (
            <div className="rounded-xl p-3 bg-red-500/10 border border-red-500/30 text-xs text-red-300 space-y-1">
              <p className="font-medium">{tokenError}</p>
              {tokenHints.map((h, i) => (
                <p key={i} className="text-red-200/80">
                  • {h}
                </p>
              ))}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="ghost"
              disabled={submittingToken}
              onClick={() => setConnectOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={submittingToken}>
              {submittingToken ? "Verifying..." : "Save & Verify"}
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={tunnelOpen}
        onClose={() => {
          if (!creatingTunnel) setTunnelOpen(false);
        }}
        title="Create Cloudflare Tunnel"
      >
        <form onSubmit={handleCreateTunnel} className="space-y-4">
          <Input
            label="Tunnel Name (optional)"
            placeholder="e.g. horaki-panel"
            value={tunnelName}
            onChange={(e) => setTunnelName(e.target.value)}
          />
          <Input
            label="Public Hostname"
            placeholder="e.g. panel.example.com"
            value={tunnelHostname}
            onChange={(e) => setTunnelHostname(e.target.value)}
            required
          />
          <Input
            label="Local Loopback Service"
            placeholder="http://127.0.0.1:8091"
            value={tunnelService}
            onChange={(e) => setTunnelService(e.target.value)}
            required
          />

          {tunnelError && (
            <div className="rounded-xl p-3 bg-red-500/10 border border-red-500/30 text-xs text-red-300">
              {tunnelError}
            </div>
          )}

          {tunnelResult && (
            <div className="rounded-xl p-3 bg-emerald-500/10 border border-emerald-500/30 text-xs text-fg space-y-2">
              {tunnelResult.note && <p>{tunnelResult.note}</p>}
              {Array.isArray(tunnelResult.steps) && tunnelResult.steps.length > 0 && (
                <ul className="list-disc pl-4 text-fg-3 space-y-0.5">
                  {tunnelResult.steps.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ul>
              )}
              {tunnelResult.config && (
                <pre className="p-2 rounded bg-black/40 text-[11px] font-mono overflow-x-auto">
                  {tunnelResult.config}
                </pre>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="ghost"
              disabled={creatingTunnel}
              onClick={() => setTunnelOpen(false)}
            >
              Close
            </Button>
            <Button type="submit" disabled={creatingTunnel}>
              {creatingTunnel ? "Creating..." : "Create Tunnel"}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

export default CloudflarePage;
