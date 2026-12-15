/* Real telemetry types + formatters for /api/monitoring/* (horeki-api).
   Every value here comes from the Ubuntu host's /proc + /sys — this module
   only formats numbers, it never generates them. */

export interface CpuData {
  usagePercent: number | null;
  user: number | null; system: number | null; iowait: number | null; idle: number | null;
  nice: number | null; irq: number | null; softirq: number | null; steal: number | null;
  perCore: (number | null)[];
  model: string | null;
  physicalCores: number | null; logicalCores: number;
  freqGHz: number | null;
  loadAvg: [number, number, number];
  runningProcesses: number; totalProcesses: number;
  contextSwitchesPerSec: number | null;
  cgroupCpuQuotaCores: number | null;
}

export interface MemoryData {
  totalBytes: number; hostTotalBytes: number;
  usedBytes: number; availableBytes: number; freeBytes: number;
  buffersBytes: number; cacheBytes: number; slabBytes: number;
  usedPercent: number;
  cgroupLimited: boolean; cgroupLimitBytes: number | null; cgroupCurrentBytes: number | null;
  swap: { totalBytes: number; usedBytes: number; freeBytes: number };
}

export interface DiskData {
  device: string | null; source: string; mount: string; fstype: string;
  totalBytes: number; usedBytes: number; availableBytes: number;
  usedPercent: number; inodeUsedPercent: number | null;
  driveType: string; model: string | null;
  rota: number | null; transport: string | null;
  temperatureC: number | null; smart: string | null; smartNote?: string;
  readBps: number | null; writeBps: number | null;
  readIops: number | null; writeIops: number | null;
  activePercent: number | null;
}

export interface NetIface {
  name: string;
  rxBytes: number; txBytes: number;
  rxPackets: number; txPackets: number;
  rxErrors: number; txErrors: number; rxDrops: number; txDrops: number;
  rxBps: number | null; txBps: number | null;
  ipv4: string[]; ipv6: string[];
  linkSpeedMbps: number | null; operState: string | null;
}

export interface MetricsData {
  timestamp: number;
  hostname: string;
  platform: string;
  sampleIntervalMs: number | null;
  deltaValid: boolean;
  source: string;
  dropCaches?: "unknown" | "writable" | "restricted" | "missing";
  cpu: CpuData;
  uptimeSeconds: number;
  memory: MemoryData;
  disks: DiskData[];
  network: {
    selectedInterface: string | null;
    interfaces: NetIface[];
    rxBps: number | null; txBps: number | null;
    rxTotalBytes: number; txTotalBytes: number;
    connections: { tcpTotal: number; udpTotal: number; total: number; tcpEstablished: number };
  };
}

export interface Proc {
  pid: number; name: string; command: string; user: string;
  cpuPercent: number | null; ramBytes: number; ramPercent: number;
  state: string; threads: number;
}

export interface Svc { name: string; unit: string; status: "running" | "stopped" | "failed" | "unknown" }

export interface ProcessesData {
  timestamp: number; totalProcesses: number; threadTotal?: number;
  processes: Proc[]; services: Svc[];
}

export type LogSource = "access" | "error" | "panel" | "system";
export type LogLevel = "all" | "error" | "warn" | "info";

export interface LogFileInfo { name?: string; path: string; exists: boolean; sizeBytes: number | null; modifiedAt: string | null }

export interface LogEntry {
  raw: string; time: string | null; ip: string | null;
  method: string | null; path: string | null;
  status: number | null; severity: "error" | "warn" | "info";
}

export interface LogsData {
  timestamp: number; source: LogSource; vhost: string | null; via: string;
  file: LogFileInfo;
  windowCounts: { total: number; error: number; warn: number; info: number; status2xx: number; status3xx: number; status4xx: number; status5xx: number };
  entries: LogEntry[];
}

export interface LogSourcesData {
  timestamp: number;
  sources: Record<LogSource, { label: string; files: LogFileInfo[]; journalUnit?: string; journal?: boolean }>;
}

/* ───────── formatters (formatting only — never invent values) ───────── */
const UNITS = ["B", "KB", "MB", "GB", "TB"];

export function fmtBytes(bytes: number | null | undefined, digits = 1): string {
  if (bytes === null || bytes === undefined) return "—";
  if (bytes === 0) return "0 B";
  const i = Math.min(UNITS.length - 1, Math.floor(Math.log(Math.abs(bytes)) / Math.log(1024)));
  const v = bytes / 1024 ** i;
  return `${v.toFixed(i === 0 ? 0 : digits)} ${UNITS[i]}`;
}

/** Auto-scaled rate: picks B/s, KB/s, MB/s… from the actual magnitude. */
export function fmtRate(bps: number | null | undefined): string {
  if (bps === null || bps === undefined) return "—";
  if (bps < 1024) return `${bps < 10 ? bps.toFixed(1) : Math.round(bps)} B/s`;
  return `${fmtBytes(bps)}/s`;
}

/** bits/s variant for network cards */
export function fmtBitrate(bps: number | null | undefined): string {
  if (bps === null || bps === undefined) return "—";
  const bits = bps * 8;
  const units = ["b/s", "Kb/s", "Mb/s", "Gb/s"];
  const i = Math.min(3, Math.floor(Math.log(Math.max(1, bits)) / Math.log(1000)));
  const v = bits / 1000 ** i;
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

/** For chart series: returns the unit + divisor that fits the largest sample. */
export function rateScale(values: (number | null)[], mode: "bytes" | "bits"): { unit: string; divisor: number } {
  const max = Math.max(0, ...values.map((v) => (mode === "bits" ? (v ?? 0) * 8 : (v ?? 0))));
  if (mode === "bits") {
    if (max >= 1e9) return { unit: " Gb/s", divisor: 1e9 / 8 };
    if (max >= 1e6) return { unit: " Mb/s", divisor: 1e6 / 8 };
    if (max >= 1e3) return { unit: " Kb/s", divisor: 1e3 / 8 };
    return { unit: " b/s", divisor: 1 / 8 };
  }
  if (max >= 1024 ** 3) return { unit: " GB/s", divisor: 1024 ** 3 };
  if (max >= 1024 ** 2) return { unit: " MB/s", divisor: 1024 ** 2 };
  if (max >= 1024) return { unit: " KB/s", divisor: 1024 };
  return { unit: " B/s", divisor: 1 };
}

export function fmtPct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined) return "—";
  return `${v.toFixed(digits)}%`;
}

export function fmtUptime(totalSec: number): string {
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = Math.floor(totalSec % 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function fmtClock(ts: number): string {
  return new Date(ts).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function fmtNum(v: number | null | undefined, digits = 0): string {
  if (v === null || v === undefined) return "—";
  return v.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

export function driveTypeTone(t: string): "ok" | "info" | "accent" | "neutral" | "warn" {
  if (t === "NVMe") return "ok";
  if (t === "SSD") return "info";
  if (t === "HDD") return "warn";
  return "neutral";
}
