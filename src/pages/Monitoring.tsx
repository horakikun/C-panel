import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity, AlertTriangle, ArrowDown, ChevronsUpDown, Clock, Cpu, Download, FileText, Gauge, HardDrive, List, MemoryStick, Network,
  Pause, Play, RefreshCw, Search, ScrollText, Server, Sparkles, Terminal, Trash2, ArrowUp,
} from "lucide-react";
import { usePanel } from "../store";
import { apiFetch } from "../utils/api";
import { askAi } from "./Overview";
import { Badge, Button, Card, CardHeader, EmptyState, Input, KV, PageHeader, Progress, Select, Stat, Td, Th, Tabs } from "../components/ui";
import { LineChart, Sparkline } from "../components/charts";
import {
  driveTypeTone, fmtBitrate, fmtBytes, fmtClock, fmtNum, fmtPct, fmtRate, fmtUptime, rateScale,
  type DiskData, type LogLevel, type LogSource, type LogsData, type LogSourcesData, type MetricsData, type ProcessesData, type Proc,
} from "../lib/monitoring";

/* Logs & Monitoring — rebuilt to read ONLY real /api/monitoring/* data.
   No seed arrays, no random generators, no fallback demo values:
   empty log  -> "No entries in this log yet"
   cold start -> "collecting…" (deltaValid=false from the collector)
   missing HW -> "—" / "Unavailable in container"                        */

type View = "cpu" | "memory" | "disk" | "network" | "processes";
const HIST_WS = 80;

interface Hist {
  times: number[];
  cpu: (number | null)[]; user: (number | null)[]; system: (number | null)[]; iowait: (number | null)[];
  memPct: (number | null)[];
  rx: (number | null)[]; tx: (number | null)[];
  diskRead: Record<string, (number | null)[]>;
  diskWrite: Record<string, (number | null)[]>;
}
const emptyHist = (): Hist => ({ times: [], cpu: [], user: [], system: [], iowait: [], memPct: [], rx: [], tx: [], diskRead: {}, diskWrite: {} });
const pushN = (arr: (number | null)[], v: number | null): (number | null)[] => [...arr.slice(-(HIST_WS - 1)), v];
const diskKey = (d: DiskData) => `${d.mount}|${d.source}`;

function statusTone(s: number | null): string {
  if (s === null) return "text-fg-3";
  if (s < 300) return "text-ok font-semibold";
  if (s < 400) return "text-info font-semibold";
  if (s < 500) return "text-warn font-semibold";
  return "text-bad font-semibold";
}

function HighlightedLine({ raw, status, severity }: { raw: string; status: number | null; severity: string }) {
  const parts = raw.split(/(\[[^\]]+\]|\b\d{1,3}(?:\.\d{1,3}){3}\b|"(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)[^"]*"|\b\d{3}\b)/g);
  return (
    <p className="whitespace-pre-wrap break-all leading-relaxed">
      {severity !== "info" && (
        <span className={`mr-2 inline-block rounded px-1 text-[9px] font-bold uppercase ${severity === "error" ? "bg-bad/20 text-bad" : "bg-warn/20 text-warn"}`}>{severity}</span>
      )}
      {parts.map((seg, i) => {
        if (seg.startsWith("[") && seg.endsWith("]")) return <span key={i} className="text-[#c4b5fd]">{seg}</span>;
        if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(seg)) return <span key={i} className="text-info">{seg}</span>;
        if (seg.startsWith('"GET') || seg.startsWith('"POST') || seg.startsWith('"PUT') || seg.startsWith('"PATCH') || seg.startsWith('"DELETE') || seg.startsWith('"HEAD') || seg.startsWith('"OPTIONS')) return <span key={i} className="text-emerald-300">{seg}</span>;
        if (status !== null && seg === String(status)) return <span key={i} className={statusTone(status)}>{seg}</span>;
        return <span key={i}>{seg}</span>;
      })}
    </p>
  );
}

