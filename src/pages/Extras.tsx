import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity, AlertTriangle, Archive, ArrowRight, Bell, Boxes, Check, Clock, Cpu, Database, Download, ExternalLink, Fingerprint, Globe, HardDrive,
  KeyRound, Loader2, Lock, Mail, MemoryStick, Network, Palette, Pause, Play, Plus, Power, RefreshCw, RotateCcw, Save, Server, ShieldCheck, Smartphone,
  Sparkles, Terminal, Trash2, Upload, X,
} from "lucide-react";
import { usePanel } from "../store";
import { ERROR_LOG_SEED, INSTALLABLE, PHP_VERSIONS, SERVICES, SPECS, fmtMB, fmtShortClock, minutesAgo, nowIso, randomLogLine, randomPassword, randomToken, relTime } from "../data/mock";
import type {
  Backup, CommunityApp, CommunityCatalogResponse, CommunityInstallResult, CommunityLogLine, CronJob, EmailAccount, ServiceAction,
  ServiceActionResult, ServiceListResponse,
} from "../types";
import {
  Badge, Button, Card, CardHeader, ConfirmModal, CopyButton, Field, IconBtn, Input, KV, Modal, PageHeader, PasswordInput, Progress, RadioCard,
  Select, Stat, Td, Th, Tabs, Toggle, StrengthMeter, type Tone,
} from "../components/ui";
import { apiFetch, errorMessage } from "../utils/api";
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
  const [data, setData] = useState<ServiceListResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ key: string; action: ServiceAction; label: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await apiFetch<ServiceListResponse>("/api/services"));
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err, "Could not read the service list"));
    }
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, 20000);
    return () => clearInterval(timer);
  }, [load]);

  const run = async (key: string, action: ServiceAction, label: string) => {
    setBusy(key);
    try {
      const res = await apiFetch<ServiceActionResult>(`/api/services/${key}/${action}`, { method: "POST" });
      if (res.service) {
        const updated = res.service;
        setData((prev) => (prev ? { ...prev, services: prev.services.map((s) => (s.key === updated.key ? updated : s)) } : prev));
      }
      p.toast(`${label}: ${action} done`, res.note, "ok");
      p.addActivity(`${label} ${action}`, "ok");
    } catch (err) {
      p.toast(`${label}: ${action} failed`, errorMessage(err), "bad");
    } finally {
      setBusy(null);
      await load();
    }
  };

  const services = data?.services ?? [];
  const running = services.filter((s) => s.status === "running").length;
  const askStop = (key: string, label: string) => setConfirm({ key, action: "stop", label });

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Server"
        title="Software & PHP"
        subtitle="The systemd units on this server, read and changed through systemctl — nothing here is simulated."
        actions={
          <Button variant="outline" icon={RefreshCw} onClick={load}>
            Refresh
          </Button>
        }
      />

      {loadError && (
        <div className="rounded-xl border border-bad/30 bg-bad/8 px-3 py-2 text-[11.5px] text-fg-2 flex items-start gap-2">
          <AlertTriangle className="h-3.5 w-3.5 text-bad mt-0.5 shrink-0" />
          <span className="break-words">{loadError}</span>
        </div>
      )}
      {data?.note && (
        <div className="rounded-xl border border-warn/35 bg-warn/8 px-3 py-2 text-[11.5px] text-fg-2 flex items-start gap-2">
          <AlertTriangle className="h-3.5 w-3.5 text-warn mt-0.5 shrink-0" />
          <span>{data.note}</span>
        </div>
      )}
      {data && !data.canControl && !data.note && (
        <div className="rounded-xl border border-warn/35 bg-warn/8 px-3 py-2 text-[11.5px] text-fg-2 flex items-start gap-2">
          <AlertTriangle className="h-3.5 w-3.5 text-warn mt-0.5 shrink-0" />
          <span>The API is not running as root, so start / stop is read-only here. The states below are still real.</span>
        </div>
      )}

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2 anim-fade-up">
          <CardHeader
            title="Services"
            subtitle={data ? `${running} running · ${services.length - running} not running · ${data.managed} installed` : "Reading systemctl…"}
            icon={Boxes}
          />
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px]">
              <thead><tr><Th>Service</Th><Th>Role</Th><Th>Systemd unit</Th><Th>Status</Th><Th className="text-right">Actions</Th></tr></thead>
              <tbody>
                {services.map((s) => {
                  const meta =
                    SERVICES.find((item) => item.name === s.key) ??
                    SERVICES.find((item) => item.name.toLowerCase().replace(/[^a-z]/g, "").startsWith(s.key.replace(/[^a-z]/g, "")));
                  const label = meta?.name ?? s.description ?? s.key;
                  const isRunning = s.status === "running";
                  const canAct = s.controllable && busy !== s.key;
                  return (
                    <tr key={s.key} className="hover:bg-hover/60 transition">
                      <Td>
                        <div className="flex items-center gap-3">
                          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-accent/12 text-accent"><Server className="h-4 w-4" /></span>
                          <div>
                            <p className="text-sm font-medium text-fg">{label}</p>
                            <p className="text-[11px] text-fg-3">{s.description ?? meta?.role ?? "Not installed"}</p>
                          </div>
                        </div>
                      </Td>
                      <Td className="text-xs text-fg-3">{meta?.role ?? "—"}</Td>
                      <Td className="font-mono text-xs">{s.unit ? `${s.unit}.service` : "—"}</Td>
                      <Td><Badge tone={s.tone as Tone} dot={isRunning}>{s.label}</Badge></Td>
                      <Td>
                        <div className="flex items-center justify-end gap-1">
                          {busy === s.key ? (
                            <Badge tone="accent" dot pulse>working</Badge>
                          ) : canAct ? (
                            <>
                              <IconBtn icon={isRunning ? Pause : Play} label={isRunning ? "Stop" : "Start"} className="h-8 w-8" onClick={() => (isRunning ? askStop(s.key, label) : run(s.key, "start", label))} />
                              <IconBtn icon={RotateCcw} label="Restart" className="h-8 w-8" onClick={() => setConfirm({ key: s.key, action: "restart", label })} />
                            </>
                          ) : (
                            <span className="text-[10.5px] text-fg-4">{s.unit ? "read-only" : "not installed"}</span>
                          )}
                        </div>
                      </Td>
                    </tr>
                  );
                })}
                {services.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-3 py-6 text-center text-xs text-fg-3">{data ? "systemctl reported no matching units." : "Loading…"}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>

        <Card className="anim-fade-up" style={{ animationDelay: "80ms" }}>
          <CardHeader title="Install more software" subtitle="One-click installs live on the Community Installer page" icon={Download} />
          <ul className="px-4 pb-4 space-y-2">
            {INSTALLABLE.map((it) => (
              <li key={it.name} className="rounded-xl border border-line bg-field p-3">
                <p className="text-sm font-medium text-fg">{it.name} <span className="text-fg-3 font-mono text-xs">{it.version}</span></p>
                <p className="text-[11px] text-fg-3">{it.desc}</p>
                <code className="mt-1.5 block rounded bg-black/25 px-2 py-1 font-mono text-[11px] text-fg-2 break-all">{it.command}</code>
              </li>
            ))}
          </ul>
          <div className="mx-4 mb-3">
            <Button size="sm" variant="outline" icon={Boxes} className="w-full" onClick={() => p.navigate("community")}>
              Open Community Installer
            </Button>
          </div>
          <div className="mx-4 mb-4 rounded-xl border border-line bg-field px-4 py-1"><KV k="Panel" v={`Horeki c-Panel ${SPECS.panel}`} /><KV k="OS" v={SPECS.os} /><KV k="Kernel" v={SPECS.kernel} mono /></div>
        </Card>
      </div>

      <div className="anim-fade-up">
        <p className="text-sm font-semibold text-fg mb-3">PHP versions</p>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          {PHP_VERSIONS.map((v) => {
            const fpm = services.find((s) => s.key === "php-fpm");
            const installed = Boolean(fpm?.unit && fpm.status !== "not-installed" && fpm.unit.includes(v.version));
            return (
              <Card key={v.version} className={v.version === def ? "p-5 border-accent/60 shadow-[0_0_0_1px_var(--accent)]" : "p-5"}>
                <div className="flex items-center justify-between">
                  <p className="text-lg font-semibold text-fg">PHP {v.version}</p>
                  {v.version === def ? <Badge tone="accent">Default</Badge> : v.eol.startsWith("EOL") ? <Badge tone="bad">EOL</Badge> : <Badge tone={installed ? "ok" : "neutral"}>{installed ? "installed" : "not installed"}</Badge>}
                </div>
                <p className="text-[11px] text-fg-3 mt-1">Upstream support until {v.eol}</p>
                <div className="flex flex-wrap gap-1 mt-3">{v.modules.map((m) => <Badge key={m} tone="neutral">{m}</Badge>)}</div>
                {v.version !== def && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-4 w-full"
                    onClick={() => { setDef(v.version); p.toast(`PHP ${v.version} marked as default`, "Applies to nginx vhosts you create from now on — existing pools are untouched.", "ok"); }}
                    disabled={!installed || v.eol.startsWith("EOL")}
                  >
                    {installed ? "Set as default" : "Install php" + v.version + "-fpm first"}
                  </Button>
                )}
                {v.version === def && <p className="mt-4 text-xs text-fg-3">Used for new vhosts on this panel.</p>}
              </Card>
            );
          })}
        </div>
      </div>

      <ConfirmModal
        open={!!confirm}
        onClose={() => setConfirm(null)}
        title={`${confirm?.action === "stop" ? "Stop" : "Restart"} ${confirm?.label ?? ""}?`}
        description="This runs systemctl on the server right now. Open connections to that service will be interrupted."
        confirmLabel={confirm?.action === "stop" ? "Stop service" : "Restart service"}
        onConfirm={async () => {
          if (!confirm) return;
          const job = confirm;
          setConfirm(null);
          await run(job.key, job.action, job.label);
        }}
      />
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

