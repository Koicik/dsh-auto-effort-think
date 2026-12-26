/**
 * Local-first reasoning effort policy for `dsh-auto-effort-think`.
 *
 * No external judge call: difficulty is classified by local rules over the
 * cached latest user text, then clamped to the model's declared vocabulary.
 * Every level this module may return is one the model advertised; an empty
 * vocabulary leaves the request untouched.
 *
 * @module dsh-auto-effort-think/policy
 */

export const AUTO = 'auto';

/** Selector label for the appended `auto` mask. */
const EFFORT_NAMES = { auto: 'Auto' };

/** Escalation-ordered effort ids every vocabulary is drawn from. */
const ORDER = ['off', 'low', 'medium', 'high', 'xhigh', 'max'];

/** Signals that point to a hard, multi-factor task. */
const XHIGH_PATTERNS = [
  /架构/, /方案/, /权衡/, /利弊/, /根因/, /泄漏/, /死锁/, /并发/, /选型/, /多方案/, /取舍/, /瓶颈/, /重新设计/, /改造/, /可行性/,
  /architecture/i, /design/i, /trade-?off/i, /root.?cause/i, /leak/i, /deadlock/i, /concurrency/i, /bottleneck/i, /feasibility/i, /selection/i, /redesign/i,
];

/** Signals that point to an analysis / debugging / coding task. */
const HIGH_PATTERNS = [
  /为什么/, /原因/, /分析/, /报错/, /原理/, /代码/, /实现/, /重构/, /对比/, /区别/, /配置/, /调试/, /优化/, /排查/, /异常/, /怎么回事/, /堆栈/, /跑不通/, /帮我看/, /解释/, /哪个好/, /崩/,
  /why/i, /reason/i, /analy[sz]e/i, /error/i, /bug/i, /code/i, /implement/i, /refactor/i, /compare/i, /difference/i, /debug/i, /config/i, /optimize/i, /exception/i, /issue/i, /problem/i, /explain/i, /crash/i, /stack/i,
];

/** Escalation index of a level, or `-1` when it is not a depth level. */
function rankOf(level) {
  return ORDER.indexOf(level);
}

/**
 * Depth levels of one vocabulary, `auto`/`off` excluded, in escalation order.
 * @param {readonly object[]|string[]|undefined} efforts
 * @returns {string[]}
 */
export function depthLevels(efforts) {
  if (!Array.isArray(efforts)) return [];
  return efforts
    .map((e) => (e !== null && typeof e === 'object' ? e.id : e))
    .filter((id) => typeof id === 'string' && id !== AUTO && id !== 'off')
    .sort((a, b) => {
      const ra = rankOf(a);
      const rb = rankOf(b);
      return (ra < 0 ? Number.MAX_SAFE_INTEGER : ra) - (rb < 0 ? Number.MAX_SAFE_INTEGER : rb);
    });
}

/**
 * Append the `auto` UI mask AFTER the declared levels. The mask lets the host
 * validate an `auto` selection (its check runs before the adapter stream) and
 * lets the selector offer Auto; this plugin resolves it before the adapter sees it.
 * A model carrying no reasoning vocabulary is left untouched.
 * @param {unknown} info resolved model metadata
 * @returns {unknown} the same reference when no mask is needed
 */
export function withAutoEffort(info) {
  if (info === null || typeof info !== 'object') return info;
  const reasoning = info.reasoning;
  if (reasoning === null || typeof reasoning !== 'object') return info;
  const efforts = Array.isArray(reasoning.efforts) ? reasoning.efforts : [];
  if (efforts.length === 0) return info;
  if (efforts.some((e) => e !== null && typeof e === 'object' && e.id === AUTO)) return info;
  return {
    ...info,
    reasoning: { ...reasoning, efforts: [...efforts, { id: AUTO, name: EFFORT_NAMES[AUTO] }] },
  };
}

/**
 * Clamp one level onto a declared vocabulary. An unsupported pick resolves to
 * the nearest declared depth (tie prefers the stronger level).
 * @param {string|undefined} level
 * @param {readonly string[]} depths
 * @param {string|undefined} whenEmpty used when the vocabulary has no depth
 * @returns {string|undefined}
 */
