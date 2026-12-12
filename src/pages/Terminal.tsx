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
  Terminal as TerminalIcon,
} from "lucide-react";

interface TermTab {
  id: string;
  title: string;
  prompt: string;
  cmd: string;
  history: string[];
  histIdx: number;
  output: string;
  connected: boolean;
}

function makeTab(index: number): TermTab {
  return {
    id: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title: `bash ${index}`,
    prompt: "root@horaki:~#",
    cmd: "",
    history: [],
    histIdx: -1,
    output: "Connecting to real PTY shell…\r\n",
    connected: false,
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
  const [pasteOpen, setPasteOpen] = useState<boolean>(false);
  const [pasteValue, setPasteValue] = useState<string>("");

  const inputRef = useRef<HTMLInputElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const terminalRef = useRef<HTMLDivElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const pasteInputRef = useRef<HTMLTextAreaElement | null>(null);
  const wsMapRef = useRef<Record<string, WebSocket>>({});

  const activeTab = tabs.find((t) => t.id === activeId) || tabs[0];

  const updateTab = (tabId: string, updater: (prev: TermTab) => TermTab) => {
    setTabs((prev) => prev.map((t) => (t.id === tabId ? updater(t) : t)));
  };

  const wsUrl = () => {
    const token = getAuthToken();
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${protocol}//${window.location.host}/api/shell/ws?token=${encodeURIComponent(token)}`;
  };

  const connectTab = (tabId: string) => {
    const existing = wsMapRef.current[tabId];
    if (existing && (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)) {
      return;
    }
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl());
    } catch {
      updateTab(tabId, (t) => ({ ...t, output: t.output + "\r\n[failed to create WebSocket]\r\n" }));
      return;
    }
    wsMapRef.current[tabId] = ws;

    ws.onopen = () => {
      updateTab(tabId, (t) => ({ ...t, connected: true }));
    };
    ws.onmessage = (ev) => {
      let msg: any = null;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        msg = { type: "output", data: String(ev.data) };
      }
      if (msg?.type === "output") {
        updateTab(tabId, (t) => ({ ...t, output: t.output + String(msg.data ?? "") }));
      } else if (msg?.type === "exit") {
        updateTab(tabId, (t) => ({
          ...t,
          connected: false,
          output: t.output + `\r\n[process exited ${msg.code ?? 0}]\r\n`,
        }));
      } else if (msg?.type === "ready") {
        updateTab(tabId, (t) => ({ ...t, connected: true }));
      } else if (msg?.type === "error") {
        updateTab(tabId, (t) => ({ ...t, output: t.output + `\r\n[error: ${msg.message ?? "unknown"}]\r\n` }));
      }
    };
    ws.onclose = () => {
      updateTab(tabId, (t) => ({
        ...t,
        connected: false,
        output: t.output + "\r\n[disconnected]\r\n",
      }));
      delete wsMapRef.current[tabId];
    };
    ws.onerror = () => {
      updateTab(tabId, (t) => ({ ...t, output: t.output + "\r\n[connection error]\r\n" }));
    };
  };

  const disconnectTab = (tabId: string) => {
    const ws = wsMapRef.current[tabId];
    if (ws) {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      delete wsMapRef.current[tabId];
    }
  };

  const sendInput = (tabId: string, data: string) => {
    const ws = wsMapRef.current[tabId];
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "input", data }));
    }
  };

  const sendResize = (tabId: string, cols: number, rows: number) => {
    const ws = wsMapRef.current[tabId];
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "resize", cols, rows }));
    }
  };

  useEffect(() => {
    connectTab(activeId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  useEffect(() => {
    tabs.forEach((t) => connectTab(t.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "auto" });
  }, [activeTab?.output]);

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
    if (pasteOpen) {
      const t = window.setTimeout(() => pasteInputRef.current?.focus(), 20);
      return () => window.clearTimeout(t);
    }
  }, [pasteOpen]);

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

  // Resize observer -> PTY resize
  useEffect(() => {
    const el = terminalRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const cols = Math.max(20, Math.floor(el.clientWidth / (fontSize * 0.6)));
      const rows = Math.max(5, Math.floor(el.clientHeight / (fontSize * 1.4)));
      sendResize(activeId, cols, rows);
    });
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, fontSize]);

  const addTab = () => {
    const next = makeTab(tabs.length + 1);
    setTabs((prev) => [...prev, next]);
    setActiveId(next.id);
  };

  const closeTab = (tabId: string) => {
    disconnectTab(tabId);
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
    tabs.forEach((t) => {
      if (t.id !== keepId) disconnectTab(t.id);
    });
    setTabs((prev) => prev.filter((t) => t.id === keepId));
    setActiveId(keepId);
  };

  const duplicateTab = (tabId: string) => {
    const src = tabs.find((t) => t.id === tabId);
    if (!src) return;
    const next = makeTab(tabs.length + 1);
    next.title = `${src.title} (copy)`;
    setTabs((prev) => [...prev, next]);
    setActiveId(next.id);
  };

  const resetTab = (tabId: string) => {
    updateTab(tabId, (prev) => ({
      ...prev,
      cmd: "",
      history: [],
      histIdx: -1,
      output: "Terminal reset.\r\n",
    }));
    disconnectTab(tabId);
    connectTab(tabId);
  };

  const commitRename = () => {
    if (renameTabId) {
      const v = renameValue.trim() || "bash";
      updateTab(renameTabId, (prev) => ({ ...prev, title: v }));
    }
    setRenameTabId(null);
  };

  const copySelectionOrOutput = async () => {
    const sel = window.getSelection()?.toString() ?? "";
    const text = sel.trim() ? sel : activeTab.output.replace(/\r/g, "");
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      p.toast("Copied", "Terminal content copied to clipboard", "ok");
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        p.toast("Copied", "Terminal content copied to clipboard", "ok");
      } catch {
        p.toast("Copy failed", "Clipboard is not available", "warn");
      }
    }
  };

  const tryPaste = async () => {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        const text = await navigator.clipboard.readText();
        if (text) {
          sendInput(activeTab.id, text);
          p.toast("Pasted", "Clipboard content sent to terminal", "ok");
          return;
        }
      }
    } catch {
      /* fall through to modal */
    }
    setPasteValue("");
    setPasteOpen(true);
  };

  const submitPasteModal = () => {
    if (pasteValue) {
      sendInput(activeTab.id, pasteValue);
      p.toast("Pasted", "Text sent to terminal", "ok");
    }
    setPasteOpen(false);
    setPasteValue("");
    inputRef.current?.focus();
  };

  const openCtx = (e: React.MouseEvent, kind: "terminal" | "tab", tabId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setCtx({ x: e.clientX, y: e.clientY, kind, tabId });
  };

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
        updateTab(activeId, (t) => ({ ...t, output: "" }));
      }
      if (e.key === "Escape") {
        if (ctx) setCtx(null);
        if (searchOpen) setSearchOpen(false);
        if (pasteOpen) setPasteOpen(false);
        if (fullscreen) setFullscreen(false);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, ctx, searchOpen, pasteOpen, fullscreen, tabs.length]);

  if (!activeTab) return null;

  const ctxItems: { label: string; icon?: any; onClick: () => void; danger?: boolean; divider?: boolean }[] = [];
  if (ctx) {
    const targetTab = tabs.find((t) => t.id === ctx.tabId) || activeTab;
    if (ctx.kind === "tab") {
      ctxItems.push({ label: "Activate", icon: TerminalIcon, onClick: () => setActiveId(ctx.tabId) });
      ctxItems.push({ label: "Rename", icon: Pencil, onClick: () => { setRenameTabId(ctx.tabId); setRenameValue(targetTab.title); } });
      ctxItems.push({ label: "Duplicate", icon: CopyPlus, onClick: () => duplicateTab(ctx.tabId) });
      ctxItems.push({ label: "New tab", icon: Plus, onClick: addTab });
      ctxItems.push({ divider: true, label: "", onClick: () => {} });
      ctxItems.push({ label: "Close tab", icon: X, onClick: () => closeTab(ctx.tabId), danger: true });
      ctxItems.push({ label: "Close other tabs", icon: CheckSquare, onClick: () => closeOtherTabs(ctx.tabId) });
    } else {
      ctxItems.push({ label: "Copy", icon: Copy, onClick: copySelectionOrOutput });
      ctxItems.push({ label: "Paste", icon: ClipboardPaste, onClick: tryPaste });
      ctxItems.push({ label: "Select all", icon: CheckSquare, onClick: () => {
        const el = terminalRef.current;
        if (!el) return;
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      } });
      ctxItems.push({ divider: true, label: "", onClick: () => {} });
      ctxItems.push({ label: "Clear", icon: Trash2, onClick: () => updateTab(activeTab.id, (t) => ({ ...t, output: "" })) });
      ctxItems.push({ label: "Reset", icon: RotateCcw, onClick: () => resetTab(activeTab.id) });
      ctxItems.push({ divider: true, label: "", onClick: () => {} });
      ctxItems.push({ label: "New tab", icon: Plus, onClick: addTab });
      ctxItems.push({ label: "Duplicate tab", icon: CopyPlus, onClick: () => duplicateTab(activeTab.id) });
      ctxItems.push({ label: "Close tab", icon: X, onClick: () => closeTab(activeTab.id), danger: true });
      ctxItems.push({ divider: true, label: "", onClick: () => {} });
      ctxItems.push({ label: "Find", icon: SearchIcon, onClick: () => setSearchOpen(true) });
      ctxItems.push({ label: "Increase font size", icon: ZoomIn, onClick: () => setFontSize((s) => Math.min(24, s + 1)) });
      ctxItems.push({ label: "Decrease font size", icon: ZoomOut, onClick: () => setFontSize((s) => Math.max(10, s - 1)) });
      ctxItems.push({ label: "Reset font size", icon: RotateCcw, onClick: () => setFontSize(13) });
      ctxItems.push({ divider: true, label: "", onClick: () => {} });
      ctxItems.push({
        label: fullscreen ? "Exit fullscreen" : "Fullscreen",
        icon: fullscreen ? Minimize2 : Maximize2,
        onClick: () => setFullscreen((f) => !f),
      });
    }
  }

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

  const onKeyDownInput = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.ctrlKey && e.key.toLowerCase() === "c") {
      e.preventDefault();
      sendInput(activeTab.id, "\x03");
      return;
    }
    if (e.ctrlKey && e.key.toLowerCase() === "d") {
      e.preventDefault();
      sendInput(activeTab.id, "\x04");
      return;
    }
    if (e.ctrlKey && e.key.toLowerCase() === "l") {
      e.preventDefault();
      sendInput(activeTab.id, "\x0c");
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const cmd = activeTab.cmd;
      updateTab(activeTab.id, (t) => ({ ...t, cmd: "", history: [cmd, ...t.history.slice(0, 49)], histIdx: -1 }));
      sendInput(activeTab.id, cmd + "\n");
      return;
    }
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
      return;
    }
    if (e.key === "ArrowDown") {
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
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      sendInput(activeTab.id, "\t");
      return;
    }
  };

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
            {activeTab.title} — {activeTab.connected ? "connected" : "disconnected"}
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
              onClick={() => updateTab(activeTab.id, (t) => ({ ...t, output: "" }))}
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
                <span className={`h-2 w-2 rounded-full ${t.connected ? "bg-emerald-400" : "bg-zinc-500"}`} />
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
                    {index + 1}: {t.title}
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
                if (q) (window as any).find(q, false, false, true);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  if (searchQuery) (window as any).find(searchQuery, false, false, true);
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

        {/* Terminal Viewport */}
        <div
          ref={terminalRef}
          onContextMenu={(e) => openCtx(e, "terminal", activeTab.id)}
          onClick={() => {
            inputRef.current?.focus();
            setFocused(true);
          }}
          className="relative flex-1 min-h-[440px] bg-[#0d0f14] p-4 sm:p-5 font-mono overflow-y-auto cursor-text"
          style={{ fontSize }}
        >
          <pre className="whitespace-pre-wrap break-words text-zinc-300 m-0">{activeTab.output}</pre>

          {/* Active Prompt + Inline Cursor */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const cmd = activeTab.cmd;
              updateTab(activeTab.id, (t) => ({ ...t, cmd: "", history: [cmd, ...t.history.slice(0, 49)], histIdx: -1 }));
              sendInput(activeTab.id, cmd + "\n");
            }}
            className="flex items-center gap-2 pt-0.5"
          >
            <span className="text-emerald-400 font-semibold select-none shrink-0">{activeTab.prompt}</span>

            <div className="relative flex-1 min-w-0 flex items-center">
              <span className="whitespace-pre-wrap break-all text-white">{activeTab.cmd}</span>
              <span
                aria-hidden="true"
                className={`inline-block h-4 w-2 ml-0.5 bg-emerald-400 align-middle ${
                  focused && activeTab.connected ? "animate-pulse" : "opacity-35"
                }`}
              />

              <input
                ref={inputRef}
                type="text"
                value={activeTab.cmd}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                onChange={(e) => {
                  const val = e.target.value;
                  updateTab(activeTab.id, (prev) => ({ ...prev, cmd: val }));
                }}
                onKeyDown={onKeyDownInput}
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

        {/* Status bar */}
        <div className="flex items-center justify-between px-4 h-8 bg-[#16181f] border-t border-white/10 text-[11px] font-mono text-zinc-400 select-none">
          <span>{activeTab.connected ? "Connected (PTY)" : "Disconnected"}</span>
          <span>
            {activeTab.connected ? "real shell" : "offline"} · {tabs.length} tab{tabs.length === 1 ? "" : "s"} · font {fontSize}px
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
          {ctxItems.map((item, i) => {
            if (item.divider) {
              return <div key={`d-${i}`} className="my-1 h-px bg-white/10" />;
            }
            const Icon = item.icon;
            return (
              <button
                key={`${item.label}-${i}`}
                type="button"
                onClick={() => {
                  item.onClick();
                  setCtx(null);
                }}
                className={`flex w-full items-center gap-2.5 px-3 py-1.5 text-left transition ${
                  item.danger
                    ? "text-rose-400 hover:bg-rose-500/10"
                    : "text-zinc-200 hover:bg-white/10"
                }`}
              >
                {Icon && <Icon className="h-3.5 w-3.5 shrink-0" />}
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Paste fallback modal */}
      {pasteOpen && (
        <div className="fixed inset-0 z-[260] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="w-full max-w-lg rounded-2xl border border-white/10 bg-[#1b1d24] p-4 shadow-2xl">
            <div className="flex items-center justify-between mb-3">
              <p className="text-sm font-mono text-zinc-200">Paste into terminal</p>
              <button type="button" onClick={() => setPasteOpen(false)} className="text-zinc-400 hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-zinc-400 mb-2">
              Browser blocked programmatic clipboard read. Paste here (Ctrl+V / Cmd+V) or type, then press Send.
            </p>
            <textarea
              ref={pasteInputRef}
              value={pasteValue}
              onChange={(e) => setPasteValue(e.target.value)}
              onPaste={(e) => {
                const text = e.clipboardData?.getData("text") ?? "";
                if (text) {
                  e.preventDefault();
                  setPasteValue(text);
                }
              }}
              rows={6}
              className="w-full rounded-xl border border-white/10 bg-[#0d0f14] p-3 text-xs font-mono text-zinc-200 outline-none focus:border-blue-500"
            />
            <div className="mt-3 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setPasteOpen(false);
                  setPasteValue("");
                }}
                className="rounded-lg px-3 py-1.5 text-xs font-mono text-zinc-300 hover:bg-white/10"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={submitPasteModal}
                className="rounded-lg px-3 py-1.5 text-xs font-mono text-white bg-blue-600 hover:bg-blue-500"
              >
                Send
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default TerminalPage;
