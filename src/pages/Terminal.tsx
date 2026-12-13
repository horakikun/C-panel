import React, { useEffect, useRef, useState } from "react";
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

type Cell = { ch: string; cls: string };

interface TermBuffer {
  lines: Cell[][];
  row: number;
  col: number;
  fg: string;
  bg: string;
  bold: boolean;
  dim: boolean;
  escBuf: string;
}

type ConnStatus = "connecting" | "connected" | "exited" | "error";

interface TermTab {
  id: string;
  title: string;
  cwd: string;
  sessionId: string | null;
  status: ConnStatus;
  pty: boolean;
  buffer: TermBuffer;
}

const MAX_SCROLLBACK = 1500;

const FG_MAP: Record<number, string> = {
  30: "text-zinc-500",
  31: "text-rose-400",
  32: "text-emerald-400",
  33: "text-amber-300",
  34: "text-sky-400",
  35: "text-fuchsia-400",
  36: "text-cyan-400",
  37: "text-zinc-200",
  90: "text-zinc-500",
  91: "text-rose-300",
  92: "text-emerald-300",
  93: "text-amber-200",
  94: "text-sky-300",
  95: "text-fuchsia-300",
  96: "text-cyan-300",
  97: "text-white",
};

const BG_MAP: Record<number, string> = {
  40: "bg-zinc-900",
  41: "bg-rose-500/30",
  42: "bg-emerald-500/30",
  43: "bg-amber-500/30",
  44: "bg-sky-500/30",
  45: "bg-fuchsia-500/30",
  46: "bg-cyan-500/30",
  47: "bg-zinc-300 text-zinc-900",
  100: "bg-zinc-700",
  101: "bg-rose-400/40",
  102: "bg-emerald-400/40",
  103: "bg-amber-400/40",
  104: "bg-sky-400/40",
  105: "bg-fuchsia-400/40",
  106: "bg-cyan-400/40",
  107: "bg-white text-zinc-900",
};

function makeEmptyBuffer(): TermBuffer {
  return {
    lines: [[]],
    row: 0,
    col: 0,
    fg: "",
    bg: "",
    bold: false,
    dim: false,
    escBuf: "",
  };
}

function cellClass(buf: TermBuffer): string {
  const parts: string[] = [];
  if (buf.fg) parts.push(buf.fg);
  if (buf.bg) parts.push(buf.bg);
  if (buf.bold) parts.push("font-semibold");
  if (buf.dim) parts.push("opacity-70");
  return parts.join(" ");
}

function applySgr(buf: TermBuffer, paramStr: string) {
  const nums = paramStr === "" ? [0] : paramStr.split(";").map((n) => (n === "" ? 0 : Number(n)));
  for (let i = 0; i < nums.length; i++) {
    const code = nums[i];
    if (Number.isNaN(code)) continue;
    if (code === 0) {
      buf.fg = "";
      buf.bg = "";
      buf.bold = false;
      buf.dim = false;
    } else if (code === 1) {
      buf.bold = true;
    } else if (code === 2) {
      buf.dim = true;
    } else if (code === 22) {
      buf.bold = false;
      buf.dim = false;
    } else if (code === 39) {
      buf.fg = "";
    } else if (code === 49) {
      buf.bg = "";
    } else if (FG_MAP[code]) {
      buf.fg = FG_MAP[code];
    } else if (BG_MAP[code]) {
      buf.bg = BG_MAP[code];
    } else if (code === 38 || code === 48) {
      // Skip 256-color or truecolor extra parameters cleanly
      if (nums[i + 1] === 5) i += 2;
      else if (nums[i + 1] === 2) i += 4;
    }
  }
}

