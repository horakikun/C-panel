export type Page =
  | "overview"
  | "domains"
  | "databases"
  | "files"
  | "ai"
  | "email"
  | "ssl"
  | "backups"
  | "software"
  | "cron"
  | "logs"
  | "deploy"
  | "cloudflare"
  | "community"
  | "settings";

export type DomainStatus = "active" | "provisioning" | "suspended";

export interface DnsRecord {
  id: string;
  type: "A" | "AAAA" | "CNAME" | "MX" | "TXT";
  host: string;
  value: string;
  ttl: number;
  priority?: number;
}

export interface Domain {
  id: string;
  name: string;
  root: string;
  php: string;
  server: "Nginx" | "Apache";
  app: string;
  status: DomainStatus;
  ssl: boolean;
  forceHttps: boolean;
  hsts: boolean;
  disk: number; // MB
  bandwidth: number; // GB this month
  createdAt: string;
  backup: boolean;
  dns: DnsRecord[];
}

export type CertStatus = "active" | "issuing" | "expired" | "error";

/* ── live SSL module (GET /api/ssl) ── */
export type SslStatus = "active" | "expiring" | "expired" | "missing";
export type SslSource = "letsencrypt" | "self-signed" | "missing";
export type SslMode = "production" | "staging" | "self-signed";

export interface SslCertificate {
  domain: string;
  source: SslSource;
  issuer: string | null;
  notBefore: string | null;
  notAfter: string | null;
  serial: string | null;
  sans: string[];
  keyType: string | null;
  daysRemaining: number | null;
  percentRemaining: number | null;
  autoRenew: boolean;
  mode: SslMode;
  status: SslStatus;
  trusted: boolean;
  renewal: { path: string; authenticator: string | null; server: string | null } | null;
  paths: { dir: string; fullchain: string; privkey: string } | null;
  lastRenewalLog: string | null;
}

export interface SslSummary {
  total: number;
  active: number;
  expiring: number;
  expired: number;
  missing: number;
  letsencrypt: number;
  selfSigned: number;
  trusted: number;
  expiringThresholdDays: number;
  coverage: number;
}

export interface SslEnvironment {
  certificates: SslCertificate[];
  summary: SslSummary;
  domains: string[];
  tools: { certbot: boolean; openssl: boolean; nginx: boolean; nginxActive: boolean; certbotVersion: string | null };
  nat: { ip: string; private: boolean; publicOk: boolean; notes: string[] };
  ips: { publicIpv4: string; localIpv4: string };
  scheduled: { timer: string | null; cron: boolean; renewalHook: boolean };
  lastRenewAt: string | null;
  lastIssueAt: string | null;
}

/** Result of an issue/renew/delete call — the panel renders `log` verbatim. */
export interface SslRunResult {
  ok?: boolean;
  error?: string;
  domain?: string;
  mode?: SslMode;
  command?: string;
  steps?: string[];
  log?: string[];
  hints?: string[];
  warning?: string;
  stagingNote?: string;
  note?: string;
  certificate?: SslCertificate | null;
  certificates?: SslCertificate[];
  notDue?: boolean;
  nginxReloaded?: boolean;
  certbotExit?: number;
  lastRenewAt?: string | null;
  lastIssueAt?: string | null;
}

export interface Cert {
  id: string;
  domainId: string;
  domain: string;
  issuer: string;
  keyType: string;
  issuedDaysAgo: number;
  validDays: number;
  autoRenew: boolean;
  status: CertStatus;
  serial: string;
  sans: string[];
  protocols: string[];
  grade: string;
}

export type DbKind = "MySQL 8.0" | "MariaDB 10.11" | "PostgreSQL 16";

export interface DbUser {
  name: string;
  privileges: string[];
}

export interface DbTable {
  name: string;
  rows: number;
  size: number; // MB
  collation: string;
}

export interface Database {
  id: string;
  name: string;
  kind: DbKind;
  size: number; // MB
  charset: string;
  status: "running" | "stopped";
  users: DbUser[];
  tables: DbTable[];
  hosts: string[];
  createdAt: string;
}

