/**
 * Fourth corpus: exactly 1000 conversation-level cases
 *   25 leak shapes x 4 declared tool sets x 10 stream shells = 1000.
 *
 * The other corpora vary the text. This one varies the *message it arrives in*:
 * a plain text block, a block that never ends, a stream that stops at finish,
 * thinking before the answer, two text blocks, a real call already dispatched,
 * a bare delta with no block-start, a truncated reply, a byte-by-byte stream,
 * and a leak quoted inside thinking.
 *
 * Every expectation is derived by ./spec.mjs (which documents the safety
 * contract) and never by the implementation's own parser. Each case is replayed
 * twice with different splits, so a hold-back boundary mistake cannot hide
 * behind one favourable split.
 *
 * Run: node test/conversation-1000.test.mjs
 */
import { repairStream } from '../src/repair.js';
import {
  block, SETS, specOutcome, piecesOf, OPEN, FN, PAR, PARC, FNC, CLOSE,
} from './spec.mjs';

const UPPER_OPEN = '<' + 'TOOL_CALL>';
const UPPER_CLOSE = '<' + '/TOOL_CALL>';
const CN_PDF = String.raw`D:\办公\凡凡的文件\26年12月\8 未来时代科技（惠州）有限公司\百工盈门-商标注册确认表.pdf`;

const SHAPES = [
  { id: 'ops-read-cn', build: () => '我先把这份确认表读出来看一下。' + block('ops_read_local_file', { path: CN_PDF }) },
  { id: 'ops-write', build: () => block('tools.ops_write_local_file', { path: 'D:\\a.txt', content: '第一行\r\n第二行\r\n第三行' }) },
  { id: 'cua-getapp', build: () => '我先看一下应用列表。' + block('cua', { action: 'getApp', target: 'DeepSeek Harness' }) },
  { id: 'skill-office', build: () => block('skill', { name: 'office', args: '{"path":"a.docx"}' }) },
  { id: 'web-search', build: () => block('tools.web_search', { query: 'DSH 插件 收录', limit: '5' }) },
  { id: 'pwsh-quotes', build: () => block('tools.pwsh', { description: '列目录', command: 'Get-ChildItem -Path "D:\\a b\\" -Filter *.log | Sort-Object Length -Descending' }) },
  { id: 'crlf', build: () => OPEN + FN + 'tools.read>' + PAR + 'file_path>\r\nD:\\x.txt\r\n' + PARC + FNC + CLOSE },
  { id: 'empty-note', build: () => OPEN + FN + 'tools.ask_user_question>' + PAR + 'questions>\n[]\n' + PARC + PAR + 'note>\n\n' + PARC + FNC + CLOSE },
  { id: 'huge-json', build: () => block('tools.ask_user_question', { questions: Array.from({ length: 60 }, (_, i) => ({ id: i, label: '选项' + i })) }) },
  { id: 'json-object-cn', build: () => block('tools.skill', { name: 'office', args: { file: 'D:\\办公\\合同.docx', mode: 'edit' } }) },
  { id: 'trailing-ws', build: () => block('tools.read', { file_path: 'x' }) + '\n  \t\n' },
  { id: 'leading-ws', build: () => '  \n' + block('tools.read', { file_path: 'x' }) },
  { id: 'multi-three', build: () => block('tools.read', { file_path: 'a' }) + block('tools.read', { file_path: 'b' }) + block('tools.skill', { name: 'office' }) },
  { id: 'same-name-twice', build: () => block('tools.read', { file_path: 'x' }) + block('tools.read', { file_path: 'y' }) },
  { id: 'second-unresolved', build: () => block('tools.read', { file_path: 'x' }) + block('nope-tool', { x: '1' }) },
  { id: 'uppercase', build: () => UPPER_OPEN + FN + 'tools.read>' + PAR + 'file_path>\nx\n' + PARC + FNC + UPPER_CLOSE },
  { id: 'inline-code-prose', build: () => '格式是 `' + block('tools.read', { file_path: 'x' }) + '`，你照着写。' },
  { id: 'tc-with-attrs', build: () => OPEN.slice(0, -1) + ' id="x">' + FN + 'tools.read>' + PAR + 'file_path>\nx\n' + PARC + FNC + CLOSE },
  { id: 'missing-fn-close', build: () => OPEN + FN + 'tools.read>' + PAR + 'file_path>\nx\n' + PARC + CLOSE },
  { id: 'inspect-ptc', build: () => block('inspect', { code: 'await tools.pwsh({});' }) },
  { id: 'run-code-ptc', build: () => block('run_code', { code: 'await tools.read({file_path:"x"});' }) },
  { id: 'hyphen-name', build: () => block('ops-glob-scan', { pattern: '*.log', dir: 'D:\\AI\\LocalLLM\\bench' }) },
  { id: 'aux-json-array', build: () => block('submit_report', { items: '[{"a":1},{"a":2}]' }) },
  { id: 'aux-json-multiline', build: () => OPEN + FN + 'submit_report>' + PAR + 'json>\n{\n  "summary": "ok",\n  "steps": ["a"]\n}\n' + PARC + FNC + CLOSE },
  { id: 'preamble-two-lines', build: () => '先确认一下路径。\n然后我去读。\n' + block('tools.read', { file_path: 'D:\\办公\\a.pdf' }) },
];

