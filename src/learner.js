/**
 * Conservative local preference shift for `dsh-auto-effort-think`.
 *
 * DSH exposes no explicit thumbs-up/down feedback, so the only negative signal
 * observable locally is a retry: the user re-sends after a completed turn. A
 * bucket whose past samples are retried often leans too conservative, so we
 * shift it up by at most `maxShift`. The learner never shifts down: erring
 * cheaper is the riskier direction, and small samples must stay inert.
 *
 * This module is pure: pass the stored samples and the current bucket, get a
 * non-negative integer shift. It reads no state and writes no files.
 *
 * @module dsh-auto-effort-think/learner
 */

/**
 * Shift for one text bucket based on its retry history.
 *
 * @param {Array<object>} samples stored samples ({ bucket, outcome.retry })
 * @param {string} bucket current bucket id
 * @param {object} [opts]
 * @param {number} [opts.minSamples=20] samples in the bucket before learning activates
 * @param {number} [opts.retryRatio=0.35] retry share that triggers an upward shift
 * @param {number} [opts.maxShift=1] cap on the upward shift, in levels
 * @returns {number} non-negative shift, capped by `maxShift`
 */
export function bucketShift(samples, bucket, opts = {}) {
  const minSamples = Number.isFinite(opts.minSamples) ? opts.minSamples : 20;
  const retryRatio = Number.isFinite(opts.retryRatio) ? opts.retryRatio : 0.35;
  const maxShift = Number.isFinite(opts.maxShift) ? opts.maxShift : 1;

  if (!Array.isArray(samples) || typeof bucket !== 'string' || bucket === '') return 0;
  const group = samples.filter((s) => s && s.bucket === bucket);
  if (group.length < minSamples) return 0;

  const retries = group.filter((s) => s.outcome && s.outcome.retry === true).length;
  const ratio = retries / group.length;
  if (ratio >= retryRatio) return Math.max(0, Math.floor(maxShift));
  return 0;
}

/** Total stored sample count (for the settings display). */
export function sampleCount(samples) {
  return Array.isArray(samples) ? samples.length : 0;
}
