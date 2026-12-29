/**
 * Auto-effort matrix: does the local policy pick the level a human would?
 *
 * Two layers:
 *   1. a table of named cases with hand-written expectations (the semantics),
 *   2. a matrix over every combination of vocabulary x selection x text kind x
 *      purpose x subagent x output budget, asserting invariants (stay inside
 *      the vocabulary, never exceed the strongest declared depth, monotone
 *      under harder text).
 *
 * Expectations are derived here from the documented rules (policy.js header +
 * config defaults), never by asking the implementation what it would answer.
 *
 * Run: node test/policy-auto.test.mjs
 */
import { resolveCallEffort, ruleLevel, classify, isFollowup, isTrivial, withAutoEffort } from '../src/policy.js';

const ORDER = ['off', 'low', 'medium', 'high', 'xhigh', 'max'];
const rank = (i) => ORDER.indexOf(i);

/** Vocabularies this local stack can advertise. */
const VOCABS = {
  full: { efforts: ['off', 'low', 'high', 'xhigh'], depths: ['low', 'high', 'xhigh'] },
  noOff: { efforts: ['low', 'medium', 'high'], depths: ['low', 'medium', 'high'] },
  two: { efforts: ['low', 'high'], depths: ['low', 'high'] },
  objects: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], depths: ['low', 'high'] },
  none: { efforts: [], depths: [] },
};
const canOffOf = (v) => v.efforts.some((e) => (e && typeof e === 'object' ? e.id : e) === 'off');

const CFG = {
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
};

/** Documented fallback: declared default if it is a depth, else `high`, else the strongest. */
function fallbackOf(v, defaultEffort) {
  if (defaultEffort && v.depths.includes(defaultEffort)) return defaultEffort;
  if (v.depths.includes('high')) return 'high';
  return v.depths[v.depths.length - 1];
}

/** Nearest declared depth (tie prefers the stronger level). */
function clampV(level, v) {
  if (v.depths.includes(level)) return level;
  if (rank(level) < 0) return v.depths[0];
  let best = v.depths[0];
  let bestDist = Infinity;
  for (const c of v.depths) {
    const d = Math.abs(rank(c) - rank(level));
    if (d <= bestDist) { bestDist = d; best = c; }
  }
  return best;
}

/** Learning bucket for one text, mirroring the documented bucket names. */
function bucketOfLevel(level) {
  if (level === 'xhigh') return 'xhigh';
  if (level === 'high') return 'high';
  if (level === 'off') return 'trivial';
  return 'plain';
}

/** Upward shift the learner is allowed to add for one text. */
function learnShiftOf(text, cfg, samples) {
  if (cfg.learnEnabled === false || !Array.isArray(samples)) return 0;
  if (isFollowup(text)) return 0;
  const bucket = bucketOfLevel(ruleLevel(text));
  const group = samples.filter((s) => s && s.bucket === bucket);
  if (group.length < cfg.learnMinSamples) return 0;
  const retries = group.filter((s) => s.outcome && s.outcome.retry === true).length;
  return retries / group.length >= cfg.learnRetryRatio ? Math.max(0, Math.floor(cfg.learnMaxShift)) : 0;
}

/** The level the documented rules say one request must carry. */
function expected(inp, v, cfg) {
  const fallback = fallbackOf(v, inp.defaultEffort);
  if (v.depths.length === 0) return undefined;
  if (Number.isFinite(inp.maxTokens) && inp.maxTokens > 0 && inp.maxTokens <= 64) {
    return canOffOf(v) ? 'off' : clampV('low', v);
  }
  if (cfg.auxDowngrade !== false && cfg.auxPurposes.includes(inp.purpose)) {
    if (cfg.auxLevel === 'off') return canOffOf(v) ? 'off' : clampV('off', v);
    return clampV(cfg.auxLevel, v);
  }
  if (inp.isSubagent === true) return inp.requested === 'auto' ? fallback : undefined;
  if (inp.requested !== 'auto') return undefined;
  if (inp.text === undefined) return fallback;
  if (isFollowup(inp.text)) return fallback;
  const level = ruleLevel(inp.text);
  if (level === 'off') return canOffOf(v) ? 'off' : clampV('low', v);
  const base = clampV(level, v);
  const shift = learnShiftOf(inp.text, cfg, inp.samples);
  const idx = v.depths.indexOf(base);
  return v.depths[Math.min(v.depths.length - 1, idx + shift)];
}

const failures = [];
let cells = 0;

function check(label, inp, v, cfg = CFG) {
  const got = resolveCallEffort({ ...inp, efforts: v.efforts }, cfg);
  const want = expected(inp, v, cfg);
  cells += 1;
  if (got !== want) failures.push(`${label}: want ${want} got ${got}`);
  const allowed = new Set([...v.depths, 'off', undefined]);
  if (!allowed.has(got)) failures.push(`${label}: ${got} is outside the vocabulary`);
  if (got !== undefined && v.depths.length > 0 && rank(got) > Math.max(...v.depths.map(rank))) {
    failures.push(`${label}: ${got} exceeds the strongest declared depth`);
  }
  return got;
}

