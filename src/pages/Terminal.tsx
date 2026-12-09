cat <<'EOF' > src/pages/Terminal.tsx
import { useEffect, useRef, useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
import { apiFetch } from "../utils/api";

interface LogEntry {
  id: number;
  prompt: string;
  cmd: string;
  out: string;
  ok: boolean;
}

interface TermTab {
  id: string;
  title: string;
  prompt: string;
  cwd: string;
  cmd: string;
  busy: boolean;
  history: string[];
  histIdx: number;
  logs: LogEntry[];
}

function makeTab(index: number): TermTab {
  return {
    id: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title: `zsh / bash ${index}`,
    prompt: "root@horaki:~#",
    cwd: "/root",
    cmd: "",
    busy: false,
    history: [],
    histIdx: -1,
    logs: [
      {
        id: Date.now() + index,
        prompt: "root@horaki:~#",
        cmd: "uname -srm && uptime -p",
        out: "Session ready. Click anywhere inside the terminal to type.",
        ok: true,
      },
    ],
  };
}

export function TerminalPage() {
  const [tabs, setTabs] = useState<TermTab[]>(() => [makeTab(1)]);
  const [activeId, setActiveId] = useState<string>(() => tabs[0].id);
  const [focused, setFocused] = useState<boolean>(true);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const activeTab = tabs.find((t) => t.id === activeId) || tabs[0];

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [activeTab?.logs.length, activeTab?.id]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 30);
    return () => window.clearTimeout(timer);
  }, [activeId]);

  const updateTab = (tabId: string, updater: (prev: TermTab) => TermTab) => {
    setTabs((prev) => prev.map((t) => (t.id === tabId ? updater(t) : t)));
  };

  const addTab = () => {
    const next = makeTab(tabs.length + 1);
    setTabs((prev) => [...prev, next]);
    setActiveId(next.id);
  };

  const closeTab = (tabId: string) => {
    if (tabs.length === 1) {
      const fresh = makeTab(1);
      setTabs([fresh]);
      setActiveId(fresh.id);
      return;
    }
    const idx = tabs.findIndex((t) => t.id === tabId);
    const remaining = tabs.filter((t) => t.id !== tabId);
    setTabs(remaining);
    if (activeId === tabId) {
      const fallback = remaining[Math.max(0, idx - 1)] || remaining[0];
      if (fallback) setActiveId(fallback.id);
    }
  };

  const runCommand = async (tab: TermTab, rawCmd: string) => {
    const q = String(rawCmd || "").trim();
    if (!q || tab.busy) return;

    const currentPrompt = tab.prompt;
    const entryId = Date.now();

    updateTab(tab.id, (prev) => ({
      ...prev,
      cmd: "",
      busy: true,
      histIdx: -1,
      history: [q, ...prev.history.slice(0, 49)],
    }));

    try {
      const res = await apiFetch<{ ok?: boolean; output?: string; cwd?: string; prompt?: string }>("/api/shell/exec", {
        method: "POST",
        body: JSON.stringify({ command: q }),
      });
      updateTab(tab.id, (prev) => ({
        ...prev,
        busy: false,
        cwd: res?.cwd || prev.cwd,
        prompt: res?.prompt || prev.prompt,
        logs: [
          ...prev.logs,
          {
            id: entryId,
            prompt: currentPrompt,
            cmd: q,
            out: res?.output ?? "(ok)",
            ok: res?.ok !== false,
          },
        ],
      }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Execution failed";
      updateTab(tab.id, (prev) => ({
        ...prev,
        busy: false,
        logs: [
          ...prev.logs,
          {
            id: entryId,
            prompt: currentPrompt,
            cmd: q,
            out: msg,
            ok: false,
          },
        ],
      }));
    } finally {
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  };

  if (!activeTab) return null;

  return (
    <div className="w-full">
      <div className="rounded-2xl overflow-hidden border border-white/15 bg-[#121318] shadow-2xl">
        {/* Mac Window Titlebar */}
        <div className="flex items-center justify-between gap-3 px-4 h-11 bg-[#1b1d24] border-b border-white/10 select-none">
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => closeTab(activeTab.id)}
              title="Close tab"
              className="h-3 w-3 rounded-full bg-[#ff5f56] hover:brightness-110 transition"
            />
            <span className="h-3 w-3 rounded-full bg-[#ffbd2e]" />
            <span className="h-3 w-3 rounded-full bg-[#27c93f]" />
          </div>

          <div className="text-xs font-mono text-zinc-300 truncate text-center">
            {activeTab.title} — {activeTab.cwd}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => updateTab(activeTab.id, (prev) => ({ ...prev, logs: [] }))}
              title="Clear active tab"
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-mono text-zinc-300 hover:bg-white/10 transition"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Clear</span>
            </button>
            <button
              type="button"
              onClick={addTab}
              title="New terminal tab"
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-mono text-zinc-200 bg-white/10 hover:bg-white/15 transition"
            >
              <Plus className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">New Tab</span>
            </button>
          </div>
        </div>

        {/* Konsole-style Tab Strip */}
        <div className="flex items-center gap-1 px-2 pt-1.5 bg-[#16181f] border-b border-white/10 overflow-x-auto select-none">
          {tabs.map((t, index) => {
            const isActive = t.id === activeTab.id;
            return (
              <div
                key={t.id}
                className={`group flex items-center gap-2 rounded-t-lg px-3 py-1.5 text-xs font-mono cursor-pointer transition ${
                  isActive
                    ? "bg-[#0d0f14] text-white border-t border-x border-white/10"
                    : "text-zinc-400 hover:text-zinc-200 hover:bg-white/5"
                }`}
                onClick={() => setActiveId(t.id)}
              >
                <span className={`h-2 w-2 rounded-full ${t.busy ? "bg-amber-400 animate-pulse" : "bg-emerald-400"}`} />
                <span className="whitespace-nowrap">
                  {index + 1}: {t.cwd === "/root" ? "~" : t.cwd.split("/").pop() || t.cwd}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(t.id);
                  }}
                  aria-label="Close tab"
                  className="rounded p-0.5 text-zinc-500 hover:text-white hover:bg-white/10 transition"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            onClick={addTab}
            aria-label="Add tab"
            className="ml-1 flex h-7 w-7 items-center justify-center rounded-md text-zinc-400 hover:text-white hover:bg-white/10 transition shrink-0"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Terminal Viewport with Inline Cursor Inside */}
        <div
          onClick={() => {
            inputRef.current?.focus();
            setFocused(true);
          }}
          className="relative h-[calc(100vh-13.5rem)] min-h-[440px] bg-[#0d0f14] p-4 sm:p-5 font-mono text-[13px] leading-relaxed text-zinc-100 overflow-y-auto cursor-text"
        >
          <div className="space-y-3">
            {activeTab.logs.map((entry) => (
              <div key={entry.id}>
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="text-emerald-400 font-semibold select-none">{entry.prompt}</span>
                  <span className="text-white break-all">{entry.cmd}</span>
                </div>
                <pre
                  className={`mt-1 whitespace-pre-wrap break-words ${
                    entry.ok ? "text-zinc-300" : "text-rose-400"
                  }`}
                >
                  {entry.out}
                </pre>
              </div>
            ))}

            {/* Active Prompt + Inline Cursor */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runCommand(activeTab, activeTab.cmd);
              }}
              className="flex items-center gap-2 pt-0.5"
            >
              <span className="text-emerald-400 font-semibold select-none shrink-0">{activeTab.prompt}</span>

              <div className="relative flex-1 min-w-0 flex items-center">
                <span className="whitespace-pre-wrap break-all text-white">
                  {activeTab.busy ? "Running command..." : activeTab.cmd}
                </span>
                <span
                  aria-hidden="true"
                  className={`inline-block h-4 w-2 ml-0.5 bg-emerald-400 align-middle ${
                    focused && !activeTab.busy ? "animate-pulse" : "opacity-35"
                  }`}
                />

                <input
                  ref={inputRef}
                  type="text"
                  value={activeTab.cmd}
                  disabled={activeTab.busy}
                  onFocus={() => setFocused(true)}
                  onBlur={() => setFocused(false)}
                  onChange={(e) => {
                    const val = e.target.value;
                    updateTab(activeTab.id, (prev) => ({ ...prev, cmd: val }));
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowUp") {
                      e.preventDefault();
                      const nextIdx = Math.min(activeTab.history.length - 1, activeTab.histIdx + 1);
                      if (nextIdx >= 0) {
                        updateTab(activeTab.id, (prev) => ({
                          ...prev,
                          histIdx: nextIdx,
                          cmd: prev.history[nextIdx] ?? "",
                        }));
                      }
                    } else if (e.key === "ArrowDown") {
                      e.preventDefault();
                      const nextIdx = activeTab.histIdx - 1;
                      if (nextIdx < 0) {
                        updateTab(activeTab.id, (prev) => ({ ...prev, histIdx: -1, cmd: "" }));
                      } else {
                        updateTab(activeTab.id, (prev) => ({
                          ...prev,
                          histIdx: nextIdx,
                          cmd: prev.history[nextIdx] ?? "",
                        }));
                      }
                    }
                  }}
                  autoCapitalize="off"
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  aria-label="Terminal command input"
                  className="sr-only"
                />
              </div>
            </form>

            <div ref={bottomRef} />
          </div>
        </div>
      </div>
    </div>
  );
}

export default TerminalPage;
EOF