import { useEffect, useState } from "react";
import {
  Activity, Archive, Bell, Boxes, Check, Clock, Database, Download, Globe, HardDrive, KeyRound, Lock, Mail, MemoryStick,
  Palette, Pause, Play, Plus, Power, RefreshCw, RotateCcw, Save, ScrollText, Server, ShieldCheck, Smartphone, Trash2, Upload,
} from "lucide-react";
import { usePanel } from "../store";
import { apiFetch, getToken } from "../utils/api";
import { fmtMB, randomPassword, relTime } from "../data/mock";
import type { EmailAccount } from "../types";
import { Badge, Button, Card, CardHeader, ConfirmModal, CopyButton, Field, IconBtn, Input, KV, Modal, PageHeader, PasswordInput, Progress, RadioCard, Select, Stat, Td, Th, Toggle, StrengthMeter } from "../components/ui";

/* ════════════════════════ Email ════════════════════════ */
export function EmailPage() {
  const p = usePanel();
  const [create, setCreate] = useState(false);
  const [local, setLocal] = useState("");
  const [domain, setDomain] = useState(p.domains[0]?.name ?? "horeki.local");
  const [pw, setPw] = useState("");
  const [quota, setQuota] = useState("2048");
  const [del, setDel] = useState<EmailAccount | null>(null);
  useEffect(() => setDomain(p.domains[0]?.name ?? "horeki.local"), [p.domains]);
  const used = p.emails.reduce((a, e) => a + e.used, 0);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Workspace"
        title="Email Accounts"
        subtitle="Mailbox records saved via /api/mail. MTA/IMAP daemon provisioning (Postfix/Dovecot) is not configured on this node."
        actions={
          <div className="flex items-center gap-2">
            <Badge tone="warn">Mail Daemon: Not Configured</Badge>
            <Button icon={Plus} onClick={() => { setPw(randomPassword()); setCreate(true); }}>
              Create mailbox
            </Button>
          </div>
        }
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Mailboxes" value={p.emails.length} sub={`${p.emails.filter((e) => e.status === "suspended").length} suspended`} icon={Mail} tone="accent" className="anim-fade-up" />
        <Stat label="Storage tracked" value={fmtMB(used)} sub="across saved records" icon={HardDrive} tone="info" className="anim-fade-up" style={{ animationDelay: "60ms" }} />
        <Stat label="Forwarders" value={p.emails.reduce((a, e) => a + e.forwarders.length, 0)} sub="configured records" icon={RotateCcw} tone="ok" className="anim-fade-up" style={{ animationDelay: "120ms" }} />
        <Stat label="Mail Queue" value="—" sub="Postfix not configured" icon={Upload} tone="neutral" className="anim-fade-up" style={{ animationDelay: "180ms" }} />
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
                        <Button size="sm" variant="ghost" icon={Power} onClick={() => { p.updateEmail(e.id, { status: e.status === "active" ? "suspended" : "active" }); p.toast(`${e.address} ${e.status === "active" ? "suspended" : "activated"}`, "Updated in UI state", "info"); }}>{e.status === "active" ? "Suspend" : "Activate"}</Button>
                        <IconBtn icon={Trash2} label="Delete" onClick={() => setDel(e)} />
                      </div>
                    </Td>
                  </tr>
                ))}
                {p.emails.length === 0 && (
                  <tr>
                    <Td colSpan={5} className="text-center text-xs text-fg-3 py-8">No mailbox records saved yet.</Td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>
        <Card className="anim-fade-up" style={{ animationDelay: "80ms" }}>
          <CardHeader title="Mail server" subtitle="Provisioning status" icon={Server} actions={<Badge tone="warn">Not Configured</Badge>} />
          <div className="px-5 pb-5 space-y-3">
            <p className="text-xs text-fg-3 leading-relaxed">
              Mailbox entries created here are stored via <span className="font-mono text-fg-2">/api/mail</span>. Automated Postfix/Dovecot provisioning is not yet configured.
            </p>
            <div className="rounded-xl border border-line bg-field px-4 py-1">
              <KV k="Host" v={p.liveStats?.hostname || "—"} mono />
              <KV k="SMTP / IMAP" v="Not configured" />
              <KV k="Webmail" v="Not configured" />
            </div>
          </div>
        </Card>
      </div>

      <Modal
        open={create}
        onClose={() => setCreate(false)}
        title="Create mailbox record"
        description="Saves a mailbox entry in /api/mail."
        icon={Mail}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreate(false)}>Cancel</Button>
            <Button
              icon={Check}
              disabled={!local.trim() || pw.length < 8}
              onClick={() => {
                p.addEmail({ address: `${local.trim().toLowerCase().replace(/[^a-z0-9.-]/g, "")}@${domain}`, domain, quota: Number(quota) });
                setCreate(false);
                setLocal("");
              }}
            >
              Create mailbox
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Address">
            <div className="flex items-center gap-2">
              <Input value={local} onChange={(e) => setLocal(e.target.value)} placeholder="name" className="flex-1" autoFocus />
              <span className="text-fg-3">@</span>
              <Select ariaLabel="Mailbox domain" value={domain} onChange={setDomain} options={[...new Set([...p.domains.map((d) => d.name), "horeki.local"])].map((d) => ({ value: d, label: d }))} className="w-52" />
            </div>
          </Field>
          <Field label="Password" right={<button type="button" className="text-xs text-accent hover:underline" onClick={() => setPw(randomPassword())}>Generate</button>}>
            <PasswordInput value={pw} onChange={setPw} autoComplete="new-password" />
            <StrengthMeter value={Math.min(4, pw.length >= 8 ? 1 : 0) + (pw.length >= 14 ? 1 : 0) + (/[A-Z]/.test(pw) && /[a-z]/.test(pw) ? 1 : 0) + (/[^A-Za-z0-9]/.test(pw) || /\d/.test(pw) ? 1 : 0)} />
          </Field>
          <Field label="Quota"><Select ariaLabel="Mailbox quota" value={quota} onChange={setQuota} options={[["512", "512 MB"], ["1024", "1 GB"], ["2048", "2 GB"], ["5120", "5 GB"], ["0", "Unlimited"]].map(([v, l]) => ({ value: v, label: l }))} /></Field>
        </div>
      </Modal>
      <ConfirmModal open={!!del} onClose={() => setDel(null)} onConfirm={() => { if (del) { p.deleteEmail(del.id); p.toast(`${del.address} deleted`, undefined, "info"); } setDel(null); }} title={`Delete ${del?.address ?? "mailbox"}?`} description="Removes this mailbox record from the panel." />
    </div>
  );
}