/* ------------------------------------------------------------------ *
 * 1. Named cases: the semantics a user would expect from "自动切档".
 * ------------------------------------------------------------------ */

const TEXTS = {
  hello: '你好',
  thanks: '收到',
  followup: '继续',
  shortPlain: '帮我把这句话换个说法。',
  code: '写个脚本，把日志按小时切分。',
  analysis: '这个接口为什么报错，帮我排查一下。',
  architect: '这个架构的瓶颈在哪，根因是什么？',
  longPlain: '这是一段很长的说明文字。'.repeat(40),
  codeBlock: '看下这个：\n```js\nconst x = 1;\n```\n这样可以吗？',
  question: 'DSH 的思考档位是怎么定的',
};

// trivial / follow-up classifiers are asserted directly: every level rule in
// resolveCallEffort depends on them.
if (!isTrivial('你好') || !isTrivial('收到！') || isTrivial('你好，帮我写个脚本') || isTrivial('这是一句普通的话')) {
  failures.push('isTrivial boundaries moved');
}
if (!isFollowup('继续') || !isFollowup('continue') || !isFollowup('同上') || isFollowup('把日志按小时切分')) {
  failures.push('isFollowup boundaries moved');
}
// A follow-up earns the route default only when it states nothing of its own:
// a short sentence that opens with 继续 but names a task is classified on its
// own task words instead of inheriting the previous turn's level.
if (isFollowup('继续写一个完整的脚本实现')) failures.push('a follow-up carrying task words must not inherit the route default');
if (!isFollowup('继续') || !isFollowup('照刚才的思路接着往下')) failures.push('a bare follow-up must still be recognised');

if (ruleLevel(TEXTS.hello) !== 'off') failures.push('hello must classify off');
if (ruleLevel(TEXTS.code) !== 'high') failures.push('code intent must floor at high');
if (ruleLevel(TEXTS.architect) !== 'xhigh') failures.push('architecture intent must be xhigh');
if (ruleLevel(TEXTS.shortPlain) !== 'low') failures.push('plain short text must be low');
if (ruleLevel(TEXTS.longPlain) !== 'high') failures.push('200+ chars must climb to high');
if (ruleLevel(TEXTS.codeBlock) !== 'low') failures.push('code inside fences must not count as intent');
if (classify(TEXTS.followup).bucket !== 'followup') failures.push('follow-up must not be learned');
if (classify(TEXTS.hello).bucket !== 'trivial') failures.push('acknowledgement must be the trivial bucket');
if (classify(TEXTS.architect).bucket !== 'xhigh') failures.push('architecture bucket moved');

// auto resolves by rule
check('auto/hello/full', { requested: 'auto', text: TEXTS.hello }, VOCABS.full);            // off
check('auto/hello/noOff', { requested: 'auto', text: TEXTS.hello }, VOCABS.noOff);          // low
check('auto/plain', { requested: 'auto', text: TEXTS.shortPlain }, VOCABS.full);            // low
check('auto/code', { requested: 'auto', text: TEXTS.code }, VOCABS.two);                    // high
check('auto/architect/noXhigh', { requested: 'auto', text: TEXTS.architect }, VOCABS.two);  // clamp to high
check('auto/past-200', { requested: 'auto', text: TEXTS.longPlain }, VOCABS.full);          // high
check('auto/followup', { requested: 'auto', text: TEXTS.followup }, VOCABS.full);           // fallback high
check('auto/no-text', { requested: 'auto', text: undefined }, VOCABS.full);                 // fallback high
check('auto/with-default-low', { requested: 'auto', text: TEXTS.followup, defaultEffort: 'low' }, VOCABS.full); // low

// explicit pick passes through untouched
check('explicit/low', { requested: 'low', text: TEXTS.architect }, VOCABS.full);            // undefined
check('explicit/high', { requested: 'high', text: TEXTS.hello }, VOCABS.full);              // undefined
check('unset', { requested: undefined, text: TEXTS.code }, VOCABS.full);                    // undefined

// tiny output budget wins over every other rule
check('tiny/16', { requested: 'auto', text: TEXTS.architect, maxTokens: 16 }, VOCABS.full);     // off
check('tiny/64', { requested: 'auto', text: TEXTS.architect, maxTokens: 64 }, VOCABS.full);     // off
check('tiny/65', { requested: 'auto', text: TEXTS.architect, maxTokens: 65 }, VOCABS.full);     // xhigh
check('tiny/16/noOff', { requested: 'auto', text: TEXTS.code, maxTokens: 16 }, VOCABS.noOff);   // low

// cheap host calls
check('aux/title', { requested: 'auto', purpose: 'session-title', text: TEXTS.architect }, VOCABS.full);   // off
check('aux/compaction', { requested: 'auto', purpose: 'compaction', text: TEXTS.code }, VOCABS.noOff);     // low
check('aux/other-purpose', { requested: 'auto', purpose: 'chat', text: TEXTS.code }, VOCABS.full);         // high
check('aux/disabled', { requested: 'auto', purpose: 'session-title', text: TEXTS.architect }, VOCABS.full, { ...CFG, auxDowngrade: false }); // xhigh
check('aux/custom-level', { requested: 'auto', purpose: 'session-title', text: TEXTS.architect }, VOCABS.two, { ...CFG, auxLevel: 'high' }); // high

