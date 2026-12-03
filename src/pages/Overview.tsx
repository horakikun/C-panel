import { useMemo, type ReactNode } from "react";
import { Activity, ArrowUpRight, Cpu, Database, ExternalLink, Globe, HardDrive, MemoryStick, Network, Server, ShieldCheck, Sparkles, Wifi, Zap } from "lucide-react";
import { usePanel } from "../store";
import { SPECS, fmtMB, fmtShortClock, relTime } from "../data/mock";
import { Badge, Button, Card, CardHeader, KV, Progress, ToneIcon, type Tone } from "../components/ui";
import { BarChart, CoresBars, LineChart } from "../components/charts";
import { ProviderMark } from "../components/provider";

const hourly = Array.from({ length: 24 }, (_, h) => ({
  label: h % 3 === 0 ? `${String(h).padStart(2, "0")}h` : "",
  values: [Math.round(28 + 60 * Math.exp(-((h - 14) ** 2) / 28) + ((h * 7) % 13)), Math.round(9 + 22 * Math.exp(-((h - 14) ** 2) / 40) + ((h * 5) % 7))],
}));

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

export function askAi(prompt: string) {
  window.dispatchEvent(new CustomEvent("horeki:ai-open"));
  setTimeout(() => window.dispatchEvent(new CustomEvent("horeki:ai-prompt", { detail: prompt })), 120);
}

