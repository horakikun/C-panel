/**
 * Horeki c-Panel — SFTP/FTP account primitives.
 *
 * Everything in this file is pure (no filesystem / no shell access) on purpose:
 * it is the single place where a target directory, a permission level, a
 * username or a password is validated, and it is unit-tested without needing a
 * running LXD container (see `npm run test:api`).
 *
 * The functions here are consumed by `index.js`, which is the only place that
 * actually touches the system (useradd, chpasswd, chown, chmod, sshd checks).
 */
import path from 'node:path';

/* ────────────────────────────── permission modes ───────────────────────────── */

/** Canonical permission levels understood by the panel, the API and the CLI. */
export const PERMISSION_MODES = ['read-only', 'read-write'];

const PERMISSION_ALIASES = new Map([
  ['read-only', 'read-only'],
  ['readonly', 'read-only'],
  ['read only', 'read-only'],
  ['ro', 'read-only'],
  ['r', 'read-only'],
  ['read-write', 'read-write'],
  ['readwrite', 'read-write'],
  ['read write', 'read-write'],
  ['rw', 'read-write'],
  ['write', 'read-write'],
  ['writable', 'read-write']
]);

/**
 * Normalise whatever the UI/API sent into 'read-only' | 'read-write'.
 * Returns `null` when the value is not recognisable, so callers can 400 instead
 * of silently falling back to a permissive default.
 */
export function normalizePermissionMode(input) {
  if (input === undefined || input === null || input === '') return null;
  const key = String(input).trim().toLowerCase().replace(/[_\s]+/g, ' ').replace(/\s*-\s*/g, '-');
  if (PERMISSION_ALIASES.has(key)) return PERMISSION_ALIASES.get(key);
  // also accept "read_only" / "read___only"
  const squashed = key.replace(/[\s-]+/g, '-');
  return PERMISSION_ALIASES.get(squashed) ?? null;
}

/** Human label + one-line explanation used by the panel. */
export function describePermissionMode(mode) {
  if (mode === 'read-only') {
    return {
      value: 'read-only',
      label: 'Read-only',
      short: 'RO',
      hint: 'Can download and browse the folder. Cannot upload, edit, rename or delete.'
    };
  }
  return {
    value: 'read-write',
    label: 'Read & write',
    short: 'RW',
    hint: 'Can upload, edit, rename and delete everything inside the assigned folder.'
  };
}

/* ──────────────────────────────── usernames ───────────────────────────────── */

/**
 * System accounts we never create, modify or delete through the panel.
 * Deliberately generous: a typo such as `Adobe` must not become `admin`.
 */
export const RESERVED_USERNAMES = new Set([
  'root', 'admin', 'administrator', 'horeki', 'www-data', 'nginx', 'nobody', 'nogroup',
  'daemon', 'bin', 'sys', 'sync', 'games', 'man', 'lp', 'mail', 'news', 'uucp', 'proxy',
  'backup', 'list', 'irc', 'gnats', 'sshd', 'ssh', 'ftp', 'ftpd', 'vsftpd', 'postfix',
  'dovecot', 'mysql', 'mariadb', 'postgres', 'redis', 'vmail', 'systemd-network',
  'systemd-resolve', 'messagebus', 'polkitd', 'docker', 'lxd', 'system', 'ubuntu',
  'debian', 'nobody'
]);

/**
 * Validate + normalise an SFTP username.
 * Linux rules, tightened: lowercase start, 3-32 chars, `a-z 0-9 _ -` only.
 */
export function validateUsername(input) {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) return { ok: false, error: 'Username is required' };
  if (raw.length > 32) return { ok: false, error: 'Username must be 32 characters or fewer' };
  if (!/^[a-z]/.test(raw)) {
    return { ok: false, error: 'Username must start with a letter (a-z). Use lowercase only.' };
  }
  if (!/^[a-z0-9_-]+$/.test(raw)) {
    return { ok: false, error: 'Only lowercase letters, digits, underscore and hyphen are allowed' };
  }
  if (raw.length < 3) return { ok: false, error: 'Username must be at least 3 characters' };
  if (RESERVED_USERNAMES.has(raw)) {
    return { ok: false, error: `"${raw}" is a reserved system account — pick another name` };
  }
  if (raw.startsWith('horeki')) {
    return { ok: false, error: 'Usernames starting with "horeki" are reserved for the panel' };
  }
  return { ok: true, username: raw };
}

