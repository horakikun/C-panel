import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Bot, CornerDownLeft, Plus, RotateCcw, Send, Sparkles } from "lucide-react";
import { usePanel } from "../store";
import type { ProviderId } from "../types";
import { nowIso, uid } from "../data/mock";
import { cn } from "../utils/cn";
import { apiFetch } from "../utils/api";
import { Badge, Button, CodeBlock, Drawer, IconBtn, Select } from "./ui";
import { ProviderMark, providerOf } from "./provider";
import { describeAccess, type ReplyAction } from "./ai-helpers";

export { describeAccess };

/* ───────────────────────── Markdown-lite ───────────────────────── */
function inline(s: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  let k = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push(s.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith("**")) out.push(<strong key={k++}>{tok.slice(2, -2)}</strong>);
    else
      out.push(
        <code key={k++} className="rounded border border-line bg-hover px-1 py-0.5 text-[12px] font-mono text-fg">
          {tok.slice(1, -1)}
        </code>
      );
    last = m.index + tok.length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}

function Blocks({ text }: { text: string }) {
  const lines = text.split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  let k = 0;
  const isUl = (l: string) => /^\s*-\s+/.test(l) || /^\s*•\s+/.test(l);
  const isOl = (l: string) => /^\s*\d+\.\s+/.test(l);
  while (i < lines.length) {
    if (isUl(lines[i])) {
      const items: ReactNode[] = [];
      while (i < lines.length && isUl(lines[i])) {
        items.push(<li key={i}>{inline(lines[i].replace(/^\s*(-|•)\s+/, ""))}</li>);
        i++;
      }
      out.push(
        <ul key={k++} className="list-disc pl-5 space-y-1 my-1.5">
          {items}
        </ul>
      );
      continue;
    }
    if (isOl(lines[i])) {
      const items: ReactNode[] = [];
      while (i < lines.length && isOl(lines[i])) {
        items.push(<li key={i}>{inline(lines[i].replace(/^\s*\d+\.\s+/, ""))}</li>);
        i++;
      }
      out.push(
        <ol key={k++} className="list-decimal pl-5 space-y-1 my-1.5">
          {items}
        </ol>
      );
      continue;
    }
    if (lines[i].trim() === "") {
      i++;
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() !== "" && !isUl(lines[i]) && !isOl(lines[i])) {
      para.push(lines[i]);
      i++;
    }
    out.push(
      <p key={k++} className="my-1.5 leading-relaxed">
        {inline(para.join(" "))}
      </p>
    );
  }
  return <>{out}</>;
}

export function RichText({ text }: { text: string }) {
  const parts = text.split("```");
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <CodeBlock key={i} code={part.replace(/^[a-z.+-]+\n/, "")} lang={part.split("\n")[0].trim()} />
        ) : (
          <Blocks key={i} text={part} />
        )
      )}
    </>
  );
}

/* ───────────────────────── Chat panel ───────────────────────── */
interface Msg {
  id: string;
  role: "user" | "assistant";
  text: string;
  actions?: ReplyAction[];
}

const SUGGESTIONS = [
  "Which SSL certificates are expiring?",
  "Why might my site be slow right now?",
  "Write an nginx reverse-proxy config",
  "How do I add a domain and point DNS?",
  "Summarise today's error log",
  "Review my database setup",
];