/** index -> concatenated text-delta payload; plus real calls and the finish reason. */
const foldBlocks = (out) => {
  const byIndex = new Map();
  const calls = [];
  let finish;
  for (const chunk of out) {
    if (chunk.type === 'text-delta') {
      const key = chunk.index ?? 'none';
      byIndex.set(key, (byIndex.get(key) || '') + chunk.text);
    }
    if (chunk.type === 'block-end' && chunk.block?.type === 'tool-call') calls.push(chunk.block);
    if (chunk.type === 'finish') finish = chunk.reason?.kind;
  }
  return { byIndex, calls, finish };
};

const textChunks = (index, pieces, withEnd = true) => {
  const chunks = [{ type: 'block-start', index, blockType: 'text' }];
  for (const piece of pieces) chunks.push({ type: 'text-delta', index, text: piece });
  if (withEnd) chunks.push({ type: 'block-end', index, block: { type: 'text', text: pieces.join('') } });
  return chunks;
};
const USAGE = { type: 'usage', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } };
const FIN = (kind = 'stop') => ({ type: 'finish', reason: { kind } });
const CHECK = '\u597d\u3002';

/**
 * Ten shells. Each turns the shape text into a chunk stream plus the outcome
 * the contract demands for that stream.
 * @returns {{chunks: object[], want: {text: string, calls: number, finish: string, thought?: string}}}
 */
