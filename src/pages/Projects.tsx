import { useEffect, useRef, useState } from "react";
import { Bot, Check, Cpu, GitBranch, KeyRound, Play, Plus, RefreshCw, RotateCcw, Save, Square, Terminal, Trash2, Webhook } from "lucide-react";
import { usePanel } from "../store";
import { apiFetch } from "../utils/api";
import { Badge, Button, Card, CardHeader, ConfirmModal, CopyButton, Drawer, EmptyState, Field, IconBtn, Input, KV, Modal, PageHeader, Select, Stat, Tabs, Td, Th, Toggle } from "../components/ui";

interface HostedProject {
  id: string;
  name: string;
  slug: string;
  type: "telegram-bot" | "web-app" | "ai-service" | "worker";
  runtime: "node" | "python" | "docker" | "custom";
  dir: string;
  repoUrl: string;
  branch: string;
  buildCommand: string;
  startCommand: string;
  port: number | null;
  envText: string;
  autoRestart: boolean;
  webhookSecret: string;
  status: "running" | "stopped" | "restarting";
  pid: number | null;
  uptimeSec: number;
  ramMb: number;
  restarts: number;
}

export function ProjectsPage() {
  const p = usePanel();
  const [projects, setProjects] = useState<HostedProject[]>([]);
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);
  const [selected, setSelected] = useState<HostedProject | null>(null);
  const [drawerTab, setDrawerTab] = useState<"logs" | "env" | "deploy">("logs");
  const [logs, setLogs] = useState<string[]>([]);
  const [envDraft, setEnvDraft] = useState("");
  const [startDraft, setStartDraft] = useState("");
  const [buildDraft, setBuildDraft] = useState("");
  const [del, setDel] = useState<HostedProject | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Create form state
  const [name, setName] = useState("");
  const [type, setType] = useState<HostedProject["type"]>("telegram-bot");
  const [runtime, setRuntime] = useState<HostedProject["runtime"]>("python");
  const [repoUrl, setRepoUrl] = useState("");
  const [branch, setBranch] = useState("main");
  const [buildCommand, setBuildCommand] = useState("");
  const [startCommand, setStartCommand] = useState("python3 bot.py");
  const [port, setPort] = useState("");
  const [envText, setEnvText] = useState("BOT_TOKEN=\n");
  const [autoRestart, setAutoRestart] = useState(true);
  const [creating, setCreating] = useState(false);
  const logEndRef = useRef<HTMLDivElement>(null);

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ projects: HostedProject[] }>("/api/projects");
      setProjects(res.projects || []);
      if (selected) {
        const updated = (res.projects || []).find((x) => x.id === selected.id);
        if (updated) setSelected(updated);
      }
    } catch (err: any) {
      p.toast("Failed to load projects", err.message, "bad");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 5000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!selected) return;
    setEnvDraft(selected.envText || "");
    setStartDraft(selected.startCommand || "");
    setBuildDraft(selected.buildCommand || "");
    let es: EventSource | null = null;
    (async () => {
      try {
        const initial = await apiFetch<{ logs: string[] }>(`/api/projects/${selected.id}/logs`);
        setLogs(initial.logs || []);
        const { ticket } = await apiFetch<{ ticket: string }>("/api/auth/stream-ticket", { method: "POST" });
        es = new EventSource(`/api/projects/${selected.id}/logs/stream?ticket=${encodeURIComponent(ticket)}`);
        es.onmessage = (ev) => {
          try {
            const d = JSON.parse(ev.data);
            if (d.line) setLogs((prev) => [...prev.slice(-400), d.line]);
          } catch { /* ignore */ }
        };
      } catch { /* ignore */ }
    })();
    return () => { es?.close(); };
  }, [selected?.id]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [logs]);

  const createProject = async () => {
    if (!name.trim() || creating) return;
    setCreating(true);
    try {
      await apiFetch("/api/projects", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(),
          type,
          runtime,
          repoUrl: repoUrl.trim(),
          branch: branch.trim() || "main",
          buildCommand: buildCommand.trim(),
          startCommand: startCommand.trim(),
          port: port ? Number(port) : null,
          envText,
          autoRestart,
        }),
      });
      p.toast("Project deployed", `${name.trim()} created and started`, "ok");
      setCreateOpen(false);
      setName("");
      setRepoUrl("");
      await load();
    } catch (err: any) {
      p.toast("Deploy failed", err.message, "bad");
    } finally {
      setCreating(false);
    }
  };

  const act = async (proj: HostedProject, action: "start" | "stop" | "restart" | "redeploy") => {
    setBusyId(proj.id);
    try {
      await apiFetch(`/api/projects/${proj.id}/action`, {
        method: "POST",
        body: JSON.stringify({ action }),
      });
      p.toast(`${proj.name} ${action}`, "Process updated", "ok");
      await load();
    } catch (err: any) {
      p.toast(`Action failed`, err.message, "bad");
    } finally {
      setBusyId(null);
    }
  };

  const saveConfig = async () => {
    if (!selected) return;
    try {
      await apiFetch(`/api/projects/${selected.id}`, {
        method: "PATCH",
        body: JSON.stringify({ envText: envDraft, startCommand: startDraft, buildCommand: buildDraft }),
      });
      p.toast("Configuration saved", ".env written with 0600 permissions — restart to apply", "ok");
      await load();
    } catch (err: any) {
      p.toast("Save failed", err.message, "bad");
    }
  };

  const running = projects.filter((x) => x.status === "running").length;
  const bots = projects.filter((x) => x.type === "telegram-bot").length;
  const totalRam = projects.reduce((a, x) => a + (x.ramMb || 0), 0);
  const webhookBase = typeof window !== "undefined" ? window.location.origin : "";

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Workspace"
        title="Apps & Telegram Bots"
        subtitle="Deploy, supervise, and stream live logs for Node.js apps, Python apps, AI services, and Telegram Bots with .env secrets & Git webhooks."
        actions={
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" icon={RefreshCw} loading={loading} onClick={() => void load()}>Refresh</Button>
            <Button icon={Plus} onClick={() => setCreateOpen(true)}>Deploy App / Bot</Button>
          </div>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Hosted Projects" value={projects.length} sub={`${running} running now`} icon={Bot} tone="accent" />
        <Stat label="Telegram Bots" value={bots} sub="Python & Node.js workers" icon={Bot} tone="info" />
        <Stat label="Process RAM" value={`${totalRam.toFixed(1)} MB`} sub="live RSS memory" icon={Cpu} tone="ok" />
        <Stat label="Auto-Restart" value={projects.filter((x) => x.autoRestart).length} sub="crash-protected services" icon={RotateCcw} tone="warn" />
      </div>

      <Card>
        <CardHeader title="Managed Processes" subtitle="Real supervised processes running under /opt/horeki/projects" icon={Terminal} />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px]">
            <thead>
              <tr>
                <Th>Project</Th>
                <Th>Type / Runtime</Th>
                <Th>Status</Th>
                <Th>PID / RAM</Th>
                <Th>Auto-Restart</Th>
                <Th className="text-right">Controls</Th>
              </tr>
            </thead>
            <tbody>
              {projects.map((pr) => (
                <tr key={pr.id} className="hover:bg-hover/60 transition cursor-pointer" onClick={() => { setSelected(pr); setDrawerTab("logs"); }}>
                  <Td>
                    <p className="text-sm font-medium text-fg">{pr.name}</p>
                    <p className="text-[11px] font-mono text-fg-3 truncate max-w-[260px]">{pr.startCommand}</p>
                  </Td>
                  <Td>
                    <Badge tone={pr.type === "telegram-bot" ? "info" : pr.type === "ai-service" ? "accent" : "neutral"}>{pr.type}</Badge>
                    <span className="ml-2 text-xs font-mono text-fg-3">{pr.runtime}</span>
                  </Td>
                  <Td>
                    <Badge tone={pr.status === "running" ? "ok" : pr.status === "restarting" ? "warn" : "neutral"} dot pulse={pr.status === "running"}>
                      {pr.status}
                    </Badge>
                  </Td>
                  <Td className="font-mono text-xs">
                    {pr.pid ? `PID ${pr.pid}` : "—"} · {pr.ramMb.toFixed(1)} MB
                  </Td>
                  <Td onClick={(e) => e.stopPropagation()}>
                    <Toggle
                      size="sm"
                      checked={pr.autoRestart}
                      onChange={async (v) => {
                        await apiFetch(`/api/projects/${pr.id}`, { method: "PATCH", body: JSON.stringify({ autoRestart: v }) });
                        await load();
                      }}
                    />
                  </Td>
                  <Td onClick={(e) => e.stopPropagation()}>
                    <div className="flex items-center justify-end gap-1">
                      {pr.status === "running" ? (
                        <IconBtn icon={Square} label="Stop" disabled={busyId === pr.id} onClick={() => void act(pr, "stop")} />
                      ) : (
                        <IconBtn icon={Play} label="Start" disabled={busyId === pr.id} onClick={() => void act(pr, "start")} />
                      )}
                      <IconBtn icon={RotateCcw} label="Restart" disabled={busyId === pr.id} onClick={() => void act(pr, "restart")} />
                      <Button size="sm" variant="ghost" onClick={() => { setSelected(pr); setDrawerTab("logs"); }}>Console</Button>
                      <IconBtn icon={Trash2} label="Delete" className="hover:text-bad" onClick={() => setDel(pr)} />
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
          {!loading && projects.length === 0 && (
            <EmptyState
              compact
              icon={Bot}
              title="No apps or Telegram bots deployed yet"
              description="Deploy a Python/Node.js Telegram bot, web app, or AI worker with live logs, .env secrets, and Git webhook auto-redeploy."
              className="m-4"
              action={<Button size="sm" icon={Plus} onClick={() => setCreateOpen(true)}>Deploy App / Bot</Button>}
            />
          )}
        </div>
      </Card>

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Deploy App or Telegram Bot"
        description="Runs directly on your server with live console streaming, .env secrets, and crash auto-restart."
        icon={Bot}
        size="lg"
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button icon={Check} loading={creating} disabled={!name.trim()} onClick={() => void createProject()}>Deploy & Start</Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Project Name">
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="my-telegram-bot" autoFocus />
            </Field>
            <Field label="Workload Type">
              <Select
                value={type}
                onChange={(v) => setType(v as HostedProject["type"])}
                options={[
                  { value: "telegram-bot", label: "Telegram Bot" },
                  { value: "web-app", label: "Web App / API" },
                  { value: "ai-service", label: "AI Agent / Service" },
                  { value: "worker", label: "Background Worker" },
                ]}
              />
            </Field>
            <Field label="Runtime">
              <Select
                value={runtime}
                onChange={(v) => {
                  const r = v as HostedProject["runtime"];
                  setRuntime(r);
                  setStartCommand(r === "python" ? "python3 bot.py" : "node index.js");
                }}
                options={[
                  { value: "python", label: "Python 3" },
                  { value: "node", label: "Node.js" },
                  { value: "custom", label: "Custom Command" },
                ]}
              />
            </Field>
            <Field label="Port (optional, for Web/AI apps)">
              <Input value={port} onChange={(e) => setPort(e.target.value)} placeholder="3000" className="font-mono" />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Git Repository URL (optional)" className="sm:col-span-2">
              <Input value={repoUrl} onChange={(e) => setRepoUrl(e.target.value)} placeholder="https://github.com/user/repo.git" className="font-mono text-xs" />
            </Field>
            <Field label="Branch">
              <Input value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="main" className="font-mono text-xs" />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Build Command (optional)">
              <Input value={buildCommand} onChange={(e) => setBuildCommand(e.target.value)} placeholder="pip install -r requirements.txt / npm install" className="font-mono text-xs" />
            </Field>
            <Field label="Start Command">
              <Input value={startCommand} onChange={(e) => setStartCommand(e.target.value)} placeholder="python3 bot.py" className="font-mono text-xs" />
            </Field>
          </div>
          <Field label="Environment Variables (.env)" hint="Stored with 0600 permissions inside the project directory.">
            <textarea
              value={envText}
              onChange={(e) => setEnvText(e.target.value)}
              rows={4}
              placeholder={"BOT_TOKEN=123456:ABC...\nNVIDIA_API_KEY=nvapi-..."}
              className="w-full rounded-xl border border-line bg-field p-3 font-mono text-xs text-fg outline-none focus:border-accent/60"
            />
          </Field>
          <Toggle size="sm" checked={autoRestart} onChange={setAutoRestart} label="Auto-restart on crash" description="Automatically restarts the bot/app if it exits with a non-zero code." />
        </div>
      </Modal>

      <Drawer
        open={!!selected}
        onClose={() => setSelected(null)}
        title={selected?.name || ""}
        subtitle={selected ? `${selected.type} · ${selected.runtime} · ${selected.dir}` : ""}
        footer={
          selected && (
            <>
              <Button variant="outline" icon={GitBranch} onClick={() => void act(selected, "redeploy")}>Git Pull & Redeploy</Button>
              <Button variant="outline" icon={RotateCcw} onClick={() => void act(selected, "restart")}>Restart</Button>
              {selected.status === "running" ? (
                <Button variant="danger" icon={Square} onClick={() => void act(selected, "stop")}>Stop</Button>
              ) : (
                <Button icon={Play} onClick={() => void act(selected, "start")}>Start</Button>
              )}
            </>
          )
        }
      >
        {selected && (
          <div className="space-y-4">
            <Tabs
              tabs={[
                { id: "logs", label: "Live Console" },
                { id: "env", label: ".env & Commands" },
                { id: "deploy", label: "Git Webhook" },
              ]}
              value={drawerTab}
              onChange={setDrawerTab}
            />

            {drawerTab === "logs" && (
              <div className="rounded-xl border border-line bg-[#0b0f17] p-3 font-mono text-xs text-[#c7d0df] h-[420px] overflow-y-auto whitespace-pre-wrap">
                {logs.length === 0 ? "Waiting for stdout/stderr output…" : logs.join("\n")}
                <div ref={logEndRef} />
              </div>
            )}

            {drawerTab === "env" && (
              <div className="space-y-4">
                <Field label="Start Command">
                  <Input value={startDraft} onChange={(e) => setStartDraft(e.target.value)} className="font-mono text-xs" />
                </Field>
                <Field label="Build Command">
                  <Input value={buildDraft} onChange={(e) => setBuildDraft(e.target.value)} className="font-mono text-xs" />
                </Field>
                <Field label="Environment Variables (.env)">
                  <textarea
                    value={envDraft}
                    onChange={(e) => setEnvDraft(e.target.value)}
                    rows={10}
                    className="w-full rounded-xl border border-line bg-[#0b0f17] p-3 font-mono text-xs text-[#d7deeb] outline-none"
                  />
                </Field>
                <Button icon={Save} onClick={() => void saveConfig()}>Save .env & Commands</Button>
              </div>
            )}

            {drawerTab === "deploy" && (
              <div className="space-y-4">
                <div className="rounded-xl border border-line bg-field px-4 py-1">
                  <KV k="Directory" v={selected.dir} mono />
                  <KV k="Repository" v={selected.repoUrl || "Local / File Manager"} mono />
                  <KV k="Branch" v={selected.branch} mono />
                  <KV k="Restarts" v={selected.restarts} />
                </div>
                <div className="rounded-xl border border-line bg-field p-4 space-y-2">
                  <p className="text-xs font-semibold text-fg flex items-center gap-2"><Webhook className="h-4 w-4 text-accent" /> Auto-Redeploy Webhook URL</p>
                  <p className="text-xs text-fg-3">Add this POST URL in GitHub → Settings → Webhooks to auto-pull, rebuild, and restart on every push.</p>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 rounded-lg bg-black/40 p-2 font-mono text-[11px] text-fg truncate">
                      {`${webhookBase}/api/projects/${selected.id}/webhook/${selected.webhookSecret}`}
                    </code>
                    <CopyButton text={`${webhookBase}/api/projects/${selected.id}/webhook/${selected.webhookSecret}`} size="sm" />
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </Drawer>

      <ConfirmModal
        open={!!del}
        onClose={() => setDel(null)}
        onConfirm={async () => {
          if (del) {
            await apiFetch(`/api/projects/${del.id}`, { method: "DELETE" });
            p.toast("Project deleted", del.name, "info");
            if (selected?.id === del.id) setSelected(null);
            await load();
          }
          setDel(null);
        }}
        title={`Delete ${del?.name ?? "project"}?`}
        description="Stops the running process and deletes its files under /opt/horeki/projects."
      />
    </div>
  );
}
