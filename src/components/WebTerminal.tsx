import { useState, useRef, useEffect, type FormEvent, type KeyboardEvent } from "react";
import { Terminal, Play, Trash2, Maximize2, Minimize2 } from "lucide-react";
import { apiFetch } from "../utils/api";
import { Badge, Button, Card, CardHeader } from "./ui";

const QUICK_CMDS = ["pwd && ls -la", "df -h", "free -m", "nginx -t", "systemctl status horeki-api --no-pager"];

interface TermLog { id: number; prompt: string; cmd: string; out: string; ok: boolean }
interface ExecResult { cwd?: string; prompt?: string; output?: string; ok?: boolean }

export function WebTerminal() {
  const [cmd, setCmd] = useState("");
  const [prompt, setPrompt] = useState("root@horaki:~#");
  const [cwd, setCwd] = useState("/root");
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const [logs, setLogs] = useState<TermLog[]>([
    {
      id: 1,
      prompt: "root@horaki:~#",
      cmd: "uname -srm && uptime -p",
      out: "Linux session ready. Commands keep state (cd, env) across runs.",
      ok: true,
    },
  ]);

  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [logs]);

  const runCommand = async (rawCmd: string) => {
    const q = String(rawCmd || "").trim();
    if (!q || busy) return;

    setCmd("");
    setCmdHistory((prev) => [q, ...prev.slice(0, 49)]);
    setHistIdx(-1);
    setBusy(true);

    try {
      const res = await apiFetch<ExecResult>("/api/shell/exec", {
        method: "POST",
        body: JSON.stringify({ command: q }),
      });
      if (res.cwd) setCwd(res.cwd);
      if (res.prompt) setPrompt(res.prompt);
      setLogs((prev) => [
        ...prev,
        { id: Date.now(), prompt, cmd: q, out: res.output ?? "(no output)", ok: res.ok ?? true },
      ]);
    } catch (err) {
      setLogs((prev) => [
        ...prev,
        { id: Date.now(), prompt, cmd: q, out: err instanceof Error ? err.message : "Execution failed", ok: false },
      ]);
    } finally {
      setBusy(false);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    runCommand(cmd);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowUp") {
      e.preventDefault();
      const next = Math.min(cmdHistory.length - 1, histIdx + 1);
      if (next >= 0) {
        setHistIdx(next);
        setCmd(cmdHistory[next]);
      }
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      const next = histIdx - 1;
      if (next < 0) {
        setHistIdx(-1);
        setCmd("");
      } else {
        setHistIdx(next);
        setCmd(cmdHistory[next]);
      }
    }
  };

  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="Live Server Terminal"
        subtitle={`Persistent bash session · ${cwd}`}
        icon={Terminal}
        actions={
          <div className="flex items-center gap-1.5">
            <Badge tone={busy ? "warn" : "ok"} dot pulse>
              {busy ? "running" : "bash"}
            </Badge>
            <Button
              size="sm"
              variant="ghost"
              icon={expanded ? Minimize2 : Maximize2}
              onClick={() => setExpanded((x) => !x)}
            >
              {expanded ? "Compact" : "Expand"}
            </Button>
            <Button size="sm" variant="ghost" icon={Trash2} onClick={() => setLogs([])}>
              Clear
            </Button>
          </div>
        }
      />

      <div className="px-5 pb-5 space-y-3">
        <div className="flex flex-wrap gap-1.5">
          {QUICK_CMDS.map((qc) => (
            <button
              key={qc}
              type="button"
              disabled={busy}
              onClick={() => runCommand(qc)}
              className="rounded-lg border border-line bg-field px-2.5 py-1 font-mono text-[11px] text-fg-2 hover:border-accent/60 hover:text-fg transition disabled:opacity-50"
            >
              {qc}
            </button>
          ))}
        </div>

        <div
          onClick={() => inputRef.current?.focus()}
          className={`rounded-xl border border-line bg-[#090b10] p-4 font-mono text-xs overflow-y-auto space-y-3 cursor-text transition-all ${
            expanded ? "h-[520px]" : "h-72"
          }`}
        >
          {logs.map((entry) => (
            <div key={entry.id}>
              <div className="flex items-center gap-2">
                <span className="text-emerald-400 font-semibold">{entry.prompt}</span>
                <span className="text-white font-medium">{entry.cmd}</span>
              </div>
              <pre
                className={`mt-1 whitespace-pre-wrap break-words leading-relaxed ${
                  entry.ok ? "text-zinc-300" : "text-rose-400"
                }`}
              >
                {entry.out}
              </pre>
            </div>
          ))}
          <div ref={bottomRef} />
        </div>

        <form onSubmit={onSubmit} className="flex items-center gap-2">
          <span className="hidden sm:inline-block rounded-lg border border-line bg-field px-2.5 py-2.5 font-mono text-xs text-emerald-400 shrink-0">
            {prompt}
          </span>
          <input
            ref={inputRef}
            value={cmd}
            onChange={(e) => setCmd(e.target.value)}
            onKeyDown={onKeyDown}
            disabled={busy}
            placeholder="Type command (use \u2191/\u2193 for history)..."
            className="flex-1 h-10 rounded-xl border border-line bg-field px-3.5 font-mono text-xs text-fg outline-none focus:border-accent"
          />
          <Button type="submit" size="sm" icon={Play} loading={busy}>
            Run
          </Button>
        </form>
      </div>
    </Card>
  );
}
