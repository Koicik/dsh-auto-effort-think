/**
 * Second corpus: exactly 100 combinations (25 leak shapes × 4 declared tool
 * sets). Each combination is replayed under three stream splits and must
 * produce byte-identical text and arguments, which is what catches hold-back
 * boundary mistakes that a single split can hide.
 *
 * Run: node test/ptc-corpus-100.test.mjs
 */
import {
  block, SETS, specOutcome, piecesOf, checkCase, OPEN, FN, PAR, PARC, FNC, CLOSE,
} from './spec.mjs';

const UPPER_OPEN = '<' + 'TOOL_CALL>';
const UPPER_CLOSE = '<' + '/TOOL_CALL>';
const CN_PDF = String.raw`D:\办公\凡凡的文件\26年12月\6全华东极羽摩托车销售有限公司\注册\标叮当 商标注册确认表.pdf`;

const SHAPES = [
  // Real shapes from the user's own sessions.
  { id: 'ops-read-cn', build: () => '我先把这份确认表读出来看一下。' + block('ops_read_local_file', { path: CN_PDF }) },
  { id: 'ops-write', build: () => block('tools.ops_write_local_file', { path: 'D:\\a.txt', content: '第一行\r\n第二行\r\n第三行' }) },
  { id: 'cua-getapp', build: () => '我先看一下应用列表。' + block('cua', { action: 'getApp', target: 'DeepSeek Harness' }) },
  { id: 'skill-office', build: () => block('skill', { name: 'office', args: '{"path":"a.docx"}' }) },
  { id: 'web-search', build: () => block('tools.web_search', { query: 'DSH 插件 收录', limit: '5' }) },
  { id: 'pwsh-quotes', build: () => block('tools.pwsh', { description: '列目录', command: 'Get-ChildItem -Path "D:\\a b\\" -Filter *.log | Sort-Object Length -Descending' }) },

  // Parameter encodings.
  { id: 'crlf', build: () => OPEN + FN + 'tools.read>' + PAR + 'file_path>\r\nD:\\x.txt\r\n' + PARC + FNC + CLOSE },
  { id: 'empty-note', build: () => OPEN + FN + 'tools.ask_user_question>' + PAR + 'questions>\n[]\n' + PARC + PAR + 'note>\n\n' + PARC + FNC + CLOSE },
  { id: 'huge-json', build: () => block('tools.ask_user_question', { questions: Array.from({ length: 60 }, (_, i) => ({ id: i, label: '选项' + i })) }) },
  { id: 'json-object-cn', build: () => block('tools.skill', { name: 'office', args: { file: 'D:\\办公\\合同.docx', mode: 'edit' } }) },

  // Whitespace around the block.
  { id: 'trailing-ws', build: () => block('tools.read', { file_path: 'x' }) + '\n  \t\n' },
  { id: 'leading-ws', build: () => '  \n' + block('tools.read', { file_path: 'x' }) },

  // Several blocks in one message.
  { id: 'multi-three', build: () => block('tools.read', { file_path: 'a' }) + block('tools.read', { file_path: 'b' }) + block('tools.skill', { name: 'office' }) },
  { id: 'same-name-twice', build: () => block('tools.read', { file_path: 'x' }) + block('tools.read', { file_path: 'y' }) },
  { id: 'second-unresolved', build: () => block('tools.read', { file_path: 'x' }) + block('nope-tool', { x: '1' }) },

  // Shapes that must never be rewritten.
  { id: 'uppercase', build: () => UPPER_OPEN + FN + 'tools.read>' + PAR + 'file_path>\nx\n' + PARC + FNC + UPPER_CLOSE },
  { id: 'inline-code-prose', build: () => '格式是 `' + block('tools.read', { file_path: 'x' }) + '`，你照着写。' },
  { id: 'tc-with-attrs', build: () => OPEN.slice(0, -1) + ' id="x">' + FN + 'tools.read>' + PAR + 'file_path>\nx\n' + PARC + FNC + CLOSE },
  { id: 'missing-fn-close', build: () => OPEN + FN + 'tools.read>' + PAR + 'file_path>\nx\n' + PARC + CLOSE },

  // PTC meta names must never be re-wrapped.
  { id: 'inspect-ptc', build: () => block('inspect', { code: 'await tools.pwsh({});' }) },
  { id: 'run-code-ptc', build: () => block('run_code', { code: 'await tools.read({file_path:"x"});' }) },

  // Names with a hyphen are still plausible provider tool names.
  { id: 'hyphen-name', build: () => block('ops-glob-scan', { pattern: '*.log', dir: 'D:\\AI\\LocalLLM\\bench' }) },

  // Aux (tool-less) requests: only a single JSON payload may be un-wrapped.
  { id: 'aux-json-array', build: () => block('submit_report', { items: '[{"a":1},{"a":2}]' }) },
  { id: 'aux-json-multiline', build: () => OPEN + FN + 'submit_report>' + PAR + 'json>\n{\n  "summary": "ok",\n  "steps": ["a"]\n}\n' + PARC + FNC + CLOSE },

  // A truncated reply ends with `length`, so the finish reason must not be
  // rewritten to tool-calls even though a call was recovered.
  { id: 'finish-length', finishKind: 'length', build: () => block('tools.read', { file_path: 'x' }) },
];

