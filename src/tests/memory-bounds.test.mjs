/**
 * Memory bounds for the places that used to grow without limit.
 *
 * The tab crashed with "Aw, Snap! / Out of memory" because several long-lived
 * lists only ever appended: the terminal transcript (full stdout per command,
 * in state *and* in the DOM), the AI drawer's messages, toasts, and log lines.
 * These tests pin the limits so a future change cannot quietly remove them.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { MAX_LOG_ENTRIES, MAX_OUTPUT_CHARS, RENDER_TAIL, appendEntry, trimEntry } from '../utils/terminalLog.ts';

const root = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

const entry = (id, out = 'ok') => ({ id, prompt: 'root@box:~#', cmd: `cmd-${id}`, out, ok: true });

/* ─────────────────────────── terminal transcript ─────────────────────────── */

test('the transcript keeps a fixed number of entries', () => {
  assert.ok(MAX_LOG_ENTRIES > 0 && MAX_LOG_ENTRIES <= 500, 'a bound that is generous but real');
  let logs = [];
  for (let i = 0; i < MAX_LOG_ENTRIES * 4; i += 1) logs = appendEntry(logs, entry(i));
  assert.equal(logs.length, MAX_LOG_ENTRIES);
  assert.equal(logs.at(-1).id, MAX_LOG_ENTRIES * 4 - 1, 'newest entries are kept');
  assert.equal(logs[0].id, MAX_LOG_ENTRIES * 3, 'oldest are dropped');
});

test('memory use stops growing after the cap', () => {
  let logs = [];
  for (let i = 0; i < MAX_LOG_ENTRIES; i += 1) logs = appendEntry(logs, entry(i, 'x'.repeat(1000)));
  const settled = logs.length;
  for (let i = 0; i < 500; i += 1) logs = appendEntry(logs, entry(1000 + i, 'x'.repeat(1000)));
  assert.equal(logs.length, settled, '500 more commands do not grow the list');
});

test('one huge command cannot blow the budget on its own', () => {
  const huge = 'y'.repeat(MAX_OUTPUT_CHARS * 3);
  const trimmed = trimEntry(huge);
  assert.equal(trimmed.truncated, true);
  assert.ok(trimmed.out.length <= MAX_OUTPUT_CHARS + 120, `kept ${trimmed.out.length} chars`);
  assert.match(trimmed.out, /more characters trimmed by the panel/);
});

test('short output is left exactly as the server sent it', () => {
  const out = '$ ls\nfile.txt\n';
  const trimmed = trimEntry(out);
  assert.equal(trimmed.truncated, false);
  assert.equal(trimmed.out, out);
  assert.deepEqual(trimEntry(''), { out: '', truncated: false });
  assert.deepEqual(trimEntry(undefined), { out: '', truncated: false });
});

test('the DOM renders only the tail of a long transcript', () => {
  assert.ok(RENDER_TAIL > 0 && RENDER_TAIL <= MAX_LOG_ENTRIES);
  const source = read('components/WebTerminal.tsx');
  assert.match(source, /logs\.slice\(-RENDER_TAIL\)/, 'a 120-entry transcript must not render 120 <pre> blocks');
  assert.match(source, /appendEntry\(prev,/, 'new entries must go through the bounded append');
  assert.doesNotMatch(source, /setLogs\(\(prev\) => \[\.\.\.prev,/, 'the unbounded spread must not come back');
});

test('the input-refocus timer is cleared', () => {
  const source = read('components/WebTerminal.tsx');
  assert.match(source, /clearTimeout\(focusTimer\.current\)/, 'one timer at a time, cleared on unmount');
});

/* ───────────────────────────── other lists ───────────────────────────── */

test('the AI drawer caps its transcript', () => {
  const source = read('components/ai.tsx');
  const pushes = source.split('\n').filter((line) => line.includes('setMsgs((m) => ['));
  assert.ok(pushes.length >= 2, 'user and assistant messages both append');
  for (const line of pushes) {
    assert.match(line, /m\.slice\(-199\)/, `unbounded message append: ${line.trim().slice(0, 80)}`);
  }
});

test('toasts are capped and their timers are cleared', () => {
  const source = read('store.tsx');
  assert.match(source, /setToasts\(\(t\) => \[\.\.\.t\.slice\(-3\)/, 'at most 4 toasts on screen');
  assert.match(source, /toastTimers\.current/, 'toast timers are tracked');
  assert.match(source, /for \(const id of toastTimers\.current\) window\.clearTimeout\(id\)/, 'and cleared on unmount');
});

test('log lines and terminal metrics are slider-bounded', () => {
  const source = read('pages/Extras.tsx');
  assert.match(source, /l\.slice\(-79\)/, 'the access log keeps a 80-line window');
  const store = read('store.tsx');
  assert.match(store, /\[\.\.\.m\.cpu\.slice\(1\), s\.cpu\.usagePercent\]/, 'metrics slide instead of growing');
});

/* ──────────────────────── render / polling guards ──────────────────────── */

test('an unchanged poll does not republish stats', () => {
  const store = read('store.tsx');
  assert.match(store, /sameStats\(prev, s\) \? prev : s/, 'identical telemetry must not re-render every subscriber');
  assert.match(store, /if \(busy\) return;/, 'a slow API must not stack poll requests');
  assert.match(store, /document\.hidden\) return;/, 'a background tab must not poll');
});

test('the domains/mail fetch depends on IP strings, not the stats object', () => {
  const store = read('store.tsx');
  assert.match(store, /const publicIp = liveStats\?\.ips\?\.publicIpv4/, 'the IP is read into a primitive');
  assert.match(store, /\}, \[loggedIn, publicIp, localIp\]\);/, 'so the effect does not re-run on every poll');
  assert.doesNotMatch(store, /\}, \[loggedIn, liveStats\?\.ips\?\.publicIpv4/, 'the object-expression dep must not come back');
});

test('charts are memoised on data, not on array identity', () => {
  const source = read('components/charts.tsx');
  assert.match(source, /export const LineChart = memo\(/, 'LineChart is memoised');
  assert.match(source, /export const BarChart = memo\(/, 'BarChart is memoised');
  assert.match(source, /export const Sparkline = memo\(/, 'Sparkline is memoised');
  assert.match(source, /const sameSeries =/, 'the comparator looks at the data');
});

test('the chart resize observer ignores sub-pixel churn', () => {
  const source = read('components/charts.tsx');
  assert.match(source, /Math\.round\(r\.width\)/, 'fractional widths are rounded before comparing');
  assert.match(source, /prev\.w === next\.w && prev\.h === next\.h \? prev : next/, 'no setState when the box did not move');
});
