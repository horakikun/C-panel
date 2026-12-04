/**
 * The Cloudflare page's request hygiene, enforced as text.
 *
 * The freeze had two halves: an API client with no timeout, and a page that
 * started overlapping requests without ever cancelling the previous one. The
 * client half is covered by api-client.test.mjs; this file keeps the page half
 * honest — every fetch there must pass a signal or a bound, and tabs must guard
 * against unmount.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const source = fs.readFileSync(path.resolve(import.meta.dirname, '../pages/Cloudflare.tsx'), 'utf8');

/** Every `apiFetch…(` call with its options object (or null when it has none). */
function apiCalls(text) {
  const calls = [];
  const re = /apiFetch(?:<[^>]*>)?\(\s*(`[^`]*`|"[^"]*")\s*(,)?/g;
  let match;
  while ((match = re.exec(text))) {
    calls.push({ path: match[1], hasOptions: Boolean(match[2]) });
  }
  return calls;
}

test('every Cloudflare request passes options, not just a URL', () => {
  const calls = apiCalls(source);
  assert.ok(calls.length >= 8, `expected the page to talk to the API, found ${calls.length} calls`);
  for (const call of calls) {
    assert.ok(call.hasOptions, `${call.path} is called with no options — it would use no signal and no timeout`);
  }
});

test('every request is bounded: an explicit timeout or an abort signal', () => {
  // Split the source per apiFetch call and look at the following 220 chars —
  // enough to cover the options object of every call in this file.
  const re = /apiFetch(?:<[^>]*>)?\(\s*(`[^`]*`|"[^"]*")/g;
  let match;
  let checked = 0;
  while ((match = re.exec(source))) {
    const tail = source.slice(match.index, match.index + 420);
    const bounded = /timeoutMs:|signal:/.test(tail);
    assert.ok(bounded, `${match[1]} has neither timeoutMs nor signal — it can hang the UI`);
    checked += 1;
  }
  assert.ok(checked >= 8);
});

test('the status load cancels the previous one instead of stacking', () => {
  assert.match(source, /inflight\.current\?\.abort\(\)/, 'a refresh must cancel the in-flight status read');
  assert.match(source, /const alive = useRef\(true\)/, 'state must not be set after unmount');
});

test('cancelled requests are not reported as failures', () => {
  assert.match(source, /const isAborted = \(err: unknown\) => err instanceof ApiError && err\.aborted/);
  const toastOnError = source.split('\n').filter((line) => line.includes('p.toast(') && line.includes('errorMessage(err'));
  assert.ok(toastOnError.length > 0, 'error paths still toast');
  // every catch that toasts must first bail out on an abort
  const catches = source.split('} catch (err) {').slice(1);
  for (const block of catches) {
    if (!block.slice(0, 400).includes('p.toast(')) continue;
    assert.match(block.slice(0, 400), /isAborted\(err\)/, 'an aborted request must not raise a toast');
  }
});

test('tab loads abort on unmount', () => {
  const tabs = ['DnsTab', 'TunnelsTab'];
  for (const tab of tabs) {
    const start = source.indexOf(`function ${tab}(`);
    const body = source.slice(start, start + 3000);
    assert.match(body, /request\.current\?\.abort\(\)/, `${tab} must keep a cancellable request handle`);
    assert.match(body, /request\.current = null;/, `${tab} must clear the handle after aborting`);
  }
});

test('the tunnel-hints prefetch is cancelled when the dialog closes', () => {
  const modal = source.slice(source.indexOf('function CreateTunnelModal('));
  assert.match(modal, /return \(\) => controller\.abort\(\)/, 'closing the dialog must abort the hints call');
  assert.match(modal, /if \(!controller\.signal\.aborted\) setHints/, 'a late response must not touch a closed dialog');
});
