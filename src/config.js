/**
 * The row config schema and the live-config reader for `dsh-auto-effort-think`.
 *
 * Every field is volatile: the plugin manager edits one row while the policy
 * must follow without remounting the adapter facade, so values arrive as
 * references and are re-read on `loader/volatile-update`.
 */
import z from '@deepseek-ai/schemastery';

/** Tunable defaults; mirror `cordis.patch.yml` and the reader below. */
export const DEFAULT_CONFIG = {
  enabled: true,
  auxDowngrade: true,
  auxPurposes: ['session-title', 'compaction', 'auto-review'],
  auxLevel: 'low',
  trace: false,
};

/**
 * The row's tuning surface, exposed to Settings as a live form.
 *
 * Every field is volatile: the running policy re-reads references on
 * `loader/volatile-update` without remounting the adapter facade.
 */
export const Config = z.object({
  /** Master switch for the whole auto-effort-think policy. */
  enabled: z.boolean().default(DEFAULT_CONFIG.enabled).volatile(),
  /** Downgrade cheap host-owned calls (title / compaction / review) to the aux level. */
  auxDowngrade: z.boolean().default(DEFAULT_CONFIG.auxDowngrade).volatile(),
  /** LLM request purposes that are host-owned cheap calls. */
  auxPurposes: z.array(z.string()).default([...DEFAULT_CONFIG.auxPurposes]).volatile(),
  /** Depth those cheap calls request. */
  auxLevel: z.string().default(DEFAULT_CONFIG.auxLevel).volatile(),
  /** Diagnostic stderr trace of each decision; off by default. */
  trace: z.boolean().default(DEFAULT_CONFIG.trace).volatile(),
});

/** Normalize one plain (already unwrapped) config onto the defaults. */
export function normalizeConfig(plain) {
  const cfg = { ...DEFAULT_CONFIG, ...plain };
  cfg.auxPurposes = Array.isArray(cfg.auxPurposes)
    ? cfg.auxPurposes.map(String)
    : [...DEFAULT_CONFIG.auxPurposes];
  cfg.trace = cfg.trace === true;
  cfg.auxDowngrade = cfg.auxDowngrade !== false;
  return cfg;
}

/** Whether one parsed config value is a volatile reference. */
function isVolatileRef(value) {
  return value !== null && typeof value === 'object' && typeof value.get === 'function' && !Array.isArray(value);
}

/**
 * Read the live policy config from the row's (possibly volatile) values.
 * @param {object} [rawConfig] this row's config.
 * @returns {object} a normalized plain config.
 */
export function readConfig(rawConfig) {
  const source = rawConfig !== null && typeof rawConfig === 'object' ? rawConfig : {};
  const plain = {};
  for (const key of Object.keys(DEFAULT_CONFIG)) {
    const value = source[key];
    const plainValue = isVolatileRef(value) ? value.get() : value;
    if (plainValue !== undefined) plain[key] = plainValue;
  }
  return normalizeConfig(plain);
}
