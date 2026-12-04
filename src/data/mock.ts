import type {
  Activity,
  Backup,
  Cert,
  CronJob,
  Database,
  DnsRecord,
  Domain,
  EmailAccount,
  Metrics,
  Notification,
  Provider,
  User,
} from "../types";

/* ───────────── helpers ───────────── */
export const uid = () => Math.random().toString(36).slice(2, 10);
export const nowIso = () => new Date().toISOString();
export const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString();
export const hoursAgo = (n: number) => new Date(Date.now() - n * 3600000).toISOString();
export const minutesAgo = (n: number) => new Date(Date.now() - n * 60000).toISOString();
export const daysAhead = (n: number) => new Date(Date.now() + n * 86400000).toISOString();
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const r1 = (v: number) => Math.round(v * 10) / 10;

export const fmtDate = (iso: string | Date | number) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
export const fmtDateTime = (iso: string | Date | number) =>
  new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
export const fmtClock = (ms: number) =>
  new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
export const fmtShortClock = (ms: number) =>
  new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
export const relTime = (iso: string) => {
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
};
export const fmtMB = (mb: number) =>
  mb >= 1024 ? `${(mb / 1024).toFixed(mb >= 10240 ? 0 : 1)} GB` : mb >= 1 ? `${Math.round(mb)} MB` : `${Math.max(1, Math.round(mb * 1024))} KB`;

export function randomSerial() {
  return Array.from({ length: 8 }, () => Math.floor(Math.random() * 65536).toString(16).padStart(4, "0")).join(":");
}
export function randomToken(len = 32) {
  const c = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  return Array.from({ length: len }, () => c[Math.floor(Math.random() * c.length)]).join("");
}
export function randomPassword(len = 20) {
  const lower = "abcdefghijkmnpqrstuvwxyz";
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const digits = "23456789";
  const sym = "#%&*+-_";
  const all = lower + upper + digits + sym;
  const pick = (s: string) => s[Math.floor(Math.random() * s.length)];
  let pw = pick(lower) + pick(upper) + pick(digits) + pick(sym);
  for (let i = 4; i < len; i++) pw += pick(all);
  return pw.split("").sort(() => Math.random() - 0.5).join("");
}
export function passwordStrength(pw: string) {
  let s = 0;
  if (pw.length >= 8) s++;
  if (pw.length >= 14) s++;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) s++;
  if (/\d/.test(pw)) s++;
  if (/[^A-Za-z0-9]/.test(pw)) s++;
  return Math.min(4, s);
}

/* ───────────── server ───────────── */
export const SPECS = {
  hostname: "horeki-01",
  location: "Mumbai · IN-West-2",
  virtualization: "KVM",
  os: "Ubuntu 24.04.1 LTS",
  kernel: "6.8.0-45-generic",
  cpu: "AMD EPYC 7B13 · 3.5 GHz",
  cores: 8,
  threads: 16,
  ram: 32,
  ramType: "DDR4 ECC",
  swap: 4,
  disk: 1000,
  diskModel: "2 × 1 TB NVMe · RAID 1",
  uplink: "10 Gbps",
  ipv4: "203.0.113.10",
  ipv6: "2001:db8::10",
  nameservers: "ns1 / ns2.horeki.host",
  uptimeDays: 42,
  panel: "v3.2.0",
  web: "Nginx 1.26.2",
  php: "PHP-FPM 8.3.14",
  db: "MySQL 8.0.39",
  cache: "Redis 7.4.1",
  node: "Node 20.18 LTS",
  docker: "Docker 27.1.1",
  firewall: "ufw + Fail2ban",
  backup: "Daily · S3 off-site",
};

export const user: User = {
  username: "admin",
  name: "Administrator",
  role: "System Administrator",
  plan: "Pro Cloud",
  email: "admin@horeki.host",
};

