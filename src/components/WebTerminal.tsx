import { useCallback, useState, useRef, useEffect, type FormEvent, type KeyboardEvent } from "react";
import { Terminal, Play, Trash2, Maximize2, Minimize2 } from "lucide-react";
import { apiFetch } from "../utils/api";
import { appendEntry, trimEntry, MAX_LOG_ENTRIES, RENDER_TAIL, type LogEntry } from "../utils/terminalLog";
import { Badge, Button, Card, CardHeader } from "./ui";

const QUICK_CMDS = ["pwd && ls -la", "df -h", "free -m", "nginx -t", "systemctl status horeki-api --no-pager"];

export function WebTerminal() {
  const [cmd, setCmd] = useState("");
  const [prompt, setPrompt] = useState("root@server:~#");
  const [cwd, setCwd] = useState("/root");
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const [logs, setLogs] = useState<LogEntry[]>([
    {
      id: 1,
      prompt: "root@server:~#",
      cmd: "uname -srm && uptime -p",
      out: "Linux session ready. Commands keep state (cd, env) across runs.",
      ok: true,
    },
  ]);

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  // One refocused-input timer at a time; the old code started a new one per
  // command and never cleared them, so a session leaked a timer per keystroke-run.
  const focusTimer = useRef<number | null>(null);
  const scheduleFocus = useCallback(() => {
    if (focusTimer.current !== null) window.clearTimeout(focusTimer.current);
    focusTimer.current = window.setTimeout(() => {
      focusTimer.current = null;
      inputRef.current?.focus();
    }, 20);
  }, []);
  useEffect(
    () => () => {
      if (focusTimer.current !== null) window.clearTimeout(focusTimer.current);
    },
    []
  );

  // `logs` is now bounded, so this only runs when an entry is actually added.
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [logs.length]);

  const runCommand = async (rawCmd: string) => {
    const q = String(rawCmd || "").trim();
    if (!q || busy) return;

    setCmd("");
    setCmdHistory((prev) => [q, ...prev.slice(0, 49)]);
    setHistIdx(-1);
    setBusy(true);

    try {
      const res = await apiFetch<{ cwd?: string; prompt?: string; output: string; ok: boolean }>(
        "/api/shell/exec",
        { method: "POST", body: JSON.stringify({ command: q }) },
      );
      if (res.cwd) setCwd(res.cwd);
      if (res.prompt) setPrompt(res.prompt);
      const trimmed = trimEntry(res.output);
      setLogs((prev) => appendEntry(prev, { id: Date.now(), prompt, cmd: q, out: trimmed.out, ok: res.ok, truncated: trimmed.truncated }));
    } catch (err) {
      const message = err instanceof Error ? err.message : "Execution failed";
      setLogs((prev) => appendEntry(prev, { id: Date.now(), prompt, cmd: q, out: message, ok: false }));
    } finally {
      setBusy(false);
      scheduleFocus();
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
          {logs.length > RENDER_TAIL && (
            <p className="text-[10.5px] text-zinc-500">
              {logs.length - RENDER_TAIL} earlier command{logs.length - RENDER_TAIL === 1 ? "" : "s"} trimmed from view — the last {RENDER_TAIL} are shown
              ({MAX_LOG_ENTRIES} kept in memory).
            </p>
          )}
          {logs.slice(-RENDER_TAIL).map((entry) => (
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
            placeholder="Type command (use ↑/↓ for history)..."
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