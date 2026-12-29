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
  auxPurposes: ['session-title', 'compaction', 'auto-review', 'timeline-report', 'translation'],
  auxLevel: 'off',
  trace: false,
  learnEnabled: true,
  learnMinSamples: 20,
  learnRetryRatio: 0.35,
  learnMaxShift: 1,
  learnMaxSamples: 500,
  repairToolCalls: true,
  modelCaps: [],
  modelFloors: [],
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
  /** Whether local preference learning is active. */
  learnEnabled: z.boolean().default(DEFAULT_CONFIG.learnEnabled).volatile(),
  /** Samples in one bucket before learning activates. */
  learnMinSamples: z.number().step(1).min(0).default(DEFAULT_CONFIG.learnMinSamples).volatile(),
  /** Retry share in a bucket that triggers an upward shift. */
  learnRetryRatio: z.number().min(0).max(1).default(DEFAULT_CONFIG.learnRetryRatio).volatile(),
  /** Cap on the learning upward shift, in levels. */
  learnMaxShift: z.number().step(1).min(0).max(3).default(DEFAULT_CONFIG.learnMaxShift).volatile(),
  /** Rolling cap on stored local samples. */
  learnMaxSamples: z.number().step(1).min(0).default(DEFAULT_CONFIG.learnMaxSamples).volatile(),
  /** Recover tool calls a prompt-style provider leaves as plain `<tool_call>` text. */
  repairToolCalls: z.boolean().default(DEFAULT_CONFIG.repairToolCalls).volatile(),
  /** Per-route ceilings, `provider/model=level`; `*` matches any run of characters. */
  modelCaps: z.array(z.string()).default([...DEFAULT_CONFIG.modelCaps]).volatile(),
  /** Per-route floors, same syntax as `modelCaps`; a ceiling wins when both cross. */
  modelFloors: z.array(z.string()).default([...DEFAULT_CONFIG.modelFloors]).volatile(),
});

/** Normalize one plain (already unwrapped) config onto the defaults. */
export function normalizeConfig(plain) {
  const cfg = { ...DEFAULT_CONFIG, ...plain };
  cfg.auxPurposes = Array.isArray(cfg.auxPurposes)
    ? cfg.auxPurposes.map(String)
    : [...DEFAULT_CONFIG.auxPurposes];
  cfg.trace = cfg.trace === true;
  cfg.auxDowngrade = cfg.auxDowngrade !== false;
  cfg.learnEnabled = cfg.learnEnabled !== false;
  cfg.repairToolCalls = cfg.repairToolCalls !== false;
  cfg.modelCaps = normalizeRules(cfg.modelCaps);
  cfg.modelFloors = normalizeRules(cfg.modelFloors);
  const clampInt = (value, min, max, fallback) => {
    const n = Number.parseInt(value, 10);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  };
  cfg.learnMinSamples = clampInt(cfg.learnMinSamples, 0, 1000, DEFAULT_CONFIG.learnMinSamples);
  cfg.learnMaxShift = clampInt(cfg.learnMaxShift, 0, 3, DEFAULT_CONFIG.learnMaxShift);
  cfg.learnMaxSamples = clampInt(cfg.learnMaxSamples, 10, 10000, DEFAULT_CONFIG.learnMaxSamples);
  const ratio = Number(cfg.learnRetryRatio);
  cfg.learnRetryRatio = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : DEFAULT_CONFIG.learnRetryRatio;
  return cfg;
}

/** Keep only well-formed `pattern=level` entries; anything else is ignored. */
function normalizeRules(value) {
  if (!Array.isArray(value)) return [];
  const rules = [];
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const rule = entry.trim();
    const at = rule.lastIndexOf('=');
    if (at <= 0 || at === rule.length - 1) continue;
    rules.push(rule);
  }
  return rules;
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
