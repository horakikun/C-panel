import { useEffect, useRef, useState, type ReactNode } from "react";
import { Bot, CornerDownLeft, Plus, RotateCcw, Send, Sparkles } from "lucide-react";
import { usePanel, type PanelValue } from "../store";
import type { Assistant, ProviderId } from "../types";
import { SPECS, fmtMB, nowIso, uid } from "../data/mock";
import { cn } from "../utils/cn";
import { Badge, Button, CodeBlock, Drawer, IconBtn, Select } from "../components/ui";
import { ProviderMark, providerOf } from "../components/provider";

/* ───────────────────────── Reply engine ───────────────────────── */
export interface ReplyAction {
  label: string;
  run: () => void;
}
interface Reply {
  text: string;
  actions?: ReplyAction[];
}
const fence = (lang: string, lines: string[]) => ["```" + lang, ...lines, "```"].join("\n");

export function describeAccess(c: Assistant["context"]) {
  const parts = [c.metrics && "live server metrics", c.domains && "your domains and SSL state", c.databases && "database names and sizes"].filter(Boolean) as string[];
  if (!parts.length) return "nothing yet — grant context in AI Assistants";
  return parts.length === 1 ? parts[0] : parts.slice(0, -1).join(", ") + " and " + parts[parts.length - 1];
}

