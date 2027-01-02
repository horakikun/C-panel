import { useEffect, useState } from "react";
import {
  Activity, AlertTriangle, Archive, Bell, Boxes, Check, Clock, Database, Download, ExternalLink, Globe, HardDrive, KeyRound, Lock, Mail, MemoryStick,
  Palette, Pause, Play, Plus, Power, RefreshCw, RotateCcw, Save, Send, Server, ShieldCheck, Smartphone, Trash2, Upload,
} from "lucide-react";
import { usePanel } from "../store";
import { apiFetch, getToken } from "../utils/api";
import { fmtMB, minutesAgo, randomPassword, relTime } from "../data/mock";
import type { Backup, CronJob, EmailAccount } from "../types";
import { Badge, Button, Card, CardHeader, ConfirmModal, CopyButton, Field, IconBtn, Input, KV, Modal, PageHeader, PasswordInput, Progress, RadioCard, Select, Stat, Td, Th, Toggle, StrengthMeter } from "../components/ui";

/* ════════════════════════ Email (Commercial Mail + SnappyMail + Relay + DKIM + Gmail Connect) ════════════════════════ */
interface MailDnsCheck {
  domain: string;
  mx: { ok: boolean; records: string[]; detail: string };
  mailA: { ok: boolean; values: string[] };
  spf: { ok: boolean; value: string | null };
  dkim: { ok: boolean };
  dmarc: { ok: boolean };
}

interface MailStatusData {
  postfix: string;
  dovecot: string;
  rspamd: string;
  opendkim: string;
  webmail: string;
  webmailUrl: string;
  nginxWebmailRoute: boolean;
  queue: number;
  queueInfo?: { count: number; entries: Array<{ id: string; sender: string; to: string[]; reasons: string[] }> };
  listeners?: Record<string, boolean>;
  outboundPort25?: boolean | null;
  dns?: MailDnsCheck[];
  dkimSigning?: boolean;
  virtualTransport?: string;
  transportOk?: boolean;
  virtualDomains?: string;
  routingOk?: boolean;
  maildirPermsOk?: boolean;
  milterChain?: string;
  ptr?: { present: boolean; name: string | null; resolvesToIp: boolean };
  vmailUser?: boolean;
  publicIp?: string;
  publicIpOverride?: string;
  ipLooksPrivate?: boolean;
  vmailRoot: string;
  ips?: { publicIpv4?: string; localIpv4?: string };
  relay?: {
    configured: boolean;
    provider: string;
    host: string;
    port: number;
    username: string;
    passwordMask: string;
  };
}

interface MailAuthRecord {
  type: string;
  name: string;
  host: string;
  content: string;
  priority?: number;
  ttl: number;
}

const RELAY_PRESETS: Record<string, { label: string; host: string; port: string }> = {
  brevo: { label: "Brevo (Sendinblue)", host: "smtp-relay.brevo.com", port: "587" },
  ses: { label: "Amazon SES", host: "email-smtp.us-east-1.amazonaws.com", port: "587" },
  mailgun: { label: "Mailgun", host: "smtp.mailgun.org", port: "587" },
  custom: { label: "Custom SMTP Relay", host: "", port: "587" },
  none: { label: "Disabled (Direct Postfix)", host: "", port: "587" },
};

