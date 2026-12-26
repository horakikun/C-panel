import { useMemo, type ReactNode } from "react";
import { Activity, AlertTriangle, ArrowUpRight, Cpu, Database, Globe, HardDrive, MemoryStick, Network, Server, ShieldCheck, Sparkles, Wifi, Zap } from "lucide-react";
import { usePanel } from "../store";
import { fmtMB, fmtShortClock, relTime } from "../data/mock";
import { Badge, Button, Card, CardHeader, KV, Progress, ToneIcon, type Tone } from "../components/ui";
import { BarChart, CoresBars, LineChart } from "../components/charts";
import { ProviderMark } from "../components/provider";

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

function fmtBytesGB(bytes: number) {
  return (bytes / (1024 ** 3)).toFixed(1);
}

function fmtUptime(sec: number) {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return `${d}d ${h}h ${m}m`;
}

export function askAi(prompt: string) {
  window.dispatchEvent(new CustomEvent("horeki:ai-open"));
  setTimeout(() => window.dispatchEvent(new CustomEvent("horeki:ai-prompt", { detail: prompt })), 120);
}

export function Overview() {
  const p = usePanel();
  const m = p.metrics;
  const live = p.liveStats;
  const canOpen = (mod: import("../types").Page) =>
    p.user.role !== "subuser" || !Array.isArray(p.user.allowedModules) || p.user.allowedModules.includes(mod);

  const cpu = live?.cpu.usagePercent ?? m.cpu[m.cpu.length - 1] ?? null;
  const mem = live?.memory.percent ?? m.mem[m.mem.length - 1] ?? null;
  const memUsedGB = live ? fmtBytesGB(live.memory.usedBytes) : "—";
  const memTotalGB = live ? fmtBytesGB(live.memory.totalBytes) : "—";

  const diskUsedGB = live ? fmtBytesGB(live.disk.usedBytes) : "—";
  const diskTotalGB = live ? fmtBytesGB(live.disk.totalBytes) : "—";
  const diskFreeGB = live ? fmtBytesGB(live.disk.freeBytes) : "—";
  const diskPercent = live ? live.disk.percent : null;
  const inodes = live?.disk?.inodes || null;

  const rxMB = live ? (live.network.rxBytes / (1024 * 1024)).toFixed(1) : "—";
  const txMB = live ? (live.network.txBytes / (1024 * 1024)).toFixed(1) : "—";

  const hostname = live?.hostname || "—";
  const cpuModel = live?.cpu.model || "Detecting CPU...";
  const cpuCores = live?.cpu.cores || 1;
  const loadAvgStr = live?.cpu.loadAvg ? live.cpu.loadAvg.join(" · ") : "0.00 · 0.00 · 0.00";
  const uptimeStr = live ? fmtUptime(live.uptimeSeconds) : "starting...";

  const labels = useMemo(() => m.cpu.map((_, i) => fmtShortClock(Date.now() - (m.cpu.length - 1 - i) * 2000)), [m.cpu]);

  const ai = p.assistants[0];

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between anim-fade-up">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold text-accent uppercase tracking-[0.14em] mb-1.5">Live server telemetry</p>
          <h1 className="text-2xl font-semibold tracking-tight text-fg">
            {greeting()}, {p.user.username}
          </h1>
          <p className="text-sm text-fg-3 mt-1">
            Connected to <span className="text-fg-2 font-medium">{hostname}</span> · Uptime {uptimeStr} · Load {loadAvgStr}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Badge tone={live ? "ok" : "warn"} dot pulse>
            {live ? "Live API Connected" : "Syncing Telemetry..."}
          </Badge>
          <Badge tone="neutral">
            <Server className="h-3 w-3" /> {hostname}
          </Badge>
        </div>
      </div>

      {/* Auto 90% Inode Warning Banner */}
      {inodes && inodes.percent >= 90 && (
        <div className="rounded-xl border border-warn/50 bg-warn/10 px-4 py-3 flex items-center gap-3 text-xs text-fg anim-fade-up">
          <AlertTriangle className="h-4 w-4 text-warn shrink-0" />
          <p>
            <span className="font-semibold text-warn">Inode quota warning ({inodes.percent}% used):</span>{" "}
            {inodes.used.toLocaleString()} of {inodes.limit.toLocaleString()} files/folders used in your workspace. Remove unused cache/logs or request a higher inode limit.
          </p>
        </div>
      )}

      {/* Real KPIs */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi
          icon={<Cpu className="h-4 w-4" />}
          label="CPU load"
          value={cpu !== null ? cpu.toFixed(1) : "—"}
          unit={cpu !== null ? "%" : ""}
          sub={`${cpuCores} vCPU · ${cpuModel}`}
          chip={cpu === null ? "Collecting" : cpu > 80 ? "High" : "Optimal"}
          chipTone={cpu === null ? "neutral" : cpu > 80 ? "warn" : "ok"}
          onClick={() => { if (canOpen("logs")) p.navigate("logs"); }}
        >
          <CoresBars values={m.cores} />
        </Kpi>

        <Kpi
          icon={<MemoryStick className="h-4 w-4" />}
          label="Memory (RAM)"
          value={memUsedGB}
          unit={live ? ` / ${memTotalGB} GB` : ""}
          sub={mem !== null ? `Live Linux memory · ${mem.toFixed(1)}%` : "Collecting memory sample…"}
          chip={mem === null ? "Collecting" : mem > 85 ? "High" : "Healthy"}
          chipTone={mem === null ? "neutral" : mem > 85 ? "warn" : "ok"}
          onClick={() => { if (canOpen("logs")) p.navigate("logs"); }}
          delay={60}
        >
          <div className="w-28 shrink-0">
            <Progress value={mem ?? 0} tone={mem !== null && mem > 85 ? "warn" : "accent"} size="sm" />
            <p className="text-[11px] text-fg-3 mt-1.5 tabular">{mem !== null ? `${mem.toFixed(1)}% in use` : "—"}</p>
          </div>
        </Kpi>

        <Kpi
          icon={<HardDrive className="h-4 w-4" />}
          label="Root storage"
          value={diskUsedGB}
          unit={live ? ` / ${diskTotalGB} GB` : ""}
          sub={
            inodes
              ? `Inodes ${inodes.used.toLocaleString()} / ${inodes.limit.toLocaleString()} (${inodes.percent}%)`
              : live
                ? `${diskFreeGB} GB available on /`
                : "Collecting disk stats…"
          }
          chip={
            inodes?.warning
              ? "Inodes ≥ 90%"
              : diskPercent === null
                ? "Collecting"
                : diskPercent > 85
                  ? "Low space"
                  : "Healthy"
          }
          chipTone={inodes?.warning ? "warn" : diskPercent === null ? "neutral" : diskPercent > 85 ? "warn" : "ok"}
          onClick={() => { if (canOpen("files")) p.navigate("files"); }}
          delay={120}
        >
          <div className="w-28 shrink-0">
            <Progress value={diskPercent ?? 0} size="sm" tone="info" />
            <p className="text-[11px] text-fg-3 mt-1.5 tabular">{diskPercent !== null ? `${diskPercent}% used` : "—"}</p>
          </div>
        </Kpi>

        <Kpi
          icon={<Network className="h-4 w-4" />}
          label="Network I/O"
          value={rxMB}
          unit={live ? " MB RX" : ""}
          sub={live ? `TX: ${txMB} MB · Active interfaces` : "Collecting network stats…"}
          chip={live ? "Online" : "Collecting"}
          chipTone={live ? "ok" : "neutral"}
          onClick={() => { if (canOpen("logs")) p.navigate("logs"); }}
          delay={180}
        >
          <div className="w-28 shrink-0">
            <Progress value={100} size="sm" tone="ok" />
            <p className="text-[11px] text-fg-3 mt-1.5 tabular">TX {txMB} MB</p>
          </div>
        </Kpi>
      </div>

      {/* Live Chart + Real Host Specs */}
      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2 anim-fade-up">
          <CardHeader title="Real-time resource utilization" subtitle="Live CPU and RAM telemetry from /proc" icon={Activity} actions={<Badge tone="accent" dot pulse>live · 2s</Badge>} />
          <div className="px-3 pb-3">
            <LineChart labels={labels} height={250} series={[{ name: "CPU %", color: "var(--accent)", data: m.cpu }, { name: "Memory %", color: "#38bdf8", data: m.mem, dashed: true }]} />
          </div>
        </Card>

        <Card className="anim-fade-up" style={{ animationDelay: "80ms" }}>
          <CardHeader
            title="Node hardware & OS"
            subtitle={`${hostname} · Live Kernel Info`}
            icon={Server}
            actions={
              canOpen("software") ? (
                <Button size="sm" variant="ghost" icon={ArrowUpRight} onClick={() => p.navigate("software")}>
                  Stack
                </Button>
              ) : undefined
            }
          />
          <div className="px-5 pb-4 grid grid-cols-2 gap-x-5">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-fg-3 mt-1 mb-1">System</p>
              <KV k="Hostname" v={hostname} mono />
              <KV k="Platform" v={live?.platform || "Linux"} mono />
              <KV k="Uptime" v={uptimeStr} />
              <KV k="Load Avg" v={loadAvgStr} mono />
            </div>
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-fg-3 mt-1 mb-1">Compute</p>
              <KV k="Cores" v={`${cpuCores} vCPU`} />
              <KV k="RAM" v={`${memTotalGB} GB`} />
              <KV k="Disk" v={`${diskTotalGB} GB`} />
              <KV k="Web Server" v="Nginx" />
            </div>
            <div className="col-span-2">
              <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-fg-3 mt-2 mb-1">Processor</p>
              <p className="text-xs font-mono text-fg-2 truncate">{cpuModel}</p>
            </div>
          </div>
        </Card>
      </div>

      {/* Domains + Activity + AI */}
      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2 anim-fade-up">
          <CardHeader
            title="Hosted websites & Nginx vHosts"
            subtitle={`${p.domains.length} active domains on ${hostname}`}
            icon={Globe}
            actions={
              <Button size="sm" variant="ghost" icon={ArrowUpRight} onClick={() => p.navigate("domains")}>
                Manage domains
              </Button>
            }
          />
          {p.domains.length === 0 ? (
            <div className="px-5 py-8 text-center">
              <p className="text-sm font-medium text-fg">No domains configured yet</p>
              <p className="text-xs text-fg-3 mt-1">Add your first domain to automatically generate an Nginx vHost and web root.</p>
              <Button size="sm" className="mt-3" onClick={() => p.navigate("domains")}>
                Add Domain
              </Button>
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {p.domains.slice(0, 5).map((d) => (
                <li key={d.id}>
                  <button onClick={() => p.navigate("domains", { open: d.id })} className="w-full flex items-center gap-4 px-5 py-3 text-left hover:bg-hover transition">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-accent/12 text-accent text-xs font-semibold uppercase">{d.name[0]}</span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-fg truncate">{d.name}</p>
                      <p className="text-[11px] text-fg-3 truncate">{d.root}</p>
                    </div>
                    {d.ssl ? (
                      <Badge tone="ok">
                        <ShieldCheck className="h-3 w-3" /> SSL
                      </Badge>
                    ) : (
                      <Badge tone="neutral">HTTP</Badge>
                    )}
                    <Badge tone={d.status === "active" ? "ok" : "warn"} dot pulse={d.status === "provisioning"} className="w-[86px] justify-center">
                      {d.status}
                    </Badge>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="anim-fade-up" style={{ animationDelay: "120ms" }}>
          {ai ? (
            <>
              <CardHeader title="AI assistant" subtitle="Connected · reading server context" icon={Sparkles} actions={<Badge tone="ok" dot pulse>{ai.model}</Badge>} />
              <div className="px-5 pb-5">
                <div className="rounded-xl border border-line bg-field p-3 flex items-center gap-3">
                  <ProviderMark provider={ai.provider} />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-fg truncate">{ai.name}</p>
                    <p className="text-[11px] text-fg-3">{ai.requests} requests · last used {relTime(ai.lastUsed)}</p>
                  </div>
                </div>
                <Button className="w-full mt-3" icon={Zap} onClick={() => p.setAiOpen(true)}>
                  Open chat
                </Button>
              </div>
            </>
          ) : (
            <>
              <CardHeader title="AI assistant" subtitle="Bring your own model" icon={Sparkles} />
              <div className="px-5 pb-5">
                <div className="rounded-xl border border-dashed border-line-2 p-4 text-center">
                  <span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-accent/12 text-accent">
                    <Sparkles className="h-5 w-5" />
                  </span>
                  <p className="text-sm font-semibold text-fg mt-3">Attach your AI</p>
                  <p className="text-xs text-fg-3 mt-1 leading-relaxed">Connect OpenAI, Anthropic, Gemini, or local Ollama to manage {hostname} with AI.</p>
                </div>
                <Button className="w-full mt-3" icon={Sparkles} onClick={() => p.navigate("ai", { attach: true })}>
                  Attach an assistant
                </Button>
              </div>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}

function Kpi({
  icon,
  label,
  value,
  unit,
  sub,
  chip,
  chipTone,
  children,
  onClick,
  delay = 0,
}: {
  icon: ReactNode;
  label: string;
  value: ReactNode;
  unit: string;
  sub: string;
  chip: string;
  chipTone: Tone;
  children?: ReactNode;
  onClick: () => void;
  delay?: number;
}) {
  return (
    <Card hover onClick={onClick} className="p-5 cursor-pointer anim-fade-up" style={{ animationDelay: `${delay}ms` }}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-medium text-fg-2">
          <span className="text-accent">{icon}</span>
          {label}
        </div>
        <Badge tone={chipTone} dot pulse>
          {chip}
        </Badge>
      </div>
      <div className="mt-4 flex items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[34px] font-semibold tracking-tight tabular text-fg leading-none">
            {value}
            <span className="text-lg text-fg-3 font-medium">{unit}</span>
          </p>
          <p className="text-xs text-fg-3 mt-2 truncate">{sub}</p>
        </div>
        {children}
      </div>
    </Card>
  );
}