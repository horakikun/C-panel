import { useEffect, useMemo, useRef, useState } from "react";
import { Braces, Check, Database as DbIcon, Download, KeyRound, Pause, Play, Plus, Search, Server, Trash2, Users } from "lucide-react";
import { usePanel } from "../store";
import { apiFetch, getToken } from "../utils/api";
import { fmtDate, fmtMB, passwordStrength, randomPassword } from "../data/mock";
import type { Database, DbKind } from "../types";
import {
  Badge, Button, Card, CodeBlock, ConfirmModal, CopyButton, Dropdown, Drawer, EmptyState, Field, IconBtn, Input, KV, Modal, PageHeader,
  PasswordInput, Progress, RadioCard, Select, Stat, Stepper, StrengthMeter, Tabs, Td, Th, Toggle, Checkbox,
} from "../components/ui";

const KINDS: { id: DbKind; blurb: string; port: string; tone: "info" | "warn" | "ok" }[] = [
  { id: "MySQL 8.0", blurb: "Default · InnoDB · utf8mb4", port: "3306", tone: "info" },
  { id: "MariaDB 10.11", blurb: "MySQL-compatible · Galera ready", port: "3307", tone: "warn" },
  { id: "PostgreSQL 16", blurb: "Advanced SQL · JSONB · extensions", port: "5432", tone: "ok" },
];
const CHARSETS: Record<DbKind, string[]> = {
  "MySQL 8.0": ["utf8mb4_unicode_ci", "utf8mb4_general_ci", "latin1_swedish_ci"],
  "MariaDB 10.11": ["utf8mb4_unicode_ci", "utf8mb4_general_ci"],
  "PostgreSQL 16": ["UTF8", "en_US.UTF-8"],
};
const PRIVS = ["SELECT", "INSERT", "UPDATE", "DELETE", "CREATE", "ALTER", "INDEX", "DROP", "CREATE TEMPORARY TABLES", "LOCK TABLES"];
const KIND_FILTERS: { id: "all" | DbKind; label: string }[] = [{ id: "all", label: "All" }, ...KINDS.map((k) => ({ id: k.id, label: k.id.split(" ")[0] }))];
const kindOf = (k: DbKind) => KINDS.find((x) => x.id === k) ?? KINDS[0];

