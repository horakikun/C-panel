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
  | "terminal"
  | "cloudflare"
  | "projects"
  | "analytics"
  | "security"
  | "customize"
  | "settings"
  | "apps"
  | "docker";

export type DomainStatus = "active" | "provisioning" | "suspended";

export interface DnsRecord {
  id: string;
  type: "A" | "AAAA" | "CNAME" | "MX" | "TXT" | "NS";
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
  | "nvidia"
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
  allowedModules?: Page[];
  scopedDomains?: string[];
  scopedDatabases?: string[];
  workspaceDir?: string;
  quotas?: SubUserQuotas;
  panelTitle?: string;
  accentColor?: string;
  terminalPolicy?: "disabled" | "jailed";
}

export interface Toast {
  id: string;
  title: string;
  desc?: string;
  tone: "ok" | "info" | "warn" | "bad";
}

export interface Metrics {
  cpu: (number | null)[];
  mem: (number | null)[];
  rx: (number | null)[];
  tx: (number | null)[];
  cores: (number | null)[];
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

export interface CustomMenuLink {
  id: string;
  label: string;
  url: string;
  newTab: boolean;
}

export interface WebhookChannel {
  id: string;
  name: string;
  type: "discord" | "slack" | "telegram" | "custom";
  url: string;
  enabled: boolean;
  events: string[];
}

export interface ThemeSnapshot {
  id: string;
  name: string;
  createdAt: string;
  config: PanelCustomization;
}

export interface PanelCustomization {
  panelName: string;
  tagline: string;
  planName: string;
  storageLabel: string;
  accentColor: string;
  secondaryColor?: string;
  okColor?: string;
  warnColor?: string;
  badColor?: string;
  infoColor?: string;
  bgOverride?: string;
  bg2Override?: string;
  skinId?: string;
  logoText: string;
  logoUrl?: string;
  faviconUrl?: string;
  footerText: string;
  showFooter?: boolean;
  fontFamily?: string;
  monoFont?: string;
  fontScale?: number;
  borderRadius?: number;
  cardStyle?: "glass" | "solid" | "bordered" | "flat";
  bgPattern?: "grid" | "dots" | "mesh" | "none";
  noiseOpacity?: number;
  animSpeed?: number;
  sidebarPosition?: "left" | "right";
  sidebarWidth?: number;
  headerSticky?: boolean;
  headerCompact?: boolean;
  showHeaderSearch?: boolean;
  showHeaderAi?: boolean;
  showHeaderAddDomain?: boolean;
  contentDensity?: "comfortable" | "compact" | "dense";
  contentMaxWidth?: "1280px" | "1600px" | "100%";
  disabledModules?: Page[];
  customMenuLinks?: CustomMenuLink[];
  webhooks?: WebhookChannel[];
  highContrast?: boolean;
  colorBlindMode?: "none" | "deuteranopia" | "protanopia" | "tritanopia";
  rtl?: boolean;
  customCss?: string;
}

export interface SubUserQuotas {
  cpuPct: number;
  ramMB: number;
  diskMB: number;
  inodeLimit?: number;
  tasksMax?: number;
  maxSites: number;
  maxDbs: number;
}

export interface SubUserAccount {
  id: string;
  username: string;
  displayName: string;
  email: string;
  status: "active" | "suspended";
  workspaceDir: string;
  scopedDomains: string[];
  scopedDatabases: string[];
  allowedModules: Page[];
  terminalPolicy: "disabled" | "jailed";
  quotas: SubUserQuotas;
  panelTitle?: string;
  accentColor?: string;
  linuxProvisioned?: boolean;
  createdAt: string;
}
