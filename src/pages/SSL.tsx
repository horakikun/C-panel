import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowUpRight, Check, FileKey, Globe, KeyRound, Lock, RefreshCw, RotateCcw, ScanSearch, ShieldCheck, Trash2 } from "lucide-react";
import { usePanel } from "../store";
import { fmtDate, randomToken } from "../data/mock";
import type { Cert } from "../types";
import { Badge, Button, Card, CardHeader, ConfirmModal, CopyButton, Drawer, EmptyState, IconBtn, KV, Modal, PageHeader, Progress, RadioCard, Select, Stat, Td, Th, TaskList, Toggle, type Tone } from "../components/ui";

const certTone = (s: Cert["status"]): Tone => (s === "active" ? "ok" : s === "issuing" ? "warn" : "bad");
const daysLeft = (c: Cert) => c.validDays - c.issuedDaysAgo;

export function SSL() {
  const p = usePanel();
  const [issue, setIssue] = useState<{ open: boolean; domainId?: string }>({ open: false });
  const [selected, setSelected] = useState<string | null>(null);
  const [revoke, setRevoke] = useState<Cert | null>(null);
  const [renewing, setRenewing] = useState<string | null>(null);
  const [audit, setAudit] = useState<{ running: boolean; result: { grade: string; score: number; parts: { label: string; score: number }[] } | null }>({ running: false, result: null });
  const [policy, setPolicy] = useState({ minTls: "1.2", ciphers: "modern", ocsp: true, redirect: true, preload: false, tickets: true });

  useEffect(() => {
    if (p.params.issue) setIssue({ open: true });
  }, [p.params]);

  const active = p.certs.filter((c) => c.status === "active").length;
  const expiring = p.certs.filter((c) => c.status === "active" && daysLeft(c) <= 15).length;
  const expired = p.certs.filter((c) => c.status === "expired").length;
  const issuing = p.certs.filter((c) => c.status === "issuing").length;
  const coverage = p.domains.length ? Math.round((p.domains.filter((d) => d.ssl).length / p.domains.length) * 100) : 0;

  const renew = (c: Cert) => {
    setRenewing(c.id);
    setTimeout(() => {
      p.updateCert(c.id, { status: "active", issuedDaysAgo: 0 });
      p.addActivity(`SSL certificate for ${c.domain} renewed`, "ok");
      p.toast(`SSL renewed for ${c.domain}`, "New certificate valid for 90 days", "ok");
      setRenewing(null);
    }, 2400);
  };
  const runAudit = () => {
    setAudit({ running: true, result: null });
    setTimeout(() => setAudit({ running: false, result: { grade: "A+", score: 100, parts: [{ label: "Certificate", score: 100 }, { label: "Protocol support", score: 100 }, { label: "Key exchange", score: 90 }, { label: "Cipher strength", score: 90 }] } }), 2300);
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Security"
        title="SSL / TLS"
        subtitle="Free Let's Encrypt certificates with automatic renewal, plus a server-wide TLS policy that applies to every vhost."
        actions={
          <Button icon={ShieldCheck} onClick={() => setIssue({ open: true })}>
            Issue certificate
          </Button>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Active certificates" value={active} sub={issuing ? `${issuing} being issued right now` : "installed and serving"} icon={ShieldCheck} tone="ok" className="anim-fade-up" />
        <Stat label="Expiring ≤ 15 days" value={expiring} sub="auto-renew handles these at day 60" icon={AlertTriangle} tone={expiring ? "warn" : "ok"} className="anim-fade-up" style={{ animationDelay: "60ms" }} />
        <Stat label="Expired" value={expired} sub={expired ? "visitors see a warning" : "nothing to fix"} icon={Lock} tone={expired ? "bad" : "ok"} className="anim-fade-up" style={{ animationDelay: "120ms" }} />
        <Stat label="Domain coverage" value={`${coverage}%`} sub={`${p.domains.filter((d) => !d.ssl).length} domains without TLS`} icon={Globe} tone={coverage === 100 ? "ok" : "accent"} className="anim-fade-up" style={{ animationDelay: "180ms" }} />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2 anim-fade-up">
          <CardHeader title="Certificates" subtitle={`${p.certs.length} managed by Horeki ACME client`} icon={FileKey} actions={<Badge tone="accent">Let's Encrypt · ACME v2</Badge>} />
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px]">
              <thead>
                <tr>
                  <Th>Domain</Th>
                  <Th>Key</Th>
                  <Th>Expires</Th>
                  <Th>Auto-renew</Th>
                  <Th>Status</Th>
                  <Th className="text-right">Actions</Th>
                </tr>
              </thead>
              <tbody>
                {p.certs.map((c) => {
                  const left = daysLeft(c);
                  return (
                    <tr key={c.id} className="hover:bg-hover/60 transition cursor-pointer" onClick={() => setSelected(c.id)}>
                      <Td>
                        <div className="flex items-center gap-3">
                          <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${c.status === "expired" ? "bg-bad/12 text-bad" : c.status === "issuing" ? "bg-warn/12 text-warn" : "bg-ok/12 text-ok"}`}>
                            <Lock className="h-4 w-4" />
                          </span>
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-fg truncate">{c.domain}</p>
                            <p className="text-[11px] text-fg-3 truncate">{c.issuer} · {c.sans.length} SAN{c.sans.length > 1 ? "s" : ""}</p>
                          </div>
                        </div>
                      </Td>
                      <Td className="font-mono text-xs">{c.keyType}</Td>
                      <Td>
                        <div className="w-36">
                          <p className="text-xs tabular text-fg">
                            {fmtDate(Date.now() + left * 86400000)} <span className="text-fg-3">· {left}d</span>
                          </p>
                          <Progress value={Math.max(0, Math.min(100, (left / c.validDays) * 100))} tone={left <= 0 ? "bad" : left <= 15 ? "warn" : "ok"} size="sm" className="mt-1" />
                        </div>
                      </Td>
                      <Td>
                        <Toggle size="sm" checked={c.autoRenew} onChange={(v) => p.updateCert(c.id, { autoRenew: v })} />
                      </Td>
                      <Td>
                        <Badge tone={certTone(c.status)} dot pulse={c.status === "issuing"}>
                          {c.status}
                        </Badge>
                      </Td>
                      <Td>
                        <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                          <Button size="sm" variant="ghost" icon={RotateCcw} loading={renewing === c.id} disabled={c.status === "issuing"} onClick={() => renew(c)}>
                            Renew
                          </Button>
                          <Button size="sm" variant="ghost" icon={ArrowUpRight} onClick={() => setSelected(c.id)}>
                            Details
                          </Button>
                          <IconBtn icon={Trash2} label="Revoke" onClick={() => setRevoke(c)} />
                        </div>
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {p.certs.length === 0 && <EmptyState compact icon={ShieldCheck} title="No certificates yet" description="Issue a free certificate for any hosted domain." className="m-4" action={<Button size="sm" onClick={() => setIssue({ open: true })}>Issue certificate</Button>} />}
          </div>
        </Card>

        <Card className="anim-fade-up" style={{ animationDelay: "80ms" }}>
          <CardHeader title="TLS policy" subtitle="Applied server-wide via nginx.conf" icon={KeyRound} />
          <div className="px-5 pb-5 space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium text-fg-2">Minimum TLS</span>
                <Select value={policy.minTls} onChange={(v) => setPolicy({ ...policy, minTls: v })} options={[{ value: "1.2", label: "TLS 1.2" }, { value: "1.3", label: "TLS 1.3 only" }]} />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium text-fg-2">Cipher suite</span>
                <Select value={policy.ciphers} onChange={(v) => setPolicy({ ...policy, ciphers: v })} options={[{ value: "modern", label: "Modern" }, { value: "intermediate", label: "Intermediate" }, { value: "old", label: "Old clients" }]} />
              </label>
            </div>
            <div className="rounded-xl border border-line bg-field divide-y divide-line">
              <Toggle size="sm" checked={policy.ocsp} onChange={(v) => setPolicy({ ...policy, ocsp: v })} label="OCSP stapling" className="px-3" />
              <Toggle size="sm" checked={policy.redirect} onChange={(v) => setPolicy({ ...policy, redirect: v })} label="Redirect HTTP → HTTPS" className="px-3" />
              <Toggle size="sm" checked={policy.preload} onChange={(v) => setPolicy({ ...policy, preload: v })} label="HSTS preload list" className="px-3" />
              <Toggle size="sm" checked={policy.tickets} onChange={(v) => setPolicy({ ...policy, tickets: v })} label="Session tickets" className="px-3" />
            </div>
            <Button variant="outline" className="w-full" icon={Check} onClick={() => p.toast("TLS policy applied", "nginx reloaded · all vhosts updated", "ok")}>
              Save & reload nginx
            </Button>

            <div className="border-t border-line pt-4">
              <div className="flex items-center justify-between">
                <p className="text-sm font-medium text-fg">SSL audit</p>
                <Button size="sm" icon={ScanSearch} loading={audit.running} onClick={runAudit}>
                  Run audit
                </Button>
              </div>
              {audit.result ? (
                <div className="mt-3 rounded-xl border border-ok/30 bg-ok/8 p-3 anim-fade-in">
                  <div className="flex items-center gap-3">
                    <span className="text-2xl font-semibold text-ok tabular">{audit.result.grade}</span>
                    <div className="flex-1">
                      {audit.result.parts.map((pt) => (
                        <div key={pt.label} className="flex items-center gap-2 text-[11px] text-fg-2">
                          <span className="w-24 shrink-0">{pt.label}</span>
                          <Progress value={pt.score} tone="ok" size="sm" />
                          <span className="w-8 text-right tabular text-fg">{pt.score}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <p className="mt-2 text-[11px] text-fg-3">Checks certificate chain, protocols, ciphers and key exchange on every HTTPS vhost (sslabs-style).</p>
              )}
            </div>
            <div className="rounded-xl border border-line bg-field px-3 py-1">
              <KV k="ACME account" v="horeki-admin · active" />
              <KV k="Rate limit" v="3 of 50 orders this week" />
              <KV k="Renew hook" v="systemctl reload nginx" mono />
            </div>
          </div>
        </Card>
      </div>

      <IssueModal open={issue.open} onClose={() => setIssue({ open: false })} presetDomainId={issue.domainId} onIssued={setSelected} />
      <CertDrawer certId={selected} onClose={() => setSelected(null)} onRenew={renew} renewing={renewing} onRevoke={(c) => { setRevoke(c); setSelected(null); }} />
      <ConfirmModal
        open={!!revoke}
        onConfirm={() => {
          if (revoke) {
            p.deleteCert(revoke.id);
            p.addActivity(`Certificate for ${revoke.domain} revoked`, "warn");
            p.toast(`Certificate for ${revoke.domain} revoked`, "Visitors will now see a security warning", "warn");
          }
          setRevoke(null);
        }}
        title={`Revoke certificate for ${revoke?.domain ?? ""}?`}
        description="The private key and certificate are deleted from the server. The domain keeps serving HTTP only."
        confirmLabel="Revoke"
        onClose={() => setRevoke(null)}
      />
    </div>
  );
}

/* ───────── Issue certificate ───────── */
function IssueModal({ open, onClose, presetDomainId, onIssued }: { open: boolean; onClose: () => void; presetDomainId?: string; onIssued: (id: string) => void }) {
  const p = usePanel();
  const [domainId, setDomainId] = useState("");
  const [method, setMethod] = useState<"http" | "dns">("http");
  const [keyType, setKeyType] = useState("ECDSA P-256");
  const [includeWww, setIncludeWww] = useState(true);
  const [force, setForce] = useState(true);
  const [hsts, setHsts] = useState(false);
  const [autoRenew, setAutoRenew] = useState(true);
  const [phase, setPhase] = useState<"form" | "running" | "done">("form");
  const [taskIdx, setTaskIdx] = useState(0);
  const [token, setToken] = useState("");
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (open) {
      setDomainId(presetDomainId ?? p.domains[0]?.id ?? "");
      setPhase("form");
      setTaskIdx(0);
      setToken(randomToken(32));
      setMethod("http");
    }
  }, [open, presetDomainId, p.domains]);

  const domain = p.domains.find((d) => d.id === domainId);
  const existing = p.certs.find((c) => c.domainId === domainId);
  const domainName = domain?.name ?? "";
  const sans = domainName ? (includeWww ? [domainName, `www.${domainName}`] : [domainName]) : [];
  const tasks = [
    "Resolving domain and checking that port 80 is reachable",
    method === "http" ? "Serving HTTP-01 challenge from /.well-known/acme-challenge/" : "Waiting for DNS-01 TXT record to propagate",
    `Generating ${keyType} private key (never leaves this server)`,
    "Submitting order to Let's Encrypt ACME v2",
    "Validating chain: leaf → " + (keyType.startsWith("ECDSA") ? "E5" : "R12") + " → ISRG Root X1",
    "Installing certificate, enabling HTTPS and reloading nginx",
  ];

  useEffect(() => {
    if (phase !== "running") return;
    if (taskIdx >= tasks.length) {
      const issuer = keyType.startsWith("ECDSA") ? "Let's Encrypt E5" : "Let's Encrypt R12";
      if (existing) {
        p.updateCert(existing.id, { status: "active", issuedDaysAgo: 0, keyType, sans, autoRenew });
        p.updateDomain(domainId, { ssl: true, forceHttps: force, hsts });
        p.addActivity(`SSL certificate for ${domain?.name} re-issued`, "ok");
        p.toast(`Certificate re-issued for ${domain?.name}`, `${issuer} · ${keyType}`, "ok");
        onIssued(existing.id);
      } else if (domain) {
        const id = p.addCert({ domainId, domain: domain.name, issuer, keyType, validDays: 90, autoRenew, status: "active", sans });
        p.updateDomain(domainId, { forceHttps: force, hsts });
        onIssued(id);
      }
      setPhase("done");
      const t = setTimeout(() => closeRef.current(), 1000);
      return () => clearTimeout(t);
    }
    const t = setTimeout(() => setTaskIdx((i) => i + 1), 520);
    return () => clearTimeout(t);
  }, [phase, taskIdx, tasks.length]);

  const busy = phase !== "form";
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={existing ? `Re-issue certificate · ${domain?.name}` : "Issue a certificate"}
      description={busy ? "Talking to Let's Encrypt — this takes about 25 seconds." : "Free DV certificate from Let's Encrypt. Fully automated."}
      icon={ShieldCheck}
      size="lg"
      footer={
        busy ? (
          <span className="text-xs text-fg-3 w-full text-center">{phase === "done" ? "Certificate installed." : "Please keep this panel open…"}</span>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <div className="flex-1" />
            <Button icon={ShieldCheck} onClick={() => setPhase("running")} disabled={!domain}>
              {existing ? "Re-issue now" : "Issue certificate"}
            </Button>
          </>
        )
      }
    >
      {busy ? (
        <div className="space-y-4">
          <div className="rounded-xl border border-line bg-field p-4 flex items-center gap-3">
            <span className={`grid h-10 w-10 place-items-center rounded-xl ${phase === "done" ? "bg-ok/12 text-ok" : "bg-accent/12 text-accent"}`}>
              {phase === "done" ? <Check className="h-5 w-5" /> : <Lock className="h-5 w-5" />}
            </span>
            <div>
              <p className="text-sm font-medium text-fg">{domain?.name}</p>
              <p className="text-xs text-fg-3">{keyType} · {method.toUpperCase()} · 90 days</p>
            </div>
            {phase === "done" && <Badge tone="ok" className="ml-auto">Installed</Badge>}
          </div>
          <TaskList tasks={tasks} current={taskIdx} />
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[1fr_240px]">
          <div className="space-y-4">
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-fg-2">Domain</span>
              <Select value={domainId} onChange={setDomainId} options={p.domains.map((d) => ({ value: d.id, label: `${d.name}${d.ssl ? " · already secured" : ""}` }))} />
            </label>
            <div>
              <p className="mb-1.5 text-xs font-medium text-fg-2">Validation method</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <RadioCard selected={method === "http"} onClick={() => setMethod("http")} title="HTTP-01" description="Automatic · file served over port 80" badge={<Badge tone="accent">Recommended</Badge>} icon={Globe} />
                <RadioCard selected={method === "dns"} onClick={() => setMethod("dns")} title="DNS-01" description="Manual TXT record · wildcard support" icon={RefreshCw} />
              </div>
            </div>
            {method === "dns" && (
              <div className="rounded-xl border border-line bg-field p-3 anim-fade-in">
                <p className="text-xs text-fg-2 mb-2">Create this TXT record in your DNS zone:</p>
                <div className="flex items-center gap-2">
                  <code className="flex-1 text-[11px] font-mono text-fg truncate">
                    _acme-challenge.{domain?.name} TXT "{token}"
                  </code>
                  <CopyButton text={token} size="sm" label="Copy token" />
                </div>
              </div>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium text-fg-2">Key type</span>
                <Select value={keyType} onChange={setKeyType} options={[{ value: "ECDSA P-256", label: "ECDSA P-256 · fast, small" }, { value: "RSA 2048", label: "RSA 2048 · widest compat" }, { value: "RSA 4096", label: "RSA 4096 · slowest" }]} />
              </label>
              <div className="rounded-xl border border-line bg-field divide-y divide-line self-start">
                <Toggle size="sm" checked={includeWww} onChange={setIncludeWww} label="Include www" className="px-3" />
                <Toggle size="sm" checked={force} onChange={setForce} label="Force HTTPS" className="px-3" />
              </div>
            </div>
            <div className="rounded-xl border border-line bg-field divide-y divide-line">
              <Toggle size="sm" checked={autoRenew} onChange={setAutoRenew} label="Auto-renew at day 60" className="px-3" />
              <Toggle size="sm" checked={hsts} onChange={setHsts} label="Send HSTS header" className="px-3" />
            </div>
          </div>
          <div className="rounded-xl border border-line bg-field p-4 h-fit">
            <p className="text-xs font-semibold text-fg mb-2">Order summary</p>
            <KV k="Common name" v={domain?.name ?? "—"} />
            <KV k="SANs" v={sans.join(", ")} />
            <KV k="Issuer" v="Let's Encrypt" />
            <KV k="Type" v="DV · 90 days" />
            <KV k="Key" v={keyType} />
            <KV k="Chain" v={keyType.startsWith("ECDSA") ? "E5 → ISRG Root X1" : "R12 → ISRG Root X1"} />
            <KV k="Est. time" v="~25 s" />
          </div>
        </div>
      )}
    </Modal>
  );
}

/* ───────── Certificate drawer ───────── */
function CertDrawer({ certId, onClose, onRenew, renewing, onRevoke }: { certId: string | null; onClose: () => void; onRenew: (c: Cert) => void; renewing: string | null; onRevoke: (c: Cert) => void }) {
  const p = usePanel();
  const c = p.certs.find((x) => x.id === certId);
  if (!c) return null;
  const left = daysLeft(c);
  const ec = c.keyType.startsWith("ECDSA");
  const fingerprint = c.serial.split(":").map((s) => s + s).join(":").slice(0, 47) + "…";
  const proto = (v: string) => (c.protocols.includes(v) ? <Check className="h-4 w-4 text-ok" /> : <span className="text-fg-3 text-xs">not offered</span>);
  const gradeColor = c.grade.startsWith("A") ? "text-ok" : "text-bad";

  return (
    <Drawer
      open={!!c}
      onClose={onClose}
      title={
        <span className="flex items-center gap-3">
          {c.domain} <Badge tone={certTone(c.status)} dot pulse={c.status === "issuing"}>{c.status}</Badge>
        </span>
      }
      subtitle={`${c.issuer} · ${c.keyType}`}
      footer={
        <>
          <Button variant="danger" icon={Trash2} onClick={() => onRevoke(c)}>
            Revoke
          </Button>
          <Button icon={RotateCcw} loading={renewing === c.id} onClick={() => onRenew(c)}>
            Renew now
          </Button>
        </>
      }
    >
      <div className="space-y-6 anim-fade-in">
        <div className="grid grid-cols-3 gap-3">
          <div className="rounded-xl border border-line bg-field p-3">
            <p className="text-[11px] text-fg-3">Grade</p>
            <p className={`text-2xl font-semibold tabular ${gradeColor}`}>{c.grade}</p>
          </div>
          <div className="rounded-xl border border-line bg-field p-3">
            <p className="text-[11px] text-fg-3">Days left</p>
            <p className={`text-2xl font-semibold tabular ${left <= 0 ? "text-bad" : left <= 15 ? "text-warn" : "text-fg"}`}>{left}</p>
          </div>
          <div className="rounded-xl border border-line bg-field p-3">
            <p className="text-[11px] text-fg-3">Auto-renew</p>
            <p className="text-2xl font-semibold tabular text-fg">{c.autoRenew ? "On" : "Off"}</p>
          </div>
        </div>

        <section>
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-fg-3 mb-1">Identity</p>
          <div className="rounded-xl border border-line bg-field px-4 py-1">
            <KV k="Subject CN" v={c.domain} mono />
            <KV k="Subject alt names" v={c.sans.join(", ")} />
            <KV k="Issuer" v={c.issuer} />
            <KV k="Serial" v={c.serial} mono />
            <KV k="Fingerprint" v={fingerprint} mono />
            <KV k="Key" v={c.keyType} />
            <KV k="Signature" v={ec ? "ecdsa-with-SHA256" : "sha256WithRSAEncryption"} mono />
            <KV k="Issued" v={fmtDate(Date.now() - c.issuedDaysAgo * 86400000)} />
            <KV k="Expires" v={fmtDate(Date.now() + left * 86400000)} />
          </div>
        </section>

        <section>
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-fg-3 mb-1">Chain</p>
          <ol className="rounded-xl border border-line bg-field divide-y divide-line">
            {[{ n: `Leaf · ${c.domain}`, d: c.keyType }, { n: `Intermediate · Let's Encrypt ${ec ? "E5" : "R12"}`, d: "ECDSA / RSA intermediate" }, { n: "Root · ISRG Root X1", d: "trusted by all major browsers" }].map((l, i) => (
              <li key={l.n} className="flex items-center gap-3 px-4 py-2.5 text-xs">
                <span className="grid h-6 w-6 place-items-center rounded-md bg-accent/12 text-accent text-[10px] font-semibold">{i + 1}</span>
                <span className="font-medium text-fg flex-1 truncate">{l.n}</span>
                <span className="text-fg-3">{l.d}</span>
              </li>
            ))}
          </ol>
        </section>

        <section>
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-fg-3 mb-1">Protocol support</p>
          <div className="grid grid-cols-2 gap-2">
            {["TLS 1.0", "TLS 1.1", "TLS 1.2", "TLS 1.3"].map((v) => (
              <div key={v} className="flex items-center justify-between rounded-xl border border-line bg-field px-3 py-2 text-xs">
                <span className="text-fg-2 font-mono">{v}</span>
                {proto(v)}
              </div>
            ))}
          </div>
          <div className="rounded-xl border border-line bg-field px-4 py-1 mt-2">
            <KV k="Key exchange" v={ec ? "ECDHE · x25519" : "ECDHE · secp256r1"} />
            <KV k="Forward secrecy" v="Yes (ephemeral keys)" />
            <KV k="OCSP stapling" v="Yes" />
            <KV k="HTTP/2 · HTTP/3" v="Enabled · Enabled (QUIC)" />
          </div>
        </section>

        <section>
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-fg-3 mb-2">Score breakdown</p>
          {[{ label: "Certificate", score: 100 }, { label: "Protocol support", score: c.protocols.length === 2 ? 100 : 80 }, { label: "Key exchange", score: ec ? 90 : 90 }, { label: "Cipher strength", score: 90 }].map((pt) => (
            <div key={pt.label} className="flex items-center gap-3 text-xs mb-2">
              <span className="w-28 text-fg-2">{pt.label}</span>
              <Progress value={pt.score} tone="ok" size="sm" />
              <span className="w-8 text-right tabular text-fg">{pt.score}</span>
            </div>
          ))}
        </section>
      </div>
    </Drawer>
  );
}
