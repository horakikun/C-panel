import { useEffect, useId, useMemo, useState } from "react";
import { Package, Search, Grid3X3, RefreshCw, Play, Square, RotateCw, Settings2, FolderOpen, Terminal as TerminalIcon, GitBranch, Download, Server, Wrench, Bot, Layers, X, Trash2 } from "lucide-react";
import { usePanel } from "../store";
import { apiFetch } from "../utils/api";
import { Badge, Button, Card, IconBtn } from "../components/ui";
import { cn } from "../utils/cn";

interface Service {
  id: string;
  name: string;
  version: string;
  unit: string;
  status: "active" | "inactive";
  pid: string | number;
  uptime: string;
  expectedPorts: string[];
  ports: string[];
  portOk: boolean;
  healthy: boolean;
  configPath: string;
  appDir: string;
}

interface CatalogItem {
  id: string;
  name: string;
  desc: string;
  category: string;
  type: string;
  installed: boolean;
  version: string;
}

const categoryMeta: Record<string, { icon: React.ComponentType<{ className?: string }>; color: string }> = {
  "Web Server": { icon: Server, color: "#8b5cf6" },
  Runtime: { icon: Layers, color: "#06b6d4" },
  Database: { icon: Server, color: "#f59e0b" },
  DevOps: { icon: Wrench, color: "#10b981" },
  "AI & Automation": { icon: Bot, color: "#ec4899" },
  "App Projects": { icon: Package, color: "#6366f1" },
  Security: { icon: Package, color: "#ef4444" },
  Tools: { icon: Package, color: "#94a3b8" },
};

async function getStreamTicket(): Promise<string> {
  const res = await apiFetch<{ ticket: string }>("/api/auth/stream-ticket", { method: "POST" });
  return res.ticket;
}

