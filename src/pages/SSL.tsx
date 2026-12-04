import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle, ArrowUpRight, Check, Copy, FileKey, Globe, KeyRound, Lock, Network, RefreshCw, RotateCcw,
  ShieldCheck, ShieldOff, Sparkles, Terminal, Trash2, X,
} from "lucide-react";
import { usePanel } from "../store";
import { fmtDate } from "../data/mock";
import type { SslCertificate, SslEnvironment, SslMode, SslRunResult, SslStatus } from "../types";
import { apiFetch } from "../utils/api";
import { Badge, Button, Card, CardHeader, ConfirmModal, CopyButton, Drawer, EmptyState, Field, IconBtn, Input, KV, Modal, PageHeader, Progress, RadioCard, Stat, Td, Th, type Tone } from "../components/ui";

/* ─────────────── helpers ─────────────── */

const statusTone = (s: SslStatus): Tone => (s === "active" ? "ok" : s === "expiring" ? "warn" : s === "expired" ? "bad" : "neutral");

const modeLabel = (m: SslMode) =>
  m === "production" ? "Let's Encrypt Production" : m === "staging" ? "Let's Encrypt Staging" : "Local Self-Signed";

const DOMAIN_HINT = "Letters, digits, dots and hyphens only — no scheme, port or path.";

/** Browser-side mirror of the server rule, used only for instant feedback. */
const looksLikeDomain = (v: string) => /^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(v.trim()) && !v.includes("..");

const sinceLabel = (iso: string | null) => {
  if (!iso) return "never";
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
};

/* ─────────────── output log ─────────────── */

function OutputLog({ result, running }: { result: SslRunResult | null; running: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [result, running]);

  if (!result && !running) return null;
  const ok = result?.ok !== false && !result?.error;
  const lines = result?.log ?? [];

  return (
    <div className="rounded-xl border border-line bg-field overflow-hidden anim-fade-in">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-line">
        <Terminal className="h-3.5 w-3.5 text-accent shrink-0" />
        <p className="text-xs font-medium text-fg-2 flex-1 truncate">
          {running ? "Running…" : ok ? "Command output" : "Command failed"}
        </p>
        {!running && result && (
          <Badge tone={ok ? "ok" : "bad"}>{result.certbotExit !== undefined ? `exit ${result.certbotExit}` : ok ? "success" : "error"}</Badge>
        )}
        {running && <Badge tone="accent" dot pulse>live</Badge>}
      </div>

      {result?.command && (
        <div className="flex items-start gap-2 px-3 py-2 border-b border-line">
          <code className="flex-1 text-[11px] font-mono text-fg-2 break-all leading-relaxed">{result.command}</code>
          <CopyButton text={result.command} size="sm" label="Copy" />
        </div>
      )}

      {result?.error && (
        <div className="flex items-start gap-2 px-3 py-2 bg-bad/8 border-b border-bad/25">
          <X className="h-3.5 w-3.5 text-bad mt-0.5 shrink-0" />
          <p className="text-[11.5px] text-bad leading-relaxed break-words">{result.error}</p>
        </div>
      )}

      {!!result?.hints?.length && (
        <ul className="px-3 py-2 space-y-1 border-b border-line bg-warn/6">
          {result.hints.map((h) => (
            <li key={h} className="flex items-start gap-2 text-[11px] text-fg-2 leading-snug">
              <AlertTriangle className="h-3 w-3 text-warn mt-0.5 shrink-0" />
              <span>{h}</span>
            </li>
          ))}
        </ul>
      )}

      {!!result?.steps?.length && (
        <ol className="px-3 py-2 space-y-0.5 border-b border-line">
          {result.steps.map((s3, i) => (
            <li key={`${s3}-${i}`} className="flex items-center gap-2 text-[11px] text-fg-2">
              <Check className="h-3 w-3 text-ok shrink-0" />
              <span className="font-mono break-all">{s3}</span>
            </li>
          ))}
        </ol>
      )}

      <div ref={ref} className="max-h-56 overflow-y-auto px-3 py-2 bg-[#0b0f17]">
        {lines.length === 0 && !running && <p className="text-[11px] text-[#5d6b80]">No output.</p>}
        {lines.map((line, i) => (
          <p
            key={i}
            className={`whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed ${
              /error|fail|denied|invalid|refused/i.test(line) ? "text-bad" : /warn/i.test(line) ? "text-warn" : "text-[#aab4c6]"
            }`}
          >
            {line}
          </p>
        ))}
        {running && <p className="font-mono text-[11px] text-[#5d6b80] animate-pulse">▌</p>}
      </div>

      {result?.warning && (
        <p className="px-3 py-2 text-[11px] text-warn bg-warn/8 border-t border-warn/25 leading-snug">{result.warning}</p>
      )}
      {result?.note && <p className="px-3 py-2 text-[11px] text-fg-3 border-t border-line leading-snug">{result.note}</p>}
      {result?.stagingNote && <p className="px-3 py-2 text-[11px] text-info bg-info/8 border-t border-info/25 leading-snug">{result.stagingNote}</p>}
    </div>
  );
}

