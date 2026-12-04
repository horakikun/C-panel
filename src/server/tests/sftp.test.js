import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_ALLOWED_ROOTS,
  buildConnectionInfo,
  checkRealPathContained,
  decorateFtpUsers,
  describePermissionMode,
  isPrivateAddress,
  isSubPath,
  normalizePermissionMode,
  permissionProfile,
  sanitizeSftpPath,
  validatePassword,
  validateUsername
} from '../sftp.js';

/* ── path sanitising ── */
test('accepts a normal path inside /var/www', () => {
  const r = sanitizeSftpPath('/var/www/site');
  assert.equal(r.ok, true);
  assert.equal(r.path, '/var/www/site');
  assert.equal(r.root, '/var/www');
  assert.equal(r.relative, 'site');
});

test('collapses duplicate slashes and trailing slash', () => {
  assert.equal(sanitizeSftpPath('//var//www//site/').path, '/var/www/site');
});

test('removes harmless "." segments', () => {
  assert.equal(sanitizeSftpPath('/var/www/./site').path, '/var/www/site');
});

test('rejects parent traversal', () => {
  for (const bad of ['/var/www/../../etc', '/var/www/../etc/passwd', '../../../etc', '/var/www/site/../../..']) {
    const r = sanitizeSftpPath(bad);
    assert.equal(r.ok, false, `expected rejection for ${bad}`);
    assert.match(r.error, /traversal|outside|system|absolute/i);
  }
});

test('rejects relative paths and backslashes', () => {
  assert.equal(sanitizeSftpPath('var/www/site').ok, false);
  assert.equal(sanitizeSftpPath('/var/www\\site').ok, false);
});

test('rejects the filesystem root and empty input', () => {
  assert.equal(sanitizeSftpPath('/').ok, false);
  assert.equal(sanitizeSftpPath('///').ok, false);
  assert.equal(sanitizeSftpPath('').ok, false);
  assert.equal(sanitizeSftpPath(undefined).ok, false);
});

test('rejects system paths even inside an allowed root', () => {
  assert.equal(sanitizeSftpPath('/etc').ok, false);
  assert.equal(sanitizeSftpPath('/etc/nginx').ok, false);
  assert.equal(sanitizeSftpPath('/root').ok, false);
  assert.equal(sanitizeSftpPath('/var/log/nginx').ok, false);
  // inside /var/www but pointing at the panel's own code
  assert.equal(sanitizeSftpPath('/opt/horeki/app').ok, false);
});

test('rejects paths outside the allowed roots', () => {
  const r = sanitizeSftpPath('/tmp/uploads');
  assert.equal(r.ok, false);
  assert.match(r.error, /outside the allowed SFTP roots/);
  assert.deepEqual(r.allowedRoots, DEFAULT_ALLOWED_ROOTS);
});

test('rejects control characters and embedded NUL', () => {
  assert.equal(sanitizeSftpPath('/var/www/a\u0000b').ok, false);
  assert.equal(sanitizeSftpPath('/var/www/a\nb').ok, false);
});

test('honours a custom allowed-root list', () => {
  const r = sanitizeSftpPath('/srv/data/site', { allowedRoots: ['/srv/data'] });
  assert.equal(r.ok, true);
  assert.equal(r.root, '/srv/data');
  assert.equal(sanitizeSftpPath('/var/www/site', { allowedRoots: ['/srv/data'] }).ok, false);
});

test('does not treat a prefix of a root as being inside it', () => {
  const r = sanitizeSftpPath('/var/www-evil/site');
  assert.equal(r.ok, false);
});

test('isSubPath is segment aware', () => {
  assert.equal(isSubPath('/var/www', '/var/www/site'), true);
  assert.equal(isSubPath('/var/www', '/var/www'), true);
  assert.equal(isSubPath('/var/www', '/var/wwwx'), false);
  assert.equal(isSubPath('/', '/anything'), true);
});

test('checkRealPathContained catches symlink escapes', () => {
  assert.equal(checkRealPathContained('/var/www/site').ok, true);
  assert.equal(checkRealPathContained('/etc/shadow').ok, false);
  assert.equal(checkRealPathContained('/tmp/escape').ok, false);
});

/* ── permission modes ── */
test('normalises permission aliases', () => {
  assert.equal(normalizePermissionMode('read-only'), 'read-only');
  assert.equal(normalizePermissionMode('RO'), 'read-only');
  assert.equal(normalizePermissionMode('readonly'), 'read-only');
  assert.equal(normalizePermissionMode('read_only'), 'read-only');
  assert.equal(normalizePermissionMode('Read-Write'), 'read-write');
  assert.equal(normalizePermissionMode('rw'), 'read-write');
  assert.equal(normalizePermissionMode(''), null);
  assert.equal(normalizePermissionMode('execute'), null);
});

test('read-only profile leaves root as owner and strips group/other write', () => {
  const p = permissionProfile('read-only', { owner: 'siteuser', webGroup: 'www-data' });
  assert.equal(p.chown.owner, 'root');
  assert.equal(p.chown.recursive, false);
  assert.equal(p.expectWritable, false);
  assert.match(p.chmod.expression, /go-w/);
});

