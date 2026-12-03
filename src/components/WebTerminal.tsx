import { useState, useRef, useEffect, type FormEvent } from "react";
import { Terminal, Play, Trash2 } from "lucide-react";
import { apiFetch } from "../utils/api";
import { Badge, Button, Card, CardHeader } from "./ui";

interface Entry {
  id: number;
  cmd: string;
  out: string;
  ok: boolean;
}

export function WebTerminal() {
  const [cmd, setCmd] = useState("");
  const [cwd, setCwd] = useState("/opt/horeki/app");
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<Entry[]>([
    { id: 1, cmd: "uname -a && uptime", out: "Connected to Horeki Live Shell. Type any Linux command below.", ok: true },
  ]);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [history]);

  const run = async (e: FormEvent) => {
    e.preventDefault();
    const q = cmd.trim();
    if (!q || busy) return;
    setCmd("");
    setBusy(true);
    try {
      const res = await apiFetch<{ ok: boolean; output: string; cwd: string }>("/api/shell/exec", {
        method: "POST",
        body: JSON.stringify({ command: q, cwd }),
      });
      setCwd(res.cwd || cwd);
      setHistory((h) => [...h, { id: Date.now(), cmd: q, out: res.output, ok: res.ok }]);
    } catch (err: any) {
      setHistory((h) => [...h, { id: Date.now(), cmd: q, out: err.message, ok: false }]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="Live Server Terminal"
        subtitle={`Direct shell access · ${cwd}`}
        icon={Terminal}
        actions={
          <div className="flex items-center gap-2">
            <Badge tone="ok" dot pulse>bash</Badge>
            <Button size="sm" variant="ghost" icon={Trash2} onClick={() => setHistory([])}>Clear</Button>
          </div>
        }
      />
      <div className="px-5 pb-5">
        <div className="rounded-xl border border-line bg-black/80 p-4 font-mono text-xs text-emerald-300 h-72 overflow-y-auto space-y-3">
          {history.map((item) => (
            <div key={item.id}>
              <div className="text-sky-400 font-semibold">$ {item.cmd}</div>
              <pre className={`mt-1 whitespace-pre-wrap break-all ${item.ok ? "text-zinc-200" : "text-rose-400"}`}>
                {item.out}
              </pre>
            </div>
          ))}
          <div ref={bottomRef} />
        </div>
        <form onSubmit={run} className="mt-3 flex gap-2">
          <input
            value={cmd}
            onChange={(e) => setCmd(e.target.value)}
            placeholder="e.g. df -h, nginx -t, ls -la /var/www, free -m"
            className="flex-1 h-10 rounded-xl border border-line bg-field px-3.5 font-mono text-xs text-fg outline-none focus:border-accent"
          />
          <Button type="submit" size="sm" icon={Play} loading={busy}>Run</Button>
        </form>
      </div>
    </Card>
  );
}