/* ═══════════════════════════ page ═══════════════════════════ */

export function SSL() {
  const p = usePanel();
  const [env, setEnv] = useState<SslEnvironment | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [issueOpen, setIssueOpen] = useState(false);
  const [presetDomain, setPresetDomain] = useState<string | undefined>();
  const [selected, setSelected] = useState<string | null>(null);
  const [revoke, setRevoke] = useState<SslCertificate | null>(null);
  const [busy, setBusy] = useState<{ kind: "renew" | "delete"; domain: string } | null>(null);
  const [renewAllBusy, setRenewAllBusy] = useState(false);
  const [last, setLast] = useState<SslRunResult | null>(null);
  const [showLog, setShowLog] = useState(false);

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const data = await apiFetch<SslEnvironment>("/api/ssl");
        setEnv(data);
        setLoadError(null);
      } catch (err: any) {
        setLoadError(err.message || "Could not read certificate state");
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (p.params.issue) {
      setPresetDomain(typeof p.params.domain === "string" ? p.params.domain : undefined);
      setIssueOpen(true);
    }
  }, [p.params]);

  const refresh = () => load(true);

  const renew = async (domain?: string) => {
    if (domain) setBusy({ kind: "renew", domain });
    else setRenewAllBusy(true);
    setLast(null);
    setShowLog(true);
    try {
      const res = await apiFetch<SslRunResult>("/api/ssl/renew", {
        method: "POST",
        body: JSON.stringify(domain ? { domain } : {}),
      });
      setLast(res);
      if (res.ok) {
        p.addActivity(domain ? `Certificate for ${domain} renewed` : "All certificates renewed", "ok");
        p.toast(domain ? `${domain} renewed` : "Renewal finished", res.notDue ? "Nothing was due — certbot renews 30 days before expiry" : "nginx reloaded", "ok");
      } else {
        p.toast("Renew failed", res.error, "bad");
      }
      await refresh();
    } catch (err: any) {
      setLast({ error: err.message, ok: false });
      p.toast("Renew failed", err.message, "bad");
    } finally {
      setBusy(null);
      setRenewAllBusy(false);
    }
  };

  const toggleAutoRenew = async (cert: SslCertificate) => {
    // certbot owns automatic renewal; the switch reflects the renewal config.
    p.toast(
      "Automatic renewal is managed by certbot",
      cert.autoRenew ? "Renewal is scheduled by certbot.timer / cron. Disable it with: sudo systemctl disable --now certbot.timer" : "No certbot renewal config found for this domain — re-issue it to enable auto-renewal.",
      "info"
    );
  };

  const confirmDelete = async () => {
    if (!revoke) return;
    const domain = revoke.domain;
    setBusy({ kind: "delete", domain });
    setLast(null);
    setShowLog(true);
    try {
      const res = await apiFetch<SslRunResult>(`/api/ssl/${encodeURIComponent(domain)}`, { method: "DELETE" });
      setLast(res);
      p.addActivity(`Certificate for ${domain} deleted`, "warn");
      p.toast(`${domain} certificate deleted`, res.note || "The domain keeps serving HTTP", "info");
      await refresh();
    } catch (err: any) {
      setLast({ error: err.message, ok: false });
      p.toast("Delete failed", err.message, "bad");
    } finally {
      setBusy(null);
      setRevoke(null);
    }
  };

  const certs = env?.certificates ?? [];
  const summary = env?.summary;
  const nat = env?.nat;
  const certbotMissing = env ? !env.tools.certbot : false;
  const selectedCert = certs.find((c) => c.domain === selected) ?? null;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Security"
        title="SSL / TLS"
        subtitle="Certificates read live from /etc/letsencrypt and /etc/ssl/horeki — issue, renew and delete through certbot or OpenSSL."
        actions={
          <div className="flex items-center gap-2">
            <Button variant="outline" icon={RefreshCw} onClick={() => load()} loading={loading}>
              Rescan
            </Button>
            <Button icon={ShieldCheck} onClick={() => { setPresetDomain(undefined); setIssueOpen(true); }}>
              Issue certificate
            </Button>
          </div>
        }
      />

      {/* NAT / private-IP banner */}
      {nat?.private && (
        <div className="rounded-2xl border border-warn/35 bg-warn/8 p-4 flex items-start gap-3 anim-fade-up">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-warn/15 text-warn">
            <Network className="h-4.5 w-4.5" />
          </span>
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-semibold text-fg">This server is behind a private / NAT address</p>
              <Badge tone="warn">{nat.ip}</Badge>
            </div>
            {nat.notes.map((n) => (
              <p key={n} className="text-[11.5px] text-fg-2 leading-relaxed">{n}</p>
            ))}
            <div className="flex flex-wrap gap-2 pt-1">
              <Button size="sm" variant="outline" icon={Lock} onClick={() => { setPresetDomain(undefined); setIssueOpen(true); }}>
                Use self-signed mode
              </Button>
              <CopyButton
                size="sm"
                label="Copy port-forward command"
                text={`sudo iptables -t nat -A PREROUTING -p tcp --dport 80 -j DNAT --to-destination ${nat.ip}:80\nsudo iptables -t nat -A PREROUTING -p tcp --dport 443 -j DNAT --to-destination ${nat.ip}:443`}
              />
            </div>
          </div>
        </div>
      )}

      {loadError && (
        <div className="rounded-xl border border-bad/35 bg-bad/8 px-4 py-3 flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 text-bad mt-0.5 shrink-0" />
          <div className="flex-1">
            <p className="text-sm font-medium text-fg">Could not load certificates</p>
            <p className="text-[11.5px] text-fg-2 mt-0.5">{loadError}</p>
          </div>
          <Button size="sm" variant="outline" onClick={() => load()}>Retry</Button>
        </div>
      )}

      {/* tools */}
      {env && (
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={env.tools.certbot ? "ok" : "bad"} dot>{env.tools.certbot ? `certbot ${env.tools.certbotVersion ?? "installed"}` : "certbot missing"}</Badge>
          <Badge tone={env.tools.openssl ? "ok" : "bad"} dot>{env.tools.openssl ? "openssl ready" : "openssl missing"}</Badge>
          <Badge tone={env.tools.nginx ? (env.tools.nginxActive ? "ok" : "warn") : "neutral"} dot>
            {env.tools.nginx ? (env.tools.nginxActive ? "nginx running" : "nginx stopped") : "nginx not installed"}
          </Badge>
          <Badge tone={env.scheduled.timer || env.scheduled.cron ? "ok" : "warn"}>
            {env.scheduled.timer ? "certbot.timer" : env.scheduled.cron ? "certbot cron" : "no auto-renew timer"}
          </Badge>
          <Badge tone={env.scheduled.renewalHook ? "ok" : "neutral"}>{env.scheduled.renewalHook ? "reload hook installed" : "no reload hook"}</Badge>
          <span className="text-[11px] text-fg-3 ml-auto">Last issue {sinceLabel(env.lastIssueAt)} · last renew {sinceLabel(env.lastRenewAt)}</span>
        </div>
      )}

      {certbotMissing && (
        <div className="rounded-xl border border-line bg-field px-4 py-3 flex flex-wrap items-center gap-3">
          <Terminal className="h-4 w-4 text-accent shrink-0" />
          <p className="text-[11.5px] text-fg-2 flex-1 min-w-[240px]">
            certbot is not installed, so only <b>Local Self-Signed</b> mode can run. Install it on the container with:
          </p>
          <CopyButton size="sm" label="Copy install command" text="sudo apt-get update && sudo apt-get install -y certbot python3-certbot-nginx" />
        </div>
      )}

      {/* stats */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Active certificates" value={summary?.active ?? 0} sub={`${summary?.trusted ?? 0} publicly trusted`} icon={ShieldCheck} tone="ok" className="anim-fade-up" />
        <Stat label="Expiring ≤ 30 days" value={summary?.expiring ?? 0} sub="certbot renews at day 60" icon={AlertTriangle} tone={summary?.expiring ? "warn" : "ok"} className="anim-fade-up" style={{ animationDelay: "60ms" }} />
        <Stat label="Expired" value={summary?.expired ?? 0} sub={summary?.expired ? "visitors see a warning" : "nothing to fix"} icon={Lock} tone={summary?.expired ? "bad" : "ok"} className="anim-fade-up" style={{ animationDelay: "120ms" }} />
        <Stat label="Tracked domains" value={summary?.total ?? 0} sub={`${summary?.missing ?? 0} without a certificate`} icon={Globe} tone={summary?.missing ? "accent" : "ok"} className="anim-fade-up" style={{ animationDelay: "180ms" }} />
      </div>

      {/* log panel (also used inline by the modal) */}
      {showLog && last && (
        <Card className="p-4 anim-fade-up">
          <div className="flex items-center justify-between mb-3">
            <p className="text-sm font-semibold text-fg">Last operation</p>
            <IconBtn icon={X} label="Hide" className="h-7 w-7" onClick={() => setShowLog(false)} />
          </div>
          <OutputLog result={last} running={false} />
        </Card>
      )}

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2 anim-fade-up">
          <CardHeader
            title="Certificates"
            subtitle={`Live from /etc/letsencrypt/live and /etc/ssl/horeki · ${certs.length} entries`}
            icon={FileKey}
            actions={
              <div className="flex items-center gap-2">
                <Button size="sm" variant="ghost" icon={RotateCcw} loading={renewAllBusy} onClick={() => renew()}>
                  Renew all
                </Button>
              </div>
            }
          />
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px]">
              <thead>
                <tr>
                  <Th>Domain</Th>
                  <Th>Issuer</Th>
                  <Th>Expires</Th>
                  <Th>Auto-renew</Th>
                  <Th>Status</Th>
                  <Th className="text-right">Actions</Th>
                </tr>
              </thead>
              <tbody>
                {certs.map((c) => (
                  <tr key={`${c.source}-${c.domain}`} className="hover:bg-hover/60 transition cursor-pointer" onClick={() => setSelected(c.domain)}>
                    <Td>
                      <div className="flex items-center gap-3">
                        <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${c.status === "expired" ? "bg-bad/12 text-bad" : c.status === "expiring" ? "bg-warn/12 text-warn" : c.status === "missing" ? "bg-hover text-fg-3" : "bg-ok/12 text-ok"}`}>
                          {c.trusted ? <Lock className="h-4 w-4" /> : c.source === "missing" ? <ShieldOff className="h-4 w-4" /> : <FileKey className="h-4 w-4" />}
                        </span>
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-fg truncate">{c.domain}</p>
                          <p className="text-[11px] text-fg-3 truncate">
                            {c.source === "letsencrypt" ? "Let's Encrypt" : c.source === "self-signed" ? "Self-signed (not trusted)" : "No certificate"} ·{" "}
                            {c.sans.length} SAN{c.sans.length === 1 ? "" : "s"}
                            {c.keyType ? ` · ${c.keyType}` : ""}
                          </p>
                        </div>
                      </div>
                    </Td>
                    <Td className="text-xs text-fg-2 max-w-[170px]">
                      <span className="block truncate" title={c.issuer ?? ""}>{c.issuer ?? "—"}</span>
                      {c.mode === "staging" && <Badge tone="info">staging</Badge>}
                    </Td>
                    <Td>
                      {c.notAfter ? (
                        <div className="w-36">
                          <p className="text-xs tabular text-fg">
                            {fmtDate(c.notAfter)} <span className="text-fg-3">· {c.daysRemaining}d</span>
                          </p>
                          <Progress
                            value={c.percentRemaining ?? 0}
                            tone={c.status === "expired" ? "bad" : c.status === "expiring" ? "warn" : "ok"}
                            size="sm"
                            className="mt-1"
                          />
                        </div>
                      ) : (
                        <span className="text-xs text-fg-3">not issued</span>
                      )}
                    </Td>
                    <Td>
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); toggleAutoRenew(c); }}
                        className="text-xs"
                        title={c.autoRenew ? "certbot renewal config present" : "no certbot renewal config"}
                      >
                        <Badge tone={c.autoRenew ? "ok" : "neutral"} dot={c.autoRenew}>{c.autoRenew ? "on" : "off"}</Badge>
                      </button>
                    </Td>
                    <Td>
                      <Badge tone={statusTone(c.status)} dot pulse={c.status === "expiring"}>{c.status}</Badge>
                    </Td>
                    <Td>
                      <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={c.source === "self-signed" ? Lock : RotateCcw}
                          loading={busy?.kind === "renew" && busy.domain === c.domain}
                          disabled={c.source === "missing" || busy !== null || renewAllBusy}
                          onClick={() => (c.source === "self-signed" ? (setPresetDomain(c.domain), setIssueOpen(true)) : renew(c.domain))}
                        >
                          {c.source === "self-signed" ? "Re-issue" : "Renew"}
                        </Button>
                        <Button size="sm" variant="ghost" icon={ArrowUpRight} onClick={() => setSelected(c.domain)}>
                          Details
                        </Button>
                        <IconBtn icon={Trash2} label="Delete" disabled={c.source === "missing"} onClick={() => setRevoke(c)} />
                      </div>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>

            {!loading && certs.length === 0 && env && (
              <EmptyState
                compact
                icon={ShieldCheck}
                title="No certificates found"
                description={`Nothing in /etc/letsencrypt/live or /etc/ssl/horeki, and no tracked domains yet. Add a domain first, or issue one directly.`}
                className="m-4"
                action={<Button size="sm" onClick={() => { setPresetDomain(undefined); setIssueOpen(true); }}>Issue certificate</Button>}
              />
            )}
            {loading && certs.length === 0 && <p className="px-4 py-8 text-center text-xs text-fg-3">Scanning certificates…</p>}
          </div>
        </Card>

        <Card className="anim-fade-up" style={{ animationDelay: "80ms" }}>
          <CardHeader title="Server & renewal" subtitle="What certbot sees on this machine" icon={KeyRound} />
          <div className="px-5 pb-5 space-y-4">
            <div className="rounded-xl border border-line bg-field px-4 py-1">
              <KV k="Public IPv4" v={env?.ips?.publicIpv4 ?? "—"} mono />
              <KV k="Internal IP" v={env?.ips?.localIpv4 ?? "—"} mono />
              <KV k="Address type" v={nat?.private ? "private / NAT" : "public"} />
              <KV k="Let's Encrypt dir" v="/etc/letsencrypt/live" mono />
              <KV k="Self-signed dir" v="/etc/ssl/horeki" mono />
            </div>

            <div className="rounded-xl border border-line bg-field divide-y divide-line">
              <div className="px-4 py-2.5 flex items-center justify-between">
                <span className="text-xs text-fg-2">certbot.timer</span>
                <Badge tone={env?.scheduled.timer ? "ok" : "neutral"}>{env?.scheduled.timer ? "active" : "not found"}</Badge>
              </div>
              <div className="px-4 py-2.5 flex items-center justify-between">
                <span className="text-xs text-fg-2">cron /etc/cron.d/certbot</span>
                <Badge tone={env?.scheduled.cron ? "ok" : "neutral"}>{env?.scheduled.cron ? "present" : "not found"}</Badge>
              </div>
              <div className="px-4 py-2.5 flex items-center justify-between">
                <span className="text-xs text-fg-2">deploy hook (reload nginx)</span>
                <Badge tone={env?.scheduled.renewalHook ? "ok" : "warn"}>{env?.scheduled.renewalHook ? "installed" : "missing"}</Badge>
              </div>
            </div>

            <div className="space-y-2">
              <Button variant="outline" className="w-full" icon={RotateCcw} loading={renewAllBusy} onClick={() => renew()}>
                Renew all certificates
              </Button>
              <CopyButton
                className="w-full"
                label="Copy 'loop one domain' command"
                text="sudo certbot renew --cert-name example.com --non-interactive && sudo nginx -t && sudo systemctl reload nginx"
              />
            </div>

            {!env?.scheduled.renewalHook && (
              <div className="rounded-xl border border-line bg-field p-3">
                <p className="text-[11px] text-fg-3 leading-snug mb-2">
                  Without a deploy hook a renewed certificate is written to disk but nginx keeps serving the old one until it is reloaded.
                </p>
                <CopyButton
                  size="sm"
                  label="Copy hook setup"
                  text={`sudo mkdir -p /etc/letsencrypt/renewal-hooks/deploy && printf '#!/bin/sh\\nnginx -t && systemctl reload nginx\\n' | sudo tee /etc/letsencrypt/renewal-hooks/deploy/horeki-reload.sh && sudo chmod 755 /etc/letsencrypt/renewal-hooks/deploy/horeki-reload.sh`}
                />
              </div>
            )}

            <div className="border-t border-line pt-4">
              <p className="text-sm font-medium text-fg mb-1.5">Diagnose</p>
              <div className="space-y-2">
                <CopyButton className="w-full" size="sm" label="Copy: list certificates" text="sudo certbot certificates" />
                <CopyButton className="w-full" size="sm" label="Copy: inspect chain" text="sudo openssl x509 -in /etc/letsencrypt/live/example.com/fullchain.pem -noout -subject -issuer -dates -ext subjectAltName" />
                <CopyButton className="w-full" size="sm" label="Copy: test DNS + port 80" text="dig +short example.com && curl -I http://example.com/.well-known/acme-challenge/test" />
              </div>
            </div>
          </div>
        </Card>
      </div>

      <IssueModal
        open={issueOpen}
        onClose={() => setIssueOpen(false)}
        env={env}
        presetDomain={presetDomain}
        onDone={async (result) => {
          setLast(result);
          setShowLog(true);
          await refresh();
        }}
      />

      <CertDrawer
        cert={selectedCert}
        env={env}
        onClose={() => setSelected(null)}
        onRenew={async (c) => { setSelected(null); await renew(c.domain); }}
        onDelete={(c) => { setSelected(null); setRevoke(c); }}
        renewing={busy?.kind === "renew" && busy.domain === selected}
      />

      <ConfirmModal
        open={!!revoke}
        onClose={() => setRevoke(null)}
        onConfirm={confirmDelete}
        loading={busy?.kind === "delete"}
        title={`Delete certificate for ${revoke?.domain ?? ""}?`}
        description={
          <>
            {revoke?.source === "letsencrypt"
              ? "certbot revokes and deletes the certificate, then the vhost is switched back to plain HTTP."
              : "The self-signed files in /etc/ssl/horeki are deleted and the HTTPS block is removed from the vhost."}{" "}
            The domain keeps serving over HTTP and can be re-issued at any time.
          </>
        }
        confirmLabel="Delete certificate"
      />
    </div>
  );
}

/* ───────────── Issue modal ───────────── */

function IssueModal({
  open,
  onClose,
  env,
  presetDomain,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  env: SslEnvironment | null;
  presetDomain?: string;
  onDone: (result: SslRunResult) => void | Promise<void>;
}) {
  const p = usePanel();
  const [domain, setDomain] = useState("");
  const [email, setEmail] = useState("");
  const [mode, setMode] = useState<SslMode>("production");
  const [includeWww, setIncludeWww] = useState(true);
  const [force, setForce] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<SslRunResult | null>(null);
  const [dryRunResult, setDryRunResult] = useState<SslRunResult | null>(null);

  const natPrivate = env?.nat?.private ?? false;
  const certbotAvailable = env?.tools.certbot ?? false;
  const knownDomains = env?.domains ?? [];

  useEffect(() => {
    if (!open) return;
    setDomain(presetDomain ?? knownDomains[0] ?? "");
    setEmail("");
    // Default sensibly for this host: no certbot or a NAT/private IP → self-signed.
    setMode(!certbotAvailable || natPrivate ? "self-signed" : "production");
    setIncludeWww(true);
    setForce(false);
    setResult(null);
    setDryRunResult(null);
    setRunning(false);
  }, [open, presetDomain, certbotAvailable, natPrivate]);

  const domainOk = looksLikeDomain(domain);
  const emailOk = !email.trim() || /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email.trim());
  const canSubmit = domainOk && emailOk && !running && (mode === "self-signed" || certbotAvailable);

  const preview = () => {
    if (!domainOk) return "";
    const name = domain.trim().toLowerCase();
    if (mode === "self-signed") {
      return `openssl req -x509 ... -subj /CN=${name}${includeWww ? ` -addext subjectAltName=DNS:${name},DNS:www.${name}` : ""}`;
    }
    return `certbot --nginx --cert-name ${name} -d ${name}${includeWww ? ` -d www.${name}` : ""} --non-interactive --agree-tos ${email.trim() ? `-m ${email.trim()}` : "--register-unsafely-without-email"}${mode === "staging" ? " --staging" : ""}${force ? " --redirect" : ""}`;
  };

  const previewRun = async () => {
    setDryRunResult(null);
    try {
      const res = await apiFetch<SslRunResult>("/api/ssl/issue", {
        method: "POST",
        body: JSON.stringify({ domain: domain.trim(), email: email.trim() || undefined, mode, includeWww, force, dryRun: true }),
      });
      setDryRunResult(res);
    } catch (err: any) {
      setDryRunResult({ error: err.message, ok: false });
    }
  };

  const submit = async () => {
    if (!canSubmit) return;
    setRunning(true);
    setResult(null);
    try {
      const res = await apiFetch<SslRunResult>("/api/ssl/issue", {
        method: "POST",
        body: JSON.stringify({ domain: domain.trim(), email: email.trim() || undefined, mode, includeWww, force }),
      });
      setResult(res);
      if (res.ok) {
        p.addActivity(`Certificate issued for ${domain.trim()} (${modeLabel(mode)})`, mode === "self-signed" ? "info" : "ok");
        p.toast(`${domain.trim()} secured`, modeLabel(mode), mode === "self-signed" ? "info" : "ok");
        p.updateDomain(
          p.domains.find((d) => d.name === domain.trim())?.id ?? "",
          { ssl: true }
        );
      } else {
        p.toast("Issuance failed", res.error, "bad");
      }
      await onDone(res);
    } catch (err: any) {
      setResult({ error: err.message, ok: false });
      p.toast("Issuance failed", err.message, "bad");
    } finally {
      setRunning(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => !running && onClose()}
      title="Issue a certificate"
      description="Real certbot / openssl run on this server — every command and its output is shown below."
      icon={ShieldCheck}
      size="xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={running}>Close</Button>
          <Button variant="outline" icon={Sparkles} onClick={previewRun} disabled={!domainOk || running}>Preview command</Button>
          <div className="flex-1" />
          <Button icon={mode === "self-signed" ? Lock : ShieldCheck} loading={running} disabled={!canSubmit} onClick={submit}>
            {mode === "self-signed" ? "Create self-signed cert" : mode === "staging" ? "Issue staging cert" : "Issue certificate"}
          </Button>
        </>
      }
    >
      <div className="grid gap-5 lg:grid-cols-[1fr_260px]">
        <div className="space-y-4">
          <Field
            label="Domain"
            hint={DOMAIN_HINT}
            error={domain && !domainOk ? "That is not a valid hostname (no scheme, port, path or spaces)." : undefined}
          >
            <Input
              value={domain}
              onChange={(e) => setDomain(e.target.value.toLowerCase())}
              placeholder="example.com"
              className="font-mono text-xs"
              autoFocus
            />
          </Field>

          {knownDomains.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {knownDomains.slice(0, 8).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setDomain(d)}
                  className="rounded-lg border border-line bg-hover/40 px-2 py-1 text-[10px] font-mono text-fg-3 hover:text-fg hover:border-line-2"
                >
                  {d}
                </button>
              ))}
            </div>
          )}

          <Field
            label="Admin e-mail"
            hint="Used for expiry reminders. Leave empty to register without an address."
            error={!emailOk ? "Enter a valid e-mail address." : undefined}
          >
            <Input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="admin@example.com" className="font-mono text-xs" type="email" />
          </Field>

          <div>
            <p className="mb-1.5 text-xs font-medium text-fg-2">Mode</p>
            <div className="grid gap-2">
              <RadioCard
                selected={mode === "production"}
                onClick={() => setMode("production")}
                title="Let's Encrypt Production"
                description="Publicly trusted · HTTP-01 over port 80 · needs a public IP and DNS"
                icon={ShieldCheck}
                badge={<Badge tone={certbotAvailable && !natPrivate ? "ok" : "warn"}>90 days</Badge>}
              />
              <RadioCard
                selected={mode === "staging"}
                onClick={() => setMode("staging")}
                title="Let's Encrypt Staging"
                description="Not trusted by browsers · same flow, no rate limits — use it to test"
                icon={RefreshCw}
                badge={<Badge tone="info">safe to retry</Badge>}
              />
              <RadioCard
                selected={mode === "self-signed"}
                onClick={() => setMode("self-signed")}
                title="Local Self-Signed (NAT / LXD Dev)"
                description={`Offline · openssl writes to /etc/ssl/horeki/${domain.trim() || "<domain>"}/ · browsers warn`}
                icon={Lock}
                badge={<Badge tone="accent">works without port 80</Badge>}
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="rounded-xl border border-line bg-field px-3 py-2.5 flex items-center gap-2">
              <input type="checkbox" checked={includeWww} onChange={(e) => setIncludeWww(e.target.checked)} className="accent-[var(--accent)]" />
              <span className="text-xs text-fg-2">Also cover <span className="font-mono">www.{domain.trim() || "domain"}</span></span>
            </label>
            <label className="rounded-xl border border-line bg-field px-3 py-2.5 flex items-center gap-2">
              <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} className="accent-[var(--accent)]" />
              <span className="text-xs text-fg-2">Redirect HTTP → HTTPS</span>
            </label>
          </div>

          {mode === "self-signed" && (
            <p className="rounded-xl border border-info/30 bg-info/8 px-3 py-2 text-[11px] text-fg-2 leading-relaxed">
              A self-signed certificate encrypts traffic but is not trusted by browsers or API clients. It is the right choice inside
              LXD/NAT where port 80 is unreachable from the internet — switch to Let's Encrypt once DNS and port forwarding are in place.
            </p>
          )}

          {(running || result) && <OutputLog result={result} running={running} />}
          {dryRunResult && <OutputLog result={dryRunResult} running={false} />}
        </div>

        <div className="rounded-xl border border-line bg-field p-4 h-fit space-y-1">
          <p className="text-xs font-semibold text-fg mb-2">Order summary</p>
          <KV k="Common name" v={domain.trim() || "—"} mono />
          <KV k="SANs" v={includeWww && domainOk ? `${domain.trim()}, www.${domain.trim()}` : domain.trim() || "—"} />
          <KV k="Mode" v={modeLabel(mode)} />
          <KV k="Trusted" v={mode === "production" ? "yes (public)" : mode === "staging" ? "no (staging CA)" : "no (self-signed)"} />
          <KV k="Validation" v={mode === "self-signed" ? "none — generated locally" : "HTTP-01 on port 80"} />
          <KV k="Lifetime" v={mode === "self-signed" ? "825 days" : "90 days"} />
          <KV k="Writes to" v={mode === "self-signed" ? `/etc/ssl/horeki/${domain.trim() || "…"}` : `/etc/letsencrypt/live/${domain.trim() || "…"}`} mono />
          {natPrivate && mode !== "self-signed" && (
            <p className="mt-2 flex items-start gap-1.5 text-[11px] text-warn leading-snug">
              <AlertTriangle className="h-3 w-3 mt-0.5 shrink-0" />
              Private IP {env?.nat?.ip}: Let's Encrypt cannot reach port 80 — issuance will fail until it is forwarded.
            </p>
          )}
          <div className="pt-2">
            <p className="text-[10px] uppercase tracking-[0.12em] text-fg-3 mb-1">Command</p>
            <code className="block text-[10px] font-mono text-fg-3 break-all leading-relaxed">{preview() || "—"}</code>
          </div>
        </div>
      </div>
    </Modal>
  );
}

/* ───────────── Certificate drawer ───────────── */

function CertDrawer({
  cert,
  env,
  onClose,
  onRenew,
  onDelete,
  renewing,
}: {
  cert: SslCertificate | null;
  env: SslEnvironment | null;
  onClose: () => void;
  onRenew: (c: SslCertificate) => void;
  onDelete: (c: SslCertificate) => void;
  renewing: boolean;
}) {
  const [detail, setDetail] = useState<Record<string, any> | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);

  useEffect(() => {
    setDetail(null);
    setDetailError(null);
    if (!cert || cert.source === "missing") return;
    let alive = true;
    apiFetch<Record<string, any>>(`/api/ssl/${encodeURIComponent(cert.domain)}/details`)
      .then((d) => alive && setDetail(d))
      .catch((err: any) => alive && setDetailError(err.message));
    return () => {
      alive = false;
    };
  }, [cert?.domain, cert?.source]);

  if (!cert) return null;
  const info = detail?.info ?? {};
  const days = cert.daysRemaining;

  return (
    <Drawer
      open={!!cert}
      onClose={onClose}
      title={
        <span className="flex items-center gap-3">
          {cert.domain} <Badge tone={statusTone(cert.status)} dot>{cert.status}</Badge>
        </span>
      }
      subtitle={`${cert.issuer ?? "unknown issuer"} · ${cert.keyType ?? "key unknown"}`}
      footer={
        <>
          <Button variant="danger" icon={Trash2} onClick={() => onDelete(cert)} disabled={cert.source === "missing"}>
            Delete certificate
          </Button>
          <Button
            icon={cert.source === "self-signed" ? Lock : RotateCcw}
            loading={renewing}
            disabled={cert.source === "missing"}
            onClick={() => onRenew(cert)}
          >
            {cert.source === "self-signed" ? "Re-issue self-signed" : "Renew now"}
          </Button>
        </>
      }
    >
      <div className="space-y-6 anim-fade-in">
        <div className="grid grid-cols-3 gap-3">
          <div className="rounded-xl border border-line bg-field p-3">
            <p className="text-[11px] text-fg-3">Days left</p>
            <p className={`text-2xl font-semibold tabular ${days === null ? "text-fg-3" : days <= 0 ? "text-bad" : days <= 30 ? "text-warn" : "text-fg"}`}>
              {days ?? "—"}
            </p>
          </div>
          <div className="rounded-xl border border-line bg-field p-3">
            <p className="text-[11px] text-fg-3">Trusted</p>
            <p className={`text-2xl font-semibold ${cert.trusted ? "text-ok" : "text-warn"}`}>{cert.trusted ? "Yes" : "No"}</p>
          </div>
          <div className="rounded-xl border border-line bg-field p-3">
            <p className="text-[11px] text-fg-3">Auto-renew</p>
            <p className="text-2xl font-semibold tabular text-fg">{cert.autoRenew ? "On" : "Off"}</p>
          </div>
        </div>

        <section>
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-fg-3 mb-1">Identity</p>
          <div className="rounded-xl border border-line bg-field px-4 py-1">
            <KV k="Common name" v={info.commonName ?? cert.domain} mono />
            <KV k="Subject alt names" v={(cert.sans ?? []).join(", ")} />
            <KV k="Issuer" v={cert.issuer ?? "—"} />
            <KV k="Serial" v={cert.serial ?? "—"} mono />
            <KV k="Key" v={cert.keyType ?? "—"} />
            <KV k="Issued" v={cert.notBefore ? fmtDate(cert.notBefore) : "—"} />
            <KV k="Expires" v={cert.notAfter ? fmtDate(cert.notAfter) : "—"} />
            <KV k="Source" v={cert.source === "letsencrypt" ? modeLabel(cert.mode) : cert.source === "self-signed" ? "Local self-signed (OpenSSL)" : "none"} />
          </div>
        </section>

        <section>
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-fg-3 mb-1">Files on disk</p>
          <div className="rounded-xl border border-line bg-field px-4 py-1">
            {cert.paths ? (
              <>
                <KV k="Certificate" v={cert.paths.fullchain} mono />
                <KV k="Private key" v={cert.paths.privkey} mono />
                {cert.renewal && <KV k="Renewal config" v={cert.renewal.path} mono />}
                {cert.renewal?.authenticator && <KV k="Authenticator" v={cert.renewal.authenticator} mono />}
                {cert.renewal?.server && <KV k="ACME server" v={cert.renewal.server} mono />}
                {detail?.chainCount ? <KV k="Chain length" v={`${detail.chainCount} certificates`} /> : null}
              </>
            ) : (
              <div className="py-3 flex items-center justify-between gap-3">
                <p className="text-[11px] text-fg-3">No certificate files exist for this domain yet.</p>
                <CopyButton size="sm" label="Copy dir" text={`/etc/letsencrypt/live/${cert.domain}`} />
              </div>
            )}
          </div>
          {detailError && <p className="mt-2 text-[11px] text-warn">{detailError}</p>}
        </section>

        {cert.lastRenewalLog && (
          <section>
            <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-fg-3 mb-1">Last renewal log line</p>
            <p className="rounded-xl border border-line bg-[#0b0f17] px-3 py-2 font-mono text-[10.5px] text-[#aab4c6] break-all">{cert.lastRenewalLog}</p>
          </section>
        )}

        <section>
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-fg-3 mb-1">Checks</p>
          <div className="rounded-xl border border-line bg-field divide-y divide-line">
            {[
              { label: "Publicly trusted", ok: cert.trusted, detail: cert.trusted ? "signed by Let's Encrypt" : "self-signed or staging" },
              { label: "Not expired", ok: (days ?? -1) > 0, detail: days === null ? "no certificate" : `${days} days remaining` },
              { label: "Renews automatically", ok: cert.autoRenew, detail: cert.autoRenew ? "certbot renewal config" : "manual / none" },
              { label: "Covered domain reachable", ok: !env?.nat?.private, detail: env?.nat?.private ? `private IP ${env.nat.ip}` : "public address" },
            ].map((check) => (
              <div key={check.label} className="flex items-center gap-3 px-4 py-2.5 text-xs">
                {check.ok ? <Check className="h-3.5 w-3.5 text-ok" /> : <AlertTriangle className="h-3.5 w-3.5 text-warn" />}
                <span className="flex-1 text-fg-2">{check.label}</span>
                <span className="text-fg-3">{check.detail}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="flex flex-wrap gap-2">
          <CopyButton size="sm" label="Copy certbot command" text={`sudo certbot certonly --nginx -d ${cert.domain} -d www.${cert.domain}`} />
          <CopyButton size="sm" label="Copy openssl inspect" text={`sudo openssl x509 -in ${cert.paths?.fullchain ?? `/etc/letsencrypt/live/${cert.domain}/fullchain.pem`} -noout -text`} />
          <CopyButton size="sm" label="Copy verify" text={`openssl s_client -connect ${cert.domain}:443 -servername ${cert.domain} </dev/null 2>/dev/null | openssl x509 -noout -dates`} />
        </section>
      </div>
    </Drawer>
  );
}

export { Copy };
