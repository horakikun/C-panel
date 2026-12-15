import { useEffect, useState } from "react";
import { AlertTriangle, FileKey, Globe, Lock, RefreshCw, RotateCcw, ShieldCheck } from "lucide-react";
import { usePanel } from "../store";
import { apiFetch } from "../utils/api";
import { fmtDate } from "../data/mock";
import { Badge, Button, Card, CardHeader, EmptyState, Field, Input, KV, Modal, PageHeader, Select, Stat, Td, Th } from "../components/ui";

interface LiveCert {
  id: string;
  domain: string;
  issuer: string;
  serial: string;
  issuedAt: string | null;
  expiresAt: string | null;
  status: "active" | "expired";
}

export function SSL() {
  const p = usePanel();
  const [certs, setCerts] = useState<LiveCert[]>([]);
  const [certbotInstalled, setCertbotInstalled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [issueOpen, setIssueOpen] = useState(false);
  const [renewing, setRenewing] = useState<string | null>(null);

  const loadSsl = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ certbotInstalled: boolean; certs: LiveCert[] }>("/api/ssl");
      setCertbotInstalled(Boolean(res.certbotInstalled));
      setCerts(res.certs || []);
    } catch (err: any) {
      setError(err?.message || "Failed to read certificates");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSsl();
  }, []);

  useEffect(() => {
    if (p.params.issue) setIssueOpen(true);
  }, [p.params]);

  const renew = async (domain?: string) => {
    setRenewing(domain || "__all__");
    try {
      await apiFetch("/api/ssl/renew", {
        method: "POST",
        body: JSON.stringify(domain ? { domain } : {}),
      });
      p.toast("Certbot renew completed", domain ? `Checked/renewed ${domain}` : "Checked all certificates", "ok");
      await loadSsl();
    } catch (err: any) {
      p.toast("Renew failed", err?.message || "certbot renew error", "bad");
    } finally {
      setRenewing(null);
    }
  };

  const activeCount = certs.filter((c) => c.status === "active").length;
  const expiredCount = certs.filter((c) => c.status === "expired").length;
  const coverage = p.domains.length ? Math.round((p.domains.filter((d) => d.ssl).length / p.domains.length) * 100) : 0;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Security"
        title="SSL / TLS"
        subtitle="Live certificates detected under /etc/letsencrypt/live with real Certbot issuance and renewal."
        actions={
          <div className="flex items-center gap-2">
            <Button variant="outline" icon={RefreshCw} loading={loading} onClick={loadSsl}>
              Rescan
            </Button>
            <Button variant="outline" icon={RotateCcw} loading={renewing === "__all__"} disabled={!certbotInstalled} onClick={() => renew()}>
              Renew all
            </Button>
            <Button icon={ShieldCheck} onClick={() => setIssueOpen(true)}>
              Issue certificate
            </Button>
          </div>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Active certificates" value={activeCount} sub="in /etc/letsencrypt/live" icon={ShieldCheck} tone="ok" className="anim-fade-up" />
        <Stat label="Expired" value={expiredCount} sub={expiredCount ? "renew required" : "none expired"} icon={AlertTriangle} tone={expiredCount ? "bad" : "ok"} className="anim-fade-up" style={{ animationDelay: "60ms" }} />
        <Stat label="Domain coverage" value={`${coverage}%`} sub={`${p.domains.length} hosted domain(s)`} icon={Globe} tone="accent" className="anim-fade-up" style={{ animationDelay: "120ms" }} />
        <Stat label="Certbot CLI" value={certbotInstalled ? "Installed" : "Not installed"} sub="Let's Encrypt ACME" icon={Lock} tone={certbotInstalled ? "ok" : "warn"} className="anim-fade-up" style={{ animationDelay: "180ms" }} />
      </div>

      {error && <Card className="p-4 border border-bad/40 text-sm text-bad">{error}</Card>}

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2 anim-fade-up">
          <CardHeader title="Installed Certificates" subtitle={`${certs.length} certificate(s) read via openssl x509`} icon={FileKey} />
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px]">
              <thead>
                <tr>
                  <Th>Domain</Th>
                  <Th>Issuer</Th>
                  <Th>Expires</Th>
                  <Th>Status</Th>
                  <Th className="text-right">Actions</Th>
                </tr>
              </thead>
              <tbody>
                {certs.map((c) => (
                  <tr key={c.id} className="hover:bg-hover/60 transition">
                    <Td>
                      <p className="text-sm font-medium text-fg">{c.domain}</p>
                      <p className="text-[11px] font-mono text-fg-3 truncate max-w-[200px]">{c.serial}</p>
                    </Td>
                    <Td className="text-xs text-fg-2">{c.issuer}</Td>
                    <Td className="text-xs tabular">{c.expiresAt ? fmtDate(c.expiresAt) : "—"}</Td>
                    <Td><Badge tone={c.status === "active" ? "ok" : "bad"} dot>{c.status}</Badge></Td>
                    <Td className="text-right">
                      <Button size="sm" variant="ghost" icon={RotateCcw} loading={renewing === c.domain} disabled={!certbotInstalled} onClick={() => renew(c.domain)}>
                        Renew
                      </Button>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!loading && certs.length === 0 && (
              <EmptyState
                compact
                icon={ShieldCheck}
                title="No certificates found in /etc/letsencrypt/live"
                description={certbotInstalled ? "Issue a Let's Encrypt certificate for a domain whose DNS A record points to this server." : "Install certbot on the server to issue Let's Encrypt certificates."}
                className="m-4"
                action={certbotInstalled ? <Button size="sm" onClick={() => setIssueOpen(true)}>Issue certificate</Button> : undefined}
              />
            )}
          </div>
        </Card>

        <Card className="anim-fade-up" style={{ animationDelay: "80ms" }}>
          <CardHeader title="ACME / Certbot Info" subtitle="Host status" icon={Lock} />
          <div className="px-5 pb-5 space-y-3">
            <div className="rounded-xl border border-line bg-field px-3 py-1">
              <KV k="certbot binary" v={certbotInstalled ? "available" : "not installed"} />
              <KV k="Cert store" v="/etc/letsencrypt/live" mono />
              <KV k="Nginx plugin" v="certbot --nginx" mono />
            </div>
            {!certbotInstalled && (
              <p className="text-xs text-fg-3 leading-relaxed">
                Install with <span className="font-mono text-fg-2">apt-get install -y certbot python3-certbot-nginx</span> in Terminal to enable live issuance.
              </p>
            )}
          </div>
        </Card>
      </div>

      <IssueSslModal open={issueOpen} certbotInstalled={certbotInstalled} onClose={() => setIssueOpen(false)} onIssued={loadSsl} />
    </div>
  );
}