export function ChatPanel({ className }: { className?: string }) {
  const p = usePanel();
  const [activeId, setActiveId] = useState(p.assistants[0]?.id ?? "");
  const assistant = p.assistants.find((a) => a.id === activeId) ?? p.assistants[0];
  const [msgs, setMsgs] = useState<Msg[]>(() => {
    if (!assistant) return [];
    return [{
      id: uid(),
      role: "assistant",
      text: `Hi ${p.user.username} — I'm **${assistant.name}** on \`${assistant.model}\`. I'm attached to this panel and can see ${describeAccess(assistant.context)}. Ask me anything about this server, or pick a prompt below.`,
    }];
  });
  const [input, setInput] = useState("");
  const [typing, setTyping] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const timer = useRef<number | null>(null);

  const send = useCallback(async (text: string) => {
    const t = text.trim();
    if (!t || typing || !assistant) return;
    const a = assistant;
    const nextMsgs: Msg[] = [...msgs, { id: uid(), role: "user", text: t }];
    setMsgs(nextMsgs);
    setInput("");
    setTyping(true);
    try {
      const res = await apiFetch<{ reply: string; latencyMs?: number; requests?: number }>("/api/ai/chat", {
        method: "POST",
        body: JSON.stringify({
          assistantId: a.id,
          messages: nextMsgs.map((m) => ({ role: m.role, content: m.text })),
        }),
      });
      setMsgs((m) => [...m, { id: uid(), role: "assistant", text: res.reply }]);
      p.updateAssistant(a.id, {
        requests: res.requests ?? a.requests + 1,
        latency: res.latencyMs ?? a.latency,
        lastUsed: nowIso(),
        status: "connected",
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "AI provider request failed";
      setMsgs((m) => [
        ...m,
        {
          id: uid(),
          role: "assistant",
          text: `**Provider Error:** ${msg}\n\nVerify your API key, model name, and base URL in **AI Assistants**.`,
          actions: [{ label: "Open AI Settings", run: () => p.navigate("ai") }],
        },
      ]);
      p.updateAssistant(a.id, { status: "error" });
    } finally {
      setTyping(false);
    }
  }, [assistant, msgs, typing, p]);
  const sendRef = useRef(send);
  useEffect(() => {
    sendRef.current = send;
  }, [send]);
  useEffect(() => {
    const h = (e: Event) => {
      const d = (e as CustomEvent).detail;
      if (typeof d === "string") sendRef.current(d);
    };
    window.addEventListener("horeki:ai-prompt", h);
    return () => {
      window.removeEventListener("horeki:ai-prompt", h);
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [msgs, typing]);

  if (!assistant) {
    return (
      <div className={cn("flex flex-col items-center justify-center h-full text-center p-8", className)}>
        <span className="grid h-12 w-12 place-items-center rounded-2xl bg-accent/12 text-accent">
          <Bot className="h-5 w-5" />
        </span>
        <p className="text-sm font-semibold text-fg mt-3">No assistant attached</p>
        <p className="text-xs text-fg-3 mt-1 max-w-xs">Attach an AI provider to chat with it from anywhere in the panel.</p>
        <Button size="sm" className="mt-4" icon={Plus} onClick={() => { p.setAiOpen(false); p.navigate("ai", { attach: true }); }}>
          Attach AI
        </Button>
      </div>
    );
  }
  const prov = providerOf(assistant.provider);

  return (
    <div className={cn("flex flex-col h-full min-h-0", className)}>
      <div className="flex items-center gap-3 px-4 h-16 border-b border-line shrink-0">
        <ProviderMark provider={assistant.provider} size={36} />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-fg truncate flex items-center gap-2">
            {assistant.name}
            <Badge tone={assistant.status === "connected" ? "ok" : "bad"} dot>
              {assistant.status}
            </Badge>
          </p>
          <p className="text-[11px] text-fg-3 truncate">
            {prov.name} · {assistant.latency} ms
          </p>
        </div>
        {p.assistants.length > 1 && (
          <Select
            h="sm"
            value={assistant.id}
            onChange={(v) => setActiveId(v)}
            options={p.assistants.map((a) => ({ value: a.id, label: a.name }))}
            className="w-40 hidden sm:block"
          />
        )}
        <Select
          h="sm"
          value={assistant.model}
          onChange={(v) => p.updateAssistant(assistant.id, { model: v })}
          options={prov.models.map((m) => ({ value: m, label: m }))}
          className="w-44 hidden sm:block"
        />
        <IconBtn icon={RotateCcw} label="New chat" onClick={() => setMsgs([{ id: uid(), role: "assistant", text: `Conversation cleared. What should we look at on **${p.liveStats?.hostname || "this server"}**?` }])} />
      </div>

      <div className="flex items-center gap-1.5 px-4 h-10 border-b border-line overflow-x-auto shrink-0">
        <span className="text-[10px] uppercase tracking-wider text-fg-3 mr-1 shrink-0">Context</span>
        <Badge tone="neutral"><span className="h-1.5 w-1.5 rounded-full bg-ok" /> {p.liveStats?.hostname || "this server"}</Badge>
        {assistant.context.metrics && <Badge tone="ok">live metrics</Badge>}
        {assistant.context.domains && <Badge tone="ok">{p.domains.length} domains · {p.certs.length} certs</Badge>}
        {assistant.context.databases && <Badge tone="ok">{p.dbs.length} databases</Badge>}
        {assistant.context.actions && <Badge tone="accent">panel actions</Badge>}
      </div>

      <div ref={listRef} className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-4">
        {msgs.map((m) =>
          m.role === "user" ? (
            <div key={m.id} className="flex justify-end anim-fade-in">
              <div className="max-w-[85%] rounded-2xl rounded-br-md bg-accent text-white px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap break-words">{m.text}</div>
            </div>
          ) : (
            <div key={m.id} className="flex items-start gap-3 anim-fade-in">
              <ProviderMark provider={assistant.provider} size={28} className="mt-0.5" />
              <div className="max-w-[92%] rounded-2xl rounded-tl-md border border-line bg-field px-3.5 py-2 text-sm text-fg-2">
                <RichText text={m.text} />
                {m.actions && m.actions.length > 0 && (
                  <div className="flex flex-wrap gap-2 mt-3">
                    {m.actions.map((a) => (
                      <Button key={a.label} size="sm" variant="outline" icon={Sparkles} onClick={a.run}>
                        {a.label}
                      </Button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )
        )}
        {typing && (
          <div className="flex items-start gap-3 anim-fade-in">
            <ProviderMark provider={assistant.provider} size={28} className="mt-0.5" />
            <div className="rounded-2xl rounded-tl-md border border-line bg-field px-4 py-3.5">
              <span className="typing inline-flex gap-1">
                <span />
                <span />
                <span />
              </span>
            </div>
          </div>
        )}
      </div>

      {msgs.length <= 1 && (
        <div className="px-4 pb-2 grid grid-cols-1 sm:grid-cols-2 gap-2 shrink-0">
          {SUGGESTIONS.map((s) => (
            <button key={s} onClick={() => send(s)} className="rounded-xl border border-line bg-field px-3 py-2 text-left text-xs text-fg-2 hover:border-accent/50 hover:text-fg transition">
              {s}
            </button>
          ))}
        </div>
      )}

      <div className="p-3 border-t border-line shrink-0">
        <div className="rounded-2xl border border-line bg-field focus-within:border-accent/60 transition">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send(input);
              }
            }}
            rows={2}
            placeholder={`Message ${assistant.name}…`}
            className="w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-sm text-fg placeholder:text-fg-3 outline-none"
          />
          <div className="flex items-center justify-between px-2 pb-2">
            <span className="text-[10px] text-fg-3 inline-flex items-center gap-1">
              <CornerDownLeft className="h-3 w-3" /> Enter to send · Shift + Enter for a new line
            </span>
            <Button size="sm" icon={Send} disabled={!input.trim() || typing} onClick={() => send(input)}>
              Send
            </Button>
          </div>
        </div>
        <p className="mt-2 text-[10px] text-fg-3 text-center">Connected via live server-side proxy · {prov.name} ({assistant.model})</p>
      </div>
    </div>
  );
}

export function AIChatDrawer() {
  const p = usePanel();
  const first = p.assistants[0];
  if (!first) return null;
  return (
    <Drawer
      open={p.aiOpen}
      onClose={() => p.setAiOpen(false)}
      title={
        <span className="flex items-center gap-2.5">
          <ProviderMark provider={first.provider as ProviderId} size={28} /> Chat
        </span>
      }
      subtitle="Your AI, inside the panel"
      width="max-w-xl"
    >
      <div style={{ height: "calc(100% + 40px)", margin: "-20px -24px" }}>
        <ChatPanel />
      </div>
    </Drawer>
  );
}