type SortKey = "cpuPercent" | "ramBytes" | "pid" | "name";
export function LogsPage() {
  const p = usePanel();
  const [view, setView] = useState<View>("cpu");
  const [cpuMode, setCpuMode] = useState<"overall" | "cores">("overall");
  const [metrics, setMetrics] = useState<MetricsData | null>(null);
  const [procData, setProcData] = useState<ProcessesData | null>(null);
  const [hist, setHist] = useState<Hist>(emptyHist);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [intervalMs, setIntervalMs] = useState(1000);
  const [ifaceSel, setIfaceSel] = useState("");
  const [diskSel, setDiskSel] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "cpuPercent", dir: -1 });
  const [clearingCache, setClearingCache] = useState(false);
  const [dropCaches, setDropCaches] = useState<"unknown" | "writable" | "restricted" | "missing">("unknown");
  const clearCacheInFlight = useRef(false);

  const clearMemoryCache = async () => {
    if (clearCacheInFlight.current) return;
    if (dropCaches === "restricted" || dropCaches === "missing") {
      p.toast("Cache not cleared", "Restricted in unprivileged LXC", "warn");
      return;
    }
    clearCacheInFlight.current = true;
    setClearingCache(true);
    try {
      const res = await apiFetch<{ ok: boolean; restricted?: boolean; dropCaches?: "unknown" | "writable" | "restricted" | "missing"; message?: string }>(
        "/api/monitoring/clear-cache",
        { method: "POST" }
      );
      if (res.dropCaches) setDropCaches(res.dropCaches);
      p.toast("Memory cache cleared", res.message || "Linux page-cache dropped", "ok");
    } catch (err: any) {
      const msg = err?.message || "Restricted in unprivileged LXC";
      if (err?.status === 403 || /unprivileged|restricted|root/i.test(msg)) {
        setDropCaches("restricted");
      }
      p.toast("Cache not cleared", msg, "warn");
    } finally {
      setClearingCache(false);
      clearCacheInFlight.current = false;
    }
  };

  /* logs */
  const [logSource, setLogSource] = useState<LogSource>("access");
  const [vhost, setVhost] = useState("");
  const [level, setLevel] = useState<LogLevel>("all");
  const [statusClass, setStatusClass] = useState("");
  const [query, setQuery] = useState("");
  const [qApplied, setQApplied] = useState("");
  const [logs, setLogs] = useState<LogsData | null>(null);
  const [logsLoading, setLogsLoading] = useState(true);
  const [logsPaused, setLogsPaused] = useState(false);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [cleared, setCleared] = useState(false);
  const [sources, setSources] = useState<LogSourcesData | null>(null);
  const [stick, setStick] = useState(true);
  const logBoxRef = useRef<HTMLDivElement>(null);

  useEffect(() => { const t = setTimeout(() => setQApplied(query.trim()), 400); return () => clearTimeout(t); }, [query]);

  /* ── live metrics + processes polling (real /proc telemetry only) ── */
  useEffect(() => {
    if (paused) return;
    let active = true;
    const poll = async () => {
      try {
        const qs = ifaceSel ? `?iface=${encodeURIComponent(ifaceSel)}` : "";
        const [m, pr] = await Promise.all([
          apiFetch<MetricsData>(`/api/monitoring/metrics${qs}`),
          apiFetch<ProcessesData>("/api/monitoring/processes?limit=30").catch(() => null),
        ]);
        if (!active) return;
        setMetrics(m);
        if (m.dropCaches) setDropCaches((prev) => (prev === "restricted" ? "restricted" : m.dropCaches!));
        if (pr) setProcData(pr);
        setError(null);
        setHist((h) => {
          const diskRead: Record<string, (number | null)[]> = { ...h.diskRead };
          const diskWrite: Record<string, (number | null)[]> = { ...h.diskWrite };
          for (const d of m.disks) {
            const k = diskKey(d);
            diskRead[k] = pushN(diskRead[k] || [], d.readBps);
            diskWrite[k] = pushN(diskWrite[k] || [], d.writeBps);
          }
          return {
            times: [...h.times.slice(-(HIST_WS - 1)), m.timestamp],
            cpu: pushN(h.cpu, m.cpu.usagePercent), user: pushN(h.user, m.cpu.user),
            system: pushN(h.system, m.cpu.system), iowait: pushN(h.iowait, m.cpu.iowait),
            memPct: pushN(h.memPct, m.memory.usedPercent),
            rx: [...h.rx.slice(-(HIST_WS - 1)), m.network.rxBps], tx: [...h.tx.slice(-(HIST_WS - 1)), m.network.txBps],
            diskRead, diskWrite,
          };
        });
      } catch (e: any) {
        if (active) setError(e?.message || "Monitoring API unreachable");
      } finally {
        if (active) setLoading(false);
      }
    };
    poll();
    const id = setInterval(poll, intervalMs);
    return () => { active = false; clearInterval(id); };
  }, [paused, intervalMs, ifaceSel]);

  /* ── log sources (discovered files) ── */
  useEffect(() => {
    apiFetch<LogSourcesData>("/api/monitoring/logs/sources").then(setSources).catch(() => setSources(null));
  }, []);

  /* ── log tail polling ── */
  useEffect(() => {
    if (logsPaused) return;
    let active = true;
    const params = new URLSearchParams({ source: logSource, lines: "300", level, status: statusClass, q: qApplied });
    if (vhost) params.set("vhost", vhost);
    const poll = async () => {
      try {
        const d = await apiFetch<LogsData>(`/api/monitoring/logs?${params.toString()}`);
        if (!active) return;
        setLogs(d); setLogsError(null); setCleared(false);
      } catch (e: any) {
        if (active) setLogsError(e?.message || "Could not read log file");
      } finally {
        if (active) setLogsLoading(false);
      }
    };
    setLogsLoading(true);
    poll();
    const id = setInterval(poll, Math.max(intervalMs, 2000));
    return () => { active = false; clearInterval(id); };
  }, [logsPaused, logSource, vhost, level, statusClass, qApplied, intervalMs]);

  useEffect(() => {
    setVhost(""); setLogs(null); setCleared(false);
  }, [logSource]);

  useEffect(() => {
    const el = logBoxRef.current;
    if (el && stick) el.scrollTop = el.scrollHeight;
  }, [logs, stick]);

  const labels = useMemo(() => hist.times.map((t) => fmtClock(t)), [hist.times]);
  const selIface = metrics?.network.interfaces.find((i) => i.name === metrics.network.selectedInterface) || metrics?.network.interfaces.find((i) => i.name !== "lo") || null;
  const primaryDisk = metrics?.disks.find((d) => d.mount === "/") || metrics?.disks[0] || null;
  const disk = metrics?.disks.find((d) => `${d.mount}|${d.source}` === diskSel) || primaryDisk;
  const netScale = useMemo(() => rateScale([...hist.rx, ...hist.tx, metrics?.network.rxBps ?? null, metrics?.network.txBps ?? null], "bits"), [hist.rx, hist.tx, metrics?.network.rxBps, metrics?.network.txBps]);
  const diskHistRead = disk ? hist.diskRead[diskKey(disk)] || [] : [];
  const diskHistWrite = disk ? hist.diskWrite[diskKey(disk)] || [] : [];
  const diskScale = useMemo(() => rateScale([...diskHistRead, ...diskHistWrite, disk?.readBps ?? null, disk?.writeBps ?? null], "bytes"), [diskHistRead, diskHistWrite, disk?.readBps, disk?.writeBps]);

  const sortedProcs = useMemo(() => {
    const list = [...(procData?.processes || [])];
    const k = sort.key;
    list.sort((a, b) => {
      let c = 0;
      if (k === "cpuPercent") c = (a.cpuPercent ?? -1) - (b.cpuPercent ?? -1);
      else if (k === "ramBytes") c = a.ramBytes - b.ramBytes;
      else if (k === "pid") c = a.pid - b.pid;
      else c = a.name.localeCompare(b.name);
      return c * sort.dir;
    });
    return list;
  }, [procData, sort]);

  const toggleSort = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: (s.dir * -1) as 1 | -1 } : { key, dir: -1 }));

  const explainWithAi = () => {
    const lines = (logs?.entries || []).filter((e) => e.severity !== "info").slice(-60);
    if (!lines.length) {
      p.toast("No error lines in view", "Only real, currently visible error lines are sent. Switch to the Error Log or clear filters first.", "warn");
      return;
    }
    askAi(`Explain these real ${logs?.source} log lines from ${logs?.file.path} on ${metrics?.hostname ?? "this server"}. Group the errors by root cause and suggest concrete fixes:\n\n${lines.map((e) => e.raw).join("\n")}`);
  };

  const exportLogs = () => {
    const text = (logs?.entries || []).map((e) => e.raw).join("\n");
    const blob = new Blob([text ? text + "\n" : ""], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `horeki-${logs?.source || logSource}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.log`;
    a.click();
    URL.revokeObjectURL(url);
    p.toast("Log exported", `${logs?.entries.length || 0} real lines written to the .log file`, "ok");
  };

  const headerActions = (
    <>
      <Select
        ariaLabel="Metrics sampling interval"
        h="sm" value={String(intervalMs)} onChange={(v) => setIntervalMs(Number(v))}
        options={[{ value: "1000", label: "1s sample" }, { value: "2000", label: "2s sample" }, { value: "5000", label: "5s sample" }]}
        className="w-32"
      />
      <Button size="sm" variant="outline" icon={paused ? Play : Pause} onClick={() => setPaused((v) => !v)}>{paused ? "Resume live" : "Pause live"}</Button>
      <Button size="sm" variant="outline" icon={Sparkles} onClick={explainWithAi}>Explain errors with AI</Button>
    </>
  );

  if (loading && !metrics) {
    return (
      <div className="space-y-5">
        <PageHeader eyebrow="Server" title="Logs & Monitoring" subtitle="Reading live Ubuntu telemetry from /proc — one moment…" actions={headerActions} />
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Card key={i} className="h-[104px] shimmer" />)}</div>
        <Card className="h-64 shimmer" />
      </div>
    );
  }

  const cpu = metrics?.cpu;
  const mem = metrics?.memory;
  const collecting = Boolean(metrics && !metrics.deltaValid);

  const railItem = (id: View, Icon: typeof Cpu, label: string, value: string, sub: string, spark: (number | null)[]) => {
    const cleanSpark = spark.filter((v): v is number => v !== null && Number.isFinite(v));
    return (
      <button
        key={id} onClick={() => setView(id)}
        className={`w-full rounded-xl px-3 py-3 text-left transition border ${view === id ? "bg-accent/12 border-accent/50" : "border-transparent hover:bg-hover"}`}
      >
        <span className="flex items-center gap-2.5">
          <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ${view === id ? "bg-accent text-white" : "bg-accent/12 text-accent"}`}><Icon className="h-4 w-4" /></span>
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-medium text-fg truncate">{label}</span>
            <span className="block text-[11px] text-fg-3 truncate">{sub}</span>
          </span>
          <span className="text-sm font-semibold text-fg tabular shrink-0">{value}</span>
        </span>
        {cleanSpark.length > 1 && <Sparkline data={cleanSpark} height={28} className="mt-2" />}
      </button>
    );
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Server" title="Logs & Monitoring"
        subtitle="Task-Manager view of this Ubuntu host — every number below is read live from /proc, /sys and the real log files. Nothing is simulated."
        actions={headerActions}
      />

      {error && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-bad/40 bg-bad/10 px-4 py-3 text-sm text-fg">
          <AlertTriangle className="h-4 w-4 text-bad shrink-0" />
          <p className="flex-1 min-w-[220px]"><span className="font-medium">Monitoring API unreachable:</span> <span className="text-fg-2">{error}</span>{metrics && <span className="text-fg-3"> — showing last real sample from {fmtClock(metrics.timestamp)}.</span>}</p>
          <Button size="sm" variant="outline" icon={RefreshCw} onClick={() => { setPaused(false); setLoading(true); }}>Retry</Button>
        </div>
      )}

      {/* status strip */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {paused ? <Badge tone="warn" dot>Paused — last sample {metrics ? fmtClock(metrics.timestamp) : "—"}</Badge>
          : collecting ? <Badge tone="accent" dot pulse>Collecting first sample…</Badge>
          : <Badge tone="ok" dot pulse>Live · /proc + /sys</Badge>}
        {metrics && <Badge tone="neutral"><Server className="h-3 w-3" /> {metrics.hostname}</Badge>}
        {metrics && <Badge tone="neutral"><Clock className="h-3 w-3" /> uptime {fmtUptime(metrics.uptimeSeconds)}</Badge>}
        {metrics?.memory.cgroupLimited && <Badge tone="warn">LXC cgroup limit {fmtBytes(metrics.memory.cgroupLimitBytes)} (host {fmtBytes(metrics.memory.hostTotalBytes)})</Badge>}
        {cpu?.cgroupCpuQuotaCores ? <Badge tone="warn">CPU quota {cpu.cgroupCpuQuotaCores} cores</Badge> : null}
        <span className="ml-auto text-fg-3 tabular">{metrics ? `sampled ${fmtClock(metrics.timestamp)}${metrics.sampleIntervalMs ? ` · +${metrics.sampleIntervalMs}ms` : ""}` : ""}</span>
      </div>

      {/* summary strip */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="CPU" value={cpu ? fmtPct(cpu.usagePercent) : "—"} sub={cpu ? `${cpu.logicalCores} logical · ${cpu.model ?? ""}` : ""} icon={Cpu} tone="accent" onClick={() => setView("cpu")} className="anim-fade-up" />
        <Stat label="Memory" value={mem ? fmtBytes(mem.usedBytes) : "—"} sub={mem ? `of ${fmtBytes(mem.totalBytes)} · ${fmtPct(mem.usedPercent)}` : ""} icon={MemoryStick} tone="info" onClick={() => setView("memory")} className="anim-fade-up" style={{ animationDelay: "40ms" }} />
        <Stat label="Disk · root fs" value={primaryDisk ? fmtPct(primaryDisk.usedPercent) : "—"} sub={primaryDisk ? `${fmtBytes(primaryDisk.usedBytes)} / ${fmtBytes(primaryDisk.totalBytes)} · ${primaryDisk.mount}` : ""} icon={HardDrive} tone="ok" onClick={() => setView("disk")} className="anim-fade-up" style={{ animationDelay: "80ms" }} />
        <Stat label="Network RX / TX" value={metrics ? fmtRate(metrics.network.rxBps) : "—"} sub={metrics ? `↑ ${fmtRate(metrics.network.txBps)} · ${metrics.network.selectedInterface ?? ""}` : ""} icon={Network} tone="accent" onClick={() => setView("network")} className="anim-fade-up" style={{ animationDelay: "120ms" }} />
      </div>

      <div className="grid gap-4 lg:grid-cols-[256px_minmax(0,1fr)] items-start">
        {/* Task Manager rail */}
        <Card className="p-2 flex lg:flex-col gap-1 overflow-x-auto anim-fade-up">
          {railItem("cpu", Cpu, "CPU", cpu ? fmtPct(cpu.usagePercent) : "—", cpu?.model || "—", hist.cpu)}
          {railItem("memory", MemoryStick, "Memory", mem ? fmtPct(mem.usedPercent) : "—", mem ? `${fmtBytes(mem.usedBytes)} / ${fmtBytes(mem.totalBytes)}` : "—", hist.memPct)}
          {railItem("disk", HardDrive, "Disk", primaryDisk ? fmtPct(primaryDisk.usedPercent) : "—", primaryDisk ? `${primaryDisk.driveType} · ${primaryDisk.mount}` : "—", primaryDisk ? (hist.diskRead[diskKey(primaryDisk)] || []) : [])}
          {railItem("network", Network, "Network", metrics ? fmtBitrate(metrics.network.rxBps) : "—", metrics?.network.selectedInterface || "—", hist.rx)}
          {railItem("processes", List, "Processes & Services", procData ? String(procData.totalProcesses) : "—", procData ? `${procData.services.filter((s) => s.status === "running").length} services running` : "—", [])}
        </Card>

        {/* Detail pane */}
        <Card className="anim-fade-up min-w-0" style={{ animationDelay: "60ms" }}>
          {collecting && (
            <div className="mx-5 mt-4 rounded-xl border border-accent/40 bg-accent/10 px-4 py-2.5 text-xs text-fg-2 flex items-center gap-2">
              <Gauge className="h-4 w-4 text-accent shrink-0" />
              Collecting the first real sample — CPU/network/disk rates need two /proc snapshots ~1s apart. No values are invented in the meantime.
            </div>
          )}

          {view === "cpu" && cpu && (
            <div className="anim-fade-in">
              <CardHeader title="CPU" subtitle={`${cpu.model ?? "Unknown CPU"} · ${cpu.physicalCores ?? "—"} physical / ${cpu.logicalCores} logical cores${cpu.freqGHz ? ` · ${cpu.freqGHz} GHz` : ""}`} icon={Cpu}
                actions={<Tabs tabs={[{ id: "overall", label: "Overall" }, { id: "cores", label: "Per-core" }]} value={cpuMode} onChange={setCpuMode} />} />
              <div className="px-3 pb-2">
                {cpuMode === "overall" ? (
                  <LineChart labels={labels} height={210} yMax={100} series={[
                    { name: "Usage", color: "var(--accent)", data: hist.cpu },
                    { name: "User", color: "#38bdf8", data: hist.user, dashed: true },
                    { name: "System", color: "#fbbf24", data: hist.system, dashed: true },
                    { name: "IOWait", color: "#fb7185", data: hist.iowait, dashed: true },
                  ]} />
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-2 px-2 py-2">
                    {cpu.perCore.map((v, i) => (
                      <div key={i} className="rounded-xl border border-line bg-field p-3">
                        <div className="flex items-baseline justify-between"><p className="text-[11px] text-fg-3 font-medium">CPU {i}</p><p className="text-sm font-semibold tabular text-fg">{v === null ? "—" : `${v.toFixed(1)}%`}</p></div>
                        <div className="mt-2 h-2 rounded-full bg-hover overflow-hidden"><div className="h-full rounded-full transition-all duration-500" style={{ width: `${v ?? 0}%`, background: v !== null && v > 85 ? "var(--bad)" : v !== null && v > 60 ? "var(--warn)" : "var(--accent)" }} /></div>
                      </div>
                    ))}
                    {cpu.perCore.length === 0 && <p className="text-sm text-fg-3 col-span-full py-6 text-center">No per-core data reported by /proc/stat on this host.</p>}
                  </div>
                )}
              </div>
              <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-x-8 px-5 pb-4">
                <KV k="Model" v={cpu.model ?? "—"} />
                <KV k="Clock" v={cpu.freqGHz ? `${cpu.freqGHz} GHz` : "—"} mono />
                <KV k="Load average (1/5/15m)" v={cpu.loadAvg.map((n) => n.toFixed(2)).join(" · ")} mono />
                <KV k="User / System / IOWait" v={`${fmtPct(cpu.user)} · ${fmtPct(cpu.system)} · ${fmtPct(cpu.iowait)}`} mono />
                <KV k="Nice / IRQ / SoftIRQ / Steal" v={`${fmtPct(cpu.nice)} · ${fmtPct(cpu.irq)} · ${fmtPct(cpu.softirq)} · ${fmtPct(cpu.steal)}`} mono />
                <KV k="Processes (running/total)" v={`${fmtNum(cpu.runningProcesses)} / ${fmtNum(cpu.totalProcesses)}`} mono />
                <KV k="Context switches/s" v={cpu.contextSwitchesPerSec === null ? "—" : fmtNum(cpu.contextSwitchesPerSec, 0)} mono />
                <KV k="Uptime" v={metrics ? fmtUptime(metrics.uptimeSeconds) : "—"} mono />
                <KV k="cgroup CPU quota" v={cpu.cgroupCpuQuotaCores ? `${cpu.cgroupCpuQuotaCores} cores` : "none (host-wide)"} mono />
              </div>
            </div>
          )}

          {view === "memory" && mem && (
            <div className="anim-fade-in">
              <CardHeader
                title="Memory"
                subtitle={`${fmtBytes(mem.usedBytes)} used of ${fmtBytes(mem.totalBytes)}${mem.cgroupLimited ? " (cgroup limit applied)" : ""} · swap ${fmtBytes(mem.swap.usedBytes)} / ${fmtBytes(mem.swap.totalBytes)}`}
                icon={MemoryStick}
                actions={
                  <Button
                    size="sm"
                    variant="outline"
                    icon={Trash2}
                    loading={clearingCache}
                    disabled={dropCaches === "restricted" || dropCaches === "missing"}
                    title={dropCaches === "restricted" || dropCaches === "missing" ? "Restricted in unprivileged LXC" : "Drop Linux page cache"}
                    onClick={clearMemoryCache}
                  >
                    {dropCaches === "restricted" || dropCaches === "missing" ? "Cache Restricted (LXC)" : "Clear Cache"}
                  </Button>
                }
              />
              <div className="px-3 pb-2"><LineChart labels={labels} height={190} yMax={100} series={[{ name: "Used %", color: "#38bdf8", data: hist.memPct }]} /></div>
              <div className="px-5 pb-2">
                <div className="flex h-3.5 w-full overflow-hidden rounded-full bg-hover" role="img" aria-label="Memory composition">
                  {[
                    { label: "Used", bytes: mem.usedBytes - (mem.buffersBytes + mem.cacheBytes + mem.slabBytes) > 0 ? mem.usedBytes - (mem.buffersBytes + mem.cacheBytes + mem.slabBytes) : mem.usedBytes, color: "var(--accent)" },
                    { label: "Buffers", bytes: mem.buffersBytes, color: "#38bdf8" },
                    { label: "Cache", bytes: mem.cacheBytes, color: "#34d399" },
                    { label: "Slab", bytes: mem.slabBytes, color: "#fbbf24" },
                  ].filter((s) => s.bytes > 0).map((s) => (
                    <div key={s.label} title={`${s.label}: ${fmtBytes(s.bytes)}`} className="h-full transition-all duration-500" style={{ width: `${(s.bytes / Math.max(1, mem.totalBytes)) * 100}%`, background: s.color }} />
                  ))}
                </div>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-fg-3">
                  <span>Used* {fmtBytes(Math.max(0, mem.usedBytes - mem.buffersBytes - mem.cacheBytes - mem.slabBytes))}</span>
                  <span>Buffers {fmtBytes(mem.buffersBytes)}</span><span>Page cache {fmtBytes(mem.cacheBytes)}</span><span>Slab {fmtBytes(mem.slabBytes)}</span><span>Free {fmtBytes(mem.freeBytes)}</span><span>Available {fmtBytes(mem.availableBytes)}</span>
                </div>
                <p className="mt-1 text-[10px] text-fg-3/70">*Used − buffers/cache/slab, so the bar sums to 100% without double-counting kernel cache.</p>
              </div>
              <div className="px-5 pb-3">
                <div className="flex items-center justify-between text-xs mb-1.5"><span className="text-fg-3">Swap</span><span className="tabular text-fg">{fmtBytes(mem.swap.usedBytes)} / {fmtBytes(mem.swap.totalBytes)} ({mem.swap.totalBytes ? fmtPct((mem.swap.usedBytes / mem.swap.totalBytes) * 100) : "—"})</span></div>
                <Progress value={mem.swap.totalBytes ? (mem.swap.usedBytes / mem.swap.totalBytes) * 100 : 0} tone="warn" size="sm" />
              </div>
              <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-x-8 px-5 pb-4">
                <KV k="Total (effective)" v={fmtBytes(mem.totalBytes)} mono />
                <KV k="Host total" v={fmtBytes(mem.hostTotalBytes)} mono />
                <KV k="Available" v={fmtBytes(mem.availableBytes)} mono />
                <KV k="Free" v={fmtBytes(mem.freeBytes)} mono />
                <KV k="Buffers" v={fmtBytes(mem.buffersBytes)} mono />
                <KV k="Page cache" v={fmtBytes(mem.cacheBytes)} mono />
                <KV k="Slab" v={fmtBytes(mem.slabBytes)} mono />
                <KV k="cgroup current" v={mem.cgroupCurrentBytes !== null ? fmtBytes(mem.cgroupCurrentBytes) : "—"} mono />
                <KV k="cgroup limit" v={mem.cgroupLimitBytes ? fmtBytes(mem.cgroupLimitBytes) : "host-wide"} mono />
              </div>
            </div>
          )}

          {view === "disk" && metrics && (
            <div className="anim-fade-in">
              <CardHeader title="Disk · SSD / NVMe" subtitle="Per-mount capacity + real I/O rates from /proc/diskstats deltas" icon={HardDrive}
                actions={metrics.disks.length > 1 ? (
                  <Select ariaLabel="Select disk mount" h="sm" value={disk ? diskKey(disk) : ""} onChange={setDiskSel} className="w-52"
                    options={metrics.disks.map((d) => ({ value: diskKey(d), label: `${d.mount} · ${d.driveType}` }))} />
                ) : undefined} />
              {metrics.disks.length === 0 ? (
                <EmptyState icon={HardDrive} title="No mounted filesystems detected" description="The collector found no real mounts via /proc/mounts on this host." className="pb-8" />
              ) : disk && (
                <>
                  <div className="px-5 flex flex-wrap gap-1.5">
                    <Badge tone={driveTypeTone(disk.driveType)}>{disk.driveType}</Badge>
                    {disk.model && <Badge tone="neutral">{disk.model}</Badge>}
                    <Badge tone="neutral">{disk.fstype} · {disk.mount}</Badge>
                    {disk.temperatureC !== null && <Badge tone="info">{disk.temperatureC}°C</Badge>}
                  </div>
                  <div className="px-3 pt-2 pb-2">
                    <LineChart labels={labels} height={190} unit={diskScale.unit} series={[
                      { name: "Read", color: "#34d399", data: diskHistRead.map((v) => (v === null ? null : v / diskScale.divisor)) },
                      { name: "Write", color: "#a78bfa", data: diskHistWrite.map((v) => (v === null ? null : v / diskScale.divisor)) },
                    ]} />
                  </div>
                  <div className="grid grid-cols-2 xl:grid-cols-5 gap-3 px-5 pb-3">
                    {[
                      { l: "Read speed", v: fmtRate(disk.readBps) },
                      { l: "Write speed", v: fmtRate(disk.writeBps) },
                      { l: "Read IOPS", v: disk.readIops === null ? "—" : fmtNum(disk.readIops, 1) },
                      { l: "Write IOPS", v: disk.writeIops === null ? "—" : fmtNum(disk.writeIops, 1) },
                      { l: "Active time", v: disk.activePercent === null ? "—" : fmtPct(disk.activePercent) },
                    ].map((t) => (
                      <div key={t.l} className="rounded-xl border border-line bg-field px-3 py-2.5"><p className="text-[10px] uppercase tracking-wider text-fg-3">{t.l}</p><p className="text-sm font-semibold tabular text-fg mt-0.5">{t.v}</p></div>
                    ))}
                  </div>
                  <div className="px-5 pb-2">
                    <div className="flex items-center justify-between text-xs mb-1.5"><span className="text-fg-3">Capacity · {disk.mount}</span><span className="tabular text-fg">{fmtBytes(disk.usedBytes)} used · {fmtBytes(disk.availableBytes)} free · {fmtBytes(disk.totalBytes)} total</span></div>
                    <Progress value={disk.usedPercent} tone={disk.usedPercent > 90 ? "bad" : disk.usedPercent > 75 ? "warn" : "ok"} />
                  </div>
                  <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-x-8 px-5 pb-4">
                    <KV k="Device" v={disk.device || disk.source} mono />
                    <KV k="Drive type" v={disk.driveType} />
                    <KV k="Model" v={disk.model ?? "—"} />
                    <KV k="Filesystem" v={disk.fstype} mono />
                    <KV k="Mount point" v={disk.mount} mono />
                    <KV k="Transport / ROTA" v={`${disk.transport ?? "—"} / ${disk.rota === null ? "—" : disk.rota === 0 ? "0 (rotational=false)" : "1 (rotational=true)"}`} mono />
                    <KV k="Inode usage" v={disk.inodeUsedPercent === null ? "—" : fmtPct(disk.inodeUsedPercent)} mono />
                    <KV k="Temperature" v={disk.temperatureC === null ? "Unavailable in container" : `${disk.temperatureC}°C`} mono />
                    <KV k="SMART health" v={disk.smart ?? (disk.smartNote || "Unavailable in container")} mono />
                  </div>
                </>
              )}
            </div>
          )}

          {view === "network" && metrics && (
            <div className="anim-fade-in">
              <CardHeader title="Network" subtitle={selIface ? `${selIface.name} · ${selIface.operState ?? ""} · total RX ${fmtBytes(selIface.rxBytes)} / TX ${fmtBytes(selIface.txBytes)}` : "—"} icon={Network}
                actions={<Select ariaLabel="Select network interface" h="sm" value={ifaceSel || metrics.network.selectedInterface || ""} onChange={(v) => { setIfaceSel(v === metrics.network.selectedInterface ? "" : v); setHist(emptyHist()); }} className="w-44"
                  options={metrics.network.interfaces.map((i) => ({ value: i.name, label: i.name }))} />} />
              <div className="px-3 pb-2">
                <LineChart labels={labels} height={200} unit={netScale.unit} series={[
                  { name: "RX download", color: "#38bdf8", data: hist.rx.map((v) => (v === null ? null : (v * 8) / netScale.divisor)) },
                  { name: "TX upload", color: "#a78bfa", data: hist.tx.map((v) => (v === null ? null : (v * 8) / netScale.divisor)) },
                ]} />
                <p className="px-2 text-[10px] text-fg-3">Y-axis auto-scales to the real traffic magnitude ({netScale.unit.trim() || "b/s"}) — no fixed 0–120 Mb/s window.</p>
              </div>
              {selIface && (
                <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-x-8 px-5 pb-4">
                  <KV k="IPv4" v={selIface.ipv4.join(", ") || "—"} mono />
                  <KV k="IPv6" v={selIface.ipv6.join(", ") || "—"} mono />
                  <KV k="Link speed" v={selIface.linkSpeedMbps ? `${fmtNum(selIface.linkSpeedMbps)} Mbps` : "—"} mono />
                  <KV k="Download (RX)" v={`${fmtRate(selIface.rxBps)} · ${fmtBitrate(selIface.rxBps)}`} mono />
                  <KV k="Upload (TX)" v={`${fmtRate(selIface.txBps)} · ${fmtBitrate(selIface.txBps)}`} mono />
                  <KV k="Session totals" v={`RX ${fmtBytes(selIface.rxBytes)} · TX ${fmtBytes(selIface.txBytes)}`} mono />
                  <KV k="Packets RX / TX" v={`${fmtNum(selIface.rxPackets)} / ${fmtNum(selIface.txPackets)}`} mono />
                  <KV k="Drops RX/TX · Errors RX/TX" v={`${fmtNum(selIface.rxDrops)}/${fmtNum(selIface.txDrops)} · ${fmtNum(selIface.rxErrors)}/${fmtNum(selIface.txErrors)}`} mono />
                  <KV k="Connections (TCP/UDP)" v={`${metrics.network.connections.tcpTotal} / ${metrics.network.connections.udpTotal} · ${metrics.network.connections.tcpEstablished} established`} mono />
                </div>
              )}
            </div>
          )}

          {view === "processes" && (
            <div className="anim-fade-in">
              <CardHeader title="Processes & Services" subtitle={procData ? `${procData.totalProcesses} processes on this host · top by CPU` : "Reading /proc…"} icon={List} />
              {procData && procData.services.length > 0 && (
                <div className="px-5 pb-3 flex flex-wrap gap-1.5">
                  {procData.services.map((s) => (
                    <Badge key={s.name} tone={s.status === "running" ? "ok" : s.status === "failed" ? "bad" : "neutral"} dot={s.status === "running"} pulse={s.status === "running"}>
                      {s.name}: {s.status === "unknown" ? "not found" : s.status}
                    </Badge>
                  ))}
                </div>
              )}
              {sortedProcs.length === 0 ? (
                <EmptyState icon={List} title="No process data yet" description="Waiting for the first real /proc scan from the monitoring API." className="pb-8" />
              ) : (
                <div className="overflow-x-auto px-2 pb-3">
                  <table className="w-full min-w-[720px]">
                    <thead><tr>
                      <Th><button className="inline-flex items-center gap-1 hover:text-fg" onClick={() => toggleSort("name")}>Process {sort.key === "name" ? (sort.dir === 1 ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />) : <ChevronsUpDown className="h-3 w-3 opacity-50" />}</button></Th>
                      <Th>User</Th>
                      <Th><button className="inline-flex items-center gap-1 hover:text-fg" onClick={() => toggleSort("pid")}>PID {sort.key === "pid" ? (sort.dir === 1 ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />) : <ChevronsUpDown className="h-3 w-3 opacity-50" />}</button></Th>
                      <Th><button className="inline-flex items-center gap-1 hover:text-fg" onClick={() => toggleSort("cpuPercent")}>CPU % {sort.key === "cpuPercent" ? (sort.dir === 1 ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />) : <ChevronsUpDown className="h-3 w-3 opacity-50" />}</button></Th>
                      <Th><button className="inline-flex items-center gap-1 hover:text-fg" onClick={() => toggleSort("ramBytes")}>RAM {sort.key === "ramBytes" ? (sort.dir === 1 ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />) : <ChevronsUpDown className="h-3 w-3 opacity-50" />}</button></Th>
                      <Th>State</Th><Th>Threads</Th>
                    </tr></thead>
                    <tbody>
                      {sortedProcs.map((pr: Proc) => (
                        <tr key={pr.pid} className="hover:bg-hover/60 transition">
                          <Td><p className="text-sm font-medium text-fg truncate max-w-[280px]">{pr.name}</p><p className="font-mono text-[11px] text-fg-3 truncate max-w-[280px]">{pr.command}</p></Td>
                          <Td className="font-mono text-xs">{pr.user}</Td>
                          <Td className="font-mono text-xs tabular">{pr.pid}</Td>
                          <Td><span className={`tabular text-sm ${pr.cpuPercent !== null && pr.cpuPercent > 50 ? "text-bad font-semibold" : "text-fg"}`}>{pr.cpuPercent === null ? "—" : `${pr.cpuPercent.toFixed(1)}%`}</span></Td>
                          <Td><span className="tabular text-sm text-fg">{fmtBytes(pr.ramBytes)}</span> <span className="text-[11px] text-fg-3 tabular">({fmtPct(pr.ramPercent)})</span></Td>
                          <Td><Badge tone={pr.state === "R" ? "accent" : pr.state === "Z" ? "bad" : "neutral"}>{pr.state === "R" ? "Running" : pr.state === "S" ? "Sleeping" : pr.state === "Z" ? "Zombie" : pr.state}</Badge></Td>
                          <Td className="tabular text-xs">{pr.threads}</Td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </Card>
      </div>

      {/* ── Real logs panel ── */}
      <Card className="anim-fade-up" style={{ animationDelay: "100ms" }}>
        <div className="flex flex-col gap-3 px-4 pt-4 pb-3 xl:flex-row xl:items-center">
          <Tabs
            tabs={[
              { id: "access", label: "Access Log", count: logSource === "access" ? logs?.windowCounts.total : undefined },
              { id: "error", label: "Error Log", count: logSource === "error" ? logs?.windowCounts.total : undefined },
              { id: "panel", label: "Panel / API", count: logSource === "panel" ? logs?.windowCounts.total : undefined },
              { id: "system", label: "System / Auth", count: logSource === "system" ? logs?.windowCounts.total : undefined },
            ]} value={logSource} onChange={(v) => setLogSource(v as LogSource)} />
          <div className="xl:ml-auto flex flex-wrap items-center gap-2">
            {sources && sources.sources[logSource].files.length > 1 && (
              <Select ariaLabel="Select log file" h="sm" value={vhost} onChange={setVhost} className="w-52"
                options={[{ value: "", label: `Default file (${sources.sources[logSource].files[0]?.name ?? ""})` }, ...sources.sources[logSource].files.map((f) => ({ value: (f.name || f.path.split("/").pop() || f.path).replace(/\.log$/, ""), label: f.name || f.path }))]} />
            )}
            <Select ariaLabel="Filter log severity" h="sm" value={level} onChange={(v) => setLevel(v as LogLevel)} className="w-36"
              options={[{ value: "all", label: "All severities" }, { value: "error", label: "Errors only" }, { value: "warn", label: "Warnings+" }, { value: "info", label: "Info" }]} />
            <Select ariaLabel="Filter HTTP status class" h="sm" value={statusClass} onChange={setStatusClass} className="w-32"
              options={[{ value: "", label: "All status" }, { value: "2xx", label: "2xx" }, { value: "3xx", label: "3xx" }, { value: "4xx", label: "4xx" }, { value: "5xx", label: "5xx" }]} />
            <Input icon={Search} placeholder="Search real log lines…" value={query} onChange={(e) => setQuery(e.target.value)} className="h-9 w-56" />
            <Button size="sm" variant="outline" icon={logsPaused ? Play : Pause} onClick={() => setLogsPaused((v) => !v)}>{logsPaused ? "Resume tail" : "Pause tail"}</Button>
            <Button size="sm" variant="outline" icon={Trash2} onClick={() => { setLogs(null); setCleared(true); }}>Clear display</Button>
            <Button size="sm" variant="outline" icon={Download} onClick={exportLogs} disabled={!logs?.entries.length}>Export .log</Button>
          </div>
        </div>

        <div className="px-4 pb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-fg-3">
          {logs ? (
            <>
              <span className="font-mono break-all">{logs.file.path}</span>
              <span>{logs.file.exists ? `${logs.file.sizeBytes === null ? "journal stream" : `${fmtBytes(logs.file.sizeBytes)}`} · modified ${logs.file.modifiedAt ? new Date(logs.file.modifiedAt).toLocaleString("en-GB") : "—"}` : "file does not exist on this host yet"}</span>
              <span>via {logs.via}</span>
              <span className="tabular">window: {logs.windowCounts.total} lines · <span className="text-bad">{logs.windowCounts.error} errors</span> · <span className="text-warn">{logs.windowCounts.warn} warn</span> · 2xx {logs.windowCounts.status2xx} · 3xx {logs.windowCounts.status3xx} · 4xx {logs.windowCounts.status4xx} · 5xx <span className="text-bad">{logs.windowCounts.status5xx}</span></span>
            </>
          ) : <span className="font-mono">loading real log tail from the server…</span>}
          <button type="button" onClick={() => setStick((v) => !v)} className={`ml-auto inline-flex items-center gap-1 rounded-lg border px-2 py-1 transition ${stick ? "border-accent/50 text-accent" : "border-line text-fg-3 hover:text-fg"}`}>
            <ArrowDown className="h-3 w-3" /> Stick to bottom {stick ? "on" : "off"}
          </button>
        </div>

        {logsError && (
          <div className="mx-4 mb-3 flex items-center gap-2 rounded-xl border border-bad/40 bg-bad/10 px-3 py-2 text-xs text-fg-2">
            <AlertTriangle className="h-3.5 w-3.5 text-bad shrink-0" /> {logsError}
          </div>
        )}

        <div
          ref={logBoxRef}
          onScroll={(e) => { const el = e.currentTarget; setStick(el.scrollHeight - el.scrollTop - el.clientHeight < 40); }}
          className="mx-4 mb-4 h-[380px] overflow-y-auto rounded-xl border border-line bg-[#0b0f17] p-3 font-mono text-[11.5px] leading-relaxed text-[#aab4c6]"
        >
          {logsLoading && !logs && <p className="text-[#5d6b80] py-8 text-center">Reading real log file from the server…</p>}
          {cleared && !logs && (
            <div className="h-full grid place-items-center text-center">
              <div><Trash2 className="h-6 w-6 mx-auto text-[#5d6b80]" /><p className="mt-2 text-[#8b98ad]">Display cleared — the server log file itself was <b>not</b> touched.</p><p className="text-[#5d6b80] text-xs mt-1">{logsPaused ? "Resume the tail to refill from the real file." : "Live tail will refill on the next poll."}</p></div>
            </div>
          )}
          {logs && logs.entries.length === 0 && !cleared && (
            <div className="h-full grid place-items-center text-center px-4">
              <div>
                {logSource === "error" ? <AlertTriangle className="h-6 w-6 mx-auto text-ok" /> : <FileText className="h-6 w-6 mx-auto text-[#5d6b80]" />}
                <p className="mt-2 text-[#c7d0df] font-medium">No entries in this log yet</p>
                <p className="text-[#5d6b80] text-xs mt-1 max-w-md">
                  {logs.file.exists
                    ? `${logs.file.path} has no lines matching the current filters (or is empty). Nothing is simulated — when the server writes here, lines appear live.`
                    : `${logs.file.path} does not exist on this host yet. On the Ubuntu server running nginx this tail reads the real file.`}
                </p>
              </div>
            </div>
          )}
          {logs && logs.entries.map((e, i) => <HighlightedLine key={`${logs.timestamp}-${i}`} raw={e.raw} status={e.status} severity={e.severity} />)}
          {logs && logs.entries.length > 0 && <p className="pt-2 text-[#5d6b80]">— end of loaded tail ({logs.entries.length} lines) · {logSource === "panel" ? <Terminal className="inline h-3 w-3" /> : logSource === "system" ? <ScrollText className="inline h-3 w-3" /> : <Activity className="inline h-3 w-3" />} {logs.file.path}</p>}
        </div>
        <p className="px-4 pb-4 text-[11px] text-fg-3">Counts above are computed from the actual loaded tail window — they are never hardcoded. “Clear display” only empties this buffer; server log files are never truncated by the panel.</p>
      </Card>
    </div>
  );
}
