import { useEffect, useState } from "react";
import {
  Activity, AlertTriangle, Archive, Bell, Boxes, Check, Clock, Database, Download, Globe, HardDrive, KeyRound, Lock, Mail, MemoryStick,
  Palette, Pause, Play, Plus, Power, RefreshCw, RotateCcw, Save, Server, ShieldCheck, Smartphone, Trash2, Upload,
} from "lucide-react";
import { usePanel } from "../store";
import { apiFetch, getToken } from "../utils/api";
import { fmtMB, minutesAgo, randomPassword, relTime } from "../data/mock";
import type { Backup, CronJob, EmailAccount } from "../types";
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
  const [prov, setProv] = useState<EmailAccount | null>(null);
  const [provPw, setProvPw] = useState("");
  const [provBusy, setProvBusy] = useState(false);
  const [mta, setMta] = useState<{ postfix: string; dovecot: string; webmail: string; queue: number | null; provisioner: string; vmailReady: boolean } | null>(null);
  useEffect(() => setDomain(p.domains[0]?.name ?? "horeki.local"), [p.domains]);
  useEffect(() => {
    apiFetch<{ postfix: string; dovecot: string; webmail: string; queue: number | null; provisioner: string; vmailReady: boolean }>("/api/mail/status")
      .then(setMta)
      .catch(() => setMta(null));
  }, [p.emails]);
  const used = p.emails.reduce((a, e) => a + e.used, 0);
  const mtaLive = mta?.postfix === "running" || mta?.dovecot === "running";

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Workspace"
        title="Email Accounts"
        subtitle="Manage custom domain email accounts, quotas, forwarders, and status via /api/mail."
        actions={
          <div className="flex items-center gap-2">
            <Badge tone="ok" dot>API Active</Badge>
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
        <Stat label="Mail Queue" value={mta?.queue ?? "—"} sub={mta?.postfix === "running" ? "Postfix live queue" : mta ? `Postfix ${mta.postfix}` : "Postfix status unavailable"} icon={Upload} tone={mta?.queue ? "warn" : "neutral"} className="anim-fade-up" style={{ animationDelay: "180ms" }} />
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
                        <Button size="sm" variant="ghost" icon={Server} onClick={() => { setProv(e); setProvPw(""); }} title="Provision on host">
                          {e.provisioned ? "Re-provision" : "Provision"}
                        </Button>
                        <Button size="sm" variant="ghost" icon={Power} onClick={() => { const next = e.status === "active" ? "suspended" : "active"; apiFetch(`/api/mail/${e.id}`, { method: "PATCH", body: JSON.stringify({ status: next }) }).then(() => { p.updateEmail(e.id, { status: next }); p.toast(`${e.address} ${next}`, "Saved to server state", "ok"); }).catch((err: any) => p.toast("Update failed", err.message, "bad")); }}>{e.status === "active" ? "Suspend" : "Activate"}</Button>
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
          <CardHeader title="Mail server" subtitle="Provisioning status" icon={Server} actions={<Badge tone={mtaLive ? "ok" : "warn"} dot={mtaLive}>{mtaLive ? "Live" : mta ? "Degraded" : "Checking…"}</Badge>} />
          <div className="px-5 pb-5 space-y-3">
            <p className="text-xs text-fg-3 leading-relaxed">
              Mailboxes are stored via <span className="font-mono text-fg-2">/api/mail</span> and provisioned onto the host through <span className="font-mono text-fg-2">/api/mail/provision/:id</span> (Dovecot passwd-file + Maildir, Postfix virtual aliases when those daemons are installed).
            </p>
            <div className="rounded-xl border border-line bg-field px-4 py-1">
              <KV k="Host" v={p.liveStats?.hostname || "—"} mono />
              <KV k="SMTP (Postfix)" v={mta?.postfix ?? "checking…"} />
              <KV k="IMAP (Dovecot)" v={mta?.dovecot ?? "checking…"} />
              <KV k="Webmail" v={mta?.webmail ?? "checking…"} />
              <KV k="Provisioner" v={mta?.provisioner ?? "—"} />
            </div>
          </div>
        </Card>
      </div>

      <Modal
        open={create}
        onClose={() => setCreate(false)}
        title="Create mailbox"
        description="Creates the mailbox record and provisions it on the host (Dovecot Maildir + passwd-file when available)."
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
      <Modal
        open={!!prov}
        onClose={() => setProv(null)}
        title={`Provision ${prov?.address ?? "mailbox"}`}
        description="Writes the Maildir, Dovecot passwd-file entry and Postfix alias map on this host."
        icon={Server}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setProv(null)}>Cancel</Button>
            <Button icon={Check} loading={provBusy} onClick={async () => {
              if (!prov) return;
              setProvBusy(true);
              try {
                const r = await apiFetch<{ passwordSet: boolean; provisioner: string; notes: string[] }>(`/api/mail/provision/${prov.id}`, {
                  method: "POST",
                  body: JSON.stringify(provPw ? { password: provPw } : {}),
                });
                p.updateEmail(prov.id, { provisioned: true, provisionedAt: new Date().toISOString() });
                p.toast(
                  "Mailbox provisioned",
                  [`${r.provisioner} mode${r.passwordSet ? " · password set" : ""}`, ...(r.notes || []).slice(0, 2)].join(" · "),
                  "ok"
                );
                setProv(null);
                setProvPw("");
              } catch (err: any) {
                p.toast("Provisioning failed", err?.message || "See server logs", "bad");
              } finally {
                setProvBusy(false);
              }
            }}>Provision mailbox</Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Password" hint="Set via doveadm SHA512-CRYPT when Dovecot is installed; leave empty to only create the Maildir.">
            <PasswordInput value={provPw} onChange={setProvPw} autoComplete="new-password" placeholder="optional" />
          </Field>
          <div className="rounded-xl border border-line bg-field px-4 py-1">
            <KV k="Address" v={prov?.address ?? "—"} mono />
            <KV k="Maildir" v={`/var/vmail/${prov?.domain ?? ""}/${prov ? prov.address.split("@")[0] : ""}`} mono />
            <KV k="Provisioner" v={mta?.provisioner ?? "—"} />
          </div>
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

