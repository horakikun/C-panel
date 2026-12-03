import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowUpRight, Check, ExternalLink, FileText, FolderOpen, Globe, HardDrive, Network, Plus, Power, RefreshCw, RotateCcw, Search, ShieldCheck, Trash2 } from "lucide-react";
import { usePanel } from "../store";
import { SPECS, fmtDate, fmtMB, uid } from "../data/mock";
import type { Domain, DnsRecord } from "../types";
import { Badge, Button, Card, ConfirmModal, CopyButton, Drawer, Dropdown, EmptyState, Field, IconBtn, Input, KV, Modal, PageHeader, Progress, RadioCard, Select, Stat, Stepper, Tabs, Td, Th, TaskList, Toggle, Checkbox, type Tone } from "../components/ui";

const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;
const APPS = ["Empty site", "WordPress", "Laravel", "Node.js app", "Python app", "Static site", "Docker container"];
const PHP = ["8.3", "8.2", "8.1", "8.0", "7.4", "None"];

type Filter = "all" | "active" | "provisioning" | "noss" | "suspended";
const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "provisioning", label: "Provisioning" },
  { id: "noss", label: "No SSL" },
  { id: "suspended", label: "Suspended" },
];

export const statusTone = (s: Domain["status"]): Tone => (s === "active" ? "ok" : s === "provisioning" ? "warn" : "bad");