export function defaultDns(domain: string): DnsRecord[] {
  return [
    { id: uid(), type: "A", host: "@", value: SPECS.ipv4, ttl: 3600 },
    { id: uid(), type: "A", host: "www", value: SPECS.ipv4, ttl: 3600 },
    { id: uid(), type: "AAAA", host: "@", value: SPECS.ipv6, ttl: 3600 },
    { id: uid(), type: "MX", host: "@", value: `mail.${domain}`, ttl: 3600, priority: 0 },
    { id: uid(), type: "TXT", host: "@", value: "v=spf1 include:_spf.horeki.host ~all", ttl: 3600 },
  ];
}

/* ───────────── domains & certs ───────────── */
export const initialDomains = (): Domain[] => [
  { id: "d1", name: "noorbazaar.com", root: "/home/admin/domains/noorbazaar.com/public_html", php: "8.2", server: "Nginx", app: "WordPress 6.7 · WooCommerce", status: "active", ssl: true, forceHttps: true, hsts: true, disk: 1240, bandwidth: 86.2, createdAt: daysAgo(150), backup: true, dns: defaultDns("noorbazaar.com") },
  { id: "d2", name: "api.noorbazaar.com", root: "/home/admin/domains/api.noorbazaar.com/app", php: "None", server: "Nginx", app: "Node.js 20 · PM2 · :3000", status: "active", ssl: true, forceHttps: true, hsts: false, disk: 96, bandwidth: 41.7, createdAt: daysAgo(120), backup: true, dns: defaultDns("api.noorbazaar.com") },
  { id: "d3", name: "horeki.dev", root: "/home/admin/domains/horeki.dev/public_html", php: "8.3", server: "Nginx", app: "Static site · Astro", status: "active", ssl: true, forceHttps: true, hsts: true, disk: 184, bandwidth: 12.4, createdAt: daysAgo(210), backup: true, dns: defaultDns("horeki.dev") },
  { id: "d4", name: "umrani.pk", root: "/home/admin/domains/umrani.pk/public_html", php: "8.1", server: "Apache", app: "WordPress 6.7", status: "active", ssl: true, forceHttps: true, hsts: false, disk: 640, bandwidth: 23.9, createdAt: daysAgo(400), backup: true, dns: defaultDns("umrani.pk") },
  { id: "d5", name: "staging.noorbazaar.com", root: "/home/admin/domains/staging.noorbazaar.com/public_html", php: "8.3", server: "Nginx", app: "Laravel 11", status: "suspended", ssl: false, forceHttps: false, hsts: false, disk: 310, bandwidth: 1.2, createdAt: daysAgo(30), backup: false, dns: defaultDns("staging.noorbazaar.com") },
  { id: "d6", name: "old.umrani.pk", root: "/home/admin/domains/old.umrani.pk/public_html", php: "7.4", server: "Apache", app: "Legacy PHP 7.4", status: "active", ssl: true, forceHttps: false, hsts: false, disk: 58, bandwidth: 0.3, createdAt: daysAgo(900), backup: false, dns: defaultDns("old.umrani.pk") },
];

