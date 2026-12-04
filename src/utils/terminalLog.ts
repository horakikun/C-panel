/**
 * Bounded transcript helpers for the web terminal.
 *
 * Kept in their own module so the limits can be unit-tested without a DOM.
 */

export type LogEntry = { id: number; prompt: string; cmd: string; out: string; ok: boolean; truncated?: boolean };

/**
 * How many terminal entries stay in memory.
 *
 * Nothing ever trimmed this list: every command appended its full stdout (an
 * `ls -R /` or `journalctl` can be hundreds of KB per entry) and the page kept
 * all of it, in state *and* in the DOM. Long sessions grew until the tab ran out
 * of memory — the "Aw, Snap!" crash.
 */
export const MAX_LOG_ENTRIES = 120;
/** Per-entry cap, so one huge command cannot blow the budget on its own. */
export const MAX_OUTPUT_CHARS = 20_000;
/** Older entries are collapsed: a 100-entry transcript need not be 100 <pre>s. */
export const RENDER_TAIL = 40;

export const trimEntry = (out: string) => {
  const text = String(out ?? "");
  if (text.length <= MAX_OUTPUT_CHARS) return { out: text, truncated: false };
  const omitted = text.length - MAX_OUTPUT_CHARS;
  return {
    out: `${text.slice(0, MAX_OUTPUT_CHARS)}\n… ${omitted.toLocaleString()} more characters trimmed by the panel`,
    truncated: true,
  };
};

export const appendEntry = (prev: LogEntry[], entry: LogEntry) => {
  const next = [...prev, entry];
  return next.length > MAX_LOG_ENTRIES ? next.slice(-MAX_LOG_ENTRIES) : next;
};

