// /proc/sys/vm/drop_caches capability detection (unprivileged LXC safe).
import fs from 'node:fs/promises';
import { constants as FS } from 'node:fs';
import { execFileSync } from 'node:child_process';

const DROP_CACHES_PATH = '/proc/sys/vm/drop_caches';

let cachedState; // 'writable' | 'restricted' | 'missing'

export async function detectDropCaches({ force = false } = {}) {
  if (!force && cachedState) return cachedState;
  try {
    await fs.access(DROP_CACHES_PATH, FS.W_OK);
    cachedState = 'writable';
  } catch (err) {
    cachedState = err.code === 'ENOENT' ? 'missing' : 'restricted';
  }
  return cachedState;
}

const RESTRICTED_MSG = 'Restricted in unprivileged LXC — /proc/sys/vm/drop_caches is not writable.';

export async function dropPageCaches() {
  const state = await detectDropCaches();
  if (state !== 'writable') {
    return {
      ok: false,
      restricted: true,
      dropCaches: state,
      error: RESTRICTED_MSG,
      message: RESTRICTED_MSG,
    };
  }

  try {
    try {
      execFileSync('sync', [], { stdio: ['ignore', 'ignore', 'ignore'], timeout: 5000 });
    } catch { /* non-fatal */ }
    await fs.writeFile(DROP_CACHES_PATH, '3\n');
    cachedState = 'writable';
    return {
      ok: true,
      restricted: false,
      dropCaches: 'writable',
      message: 'Linux page-cache dropped successfully.',
    };
  } catch (err) {
    // Unprivileged LXC: permission bits may look writable, but kernel denies write.
    if (err.code === 'EACCES' || err.code === 'EPERM' || err.code === 'EROFS') {
      cachedState = 'restricted';
      return {
        ok: false,
        restricted: true,
        dropCaches: 'restricted',
        error: RESTRICTED_MSG,
        message: RESTRICTED_MSG,
      };
    }
    const msg = `drop_caches failed: ${err.message}`;
    return {
      ok: false,
      restricted: false,
      dropCaches: cachedState ?? 'unknown',
      error: msg,
      message: msg,
    };
  }
}