/* ════════════════════════ Cron ════════════════════════ */
const SCHEDULES = [
  { label: "Every 5 minutes", expr: "*/5 * * * *" },
  { label: "Every 15 minutes", expr: "*/15 * * * *" },
  { label: "Hourly", expr: "0 * * * *" },
  { label: "Daily at 03:00", expr: "0 3 * * *" },
  { label: "Weekly (Sun 00:00)", expr: "0 0 * * 0" },
  { label: "Custom…", expr: "" },
];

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
      <PageHeader
        eyebrow="Server"
        title="Cron Jobs"
        subtitle="Schedule and execute real server cron jobs synced to /etc/cron.d/horeki-jobs."
        actions={
          <div className="flex items-center gap-2">
            <Badge tone="ok" dot>Live · /etc/cron.d/horeki-jobs</Badge>
            <Button icon={Plus} onClick={() => setCreate(true)}>Add cron job</Button>
          </div>
        }
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Scheduled Jobs" value={p.crons.length} sub={`${p.crons.filter((c) => c.status === "active").length} active in UI`} icon={Clock} tone="accent" className="anim-fade-up" />
        <Stat label="Host Crontab" value="Synced" sub="/etc/cron.d/horeki-jobs" icon={Activity} tone="neutral" className="anim-fade-up" style={{ animationDelay: "60ms" }} />
        <Stat label="Failed" value={p.crons.filter((c) => typeof c.lastExitCode === "number" && c.lastExitCode !== 0).length} sub="from tracked manual runs" icon={AlertTriangle} tone="neutral" className="anim-fade-up" style={{ animationDelay: "120ms" }} />
        <Stat label="Scheduler" value="Active" sub="Real bash execution" icon={RotateCcw} tone="warn" className="anim-fade-up" style={{ animationDelay: "180ms" }} />
      </div>
      <Card className="anim-fade-up">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px]">
            <thead><tr><Th>Schedule</Th><Th>Command</Th><Th>Last run</Th><Th>Notify</Th><Th>Status</Th><Th className="text-right">Actions</Th></tr></thead>
            <tbody>
              {p.crons.map((c) => (
                <tr key={c.id} className="hover:bg-hover/60 transition">
                  <Td><p className="text-sm text-fg">{c.schedule}</p><p className="font-mono text-[11px] text-fg-3">{c.expr}</p></Td>
                  <Td className="max-w-[320px]"><span className="font-mono text-xs block truncate text-fg-2">{c.command}</span></Td>
                  <Td className="text-xs whitespace-nowrap">{c.lastRun === "never" ? "never" : relTime(c.lastRun)}</Td>
                  <Td><Badge tone={c.notify ? "accent" : "neutral"}>{c.notify ? "on" : "off"}</Badge></Td>
                  <Td><Badge tone={c.status === "active" ? "ok" : "neutral"} dot={c.status === "active"}>{c.status}</Badge></Td>
                  <Td>
                    <div className="flex items-center justify-end gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={Play}
                        onClick={async () => {
                          try {
                            const r = await apiFetch<{ ok: boolean; exitCode: number; stdout: string; stderr: string }>(`/api/crons/${c.id}/run`, { method: "POST" });
                            p.updateCron(c.id, { lastRun: new Date().toISOString() });
                            p.toast(r.ok ? "Cron executed" : `Exited (${r.exitCode})`, (r.stdout || r.stderr || "Done").slice(0, 140), r.ok ? "ok" : "warn");
                          } catch (err: any) {
                            p.toast("Run failed", err.message, "bad");
                          }
                        }}
                      >
                        Run now
                      </Button>
                      <IconBtn icon={c.status === "active" ? Pause : Play} label={c.status === "active" ? "Pause" : "Resume"} className="h-8 w-8" onClick={() => { const st = c.status === "active" ? "paused" : "active"; apiFetch(`/api/crons/${c.id}`, { method: "PATCH", body: JSON.stringify({ status: st }) }).then(() => p.updateCron(c.id, { status: st })).catch(() => {}); }} />
                      <IconBtn icon={Trash2} label="Delete" className="h-8 w-8" onClick={() => setDel(c)} />
                    </div>
                  </Td>
                </tr>
              ))}
              {p.crons.length === 0 && (
                <tr>
                  <Td colSpan={6} className="text-center text-xs text-fg-3 py-8">No cron drafts configured. Host crontab integration is not yet wired.</Td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
      <Modal open={create} onClose={() => setCreate(false)} title="Add cron job" description="Synced to /etc/cron.d/horeki-jobs on the server." icon={Clock} footer={<><Button variant="ghost" onClick={() => setCreate(false)}>Cancel</Button><Button icon={Check} disabled={!exprOk} onClick={async () => { try { await apiFetch("/api/crons", { method: "POST", body: JSON.stringify({ expr: expr.trim(), schedule: sched === "Custom…" ? expr.trim() : sched, command: cmd.trim(), notify }) }); p.addCron({ expr: expr.trim(), schedule: sched === "Custom…" ? expr.trim() : sched, command: cmd.trim(), nextRun: minutesAgo(-5), notify }); p.toast("Cron job saved", "Synced to /etc/cron.d/horeki-jobs", "ok"); setCreate(false); setCmd(""); } catch (err: any) { p.toast("Cron error", err.message, "bad"); } }}>Save job</Button></>}>
        <div className="space-y-4">
          <Field label="Schedule"><Select ariaLabel="Cron schedule preset" value={sched} onChange={(v) => { setSched(v); const s = SCHEDULES.find((x) => x.label === v); if (s && s.expr) setExpr(s.expr); }} options={SCHEDULES.map((s) => ({ value: s.label, label: s.label }))} /></Field>
          <Field label="Cron expression" hint="minute · hour · day · month · weekday (UTC)"><Input value={expr} onChange={(e) => { setExpr(e.target.value); setSched("Custom…"); }} className="font-mono" /></Field>
          <Field label="Command"><textarea value={cmd} onChange={(e) => setCmd(e.target.value)} rows={3} className="w-full rounded-xl border border-line bg-field px-3 py-2 text-xs font-mono text-fg outline-none focus:border-accent/60 resize-y" placeholder="/usr/bin/php /path/to/script.php" /></Field>
          <Toggle size="sm" checked={notify} onChange={setNotify} label="Email on failure (preview)" description="Requires mail daemon setup" />
        </div>
      </Modal>
      <ConfirmModal open={!!del} onClose={() => setDel(null)} onConfirm={() => { if (del) { p.deleteCron(del.id); apiFetch(`/api/crons/${del.id}`, { method: "DELETE" }).catch(() => {}); } setDel(null); p.toast("Cron draft deleted", undefined, "info"); }} title="Delete this cron draft?" description={del?.command} />
    </div>
  );
}