export type ProviderId =
  | "openai"
  | "anthropic"
  | "gemini"
  | "openrouter"
  | "groq"
  | "ollama"
  | "custom";

export interface Provider {
  id: ProviderId;
  name: string;
  short: string;
  models: string[];
  baseUrl: string;
  keyPlaceholder: string;
  needsKey: boolean;
  color: string;
  blurb: string;
}

export interface AssistantContext {
  metrics: boolean;
  domains: boolean;
  databases: boolean;
  actions: boolean;
}

export interface Assistant {
  id: string;
  name: string;
  provider: ProviderId;
  model: string;
  apiKey: string;
  baseUrl: string;
  context: AssistantContext;
  status: "connected" | "error";
  requests: number;
  lastUsed: string;
  latency: number;
}

export interface User {
  username: string;
  name: string;
  role: string;
  plan: string;
  email: string;
}

export interface Toast {
  id: string;
  title: string;
  desc?: string;
  tone: "ok" | "info" | "warn" | "bad";
}

export interface Metrics {
  cpu: number[];
  mem: number[];
  rx: number[];
  tx: number[];
  cores: number[];
}

export interface Activity {
  id: string;
  time: string;
  text: string;
  tone: "ok" | "info" | "warn" | "bad";
}

export interface Notification {
  id: string;
  title: string;
  desc: string;
  time: string;
  tone: "ok" | "info" | "warn" | "bad";
  read: boolean;
}

export interface EmailAccount {
  id: string;
  address: string;
  domain: string;
  quota: number; // MB, 0 = unlimited
  used: number;
  forwarders: string[];
  status: "active" | "suspended";
}

export interface CronJob {
  id: string;
  expr: string;
  schedule: string;
  command: string;
  lastRun: string;
  nextRun: string;
  status: "active" | "paused";
  notify: boolean;
}

export interface Backup {
  id: string;
  name: string;
  type: "full" | "database" | "files";
  size: number; // MB
  createdAt: string;
  status: "completed" | "running" | "failed";
  storage: string;
}

export interface Prefs {
  refresh: boolean;
  interval: number;
  sslAlerts: boolean;
  loginAlerts: boolean;
  backupAlerts: boolean;
  billingAlerts: boolean;
  twoFactor: boolean;
  ipWhitelist: string[];
}

/* ── Cloudflare (CDN proxy + Tunnel) ── */

export interface CloudflareScope {
  scope: string;
  permission: string;
  why: string;
}

export interface CloudflareZone {
  id: string;
  name: string;
  status: string;
  paused: boolean;
  type: string | null;
  plan: string | null;
  developmentMode: boolean;
  nameServers: string[];
  createdOn: string | null;
  modifiedOn: string | null;
}

export interface CloudflareDnsRecord {
  id: string;
  zoneId: string | null;
  zoneName: string | null;
  name: string;
  type: string;
  content: string;
  proxied: boolean;
  proxiable: boolean;
  ttl: number;
  priority: number | null;
  locked: boolean;
  comments: string | null;
  createdOn: string | null;
  modifiedOn: string | null;
}

export interface ProxyState {
  label: string;
  tone: "accent" | "neutral";
  detail: string;
}

export interface CloudflareTunnelConnection {
  id: string | null;
  coloName: string | null;
  clientVersion: string | null;
  openedAt: string | null;
  originIp: string | null;
}

export interface CloudflareTunnel {
  id: string;
  name: string;
  status: string;
  createdAt: string | null;
  connections: CloudflareTunnelConnection[];
  health?: { healthy: boolean; tone: "ok" | "warn" | "bad" | "neutral"; label: string };
  local?: { serviceActive: boolean; binary: boolean };
  hostname?: string;
  service?: string;
}

export interface CloudflaredInstallHint {
  url: string;
  commands: string[];
  alt: string;
}

export interface CloudflareTools {
  cloudflared: boolean;
  version: string | null;
  serviceActive: boolean;
  serviceUnit: string | null;
  install: CloudflaredInstallHint | null;
  canWrite: boolean;
}