export const initialCerts = (): Cert[] => [
  { id: "c1", domainId: "d1", domain: "noorbazaar.com", issuer: "Let's Encrypt R12", keyType: "ECDSA P-256", issuedDaysAgo: 20, validDays: 90, autoRenew: true, status: "active", serial: "04:a7:f1:9c:22:0e:b3:8d", sans: ["noorbazaar.com", "www.noorbazaar.com"], protocols: ["TLS 1.2", "TLS 1.3"], grade: "A+" },
  { id: "c2", domainId: "d2", domain: "api.noorbazaar.com", issuer: "Let's Encrypt E5", keyType: "ECDSA P-256", issuedDaysAgo: 44, validDays: 90, autoRenew: true, status: "active", serial: "08:1d:44:aa:02:cf:77:b1", sans: ["api.noorbazaar.com"], protocols: ["TLS 1.2", "TLS 1.3"], grade: "A+" },
  { id: "c3", domainId: "d3", domain: "horeki.dev", issuer: "Let's Encrypt R12", keyType: "RSA 2048", issuedDaysAgo: 71, validDays: 90, autoRenew: true, status: "active", serial: "0b:9e:3a:11:8f:05:d2:64", sans: ["horeki.dev", "www.horeki.dev"], protocols: ["TLS 1.2", "TLS 1.3"], grade: "A" },
  { id: "c4", domainId: "d4", domain: "umrani.pk", issuer: "Let's Encrypt R12", keyType: "ECDSA P-256", issuedDaysAgo: 81, validDays: 90, autoRenew: true, status: "active", serial: "0f:c2:78:19:bd:40:e6:aa", sans: ["umrani.pk", "www.umrani.pk"], protocols: ["TLS 1.2", "TLS 1.3"], grade: "A" },
  { id: "c5", domainId: "d6", domain: "old.umrani.pk", issuer: "Let's Encrypt R3", keyType: "RSA 2048", issuedDaysAgo: 92, validDays: 90, autoRenew: false, status: "expired", serial: "01:2b:5c:de:f0:91:3a:77", sans: ["old.umrani.pk"], protocols: ["TLS 1.2"], grade: "F" },
];

/* ───────────── databases ───────────── */
export const initialDbs = (): Database[] => [
  {
    id: "db1", name: "horeki_wp", kind: "MySQL 8.0", size: 1126, charset: "utf8mb4_unicode_ci", status: "running", hosts: ["localhost"], createdAt: daysAgo(150),
    users: [{ name: "horeki_wp", privileges: ["ALL PRIVILEGES"] }],
    tables: [
      { name: "wp_posts", rows: 2340, size: 184, collation: "utf8mb4_unicode_ci" },
      { name: "wp_postmeta", rows: 18400, size: 420, collation: "utf8mb4_unicode_ci" },
      { name: "wp_options", rows: 612, size: 24, collation: "utf8mb4_unicode_ci" },
      { name: "wp_users", rows: 48, size: 1, collation: "utf8mb4_unicode_ci" },
      { name: "wp_wc_orders", rows: 1320, size: 86, collation: "utf8mb4_unicode_ci" },
      { name: "wp_transients", rows: 88, size: 7, collation: "utf8mb4_unicode_ci" },
    ],
  },
  {
    id: "db2", name: "noorbazaar_api", kind: "PostgreSQL 16", size: 224, charset: "UTF8", status: "running", hosts: ["localhost", "127.0.0.1", "%"], createdAt: daysAgo(120),
    users: [{ name: "api_user", privileges: ["SELECT", "INSERT", "UPDATE", "DELETE"] }],
    tables: [
      { name: "products", rows: 842, size: 38, collation: "en_US.UTF-8" },
      { name: "orders", rows: 5120, size: 96, collation: "en_US.UTF-8" },
      { name: "customers", rows: 1890, size: 42, collation: "en_US.UTF-8" },
      { name: "sessions", rows: 310, size: 9, collation: "en_US.UTF-8" },
      { name: "schema_migrations", rows: 58, size: 1, collation: "en_US.UTF-8" },
    ],
  },
  {
    id: "db3", name: "umrani_blog", kind: "MariaDB 10.11", size: 312, charset: "utf8mb4_general_ci", status: "running", hosts: ["localhost"], createdAt: daysAgo(400),
    users: [{ name: "umrani_user", privileges: ["SELECT", "INSERT", "UPDATE", "DELETE", "CREATE", "ALTER", "INDEX", "DROP"] }],
    tables: [
      { name: "wp_posts", rows: 310, size: 42, collation: "utf8mb4_general_ci" },
      { name: "wp_postmeta", rows: 2200, size: 120, collation: "utf8mb4_general_ci" },
      { name: "wp_comments", rows: 1840, size: 38, collation: "utf8mb4_general_ci" },
      { name: "wp_options", rows: 290, size: 12, collation: "utf8mb4_general_ci" },
    ],
  },
  {
    id: "db4", name: "horeki_analytics", kind: "MySQL 8.0", size: 2480, charset: "utf8mb4_unicode_ci", status: "stopped", hosts: ["localhost"], createdAt: daysAgo(60),
    users: [{ name: "analytics_ro", privileges: ["SELECT"] }],
    tables: [
      { name: "events_daily", rows: 184000, size: 1240, collation: "utf8mb4_unicode_ci" },
      { name: "pageviews", rows: 92000, size: 680, collation: "utf8mb4_unicode_ci" },
      { name: "visitors", rows: 31000, size: 560, collation: "utf8mb4_unicode_ci" },
    ],
  },
];

