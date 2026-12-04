/**
 * The Software page drives real systemd units. These tests pin down the two
 * things that could go badly wrong: acting on a unit the panel does not manage,
 * and building a command string that a shell could reinterpret.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SERVICE_ACTIONS,
  SERVICE_KEYS,
  SERVICE_UNITS,
  buildServiceCommand,
  describeUnitState,
  isServiceKey,
  parseUnitLine,
  parseUnitList,
  pickUnit,
  unitsFor
} from '../services.js';

/* ───────────────────────────────── allow-list ─────────────────────────────── */

test('every managed key maps to at least one concrete unit', () => {
  assert.ok(SERVICE_KEYS.length >= 10);
  for (const key of SERVICE_KEYS) {
    const units = unitsFor(key);
    assert.ok(units.length > 0, `${key} has no units`);
    for (const unit of units) {
      assert.match(unit, /^[a-z0-9@._:-]+$/, `${key} → "${unit}" is not a bare unit name`);
    }
  }
});

test('unknown keys are rejected instead of falling through to systemctl', () => {
  for (const key of ['', 'rm', '__proto__', 'constructor', 'nginx; rm -rf /', 'NGINX', null, undefined]) {
    assert.equal(isServiceKey(key), false, `${String(key)} must not be a service key`);
    assert.deepEqual(unitsFor(key), []);
  }
  assert.equal(isServiceKey('nginx'), true);
  assert.equal(Object.prototype.hasOwnProperty.call(SERVICE_UNITS, '__proto__'), false);
});

test('only start/stop/restart/status are accepted actions', () => {
  assert.deepEqual(SERVICE_ACTIONS, ['start', 'stop', 'restart', 'status']);
  for (const action of ['enable', 'disable', 'mask', 'kill', 'daemon-reload', '', 'start; rm -rf /']) {
    assert.equal(buildServiceCommand(action, 'nginx').ok, false, `${action} must be refused`);
  }
});

/* ───────────────────────────────── commands ───────────────────────────────── */

test('commands are argv arrays, never a shell string', () => {
  const restart = buildServiceCommand('restart', 'nginx');
  assert.deepEqual(restart, { ok: true, cmd: 'systemctl', args: ['restart', 'nginx.service'] });

  const status = buildServiceCommand('status', 'horeki-api');
  assert.deepEqual(status, { ok: true, cmd: 'systemctl', args: ['is-active', 'horeki-api.service'] });

  const sudo = buildServiceCommand('stop', 'mysql', { sudo: true });
  assert.deepEqual(sudo, { ok: true, cmd: 'sudo', args: ['-n', 'systemctl', 'stop', 'mysql.service'] });
});

test('a unit name is appended once, never doubled', () => {
  assert.deepEqual(buildServiceCommand('start', 'nginx.service').args, ['start', 'nginx.service']);
});

test('unit names with shell or path characters are refused', () => {
  for (const unit of ['nginx; reboot', '../../etc/passwd', 'nginx && rm -rf /', 'nginx$(id)', 'a b', '', null, 42]) {
    const built = buildServiceCommand('restart', unit);
    assert.equal(built.ok, false, `${String(unit)} must be refused`);
  }
});

/* ───────────────────────────────── parsing ────────────────────────────────── */

test('parseUnitLine reads systemctl rows and ignores footer text', () => {
  const unit = parseUnitLine('nginx.service loaded active running A high performance web server');
  assert.deepEqual(unit, {
    unit: 'nginx',
    loadState: 'loaded',
    activeState: 'active',
    subState: 'running',
    description: 'A high performance web server'
  });
  assert.equal(parseUnitLine('LOAD   = Reflects whether the unit definition was properly loaded.'), null);
  assert.equal(parseUnitLine(''), null);
  assert.equal(parseUnitLine('● horeki-api.service loaded failed failed Horeki API'), null, 'the bullet is stripped by the caller');
});

test('parseUnitList strips bullets and skips not-found units', () => {
  const output = [
    '  UNIT LOAD ACTIVE SUB DESCRIPTION',
    'nginx.service loaded active running A web server',
    '● horeki-api.service loaded failed failed Horeki API',
    'ghost.service not-found inactive dead ghost.service',
    '',
    'LOAD   = Reflects whether the unit definition was properly loaded.',
    '2 loaded units listed.'
  ].join('\n');
  const units = parseUnitList(output);
  assert.deepEqual(units.map((u) => u.unit), ['nginx', 'horeki-api']);
  assert.equal(units[1].activeState, 'failed');
  assert.deepEqual(parseUnitList(undefined), []);
});

test('pickUnit prefers an active alternative over a merely loaded one', () => {
  const listings = [
    { unit: 'mysql', loadState: 'not-found', activeState: 'inactive' },
    { unit: 'mariadb', loadState: 'loaded', activeState: 'active' }
  ];
  assert.equal(pickUnit('mysql', listings), 'mariadb');
  assert.equal(pickUnit('nginx', listings), 'nginx', 'a unit systemd never mentions is reported and shown as not installed');
  assert.equal(pickUnit('rm', listings), null);
  assert.equal(pickUnit('php-fpm', []), 'php8.3-fpm', 'falls back to the newest packaged pool');
});

test('describeUnitState never claims a running service when it is not', () => {
  assert.deepEqual(describeUnitState(null), { status: 'not-installed', label: 'Not installed', tone: 'neutral' });
  assert.equal(describeUnitState({ activeState: 'active', loadState: 'loaded' }).status, 'running');
  assert.equal(describeUnitState({ activeState: 'inactive', loadState: 'loaded' }).status, 'stopped');
  assert.equal(describeUnitState({ activeState: 'failed', loadState: 'loaded' }).status, 'failed');
  assert.equal(describeUnitState({ activeState: 'inactive', loadState: 'masked' }).status, 'masked');
  assert.equal(describeUnitState({ activeState: 'activating', loadState: 'loaded' }).tone, 'neutral');
});