function feedTerminalBuffer(prev: TermBuffer, chunk: string): TermBuffer {
  const buf: TermBuffer = {
    lines: prev.lines.slice(),
    row: prev.row,
    col: prev.col,
    fg: prev.fg,
    bg: prev.bg,
    bold: prev.bold,
    dim: prev.dim,
    escBuf: "",
  };

  const ensureRow = (r: number) => {
    while (buf.lines.length <= r) buf.lines.push([]);
    buf.lines[r] = buf.lines[r].slice();
  };

  const putChar = (ch: string) => {
    ensureRow(buf.row);
    const line = buf.lines[buf.row];
    while (line.length < buf.col) line.push({ ch: " ", cls: "" });
    line[buf.col] = { ch, cls: cellClass(buf) };
    buf.col += 1;
  };

  const input = prev.escBuf + chunk;
  let i = 0;

  while (i < input.length) {
    const ch = input[i];

    if (ch === "\x1b") {
      if (i + 1 >= input.length) {
        buf.escBuf = input.slice(i);
        break;
      }
      const next = input[i + 1];

      // CSI sequence: ESC [ ... finalByte
      if (next === "[") {
        let j = i + 2;
        while (j < input.length && !((input.charCodeAt(j) >= 0x40 && input.charCodeAt(j) <= 0x7e))) {
          j++;
        }
        if (j >= input.length) {
          buf.escBuf = input.slice(i);
          break;
        }
        const params = input.slice(i + 2, j);
        const cmd = input[j];
        const cleanParams = params.startsWith("?") || params.startsWith(">") ? "" : params;
        const firstNum = parseInt(cleanParams.split(";")[0] || "", 10);

        if (cmd === "m" && !params.startsWith("?")) {
          applySgr(buf, cleanParams);
        } else if (cmd === "K") {
          ensureRow(buf.row);
          const mode = Number.isNaN(firstNum) ? 0 : firstNum;
          if (mode === 0) {
            buf.lines[buf.row].length = Math.min(buf.lines[buf.row].length, buf.col);
          } else if (mode === 1) {
            for (let k = 0; k < Math.min(buf.col, buf.lines[buf.row].length); k++) {
              buf.lines[buf.row][k] = { ch: " ", cls: "" };
            }
          } else if (mode === 2) {
            buf.lines[buf.row] = [];
          }
        } else if (cmd === "J") {
          const mode = Number.isNaN(firstNum) ? 0 : firstNum;
          if (mode === 2 || mode === 3) {
            buf.lines = [[]];
            buf.row = 0;
            buf.col = 0;
          } else if (mode === 0) {
            ensureRow(buf.row);
            buf.lines[buf.row].length = Math.min(buf.lines[buf.row].length, buf.col);
            buf.lines.length = buf.row + 1;
          }
        } else if (cmd === "H" || cmd === "f") {
          const parts = cleanParams.split(";");
          const rVal = parseInt(parts[0] || "1", 10);
          const cVal = parseInt(parts[1] || "1", 10);
          if (rVal === 1 && cVal === 1 && buf.lines.length <= 1) {
            buf.row = 0;
            buf.col = 0;
          } else {
            const targetRow = Math.max(0, (Number.isNaN(rVal) ? 1 : rVal) - 1);
            const targetCol = Math.max(0, (Number.isNaN(cVal) ? 1 : cVal) - 1);
            buf.row = Math.min(targetRow, Math.max(0, buf.lines.length - 1));
            buf.col = targetCol;
          }
        } else if (cmd === "C") {
          buf.col += Number.isNaN(firstNum) ? 1 : Math.max(1, firstNum);
        } else if (cmd === "D") {
          buf.col = Math.max(0, buf.col - (Number.isNaN(firstNum) ? 1 : Math.max(1, firstNum)));
        } else if (cmd === "A") {
          buf.row = Math.max(0, buf.row - (Number.isNaN(firstNum) ? 1 : Math.max(1, firstNum)));
        } else if (cmd === "B") {
          buf.row += Number.isNaN(firstNum) ? 1 : Math.max(1, firstNum);
          ensureRow(buf.row);
        } else if (cmd === "G") {
          buf.col = Math.max(0, (Number.isNaN(firstNum) ? 1 : firstNum) - 1);
        } else if (cmd === "P") {
          ensureRow(buf.row);
          const n = Number.isNaN(firstNum) ? 1 : Math.max(1, firstNum);
          buf.lines[buf.row].splice(buf.col, n);
        } else if (cmd === "@") {
          ensureRow(buf.row);
          const n = Number.isNaN(firstNum) ? 1 : Math.max(1, firstNum);
          const blanks = Array.from({ length: n }, () => ({ ch: " ", cls: "" }));
          buf.lines[buf.row].splice(buf.col, 0, ...blanks);
        }

        i = j + 1;
        continue;
      }

      // OSC sequence: ESC ] ... (BEL or ESC \)
      if (next === "]") {
        let j = i + 2;
        let ended = false;
        while (j < input.length) {
          if (input[j] === "\x07") {
            j += 1;
            ended = true;
            break;
          }
          if (input[j] === "\x1b" && input[j + 1] === "\\") {
            j += 2;
            ended = true;
            break;
          }
          j++;
        }
        if (!ended) {
          buf.escBuf = input.slice(i);
          break;
        }
        i = j;
        continue;
      }

      // Character-set designation like ESC ( B
      if (next === "(" || next === ")") {
        if (i + 2 >= input.length) {
          buf.escBuf = input.slice(i);
          break;
        }
        i += 3;
        continue;
      }

      // Other 2-byte ESC sequence
      i += 2;
      continue;
    }

    if (ch === "\r") {
      buf.col = 0;
    } else if (ch === "\n") {
      buf.row += 1;
      ensureRow(buf.row);
      if (buf.lines.length > MAX_SCROLLBACK) {
        const drop = buf.lines.length - MAX_SCROLLBACK;
        buf.lines = buf.lines.slice(drop);
        buf.row = Math.max(0, buf.row - drop);
      }
    } else if (ch === "\b") {
      buf.col = Math.max(0, buf.col - 1);
    } else if (ch === "\t") {
      const nextStop = (Math.floor(buf.col / 8) + 1) * 8;
      while (buf.col < nextStop) putChar(" ");
    } else if (ch === "\x07" || ch === "\x00") {
      // ignore BEL / NUL
    } else if (ch >= " " || ch.charCodeAt(0) >= 128) {
      putChar(ch);
    }

    i++;
  }

  return buf;
}

