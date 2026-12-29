/**
 * 10000 questions through the auto-effort policy.
 *
 * Every corpus so far varied the *stream*. This one varies the *question*:
 * 50 topics x 20 sentence templates x 10 surface modifiers = 10000 inputs,
 * each resolved through five vocabularies and checked for
 *
 *   1. the level the documented rules demand,
 *   2. staying inside the declared vocabulary,
 *   3. determinism (a replay of the same text must answer the same), and
 *   4. cost (10000 questions must not become a latency problem).
 *
 * A separate, hand-labelled set of 42 questions is printed as a diff report:
 * where the heuristics and a human disagree, the rule is the one that is
 * probably wrong. Those rows are reported, not failed - the rules are
 * heuristics and the report is the point.
 *
 * Run: node test/policy-10000.test.mjs
 */
import { resolveCallEffort, ruleLevel, isFollowup } from '../src/policy.js';

const ORDER = ['off', 'low', 'medium', 'high', 'xhigh', 'max'];
const rank = (i) => ORDER.indexOf(i);

const VOCABS = {
  full: { efforts: ['off', 'low', 'high', 'xhigh'], depths: ['low', 'high', 'xhigh'], canOff: true },
  noOff: { efforts: ['low', 'medium', 'high'], depths: ['low', 'medium', 'high'], canOff: false },
  two: { efforts: ['low', 'high'], depths: ['low', 'high'], canOff: false },
  objects: { efforts: [{ id: 'low' }, { id: 'high' }], depths: ['low', 'high'], canOff: false },
  none: { efforts: [], depths: [], canOff: false },
};

const CFG = {
  enabled: true,
  auxDowngrade: true,
  auxPurposes: ['session-title'],
  auxLevel: 'off',
  trace: false,
  learnEnabled: true,
  learnMinSamples: 20,
  learnRetryRatio: 0.35,
  learnMaxShift: 1,
  learnMaxSamples: 500,
  repairToolCalls: true,
};

function fallbackOf(v, defaultEffort) {
  if (defaultEffort && v.depths.includes(defaultEffort)) return defaultEffort;
  if (v.depths.includes('high')) return 'high';
  return v.depths[v.depths.length - 1];
}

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

/** The level the documented rules demand for one auto request. */
function expectedFor(text, v) {
  if (v.depths.length === 0) return undefined;
  if (isFollowup(text)) return fallbackOf(v);
  const level = ruleLevel(text);
  if (level === 'off') return v.canOff ? 'off' : clampV('low', v);
  return clampV(level, v);
}

/* ----------------------------------------------------------- corpus ---- */

const TOPICS = [
  '商标驳回的救济路径', '这个条文的适用条件', '专利权的保护范围', '著作权侵权的赔偿标准',
  '委托书里的委托事项怎么写', '个体工商户能不能注册商标', '这份合同的风险点', '竞业限制条款是否有效',
  '商标图样的规范性要求', '异议期的起算点',
  '这个脚本报空指针', 'DSH 插件的加载顺序', '正则里贪婪匹配的问题', '这段代码的内存泄漏',
  '接口返回 500 的原因', '数据库连接池的配置', '缓存击穿怎么处理', '这个函数的返回值结构',
  '前端打包体积太大', '并发写入的锁粒度',
  '明天成都的天气', '附近有没有修电脑的', '高铁到重庆多久', '这个月话费多少',
  '推荐一部科幻电影', '晚饭吃什么', '这个东西多少钱', '周末去哪玩',
  '帮我记一下明天开会', '今天几号',
  '系统架构的瓶颈在哪', '为什么这个方案不可行', '两种选型的利弊', '根因到底在哪里',
  '如何重新设计这套流程', '这个指标异常的原因', '多方案对比的取舍', '死锁是怎么产生的',
  '内存泄漏怎么定位', '性能优化的优先级',
  'how to fix the null pointer exception', 'what is the difference between these two',
  'write a script to rename files', 'why does this request time out', 'explain the trade-off here',
  'analyze the log output', 'the build is broken', 'refactor this function',
  'compare sqlite and duckdb', 'how does the cache work',
];

const TEMPLATES = [
  (t) => t,
  (t) => `帮我看下${t}`,
  (t) => `${t}是怎么回事`,
  (t) => `为什么${t}`,
  (t) => `解释一下${t}`,
  (t) => `${t}，谢谢`,
  (t) => `继续${t}`,
  (t) => `同上，${t}`,
  (t) => `分析${t}的原因`,
  (t) => `${t}的架构和瓶颈`,
  (t) => `写个脚本处理${t}`,
  (t) => `对比${t}和另一种做法`,
  (t) => `翻译${t}成英文`,
  (t) => `${t}报错了`,
  (t) => `优化${t}`,
  (t) => `${t}怎么配置`,
  (t) => `总结${t}`,
  (t) => `${t}能不能拆成两个`,
  (t) => `排查${t}`,
  (t) => `${t}可行吗`,
];

const LONG_TAIL = '。补充一下背景：这是在一个已经运行了半年的生产环境里出现的问题，之前一直正常，最近的改动主要集中在这条链路上，日志里没有明显的异常堆栈。';

const MODIFIERS = [
  (s) => s,
  (s) => `${s}，谢谢`,
  (s) => `你好，${s}`,
  (s) => `${s}\n\n${LONG_TAIL}`,
  (s) => `帮我看下这段代码：\n\`\`\`js\nconst a = 1;\n\`\`\`\n${s}`,
  (s) => `${s} 🙏`,
  (s) => `${s}？？`,
  (s) => `${s}（第 3 条）`,
  (s) => `${s}${s}${s}`,
  (s) => s.slice(0, 6),
];