export interface LocalTunnelState {
  binary: boolean;
  binaryVersion: string | null;
  serviceActive: boolean;
  serviceUnit: string | null;
  hint: string | null;
  tunnels: CloudflareTunnel[];
}

export interface CloudflareConfiguredTunnel {
  id: string;
  name: string;
  hostname: string;
  service: string;
  zoneName?: string;
  configPath?: string;
  unitName?: string;
  createdAt?: string;
}

export interface CloudflareStatus {
  connected: boolean;
  tokenMask: string | null;
  tokenPath: string | null;
  scopes: CloudflareScope[];
  tools: CloudflareTools;
  verified?: boolean;
  verifyError?: string | null;
  account: { id: string; name: string; type: string | null } | null;
  accounts?: { id: string; name: string; type: string | null }[];
  zones: CloudflareZone[];
  tunnels: CloudflareConfiguredTunnel[];
  local: LocalTunnelState;
  tunnelsConfigured: CloudflareConfiguredTunnel[];
}

export interface CloudflareDnsResponse {
  zoneId: string;
  records: CloudflareDnsRecord[];
  total: number;
  proxied: number;
  proxiable: number;
}

export interface CloudflareTunnelRunResult {
  ok: boolean;
  error?: string;
  steps?: string[];
  hints?: string[];
  local?: { written: boolean; reason: string | null; files: string[] };
  tunnel?: CloudflareTunnel;
  dns?: { hostname: string; recordId: string | null; target: string };
  config?: string;
  commands?: string[];
  note?: string;
}

/* ── Community Installer ── */

export interface CommunityStep {
  label: string;
  command: string;
}

export type CommunityStatus = "not-installed" | "running" | "installed" | "failed";

export interface CommunityApp {
  id: string;
  name: string;
  category: string;
  description: string;
  details: string;
  requiresRoot: boolean;
  packages: string[];
  dependsOn: string[];
  steps: CommunityStep[];
  files: { path: string; mode: string }[];
  verify: string | null;
  followUp: string | null;
  docs: string | null;
  status: CommunityStatus;
  installed?: boolean;
  present?: boolean;
  detectOutput?: string;
  installedAt: string | null;
  finishedAt: string | null;
  lastError: string | null;
  exitCode: number | null;
}

export interface CommunityLogLine {
  time: string;
  tone: string;
  line: string;
}

export interface CommunityCatalogResponse {
  catalog: CommunityApp[];
  groups: { category: string; apps: CommunityApp[] }[];
  summary: { total: number; installed: number; running: number; failed: number; available: number };
  environment: { root: boolean; apt: boolean; dpkg: boolean; supported: boolean };
}

export interface CommunityInstallResult {
  ok: boolean;
  status: CommunityStatus;
  exitCode?: number | null;
  error?: string;
  hints?: string[];
  steps?: CommunityLogLine[];
  failedStep?: string;
  output?: string;
  followUp?: string | null;
  note?: string;
  detected?: { binary: string; present: boolean; verified: boolean; output: string };
}

/** GET /api/dns/hostname — a real resolver lookup, not a simulated check. */
export interface DnsCheckResult {
  hostname: string;
  status: "points-here" | "cloudflare" | "elsewhere" | "not-found" | "unknown";
  message: string;
  addresses: string[];
  expected: string[];
  lookupOk: boolean;
  checkedAt: string;
}

/** GET /api/services — real systemd state for the Software page. */
export type ServiceAction = "start" | "stop" | "restart";

export interface ServiceState {
  key: string;
  unit: string | null;
  candidates: string[];
  status: "running" | "stopped" | "failed" | "masked" | "unknown" | "not-installed";
  label: string;
  tone: string;
  subState: string | null;
  description: string | null;
  controllable: boolean;
}

export interface ServiceListResponse {
  services: ServiceState[];
  systemd: boolean;
  managed: number;
  running: number;
  canControl: boolean;
  note: string | null;
}

export interface ServiceActionResult {
  ok: boolean;
  action: ServiceAction;
  command: string;
  output: string[];
  service?: ServiceState;
  note: string;
}