/* ════════════════════════ Software & PHP (Single Source of Truth: /api/apps/services) ════════════════════════ */
interface LiveService {
  id: string;
  name: string;
  unit?: string;
  version?: string;
  status: string;
  enabled?: string;
  pid?: string;
  uptime?: string;
  ports?: string[];
  expectedPorts?: string[];
  portOk?: boolean;
}

export function SoftwarePage() {
  const p = usePanel();
  const [services, setServices] = useState<LiveService[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const loadServices = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ services: LiveService[] }>("/api/apps/services");
      setServices(res.services || []);
    } catch (err: any) {
      setError(err?.message || "Failed to load live services");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadServices();
  }, []);

  const ctl = async (svc: LiveService, action: "start" | "stop" | "restart") => {
    const id = svc.id || svc.name;
    setBusy(id);
    try {
      await apiFetch(`/api/apps/${encodeURIComponent(id)}/action`, {
        method: "POST",
        body: JSON.stringify({ action }),
      });
      p.toast(`${svc.name} ${action}ed`, `systemd unit ${svc.unit || id}`, "ok");
      await loadServices();
    } catch (err: any) {
      p.toast(`Failed to ${action} ${svc.name}`, err?.message || "systemctl failed", "bad");
    } finally {
      setBusy(null);
    }
  };

  const phpSvc = services.find((s) => s.id === "php-fpm" || s.name === "php-fpm");

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Server"
        title="Software & PHP"
        subtitle="Live systemd services, listening ports, and detected runtime versions read directly from /api/apps/services."
        actions={
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" icon={RefreshCw} loading={loading} onClick={loadServices}>
              Refresh
            </Button>
            <Button size="sm" icon={Boxes} onClick={() => p.navigate("apps")}>
              Open App Store
            </Button>
          </div>
        }
      />

      {error && (
        <Card className="p-4 border border-bad/40 text-sm text-bad">
          {error}
        </Card>
      )}

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2 anim-fade-up">
          <CardHeader
            title="Live System Services"
            subtitle={loading ? "Scanning host..." : `${services.filter((s) => s.status === "active").length} active · ${services.filter((s) => s.status !== "active").length} inactive`}
            icon={Boxes}
          />
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px]">
              <thead>
                <tr><Th>Service</Th><Th>Version</Th><Th>Ports</Th><Th>PID / Uptime</Th><Th>Status</Th><Th className="text-right">Actions</Th></tr>
              </thead>
              <tbody>
                {services.map((s) => {
                  const id = s.id || s.name;
                  const active = s.status === "active";
                  return (
                    <tr key={id} className="hover:bg-hover/60 transition">
                      <Td>
                        <div className="flex items-center gap-3">
                          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-accent/12 text-accent"><Server className="h-4 w-4" /></span>
                          <div>
                            <p className="text-sm font-medium text-fg">{s.name}</p>
                            <p className="text-[11px] text-fg-3 font-mono">{s.unit || "—"}</p>
                          </div>
                        </div>
                      </Td>
                      <Td className="font-mono text-xs">{s.version || "—"}</Td>
                      <Td className="font-mono text-xs">
                        {s.ports?.length ? s.ports.join(", ") : "—"}
                        {s.expectedPorts?.length && s.portOk === false && active ? (
                          <span className="ml-1.5 text-[10px] text-warn">(expected {s.expectedPorts.join("/")})</span>
                        ) : null}
                      </Td>
                      <Td className="font-mono text-xs">{s.pid || "—"} · {s.uptime || "—"}</Td>
                      <Td><Badge tone={active ? (s.portOk === false ? "warn" : "ok") : "neutral"} dot={active}>{s.status}</Badge></Td>
                      <Td>
                        <div className="flex items-center justify-end gap-1">
                          {busy === id ? (
                            <Badge tone="accent" dot pulse>working</Badge>
                          ) : (
                            <>
                              <IconBtn
                                icon={active ? Pause : Play}
                                label={active ? `Stop ${s.name}` : `Start ${s.name}`}
                                className="h-8 w-8"
                                onClick={() => ctl(s, active ? "stop" : "start")}
                              />
                              <IconBtn
                                icon={RotateCcw}
                                label={`Restart ${s.name}`}
                                className="h-8 w-8"
                                onClick={() => ctl(s, "restart")}
                              />
                            </>
                          )}
                        </div>
                      </Td>
                    </tr>
                  );
                })}
                {!loading && services.length === 0 && (
                  <tr>
                    <Td colSpan={6} className="text-center text-xs text-fg-3 py-8">No services returned by /api/apps/services.</Td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>

        <div className="space-y-4">
          <Card className="anim-fade-up" style={{ animationDelay: "80ms" }}>
            <CardHeader title="Detected PHP-FPM" subtitle="Live host runtime" icon={Server} />
            <div className="px-5 pb-5 space-y-3">
              <div className="rounded-xl border border-line bg-field px-4 py-1">
                <KV k="Unit" v={phpSvc?.unit || "Not detected"} mono />
                <KV k="Version" v={phpSvc?.version || "Not installed"} mono />
                <KV k="Status" v={phpSvc?.status || "inactive"} />
                <KV k="PID" v={phpSvc?.pid || "—"} mono />
              </div>
              <Button size="sm" variant="outline" className="w-full" icon={Download} onClick={() => p.navigate("apps")}>
                Install or manage runtimes in App Store
              </Button>
            </div>
          </Card>

          <Card className="anim-fade-up" style={{ animationDelay: "120ms" }}>
            <CardHeader title="Host Summary" subtitle="From live telemetry" icon={Activity} />
            <div className="px-5 pb-5">
              <div className="rounded-xl border border-line bg-field px-4 py-1">
                <KV k="Hostname" v={p.liveStats?.hostname || "—"} mono />
                <KV k="Platform" v={p.liveStats?.platform || "Linux"} mono />
                <KV k="CPU Cores" v={p.liveStats?.cpu?.cores ?? "—"} />
              </div>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}

/* ════════════════════════ Cron (Real /api/crons + Crontab Sync) ════════════════════════ */
const SCHEDULES = [
  { label: "Every 5 minutes", expr: "*/5 * * * *" },
  { label: "Every 15 minutes", expr: "*/15 * * * *" },
  { label: "Hourly", expr: "0 * * * *" },
  { label: "Daily at 03:00", expr: "0 3 * * *" },
  { label: "Weekly (Sun 00:00)", expr: "0 0 * * 0" },
  { label: "Custom…", expr: "" },
];

interface LiveCron {
  id: string;
  expr: string;
  schedule: string;
  command: string;
  status: "active" | "paused";
  notify: boolean;
  lastRun: string | null;
  lastExitCode: number | null;
  lastOutput: string;
}

export function CronPage() {
  const p = usePanel();
  const [crons, setCrons] = useState<LiveCron[]>([]);
  const [crontabAvail, setCrontabAvail] = useState(false);
  const [loading, setLoading] = useState(true);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [create, setCreate] = useState(false);
  const [sched, setSched] = useState(SCHEDULES[0].label);
  const [expr, setExpr] = useState(SCHEDULES[0].expr);
  const [cmd, setCmd] = useState("");
  const [notify, setNotify] = useState(false);
  const [del, setDel] = useState<LiveCron | null>(null);
  const [outputView, setOutputView] = useState<LiveCron | null>(null);

  const loadCrons = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ crons: LiveCron[]; crontabAvailable: boolean }>("/api/crons");
      setCrons(res.crons || []);
      setCrontabAvail(Boolean(res.crontabAvailable));
    } catch (err: any) {
      p.toast("Failed to load cron jobs", err?.message || "API error", "bad");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadCrons();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const exprOk = expr.trim().split(/\s+/).length === 5 && cmd.trim().length > 0;

  const createJob = async () => {
    try {
      const res = await apiFetch<{ crontabSynced: boolean }>("/api/crons", {
        method: "POST",
        body: JSON.stringify({
          expr: expr.trim(),
          schedule: sched === "Custom…" ? expr.trim() : sched,
          command: cmd.trim(),
          notify,
        }),
      });
      p.toast("Cron job saved", res.crontabSynced ? "Synced to host crontab" : "Saved in panel state (crontab binary unavailable)", "ok");
      setCreate(false);
      setCmd("");
      await loadCrons();
    } catch (err: any) {
      p.toast("Create failed", err?.message || "Invalid cron job", "bad");
    }
  };

  const toggleJob = async (c: LiveCron) => {
    try {
      const next = c.status === "active" ? "paused" : "active";
      await apiFetch(`/api/crons/${encodeURIComponent(c.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ status: next }),
      });
      await loadCrons();
    } catch (err: any) {
      p.toast("Update failed", err?.message || "API error", "bad");
    }
  };

  const runNow = async (c: LiveCron) => {
    setRunningId(c.id);
    try {
      const res = await apiFetch<{ cron: LiveCron; exitCode: number; output: string }>(`/api/crons/${encodeURIComponent(c.id)}/run`, {
        method: "POST",
      });
      p.toast(`Command exited with code ${res.exitCode}`, res.output.slice(0, 120), res.exitCode === 0 ? "ok" : "warn");
      setOutputView(res.cron);
      await loadCrons();
    } catch (err: any) {
      p.toast("Run failed", err?.message || "Execution error", "bad");
    } finally {
      setRunningId(null);
    }
  };

  const deleteJob = async (c: LiveCron) => {
    try {
      await apiFetch(`/api/crons/${encodeURIComponent(c.id)}`, { method: "DELETE" });
      p.toast("Cron job deleted", "Updated crontab", "info");
      await loadCrons();
    } catch (err: any) {
      p.toast("Delete failed", err?.message || "API error", "bad");
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Server"
        title="Cron Jobs"
        subtitle="Managed cron entries synced to the host crontab via /api/crons with on-demand execution and exit code capture."
        actions={
          <div className="flex items-center gap-2">
            <Button variant="outline" icon={RefreshCw} loading={loading} onClick={loadCrons}>Refresh</Button>
            <Button icon={Plus} onClick={() => setCreate(true)}>Add cron job</Button>
          </div>
        }
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Jobs" value={crons.length} sub={`${crons.filter((c) => c.status === "active").length} active`} icon={Clock} tone="accent" className="anim-fade-up" />
        <Stat label="Host Crontab" value={crontabAvail ? "Synced" : "Unavailable"} sub={crontabAvail ? "managed block active" : "crontab binary not found"} icon={Activity} tone={crontabAvail ? "ok" : "warn"} className="anim-fade-up" style={{ animationDelay: "60ms" }} />
        <Stat label="Last failures" value={crons.filter((c) => c.lastExitCode !== null && c.lastExitCode !== 0).length} sub="non-zero exit codes" icon={Clock} tone="neutral" className="anim-fade-up" style={{ animationDelay: "120ms" }} />
        <Stat label="Executed" value={crons.filter((c) => c.lastRun).length} sub="jobs with run history" icon={RotateCcw} tone="info" className="anim-fade-up" style={{ animationDelay: "180ms" }} />
      </div>
      <Card className="anim-fade-up">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px]">
            <thead><tr><Th>Schedule</Th><Th>Command</Th><Th>Last run</Th><Th>Exit code</Th><Th>Status</Th><Th className="text-right">Actions</Th></tr></thead>
            <tbody>
              {crons.map((c) => (
                <tr key={c.id} className="hover:bg-hover/60 transition">
                  <Td><p className="text-sm text-fg">{c.schedule}</p><p className="font-mono text-[11px] text-fg-3">{c.expr}</p></Td>
                  <Td className="max-w-[320px]"><span className="font-mono text-xs block truncate text-fg-2">{c.command}</span></Td>
                  <Td className="text-xs whitespace-nowrap">{c.lastRun ? relTime(c.lastRun) : "never"}</Td>
                  <Td>
                    {c.lastExitCode === null ? <span className="text-xs text-fg-3">—</span> : (
                      <button type="button" onClick={() => setOutputView(c)} className="hover:underline">
                        <Badge tone={c.lastExitCode === 0 ? "ok" : "bad"}>exit {c.lastExitCode}</Badge>
                      </button>
                    )}
                  </Td>
                  <Td><Badge tone={c.status === "active" ? "ok" : "neutral"} dot={c.status === "active"}>{c.status}</Badge></Td>
                  <Td>
                    <div className="flex items-center justify-end gap-1">
                      <Button size="sm" variant="ghost" icon={Play} loading={runningId === c.id} onClick={() => runNow(c)}>Run now</Button>
                      <IconBtn icon={c.status === "active" ? Pause : Play} label={c.status === "active" ? "Pause" : "Resume"} className="h-8 w-8" onClick={() => toggleJob(c)} />
                      <IconBtn icon={Trash2} label="Delete" className="h-8 w-8 hover:text-bad" onClick={() => setDel(c)} />
                    </div>
                  </Td>
                </tr>
              ))}
              {!loading && crons.length === 0 && (
                <tr>
                  <Td colSpan={6} className="text-center text-xs text-fg-3 py-8">No cron jobs configured yet.</Td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
      <Modal open={create} onClose={() => setCreate(false)} title="Add cron job" description="Added to Horeki managed crontab block." icon={Clock} footer={<><Button variant="ghost" onClick={() => setCreate(false)}>Cancel</Button><Button icon={Check} disabled={!exprOk} onClick={createJob}>Schedule job</Button></>}>
        <div className="space-y-4">
          <Field label="Schedule"><Select ariaLabel="Cron schedule preset" value={sched} onChange={(v) => { setSched(v); const s = SCHEDULES.find((x) => x.label === v); if (s && s.expr) setExpr(s.expr); }} options={SCHEDULES.map((s) => ({ value: s.label, label: s.label }))} /></Field>
          <Field label="Cron expression" hint="minute · hour · day · month · weekday (UTC)"><Input value={expr} onChange={(e) => { setExpr(e.target.value); setSched("Custom…"); }} className="font-mono" /></Field>
          <Field label="Command"><textarea value={cmd} onChange={(e) => setCmd(e.target.value)} rows={3} className="w-full rounded-xl border border-line bg-field px-3 py-2 text-xs font-mono text-fg outline-none focus:border-accent/60 resize-y" placeholder="/usr/bin/php /var/www/site/artisan schedule:run" /></Field>
          <Toggle size="sm" checked={notify} onChange={setNotify} label="Mark failure alerts" description="Logs non-zero exits in audit log" />
        </div>
      </Modal>
      <Modal open={!!outputView} onClose={() => setOutputView(null)} title="Last execution output" description={outputView?.command} icon={ScrollText} size="md" footer={<Button onClick={() => setOutputView(null)}>Close</Button>}>
        <pre className="rounded-xl border border-line bg-[#0b0f17] p-3 text-xs font-mono text-[#d7deeb] overflow-auto max-h-72 whitespace-pre-wrap">{outputView?.lastOutput || "(no output)"}</pre>
      </Modal>
      <ConfirmModal open={!!del} onClose={() => setDel(null)} onConfirm={() => { if (del) void deleteJob(del); setDel(null); }} title="Delete this cron job?" description={del?.command} />
    </div>
  );
}

/* ════════════════════════ Backups (Real /api/backups .tar.gz) ════════════════════════ */
interface LiveBackup {
  id: string;
  name: string;
  type: "files" | "config" | "full";
  sizeBytes: number;
  storage: string;
  status: string;
  exists: boolean;
  createdAt: string;
}

export function BackupsPage() {
  const p = usePanel();
  const [backups, setBackups] = useState<LiveBackup[]>([]);
  const [backupDir, setBackupDir] = useState("/opt/horeki/backups");
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [type, setType] = useState<"files" | "config" | "full">("files");
  const [del, setDel] = useState<LiveBackup | null>(null);

  const loadBackups = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ backups: LiveBackup[]; backupDir: string }>("/api/backups");
      setBackups(res.backups || []);
      if (res.backupDir) setBackupDir(res.backupDir);
    } catch (err: any) {
      p.toast("Failed to load backups", err?.message || "API error", "bad");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadBackups();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (p.params.create) setCreateOpen(true);
  }, [p.params]);

  const startBackup = async () => {
    setCreating(true);
    try {
      const res = await apiFetch<{ backup: LiveBackup }>("/api/backups", {
        method: "POST",
        body: JSON.stringify({ type }),
      });
      p.toast("Backup created", `${res.backup.name} (${fmtMB(res.backup.sizeBytes / 1048576)})`, "ok");
      setCreateOpen(false);
      await loadBackups();
    } catch (err: any) {
      p.toast("Backup failed", err?.message || "tar archive failed", "bad");
    } finally {
      setCreating(false);
    }
  };

  const downloadBackup = async (b: LiveBackup) => {
    const token = getToken();
    try {
      const res = await fetch(`/api/backups/${encodeURIComponent(b.id)}/download`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Download failed (${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = b.name;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      p.toast("Download failed", err?.message || "Could not download archive", "bad");
    }
  };

  const deleteBackup = async (b: LiveBackup) => {
    try {
      await apiFetch(`/api/backups/${encodeURIComponent(b.id)}`, { method: "DELETE" });
      p.toast("Backup deleted", b.name, "info");
      await loadBackups();
    } catch (err: any) {
      p.toast("Delete failed", err?.message || "API error", "bad");
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Security"
        title="Backups"
        subtitle={`Real .tar.gz archives created on the host under ${backupDir} with binary download support.`}
        actions={
          <div className="flex items-center gap-2">
            <Button variant="outline" icon={RefreshCw} loading={loading} onClick={loadBackups}>Refresh</Button>
            <Button icon={Plus} onClick={() => setCreateOpen(true)}>Create backup</Button>
          </div>
        }
      />
      <Card className="anim-fade-up">
        <CardHeader title="Snapshots" subtitle={`${backups.length} archive(s) · ${fmtMB(backups.reduce((a, b) => a + b.sizeBytes / 1048576, 0))} total`} icon={Archive} />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px]">
            <thead><tr><Th>Archive</Th><Th>Type</Th><Th>Size</Th><Th>Created</Th><Th>Location</Th><Th>Status</Th><Th className="text-right">Actions</Th></tr></thead>
            <tbody>
              {backups.map((b) => (
                <tr key={b.id} className="hover:bg-hover/60 transition">
                  <Td className="font-mono text-xs text-fg">{b.name}</Td>
                  <Td><Badge tone={b.type === "full" ? "accent" : b.type === "config" ? "info" : "neutral"}>{b.type}</Badge></Td>
                  <Td className="tabular text-xs">{fmtMB(b.sizeBytes / 1048576)}</Td>
                  <Td className="text-xs whitespace-nowrap">{relTime(b.createdAt)}</Td>
                  <Td className="text-xs">{b.storage}</Td>
                  <Td><Badge tone={b.exists ? "ok" : "warn"}>{b.exists ? b.status : "missing on disk"}</Badge></Td>
                  <Td>
                    <div className="flex items-center justify-end gap-1">
                      <IconBtn icon={Download} label={`Download ${b.name}`} disabled={!b.exists} onClick={() => downloadBackup(b)} />
                      <IconBtn icon={Trash2} label={`Delete ${b.name}`} className="hover:text-bad" onClick={() => setDel(b)} />
                    </div>
                  </Td>
                </tr>
              ))}
              {!loading && backups.length === 0 && (
                <tr>
                  <Td colSpan={7} className="text-center text-xs text-fg-3 py-8">No backup archives created yet.</Td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create .tar.gz backup"
        description={`Writes a compressed archive to ${backupDir}.`}
        icon={Archive}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button icon={Archive} loading={creating} onClick={startBackup}>Create archive</Button>
          </>
        }
      >
        <div className="grid gap-2">
          <RadioCard selected={type === "files"} onClick={() => setType("files")} title="Website files" description="/var/www document roots" />
          <RadioCard selected={type === "config"} onClick={() => setType("config")} title="Panel & Nginx config" description="/opt/horeki/data + /etc/nginx/sites-available" />
          <RadioCard selected={type === "full"} onClick={() => setType("full")} title="Full snapshot" description="/var/www + panel state + Nginx vhosts" />
        </div>
      </Modal>
      <ConfirmModal open={!!del} onClose={() => setDel(null)} onConfirm={() => { if (del) void deleteBackup(del); setDel(null); }} title={`Delete ${del?.name ?? "backup"}?`} description="Removes the .tar.gz archive from disk." />
    </div>
  );
}

/* ════════════════════════ Settings (Real Security, API Tokens & Audit Log) ════════════════════════ */
type SetTab = "profile" | "security" | "preferences" | "notifications" | "api" | "audit";
interface SessionInfo {
  id: string;
  ip: string;
  createdAt: number;
  expiresAt: number;
  current: boolean;
}
interface ApiTokenInfo {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  createdAt: string;
  lastUsedAt: string | null;
}
interface AuditEntry {
  id: string;
  time: string;
  actor: string;
  action: string;
  target: string;
  tone: "ok" | "info" | "warn" | "bad";
}

export function SettingsPage() {
  const p = usePanel();
  const [tab, setTab] = useState<SetTab>("profile");
  const [name, setName] = useState(p.user.name);
  const [email, setEmail] = useState(p.user.email);
  const [pw, setPw] = useState({ cur: "", next: "", again: "" });
  const [pwBusy, setPwBusy] = useState(false);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [revokingBusy, setRevokingBusy] = useState(false);

  const [tokens, setTokens] = useState<ApiTokenInfo[]>([]);
  const [tokenName, setTokenName] = useState("");
  const [newPlainToken, setNewPlainToken] = useState<string | null>(null);
  const [tokenBusy, setTokenBusy] = useState(false);

  const [audit, setAudit] = useState<AuditEntry[]>([]);

  const loadSessions = async () => {
    try {
      const res = await apiFetch<{ sessions: SessionInfo[] }>("/api/auth/sessions");
      setSessions(res.sessions || []);
    } catch { /* ignore */ }
  };

  const loadTokens = async () => {
    try {
      const res = await apiFetch<{ tokens: ApiTokenInfo[] }>("/api/tokens");
      setTokens(res.tokens || []);
    } catch { /* ignore */ }
  };

  const loadAudit = async () => {
    try {
      const res = await apiFetch<{ audit: AuditEntry[] }>("/api/audit");
      setAudit(res.audit || []);
    } catch { /* ignore */ }
  };

  useEffect(() => {
    if (tab === "security") loadSessions();
    if (tab === "api") loadTokens();
    if (tab === "audit") loadAudit();
  }, [tab]);

  const pwOk = pw.next.length >= 8 && pw.next === pw.again && pw.cur.length > 0;

  const handleChangePassword = async () => {
    if (!pwOk || pwBusy) return;
    setPwBusy(true);
    try {
      const res = await apiFetch<{ ok: boolean; revokedCount: number }>("/api/auth/change-password", {
        method: "POST",
        body: JSON.stringify({ currentPassword: pw.cur, newPassword: pw.next }),
      });
      setPw({ cur: "", next: "", again: "" });
      p.toast("Password updated", `scrypt hash updated · ${res.revokedCount || 0} other session(s) signed out`, "ok");
      loadSessions();
    } catch (err: any) {
      p.toast("Password change failed", err?.message || "Invalid current password", "bad");
    } finally {
      setPwBusy(false);
    }
  };

  const handleRevokeOthers = async () => {
    if (revokingBusy) return;
    setRevokingBusy(true);
    try {
      const res = await apiFetch<{ ok: boolean; revokedCount: number }>("/api/auth/revoke-others", { method: "POST" });
      p.toast("Other sessions revoked", `${res.revokedCount || 0} session(s) signed out`, "ok");
      loadSessions();
    } catch (err: any) {
      p.toast("Revoke failed", err?.message || "Could not revoke sessions", "bad");
    } finally {
      setRevokingBusy(false);
    }
  };

  const createApiToken = async () => {
    if (!tokenName.trim() || tokenBusy) return;
    setTokenBusy(true);
    try {
      const res = await apiFetch<{ plainToken: string }>("/api/tokens", {
        method: "POST",
        body: JSON.stringify({ name: tokenName.trim(), scopes: ["read", "write"] }),
      });
      setNewPlainToken(res.plainToken);
      setTokenName("");
      p.toast("API token generated", "Copy it now — it will not be shown again", "ok");
      await loadTokens();
    } catch (err: any) {
      p.toast("Token failed", err?.message || "API error", "bad");
    } finally {
      setTokenBusy(false);
    }
  };

  const revokeApiToken = async (id: string) => {
    try {
      await apiFetch(`/api/tokens/${encodeURIComponent(id)}`, { method: "DELETE" });
      p.toast("API token revoked", undefined, "warn");
      await loadTokens();
    } catch (err: any) {
      p.toast("Revoke failed", err?.message || "API error", "bad");
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Server" title="Settings" subtitle="Your account, real session & API token controls, audit trail, and panel preferences." />
      <div className="grid gap-4 lg:grid-cols-[220px_1fr] items-start">
        <Card className="p-2 anim-fade-up">
          {([
            { id: "profile", label: "Profile", icon: Smartphone },
            { id: "security", label: "Security", icon: ShieldCheck },
            { id: "preferences", label: "Preferences", icon: Palette },
            { id: "notifications", label: "Notifications", icon: Bell },
            { id: "api", label: "API tokens", icon: KeyRound },
            { id: "audit", label: "Audit log", icon: ScrollText },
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
              <div className="flex items-center gap-4">
                <span className="grid h-14 w-14 place-items-center rounded-2xl bg-gradient-to-br from-[#9a6bff] to-[#5b3df5] text-white text-lg font-semibold uppercase">{p.user.username.slice(0, 2)}</span>
                <div>
                  <p className="text-sm font-medium text-fg">{p.user.username}</p>
                  <p className="text-xs text-fg-3">{p.user.role} · {p.user.plan}</p>
                </div>
              </div>
              <Field label="Display name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
              <Field label="Username" hint="Admin username configured on the node."><Input value={p.user.username} disabled className="font-mono" /></Field>
              <Field label="Notification email"><Input value={email} onChange={(e) => setEmail(e.target.value)} type="email" /></Field>
              <Button icon={Save} onClick={() => { p.setUser({ ...p.user, name, email }); p.toast("Profile updated", "Updated in current browser session", "ok"); }}>Save profile</Button>
            </div>
          )}

          {tab === "security" && (
            <div className="space-y-6 anim-fade-in max-w-2xl">
              <h2 className="text-base font-semibold text-fg">Security</h2>
              <section>
                <p className="text-sm font-medium text-fg mb-2">Change password</p>
                <p className="text-xs text-fg-3 mb-3">Verified against your current password, saved with salted scrypt, and revokes all other active sessions.</p>
                <div className="grid gap-3 sm:grid-cols-3">
                  <PasswordInput value={pw.cur} onChange={(v) => setPw({ ...pw, cur: v })} placeholder="Current" autoComplete="current-password" />
                  <PasswordInput value={pw.next} onChange={(v) => setPw({ ...pw, next: v })} placeholder="New (min 8 chars)" autoComplete="new-password" />
                  <PasswordInput value={pw.again} onChange={(v) => setPw({ ...pw, again: v })} placeholder="Repeat new" autoComplete="new-password" />
                </div>
                <div className="flex items-center gap-3 mt-3">
                  <div className="flex-1"><StrengthMeter value={Math.min(4, Math.floor(pw.next.length / 4))} /></div>
                  <Button size="sm" loading={pwBusy} disabled={!pwOk} onClick={handleChangePassword}>
                    Update password
                  </Button>
                </div>
              </section>

              <div className="rounded-xl border border-line bg-field divide-y divide-line">
                <div className="px-4 py-3 flex items-center justify-between gap-4">
                  <div>
                    <div className="flex items-center gap-2">
                      <p className="text-sm text-fg">Two-factor authentication</p>
                      <Badge tone="neutral">Coming Soon</Badge>
                    </div>
                    <p className="text-xs text-fg-3 mt-0.5">Server-side TOTP verification is not yet implemented.</p>
                  </div>
                  <Toggle checked={false} disabled onChange={() => {}} />
                </div>

                <div className="px-4 py-3 flex items-center justify-between gap-4">
                  <div>
                    <p className="text-sm text-fg">Active sessions ({sessions.length || 1})</p>
                    <p className="text-xs text-fg-3">
                      {sessions.length > 0
                        ? `Current session IP: ${sessions.find((s) => s.current)?.ip || "this browser"} · ${Math.max(0, sessions.length - 1)} other active`
                        : "Manage active panel tokens (24h TTL)"}
                    </p>
                  </div>
                  <Button size="sm" variant="outline" icon={Lock} loading={revokingBusy} onClick={handleRevokeOthers}>
                    Revoke others
                  </Button>
                </div>
              </div>
            </div>
          )}

          {tab === "preferences" && (
            <div className="space-y-5 anim-fade-in max-w-2xl">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-semibold text-fg">Preferences</h2>
                <Button size="sm" variant="outline" icon={Palette} onClick={() => p.navigate("studio")}>Open Customization Studio</Button>
              </div>
              <div>
                <p className="text-sm font-medium text-fg mb-2">Theme</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  <RadioCard selected={p.theme === "dark"} onClick={() => p.setTheme("dark")} title="Dark glass" description="Default · easy on the eyes at 3 a.m." icon={Lock} />
                  <RadioCard selected={p.theme === "light"} onClick={() => p.setTheme("light")} title="Light glass" description="Bright, for sunlit desks" icon={Palette} />
                </div>
              </div>
              <div className="rounded-xl border border-line bg-field divide-y divide-line">
                <Toggle checked={p.prefs.refresh} onChange={(v) => p.setPrefs({ refresh: v })} label="Live metrics" description="Refresh charts and logs automatically" className="px-4" />
                <div className="px-4 py-3 flex items-center justify-between gap-4">
                  <div><p className="text-sm text-fg">Refresh interval</p><p className="text-xs text-fg-3">How often live data updates</p></div>
                  <Select ariaLabel="Metrics refresh interval" h="sm" value={String(p.prefs.interval)} onChange={(v) => p.setPrefs({ interval: Number(v) })} options={[{ value: "1000", label: "1 s" }, { value: "2000", label: "2 s" }, { value: "5000", label: "5 s" }]} className="w-28" />
                </div>
                <Toggle checked={p.sidebarCollapsed} onChange={(v) => p.setSidebarCollapsed(v)} label="Collapse sidebar by default" description="Icons only — more room for tables" className="px-4" />
              </div>
            </div>
          )}

          {tab === "notifications" && (
            <div className="anim-fade-in max-w-2xl">
              <div className="flex items-center gap-2 mb-3">
                <h2 className="text-base font-semibold text-fg">Notifications</h2>
                <Badge tone="neutral">Local Preferences</Badge>
              </div>
              <div className="rounded-xl border border-line bg-field divide-y divide-line">
                <Toggle checked={p.prefs.sslAlerts} onChange={(v) => p.setPrefs({ sslAlerts: v })} label="Certificate expiring or expired" description="15 days before, and on expiry" className="px-4" />
                <Toggle checked={p.prefs.loginAlerts} onChange={(v) => p.setPrefs({ loginAlerts: v })} label="New sign-ins & rate limit alerts" description="Security notifications in panel UI" className="px-4" />
                <Toggle checked={p.prefs.backupAlerts} onChange={(v) => p.setPrefs({ backupAlerts: v })} label="Backup failures" description="Alert when a snapshot fails" className="px-4" />
              </div>
              <Button className="mt-4" icon={Save} onClick={() => p.toast("Notification preferences updated", undefined, "ok")}>Save</Button>
            </div>
          )}

          {tab === "api" && (
            <div className="anim-fade-in max-w-2xl space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-semibold text-fg">API tokens</h2>
                <Badge tone="ok">Active Auth</Badge>
              </div>
              <p className="text-xs text-fg-3">
                Hashed bearer tokens (<span className="font-mono text-fg-2">hrk_...</span>) persisted on the server. Pass via <span className="font-mono text-fg-2">Authorization: Bearer &lt;token&gt;</span>.
              </p>
              <div className="flex gap-2">
                <Input value={tokenName} onChange={(e) => setTokenName(e.target.value)} placeholder="CI Deploy / CLI token name" className="flex-1" />
                <Button icon={Plus} loading={tokenBusy} disabled={!tokenName.trim()} onClick={createApiToken}>Generate</Button>
              </div>
              {newPlainToken && (
                <div className="rounded-xl border border-ok/40 bg-ok/8 p-3 space-y-2">
                  <p className="text-xs font-medium text-ok">Copy your new token now (shown once):</p>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 font-mono text-xs text-fg break-all">{newPlainToken}</code>
                    <CopyButton text={newPlainToken} size="sm" />
                  </div>
                </div>
              )}
              <ul className="space-y-2">
                {tokens.map((t) => (
                  <li key={t.id} className="flex items-center gap-3 rounded-xl border border-line bg-field p-3">
                    <KeyRound className="h-4 w-4 text-accent" />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm text-fg truncate">{t.name}</p>
                      <p className="text-[11px] font-mono text-fg-3">{t.prefix} · {t.lastUsedAt ? `used ${relTime(t.lastUsedAt)}` : "never used"}</p>
                    </div>
                    <Button size="sm" variant="ghost" className="text-bad" onClick={() => revokeApiToken(t.id)}>Revoke</Button>
                  </li>
                ))}
                {tokens.length === 0 && <li className="text-xs text-fg-3 py-4">No API tokens generated yet.</li>}
              </ul>
            </div>
          )}

          {tab === "audit" && (
            <div className="anim-fade-in max-w-3xl space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-semibold text-fg">Audit log</h2>
                <Button size="sm" variant="outline" icon={RefreshCw} onClick={loadAudit}>Refresh</Button>
              </div>
              <div className="rounded-xl border border-line overflow-hidden">
                <table className="w-full text-xs">
                  <thead><tr><Th>Time</Th><Th>Actor</Th><Th>Action</Th><Th>Target</Th></tr></thead>
                  <tbody>
                    {audit.map((a) => (
                      <tr key={a.id}>
                        <Td className="whitespace-nowrap text-fg-3">{relTime(a.time)}</Td>
                        <Td className="font-mono">{a.actor}</Td>
                        <Td><Badge tone={a.tone}>{a.action}</Badge></Td>
                        <Td className="font-mono text-fg-2 truncate max-w-[240px]">{a.target || "—"}</Td>
                      </tr>
                    ))}
                    {audit.length === 0 && (
                      <tr><Td colSpan={4} className="text-center text-fg-3 py-6">No audit entries recorded yet.</Td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

export { Globe, HardDrive, MemoryStick, Database };