export function Domains() {
  const p = usePanel();
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [wizard, setWizard] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState<Domain | null>(null);

  useEffect(() => {
    if (p.params.create) setWizard(true);
    if (typeof p.params.open === "string") setSelected(p.params.open);
  }, [p.params]);

  const count = (f: Filter) => (f === "all" ? p.domains.length : f === "noss" ? p.domains.filter((d) => !d.ssl).length : p.domains.filter((d) => d.status === f).length);
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return p.domains.filter((d) => (!s || d.name.includes(s) || d.app.toLowerCase().includes(s)) && (filter === "all" || (filter === "noss" ? !d.ssl : d.status === filter)));
  }, [p.domains, q, filter]);

  const closeWizard = useRef(() => setWizard(false));
  const totalDisk = p.domains.reduce((a, d) => a + d.disk, 0);
  const totalBw = p.domains.reduce((a, d) => a + d.bandwidth, 0);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Workspace"
        title="Websites & Domains"
        subtitle="Every domain gets its own virtual host, PHP runtime and document root. Point DNS, then switch on a free certificate."
        actions={
          <Button icon={Plus} onClick={() => setWizard(true)}>
            Add domain
          </Button>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Total domains" value={p.domains.length} sub={`${count("active")} active · ${count("suspended")} suspended`} icon={Globe} tone="accent" className="anim-fade-up" />
        <Stat label="SSL secured" value={p.domains.filter((d) => d.ssl).length} sub={`${count("noss")} without a certificate`} icon={ShieldCheck} tone="ok" className="anim-fade-up" style={{ animationDelay: "60ms" }} />
        <Stat label="Disk used" value={fmtMB(totalDisk)} sub="across all document roots" icon={HardDrive} tone="info" className="anim-fade-up" style={{ animationDelay: "120ms" }} />
        <Stat label="Bandwidth · 30d" value={`${totalBw.toFixed(1)} GB`} sub="of 5 TB monthly allowance" icon={Network} tone="accent" className="anim-fade-up" style={{ animationDelay: "180ms" }} />
      </div>

      <Card className="anim-fade-up" style={{ animationDelay: "120ms" }}>
        <div className="flex flex-col gap-3 md:flex-row md:items-center px-4 pt-4 pb-3">
          <Input icon={Search} placeholder="Search domains or apps…" value={q} onChange={(e) => setQ(e.target.value)} className="md:w-72" />
          <Tabs tabs={FILTERS.map((f) => ({ id: f.id, label: f.label, count: count(f.id) }))} value={filter} onChange={setFilter} className="md:ml-2" />
          <div className="md:ml-auto flex items-center gap-2 text-xs text-fg-3">
            <span className="hidden lg:inline">Point A records to</span>
            <span className="font-mono text-fg">{SPECS.ipv4}</span>
            <CopyButton text={SPECS.ipv4} size="sm" />
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px]">
            <thead>
              <tr>
                <Th>Domain</Th>
                <Th>Status</Th>
                <Th>Document root</Th>
                <Th>PHP</Th>
                <Th>SSL</Th>
                <Th>Disk</Th>
                <Th>Bandwidth</Th>
                <Th className="text-right">Actions</Th>
              </tr>
            </thead>
            <tbody>
              {list.map((d) => (
                <tr key={d.id} className="hover:bg-hover/60 transition">
                  <Td>
                    <div className="flex items-center gap-3">
                      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-accent/12 text-accent text-xs font-semibold uppercase">{d.name[0]}</span>
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-fg truncate">{d.name}</p>
                        <p className="text-[11px] text-fg-3 truncate">{d.app}</p>
                      </div>
                    </div>
                  </Td>
                  <Td>
                    <Badge tone={statusTone(d.status)} dot pulse={d.status === "provisioning"}>
                      {d.status}
                    </Badge>
                  </Td>
                  <Td className="max-w-[220px]">
                    <span className="font-mono text-xs truncate block text-fg-2">{d.root}</span>
                  </Td>
                  <Td>
                    <span className="font-mono text-xs">{d.php === "None" ? "—" : `PHP ${d.php}`}</span>
                  </Td>
                  <Td>{d.ssl ? <Badge tone="ok"><ShieldCheck className="h-3 w-3" /> Secured</Badge> : <Badge tone="neutral">No certificate</Badge>}</Td>
                  <Td>
                    <div className="w-28">
                      <p className="text-xs tabular text-fg">{fmtMB(d.disk)}</p>
                      <Progress value={Math.min(100, (d.disk / 2048) * 100)} size="sm" className="mt-1" />
                    </div>
                  </Td>
                  <Td className="tabular">{d.bandwidth.toFixed(1)} GB</Td>
                  <Td>
                    <div className="flex items-center justify-end gap-1">
                      <IconBtn icon={ExternalLink} label="Open site" onClick={() => p.toast(`https://${d.name}`, "Site preview opens here once DNS resolves", "info")} />
                      <Button size="sm" variant="ghost" onClick={() => setSelected(d.id)}>
                        Details
                      </Button>
                      <Dropdown
                        trigger={<IconBtn icon={RefreshCw} label="More" className="rotate-90" />}
                        items={[
                          { label: "File manager", icon: FolderOpen, onClick: () => p.navigate("files") },
                          { label: "Create backup", icon: FileText, onClick: () => p.addBackup({ name: `files-${d.name}-${new Date().toISOString().slice(0, 10)}`, type: "files", size: d.disk, storage: "Local NVMe" }) },
                          d.status === "suspended"
                            ? { label: "Activate", icon: Power, onClick: () => { p.updateDomain(d.id, { status: "active" }); p.addActivity(`${d.name} activated`, "ok"); p.toast(`${d.name} activated`, undefined, "ok"); } }
                            : { label: "Suspend", icon: Power, onClick: () => { p.updateDomain(d.id, { status: "suspended" }); p.addActivity(`${d.name} suspended`, "warn"); p.toast(`${d.name} suspended`, "Web server returns 503 for this domain", "warn"); } },
                          { label: "Delete domain", icon: Trash2, danger: true, onClick: () => setConfirmDel(d) },
                        ]}
                      />
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
          {list.length === 0 && <EmptyState compact icon={Globe} title="No domains match" description="Try another filter or add a new domain." action={<Button size="sm" icon={Plus} onClick={() => setWizard(true)}>Add domain</Button>} className="m-4" />}
        </div>
      </Card>

      <AddDomainWizard open={wizard} onClose={() => closeWizard.current()} />
      <DomainDrawer domainId={selected} onClose={() => setSelected(null)} />
      <ConfirmModal
        open={!!confirmDel}
        onClose={() => setConfirmDel(null)}
        onConfirm={() => {
          if (confirmDel) {
            p.deleteDomain(confirmDel.id);
            p.addActivity(`${confirmDel.name} deleted`, "warn");
            p.toast(`${confirmDel.name} deleted`, "vhost, document root and certificate removed", "info");
            if (selected === confirmDel.id) setSelected(null);
          }
          setConfirmDel(null);
        }}
        title={`Delete ${confirmDel?.name ?? "domain"}?`}
        description="This removes the virtual host, the document root and any certificate issued for it. Off-site backups are kept for 14 days."
      />
    </div>
  );
}

/* ───────── Add domain wizard ───────── */
function AddDomainWizard({ open, onClose }: { open: boolean; onClose: () => void }) {
  const p = usePanel();
  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  const [www, setWww] = useState(true);
  const [root, setRoot] = useState("");
  const [rootTouched, setRootTouched] = useState(false);
  const [server, setServer] = useState<"Nginx" | "Apache">("Nginx");
  const [php, setPhp] = useState("8.3");
  const [app, setApp] = useState("Empty site");
  const [ssl, setSsl] = useState(true);
  const [force, setForce] = useState(true);
  const [hsts, setHsts] = useState(false);
  const [backup, setBackup] = useState(true);
  const [err, setErr] = useState("");
  const [phase, setPhase] = useState<"form" | "running" | "done">("form");
  const [taskIdx, setTaskIdx] = useState(0);
  const [dnsCheck, setDnsCheck] = useState<"idle" | "checking" | "done">("idle");
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (open) {
      setStep(0); setName(""); setWww(true); setRoot(""); setRootTouched(false); setServer("Nginx"); setPhp("8.3"); setApp("Empty site");
      setSsl(true); setForce(true); setHsts(false); setBackup(true); setErr(""); setPhase("form"); setTaskIdx(0); setDnsCheck("idle");
    }
  }, [open]);
  useEffect(() => {
    if (!rootTouched) setRoot(`/home/admin/domains/${name.trim().toLowerCase() || "example.com"}/public_html`);
  }, [name, rootTouched]);

  const clean = name.trim().toLowerCase();
  const valid = DOMAIN_RE.test(clean);
  const exists = p.domains.some((d) => d.name === clean);

  const tasks = useMemo(
    () => [
      "Creating document root and default index",
      `Configuring ${server} virtual host${www ? " + www alias" : ""}`,
      php === "None" ? "Skipping PHP-FPM pool (static / custom runtime)" : `Creating PHP ${php}-FPM pool (ondemand, 2 workers)`,
      ssl ? "Requesting Let's Encrypt certificate (ECDSA P-256)" : "Skipping TLS — HTTP only",
      backup ? "Adding domain to daily backup set" : "Skipping backups",
      "Reloading web server and running health check",
    ],
    [server, www, php, ssl, backup]
  );

  const next = () => {
    if (step === 0) {
      if (!valid) return setErr("Enter a valid domain, e.g. shop.example.com");
      if (exists) return setErr("This domain is already hosted on this server");
    }
    setErr("");
    setStep((s) => s + 1);
  };
  const create = () => {
    setPhase("running");
    setTaskIdx(0);
    p.addDomain({ name: clean, root: root.trim(), php, server, app, forceHttps: force, hsts, backup, ssl });
  };
  useEffect(() => {
    if (phase !== "running") return;
    if (taskIdx >= tasks.length) {
      setPhase("done");
      const t = setTimeout(() => closeRef.current(), 1100);
      return () => clearTimeout(t);
    }
    const t = setTimeout(() => setTaskIdx((i) => i + 1), 480);
    return () => clearTimeout(t);
  }, [phase, taskIdx, tasks.length]);

  const steps = ["Domain", "Hosting", "Security", "Review"];
  const busy = phase !== "form";

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add a domain"
      description={busy ? "Provisioning — keep this panel open." : "Four short steps. You can change everything later."}
      icon={Globe}
      size="lg"
      footer={
        busy ? (
          <span className="text-xs text-fg-3 w-full text-center">{phase === "done" ? "Done — the domain is being activated in the background." : "Running provisioning tasks…"}</span>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <div className="flex-1" />
            {step > 0 && <Button variant="outline" onClick={() => setStep((s) => s - 1)}>Back</Button>}
            {step < 3 ? <Button onClick={next}>Continue</Button> : <Button icon={Check} onClick={create} disabled={!valid || exists}>Create domain</Button>}
          </>
        )
      }
    >
      {busy ? (
        <div className="space-y-4">
          <div className="rounded-xl border border-line bg-field p-4 flex items-center gap-3">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-accent/12 text-accent">
              <Globe className="h-5 w-5" />
            </span>
            <div>
              <p className="text-sm font-medium text-fg">{clean}</p>
              <p className="text-xs text-fg-3">{root}</p>
            </div>
            {phase === "done" && <Badge tone="ok" className="ml-auto"><Check className="h-3 w-3" /> Created</Badge>}
          </div>
          <TaskList tasks={tasks} current={taskIdx} />
        </div>
      ) : (
        <div className="space-y-6">
          <Stepper steps={steps} current={step} />

          {step === 0 && (
            <div className="space-y-4 anim-fade-in">
              <Field label="Domain name" error={err} hint="Lowercase letters, numbers and hyphens. Subdomains of domains you host are fine.">
                <Input icon={Globe} placeholder="shop.example.com" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
              </Field>
              <Checkbox checked={www} onChange={setWww} label={<>Also create <span className="font-mono text-fg">www.{clean || "example.com"}</span></>} />
              <div className="rounded-xl border border-line bg-field p-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="text-xs text-fg-2">
                    <p className="font-medium text-fg mb-1">Point these records at Horeki</p>
                    <p className="font-mono">
                      A&nbsp;&nbsp;@ → {SPECS.ipv4} &nbsp;·&nbsp; A&nbsp;&nbsp;www → {SPECS.ipv4}
                    </p>
                  </div>
                  <Button size="sm" variant="outline" loading={dnsCheck === "checking"} onClick={() => { setDnsCheck("checking"); setTimeout(() => setDnsCheck("done"), 1300); }}>
                    Check DNS
                  </Button>
                </div>
                {dnsCheck === "done" && (
                  <p className="mt-2 text-xs text-warn flex items-center gap-1.5">
                    <AlertTriangle className="h-3.5 w-3.5" /> No A record found yet — the site will be reachable via its preview URL until DNS propagates.
                  </p>
                )}
              </div>
            </div>
          )}

          {step === 1 && (
            <div className="space-y-4 anim-fade-in">
              <Field label="Document root" hint="Where this site's files live. Editing the domain name updates the default.">
                <Input value={root} onChange={(e) => { setRoot(e.target.value); setRootTouched(true); }} className="font-mono text-xs" />
              </Field>
              <div>
                <p className="mb-1.5 text-xs font-medium text-fg-2">Web server</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  <RadioCard selected={server === "Nginx"} onClick={() => setServer("Nginx")} title="Nginx + PHP-FPM" description="Recommended · fastcgi · HTTP/2 · brotli" badge={<Badge tone="accent">Default</Badge>} />
                  <RadioCard selected={server === "Apache"} onClick={() => setServer("Apache")} title="Apache 2.4 + mod_php" description=".htaccess overrides · mod_rewrite" />
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="PHP version">
                  <Select value={php} onChange={setPhp} options={PHP.map((v) => ({ value: v, label: v === "None" ? "No PHP (static / custom runtime)" : `PHP ${v}${v === "8.3" ? " · recommended" : v === "7.4" ? " · EOL" : ""}` }))} />
                </Field>
                <Field label="Start from">
                  <Select value={app} onChange={setApp} options={APPS.map((a) => ({ value: a, label: a }))} />
                </Field>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-2 anim-fade-in">
                <div className="rounded-xl border border-line bg-field divide-y divide-line">
                  <Toggle checked={ssl} onChange={setSsl} label="Issue a free Let's Encrypt certificate" description="DV certificate · ECDSA P-256 · 90 days · renews automatically at day 60" className="px-4" />
                  <Toggle checked={force} onChange={setForce} label="Force HTTPS" description="301 redirect all HTTP traffic to HTTPS" className="px-4" disabled={!ssl} />
                  <Toggle checked={hsts} onChange={setHsts} label="HSTS (strict-transport-security)" description="max-age=31536000 · browsers remember HTTPS-only" className="px-4" disabled={!ssl} />
                  <Toggle checked={backup} onChange={setBackup} label="Include in daily backup" description="Snapshot at 03:00 → S3 · retained 14 days" className="px-4" />
                </div>
                <p className="text-[11px] text-fg-3 pt-2">The certificate is requested as soon as the domain resolves to this server. You can also issue it later from the domain's SSL tab.</p>
            </div>
          )}

          {step === 3 && (
            <div className="anim-fade-in rounded-xl border border-line bg-field px-4 py-1">
              <KV k="Domain" v={`${clean}${www ? ` + www.${clean}` : ""}`} mono />
              <KV k="Document root" v={root} mono />
              <KV k="Web server" v={`${server}${php === "None" ? "" : ` · PHP ${php}-FPM`}`} />
              <KV k="Application" v={app} />
              <KV k="TLS" v={ssl ? "Let's Encrypt DV · auto-renew" : "None (HTTP only)"} />
              <KV k="HTTPS redirect" v={ssl && force ? "301 → HTTPS" : "Off"} />
              <KV k="HSTS" v={ssl && hsts ? "Enabled (1 year)" : "Off"} />
              <KV k="Backups" v={backup ? "Daily · S3" : "Manual only"} />
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

/* ───────── Domain drawer ───────── */
type DrawerTab = "overview" | "ssl" | "dns" | "danger";
const TABS: { id: DrawerTab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "ssl", label: "SSL & security" },
  { id: "dns", label: "DNS records" },
  { id: "danger", label: "Danger zone" },
];

function DomainDrawer({ domainId, onClose }: { domainId: string | null; onClose: () => void }) {
  const p = usePanel();
  const d = p.domains.find((x) => x.id === domainId);
  const [tab, setTab] = useState<DrawerTab>("overview");
  const [busy, setBusy] = useState(false);
  const [revoke, setRevoke] = useState(false);
  const [del, setDel] = useState(false);
  const [rec, setRec] = useState({ type: "A", host: "", value: "", ttl: 3600 });
  useEffect(() => setTab("overview"), [domainId]);
  if (!d) return <Drawer open={false} onClose={onClose} title="">{null}</Drawer>;

  const cert = p.certs.find((c) => c.domainId === d.id);
  const daysLeft = cert ? cert.validDays - cert.issuedDaysAgo : 0;

  const issueOrRenew = () => {
    setBusy(true);
    setTimeout(() => {
      if (cert) {
        p.updateCert(cert.id, { status: "issuing" });
        setTimeout(() => {
          p.updateCert(cert.id, { status: "active", issuedDaysAgo: 0 });
          p.addActivity(`SSL certificate for ${d.name} renewed`, "ok");
          p.toast(`SSL renewed for ${d.name}`, "New certificate valid for 90 days", "ok");
        }, 2200);
      } else {
        p.addCert({ domainId: d.id, domain: d.name, issuer: "Let's Encrypt R12", keyType: "ECDSA P-256", validDays: 90, autoRenew: true, status: "issuing", sans: [d.name, `www.${d.name}`] });
      }
      setBusy(false);
    }, 1200);
  };

  const updateDns = (dns: DnsRecord[]) => p.updateDomain(d.id, { dns });
  const addRecord = () => {
    if (!rec.host.trim() || !rec.value.trim()) return;
    updateDns([...d.dns, { id: uid(), type: rec.type as DnsRecord["type"], host: rec.host.trim(), value: rec.value.trim(), ttl: rec.ttl }]);
    setRec({ type: "A", host: "", value: "", ttl: 3600 });
    p.toast("DNS record added", "Propagation typically takes 5–10 minutes", "ok");
  };

  return (
    <>
      <Drawer
        open={!!d}
        onClose={onClose}
        title={
          <span className="flex items-center gap-3">
            {d.name}
            <Badge tone={statusTone(d.status)} dot pulse={d.status === "provisioning"}>
              {d.status}
            </Badge>
          </span>
        }
        subtitle={`${d.app} · created ${fmtDate(d.createdAt)}`}
        headerExtra={<Button size="sm" variant="outline" icon={ExternalLink} onClick={() => p.toast(`https://${d.name}`, "Site preview opens here once DNS resolves", "info")}>Open</Button>}
        footer={
          tab === "overview" ? (
            <>
              <Button variant="outline" icon={FolderOpen} onClick={() => p.navigate("files")}>Files</Button>
              <Button variant="outline" icon={FileText} onClick={() => p.navigate("logs")}>Logs</Button>
              <Button icon={ArrowUpRight} onClick={() => setTab("ssl")}>
                {cert ? "Manage SSL" : "Enable SSL"}
              </Button>
            </>
          ) : tab === "ssl" ? (
            <>
              {cert && (
                <Button variant="danger" onClick={() => setRevoke(true)}>
                  Revoke certificate
                </Button>
              )}
              <Button icon={RotateCcw} loading={busy} onClick={issueOrRenew}>
                {cert ? "Renew now" : "Issue free certificate"}
              </Button>
            </>
          ) : tab === "danger" ? (
            <>
              <Button
                variant={d.status === "suspended" ? "outline" : "outline"}
                icon={Power}
                onClick={() => {
                  const next = d.status === "suspended" ? "active" : "suspended";
                  p.updateDomain(d.id, { status: next });
                  p.toast(`${d.name} ${next === "active" ? "activated" : "suspended"}`, undefined, next === "active" ? "ok" : "warn");
                }}
              >
                {d.status === "suspended" ? "Activate domain" : "Suspend domain"}
              </Button>
              <Button variant="danger" icon={Trash2} onClick={() => setDel(true)}>
                Delete domain
              </Button>
            </>
          ) : undefined
        }
      >
        <Tabs tabs={TABS} value={tab} onChange={setTab} className="mb-5" />

        {tab === "overview" && (
          <div className="space-y-5 anim-fade-in">
            <div className="grid grid-cols-3 gap-3">
              <MiniStat label="Disk" value={fmtMB(d.disk)} />
              <MiniStat label="Bandwidth" value={`${d.bandwidth.toFixed(1)} GB`} />
              <MiniStat label="TLS" value={cert ? `${daysLeft}d left` : "None"} tone={cert ? (daysLeft <= 15 ? "warn" : "ok") : "bad"} />
            </div>
            <div className="rounded-xl border border-line bg-field px-4 py-1">
              <KV k="Status" v={d.status} />
              <KV k="Document root" v={d.root} mono />
              <KV k="Web server" v={`${d.server}${d.php === "None" ? "" : ` · PHP ${d.php}-FPM`}`} />
              <KV k="Application" v={d.app} />
              <KV k="HTTPS redirect" v={d.forceHttps ? "301 → HTTPS" : "Off"} />
              <KV k="HSTS" v={d.hsts ? "Enabled" : "Off"} />
              <KV k="Daily backup" v={d.backup ? "03:00 → S3" : "Disabled"} />
              <KV k="Preview URL" v={`https://${d.name}.preview.horeki.host`} mono />
            </div>
            <div className="rounded-xl border border-line bg-field p-4">
              <p className="text-xs font-medium text-fg mb-2">Quick actions</p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" icon={FileText} onClick={() => p.addBackup({ name: `files-${d.name}-${new Date().toISOString().slice(0, 10)}`, type: "files", size: d.disk, storage: "Local NVMe" })}>Backup now</Button>
                <Button size="sm" variant="outline" icon={RefreshCw} onClick={() => p.toast(`${d.server} reloaded`, `Virtual host for ${d.name} reloaded`, "ok")}>Reload vhost</Button>
                <Button size="sm" variant="outline" icon={Globe} onClick={() => setTab("dns")}>Edit DNS</Button>
              </div>
            </div>
          </div>
        )}

        {tab === "ssl" && (
          <div className="space-y-5 anim-fade-in">
            {cert ? (
              <>
                <div className="rounded-xl border border-line bg-field p-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <span className="grid h-10 w-10 place-items-center rounded-xl bg-ok/12 text-ok">
                        <ShieldCheck className="h-5 w-5" />
                      </span>
                      <div>
                        <p className="text-sm font-medium text-fg">{cert.issuer}</p>
                        <p className="text-xs text-fg-3">{cert.keyType} · grade {cert.grade}</p>
                      </div>
                    </div>
                    <Badge tone={cert.status === "active" ? "ok" : cert.status === "issuing" ? "warn" : "bad"} dot pulse={cert.status === "issuing"}>
                      {cert.status}
                    </Badge>
                  </div>
                  <div className="mt-4">
                    <div className="flex items-center justify-between text-xs mb-1.5">
                      <span className="text-fg-3">Validity</span>
                      <span className="tabular text-fg">
                        {daysLeft} of {cert.validDays} days left
                      </span>
                    </div>
                    <Progress value={(daysLeft / cert.validDays) * 100} tone={daysLeft <= 0 ? "bad" : daysLeft <= 15 ? "warn" : "ok"} />
                  </div>
                  <div className="mt-2">
                    <KV k="Issued" v={fmtDate(Date.now() - cert.issuedDaysAgo * 86400000)} />
                    <KV k="Expires" v={fmtDate(Date.now() + daysLeft * 86400000)} />
                    <KV k="Covers" v={cert.sans.join(", ")} />
                  </div>
                </div>
                <div className="rounded-xl border border-line bg-field divide-y divide-line">
                  <Toggle checked={cert.autoRenew} onChange={(v) => p.updateCert(cert.id, { autoRenew: v })} label="Auto-renew" description="Renew at day 60 via certbot · reload nginx on success" className="px-4" />
                  <Toggle checked={d.forceHttps} onChange={(v) => p.updateDomain(d.id, { forceHttps: v })} label="Force HTTPS" description="301 redirect for every HTTP request" className="px-4" />
                  <Toggle checked={d.hsts} onChange={(v) => p.updateDomain(d.id, { hsts: v })} label="HSTS" description="max-age=31536000; includeSubDomains" className="px-4" />
                </div>
              </>
            ) : (
              <EmptyState
                icon={ShieldCheck}
                title="No certificate for this domain"
                description="A free Let's Encrypt DV certificate takes about 25 seconds. Make sure the domain's A record points to this server first."
                action={
                  <Button icon={ShieldCheck} loading={busy} onClick={issueOrRenew}>
                    Issue free certificate
                  </Button>
                }
              />
            )}
          </div>
        )}

        {tab === "dns" && (
          <div className="space-y-4 anim-fade-in">
            <p className="text-xs text-fg-3">Records are served by {SPECS.nameservers}. Changes propagate in 5–10 minutes.</p>
            <div className="rounded-xl border border-line overflow-hidden">
              <table className="w-full">
                <thead>
                  <tr>
                    <Th>Type</Th>
                    <Th>Host</Th>
                    <Th>Value</Th>
                    <Th>TTL</Th>
                    <Th />
                  </tr>
                </thead>
                <tbody>
                  {d.dns.map((r) => (
                    <tr key={r.id} className="hover:bg-hover/60">
                      <Td>
                        <Badge tone={r.type === "A" || r.type === "AAAA" ? "accent" : "neutral"}>{r.type}</Badge>
                      </Td>
                      <Td className="font-mono text-xs">{r.host}</Td>
                      <Td className="font-mono text-xs max-w-[260px]">
                        <span className="block truncate">{r.priority !== undefined ? `${r.priority} ` : ""}{r.value}</span>
                      </Td>
                      <Td>
                        <Select h="sm" value={String(r.ttl)} onChange={(v) => updateDns(d.dns.map((x) => (x.id === r.id ? { ...x, ttl: Number(v) } : x)))} options={[300, 3600, 14400, 86400].map((t) => ({ value: String(t), label: t >= 3600 ? `${t / 3600}h` : `${t / 60}m` }))} className="w-24" />
                      </Td>
                      <Td className="text-right">
                        <IconBtn icon={Trash2} label="Delete record" className="h-8 w-8" onClick={() => updateDns(d.dns.filter((x) => x.id !== r.id))} />
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="rounded-xl border border-dashed border-line-2 p-3">
              <p className="text-xs font-medium text-fg mb-2">Add a record</p>
              <div className="grid grid-cols-2 sm:grid-cols-[110px_1fr_1.4fr_110px_auto] gap-2">
                <Select h="sm" value={rec.type} onChange={(v) => setRec({ ...rec, type: v })} options={["A", "AAAA", "CNAME", "MX", "TXT"].map((t) => ({ value: t, label: t }))} />
                <Input value={rec.host} onChange={(e) => setRec({ ...rec, host: e.target.value })} placeholder="@" className="h-9 font-mono text-xs" />
                <Input value={rec.value} onChange={(e) => setRec({ ...rec, value: e.target.value })} placeholder={rec.type === "A" ? SPECS.ipv4 : "value"} className="h-9 font-mono text-xs" />
                <Select h="sm" value={String(rec.ttl)} onChange={(v) => setRec({ ...rec, ttl: Number(v) })} options={[300, 3600, 14400, 86400].map((t) => ({ value: String(t), label: t >= 3600 ? `${t / 3600}h` : `${t / 60}m` }))} />
                <Button size="sm" icon={Plus} onClick={addRecord} disabled={!rec.host.trim() || !rec.value.trim()}>Add</Button>
              </div>
            </div>
          </div>
        )}

        {tab === "danger" && (
          <div className="space-y-4 anim-fade-in">
            <div className="rounded-xl border border-warn/30 bg-warn/8 p-4 flex items-start gap-3">
              <AlertTriangle className="h-4 w-4 text-warn mt-0.5" />
              <div className="text-xs text-fg-2 leading-relaxed">
                <p className="font-medium text-fg">Suspend</p>
                A suspended domain returns HTTP 503 for every request. Files, databases and certificates stay in place.
              </div>
            </div>
            <div className="rounded-xl border border-bad/30 bg-bad/8 p-4 flex items-start gap-3">
              <Trash2 className="h-4 w-4 text-bad mt-0.5" />
              <div className="text-xs text-fg-2 leading-relaxed">
                <p className="font-medium text-fg">Delete permanently</p>
                Removes the vhost, document root ({fmtMB(d.disk)}) and the TLS certificate. Restore from an off-site backup within 14 days if needed.
              </div>
            </div>
          </div>
        )}
      </Drawer>

      <ConfirmModal
        open={revoke}
        onClose={() => setRevoke(false)}
        onConfirm={() => {
          if (cert) {
            p.deleteCert(cert.id);
            p.addActivity(`Certificate for ${d.name} revoked`, "warn");
            p.toast(`Certificate for ${d.name} revoked`, "Visitors will now see a security warning", "warn");
          }
          setRevoke(false);
        }}
        title="Revoke certificate?"
        description="The certificate is removed from the web server and deleted from this panel. You can issue a new one at any time."
        confirmLabel="Revoke"
      />
      <ConfirmModal
        open={del}
        onClose={() => setDel(false)}
        onConfirm={() => {
          p.deleteDomain(d.id);
          p.addActivity(`${d.name} deleted`, "warn");
          p.toast(`${d.name} deleted`, "vhost, document root and certificate removed", "info");
          setDel(false);
          onClose();
        }}
        title={`Delete ${d.name}?`}
        description="This cannot be undone from the panel. Active backups remain in S3 for 14 days."
      />
    </>
  );
}

function MiniStat({ label, value, tone = "neutral" }: { label: string; value: string; tone?: Tone }) {
  const tones: Record<Tone, string> = { ok: "text-ok", warn: "text-warn", bad: "text-bad", info: "text-info", accent: "text-accent", neutral: "text-fg" };
  return (
    <div className="rounded-xl border border-line bg-field p-3">
      <p className="text-[11px] text-fg-3">{label}</p>
      <p className={`text-base font-semibold tabular mt-0.5 ${tones[tone]}`}>{value}</p>
    </div>
  );
}