function bufferToPlainText(buf: TermBuffer): string {
  return buf.lines.map((line) => line.map((c) => c.ch).join("")).join("\n");
}

function groupCells(line: Cell[]): { text: string; cls: string }[] {
  if (!line.length) return [];
  const runs: { text: string; cls: string }[] = [];
  let curCls = line[0].cls;
  let curText = line[0].ch;
  for (let i = 1; i < line.length; i++) {
    if (line[i].cls === curCls) {
      curText += line[i].ch;
    } else {
      runs.push({ text: curText, cls: curCls });
      curCls = line[i].cls;
      curText = line[i].ch;
    }
  }
  runs.push({ text: curText, cls: curCls });
  return runs;
}

function makeTab(index: number, cwd = "/root"): TermTab {
  return {
    id: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title: `bash ${index}`,
    cwd,
    sessionId: null,
    status: "connecting",
    pty: true,
    buffer: makeEmptyBuffer(),
  };
}

function getAuthToken(): string {
  const keys = ["horeki_token", "horeki_auth_token", "token", "auth_token"];
  for (const store of [localStorage, sessionStorage]) {
    try {
      for (const key of keys) {
        const val = store.getItem(key);
        if (val) return val;
      }
    } catch {
      // ignore storage errors
    }
  }
  return "";
}

