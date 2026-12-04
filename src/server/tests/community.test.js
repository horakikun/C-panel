/**
 * Community Installer: the catalog is data, so it can be validated in CI —
 * no root, no apt, no network needed. These tests are what stop a typo in the
 * catalog from reaching a user's server.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COMMUNITY_CATALOG,
  COMMUNITY_CATEGORIES,
  COMMUNITY_IDS,
  findCommunityApp,
  formatCommand,
  groupCatalog,
  planInstall,
  publicCommunityEntry,
  summarizeCatalog,
  validateCatalogEntry
} from '../community.js';

/* ───────────────────────────── catalog integrity ───────────────────────────── */

test('every catalog entry is structurally valid', () => {
  assert.ok(COMMUNITY_CATALOG.length >= 6, 'the catalog should offer a real choice');
  for (const entry of COMMUNITY_CATALOG) {
    const check = validateCatalogEntry(entry);
    assert.equal(check.ok, true, `${entry.id}: ${check.problems.join('; ')}`);
  }
});

test('ids are unique and categories are all represented', () => {
  const ids = COMMUNITY_CATALOG.map((entry) => entry.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(COMMUNITY_IDS.size, ids.length);
  for (const category of COMMUNITY_CATEGORIES) {
    assert.ok(COMMUNITY_CATALOG.some((entry) => entry.category === category));
  }
});

test('every step is an argv array — no shell strings', () => {
  for (const entry of COMMUNITY_CATALOG) {
    for (const step of entry.steps || []) {
      assert.equal(typeof step.cmd, 'string', entry.id);
      assert.ok(Array.isArray(step.args), `${entry.id}: ${step.label}`);
      for (const arg of step.args) {
        assert.equal(typeof arg, 'string', `${entry.id}: ${step.label}`);
        assert.ok(!arg.includes('\n'), `${entry.id}: ${step.label} has a newline — split it`);
      }
    }
  }
});

test('file entries are absolute, contain no traversal and have a mode', () => {
  for (const entry of COMMUNITY_CATALOG) {
    for (const file of entry.files || []) {
      assert.ok(file.path.startsWith('/'), `${entry.id}: ${file.path}`);
      assert.ok(!file.path.includes('..'), `${entry.id}: ${file.path}`);
      assert.match(file.mode || '0644', /^0[0-7]{3}$/);
    }
  }
});

test('no catalog entry hardcodes a secret or a personal host', () => {
  const serialized = JSON.stringify(COMMUNITY_CATALOG);
  for (const banned of ['horeki1234', '10.100.78', '45.13.209', 'vanced', 'password=']) {
    assert.ok(!serialized.includes(banned), `catalog mentions ${banned}`);
  }
});

test('dependencies point at real entries and never at themselves', () => {
  for (const entry of COMMUNITY_CATALOG) {
    for (const dependency of entry.dependsOn || []) {
      assert.ok(COMMUNITY_IDS.has(dependency), `${entry.id} → ${dependency}`);
      assert.notEqual(dependency, entry.id);
    }
  }
});

test('the tunnel client is offered, so a NAT box has a documented path', () => {
  const cloudflared = findCommunityApp('cloudflared');
  assert.ok(cloudflared);
  assert.match(formatCommand(cloudflared.verify), /cloudflared --version/);
  assert.ok(cloudflared.steps.some((step) => step.cmd === 'dpkg'));
});

/* ───────────────────────────── lookups ───────────────────────────── */

test('findCommunityApp only returns known ids', () => {
  assert.equal(findCommunityApp('wp-cli').id, 'wp-cli');
  assert.equal(findCommunityApp('rm -rf /'), undefined);
  assert.equal(findCommunityApp('../../etc/passwd'), undefined);
  assert.equal(findCommunityApp(null), undefined);
  assert.equal(findCommunityApp('toString'), undefined); // not a prototype key
});

test('formatCommand quotes only what needs quoting, for display', () => {
  assert.equal(formatCommand({ cmd: 'wp', args: ['--info'] }), 'wp --info');
  assert.equal(
    formatCommand({ cmd: 'php', args: ['-r', 'exit(hash_file("a") === trim(file_get_contents("b")) ? 0 : 1);'] }),
    'php -r "exit(hash_file(\\"a\\") === trim(file_get_contents(\\"b\\")) ? 0 : 1);"'
  );
  assert.equal(formatCommand({ cmd: 'sh', args: ['-c', 'echo hi'] }), 'sh -c "echo hi"');
  assert.equal(formatCommand(null), '');
});

/* ───────────────────────────── public shape ───────────────────────────── */

test('publicCommunityEntry exposes commands but never runs anything', () => {
  const entry = findCommunityApp('redis');
  const pub = publicCommunityEntry(entry);
  assert.equal(pub.id, 'redis');
  assert.equal(pub.status, 'not-installed');
  assert.ok(pub.steps.every((step) => typeof step.command === 'string'));
  assert.ok(pub.verify.includes('redis-cli'));
  assert.ok(!JSON.stringify(pub).includes('execSync'));
  assert.equal(publicCommunityEntry(null), null);
});

test('a stored record is reflected in the public entry', () => {
  const pub = publicCommunityEntry(findCommunityApp('certbot'), {
    status: 'installed',
    installedAt: '2026-01-01T00:00:00.000Z',
    exitCode: 0
  });
  assert.equal(pub.status, 'installed');
  assert.equal(pub.installedAt, '2026-01-01T00:00:00.000Z');
  assert.equal(pub.exitCode, 0);
});

/* ───────────────────────────── grouping / summary ───────────────────────────── */

test('groupCatalog keeps categories in order and apps grouped', () => {
  const catalog = COMMUNITY_CATALOG.map((entry) => publicCommunityEntry(entry));
  const groups = groupCatalog(catalog);
  assert.equal(groups.length, COMMUNITY_CATEGORIES.length);
  assert.equal(groups.flatMap((group) => group.apps).length, catalog.length);
  assert.deepEqual(groups.map((g) => g.category), COMMUNITY_CATEGORIES);
});

test('summarizeCatalog counts installed, running and failed', () => {
  const summary = summarizeCatalog([
    { id: 'a', installed: true },
    { id: 'b', installed: false, status: 'running' },
    { id: 'c', installed: false, status: 'failed' },
    { id: 'd', installed: false, status: 'not-installed' }
  ]);
  assert.deepEqual(summary, { total: 4, installed: 1, running: 1, failed: 1, available: 2 });
  assert.deepEqual(summarizeCatalog([]), { total: 0, installed: 0, running: 0, failed: 0, available: 0 });
});

/* ───────────────────────────── install planning ───────────────────────────── */

const STATIC = findCommunityApp('static-site');
const WORDPRESS = findCommunityApp('wordpress');

test('a normal install plans cleanly', () => {
  const plan = planInstall(STATIC, { isRoot: true, hasApt: true });
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.files, STATIC.files);
});