export function AppsPage() {
  const [tab, setTab] = useState<"store" | "installed" | "github" | "settings">("installed");
  const [services, setServices] = useState<Service[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refreshServices = async () => {
    setLoading(true);
    setError(null);
    try {
      const d = await apiFetch("/api/apps/services");
      setServices(d.services || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to query services");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    refreshServices();
  }, []);

  const installedCount = services.length;
  const running = services.filter((s) => s.status === "active").length;
  const stopped = services.filter((s) => s.status === "inactive").length;
  const githubApps = services.filter((s) => s.version === "custom").length;

  return (
    <div className="space-y-5">
      <div>
        <p className="text-[11px] font-semibold text-accent uppercase tracking-[0.14em] mb-1.5">App & Module Control</p>
        <h1 className="text-2xl font-semibold tracking-tight text-fg">App & Module Store</h1>
        <p className="text-sm text-fg-3 mt-1">Install runtimes, databases, DevOps tools and custom apps from GitHub with real service control.</p>
      </div>

      <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <StatCard label="Managed Services" value={installedCount} />
        <StatCard label="Running Services" value={running} />
        <StatCard label="Stopped / Inactive" value={stopped} />
        <StatCard label="Custom GitHub Apps" value={githubApps} />
      </div>

      {error && (
        <Card className="p-4 border border-bad/40 text-sm text-bad">
          {error}
        </Card>
      )}

      <div className="glass rounded-2xl border border-line">
        <div className="flex items-center gap-1 p-2 border-b border-line overflow-x-auto">
          {[
            { k: "store" as const, label: "Store (Catalog)", icon: Package, count: 0 },
            { k: "installed" as const, label: "Installed / Manager", icon: Grid3X3, count: installedCount },
            { k: "github" as const, label: "GitHub Deploy", icon: GitBranch, count: githubApps },
            { k: "settings" as const, label: "Updates & Settings", icon: Settings2, count: 0 },
          ].map((t) => (
            <button
              key={t.k}
              onClick={() => setTab(t.k)}
              className={cn(
                "flex items-center gap-2 px-3 h-9 rounded-xl text-sm font-medium transition border",
                tab === t.k ? "bg-accent text-white border-accent" : "text-fg-2 hover:text-fg hover:bg-hover border-transparent"
              )}
            >
              <t.icon className="h-4 w-4" />
              {t.label}
              {t.count > 0 && <span className="text-[10px] opacity-70">({t.count})</span>}
            </button>
          ))}
        </div>
        <div className="p-4">
          {tab === "store" && <StoreTab onInstalled={() => refreshServices()} />}
          {tab === "installed" && <InstalledTab services={services} loading={loading} onRefresh={refreshServices} />}
          {tab === "github" && <GitHubTab onDeployed={() => refreshServices()} />}
          {tab === "settings" && <SettingsTab />}
        </div>
      </div>
    </div>
  );
}

function StatCard({ label, value }: { label: string; value: number }) {
  return (
    <Card className="p-4">
      <p className="text-xs text-fg-3">{label}</p>
      <p className="text-2xl font-semibold text-fg mt-1">{value}</p>
    </Card>
  );
}

function StoreTab({ onInstalled }: { onInstalled: () => void }) {
  const p = usePanel();
  const [q, setQ] = useState("");
  const [cats, setCats] = useState("All");
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [source, setSource] = useState<string>("local");
  const [installing, setInstalling] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [log, setLog] = useState<string>("");

  const loadCatalog = async (refresh = false) => {
    setLoading(true);
    try {
      const d = await apiFetch(`/api/apps/store/catalog${refresh ? "?refresh=1" : ""}`);
      setItems(d.items || []);
      if (d.source) setSource(d.source);
    } catch (err: unknown) {
      p.toast("Catalog error", err instanceof Error ? err.message : "Failed to load catalog", "bad");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadCatalog(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const uninstallModule = async (id: string, name: string) => {
    if (!window.confirm(`Uninstall / delete "${name}" (${id})?`)) return;
    setDeleting(id);
    try {
      await apiFetch(`/api/apps/${encodeURIComponent(id)}`, { method: "DELETE" });
      p.toast("Module removed", `${name} uninstalled`, "ok");
      await loadCatalog(false);
      onInstalled();
    } catch (err: unknown) {
      p.toast("Uninstall failed", err instanceof Error ? err.message : "Could not uninstall module", "bad");
    } finally {
      setDeleting(null);
    }
  };

  const categories = ["All", "Web Server", "Runtime", "Database", "DevOps", "AI & Automation", "App Projects", "Security", "Tools"];
  const filtered = useMemo(
    () => items.filter((i) => (cats === "All" || i.category === cats) && (i.name.toLowerCase().includes(q.toLowerCase()) || i.desc.toLowerCase().includes(q.toLowerCase()))),
    [items, q, cats]
  );

  const startInstall = async (id: string) => {
    setInstalling(id);
    setLog("");
    try {
      const ticket = await getStreamTicket();
      const es = new EventSource(`/api/apps/install/stream?ticket=${encodeURIComponent(ticket)}&id=${encodeURIComponent(id)}`);
      es.onmessage = (e) => {
        const d = JSON.parse(e.data);
        setLog((prev) => prev + d.message + "\n");
      };
      es.addEventListener("done", () => {
        es.close();
        setInstalling(null);
        onInstalled();
      });
      es.onerror = () => {
        es.close();
        setInstalling(null);
      };
    } catch (err: unknown) {
      setInstalling(null);
      p.toast("Install failed", err instanceof Error ? err.message : "Could not start installation", "bad");
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col md:flex-row gap-3">
        <div className="flex-1 relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-fg-3" />
          <input
            aria-label="Search apps and modules"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search apps & modules..."
            className="w-full h-10 pl-9 pr-3 rounded-xl border border-line bg-field text-sm"
          />
        </div>
        <select aria-label="Filter by category" value={cats} onChange={(e) => setCats(e.target.value)} className="h-10 rounded-xl border border-line bg-field px-3 text-sm">
          {categories.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <Button size="sm" variant="outline" icon={RefreshCw} onClick={() => loadCatalog(true)} disabled={loading}>
          Refresh ({items.length})
        </Button>
      </div>
      <div className="flex items-center justify-between text-xs text-fg-3">
        <span>Showing {filtered.length} of {items.length} global modules · source: <span className="font-mono text-fg-2">{source}</span></span>
      </div>

      {loading ? (
        <div className="py-12 text-center text-fg-3">Loading catalog...</div>
      ) : (
        <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4">
          {filtered.map((it) => {
            const meta = categoryMeta[it.category] || categoryMeta.Tools;
            const Icon = meta.icon;
            return (
              <Card key={it.id} className="p-4">
                <div className="flex items-start gap-3">
                  <div className="h-10 w-10 rounded-xl grid place-items-center" style={{ background: meta.color + "22", color: meta.color }}>
                    <Icon className="h-5 w-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="font-medium text-fg">{it.name}</p>
                      {it.installed && <Badge tone="ok" className="text-[10px]">installed</Badge>}
                    </div>
                    <p className="text-xs text-fg-3 line-clamp-2">{it.desc}</p>
                    <Badge tone="neutral" className="text-[10px] mt-2">
                      {it.category}
                    </Badge>
                  </div>
                </div>
                <div className="mt-3 flex items-center gap-2 flex-wrap">
                  <Button size="sm" icon={Download} onClick={() => startInstall(it.id)} disabled={!!installing || !!deleting}>
                    {installing === it.id ? "Installing..." : it.installed ? "Reinstall" : "Install"}
                  </Button>
                  {it.installed && (
                    <Button
                      size="sm"
                      variant="outline"
                      icon={Trash2}
                      disabled={!!installing || deleting === it.id}
                      onClick={() => uninstallModule(it.id, it.name)}
                    >
                      {deleting === it.id ? "Removing..." : "Uninstall"}
                    </Button>
                  )}
                  {it.type && (
                    <Badge tone="neutral" className="text-[10px] ml-auto uppercase">
                      {it.type}
                    </Badge>
                  )}
                </div>
                {installing === it.id && (
                  <pre className="mt-3 text-xs font-mono bg-field border border-line rounded-xl p-2 h-32 overflow-auto whitespace-pre-wrap">{log}</pre>
                )}
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

function InstalledTab({ services, loading, onRefresh }: { services: Service[]; loading: boolean; onRefresh: () => void }) {
  const p = usePanel();
  const [modal, setModal] = useState<Service | null>(null);
  const [busy, setBusy] = useState<Record<string, boolean>>({});

  const control = async (id: string, action: string) => {
    setBusy((b) => ({ ...b, [id]: true }));
    try {
      await apiFetch(`/api/apps/${encodeURIComponent(id)}/action`, {
        method: "POST",
        body: JSON.stringify({ action }),
      });
      p.toast(`${id} ${action}ed`, `systemd ${action} completed`, "ok");
      onRefresh();
    } catch (err: unknown) {
      p.toast(`Failed to ${action} ${id}`, err instanceof Error ? err.message : "systemctl error", "bad");
    } finally {
      setBusy((b) => ({ ...b, [id]: false }));
    }
  };

  const removeService = async (id: string, name: string) => {
    if (!window.confirm(`Uninstall / delete module "${name}" (${id})?`)) return;
    setBusy((b) => ({ ...b, [id]: true }));
    try {
      await apiFetch(`/api/apps/${encodeURIComponent(id)}`, { method: "DELETE" });
      p.toast(`${name} removed`, "Module deleted successfully", "ok");
      onRefresh();
    } catch (err: unknown) {
      p.toast(`Failed to remove ${name}`, err instanceof Error ? err.message : "Uninstall error", "bad");
    } finally {
      setBusy((b) => ({ ...b, [id]: false }));
    }
  };

  if (loading) return <div className="py-12 text-center text-fg-3">Scanning system...</div>;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-fg-2">Real Linux detection · allowlisted systemd services</p>
        <Button size="sm" icon={RefreshCw} onClick={onRefresh}>
          Rescan
        </Button>
      </div>
      <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4">
        {services.map((s) => {
          const serviceId = s.id || s.name;
          const expectedPorts: string[] = Array.isArray(s.expectedPorts) ? s.expectedPorts : [];
          const listeningPorts: string[] = Array.isArray(s.ports) ? s.ports : [];
          const portOk = expectedPorts.length === 0 || expectedPorts.some((port) => listeningPorts.includes(port));
          const statusTone = s.status === "active" ? (portOk ? "ok" : "warn") : "neutral";
          return (
            <Card key={serviceId} className="p-4">
              <div className="flex items-start gap-3">
                <div className="h-10 w-10 rounded-xl bg-field grid place-items-center">
                  <Server className="h-5 w-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="font-medium text-fg truncate">{s.name}</p>
                    <Badge tone={statusTone} className="text-[10px]">
                      <span className="inline-block w-1.5 h-1.5 rounded-full bg-current mr-1" />
                      {s.status}
                    </Badge>
                    {s.status === "active" && expectedPorts.length > 0 && !portOk && (
                      <Badge tone="warn" className="text-[10px]">port closed</Badge>
                    )}
                  </div>
                  <p className="text-xs text-fg-3 font-mono">v{s.version || "—"} {s.unit ? `· ${s.unit}` : ""}</p>
                  <p className="text-[11px] text-fg-3 mt-0.5">
                    Ports {listeningPorts.join(", ") || "—"}
                    {expectedPorts.length > 0 ? ` (expected ${expectedPorts.join("/")})` : ""} · PID {s.pid || "—"} · Uptime {s.uptime || "—"}
                  </p>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                <IconBtn icon={Play} label={`Start ${s.name}`} disabled={busy[serviceId]} onClick={() => control(serviceId, "start")} />
                <IconBtn icon={Square} label={`Stop ${s.name}`} disabled={busy[serviceId]} onClick={() => control(serviceId, "stop")} />
                <IconBtn icon={RotateCw} label={`Restart ${s.name}`} disabled={busy[serviceId]} onClick={() => control(serviceId, "restart")} />
                <IconBtn
                  icon={FolderOpen}
                  label={`Open ${s.name} directory`}
                  onClick={() => p.navigate("files", { path: s.appDir || "/var/www" })}
                />
                <IconBtn icon={TerminalIcon} label="Open Terminal" onClick={() => p.navigate("terminal")} />
                <IconBtn icon={Settings2} label={`Manage ${s.name}`} onClick={() => setModal(s)} />
                <IconBtn icon={Trash2} label={`Uninstall ${s.name}`} disabled={busy[serviceId]} onClick={() => removeService(serviceId, s.name)} />
              </div>
            </Card>
          );
        })}
      </div>
      {modal && <ManageModal service={modal} onClose={() => setModal(null)} onChanged={onRefresh} />}
    </div>
  );
}

function ManageModal({ service, onClose, onChanged }: { service: Service; onClose: () => void; onChanged: () => void }) {
  const p = usePanel();
  const titleId = useId();
  const serviceId = service.id || service.name;
  const [tab, setTab] = useState("service");
  const [cfg, setCfg] = useState("");
  const [cfgPath, setCfgPath] = useState(service.configPath || "");
  const [log, setLog] = useState("");
  const [loadingCfg, setLoadingCfg] = useState(false);
  const [savingCfg, setSavingCfg] = useState(false);

  const loadCfg = async () => {
    setLoadingCfg(true);
    try {
      const d = await apiFetch(`/api/apps/${encodeURIComponent(serviceId)}/config`);
      setCfg(d.content || "");
      if (d.path) setCfgPath(d.path);
    } catch (err: unknown) {
      p.toast("Config read failed", err instanceof Error ? err.message : "Could not read config", "bad");
    } finally {
      setLoadingCfg(false);
    }
  };

  const saveCfg = async () => {
    setSavingCfg(true);
    try {
      await apiFetch(`/api/apps/${encodeURIComponent(serviceId)}/config`, {
        method: "PUT",
        body: JSON.stringify({ content: cfg }),
      });
      p.toast("Config saved", `${cfgPath || serviceId} validated and reloaded`, "ok");
      onChanged();
    } catch (err: unknown) {
      p.toast("Config save rolled back", err instanceof Error ? err.message : "Validation failed; previous config restored", "bad");
    } finally {
      setSavingCfg(false);
    }
  };

  const tailLog = async () => {
    try {
      const d = await apiFetch(`/api/apps/${encodeURIComponent(serviceId)}/logs?lines=200`);
      setLog(d.logs || "");
    } catch (err: unknown) {
      p.toast("Log error", err instanceof Error ? err.message : "Failed to read logs", "bad");
    }
  };

  const runAction = async (action: string) => {
    try {
      await apiFetch(`/api/apps/${encodeURIComponent(serviceId)}/action`, {
        method: "POST",
        body: JSON.stringify({ action }),
      });
      p.toast(`${service.name} ${action}ed`, undefined, "ok");
      onChanged();
    } catch (err: unknown) {
      p.toast("Action failed", err instanceof Error ? err.message : "systemctl error", "bad");
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (tab === "config") loadCfg();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (tab === "logs") tailLog();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="relative w-full max-w-5xl glass rounded-2xl border border-line overflow-hidden">
        <div className="flex items-center justify-between p-4 border-b border-line">
          <div>
            <p id={titleId} className="font-semibold">
              {service.name}
            </p>
            <p className="text-xs text-fg-3">
              v{service.version || "—"} · {service.status} {service.unit ? `· ${service.unit}` : ""}
            </p>
          </div>
          <button onClick={onClose} className="p-2 hover:bg-hover rounded-lg" aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex border-b border-line">
          {["service", "config", "logs"].map((t) => (
            <button key={t} onClick={() => setTab(t)} className={cn("px-4 h-10 text-sm capitalize", tab === t ? "text-accent border-b-2 border-accent" : "text-fg-3")}>
              {t}
            </button>
          ))}
        </div>
        <div className="p-4 h-[60vh] overflow-auto">
          {tab === "service" && (
            <div className="space-y-3">
              <p className="text-sm">
                Status: {service.status} · PID {service.pid || "—"} · Uptime {service.uptime || "—"}
              </p>
              <div className="flex gap-2">
                <Button size="sm" icon={Play} onClick={() => runAction("start")}>
                  Start
                </Button>
                <Button size="sm" icon={Square} onClick={() => runAction("stop")}>
                  Stop
                </Button>
                <Button size="sm" icon={RotateCw} onClick={() => runAction("restart")}>
                  Restart
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  icon={Trash2}
                  onClick={async () => {
                    if (!window.confirm(`Uninstall / delete "${service.name}" (${serviceId})?`)) return;
                    try {
                      await apiFetch(`/api/apps/${encodeURIComponent(serviceId)}`, { method: "DELETE" });
                      p.toast(`${service.name} removed`, "Module deleted successfully", "ok");
                      onChanged();
                      onClose();
                    } catch (err: any) {
                      p.toast("Uninstall failed", err?.message || "Could not remove module", "bad");
                    }
                  }}
                >
                  Delete / Uninstall
                </Button>
              </div>
            </div>
          )}
          {tab === "config" && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-mono text-fg-3 truncate">{cfgPath || "No config file"}</span>
                <div className="flex gap-2">
                  <Button size="sm" variant="ghost" onClick={loadCfg} disabled={loadingCfg}>
                    Reload
                  </Button>
                  <Button size="sm" loading={savingCfg} onClick={saveCfg} disabled={!cfgPath}>
                    Save & Validate
                  </Button>
                </div>
              </div>
              <textarea
                aria-label="Service configuration editor"
                value={cfg}
                onChange={(e) => setCfg(e.target.value)}
                className="w-full h-[46vh] bg-field border border-line rounded-xl p-3 font-mono text-xs"
              />
            </div>
          )}
          {tab === "logs" && (
            <div className="space-y-2">
              <Button size="sm" variant="ghost" onClick={tailLog}>
                Refresh
              </Button>
              <pre className="w-full h-[48vh] bg-field border border-line rounded-xl p-3 font-mono text-xs overflow-auto whitespace-pre-wrap">{log || "No journal entries."}</pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function GitHubTab({ onDeployed }: { onDeployed: () => void }) {
  const p = usePanel();
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [branch, setBranch] = useState("main");
  const [port, setPort] = useState("3000");
  const [githubToken, setGithubToken] = useState("");
  const [envText, setEnvText] = useState("");
  const [running, setRunning] = useState(false);
  const [log, setLog] = useState("");

  const start = async () => {
    if (!url.trim() || running) return;
    setRunning(true);
    setLog("");
    try {
      const { jobId } = await apiFetch<{ jobId: string }>("/api/apps/github/deploy", {
        method: "POST",
        body: JSON.stringify({
          repo: url.trim(),
          name: name.trim() || "app",
          branch: branch.trim() || "main",
          port: Number(port) || 3000,
          githubToken: githubToken.trim() || undefined,
          env: envText.trim() || undefined,
        }),
      });
      const ticket = await getStreamTicket();
      const es = new EventSource(`/api/apps/jobs/${encodeURIComponent(jobId)}/stream?ticket=${encodeURIComponent(ticket)}`);
      es.onmessage = (e) => {
        const d = JSON.parse(e.data);
        setLog((prev) => prev + d.message + "\n");
      };
      es.addEventListener("done", (ev: MessageEvent) => {
        es.close();
        setRunning(false);
        try {
          const info = JSON.parse(ev.data || "{}");
          if (info.ok) {
            p.toast("GitHub deployment complete", `${name.trim() || "app"} deployed`, "ok");
            onDeployed();
          } else {
            p.toast("Deployment failed", info.error || "Check build logs", "bad");
          }
        } catch {
          onDeployed();
        }
      });
      es.onerror = () => {
        es.close();
        setRunning(false);
      };
    } catch (err: unknown) {
      setRunning(false);
      p.toast("Deploy request failed", err instanceof Error ? err.message : "Invalid input", "bad");
    }
  };

  return (
    <div className="space-y-4 max-w-3xl">
      <div className="grid sm:grid-cols-2 gap-3">
        <label className="block text-sm">
          Repo URL (HTTPS)
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://github.com/org/repo.git" className="mt-1 w-full h-10 rounded-xl border border-line bg-field px-3 text-sm" />
        </label>
        <label className="block text-sm">
          App Name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="my-app" className="mt-1 w-full h-10 rounded-xl border border-line bg-field px-3 text-sm" />
        </label>
        <label className="block text-sm">
          Branch
          <input value={branch} onChange={(e) => setBranch(e.target.value)} className="mt-1 w-full h-10 rounded-xl border border-line bg-field px-3 text-sm" />
        </label>
        <label className="block text-sm">
          Port
          <input value={port} onChange={(e) => setPort(e.target.value)} className="mt-1 w-full h-10 rounded-xl border border-line bg-field px-3 text-sm" />
        </label>
        <label className="block text-sm sm:col-span-2">
          GitHub PAT (optional, for private repos — sent in POST body, never in URL)
          <input
            type="password"
            value={githubToken}
            onChange={(e) => setGithubToken(e.target.value)}
            placeholder="ghp_..."
            autoComplete="off"
            className="mt-1 w-full h-10 rounded-xl border border-line bg-field px-3 text-sm font-mono"
          />
        </label>
        <label className="block text-sm sm:col-span-2">
          .env Variables (optional)
          <textarea
            value={envText}
            onChange={(e) => setEnvText(e.target.value)}
            rows={3}
            placeholder={"NODE_ENV=production\nDATABASE_URL=..."}
            className="mt-1 w-full rounded-xl border border-line bg-field p-3 text-xs font-mono"
          />
        </label>
      </div>
      <Button onClick={start} disabled={running || !url.trim()}>
        {running ? "Deploying..." : "Deploy from GitHub"}
      </Button>
      <pre className="rounded-xl border border-line bg-field p-3 font-mono text-xs h-64 overflow-auto whitespace-pre-wrap">{log || "Ready..."}</pre>
    </div>
  );
}

function SettingsTab() {
  return (
    <div className="max-w-2xl space-y-4">
      <Card className="p-4">
        <h3 className="font-medium">App Install Directory</h3>
        <input aria-label="App install directory" readOnly value="/opt/horeki/apps" className="mt-2 w-full h-10 rounded-xl border border-line bg-field px-3 text-sm font-mono opacity-80" />
        <p className="text-xs text-fg-3 mt-2">Managed apps are confined under /opt/horeki/apps.</p>
      </Card>
    </div>
  );
}
