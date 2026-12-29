/**
 * In-memory decision statistics for the settings panel.
 *
 * The panel lives in the renderer and cannot read the host's files or memory,
 * so the only way it can show what the policy just decided is for the host to
 * answer a question about it. This module keeps that answer cheap: a bounded
 * ring of recent decisions plus two counters, all discarded on restart, which
 * is what "最近决策" means — the shared `/api` route in `index.js` serves it.
 *
 * Nothing here touches disk or the model request; it only counts what the
 * translate hook already computed.
 * @module dsh-auto-effort-think/stats
 */

/** Level reported when a request was left untouched (adapter default kept). */
const KEPT = '(未改动)';

/**
 * @param {object} [options]
 * @param {number} [options.limit] how many recent decisions to keep
 * @returns {object} recorder plus the snapshot the panel reads
 */
export function createStats({ limit = 20 } = {}) {
  const startedAt = new Date().toISOString();
  const levels = Object.create(null);
  const routes = Object.create(null);
  const recent = [];
  let total = 0;
  let lastAt = null;

  /** One recorded decision; every field is already a plain value. */
  function record(entry) {
    const at = new Date().toISOString();
    const level = typeof entry.level === 'string' && entry.level !== '' ? entry.level : KEPT;
    const provider = String(entry.provider ?? '');
    const model = String(entry.model ?? '');
    const key = provider === '' || model === '' ? '(未知路由)' : `${provider}/${model}`;

    total += 1;
    lastAt = at;
    levels[level] = (levels[level] ?? 0) + 1;

    const route = routes[key] ?? (routes[key] = { total: 0, levels: Object.create(null) });
    route.total += 1;
    route.levels[level] = (route.levels[level] ?? 0) + 1;

    recent.push({
      at,
      route: key,
      purpose: typeof entry.purpose === 'string' && entry.purpose !== '' ? entry.purpose : '(agent)',
      requested: String(entry.requested ?? '-'),
      level,
      max: Number.isFinite(Number(entry.max)) ? Number(entry.max) : undefined,
      subagent: entry.subagent === true,
    });
    if (recent.length > limit) recent.splice(0, recent.length - limit);
  }

  /** The payload the panel reads; plain JSON, newest decision first. */
  function snapshot() {
    const routeList = Object.keys(routes)
      .map((key) => ({ key, total: routes[key].total, levels: { ...routes[key].levels } }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 8);
    return {
      startedAt,
      lastAt,
      total,
      levels: { ...levels },
      routes: routeList,
      recent: [...recent].reverse(),
    };
  }

  return { record, snapshot };
}
