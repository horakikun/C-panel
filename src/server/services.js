/**
 * Systemd services the Software page may start, stop or restart.
 *
 * The page used to fake this with a `setTimeout`, so the UI claimed a service
 * had restarted when nothing had run. The names below are the only units the
 * API will ever act on — the frontend sends a key from this list, never a raw
 * unit name, so a request can never become an arbitrary `systemctl` call.
 */

/** key → the systemd unit(s) behind it. */
export const SERVICE_UNITS = {
  nginx: ['nginx'],
  'php-fpm': ['php8.3-fpm', 'php8.2-fpm', 'php8.1-fpm'],
  mysql: ['mysql', 'mariadb'],
  postgresql: ['postgresql'],
  redis: ['redis-server'],
  docker: ['docker'],
  postfix: ['postfix'],
  dovecot: ['dovecot'],
  fail2ban: ['fail2ban'],
  node: ['horeki-api'],
  supervisor: ['supervisor'],
  memcached: ['memcached'],
  cloudflared: ['cloudflared']
};

export const SERVICE_KEYS = Object.keys(SERVICE_UNITS);

/** `start` | `stop` | `restart` | `status` — nothing else reaches systemctl. */
export const SERVICE_ACTIONS = ['start', 'stop', 'restart', 'status'];

export function isServiceKey(key) {
  return Object.prototype.hasOwnProperty.call(SERVICE_UNITS, String(key));
}

export function unitsFor(key) {
  return isServiceKey(key) ? SERVICE_UNITS[String(key)].slice() : [];
}

/**
 * Which of a key's candidate units exists on this host. Units are alternatives
 * (`mysql` vs `mariadb`), so the first active one wins, then the first loaded.
 */
export function pickUnit(key, listings = []) {
  const units = unitsFor(key);
  if (units.length === 0) return null;
  const byName = new Map(listings.map((unit) => [String(unit.unit || '').replace(/\.service$/, ''), unit]));
  const active = units.find((unit) => byName.get(unit)?.activeState === 'active');
  if (active) return active;
  const present = units.find((unit) => {
    const state = byName.get(unit)?.loadState;
    return state === 'loaded' || state === 'masked' || state === 'not-found';
  });
  if (present) return present;
  // Nothing reported at all: fall back to the packaged name for this release so
  // the UI can still say "not installed" instead of hiding the row.
  return units[0] ?? null;
}

/** Parse one `systemctl` line: "nginx.service loaded active running A high performance web server". */
export function parseUnitLine(line) {
  const parts = String(line || '').trim().split(/\s+/);
  if (parts.length < 4) return null;
  const [unit, loadState, activeState, subState, ...rest] = parts;
  if (!unit.includes('.')) return null;
  return {
    unit: unit.replace(/\.service$/, ''),
    loadState,
    activeState,
    subState,
    description: rest.join(' ').trim() || null
  };
}

/** Map `systemctl list-units` output to units, ignoring footer noise. */
export function parseUnitList(output) {
  const units = [];
  for (const raw of String(output || '').split('\n')) {
    const line = raw.replace(/^[●*\s]+/, '').trim();
    if (!/^[a-z0-9@._:-]+\.service\s/i.test(line)) continue;
    const parsed = parseUnitLine(line);
    if (parsed && parsed.loadState !== 'not-found') units.push(parsed);
  }
  return units;
}

/** A short, honest status line for the UI. */
export function describeUnitState(unit) {
  if (!unit) return { status: 'not-installed', label: 'Not installed', tone: 'neutral' };
  if (unit.activeState === 'active') return { status: 'running', label: 'Running', tone: 'ok' };
  if (unit.loadState === 'masked') return { status: 'masked', label: 'Masked', tone: 'bad' };
  if (unit.activeState === 'failed') return { status: 'failed', label: 'Failed', tone: 'bad' };
  if (unit.activeState === 'inactive') return { status: 'stopped', label: 'Stopped', tone: 'neutral' };
  return { status: 'unknown', label: unit.activeState || 'Unknown', tone: 'neutral' };
}

/** Build the argv for an action — argv only, no shell, no interpolation. */
export function buildServiceCommand(action, unit, { sudo = false } = {}) {
  if (!SERVICE_ACTIONS.includes(action)) return { ok: false, error: `Unsupported action "${action}"` };
  if (typeof unit !== 'string') return { ok: false, error: 'A unit name must be a string' };
  const name = unit;
  if (!/^[a-z0-9@._:-]{1,128}$/i.test(name)) return { ok: false, error: `"${name}" is not a valid unit name` };
  const full = name.endsWith('.service') ? name : `${name}.service`;
  if (action === 'status') return { ok: true, cmd: 'systemctl', args: ['is-active', full] };
  return sudo
    ? { ok: true, cmd: 'sudo', args: ['-n', 'systemctl', action, full] }
    : { ok: true, cmd: 'systemctl', args: [action, full] };
}