/* ───────────── mail / cron / backups ───────────── */
export const initialEmails = (): EmailAccount[] => [
  { id: "e1", address: "hello@noorbazaar.com", domain: "noorbazaar.com", quota: 2048, used: 412, forwarders: ["admin@horeki.host"], status: "active" },
  { id: "e2", address: "support@noorbazaar.com", domain: "noorbazaar.com", quota: 4096, used: 1830, forwarders: [], status: "active" },
  { id: "e3", address: "admin@horeki.host", domain: "horeki.host", quota: 0, used: 236, forwarders: [], status: "active" },
  { id: "e4", address: "noreply@umrani.pk", domain: "umrani.pk", quota: 1024, used: 18, forwarders: [], status: "suspended" },
];

export const initialCrons = (): CronJob[] => [
  { id: "j1", expr: "*/5 * * * *", schedule: "Every 5 minutes", command: "/usr/bin/php /home/admin/domains/staging.noorbazaar.com/artisan schedule:run", lastRun: minutesAgo(3), nextRun: minutesAgo(-2), status: "active", notify: false },
  { id: "j2", expr: "0 3 * * *", schedule: "Daily at 03:00", command: "/usr/local/bin/horeki backup --all --push s3://horeki-backups", lastRun: hoursAgo(9), nextRun: daysAhead(1), status: "active", notify: true },
  { id: "j3", expr: "*/15 * * * *", schedule: "Every 15 minutes", command: "certbot renew --quiet --deploy-hook \"systemctl reload nginx\"", lastRun: minutesAgo(11), nextRun: minutesAgo(-4), status: "active", notify: false },
  { id: "j4", expr: "0 0 * * 0", schedule: "Weekly (Sunday 00:00)", command: "mysqlcheck -u root --optimize --all-databases", lastRun: daysAgo(3), nextRun: daysAhead(4), status: "active", notify: true },
  { id: "j5", expr: "30 2 1 * *", schedule: "1st of month 02:30", command: "/home/admin/scripts/cleanup-logs.sh", lastRun: daysAgo(31), nextRun: daysAhead(30), status: "paused", notify: false },
];

export const initialBackups = (): Backup[] => [
  { id: "b1", name: "full-2026-03-01-0300", type: "full", size: 4300, createdAt: hoursAgo(9), status: "completed", storage: "S3 · ap-south-1" },
  { id: "b2", name: "db-horeki_wp-2026-03-01", type: "database", size: 1126, createdAt: hoursAgo(9), status: "completed", storage: "S3 · ap-south-1" },
  { id: "b3", name: "files-noorbazaar.com-2026-02-28", type: "files", size: 1240, createdAt: daysAgo(1), status: "completed", storage: "Local NVMe" },
  { id: "b4", name: "full-2026-02-28-0300", type: "full", size: 4180, createdAt: daysAgo(2), status: "completed", storage: "S3 · ap-south-1" },
  { id: "b5", name: "db-noorbazaar_api-2026-02-26", type: "database", size: 224, createdAt: daysAgo(4), status: "failed", storage: "S3 · ap-south-1" },
];