/**
 * Validate a password before it is piped to `chpasswd` (never to a shell string).
 * Rejects control characters/newlines so the `user:pass` line cannot be forged.
 */
export function validatePassword(input, { required = true, minLength = 8 } = {}) {
  if (input === undefined || input === null || input === '') {
    return required ? { ok: false, error: `Password is required (min ${minLength} characters)` } : { ok: true, password: null };
  }
  if (typeof input !== 'string') return { ok: false, error: 'Password must be text' };
  if (/[\u0000-\u001f\u007f]/.test(input)) {
    return { ok: false, error: 'Password must not contain newlines or control characters' };
  }
  if (input.length < minLength) return { ok: false, error: `Password must be at least ${minLength} characters` };
  if (input.length > 128) return { ok: false, error: 'Password must be 128 characters or fewer' };
  return { ok: true, password: input };
}

/* ─────────────────────────────── target paths ─────────────────────────────── */

/**
 * Roots an SFTP account may be pointed at. Override on the server with
 * `HOREKI_SFTP_ALLOWED_ROOTS=/var/www,/srv,/home/storage` (comma separated).
 */
export const DEFAULT_ALLOWED_ROOTS = ['/var/www', '/srv', '/home', '/opt/horeki/shared'];

/**
 * Paths that are never valid SFTP roots, even if someone adds a broad allowed
 * root later. Protects `/`, system directories and the panel's own code.
 */
export const FORBIDDEN_PATHS = [
  '/etc', '/root', '/boot', '/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64',
  '/proc', '/sys', '/dev', '/run', '/var/lib', '/var/log', '/var/run', '/snap',
  '/lost+found', '/opt/horeki/app', '/opt/horeki/data', '/home/horeki'
];

/** True when `child` is `parent` or lives underneath it (both absolute, normalised). */
export function isSubPath(parent, child) {
  if (parent === '/') return child.startsWith('/');
  return child === parent || child.startsWith(parent.endsWith('/') ? parent : `${parent}/`);
}

const fail = (error, extra = {}) => ({ ok: false, error, ...extra });

/**
 * Validate + sanitise a directory a user typed in the panel.
 *
 * Guarantees for a returned `{ ok: true }` result:
 *  - `path` is absolute, normalised, has no trailing slash, no `.`/`..` segment
 *  - `path` is not `/`, not a system path, not the panel's own directory
 *  - `path` is inside one of `allowedRoots`
 *
 * Traversal tricks that are rejected: `../../etc`, `/var/www/../../etc`,
 * `//etc`, `/var/www/%2e%2e/etc` (decoded before this is called), embedded
 * NUL/newlines, backslashes, and Windows-style relative paths.
 */
export function sanitizeSftpPath(input, options = {}) {
  const allowedRoots = (Array.isArray(options.allowedRoots) && options.allowedRoots.length
    ? options.allowedRoots
    : DEFAULT_ALLOWED_ROOTS
  ).map((r) => (r.length > 1 ? r.replace(/\/+$/, '') : r));

  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) return fail('Target directory is required');
  if (raw.length > 255) return fail('Target directory is too long (max 255 characters)');
  if (/[\u0000-\u001f\u007f]/.test(raw)) return fail('Target directory contains control characters');
  if (raw.includes('\\')) return fail('Use forward slashes (/) in the target directory');
  if (!raw.startsWith('/')) return fail('Target directory must be an absolute path, e.g. /var/www/site');

  const segments = raw.split('/').filter((seg) => seg !== '' && seg !== '.');
  if (segments.includes('..')) {
    return fail('Directory traversal ("..") is not allowed');
  }
  if (segments.length === 0) return fail('Refusing to assign the filesystem root (/)');

  const normalized = path.posix.normalize(`/${segments.join('/')}`);
  if (normalized === '/' || normalized === '.') {
    return fail('Refusing to assign the filesystem root (/)');
  }
  // `path.posix.normalize` resolves anything we already rejected; belt and braces.
  if (normalized.split('/').includes('..')) {
    return fail('Directory traversal ("..") is not allowed');
  }

  for (const forbidden of FORBIDDEN_PATHS) {
    if (isSubPath(forbidden, normalized)) {
      return fail(`${normalized} is a system path and cannot be assigned to an SFTP account`);
    }
  }

  const root = allowedRoots.find((candidate) => isSubPath(candidate, normalized));
  if (!root) {
    return fail(
      `${normalized} is outside the allowed SFTP roots (${allowedRoots.join(', ')})`,
      { allowedRoots }
    );
  }

  return {
    ok: true,
    path: normalized,
    root,
    relative: normalized.slice(root.length).replace(/^\/+/, ''),
    allowedRoots
  };
}