test('read-write profile gives the account ownership', () => {
  const p = permissionProfile('read-write', { owner: 'siteuser', webGroup: 'www-data' });
  assert.equal(p.chown.owner, 'siteuser');
  assert.equal(p.chown.recursive, true);
  assert.equal(p.expectWritable, true);
  assert.equal(p.chmod.dirs, '2775');
});

test('describePermissionMode always explains the trade-off', () => {
  for (const mode of ['read-only', 'read-write']) {
    const d = describePermissionMode(mode);
    assert.equal(d.value, mode);
    assert.ok(d.label.length > 0);
    assert.ok(d.hint.length > 0);
  }
});

/* ── usernames & passwords ── */
test('accepts valid sftp usernames', () => {
  for (const name of ['siteuser', 'web-1', 'dev_team']) {
    assert.equal(validateUsername(name).ok, true, name);
  }
});

test('rejects invalid or dangerous usernames', () => {
  const bad = [
    'ro ot', 'Root', 'root', 'admin', 'horeki', 'horeki-api', '1abc', 'a', 'ab',
    'user;rm -rf /', 'user$(id)', '../../etc', '', 'x'.repeat(33)
  ];
  for (const name of bad) {
    const r = validateUsername(name);
    assert.equal(r.ok, false, `expected rejection for ${JSON.stringify(name)}`);
  }
});

test('password rules block chpasswd injection', () => {
  assert.equal(validatePassword('correct horse').ok, true);
  assert.equal(validatePassword('short').ok, false);
  assert.equal(validatePassword('evil\nroot:newpass').ok, false);
  assert.equal(validatePassword('tab\there').ok, false);
  assert.equal(validatePassword(undefined, { required: false }).ok, true);
  assert.equal(validatePassword(undefined, { required: true }).ok, false);
});

/* ── connection details ── */
test('flags private addresses as unreachable instead of pretending', () => {
  assert.equal(isPrivateAddress('10.0.0.5'), true);
  assert.equal(isPrivateAddress('172.16.4.2'), true);
  assert.equal(isPrivateAddress('192.168.1.10'), true);
  assert.equal(isPrivateAddress('127.0.0.1'), true);
  assert.equal(isPrivateAddress('100.64.1.1'), true);
  assert.equal(isPrivateAddress('203.0.113.9'), false);
  assert.equal(isPrivateAddress('not-an-ip'), true);

  const info = buildConnectionInfo({
    host: '10.20.30.40',
    port: 2222,
    username: 'siteuser',
    directory: '/var/www/site',
    mode: 'read-only',
    sshdActive: true,
    sftpSubsystem: true
  });
  assert.equal(info.protocol, 'SFTP');
  assert.equal(info.port, 2222);
  assert.equal(info.reachable, false);
  assert.equal(info.privateHost, true);
  assert.equal(info.permissionLabel, 'Read-only');
  assert.equal(info.shell, '/usr/sbin/nologin');
  assert.ok(info.notes.some((n) => /private\/bridge address/.test(n)));
  assert.ok(info.notes.some((n) => /vsftpd|FTP/.test(n)));
  assert.deepEqual(
    info.clientFields.map((f) => f.key),
    ['Protocol', 'Host', 'Port', 'Logon type', 'Username', 'Remote / home path', 'Permissions']
  );
  assert.equal(info.clientFields.find((f) => f.key === 'Port').value, '2222');
});

test('marks a public address as reachable', () => {
  const info = buildConnectionInfo({ host: '203.0.113.9', username: 'siteuser', directory: '/var/www' });
  assert.equal(info.reachable, true);
  assert.equal(info.port, 22);
  assert.equal(info.url, 'sftp://siteuser@203.0.113.9:22/var/www');
});

test('warns when sshd or the sftp subsystem is missing', () => {
  const info = buildConnectionInfo({
    host: '203.0.113.9', username: 'siteuser', directory: '/var/www',
    sshdActive: false, sftpSubsystem: false
  });
  assert.ok(info.notes.some((n) => /sshd is not active/.test(n)));
  assert.ok(info.notes.some((n) => /SFTP subsystem/.test(n)));
});

test('unknown host never renders a fake server address', () => {
  const info = buildConnectionInfo({ host: '', username: 'siteuser', directory: '/var/www' });
  assert.equal(info.host, 'unknown');
  assert.equal(info.reachable, false);
});

test('decorateFtpUsers upgrades legacy records and labels them honestly', () => {
  const users = decorateFtpUsers(
    [{ username: 'old', directory: '/var/www/old', protocol: 'SFTP / SSH', port: 22 }],
    { host: '10.0.0.5', port: 2222, sshdActive: true, sftpSubsystem: true, ftpAvailable: false }
  );
  assert.equal(users[0].permission, 'read-write');
  assert.equal(users[0].protocol, 'SFTP');
  assert.equal(users[0].port, 2222);
  assert.equal(users[0].connection.host, '10.0.0.5');
  assert.equal(users[0].connection.reachable, false);
});