test('non-root is refused before anything runs', () => {
  const plan = planInstall(STATIC, { isRoot: false, hasApt: true });
  assert.equal(plan.ok, false);
  assert.equal(plan.code, 'NOT_ROOT');
  assert.equal(plan.status, 500);
  assert.match(plan.error, /must run as root/);
  assert.match(plan.error, /horeki-api\.service/);
});

test('a host without apt is refused with a clear reason', () => {
  const plan = planInstall(STATIC, { isRoot: true, hasApt: false });
  assert.equal(plan.code, 'NO_APT');
  assert.match(plan.error, /Debian\/Ubuntu/);
});

test('an install already running cannot be started twice', () => {
  const plan = planInstall(STATIC, { isRoot: true, hasApt: true, running: { 'static-site': true } });
  assert.equal(plan.code, 'ALREADY_RUNNING');
  assert.equal(plan.status, 409);
});

test('a missing dependency is reported before the install starts', () => {
  const plan = planInstall(WORDPRESS, { isRoot: true, hasApt: true, installed: {} });
  assert.equal(plan.ok, false);
  assert.equal(plan.code, 'MISSING_DEPENDENCY');
  assert.equal(plan.dependency, 'wp-cli');
  assert.match(plan.error, /WP-CLI first/);

  const withDependency = planInstall(WORDPRESS, { isRoot: true, hasApt: true, installed: { 'wp-cli': true } });
  assert.equal(withDependency.ok, true);
});

test('an unknown entry is rejected', () => {
  const plan = planInstall(undefined, { isRoot: true });
  assert.equal(plan.ok, false);
  assert.equal(plan.code, 'UNKNOWN_APP');
});

test('every catalog entry can plan successfully with dependencies satisfied', () => {
  for (const entry of COMMUNITY_CATALOG) {
    const plan = planInstall(entry, {
      isRoot: true,
      hasApt: true,
      installed: Object.fromEntries(COMMUNITY_CATALOG.map((item) => [item.id, true]))
    });
    assert.equal(plan.ok, true, entry.id);
  }
});