/**
 * Second line of defence: after `fs.realpath()` a symlink could have led the
 * path out of the allowed roots. Called by the server once the directory exists.
 */
export function checkRealPathContained(realPath, options = {}) {
  const allowedRoots = Array.isArray(options.allowedRoots) && options.allowedRoots.length
    ? options.allowedRoots
    : DEFAULT_ALLOWED_ROOTS;
  const resolved = path.posix.resolve('/', String(realPath || ''));
  for (const forbidden of FORBIDDEN_PATHS) {
    if (isSubPath(forbidden, resolved)) {
      return fail(`${resolved} resolves into a system path and cannot be used`);
    }
  }
  if (!allowedRoots.some((root) => isSubPath(root, resolved))) {
    return fail(`${resolved} resolves outside the allowed SFTP roots (symlink escape?)`);
  }
  return { ok: true, path: resolved };
}

/* ─────────────────────────── provisioning plan ──────────────────────────── */

/**
 * Describes the ownership/modes that make a permission level real on disk.
 *
 * read-write → the SFTP user *owns* the tree (dirs 2775, files 0664) so it can
 *              upload/edit; group is the web server group so nginx/PHP can read.
 * read-only  → root owns the tree (dirs 0755, files 0644); the SFTP user is not
 *              the owner, so it cannot write *and* cannot chmod its way out.
 *
 * Both keep the account on `/usr/sbin/nologin`; SFTP still works because OpenSSH
 * serves it through the `internal-sftp` subsystem and never asks for a shell.
 */
export function permissionProfile(mode, { owner, webGroup }) {
  if (mode === 'read-only') {
    return {
      mode: 'read-only',
      chown: { owner: 'root', group: webGroup, recursive: false },
      chmod: { dirs: '0755', files: '0644', expression: 'u+rwX,go+rX,go-w' },
      revokeOwner: owner, // if the tree is owned by this user, hand it back to root
      expectWritable: false,
      sftpWritable: false
    };
  }
  return {
    mode: 'read-write',
    chown: { owner, group: webGroup, recursive: true },
    chmod: { dirs: '2775', files: '0664', expression: 'u+rwX,g+rwX,o+rX' },
    revokeOwner: null,
    expectWritable: true,
    sftpWritable: true
  };
}

/* ─────────────────────────── connection details ──────────────────────────── */

const PRIVATE_IPV4 = [
  /^10\./,
  /^127\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./ // CGNAT 100.64.0.0/10
];

/** True for loopback / RFC1918 / link-local / CGNAT addresses. */
export function isPrivateAddress(ip) {
  const value = String(ip || '').trim();
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) return true;
  return PRIVATE_IPV4.some((rx) => rx.test(value));
}

/**
 * Builds the *honest* connection card shown in the panel.
 *
 * The panel must never imply `sftp://1.2.3.4:22` when the server only has a
 * bridge address (a container behind NAT is exactly that case). `reachable` is
 * false for private/loopback hosts, and `notes` explains what to do instead —
 * an SSH tunnel, a port-forward, or a LAN route.
 */
