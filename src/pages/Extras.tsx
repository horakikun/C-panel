import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity, AlertTriangle, Archive, Bell, Boxes, Check, Clock, Cpu, Database, Download, Fingerprint, Globe, HardDrive, KeyRound, Lock, Mail, MemoryStick,
  Network, Palette, Pause, Play, Plus, Power, RotateCcw, Save, Server, ShieldCheck, Smartphone, Sparkles, Trash2, Upload,
} from "lucide-react";
import { usePanel } from "../store";
import { ERROR_LOG_SEED, INSTALLABLE, PHP_VERSIONS, SERVICES, SPECS, fmtMB, fmtShortClock, minutesAgo, nowIso, randomLogLine, randomPassword, randomToken, relTime } from "../data/mock";
import type { Backup, CronJob, EmailAccount } from "../types";
import { Badge, Button, Card, CardHeader, ConfirmModal, Field, IconBtn, Input, KV, Modal, PageHeader, PasswordInput, Progress, RadioCard, Select, Stat, Td, Th, Tabs, Toggle, StrengthMeter } from "../components/ui";
import { BarChart, LineChart } from "../components/charts";
import { askAi } from "./Overview";

/* ════════════════════════ Email ════════════════════════ */
export function EmailPage() {
  const p = usePanel();
  const [create, setCreate] = useState(false);
  const [local, setLocal] = useState("");
  const [domain, setDomain] = useState(p.domains[0]?.name ?? "horeki.host");
  const [pw, setPw] = useState("");
  const [quota, setQuota] = useState("2048");
  const [del, setDel] = useState<EmailAccount | null>(null);
  useEffect(() => setDomain(p.domains[0]?.name ?? "horeki.host"), [p.domains.length]);
  const used = p.emails.reduce((a, e) => a + e.used, 0);

  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Workspace" title="Email Accounts" subtitle="Mailboxes on your own domains, served by Postfix and Dovecot with the same TLS certificates as your sites." actions={<Button icon={Plus} onClick={() => { setPw(randomPassword()); setCreate(true); }}>Create mailbox</Button>} />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Mailboxes" value={p.emails.length} sub={`${p.emails.filter((e) => e.status === "suspended").length} suspended`} icon={Mail} tone="accent" className="anim-fade-up" />
        <Stat label="Storage used" value={fmtMB(used)} sub="across all mailboxes" icon={HardDrive} tone="info" className="anim-fade-up" style={{ animationDelay: "60ms" }} />
        <Stat label="Forwarders" value={p.emails.reduce((a, e) => a + e.forwarders.length, 0)} sub="to external addresses" icon={RotateCcw} tone="ok" className="anim-fade-up" style={{ animationDelay: "120ms" }} />
        <Stat label="Queue" value={3} sub="messages waiting" icon={Upload} tone="warn" className="anim-fade-up" style={{ animationDelay: "180ms" }} />
      </div>
      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2 anim-fade-up">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px]">
              <thead>
                <tr><Th>Address</Th><Th>Usage</Th><Th>Forwarders</Th><Th>Status</Th><Th className="text-right">Actions</Th></tr>
              </thead>
              <tbody>
                {p.emails.map((e) => (
                  <tr key={e.id} className="hover:bg-hover/60 transition">
                    <Td>
                      <div className="flex items-center gap-3">
                        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-accent/12 text-accent"><Mail className="h-4 w-4" /></span>
                        <div><p className="text-sm font-medium text-fg">{e.address}</p><p className="text-[11px] text-fg-3">{e.quota ? `${fmtMB(e.quota)} quota` : "unlimited"}</p></div>
                      </div>
                    </Td>
                    <Td><div className="w-32"><p className="text-xs tabular text-fg">{fmtMB(e.used)}{e.quota ? ` / ${fmtMB(e.quota)}` : ""}</p><Progress value={e.quota ? (e.used / e.quota) * 100 : 12} size="sm" tone={e.quota && e.used / e.quota > 0.85 ? "warn" : "accent"} className="mt-1" /></div></Td>
                    <Td>{e.forwarders.length ? e.forwarders.map((f) => <Badge key={f} tone="info">{f}</Badge>) : <span className="text-xs text-fg-3">—</span>}</Td>
                    <Td><Badge tone={e.status === "active" ? "ok" : "neutral"} dot={e.status === "active"}>{e.status}</Badge></Td>
                    <Td>
                      <div className="flex items-center justify-end gap-1">
                        <Button size="sm" variant="ghost" icon={Globe} onClick={() => p.toast("Webmail", `Roundcube opens at /webmail for ${e.address}`, "info")}>Webmail</Button>
                        <Button size="sm" variant="ghost" icon={Power} onClick={() => { p.updateEmail(e.id, { status: e.status === "active" ? "suspended" : "active" }); p.toast(`${e.address} ${e.status === "active" ? "suspended" : "activated"}`, undefined, e.status === "active" ? "warn" : "ok"); }}>{e.status === "active" ? "Suspend" : "Activate"}</Button>
                        <IconBtn icon={Trash2} label="Delete" onClick={() => setDel(e)} />
                      </div>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        <Card className="anim-fade-up" style={{ animationDelay: "80ms" }}>
          <CardHeader title="Mail server" subtitle={`${SPECS.hostname} · Postfix 3.8 · Dovecot 2.3`} icon={Server} />
          <div className="px-5 pb-5">
            <div className="rounded-xl border border-line bg-field px-4 py-1">
              <KV k="IMAP" v="mail.horeki.host · 993 · SSL" mono />
              <KV k="POP3" v="mail.horeki.host · 995 · SSL" mono />
              <KV k="SMTP" v="mail.horeki.host · 587 · STARTTLS" mono />
              <KV k="Autodiscover" v="enabled" />
            </div>
            <div className="mt-3 flex flex-wrap gap-1.5"><Badge tone="ok"><Check className="h-3 w-3" /> SPF</Badge><Badge tone="ok"><Check className="h-3 w-3" /> DKIM</Badge><Badge tone="ok"><Check className="h-3 w-3" /> DMARC</Badge><Badge tone="accent">SpamAssassin</Badge></div>
          </div>
        </Card>
      </div>

      <Modal open={create} onClose={() => setCreate(false)} title="Create mailbox" icon={Mail} size="sm" footer={<><Button variant="ghost" onClick={() => setCreate(false)}>Cancel</Button><Button icon={Check} disabled={!local.trim() || pw.length < 8} onClick={() => { p.addEmail({ address: `${local.trim().toLowerCase().replace(/[^a-z0-9.-]/g, "")}@${domain}`, domain, quota: Number(quota) }); setCreate(false); setLocal(""); }}>Create mailbox</Button></>}>
        <div className="space-y-4">
          <Field label="Address">
            <div className="flex items-center gap-2">
              <Input value={local} onChange={(e) => setLocal(e.target.value)} placeholder="name" className="flex-1" autoFocus />
              <span className="text-fg-3">@</span>
              <Select value={domain} onChange={setDomain} options={[...new Set([...p.domains.map((d) => d.name), "horeki.host"])].map((d) => ({ value: d, label: d }))} className="w-52" />
            </div>
          </Field>
          <Field label="Password" right={<button type="button" className="text-xs text-accent hover:underline" onClick={() => setPw(randomPassword())}>Generate</button>}>
            <PasswordInput value={pw} onChange={setPw} autoComplete="new-password" />
            <StrengthMeter value={Math.min(4, pw.length >= 8 ? 1 : 0) + (pw.length >= 14 ? 1 : 0) + (/[A-Z]/.test(pw) && /[a-z]/.test(pw) ? 1 : 0) + (/[^A-Za-z0-9]/.test(pw) || /\d/.test(pw) ? 1 : 0)} />
          </Field>
          <Field label="Quota"><Select value={quota} onChange={setQuota} options={[["512", "512 MB"], ["1024", "1 GB"], ["2048", "2 GB"], ["5120", "5 GB"], ["0", "Unlimited"]].map(([v, l]) => ({ value: v, label: l }))} /></Field>
        </div>
      </Modal>
      <ConfirmModal open={!!del} onClose={() => setDel(null)} onConfirm={() => { if (del) { p.deleteEmail(del.id); p.toast(`${del.address} deleted`, undefined, "info"); } setDel(null); }} title={`Delete ${del?.address ?? "mailbox"}?`} description="All stored messages and forwarders for this mailbox are removed." />
    </div>
  );
}

/* ════════════════════════ Software & PHP ════════════════════════ */
export function SoftwarePage() {
  const p = usePanel();
  const [def, setDef] = useState("8.3");
  const [services, setServices] = useState(SERVICES);
  const [busy, setBusy] = useState<string | null>(null);
  const ctl = (name: string, action: "start" | "stop" | "restart") => {
    setBusy(name);
    setTimeout(() => {
      setServices((l) => l.map((s) => (s.name === name ? { ...s, status: action === "stop" ? "stopped" : "running" } : s)));
      p.toast(`${name} ${action === "stop" ? "stopped" : action === "start" ? "started" : "restarted"}`, undefined, "ok");
      setBusy(null);
    }, 1200);
  };
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Server" title="Software & PHP" subtitle="Runtimes, services and versions installed on this server. Everything is managed by the Horeki package repo." />
      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2 anim-fade-up">
          <CardHeader title="Services" subtitle={`${services.filter((s) => s.status === "running").length} running · ${services.filter((s) => s.status === "stopped").length} stopped`} icon={Boxes} />
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px]">
              <thead><tr><Th>Service</Th><Th>Role</Th><Th>Version</Th><Th>Port</Th><Th>Status</Th><Th className="text-right">Actions</Th></tr></thead>
              <tbody>
                {services.map((s) => (
                  <tr key={s.name} className="hover:bg-hover/60 transition">
                    <Td><div className="flex items-center gap-3"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-accent/12 text-accent"><Server className="h-4 w-4" /></span><div><p className="text-sm font-medium text-fg">{s.name}</p><p className="text-[11px] text-fg-3">{s.role}</p></div></div></Td>
                    <Td className="font-mono text-xs">{s.version}</Td>
                    <Td className="font-mono text-xs">{s.port}</Td>
                    <Td><Badge tone={s.status === "running" ? "ok" : "neutral"} dot={s.status === "running"}>{s.status}</Badge></Td>
                    <Td><div className="flex items-center justify-end gap-1">{busy === s.name ? <Badge tone="accent" dot pulse>working</Badge> : <><IconBtn icon={s.status === "running" ? Pause : Play} label={s.status === "running" ? "Stop" : "Start"} className="h-8 w-8" onClick={() => ctl(s.name, s.status === "running" ? "stop" : "start")} /><IconBtn icon={RotateCcw} label="Restart" className="h-8 w-8" onClick={() => ctl(s.name, "restart")} /></>}</div></Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        <Card className="anim-fade-up" style={{ animationDelay: "80ms" }}>
          <CardHeader title="Install more software" subtitle="Run these on the server — the panel does not run apt for you" icon={Download} />
          <ul className="px-4 pb-4 space-y-2">
            {INSTALLABLE.map((it) => (
              <li key={it.name} className="rounded-xl border border-line bg-field p-3">
                <p className="text-sm font-medium text-fg">{it.name} <span className="text-fg-3 font-mono text-xs">{it.version}</span></p>
                <p className="text-[11px] text-fg-3">{it.desc}</p>
                <code className="mt-1.5 block rounded bg-black/25 px-2 py-1 font-mono text-[11px] text-fg-2 break-all">{it.command}</code>
              </li>
            ))}
          </ul>
          <div className="mx-4 mb-4 rounded-xl border border-line bg-field px-4 py-1"><KV k="Panel" v={`Horeki c-Panel ${SPECS.panel}`} /><KV k="OS" v={SPECS.os} /><KV k="Kernel" v={SPECS.kernel} mono /></div>
        </Card>
      </div>
      <div className="anim-fade-up">
        <p className="text-sm font-semibold text-fg mb-3">PHP versions</p>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          {PHP_VERSIONS.map((v) => (
            <Card key={v.version} className={v.version === def ? "p-5 border-accent/60 shadow-[0_0_0_1px_var(--accent)]" : "p-5"}>
              <div className="flex items-center justify-between"><p className="text-lg font-semibold text-fg">PHP {v.version}</p>{v.version === def ? <Badge tone="accent">Default</Badge> : v.eol.startsWith("EOL") ? <Badge tone="bad">EOL</Badge> : <Badge tone="neutral">{v.sites} sites</Badge>}</div>
              <p className="text-[11px] text-fg-3 mt-1">Supported until {v.eol}</p>
              <div className="flex flex-wrap gap-1 mt-3">{v.modules.map((m) => <Badge key={m} tone="neutral">{m}</Badge>)}</div>
              {v.version !== def && <Button size="sm" variant="outline" className="mt-4 w-full" onClick={() => { setDef(v.version); p.toast(`PHP ${v.version} is now the default`, "New sites will use this version", "ok"); }} disabled={v.eol.startsWith("EOL")}>Set as default</Button>}
              {v.version === def && <p className="mt-4 text-xs text-fg-3">Used by {v.sites} hosted site{v.sites === 1 ? "" : "s"} and the default pool.</p>}
            </Card>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ════════════════════════ Cron ════════════════════════ */
const SCHEDULES = [
  { label: "Every 5 minutes", expr: "*/5 * * * *" }, { label: "Every 15 minutes", expr: "*/15 * * * *" }, { label: "Hourly", expr: "0 * * * *" }, { label: "Daily at 03:00", expr: "0 3 * * *" }, { label: "Weekly (Sun 00:00)", expr: "0 0 * * 0" }, { label: "Custom…", expr: "" },
];
const COMMANDS = ["certbot renew --quiet --deploy-hook \"systemctl reload nginx\"", "/usr/local/bin/horeki backup --all --push s3://horeki-backups", "php /home/admin/domains/staging.noorbazaar.com/artisan schedule:run", "mysqlcheck -u root --optimize --all-databases", "find /home/admin/logs -name '*.log' -mtime +14 -delete"];
export function CronPage() {
  const p = usePanel();
  const [create, setCreate] = useState(false);
  const [sched, setSched] = useState(SCHEDULES[0].label);
  const [expr, setExpr] = useState(SCHEDULES[0].expr);
  const [cmd, setCmd] = useState("");
  const [notify, setNotify] = useState(false);
  const [del, setDel] = useState<CronJob | null>(null);
  const exprOk = expr.trim().split(/\s+/).length === 5 && cmd.trim().length > 0;
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Server" title="Cron Jobs" subtitle="Scheduled commands run as your user. Output is emailed when a job fails if notifications are on." actions={<Button icon={Plus} onClick={() => setCreate(true)}>Add cron job</Button>} />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Jobs" value={p.crons.length} sub={`${p.crons.filter((c) => c.status === "active").length} active`} icon={Clock} tone="accent" className="anim-fade-up" />
        <Stat label="Ran in 24h" value={p.crons.reduce((a, c) => a + (c.status === "active" ? (c.expr.includes("*/5") ? 288 : c.expr.includes("*/15") ? 96 : c.expr.split(" ")[1] === "3" ? 1 : 24) : 0), 0)} sub="executions" icon={Activity} tone="info" className="anim-fade-up" style={{ animationDelay: "60ms" }} />
        <Stat label="Failed" value={0} sub="last 7 days" icon={AlertTriangle} tone="ok" className="anim-fade-up" style={{ animationDelay: "120ms" }} />
        <Stat label="Next run" value={p.crons.filter((c) => c.status === "active").length ? "~2 min" : "—"} sub="certbot renew" icon={RotateCcw} tone="accent" className="anim-fade-up" style={{ animationDelay: "180ms" }} />
      </div>
      <Card className="anim-fade-up">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px]">
            <thead><tr><Th>Schedule</Th><Th>Command</Th><Th>Last run</Th><Th>Next run</Th><Th>Notify</Th><Th>Status</Th><Th className="text-right">Actions</Th></tr></thead>
            <tbody>
              {p.crons.map((c) => (
                <tr key={c.id} className="hover:bg-hover/60 transition">
                  <Td><p className="text-sm text-fg">{c.schedule}</p><p className="font-mono text-[11px] text-fg-3">{c.expr}</p></Td>
                  <Td className="max-w-[320px]"><span className="font-mono text-xs block truncate text-fg-2">{c.command}</span></Td>
                  <Td className="text-xs whitespace-nowrap">{c.lastRun === "never" ? "never" : relTime(c.lastRun)}</Td>
                  <Td className="text-xs whitespace-nowrap">{relTime(c.nextRun).replace(" ago", "")}</Td>
                  <Td><Badge tone={c.notify ? "accent" : "neutral"}>{c.notify ? "on" : "off"}</Badge></Td>
                  <Td><Badge tone={c.status === "active" ? "ok" : "neutral"} dot={c.status === "active"}>{c.status}</Badge></Td>
                  <Td><div className="flex items-center justify-end gap-1"><Button size="sm" variant="ghost" icon={Play} onClick={() => { p.updateCron(c.id, { lastRun: nowIso() }); p.toast(`${c.schedule} job executed`, "Exit code 0 · 0.4s", "ok"); }}>Run now</Button><IconBtn icon={c.status === "active" ? Pause : Play} label={c.status === "active" ? "Pause" : "Resume"} className="h-8 w-8" onClick={() => p.updateCron(c.id, { status: c.status === "active" ? "paused" : "active" })} /><IconBtn icon={Trash2} label="Delete" className="h-8 w-8" onClick={() => setDel(c)} /></div></Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <Modal open={create} onClose={() => setCreate(false)} title="Add a cron job" icon={Clock} footer={<><Button variant="ghost" onClick={() => setCreate(false)}>Cancel</Button><Button icon={Check} disabled={!exprOk} onClick={() => { p.addCron({ expr: expr.trim(), schedule: sched === "Custom…" ? expr.trim() : sched, command: cmd.trim(), nextRun: minutesAgo(-5), notify }); setCreate(false); setCmd(""); }}>Schedule job</Button></>}>
        <div className="space-y-4">
          <Field label="Schedule"><Select value={sched} onChange={(v) => { setSched(v); const s = SCHEDULES.find((x) => x.label === v); if (s && s.expr) setExpr(s.expr); }} options={SCHEDULES.map((s) => ({ value: s.label, label: s.label }))} /></Field>
          <Field label="Cron expression" hint="minute · hour · day · month · weekday (UTC)"><Input value={expr} onChange={(e) => { setExpr(e.target.value); setSched("Custom…"); }} className="font-mono" /></Field>
          <Field label="Command"><textarea value={cmd} onChange={(e) => setCmd(e.target.value)} rows={3} className="w-full rounded-xl border border-line bg-field px-3 py-2 text-xs font-mono text-fg outline-none focus:border-accent/60 resize-y" placeholder="/usr/bin/php /path/to/script.php" /></Field>
          <div className="flex flex-wrap gap-1.5">{COMMANDS.map((c) => <button key={c} onClick={() => setCmd(c)} className="rounded-lg border border-line bg-field px-2 py-1 text-[10px] font-mono text-fg-3 hover:text-fg hover:border-line-2 truncate max-w-full">+ {c.slice(0, 48)}…</button>)}</div>
          <Toggle size="sm" checked={notify} onChange={setNotify} label="Email me on failure" description="Sends stderr output to admin@horeki.host" />
        </div>
      </Modal>
      <ConfirmModal open={!!del} onClose={() => setDel(null)} onConfirm={() => { if (del) p.deleteCron(del.id); setDel(null); p.toast("Cron job deleted", undefined, "info"); }} title="Delete this cron job?" description={del?.command} />
    </div>
  );
}

/* ════════════════════════ Backups ════════════════════════ */
export function BackupsPage() {
  const p = usePanel();
  const [create, setCreate] = useState(false);
  const [type, setType] = useState<Backup["type"]>("full");
  const [dest, setDest] = useState("S3 · ap-south-1");
  const [restore, setRestore] = useState<Backup | null>(null);
  const [sched, setSched] = useState({ daily: true, weekly: true, monthly: false, retention: "14" });
  useEffect(() => { if (p.params.create) setCreate(true); }, [p.params]);
  const sizes = { full: 4300, database: 1126, files: 1240 };
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Security" title="Backups" subtitle="Snapshots of files, databases and the whole server — stored off-site and restorable in one click." actions={<Button icon={Plus} onClick={() => setCreate(true)}>Create backup</Button>} />
      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2 anim-fade-up">
          <CardHeader title="Snapshots" subtitle={`${p.backups.length} available · ${fmtMB(p.backups.reduce((a, b) => a + b.size, 0))} stored`} icon={Archive} />
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px]">
              <thead><tr><Th>Name</Th><Th>Type</Th><Th>Size</Th><Th>Created</Th><Th>Storage</Th><Th>Status</Th><Th className="text-right">Actions</Th></tr></thead>
              <tbody>
                {p.backups.map((b) => (
                  <tr key={b.id} className="hover:bg-hover/60 transition">
                    <Td className="font-mono text-xs text-fg">{b.name}</Td>
                    <Td><Badge tone={b.type === "full" ? "accent" : b.type === "database" ? "info" : "neutral"}>{b.type}</Badge></Td>
                    <Td className="tabular">{b.status === "running" ? "…" : fmtMB(b.size)}</Td>
                    <Td className="text-xs whitespace-nowrap">{relTime(b.createdAt)}</Td>
                    <Td className="text-xs">{b.storage}</Td>
                    <Td>{b.status === "running" ? <Badge tone="accent" dot pulse>running</Badge> : b.status === "failed" ? <Badge tone="bad">failed</Badge> : <Badge tone="ok">completed</Badge>}</Td>
                    <Td><div className="flex items-center justify-end gap-1"><Button size="sm" variant="ghost" icon={RotateCcw} disabled={b.status !== "completed"} onClick={() => setRestore(b)}>Restore</Button><IconBtn icon={Download} label="Download" disabled={b.status !== "completed"} onClick={() => p.toast(`Preparing ${b.name}`, "A signed download link expires in 15 minutes", "info")} /></div></Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        <Card className="anim-fade-up" style={{ animationDelay: "80ms" }}>
          <CardHeader title="Schedule" subtitle="Automatic snapshots" icon={Clock} />
          <div className="px-5 pb-5 space-y-3">
            <div className="rounded-xl border border-line bg-field divide-y divide-line">
              <Toggle size="sm" checked={sched.daily} onChange={(v) => setSched({ ...sched, daily: v })} label="Daily · 03:00" description="Full snapshot → S3" className="px-4" />
              <Toggle size="sm" checked={sched.weekly} onChange={(v) => setSched({ ...sched, weekly: v })} label="Weekly · Sunday" description="Kept for 8 weeks" className="px-4" />
              <Toggle size="sm" checked={sched.monthly} onChange={(v) => setSched({ ...sched, monthly: v })} label="Monthly · 1st" description="Kept for 12 months" className="px-4" />
            </div>
            <Field label="Retention (days)"><Select value={sched.retention} onChange={(v) => setSched({ ...sched, retention: v })} options={["7", "14", "30", "90"].map((r) => ({ value: r, label: `${r} days` }))} /></Field>
            <div className="rounded-xl border border-line bg-field px-4 py-1"><KV k="Local NVMe" v="connected · 412 GB free" /><KV k="S3 · ap-south-1" v="horeki-backups · encrypted" /><KV k="Dropbox" v="not connected" /></div>
            <Button variant="outline" className="w-full" icon={Save} onClick={() => p.toast("Schedule saved", `${sched.daily ? "daily" : ""}${sched.weekly ? " + weekly" : ""} · keep ${sched.retention} days`, "ok")}>Save schedule</Button>
          </div>
        </Card>
      </div>
      <Modal open={create} onClose={() => setCreate(false)} title="Create a backup" description="Runs in the background — you can keep working." icon={Archive} size="sm" footer={<><Button variant="ghost" onClick={() => setCreate(false)}>Cancel</Button><Button icon={Archive} onClick={() => { p.addBackup({ name: `${type}-${new Date().toISOString().slice(0, 16).replace("T", "-")}`, type, size: sizes[type], storage: dest }); setCreate(false); }}>Start backup</Button></>}>
        <div className="space-y-4">
          <div className="grid gap-2">{(["full", "database", "files"] as Backup["type"][]).map((t) => <RadioCard key={t} selected={type === t} onClick={() => setType(t)} title={t === "full" ? "Full server" : t === "database" ? "All databases" : "Website files"} description={t === "full" ? "Files + databases + panel config" : t === "database" ? "mysqldump / pg_dump of every database" : "All document roots"} right={<span className="text-xs text-fg-3 tabular">~{fmtMB(sizes[t])}</span>} />)}</div>
          <Field label="Destination"><Select value={dest} onChange={setDest} options={[{ value: "S3 · ap-south-1", label: "S3 · ap-south-1 (recommended)" }, { value: "Local NVMe", label: "Local NVMe (fast, same server)" }]} /></Field>
        </div>
      </Modal>
      <ConfirmModal open={!!restore} onClose={() => setRestore(null)} onConfirm={() => { if (restore) { p.toast(`Restoring ${restore.name}`, "Files are staged first; nginx reloads when done", "ok"); p.addActivity(`Restore started from ${restore.name}`, "info"); } setRestore(null); }} title={`Restore ${restore?.name ?? ""}?`} description="Current files with a newer modification time are kept. Databases are restored into _restore schemas so nothing live is overwritten until you confirm." confirmLabel="Start restore" />
    </div>
  );
}

/* ════════════════════════ Logs & Monitoring ════════════════════════ */
type LogTab = "access" | "errors";
export function LogsPage() {
  const p = usePanel();
  const [tab, setTab] = useState<LogTab>("access");
  const [lines, setLines] = useState<string[]>(() => Array.from({ length: 25 }, randomLogLine));
  const [paused, setPaused] = useState(false);
  const [filter, setFilter] = useState("");
  const [level, setLevel] = useState<"all" | "error" | "warn" | "info">("all");
  const tailRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (paused || tab !== "access") return;
    const id = setInterval(() => setLines((l) => [...l.slice(-79), randomLogLine()]), 1100);
    return () => clearInterval(id);
  }, [paused, tab]);
  useEffect(() => { const el = tailRef.current; if (el) el.scrollTop = el.scrollHeight; }, [lines]);
  const labels = useMemo(() => p.metrics.cpu.map((_, i) => fmtShortClock(Date.now() - (p.metrics.cpu.length - 1 - i) * 2000)), [p.metrics.cpu]);
  const shown = lines.filter((l) => !filter || l.toLowerCase().includes(filter.toLowerCase()));
  const errors = ERROR_LOG_SEED.filter((e) => level === "all" || e.level === level);
  const statusColor = (s: string) => (/^2\d\d/.test(s) ? "text-ok" : /^3\d\d/.test(s) ? "text-info" : "text-bad");
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Server" title="Logs & Monitoring" subtitle="Live resource charts and a real-time tail of every vhost's access and error logs." actions={<Button variant="outline" icon={Sparkles} onClick={() => askAi("Summarise today's error log")}>Explain errors with AI</Button>} />
      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2 anim-fade-up">
          <CardHeader title="CPU & memory" subtitle="Last 80 seconds · sampled every 2 s" icon={Cpu} actions={<Badge tone="accent" dot pulse>live</Badge>} />
          <div className="px-3 pb-3"><LineChart labels={labels} height={240} series={[{ name: "CPU", color: "var(--accent)", data: p.metrics.cpu }, { name: "Memory", color: "#38bdf8", data: p.metrics.mem, dashed: true }]} /></div>
        </Card>
        <Card className="anim-fade-up" style={{ animationDelay: "60ms" }}>
          <CardHeader title="Throughput" subtitle="Mb/s · last 80 s" icon={Network} />
          <div className="px-3 pb-3"><BarChart groups={p.metrics.rx.map((_, i) => ({ label: i % 8 === 0 ? fmtShortClock(Date.now() - (p.metrics.rx.length - 1 - i) * 2000) : "", values: [p.metrics.rx[i], p.metrics.tx[i]] }))} series={[{ name: "RX", color: "var(--accent)" }, { name: "TX", color: "#a78bfa" }]} height={240} /></div>
        </Card>
      </div>
      <Card className="anim-fade-up">
        <div className="flex flex-col gap-3 md:flex-row md:items-center px-4 pt-4 pb-3">
          <Tabs tabs={[{ id: "access", label: "Access log", count: lines.length }, { id: "errors", label: "Error log", count: ERROR_LOG_SEED.length }]} value={tab} onChange={setTab} />
          <div className="md:ml-auto flex items-center gap-2">
            <Input icon={Sparkles} placeholder={tab === "access" ? "Filter by domain, path or status…" : "Filter messages…"} value={filter} onChange={(e) => setFilter(e.target.value)} className="h-9 md:w-72" />
            {tab === "access" ? <Button size="sm" variant="outline" icon={paused ? Play : Pause} onClick={() => setPaused((v) => !v)}>{paused ? "Resume" : "Pause"}</Button> : <Select h="sm" value={level} onChange={(v) => setLevel(v as typeof level)} options={[{ value: "all", label: "All levels" }, { value: "error", label: "Errors" }, { value: "warn", label: "Warnings" }, { value: "info", label: "Info" }]} className="w-36" />}
            <Button size="sm" variant="outline" icon={Trash2} onClick={() => setLines([])}>Clear</Button>
            <Button size="sm" variant="outline" icon={Download} onClick={() => p.toast("Log export started", "A .gz archive will appear in Backups", "info")}>Export</Button>
          </div>
        </div>
        {tab === "access" ? (
          <div ref={tailRef} className="mx-4 mb-4 h-[380px] overflow-y-auto rounded-xl border border-line bg-[#0b0f17] p-3 font-mono text-[11.5px] leading-relaxed text-[#aab4c6]">
            {shown.length === 0 && <p className="text-[#5d6b80]">No lines match.</p>}
            {shown.map((l, i) => <p key={i} className="whitespace-pre break-all">{l.replace(/ (\d{3}) /, " §$1§ ").split("§").map((seg, j) => (j === 1 ? <span key={j} className={statusColor(seg)}>{seg}</span> : seg))}</p>)}
          </div>
        ) : (
          <ul className="px-4 pb-4 space-y-2">
            {errors.map((e, i) => (
              <li key={i} className="rounded-xl border border-line bg-field p-3 flex items-start gap-3">
                <Badge tone={e.level === "error" ? "bad" : e.level === "warn" ? "warn" : "info"}>{e.level}</Badge>
                <p className="text-xs font-mono text-fg-2 leading-relaxed flex-1 break-words">{e.text}</p>
                <span className="text-[10px] text-fg-3 whitespace-nowrap">{relTime(e.time)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

/* ════════════════════════ Settings ════════════════════════ */
type SetTab = "profile" | "security" | "preferences" | "notifications" | "api";
export function SettingsPage() {
  const p = usePanel();
  const [tab, setTab] = useState<SetTab>("profile");
  const [name, setName] = useState(p.user.name);
  const [email, setEmail] = useState(p.user.email);
  const [lang, setLang] = useState("en");
  const [tz, setTz] = useState("Asia/Karachi");
  const [pw, setPw] = useState({ cur: "", next: "", again: "" });
  const [host, setHost] = useState("");
  const [twoFa, setTwoFa] = useState(false);
  const [code, setCode] = useState("");
  const [tokenOpen, setTokenOpen] = useState(false);
  const [tokens, setTokens] = useState<{ id: string; name: string; last: string }[]>([{ id: "1", name: "Horeki CLI · macbook", last: "1h ago" }]);
  const [fresh, setFresh] = useState("");
  const qr = useMemo(() => Array.from({ length: 21 * 21 }, (_, i) => { const x = i % 21, y = Math.floor(i / 21); const fx = x < 7 ? 0 : x > 13 ? 14 : -1; const fy = y < 7 ? 0 : y > 13 ? 14 : -1; if (fx >= 0 && fy >= 0 && !(fx === 14 && fy === 14)) { const lx = x - fx, ly = y - fy; return lx === 0 || lx === 6 || ly === 0 || ly === 6 || (lx >= 2 && lx <= 4 && ly >= 2 && ly <= 4); } return (x * 7 + y * 13 + x * y) % 5 < 2; }), []);
  const pwOk = pw.next.length >= 12 && pw.next === pw.again && pw.next !== pw.cur;
  const [pwBusy, setPwBusy] = useState(false);

  const submitPassword = async () => {
    if (!pwOk || !pw.cur || pwBusy) return;
    setPwBusy(true);
    try {
      await p.changePassword(pw.cur, pw.next);
      setPw({ cur: "", next: "", again: "" });
      p.toast("Password changed", "Every other session was signed out", "ok");
    } catch (err: any) {
      p.toast("Password not changed", err?.message || "The current password is wrong", "bad");
    } finally {
      setPwBusy(false);
    }
  };
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Server" title="Settings" subtitle="Your account, the panel's security posture and how Horeki looks and behaves for you." />
      <div className="grid gap-4 lg:grid-cols-[220px_1fr] items-start">
        <Card className="p-2 anim-fade-up">
          {([
            { id: "profile", label: "Profile", icon: Smartphone },
            { id: "security", label: "Security", icon: ShieldCheck },
            { id: "preferences", label: "Preferences", icon: Palette },
            { id: "notifications", label: "Notifications", icon: Bell },
            { id: "api", label: "API tokens", icon: KeyRound },
          ] as { id: SetTab; label: string; icon: typeof Bell }[]).map((t) => (
            <button key={t.id} onClick={() => setTab(t.id)} className={`flex w-full items-center gap-3 rounded-xl px-3 h-10 text-sm font-medium transition ${tab === t.id ? "bg-accent text-white" : "text-fg-2 hover:text-fg hover:bg-hover"}`}>
              <t.icon className="h-4 w-4" />{t.label}
            </button>
          ))}
        </Card>
        <Card className="anim-fade-up p-6">
          {tab === "profile" && (
            <div className="space-y-4 max-w-xl anim-fade-in">
              <h2 className="text-base font-semibold text-fg">Profile</h2>
              <div className="flex items-center gap-4"><span className="grid h-14 w-14 place-items-center rounded-2xl bg-gradient-to-br from-[#9a6bff] to-[#5b3df5] text-white text-lg font-semibold uppercase">{p.user.username.slice(0, 2)}</span><div><p className="text-sm font-medium text-fg">{p.user.username}</p><p className="text-xs text-fg-3">{p.user.role} · {p.user.plan}</p></div></div>
              <Field label="Display name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
              <Field label="Username" hint="Usernames can't be changed — they're your Linux user and SFTP login."><Input value={p.user.username} disabled className="font-mono" /></Field>
              <Field label="Notification email"><Input value={email} onChange={(e) => setEmail(e.target.value)} type="email" /></Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Language"><Select value={lang} onChange={setLang} options={[{ value: "en", label: "English" }, { value: "ur", label: "اردو" }, { value: "hi", label: "हिन्दी" }, { value: "ar", label: "العربية" }]} /></Field>
                <Field label="Timezone"><Select value={tz} onChange={setTz} options={["Asia/Karachi", "Asia/Dubai", "Asia/Kolkata", "Europe/London", "UTC"].map((z) => ({ value: z, label: z }))} /></Field>
              </div>
              <Button icon={Save} onClick={() => { p.setUser({ ...p.user, name, email }); p.toast("Profile saved", undefined, "ok"); }}>Save profile</Button>
            </div>
          )}
          {tab === "security" && (
            <div className="space-y-6 anim-fade-in max-w-2xl">
              <h2 className="text-base font-semibold text-fg">Security</h2>
              <section>
                <p className="text-sm font-medium text-fg mb-2">Change password</p>
                <div className="grid gap-3 sm:grid-cols-3">
                  <PasswordInput value={pw.cur} onChange={(v) => setPw({ ...pw, cur: v })} placeholder="Current" autoComplete="current-password" />
                  <div className="space-y-1"><PasswordInput value={pw.next} onChange={(v) => setPw({ ...pw, next: v })} placeholder="New password" autoComplete="new-password" /><p className="text-[11px] text-fg-3 px-1">At least 12 characters.</p></div>
                  <PasswordInput value={pw.again} onChange={(v) => setPw({ ...pw, again: v })} placeholder="Repeat new" autoComplete="new-password" />
                </div>
                <div className="flex items-center gap-3 mt-3"><div className="flex-1"><StrengthMeter value={Math.min(4, Math.floor(pw.next.length / 5))} /></div><Button size="sm" disabled={!pwOk || !pw.cur || pwBusy} onClick={submitPassword}>{pwBusy ? "Updating…" : "Update password"}</Button></div>
              </section>
              <div className="rounded-xl border border-line bg-field divide-y divide-line">
                <Toggle checked={p.prefs.twoFactor} onChange={(v) => { if (v) setTwoFa(true); else p.setPrefs({ twoFactor: false }); }} label="Two-factor authentication" description="TOTP via any authenticator app · required for API writes" className="px-4" />
                <div className="px-4 py-3">
                  <p className="text-sm text-fg">IP allow-list</p>
                  <p className="text-xs text-fg-3 mb-2">Only these ranges can sign in to the panel.</p>
                  <div className="flex flex-wrap items-center gap-2">{p.prefs.ipWhitelist.map((ip) => <Badge key={ip} tone="accent">{ip}<button type="button" aria-label="Remove" onClick={() => p.setPrefs({ ipWhitelist: p.prefs.ipWhitelist.filter((x) => x !== ip) })}><Trash2 className="h-3 w-3" /></button></Badge>)}<Input value={host} onChange={(e) => setHost(e.target.value)} placeholder="203.0.113.0/24" className="h-8 w-44 font-mono text-xs" /><Button size="sm" variant="outline" disabled={!host.trim()} onClick={() => { p.setPrefs({ ipWhitelist: [...p.prefs.ipWhitelist, host.trim()] }); setHost(""); }}>Add</Button></div>
                </div>
                <div className="px-4 py-3 flex items-center justify-between"><div><p className="text-sm text-fg">Active sessions</p><p className="text-xs text-fg-3">This browser · other sessions are ended whenever the password changes</p></div><Button size="sm" variant="outline" icon={Lock} onClick={() => p.toast("Sign out other sessions", "Change your password — every other session is revoked automatically", "info")}>Revoke others</Button></div>
              </div>
            </div>
          )}
          {tab === "preferences" && (
            <div className="space-y-5 anim-fade-in max-w-2xl">
              <h2 className="text-base font-semibold text-fg">Preferences</h2>
              <div><p className="text-sm font-medium text-fg mb-2">Theme</p><div className="grid gap-2 sm:grid-cols-2"><RadioCard selected={p.theme === "dark"} onClick={() => p.setTheme("dark")} title="Dark glass" description="Default · easy on the eyes at 3 a.m." icon={Lock} /><RadioCard selected={p.theme === "light"} onClick={() => p.setTheme("light")} title="Light glass" description="Bright, for sunlit desks" icon={Palette} /></div></div>
              <div className="rounded-xl border border-line bg-field divide-y divide-line">
                <Toggle checked={p.prefs.refresh} onChange={(v) => p.setPrefs({ refresh: v })} label="Live metrics" description="Refresh charts and logs automatically" className="px-4" />
                <div className="px-4 py-3 flex items-center justify-between gap-4"><div><p className="text-sm text-fg">Refresh interval</p><p className="text-xs text-fg-3">How often live data updates</p></div><Select h="sm" value={String(p.prefs.interval)} onChange={(v) => p.setPrefs({ interval: Number(v) })} options={[{ value: "1000", label: "1 s" }, { value: "2000", label: "2 s" }, { value: "5000", label: "5 s" }]} className="w-28" /></div>
                <Toggle checked={p.sidebarCollapsed} onChange={(v) => p.setSidebarCollapsed(v)} label="Collapse sidebar by default" description="Icons only — more room for tables" className="px-4" />
                <div className="px-4 py-3 flex items-center justify-between gap-4"><div><p className="text-sm text-fg">Start page</p><p className="text-xs text-fg-3">Where the panel opens after sign-in</p></div><Select h="sm" value="overview" onChange={() => p.toast("Start page updated", undefined, "ok")} options={[{ value: "overview", label: "Overview" }, { value: "domains", label: "Websites & Domains" }, { value: "ai", label: "AI Assistants" }]} className="w-44" /></div>
              </div>
            </div>
          )}
          {tab === "notifications" && (
            <div className="anim-fade-in max-w-2xl">
              <h2 className="text-base font-semibold text-fg mb-3">Notifications</h2>
              <div className="rounded-xl border border-line bg-field divide-y divide-line">
                <Toggle checked={p.prefs.sslAlerts} onChange={(v) => p.setPrefs({ sslAlerts: v })} label="Certificate expiring or expired" description="15 days before, and on expiry" className="px-4" />
                <Toggle checked={p.prefs.loginAlerts} onChange={(v) => p.setPrefs({ loginAlerts: v })} label="New sign-ins & brute-force bans" description="Every new IP that signs in, plus Fail2ban bans" className="px-4" />
                <Toggle checked={p.prefs.backupAlerts} onChange={(v) => p.setPrefs({ backupAlerts: v })} label="Backup failures" description="Only when a snapshot fails — not on success" className="px-4" />
                <Toggle checked={p.prefs.billingAlerts} onChange={(v) => p.setPrefs({ billingAlerts: v })} label="Billing & renewal reminders" description="7 days before renewal" className="px-4" />
              </div>
              <Button className="mt-4" icon={Save} onClick={() => p.toast("Notification settings saved", undefined, "ok")}>Save</Button>
            </div>
          )}
          {tab === "api" && (
            <div className="anim-fade-in max-w-2xl">
              <div className="flex items-center justify-between mb-3"><h2 className="text-base font-semibold text-fg">API tokens</h2><Button size="sm" icon={Plus} onClick={() => { setFresh(randomToken(40)); setTokenOpen(true); }}>Generate token</Button></div>
              <p className="text-xs text-fg-3 mb-4">Tokens authenticate the Horeki CLI and the REST API at <span className="font-mono text-fg-2">/api/v1</span>. They carry the same permissions as your user.</p>
              <ul className="space-y-2">{tokens.map((t) => <li key={t.id} className="flex items-center gap-3 rounded-xl border border-line bg-field p-3"><KeyRound className="h-4 w-4 text-accent" /><div className="flex-1"><p className="text-sm text-fg">{t.name}</p><p className="text-[11px] text-fg-3">last used {t.last}</p></div><Badge tone="ok">active</Badge><Button size="sm" variant="ghost" className="text-bad" onClick={() => { setTokens((l) => l.filter((x) => x.id !== t.id)); p.toast("Token revoked", undefined, "warn"); }}>Revoke</Button></li>)}</ul>
            </div>
          )}
        </Card>
      </div>

      <Modal open={twoFa} onClose={() => setTwoFa(false)} title="Set up two-factor authentication" description="Scan with Google Authenticator, 1Password or Authy." icon={Fingerprint} size="sm" footer={<><Button variant="ghost" onClick={() => setTwoFa(false)}>Cancel</Button><Button disabled={code.length !== 6} onClick={() => { p.setPrefs({ twoFactor: true }); setTwoFa(false); setCode(""); p.toast("2FA enabled", "Recovery codes are in your profile", "ok"); }}>Verify & enable</Button></>}>
        <div className="flex flex-col items-center gap-4">
          <svg width="168" height="168" viewBox="0 0 21 21" className="rounded-xl bg-white p-2">{qr.map((on, i) => on ? <rect key={i} x={i % 21} y={Math.floor(i / 21)} width="1" height="1" fill="#0a0d14" /> : null)}</svg>
          <p className="text-xs text-fg-3 font-mono">JBSW Y3DP EHPK 3PXP</p>
          <Field label="6-digit code"><Input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} className="text-center font-mono tracking-[0.4em]" placeholder="000000" inputMode="numeric" /></Field>
        </div>
      </Modal>
      <Modal open={tokenOpen} onClose={() => setTokenOpen(false)} title="New API token" description="Copy it now — it won't be shown again." icon={KeyRound} size="sm" footer={<Button onClick={() => { setTokens((l) => [...l, { id: fresh, name: "API token · created just now", last: "never" }]); setTokenOpen(false); }}>Done</Button>}>
        <div className="rounded-xl border border-line bg-[#0b0f17] p-3 font-mono text-xs text-[#d7deeb] break-all">{fresh}</div>
        <Button className="mt-3 w-full" variant="outline" icon={Check} onClick={() => { try { navigator.clipboard?.writeText(fresh); } catch { /* ignore */ } p.toast("Token copied", undefined, "ok"); }}>Copy token</Button>
      </Modal>
    </div>
  );
}

export { Globe, HardDrive, MemoryStick, Database };
