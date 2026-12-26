/**
 * Local-first sample store for `dsh-auto-effort-think`.
 *
 * All samples stay on this machine under the profile data directory; nothing is
 * uploaded. The file is a bounded rolling JSON log. A corrupt or missing file
 * degrades to an empty sample set rather than breaking the turn.
 *
 * @module dsh-auto-effort-think/learn-store
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** Durable sample file name, sibling to the debug trace log. */
export const LEARN_FILE = 'auto-effort-think-learn.json';

/** Resolve the sample file path from the active DSH home/profile. */
export function learnPath() {
  const home = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME !== ''
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh');
  const profile = typeof process.env.DSH_PROFILE === 'string' && process.env.DSH_PROFILE !== ''
    ? process.env.DSH_PROFILE
    : 'desktop';
  return join(home, 'profiles', profile, 'data', LEARN_FILE);
}

/**
 * Read the stored samples. Never throws: a missing/corrupt file yields [].
 * @param {number} maxSamples rolling capacity
 * @returns {{ samples: Array<object> }}
 */
export function loadSamples(maxSamples) {
  try {
    const parsed = JSON.parse(readFileSync(learnPath(), 'utf8'));
    if (parsed === null || typeof parsed !== 'object' || !Array.isArray(parsed.samples)) {
      return { samples: [] };
    }
    return { samples: parsed.samples.slice(-Math.max(0, maxSamples)) };
  } catch {
    return { samples: [] };
  }
}

/**
 * Persist the sample list, trimmed to the rolling capacity.
 * @param {Array<object>} samples
 * @param {number} maxSamples
 */
export function persistSamples(samples, maxSamples) {
  const trimmed = (Array.isArray(samples) ? samples : []).slice(-Math.max(0, maxSamples));
  try {
    const path = learnPath();
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ v: 1, samples: trimmed }));
  } catch {
    /* a learning write must never break the turn */
  }
}

/** Erase all locally learned samples. */
export function resetSamples() {
  try {
    const path = learnPath();
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ v: 1, samples: [] }));
  } catch {
    /* ignore */
  }
}