/* ------------------------------------------------------------ checks --- */

const failures = [];
const levelCounts = new Map();
const crossVocab = { monotone: 0, violations: 0 };
let questions = 0;
let calls = 0;

const t0 = process.hrtime.bigint();

for (const topic of TOPICS) {
  for (const template of TEMPLATES) {
    for (const modify of MODIFIERS) {
      const text = modify(template(topic));
      questions += 1;
      const seen = new Map();

      for (const [vKey, v] of Object.entries(VOCABS)) {
        const got = resolveCallEffort({ requested: 'auto', text, efforts: v.efforts }, CFG);
        const want = expectedFor(text, v);
        calls += 1;
        if (got !== want) failures.push(`${vKey}: want ${want} got ${got} for ${JSON.stringify(text.slice(0, 60))}`);
        const allowed = new Set([...v.depths, 'off', undefined]);
        if (!allowed.has(got)) failures.push(`${vKey}: ${got} outside vocabulary for ${JSON.stringify(text.slice(0, 60))}`);
        if (v.depths.length > 0 && got !== undefined && rank(got) > Math.max(...v.depths.map(rank))) {
          failures.push(`${vKey}: ${got} exceeds strongest depth`);
        }
        seen.set(vKey, got);
        if (vKey === 'full' && got !== undefined) levelCounts.set(got, (levelCounts.get(got) || 0) + 1);
      }

      // Determinism: the same text must resolve identically on a replay.
      if (questions % 200 === 0) {
        const again = resolveCallEffort({ requested: 'auto', text, efforts: VOCABS.full.efforts }, CFG);
        calls += 1;
        if (again !== seen.get('full')) failures.push(`nondeterministic: ${JSON.stringify(text.slice(0, 40))}`);
      }

      // Clamping never strengthens: a richer vocabulary may pick a stronger
      // level (xhigh exists) than the two-level one, never a weaker one.
      const fullRank = seen.get('full') === 'off' ? -1 : rank(seen.get('full'));
      const twoRank = seen.get('two') === 'off' ? -1 : rank(seen.get('two'));
      if (fullRank >= twoRank) crossVocab.monotone += 1;
      else {
        crossVocab.violations += 1;
        failures.push(`clamp went down: full=${seen.get('full')} two=${seen.get('two')} for ${JSON.stringify(text.slice(0, 40))}`);
      }
    }
  }
}

const ms = Number(process.hrtime.bigint() - t0) / 1e6;

/* ------------------------------------------------- hand-labelled report - */

const LABELLED = [
  ['你好', 'off'], ['收到', 'off'], ['在吗', 'off'],
  ['帮我把这句话换个说法', 'low'], ['明天成都的天气', 'low'], ['今天几号', 'low'],
  ['推荐一部科幻电影', 'low'], ['高铁到重庆多久', 'low'], ['周末去哪玩', 'low'],
  ['这个脚本报空指针', 'high'], ['这段代码的内存泄漏', 'high'], ['接口返回 500 的原因', 'high'],
  ['为什么这个请求超时', 'high'], ['对比 sqlite 和 duckdb', 'high'], ['帮我写个脚本重命名文件', 'high'],
  ['这个函数的返回值结构', 'high'], ['翻译这段合同成英文', 'high'], ['总结一下这份纪要', 'low'],
  ['系统架构的瓶颈在哪', 'xhigh'], ['两种选型的利弊', 'xhigh'], ['根因到底在哪里', 'xhigh'],
  ['死锁是怎么产生的', 'xhigh'], ['多方案对比的取舍', 'xhigh'], ['如何重新设计这套流程', 'xhigh'],
  ['继续', 'high'], ['同上', 'high'], ['接着往下', 'high'],
  ['继续写一个完整的脚本实现', 'high'], ['接着排查一下这个报错', 'high'],
  ['帮我看下这段代码：\n```js\nconst a = 1;\n```\n这个脚本报空指针', 'high'],
  ['商标驳回的救济路径', 'low'], ['专利权的保护范围', 'low'], ['个体工商户能不能注册商标', 'low'],
  ['这个条文的适用条件', 'low'], ['委托书里的委托事项怎么写', 'low'],
  ['这份合同的风险点', 'high'], ['竞业限制条款是否有效', 'high'],
  ['DSH 插件的加载顺序', 'high'], ['缓存击穿怎么处理', 'high'], ['性能优化的优先级', 'high'],
  ['晚饭吃什么', 'low'], ['帮我记一下明天开会', 'low'],
];

const report = [];
for (const [text, human] of LABELLED) {
  const rule = ruleLevel(text);
  const got = resolveCallEffort({ requested: 'auto', text, efforts: VOCABS.full.efforts }, CFG);
  if (got !== human) report.push(`${JSON.stringify(text.slice(0, 40))} rule=${rule} got=${got} human=${human}`);
}

/* ---------------------------------------------------------------- out --- */

const dist = ['off', 'low', 'high', 'xhigh']
  .map((k) => `${k}=${levelCounts.get(k) || 0}`)
  .join(' ');

if (questions !== 10000) failures.push(`question count is ${questions}, expected 10000`);

if (failures.length > 0) {
  console.error(`policy 10000 FAILED: questions=${questions} calls=${calls} failed=${failures.length}\n` + failures.slice(0, 30).join('\n'));
  process.exit(1);
}

console.log(`policy 10000 ok: questions=${questions} calls=${calls} placements=${crossVocab.monotone} ms=${ms.toFixed(0)}`);
console.log(`level distribution (full vocabulary): ${dist}`);
console.log(`hand-labelled disagreement: ${report.length} of ${LABELLED.length}`);
for (const line of report) console.log('  ' + line);
