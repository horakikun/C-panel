import { useEffect, useMemo, useState } from "react";
import { Braces, Check, Database as DbIcon, Play, Plus, RefreshCw, Search, Server, Trash2 } from "lucide-react";
import { usePanel } from "../store";
import { apiFetch } from "../utils/api";
import { fmtMB, passwordStrength, randomPassword } from "../data/mock";
import {
  Badge, Button, Card, CodeBlock, ConfirmModal, CopyButton, Drawer, EmptyState, Field, IconBtn, Input, KV, Modal, PageHeader,
  PasswordInput, RadioCard, Stat, StrengthMeter, Tabs, Td, Th,
} from "../components/ui";

interface LiveDb {
  id: string;
  name: string;
  engine: "mysql" | "postgresql";
  kind: string;
  sizeMb: number;
  tablesCount: number | null;
  status: string;
}

interface DbEnginesInfo {
  mysql: { installed: boolean; running: boolean; bin: string | null };
  postgresql: { installed: boolean; running: boolean; bin: string | null };
}

export function Databases() {
  const p = usePanel();
  const [q, setQ] = useState("");
  const [engineFilter, setEngineFilter] = useState<"all" | "mysql" | "postgresql">("all");
  const [dbs, setDbs] = useState<LiveDb[]>([]);
  const [engines, setEngines] = useState<DbEnginesInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [create, setCreate] = useState(false);
  const [selected, setSelected] = useState<LiveDb | null>(null);
  const [del, setDel] = useState<LiveDb | null>(null);

  const loadDbs = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ engines: DbEnginesInfo; databases: LiveDb[] }>("/api/databases");
      setEngines(res.engines || null);
      setDbs(res.databases || []);
    } catch (err: any) {
      setError(err?.message || "Could not load databases");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadDbs();
  }, []);

  useEffect(() => {
    if (p.params.create) setCreate(true);
  }, [p.params]);

  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return dbs.filter((d) => (engineFilter === "all" || d.engine === engineFilter) && (!s || d.name.toLowerCase().includes(s)));
  }, [dbs, q, engineFilter]);

  const totalSize = dbs.reduce((a, d) => a + d.sizeMb, 0);

  const dropDb = async (d: LiveDb) => {
    try {
      await apiFetch(`/api/databases/${encodeURIComponent(d.name)}?engine=${encodeURIComponent(d.engine)}`, { method: "DELETE" });
      p.toast(`Database ${d.name} dropped`, `Removed from ${d.kind}`, "info");
      if (selected?.id === d.id) setSelected(null);
      await loadDbs();
    } catch (err: any) {
      p.toast("Drop failed", err?.message || "Could not drop database", "bad");
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Workspace"
        title="Databases"
        subtitle="Live MySQL, MariaDB and PostgreSQL management via /api/databases with real SQL query execution."
        actions={
          <div className="flex items-center gap-2">
            <Button variant="outline" icon={RefreshCw} loading={loading} onClick={loadDbs}>
              Refresh
            </Button>
            <Button icon={Plus} onClick={() => setCreate(true)}>
              Create database
            </Button>
          </div>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Databases" value={dbs.length} sub="live server schemas" icon={DbIcon} tone="accent" className="anim-fade-up" />
        <Stat label="Total size" value={fmtMB(totalSize)} sub="reported by engine" icon={Server} tone="info" className="anim-fade-up" style={{ animationDelay: "60ms" }} />
        <Stat
          label="MySQL / MariaDB"
          value={engines?.mysql.running ? "Running" : engines?.mysql.installed ? "Stopped" : "Not installed"}
          sub={engines?.mysql.bin || "mysql / mariadb"}
          icon={Server}
          tone={engines?.mysql.running ? "ok" : "neutral"}
          className="anim-fade-up"
          style={{ animationDelay: "120ms" }}
        />
        <Stat
          label="PostgreSQL"
          value={engines?.postgresql.running ? "Running" : engines?.postgresql.installed ? "Stopped" : "Not installed"}
          sub={engines?.postgresql.bin || "psql"}
          icon={Braces}
          tone={engines?.postgresql.running ? "ok" : "neutral"}
          className="anim-fade-up"
          style={{ animationDelay: "180ms" }}
        />
      </div>

      {error && <Card className="p-4 border border-bad/40 text-sm text-bad">{error}</Card>}

      <Card className="anim-fade-up" style={{ animationDelay: "120ms" }}>
        <div className="flex flex-col gap-3 md:flex-row md:items-center px-4 pt-4 pb-3">
          <Input icon={Search} placeholder="Search databases…" value={q} onChange={(e) => setQ(e.target.value)} className="md:w-64" />
          <Tabs
            tabs={[
              { id: "all", label: "All", count: dbs.length },
              { id: "mysql", label: "MySQL / MariaDB", count: dbs.filter((d) => d.engine === "mysql").length },
              { id: "postgresql", label: "PostgreSQL", count: dbs.filter((d) => d.engine === "postgresql").length },
            ]}
            value={engineFilter}
            onChange={setEngineFilter}
            className="md:ml-2"
          />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px]">
            <thead>
              <tr>
                <Th>Database</Th>
                <Th>Engine</Th>
                <Th>Size</Th>
                <Th>Tables</Th>
                <Th>Status</Th>
                <Th className="text-right">Actions</Th>
              </tr>
            </thead>
            <tbody>
              {list.map((d) => (
                <tr key={d.id} className="hover:bg-hover/60 transition">
                  <Td>
                    <div className="flex items-center gap-3">
                      <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${d.engine === "postgresql" ? "bg-ok/12 text-ok" : "bg-info/12 text-info"}`}>
                        <DbIcon className="h-4 w-4" />
                      </span>
                      <p className="text-sm font-medium text-fg font-mono">{d.name}</p>
                    </div>
                  </Td>
                  <Td className="text-xs">{d.kind}</Td>
                  <Td className="tabular text-xs">{fmtMB(d.sizeMb)}</Td>
                  <Td className="tabular text-xs">{d.tablesCount ?? "—"}</Td>
                  <Td><Badge tone="ok" dot>{d.status}</Badge></Td>
                  <Td>
                    <div className="flex items-center justify-end gap-1">
                      <Button size="sm" variant="ghost" icon={Braces} onClick={() => setSelected(d)}>
                        Query Console
                      </Button>
                      <IconBtn icon={Trash2} label={`Drop ${d.name}`} className="hover:text-bad" onClick={() => setDel(d)} />
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
          {!loading && list.length === 0 && (
            <EmptyState
              compact
              icon={DbIcon}
              title={engines?.mysql.running || engines?.postgresql.running ? "No user databases found" : "No running database engine"}
              description={
                engines?.mysql.running || engines?.postgresql.running
                  ? "Create your first database schema above."
                  : "Install and start MySQL/MariaDB or PostgreSQL from App & Module Store first."
              }
              className="m-4"
              action={
                engines?.mysql.running || engines?.postgresql.running ? (
                  <Button size="sm" icon={Plus} onClick={() => setCreate(true)}>Create database</Button>
                ) : (
                  <Button size="sm" onClick={() => p.navigate("apps")}>Open App Store</Button>
                )
              }
            />
          )}
        </div>
      </Card>

      <CreateDbModal open={create} engines={engines} onClose={() => setCreate(false)} onCreated={loadDbs} />
      <DbDrawer db={selected} onClose={() => setSelected(null)} />
      <ConfirmModal
        open={!!del}
        onClose={() => setDel(null)}
        onConfirm={() => {
          if (del) void dropDb(del);
          setDel(null);
        }}
        title={`Drop ${del?.name ?? "database"}?`}
        description="Permanently runs DROP DATABASE on the active engine."
        confirmLabel="Drop database"
      />
    </div>
  );
}

function CreateDbModal({ open, engines, onClose, onCreated }: { open: boolean; engines: DbEnginesInfo | null; onClose: () => void; onCreated: () => void }) {
  const p = usePanel();
  const [name, setName] = useState("");
  const [engine, setEngine] = useState<"mysql" | "postgresql">("mysql");
  const [userName, setUserName] = useState("");
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setName("");
      setUserName("");
      setPw(randomPassword());
      setEngine(engines?.postgresql.running && !engines?.mysql.running ? "postgresql" : "mysql");
    }
  }, [open, engines]);

  const validName = /^[a-zA-Z0-9_]{1,48}$/.test(name);
  const strength = passwordStrength(pw);

  const submit = async () => {
    if (!validName || busy) return;
    setBusy(true);
    try {
      await apiFetch("/api/databases", {
        method: "POST",
        body: JSON.stringify({
          name,
          engine,
          username: userName.trim() || undefined,
          password: userName.trim() ? pw : undefined,
        }),
      });
      p.toast(`Database ${name} created`, `Engine: ${engine}`, "ok");
      onClose();
      onCreated();
    } catch (err: any) {
      p.toast("Create failed", err?.message || "Database creation failed", "bad");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Create a database"
      description="Executes CREATE DATABASE directly on the running database engine."
      icon={DbIcon}
      size="md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button icon={Check} loading={busy} disabled={!validName} onClick={submit}>
            Create database
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Database name" hint="Letters, numbers and underscores only">
          <Input value={name} onChange={(e) => setName(e.target.value.replace(/[^a-zA-Z0-9_]/g, ""))} placeholder="app_production" className="font-mono" autoFocus />
        </Field>
        <div className="grid gap-2 sm:grid-cols-2">
          <RadioCard selected={engine === "mysql"} onClick={() => setEngine("mysql")} title="MySQL / MariaDB" description={engines?.mysql.running ? "Running" : "Not running"} />
          <RadioCard selected={engine === "postgresql"} onClick={() => setEngine("postgresql")} title="PostgreSQL" description={engines?.postgresql.running ? "Running" : "Not running"} />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Optional DB user">
            <Input value={userName} onChange={(e) => setUserName(e.target.value.replace(/[^a-zA-Z0-9_]/g, ""))} placeholder="app_user" className="font-mono" />
          </Field>
          <Field label="Password" right={<button type="button" className="text-xs text-accent hover:underline" onClick={() => setPw(randomPassword())}>Generate</button>}>
            <PasswordInput value={pw} onChange={setPw} autoComplete="new-password" />
            <StrengthMeter value={strength} />
          </Field>
        </div>
      </div>
    </Modal>
  );
}

function DbDrawer({ db, onClose }: { db: LiveDb | null; onClose: () => void }) {
  const [sql, setSql] = useState("SHOW TABLES;");
  const [running, setRunning] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<{ cols: string[]; rows: string[][]; msg: string; ms: number } | null>(null);
  const p = usePanel();

  useEffect(() => {
    if (db) {
      setSql(db.engine === "postgresql" ? "SELECT tablename FROM pg_tables WHERE schemaname='public';" : "SHOW TABLES;");
      setResult(null);
      setErr(null);
    }
  }, [db]);

  if (!db) return null;

  const run = async () => {
    if (!sql.trim() || running) return;
    setRunning(true);
    setErr(null);
    try {
      const res = await apiFetch<{ cols: string[]; rows: string[][]; msg: string; ms: number }>(
        `/api/databases/${encodeURIComponent(db.name)}/query`,
        {
          method: "POST",
          body: JSON.stringify({ sql, engine: db.engine }),
        }
      );
      setResult(res);
    } catch (e: any) {
      setErr(e?.message || "Query error");
    } finally {
      setRunning(false);
    }
  };

  const serverHost = p.liveStats?.ips?.publicIpv4 || p.liveStats?.ips?.localIpv4 || "<server-ip>";
  const cli = db.engine === "postgresql" ? `psql -h ${serverHost} -U postgres -d ${db.name}` : `mysql -h ${serverHost} -u root -p ${db.name}`;

  return (
    <Drawer
      open
      onClose={onClose}
      title={<span className="font-mono">{db.name}</span>}
      subtitle={`${db.kind} · ${fmtMB(db.sizeMb)}`}
      footer={
        <>
          <CopyButton text={cli} label="Copy CLI" />
          <Button icon={Play} loading={running} onClick={run} disabled={!sql.trim()}>
            Run query
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="SQL Query">
          <textarea
            aria-label="SQL Query"
            rows={5}
            value={sql}
            onChange={(e) => setSql(e.target.value)}
            className="w-full rounded-xl border border-line bg-[#0b0f17] p-3 font-mono text-xs text-[#d7deeb] outline-none focus:border-accent/60"
          />
        </Field>
        {err && <div className="rounded-xl border border-bad/40 bg-bad/10 p-3 text-xs text-bad font-mono">{err}</div>}
        {result && (
          <div className="space-y-2">
            <p className="text-xs text-fg-3">
              {result.msg} · {result.ms} ms
            </p>
            {result.cols.length > 0 && (
              <div className="overflow-x-auto rounded-xl border border-line">
                <table className="w-full text-xs">
                  <thead>
                    <tr>{result.cols.map((c, idx) => <Th key={idx}>{c}</Th>)}</tr>
                  </thead>
                  <tbody>
                    {result.rows.map((r, ri) => (
                      <tr key={ri}>
                        {r.map((cell, ci) => (
                          <Td key={ci} className="font-mono text-xs">{cell}</Td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
        <CodeBlock code={cli} lang="bash" />
      </div>
    </Drawer>
  );
}