async function copyTextReliable(text: string): Promise<boolean> {
  if (!text) return false;
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    ta.style.top = "0";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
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
  const [termSize, setTermSize] = useState<{ cols: number; rows: number }>({ cols: 100, rows: 28 });
  const [pasteModalOpen, setPasteModalOpen] = useState<boolean>(false);
  const [pasteDraft, setPasteDraft] = useState<string>("");

  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const pasteInputRef = useRef<HTMLTextAreaElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const terminalRef = useRef<HTMLDivElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  const esMapRef = useRef<Record<string, EventSource>>({});
  const sessionMapRef = useRef<Record<string, string>>({});
  const inputQueueRef = useRef<Record<string, { pending: string; sending: boolean }>>({});
  const savedSelectionRef = useRef<string>("");
  const tabsRef = useRef<TermTab[]>(tabs);
  const termSizeRef = useRef(termSize);

  tabsRef.current = tabs;
  termSizeRef.current = termSize;

  const activeTab = tabs.find((t) => t.id === activeId) || tabs[0];

  const updateTab = (tabId: string, updater: (prev: TermTab) => TermTab) => {
    setTabs((prev) => prev.map((t) => (t.id === tabId ? updater(t) : t)));
  };

  const closeSessionResources = (tabId: string, notifyServer = true) => {
    const es = esMapRef.current[tabId];
    if (es) {
      es.close();
      delete esMapRef.current[tabId];
    }
    const sid = sessionMapRef.current[tabId];
    if (sid) {
      delete sessionMapRef.current[tabId];
      delete inputQueueRef.current[tabId];
      if (notifyServer) {
        const token = getAuthToken();
        fetch("/api/shell/pty/close", {
          method: "POST",
          keepalive: true,
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({ sessionId: sid }),
        }).catch(() => {});
      }
    }
  };

  const startSessionForTab = async (tabId: string, initialCwd = "/root") => {
    closeSessionResources(tabId, true);
    updateTab(tabId, (prev) => ({
      ...prev,
      status: "connecting",
      sessionId: null,
      cwd: initialCwd,
      buffer: makeEmptyBuffer(),
    }));

    const token = getAuthToken();
    const { cols, rows } = termSizeRef.current;

    try {
      const res = await fetch("/api/shell/pty/create", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ cols, rows, cwd: initialCwd }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `HTTP ${res.status}`);
      }

      const data = await res.json();
      const sid: string = data.sessionId;
      sessionMapRef.current[tabId] = sid;

      updateTab(tabId, (prev) => ({
        ...prev,
        sessionId: sid,
        cwd: data.cwd || initialCwd,
        pty: Boolean(data.pty),
      }));

      const ticketRes = await fetch("/api/auth/stream-ticket", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      if (!ticketRes.ok) {
        const errData = await ticketRes.json().catch(() => ({}));
        throw new Error(errData.error || `Ticket HTTP ${ticketRes.status}`);
      }
      const { ticket } = await ticketRes.json();

      const streamUrl = `/api/shell/pty/stream?sessionId=${encodeURIComponent(sid)}&ticket=${encodeURIComponent(ticket)}`;
      const es = new EventSource(streamUrl);
      esMapRef.current[tabId] = es;

      es.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === "ready") {
            updateTab(tabId, (prev) => ({
              ...prev,
              status: "connected",
              cwd: msg.cwd || prev.cwd,
              pty: msg.pty !== undefined ? Boolean(msg.pty) : prev.pty,
            }));
          } else if (msg.type === "output" && typeof msg.data === "string") {
            updateTab(tabId, (prev) => ({
              ...prev,
              status: "connected",
              buffer: feedTerminalBuffer(prev.buffer, msg.data),
            }));
          } else if (msg.type === "cwd" && typeof msg.cwd === "string") {
            updateTab(tabId, (prev) => ({ ...prev, cwd: msg.cwd }));
          } else if (msg.type === "exit") {
            es.close();
            delete esMapRef.current[tabId];
            updateTab(tabId, (prev) => ({
              ...prev,
              status: "exited",
              buffer: feedTerminalBuffer(
                prev.buffer,
                `\r\n\x1b[33m[process exited with code ${msg.code ?? 0} — click Reconnect or Reset]\x1b[0m\r\n`
              ),
            }));
          }
        } catch {
          // ignore malformed SSE message
        }
      };

      es.onerror = () => {
        if (es.readyState === EventSource.CLOSED) {
          delete esMapRef.current[tabId];
          updateTab(tabId, (prev) =>
            prev.status === "exited"
              ? prev
              : {
                  ...prev,
                  status: "error",
                  buffer: feedTerminalBuffer(
                    prev.buffer,
                    "\r\n\x1b[31m[connection closed — click Reconnect]\x1b[0m\r\n"
                  ),
                }
          );
        }
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to start shell";
      updateTab(tabId, (prev) => ({
        ...prev,
        status: "error",
        buffer: feedTerminalBuffer(prev.buffer, `\x1b[31m[shell error: ${msg}]\x1b[0m\r\n`),
      }));
    }
  };

  // Sequential FIFO input queue so fast typing never arrives out of order
  const sendInput = (tabId: string, rawData: string) => {
    const sid = sessionMapRef.current[tabId];
    if (!sid || !rawData) return;

    if (!inputQueueRef.current[tabId]) {
      inputQueueRef.current[tabId] = { pending: "", sending: false };
    }
    const queue = inputQueueRef.current[tabId];
    queue.pending += rawData;
    if (queue.sending) return;

    const flush = async () => {
      queue.sending = true;
      const token = getAuthToken();
      while (queue.pending.length > 0) {
        const chunk = queue.pending;
        queue.pending = "";
        const currentSid = sessionMapRef.current[tabId];
        if (!currentSid) break;
        try {
          await fetch("/api/shell/pty/input", {
            method: "POST",
            credentials: "include",
            headers: {
              "Content-Type": "application/json",
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({ sessionId: currentSid, data: chunk }),
          });
        } catch {
          break;
        }
      }
      queue.sending = false;
    };

    void flush();
  };

  const sendResize = (tabId: string, cols: number, rows: number) => {
    const sid = sessionMapRef.current[tabId];
    if (!sid) return;
    const token = getAuthToken();
    fetch("/api/shell/pty/resize", {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ sessionId: sid, cols, rows }),
    }).catch(() => {});
  };

  // Start initial tab session on mount & clean up all sessions on unmount
  useEffect(() => {
    const first = tabsRef.current[0];
    if (first && !sessionMapRef.current[first.id]) {
      void startSessionForTab(first.id, first.cwd);
    }

    const handleBeforeUnload = () => {
      const token = getAuthToken();
      Object.values(sessionMapRef.current).forEach((sid) => {
        fetch("/api/shell/pty/close", {
          method: "POST",
          keepalive: true,
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({ sessionId: sid }),
        }).catch(() => {});
      });
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      Object.keys(sessionMapRef.current).forEach((id) => closeSessionResources(id, true));
      Object.keys(esMapRef.current).forEach((id) => {
        esMapRef.current[id]?.close();
        delete esMapRef.current[id];
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-scroll viewport when active buffer updates
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "auto" });
  }, [activeTab?.buffer, activeTab?.id]);

  // Focus hidden terminal input when switching tabs or closing paste modal
  useEffect(() => {
    if (pasteModalOpen || renameTabId || searchOpen) return;
    const timer = window.setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 20);
    return () => window.clearTimeout(timer);
  }, [activeId, pasteModalOpen, renameTabId, searchOpen]);

  useEffect(() => {
    if (renameTabId) {
      const t = window.setTimeout(() => renameInputRef.current?.focus(), 20);
      return () => window.clearTimeout(t);
    }
  }, [renameTabId]);

  useEffect(() => {
    if (pasteModalOpen) {
      const t = window.setTimeout(() => pasteInputRef.current?.focus(), 30);
      return () => window.clearTimeout(t);
    }
  }, [pasteModalOpen]);

  // Measure terminal dimensions and sync PTY size
  useEffect(() => {
    const el = terminalRef.current;
    if (!el) return;

    let timer: number | undefined;
    const compute = () => {
      const rect = el.getBoundingClientRect();
      const charW = Math.max(6, fontSize * 0.602);
      const lineH = Math.max(14, fontSize * 1.48);
      const cols = Math.max(40, Math.min(300, Math.floor((rect.width - 40) / charW)));
      const rows = Math.max(10, Math.min(120, Math.floor((rect.height - 32) / lineH)));
      setTermSize((prev) => {
        if (prev.cols === cols && prev.rows === rows) return prev;
        if (timer) window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          Object.keys(sessionMapRef.current).forEach((id) => sendResize(id, cols, rows));
        }, 140);
        return { cols, rows };
      });
    };

    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (timer) window.clearTimeout(timer);
    };
  }, [fontSize, fullscreen]);

  // Close context menu on outside click / Escape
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

  const addTab = () => {
    const next = makeTab(tabs.length + 1);
    setTabs((prev) => [...prev, next]);
    setActiveId(next.id);
    void startSessionForTab(next.id, next.cwd);
  };

  const closeTab = (tabId: string) => {
    closeSessionResources(tabId, true);

    if (tabs.length === 1) {
      const fresh = makeTab(1);
      setTabs([fresh]);
      setActiveId(fresh.id);
      void startSessionForTab(fresh.id, fresh.cwd);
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
      if (t.id !== keepId) closeSessionResources(t.id, true);
    });
    setTabs((prev) => prev.filter((t) => t.id === keepId));
    setActiveId(keepId);
  };

  const duplicateTab = (tabId: string) => {
    const src = tabs.find((t) => t.id === tabId);
    if (!src) return;
    const next = makeTab(tabs.length + 1, src.cwd);
    next.title = `${src.title} (copy)`;
    setTabs((prev) => [...prev, next]);
    setActiveId(next.id);
    void startSessionForTab(next.id, src.cwd);
  };

  const resetTab = (tabId: string) => {
    void startSessionForTab(tabId, "/root");
  };

  const clearTabScreen = (tabId: string) => {
    updateTab(tabId, (prev) => ({
      ...prev,
      buffer: { ...prev.buffer, lines: [[]], row: 0, col: 0 },
    }));
    if (sessionMapRef.current[tabId]) {
      sendInput(tabId, "\x0c");
    }
  };

  const normalizePastedText = (text: string) => text.replace(/\r\n/g, "\r").replace(/\n/g, "\r");

  const copySelection = async () => {
    const liveSel = window.getSelection()?.toString() ?? "";
    const chosen = liveSel || savedSelectionRef.current;
    const text = chosen.length > 0 ? chosen : bufferToPlainText(activeTab.buffer);
    const ok = await copyTextReliable(text);
    savedSelectionRef.current = "";
    if (ok) {
      p.toast("Copied", chosen.length > 0 ? "Selected text copied" : "Terminal output copied", "ok");
    } else {
      p.toast("Copy failed", "Unable to access clipboard", "warn");
    }
  };

  const pasteClipboard = async () => {
    if (navigator.clipboard && typeof navigator.clipboard.readText === "function") {
      try {
        const text = await navigator.clipboard.readText();
        if (text) {
          sendInput(activeTab.id, normalizePastedText(text));
          inputRef.current?.focus({ preventScroll: true });
          return;
        }
      } catch {
        // Firefox / non-HTTPS fallback below
      }
    }
    setPasteDraft("");
    setPasteModalOpen(true);
  };

  const submitPasteModal = (rawText: string) => {
    if (rawText) {
      sendInput(activeTab.id, normalizePastedText(rawText));
    }
    setPasteDraft("");
    setPasteModalOpen(false);
    window.setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 20);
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

  const openCtx = (e: React.MouseEvent, kind: "terminal" | "tab", tabId: string) => {
    e.preventDefault();
    e.stopPropagation();
    savedSelectionRef.current = window.getSelection()?.toString() ?? "";
    setCtx({ x: e.clientX, y: e.clientY, kind, tabId });
  };

  // Global tab / overlay keyboard shortcuts
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "t") {
        e.preventDefault();
        addTab();
      } else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "w") {
        e.preventDefault();
        closeTab(activeId);
      } else if (e.key === "Escape") {
        if (pasteModalOpen) setPasteModalOpen(false);
        else if (ctx) setCtx(null);
        else if (searchOpen) setSearchOpen(false);
        else if (fullscreen) setFullscreen(false);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, ctx, searchOpen, fullscreen, pasteModalOpen, tabs.length]);

  const handleTerminalKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;

    // Ctrl+Shift+C => Copy
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "c") {
      e.preventDefault();
      void copySelection();
      return;
    }

    // Ctrl+Shift+V => Paste (try clipboard API or open modal)
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "v") {
      e.preventDefault();
      void pasteClipboard();
      return;
    }

    // Ctrl+V => allow native browser paste event on textarea (works in Firefox!)
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "v") {
      return;
    }

    // Ctrl+C => copy if text is selected, otherwise send SIGINT (\x03) to shell
    if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "c") {
      const sel = window.getSelection()?.toString() ?? "";
      if (sel.length > 0) {
        e.preventDefault();
        void copyTextReliable(sel).then((ok) => {
          if (ok) p.toast("Copied", "Selected text copied", "ok");
        });
        window.getSelection()?.removeAllRanges();
        return;
      }
      e.preventDefault();
      sendInput(activeTab.id, "\x03");
      return;
    }

    // Standard Ctrl+A..Z control codes (Ctrl+D, Ctrl+L, Ctrl+Z, Ctrl+U, Ctrl+R, etc.)
    if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.length === 1) {
      const upper = e.key.toUpperCase();
      const code = upper.charCodeAt(0);
      if (code >= 65 && code <= 90) {
        e.preventDefault();
        sendInput(activeTab.id, String.fromCharCode(code - 64));
        return;
      }
    }

    const keyMap: Record<string, string> = {
      Enter: "\r",
      Backspace: "\x7f",
      Tab: "\t",
      Escape: "\x1b",
      ArrowUp: "\x1b[A",
      ArrowDown: "\x1b[B",
      ArrowRight: "\x1b[C",
      ArrowLeft: "\x1b[D",
      Home: "\x1b[H",
      End: "\x1b[F",
      Delete: "\x1b[3~",
      PageUp: "\x1b[5~",
      PageDown: "\x1b[6~",
    };

    const mapped = keyMap[e.key];
    if (mapped !== undefined) {
      e.preventDefault();
      sendInput(activeTab.id, mapped);
    }
  };

  if (!activeTab) return null;

  const ctxItems: { label: string; icon?: React.ComponentType<{ className?: string }>; onClick: () => void; danger?: boolean; divider?: boolean }[] = [];
  if (ctx) {
    const targetTab = tabs.find((t) => t.id === ctx.tabId) || activeTab;
    if (ctx.kind === "tab") {
      ctxItems.push({ label: "Activate", icon: TerminalIcon, onClick: () => setActiveId(ctx.tabId) });
      ctxItems.push({
        label: "Rename",
        icon: Pencil,
        onClick: () => {
          setRenameTabId(ctx.tabId);
          setRenameValue(targetTab.title);
        },
      });
      ctxItems.push({ label: "Duplicate", icon: CopyPlus, onClick: () => duplicateTab(ctx.tabId) });
      ctxItems.push({ label: "New tab", icon: Plus, onClick: addTab });
      ctxItems.push({ divider: true, label: "", onClick: () => {} });
      ctxItems.push({ label: "Close tab", icon: X, onClick: () => closeTab(ctx.tabId), danger: true });
      ctxItems.push({ label: "Close other tabs", icon: Square, onClick: () => closeOtherTabs(ctx.tabId) });
    } else {
      ctxItems.push({ label: "Copy", icon: Copy, onClick: () => void copySelection() });
      ctxItems.push({ label: "Paste", icon: ClipboardPaste, onClick: () => void pasteClipboard() });
      ctxItems.push({ label: "Select all", icon: CheckSquare, onClick: selectAll });
      ctxItems.push({ divider: true, label: "", onClick: () => {} });
      ctxItems.push({ label: "Clear", icon: Trash2, onClick: () => clearTabScreen(activeTab.id) });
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
        top: Math.min(ctx.y, window.innerHeight - 340),
      }
    : {};

  const wrapperClass = fullscreen
    ? "fixed inset-0 z-[200] bg-black/70 backdrop-blur-sm p-4 flex items-center justify-center"
    : "w-full";

  const windowClass = `rounded-2xl overflow-hidden border border-white/15 bg-[#121318] shadow-2xl flex flex-col ${
    fullscreen ? "w-full max-w-6xl h-full" : "w-full"
  }`;

  const statusDotClass = (s: ConnStatus) => {
    if (s === "connected") return "bg-emerald-400";
    if (s === "connecting") return "bg-amber-400 animate-pulse";
    return "bg-rose-400";
  };

  const statusLabel =
    activeTab.status === "connected"
      ? activeTab.pty
        ? "Connected (PTY)"
        : "Connected"
      : activeTab.status === "connecting"
      ? "Connecting…"
      : activeTab.status === "exited"
      ? "Exited"
      : "Disconnected";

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
            {(activeTab.status === "exited" || activeTab.status === "error") && (
              <button
                type="button"
                onClick={() => void startSessionForTab(activeTab.id, activeTab.cwd)}
                title="Reconnect shell"
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-mono text-emerald-300 bg-emerald-500/15 hover:bg-emerald-500/25 transition"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Reconnect</span>
              </button>
            )}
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
              onClick={() => clearTabScreen(activeTab.id)}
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
                <span className={`h-2 w-2 rounded-full ${statusDotClass(t.status)}`} />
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
                if (q) (window as unknown as { find?: (...a: unknown[]) => boolean }).find?.(q, false, false, true);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  if (searchQuery) {
                    (window as unknown as { find?: (...a: unknown[]) => boolean }).find?.(searchQuery, false, false, true);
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

        {/* Interactive PTY Terminal Viewport */}
        <div
          ref={terminalRef}
          onContextMenu={(e) => openCtx(e, "terminal", activeTab.id)}
          onClick={() => {
            if (window.getSelection()?.toString()) return;
            inputRef.current?.focus({ preventScroll: true });
            setFocused(true);
          }}
          className="relative flex-1 min-h-[440px] max-h-[68vh] bg-[#0d0f14] p-4 sm:p-5 font-mono text-zinc-200 overflow-y-auto cursor-text leading-[1.48]"
          style={{ fontSize, ...(fullscreen ? { maxHeight: "none" } : {}) }}
        >
          {/* Hidden keyboard & native paste capture textarea */}
          <textarea
            ref={inputRef}
            value=""
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onKeyDown={handleTerminalKeyDown}
            onChange={(e) => {
              const val = e.target.value;
              if (val) sendInput(activeTab.id, normalizePastedText(val));
            }}
            onPaste={(e) => {
              e.preventDefault();
              const text = e.clipboardData?.getData("text") ?? "";
              if (text) sendInput(activeTab.id, normalizePastedText(text));
            }}
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            aria-label="Terminal keyboard input"
            className="fixed opacity-0 pointer-events-none w-0 h-0 top-0 left-0"
          />

          <div className="min-h-full select-text">
            {activeTab.buffer.lines.map((line, lineIdx) => {
              const isCursorLine = lineIdx === activeTab.buffer.row;
              if (!isCursorLine) {
                const runs = groupCells(line);
                return (
                  <div key={lineIdx} className="whitespace-pre-wrap break-all min-h-[1.48em]">
                    {runs.length === 0
                      ? "\u00A0"
                      : runs.map((r, ri) =>
                          r.cls ? (
                            <span key={ri} className={r.cls}>
                              {r.text}
                            </span>
                          ) : (
                            <React.Fragment key={ri}>{r.text}</React.Fragment>
                          )
                        )}
                  </div>
                );
              }

              const curCol = activeTab.buffer.col;
              const beforeRuns = groupCells(line.slice(0, curCol));
              const cursorCell = line[curCol];
              const afterRuns = groupCells(line.slice(curCol + 1));

              return (
                <div key={lineIdx} className="whitespace-pre-wrap break-all min-h-[1.48em]">
                  {beforeRuns.map((r, ri) =>
                    r.cls ? (
                      <span key={`b-${ri}`} className={r.cls}>
                        {r.text}
                      </span>
                    ) : (
                      <React.Fragment key={`b-${ri}`}>{r.text}</React.Fragment>
                    )
                  )}
                  <span
                    className={`inline-block align-baseline ${
                      focused && activeTab.status === "connected"
                        ? "bg-emerald-400 text-[#0d0f14] animate-pulse"
                        : "border border-emerald-400/60 text-zinc-200"
                    }`}
                  >
                    {cursorCell ? cursorCell.ch : "\u00A0"}
                  </span>
                  {afterRuns.map((r, ri) =>
                    r.cls ? (
                      <span key={`a-${ri}`} className={r.cls}>
                        {r.text}
                      </span>
                    ) : (
                      <React.Fragment key={`a-${ri}`}>{r.text}</React.Fragment>
                    )
                  )}
                </div>
              );
            })}
            <div ref={bottomRef} />
          </div>
        </div>

        {/* Status bar */}
        <div className="flex items-center justify-between px-4 h-8 bg-[#16181f] border-t border-white/10 text-[11px] font-mono text-zinc-400 select-none">
          <span className="flex items-center gap-2">
            <span className={`h-1.5 w-1.5 rounded-full ${statusDotClass(activeTab.status)}`} />
            {statusLabel}
          </span>
          <span>
            {activeTab.cwd} · {termSize.cols}×{termSize.rows} · {tabs.length} tab{tabs.length === 1 ? "" : "s"} · font {fontSize}px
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
                onMouseDown={(e) => e.preventDefault()}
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

      {/* Clean Paste Fallback Modal (used when browser blocks navigator.clipboard.readText, e.g. Firefox) */}
      {pasteModalOpen && (
        <div
          className="fixed inset-0 z-[260] bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setPasteModalOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-white/15 bg-[#1b1d24] shadow-2xl p-4 font-mono"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2 text-xs text-zinc-200 font-semibold">
                <ClipboardPaste className="h-4 w-4 text-emerald-400" />
                <span>Paste into {activeTab.title}</span>
              </div>
              <button
                type="button"
                onClick={() => setPasteModalOpen(false)}
                className="text-zinc-400 hover:text-white"
                aria-label="Close paste modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-[11px] text-zinc-400 mb-2.5">
              Press <span className="text-zinc-200">Ctrl+V</span> below to send directly to the active shell (or type/paste and click Send).
            </p>
            <textarea
              ref={pasteInputRef}
              value={pasteDraft}
              onChange={(e) => setPasteDraft(e.target.value)}
              onPaste={(e) => {
                e.preventDefault();
                const text = e.clipboardData?.getData("text") ?? "";
                if (text) submitPasteModal(text);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setPasteModalOpen(false);
                } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  submitPasteModal(pasteDraft);
                }
              }}
              rows={3}
              placeholder="Press Ctrl+V here…"
              className="w-full rounded-xl border border-white/15 bg-[#0d0f14] p-2.5 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-emerald-400/60"
            />
            <div className="mt-3 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPasteModalOpen(false)}
                className="rounded-lg px-3 py-1.5 text-xs text-zinc-300 hover:bg-white/10 transition"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => submitPasteModal(pasteDraft)}
                disabled={!pasteDraft}
                className="rounded-lg bg-emerald-500/20 border border-emerald-400/40 px-3 py-1.5 text-xs text-emerald-300 hover:bg-emerald-500/30 disabled:opacity-40 transition"
              >
                Send to Terminal
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default TerminalPage;