let cases = 0;
const failures = [];
const tally = { recovered: 0, dropped: 0, kept: 0, stripped: 0 };

for (const shape of SHAPES) {
  for (const [setKey, tools] of Object.entries(SETS)) {
    const text = shape.build();
    const exp = specOutcome(text, tools);
    const finishKind = shape.finishKind ?? 'stop';
    const modes = text.length > 600 ? ['whole', 'thirds'] : ['thirds', 'midmarker', 'bytes'];
    const signatures = [];
    for (const mode of modes) {
      const pieces = piecesOf(text, mode);
      const verdict = await checkCase(pieces, tools, exp, {
        finishKind,
        expectFinish: finishKind === 'length' && exp.path === 'recovered' ? 'length' : undefined,
      });
      if (verdict.error) failures.push(`${shape.id}/${setKey}/${mode}: ${verdict.error}`);
      else signatures.push(JSON.stringify({ text: verdict.result.text, calls: verdict.result.calls.map((c) => [c.name, c.arguments]) }));
    }
    if (signatures.length > 1 && new Set(signatures).size !== 1) {
      failures.push(`${shape.id}/${setKey}: the three splits produced different outcomes`);
    }
    tally[exp.path] += 1;
    cases += 1;
  }
}

// Extra probes (not counted in the 100): a message that already dispatched a
// real call must drop the repeated literal block rather than replay it.
const realProbes = [
  { set: 'ptc', text: block('tools.read', { file_path: 'x' }) },
  { set: 'ptc', text: '我先读这个文件。' + block('tools.read', { file_path: 'x' }) },
];
for (const probe of realProbes) {
  const tools = SETS[probe.set];
  const spec = specOutcome(probe.text, tools);
  const exp = spec.path === 'recovered' ? { text: spec.text, calls: [], path: 'dropped' } : { text: probe.text, calls: [], path: 'kept' };
  const verdict = await checkCase(piecesOf(probe.text, 'thirds'), tools, exp, { realCalls: 1, realName: 'run_code' });
  if (verdict.error) failures.push(`real-probe: ${verdict.error}`);
  else if (verdict.result.calls.length !== 1) failures.push('real-probe: real call duplicated');
}

// Extra probe: a parameter value that itself contains tag-like text must never
// be silently truncated — leaving the block untouched is the safe outcome.
const taggy = block('tools.pwsh', { command: 'Write-Output "<parameter=x>*<' + '/parameter>"' });
const tagVerdict = await checkCase(piecesOf(taggy, 'thirds'), SETS.classic, specOutcome(taggy, SETS.classic));
if (tagVerdict.error) {
  failures.push(`param-with-tag: ${tagVerdict.error}`);
} else if (tagVerdict.result.text !== taggy) {
  failures.push('param-with-tag: the tag-bearing argument was truncated on replay');
}

if (failures.length > 0) {
  console.error(`ptc corpus 100 FAILED: cases=${cases} failed=${failures.length}\n` + failures.join('\n'));
  process.exit(1);
}
const summary = Object.entries(tally).map(([k, v]) => `${k}=${v}`).join(' ');
console.log(`ptc corpus 100 ok: cases=${cases} ${summary} extra=3`);