export function clampEffort(level, depths, whenEmpty) {
  if (depths.length === 0) return whenEmpty;
  if (typeof level === 'string' && depths.includes(level)) return level;
  const wanted = rankOf(level);
  if (wanted < 0) return depths[0];
  let best = depths[0];
  let bestDist = Number.POSITIVE_INFINITY;
  for (const candidate of depths) {
    const d = Math.abs(rankOf(candidate) - wanted);
    if (d <= bestDist) {
      bestDist = d;
      best = candidate;
    }
  }
  return best;
}

/**
 * Classify one user text into `low` | `high` | `xhigh` with local rules.
 *
 * `xhigh` is reserved for explicit architecture / root-cause / concurrency
 * signals; a long but simple message never climbs past `high` on length alone.
 * Code blocks and inline code are stripped before matching: variable names
 * and English words pasted in a snippet must not count as task intent.
 * @param {string|undefined} text
 * @returns {'low'|'high'|'xhigh'}
 */
export function ruleLevel(text) {
  const t = stripCode(typeof text === 'string' ? text : '');
  const len = t.trim().length;
  if (XHIGH_PATTERNS.some((re) => re.test(t))) return 'xhigh';
  if (HIGH_PATTERNS.some((re) => re.test(t)) || len >= 200) return 'high';
  return 'low';
}

/** Fenced code blocks and inline code carry no natural-language intent. */
const FENCED_CODE = /```[\s\S]*?```/g;
const INLINE_CODE = /`[^`]*`/g;

function stripCode(text) {
  return text.replace(FENCED_CODE, ' ').replace(INLINE_CODE, ' ');
}

/** Short follow-up that leans on the previous turn rather than stating a task. */
const FOLLOWUP_PATTERNS = [
  /继续/, /接着/, /然后/, /同上/, /再来/, /往下/, /补充一下/, /按你/, /你刚才/, /刚才说/, /按上面/, /上面说/, /如上/, /接着说/,
  /continue/i, /then/i, /again/i, /follow\s?up/i,
];

/**
 * Whether one short text is a bare follow-up that inherits the previous turn's
 * context; such a message states no task of its own and must not be parked at low.
 * @param {string} text
 * @returns {boolean}
 */
export function isFollowup(text) {
  const t = typeof text === 'string' ? text.trim() : '';
  if (t === '' || t.length > 20) return false;
  return FOLLOWUP_PATTERNS.some((re) => re.test(t));
}

/**
 * Decide the effort one request should carry.
 *
 * Rules in order:
 * 1. Cheap host-owned call (title / compaction / auto-review) -> aux level.
 * 2. Subagent call -> inherit (leave alone).
 * 3. Explicit user pick -> pass through untouched.
 * 4. `auto` / unset -> local rule classification, clamped to the vocabulary.
 *
 * @param {object} input
 * @param {string} [input.requested] selection's effort
 * @param {string} [input.purpose] LLM request purpose
 * @param {boolean} [input.isSubagent]
 * @param {readonly object[]|string[]} [input.efforts] declared vocabulary
 * @param {string} [input.defaultEffort] route/model default
 * @param {string} [input.text] cached latest user text
 * @param {object} cfg normalized plugin config
 * @returns {string|undefined} level to send, or undefined to leave the request alone
 */
export function resolveCallEffort({ requested, purpose, isSubagent, efforts, defaultEffort, text }, cfg) {
  const depths = depthLevels(efforts);
  if (depths.length === 0) return undefined;

  const fallback = defaultEffort && depths.includes(defaultEffort)
    ? defaultEffort
    : depths[depths.length - 1];

  if (cfg.auxDowngrade !== false
    && typeof purpose === 'string'
    && Array.isArray(cfg.auxPurposes)
    && cfg.auxPurposes.includes(purpose)) {
    return clampEffort(cfg.auxLevel, depths);
  }

  if (isSubagent === true) return undefined;
  // An explicit user pick passes through untouched; an unset selection also
  // leaves the adapter's own default in place. Only an `auto` selection is
  // resolved by the local rules.
  if (requested !== AUTO) return undefined;

  // No cached user text yet (first beat of a turn, event arrives after the
  // facade opens): do not default to the cheapest depth, keep the route default.
  if (text === undefined) return fallback;
  // A bare follow-up leans on the previous turn; keep the route default rather
  // than parking it at the cheapest depth.
  if (isFollowup(text)) return fallback;
  return clampEffort(ruleLevel(text), depths, fallback);
}