const SHELLS = [
  {
    id: 'plain',
    build: (text, pieces) => [...textChunks(0, pieces), USAGE, FIN()],
    want: (text, tools) => {
      const spec = specOutcome(text, tools);
      return { text: spec.text, calls: spec.path === 'recovered' ? spec.calls.length : 0, finish: spec.path === 'recovered' ? 'tool-calls' : 'stop', keptWhole: spec.path === 'kept' };
    },
  },
  {
    id: 'no-block-end',
    build: (text, pieces) => [...textChunks(0, pieces, false), USAGE, FIN()],
    want: (text, tools) => {
      const spec = specOutcome(text, tools);
      return { text: spec.text, calls: spec.path === 'recovered' ? spec.calls.length : 0, finish: spec.path === 'recovered' ? 'tool-calls' : 'stop', keptWhole: spec.path === 'kept' };
    },
  },
  {
    id: 'finish-only',
    build: (text, pieces) => [...textChunks(0, pieces, false), FIN()],
    want: (text, tools) => {
      const spec = specOutcome(text, tools);
      return { text: spec.text, calls: spec.path === 'recovered' ? spec.calls.length : 0, finish: spec.path === 'recovered' ? 'tool-calls' : 'stop', keptWhole: spec.path === 'kept' };
    },
  },
  {
    id: 'thinking-same-text',
    build: (text, pieces) => [
      { type: 'block-start', index: 0, blockType: 'thinking' },
      ...pieces.map((piece) => ({ type: 'text-delta', index: 0, text: piece })),
      { type: 'block-end', index: 0, block: { type: 'thinking', text } },
      ...textChunks(1, [CHECK]),
      USAGE, FIN(),
    ],
    want: (text) => ({ text: CHECK, calls: 0, finish: 'stop', thought: text }),
  },
  {
    id: 'thinking-then-leak',
    build: (text, pieces) => [
      { type: 'block-start', index: 0, blockType: 'reasoning' },
      { type: 'text-delta', index: 0, text: '示例：' },
      ...pieces.map((piece) => ({ type: 'text-delta', index: 0, text: piece })),
      { type: 'block-end', index: 0, block: { type: 'reasoning', text: '示例：' + text } },
      ...textChunks(1, piecesText(text)),
      USAGE, FIN(),
    ],
    want: (text, tools) => {
      const spec = specOutcome(text, tools);
      return { text: spec.text, calls: spec.path === 'recovered' ? spec.calls.length : 0, finish: spec.path === 'recovered' ? 'tool-calls' : 'stop', thought: '示例：' + text, keptWhole: spec.path === 'kept' };
    },
  },
  {
    id: 'two-text-blocks',
    build: (text, pieces) => [
      ...textChunks(0, ['前言。']),
      ...textChunks(1, pieces),
      USAGE, FIN(),
    ],
    want: (text, tools) => {
      const spec = specOutcome(text, tools);
      return { text: '前言。' + spec.text, calls: spec.path === 'recovered' ? spec.calls.length : 0, finish: spec.path === 'recovered' ? 'tool-calls' : 'stop', keptWhole: spec.path === 'kept' };
    },
  },
  {
    id: 'real-call-first',
    build: (text, pieces, tools) => {
      // The real call must be one the session actually declared, otherwise the
      // invariant "every call names a declared tool" would flag the fixture.
      const realName = tools.size > 0 ? [...tools][0] : 'run_code';
      return [
        { type: 'block-start', index: 0, blockType: 'tool-call' },
        { type: 'tool-call-delta', index: 0, id: 'real0', name: realName, argumentsDelta: '{}' },
        { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'real0', name: realName, arguments: '{}' } },
        ...textChunks(1, pieces),
        USAGE, FIN(),
      ];
    },
    want: (text, tools) => {
      const spec = specOutcome(text, tools);
      // A message that already dispatched a real call never gains another one.
      // Depending on what the contract allows, the block is cut (recovered),
      // unwrapped (stripped) or left verbatim (kept) -- spec.text covers all
      // three, so only the call count differs from a plain shell.
      return { text: spec.text, calls: 0, finish: 'stop' };
    },
  },
  {
    id: 'bare-delta',
    build: (text, pieces) => [
      ...pieces.map((piece) => ({ type: 'text-delta', index: 0, text: piece })),
      { type: 'block-end', index: 0, block: { type: 'text', text } },
      USAGE, FIN(),
    ],
    want: (text, tools) => {
      const spec = specOutcome(text, tools);
      return { text: spec.text, calls: spec.path === 'recovered' ? spec.calls.length : 0, finish: spec.path === 'recovered' ? 'tool-calls' : 'stop', keptWhole: spec.path === 'kept' };
    },
  },
  {
    id: 'truncated',
    build: (text, pieces) => [...textChunks(0, pieces), USAGE, FIN('length')],
    want: (text, tools) => {
      const spec = specOutcome(text, tools);
      // A length-truncated reply must keep its finish reason even when a call
      // was recovered, otherwise the UI claims a complete turn.
      return { text: spec.text, calls: spec.path === 'recovered' ? spec.calls.length : 0, finish: 'length' };
    },
  },
  {
    id: 'byte-stream',
    build: (text) => [...textChunks(0, piecesOf(text, 'bytes')), USAGE, FIN()],
    want: (text, tools) => {
      const spec = specOutcome(text, tools);
      return { text: spec.text, calls: spec.path === 'recovered' ? spec.calls.length : 0, finish: spec.path === 'recovered' ? 'tool-calls' : 'stop', keptWhole: spec.path === 'kept' };
    },
  },
];

function piecesText(text) {
  return text.length > 600 ? [text] : [text.slice(0, Math.floor(text.length / 2)), text.slice(Math.floor(text.length / 2))].filter((p) => p !== '');
}

async function play(chunks, tools) {
  async function* source() { for (const chunk of chunks) yield chunk; }
  const out = [];
  for await (const chunk of repairStream(source(), { toolNames: tools, trace: () => {} })) out.push(chunk);
  return out;
}