/* ════════════════════════ Community Installer ════════════════════════
 *
 * Real installs only: the catalog comes from GET /api/community, Install posts
 * to /api/community/:id/install, and every line the panel shows is a command's
 * actual output and exit code. Nothing here simulates progress.
 */

const communityStatusTone = (app: CommunityApp): Tone =>
  app.installed ? "ok" : app.status === "running" ? "accent" : app.status === "failed" ? "bad" : "neutral";

const communityStatusLabel = (app: CommunityApp): string => {
  if (app.status === "running") return "installing…";
  if (app.installed) return "installed";
  if (app.status === "failed") return "failed";
  return app.present ? "present, unverified" : "not installed";
};

function InstallLog({ lines, running }: { lines: CommunityLogLine[]; running: boolean }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines, running]);
  if (!lines.length && !running) return null;
  return (
    <div className="rounded-xl border border-line bg-[#0b0f17] overflow-hidden">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-line bg-field">
        <Terminal className="h-3.5 w-3.5 text-accent" />
        <p className="text-[11px] font-medium text-fg-2 flex-1">Install output</p>
        {running ? <Badge tone="accent" dot pulse>live</Badge> : <Badge tone="neutral">{lines.length} lines</Badge>}
      </div>
      <div ref={ref} className="max-h-64 overflow-y-auto px-3 py-2 space-y-0.5">
        {lines.map((entry, index) => (
          <p
            key={`${entry.time}-${index}`}
            className={`font-mono text-[10.5px] leading-relaxed whitespace-pre-wrap break-all ${
              entry.tone === "error" ? "text-bad" : entry.tone === "ok" ? "text-ok" : entry.tone === "out" ? "text-[#aab4c6]" : "text-fg-3"
            }`}
          >
            {entry.line}
          </p>
        ))}
        {running && <p className="font-mono text-[10.5px] text-fg-3 animate-pulse">▌</p>}
      </div>
    </div>
  );
}