export function buildConnectionInfo({
  host,
  port = 22,
  username,
  directory,
  mode = 'read-write',
  sshdActive = null,
  sftpSubsystem = null,
  ftpAvailable = false
}) {
  const address = String(host || '').trim() || 'unknown';
  const sshPort = Number(port) || 22;
  const privateHost = isPrivateAddress(address);
  const permission = describePermissionMode(mode);

  const notes = [];
  if (address === 'unknown') {
    notes.push('No address detected yet — open Overview once so the panel can read the server IPs.');
  } else if (privateHost) {
    notes.push(
      `${address} is a private/bridge address. It is reachable from your LAN and from the underlying host, ` +
        'but not from the public internet. Use an SSH tunnel or a forwarded port if you are off-site.'
    );
  }
  if (sshdActive === false) {
    notes.push('sshd is not active on this server — start it with: sudo systemctl enable --now ssh');
  }
  if (sftpSubsystem === false) {
    notes.push('No configured SFTP subsystem was found in sshd_config — SFTP logins will fail until it is enabled.');
  }
  if (!ftpAvailable) {
    notes.push('FTP (vsftpd) is not installed. Connections use SFTP over SSH, not plain FTP.');
  }

  return {
    protocol: 'SFTP',
    transport: 'SSH',
    host: address,
    port: sshPort,
    username: username ?? '',
    directory: directory ?? '',
    permission: permission.value,
    permissionLabel: permission.label,
    reachable: address !== 'unknown' && !privateHost,
    privateHost,
    sshdActive,
    sftpSubsystem,
    ftpAvailable,
    shell: '/usr/sbin/nologin',
    command: username ? `sftp -P ${sshPort} ${username}@${address}` : `sftp -P ${sshPort} user@${address}`,
    url: `sftp://${username || 'user'}@${address}:${sshPort}${directory || ''}`,
    notes,
    clientFields: [
      { key: 'Protocol', value: 'SFTP (SSH File Transfer Protocol)' },
      { key: 'Host', value: address },
      { key: 'Port', value: String(sshPort) },
      { key: 'Logon type', value: 'Normal (password)' },
      { key: 'Username', value: username || '—' },
      { key: 'Remote / home path', value: directory || '—' },
      { key: 'Permissions', value: permission.label }
    ]
  };
}

/**
 * Merges stored records with live system facts so the UI never shows a stale
 * protocol/port. Old records (created before permissions existed) are upgraded
 * in place to `read-write`, which is what they effectively had.
 */
export function decorateFtpUsers(users, { host, port, sshdActive, sftpSubsystem, ftpAvailable }) {
  return (Array.isArray(users) ? users : []).map((user) => {
    const mode = normalizePermissionMode(user.permission) ?? 'read-write';
    return {
      ...user,
      permission: mode,
      permissionLabel: describePermissionMode(mode).label,
      protocol: 'SFTP',
      port: Number(port) || 22,
      host,
      shell: '/usr/sbin/nologin',
      connection: buildConnectionInfo({
        host,
        port: Number(port) || 22,
        username: user.username,
        directory: user.directory,
        mode,
        sshdActive,
        sftpSubsystem,
        ftpAvailable
      })
    };
  });
}

/* ───────────────────────────── runtime paths ─────────────────────────────── */

/**
 * Where the panel keeps its data, in one place so the API, `deploy/horeki` and
 * the installers cannot drift apart.
 *
 * `npm run state:path` prints it as JSON (see deploy/horeki), which is how the
 * CLI learns the directory without duplicating this logic in bash.
 *
 *   HOREKI_DATA_DIR   full override (also what systemd sets)
 *   HOREKI_APP_HOME   defaults to /opt/horeki
 */
export function resolveRuntimePaths(env = process.env) {
  const appHome = String(env.HOREKI_APP_HOME || '/opt/horeki').replace(/\/+$/, '') || '/opt/horeki';
  const appDir = String(env.HOREKI_APP_DIR || `${appHome}/app`).replace(/\/+$/, '');
  const dataDir = String(env.HOREKI_DATA_DIR || `${appHome}/data`).replace(/\/+$/, '');
  return {
    appHome,
    appDir,
    dataDir,
    stateFile: `${dataDir}/state.json`,
    backupDir: `${dataDir}/backups`,
    configFile: env.HOREKI_CONFIG || '/etc/horeki.conf',
    apiEnvFile: env.HOREKI_API_ENV || '/etc/horeki/api.env'
  };
}