export const initialActivity = (): Activity[] => [
  { id: uid(), time: minutesAgo(4), text: "SSL certificate for api.noorbazaar.com renewed automatically", tone: "ok" },
  { id: uid(), time: minutesAgo(38), text: "Backup full-2026-03-01-0300 completed (4.2 GB → S3)", tone: "info" },
  { id: uid(), time: hoursAgo(2), text: "Certificate for umrani.pk expires in 9 days", tone: "warn" },
  { id: uid(), time: hoursAgo(5), text: "Failed login attempt for user 'root' from 185.220.101.4", tone: "bad" },
  { id: uid(), time: hoursAgo(9), text: "staging.noorbazaar.com suspended by admin", tone: "warn" },
  { id: uid(), time: hoursAgo(20), text: "Database horeki_analytics stopped by admin", tone: "info" },
  { id: uid(), time: daysAgo(1), text: "PHP 8.3.14 installed and set as default", tone: "ok" },
  { id: uid(), time: daysAgo(2), text: "New mailbox support@noorbazaar.com created", tone: "ok" },
];

export const initialNotifications = (): Notification[] => [
  { id: "n1", title: "Certificate expiring soon", desc: "umrani.pk · 9 days left · auto-renew is on", time: hoursAgo(2), tone: "warn", read: false },
  { id: "n2", title: "Certificate expired", desc: "old.umrani.pk · visitors see a security warning", time: hoursAgo(6), tone: "bad", read: false },
  { id: "n3", title: "Backup completed", desc: "full-2026-03-01-0300 · 4.2 GB pushed to S3", time: hoursAgo(9), tone: "ok", read: true },
  { id: "n4", title: "Blocked 42 login attempts", desc: "Fail2ban banned 185.220.101.4 for 24h", time: hoursAgo(5), tone: "info", read: true },
];

/* ───────────── AI providers ───────────── */
export const PROVIDERS: Provider[] = [
  { id: "openai", name: "OpenAI", short: "OA", models: ["gpt-4o", "gpt-4o-mini", "gpt-4.1", "o3-mini"], baseUrl: "https://api.openai.com/v1", keyPlaceholder: "sk-proj-…", needsKey: true, color: "#10a37f", blurb: "GPT-4o, o-series and embeddings." },
  { id: "anthropic", name: "Anthropic", short: "AN", models: ["claude-sonnet-4-5", "claude-opus-4-1", "claude-haiku-3-5"], baseUrl: "https://api.anthropic.com/v1", keyPlaceholder: "sk-ant-…", needsKey: true, color: "#d97757", blurb: "Claude models, strong at infra reasoning." },
  { id: "gemini", name: "Google Gemini", short: "GG", models: ["gemini-2.5-pro", "gemini-2.0-flash"], baseUrl: "https://generativelanguage.googleapis.com/v1beta", keyPlaceholder: "AIza…", needsKey: true, color: "#4285f4", blurb: "Gemini Pro and Flash with long context." },
  { id: "openrouter", name: "OpenRouter", short: "OR", models: ["openai/gpt-4o", "anthropic/claude-3.5-sonnet", "meta-llama/llama-3.1-70b"], baseUrl: "https://openrouter.ai/api/v1", keyPlaceholder: "sk-or-…", needsKey: true, color: "#9ca3af", blurb: "One key for 300+ models." },
  { id: "groq", name: "Groq", short: "GQ", models: ["llama-3.3-70b-versatile", "llama-3.1-8b-instant", "mixtral-8x7b-32768"], baseUrl: "https://api.groq.com/openai/v1", keyPlaceholder: "gsk_…", needsKey: true, color: "#f55036", blurb: "Ultra-fast LPU inference." },
  { id: "ollama", name: "Ollama · local", short: "OL", models: ["llama3.1:8b", "qwen2.5-coder:7b", "mistral:7b"], baseUrl: "http://127.0.0.1:11434/v1", keyPlaceholder: "not required", needsKey: false, color: "#6b7280", blurb: "Run models on this server. Nothing leaves the machine." },
  { id: "custom", name: "Custom endpoint", short: "CU", models: ["custom-model"], baseUrl: "https://your-endpoint/v1", keyPlaceholder: "optional", needsKey: false, color: "#8b5cf6", blurb: "Any OpenAI-compatible API (vLLM, LM Studio, Azure…)." },
];

