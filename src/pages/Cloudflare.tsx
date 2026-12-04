import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle, Check, Cloud, CloudOff, ExternalLink, Globe, KeyRound,
  Loader2, Lock, Network, Play, Plus, RefreshCw, Route, ShieldCheck, Terminal, Trash2, Unplug, Zap,
} from "lucide-react";
import { usePanel } from "../store";
import type {
  CloudflareDnsRecord, CloudflareStatus, CloudflareTunnel, CloudflareTunnelRunResult, CloudflareZone, ProxyState,
} from "../types";
import { ApiError, apiFetch, errorHints, errorMessage } from "../utils/api";
import {
  Badge, Button, Card, CardHeader, ConfirmModal, CopyButton, EmptyState, Field, IconBtn, Input, KV, Modal,
  PageHeader, PasswordInput, Select, Td, Th, Toggle, type Tone,
} from "../components/ui";

/* ─────────────────────────── helpers ─────────────────────────── */

const tokenLooksPlausible = (value: string) => /^[A-Za-z0-9_-]{20,200}$/.test(value.trim());

/** A cancelled request is not an error to show the user. */
const isAborted = (err: unknown) => err instanceof ApiError && err.aborted;

const zoneStatusTone = (status: string): Tone =>
  status === "active" ? "ok" : status === "pending" ? "warn" : status === "moved" ? "bad" : "neutral";

const recordTypeTone = (type: string): Tone =>
  type === "A" || type === "AAAA" ? "accent" : type === "CNAME" ? "info" : "neutral";

const TTL_OPTIONS = [
  { value: "1", label: "Auto" },
  { value: "60", label: "1 min" },
  { value: "300", label: "5 min" },
  { value: "3600", label: "1 hour" },
  { value: "86400", label: "1 day" },
];

const RECORD_TYPES = ["A", "AAAA", "CNAME", "TXT", "MX"].map((value) => ({ value, label: value }));

/**
 * A copy button for a command/string.
 *
 * This used to be a local component called `Copy` that rendered
 * `<IconBtn icon={Copy} … />`. The function declaration shadows the lucide icon
 * of the same name, so `icon={Copy}` was the component *itself* — rendering it
 * recursed forever: React kept rendering the component inside itself until the
 * tab died with "Aw, Snap! / Out of memory" (measured: ~1.9 GB in 28 s).
 * TypeScript cannot catch it — a component and an icon are the same type.
 * The shared CopyButton does the work now, so no icon is passed by a name this
 * file also declares; `render-recursion.test.mjs` guards the pattern.
 */
function Copy({ text, label = "Copy" }: { text: string; label?: string }) {
  return <CopyButton text={text} size="sm" label={label} className="shrink-0" />;
}

/* ════════════════════════════ Cloudflare page ════════════════════════════ */

type Tab = "dns" | "tunnels" | "account";