export function CommunityInstallerPage() {
  const p = usePanel();
  const [data, setData] = useState<CommunityCatalogResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState("all");
  const [installing, setInstalling] = useState<string | null>(null);
  const [log, setLog] = useState<{ app: string; lines: CommunityLogLine[]; running: boolean; result?: CommunityInstallResult } | null>(null);
  const [detail, setDetail] = useState<CommunityApp | null>(null);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const res = await apiFetch<CommunityCatalogResponse>("/api/community");
      setData(res);
      setError(null);
    } catch (err) {
      setError(errorMessage(err, "Could not read the catalog"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const install = async (app: CommunityApp) => {
    setInstalling(app.id);
    setLog({ app: app.id, running: true, lines: [{ time: new Date().toISOString(), tone: "info", line: `Installing ${app.name}…` }] });
    try {
      const res = await apiFetch<CommunityInstallResult>(`/api/community/${app.id}/install`, { method: "POST" });
      setLog({ app: app.id, running: false, lines: res.steps ?? [], result: res });
      p.toast(`${app.name} installed`, res.detected?.output?.split("\n")[0] || "Every step ran and the check passed", "ok");
      p.addActivity(`${app.name} installed`, "ok");
    } catch (err) {
      const detailBody = err instanceof Error ? (err as { detail?: CommunityInstallResult }).detail : undefined;
      setLog({
        app: app.id,
        running: false,
        lines: detailBody?.steps ?? [{ time: new Date().toISOString(), tone: "error", line: errorMessage(err) }],
        result: detailBody,
      });
      p.toast(`${app.name} failed`, errorMessage(err), "bad");
    } finally {
      setInstalling(null);
      await load(true);
    }
  };

  const clear = async (app: CommunityApp) => {
    try {
      await apiFetch(`/api/community/${app.id}`, { method: "DELETE" });
      p.toast("Status cleared", "Nothing was uninstalled", "info");
      await load(true);
    } catch (err) {
      p.toast("Could not clear the status", errorMessage(err), "bad");
    }
  };

  const groups = data?.groups ?? [];
  const apps = useMemo(() => {
    const all = data?.catalog ?? [];
    return category === "all" ? all : all.filter((app) => app.category === category);
  }, [data, category]);
  const categories = useMemo(() => ["all", ...groups.map((group) => group.category)], [groups]);
  const logApp = data?.catalog.find((app) => app.id === log?.app) ?? null;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Community"
        title="Community Installer"
        subtitle="Apps and tools from their official sources, installed by running real commands on this server — with the exact output and exit code."
        actions={
          <Button variant="outline" icon={RefreshCw} loading={loading} onClick={() => load()}>
            Rescan
          </Button>
        }
      />

      {data && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 anim-fade-up">
          <Stat label="Available" value={data.summary.total} icon={Boxes} />
          <Stat label="Installed" value={data.summary.installed} icon={Check} tone="ok" />
          <Stat label="Installing" value={data.summary.running} icon={Loader2} tone="accent" />
          <Stat label="Failed" value={data.summary.failed} icon={AlertTriangle} tone={data.summary.failed ? "bad" : "neutral"} />
        </div>
      )}

      {data && !data.environment.root && (
        <div className="rounded-xl border border-warn/35 bg-warn/8 p-3 flex items-start gap-2.5">
          <AlertTriangle className="h-4 w-4 text-warn mt-0.5 shrink-0" />
          <div className="text-[11.5px] text-fg-2">
            <p className="text-fg font-medium">The API is not running as root</p>
            <p>
              Every catalog entry needs root to install packages and write to <span className="font-mono">/usr</span>. Run the service as root
              (<span className="font-mono">deploy/horeki-api.service</span>) or use the panel's terminal to run the commands shown on each card.
            </p>
          </div>
        </div>
      )}

      {data && !data.environment.apt && (
        <div className="rounded-xl border border-bad/30 bg-bad/8 p-3 text-[11.5px] text-fg-2 flex items-start gap-2.5">
          <X className="h-4 w-4 text-bad mt-0.5 shrink-0" />
          <span>No apt-get on this host — the community installer supports Debian/Ubuntu only. The commands on each card are still accurate for manual use.</span>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-bad/30 bg-bad/8 px-3 py-2 text-[11.5px] text-fg-2 flex items-start gap-2">
          <AlertTriangle className="h-3.5 w-3.5 text-bad mt-0.5 shrink-0" />
          <span className="break-words">{error}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        {categories.map((item) => (
          <button
            key={item}
            onClick={() => setCategory(item)}
            className={`rounded-lg px-3 h-8 text-xs font-medium capitalize transition ${
              category === item ? "bg-accent text-white" : "text-fg-2 hover:text-fg hover:bg-hover"
            }`}
          >
            {item}
          </button>
        ))}
      </div>

      {loading && !data ? (
        <Card className="p-10 text-center">
          <Loader2 className="h-5 w-5 animate-spin text-accent mx-auto" />
          <p className="text-xs text-fg-3 mt-2">Reading the catalog and checking what is already installed…</p>
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {apps.map((app) => {
            const isInstalling = installing === app.id || app.status === "running";
            const blocked = (app.dependsOn ?? []).filter((dep) => !data?.catalog.find((item) => item.id === dep)?.installed);
            return (
              <Card key={app.id} className="p-5 flex flex-col anim-fade-up">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-fg flex items-center gap-2">
                      {app.name}
                      <Badge tone={communityStatusTone(app)} dot pulse={isInstalling}>
                        {communityStatusLabel(app)}
                      </Badge>
                    </p>
                    <p className="text-[11px] text-fg-3 mt-0.5">{app.category}</p>
                  </div>
                  {app.requiresRoot && (
                    <span title="Runs as root" className="text-fg-4">
                      <ShieldCheck className="h-3.5 w-3.5" />
                    </span>
                  )}
                </div>

                <p className="text-xs text-fg-2 mt-3 leading-relaxed">{app.description}</p>

                <div className="mt-3 flex flex-wrap gap-1">
                  {app.packages.slice(0, 4).map((pkg) => (
                    <Badge key={pkg} tone="neutral">
                      {pkg}
                    </Badge>
                  ))}
                  {app.files.length > 0 && <Badge tone="info">{app.files.length} file(s)</Badge>}
                </div>

                {blocked.length > 0 && (
                  <p className="mt-3 text-[11px] text-warn flex items-start gap-1.5">
                    <AlertTriangle className="h-3 w-3 mt-0.5 shrink-0" />
                    Needs {blocked.map((dep) => data?.catalog.find((item) => item.id === dep)?.name ?? dep).join(", ")} first.
                  </p>
                )}

                {app.status === "failed" && app.lastError && (
                  <p className="mt-3 rounded-lg border border-bad/25 bg-bad/8 px-2 py-1.5 text-[10.5px] text-bad break-words">{app.lastError}</p>
                )}

                <div className="mt-auto pt-4 flex items-center gap-2">
                  {app.installed ? (
                    <Badge tone="ok">
                      <Check className="h-3 w-3" /> verified
                    </Badge>
                  ) : (
                    <Button
                      size="sm"
                      icon={Download}
                      loading={isInstalling}
                      disabled={isInstalling || blocked.length > 0}
                      onClick={() => install(app)}
                    >
                      {isInstalling ? "Installing…" : "Install"}
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => setDetail(app)}>
                    Details
                  </Button>
                  {app.status === "failed" && (
                    <IconBtn icon={RotateCcw} label="Clear failed status" className="h-8 w-8" onClick={() => clear(app)} />
                  )}
                  {app.docs && (
                    <IconBtn
                      icon={ExternalLink}
                      label="Upstream docs"
                      className="h-8 w-8 ml-auto"
                      onClick={() => window.open(app.docs ?? "", "_blank")}
                    />
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {log && (
        <Card className="p-4 anim-fade-in">
          <div className="flex items-center justify-between mb-2">
            <p className="text-xs font-semibold text-fg">{logApp?.name ?? log.app}</p>
            <div className="flex items-center gap-2">
              {log.result && (
                <Badge tone={log.result.ok ? "ok" : "bad"}>
                  {log.result.ok ? "exit 0" : log.result.exitCode !== undefined && log.result.exitCode !== null ? `exit ${log.result.exitCode}` : "failed"}
                </Badge>
              )}
              <IconBtn icon={X} label="Hide output" className="h-8 w-8" onClick={() => setLog(null)} />
            </div>
          </div>
          <InstallLog lines={log.lines} running={log.running} />
          {log.result && !log.result.ok && (
            <div className="mt-3 space-y-1">
              <p className="text-[11.5px] text-bad break-words">{log.result.error}</p>
              {log.result.hints?.map((hint) => (
                <p key={hint} className="text-[11px] text-fg-2 flex items-start gap-1.5">
                  <ArrowRight className="h-3 w-3 mt-0.5 shrink-0 text-warn" />
                  {hint}
                </p>
              ))}
            </div>
          )}
          {log.result?.ok && log.result.followUp && (
            <div className="mt-3 rounded-lg border border-info/30 bg-info/8 px-3 py-2">
              <p className="text-[11px] text-fg-2 break-words">{log.result.followUp}</p>
            </div>
          )}
        </Card>
      )}

      <Modal
        open={!!detail}
        onClose={() => setDetail(null)}
        title={detail?.name ?? ""}
        description={detail?.description}
        icon={Boxes}
        size="lg"
        footer={
          <div className="flex justify-end gap-2">
            {detail?.docs && (
              <Button variant="outline" icon={ExternalLink} onClick={() => window.open(detail.docs ?? "", "_blank")}>
                Upstream docs
              </Button>
            )}
            <Button variant="ghost" onClick={() => setDetail(null)}>
              Close
            </Button>
          </div>
        }
      >
        {detail && (
          <div className="space-y-4">
            <p className="text-[11.5px] text-fg-2 leading-relaxed">{detail.details}</p>

            {detail.packages.length > 0 && (
              <div>
                <p className="text-[11px] font-medium text-fg-2 mb-1">Packages (apt-get install -y)</p>
                <div className="flex flex-wrap gap-1">
                  {detail.packages.map((pkg) => (
                    <Badge key={pkg} tone="neutral">
                      {pkg}
                    </Badge>
                  ))}
                </div>
              </div>
            )}

            {detail.files.length > 0 && (
              <div>
                <p className="text-[11px] font-medium text-fg-2 mb-1">Files written</p>
                <ul className="space-y-0.5">
                  {detail.files.map((file) => (
                    <li key={file.path} className="text-[11px] font-mono text-fg-3">
                      {file.path} <span className="text-fg-4">({file.mode})</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div>
              <p className="text-[11px] font-medium text-fg-2 mb-1">Commands, exactly as run (argv, no shell)</p>
              <ol className="space-y-1">
                {detail.steps.map((step) => (
                  <li key={step.label} className="rounded-lg border border-line bg-field px-2.5 py-1.5">
                    <p className="text-[10.5px] text-fg-3">{step.label}</p>
                    <div className="flex items-start gap-2">
                      <code className="flex-1 text-[10.5px] font-mono text-fg-2 break-all">{step.command}</code>
                      <CopyButton text={step.command} size="sm" label="Copy" />
                    </div>
                  </li>
                ))}
                {detail.steps.length === 0 && <li className="text-[11px] text-fg-3">No commands — this entry only writes the files above.</li>}
              </ol>
            </div>

            {detail.verify && (
              <div>
                <p className="text-[11px] font-medium text-fg-2 mb-1">Verification (must exit 0)</p>
                <div className="flex items-start gap-2 rounded-lg border border-line bg-field px-2.5 py-1.5">
                  <code className="flex-1 text-[10.5px] font-mono text-fg-2 break-all">{detail.verify}</code>
                  <CopyButton text={detail.verify} size="sm" label="Copy" />
                </div>
              </div>
            )}

            {detail.followUp && (
              <div className="rounded-lg border border-info/30 bg-info/8 px-3 py-2">
                <p className="text-[11px] font-medium text-fg mb-0.5">After installing</p>
                <p className="text-[11px] text-fg-2 break-words">{detail.followUp}</p>
              </div>
            )}

            {detail.detectOutput && (
              <div>
                <p className="text-[11px] font-medium text-fg-2 mb-1">Current check output</p>
                <pre className="rounded-lg border border-line bg-black/40 p-2 text-[10.5px] font-mono text-fg-2 overflow-x-auto">{detail.detectOutput}</pre>
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