/* ───────────── software ───────────── */
export const SERVICES = [
  { name: "Nginx", role: "Web server", version: "1.26.2", port: "80 / 443", status: "running" },
  { name: "PHP-FPM 8.3", role: "PHP runtime", version: "8.3.14", port: "9000", status: "running" },
  { name: "MySQL", role: "Database", version: "8.0.39", port: "3306", status: "running" },
  { name: "PostgreSQL", role: "Database", version: "16.4", port: "5432", status: "running" },
  { name: "Redis", role: "Cache / sessions", version: "7.4.1", port: "6379", status: "running" },
  { name: "Docker", role: "Containers", version: "27.1.1", port: "—", status: "running" },
  { name: "Postfix", role: "Mail · SMTP", version: "3.8.6", port: "25 / 587", status: "running" },
  { name: "Dovecot", role: "Mail · IMAP", version: "2.3.21", port: "993", status: "running" },
  { name: "Fail2ban", role: "Intrusion prevention", version: "1.1.0", port: "—", status: "running" },
  { name: "Node.js", role: "Runtime", version: "20.18.0", port: "—", status: "running" },
  { name: "Supervisor", role: "Process manager", version: "4.2.5", port: "—", status: "stopped" },
  { name: "Memcached", role: "Object cache", version: "—", port: "11211", status: "stopped" },
];

export const PHP_VERSIONS = [
  { version: "8.3", default: true, sites: 3, eol: "Dec 2027", modules: ["opcache", "imagick", "redis", "intl", "mbstring", "curl", "gd", "zip", "bcmath", "soap", "xml", "mysqlnd", "apcu"] },
  { version: "8.2", default: false, sites: 1, eol: "Dec 2026", modules: ["opcache", "imagick", "redis", "intl", "mbstring", "curl", "gd", "zip", "mysqlnd"] },
  { version: "8.1", default: false, sites: 1, eol: "Dec 2025", modules: ["opcache", "intl", "mbstring", "curl", "gd", "zip", "mysqlnd"] },
  { version: "7.4", default: false, sites: 1, eol: "EOL · Nov 2022", modules: ["opcache", "mbstring", "curl", "gd", "mysqlnd"] },
];

export const INSTALLABLE = [
  { name: "Memcached", desc: "Object caching daemon", version: "distro package", command: "sudo apt-get install -y memcached" },
  { name: "Redis", desc: "In-memory cache & queue", version: "distro package", command: "sudo apt-get install -y redis-server" },
  { name: "PostgreSQL", desc: "Relational database", version: "distro package", command: "sudo apt-get install -y postgresql" },
  { name: "Certbot", desc: "Let's Encrypt client (SSL page already uses it)", version: "distro package", command: "sudo apt-get install -y certbot" },
];

/* ───────────── live metrics engine ───────────── */
export const METRIC_LEN = 40;

export function seedMetrics(): Metrics {
  const cpu: number[] = [], mem: number[] = [], rx: number[] = [], tx: number[] = [];
  let c = 34, m = 52, r = 60, t = 22;
  for (let i = 0; i < METRIC_LEN; i++) {
    c = clamp(c + (Math.random() - 0.5) * 9, 12, 86);
    m = clamp(m + (Math.random() - 0.5) * 2, 44, 70);
    r = clamp(r + (Math.random() - 0.5) * 24, 18, 130);
    t = clamp(t + (Math.random() - 0.5) * 9, 8, 52);
    cpu.push(r1(c)); mem.push(r1(m)); rx.push(r1(r)); tx.push(r1(t));
  }
  return { cpu, mem, rx, tx, cores: Array.from({ length: 8 }, () => Math.round(18 + Math.random() * 55)) };
}

