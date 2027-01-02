import { useEffect, useState } from "react";
import { AlertTriangle, Boxes, Download, FileText, Layers, Play, Plus, RefreshCw, RotateCw, Square, Terminal, Trash2 } from "lucide-react";
import { usePanel } from "../store";
import { apiFetch } from "../utils/api";
import { Badge, Button, Card, CardHeader, EmptyState, Field, Input, Modal, PageHeader, Select } from "../components/ui";

interface DockerContainer {
  ID: string;
  Names: string;
  Image: string;
  State: string;
  Status: string;
  Ports: string;
}

interface DockerImage {
  ID: string;
  Repository: string;
  Tag: string;
  Size: string;
}

interface DockerStat {
  ID: string;
  Name: string;
  CPUPerc: string;
  MemUsage: string;
  MemPerc: string;
  NetIO: string;
  PIDs: string;
}

export function DockerPage() {
  const p = usePanel();
  const [loading, setLoading] = useState(true);
  const [apiError, setApiError] = useState("");
  const [installed, setInstalled] = useState(false);
  const [daemonRunning, setDaemonRunning] = useState(false);
  const [daemonError, setDaemonError] = useState("");
  const [nestingHint, setNestingHint] = useState("");
  const [setupBusy, setSetupBusy] = useState(false);
  const [version, setVersion] = useState("");
  const [composeVersion, setComposeVersion] = useState("");
  const [containers, setContainers] = useState<DockerContainer[]>([]);
  const [images, setImages] = useState<DockerImage[]>([]);
  const [statsMap, setStatsMap] = useState<Record<string, DockerStat>>({});
  const [pullName, setPullName] = useState("");
  const [pulling, setPulling] = useState(false);
  const [startingDaemon, setStartingDaemon] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [runOpen, setRunOpen] = useState(false);
  const [runImage, setRunImage] = useState("nginx:alpine");
  const [runName, setRunName] = useState("");
  const [runPorts, setRunPorts] = useState("");
  const [runEnv, setRunEnv] = useState("");
  const [runVolumes, setRunVolumes] = useState("");
  const [runRestart, setRunRestart] = useState("unless-stopped");
  const [runningNew, setRunningNew] = useState(false);

  const [logsModal, setLogsModal] = useState<{ name: string; logs: string } | null>(null);

  const [execModal, setExecModal] = useState<{ id: string; name: string } | null>(null);
  const [execCmd, setExecCmd] = useState("ls -la");
  const [execOut, setExecOut] = useState("");
  const [execBusy, setExecBusy] = useState(false);

  const [composeOpen, setComposeOpen] = useState(false);
  const [stackName, setStackName] = useState("my-stack");
  const [composeYaml, setComposeYaml] = useState("services:\n  web:\n    image: nginx:alpine\n    ports:\n      - \"8088:80\"\n");
  const [deployingCompose, setDeployingCompose] = useState(false);

  const load = async () => {
    setLoading(true);
    setApiError("");
    try {
      const res = await apiFetch<{
        installed: boolean;
        daemonRunning?: boolean;
        daemonError?: string;
        virtualization?: string;
        nestingHint?: string;
        version: string;
        composeVersion?: string;
        containers: DockerContainer[];
        images: DockerImage[];
      }>("/api/docker/overview");
      setInstalled(Boolean(res.installed));
      setDaemonRunning(res.daemonRunning !== false);
      setDaemonError(res.daemonError || "");
      setNestingHint(res.nestingHint || "");
      setVersion(res.version || "");
      setComposeVersion(res.composeVersion || "");
      setContainers(res.containers || []);
      setImages(res.images || []);

      if (res.installed && res.daemonRunning !== false && (res.containers || []).some((c) => String(c.State || "").toLowerCase() === "running")) {
        apiFetch<{ stats: DockerStat[] }>("/api/docker/stats")
          .then((st) => {
            const map: Record<string, DockerStat> = {};
            for (const s of st.stats || []) {
              map[s.ID] = s;
              map[s.Name] = s;
            }
            setStatsMap(map);
          })
          .catch(() => {});
      }
    } catch (err: unknown) {
      // A failed request (backend down / no /api proxy in preview) must NOT
      // render as "Docker not installed" — show the real API error instead.
      setApiError(err instanceof Error ? err.message : "Failed to query Docker");
      setInstalled(false);
      setDaemonRunning(false);
    } finally {
      setLoading(false);
    }
  };

  const setupDocker = async () => {
    setSetupBusy(true);
    try {
      await apiFetch("/api/docker/setup", { method: "POST" });
      p.toast("Docker setup complete", "Engine installed and daemon started — see terminal hint if LXC nesting is required on the host", "ok");
      await load();
    } catch (err: unknown) {
      p.toast("Docker setup failed", err instanceof Error ? err.message : "Setup script failed", "bad");
      await load();
    } finally {
      setSetupBusy(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startDaemon = async () => {
    setStartingDaemon(true);
    try {
      const res = await apiFetch<{ method?: string }>("/api/docker/daemon/start", { method: "POST" });
      p.toast("Docker Engine started", res.method ? `Started via ${res.method}` : "Docker daemon is active", "ok");
      await load();
    } catch (err: unknown) {
      p.toast("Start failed", err instanceof Error ? err.message : "Could not start Docker", "bad");
    } finally {
      setStartingDaemon(false);
    }
  };

  const act = async (id: string, action: "start" | "stop" | "restart" | "rm") => {
    setBusyId(id);
    try {
      await apiFetch(`/api/docker/containers/${encodeURIComponent(id)}/${action}`, { method: "POST" });
      p.toast("Docker updated", `Container ${action} completed`, "ok");
      await load();
    } catch (err: unknown) {
      p.toast("Action failed", err instanceof Error ? err.message : "Docker error", "bad");
    } finally {
      setBusyId(null);
    }
  };

  const viewLogs = async (c: DockerContainer) => {
    setBusyId(c.ID);
    try {
      const res = await apiFetch<{ logs: string }>(`/api/docker/containers/${encodeURIComponent(c.ID)}/logs?lines=200`);
      setLogsModal({ name: c.Names || c.ID, logs: res.logs || "(no container logs yet)" });
    } catch (err: unknown) {
      p.toast("Logs error", err instanceof Error ? err.message : "Could not read logs", "bad");
    } finally {
      setBusyId(null);
    }
  };

  const runExec = async () => {
    if (!execModal || !execCmd.trim() || execBusy) return;
    setExecBusy(true);
    try {
      const res = await apiFetch<{ exitCode: number; output: string }>(`/api/docker/containers/${encodeURIComponent(execModal.id)}/exec`, {
        method: "POST",
        body: JSON.stringify({ command: execCmd.trim() }),
      });
      setExecOut(`$ ${execCmd.trim()}  [exit ${res.exitCode}]\n${res.output}`);
    } catch (err: unknown) {
      setExecOut(err instanceof Error ? err.message : "Exec failed");
    } finally {
      setExecBusy(false);
    }
  };

  const pullImage = async () => {
    if (!pullName.trim()) return;
    setPulling(true);
    try {
      await apiFetch("/api/docker/pull", {
        method: "POST",
        body: JSON.stringify({ image: pullName.trim() }),
      });
      p.toast("Image pulled", pullName.trim(), "ok");
      setPullName("");
      await load();
    } catch (err: unknown) {
      p.toast("Pull failed", err instanceof Error ? err.message : "Docker pull error", "bad");
    } finally {
      setPulling(false);
    }
  };

  const removeImage = async (img: DockerImage) => {
    setBusyId(img.ID);
    try {
      await apiFetch(`/api/docker/images/${encodeURIComponent(img.ID)}`, { method: "DELETE" });
      p.toast("Image removed", `${img.Repository}:${img.Tag}`, "info");
      await load();
    } catch (err: unknown) {
      p.toast("Remove failed", err instanceof Error ? err.message : "Image is in use or could not be removed", "bad");
    } finally {
      setBusyId(null);
    }
  };

  const runContainer = async () => {
    if (!runImage.trim()) return;
    setRunningNew(true);
    try {
      await apiFetch("/api/docker/run", {
        method: "POST",
        body: JSON.stringify({
          image: runImage.trim(),
          name: runName.trim() || undefined,
          ports: runPorts.trim() || undefined,
          env: runEnv.trim() || undefined,
          volumes: runVolumes.trim() || undefined,
          restartPolicy: runRestart,
        }),
      });
      p.toast("Container started", runName.trim() || runImage.trim(), "ok");
      setRunOpen(false);
      setRunName("");
      setRunPorts("");
      setRunEnv("");
      setRunVolumes("");
      await load();
    } catch (err: unknown) {
      p.toast("Run failed", err instanceof Error ? err.message : "Docker run error", "bad");
    } finally {
      setRunningNew(false);
    }
  };

  const deployCompose = async () => {
    if (!stackName.trim() || !composeYaml.trim()) return;
    setDeployingCompose(true);
    try {
      await apiFetch("/api/docker/compose", {
        method: "POST",
        body: JSON.stringify({ name: stackName.trim(), yaml: composeYaml }),
      });
      p.toast("Compose stack deployed", stackName.trim(), "ok");
      setComposeOpen(false);
      await load();
    } catch (err: unknown) {
      p.toast("Compose failed", err instanceof Error ? err.message : "docker compose error", "bad");
    } finally {
      setDeployingCompose(false);
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Server"
        title="Docker Containers, Compose & Images"
        subtitle={installed ? `${version}${composeVersion ? ` · ${composeVersion}` : ""}` : "Run isolated apps, databases, and Compose stacks in containers."}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {installed && (
              <Badge tone={daemonRunning ? "ok" : "bad"} dot>
                {daemonRunning ? "Daemon Running" : "Daemon Stopped"}
              </Badge>
            )}
            <Button variant="outline" size="sm" icon={RefreshCw} loading={loading} onClick={() => void load()}>
              Refresh
            </Button>
            {installed && daemonRunning && (
              <>
                <Button variant="outline" size="sm" icon={Layers} onClick={() => setComposeOpen(true)}>
                  Compose Stack
                </Button>
                <Button size="sm" icon={Plus} onClick={() => setRunOpen(true)}>
                  Run Container
                </Button>
              </>
            )}
          </div>
        }
      />

      {!loading && apiError ? (
        <Card className="p-6 border border-bad/40">
          <EmptyState
            icon={AlertTriangle}
            title="Docker API unreachable"
            description={`Could not reach the Horeki backend (${apiError}). Is horeki-api.service running? In a browser preview without the backend this page cannot show real containers — check: sudo systemctl status horeki-api`}
            action={
              <div className="flex gap-2">
                <Button size="sm" variant="outline" icon={RefreshCw} onClick={() => void load()}>Retry</Button>
                <Button size="sm" variant="outline" icon={Terminal} onClick={() => p.navigate("terminal")}>Open Terminal</Button>
              </div>
            }
          />
        </Card>
      ) : !loading && !installed ? (
        <Card className="p-6">
          <EmptyState
            icon={Boxes}
            title="Docker Engine not installed"
            description={`One-click setup installs Docker + Compose v2 and diagnoses LXC nesting.${nestingHint ? ` ${nestingHint}` : ""}`}
            action={
              <div className="flex flex-wrap gap-2 justify-center">
                <Button size="sm" icon={Download} loading={setupBusy} onClick={() => void setupDocker()}>Setup Docker</Button>
                <Button size="sm" variant="outline" onClick={() => p.navigate("apps")}>Open App Store</Button>
                <Button size="sm" variant="outline" icon={Terminal} onClick={() => p.navigate("terminal")}>Open Terminal</Button>
              </div>
            }
          />
        </Card>
      ) : (
        <>
          {installed && !daemonRunning && (
            <Card className="p-4 border border-warn/40 bg-warn/10 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 text-xs">
                <AlertTriangle className="h-4 w-4 text-warn shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold text-fg">Docker daemon is not responding</p>
                  <p className="text-fg-3 mt-0.5 font-mono">{daemonError || "Cannot connect to /var/run/docker.sock"}</p>
                  {nestingHint && <p className="text-fg-2 mt-1.5">{nestingHint}</p>}
                </div>
              </div>
              <Button size="sm" icon={Play} loading={startingDaemon} onClick={() => void startDaemon()}>
                Start Docker Service
              </Button>
            </Card>
          )}

          <Card className="p-5 space-y-4">
            <CardHeader title={`Containers (${containers.length})`} icon={Boxes} />
            {containers.length === 0 ? (
              <p className="text-xs text-fg-3 py-4">No Docker containers found on this node.</p>
            ) : (
              <div className="space-y-2">
                {containers.map((c) => {
                  const running = String(c.State || "").toLowerCase() === "running";
                  const stat = statsMap[c.ID] || statsMap[c.Names];
                  return (
                    <div
                      key={c.ID}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-field px-4 py-3 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-fg">{c.Names}</span>
                          <Badge tone={running ? "ok" : "neutral"} dot={running}>{c.State || "stopped"}</Badge>
                          {running && stat && (
                            <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-hover text-fg-2">
                              CPU {stat.CPUPerc} · RAM {stat.MemUsage}
                            </span>
                          )}
                        </div>
                        <p className="font-mono text-[11px] text-fg-3 mt-0.5 truncate">
                          {c.Image} • {c.Status} {c.Ports ? `• ${c.Ports}` : ""}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {!running ? (
                          <Button size="sm" variant="outline" icon={Play} loading={busyId === c.ID} onClick={() => void act(c.ID, "start")}>
                            Start
                          </Button>
                        ) : (
                          <>
                            <Button size="sm" variant="outline" icon={Square} loading={busyId === c.ID} onClick={() => void act(c.ID, "stop")}>
                              Stop
                            </Button>
                            <Button size="sm" variant="outline" icon={Terminal} onClick={() => { setExecModal({ id: c.ID, name: c.Names }); setExecOut(""); }}>
                              Exec
                            </Button>
                          </>
                        )}
                        <Button size="sm" variant="outline" icon={RotateCw} loading={busyId === c.ID} onClick={() => void act(c.ID, "restart")}>
                          Restart
                        </Button>
                        <Button size="sm" variant="outline" icon={FileText} loading={busyId === c.ID} onClick={() => void viewLogs(c)}>
                          Logs
                        </Button>
                        <Button size="sm" variant="outline" icon={Trash2} loading={busyId === c.ID} onClick={() => void act(c.ID, "rm")}>
                          Remove
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>

          <Card className="p-5 space-y-4">
            <CardHeader title={`Local Images (${images.length})`} icon={Download} />
            <div className="flex gap-2">
              <Input
                value={pullName}
                onChange={(e) => setPullName(e.target.value)}
                placeholder="nginx:alpine, redis:7, postgres:16..."
                className="font-mono text-xs"
              />
              <Button size="sm" icon={Download} loading={pulling} disabled={!pullName.trim() || !daemonRunning} onClick={() => void pullImage()}>
                Pull Image
              </Button>
            </div>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {images.map((img, i) => (
                <div key={`${img.ID}-${i}`} className="rounded-xl border border-line bg-field px-3 py-2 text-xs flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-mono font-medium text-fg truncate">
                      {img.Repository}:{img.Tag}
                    </p>
                    <p className="text-[11px] text-fg-3 mt-0.5">{img.Size}</p>
                  </div>
                  <Button size="sm" variant="ghost" icon={Trash2} loading={busyId === img.ID} aria-label={`Remove ${img.Repository}:${img.Tag}`} onClick={() => void removeImage(img)} />
                </div>
              ))}
            </div>
          </Card>
        </>
      )}

      {/* Run Container Modal */}
      <Modal
        open={runOpen}
        onClose={() => setRunOpen(false)}
        title="Run Docker Container"
        description="Starts a detached container with ports, environment variables, and volumes."
        icon={Boxes}
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={() => setRunOpen(false)}>Cancel</Button>
            <Button icon={Play} loading={runningNew} disabled={!runImage.trim()} onClick={() => void runContainer()}>
              Start Container
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Image"><Input value={runImage} onChange={(e) => setRunImage(e.target.value)} placeholder="nginx:alpine" className="font-mono text-xs" autoFocus /></Field>
            <Field label="Container Name (optional)"><Input value={runName} onChange={(e) => setRunName(e.target.value)} placeholder="web-proxy" className="font-mono text-xs" /></Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Ports (e.g. 8080:80, 8443:443)"><Input value={runPorts} onChange={(e) => setRunPorts(e.target.value)} placeholder="8080:80" className="font-mono text-xs" /></Field>
            <Field label="Restart Policy">
              <Select
                ariaLabel="Restart policy"
                value={runRestart}
                onChange={setRunRestart}
                options={[
                  { value: "unless-stopped", label: "unless-stopped" },
                  { value: "always", label: "always" },
                  { value: "on-failure", label: "on-failure" },
                  { value: "no", label: "no" },
                ]}
              />
            </Field>
          </div>
          <Field label="Environment Variables (one KEY=VALUE per line)">
            <textarea aria-label="Container env vars" rows={2} value={runEnv} onChange={(e) => setRunEnv(e.target.value)} placeholder={"NODE_ENV=production\nPORT=3000"} className="w-full rounded-xl border border-line bg-field p-2.5 font-mono text-xs" />
          </Field>
          <Field label="Volumes (one /host/path:/container/path per line)">
            <textarea aria-label="Container volumes" rows={2} value={runVolumes} onChange={(e) => setRunVolumes(e.target.value)} placeholder="/var/www/site:/usr/share/nginx/html:ro" className="w-full rounded-xl border border-line bg-field p-2.5 font-mono text-xs" />
          </Field>
        </div>
      </Modal>

      {/* Container Exec Modal */}
      <Modal
        open={!!execModal}
        onClose={() => setExecModal(null)}
        title={`Exec · ${execModal?.name || ""}`}
        description="Run a shell command inside the running container."
        icon={Terminal}
        size="lg"
        footer={<Button onClick={() => setExecModal(null)}>Close</Button>}
      >
        <div className="space-y-3">
          <div className="flex gap-2">
            <Input value={execCmd} onChange={(e) => setExecCmd(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void runExec()} placeholder="ls -la /app" className="font-mono text-xs flex-1" />
            <Button size="sm" icon={Play} loading={execBusy} onClick={() => void runExec()}>Run</Button>
          </div>
          <pre className="rounded-xl border border-line bg-[#0b0f17] p-3 text-xs font-mono text-[#d7deeb] overflow-auto max-h-64 whitespace-pre-wrap">
            {execOut || "Enter a command above and click Run."}
          </pre>
        </div>
      </Modal>

      {/* Docker Compose Stack Modal */}
      <Modal
        open={composeOpen}
        onClose={() => !deployingCompose && setComposeOpen(false)}
        title="Deploy Docker Compose Stack"
        description="Saves docker-compose.yml under /opt/horeki/docker/<stack> and runs docker compose up -d."
        icon={Layers}
        size="lg"
        footer={
          <>
            <Button variant="ghost" disabled={deployingCompose} onClick={() => setComposeOpen(false)}>Cancel</Button>
            <Button icon={Play} loading={deployingCompose} onClick={() => void deployCompose()}>Deploy Stack</Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Stack Name"><Input value={stackName} onChange={(e) => setStackName(e.target.value)} className="font-mono text-xs" /></Field>
          <Field label="docker-compose.yml">
            <textarea aria-label="docker-compose.yml content" rows={10} value={composeYaml} onChange={(e) => setComposeYaml(e.target.value)} className="w-full rounded-xl border border-line bg-[#0b0f17] p-3 font-mono text-xs text-[#d7deeb]" />
          </Field>
        </div>
      </Modal>

      <Modal
        open={!!logsModal}
        onClose={() => setLogsModal(null)}
        title={`Logs · ${logsModal?.name || ""}`}
        icon={FileText}
        size="lg"
        footer={<Button onClick={() => setLogsModal(null)}>Close</Button>}
      >
        <pre className="rounded-xl border border-line bg-[#0b0f17] p-3 text-xs font-mono text-[#d7deeb] overflow-auto max-h-[55vh] whitespace-pre-wrap">
          {logsModal?.logs}
        </pre>
      </Modal>
    </div>
  );
}
