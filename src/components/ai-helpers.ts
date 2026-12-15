import type { Assistant } from "../types";
import { providerOf } from "./provider";
import { fmtMB } from "../data/mock";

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
  const parts = [
    c.metrics && "live server metrics",
    c.domains && "your domains and SSL state",
    c.databases && "database names and sizes",
  ].filter(Boolean) as string[];
  if (!parts.length) return "nothing yet — grant context in AI Assistants";
  return parts.length === 1 ? parts[0] : parts.slice(0, -1).join(", ") + " and " + parts[parts.length - 1];
}

export function buildReply(
  q: string,
  p: {
    liveStats: { hostname?: string; ips?: { publicIpv4?: string; localIpv4?: string }; cpu?: { cores?: number; perCore?: (number | null)[] }; memory?: { totalBytes?: number } };
    domains: { name: string; ssl: boolean; id: string; app: string; status: string }[];
    certs: { domainId: string; domain: string; validDays: number; issuedDaysAgo: number; autoRenew: boolean; status: string }[];
    dbs: { name: string; kind: string; size: number; tables: Record<string, any>[]; status: string; id: string }[];
    emails: Record<string, any>[];
    metrics: { cpu: number[]; mem: number[]; cores: (number | null)[] };
    navigate: (page: string, params?: Record<string, any>) => void;
  },
  a: Assistant
): Reply {
  const s = q.toLowerCase();
  const has = (...w: string[]) => w.some((x) => s.includes(x));
  const cx = a.context;
  const act = (label: string, run: () => void): ReplyAction[] => (cx.actions ? [{ label, run }] : []);
  const noAccess = (what: string): Reply => ({
    text: `You haven't granted me access to ${what}. Turn it on in **AI Assistants → Context permissions** and I'll take a look.`,
  });

  if (!cx.metrics && !cx.domains && !cx.databases) {
    return {
      text: `I'm connected as **${a.name}** (${a.model}), but I can't see any panel data yet. Grant context permissions on the AI Assistants page and I can answer questions about this specific server instead of giving generic advice.`,
    };
  }

  const liveIp = p.liveStats?.ips?.publicIpv4 || p.liveStats?.ips?.localIpv4 || "your server IP";
  const liveHost = p.liveStats?.hostname || "this server";
  const liveCores = p.liveStats?.cpu?.cores ?? "—";
  const liveRamGb = p.liveStats?.memory?.totalBytes ? (p.liveStats.memory.totalBytes / 1024 ** 3).toFixed(1) : "—";

  if (has("ssl", "https", "certificate", "tls", "padlock", "lets encrypt", "let's encrypt")) {
    if (!cx.domains) return noAccess("domains and certificates");
    const rows = p.domains.map((d) => {
      const c = p.certs.find((x) => x.domainId === d.id);
      const left = c ? c.validDays - c.issuedDaysAgo : null;
      const state = !c
        ? "no certificate"
        : c.status === "expired"
        ? "**expired**"
        : c.status === "issuing"
        ? "issuing now"
        : `${left} days left`;
      return `- **${d.name}** — ${state}${c && !c.autoRenew && c.status !== "expired" ? " · auto-renew is off" : ""}`;
    });
    const problems = p.certs.filter((c) => c.status === "expired" || (c.status === "active" && c.validDays - c.issuedDaysAgo <= 15));
    const unsecured = p.domains.filter((d) => !d.ssl && !p.certs.some((c) => c.domainId === d.id));
    const advice = problems.length
      ? `**${problems.length} certificate${problems.length > 1 ? "s need" : " needs"} attention:** ${problems.map((c) => c.domain).join(" and ")}.`
      : unsecured.length
      ? `**${unsecured.length} domain${unsuredLen(unsecured.length)} still on plain HTTP:** ${unsecured.map((d) => d.name).join(", ")}. Make sure the A record points to \`${liveIp}\`.`
      : `No SSL alerts in current panel state.`;
    return {
      text: ["Here's the TLS state of your " + p.domains.length + " domains (local preview):", "", ...rows, "", advice].join("\n"),
      actions: [...(problems[0] ? act(`Open SSL for ${problems[0].domain}`, () => p.navigate("ssl")) : []), ...act("Open SSL manager", () => p.navigate("ssl"))],
    };
  }

  if (has("database", "mysql", "postgres", "maria", "sql", "schema")) {
    if (!cx.databases) return noAccess("databases");
    const rows = p.dbs.map((d) => "- `" + d.name + "` — " + d.kind + ", " + fmtMB(d.size) + ", " + d.tables.length + " tables, " + d.status);
    const stopped = p.dbs.filter((d) => d.status === "stopped");
    const biggest = [...p.dbs].sort((x, y) => y.size - x.size)[0];
    return {
      text: [
        "You have **" + p.dbs.length + " databases** (" + fmtMB(p.dbs.reduce((n, d) => n + d.size, 0)) + " in total):",
        "",
        ...rows,
        "",
        stopped.length
          ? stopped.map((d) => "`" + d.name + "`").join(", ") + " " + (stopped.length > 1 ? "are" : "is") + " stopped — start " + (stopped.length > 1 ? "them" : "it") + " from the Databases page if an app still depends on " + (stopped.length > 1 ? "them" : "it") + "."
          : "All instances are running.",
        "Your largest database is `" + biggest?.name + "`; I'd schedule a weekly `OPTIMIZE TABLE` on it and keep the daily S3 backup on.",
      ].join("\n"),
      actions: [...act("Create a database", () => p.navigate("databases", { create: true })), ...act("Open query console", () => p.navigate("databases", { open: p.dbs[0]?.id }))],
    };
  }

  if (has("domain", "subdomain", "dns", "point", "wordpress", "deploy", "site", "website")) {
    if (!cx.domains) return noAccess("domains");
    const rows = p.domains.slice(0, 6).map((d) => "- **" + d.name + "** — " + d.app + " (" + d.status + ")");
    return {
      text: [
        "I can see **" + p.domains.length + " hosted domains**:",
        "",
        ...rows,
        "",
        "To add a new one:",
        "1. Open **Websites & Domains → Add domain** and enter the domain name.",
        "2. Keep the default document root under `/var/www` or set a custom path under `/var/www`, and pick PHP or static.",
        "3. At your registrar, create `A @ → " + liveIp + "` and `A www → " + liveIp + "`.",
        "",
        "The site answers on its preview URL immediately and switches to the real domain as soon as DNS propagates (usually 5–10 minutes).",
      ].join("\n"),
      actions: act("Add a domain", () => p.navigate("domains", { create: true })),
    };
  }

  if (has("cpu", "slow", "performance", "load", "lag", "spike", "memory", "ram", "speed", "optimize", "optimise")) {
    if (!cx.metrics) return noAccess("live server metrics");
    const cpu = Math.round(p.metrics.cpu[p.metrics.cpu.length - 1] ?? 0);
    const mem = Math.round(p.metrics.mem[p.metrics.mem.length - 1] ?? 0);
    const hot = p.metrics.cores
      .map((v, i) => ({ v, i }))
      .filter((c) => c.v !== null && c.v > 70)
      .map((c) => "core " + (c.i + 1));
    return {
      text: [
        "Live telemetry on **" + liveHost + "**: **CPU is at " + cpu + "%** across " + liveCores + " vCPU" + (hot.length ? " (" + hot.join(", ") + " busiest)" : "") + " and **memory at " + mem + "%** (of " + liveRamGb + " GB total).",
        "",
        cpu > 80 ? "CPU is elevated — inspect active processes and Nginx logs in **Logs & Monitoring**." : "CPU and memory load are within normal range.",
      ].join("\n"),
      actions: [...act("Open live monitoring", () => p.navigate("logs")), ...act("Software & PHP", () => p.navigate("software"))],
    };
  }

  if (has("nginx", "proxy", "reverse", "config", "upstream", "502")) {
    const d = p.domains.find((x) => x.app.includes("Node")) ?? p.domains[0];
    const name = d?.name ?? "app.example.com";
    return {
      text: [
        "Here's a reverse-proxy vhost for **" + name + "** that matches this server's TLS policy:",
        "",
        fence("nginx", [
          "# /etc/nginx/conf.d/" + name + ".conf",
          "server {",
          "    listen 443 ssl http2;",
          "    server_name " + name + ";",
          "",
          "    ssl_certificate     /etc/letsencrypt/live/" + name + "/fullchain.pem;",
          "    ssl_certificate_key /etc/letsencrypt/live/" + name + "/privkey.pem;",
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
        "Test with `nginx -t` before reloading. If you see **502**, the upstream isn't listening on port 3000 — check the PM2 process.",
      ].join("\n"),
      actions: act("Open File Manager", () => p.navigate("files")),
    };
  }

  if (has("htaccess", "redirect")) {
    return {
      text: [
        "Add this to `.htaccess` in the document root to force HTTPS:",
        "",
        fence("apache", ["RewriteEngine On", "RewriteCond %{HTTPS} off", "RewriteRule ^(.*)$ https://%{HTTP_HOST}%{REQUEST_URI} [L,R=301]"]),
        "",
        "The panel's **Force HTTPS** toggle does the same thing in nginx, so you only need this on Apache domains.",
      ].join("\n"),
      actions: act("Open domains", () => p.navigate("domains")),
    };
  }

  if (has("log", "error", "500", "fatal", "crash", "fail", "down")) {
    return {
      text: [
        "Local AI preview cannot read server log files directly on its own.",
        "",
        "Open **Logs & Monitoring** and click **Explain errors with AI** to inspect real live lines from Nginx, Panel API, or System logs.",
      ].join("\n"),
      actions: act("Open logs", () => p.navigate("logs")),
    };
  }

  if (has("backup", "restore", "snapshot")) {
    return {
      text: "Backup orchestration is live: **Backups** creates real compressed `.tar.gz` snapshots on disk (full / database / files), with download, one-click restore and a daily / weekly / monthly retention scheduler.",
      actions: act("Open Backups", () => p.navigate("backups")),
    };
  }

  if (has("mail", "email", "smtp", "imap")) {
    return {
      text: "You have **" + p.emails.length + " mailbox record(s)** in `/api/mail`. Each mailbox can be provisioned onto the host (Dovecot Maildir + passwd-file, Postfix virtual aliases) from the Email Accounts screen.",
      actions: act("Open Email Accounts", () => p.navigate("email")),
    };
  }

  if (has("cron", "schedule", "every", "timer")) {
    return {
      text: "Cron jobs are managed live: entries are synced to `/etc/cron.d/horeki-jobs`, can be paused, executed manually with captured output, and removed from the **Cron Jobs** screen.",
      actions: act("Open Cron Jobs", () => p.navigate("cron")),
    };
  }

  if (has("php", "version", "upgrade")) {
    return {
      text: "Check live detected PHP-FPM service status and version on **Software & PHP** or **App & Module Store**.",
      actions: act("Software & PHP", () => p.navigate("software")),
    };
  }

  if (has("security", "hack", "malware", "firewall", "2fa", "brute", "attack", "secure")) {
    return {
      text: [
        "Security status on **" + liveHost + "**:",
        "",
        "- Password hashing: salted `scrypt` with 24h session TTL and login rate limiting.",
        "- Change password & revoke active sessions in **Settings → Security**.",
        "- TOTP two-factor authentication and an IP allow-list are enforced server-side — configure both in **Settings → Security**.",
      ].join("\n"),
      actions: act("Open security settings", () => p.navigate("settings")),
    };
  }

  if (/^(hi|hello|hey|salam|hola|assalam|aoa)\b/.test(s) || has("who are you", "what can you do", "help me", "capabilities")) {
    return {
      text: "I'm **" + a.name + "** (" + providerOf(a.provider).name + " `" + a.model + "` · proxied via `/api/ai/chat`). I can summarize live panel state (" + describeAccess(cx) + ") and jump to tools.",
      actions: [...act("Review SSL state", () => p.navigate("ssl")), ...act("Check performance", () => p.navigate("logs"))],
    };
  }

  return {
    text: [
      "Local preview assistant on **" + liveHost + "** (access: " + describeAccess(cx) + ").",
      "",
      "Ask about:",
      "- Live CPU/RAM performance",
      "- Nginx reverse-proxy snippet for " + (p.domains[0]?.name ?? "my app"),
      "- How to point a new domain here",
      "- Current panel security controls",
    ].join("\n"),
    actions: act("Show my domains", () => p.navigate("domains")),
  };
}
function unsuredLen(n: number) {
  return n === 1 ? " is" : "s are";
}