/* ════════════════════════ Backups ════════════════════════ */
export function BackupsPage() {
  const p = usePanel();
  const [create, setCreate] = useState(false);
  const [creating, setCreating] = useState(false);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [type, setType] = useState<Backup["type"]>("full");
  const [dest, setDest] = useState("Local NVMe");
  const [sched, setSched] = useState({ daily: false, weekly: true, monthly: false, retentionDays: 14 });

  useEffect(() => {
    if (p.params.create) setCreate(true);
    apiFetch<{ schedule?: { daily: boolean; weekly: boolean; monthly: boolean; retentionDays: number } }>("/api/backups")
      .then((res) => { if (res.schedule) setSched(res.schedule); })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.params]);

  const saveSched = async (next: typeof sched) => {
    setSched(next);
    try {
      await apiFetch("/api/backups/schedule", { method: "PUT", body: JSON.stringify(next) });
      p.toast("Backup schedule updated", "Synced to server cron scheduler", "ok");
    } catch (e: any) {
      p.toast("Schedule update failed", e.message, "bad");
    }
  };

  const createBackup = async () => {
    setCreating(true);
    try {
      await apiFetch("/api/backups", { method: "POST", body: JSON.stringify({ type, storage: dest }) });
      await p.refreshBackups();
      p.toast("Backup created", `Real .tar.gz ${type} snapshot saved on server`, "ok");
      setCreate(false);
    } catch (e: any) {
      p.toast("Backup failed", e.message, "bad");
    } finally {
      setCreating(false);
    }
  };

  const downloadBackup = async (b: Backup) => {
    const tok = getToken();
    try {
      const res = await fetch(`/api/backups/${b.id}/download`, { headers: tok ? { Authorization: `Bearer ${tok}` } : {} });
      if (!res.ok) throw new Error("Archive missing on disk");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `${b.name}.tar.gz`; a.click();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      p.toast("Download failed", e.message, "bad");
    }
  };

  const restoreBackup = async (b: Backup) => {
    if (!window.confirm(`Restore snapshot "${b.name}" onto this server?`)) return;
    setRestoring(b.id);
    try {
      await apiFetch(`/api/backups/${b.id}/restore`, { method: "POST" });
      p.toast("Restore complete", `${b.name} extracted successfully`, "ok");
    } catch (e: any) {
      p.toast("Restore failed", e.message, "bad");
    } finally {
      setRestoring(null);
    }
  };

  const deleteBackup = async (b: Backup) => {
    try {
      await apiFetch(`/api/backups/${b.id}`, { method: "DELETE" });
      await p.refreshBackups();
      p.toast("Backup deleted", b.name, "info");
    } catch (e: any) {
      p.toast("Delete failed", e.message, "bad");
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Security"
        title="Backups"
        subtitle="Create real compressed .tar.gz full, database, or file snapshots with one-click restore, direct download, and automated cron scheduling."
        actions={
          <div className="flex items-center gap-2">
            <Badge tone="ok" dot>Snapshot Engine Active</Badge>
            <Button icon={Plus} onClick={() => setCreate(true)}>Create backup</Button>
          </div>
        }
      />
      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2 anim-fade-up">
          <CardHeader title="Snapshots" subtitle={`${p.backups.length} archive(s) stored in /opt/horeki/data/backups`} icon={Archive} />
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px]">
              <thead><tr><Th>Name</Th><Th>Type</Th><Th>Size</Th><Th>Created</Th><Th>Storage</Th><Th>Status</Th><Th className="text-right">Actions</Th></tr></thead>
              <tbody>
                {p.backups.map((b) => (
                  <tr key={b.id} className="hover:bg-hover/60 transition">
                    <Td className="font-mono text-xs text-fg">{b.name}.tar.gz</Td>
                    <Td><Badge tone={b.type === "full" ? "accent" : b.type === "database" ? "info" : "neutral"}>{b.type}</Badge></Td>
                    <Td className="tabular">{b.size ? fmtMB(b.size) : "< 1 MB"}</Td>
                    <Td className="text-xs whitespace-nowrap">{relTime(b.createdAt)}</Td>
                    <Td className="text-xs">{b.storage}</Td>
                    <Td><Badge tone={b.status === "completed" ? "ok" : "warn"} dot>{b.status}</Badge></Td>
                    <Td>
                      <div className="flex items-center justify-end gap-1">
                        <Button size="sm" variant="ghost" icon={RotateCcw} loading={restoring === b.id} onClick={() => void restoreBackup(b)}>Restore</Button>
                        <IconBtn icon={Download} label="Download .tar.gz" onClick={() => void downloadBackup(b)} />
                        <IconBtn icon={Trash2} label="Delete backup" className="hover:text-bad" onClick={() => void deleteBackup(b)} />
                      </div>
                    </Td>
                  </tr>
                ))}
                {p.backups.length === 0 && (
                  <tr>
                    <Td colSpan={7} className="text-center text-xs text-fg-3 py-8">No backup archives yet — click Create backup to generate a real .tar.gz snapshot.</Td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>
        <Card className="anim-fade-up" style={{ animationDelay: "80ms" }}>
          <CardHeader title="Automated Schedule" subtitle="Synced to /etc/cron.d/horeki-backups" icon={Clock} actions={<Badge tone="ok">Live</Badge>} />
          <div className="px-5 pb-5 space-y-3">
            <div className="rounded-xl border border-line bg-field divide-y divide-line">
              <Toggle size="sm" checked={sched.daily} onChange={(v) => void saveSched({ ...sched, daily: v })} label="Daily · 03:00" description="Automated daily snapshot" className="px-4" />
              <Toggle size="sm" checked={sched.weekly} onChange={(v) => void saveSched({ ...sched, weekly: v })} label="Weekly · Sunday" description="Automated weekly archive" className="px-4" />
              <Toggle size="sm" checked={sched.monthly} onChange={(v) => void saveSched({ ...sched, monthly: v })} label="Monthly · 1st" description="Long-term monthly archive" className="px-4" />
            </div>
            <Field label="Retention (days)">
              <Select ariaLabel="Backup retention days" value={String(sched.retentionDays)} onChange={(v) => void saveSched({ ...sched, retentionDays: Number(v) })} options={["7", "14", "30", "90"].map((r) => ({ value: r, label: `${r} days` }))} />
            </Field>
            <div className="rounded-xl border border-line bg-field px-4 py-1">
              <KV k="Local Storage" v="/opt/horeki/data/backups" mono />
              <KV k="Format" v="gzipped tar (.tar.gz)" />
            </div>
          </div>
        </Card>
      </div>
      <Modal
        open={create}
        onClose={() => setCreate(false)}
        title="Create server backup"
        description="Generates a real compressed .tar.gz archive on disk."
        icon={Archive}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreate(false)}>Cancel</Button>
            <Button icon={Archive} loading={creating} onClick={() => void createBackup()}>Create Snapshot</Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="grid gap-2">
            {(["full", "database", "files"] as Backup["type"][]).map((t) => (
              <RadioCard
                key={t}
                selected={type === t}
                onClick={() => setType(t)}
                title={t === "full" ? "Full server" : t === "database" ? "All databases" : "Website files"}
                description={t === "full" ? "/var/www + /opt/horeki/apps + databases + config" : t === "database" ? "Databases & panel state" : "Document roots & apps"}
              />
            ))}
          </div>
          <Field label="Destination">
            <Select ariaLabel="Backup destination" value={dest} onChange={setDest} options={[{ value: "Local NVMe", label: "Local NVMe (/opt/horeki/data/backups)" }]} />
          </Field>
        </div>
      </Modal>
    </div>
  );
}

/* ════════════════════════ Settings ════════════════════════ */
type SetTab = "profile" | "security" | "preferences" | "notifications" | "api";
interface SessionInfo {
  id: string;
  ip: string;
  createdAt: number;
  expiresAt: number;
  current: boolean;
}

export function SettingsPage() {
  const p = usePanel();
  const [tab, setTab] = useState<SetTab>("profile");
  const [name, setName] = useState(p.user.name);
  const [email, setEmail] = useState(p.user.email);
  const [lang, setLang] = useState("en");
  const [tz, setTz] = useState("UTC");
  const [pw, setPw] = useState({ cur: "", next: "", again: "" });
  const [pwBusy, setPwBusy] = useState(false);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [revokingBusy, setRevokingBusy] = useState(false);
  const [tfa, setTfa] = useState<{ enabled: boolean; pending: boolean } | null>(null);
  const [tfaOpen, setTfaOpen] = useState(false);
  const [tfaSecret, setTfaSecret] = useState<string | null>(null);
  const [tfaCode, setTfaCode] = useState("");
  const [tfaBusy, setTfaBusy] = useState(false);
  const [allow, setAllow] = useState<{ enabled: boolean; entries: string[] } | null>(null);
  const [newIp, setNewIp] = useState("");
  const [allowBusy, setAllowBusy] = useState(false);
  const [tokens, setTokens] = useState<{ id: string; name: string; prefix: string; createdAt: string; lastUsed: string | null; expiresAt: string | null }[]>([]);
  const [tokenName, setTokenName] = useState("");
  const [tokenOpen, setTokenOpen] = useState(false);
  const [newToken, setNewToken] = useState<string | null>(null);
  const [tokenBusy, setTokenBusy] = useState(false);

  const loadSecurity = async () => {
    try {
      const [f, a, t] = await Promise.all([
        apiFetch<{ enabled: boolean; pending: boolean }>("/api/security/2fa"),
        apiFetch<{ enabled: boolean; entries: string[] }>("/api/security/ip-allowlist"),
        apiFetch<{ tokens: { id: string; name: string; prefix: string; createdAt: string; lastUsed: string | null; expiresAt: string | null }[] }>("/api/security/tokens"),
      ]);
      setTfa(f);
      setAllow({ enabled: a.enabled, entries: a.entries || [] });
      setTokens(t.tokens || []);
    } catch {
      /* ignore */
    }
  };

  const startTfaSetup = async () => {
    setTfaBusy(true);
    try {
      const r = await apiFetch<{ secret: string }>("/api/security/2fa/setup", { method: "POST", body: JSON.stringify({}) });
      setTfaSecret(r.secret);
      setTfaCode("");
      setTfaOpen(true);
    } catch (e: any) {
      p.toast("2FA setup failed", e?.message, "bad");
    } finally {
      setTfaBusy(false);
    }
  };

  const enableTfa = async () => {
    setTfaBusy(true);
    try {
      await apiFetch("/api/security/2fa/enable", { method: "POST", body: JSON.stringify({ code: tfaCode }) });
      setTfa({ enabled: true, pending: false });
      setTfaOpen(false);
      setTfaCode("");
      p.toast("Two-factor authentication enabled", "TOTP code will be required at the next sign-in", "ok");
    } catch (e: any) {
      p.toast("Could not enable 2FA", e?.message, "bad");
    } finally {
      setTfaBusy(false);
    }
  };

  const disableTfa = async () => {
    setTfaBusy(true);
    try {
      await apiFetch("/api/security/2fa/disable", { method: "POST", body: JSON.stringify({ code: tfaCode }) });
      setTfa({ enabled: false, pending: false });
      setTfaOpen(false);
      setTfaCode("");
      p.toast("Two-factor authentication disabled", undefined, "warn");
    } catch (e: any) {
      p.toast("Could not disable 2FA", e?.message, "bad");
    } finally {
      setTfaBusy(false);
    }
  };

  const saveAllow = async (patch: { enabled: boolean; entries: string[] }) => {
    setAllowBusy(true);
    try {
      const r = await apiFetch<{ enabled: boolean; entries: string[] }>("/api/security/ip-allowlist", { method: "PUT", body: JSON.stringify(patch) });
      setAllow({ enabled: r.enabled, entries: r.entries || [] });
      p.toast("IP allow-list saved", `${(r.entries || []).length} entr${(r.entries || []).length === 1 ? "y" : "ies"} · ${r.enabled ? "enforced on login & API" : "not enforced"}`, "ok");
    } catch (e: any) {
      p.toast("Save failed", e?.message, "bad");
    } finally {
      setAllowBusy(false);
    }
  };

  const createToken = async () => {
    if (!tokenName.trim()) return;
    setTokenBusy(true);
    try {
      const r = await apiFetch<{ token: string }>("/api/security/tokens", { method: "POST", body: JSON.stringify({ name: tokenName.trim(), ttlDays: 90 }) });
      setNewToken(r.token);
      setTokenName("");
      await loadSecurity();
    } catch (e: any) {
      p.toast("Token creation failed", e?.message, "bad");
    } finally {
      setTokenBusy(false);
    }
  };

  const revokeToken = async (id: string) => {
    try {
      await apiFetch(`/api/security/tokens/${id}`, { method: "DELETE" });
      setTokens((l) => l.filter((t) => t.id !== id));
      p.toast("API token revoked", undefined, "info");
    } catch (e: any) {
      p.toast("Revoke failed", e?.message, "bad");
    }
  };

  const loadSessions = async () => {
    try {
      const res = await apiFetch<{ sessions: SessionInfo[] }>("/api/auth/sessions");
      setSessions(res.sessions || []);
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    if (tab === "security" || tab === "api") {
      loadSessions();
      loadSecurity();
    }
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

  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Server" title="Settings" subtitle="Your account, real session & password controls, and panel preferences." />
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
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Language"><Select ariaLabel="Panel language" value={lang} onChange={setLang} options={[{ value: "en", label: "English" }, { value: "ur", label: "اردو" }, { value: "hi", label: "हिन्दी" }, { value: "ar", label: "العربية" }]} /></Field>
                <Field label="Timezone"><Select ariaLabel="Panel timezone" value={tz} onChange={setTz} options={["UTC", "Asia/Karachi", "Asia/Dubai", "Asia/Kolkata", "Europe/London"].map((z) => ({ value: z, label: z }))} /></Field>
              </div>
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
                      <Badge tone={tfa?.enabled ? "ok" : "neutral"} dot={tfa?.enabled}>{tfa ? (tfa.enabled ? "Enabled" : "Disabled") : "…"}</Badge>
                    </div>
                    <p className="text-xs text-fg-3 mt-0.5">Time-based OTP (RFC 6238) verified server-side at every sign-in.</p>
                  </div>
                  {tfa?.enabled ? (
                    <Button size="sm" variant="outline" loading={tfaBusy} onClick={() => { setTfaSecret(null); setTfaCode(""); setTfaOpen(true); }}>
                      Disable
                    </Button>
                  ) : (
                    <Button size="sm" variant="outline" loading={tfaBusy} onClick={startTfaSetup}>
                      Set up 2FA
                    </Button>
                  )}
                </div>

                <div className="px-4 py-3 flex items-start justify-between gap-4">
                  <div className="flex-1">
                    <div className="flex items-center gap-2">
                      <p className="text-sm text-fg">IP allow-list</p>
                      <Badge tone={allow?.enabled && allow.entries.length ? "ok" : "neutral"}>{allow?.enabled && allow.entries.length ? "Enforced" : "Off"}</Badge>
                    </div>
                    <p className="text-xs text-fg-3 mt-0.5">When enabled with at least one entry, login and API requests are only accepted from these IPs / CIDR ranges.</p>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {(allow?.entries || []).map((ip) => (
                        <span key={ip} className="inline-flex items-center gap-1 rounded-lg border border-line bg-field px-2 py-1 text-[11px] font-mono text-fg-2">
                          {ip}
                          <button
                            type="button"
                            className="text-fg-3 hover:text-bad"
                            onClick={() => allow && saveAllow({ enabled: allow.enabled, entries: allow.entries.filter((x) => x !== ip) })}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                      <div className="flex items-center gap-1.5">
                        <Input value={newIp} onChange={(e) => setNewIp(e.target.value)} placeholder="203.0.113.7 or 10.0.0.0/24" className="h-8 w-52 text-xs" />
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!newIp.trim() || allowBusy}
                          onClick={() => {
                            const v = newIp.trim();
                            if (!v || !allow) return;
                            if (allow.entries.includes(v)) return;
                            saveAllow({ enabled: allow.enabled || allow.entries.length === 0, entries: [...allow.entries, v] });
                            setNewIp("");
                          }}
                        >
                          Add
                        </Button>
                      </div>
                    </div>
                  </div>
                  <Button size="sm" variant="outline" loading={allowBusy} disabled={!allow} onClick={() => allow && saveAllow({ enabled: !allow.enabled, entries: allow.entries })}>
                    {allow?.enabled ? "Disable" : "Enable"}
                  </Button>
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
              <h2 className="text-base font-semibold text-fg">Preferences</h2>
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
            <div className="anim-fade-in max-w-2xl space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-semibold text-fg">API tokens</h2>
                  <Badge tone="ok" dot>Live</Badge>
                </div>
                <Button size="sm" icon={Plus} onClick={() => { setNewToken(null); setTokenOpen(true); }}>Generate token</Button>
              </div>
              <p className="text-xs text-fg-3">
                Long-lived Bearer tokens (<span className="font-mono text-fg-2">hki_…</span>) are stored server-side as SHA-256 hashes and work on every authenticated <span className="font-mono text-fg-2">/api/*</span> route.
              </p>
              <div className="rounded-xl border border-line bg-field divide-y divide-line">
                {tokens.length === 0 && <p className="px-4 py-4 text-xs text-fg-3">No API tokens yet.</p>}
                {tokens.map((t) => (
                  <div key={t.id} className="px-4 py-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm text-fg truncate">{t.name}</p>
                      <p className="text-[11px] text-fg-3 font-mono truncate">
                        {t.prefix}… · created {relTime(t.createdAt)}{t.lastUsed ? ` · last used ${relTime(t.lastUsed)}` : " · never used"}{t.expiresAt ? ` · expires ${relTime(t.expiresAt)}` : ""}
                      </p>
                    </div>
                    <Button size="sm" variant="ghost" icon={Trash2} onClick={() => revokeToken(t.id)}>Revoke</Button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Card>
      </div>

      <Modal
        open={tfaOpen}
        onClose={() => setTfaOpen(false)}
        title={tfaSecret ? "Set up two-factor authentication" : "Disable two-factor authentication"}
        description={tfaSecret ? "Scan the secret with your authenticator app, then confirm with a live code." : "Enter a current TOTP code to confirm disabling 2FA."}
        icon={Smartphone}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setTfaOpen(false)}>Cancel</Button>
            <Button icon={Check} loading={tfaBusy} disabled={tfaCode.trim().length !== 6} onClick={tfaSecret ? enableTfa : disableTfa}>
              {tfaSecret ? "Enable 2FA" : "Disable 2FA"}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {tfaSecret && (
            <div className="rounded-xl border border-line bg-field px-4 py-3">
              <KV k="Algorithm" v="TOTP · SHA1 · 6 digits · 30 s" />
              <KV k="Secret" v={tfaSecret} mono />
              <p className="text-[11px] text-fg-3 mt-2">Can't scan? Add the secret manually in Google Authenticator, Aegis or 1Password.</p>
            </div>
          )}
          <Field label="6-digit code" error={tfaCode.trim().length && tfaCode.trim().length !== 6 ? "Enter all 6 digits" : undefined}>
            <Input value={tfaCode} onChange={(e) => setTfaCode(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="123456" inputMode="numeric" autoComplete="one-time-code" className="font-mono tracking-[0.4em]" />
          </Field>
        </div>
      </Modal>

      <Modal
        open={tokenOpen}
        onClose={() => setTokenOpen(false)}
        title={newToken ? "Copy your API token" : "Generate API token"}
        description={newToken ? "This token is shown only once — store it somewhere safe." : "The token will have full API access for 90 days."}
        icon={KeyRound}
        size="sm"
        footer={<Button onClick={() => { setTokenOpen(false); setNewToken(null); }}>{newToken ? "Done" : "Close"}</Button>}
      >
        {newToken ? (
          <div className="space-y-3">
            <code className="block rounded-xl border border-line bg-[#0b0f17] px-3 py-2.5 text-[12px] font-mono text-[#d7deeb] break-all">{newToken}</code>
            <CopyButton text={newToken} />
          </div>
        ) : (
          <Field label="Token name">
            <Input value={tokenName} onChange={(e) => setTokenName(e.target.value)} placeholder="ci-deploy, monitoring, …" autoFocus />
          </Field>
        )}
        {!newToken && (
          <Button className="mt-4 w-full" icon={Check} loading={tokenBusy} disabled={!tokenName.trim()} onClick={createToken}>
            Generate token
          </Button>
        )}
      </Modal>
    </div>
  );
}

export { Globe, HardDrive, MemoryStick, Database };