export function CloudflarePage() {
  const p = usePanel();
  const [status, setStatus] = useState<CloudflareStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("dns");
  const [tokenOpen, setTokenOpen] = useState(false);
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [verifying, setVerifying] = useState(false);

  // One in-flight request at a time. A second Refresh click cancels the first
  // instead of stacking two slow round-trips; leaving the page cancels both, so
  // an unreachable API can never leave state updates queued against a dead tree.
  const inflight = useRef<AbortController | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      inflight.current?.abort();
      inflight.current = null;
    };
  }, []);

  const load = useCallback(async (quiet = false) => {
    inflight.current?.abort();
    const controller = new AbortController();
    inflight.current = controller;
    if (!quiet) setLoading(true);
    try {
      const data = await apiFetch<CloudflareStatus>("/api/cloudflare", { signal: controller.signal });
      if (!alive.current || controller.signal.aborted) return;
      setStatus(data);
      setLoadError(null);
    } catch (err) {
      if (!alive.current || controller.signal.aborted || isAborted(err)) return;
      setLoadError(errorMessage(err, "Could not read Cloudflare state"));
    } finally {
      if (inflight.current === controller) {
        inflight.current = null;
        if (alive.current) setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const verify = async () => {
    setVerifying(true);
    try {
      const res = await apiFetch<{ ok: boolean; zoneError?: string }>("/api/cloudflare/verify", { method: "POST", timeoutMs: 45_000 });
      p.toast("Token is valid", res.zoneError ? `Zones could not be listed: ${res.zoneError}` : "Cloudflare accepted the token", res.zoneError ? "warn" : "ok");
      await load(true);
    } catch (err) {
      if (isAborted(err)) return;
      p.toast("Token check failed", errorMessage(err), "bad");
    } finally {
      if (alive.current) setVerifying(false);
    }
  };

  const disconnect = async () => {
    try {
      await apiFetch("/api/cloudflare/token", { method: "DELETE", timeoutMs: 30_000 });
      p.toast("Cloudflare disconnected", "The token file was removed; nothing on Cloudflare was deleted", "info");
      setDisconnectOpen(false);
      await load(true);
    } catch (err) {
      if (isAborted(err)) return;
      p.toast("Could not disconnect", errorMessage(err), "bad");
    }
  };

  const zones = status?.zones ?? [];
  const tunnels = status?.tunnels ?? [];
  const connected = status?.connected === true;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Network"
        title="Cloudflare"
        subtitle="Your own Cloudflare account: CDN proxy per DNS record, and Tunnels for servers that have no public IP (NAT / LXD)."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" icon={RefreshCw} loading={loading} onClick={() => load()}>
              Refresh
            </Button>
            {connected ? (
              <>
                <Button variant="outline" icon={ShieldCheck} loading={verifying} onClick={verify}>
                  Test token
                </Button>
                <Button variant="ghost" icon={Unplug} onClick={() => setDisconnectOpen(true)}>
                  Disconnect
                </Button>
              </>
            ) : (
              <Button icon={KeyRound} onClick={() => setTokenOpen(true)}>
                Connect account
              </Button>
            )}
          </div>
        }
      />

      {loadError && (
        <Card className="p-4 border-bad/40 bg-bad/8">
          <div className="flex items-start gap-3">
            <AlertTriangle className="h-4 w-4 text-bad mt-0.5 shrink-0" />
            <div className="min-w-0">
              <p className="text-sm font-medium text-fg">Could not read Cloudflare state</p>
              <p className="text-xs text-fg-2 mt-1 break-words">{loadError}</p>
            </div>
          </div>
        </Card>
      )}

      {/* Account / token summary */}
      <div className="grid gap-4 lg:grid-cols-3 anim-fade-up">
        <Card className="p-5 lg:col-span-2">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-start gap-3 min-w-0">
              <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ${connected ? "bg-accent/12 text-accent" : "bg-hover text-fg-3"}`}>
                {connected ? <Cloud className="h-5 w-5" /> : <CloudOff className="h-5 w-5" />}
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-fg">
                  {connected ? status?.account?.name || "Cloudflare account connected" : "No Cloudflare account connected"}
                </p>
                <p className="text-xs text-fg-3 mt-0.5">
                  {connected
                    ? `Token ${status?.tokenMask} · stored in ${status?.tokenPath}`
                    : "Add an API token with Zone:Read, DNS:Edit and Cloudflare Tunnel:Edit."}
                </p>
                {connected && status?.verifyError && (
                  <p className="mt-2 text-[11.5px] text-warn flex items-start gap-1.5">
                    <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                    <span className="break-words">{status.verifyError}</span>
                  </p>
                )}
              </div>
            </div>
            {connected ? (
              <Badge tone="ok" dot>
                token active
              </Badge>
            ) : (
              <Badge tone="neutral">not configured</Badge>
            )}
          </div>

          {!connected && (
            <ol className="mt-4 grid gap-2 text-[11.5px] text-fg-2 sm:grid-cols-3">
              {[
                "Cloudflare → My Profile → API Tokens → Create Token",
                "Permissions: Zone:Read, Zone:DNS:Edit, Account:Cloudflare Tunnel:Edit",
                "Paste it here — it stays on the server, never in the browser",
              ].map((line, index) => (
                <li key={line} className="rounded-lg border border-line bg-field px-3 py-2 flex gap-2">
                  <span className="font-mono text-fg-3">{index + 1}.</span>
                  <span>{line}</span>
                </li>
              ))}
            </ol>
          )}
        </Card>

        <Card className="p-5">
          <p className="text-xs font-semibold text-fg-2 mb-3 flex items-center gap-2">
            <Terminal className="h-3.5 w-3.5" /> cloudflared (this server)
          </p>
          <div className="space-y-1.5">
            <KV k="Binary" v={status?.tools.cloudflared ? `installed ${status.tools.version ?? ""}` : "not installed"} mono={!!status?.tools.cloudflared} />
            <KV k="Service" v={status?.tools.serviceActive ? "running" : "not running"} />
            <KV k="Can write config" v={status?.tools.canWrite ? "yes (root)" : "no — API is not root"} />
          </div>
          {!status?.tools.cloudflared && status?.tools.install && (
            <div className="mt-3 rounded-lg border border-warn/30 bg-warn/8 p-3">
              <p className="text-[11px] text-fg-2 flex items-start gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5 text-warn mt-0.5 shrink-0" />
                Tunnels can be created and routed at Cloudflare, but no traffic flows until cloudflared is installed.
              </p>
              <div className="mt-2 space-y-1">
                {status.tools.install.commands.map((command) => (
                  <div key={command} className="flex items-center gap-1">
                    <code className="flex-1 text-[10.5px] font-mono text-fg-2 break-all">{command}</code>
                    <Copy text={command} label="Copy install command" />
                  </div>
                ))}
              </div>
            </div>
          )}
        </Card>
      </div>

      {connected && !loading && (
        <>
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: "dns", label: `DNS & CDN proxy`, count: zones.length },
                { id: "tunnels", label: "Tunnels", count: tunnels.length },
                { id: "account", label: "Account & scopes" },
              ] as { id: Tab; label: string; count?: number }[]
            ).map((item) => (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className={`rounded-lg px-3 h-9 text-xs font-medium transition ${
                  tab === item.id ? "bg-accent text-white" : "text-fg-2 hover:text-fg hover:bg-hover"
                }`}
              >
                {item.label}
                {item.count !== undefined && <span className="ml-1.5 text-[10px] opacity-80 tabular">{item.count}</span>}
              </button>
            ))}
          </div>

          {tab === "dns" && <DnsTab zones={zones} />}
          {tab === "tunnels" && <TunnelsTab status={status} onChanged={() => load(true)} />}
          {tab === "account" && <AccountTab status={status} />}
        </>
      )}

      {connected && loading && (
        <Card className="p-10 text-center">
          <Loader2 className="h-5 w-5 animate-spin text-accent mx-auto" />
          <p className="text-xs text-fg-3 mt-2">Reading zones from Cloudflare…</p>
        </Card>
      )}

      <ConnectTokenModal
        open={tokenOpen}
        onClose={() => setTokenOpen(false)}
        onConnected={async () => {
          setTokenOpen(false);
          await load();
          setTab("dns");
        }}
      />
      <ConfirmModal
        open={disconnectOpen}
        onClose={() => setDisconnectOpen(false)}
        onConfirm={disconnect}
        title="Disconnect Cloudflare?"
        description="The API token is deleted from this server. Zones, DNS records and tunnels on Cloudflare itself are not changed."
        confirmLabel="Disconnect"
      />
    </div>
  );
}

/* ─────────────────────────── connect modal ─────────────────────────── */

function ConnectTokenModal({ open, onClose, onConnected }: { open: boolean; onClose: () => void; onConnected: () => void }) {
  const p = usePanel();
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [hints, setHints] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  // Clear the field whenever the dialog opens, and cancel whatever was in
  // flight when it closes — the token check can take seconds on a slow link.
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!open) return;
    setToken("");
    setError(null);
    setHints([]);
    setBusy(false);
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [open]);

  const submit = async () => {
    setError(null);
    setHints([]);
    if (!tokenLooksPlausible(token)) {
      setError("That does not look like a Cloudflare API token — they are 40 characters of letters, digits, - and _.");
      return;
    }
    setBusy(true);
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const res = await apiFetch<{ zoneCount: number; account: { name: string } | null; warning?: string }>("/api/cloudflare/token", {
        method: "POST",
        body: JSON.stringify({ token }),
        signal: controller.signal,
        // Cloudflare verification is one round-trip; 45 s is generous and still
        // bounded, so the button can never spin forever on an unreachable API.
        timeoutMs: 45_000,
      });
      p.toast(
        "Cloudflare connected",
        res.warning || `${res.zoneCount} zone${res.zoneCount === 1 ? "" : "s"} visible${res.account ? ` in ${res.account.name}` : ""}`,
        res.warning ? "warn" : "ok"
      );
      onConnected();
    } catch (err) {
      if (isAborted(err)) return;
      setError(errorMessage(err, "Cloudflare rejected the token"));
      setHints(errorHints(err));
      if (/invalid|revoked|401/i.test(errorMessage(err))) setToken("");
    } finally {
      if (request.current === controller) request.current = null;
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Connect a Cloudflare account"
      description="The token is verified before it is stored, and never sent back to the browser."
      icon={Cloud}
      size="md"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={ShieldCheck} loading={busy} disabled={!token.trim()} onClick={submit}>
            Verify &amp; save
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <Field
          label="API token"
          hint="Cloudflare → My Profile → API Tokens → Create Token → “Edit zone DNS” + “Cloudflare Tunnel”."
          error={error ?? undefined}
        >
          <PasswordInput value={token} onChange={setToken} placeholder="paste the token" autoComplete="off" />
        </Field>

        {hints.length > 0 && (
          <ul className="space-y-1">
            {hints.map((hint) => (
              <li key={hint} className="text-[11.5px] text-fg-2 flex items-start gap-2">
                <AlertTriangle className="h-3.5 w-3.5 text-warn mt-0.5 shrink-0" />
                <span>{hint}</span>
              </li>
            ))}
          </ul>
        )}

        <div className="rounded-xl border border-line bg-field p-3">
          <p className="text-[11px] font-medium text-fg-2 mb-2">Scopes this panel uses</p>
          <ul className="space-y-1">
            {[
              { scope: "Zone", permission: "Zone: Read", why: "list zones" },
              { scope: "Zone", permission: "DNS: Edit", why: "read records, toggle the proxy" },
              { scope: "Account", permission: "Cloudflare Tunnel: Edit", why: "create and delete tunnels" },
            ].map((row) => (
              <li key={row.permission} className="text-[11px] text-fg-3 flex items-baseline gap-2">
                <span className="font-mono text-fg-2">{row.permission}</span>
                <span>— {row.why}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[10.5px] text-fg-3 flex items-start gap-1.5">
            <Lock className="h-3 w-3 mt-0.5 shrink-0" />
            Stored as /etc/horeki/cloudflare-token (0600). API responses only ever contain a masked form.
          </p>
        </div>
      </div>
    </Modal>
  );
}

/* ─────────────────────────── DNS + proxy ─────────────────────────── */

function DnsTab({ zones }: { zones: CloudflareZone[] }) {
  const p = usePanel();
  const [zoneId, setZoneId] = useState(zones[0]?.id ?? "");
  const [records, setRecords] = useState<CloudflareDnsRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toggling, setToggling] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [del, setDel] = useState<CloudflareDnsRecord | null>(null);
  const [filter, setFilter] = useState("");

  useEffect(() => {
    if (!zoneId && zones[0]) setZoneId(zones[0].id);
  }, [zones, zoneId]);

  // Switching zones quickly used to leave two fetches racing; the slower one
  // won and the table showed the previous zone's records. Abort + a generation
  // counter make the last click authoritative.
  const request = useRef<AbortController | null>(null);
  const generation = useRef(0);
  useEffect(
    () => () => {
      request.current?.abort();
      request.current = null;
    },
    []
  );

  const load = useCallback(async (id: string, quiet = false) => {
    if (!id) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const mine = ++generation.current;
    if (!quiet) setLoading(true);
    try {
      const res = await apiFetch<{ records: CloudflareDnsRecord[] }>(`/api/cloudflare/zones/${id}/records`, { signal: controller.signal });
      if (mine !== generation.current || controller.signal.aborted) return;
      setRecords(res.records);
      setError(null);
    } catch (err) {
      if (mine !== generation.current || controller.signal.aborted || isAborted(err)) return;
      setError(errorMessage(err, "Could not list DNS records"));
    } finally {
      if (mine === generation.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(zoneId);
  }, [zoneId, load]);

  const toggle = async (record: CloudflareDnsRecord) => {
    const next = !record.proxied;
    setToggling(record.id);
    try {
      const res = await apiFetch<{ record: CloudflareDnsRecord; to: ProxyState; note: string }>(
        `/api/cloudflare/zones/${record.zoneId ?? zoneId}/records/${record.id}/proxy`,
        { method: "POST", body: JSON.stringify({ proxied: next }), timeoutMs: 45_000 }
      );
      setRecords((list) => list.map((item) => (item.id === record.id ? res.record : item)));
      p.toast(`${record.name} → ${res.to.label}`, res.note, next ? "ok" : "info");
      p.addActivity(`${record.name} proxy ${next ? "enabled" : "disabled"}`, next ? "ok" : "info");
    } catch (err) {
      if (isAborted(err)) return;
      p.toast("Proxy change failed", errorMessage(err), "bad");
      await load(zoneId, true);
    } finally {
      setToggling(null);
    }
  };

  const remove = async () => {
    if (!del) return;
    try {
      await apiFetch(`/api/cloudflare/zones/${del.zoneId ?? zoneId}/records/${del.id}`, { method: "DELETE", timeoutMs: 45_000 });
      p.toast(`${del.name} deleted`, "Cached answers may live until the TTL expires", "info");
      setDel(null);
      await load(zoneId, true);
    } catch (err) {
      if (isAborted(err)) return;
      p.toast("Delete failed", errorMessage(err), "bad");
      setDel(null);
    }
  };

  const zone = zones.find((item) => item.id === zoneId);
  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return records;
    return records.filter((record) => `${record.name} ${record.type} ${record.content}`.toLowerCase().includes(q));
  }, [records, filter]);
  const proxiedCount = records.filter((record) => record.proxied).length;

  if (!zones.length) {
    return (
      <Card className="p-2">
        <EmptyState
          icon={Globe}
          title="No zones visible to this token"
          description="The token must have Zone:Read, and the domain must already be added to this Cloudflare account."
        />
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <Card className="anim-fade-up">
        <CardHeader
          title="DNS records & CDN proxy"
          subtitle={`${records.length} records · ${proxiedCount} proxied through Cloudflare`}
          icon={Globe}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <Select
                h="sm"
                value={zoneId}
                onChange={setZoneId}
                options={zones.map((item) => ({ value: item.id, label: item.name }))}
                className="w-52"
              />
              <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter records…" className="h-8 w-40 text-xs" />
              <IconBtn icon={RefreshCw} label="Reload records" className="h-8 w-8" onClick={() => load(zoneId)} />
              <Button size="sm" icon={Plus} onClick={() => setAddOpen(true)}>
                Add record
              </Button>
            </div>
          }
        />

        {zone && (
          <div className="px-5 pb-2 flex flex-wrap items-center gap-2 text-[11px] text-fg-3">
            <Badge tone={zoneStatusTone(zone.status)} dot>
              {zone.status}
            </Badge>
            <span className="font-mono">{zone.name}</span>
            {zone.plan && <span>· plan {zone.plan}</span>}
            {zone.paused && <Badge tone="warn">paused</Badge>}
            {zone.developmentMode && <Badge tone="info">dev mode</Badge>}
            {zone.nameServers.length > 0 && <span className="truncate">· NS {zone.nameServers.join(", ")}</span>}
          </div>
        )}

        {error && (
          <div className="mx-5 mb-3 rounded-lg border border-bad/30 bg-bad/8 px-3 py-2 text-[11.5px] text-fg-2 flex items-start gap-2">
            <AlertTriangle className="h-3.5 w-3.5 text-bad mt-0.5 shrink-0" />
            <span className="break-words">{error}</span>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] table-fixed">
            <thead>
              <tr>
                <Th className="w-[26%]">Name</Th>
                <Th className="w-[9%]">Type</Th>
                <Th>Content</Th>
                <Th className="w-[9%]">TTL</Th>
                <Th className="w-[16%]">CDN</Th>
                <Th className="w-[14%] text-right">Actions</Th>
              </tr>
            </thead>
            <tbody>
              {visible.map((record) => (
                <tr key={record.id} className="hover:bg-hover/60 transition">
                  <Td>
                    <p className="text-sm text-fg font-mono truncate" title={record.name}>
                      {record.name}
                    </p>
                  </Td>
                  <Td>
                    <Badge tone={recordTypeTone(record.type)}>{record.type}</Badge>
                  </Td>
                  <Td>
                    <span className="block font-mono text-xs text-fg-2 truncate" title={record.content || undefined}>
                      {record.content || "—"}
                    </span>
                    {record.comments && <p className="text-[10.5px] text-fg-3 mt-0.5 truncate">{record.comments}</p>}
                  </Td>
                  <Td className="text-xs text-fg-3 tabular">{record.ttl === 1 ? "auto" : `${record.ttl}s`}</Td>
                  <Td>
                    {record.proxiable ? (
                      <div className="flex items-center gap-2">
                        <Toggle
                          size="sm"
                          checked={record.proxied}
                          onChange={() => toggle(record)}
                          disabled={toggling === record.id}
                          label={record.proxied ? "Proxied" : "DNS only"}
                        />
                        {toggling === record.id && <Loader2 className="h-3.5 w-3.5 animate-spin text-fg-3" />}
                      </div>
                    ) : (
                      <Badge tone="neutral">not proxyable</Badge>
                    )}
                  </Td>
                  <Td>
                    <div className="flex items-center justify-end gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => window.open(`https://dash.cloudflare.com/${zoneId}/dns/records?search=${encodeURIComponent(record.name)}`, "_blank")}
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </Button>
                      <IconBtn
                        icon={Trash2}
                        label="Delete record"
                        className="h-8 w-8 text-fg-3 hover:text-bad"
                        onClick={() => setDel(record)}
                      />
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
          {visible.length === 0 && !loading && (
            <EmptyState compact icon={Globe} title={records.length ? "No records match" : "No DNS records yet"} description={records.length ? "Clear the filter to see everything." : "Add an A/CNAME record for this zone."} className="m-4" />
          )}
          {loading && (
            <div className="p-6 text-center">
              <Loader2 className="h-5 w-5 animate-spin text-accent mx-auto" />
            </div>
          )}
        </div>
      </Card>

      <Card className="p-4 bg-field/40">
        <div className="flex items-start gap-3">
          <Zap className="h-4 w-4 text-accent mt-0.5 shrink-0" />
          <div className="text-[11.5px] text-fg-2 space-y-1">
            <p className="text-fg font-medium">What the proxy toggle actually does</p>
            <p>
              <b>Proxied</b> sends the record's traffic through Cloudflare: CDN caching, TLS at the edge and your WAF rules apply, and the origin sees
              Cloudflare IPs. <b>DNS only</b> hands browsers the origin address directly, so the origin must serve its own certificate.
            </p>
            <p className="text-fg-3">
              Only A, AAAA and CNAME records can be proxied. A record that routes a Cloudflare Tunnel stays proxied — turning it off breaks the tunnel,
              so the panel refuses it.
            </p>
          </div>
        </div>
      </Card>

      <AddRecordModal
        open={addOpen}
        zoneId={zoneId}
        zoneName={zone?.name ?? ""}
        onClose={() => setAddOpen(false)}
        onCreated={async () => {
          setAddOpen(false);
          await load(zoneId, true);
        }}
      />
      <ConfirmModal
        open={!!del}
        onClose={() => setDel(null)}
        onConfirm={remove}
        title={`Delete ${del?.name ?? "record"}?`}
        description={
          del
            ? `${del.type} → ${del.content}. Resolvers keep the old answer until the TTL (${del.ttl === 1 ? "auto" : `${del.ttl}s`}) expires.`
            : ""
        }
      />
    </div>
  );
}

function AddRecordModal({
  open,
  zoneId,
  zoneName,
  onClose,
  onCreated,
}: {
  open: boolean;
  zoneId: string;
  zoneName: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const p = usePanel();
  const [type, setType] = useState("A");
  const [name, setName] = useState("");
  const [content, setContent] = useState("");
  const [ttl, setTtl] = useState("1");
  const [proxied, setProxied] = useState(false);
  const [priority, setPriority] = useState("10");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setType("A");
      setName(zoneName ? `www.${zoneName}` : "");
      setContent("");
      setTtl("1");
      setProxied(false);
      setError(null);
    }
  }, [open, zoneName]);

  const proxyable = ["A", "AAAA", "CNAME"].includes(type);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ record: CloudflareDnsRecord }>(`/api/cloudflare/zones/${zoneId}/records`, {
        method: "POST",
        timeoutMs: 45_000,
        body: JSON.stringify({
          name,
          type,
          content,
          ttl: Number(ttl),
          proxied: proxyable && proxied,
          priority: type === "MX" ? Number(priority) : undefined,
        }),
      });
      p.toast(`${res.record.name} created`, `${res.record.type} → ${res.record.content}${res.record.proxied ? " (proxied)" : ""}`, "ok");
      onCreated();
    } catch (err) {
      if (isAborted(err)) return;
      setError(errorMessage(err, "Could not create the record"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add a DNS record"
      description={zoneName ? `Zone ${zoneName} — changes are applied live at Cloudflare.` : undefined}
      icon={Plus}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={Check} loading={busy} disabled={!name.trim() || !content.trim()} onClick={submit}>
            Create record
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Type">
            <Select value={type} onChange={setType} options={RECORD_TYPES} />
          </Field>
          <Field label="TTL">
            <Select value={ttl} onChange={setTtl} options={TTL_OPTIONS} />
          </Field>
        </div>
        <Field label="Name" hint="Full hostname, e.g. www.example.com or example.com">
          <Input value={name} onChange={(e) => setName(e.target.value)} className="font-mono text-xs" placeholder="www.example.com" />
        </Field>
        <Field
          label={type === "MX" ? "Mail server" : type === "TXT" ? "Value" : "Points to"}
          hint={type === "A" ? "IPv4 address" : type === "AAAA" ? "IPv6 address" : type === "CNAME" ? "Target hostname" : undefined}
        >
          <Input value={content} onChange={(e) => setContent(e.target.value)} className="font-mono text-xs" />
        </Field>
        {type === "MX" && (
          <Field label="Priority">
            <Input value={priority} onChange={(e) => setPriority(e.target.value)} type="number" min={0} max={65535} />
          </Field>
        )}
        <div className="rounded-xl border border-line bg-field px-4 py-3">
          <Toggle
            checked={proxyable && proxied}
            onChange={setProxied}
            disabled={!proxyable}
            label="Proxy through Cloudflare (orange cloud)"
            description={proxyable ? "Caches and terminates TLS at the edge; the origin sees Cloudflare IPs." : `${type} records cannot be proxied.`}
          />
        </div>
        {error && (
          <p className="text-[11.5px] text-bad flex items-start gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
            <span className="break-words">{error}</span>
          </p>
        )}
      </div>
    </Modal>
  );
}

/* ─────────────────────────── tunnels ─────────────────────────── */

function TunnelsTab({ status, onChanged }: { status: CloudflareStatus | null; onChanged: () => void }) {
  const p = usePanel();
  const [tunnels, setTunnels] = useState<CloudflareTunnel[]>(status?.local.tunnels ?? []);
  const [configured, setConfigured] = useState(status?.tunnels ?? []);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [del, setDel] = useState<CloudflareTunnel | null>(null);
  const [detail, setDetail] = useState<CloudflareTunnelRunResult | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const request = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      request.current?.abort();
      request.current = null;
    },
    []
  );

  const load = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const res = await apiFetch<{ tunnels: CloudflareTunnel[]; configured: typeof configured; local: { hint: string | null } }>(
        "/api/cloudflare/tunnels",
        { signal: controller.signal }
      );
      if (controller.signal.aborted) return;
      setTunnels(res.tunnels);
      setConfigured(res.configured || []);
      setError(res.local?.hint ?? null);
    } catch (err) {
      if (controller.signal.aborted || isAborted(err)) return;
      setError(errorMessage(err, "Could not list tunnels"));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const restart = async (tunnel: CloudflareTunnel) => {
    setBusy(tunnel.id);
    try {
      await apiFetch(`/api/cloudflare/tunnels/${tunnel.id}/restart`, { method: "POST", timeoutMs: 60_000 });
      p.toast(`${tunnel.name} restarted`, "systemd restarted the tunnel unit", "ok");
      await load();
    } catch (err) {
      if (isAborted(err)) return;
      p.toast("Restart failed", errorMessage(err), "bad");
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!del) return;
    setBusy(del.id);
    try {
      const res = await apiFetch<{ steps: string[] }>(`/api/cloudflare/tunnels/${del.id}`, { method: "DELETE", timeoutMs: 60_000 });
      p.toast(`${del.name} deleted`, res.steps?.join(" · ") || "Tunnel removed", "info");
      setDel(null);
      await load();
      onChanged();
    } catch (err) {
      if (isAborted(err)) return;
      p.toast("Could not delete the tunnel", errorMessage(err), "bad");
    } finally {
      setBusy(null);
    }
  };

  const explainNat = (
    <div className="rounded-xl border border-info/30 bg-info/8 p-3 flex items-start gap-2.5">
      <Network className="h-4 w-4 text-info mt-0.5 shrink-0" />
      <div className="text-[11.5px] text-fg-2 space-y-1">
        <p className="text-fg font-medium">Why this exists on a NAT box</p>
        <p>
          A container on a private LXD address has no route from the internet, so port 80/443 forwards and DNS A records point at nothing. A tunnel makes
          an <b>outbound</b> connection from this server to Cloudflare's edge, and Cloudflare then serves the hostname publicly. No port forward, no static IP.
        </p>
      </div>
    </div>
  );

  return (
    <div className="space-y-4">
      {explainNat}

      {error && (
        <div className="rounded-xl border border-warn/30 bg-warn/8 px-3 py-2 text-[11.5px] text-fg-2 flex items-start gap-2">
          <AlertTriangle className="h-3.5 w-3.5 text-warn mt-0.5 shrink-0" />
          <span className="break-words">{error}</span>
        </div>
      )}

      <Card>
        <CardHeader
          title="Cloudflare Tunnels"
          subtitle={`${tunnels.length} tunnel${tunnels.length === 1 ? "" : "s"} in this account · cloudflared ${status?.tools.version ?? (status?.tools.cloudflared ? "installed" : "missing")}`}
          icon={Route}
          actions={
            <div className="flex items-center gap-2">
              <IconBtn icon={RefreshCw} label="Reload tunnels" className="h-8 w-8" onClick={load} />
              <Button size="sm" icon={Plus} onClick={() => setCreateOpen(true)}>
                Create tunnel
              </Button>
            </div>
          }
        />

        {loading ? (
          <div className="p-8 text-center">
            <Loader2 className="h-5 w-5 animate-spin text-accent mx-auto" />
          </div>
        ) : tunnels.length === 0 ? (
          <EmptyState
            icon={Route}
            title="No tunnels yet"
            description="Create one to expose a local port — the panel can write the cloudflared config and systemd unit for you."
            action={
              <Button size="sm" icon={Plus} onClick={() => setCreateOpen(true)}>
                Create tunnel
              </Button>
            }
            className="m-4"
          />
        ) : (
          <div className="divide-y divide-line">
            {tunnels.map((tunnel) => {
              const local = configured.find((item) => item.id === tunnel.id);
              const health = tunnel.health;
              return (
                <div key={tunnel.id} className="px-5 py-4 flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex items-start gap-3">
                    <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${health?.tone === "ok" ? "bg-ok/12 text-ok" : health?.tone === "bad" ? "bg-bad/12 text-bad" : "bg-hover text-fg-3"}`}>
                      <Route className="h-4 w-4" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-fg flex flex-wrap items-center gap-2">
                        {tunnel.name}
                        <Badge tone={health?.tone ?? "neutral"} dot pulse={health?.tone === "ok"}>
                          {health?.label ?? tunnel.status}
                        </Badge>
                        {!status?.tools.cloudflared && <Badge tone="warn">cloudflared missing</Badge>}
                      </p>
                      {local ? (
                        <p className="text-[11px] text-fg-3 mt-1 space-x-3">
                          <span className="font-mono">{local.hostname}</span>
                          <span>→</span>
                          <span className="font-mono">{local.service}</span>
                          {local.unitName && <span className="text-fg-3">· {local.unitName}</span>}
                        </p>
                      ) : (
                        <p className="text-[11px] text-fg-3 mt-1">
                          Created outside Horeki — the panel does not know its hostname or unit.{" "}
                          <span className="font-mono">{tunnel.id.slice(0, 8)}…</span>
                        </p>
                      )}
                      {local?.configPath && (
                        <p className="text-[10.5px] text-fg-4 mt-1 font-mono truncate">{local.configPath}</p>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1">
                    {local && (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            setDetail({
                              ok: true,
                              tunnel,
                              dns: { hostname: local.hostname, recordId: null, target: "" },
                              steps: [
                                `hostname: ${local.hostname}`,
                                `service:  ${local.service}`,
                                local.unitName ? `unit:     ${local.unitName}` : "unit: not created by Horeki",
                                local.configPath ? `config:   ${local.configPath}` : "",
                              ].filter(Boolean),
                              note: "This is the route the panel created. Traffic flows when the tunnel shows Connected.",
                            })
                          }
                        >
                          Details
                        </Button>
                        <IconBtn
                          icon={Play}
                          label="Restart tunnel"
                          className="h-8 w-8"
                          onClick={() => restart(tunnel)}
                        />
                      </>
                    )}
                    <IconBtn
                      icon={Trash2}
                      label="Delete tunnel"
                      className="h-8 w-8 text-fg-3 hover:text-bad"
                      onClick={() => setDel(tunnel)}
                    />
                    {busy === tunnel.id && <Loader2 className="h-4 w-4 animate-spin text-fg-3" />}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <CreateTunnelModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        toolsInstalled={status?.tools.cloudflared === true}
        onCreated={async (result) => {
          setCreateOpen(false);
          setDetail(result);
          await load();
          onChanged();
        }}
      />

      <Modal
        open={!!detail}
        onClose={() => setDetail(null)}
        title={detail?.ok ? "Tunnel route" : "Tunnel creation failed"}
        description={detail?.tunnel?.name}
        icon={detail?.ok ? Route : AlertTriangle}
        size="lg"
        footer={
          <div className="flex justify-end">
            <Button variant="ghost" onClick={() => setDetail(null)}>
              Close
            </Button>
          </div>
        }
      >
        {detail && (
          <div className="space-y-3">
            {detail.error && (
              <p className="rounded-lg border border-bad/30 bg-bad/8 px-3 py-2 text-[11.5px] text-bad break-words">{detail.error}</p>
            )}
            {!!detail.steps?.length && (
              <ol className="rounded-lg border border-line bg-field divide-y divide-line">
                {detail.steps.map((step) => (
                  <li key={step} className="px-3 py-1.5 text-[11px] font-mono text-fg-2 break-all flex items-start gap-2">
                    <Check className="h-3 w-3 text-ok mt-0.5 shrink-0" />
                    {step}
                  </li>
                ))}
              </ol>
            )}
            {detail.local && (
              <p className={`text-[11.5px] ${detail.local.written ? "text-ok" : "text-warn"} flex items-start gap-1.5`}>
                <Terminal className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                <span>
                  {detail.local.written
                    ? `Wrote ${detail.local.files.join(", ")} and started the systemd unit.`
                    : detail.local.reason}
                </span>
              </p>
            )}
            {detail.config && (
              <div>
                <div className="flex items-center justify-between mb-1">
                  <p className="text-[11px] font-medium text-fg-2">cloudflared config</p>
                  <CopyButton text={detail.config} size="sm" label="Copy config" />
                </div>
                <pre className="rounded-lg border border-line bg-black/40 p-3 text-[10.5px] font-mono text-fg-2 overflow-x-auto">{detail.config}</pre>
              </div>
            )}
            {!!detail.commands?.length && (
              <div className="space-y-1">
                <p className="text-[11px] font-medium text-fg-2">Next commands</p>
                {detail.commands.map((command) => (
                  <div key={command} className="flex items-center gap-1">
                    <code className="flex-1 text-[10.5px] font-mono text-fg-2 break-all">{command}</code>
                    <Copy text={command} />
                  </div>
                ))}
              </div>
            )}
            {detail.note && <p className="text-[11px] text-fg-3">{detail.note}</p>}
            {!!detail.hints?.length && (
              <ul className="space-y-1">
                {detail.hints.map((hint) => (
                  <li key={hint} className="text-[11px] text-warn flex items-start gap-1.5">
                    <AlertTriangle className="h-3 w-3 mt-0.5 shrink-0" />
                    {hint}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </Modal>

      <ConfirmModal
        open={!!del}
        onClose={() => setDel(null)}
        onConfirm={remove}
        title={`Delete ${del?.name ?? "tunnel"}?`}
        description="The tunnel is deleted at Cloudflare, the DNS record the panel created is removed, and the local systemd unit stops. Other DNS records are untouched."
        confirmLabel="Delete tunnel"
      />
    </div>
  );
}

function CreateTunnelModal({
  open,
  onClose,
  toolsInstalled,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  toolsInstalled: boolean;
  onCreated: (result: CloudflareTunnelRunResult) => void;
}) {
  const p = usePanel();
  const [hostname, setHostname] = useState("");
  const [service, setService] = useState("http://127.0.0.1:" + (typeof window !== "undefined" ? "8091" : "8091"));
  const [name, setName] = useState("");
  const [hints, setHints] = useState<{ domains: string[]; services: { label: string; value: string }[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // The hints call used to run unguarded: closing the dialog (or unmounting the
  // tab) while it was in flight still resolved into a dead component. Abort it.
  useEffect(() => {
    if (!open) return;
    setError(null);
    const controller = new AbortController();
    apiFetch<{ domains: string[]; services: { label: string; value: string }[] }>("/api/cloudflare/hints", {
      signal: controller.signal,
      timeoutMs: 10_000,
    })
      .then((res) => {
        if (!controller.signal.aborted) setHints(res);
      })
      .catch(() => {
        if (!controller.signal.aborted) setHints(null);
      });
    return () => controller.abort();
  }, [open]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<CloudflareTunnelRunResult & { ok: true }>("/api/cloudflare/tunnels", {
        method: "POST",
        body: JSON.stringify({ hostname, service, name: name.trim() || undefined }),
        // Creating a tunnel talks to Cloudflare *and* writes config files on the
        // server, so it gets a longer budget than a plain read — but still a bound.
        timeoutMs: 60_000,
      });
      p.toast(`${res.tunnel?.name ?? "Tunnel"} created`, res.local?.written ? "cloudflared config written and unit started" : res.local?.reason ?? undefined, res.local?.written ? "ok" : "warn");
      onCreated(res);
    } catch (err) {
      if (isAborted(err)) return;
      setError(errorMessage(err, "Could not create the tunnel"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Create a Cloudflare Tunnel"
      description="Points a public hostname at a port on this server, without opening any inbound port."
      icon={Route}
      size="lg"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={Route} loading={busy} disabled={!hostname.trim() || !service.trim()} onClick={submit}>
            Create tunnel
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <Field label="Public hostname" hint="Must belong to a zone this token can see, e.g. panel.example.com">
          <Input value={hostname} onChange={(e) => setHostname(e.target.value)} className="font-mono text-xs" placeholder="panel.example.com" list="cf-hostnames" />
        </Field>

        {hints && (
          <div className="flex flex-wrap gap-1.5">
            {hints.domains.slice(0, 6).map((domain) => (
              <button
                key={domain}
                type="button"
                onClick={() => setHostname(`panel.${domain}`)}
                className="rounded-lg border border-line bg-field px-2 py-1 text-[11px] font-mono text-fg-2 hover:border-accent/60"
              >
                panel.{domain}
              </button>
            ))}
          </div>
        )}

        <Field label="Local service" hint="Loopback only — the tunnel may not expose another machine.">
          <Input value={service} onChange={(e) => setService(e.target.value)} className="font-mono text-xs" placeholder="http://127.0.0.1:8091" />
        </Field>
        {hints && (
          <div className="flex flex-wrap gap-1.5">
            {hints.services.map((item) => (
              <button
                key={item.value}
                type="button"
                onClick={() => setService(item.value)}
                className={`rounded-lg border px-2 py-1 text-[11px] ${
                  service === item.value ? "border-accent/70 bg-accent/10 text-fg" : "border-line bg-field text-fg-2 hover:border-accent/60"
                }`}
              >
                {item.label} <span className="font-mono text-fg-3">{item.value.replace("http://", "")}</span>
              </button>
            ))}
          </div>
        )}

        <Field label="Tunnel name" hint="Optional — defaults to the hostname with dashes.">
          <Input value={name} onChange={(e) => setName(e.target.value)} className="font-mono text-xs" placeholder="panel" />
        </Field>

        <div className={`rounded-xl border p-3 ${toolsInstalled ? "border-line bg-field" : "border-warn/35 bg-warn/8"}`}>
          <p className="text-[11.5px] text-fg-2 flex items-start gap-2">
            {toolsInstalled ? <ShieldCheck className="h-3.5 w-3.5 text-ok mt-0.5 shrink-0" /> : <AlertTriangle className="h-3.5 w-3.5 text-warn mt-0.5 shrink-0" />}
            <span>
              {toolsInstalled
                ? "cloudflared is installed: the panel writes /etc/cloudflared/<name>.yml, its credentials file and a systemd unit, then starts it."
                : "cloudflared is not installed on this server. The tunnel and DNS route are still created at Cloudflare, and you get the exact config to install later."}
            </span>
          </p>
        </div>

        {error && (
          <p className="text-[11.5px] text-bad flex items-start gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
            <span className="break-words">{error}</span>
          </p>
        )}
      </div>
    </Modal>
  );
}

/* ─────────────────────────── account tab ─────────────────────────── */

function AccountTab({ status }: { status: CloudflareStatus | null }) {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card className="p-5">
        <p className="text-xs font-semibold text-fg-2 mb-3 flex items-center gap-2">
          <KeyRound className="h-3.5 w-3.5" /> Token
        </p>
        <div className="space-y-1.5">
          <KV k="Masked" v={status?.tokenMask ?? "—"} mono />
          <KV k="Stored at" v={status?.tokenPath ?? "—"} mono />
          <KV k="Account" v={status?.account?.name ?? "—"} />
          <KV k="Last error" v={status?.verifyError ?? "none"} />
        </div>
        <p className="mt-3 text-[11px] text-fg-3 leading-relaxed">
          The token never leaves the server. Every response you see contains only the masked form, and the file is mode 0600 so a non-root reader on the
          box cannot lift it.
        </p>
      </Card>

      <Card className="p-5">
        <p className="text-xs font-semibold text-fg-2 mb-3 flex items-center gap-2">
          <Lock className="h-3.5 w-3.5" /> Scopes requested
        </p>
        <ul className="space-y-2">
          {(status?.scopes ?? []).map((scope) => (
            <li key={scope.permission} className="text-[11.5px] text-fg-2 flex items-start gap-2">
              <Check className="h-3.5 w-3.5 text-ok mt-0.5 shrink-0" />
              <span>
                <span className="font-mono text-fg">{scope.permission}</span> — {scope.why}
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-[11px] text-fg-3">
          Nothing else is requested: the panel cannot bill, change plan limits or touch email routing.
        </p>
      </Card>

      <Card className="p-5 lg:col-span-2">
        <p className="text-xs font-semibold text-fg-2 mb-3 flex items-center gap-2">
          <Globe className="h-3.5 w-3.5" /> Zones visible to this token ({status?.zones.length ?? 0})
        </p>
        {(status?.zones.length ?? 0) === 0 ? (
          <p className="text-[11.5px] text-fg-3">No zones. The token needs Zone:Read and the domain must be on this Cloudflare account.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {status?.zones.map((zone) => (
              <span key={zone.id} className="inline-flex items-center gap-2 rounded-lg border border-line bg-field px-2.5 py-1.5">
                <Badge tone={zoneStatusTone(zone.status)} dot>
                  {zone.status}
                </Badge>
                <span className="text-xs font-mono text-fg-2">{zone.name}</span>
              </span>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
