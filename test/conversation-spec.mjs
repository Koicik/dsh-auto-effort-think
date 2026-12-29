/**
 * Shared fixtures for the conversation-level corpora.
 *
 * 25 leak shapes x 10 stream shells live here so the 1000-case and the
 * 10000-message runs exercise exactly the same definitions - a shape that
 * breaks at 10000 and passes at 1000 would otherwise mean two different
 * fixtures, not a bug.
 *
 * Every expectation is still derived by ./spec.mjs, never by the
 * implementation's own parser.
 */
import { repairStream } from '../src/repair.js';
import { block, SETS, specOutcome, piecesOf, OPEN, FN, PAR, PARC, FNC, CLOSE } from './spec.mjs';

const UPPER_OPEN = '<' + 'TOOL_CALL>';
const UPPER_CLOSE = '<' + '/TOOL_CALL>';
const CN_PDF = String.raw`D:\办公\凡凡的文件\26年12月\8 未来时代科技（惠州）有限公司\百工盈门-商标注册确认表.pdf`;

/** 25 leak shapes seen on this local stack. */
export const SHAPES = [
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
export const foldBlocks = (out) => {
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

export const textChunks = (index, pieces, withEnd = true) => {
  const chunks = [{ type: 'block-start', index, blockType: 'text' }];
  for (const piece of pieces) chunks.push({ type: 'text-delta', index, text: piece });
  if (withEnd) chunks.push({ type: 'block-end', index, block: { type: 'text', text: pieces.join('') } });
  return chunks;
};

export const USAGE = { type: 'usage', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } };
export const FIN = (kind = 'stop') => ({ type: 'finish', reason: { kind } });
export const CHECK = '\u597d\u3002';

/**
 * Ten shells. Each turns the shape text into a chunk stream plus the outcome
 * the contract demands for that stream.
 * @returns {{chunks: object[], want: {text: string, calls: number, finish: string, thought?: string}}}
 */
export const SHELLS = [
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

export function piecesText(text) {
  return text.length > 600 ? [text] : [text.slice(0, Math.floor(text.length / 2)), text.slice(Math.floor(text.length / 2))].filter((p) => p !== '');
}

/** Drive the implementation with one chunk stream and collect its output. */
export async function play(chunks, tools) {
  async function* source() { for (const chunk of chunks) yield chunk; }
  const out = [];
  for await (const chunk of repairStream(source(), { toolNames: tools, trace: () => {} })) out.push(chunk);
  return out;
}

/** Real tool calls a shell injects before the leak, so call counts can be offset. */
export const realCountOf = (shellId) => (shellId === 'real-call-first' ? 1 : 0);

/** Split a text into fixed-size windows, last window may be short. */
export function windows(text, size) {
  const out = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out.length > 0 ? out : [''];
}

/** Fibonacci-sized windows: 1,1,2,3,5,8,13,21,... */
export function fibPieces(text) {
  const out = [];
  let i = 0;
  let a = 1;
  let b = 1;
  while (i < text.length) {
    out.push(text.slice(i, i + a));
    i += a;
    const next = a + b;
    a = b;
    b = next;
  }
  return out.length > 0 ? out : [''];
}

/** Deterministic pseudo-random windows (xorshift32 seeded by case index). */
export function seededPieces(text, seed) {
  let state = (seed * 2654435761 + 1) >>> 0;
  const next = () => {
    state ^= state << 13; state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5; state >>>= 0;
    return state;
  };
  const out = [];
  let i = 0;
  while (i < text.length) {
    const size = 1 + (next() % 12);
    out.push(text.slice(i, i + size));
    i += size;
  }
  return out.length > 0 ? out : [''];
}

/**
 * Ten deterministic splits of one message. The contract is split-independent:
 * every split of the same text must fold to the same outcome.
 */
export const SPLITS = [
  { id: 'whole', pieces: (t) => piecesOf(t, 'whole') },
  { id: 'halves', pieces: (t) => piecesText(t) },
  { id: 'thirds', pieces: (t) => piecesOf(t, 'thirds') },
  { id: 'midmarker', pieces: (t) => piecesOf(t, 'midmarker') },
  { id: 'bytes', pieces: (t) => piecesOf(t, 'bytes') },
  { id: 'w2', pieces: (t) => windows(t, 2) },
  { id: 'w4', pieces: (t) => windows(t, 4) },
  { id: 'w16', pieces: (t) => windows(t, 16) },
  { id: 'fib', pieces: (t) => fibPieces(t) },
  { id: 'rand', pieces: (t) => seededPieces(t, t.length + 7) },
];
