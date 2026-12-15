import { useEffect, useState } from "react";
import { AlertTriangle, KeyRound, Plus, RefreshCw, ShieldAlert, ShieldCheck, Trash2 } from "lucide-react";
import { usePanel } from "../store";
import { apiFetch } from "../utils/api";
import { fmtDateTime } from "../data/mock";
import { Badge, Button, Card, CardHeader, Field, IconBtn, Input, PageHeader, Select, Td, Th } from "../components/ui";

export function SecurityPage() {
  const p = usePanel();
  const [blockedIps, setBlockedIps] = useState<{ id: string; ip: string; reason: string; createdAt: string }[]>([]);
  const [rules, setRules] = useState<{ id: string; port: string; proto: string; action: string; note: string }[]>([]);
  const [sshKeys, setSshKeys] = useState<{ id: string; type: string; label: string; preview: string }[]>([]);
  const [crashes, setCrashes] = useState<{ id: string; source: string; message: string; page: string; time: string }[]>([]);

  const [ipInput, setIpInput] = useState("");
  const [ipReason, setIpReason] = useState("");
  const [portInput, setPortInput] = useState("");
  const [protoInput, setProtoInput] = useState("tcp");
  const [actionInput, setActionInput] = useState("allow");
  const [noteInput, setNoteInput] = useState("");
  const [sshInput, setSshInput] = useState("");

  const load = async () => {
    try {
      const [sec, cr] = await Promise.all([
        apiFetch<{ blockedIps: any[]; firewallRules: any[]; sshKeys: any[] }>("/api/security"),
        apiFetch<{ crashes: any[] }>("/api/diagnostics/crashes"),
      ]);
      setBlockedIps(sec.blockedIps || []);
      setRules(sec.firewallRules || []);
      setSshKeys(sec.sshKeys || []);
      setCrashes(cr.crashes || []);
    } catch (err: any) {
      p.toast("Security load error", err.message, "bad");
    }
  };

  useEffect(() => { void load(); }, []);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Security"
        title="Security, Firewall & Crash Reports"
        subtitle="Manage IP bans, UFW firewall ports, OpenSSH authorized keys, and automatic frontend/backend crash diagnostics."
        actions={<Button size="sm" variant="outline" icon={RefreshCw} onClick={() => void load()}>Refresh</Button>}
      />

      <div className="grid gap-4 xl:grid-cols-2">
        {/* IP Blocker */}
        <Card>
          <CardHeader title="IP Blocker" subtitle="Blocks IPs via UFW and panel state" icon={ShieldAlert} />
          <div className="px-5 pb-5 space-y-4">
            <div className="flex gap-2">
              <Input value={ipInput} onChange={(e) => setIpInput(e.target.value)} placeholder="198.51.100.42" className="font-mono text-xs flex-1" />
              <Input value={ipReason} onChange={(e) => setIpReason(e.target.value)} placeholder="Reason (optional)" className="text-xs flex-1" />
              <Button
                size="sm"
                icon={Plus}
                disabled={!ipInput.trim()}
                onClick={async () => {
                  try {
                    await apiFetch("/api/security/block-ip", { method: "POST", body: JSON.stringify({ ip: ipInput.trim(), reason: ipReason.trim() }) });
                    setIpInput(""); setIpReason("");
                    p.toast("IP Blocked", "Added to firewall deny list", "warn");
                    await load();
                  } catch (e: any) { p.toast("Block failed", e.message, "bad"); }
                }}
              >
                Block
              </Button>
            </div>
            <div className="rounded-xl border border-line overflow-hidden">
              <table className="w-full">
                <thead><tr><Th>IP Address</Th><Th>Reason</Th><Th className="text-right">Unblock</Th></tr></thead>
                <tbody>
                  {blockedIps.map((b) => (
                    <tr key={b.id}>
                      <Td className="font-mono text-xs text-bad">{b.ip}</Td>
                      <Td className="text-xs">{b.reason}</Td>
                      <Td className="text-right">
                        <IconBtn icon={Trash2} label="Unblock" className="h-8 w-8" onClick={async () => { await apiFetch(`/api/security/block-ip/${b.id}`, { method: "DELETE" }); await load(); }} />
                      </Td>
                    </tr>
                  ))}
                  {blockedIps.length === 0 && <tr><Td colSpan={3} className="text-center text-xs text-fg-3 py-4">No IPs blocked.</Td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        </Card>

        {/* Firewall Rules */}
        <Card>
          <CardHeader title="Firewall Rules (UFW)" subtitle="Allow or deny inbound TCP/UDP ports" icon={ShieldCheck} />
          <div className="px-5 pb-5 space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              <Input value={portInput} onChange={(e) => setPortInput(e.target.value)} placeholder="Port (e.g. 3000)" className="font-mono text-xs" />
              <Select h="sm" value={protoInput} onChange={setProtoInput} options={[{ value: "tcp", label: "TCP" }, { value: "udp", label: "UDP" }]} />
              <Select h="sm" value={actionInput} onChange={setActionInput} options={[{ value: "allow", label: "Allow" }, { value: "deny", label: "Deny" }]} />
              <Input value={noteInput} onChange={(e) => setNoteInput(e.target.value)} placeholder="Label" className="text-xs" />
              <Button
                size="sm"
                icon={Plus}
                disabled={!portInput.trim()}
                onClick={async () => {
                  try {
                    await apiFetch("/api/security/firewall", { method: "POST", body: JSON.stringify({ port: portInput.trim(), proto: protoInput, action: actionInput, note: noteInput.trim() }) });
                    setPortInput(""); setNoteInput("");
                    p.toast("Firewall rule added", undefined, "ok");
                    await load();
                  } catch (e: any) { p.toast("Rule failed", e.message, "bad"); }
                }}
              >
                Add
              </Button>
            </div>
            <div className="rounded-xl border border-line overflow-hidden">
              <table className="w-full">
                <thead><tr><Th>Port</Th><Th>Action</Th><Th>Note</Th><Th className="text-right">Remove</Th></tr></thead>
                <tbody>
                  {rules.map((r) => (
                    <tr key={r.id}>
                      <Td className="font-mono text-xs">{r.port}/{r.proto}</Td>
                      <Td><Badge tone={r.action === "allow" ? "ok" : "bad"}>{r.action}</Badge></Td>
                      <Td className="text-xs">{r.note || "—"}</Td>
                      <Td className="text-right">
                        <IconBtn icon={Trash2} label="Delete rule" className="h-8 w-8" onClick={async () => { await apiFetch(`/api/security/firewall/${r.id}`, { method: "DELETE" }); await load(); }} />
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </Card>
      </div>

      {/* SSH Key Manager */}
      <Card>
        <CardHeader title="SSH Key Manager" subtitle="Appends public keys directly to ~/.ssh/authorized_keys" icon={KeyRound} />
        <div className="px-5 pb-5 space-y-3">
          <div className="flex gap-2">
            <Input value={sshInput} onChange={(e) => setSshInput(e.target.value)} placeholder="ssh-ed25519 AAAA... user@laptop" className="font-mono text-xs flex-1" />
            <Button
              size="sm"
              icon={Plus}
              disabled={!sshInput.trim()}
              onClick={async () => {
                try {
                  await apiFetch("/api/security/ssh-keys", { method: "POST", body: JSON.stringify({ key: sshInput.trim() }) });
                  setSshInput("");
                  p.toast("SSH key added", "Saved to authorized_keys", "ok");
                  await load();
                } catch (e: any) { p.toast("SSH key error", e.message, "bad"); }
              }}
            >
              Add Key
            </Button>
          </div>
          <div className="flex flex-wrap gap-2">
            {sshKeys.map((k) => (
              <Badge key={k.id} tone="neutral">{k.type} · {k.label} ({k.preview})</Badge>
            ))}
            {sshKeys.length === 0 && <p className="text-xs text-fg-3">No SSH keys found in authorized_keys yet.</p>}
          </div>
        </div>
      </Card>

      {/* Crash & Error Reports */}
      <Card>
        <CardHeader
          title="System Crash & Error Reports"
          subtitle={`${crashes.length} recorded frontend/backend exceptions`}
          icon={AlertTriangle}
          actions={
            crashes.length > 0 ? (
              <Button size="sm" variant="outline" icon={Trash2} onClick={async () => { await apiFetch("/api/diagnostics/crashes", { method: "DELETE" }); await load(); }}>
                Clear Reports
              </Button>
            ) : undefined
          }
        />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px]">
            <thead><tr><Th>Time</Th><Th>Source</Th><Th>Page</Th><Th>Message</Th></tr></thead>
            <tbody>
              {crashes.map((c) => (
                <tr key={c.id}>
                  <Td className="text-xs whitespace-nowrap">{fmtDateTime(c.time)}</Td>
                  <Td><Badge tone="bad">{c.source}</Badge></Td>
                  <Td className="font-mono text-xs">{c.page || "—"}</Td>
                  <Td className="font-mono text-xs text-fg break-all">{c.message}</Td>
                </tr>
              ))}
              {crashes.length === 0 && (
                <tr><Td colSpan={4} className="text-center text-xs text-ok py-6">Zero crashes recorded — panel is running cleanly.</Td></tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