export function EmailPage() {
  const p = usePanel();
  const isSubuser = p.user.role === "subuser";
  const allowedDomains = isSubuser
    ? (p.user.scopedDomains || [])
    : [...new Set([...p.domains.map((d) => d.name), ...p.emails.map((e) => e.domain)].filter(Boolean))];

  const [mailStatus, setMailStatus] = useState<MailStatusData | null>(null);
  const [mailStatusError, setMailStatusError] = useState<string | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [setupBusy, setSetupBusy] = useState(false);

  const [create, setCreate] = useState(false);
  const [local, setLocal] = useState("");
  const [domain, setDomain] = useState(allowedDomains[0] ?? "example.com");
  const [pw, setPw] = useState("");
  const [quota, setQuota] = useState("2048");
  const [del, setDel] = useState<EmailAccount | null>(null);

  const [gmailMailbox, setGmailMailbox] = useState<EmailAccount | null>(null);
  const [webmailBox, setWebmailBox] = useState<EmailAccount | null>(null);
  const [wmTab, setWmTab] = useState<"inbox" | "compose">("inbox");
  const [wmMessages, setWmMessages] = useState<Array<{ id: string; folder: string; from: string; to: string; subject: string; date: string; body: string; snippet: string }>>([]);
  const [wmSelected, setWmSelected] = useState<string | null>(null);
  const [wmLoading, setWmLoading] = useState(false);
  const [wmTo, setWmTo] = useState("");
  const [wmSubject, setWmSubject] = useState("");
  const [wmBody, setWmBody] = useState("");
  const [wmSending, setWmSending] = useState(false);

  // Mail diagnostics (listeners / queue / DNS / test / logs / public IP)
  const [testOpen, setTestOpen] = useState(false);
  const [testTo, setTestTo] = useState("");
  const [testBusy, setTestBusy] = useState(false);
  const [testResult, setTestResult] = useState<any>(null);
  const [showLogs, setShowLogs] = useState(false);
  const [mailLogs, setMailLogs] = useState<string[]>([]);
  const [logsBusy, setLogsBusy] = useState(false);
  const [flushBusy, setFlushBusy] = useState(false);
  const [pubIpInput, setPubIpInput] = useState("");

  const openBuiltInWebmail = async (acc: EmailAccount) => {
    setWebmailBox(acc);
    setWmTab("inbox");
    setWmSelected(null);
    setWmLoading(true);
    try {
      const res = await apiFetch<{ messages: typeof wmMessages }>(`/api/mail/${encodeURIComponent(acc.id)}/messages`);
      setWmMessages(res.messages || []);
    } catch {
      setWmMessages([]);
    } finally {
      setWmLoading(false);
    }
  };

  const sendWebmailMessage = async () => {
    if (!webmailBox || !wmTo.trim() || !wmBody.trim() || wmSending) return;
    setWmSending(true);
    try {
      const res = await apiFetch<{ delivered: boolean; deferred?: boolean; bounced?: boolean; reason?: string; method: string }>(`/api/mail/${encodeURIComponent(webmailBox.id)}/send`, {
        method: "POST",
        body: JSON.stringify({ to: wmTo.trim(), subject: wmSubject.trim() || "(no subject)", body: wmBody }),
      });
      if (res.bounced) {
        const r = res.reason || "";
        const authHint = /not authorized|NotAuthorized|550-5\.7\.1|550-5\.7\.26|spf|dkim/i.test(r)
          ? " — pehle DNS Push karke SPF sahi karo; phir bhi aaye to SMTP Relay (Brevo free) lagao, us IP se direct mail Gmail nahi lega."
          : "";
        p.toast("Mail bounced by remote server", `${r.length > 260 ? `${r.slice(0, 260)}…` : r || `${webmailBox.address} → ${wmTo.trim()}`}${authHint}`, "bad");
      } else if (res.deferred) {
        // Accepted into the local queue but NOT delivered — say so plainly
        // (this used to show a green "sent" while mail sat stuck forever).
        p.toast("Mail stuck in queue — not delivered yet", res.reason || "Postfix queue me deferred hai — Live Mail Stack dekho", "warn");
      } else {
        p.toast(res.delivered ? "Email sent via Postfix" : "Saved to Sent folder", `${webmailBox.address} → ${wmTo.trim()} (${res.method})`, res.delivered ? "ok" : "info");
      }
      setWmTo("");
      setWmSubject("");
      setWmBody("");
      await openBuiltInWebmail(webmailBox);
    } catch (err: any) {
      p.toast("Send failed", err?.message || "Could not send email", "bad");
    } finally {
      setWmSending(false);
    }
  };

  const [relayOpen, setRelayOpen] = useState(false);
  const [relayProvider, setRelayProvider] = useState("brevo");
  const [relayHost, setRelayHost] = useState("smtp-relay.brevo.com");
  const [relayPort, setRelayPort] = useState("587");
  const [relayUser, setRelayUser] = useState("");
  const [relayPass, setRelayPass] = useState("");
  const [relayBusy, setRelayBusy] = useState(false);

  const [dnsDomain, setDnsDomain] = useState(allowedDomains[0] ?? "");
  const [authRecords, setAuthRecords] = useState<MailAuthRecord[]>([]);
  const [cfConnected, setCfConnected] = useState(false);
  const [dnsLoading, setDnsLoading] = useState(false);
  const [pushingDns, setPushingDns] = useState(false);

  const loadMailStatus = async () => {
    setStatusLoading(true);
    setMailStatusError(null);
    try {
      const s = await apiFetch<MailStatusData>("/api/mail/status");
      setMailStatus(s);
      setPubIpInput(s.publicIpOverride || s.publicIp || "");
      if (s.relay) {
        setRelayProvider(s.relay.provider || "none");
        setRelayHost(s.relay.host || "");
        setRelayPort(String(s.relay.port || 587));
        setRelayUser(s.relay.username || "");
      }
    } catch (err: any) {
      // Previously swallowed: a dead backend rendered "…" forever and the
      // built-in webmail silently became a dummy preview.
      setMailStatus(null);
      setMailStatusError(err?.message || "Mail status API unreachable");
    } finally {
      setStatusLoading(false);
    }
  };const loadDnsAuth = async (targetDom: string) => {
    if (!targetDom) {
      setAuthRecords([]);
      return;
    }
    setDnsLoading(true);
    try {
      const res = await apiFetch<{ records: MailAuthRecord[]; cloudflareConnected: boolean }>(
        `/api/mail/dns-auth?domain=${encodeURIComponent(targetDom)}`
      );
      setAuthRecords(res.records || []);
      setCfConnected(Boolean(res.cloudflareConnected));
    } catch {
      setAuthRecords([]);
    } finally {
      setDnsLoading(false);
    }
  };

  useEffect(() => {
    void loadMailStatus();
  }, []);

  useEffect(() => {
    if (allowedDomains.length > 0) {
      if (!allowedDomains.includes(domain)) setDomain(allowedDomains[0]);
      if (!dnsDomain || !allowedDomains.includes(dnsDomain)) setDnsDomain(allowedDomains[0]);
    }
  }, [allowedDomains.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (dnsDomain) void loadDnsAuth(dnsDomain);
  }, [dnsDomain]);

  const used = p.emails.reduce((a, e) => a + e.used, 0);
  const serverIp = mailStatus?.ips?.publicIpv4 || mailStatus?.ips?.localIpv4 || p.liveStats?.ips?.publicIpv4 || "127.0.0.1";

  const handleSetupWebmail = async () => {
    setSetupBusy(true);
    try {
      await apiFetch("/api/mail/setup-webmail", { method: "POST" });
      p.toast("Webmail & Mail Stack Ready", "SnappyMail installed at /webmail/ and Postfix/Dovecot/Rspamd configured", "ok");
      await loadMailStatus();
    } catch (err: any) {
      p.toast("Setup failed", err?.message || "Run sudo bash deploy/setup-mail.sh on server", "bad");
    } finally {
      setSetupBusy(false);
    }
  };

  const handleSaveRelay = async () => {
    setRelayBusy(true);
    try {
      await apiFetch("/api/mail/relay", {
        method: "PUT",
        body: JSON.stringify({
          provider: relayProvider,
          host: relayHost.trim(),
          port: Number(relayPort) || 587,
          username: relayUser.trim(),
          password: relayPass,
        }),
      });
      p.toast("SMTP Relay updated", relayProvider === "none" ? "Direct Postfix delivery restored" : `Routing outbound mail via ${relayHost}`, "ok");
      setRelayOpen(false);
      setRelayPass("");
      await loadMailStatus();
      if (dnsDomain) await loadDnsAuth(dnsDomain);
    } catch (err: any) {
      p.toast("Relay failed", err?.message || "Could not update Postfix SASL relay", "bad");
    } finally {
      setRelayBusy(false);
    }
  };

  const handleToggleRspamd = async () => {
    const next = mailStatus?.rspamd !== "running";
    try {
      await apiFetch("/api/mail/rspamd/toggle", { method: "POST", body: JSON.stringify({ enable: next }) });
      p.toast(`Rspamd ${next ? "enabled" : "disabled"}`, undefined, "ok");
      await loadMailStatus();
    } catch (err: any) {
      p.toast("Rspamd toggle failed", err?.message || "Install rspamd first", "bad");
    }
  };

  const handlePushDns = async () => {
    if (!dnsDomain || pushingDns) return;
    setPushingDns(true);
    try {
      const res = await apiFetch<{ ok: boolean; zone: string; results: Array<{ type: string; name: string; action: string; ok: boolean; error?: string }> }>(
        "/api/mail/dns-auth/push",
        { method: "POST", body: JSON.stringify({ domain: dnsDomain }) }
      );
      const okCount = (res.results || []).filter((r) => r.ok).length;
      const firstErr = (res.results || []).find((r) => !r.ok);
      p.toast(
        "DNS Auth pushed to Cloudflare",
        firstErr
          ? `${okCount}/${res.results?.length || 0} records synced on ${res.zone} — failed: ${firstErr.type} ${firstErr.name}: ${firstErr.error || "unknown error"} (token ko Zone:Read + DNS:Edit hona chahiye)`
          : `${okCount}/${res.results?.length || 0} records synced on ${res.zone}`,
        res.ok ? "ok" : "warn"
      );
    } catch (err: any) {
      p.toast("Cloudflare push failed", err?.message || "Could not push DNS records", "bad");
    } finally {
      setPushingDns(false);
    }
  };

  const handleTestSend = async () => {
    setTestBusy(true);
    try {
      const res = await apiFetch<any>("/api/mail/test", { method: "POST", body: JSON.stringify({ to: testTo.trim() || undefined }) });
      setTestResult(res);
      if (res.localDelivered === true) p.toast("Local delivery works", "Mail Postfix → Dovecot → Maildir tak gaya ✓", "ok");
      else if (res.localDelivered === false) p.toast("Local delivery FAILED", "Mail mailbox tak nahi pahuncha — Mail Logs dekho", "bad");
      else if (res.bounced) p.toast("Mail bounced", res.reason || "Remote server ne reject kiya", "bad");
      else if (res.deferred) p.toast("Mail stuck in queue", res.reason || "Deferred — Live Mail Stack me reason hai", "warn");
      else if (res.delivered) p.toast("Test mail delivered", `${res.from} → ${res.to} (${res.method})`, "ok");
      else p.toast("Test mail queued", `${res.from} → ${res.to}`, "info");
      await loadMailStatus();
    } catch (err: any) {
      setTestResult({ error: err?.message || "Test failed" });
      p.toast("Test failed", err?.message || "Could not send test mail", "bad");
    } finally {
      setTestBusy(false);
    }
  };

  const handleFlushQueue = async () => {
    setFlushBusy(true);
    try {
      await apiFetch("/api/mail/flush", { method: "POST" });
      p.toast("Queue flushed", "Deferred mail retry shuru — atki mail ka reason Live Mail Stack me dikhega", "ok");
      await loadMailStatus();
    } catch (err: any) {
      p.toast("Flush failed", err?.message || "postqueue -f failed", "bad");
    } finally {
      setFlushBusy(false);
    }
  };

  const loadMailLogs = async () => {
    setLogsBusy(true);
    try {
      const res = await apiFetch<{ lines: string[] }>("/api/mail/logs?lines=80");
      setMailLogs(res.lines || []);
    } catch (err: any) {
      p.toast("Logs failed", err?.message || "Could not load mail logs", "bad");
    } finally {
      setLogsBusy(false);
    }
  };

  const handleSavePublicIp = async () => {
    try {
      await apiFetch("/api/mail/public-ip", { method: "PUT", body: JSON.stringify({ ip: pubIpInput.trim() }) });
      p.toast("Public IP saved", pubIpInput.trim() ? `MX/SPF ab ${pubIpInput.trim()} use karega — DNS records regenerate karke push karo` : "Override clear — auto-detection wapas on", "ok");
      await loadMailStatus();
      if (dnsDomain) await loadDnsAuth(dnsDomain);
    } catch (err: any) {
      p.toast("Save failed", err?.message || "Invalid IP address", "bad");
    }
  };

  const handleDeleteQueueEntry = async (id: string) => {
    try {
      await apiFetch(`/api/mail/queue/${encodeURIComponent(id)}`, { method: "DELETE" });
      p.toast("Queue entry deleted", id, "info");
      await loadMailStatus();
    } catch (err: any) {
      p.toast("Delete failed", err?.message || "postsuper failed", "bad");
    }
  };

  const [fixTransportBusy, setFixTransportBusy] = useState(false);
  const handleFixTransport = async () => {
    setFixTransportBusy(true);
    try {
      const res = await apiFetch<{ changed: boolean; notes: string[]; virtualTransport?: string }>("/api/mail/fix-transport", { method: "POST" });
      p.toast(
        res.changed ? "Transport fixed" : "Transport already correct",
        res.notes?.length ? res.notes.join(" · ") : "Postfix Dovecot LMTP par hai — atki mail retry ho gayi",
        "ok"
      );
      await loadMailStatus();
    } catch (err: any) {
      p.toast("Fix failed", err?.message || "Transport fix nahi hua — Setup Webmail chalao", "bad");
    } finally {
      setFixTransportBusy(false);
    }
  };

  const toneForSvc = (s?: string) => (s === "running" || s === "snappymail" ? "ok" : s === "inactive" ? "warn" : "neutral");

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Workspace"
        title="Commercial Email & Webmail"
        subtitle="Real Dovecot virtual mailboxes, Postfix virtual maps, SnappyMail (/webmail/), Rspamd filtering, SMTP Relay, and Gmail POP3/SMTP connectivity."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" icon={RefreshCw} loading={statusLoading} onClick={() => void loadMailStatus()}>
              Refresh
            </Button>
            <Button
              variant="outline"
              size="sm"
              icon={ExternalLink}
              onClick={() => {
                if (mailStatus?.webmail === "snappymail" && mailStatus?.nginxWebmailRoute) {
                  window.open("/webmail/", "_blank", "noopener,noreferrer");
                } else if (p.emails[0]) {
                  void openBuiltInWebmail(p.emails[0]);
                } else {
                  p.toast("Create a mailbox first", "Or click Setup Webmail to install SnappyMail at /webmail/", "info");
                }
              }}
            >
              {mailStatus?.webmail === "snappymail" && mailStatus?.nginxWebmailRoute ? "Open SnappyMail" : "Open Webmail"}
            </Button>
            {!isSubuser && (
              <>
                <Button variant="outline" size="sm" icon={Send} onClick={() => setRelayOpen(true)}>
                  SMTP Relay
                </Button>
                {mailStatus?.webmail !== "snappymail" && (
                  <Button variant="outline" size="sm" icon={Download} loading={setupBusy} onClick={() => void handleSetupWebmail()}>
                    Setup Webmail
                  </Button>
                )}
              </>
            )}
            <Button icon={Plus} disabled={allowedDomains.length === 0} onClick={() => { setPw(randomPassword()); setCreate(true); }}>
              Create mailbox
            </Button>
          </div>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Mailboxes" value={p.emails.length} sub={`${p.emails.filter((e) => e.status === "suspended").length} suspended`} icon={Mail} tone="accent" className="anim-fade-up" />
        <Stat label="Storage quota" value={fmtMB(used)} sub={mailStatus?.vmailRoot || "/var/mail/vhosts"} icon={HardDrive} tone="info" className="anim-fade-up" style={{ animationDelay: "60ms" }} />
        <Stat
          label="Postfix / Dovecot"
          value={mailStatus ? `${mailStatus.postfix === "running" ? "UP" : mailStatus.postfix} · ${mailStatus.dovecot === "running" ? "UP" : mailStatus.dovecot}` : "…"}
          sub={mailStatus?.relay?.configured ? `Relay: ${mailStatus.relay.provider}` : "Direct delivery"}
          icon={Server}
          tone={mailStatus?.postfix === "running" && mailStatus?.dovecot === "running" ? "ok" : "warn"}
          className="anim-fade-up"
          style={{ animationDelay: "120ms" }}
        />
        <Stat
          label="Mail Queue"
          value={mailStatus ? mailStatus.queue : "—"}
          sub={mailStatus?.queueInfo && mailStatus.queueInfo.count > 0 ? `${mailStatus.queueInfo.count} stuck in queue` : mailStatus?.webmail === "snappymail" ? "SnappyMail /webmail/ ready" : "Webmail pending setup"}
          icon={Upload}
          tone={mailStatus?.queueInfo && mailStatus.queueInfo.count > 0 ? "warn" : mailStatus?.webmail === "snappymail" ? "ok" : "neutral"}
          className="anim-fade-up"
          style={{ animationDelay: "180ms" }}
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2 anim-fade-up">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px]">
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
                        <Button size="sm" variant="ghost" icon={Mail} onClick={() => void openBuiltInWebmail(e)}>
                          Webmail
                        </Button>
                        {mailStatus?.webmail === "snappymail" && mailStatus?.nginxWebmailRoute && (
                          <IconBtn icon={ExternalLink} label="Open SnappyMail (/webmail/)" className="h-8 w-8" onClick={() => window.open("/webmail/", "_blank", "noopener,noreferrer")} />
                        )}
                        <Button size="sm" variant="ghost" icon={KeyRound} onClick={() => setGmailMailbox(e)}>
                          Gmail Connect
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={Power}
                          onClick={() => {
                            const next = e.status === "active" ? "suspended" : "active";
                            apiFetch(`/api/mail/${e.id}`, { method: "PATCH", body: JSON.stringify({ status: next }) })
                              .then(() => {
                                p.updateEmail(e.id, { status: next });
                                p.toast(`${e.address} ${next}`, "Updated mailbox status", "ok");
                              })
                              .catch((err: any) => p.toast("Update failed", err.message, "bad"));
                          }}
                        >
                          {e.status === "active" ? "Suspend" : "Activate"}
                        </Button>
                        <IconBtn icon={Trash2} label="Delete" onClick={() => setDel(e)} />
                      </div>
                    </Td>
                  </tr>
                ))}
                {p.emails.length === 0 && (
                  <tr>
                    <Td colSpan={5} className="text-center text-xs text-fg-3 py-8">No mailboxes provisioned yet.</Td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>

        <Card className="anim-fade-up" style={{ animationDelay: "80ms" }}>
          <CardHeader
            title="Live Mail Stack"
            subtitle={p.liveStats?.hostname || serverIp}
            icon={Server}
            actions={<Badge tone={toneForSvc(mailStatus?.postfix)}>{mailStatus?.postfix || "checking"}</Badge>}
          />
          <div className="px-5 pb-5 space-y-3">
            {mailStatusError && (
              <div className="rounded-xl border border-bad/40 bg-bad/10 px-3.5 py-3 text-xs text-fg-2 space-y-1.5">
                <p className="font-semibold text-bad flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5" /> Mail API unreachable</p>
                <p className="font-mono text-[11px] break-words">{mailStatusError}</p>
                <p className="text-fg-3">Backend (horeki-api) running hai? Server par check karo: <span className="font-mono text-fg-2">sudo systemctl status horeki-api</span> — jab tak API down hai, mail sirf preview state mein dikhega.</p>
              </div>
            )}
            <div className="rounded-xl border border-line bg-field px-4 py-1">
              <KV k="Postfix (SMTP)" v={mailStatus?.postfix || "—"} />
              <KV k="Dovecot (IMAP)" v={mailStatus?.dovecot || "—"} />
              <KV k="SnappyMail" v={mailStatus?.webmail === "snappymail" ? "/webmail/ (active)" : "not installed"} mono />
              <KV k="Nginx /webmail/" v={mailStatus?.nginxWebmailRoute ? "routed" : "pending"} />
              <KV k="Rspamd Filter" v={mailStatus?.rspamd || "—"} />
              <KV k="OpenDKIM" v={mailStatus?.opendkim || "—"} />
              <KV k="DKIM Signing" v={mailStatus ? (mailStatus.dkimSigning ? "on (milter)" : "OFF — outgoing unsigned") : "—"} />
              <KV k="Mail Transport" v={mailStatus ? (mailStatus.virtualTransport || "(empty — direct Maildir)") : "—"} mono />
              <KV k="Maildir Perms" v={!mailStatus ? "—" : !mailStatus.vmailUser ? "—" : mailStatus.maildirPermsOk ? "vmail ✓" : "BLOCKED (root-owned)"} />
              <KV k="PTR (rDNS)" v={!mailStatus ? "—" : mailStatus.ptr?.present ? `${mailStatus.ptr.name}${mailStatus.ptr.resolvesToIp ? "" : " (IP par wapas nahi)"}` : "missing — Gmail direct reject karega"} mono />
              <KV k="Outbound :25" v={!mailStatus ? "—" : mailStatus.relay?.configured ? "via relay (587)" : mailStatus.outboundPort25 === null ? "…" : mailStatus.outboundPort25 ? "reachable" : "BLOCKED"} />
              <KV k="Public IP (MX/SPF)" v={mailStatus?.publicIp || serverIp} mono />
              <KV k="SMTP Relay" v={mailStatus?.relay?.configured ? `${mailStatus.relay.provider} (${mailStatus.relay.host})` : "Direct"} />
            </div>
            {mailStatus?.listeners && (
              <div className="flex flex-wrap gap-1.5">
                {([["25", "SMTP"], ["587", "Submission"], ["465", "SMTPS"], ["143", "IMAP"], ["993", "IMAPS"]] as const).map(([port, label]) => (
                  <Badge key={port} tone={mailStatus.listeners?.[port] ? "ok" : "bad"}>{label} {port} {mailStatus.listeners?.[port] ? "✓" : "✗"}</Badge>
                ))}
              </div>
            )}
            {mailStatus && mailStatus.routingOk === false && (
              <div className="rounded-xl border border-bad/40 bg-bad/10 px-3.5 py-3 text-xs space-y-1.5">
                <p className="font-semibold text-bad flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5" /> Postfix routing galat hai — mail local deliver nahi ho rahi</p>
                <p className="text-fg-2">Transport: <span className="font-mono text-fg">{mailStatus.virtualTransport || "(empty)"}</span> · Virtual domains: <span className="font-mono text-fg">{mailStatus.virtualDomains || "(empty)"}</span>. Sahi hona chahiye <span className="font-mono text-fg">lmtp:unix:private/lmtp</span> + <span className="font-mono text-fg">hash:/etc/postfix/virtual_mailbox_domains</span>. Galat routing par Postfix apne hi domain ki mail bahar MX par bhejta hai ("connect to mail.&lt;domain&gt;:25 timed out") ya defer kar deta hai. Fix dabao — panel routing, transport_maps aur 587/465 sab heal karke atki mail retry karega.</p>
                {!isSubuser && (
                  <Button size="sm" variant="outline" icon={RefreshCw} loading={fixTransportBusy} onClick={() => void handleFixTransport()}>
                    Fix Transport
                  </Button>
                )}
              </div>
            )}
            {mailStatus && mailStatus.vmailUser && mailStatus.maildirPermsOk === false && (
              <div className="rounded-xl border border-bad/40 bg-bad/10 px-3.5 py-3 text-xs space-y-1.5">
                <p className="font-semibold text-bad flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5" /> Maildir permissions blocked hain — local delivery fail ho rahi hai</p>
                <p className="text-fg-2">Dovecot logs me <span className="font-mono text-fg-3">"Permission denied"</span> aa raha hai kyunki <span className="font-mono text-fg">/var/mail/vhosts</span> vmail user ke liye accessible nahi hai (root-owned). Isiliye apne hi mailboxes ki mail queue me atki hai. Fix dabao — ownership sahi karke atki mail retry hogi.</p>
                {!isSubuser && (
                  <Button size="sm" variant="outline" icon={RefreshCw} loading={fixTransportBusy} onClick={() => void handleFixTransport()}>
                    Fix Transport &amp; Permissions
                  </Button>
                )}
              </div>
            )}
            {mailStatus && mailStatus.dkimSigning === false && mailStatus.opendkim && mailStatus.opendkim !== "not installed" && p.emails.length > 0 && (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-3 text-xs space-y-1.5">
                <p className="font-semibold text-amber-200 flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5" /> DKIM signing OFF hai — Gmail mail reject kar raha hoga</p>
                <p className="text-fg-2">Outgoing mail unsigned ja rahi hai: DNS me DKIM record hai lekin server sign nahi kar raha, aur SPF bhi purane IP par hai to Gmail DMARC fail par <span className="font-mono text-fg-3">bounce</span> kar deta hai. Fix dabao (OpenDKIM conf + milter wire hoga), phir neeche DNS card se records push karo.</p>
                {!isSubuser && (
                  <Button size="sm" variant="outline" icon={RefreshCw} loading={fixTransportBusy} onClick={() => void handleFixTransport()}>
                    Fix DKIM Signing
                  </Button>
                )}
              </div>
            )}
            {mailStatus?.dns?.filter((d) => !d.mx.ok || !d.mailA.ok || !d.spf.ok || !d.dkim.ok || !d.dmarc.ok).map((chk) => (
              <div key={chk.domain} className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-3 text-xs space-y-1">
                <p className="font-semibold text-amber-200 flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5" /> {chk.domain} DNS incomplete hai</p>
                <p className="text-fg-2">{chk.mx.detail}. Neeche DNS card me live check dekho aur <span className="font-semibold text-fg">1-Click Push DNS Records</span> dabao (mail.&lt;domain&gt; server IP par hona chahiye).</p>
                <p className="text-fg-3">MX {chk.mx.ok ? "✓" : "✗"} · mail A {chk.mailA.ok ? "✓" : "✗"} ({chk.mailA.values.join(", ") || "missing"}) · SPF {chk.spf.ok ? "✓" : "✗"} · DKIM {chk.dkim.ok ? "✓" : "✗"} · DMARC {chk.dmarc.ok ? "✓" : "✗"}</p>
              </div>
            ))}
            {mailStatus?.ipLooksPrivate && (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-3 text-xs space-y-1">
                <p className="font-semibold text-amber-200 flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5" /> Public IP private range me hai</p>
                <p className="text-fg-2">Detected IP <span className="font-mono">{mailStatus.publicIp}</span> routable public IP nahi lagta — MX/SPF ispar banenge to mail fail hoga. Neeche sahi VPS public IP daal kar Save karo, phir DNS records push karo.</p>
              </div>
            )}
            {mailStatus && mailStatus.outboundPort25 === false && !mailStatus.relay?.configured && (
              <div className="rounded-xl border border-bad/40 bg-bad/10 px-3.5 py-3 text-xs space-y-1.5">
                <p className="font-semibold text-bad flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5" /> Outbound port 25 blocked hai</p>
                <p className="text-fg-2">Server remote MX (Gmail etc.) se port 25 par connect nahi kar pa raha — direct mail queue me atka rahega, kabhi deliver nahi hoga. Fix: <span className="font-semibold text-fg">SMTP Relay</span> (Brevo free 587 relay) configure karo.</p>
                {!isSubuser && <Button size="sm" variant="outline" onClick={() => setRelayOpen(true)}>Configure SMTP Relay</Button>}
              </div>
            )}
            {mailStatus?.queueInfo && mailStatus.queueInfo.entries.length > 0 && (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-3 text-xs space-y-1.5">
                <p className="font-semibold text-amber-200 flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5" /> {mailStatus.queueInfo.count} mail queue me atki hai</p>
                {mailStatus.queueInfo.entries.map((e) => (
                  <div key={e.id} className="flex items-start justify-between gap-2">
                    <p className="font-mono text-[11px] text-fg-2 break-words">{e.id} → {e.to.join(", ") || e.sender}{e.reasons[0] ? <span className="text-fg-3"> — {e.reasons[0]}</span> : null}</p>
                    {!isSubuser && <IconBtn icon={Trash2} label="Delete queue entry" className="h-6 w-6 shrink-0" onClick={() => void handleDeleteQueueEntry(e.id)} />}
                  </div>
                ))}
              </div>
            )}
            {!isSubuser && (
              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <Input label="Public IPv4 override (MX/SPF)" placeholder="Auto-detect ya manually IP" value={pubIpInput} onChange={(e) => setPubIpInput(e.target.value)} className="font-mono" />
                </div>
                <Button size="sm" variant="outline" icon={Save} onClick={() => void handleSavePublicIp()}>Save</Button>
              </div>
            )}
            {!isSubuser && (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" className="flex-1" onClick={() => void handleToggleRspamd()}>
                  {mailStatus?.rspamd === "running" ? "Disable Rspamd" : "Enable Rspamd"}
                </Button>
                <Button size="sm" variant="outline" className="flex-1" onClick={() => setRelayOpen(true)}>
                  Configure Relay
                </Button>
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              {!isSubuser && (
                <Button size="sm" variant="outline" className="flex-1" loading={flushBusy} onClick={() => void handleFlushQueue()}>
                  Flush Queue
                </Button>
              )}
              {!isSubuser && (
                <Button size="sm" variant="outline" className="flex-1" loading={setupBusy} onClick={() => void handleSetupWebmail()}>
                  Re-run Mail Setup
                </Button>
              )}
              <Button size="sm" variant="outline" className="flex-1" onClick={() => setTestOpen((v) => !v)}>
                Send Test Email
              </Button>
              {!isSubuser && (
                <Button size="sm" variant="outline" className="flex-1" loading={logsBusy} onClick={() => { setShowLogs((v) => !v); void loadMailLogs(); }}>
                  Mail Logs
                </Button>
              )}
            </div>
            {testOpen && (
              <div className="rounded-xl border border-line bg-field p-3 space-y-2">
                <p className="text-xs text-fg-2">Test email bhejo — backend Postfix queue check karke asal verdict dega (delivered / stuck+reason / bounced). Recipient khali chhoda to apne mailbox par local delivery test hoga.</p>
                <div className="flex gap-2">
                  <div className="flex-1">
                    <Input label="Test recipient" placeholder="gmail@example.com (blank = own mailbox)" value={testTo} onChange={(e) => setTestTo(e.target.value)} />
                  </div>
                  <Button size="sm" icon={Send} loading={testBusy} onClick={() => void handleTestSend()} className="self-end">Send Test</Button>
                </div>
              </div>
            )}
            {testResult && (
              <div className={`rounded-xl border px-3.5 py-3 text-xs space-y-1 ${testResult.error ? "border-bad/40 bg-bad/10" : testResult.delivered || testResult.localDelivered ? "border-ok/40 bg-ok/10" : "border-amber-500/40 bg-amber-500/10"}`}>
                {testResult.error ? (
                  <p className="font-semibold text-bad break-words">{testResult.error}</p>
                ) : (
                  <>
                    <p className="font-semibold text-fg">Result: {testResult.from} → {testResult.to}</p>
                    <p className="text-fg-2">
                      {testResult.localDelivered === true ? "✓ Local delivery confirmed — mail Maildir me pahunch gaya"
                        : testResult.localDelivered === false ? "✗ Local delivery FAILED — mail mailbox tak nahi pahuncha (Mail Logs dekho)"
                        : testResult.bounced ? "✗ Remote server ne bounce/reject kiya"
                        : testResult.deferred ? "⚠ Queue me atka hai (deferred) — neeche reason dekho"
                        : testResult.delivered ? "✓ Remote server ne accept kar liya (delivered)"
                        : "Postfix queue me hai"}
                    </p>
                    {testResult.reason && <p className="font-mono text-[11px] text-fg-3 break-words">{testResult.reason}</p>}
                    {/550|not authorized|NotAuthorized|spf|dkim/i.test(testResult.reason || "") && !mailStatus?.relay?.configured && (
                      <div className="pt-1 space-y-1.5">
                        <p className="text-fg-2">Gmail is IP ko authorized sender nahi maan raha (SPF/PTR check). Pehle <span className="font-semibold text-fg">1-Click Push DNS Records</span> se SPF sahi karo aur <span className="font-semibold text-fg">DKIM Signing on</span> dekho. Agar PTR missing hai ya bounce phir bhi aaye, to direct delivery is IP se nahi hogi — <span className="font-semibold text-fg">SMTP Relay</span> hi rasta hai (Brevo free tier, 2 minute setup).</p>
                        {!isSubuser && <Button size="sm" variant="outline" icon={Send} onClick={() => setRelayOpen(true)}>Configure SMTP Relay</Button>}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
            {showLogs && !isSubuser && (
              <div className="rounded-xl border border-line bg-field p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-semibold text-fg">Postfix / Dovecot logs</p>
                  <Button size="sm" variant="ghost" icon={RefreshCw} loading={logsBusy} onClick={() => void loadMailLogs()}>Refresh</Button>
                </div>
                <pre className="text-[10px] leading-relaxed font-mono text-fg-3 max-h-64 overflow-auto whitespace-pre-wrap break-words">{mailLogs.length ? mailLogs.join("\n") : "No log lines yet."}</pre>
              </div>
            )}
          </div>
        </Card>
      </div>

      {/* Auto DNS Auth Generator (MX, SPF, DKIM, DMARC) + 1-Click Cloudflare Push */}
      <Card className="p-5 space-y-4 anim-fade-up">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-fg flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-ok" /> Auto DNS Auth Generator (MX · SPF · DKIM · DMARC)
            </h3>
            <p className="text-xs text-fg-3 mt-0.5">
              Generated with OpenDKIM RSA-2048 keys for high inbox deliverability on Gmail &amp; Outlook.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {allowedDomains.length > 0 && (
              <Select
                ariaLabel="DNS auth domain"
                h="sm"
                value={dnsDomain}
                onChange={setDnsDomain}
                options={allowedDomains.map((d) => ({ value: d, label: d }))}
                className="w-52"
              />
            )}
            <Button size="sm" variant="outline" icon={RefreshCw} loading={dnsLoading} disabled={!dnsDomain} onClick={() => void loadDnsAuth(dnsDomain)}>
              Regenerate
            </Button>
            <Button size="sm" icon={Globe} loading={pushingDns} disabled={!dnsDomain || !cfConnected} onClick={() => void handlePushDns()}>
              1-Click Push DNS Records
            </Button>
          </div>
        </div>

        {!cfConnected && (
          <p className="text-xs text-fg-3">
            Cloudflare API token is not connected yet — copy the records below manually or ask the administrator to connect Cloudflare.
          </p>
        )}
        {(() => {
          const chk = mailStatus?.dns?.find((d) => d.domain === dnsDomain);
          if (!chk) return null;
          return (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-semibold text-fg-2 mr-1">Live DNS check:</span>
              <Badge tone={chk.mx.ok ? "ok" : "bad"}>MX {chk.mx.ok ? "✓" : "✗"}</Badge>
              <Badge tone={chk.mailA.ok ? "ok" : "bad"}>mail A {chk.mailA.ok ? "✓" : "✗"}</Badge>
              <Badge tone={chk.spf.ok ? "ok" : "bad"}>SPF {chk.spf.ok ? "✓" : "✗"}</Badge>
              <Badge tone={chk.dkim.ok ? "ok" : "bad"}>DKIM {chk.dkim.ok ? "✓" : "✗"}</Badge>
              <Badge tone={chk.dmarc.ok ? "ok" : "bad"}>DMARC {chk.dmarc.ok ? "✓" : "✗"}</Badge>
              <span className="text-[11px] text-fg-3 w-full sm:w-auto">{chk.mx.detail}</span>
            </div>
          );
        })()}

        <div className="overflow-x-auto rounded-xl border border-line">
          <table className="w-full min-w-[720px]">
            <thead>
              <tr><Th>Type</Th><Th>Host</Th><Th>Value / Content</Th><Th>Priority</Th><Th className="text-right">Copy</Th></tr>
            </thead>
            <tbody>
              {authRecords.map((r, i) => (
                <tr key={`${r.type}-${r.name}-${i}`}>
                  <Td><Badge tone={r.type === "MX" ? "accent" : "neutral"}>{r.type}</Badge></Td>
                  <Td className="font-mono text-xs text-fg">{r.host}</Td>
                  <Td className="font-mono text-xs text-fg-2 max-w-[380px] truncate" title={r.content}>{r.content}</Td>
                  <Td className="text-xs tabular">{r.priority ?? "—"}</Td>
                  <Td className="text-right"><CopyButton text={r.content} size="sm" /></Td>
                </tr>
              ))}
              {authRecords.length === 0 && (
                <tr><Td colSpan={5} className="text-center text-xs text-fg-3 py-6">Add or select a domain to generate MX, SPF, DKIM, and DMARC records.</Td></tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Create Mailbox Modal */}
      <Modal
        open={create}
        onClose={() => setCreate(false)}
        title="Create Dovecot / Postfix Mailbox"
        description="Creates virtual user in /etc/dovecot/users, Maildir under /var/mail/vhosts, and Postfix maps."
        icon={Mail}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreate(false)}>Cancel</Button>
            <Button
              icon={Check}
              disabled={!local.trim() || pw.length < 6 || !domain}
              onClick={() => {
                p.addEmail({
                  address: `${local.trim().toLowerCase().replace(/[^a-z0-9._-]/g, "")}@${domain}`,
                  domain,
                  quota: Number(quota),
                  password: pw,
                });
                setCreate(false);
                setLocal("");
              }}
            >
              Provision mailbox
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Address">
            <div className="flex items-center gap-2">
              <Input value={local} onChange={(e) => setLocal(e.target.value)} placeholder="hello" className="flex-1" autoFocus />
              <span className="text-fg-3">@</span>
              <Select ariaLabel="Mailbox domain" value={domain} onChange={setDomain} options={allowedDomains.map((d) => ({ value: d, label: d }))} className="w-52" />
            </div>
          </Field>
          <Field label="Password" right={<button type="button" className="text-xs text-accent hover:underline" onClick={() => setPw(randomPassword())}>Generate</button>}>
            <PasswordInput value={pw} onChange={setPw} autoComplete="new-password" />
            <StrengthMeter value={Math.min(4, pw.length >= 8 ? 1 : 0) + (pw.length >= 14 ? 1 : 0) + (/[A-Z]/.test(pw) && /[a-z]/.test(pw) ? 1 : 0) + (/[^A-Za-z0-9]/.test(pw) || /\d/.test(pw) ? 1 : 0)} />
          </Field>
          <Field label="Quota"><Select ariaLabel="Mailbox quota" value={quota} onChange={setQuota} options={[["512", "512 MB"], ["1024", "1 GB"], ["2048", "2 GB"], ["5120", "5 GB"], ["0", "Unlimited"]].map(([v, l]) => ({ value: v, label: l }))} /></Field>
        </div>
      </Modal>

      {/* 1-Click Gmail Connect Modal */}
      <Modal
        open={!!gmailMailbox}
        onClose={() => setGmailMailbox(null)}
        title={`1-Click Gmail Connect · ${gmailMailbox?.address || ""}`}
        description="Paste these credentials in Gmail → Settings → Accounts and Import."
        icon={KeyRound}
        size="lg"
        footer={<Button onClick={() => setGmailMailbox(null)}>Done</Button>}
      >
        {gmailMailbox && (
          <div className="space-y-4 text-xs">
            <div className="rounded-xl border border-line bg-field p-4 space-y-2.5">
              <p className="font-semibold text-fg">1. Check mail from other accounts (POP3 / IMAP)</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="flex items-center justify-between gap-2 rounded-lg border border-line px-3 py-2">
                  <div><p className="text-fg-3">Username</p><p className="font-mono text-fg">{gmailMailbox.address}</p></div>
                  <CopyButton text={gmailMailbox.address} size="sm" />
                </div>
                <div className="flex items-center justify-between gap-2 rounded-lg border border-line px-3 py-2">
                  <div><p className="text-fg-3">POP3 / IMAP Server</p><p className="font-mono text-fg">mail.{gmailMailbox.domain}</p></div>
                  <CopyButton text={`mail.${gmailMailbox.domain}`} size="sm" />
                </div>
                <div className="flex items-center justify-between gap-2 rounded-lg border border-line px-3 py-2">
                  <div><p className="text-fg-3">Fallback Server IP</p><p className="font-mono text-fg">{serverIp}</p></div>
                  <CopyButton text={serverIp} size="sm" />
                </div>
                <div className="rounded-lg border border-line px-3 py-2">
                  <p className="text-fg-3">Ports</p>
                  <p className="font-mono text-fg">POP3: 995 (SSL) · IMAP: 993 (SSL) / 143</p>
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-line bg-field p-4 space-y-2.5">
              <p className="font-semibold text-fg">2. Send mail as (Outbound SMTP)</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="flex items-center justify-between gap-2 rounded-lg border border-line px-3 py-2">
                  <div><p className="text-fg-3">SMTP Server</p><p className="font-mono text-fg">mail.{gmailMailbox.domain}</p></div>
                  <CopyButton text={`mail.${gmailMailbox.domain}`} size="sm" />
                </div>
                <div className="flex items-center justify-between gap-2 rounded-lg border border-line px-3 py-2">
                  <div><p className="text-fg-3">SMTP Username</p><p className="font-mono text-fg">{gmailMailbox.address}</p></div>
                  <CopyButton text={gmailMailbox.address} size="sm" />
                </div>
                <div className="rounded-lg border border-line px-3 py-2 sm:col-span-2">
                  <p className="text-fg-3">Port &amp; Encryption</p>
                  <p className="font-mono text-fg">Port 587 (Secured connection using TLS — recommended) or Port 465 (SSL)</p>
                </div>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Built-in Live Webmail Modal (Inbox / Sent / Compose) */}
      <Modal
        open={!!webmailBox}
        onClose={() => setWebmailBox(null)}
        title={`Webmail · ${webmailBox?.address || ""}`}
        description="Reads Maildir (/var/mail/vhosts) and sends via Postfix / SMTP Relay."
        icon={Mail}
        size="xl"
        footer={
          <>
            {mailStatus?.webmail === "snappymail" && mailStatus?.nginxWebmailRoute && (
              <Button variant="outline" icon={ExternalLink} onClick={() => window.open("/webmail/", "_blank", "noopener,noreferrer")}>
                Open SnappyMail
              </Button>
            )}
            <div className="flex-1" />
            <Button onClick={() => setWebmailBox(null)}>Close</Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2 border-b border-line pb-2">
            <div className="flex gap-2">
              <Button size="sm" variant={wmTab === "inbox" ? "primary" : "ghost"} onClick={() => setWmTab("inbox")}>
                Inbox &amp; Sent ({wmMessages.length})
              </Button>
              <Button size="sm" variant={wmTab === "compose" ? "primary" : "ghost"} icon={Send} onClick={() => setWmTab("compose")}>
                Compose Email
              </Button>
            </div>
            {webmailBox && (
              <Button size="sm" variant="outline" icon={RefreshCw} loading={wmLoading} onClick={() => void openBuiltInWebmail(webmailBox)}>
                Sync Maildir
              </Button>
            )}
          </div>

          {wmTab === "inbox" ? (
            <div className="grid gap-3 md:grid-cols-[260px_1fr] min-h-[260px]">
              <div className="rounded-xl border border-line bg-field divide-y divide-line overflow-y-auto max-h-80">
                {wmMessages.length === 0 ? (
                  <p className="p-4 text-xs text-fg-3 text-center">No messages in Maildir yet. Send a test email from Compose.</p>
                ) : (
                  wmMessages.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setWmSelected(m.id)}
                      className={`w-full text-left p-3 text-xs hover:bg-hover transition ${wmSelected === m.id ? "bg-accent/10" : ""}`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-semibold text-fg truncate">{m.subject}</span>
                        <Badge tone={m.folder === "Sent" ? "info" : "neutral"} className="text-[10px]">{m.folder}</Badge>
                      </div>
                      <p className="text-[11px] text-fg-3 truncate mt-0.5">{m.folder === "Sent" ? `To: ${m.to}` : `From: ${m.from}`}</p>
                    </button>
                  ))
                )}
              </div>
              <div className="rounded-xl border border-line bg-field p-4 text-xs overflow-y-auto max-h-80">
                {(() => {
                  const msg = wmMessages.find((m) => m.id === wmSelected) || wmMessages[0];
                  if (!msg) return <p className="text-fg-3">Select a message to read.</p>;
                  return (
                    <div className="space-y-2">
                      <p className="text-sm font-semibold text-fg">{msg.subject}</p>
                      <p className="text-fg-3">From: <span className="font-mono text-fg-2">{msg.from}</span> · To: <span className="font-mono text-fg-2">{msg.to}</span></p>
                      <pre className="pt-2 border-t border-line whitespace-pre-wrap font-sans text-fg-2 leading-relaxed">{msg.body}</pre>
                    </div>
                  );
                })()}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <Field label="Recipient (To)">
                <Input value={wmTo} onChange={(e) => setWmTo(e.target.value)} placeholder="recipient@gmail.com" className="font-mono text-xs" />
              </Field>
              <Field label="Subject">
                <Input value={wmSubject} onChange={(e) => setWmSubject(e.target.value)} placeholder="Test message from Horeki Mail" />
              </Field>
              <Field label="Message Body">
                <textarea
                  aria-label="Email message body"
                  rows={6}
                  value={wmBody}
                  onChange={(e) => setWmBody(e.target.value)}
                  className="w-full rounded-xl border border-line bg-field p-3 text-xs outline-none focus:border-accent/60"
                  placeholder="Hello from Horeki Mail..."
                />
              </Field>
              <Button icon={Send} loading={wmSending} disabled={!wmTo.trim() || !wmBody.trim()} onClick={() => void sendWebmailMessage()}>
                Send Email
              </Button>
            </div>
          )}
        </div>
      </Modal>

      {/* External SMTP Relay Modal */}
      <Modal
        open={relayOpen}
        onClose={() => !relayBusy && setRelayOpen(false)}
        title="External SMTP Relay (Postfix SASL)"
        description="Route outbound email through Brevo, Amazon SES, or Mailgun to prevent VPS IP blacklisting."
        icon={Send}
        size="md"
        footer={
          <>
            <Button variant="ghost" disabled={relayBusy} onClick={() => setRelayOpen(false)}>Cancel</Button>
            <Button icon={Save} loading={relayBusy} onClick={() => void handleSaveRelay()}>Save &amp; Reload Postfix</Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Relay Provider">
            <Select
              ariaLabel="SMTP Relay Provider"
              value={relayProvider}
              onChange={(v) => {
                setRelayProvider(v);
                if (RELAY_PRESETS[v]?.host) setRelayHost(RELAY_PRESETS[v].host);
                if (RELAY_PRESETS[v]?.port) setRelayPort(RELAY_PRESETS[v].port);
              }}
              options={Object.entries(RELAY_PRESETS).map(([k, v]) => ({ value: k, label: v.label }))}
            />
          </Field>
          {relayProvider !== "none" && (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="SMTP Host" className="sm:col-span-2">
                  <Input value={relayHost} onChange={(e) => setRelayHost(e.target.value)} placeholder="smtp-relay.brevo.com" className="font-mono text-xs" />
                </Field>
                <Field label="Port">
                  <Input value={relayPort} onChange={(e) => setRelayPort(e.target.value)} placeholder="587" className="font-mono text-xs" />
                </Field>
              </div>
              <Field label="Relay Username / Login">
                <Input value={relayUser} onChange={(e) => setRelayUser(e.target.value)} placeholder="user@domain.com or SMTP key ID" className="font-mono text-xs" />
              </Field>
              <Field label="Relay Password / API Key" hint={mailStatus?.relay?.passwordMask ? `Saved: ${mailStatus.relay.passwordMask} (leave blank to keep)` : undefined}>
                <PasswordInput value={relayPass} onChange={setRelayPass} placeholder="SMTP key / password" autoComplete="off" />
              </Field>
            </>
          )}
        </div>
      </Modal>

      <ConfirmModal open={!!del} onClose={() => setDel(null)} onConfirm={() => { if (del) { p.deleteEmail(del.id); p.toast(`${del.address} deleted`, "Removed from Dovecot & Postfix maps", "info"); } setDel(null); }} title={`Delete ${del?.address ?? "mailbox"}?`} description="Removes this virtual mailbox from Dovecot and Postfix." />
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
  const [cronLogs, setCronLogs] = useState<{ cmd: string; code: number; output: string } | null>(null);
  const exprOk = expr.trim().split(/\s+/).length === 5 && cmd.trim().length > 0;

  // Single source of truth is the store (GET/POST/PATCH/DELETE /api/crons).
  // The page previously kept its own mirror + fired requests with swallowed
  // errors, which made cron look like a frontend-only preview.
  const liveCrons = p.crons;
  const refreshCrons = () => p.refreshCrons();
  useEffect(() => { void refreshCrons(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const cronMeta = p.cronMeta;
  const cronBadge = !cronMeta
    ? { tone: "neutral" as const, label: "Checking cron service…" }
    : cronMeta.running && cronMeta.synced
      ? { tone: "ok" as const, label: "Cron daemon running · /etc/cron.d/horeki-jobs" }
      : cronMeta.installed
        ? { tone: "warn" as const, label: "Cron installed but daemon not running — jobs won't fire" }
        : { tone: "bad" as const, label: "Cron service not installed (apt-get install -y cron)" };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Server"
        title="Cron Jobs"
        subtitle="Real server cron scheduler synced to /etc/cron.d/horeki-jobs with instant bash execution & exit-code logs."
        actions={
          <div className="flex items-center gap-2">
            <Badge tone={cronBadge.tone} dot>{cronBadge.label}</Badge>
            <Button variant="outline" size="sm" icon={RefreshCw} onClick={() => void refreshCrons()}>Refresh</Button>
            <Button icon={Plus} onClick={() => setCreate(true)}>Add cron job</Button>
          </div>
        }
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Scheduled Jobs" value={liveCrons.length} sub={`${liveCrons.filter((c) => c.status === "active").length} active`} icon={Clock} tone="accent" className="anim-fade-up" />
        <Stat label="Host Crontab" value={cronMeta ? (cronMeta.synced ? "Synced" : "Not synced") : "…"} sub={cronMeta?.running ? "/etc/cron.d/horeki-jobs · daemon running" : cronMeta?.installed ? "/etc/cron.d/horeki-jobs · daemon stopped" : "cron package missing on host"} icon={Activity} tone={cronMeta?.running && cronMeta?.synced ? "ok" : "warn"} className="anim-fade-up" style={{ animationDelay: "60ms" }} />
        <Stat label="Executed" value={liveCrons.filter((c) => c.lastRun && c.lastRun !== "never").length} sub="with run history" icon={Clock} tone="info" className="anim-fade-up" style={{ animationDelay: "120ms" }} />
        <Stat label="Runner" value="Bash" sub="Live exit code & stdout" icon={RotateCcw} tone="ok" className="anim-fade-up" style={{ animationDelay: "180ms" }} />
      </div>
      <Card className="anim-fade-up">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px]">
            <thead><tr><Th>Schedule</Th><Th>Command</Th><Th>Last run</Th><Th>Notify</Th><Th>Status</Th><Th className="text-right">Actions</Th></tr></thead>
            <tbody>
              {liveCrons.map((c) => (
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
                            setCronLogs({ cmd: c.command, code: r.exitCode, output: (r.stdout || r.stderr || "(no output)").trim() });
                            p.toast(r.ok ? "Cron executed (exit 0)" : `Exited (${r.exitCode})`, (r.stdout || r.stderr || "Done").slice(0, 140), r.ok ? "ok" : "warn");
                            await refreshCrons();
                          } catch (err: any) {
                            p.toast("Run failed", err.message, "bad");
                          }
                        }}
                      >
                        Run now
                      </Button>
                      <IconBtn icon={c.status === "active" ? Pause : Play} label={c.status === "active" ? "Pause" : "Resume"} className="h-8 w-8" onClick={() => { p.updateCron(c.id, { status: c.status === "active" ? "paused" : "active" }); }} />
                      <IconBtn icon={Trash2} label="Delete" className="h-8 w-8 hover:text-bad" onClick={() => setDel(c)} />
                    </div>
                  </Td>
                </tr>
              ))}
              {liveCrons.length === 0 && (
                <tr>
                  <Td colSpan={6} className="text-center text-xs text-fg-3 py-8">No cron jobs scheduled yet — click Add cron job to sync to /etc/cron.d/horeki-jobs.</Td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
      <Modal open={create} onClose={() => setCreate(false)} title="Add cron job" description="Synced to /etc/cron.d/horeki-jobs on the server." icon={Clock} footer={<><Button variant="ghost" onClick={() => setCreate(false)}>Cancel</Button><Button icon={Check} disabled={!exprOk} onClick={() => { p.addCron({ expr: expr.trim(), schedule: sched === "Custom…" ? expr.trim() : sched, command: cmd.trim(), notify }); p.toast("Cron job saved", "Synced to /etc/cron.d/horeki-jobs", "ok"); setCreate(false); setCmd(""); }}>Save job</Button></>}>
        <div className="space-y-4">
          <Field label="Schedule"><Select ariaLabel="Cron schedule preset" value={sched} onChange={(v) => { setSched(v); const s = SCHEDULES.find((x) => x.label === v); if (s && s.expr) setExpr(s.expr); }} options={SCHEDULES.map((s) => ({ value: s.label, label: s.label }))} /></Field>
          <Field label="Cron expression" hint="minute · hour · day · month · weekday (UTC)"><Input value={expr} onChange={(e) => { setExpr(e.target.value); setSched("Custom…"); }} className="font-mono" /></Field>
          <Field label="Command"><textarea value={cmd} onChange={(e) => setCmd(e.target.value)} rows={3} className="w-full rounded-xl border border-line bg-field px-3 py-2 text-xs font-mono text-fg outline-none focus:border-accent/60 resize-y" placeholder="/usr/bin/php /path/to/script.php" /></Field>
          <Toggle size="sm" checked={notify} onChange={setNotify} label="Log execution failures" description="Records non-zero exits in execution history" />
        </div>
      </Modal>
      <Modal open={!!cronLogs} onClose={() => setCronLogs(null)} title={`Cron Output (exit ${cronLogs?.code ?? 0})`} description={cronLogs?.cmd} icon={Clock} size="md" footer={<Button onClick={() => setCronLogs(null)}>Close</Button>}>
        <pre className="rounded-xl border border-line bg-[#0b0f17] p-3 text-xs font-mono text-[#d7deeb] max-h-64 overflow-auto whitespace-pre-wrap">{cronLogs?.output}</pre>
      </Modal>
      <ConfirmModal open={!!del} onClose={() => setDel(null)} onConfirm={() => { if (del) p.deleteCron(del.id); setDel(null); p.toast("Cron job deleted", "Removed from /etc/cron.d/horeki-jobs", "info"); }} title="Delete this cron job?" description={del?.command} />
    </div>
  );
}

/* ════════════════════════ Backups (Local + Remote Cloud via rclone) ════════════════════════ */
interface RemoteCfgSummary {
  configured: boolean;
  provider: string;
  bucketPath: string;
  region?: string;
  endpoint?: string;
  accountLabel?: string;
}

export function BackupsPage() {
  const p = usePanel();
  const isSubuser = p.user.role === "subuser";
  const [create, setCreate] = useState(false);
  const [creating, setCreating] = useState(false);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [type, setType] = useState<Backup["type"]>("full");
  const [uploadRemote, setUploadRemote] = useState(false);
  const [sched, setSched] = useState({ daily: false, weekly: true, monthly: false, retentionDays: 14, uploadRemote: true });
  const [rcloneInfo, setRcloneInfo] = useState<{ installed: boolean; version: string }>({ installed: false, version: "" });
  const [remoteCfg, setRemoteCfg] = useState<RemoteCfgSummary>({ configured: false, provider: "none", bucketPath: "" });
  const [installingRclone, setInstallingRclone] = useState(false);

  const [remoteOpen, setRemoteOpen] = useState(false);
  const [remProvider, setRemProvider] = useState<"none" | "s3" | "b2" | "gdrive">("s3");
  const [remBucket, setRemBucket] = useState("");
  const [remS3Key, setRemS3Key] = useState("");
  const [remS3Secret, setRemS3Secret] = useState("");
  const [remS3Region, setRemS3Region] = useState("us-east-1");
  const [remS3Endpoint, setRemS3Endpoint] = useState("");
  const [remB2Acc, setRemB2Acc] = useState("");
  const [remB2Key, setRemB2Key] = useState("");
  const [remGdriveToken, setRemGdriveToken] = useState("");
  const [remGdriveFolder, setRemGdriveFolder] = useState("");
  const [savingRemote, setSavingRemote] = useState(false);
  const [testingRemote, setTestingRemote] = useState(false);

  const loadBackupMeta = async () => {
    try {
      const res = await apiFetch<{
        schedule?: { daily: boolean; weekly: boolean; monthly: boolean; retentionDays: number; uploadRemote?: boolean };
        rclone?: { installed: boolean; version: string };
        remoteConfig?: RemoteCfgSummary;
      }>("/api/backups");
      if (res.schedule) setSched({ uploadRemote: true, ...res.schedule });
      if (res.rclone) setRcloneInfo(res.rclone);
      if (res.remoteConfig) {
        setRemoteCfg(res.remoteConfig);
        if (res.remoteConfig.configured) {
          setRemProvider(res.remoteConfig.provider as "s3" | "b2" | "gdrive");
          setRemBucket(res.remoteConfig.bucketPath || "");
          setRemS3Region(res.remoteConfig.region || "us-east-1");
          setRemS3Endpoint(res.remoteConfig.endpoint || "");
        }
      }
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    if (p.params.create) setCreate(true);
    void loadBackupMeta();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.params]);

  const saveSched = async (next: typeof sched) => {
    setSched(next);
    try {
      await apiFetch("/api/backups/schedule", { method: "PUT", body: JSON.stringify(next) });
      p.toast("Backup schedule updated", "Synced to /etc/cron.d/horeki-backups", "ok");
    } catch (e: any) {
      p.toast("Schedule update failed", e.message, "bad");
    }
  };

  const installRclone = async () => {
    setInstallingRclone(true);
    try {
      const res = await apiFetch<{ rclone: { installed: boolean; version: string } }>("/api/backups/install-rclone", { method: "POST" });
      if (res.rclone) setRcloneInfo(res.rclone);
      p.toast("rclone installed", res.rclone?.version || "Remote cloud backups ready", "ok");
    } catch (e: any) {
      p.toast("Install failed", e.message, "bad");
    } finally {
      setInstallingRclone(false);
    }
  };

  const saveRemoteConfig = async () => {
    setSavingRemote(true);
    try {
      const res = await apiFetch<{ remoteConfig: RemoteCfgSummary }>("/api/backups/remote", {
        method: "PUT",
        body: JSON.stringify({
          provider: remProvider,
          bucketPath: remBucket.trim(),
          accessKeyId: remS3Key.trim() || undefined,
          secretAccessKey: remS3Secret.trim() || undefined,
          region: remS3Region.trim() || undefined,
          endpoint: remS3Endpoint.trim() || undefined,
          accountId: remB2Acc.trim() || undefined,
          applicationKey: remB2Key.trim() || undefined,
          tokenJson: remGdriveToken.trim() || undefined,
          rootFolderId: remGdriveFolder.trim() || undefined,
        }),
      });
      setRemoteCfg(res.remoteConfig);
      setRemS3Secret("");
      setRemB2Key("");
      setRemGdriveToken("");
      p.toast("Remote storage saved", remProvider === "none" ? "Remote backups disabled" : `${remProvider.toUpperCase()} rclone config written (0600)`, "ok");
      setRemoteOpen(false);
    } catch (e: any) {
      p.toast("Remote config failed", e.message, "bad");
    } finally {
      setSavingRemote(false);
    }
  };

  const testRemoteConnection = async () => {
    setTestingRemote(true);
    try {
      const res = await apiFetch<{ message: string }>("/api/backups/remote/test", { method: "POST" });
      p.toast("Remote connection OK", res.message, "ok");
    } catch (e: any) {
      p.toast("Remote test failed", e.message, "bad");
    } finally {
      setTestingRemote(false);
    }
  };

  const createBackup = async () => {
    setCreating(true);
    try {
      await apiFetch("/api/backups", { method: "POST", body: JSON.stringify({ type, uploadRemote }) });
      await p.refreshBackups();
      p.toast("Backup created", uploadRemote ? `.tar.gz archived & uploaded via rclone` : `Real .tar.gz ${type} snapshot saved on server`, "ok");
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
      p.toast("Restore complete", `${b.name} safely extracted & restored`, "ok");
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
        title="Backups & Remote Cloud Sync"
        subtitle={
          isSubuser
            ? "Scoped snapshots of your private workspace & databases with automated rclone uploads (S3 / Backblaze B2 / Google Drive) and 1-Click Restore."
            : "Real compressed .tar.gz snapshots with automated rclone remote uploads (S3 / Backblaze B2 / Google Drive) and 1-Click Restore."
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={rcloneInfo.installed ? "ok" : "warn"} dot>
              {rcloneInfo.installed ? rcloneInfo.version : "rclone not installed"}
            </Badge>
            {!isSubuser && !rcloneInfo.installed && (
              <Button variant="outline" size="sm" icon={Download} loading={installingRclone} onClick={() => void installRclone()}>
                Install rclone
              </Button>
            )}
            <Button variant="outline" size="sm" icon={Globe} onClick={() => setRemoteOpen(true)}>
              {remoteCfg.configured ? `Remote: ${remoteCfg.provider.toUpperCase()}` : "Setup Remote Storage"}
            </Button>
            <Button icon={Plus} onClick={() => setCreate(true)}>Create backup</Button>
          </div>
        }
      />
      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2 anim-fade-up">
          <CardHeader title="Snapshots" subtitle={`${p.backups.length} archive(s) · scoped local + cloud`} icon={Archive} />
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
              <Toggle size="sm" checked={sched.uploadRemote} onChange={(v) => void saveSched({ ...sched, uploadRemote: v })} label="Upload to Remote Cloud" description="Push scheduled snapshots via rclone" className="px-4" />
            </div>
            <Field label="Retention (days)">
              <Select ariaLabel="Backup retention days" value={String(sched.retentionDays)} onChange={(v) => void saveSched({ ...sched, retentionDays: Number(v) })} options={["7", "14", "30", "90"].map((r) => ({ value: r, label: `${r} days` }))} />
            </Field>
            <div className="rounded-xl border border-line bg-field px-4 py-1">
              <KV k="Local Storage" v="/opt/horeki/data/backups" mono />
              <KV k="Remote Cloud" v={remoteCfg.configured ? `${remoteCfg.provider.toUpperCase()} (${remoteCfg.bucketPath || "root"})` : "Not configured"} />
              <KV k="Format" v="gzipped tar (.tar.gz)" />
            </div>
          </div>
        </Card>
      </div>

      {/* Create Backup Modal */}
      <Modal
        open={create}
        onClose={() => setCreate(false)}
        title="Create backup snapshot"
        description={isSubuser ? "Archives your private workspace files & scoped databases." : "Generates a compressed .tar.gz archive on disk."}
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
                title={t === "full" ? (isSubuser ? "Full tenant" : "Full server") : t === "database" ? "Databases" : "Workspace files"}
                description={t === "full" ? "Workspace files + scoped databases" : t === "database" ? "Database snapshots" : "Document roots"}
              />
            ))}
          </div>
          <Toggle
            size="sm"
            checked={uploadRemote}
            disabled={!remoteCfg.configured || !rcloneInfo.installed}
            onChange={setUploadRemote}
            label={`Also upload to ${remoteCfg.configured ? remoteCfg.provider.toUpperCase() : "Remote Cloud"}`}
            description={!remoteCfg.configured ? "Configure Remote Storage first" : "Pushes archive via rclone copyto"}
          />
        </div>
      </Modal>

      {/* Remote Cloud Storage Modal (S3 / B2 / Google Drive) */}
      <Modal
        open={remoteOpen}
        onClose={() => !savingRemote && setRemoteOpen(false)}
        title="Remote Cloud Backup Storage (rclone)"
        description="Configure S3, Backblaze B2, or Google Drive for automated off-site backups."
        icon={Globe}
        size="md"
        footer={
          <>
            <Button variant="ghost" disabled={savingRemote} onClick={() => setRemoteOpen(false)}>Cancel</Button>
            {remoteCfg.configured && (
              <Button variant="outline" loading={testingRemote} onClick={() => void testRemoteConnection()}>
                Test Connection
              </Button>
            )}
            <Button icon={Save} loading={savingRemote} onClick={() => void saveRemoteConfig()}>
              Save Remote
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Cloud Provider">
            <Select
              ariaLabel="Remote backup provider"
              value={remProvider}
              onChange={(v) => setRemProvider(v as "none" | "s3" | "b2" | "gdrive")}
              options={[
                { value: "s3", label: "Amazon S3 / S3-Compatible (MinIO, Wasabi, R2)" },
                { value: "b2", label: "Backblaze B2" },
                { value: "gdrive", label: "Google Drive (rclone OAuth token)" },
                { value: "none", label: "Disabled (Local only)" },
              ]}
            />
          </Field>

          {remProvider !== "none" && (
            <Field label={remProvider === "gdrive" ? "Subfolder Path (optional)" : "Bucket / Path"} hint={remProvider === "gdrive" ? "Optional folder inside Drive" : "e.g. my-horeki-backups/tenants"}>
              <Input value={remBucket} onChange={(e) => setRemBucket(e.target.value)} placeholder={remProvider === "gdrive" ? "horeki-backups" : "my-bucket/horeki"} className="font-mono text-xs" />
            </Field>
          )}

          {remProvider === "s3" && (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Access Key ID"><Input value={remS3Key} onChange={(e) => setRemS3Key(e.target.value)} placeholder="AKIA..." className="font-mono text-xs" /></Field>
                <Field label="Secret Access Key"><PasswordInput value={remS3Secret} onChange={setRemS3Secret} placeholder="Leave blank to keep existing" autoComplete="off" /></Field>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Region"><Input value={remS3Region} onChange={(e) => setRemS3Region(e.target.value)} placeholder="us-east-1" className="font-mono text-xs" /></Field>
                <Field label="Custom Endpoint (optional)"><Input value={remS3Endpoint} onChange={(e) => setRemS3Endpoint(e.target.value)} placeholder="https://s3.us-west-002.backblazeb2.com" className="font-mono text-xs" /></Field>
              </div>
            </div>
          )}

          {remProvider === "b2" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="B2 Account ID / Key ID"><Input value={remB2Acc} onChange={(e) => setRemB2Acc(e.target.value)} placeholder="00123456789abcdef" className="font-mono text-xs" /></Field>
              <Field label="Application Key"><PasswordInput value={remB2Key} onChange={setRemB2Key} placeholder="Leave blank to keep existing" autoComplete="off" /></Field>
            </div>
          )}

          {remProvider === "gdrive" && (
            <div className="space-y-3">
              <Field label="Google Drive Folder ID (optional)"><Input value={remGdriveFolder} onChange={(e) => setRemGdriveFolder(e.target.value)} placeholder="1A2B3C..." className="font-mono text-xs" /></Field>
              <Field label="rclone OAuth Token JSON" hint='Paste output of `rclone authorize "drive"` (stored with chmod 0600 on server).'>
                <textarea
                  aria-label="Google Drive OAuth Token JSON"
                  rows={3}
                  value={remGdriveToken}
                  onChange={(e) => setRemGdriveToken(e.target.value)}
                  placeholder='{"access_token":"...","token_type":"Bearer","refresh_token":"...","expiry":"..."}'
                  className="w-full rounded-xl border border-line bg-field p-3 text-xs font-mono outline-none focus:border-accent/60"
                />
              </Field>
            </div>
          )}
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

  const [billingKeys, setBillingKeys] = useState<Array<{ id: string; name: string; prefix: string; createdAt: string; lastUsedAt: string | null }>>([]);
  const [billingKeyName, setBillingKeyName] = useState("");
  const [newPlainBillingKey, setNewPlainBillingKey] = useState<string | null>(null);
  const [billingKeyBusy, setBillingKeyBusy] = useState(false);

  const loadSessions = async () => {
    try {
      const res = await apiFetch<{ sessions: SessionInfo[] }>("/api/auth/sessions");
      setSessions(res.sessions || []);
    } catch {
      /* ignore */
    }
  };

  const loadBillingKeys = async () => {
    try {
      const res = await apiFetch<{ keys: Array<{ id: string; name: string; prefix: string; createdAt: string; lastUsedAt: string | null }> }>("/api/billing/keys");
      setBillingKeys(res.keys || []);
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    if (tab === "security") loadSessions();
    if (tab === "api") loadBillingKeys();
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
                      <Badge tone="neutral">Coming Soon</Badge>
                    </div>
                    <p className="text-xs text-fg-3 mt-0.5">Server-side TOTP verification is not yet implemented.</p>
                  </div>
                  <Toggle checked={false} disabled onChange={() => {}} />
                </div>

                <div className="px-4 py-3 flex items-center justify-between gap-4">
                  <div>
                    <div className="flex items-center gap-2">
                      <p className="text-sm text-fg">IP allow-list</p>
                      <Badge tone="neutral">Coming Soon</Badge>
                    </div>
                    <p className="text-xs text-fg-3 mt-0.5">Server-side login IP filtering is not yet enforced.</p>
                  </div>
                  <Button size="sm" variant="outline" disabled>Configure</Button>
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
            <div className="anim-fade-in max-w-3xl space-y-6">
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-base font-semibold text-fg">Billing Auto-Provisioning API Keys</h2>
                    <p className="text-xs text-fg-3 mt-0.5">
                      Authenticate FOSSBilling, Paymenter, or WHMCS via <span className="font-mono text-fg-2">X-Horeki-Api-Key</span> header.
                    </p>
                  </div>
                  <Badge tone="ok" dot>v1 Ready</Badge>
                </div>

                <div className="flex gap-2">
                  <Input
                    value={billingKeyName}
                    onChange={(e) => setBillingKeyName(e.target.value)}
                    placeholder="FOSSBilling Production / Paymenter"
                    className="flex-1"
                  />
                  <Button
                    icon={Plus}
                    loading={billingKeyBusy}
                    disabled={!billingKeyName.trim()}
                    onClick={async () => {
                      setBillingKeyBusy(true);
                      try {
                        const res = await apiFetch<{ plainKey: string }>("/api/billing/keys", {
                          method: "POST",
                          body: JSON.stringify({ name: billingKeyName.trim() }),
                        });
                        setNewPlainBillingKey(res.plainKey);
                        setBillingKeyName("");
                        p.toast("Billing API key created", "Copy it now — shown only once", "ok");
                        await loadBillingKeys();
                      } catch (err: any) {
                        p.toast("Key generation failed", err?.message || "Error", "bad");
                      } finally {
                        setBillingKeyBusy(false);
                      }
                    }}
                  >
                    Generate Billing Key
                  </Button>
                </div>

                {newPlainBillingKey && (
                  <div className="rounded-xl border border-ok/40 bg-ok/8 p-3 space-y-2">
                    <p className="text-xs font-medium text-ok">Copy your Billing API Key now (shown once):</p>
                    <div className="flex items-center gap-2">
                      <code className="flex-1 font-mono text-xs text-fg break-all">{newPlainBillingKey}</code>
                      <CopyButton text={newPlainBillingKey} size="sm" />
                    </div>
                  </div>
                )}

                <ul className="space-y-2">
                  {billingKeys.map((k) => (
                    <li key={k.id} className="flex items-center gap-3 rounded-xl border border-line bg-field p-3">
                      <KeyRound className="h-4 w-4 text-accent" />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm text-fg truncate">{k.name}</p>
                        <p className="text-[11px] font-mono text-fg-3">
                          {k.prefix} · {k.lastUsedAt ? `last used ${relTime(k.lastUsedAt)}` : "never used"}
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-bad"
                        onClick={async () => {
                          await apiFetch(`/api/billing/keys/${encodeURIComponent(k.id)}`, { method: "DELETE" });
                          p.toast("Billing key revoked", k.name, "warn");
                          await loadBillingKeys();
                        }}
                      >
                        Revoke
                      </Button>
                    </li>
                  ))}
                  {billingKeys.length === 0 && (
                    <li className="text-xs text-fg-3 py-2">No Billing API keys generated yet.</li>
                  )}
                </ul>
              </div>

              {/* FOSSBilling / Paymenter / WHMCS Webhook Docs Card */}
              <div className="rounded-xl border border-line bg-field p-4 space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <p className="font-semibold text-fg">FOSSBilling / Paymenter / WHMCS Integration Reference</p>
                  <Badge tone="neutral">Header: X-Horeki-Api-Key</Badge>
                </div>
                <div className="grid gap-1.5 font-mono text-[11px] text-fg-2">
                  <div><span className="text-ok">POST</span> /api/v1/billing/provision — Create tenant, Linux sandbox, cgroup quotas, domain &amp; DB</div>
                  <div><span className="text-warn">POST</span> /api/v1/billing/suspend — Suspend tenant login &amp; Nginx vhosts</div>
                  <div><span className="text-ok">POST</span> /api/v1/billing/unsuspend — Restore tenant login &amp; Nginx vhosts</div>
                  <div><span className="text-info">POST</span> /api/v1/billing/upgrade — Update quotas &amp; refresh live cgroups</div>
                  <div><span className="text-bad">DELETE</span> /api/v1/billing/terminate — Archive backup &amp; delete tenant</div>
                </div>
                <pre className="rounded-lg bg-[#0b0f17] p-3 text-[11px] font-mono text-[#d7deeb] overflow-x-auto">
{`curl -X POST ${typeof window !== "undefined" ? window.location.origin : "https://your-panel"}/api/v1/billing/provision \\
  -H "Content-Type: application/json" \\
  -H "X-Horeki-Api-Key: hkb_..." \\
  -d '{"username":"client01","email":"client@example.com","domain":"client01.com","quotas":{"cpuPct":50,"ramMB":1024,"diskMB":10240}}'`}
                </pre>
              </div>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

export { Globe, HardDrive, MemoryStick, Database };
