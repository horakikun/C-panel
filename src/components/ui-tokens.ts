export type Tone = "ok" | "warn" | "bad" | "info" | "accent" | "neutral";

export const toneText: Record<Tone, string> = {
  ok: "text-ok",
  warn: "text-warn",
  bad: "text-bad",
  info: "text-info",
  accent: "text-accent",
  neutral: "text-fg-2",
};

export const toneSoft: Record<Tone, string> = {
  ok: "bg-ok/12 text-ok",
  warn: "bg-warn/12 text-warn",
  bad: "bg-bad/12 text-bad",
  info: "bg-info/12 text-info",
  accent: "bg-accent/12 text-accent",
  neutral: "bg-hover text-fg-2",
};