const failures = [];
const tally = { recovered: 0, dropped: 0, kept: 0, stripped: 0 };
let cases = 0;
const signatures = new Map();

for (const shape of SHAPES) {
  for (const [setKey, tools] of Object.entries(SETS)) {
    for (const shell of SHELLS) {
      const text = shape.build();
      const split = cases % 2 === 0 ? 'thirds' : text.length > 600 ? 'whole' : 'midmarker';
      const pieces = piecesOf(text, split);
      const built = shell.build(text, pieces, tools);
      const want = shell.want(text, tools);
      const out = await play(built, tools);
      const res = foldBlocks(out);
      const thoughtShell = shell.id === 'thinking-same-text' || shell.id === 'thinking-then-leak';
      const bodyText = [...res.byIndex.entries()]
        .filter(([key]) => !(key === 0 && thoughtShell))
        .map(([, value]) => value)
        .join('');

      const realCount = shell.id === 'real-call-first' ? 1 : 0;
      const label = `${shape.id}/${setKey}/${shell.id}`;
      if (res.calls.length - realCount !== want.calls) {
        failures.push(`${label}: call count want ${want.calls} got ${res.calls.length - realCount}`);
      }
      if (res.finish !== want.finish) failures.push(`${label}: finish want ${want.finish} got ${res.finish}`);
      if (bodyText !== want.text) failures.push(`${label}: text want ${JSON.stringify(want.text)} got ${JSON.stringify(bodyText)}`);
      if (want.thought !== undefined) {
        const got = res.byIndex.get(0) || '';
        if (got !== want.thought) failures.push(`${label}: thinking dropped or altered (want ${want.thought.length} chars, got ${got.length})`);
      }
      if (want.keptWhole && !want.text.endsWith(text)) {
        failures.push(`${label}: a kept block must be left exactly as received`);
      }
      if (want.calls > 0 && bodyText.includes(OPEN)) failures.push(`${label}: marker survived into prose`);
      for (const call of res.calls.slice(realCount)) {
        if (!tools.has(call.name)) failures.push(`${label}: undeclared tool name ${call.name}`);
        try { JSON.parse(call.arguments); } catch { failures.push(`${label}: arguments not JSON`); }
      }

      const spec = specOutcome(text, tools);
      if (want.calls > 0) tally.recovered += 1;
      else if (shell.id === 'real-call-first' && spec.path === 'recovered') tally.dropped += 1;
      else if (spec.path === 'stripped') tally.stripped += 1;
      else tally.kept += 1;
      cases += 1;

      // Replay the same case with the other split and require an identical
      // signature, so a boundary mistake cannot survive on one split alone.
      const other = split === 'thirds' ? 'midmarker' : 'thirds';
      const out2 = await play(shell.build(text, piecesOf(text, other), tools), tools);
      const res2 = foldBlocks(out2);
      const sig = (r) => JSON.stringify([r.calls.map((c) => [c.name, c.arguments]), [...r.byIndex.entries()], r.finish]);
      if (sig(res) !== sig(res2)) {
        failures.push(`${label}: split ${other} produced a different outcome`);
      }
    }
  }
}

// A 1000-turn session must not leak state between messages: the same shape
// replayed after every other shape has run must still match its own signature.
{
  const tools = SETS.ptc;
  const text = block('tools.read', { file_path: 'x' });
  const shell = SHELLS[0];
  const first = foldBlocks(await play(shell.build(text, piecesOf(text, 'thirds')), tools));
  const again = foldBlocks(await play(shell.build(text, piecesOf(text, 'bytes')), tools));
  if (JSON.stringify(first.calls.map((c) => c.arguments)) !== JSON.stringify(again.calls.map((c) => c.arguments))) {
    failures.push('session-state: one parse reused state from an earlier message');
  }
}

if (cases !== 1000) failures.push(`case count is ${cases}, expected 1000`);

if (failures.length > 0) {
  console.error(`conversation 1000 FAILED: cases=${cases} failed=${failures.length}\n` + failures.slice(0, 40).join('\n'));
  process.exit(1);
}
const summary = Object.entries(tally).map(([k, v]) => `${k}=${v}`).join(' ');
console.log(`conversation 1000 ok: cases=${cases} ${summary} shells=${SHELLS.length} shapes=${SHAPES.length}`);
