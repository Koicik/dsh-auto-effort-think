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

import { bucketShift } from './learner.js';

/** Selector label for the appended `auto` mask. */
const EFFORT_NAMES = { auto: 'Auto' };

/** Escalation-ordered effort ids every vocabulary is drawn from. */
const ORDER = ['off', 'low', 'medium', 'high', 'xhigh', 'max'];

/**
 * A request allowed to write this few tokens cannot afford thinking: the
 * reasoning would consume the entire output budget and the reply would come
 * back empty. Strata logs exactly this as
 * `thinking capped at 8 of max_tokens 16 ... has no answer`.
 */
export const TINY_MAX_TOKENS = 64;

/** Cheapest safe level for a call whose output budget cannot absorb thinking. */
function acceptTiny(canOff, depths) {
  return canOff ? 'off' : clampEffort('low', depths);
}

/**
 * Signals that point to a hard, multi-factor task.
 *
 * Bare `方案` is deliberately absent: it fires on writing requests that merely
 * mention the word ("帮我写个培训方案") and pushed them to the most expensive
 * level. Real architecture work carries `架构` / `选型` / `取舍` / `瓶颈` as well,
 * so the removal costs no genuine escalation.
 */
const XHIGH_PATTERNS = [
  /架构/, /权衡/, /利弊/, /根因/, /泄漏/, /死锁/, /并发/, /选型/, /多方案/, /取舍/, /瓶颈/, /重新设计/, /改造/, /可行性/,
  /\barchitecture\b/i, /\bdesign\b/i, /\btrade-?off\b/i, /\broot.?cause\b/i, /\bleak\b/i, /\bdeadlock\b/i, /\bconcurrency\b/i, /\bbottleneck\b/i, /\bfeasibility\b/i, /\bselection\b/i, /\bredesign\b/i,
];

/**
 * Signals that point to a task which must not run without thinking: on this
 * local stack a short coding request at `low` came back with an empty body
 * (the code was written inside the thinking block and then clipped), so any
 * code intent is floored at `high` regardless of length.
 */
const CODE_PATTERNS = [
  /函数/, /脚本/, /单元测试/, /测试用例/, /正则/, /算法/, /手写/, /写一个/, /写个/, /写段/, /写一下/, /代码/, /实现/,
  /\bfunction\b/i, /\bscript\b/i, /\bunit tests?\b/i, /\bregex\b/i, /\balgorithm\b/i, /\bwrite (?:a|an|some)\b/i,
];

/**
 * Signals that point to an analysis / debugging / coding task.
 *
 * The second group covers code-shape complaints that state a refactor without
 * naming the word: "这段 if 嵌套太深了怎么调整" carries no `重构` / `代码`, so it
 * used to fall to `low` and the model answered structure questions without
 * thinking. Each of these names a code seam, not a general topic.
 */
