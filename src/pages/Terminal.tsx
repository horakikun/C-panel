import React from "react";
import { useEffect, useRef, useState } from "react";
import { usePanel } from "../store";
import {
  Copy,
  ClipboardPaste,
  Search as SearchIcon,
  Plus,
  Trash2,
  X,
  RotateCcw,
  CopyPlus,
  Pencil,
  ZoomIn,
  ZoomOut,
  Maximize2,
  Minimize2,
  CheckSquare,
  Square,
  Terminal as TerminalIcon,
} from "lucide-react";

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
    title: `bash ${index}`,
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
        cmd: "ready",
        out: "Live streaming session ready. Click anywhere inside to type (Ctrl+C to stop running command). Right-click for options.",
        ok: true,
      },
    ],
  };
}

function getAuthToken(): string {
  try {
    return (
      localStorage.getItem("horeki_token") ||
      localStorage.getItem("horeki_auth_token") ||
      localStorage.getItem("token") ||
      ""
    );
  } catch {
    return "";
  }
}

type CtxMenu = { x: number; y: number; tabId: string; kind: "terminal" | "tab" };

export function TerminalPage() {
  const p = usePanel()!;
  const [tabs, setTabs] = useState<TermTab[]>(() => [makeTab(1)]);
  const [activeId, setActiveId] = useState<string>(() => tabs[0].id);
  const [focused, setFocused] = useState<boolean>(true);
  const [fontSize, setFontSize] = useState<number>(13);
  const [fullscreen, setFullscreen] = useState<boolean>(false);
  const [ctx, setCtx] = useState<CtxMenu | null>(null);
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [renameTabId, setRenameTabId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState<string>("");
  const [pasteModalOpen, setPasteModalOpen] = useState<boolean>(false);
  const [pasteInputValue, setPasteInputValue] = useState<string>("");

  const inputRef = useRef<HTMLInputElement | null>(null);
  const pasteInputRef = useRef<HTMLTextAreaElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const terminalRef = useRef<HTMLDivElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const abortMapRef = useRef<Record<string, AbortController>>({});
  const selectedTextRef = useRef<string>("");

  const activeTab = tabs.find((t) => t.id === activeId) || tabs[0];

  const handleSelection = () => {
    const sel = window.getSelection()?.toString() || "";
    if (sel.trim()) {
      selectedTextRef.current = sel;
    }
  };

  const sendResize = (cols: number, rows: number) => {
    const token = getAuthToken();
    fetch("/api/shell/resize", {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ tabId: activeId, cols, rows }),
    }).catch(() => {
      /* ignore */
    });
  };

  useEffect(() => {
    const updateSize = () => {
      const el = terminalRef.current;
      if (!el) return;
      const charWidth = fontSize * 0.6;
      const charHeight = fontSize * 1.5;
      const cols = Math.max(20, Math.floor((el.clientWidth - 32) / charWidth));
      const rows = Math.max(5, Math.floor((el.clientHeight - 32) / charHeight));
      sendResize(cols, rows);
    };
    updateSize();
    window.addEventListener("resize", updateSize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, fontSize, fullscreen]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "auto" });
  }, [activeTab?.logs, activeTab?.id]);

  useEffect(() => {
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(timer);
  }, [activeId]);

  useEffect(() => {
    if (renameTabId) {
      const t = window.setTimeout(() => renameInputRef.current?.focus(), 20);
      return () => window.clearTimeout(t);
    }
  }, [renameTabId]);

  useEffect(() => {
    if (pasteModalOpen) {
      const t = window.setTimeout(() => pasteInputRef.current?.focus(), 50);
      return () => window.clearTimeout(t);
    }
  }, [pasteModalOpen]);

  useEffect(() => {
    if (!ctx) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest("[data-terminal-ctx]")) setCtx(null);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCtx(null);
    };
    document.addEventListener("mousedown", handler);
    window.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", handler);
      window.removeEventListener("keydown", key);
    };
  }, [ctx]);

  const updateTab = (tabId: string, updater: (prev: TermTab) => TermTab) => {
    setTabs((prev) => prev.map((t) => (t.id === tabId ? updater(t) : t)));
  };

  const addTab = () => {
    const next = makeTab(tabs.length + 1);
    setTabs((prev) => [...prev, next]);
    setActiveId(next.id);
  };

  const closeTab = (tabId: string) => {
    abortMapRef.current[tabId]?.abort();
    delete abortMapRef.current[tabId];

    const token = getAuthToken();
    fetch("/api/shell/close", {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ tabId }),
    }).catch(() => {});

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

  const closeOtherTabs = (keepId: string) => {
    Object.keys(abortMapRef.current).forEach((id) => {
      if (id !== keepId) {
        abortMapRef.current[id]?.abort();
        delete abortMapRef.current[id];
      }
    });
    setTabs((prev) => prev.filter((t) => t.id === keepId));
    setActiveId(keepId);
  };

  const duplicateTab = (tabId: string) => {
    const src = tabs.find((t) => t.id === tabId);
    if (!src) return;
    const next = makeTab(tabs.length + 1);
    next.title = `${src.title} (copy)`;
    next.cwd = src.cwd;
    next.prompt = src.prompt;
    setTabs((prev) => [...prev, next]);
    setActiveId(next.id);
  };

  const resetTab = (tabId: string) => {
    updateTab(tabId, (prev) => ({
      ...prev,
      cwd: "/root",
      prompt: "root@horaki:~#",
      cmd: "",
      busy: false,
      history: [],
      histIdx: -1,
      logs: [
        {
          id: Date.now(),
          prompt: "root@horaki:~#",
          cmd: "reset",
          out: "Terminal reset.",
          ok: true,
        },
      ],
    }));
  };

  const runCommand = async (tab: TermTab, rawCmd: string) => {
    const q = String(rawCmd || "").trim();
    if (!q || tab.busy) return;

    if (q === "clear") {
      updateTab(tab.id, (prev) => ({ ...prev, cmd: "", logs: [] }));
      return;
    }

    const currentPrompt = tab.prompt;
    const entryId = Date.now();
    const controller = new AbortController();
    abortMapRef.current[tab.id] = controller;

    updateTab(tab.id, (prev) => ({
      ...prev,
      cmd: "",
      busy: true,
      histIdx: -1,
      history: [q, ...prev.history.slice(0, 49)],
      logs: [
        ...prev.logs,
        {
          id: entryId,
          prompt: currentPrompt,
          cmd: q,
          out: "",
          ok: true,
        },
      ],
    }));

    try {
      const token = getAuthToken();
      const res = await fetch("/api/shell/stream", {
        method: "POST",
        credentials: "include",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ tabId: tab.id, command: q, cwd: tab.cwd }),
      });

      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let streamBuffer = "";
      let nextCwd: string | null = null;
      let isOk = true;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        streamBuffer += chunk;

        const metaMatch = streamBuffer.match(/\n?__HOREKI_META__:([0-9-]+):([^\n]+)\n?/);
        let displayText = streamBuffer;

        if (metaMatch) {
          const code = parseInt(metaMatch[1], 10);
          isOk = code === 0;
          nextCwd = metaMatch[2].trim();
          displayText = streamBuffer.replace(metaMatch[0], "");
        }

        updateTab(tab.id, (prev) => {
          const updatedCwd = nextCwd || prev.cwd;
          const shortDir = updatedCwd === "/root" ? "~" : (updatedCwd.length > 20 ? "..." + updatedCwd.slice(-17) : updatedCwd);
          return {
            ...prev,
            cwd: updatedCwd,
            prompt: `root@horaki:${shortDir}#`,
            logs: prev.logs.map((entry) =>
              entry.id === entryId ? { ...entry, out: displayText, ok: isOk } : entry
            ),
          };
        });
      }
    } catch (err) {
      const isAbort = err instanceof DOMException && err.name === "AbortError";
      const msg = isAbort ? "^C" : err instanceof Error ? err.message : "Execution failed";
      updateTab(tab.id, (prev) => ({
        ...prev,
        logs: prev.logs.map((entry) =>
          entry.id === entryId
            ? { ...entry, out: entry.out ? `${entry.out}\n${msg}` : msg, ok: isAbort }
            : entry
        ),
      }));
    } finally {
      delete abortMapRef.current[tab.id];
      updateTab(tab.id, (prev) => ({ ...prev, busy: false }));
      window.setTimeout(() => inputRef.current?.focus(), 10);
    }
  };

  const copySelection = async () => {
    const sel = window.getSelection()?.toString() ?? "";
    const text = (sel.trim() ? sel : selectedTextRef.current.trim())
      || activeTab.logs.map((e) => `${e.prompt} ${e.cmd}${e.out ? "\n" + e.out : ""}`).join("\n");
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      p.toast("Copied", "Terminal content copied to clipboard", "ok");
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        ta.style.top = "-9999px";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        const success = document.execCommand("copy");
        document.body.removeChild(ta);
        if (success) {
          p.toast("Copied", "Terminal content copied to clipboard", "ok");
          return;
        }
      } catch {
        /* ignore */
      }
      p.toast("Copy failed", "Clipboard is not available", "warn");
    }
  };

  const pasteClipboard = async () => {
    if (activeTab.busy) return;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.readText === "function") {
        const text = await navigator.clipboard.readText();
        if (text) {
          updateTab(activeTab.id, (prev) => ({ ...prev, cmd: prev.cmd + text }));
          inputRef.current?.focus();
          p.toast("Pasted", "Clipboard text inserted", "ok");
          return;
        }
      }
      setPasteInputValue("");
      setPasteModalOpen(true);
    } catch {
      setPasteInputValue("");
      setPasteModalOpen(true);
    }
  };

  const openCtx = (e: React.MouseEvent, kind: "terminal" | "tab", tabId: string) => {
    e.preventDefault();
    e.stopPropagation();
    handleSelection();
    setCtx({ x: e.clientX, y: e.clientY, kind, tabId });
  };

  const selectAll = () => {
    const el = terminalRef.current;
    if (!el) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  };

  const commitRename = () => {
    if (renameTabId) {
      const v = renameValue.trim() || "bash";
      updateTab(renameTabId, (prev) => ({ ...prev, title: v }));
    }
    setRenameTabId(null);
  };


  // keyboard shortcuts
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "t") {
        e.preventDefault();
        addTab();
      }
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "w") {
        e.preventDefault();
        closeTab(activeId);
      }
      if (e.ctrlKey && (e.key === "l" || e.key === "L")) {
        e.preventDefault();
        updateTab(activeId, (t) => ({ ...t, logs: [] }));
      }
      if (e.key === "Escape") {
        if (ctx) setCtx(null);
        if (searchOpen) setSearchOpen(false);
        if (fullscreen) setFullscreen(false);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, ctx, searchOpen, fullscreen, tabs.length]);

  if (!activeTab) return null;

  // Context menu actions rendered directly in JSX

  const menuStyle: React.CSSProperties = ctx
    ? {
        left: Math.min(ctx.x, window.innerWidth - 230),
        top: Math.min(ctx.y, window.innerHeight - 320),
      }
    : {};

  const wrapperClass = fullscreen
    ? "fixed inset-0 z-[200] bg-black/70 backdrop-blur-sm p-4 flex items-center justify-center"
    : "w-full";

  const windowClass = `rounded-2xl overflow-hidden border border-white/15 bg-[#121318] shadow-2xl flex flex-col ${
    fullscreen ? "w-full max-w-6xl h-full" : "w-full"
  }`;

  return (
    <div className={wrapperClass}>
      <div className={windowClass}>
        {/* Mac Window Titlebar */}
        <div className="flex items-center justify-between gap-3 px-4 h-11 bg-[#1b1d24] border-b border-white/10 select-none">
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => (fullscreen ? setFullscreen(false) : closeTab(activeTab.id))}
              title={fullscreen ? "Exit fullscreen" : "Close tab"}
              className="h-3 w-3 rounded-full bg-[#ff5f56] hover:brightness-110 transition"
            />
            <button
              type="button"
              onClick={() => setFontSize((s) => Math.max(10, s - 1))}
              title="Decrease font size"
              className="h-3 w-3 rounded-full bg-[#ffbd2e] hover:brightness-110 transition"
            />
            <button
              type="button"
              onClick={() => setFullscreen((f) => !f)}
              title={fullscreen ? "Exit fullscreen" : "Fullscreen"}
              className="h-3 w-3 rounded-full bg-[#27c93f] hover:brightness-110 transition"
            />
          </div>

          <div className="text-xs font-mono text-zinc-300 truncate text-center flex-1">
            {activeTab.title} — {activeTab.cwd}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setSearchOpen((o) => !o)}
              title="Find"
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-mono text-zinc-300 hover:bg-white/10 transition"
            >
              <SearchIcon className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Find</span>
            </button>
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
            const isRenaming = renameTabId === t.id;
            return (
              <div
                key={t.id}
                onContextMenu={(e) => openCtx(e, "tab", t.id)}
                className={`group flex items-center gap-2 rounded-t-lg px-3 py-1.5 text-xs font-mono cursor-pointer transition ${
                  isActive
                    ? "bg-[#0d0f14] text-white border-t border-x border-white/10"
                    : "text-zinc-400 hover:text-zinc-200 hover:bg-white/5"
                }`}
                onClick={() => setActiveId(t.id)}
                onDoubleClick={() => {
                  setRenameTabId(t.id);
                  setRenameValue(t.title);
                }}
              >
                <span className={`h-2 w-2 rounded-full ${t.busy ? "bg-amber-400 animate-pulse" : "bg-emerald-400"}`} />
                {isRenaming ? (
                  <input
                    ref={renameInputRef}
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitRename();
                      if (e.key === "Escape") setRenameTabId(null);
                    }}
                    onBlur={commitRename}
                    className="w-24 bg-[#0d0f14] text-white text-xs font-mono px-1 rounded border border-white/20 outline-none"
                  />
                ) : (
                  <span className="whitespace-nowrap">
                    {index + 1}: {t.cwd === "/root" ? "~" : t.cwd.split("/").pop() || t.cwd}
                  </span>
                )}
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

        {/* Find bar */}
        {searchOpen && (
          <div className="flex items-center gap-2 px-3 py-2 bg-[#16181f] border-b border-white/10">
            <SearchIcon className="h-3.5 w-3.5 text-zinc-400" />
            <input
              autoFocus
              value={searchQuery}
              onChange={(e) => {
                const q = e.target.value;
                setSearchQuery(q);
                if (q && typeof (window as unknown as { find?: (...args: unknown[]) => boolean }).find === "function") {
                  (window as unknown as { find: (...args: unknown[]) => boolean }).find(q, false, false, true);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  if (searchQuery && typeof (window as unknown as { find?: (...args: unknown[]) => boolean }).find === "function") {
                    (window as unknown as { find: (...args: unknown[]) => boolean }).find(searchQuery, false, false, true);
                  }
                }
                if (e.key === "Escape") setSearchOpen(false);
              }}
              placeholder="Find in terminal…"
              className="flex-1 bg-transparent text-xs font-mono text-zinc-200 placeholder:text-zinc-500 outline-none"
            />
            <button
              type="button"
              onClick={() => setSearchOpen(false)}
              className="text-zinc-400 hover:text-white"
              aria-label="Close find"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Terminal Viewport with Inline Cursor Inside */}
        <div
          ref={terminalRef}
          onMouseUp={handleSelection}
          onContextMenu={(e) => openCtx(e, "terminal", activeTab.id)}
          onClick={() => {
            inputRef.current?.focus();
            setFocused(true);
          }}
          className="relative flex-1 min-h-[440px] bg-[#0d0f14] p-4 sm:p-5 font-mono overflow-y-auto cursor-text"
          style={{ fontSize }}
        >
          <div className="space-y-3">
            {activeTab.logs.map((entry) => (
              <div key={entry.id}>
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="text-emerald-400 font-semibold select-none">{entry.prompt}</span>
                  <span className="text-white break-all">{entry.cmd}</span>
                </div>
                {entry.out && (
                  <pre
                    className={`mt-1 whitespace-pre-wrap break-words ${
                      entry.ok ? "text-zinc-300" : "text-rose-400"
                    }`}
                  >
                    {entry.out}
                  </pre>
                )}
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
                  {activeTab.busy ? "" : activeTab.cmd}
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
                  onFocus={() => setFocused(true)}
                  onBlur={() => setFocused(false)}
                  onChange={(e) => {
                    if (activeTab.busy) return;
                    const val = e.target.value;
                    updateTab(activeTab.id, (prev) => ({ ...prev, cmd: val }));
                  }}
                  onKeyDown={(e) => {
                    if (e.ctrlKey && e.key.toLowerCase() === "c" && activeTab.busy) {
                      e.preventDefault();
                      abortMapRef.current[activeTab.id]?.abort();
                      const token = getAuthToken();
                      fetch("/api/shell/cancel", {
                        method: "POST",
                        credentials: "include",
                        headers: {
                          "Content-Type": "application/json",
                          ...(token ? { Authorization: `Bearer ${token}` } : {}),
                        },
                        body: JSON.stringify({ tabId: activeTab.id }),
                      }).catch(() => {});
                      return;
                    }
                    if (activeTab.busy) return;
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

        {/* Status bar */}
        <div className="flex items-center justify-between px-4 h-8 bg-[#16181f] border-t border-white/10 text-[11px] font-mono text-zinc-400 select-none">
          <span>{activeTab.busy ? "Running…" : "Ready"}</span>
          <span>
            {activeTab.cwd} · {tabs.length} tab{tabs.length === 1 ? "" : "s"} · font {fontSize}px
          </span>
        </div>
      </div>

      {/* Context menu */}
      {ctx && (
        <div
          data-terminal-ctx
          className="fixed z-[250] min-w-[200px] rounded-xl border border-white/10 bg-[#1b1d24]/95 backdrop-blur shadow-2xl py-1.5 text-sm font-mono"
          style={menuStyle}
        >
          {ctx.kind === "tab" ? (
            <>
              <button
                type="button"
                onClick={() => { setActiveId(ctx.tabId); setCtx(null); }}
                className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-zinc-200 hover:bg-white/10 transition"
              >
                <TerminalIcon className="h-3.5 w-3.5 shrink-0" />
                <span>Activate</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const targetTab = tabs.find((t) => t.id === ctx.tabId) || activeTab;
                  setRenameTabId(ctx.tabId);
                  setRenameValue(targetTab.title);
                  setCtx(null);
                }}
                className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-zinc-200 hover:bg-white/10 transition"
              >
                <Pencil className="h-3.5 w-3.5 shrink-0" />
                <span>Rename</span>
              </button>
              <button
                type="button"
                onClick={() => { duplicateTab(ctx.tabId); setCtx(null); }}
                className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-zinc-200 hover:bg-white/10 transition"
              >
                <CopyPlus className="h-3.5 w-3.5 shrink-0" />
                <span>Duplicate</span>
              </button>
              <button
                type="button"
                onClick={() => { addTab(); setCtx(null); }}
                className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-zinc-200 hover:bg-white/10 transition"
              >
                <Plus className="h-3.5 w-3.5 shrink-0" />
                <span>New tab</span>
              </button>
              <div className="my-1 h-px bg-white/10" />
              <button
                type="button"
                onClick={() => { closeTab(ctx.tabId); setCtx(null); }}
                className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-rose-400 hover:bg-rose-500/10 transition"
              >
                <X className="h-3.5 w-3.5 shrink-0" />
                <span>Close tab</span>
              </button>
              <button
                type="button"
                onClick={() => { closeOtherTabs(ctx.tabId); setCtx(null); }}
                className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-zinc-200 hover:bg-white/10 transition"
              >
                <Square className="h-3.5 w-3.5 shrink-0" />
                <span>Close other tabs</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => { copySelection(); setCtx(null); }}
                className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-zinc-200 hover:bg-white/10 transition"
              >
                <Copy className="h-3.5 w-3.5 shrink-0" />
                <span>Copy</span>
              </button>
              <button
                type="button"
                onClick={() => { pasteClipboard(); setCtx(null); }}
                className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-zinc-200 hover:bg-white/10 transition"
              >
                <ClipboardPaste className="h-3.5 w-3.5 shrink-0" />
                <span>Paste</span>
              </button>
              <button
                type="button"
                onClick={() => { selectAll(); setCtx(null); }}
                className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-zinc-200 hover:bg-white/10 transition"
              >
                <CheckSquare className="h-3.5 w-3.5 shrink-0" />
                <span>Select all</span>
              </button>
              <div className="my-1 h-px bg-white/10" />
              <button
                type="button"
                onClick={() => { updateTab(activeTab.id, (t) => ({ ...t, logs: [] })); setCtx(null); }}
                className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-zinc-200 hover:bg-white/10 transition"
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0" />
                <span>Clear</span>
              </button>
              <button
                type="button"
                onClick={() => { resetTab(activeTab.id); setCtx(null); }}
                className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-zinc-200 hover:bg-white/10 transition"
              >
                <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                <span>Reset</span>
              </button>
              <div className="my-1 h-px bg-white/10" />
              <button
                type="button"
                onClick={() => { addTab(); setCtx(null); }}
                className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-zinc-200 hover:bg-white/10 transition"
              >
                <Plus className="h-3.5 w-3.5 shrink-0" />
                <span>New tab</span>
              </button>
              <button
                type="button"
                onClick={() => { duplicateTab(activeTab.id); setCtx(null); }}
                className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-zinc-200 hover:bg-white/10 transition"
              >
                <CopyPlus className="h-3.5 w-3.5 shrink-0" />
                <span>Duplicate tab</span>
              </button>
              <button
                type="button"
                onClick={() => { closeTab(activeTab.id); setCtx(null); }}
                className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-rose-400 hover:bg-rose-500/10 transition"
              >
                <X className="h-3.5 w-3.5 shrink-0" />
                <span>Close tab</span>
              </button>
              <div className="my-1 h-px bg-white/10" />
              <button
                type="button"
                onClick={() => { setSearchOpen(true); setCtx(null); }}
                className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-zinc-200 hover:bg-white/10 transition"
              >
                <SearchIcon className="h-3.5 w-3.5 shrink-0" />
                <span>Find</span>
              </button>
              <button
                type="button"
                onClick={() => { setFontSize((s) => Math.min(24, s + 1)); setCtx(null); }}
                className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-zinc-200 hover:bg-white/10 transition"
              >
                <ZoomIn className="h-3.5 w-3.5 shrink-0" />
                <span>Increase font size</span>
              </button>
              <button
                type="button"
                onClick={() => { setFontSize((s) => Math.max(10, s - 1)); setCtx(null); }}
                className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-zinc-200 hover:bg-white/10 transition"
              >
                <ZoomOut className="h-3.5 w-3.5 shrink-0" />
                <span>Decrease font size</span>
              </button>
              <button
                type="button"
                onClick={() => { setFontSize(13); setCtx(null); }}
                className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-zinc-200 hover:bg-white/10 transition"
              >
                <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                <span>Reset font size</span>
              </button>
              <div className="my-1 h-px bg-white/10" />
              <button
                type="button"
                onClick={() => { setFullscreen((f) => !f); setCtx(null); }}
                className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-zinc-200 hover:bg-white/10 transition"
              >
                {fullscreen ? <Minimize2 className="h-3.5 w-3.5 shrink-0" /> : <Maximize2 className="h-3.5 w-3.5 shrink-0" />}
                <span>{fullscreen ? "Exit fullscreen" : "Fullscreen"}</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* Paste Modal Fallback */}
      {pasteModalOpen && (
        <div className="fixed inset-0 z-[300] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#1b1d24] border border-white/15 rounded-2xl p-6 max-w-md w-full shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white font-mono flex items-center gap-2">
                <ClipboardPaste className="h-4 w-4 text-accent" />
                Paste into Terminal
              </h3>
              <button onClick={() => setPasteModalOpen(false)} className="text-zinc-400 hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-zinc-400">
              Browser clipboard access is restricted. Paste your text below (Ctrl+V) and click Insert:
            </p>
            <textarea
              ref={pasteInputRef}
              autoFocus
              value={pasteInputValue}
              onChange={(e) => setPasteInputValue(e.target.value)}
              placeholder="Paste text here..."
              rows={4}
              className="w-full bg-[#0d0f14] border border-white/15 rounded-xl p-3 text-xs font-mono text-white outline-none focus:border-accent"
              onKeyDown={(e) => {
                if ((e.key === "Enter" && !e.shiftKey) || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) {
                  e.preventDefault();
                  if (pasteInputValue) {
                    updateTab(activeTab.id, (prev) => ({ ...prev, cmd: prev.cmd + pasteInputValue }));
                  }
                  setPasteModalOpen(false);
                  inputRef.current?.focus();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setPasteModalOpen(false);
                  inputRef.current?.focus();
                }
              }}
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPasteModalOpen(false)}
                className="px-3 py-1.5 rounded-lg text-xs font-mono text-zinc-400 hover:bg-white/10"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  if (pasteInputValue) {
                    updateTab(activeTab.id, (prev) => ({ ...prev, cmd: prev.cmd + pasteInputValue }));
                  }
                  setPasteModalOpen(false);
                  inputRef.current?.focus();
                }}
                className="px-4 py-1.5 rounded-lg text-xs font-mono bg-accent text-white hover:brightness-110"
              >
                Insert
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default TerminalPage;