export function Overview() {
  const p = usePanel();
  const m = p.metrics;
  const cpu = m.cpu[m.cpu.length - 1] ?? 0;
  const mem = m.mem[m.mem.length - 1] ?? 0;
  const memUsed = Math.round((mem / 100) * SPECS.ram * 10) / 10;
  const labels = useMemo(() => m.cpu.map((_, i) => fmtShortClock(Date.now() - (m.cpu.length - 1 - i) * 2000)), [m.cpu]);

  const websites = p.domains.reduce((a, d) => a + d.disk, 0) / 1024;
  const databases = p.dbs.reduce((a, d) => a + d.size, 0) / 1024;
  const storage = [
    { label: "Websites", value: +websites.toFixed(1), color: "var(--accent)" },
    { label: "Databases", value: +databases.toFixed(1), color: "#a78bfa" },
    { label: "Backups", value: 1.2, color: "#38bdf8" },
    { label: "Mail", value: 2.5, color: "#34d399" },
    { label: "System", value: 9.8, color: "#fbbf24" },
    { label: "Logs", value: 1.4, color: "#fb7185" },
  ];
  const usedGB = storage.reduce((a, s) => a + s.value, 0);
  const maxStorage = Math.max(...storage.map((s) => s.value), 1);
  const bwTB = p.domains.reduce((a, d) => a + d.bandwidth, 0) / 1000;
  const ai = p.assistants[0];

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between anim-fade-up">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold text-accent uppercase tracking-[0.14em] mb-1.5">Infrastructure overview</p>
          <h1 className="text-2xl font-semibold tracking-tight text-fg">
            {greeting()}, {p.user.username}
          </h1>
          <p className="text-sm text-fg-3 mt-1">
            Welcome back to Horeki. {SPECS.hostname} has been up {SPECS.uptimeDays} days — here's today at a glance.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Badge tone="ok" dot pulse>
            All systems operational
          </Badge>
          <Badge tone="neutral">
            <Server className="h-3 w-3" /> {SPECS.location}
          </Badge>
        </div>
      </div>

      {/* KPIs */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi icon={<Cpu className="h-4 w-4" />} label="CPU load" value={Math.round(cpu)} unit="%" sub="8 vCPU · AMD EPYC 7B13" chip={cpu > 80 ? "High" : "Optimal"} chipTone={cpu > 80 ? "warn" : "ok"} onClick={() => p.navigate("logs")}>
          <CoresBars values={m.cores} />
        </Kpi>
        <Kpi icon={<MemoryStick className="h-4 w-4" />} label="Memory" value={memUsed} unit={` / ${SPECS.ram} GB`} sub="DDR4 ECC · swap 0.8 GB used" chip="Healthy" chipTone="ok" onClick={() => p.navigate("logs")} delay={60}>
          <div className="w-28 shrink-0">
            <Progress value={mem} tone={mem > 80 ? "warn" : "accent"} size="sm" />
            <p className="text-[11px] text-fg-3 mt-1.5 tabular">{Math.round(mem)}% in use</p>
          </div>
        </Kpi>
        <Kpi icon={<HardDrive className="h-4 w-4" />} label="NVMe storage" value={usedGB.toFixed(1)} unit=" / 1000 GB" sub="RAID 1 · 92% free" chip="Healthy" chipTone="ok" onClick={() => p.navigate("files")} delay={120}>
          <div className="w-28 shrink-0">
            <Progress value={usedGB / 10} size="sm" tone="info" />
            <p className="text-[11px] text-fg-3 mt-1.5 tabular">{(1000 - usedGB).toFixed(0)} GB free</p>
          </div>
        </Kpi>
        <Kpi icon={<Network className="h-4 w-4" />} label="Bandwidth" value={bwTB.toFixed(2)} unit=" / 5.0 TB" sub="This month · 10 Gbps uplink" chip="On track" chipTone="ok" onClick={() => p.navigate("logs")} delay={180}>
          <div className="w-28 shrink-0">
            <Progress value={(bwTB / 5) * 100} size="sm" tone="ok" />
            <p className="text-[11px] text-fg-3 mt-1.5 tabular">resets in 29 days</p>
          </div>
        </Kpi>
      </div>

      {/* Chart + specs */}
      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2 anim-fade-up">
          <CardHeader title="Resource utilization" subtitle="CPU and memory across all cores · live" icon={Activity} actions={<Badge tone="accent" dot pulse>live · 2s</Badge>} />
          <div className="px-3 pb-3">
            <LineChart labels={labels} height={250} series={[{ name: "CPU", color: "var(--accent)", data: m.cpu }, { name: "Memory", color: "#38bdf8", data: m.mem, dashed: true }]} />
          </div>
        </Card>

        <Card className="anim-fade-up" style={{ animationDelay: "80ms" }}>
          <CardHeader
            title="Server specs"
            subtitle={`${SPECS.hostname} · ${SPECS.virtualization}`}
            icon={Server}
            actions={
              <Button size="sm" variant="ghost" icon={ArrowUpRight} onClick={() => p.navigate("software")}>
                Stack
              </Button>
            }
          />
          <div className="px-5 pb-4 grid grid-cols-2 gap-x-5">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-fg-3 mt-1 mb-1">System</p>
              <KV k="OS" v={SPECS.os} />
              <KV k="Kernel" v={SPECS.kernel.replace("-generic", "")} mono />
              <KV k="Location" v={SPECS.location} />
              <KV k="Uptime" v={`${SPECS.uptimeDays}d 6h 12m`} />
            </div>
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-fg-3 mt-1 mb-1">Hardware</p>
              <KV k="CPU" v={`${SPECS.cores} vCPU · ${SPECS.threads} thr`} />
              <KV k="Memory" v={`${SPECS.ram} GB ${SPECS.ramType}`} />
              <KV k="Disk" v="2 × 1 TB NVMe" />
              <KV k="Uplink" v={SPECS.uplink} />
            </div>
            <div className="col-span-2">
              <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-fg-3 mt-2 mb-1">Network</p>
              <div className="grid grid-cols-2 gap-x-5">
                <KV k="IPv4" v={SPECS.ipv4} mono />
                <KV k="IPv6" v={SPECS.ipv6} mono />
                <KV k="DNS" v={SPECS.nameservers} mono />
                <KV k="Web / PHP" v={`${SPECS.web.split(" ")[0]} · PHP 8.3`} />
              </div>
            </div>
          </div>
        </Card>
      </div>

      {/* Storage / traffic / AI */}
      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="anim-fade-up">
          <CardHeader title="Storage distribution" subtitle={`${usedGB.toFixed(1)} GB used of 1 TB`} icon={HardDrive} />
          <ul className="px-5 pb-5 space-y-3">
            {storage.map((s) => (
              <li key={s.label} className="flex items-center gap-3 text-xs">
                <span className="w-20 shrink-0 text-fg-2">{s.label}</span>
                <div className="flex-1 h-2.5 rounded-full bg-field border border-line overflow-hidden">
                  <div className="h-full rounded-full transition-all duration-700" style={{ width: `${(s.value / maxStorage) * 100}%`, background: s.color }} />
                </div>
                <span className="w-16 text-right tabular text-fg font-medium">{s.value.toFixed(1)} GB</span>
              </li>
            ))}
          </ul>
        </Card>

        <Card className="anim-fade-up" style={{ animationDelay: "60ms" }}>
          <CardHeader title="Network traffic" subtitle="Today · received vs transmitted (Mb/s)" icon={Wifi} />
          <div className="px-3 pb-3">
            <BarChart groups={hourly} series={[{ name: "Received", color: "var(--accent)" }, { name: "Transmitted", color: "#a78bfa" }]} height={200} />
          </div>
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
                <div className="mt-3 grid grid-cols-2 gap-2">
                  {["Why is umrani.pk SSL expiring?", "Write an nginx reverse-proxy config", "Tune MySQL for 32 GB RAM", "Summarise today's error log"].map((s) => (
                    <button key={s} onClick={() => askAi(s)} className="rounded-lg border border-line bg-field px-2.5 py-2 text-[11px] text-fg-2 text-left hover:border-accent/50 hover:text-fg transition">
                      {s}
                    </button>
                  ))}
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
                  <p className="text-xs text-fg-3 mt-1 leading-relaxed">Use your own OpenAI, Anthropic, Gemini or local Ollama key. It reads this server's context and answers inside the panel.</p>
                </div>
                <Button className="w-full mt-3" icon={Sparkles} onClick={() => p.navigate("ai", { attach: true })}>
                  Attach an assistant
                </Button>
              </div>
            </>
          )}
        </Card>
      </div>

      {/* Domains + activity */}
      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2 anim-fade-up">
          <CardHeader
            title="Websites & domains"
            subtitle={`${p.domains.length} hosted · ${p.domains.filter((d) => d.ssl).length} with SSL`}
            icon={Globe}
            actions={
              <Button size="sm" variant="ghost" icon={ArrowUpRight} onClick={() => p.navigate("domains")}>
                View all
              </Button>
            }
          />
          <ul className="divide-y divide-line">
            {p.domains.slice(0, 5).map((d) => (
              <li key={d.id}>
                <button onClick={() => p.navigate("domains", { open: d.id })} className="w-full flex items-center gap-4 px-5 py-3 text-left hover:bg-hover transition">
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-accent/12 text-accent text-xs font-semibold uppercase">{d.name[0]}</span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-fg truncate">{d.name}</p>
                    <p className="text-[11px] text-fg-3 truncate">{d.app}</p>
                  </div>
                  <span className="hidden sm:block text-xs text-fg-3 tabular w-16 text-right">{fmtMB(d.disk)}</span>
                  {d.ssl ? (
                    <Badge tone="ok">
                      <ShieldCheck className="h-3 w-3" /> SSL
                    </Badge>
                  ) : (
                    <Badge tone="neutral">no ssl</Badge>
                  )}
                  <Badge tone={d.status === "active" ? "ok" : d.status === "provisioning" ? "warn" : "bad"} dot pulse={d.status === "provisioning"} className="w-[86px] justify-center">
                    {d.status}
                  </Badge>
                </button>
              </li>
            ))}
          </ul>
        </Card>

        <Card className="anim-fade-up" style={{ animationDelay: "60ms" }}>
          <CardHeader title="Recent activity" subtitle="Audit trail" icon={Activity} />
          <ul className="px-5 pb-5 space-y-3 max-h-[340px] overflow-y-auto">
            {p.activity.slice(0, 8).map((a) => (
              <li key={a.id} className="flex items-start gap-3">
                <ToneIcon tone={a.tone} className="mt-0.5" />
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-fg-2 leading-snug">{a.text}</p>
                  <p className="text-[10px] text-fg-3 mt-0.5">{relTime(a.time)}</p>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      {/* Plan */}
      <Card className="anim-fade-up">
        <div className="p-5 flex flex-col md:flex-row md:items-center gap-5">
          <div className="flex items-center gap-4 flex-1 min-w-0">
            <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-accent/12 text-accent">
              <Zap className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-fg">
                {p.user.plan} · $64<span className="text-fg-3 font-normal">/month</span>
              </p>
              <p className="text-xs text-fg-3 mt-0.5">8 vCPU · 32 GB RAM · 1 TB NVMe · 5 TB bandwidth · daily S3 backups · renews 14 Mar 2026</p>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <Button variant="outline" size="sm" icon={Database} onClick={() => p.navigate("databases")}>
              {p.dbs.length} databases
            </Button>
            <Button variant="outline" size="sm" icon={ShieldCheck} onClick={() => p.navigate("ssl")}>
              {p.certs.filter((c) => c.status === "active").length} certificates
            </Button>
            <Button size="sm" icon={ExternalLink} onClick={() => p.toast("Billing portal", "Invoices and plan upgrades open here in production", "info")}>
              Billing
            </Button>
          </div>
        </div>
      </Card>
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