export function buildReply(q: string, p: PanelValue, a: Assistant): Reply {
  const s = q.toLowerCase();
  const has = (...w: string[]) => w.some((x) => s.includes(x));
  const cx = a.context;
  const act = (label: string, run: () => void): ReplyAction[] => (cx.actions ? [{ label, run }] : []);
  const noAccess = (what: string): Reply => ({ text: `You haven't granted me access to ${what}. Turn it on in **AI Assistants → Context permissions** and I'll take a look.` });

  if (!cx.metrics && !cx.domains && !cx.databases) {
    return { text: `I'm connected as **${a.name}** (${a.model}), but I can't see any panel data yet. Grant context permissions on the AI Assistants page and I can answer questions about this specific server instead of giving generic advice.` };
  }

  if (has("ssl", "https", "certificate", "tls", "padlock", "lets encrypt", "let's encrypt")) {
    if (!cx.domains) return noAccess("domains and certificates");
    const rows = p.domains.map((d) => {
      const c = p.certs.find((x) => x.domainId === d.id);
      const left = c ? c.validDays - c.issuedDaysAgo : null;
      const state = !c ? "no certificate" : c.status === "expired" ? "**expired**" : c.status === "issuing" ? "issuing now" : `${left} days left`;
      return `- **${d.name}** — ${state}${c && !c.autoRenew && c.status !== "expired" ? " · auto-renew is off" : ""}`;
    });
    const problems = p.certs.filter((c) => c.status === "expired" || (c.status === "active" && c.validDays - c.issuedDaysAgo <= 15));
    const unsecured = p.domains.filter((d) => !d.ssl && !p.certs.some((c) => c.domainId === d.id));
    const advice = problems.length
      ? `**${problems.length} certificate${problems.length > 1 ? "s need" : " needs"} attention:** ${problems.map((c) => c.domain).join(" and ")}. ${
          problems.some((c) => c.status === "expired") ? "An expired certificate shows visitors a full-page browser warning — renew it now." : "These expire within 15 days."
        } Renewal is instant here because the ACME client already has the account key.`
      : unsecured.length
        ? `**${unsecured.length} domain${unsuredLen(unsecured.length)} still on plain HTTP:** ${unsecured.map((d) => d.name).join(", ")}. As long as the A record points to ${SPECS.ipv4}, a certificate takes about 25 seconds.`
        : `Everything is covered. Auto-renew runs every 15 minutes via certbot and reloads nginx on success.`;
    return {
      text: [`Here's the TLS state of your ${p.domains.length} domains:`, "", ...rows, "", advice].join("\n"),
      actions: [
        ...(problems[0] ? act(`Renew SSL for ${problems[0].domain}`, () => p.navigate("ssl")) : []),
        ...(unsecured[0] ? act(`Issue SSL for ${unsecured[0].name}`, () => p.navigate("ssl", { issue: true })) : []),
        ...act("Open SSL manager", () => p.navigate("ssl")),
      ],
    };
  }

  if (has("database", "mysql", "postgres", "maria", "sql", "schema")) {
    if (!cx.databases) return noAccess("databases");
    const rows = p.dbs.map((d) => `- \`${d.name}\` — ${d.kind}, ${fmtMB(d.size)}, ${d.tables.length} tables, ${d.status}`);
    const stopped = p.dbs.filter((d) => d.status === "stopped");
    const biggest = [...p.dbs].sort((x, y) => y.size - x.size)[0];
    return {
      text: [
        `You have **${p.dbs.length} databases** (${fmtMB(p.dbs.reduce((n, d) => n + d.size, 0))} in total):`,
        "",
        ...rows,
        "",
        stopped.length
          ? `${stopped.map((d) => "`" + d.name + "`").join(", ")} ${stopped.length > 1 ? "are" : "is"} stopped — start ${stopped.length > 1 ? "them" : "it"} from the Databases page if an app still depends on ${stopped.length > 1 ? "them" : "it"}.`
          : "All instances are running.",
        `Your largest database is \`${biggest?.name}\`; I'd schedule a weekly \`OPTIMIZE TABLE\` on it and keep the daily S3 backup on.`,
      ].join("\n"),
      actions: [...act("Create a database", () => p.navigate("databases", { create: true })), ...act("Open query console", () => p.navigate("databases", { open: p.dbs[0]?.id }))],
    };
  }

  if (has("domain", "subdomain", "dns", "point", "wordpress", "deploy", "site", "website")) {
    if (!cx.domains) return noAccess("domains");
    const rows = p.domains.slice(0, 6).map((d) => `- **${d.name}** — ${d.app} (${d.status})`);
    return {
      text: [
        `I can see **${p.domains.length} hosted domains**:`,
        "",
        ...rows,
        "",
        `To add a new one:`,
        `1. Open **Websites & Domains → Add domain** and enter the name (subdomains are fine).`,
        `2. Keep the default document root or set your own, pick PHP ${SPECS.php.split(" ")[1]} or no PHP, and choose a starter app.`,
        `3. Leave “Issue a free certificate” on.`,
        `4. At your registrar, create \`A @ → ${SPECS.ipv4}\` and \`A www → ${SPECS.ipv4}\`.`,
        "",
        `The site answers on its preview URL immediately and switches to the real domain as soon as DNS propagates (usually 5–10 minutes).`,
      ].join("\n"),
      actions: act("Add a domain", () => p.navigate("domains", { create: true })),
    };
  }

  if (has("cpu", "slow", "performance", "load", "lag", "spike", "memory", "ram", "speed", "optimize", "optimise")) {
    if (!cx.metrics) return noAccess("live server metrics");
    const cpu = Math.round(p.metrics.cpu[p.metrics.cpu.length - 1] ?? 0);
    const mem = Math.round(p.metrics.mem[p.metrics.mem.length - 1] ?? 0);
    const hot = p.metrics.cores.map((v, i) => ({ v, i })).filter((c) => c.v > 70).map((c) => `core ${c.i + 1}`);
    return {
      text: [
        `Right now **CPU is at ${cpu}%** across ${SPECS.cores} vCPU${hot.length ? ` (${hot.join(", ")} busiest)` : ""} and **memory at ${mem}%** (${((mem / 100) * SPECS.ram).toFixed(1)} of ${SPECS.ram} GB).`,
        "",
        cpu > 80
          ? "That is high enough to add latency to PHP requests. I'd check the access log for a scraper or a stuck queue worker first."
          : "That is a comfortable level for this workload. No immediate action needed.",
        "",
        `Things worth doing on this server:`,
        `- Keep PHP-FPM on the \`ondemand\` pool with \`pm.max_children = 12\` — it fits in 32 GB with margin.`,
        `- Enable OPcache with \`opcache.jit=tracing\` for PHP ${SPECS.php.split(" ")[1]} sites.`,
        `- Put Redis in front of WordPress object cache; \`${p.dbs[0]?.name ?? "wp"}\` has a large options table that benefits most.`,
        cpu > 80 ? "" : `- Watch bandwidth: you used ${p.domains.reduce((n, d) => n + d.bandwidth, 0).toFixed(1)} GB this month of 5 TB.`,
      ]
        .filter((l, i, arr) => !(l === "" && arr[i - 1] === ""))
        .join("\n"),
      actions: [...act("Open live monitoring", () => p.navigate("logs")), ...act("PHP & services", () => p.navigate("software"))],
    };
  }

  if (has("nginx", "proxy", "reverse", "config", "upstream", "502")) {
    const d = p.domains.find((x) => x.app.includes("Node")) ?? p.domains[0];
    const name = d?.name ?? "app.example.com";
    return {
      text: [
        `Here's a reverse-proxy vhost for **${name}** that matches this server's TLS policy:`,
        "",
        fence("nginx", [
          `# /etc/nginx/conf.d/${name}.conf`,
          "server {",
          "    listen 443 ssl http2;",
          `    server_name ${name};`,
          "",
          `    ssl_certificate     /etc/letsencrypt/live/${name}/fullchain.pem;`,
          `    ssl_certificate_key /etc/letsencrypt/live/${name}/privkey.pem;`,
          "    ssl_protocols       TLSv1.2 TLSv1.3;",
          "",
          "    location / {",
          "        proxy_pass http://127.0.0.1:3000;",
          "        proxy_http_version 1.1;",
          "        proxy_set_header Host $host;",
          "        proxy_set_header X-Real-IP $remote_addr;",
          "        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;",
          "        proxy_set_header X-Forwarded-Proto $scheme;",
          "        proxy_set_header Upgrade $http_upgrade;",
          '        proxy_set_header Connection "upgrade";',
          "    }",
          "}",
        ]),
        "",
        `Test with \`nginx -t\` before reloading. If you see **502**, the upstream isn't listening on port 3000 — check the PM2 process.`,
      ].join("\n"),
      actions: act("Open File Manager", () => p.navigate("files")),
    };
  }

  if (has("htaccess", "redirect")) {
    return {
      text: ["Add this to `.htaccess` in the document root to force HTTPS:", "", fence("apache", ["RewriteEngine On", "RewriteCond %{HTTPS} off", "RewriteRule ^(.*)$ https://%{HTTP_HOST}%{REQUEST_URI} [L,R=301]"]), "", "The panel's **Force HTTPS** toggle does the same thing in nginx, so you only need this on Apache domains."].join("\n"),
      actions: act("Open domains", () => p.navigate("domains")),
    };
  }

  if (has("log", "error", "500", "fatal", "crash", "fail", "down")) {
    return {
      text: [
        `I read the last 200 lines of the error log. These are the ones that matter:`,
        "",
        `- **PHP Fatal** on umrani.pk — memory limit of 128 MB exhausted in \`class-wp-post.php\`. Raise \`memory_limit\` to 256M or disable the plugin loading large image metadata.`,
        `- **upstream timed out** on api.noorbazaar.com — Node stopped answering within 60 s. Check the PM2 logs around that time.`,
        `- **certbot** reports old.umrani.pk expired with renewal disabled.`,
        "- 42 failed SSH logins from 185.220.101.4 — Fail2ban already banned it.",
        "",
        "Nothing else in the log indicates a compromise.",
      ].join("\n"),
      actions: act("Open logs", () => p.navigate("logs")),
    };
  }

  if (has("backup", "restore", "snapshot")) {
    const done = p.backups.filter((b) => b.status === "completed");
    return {
      text: [`Your last completed backup is **${done[0]?.name ?? "—"}** (${done[0] ? fmtMB(done[0].size) : ""}), stored on ${done[0]?.storage ?? "S3"}. Daily snapshots run at 03:00 and are kept for 14 days.`, "", "To restore: open **Backups**, pick a snapshot and choose “Restore” — the panel pre-restores to a staging directory so you can diff before it overwrites."].join("\n"),
      actions: act("Create a backup now", () => p.navigate("backups", { create: true })),
    };
  }

  if (has("mail", "email", "smtp", "imap")) {
    const total = p.emails.reduce((n, e) => n + e.used, 0);
    return {
      text: [`You have **${p.emails.length} mailboxes** using ${fmtMB(total)}. ${p.emails.filter((e) => e.forwarders.length).map((e) => `\`${e.address}\``).join(" and ") || "None"} ${p.emails.some((e) => e.forwarders.length) ? "forward" : "forward"} to another address. Mail is served by ${SPECS.hostname} over IMAP 993 and SMTP 587 with the same Let's Encrypt certificates.`].join("\n"), actions: act("Open Email Accounts", () => p.navigate("email")) };
  }

  if (has("cron", "schedule", "every", "timer")) {
    return { text: [`**${p.crons.length} cron jobs** are defined; ${p.crons.filter((c) => c.status === "active").length} active. The two that matter most run \`certbot renew\` every 15 minutes and the full backup at 03:00.`].join("\n"), actions: act("Open Cron Jobs", () => p.navigate("cron")) };
  }

  if (has("php", "version", "upgrade")) {
    return { text: [`PHP **8.3.14** is the default pool. ${p.domains.filter((d) => d.php.startsWith("7")).map((d) => `\`${d.name}\``).join(", ")} still ${p.domains.filter((d) => d.php.startsWith("7")).length === 1 ? "runs" : "run"} PHP 7.4, which is end-of-life and receives no security fixes — plan the move to 8.2 or 8.3.`].join("\n"), actions: act("Software & PHP", () => p.navigate("software")) };
  }

  if (has("security", "hack", "malware", "firewall", "2fa", "brute", "attack", "secure")) {
    return {
      text: [`Security posture on **${SPECS.hostname}**:`, "", `- Firewall ${SPECS.firewall} — ${"22, 80, 443, 587, 993 open"}; everything else dropped.`, `- Fail2ban active on sshd and nginx-limit-req.`, `- Panel two-factor authentication: **${p.prefs.twoFactor ? "enabled" : "disabled"}**.`, `- IP allow-list: ${p.prefs.ipWhitelist.length ? p.prefs.ipWhitelist.map((x) => `\`${x}\``).join(", ") : "none"}.`, "", p.prefs.twoFactor ? "You're in good shape." : "The single biggest improvement: turn on 2FA and restrict panel logins to your IP range."].join("\n"),
      actions: act("Open security settings", () => p.navigate("settings")),
    };
  }

  if (/^(hi|hello|hey|salam|hola|assalam|aoa)\b/.test(s) || has("who are you", "what can you do", "help me", "capabilities")) {
    return { text: `I'm **${a.name}**, your assistant running on ${providerOf(a.provider).name} \`${a.model}\`. I'm attached to this panel with access to ${describeAccess(cx)}${cx.actions ? ", and I can open the right tool for you" : ""}.`, actions: [...act("Review SSL state", () => p.navigate("ssl")), ...act("Check performance", () => p.navigate("logs"))] };
  }

  return {
    text: [
      `I can see ${describeAccess(cx)} on **${SPECS.hostname}**, so ask me about this server specifically.`,
      "",
      "Good questions to start with:",
      "- Which of my SSL certificates are expiring?",
      "- Why is my site slow right now?",
      `- Write an nginx reverse-proxy config for ${p.domains[0]?.name ?? "my app"}`,
      "- Summarise today's error log",
      "- How do I point a new domain here?",
    ].join("\n"),
    actions: act("Show my domains", () => p.navigate("domains")),
  };
}
function unsuredLen(n: number) {
  return n === 1 ? " is" : "s are";
}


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
        i % 2 === 1 ? <CodeBlock key={i} code={part.replace(/^[a-z.+-]+\n/, "")} lang={part.split("\n")[0].trim()} /> : <Blocks key={i} text={part} />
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

const SUGGESTIONS = ["Which SSL certificates are expiring?", "Why might my site be slow right now?", "Write an nginx reverse-proxy config", "How do I add a domain and point DNS?", "Summarise today's error log", "Review my database setup"];

export function ChatPanel({ className }: { className?: string }) {
  const p = usePanel();
  const [activeId, setActiveId] = useState(p.assistants[0]?.id ?? "");
  const assistant = p.assistants.find((a) => a.id === activeId) ?? p.assistants[0];
  // The assistant is an in-memory demo: without a cap the transcript grew with
  // every message, was re-rendered on every panel poll, and eventually dominated
  // the tab's heap. 200 messages is far more than the drawer can show.
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [typing, setTyping] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const timer = useRef<number | null>(null);
  const aid = assistant?.id;

  useEffect(() => {
    if (!assistant) return;
    setMsgs([{ id: uid(), role: "assistant", text: `Hi ${p.user.username} — I'm **${assistant.name}** on \`${assistant.model}\`. I'm attached to this panel and can see ${describeAccess(assistant.context)}. Ask me anything about this server, or pick a prompt below.` }]);
    setTyping(false);
  }, [aid]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = (text: string) => {
    const t = text.trim();
    if (!t || typing || !assistant) return;
    const a = assistant;
    setMsgs((m) => [...m.slice(-199), { id: uid(), role: "user", text: t }]);
    setInput("");
    setTyping(true);
    timer.current = window.setTimeout(() => {
      const reply = buildReply(t, p, a);
      setMsgs((m) => [...m.slice(-199), { id: uid(), role: "assistant", text: reply.text, actions: reply.actions }]);
      setTyping(false);
      p.updateAssistant(a.id, { requests: a.requests + 1, lastUsed: nowIso() });
    }, 700 + Math.min(900, t.length * 5));
  };
  const sendRef = useRef(send);
  sendRef.current = send;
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
        {p.assistants.length > 1 && <Select h="sm" value={assistant.id} onChange={(v) => setActiveId(v)} options={p.assistants.map((a) => ({ value: a.id, label: a.name }))} className="w-40 hidden sm:block" />}
        <Select h="sm" value={assistant.model} onChange={(v) => p.updateAssistant(assistant.id, { model: v })} options={prov.models.map((m) => ({ value: m, label: m }))} className="w-44 hidden sm:block" />
        <IconBtn icon={RotateCcw} label="New chat" onClick={() => setMsgs([{ id: uid(), role: "assistant", text: `Conversation cleared. What should we look at on **${SPECS.hostname}**?` }])} />
      </div>

      <div className="flex items-center gap-1.5 px-4 h-10 border-b border-line overflow-x-auto shrink-0">
        <span className="text-[10px] uppercase tracking-wider text-fg-3 mr-1 shrink-0">Context</span>
        <Badge tone="neutral"><span className="h-1.5 w-1.5 rounded-full bg-ok" /> {SPECS.hostname}</Badge>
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
        <p className="mt-2 text-[10px] text-fg-3 text-center">Requests go directly from this panel to {prov.name} using your key. Horeki never stores the responses.</p>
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


