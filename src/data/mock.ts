import type { DnsRecord, Provider, User } from "../types";

/* ───────────────────── helpers ───────────────────── */
export const uid = () => Math.random().toString(36).slice(2, 10);
export const nowIso = () => new Date().toISOString();
export const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString();
export const hoursAgo = (n: number) => new Date(Date.now() - n * 3600000).toISOString();
export const minutesAgo = (n: number) => new Date(Date.now() - n * 60000).toISOString();
export const daysAhead = (n: number) => new Date(Date.now() + n * 86400000).toISOString();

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

/* ───────────────────── account defaults ───────────────────── */
export const user: User = {
  username: "admin",
  name: "Administrator",
  role: "System Administrator",
  plan: "Self-Hosted Node",
  email: "admin@localhost",
};

/* Starter DNS template shown when adding a domain.
   A records are filled with the live server IP by the store; edit at your registrar. */
export function defaultDns(domain: string, ip = "127.0.0.1"): DnsRecord[] {
  return [
    { id: uid(), type: "A", host: "@", value: ip, ttl: 3600 },
    { id: uid(), type: "A", host: "www", value: ip, ttl: 3600 },
    { id: uid(), type: "MX", host: "@", value: `mail.${domain}`, ttl: 3600, priority: 0 },
    { id: uid(), type: "TXT", host: "@", value: "v=spf1 mx a ~all", ttl: 3600 },
  ];
}

/* ───────────────────── AI providers ───────────────────── */
export const PROVIDERS: Provider[] = [
  { id: "nvidia", name: "NVIDIA NIM", short: "NV", models: ["qwen/qwen2.5-coder-32b-instruct", "meta/llama-3.3-70b-instruct", "deepseek-ai/deepseek-r1"], baseUrl: "https://integrate.api.nvidia.com/v1", keyPlaceholder: "nvapi-…", needsKey: true, color: "#76b900", blurb: "Fast NVIDIA NIM hosted open-weight coding & reasoning models." },
  { id: "openai", name: "OpenAI", short: "OA", models: ["gpt-4o", "gpt-4o-mini", "gpt-4.1", "o3-mini"], baseUrl: "https://api.openai.com/v1", keyPlaceholder: "sk-proj-…", needsKey: true, color: "#10a37f", blurb: "GPT-4o, o-series and embeddings." },
  { id: "anthropic", name: "Anthropic", short: "AN", models: ["claude-sonnet-4-5", "claude-opus-4-1", "claude-haiku-3-5"], baseUrl: "https://api.anthropic.com/v1", keyPlaceholder: "sk-ant-…", needsKey: true, color: "#d97757", blurb: "Claude models, strong at infra reasoning." },
  { id: "gemini", name: "Google Gemini", short: "GG", models: ["gemini-2.5-pro", "gemini-2.0-flash"], baseUrl: "https://generativelanguage.googleapis.com/v1beta", keyPlaceholder: "AIza…", needsKey: true, color: "#4285f4", blurb: "Gemini Pro and Flash with long context." },
  { id: "openrouter", name: "OpenRouter", short: "OR", models: ["openai/gpt-4o", "anthropic/claude-3.5-sonnet", "meta-llama/llama-3.1-70b"], baseUrl: "https://openrouter.ai/api/v1", keyPlaceholder: "sk-or-…", needsKey: true, color: "#9ca3af", blurb: "One key for 300+ models." },
  { id: "groq", name: "Groq", short: "GQ", models: ["llama-3.3-70b-versatile", "llama-3.1-8b-instant", "mixtral-8x7b-32768"], baseUrl: "https://api.groq.com/openai/v1", keyPlaceholder: "gsk_…", needsKey: true, color: "#f55036", blurb: "Ultra-fast LPU inference." },
  { id: "ollama", name: "Ollama · local", short: "OL", models: ["llama3.1:8b", "qwen2.5-coder:7b", "mistral:7b"], baseUrl: "http://127.0.0.1:11434/v1", keyPlaceholder: "not required", needsKey: false, color: "#6b7280", blurb: "Run models on this server. Nothing leaves the machine." },
  { id: "custom", name: "Custom endpoint", short: "CU", models: ["custom-model"], baseUrl: "https://your-endpoint/v1", keyPlaceholder: "optional", needsKey: false, color: "#8b5cf6", blurb: "Any OpenAI-compatible API (vLLM, LM Studio, Azure…)." },
];

/* Server specs, domains, certs, databases, mailboxes, crons, backups and
   notifications are NOT mocked here — every screen reads live data from the
   horeki-api backend (/api/domains, /api/ssl, /api/databases, /api/mail,
   /api/crons, /api/backups, /api/stats, /api/monitoring/*). */