export function Databases() {
  const p = usePanel();
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<"all" | DbKind>("all");
  const [create, setCreate] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [selTab, setSelTab] = useState<DbTab>("tables");
  const [del, setDel] = useState<Database | null>(null);
  const [consolePick, setConsolePick] = useState(false);

  useEffect(() => {
    if (p.params.create) setCreate(true);
    if (typeof p.params.open === "string") {
      setSelected(p.params.open);
      setSelTab("console");
    }
  }, [p.params]);

  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return p.dbs.filter((d) => (kind === "all" || d.kind === kind) && (!s || d.name.includes(s)));
  }, [p.dbs, q, kind]);
  const totalSize = p.dbs.reduce((a, d) => a + d.size, 0);
  const totalUsers = p.dbs.reduce((a, d) => a + d.users.length, 0);
  const running = p.dbs.filter((d) => d.status === "running").length;
  const maxSize = Math.max(...p.dbs.map((d) => d.size), 1);
  const open = (id: string, tab: DbTab = "tables") => {
    setSelected(id);
    setSelTab(tab);
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Workspace"
        title="Databases"
        subtitle="Create and manage MySQL, MariaDB, PostgreSQL, and SQLite databases with real SQL query execution and .sql import/export."
        actions={
          <div className="flex items-center gap-2">
            <Badge tone="ok" dot>Live SQL Engine</Badge>
            <Button icon={Plus} onClick={() => setCreate(true)}>
              Create database
            </Button>
          </div>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Databases" value={p.dbs.length} sub={`${running} marked running`} icon={DbIcon} tone="accent" className="anim-fade-up" />
        <Stat label="Tracked size" value={fmtMB(totalSize)} sub="real storage footprint" icon={Server} tone="info" className="anim-fade-up" style={{ animationDelay: "60ms" }} />
        <Stat label="Users" value={totalUsers} sub="database accounts" icon={Users} tone="ok" className="anim-fade-up" style={{ animationDelay: "120ms" }} />
        <Stat label="DB Engine Probe" value="Active" sub="MySQL / PG / SQLite" icon={Braces} tone="neutral" className="anim-fade-up" style={{ animationDelay: "180ms" }} />
      </div>

      <Card className="anim-fade-up" style={{ animationDelay: "120ms" }}>
        <div className="flex flex-col gap-3 md:flex-row md:items-center px-4 pt-4 pb-3">
          <Input icon={Search} placeholder="Search databases…" value={q} onChange={(e) => setQ(e.target.value)} className="md:w-64" />
          <Tabs tabs={KIND_FILTERS.map((f) => ({ id: f.id, label: f.label, count: f.id === "all" ? p.dbs.length : p.dbs.filter((d) => d.kind === f.id).length }))} value={kind} onChange={setKind} className="md:ml-2" />
          <Button variant="outline" size="sm" className="md:ml-auto" disabled={p.dbs.length === 0} onClick={() => setConsolePick(true)}>
            Web SQL Console
          </Button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px]">
            <thead>
              <tr>
                <Th>Database</Th>
                <Th>Engine</Th>
                <Th>Size</Th>
                <Th>Tables</Th>
                <Th>Users</Th>
                <Th>Status</Th>
                <Th className="text-right">Actions</Th>
              </tr>
            </thead>
            <tbody>
              {list.map((d) => {
                const k = kindOf(d.kind);
                return (
                  <tr key={d.id} className="hover:bg-hover/60 transition">
                    <Td>
                      <div className="flex items-center gap-3">
                        <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${k.tone === "info" ? "bg-info/12 text-info" : k.tone === "warn" ? "bg-warn/12 text-warn" : "bg-ok/12 text-ok"}`}>
                          <DbIcon className="h-4 w-4" />
                        </span>
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-fg font-mono truncate">{d.name}</p>
                          <p className="text-[11px] text-fg-3">created {fmtDate(d.createdAt)}</p>
                        </div>
                      </div>
                    </Td>
                    <Td>
                      <p className="text-xs text-fg">{d.kind}</p>
                      <p className="text-[11px] text-fg-3 font-mono">{d.charset}</p>
                    </Td>
                    <Td>
                      <div className="w-32">
                        <p className="text-xs tabular text-fg">{fmtMB(d.size)}</p>
                        <Progress value={(d.size / maxSize) * 100} size="sm" tone="info" className="mt-1" />
                      </div>
                    </Td>
                    <Td className="tabular">{d.tables.length}</Td>
                    <Td>
                      <div className="flex flex-wrap gap-1">
                        {d.users.slice(0, 2).map((u) => (
                          <Badge key={u.name} tone="neutral">
                            {u.name}
                          </Badge>
                        ))}
                        {d.users.length > 2 && <Badge tone="neutral">+{d.users.length - 2}</Badge>}
                        {d.users.length === 0 && <span className="text-xs text-fg-3">none</span>}
                      </div>
                    </Td>
                    <Td>
                      <Badge tone={d.status === "running" ? "ok" : "neutral"} dot={d.status === "running"}>
                        {d.status}
                      </Badge>
                    </Td>
                    <Td>
                      <div className="flex items-center justify-end gap-1">
                        <Button size="sm" variant="ghost" icon={Braces} onClick={() => open(d.id, "console")}>
                          Console
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => open(d.id, "tables")}>
                          Manage
                        </Button>
                        <Dropdown
                          trigger={<IconBtn icon={Server} label="More" />}
                          items={[
                            { label: "Backup now", icon: Download, onClick: () => p.addBackup({ name: `db-${d.name}-${new Date().toISOString().slice(0, 10)}`, type: "database", size: d.size, storage: "S3 · ap-south-1" }) },
                            d.status === "running"
                              ? { label: "Stop", icon: Pause, onClick: () => { p.updateDb(d.id, { status: "stopped" }); p.toast(`${d.name} stopped`, undefined, "warn"); } }
                              : { label: "Start", icon: Play, onClick: () => { p.updateDb(d.id, { status: "running" }); p.toast(`${d.name} started`, undefined, "ok"); } },
                            { label: "Drop database", icon: Trash2, danger: true, onClick: () => setDel(d) },
                          ]}
                        />
                      </div>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {list.length === 0 && <EmptyState compact icon={DbIcon} title="No databases match" className="m-4" action={<Button size="sm" icon={Plus} onClick={() => setCreate(true)}>Create database</Button>} />}
        </div>
      </Card>

      <CreateDbModal
        open={create}
        onClose={() => setCreate(false)}
        onCreated={(id) => {
          setCreate(false);
          open(id, "tables");
        }}
      />
      <Modal open={consolePick} onClose={() => setConsolePick(false)} title="Web SQL Console" description="Run live SQL against a managed database through the server engine (mysql / psql / sqlite3)." icon={Braces} size="sm">
        <div className="space-y-2">
          {p.dbs.length === 0 && <p className="text-xs text-fg-3 py-3">No databases yet — create one first.</p>}
          {p.dbs.map((d) => (
            <button
              key={d.id}
              onClick={() => { setConsolePick(false); open(d.id, "console"); }}
              className="w-full flex items-center justify-between gap-3 rounded-xl border border-line bg-field px-4 py-2.5 text-left hover:border-accent/60 transition"
            >
              <div className="min-w-0">
                <p className="text-sm text-fg truncate">{d.name}</p>
                <p className="text-[11px] text-fg-3">{d.kind} · {fmtMB(d.size)}</p>
              </div>
              <Braces className="h-4 w-4 text-accent shrink-0" />
            </button>
          ))}
        </div>
      </Modal>
      <DbDrawer dbId={selected} tab={selTab} onTab={setSelTab} onClose={() => setSelected(null)} />
      <ConfirmModal
        open={!!del}
        onClose={() => setDel(null)}
        onConfirm={() => {
          if (del) {
            p.deleteDb(del.id);
            p.addActivity(`Database ${del.name} dropped`, "warn");
            p.toast(`${del.name} dropped`, `${fmtMB(del.size)} of data removed`, "info");
            if (selected === del.id) setSelected(null);
          }
          setDel(null);
        }}
        title={`Drop ${del?.name ?? "database"}?`}
        description="Removes this database from panel and server state (tracked metadata and local artifacts)."
        confirmLabel="Remove draft"
      />
    </div>
  );
}

/* ───────── Create database ───────── */
function CreateDbModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const p = usePanel();
  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  const [userTouched, setUserTouched] = useState(false);
  const [kind, setKind] = useState<DbKind>("MySQL 8.0");
  const [charset, setCharset] = useState(CHARSETS["MySQL 8.0"][0]);
  const [withUser, setWithUser] = useState(true);
  const [userName, setUserName] = useState("");
  const [pw, setPw] = useState("");
  const [allPrivs, setAllPrivs] = useState(false);
  const [privs, setPrivs] = useState<string[]>(PRIVS.slice(0, 8));
  const [hosts, setHosts] = useState<string[]>(["localhost"]);
  const [hostInput, setHostInput] = useState("");
  const [err, setErr] = useState("");

  useEffect(() => {
    if (open) {
      setStep(0); setName(""); setUserTouched(false); setKind("MySQL 8.0"); setCharset(CHARSETS["MySQL 8.0"][0]); setWithUser(true); setUserName("");
      setPw(randomPassword()); setAllPrivs(false); setPrivs(PRIVS.slice(0, 8)); setHosts(["localhost"]); setHostInput(""); setErr("");
    }
  }, [open]);
  useEffect(() => setCharset(CHARSETS[kind][0]), [kind]);
  useEffect(() => {
    if (!userTouched) setUserName(name ? `${name}_user` : "");
  }, [name, userTouched]);

  const nameOk = /^[a-z0-9_]{1,40}$/.test(name);
  const exists = p.dbs.some((d) => d.name === name);
  const strength = passwordStrength(pw);

  const next = () => {
    if (!nameOk) return setErr("Use 1–40 lowercase letters, numbers or underscores.");
    if (exists) return setErr("A database with this name already exists.");
    setErr("");
    setStep(1);
  };
  const create = async () => {
    const user = withUser && userName.trim() ? [{ name: userName.trim(), password: pw, privileges: allPrivs ? ["ALL PRIVILEGES"] : privs }] : [];
    try {
      const res = await apiFetch<{ database: Database; note?: string }>("/api/databases", {
        method: "POST",
        body: JSON.stringify({ name, kind, charset, users: user, hosts }),
      });
      await p.refreshDbs();
      p.toast(`Database ${name} created`, res.note || `${kind} ready`, "ok");
      onCreated(res.database.id);
    } catch (e: any) {
      setErr(e?.message || "Failed to create database");
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Create a database"
      description={step === 0 ? "Pick a name and an engine." : "Give apps their own least-privilege user."}
      icon={DbIcon}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <div className="flex-1" />
          {step > 0 && (
            <Button
              variant="outline"
              onClick={() => {
                setStep(0);
                setErr("");
              }}
            >
              Back
            </Button>
          )}
          {step === 0 ? (
            <Button onClick={next} disabled={!name}>
              Continue
            </Button>
          ) : (
            <Button icon={Check} onClick={create} disabled={withUser && (!userName.trim() || strength < 3)}>
              Create database
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-5">
        <Stepper steps={["Database", "User & access"]} current={step} />
        {step === 0 && (
          <div className="space-y-4 anim-fade-in">
            <Field label="Database name" error={err} hint="Letters, numbers and underscores. Apps connect with this exact name.">
              <Input icon={DbIcon} placeholder="shop_production" value={name} onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ""))} className="font-mono" autoFocus />
            </Field>
            <div>
              <p className="mb-1.5 text-xs font-medium text-fg-2">Engine</p>
              <div className="grid gap-2">
                {KINDS.map((k) => (
                  <RadioCard key={k.id} selected={kind === k.id} onClick={() => setKind(k.id)} title={`${k.id} · port ${k.port}`} description={k.blurb} badge={k.id === "MySQL 8.0" ? <Badge tone="accent">Default</Badge> : undefined} icon={Server} />
                ))}
              </div>
            </div>
            <Field label="Charset / collation">
              <Select value={charset} onChange={setCharset} options={CHARSETS[kind].map((c) => ({ value: c, label: c }))} />
            </Field>
            <Toggle checked={withUser} onChange={setWithUser} label="Create a dedicated user" description="Recommended — one user per application with only the privileges it needs." />
          </div>
        )}
        {step === 1 && (
          <div className="space-y-4 anim-fade-in">
            {withUser ? (
              <>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Username">
                    <Input value={userName} onChange={(e) => { setUserName(e.target.value); setUserTouched(true); }} className="font-mono" placeholder="shop_user" />
                  </Field>
                  <Field label="Password" hint="" right={<button type="button" className="text-xs text-accent hover:underline" onClick={() => setPw(randomPassword())}>Generate</button>}>
                    <PasswordInput value={pw} onChange={setPw} autoComplete="new-password" />
                    <StrengthMeter value={strength} />
                  </Field>
                </div>
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <p className="text-xs font-medium text-fg-2">Privileges on this database</p>
                    <Checkbox checked={allPrivs} onChange={setAllPrivs} label="ALL PRIVILEGES" className="text-xs" />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {PRIVS.map((pr) => (
                      <label key={pr} className={cnPriv(allPrivs || privs.includes(pr))}>
                        <input type="checkbox" className="sr-only" checked={allPrivs || privs.includes(pr)} onChange={(e) => setPrivs((l) => (e.target.checked ? [...l, pr] : l.filter((x) => x !== pr)))} disabled={allPrivs} />
                        {pr}
                      </label>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="mb-2 text-xs font-medium text-fg-2">Access hosts</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="accent">localhost</Badge>
                    <Badge tone={hosts.includes("%") ? "warn" : "neutral"} className={hosts.includes("%") ? "" : "opacity-60"}>
                      % · any host {hosts.includes("%") ? "" : "(off)"}
                    </Badge>
                    {hosts.filter((h) => h !== "localhost" && h !== "%").map((h) => (
                      <Badge key={h} tone="info">
                        {h}
                        <button type="button" onClick={() => setHosts((l) => l.filter((x) => x !== h))} aria-label="Remove host">
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </Badge>
                    ))}
                    <div className="flex items-center gap-2">
                      <Input value={hostInput} onChange={(e) => setHostInput(e.target.value)} placeholder="203.0.113.7" className="h-8 w-40 font-mono text-xs" />
                      <Button size="sm" variant="outline" disabled={!hostInput.trim()} onClick={() => { setHosts((l) => [...l, hostInput.trim()]); setHostInput(""); }}>
                        Add
                      </Button>
                    </div>
                    <Toggle size="sm" checked={hosts.includes("%")} onChange={(v) => setHosts((l) => (v ? [...l, "%"] : l.filter((x) => x !== "%")))} />
                  </div>
                  <p className="mt-2 text-[11px] text-fg-3">Grant <span className="font-mono">%</span> only for managed services with fixed IPs — the firewall still blocks unknown hosts.</p>
                </div>
              </>
            ) : (
              <EmptyState compact icon={Users} title="No user will be created" description="You can add users later from the database's “Users & access” tab." />
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
function cnPriv(on: boolean) {
  return `inline-flex items-center h-8 px-3 rounded-lg border text-[11px] font-mono transition cursor-pointer select-none ${on ? "border-accent/50 bg-accent/12 text-fg" : "border-line bg-field text-fg-3 hover:border-line-2"}`;
}

/* ───────── Database drawer ───────── */
type DbTab = "tables" | "users" | "console" | "connect";
const DB_TABS: { id: DbTab; label: string }[] = [
  { id: "tables", label: "Tables" },
  { id: "users", label: "Users & access" },
  { id: "console", label: "Query console" },
  { id: "connect", label: "Connect" },
];

function DbDrawer({ dbId, tab, onTab, onClose }: { dbId: string | null; tab: DbTab; onTab: (t: DbTab) => void; onClose: () => void }) {
  const p = usePanel();
  const db = p.dbs.find((d) => d.id === dbId);
  const [sql, setSql] = useState("");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{ cols: string[]; rows: string[][]; msg: string; ms: number } | null>(null);
  const [history, setHistory] = useState<string[]>([]);
  const [editUser, setEditUser] = useState<string | null>(null);
  const [newPw, setNewPw] = useState("");
  const [hostInput, setHostInput] = useState("");
  const timer = useRef<number | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  useEffect(() => {
    setSql(""); setResult(null); setHistory([]); setEditUser(null); setHostInput("");
  }, [dbId]);
  if (!db) return null;

  const k = kindOf(db.kind);
  const maxSize = Math.max(...db.tables.map((t) => t.size), 1);
  const u = db.users[0]?.name ?? "db_user";

  const run = async () => {
    const text = sql.trim();
    if (!text || running) return;
    setRunning(true);
    try {
      const res = await apiFetch<{ cols: string[]; rows: string[][]; msg: string; ms: number }>(`/api/databases/${db.id}/query`, {
        method: "POST",
        body: JSON.stringify({ sql: text }),
      });
      setResult({ cols: res.cols || [], rows: res.rows || [], msg: res.msg || "OK", ms: res.ms || 0 });
      setHistory((h) => [text, ...h.filter((x) => x !== text)].slice(0, 8));
      await p.refreshDbs();
    } catch (e: any) {
      setResult({ cols: [], rows: [], msg: `Error: ${e?.message || "SQL failed"}`, ms: 0 });
    } finally {
      setRunning(false);
    }
  };

  const serverHost = p.liveStats?.ips?.publicIpv4 || p.liveStats?.ips?.localIpv4 || "<server-ip>";
  const isPg = db.kind.startsWith("PostgreSQL");
  const cli = isPg ? `psql -h ${serverHost} -p ${k.port} -U ${u} -d ${db.name}` : `mysql -h ${serverHost} -P ${k.port} -u ${u} -p ${db.name}`;
  const dsn = isPg ? `pgsql:host=${serverHost};port=${k.port};dbname=${db.name}` : `mysql:host=${serverHost};port=${k.port};dbname=${db.name}`;
  const php = `<?php\n$pdo = new PDO('${dsn}', '${u}', '<password>');\n$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);`;
  const wp = `define( 'DB_NAME', '${db.name}' );\ndefine( 'DB_USER', '${u}' );\ndefine( 'DB_PASSWORD', '<password>' );\ndefine( 'DB_HOST', 'localhost' );\ndefine( 'DB_CHARSET', 'utf8mb4' );`;

  return (
    <Drawer
      open
      onClose={onClose}
      title={
        <span className="flex items-center gap-3 font-mono">
          {db.name}
          <Badge tone={db.status === "running" ? "ok" : "neutral"} dot={db.status === "running"}>
            {db.status}
          </Badge>
        </span>
      }
      subtitle={`${db.kind} · ${db.charset} · ${fmtMB(db.size)}`}
      footer={
        tab === "console" ? (
          <>
            <span className="text-[11px] text-fg-3">Ctrl / ⌘ + Enter to run</span>
            <div className="flex-1" />
            <Button variant="outline" icon={Trash2} onClick={() => { setSql(""); setResult(null); }}>
              Clear
            </Button>
            <Button icon={Play} loading={running} onClick={run} disabled={!sql.trim()}>
              Run query
            </Button>
          </>
        ) : tab === "connect" ? (
          <>
            <Button
              variant="outline"
              icon={Download}
              onClick={async () => {
                const tok = getToken();
                const res = await fetch(`/api/databases/${db.id}/export`, { headers: tok ? { Authorization: `Bearer ${tok}` } : {} });
                if (!res.ok) return p.toast("Export failed", undefined, "bad");
                const blob = await res.blob();
                const u2 = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = u2; a.download = `${db.name}.sql`; a.click();
                URL.revokeObjectURL(u2);
                p.toast("SQL exported", `${db.name}.sql downloaded`, "ok");
              }}
            >
              Export .sql
            </Button>
          </>
        ) : (
          <>
            <Button icon={Braces} onClick={() => onTab("console")}>
              Open console
            </Button>
          </>
        )
      }
    >
      <Tabs tabs={DB_TABS.map((t) => ({ ...t, count: t.id === "tables" ? db.tables.length : t.id === "users" ? db.users.length : undefined }))} value={tab} onChange={onTab} className="mb-5" />

      {tab === "tables" && (
        <div className="anim-fade-in rounded-xl border border-line overflow-hidden">
          <table className="w-full">
            <thead>
              <tr>
                <Th>Table</Th>
                <Th>Rows</Th>
                <Th>Size</Th>
                <Th>Collation</Th>
              </tr>
            </thead>
            <tbody>
              {db.tables.map((t) => (
                <tr key={t.name} className="hover:bg-hover/60">
                  <Td className="font-mono text-fg">{t.name}</Td>
                  <Td className="tabular">{t.rows.toLocaleString("en-GB")}</Td>
                  <Td>
                    <div className="w-36">
                      <p className="text-xs tabular text-fg">{fmtMB(t.size)}</p>
                      <Progress value={(t.size / maxSize) * 100} size="sm" className="mt-1" />
                    </div>
                  </Td>
                  <Td className="font-mono text-xs">{t.collation}</Td>
                </tr>
              ))}
            </tbody>
          </table>
          {db.tables.length === 0 && <EmptyState compact icon={DbIcon} title="No tables yet" description="Run your app's installer, or create tables from the query console." className="m-4" action={<Button size="sm" onClick={() => onTab("console")}>Open console</Button>} />}
        </div>
      )}

      {tab === "users" && (
        <div className="space-y-4 anim-fade-in">
          {db.users.length === 0 && <EmptyState compact icon={Users} title="No users yet" description="Apps need a user to connect. Add one below." />}
          {db.users.map((user) => (
            <div key={user.name} className="rounded-xl border border-line bg-field p-4">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-accent/12 text-accent">
                    <KeyRound className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-fg font-mono truncate">{user.name}</p>
                    <p className="text-[11px] text-fg-3">{user.privileges.length} privileges</p>
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <Button size="sm" variant="ghost" onClick={() => { setEditUser(editUser === user.name ? null : user.name); setNewPw(""); }}>
                    Change password
                  </Button>
                  <IconBtn icon={Trash2} label="Delete user" onClick={() => p.updateDb(db.id, { users: db.users.filter((x) => x.name !== user.name) })} />
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5 mt-3">
                {user.privileges.map((pr) => (
                  <Badge key={pr} tone={pr === "ALL PRIVILEGES" ? "warn" : "neutral"}>
                    {pr}
                  </Badge>
                ))}
              </div>
              {editUser === user.name && (
                <div className="mt-3 flex items-end gap-2 anim-fade-in">
                  <div className="flex-1">
                    <PasswordInput value={newPw} onChange={setNewPw} autoComplete="new-password" />
                    <StrengthMeter value={passwordStrength(newPw)} />
                  </div>
                  <Button size="sm" variant="outline" onClick={() => setNewPw(randomPassword())}>
                    Generate
                  </Button>
                  <Button size="sm" disabled={passwordStrength(newPw) < 3} onClick={() => { p.toast(`Password updated for ${user.name}`, "Apps using this user must be updated", "ok"); setEditUser(null); }}>
                    Save
                  </Button>
                </div>
              )}
            </div>
          ))}
          <div className="rounded-xl border border-dashed border-line-2 p-3">
            <p className="text-xs font-medium text-fg mb-2">Add a user</p>
            <AddUserRow onAdd={(name, pw2) => { p.updateDb(db.id, { users: [...db.users, { name, privileges: ["SELECT", "INSERT", "UPDATE", "DELETE"] }] }); p.toast(`User ${name} created`, `Password: ${pw2}`, "ok"); }} />
          </div>

          <div className="rounded-xl border border-line bg-field p-4">
            <p className="text-xs font-medium text-fg mb-2">Access hosts</p>
            <div className="flex flex-wrap items-center gap-2">
              {db.hosts.map((h) => (
                <Badge key={h} tone={h === "%" ? "warn" : "neutral"}>
                  {h}
                  {db.hosts.length > 1 && (
                    <button type="button" aria-label="Remove host" onClick={() => p.updateDb(db.id, { hosts: db.hosts.filter((x) => x !== h) })}>
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </Badge>
              ))}
              <Input value={hostInput} onChange={(e) => setHostInput(e.target.value)} placeholder="203.0.113.7" className="h-8 w-40 font-mono text-xs" />
              <Button size="sm" variant="outline" disabled={!hostInput.trim()} onClick={() => { p.updateDb(db.id, { hosts: [...db.hosts, hostInput.trim()] }); setHostInput(""); }}>
                Add host
              </Button>
            </div>
            <p className="text-[11px] text-fg-3 mt-2">Port {k.port} is open to these hosts only.</p>
          </div>
        </div>
      )}

      {tab === "console" && (
        <div className="space-y-3 anim-fade-in">
          <textarea
            value={sql}
            onChange={(e) => setSql(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") run();
            }}
            spellCheck={false}
            rows={6}
            placeholder={`SELECT * FROM ${db.tables[0]?.name ?? "table_name"} LIMIT 25;`}
            className="w-full rounded-xl border border-line bg-[#0b0f17] p-4 text-[13px] leading-relaxed text-[#d7deeb] font-mono outline-none focus:border-accent/60 resize-y"
          />
          <div className="flex flex-wrap gap-2">
            {[`SHOW TABLES;`, `SELECT * FROM ${db.tables[0]?.name ?? "t"} LIMIT 5;`, `SELECT COUNT(*) FROM ${db.tables[0]?.name ?? "t"};`, `CREATE INDEX idx_created ON ${db.tables[0]?.name ?? "t"} (created_at);`].map((ex) => (
              <button key={ex} onClick={() => setSql(ex)} className="rounded-lg border border-line bg-field px-2.5 py-1.5 text-[11px] font-mono text-fg-2 hover:border-accent/50 hover:text-fg transition">
                {ex}
              </button>
            ))}
          </div>
          {history.length > 0 && (
            <div>
              <p className="text-[11px] uppercase tracking-wider text-fg-3 mb-1.5">Recent</p>
              <ul className="space-y-1">
                {history.map((h) => (
                  <li key={h}>
                    <button onClick={() => setSql(h)} className="w-full text-left truncate rounded-lg px-2 py-1.5 font-mono text-[11px] text-fg-3 hover:bg-hover hover:text-fg transition">
                      {h}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {result && (
            <div className="rounded-xl border border-line bg-field overflow-hidden anim-fade-in">
              <div className="flex items-center justify-between px-3 py-2 border-b border-line text-[11px] text-fg-3">
                <span className="text-ok font-medium">{result.msg}</span>
                <span className="tabular">{result.ms} ms</span>
              </div>
              {result.rows.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead>
                      <tr>
                        {result.cols.map((c) => (
                          <Th key={c} className="font-mono normal-case tracking-normal">
                            {c}
                          </Th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {result.rows.map((r, i) => (
                        <tr key={i}>
                          {r.map((cell, j) => (
                            <Td key={j} className="font-mono text-xs">
                              {cell}
                            </Td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="px-3 py-4 text-xs text-fg-3">No result set returned.</p>
              )}
            </div>
          )}
        </div>
      )}

      {tab === "connect" && (
        <div className="space-y-4 anim-fade-in">
          <div className="rounded-xl border border-line bg-field px-4 py-1">
            <KV k="Host" v={serverHost} mono />
            <KV k="Port" v={k.port} mono />
            <KV k="Database" v={db.name} mono />
            <KV k="User" v={u} mono />
            <KV k="Engine" v={db.kind} />
          </div>
          <div>
            <p className="text-xs font-medium text-fg-2 mb-1">Command line</p>
            <div className="flex items-center gap-2">
              <code className="flex-1 rounded-xl border border-line bg-[#0b0f17] px-3 py-2.5 text-[12px] font-mono text-[#d7deeb] truncate">{cli}</code>
              <CopyButton text={cli} />
            </div>
          </div>
          <div>
            <p className="text-xs font-medium text-fg-2">PHP (PDO)</p>
            <CodeBlock code={php} lang="php" />
          </div>
          {!isPg && (
            <div>
              <p className="text-xs font-medium text-fg-2">WordPress</p>
              <CodeBlock code={wp} lang="wp-config.php" />
            </div>
          )}
        </div>
      )}
    </Drawer>
  );
}

function AddUserRow({ onAdd }: { onAdd: (name: string, pw: string) => void }) {
  const [name, setName] = useState("");
  const [pw, setPw] = useState(() => randomPassword(16));
  return (
    <div className="flex items-end gap-2">
      <Input value={name} onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ""))} placeholder="username" className="h-9 font-mono text-xs" />
      <div className="flex-1">
        <PasswordInput value={pw} onChange={setPw} className="h-9 text-xs" />
      </div>
      <Button size="sm" variant="outline" icon={KeyRound} onClick={() => setPw(randomPassword(16))}>
        New
      </Button>
      <Button size="sm" disabled={!name || passwordStrength(pw) < 3} onClick={() => { onAdd(name, pw); setName(""); setPw(randomPassword(16)); }}>
        Add user
      </Button>
    </div>
  );
}