export function tickMetrics(m: Metrics): Metrics {
  const last = (a: number[]) => a[a.length - 1] ?? 0;
  const push = (a: number[], v: number) => [...a.slice(1), r1(v)];
  return {
    cpu: push(m.cpu, clamp(last(m.cpu) + (Math.random() - 0.5) * 9, 8, 92)),
    mem: push(m.mem, clamp(last(m.mem) + (Math.random() - 0.5) * 1.6, 40, 78)),
    rx: push(m.rx, clamp(last(m.rx) + (Math.random() - 0.5) * 24, 12, 140)),
    tx: push(m.tx, clamp(last(m.tx) + (Math.random() - 0.5) * 9, 6, 60)),
    cores: m.cores.map((v) => Math.round(clamp(v + (Math.random() - 0.5) * 22, 6, 98))),
  };
}

/* ───────────── log generator ───────────── */
const LOG_PATHS = ["/", "/wp-json/wp/v2/posts", "/api/v2/products", "/assets/app.css", "/login", "/cart", "/api/v2/orders", "/robots.txt", "/.well-known/acme-challenge/x7Kd9", "/admin", "/blog/how-to-enable-ssl", "/api/v2/customers/1842"];
const LOG_DOMAINS = ["noorbazaar.com", "api.noorbazaar.com", "horeki.dev", "umrani.pk"];
const LOG_STATUS = [200, 200, 200, 301, 304, 200, 404, 200, 500, 200, 302];
const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];
const rnd = (a: number, b: number) => a + Math.floor(Math.random() * (b - a));

export function randomLogLine() {
  const ip = `${pick(["45", "103", "157", "66", "142", "185"])}.${rnd(10, 250)}.${rnd(1, 250)}.${rnd(1, 250)}`;
  const method = pick(["GET", "GET", "GET", "POST", "GET", "PUT", "DELETE", "HEAD"]);
  const status = pick(LOG_STATUS);
  const d = new Date();
  const ts = `${d.getDate()}/${d.toLocaleString("en-GB", { month: "short" })}/${d.getFullYear()}:${d
    .toTimeString()
    .slice(0, 8)} +0000`;
  return `${pick(LOG_DOMAINS)} ${ip} - - [${ts}] "${method} ${pick(LOG_PATHS)} HTTP/2.0" ${status} ${rnd(180, 24000)} "-" "${pick(
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124", "Mozilla/5.0 (Macintosh) Safari/605", "Mozilla/5.0 (iPhone) Mobile Safari", "HorekiBot/1.0 (+https://horeki.host/bot)"]
  )}"`;
}

export const ERROR_LOG_SEED = [
  { level: "error", time: minutesAgo(2), text: "PHP Fatal error:  Allowed memory size of 134217728 bytes exhausted (tried to allocate 20480 bytes) in /home/admin/domains/umrani.pk/public_html/wp-includes/class-wp-post.php:248" },
  { level: "warn", time: minutesAgo(14), text: "nginx: an upstream response is buffered to a temporary file /var/cache/nginx/fastcgi_temp/9 while reading response header from upstream, client: 203.0.113.10" },
  { level: "error", time: minutesAgo(31), text: "upstream timed out (110: Connection timed out) while reading response header from upstream · api.noorbazaar.com:3000" },
  { level: "warn", time: minutesAgo(52), text: "certbot[8812]: Certificate for old.umrani.pk has expired · renewal disabled" },
  { level: "info", time: hoursAgo(1), text: "Fail2ban: banned 185.220.101.4 after 42 failed SSH logins (jail sshd)" },
  { level: "error", time: hoursAgo(3), text: "WordPress database error Table 'umrani_blog.wp_wflivetraffic' doesn't exist for query SELECT * FROM wp_wflivetraffic" },
  { level: "warn", time: hoursAgo(5), text: "systemd: nginx.service: SIGCHLD received but no child exited · reload requested by certbot deploy-hook" },
  { level: "info", time: hoursAgo(9), text: "horeki-backup: full-2026-03-01-0300 completed · 4.2 GB · 1,284 files · S3 checksum OK" },
];