function IssueSslModal({ open, certbotInstalled, onClose, onIssued }: { open: boolean; certbotInstalled: boolean; onClose: () => void; onIssued: () => void }) {
  const p = usePanel();
  const [domain, setDomain] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setDomain(p.domains[0]?.name || "");
      setEmail("");
    }
  }, [open, p.domains]);

  const submit = async () => {
    if (!domain.trim() || busy) return;
    setBusy(true);
    try {
      await apiFetch("/api/ssl/issue", {
        method: "POST",
        body: JSON.stringify({ domain: domain.trim(), email: email.trim() || undefined }),
      });
      p.toast(`SSL issued for ${domain.trim()}`, "Certbot configured HTTPS and reloaded Nginx", "ok");
      onClose();
      onIssued();
    } catch (err: any) {
      p.toast("SSL issuance failed", err?.message || "certbot error", "bad");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Issue Let's Encrypt certificate"
      description="Runs certbot --nginx on the host (DNS A record must already point to this server)."
      icon={ShieldCheck}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button icon={ShieldCheck} loading={busy} disabled={!domain.trim() || !certbotInstalled} onClick={submit}>
            Issue certificate
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {p.domains.length > 0 ? (
          <Field label="Hosted domain">
            <Select ariaLabel="Hosted domain" value={domain} onChange={setDomain} options={p.domains.map((d) => ({ value: d.name, label: d.name }))} />
          </Field>
        ) : (
          <Field label="Domain name">
            <Input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="example.com" />
          </Field>
        )}
        <Field label="ACME Email (optional)">
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="admin@example.com" />
        </Field>
        {!certbotInstalled && (
          <p className="text-xs text-warn">certbot is not installed on this host yet.</p>
        )}
      </div>
    </Modal>
  );
}