const HIGH_PATTERNS = [
  /为什么/, /原因/, /分析/, /报错/, /原理/, /代码/, /实现/, /重构/, /对比/, /区别/, /配置/, /调试/, /优化/, /排查/, /异常/, /怎么回事/, /堆栈/, /跑不通/, /帮我看/, /解释/, /哪个好/, /崩/,
  /嵌套/, /循环依赖/, /职责太/, /抽成/, /重复逻辑/, /重复代码/, /可读性/, /参数太多/, /静态方法/, /初始化顺序/, /回调/, /日志打印/, /配置读取/, /异常转换/, /返回值结构/, /单例/, /微服务/, /拆成/, /拆分/, /怎么拆/, /能不能拆/, /怎么合并/, /怎么统一/, /太碎/, /缓存层/, /重复的/,
  /\bwhy\b/i, /\breason\b/i, /\banaly[sz]e\b/i, /\berror\b/i, /\bbug\b/i, /\bcode\b/i, /\bimplement\b/i, /\brefactor\b/i, /\bcompare\b/i, /\bdifference\b/i, /\bdebug\b/i, /\bconfig\b/i, /\boptimize\b/i, /\bexception\b/i, /\bissue\b/i, /\bproblem\b/i, /\bexplain\b/i, /\bcrash\b/i, /\bstack\b/i,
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
 * Classify one user text into `off` | `low` | `high` | `xhigh` with local rules.
 *
 * `off` is reserved for bare social acknowledgements (`你好` / `谢谢` / `收到`):
 * they state no task, so paying for a thinking pass is pure latency. `xhigh` is
 * reserved for explicit architecture / root-cause / concurrency signals; a long
 * but simple message never climbs past `high` on length alone. Code intent is
 * floored at `high` — see `CODE_PATTERNS`. Code blocks and inline code are
 * stripped before matching: variable names and English words pasted in a
 * snippet must not count as task intent.
 * @param {string|undefined} text
 * @returns {'off'|'low'|'high'|'xhigh'}
 */
export function ruleLevel(text) {
  const t = stripCode(typeof text === 'string' ? text : '');
  const len = t.trim().length;
  if (isTrivial(t)) return 'off';
  if (XHIGH_PATTERNS.some((re) => re.test(t))) return 'xhigh';
  if (CODE_PATTERNS.some((re) => re.test(t)) || HIGH_PATTERNS.some((re) => re.test(t)) || len >= 200) return 'high';
  return 'low';
}

/** Bare social acknowledgement: no task, no thinking. */
const TRIVIAL_PATTERNS = [
  /^(?:你好|您好|在吗|在不在|谢谢|多谢|感谢|收到|好的|好|嗯+|哦+|啊+|哈+|hey|hi|hello|thanks?|thank you|ok|okay|got it)[\s!！。.~～,，、?？呀呢哈啦哇呗]*$/i,
];

/**
 * Whether one text is a bare social acknowledgement that needs no thinking.
 * @param {string} text
 * @returns {boolean}
 */
export function isTrivial(text) {
  const t = typeof text === 'string' ? text.trim() : '';
  if (t === '' || t.length > 12) return false;
  return TRIVIAL_PATTERNS.some((re) => re.test(t));
}

/** Fenced code blocks and inline code carry no natural-language intent. */
const FENCED_CODE = /```[\s\S]*?```/g;
const INLINE_CODE = /`[^`]*`/g;

function stripCode(text) {
  return text.replace(FENCED_CODE, ' ').replace(INLINE_CODE, ' ');
}

/**
 * Whether one text carries fenced or inline code. Code is stripped before rule
 * matching, so the caller needs the same test to tell "text about code" from
 * "code pasted in" without re-declaring the patterns.
 * @param {string} text
 * @returns {boolean}
 */
export function hasCode(text) {
  const t = typeof text === 'string' ? text : '';
  return /```/.test(t) || /`[^`]+`/.test(t);
}

/** Short follow-up that leans on the previous turn rather than stating a task. */
const FOLLOWUP_PATTERNS = [
  /继续/, /接着/, /然后/, /同上/, /再来/, /往下/, /补充一下/, /按你/, /你刚才/, /刚才说/, /按上面/, /上面说/, /如上/, /接着说/,
  /continue/i, /then/i, /again/i, /follow\s?up/i, /go\s?on/i,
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
  if (!FOLLOWUP_PATTERNS.some((re) => re.test(t))) return false;
  // "继续写一个完整的脚本实现" opens with 继续 but states a task of its own. A
  // follow-up inherits the previous turn, so any task word disqualifies it and
  // the sentence is classified on its own merits instead of inheriting `low`.
  const body = stripCode(t);
  const taskWord = XHIGH_PATTERNS.some((re) => re.test(body))
    || CODE_PATTERNS.some((re) => re.test(body))
    || HIGH_PATTERNS.some((re) => re.test(body));
  return !taskWord;
}

/**
 * Classify one text into a rule level plus a learning bucket.
 * Buckets: `followup` (kept on the route default, not learned), `xhigh`,
 * `high`, `trivial` (bare acknowledgement), `plain`.
 * @param {string|undefined} text
 * @returns {{ level: string|undefined, bucket: string }}
 */
export function classify(text) {
  const t = typeof text === 'string' ? text : '';
  if (isFollowup(t)) return { level: undefined, bucket: 'followup' };
  const level = ruleLevel(t);
  const bucket = level === 'xhigh' ? 'xhigh' : level === 'high' ? 'high' : level === 'off' ? 'trivial' : 'plain';
  return { level, bucket };
}

/** Declared ids of one vocabulary, objects and plain strings alike. */
function idsOf(efforts) {
  if (!Array.isArray(efforts)) return [];
  return efforts
    .map((e) => (e !== null && typeof e === 'object' ? e.id : e))
    .filter((id) => typeof id === 'string');
}

/**
 * Aux level for a cheap host-owned call. `off` is passed through only when the
 * model declares it; otherwise it degrades to the cheapest declared depth.
 * @param {string|undefined} auxLevel
 * @param {readonly string[]} depths
 * @param {boolean} canOff
 * @returns {string|undefined}
 */
function auxLevelFor(auxLevel, depths, canOff) {
  if (auxLevel === 'off') return canOff ? 'off' : clampEffort('off', depths);
  return clampEffort(auxLevel, depths);
}

/**
 * Move a picked level up by `shift` slots within the declared depth order.
 * A non-positive shift or an unknown level is returned untouched.
 * @param {readonly string[]} depths ordered declared depths
 * @param {string} level current level
 * @param {number} shift upward slots
 * @returns {string}
 */
function shiftUp(depths, level, shift) {
  if (!(shift > 0)) return level;
  const idx = depths.indexOf(level);
  if (idx < 0) return level;
  return depths[Math.min(depths.length - 1, idx + shift)];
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
export function resolveCallEffort(input, cfg) {
  const { requested, purpose, isSubagent, efforts, defaultEffort, text, samples, maxTokens, provider, model } = input;
  const depths = depthLevels(efforts);
  if (depths.length === 0) return undefined;
  const canOff = idsOf(efforts).includes('off');

  // The route default is what unclassified calls fall back to (no cached text
  // yet, bare follow-up, subagent on auto). A declared default of `off` is not
  // a depth, and falling through to the strongest declared depth made every
  // follow-up pay for unbounded thinking, so prefer `high` when it exists.
  const fallback = defaultEffort && depths.includes(defaultEffort)
    ? defaultEffort
    : depths.includes('high')
      ? 'high'
      : depths[depths.length - 1];

  const chosen = decideLevel({ requested, purpose, isSubagent, efforts, text, samples, maxTokens, depths, canOff, fallback }, cfg);
  // A per-model bound applies to whatever the rules decided: a local model that
  // cannot use the extra depth should not be handed it, and a route the user
  // trusts with the strongest level should not be capped by a generic rule.
  return applyModelBounds(chosen, depths, provider, model, cfg);
}

/**
 * The level this call should carry before per-model bounds, or `undefined`
 * when the request must be left exactly as the caller wrote it.
 * @param {object} input resolved facts for one request
 * @param {object} cfg normalized plugin config
 * @returns {string|undefined}
 */
function decideLevel({ requested, purpose, isSubagent, efforts, text, samples, maxTokens, depths, canOff, fallback }, cfg) {
  // A request that may only write a handful of tokens cannot afford thinking:
  // the reasoning eats the whole output budget and the reply comes back empty
  // (Strata: `thinking capped at 8 of max_tokens 16 ... has no answer`).
  const maxOut = Number(maxTokens);
  if (Number.isFinite(maxOut) && maxOut > 0 && maxOut <= TINY_MAX_TOKENS) {
    return acceptTiny(canOff, depths);
  }

  if (cfg.auxDowngrade !== false
    && typeof purpose === 'string'
    && Array.isArray(cfg.auxPurposes)
    && cfg.auxPurposes.includes(purpose)) {
    return auxLevelFor(cfg.auxLevel, depths, canOff);
  }

  // A subagent that picked its own level keeps it. A subagent on `auto` is
  // resolved to the route default instead of being left unset: once the model
  // declares `off`, an unset level is spelled as "off" on the wire, which would
  // silently strip thinking from every subagent call.
  if (isSubagent === true) return requested === AUTO ? fallback : undefined;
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

  const { level: rule, bucket } = classify(text);
  // A bare acknowledgement skips thinking entirely when the model allows it;
  // learning must not undo that (a re-sent "收到" is not a reason to think).
  if (rule === 'off') return canOff ? 'off' : clampEffort('low', depths, fallback);

  let shift = 0;
  if (cfg.learnEnabled !== false) {
    shift = bucketShift(samples, bucket, {
      minSamples: cfg.learnMinSamples,
      retryRatio: cfg.learnRetryRatio,
      maxShift: cfg.learnMaxShift,
    });
  }
  const base = clampEffort(rule, depths, fallback);
  return shiftUp(depths, base, shift);
}

/**
 * Match one `provider/model` rule pattern; `*` stands for any run of characters.
 * @param {string} pattern
 * @param {string} value
 * @returns {boolean}
 */
function globMatch(pattern, value) {
  if (typeof pattern !== 'string' || pattern === '') return false;
  if (pattern === '*') return true;
  if (!pattern.includes('*')) return pattern === value;
  const escaped = pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^\\s]*');
  return new RegExp(`^${escaped}$`).test(value);
}

/**
 * First level one rule list names for this route.
 * @param {unknown} rules `["provider/model=level", ...]`
 * @param {string} key `provider/model`
 * @returns {string|undefined}
 */
export function modelRuleLevel(rules, key) {
  if (!Array.isArray(rules) || typeof key !== 'string' || key === '/') return undefined;
  for (const rule of rules) {
    if (typeof rule !== 'string') continue;
    const at = rule.lastIndexOf('=');
    if (at <= 0) continue;
    const pattern = rule.slice(0, at).trim();
    const level = rule.slice(at + 1).trim();
    if (!isLevelName(level)) continue;
    if (globMatch(pattern, key)) return level;
  }
  return undefined;
}

/** Whether one name is a level this policy knows. */
function isLevelName(level) {
  return typeof level === 'string' && rankOf(level) >= 0;
}

/**
 * Keep one resolved level inside the bounds a model rule sets.
 *
 * A ceiling wins over a floor: when both name levels that cross, the cheaper
 * one applies — an over-eager rule must not spend more than the ceiling allows.
 * @param {string|undefined} level resolved level (`undefined` = leave alone)
 * @param {readonly string[]} depths declared depths
 * @param {string} [provider]
 * @param {string} [model]
 * @param {object} cfg normalized plugin config
 * @returns {string|undefined}
 */
export function applyModelBounds(level, depths, provider, model, cfg) {
  if (level === undefined || typeof level !== 'string') return level;
  if (depths.length === 0) return level;
  const key = `${String(provider ?? '')}/${String(model ?? '')}`;
  const cap = modelRuleLevel(cfg?.modelCaps, key);
  const floor = modelRuleLevel(cfg?.modelFloors, key);
  if (cap === undefined && floor === undefined) return level;

  const capLevel = cap === undefined ? undefined : clampEffort(cap, depths, depths[depths.length - 1]);
  const floorLevel = floor === undefined ? undefined : clampEffort(floor, depths, depths[0]);
  let out = level;
  if (capLevel !== undefined && rankOf(out) > rankOf(capLevel)) out = capLevel;
  if (floorLevel !== undefined && rankOf(out) < rankOf(floorLevel)) {
    out = capLevel !== undefined && rankOf(floorLevel) > rankOf(capLevel) ? capLevel : floorLevel;
  }
  return out;
}
