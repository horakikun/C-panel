/**
 * apiFetch's timeout/abort contract.
 *
 * The Cloudflare page froze the browser because a request to an unreachable API
 * never settled — no timeout, no cancellation. These tests pin the fix down with
 * a real HTTP server that hangs on purpose, so a regression fails CI instead of
 * waiting for a user to report "the tab froze" again.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const { ApiError, apiFetch, DEFAULT_TIMEOUT_MS, WRITE_TIMEOUT_MS } = await import('../utils/api.ts');

/** A server that never answers, plus one that answers normally. */
const hang = http.createServer(() => {
  /* intentionally never responds */
});
const okServer = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: true, path: req.url, method: req.method, auth: req.headers.authorization ?? null }));
});
const errorServer = http.createServer((req, res) => {
  res.writeHead(400, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'That token is too short', field: 'token', hints: ['Use a 40-char token'] }));
});

const listen = (server) =>
  new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
  });

const baseHang = await listen(hang);
const baseOk = await listen(okServer);
const baseErr = await listen(errorServer);

// apiFetch is given absolute URLs here; the panel's own calls are same-origin.

test.after(() => {
  hang.closeAllConnections?.();
  hang.close();
  okServer.close();
  errorServer.close();
});

/* ───────────────────────────── defaults ───────────────────────────── */

test('reads and writes have different, bounded budgets', () => {
  assert.ok(DEFAULT_TIMEOUT_MS > 0 && DEFAULT_TIMEOUT_MS <= 30_000, 'a read should give up quickly');
  assert.ok(WRITE_TIMEOUT_MS >= 60_000, 'installs and certbot legitimately take minutes');
});

/* ────────────────────────────── timeout ───────────────────────────── */

test('a hanging API fails fast with a timeout error instead of hanging forever', async () => {
  const started = Date.now();
  await assert.rejects(
    () => apiFetch(`${baseHang}/api/cloudflare`, { timeoutMs: 250 }),
    (err) => {
      assert.ok(err instanceof ApiError, 'must be an ApiError so the UI can branch on it');
      assert.equal(err.timeout, true);
      assert.equal(err.aborted, false);
      assert.equal(err.status, 0);
      assert.match(err.message, /did not answer within/i);
      return true;
    }
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 3000, `gave up in ${elapsed}ms`);
});

test('a write gets its own budget, honoured exactly', async () => {
  const started = Date.now();
  await assert.rejects(
    () => apiFetch(`${baseHang}/api/community/redis/install`, { method: 'POST', timeoutMs: 200 }),
    (err) => err instanceof ApiError && err.timeout === true
  );
  assert.ok(Date.now() - started < 3000);
});

/* ─────────────────────────────── abort ────────────────────────────── */

test('a caller abort rejects as cancelled, not as a server error', async () => {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(
    () => apiFetch(`${baseHang}/api/cloudflare`, { signal: controller.signal, timeoutMs: 10_000 }),
    (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.aborted, true);
      assert.equal(err.timeout, false);
      assert.equal(err.message, 'Request cancelled');
      return true;
    }
  );
});

test('an already-aborted signal never reaches the network', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => apiFetch(`${baseOk}/api/cloudflare`, { signal: controller.signal }),
    (err) => err instanceof ApiError && err.aborted === true
  );
});

test('aborting one request does not poison the next one', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => apiFetch(`${baseOk}/api/cloudflare`, { signal: controller.signal }));
  const res = await apiFetch(`${baseOk}/api/cloudflare`);
  assert.equal(res.ok, true, 'a fresh call still works');
});

/* ──────────────────────── ordinary responses ──────────────────────── */

test('a normal response is returned untouched', async () => {
  const res = await apiFetch(`${baseOk}/api/health`);
  assert.equal(res.ok, true);
  assert.equal(res.path, '/api/health');
  assert.equal(res.method, 'GET');
});

test('a structured error keeps status, field and hints', async () => {
  await assert.rejects(
    () => apiFetch(`${baseErr}/api/cloudflare/token`, { method: 'POST', body: '{}' }),
    (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 400);
      assert.equal(err.field, 'token');
      assert.deepEqual(err.hints, ['Use a 40-char token']);
      assert.equal(err.message, 'That token is too short');
      assert.equal(err.aborted, false);
      assert.equal(err.timeout, false);
      return true;
    }
  );
});

test('an unreachable host yields a network error, not a hang', async () => {
  await assert.rejects(
    () => apiFetch('http://127.0.0.1:1/api/cloudflare', { timeoutMs: 3000 }),
    (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 0);
      assert.match(err.message, /Could not reach the panel's API/);
      return true;
    }
  );
});

test('a plain string error is still a readable message', async () => {
  const { errorMessage, errorHints } = await import('../utils/api.ts');
  assert.equal(errorMessage(new Error('boom')), 'boom');
  assert.equal(errorMessage('boom'), 'boom');
  assert.equal(errorMessage(null, 'fallback'), 'fallback');
  assert.deepEqual(errorHints(null), []);
});