// subagent: an explicit pick is inherited, auto falls back
check('sub/explicit', { requested: 'low', isSubagent: true, text: TEXTS.code }, VOCABS.full);   // undefined
check('sub/auto', { requested: 'auto', isSubagent: true, text: TEXTS.code }, VOCABS.full);      // fallback high
check('sub/unset', { requested: undefined, isSubagent: true }, VOCABS.full);                   // undefined
check('sub/auto/noHigh', { requested: 'auto', isSubagent: true }, VOCABS.noOff);               // fallback high

// learning: a retried bucket climbs one level, never above the top
const retried = Array.from({ length: 30 }, (_, i) => ({ bucket: 'plain', outcome: { retry: i % 2 === 0 } }));
const calm = Array.from({ length: 30 }, () => ({ bucket: 'plain', outcome: { retry: false } }));
check('learn/shift', { requested: 'auto', text: TEXTS.shortPlain, samples: retried }, VOCABS.two);       // high
check('learn/none', { requested: 'auto', text: TEXTS.shortPlain, samples: calm }, VOCABS.two);          // low
check('learn/top', { requested: 'auto', text: TEXTS.code, samples: retried }, VOCABS.two);              // high stays
check('learn/too-few', { requested: 'auto', text: TEXTS.shortPlain, samples: retried.slice(0, 5) }, VOCABS.two); // low
check('learn/disabled', { requested: 'auto', text: TEXTS.shortPlain, samples: retried }, VOCABS.two, { ...CFG, learnEnabled: false }); // low
check('learn/other-bucket', { requested: 'auto', text: TEXTS.analysis, samples: retried }, VOCABS.two); // high bucket, no samples there -> low? no: rule high

// no vocabulary at all: never touch the request
check('empty/vocab', { requested: 'auto', text: TEXTS.architect }, VOCABS.none);              // undefined
check('empty/vocab/object', { efforts: [] }, VOCABS.none);

// the auto mask is appended once, after the declared levels
{
  const info = { reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] } };
  const once = withAutoEffort(info);
  const twice = withAutoEffort(once);
  if (once.reasoning.efforts.length !== 3 || once.reasoning.efforts[2].id !== 'auto') failures.push('auto mask must append once');
  if (twice !== once) failures.push('auto mask must not append twice');
  const empty = { reasoning: { efforts: [] } };
  if (withAutoEffort(empty).reasoning.efforts.length !== 0) failures.push('empty vocabulary must not gain the mask');
  const plainMeta = { id: 'x' };
  if (withAutoEffort(plainMeta) !== plainMeta) failures.push('non-reasoning metadata must stay untouched');
}

/* ------------------------------------------------------------------ *
 * 2. Matrix: every combination must stay inside its vocabulary and
 *    must agree with the documented rule table.
 * ------------------------------------------------------------------ */

const REQUESTS = ['auto', 'low', 'high', undefined];
const PURPOSES = ['chat', 'session-title'];
const SUBS = [false, true];
const BUDGETS = [undefined, 16, 4096];

for (const [vKey, v] of Object.entries(VOCABS)) {
  for (const textKey of Object.keys(TEXTS)) {
    for (const requested of REQUESTS) {
      for (const purpose of PURPOSES) {
        for (const isSubagent of SUBS) {
          for (const maxTokens of BUDGETS) {
            check(`${vKey}/${textKey}/${requested}/${purpose}/${isSubagent ? 'sub' : 'top'}/${maxTokens}`,
              { requested, purpose, isSubagent, text: TEXTS[textKey], maxTokens }, v);
          }
        }
      }
    }
  }
}

// Monotonicity: a harder text never lands on a cheaper level than an easier one.
for (const [vKey, v] of Object.entries(VOCABS)) {
  if (v.depths.length === 0) continue;
  const order = ['hello', 'shortPlain', 'analysis', 'architect'];
  const levels = order.map((key) => check(`mono/${vKey}/${key}`, { requested: 'auto', text: TEXTS[key] }, v));
  for (let i = 1; i < levels.length; i += 1) {
    const prev = levels[i - 1] === 'off' ? -1 : rank(levels[i - 1]);
    const cur = levels[i] === 'off' ? -1 : rank(levels[i]);
    if (cur < prev) failures.push(`mono/${vKey}: ${order[i]} (${levels[i]}) is cheaper than ${order[i - 1]} (${levels[i - 1]})`);
  }
}

if (failures.length > 0) {
  console.error(`policy auto FAILED: cells=${cells} failed=${failures.length}\n` + failures.slice(0, 40).join('\n'));
  process.exit(1);
}
console.log(`policy auto ok: cells=${cells} vocabularies=${Object.keys(VOCABS).length} texts=${Object.keys(TEXTS).length}`);
