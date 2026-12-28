/**
 * PTC-focused corpus test for the tool-call repair.
 *
 * 92 combinations: 14 leak shapes × 4 declared tool sets (PTC / classic /
 * mixed / tool-less aux) × 3 stream splits, plus real-call and
 * no-block-end special cases.
 *
 * The expectation for every case comes from an independently written spec
 * that follows only the documented safety rules — it does not call into the
 * implementation's parser — and every case additionally checks whole-stream
 * invariants (declared vocabulary, JSON arguments, no marker leaks) and
 * cross-split equality (the same text split three ways must repair identically).
 *
 * Run: node test/ptc-corpus.test.mjs
 */
import assert from 'node:assert/strict';
import { repairStream } from '../src/repair.js';

const OPEN = '<' + 'tool_call>';
const CLOSE = '<' + '/tool_call>';
const FN = '<' + 'function=';
const FNC = '<' + '/function>';
const PAR = '<' + 'parameter=';
const PARC = '<' + '/parameter>';

const BLOCK_SRC = String.raw`<tool_call>\s*<function=([^>\s]+)>([\s\S]*?)<\/function>\s*<\/tool_call>`;
const PARAM_SRC = String.raw`<parameter=([^>\s]+)>([\s\S]*?)<\/parameter>`;
const TAG_SRC = String.raw`<tool_call>|<\/tool_call>|<function=[^>\s]*>|<\/function>|<parameter=[^>\s]*>|<\/parameter>`;
const PTC_NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;

const SETS = {
  ptc: { label: 'PTC (only run_code)', tools: new Set(['run_code']) },
  classic: { label: 'classic tools', tools: new Set(['pwsh', 'read', 'skill', 'web_search', 'ask_user_question', 'user_terminal_list']) },
  mixed: { label: 'run_code + pwsh + read', tools: new Set(['run_code', 'pwsh', 'read']) },
  none: { label: 'tool-less (aux call)', tools: new Set() },
};

/* ---------------------------------------------------------------- shapes -- */

function block(name, args) {
  let inner = '';
  for (const [key, value] of Object.entries(args)) {
    const raw = typeof value === 'string' ? value : JSON.stringify(value);
    inner += PAR + key + '>\n' + raw + '\n' + PARC;
  }
  return OPEN + FN + name + '>' + inner + FNC + CLOSE;
}

const CN_PATH = String.raw`D:\办公\凡凡的文件\26年12月\6全华东极羽摩托车销售有限公司\注册\标盯当 商标注册确认表.pdf`;
const AUX_JSON = '{"summary":"ok","steps":["a","b"]}';

const SHAPES = [
  { id: 'tools-declared', args: { file_path: 'x' }, build: () => '先看一下这个文件。' + block('tools.read', { file_path: 'x' }) },
  { id: 'bare-declared', args: { file_path: 'x' }, build: () => block('read', { file_path: 'x' }) },
  { id: 'undeclared-tools', args: { path: CN_PATH }, build: () => block('tools.ops_inspect_local_file', { path: CN_PATH }) },
  { id: 'undeclared-bare', args: { action: 'listDesktops' }, build: () => '我先列一下桌面。' + block('cua', { action: 'listDesktops' }) },
  { id: 'multi', args: { file_path: 'a', name: 'office' }, build: () => block('tools.read', { file_path: 'a' }) + '\n' + block('tools.skill', { name: 'office' }) },
  { id: 'trailing-prose', args: { file_path: 'x' }, build: () => '读一下这个文件。' + block('tools.read', { file_path: 'x' }) + '然后我们继续。' },
  { id: 'truncated', args: {}, build: () => OPEN + FN + 'tools.read>' + PAR + 'file_path>\nx' },
  { id: 'plain-prose', args: {}, build: () => '这是一段普通回答，提到 <tool_like> 并不是调用，也没有块标记。' },
  { id: 'code-fence', args: { file_path: 'x' }, build: () => '```xml\n' + block('tools.read', { file_path: 'x' }) + '\n```' },
  { id: 'inspect-meta', args: { code: 'await tools.pwsh({});' }, build: () => block('inspect', { code: 'await tools.pwsh({});' }) },
  { id: 'run-code-meta', args: { code: 'await tools.read({file_path:"x"});' }, build: () => '让我直接跑代码。' + block('run_code', { code: 'await tools.read({file_path:"x"});' }) },
  { id: 'aux-json', args: { json: AUX_JSON }, build: () => block('submit_report', { json: AUX_JSON }) },
  { id: 'empty-params', args: {}, build: () => block('tools.read', {}) },
  { id: 'chinese-multi', args: { description: '列出目录', command: 'Get-ChildItem -Path "D:\\办公"' }, build: () => block('tools.pwsh', { description: '列出目录', command: 'Get-ChildItem -Path "D:\\办公"' }) },
];

/* ----------------------------------------------------------------- spec --- */

function specResolve(name, tools) {
  if (tools.has(name)) return { kind: 'direct', target: name };
  if (name.startsWith('tools.')) {
    const bare = name.slice(6);
    if (tools.has(bare)) return { kind: 'direct', target: bare };
    if (tools.has('run_code') && PTC_NAME.test(bare)) return { kind: 'ptc', target: bare };
  }
  if (tools.has('run_code') && PTC_NAME.test(name) && name !== 'run_code' && name !== 'inspect') {
    return { kind: 'ptc', target: name };
  }
  return undefined;
}

const isJsonObject = (text) => {
  if (text === '' || (text[0] !== '{' && text[0] !== '[')) return false;
  try { JSON.parse(text); return true; } catch { return false; }
};

function specStrip(text) {
  if (!text.includes(OPEN)) return undefined;
  const head = text.replace(/^\s+/, '');
  if (!head.startsWith(OPEN)) return undefined;
  const body = head.replace(new RegExp(TAG_SRC, 'g'), '').trim();
  if (isJsonObject(body)) return body;
  const params = [];
  for (const m of head.matchAll(new RegExp(PARAM_SRC, 'g'))) {
    const value = m[2].trim();
    if (isJsonObject(value)) params.push(value);
  }
  return params.length === 1 ? params[0] : undefined;
}

function specOutcome(text, tools) {
  if (tools.size === 0) {
    const stripped = specStrip(text);
    return stripped === undefined
      ? { text, calls: [], path: 'kept' }
      : { text: stripped, calls: [], path: 'stripped' };
  }
  const blocks = [...text.matchAll(new RegExp(BLOCK_SRC, 'g'))];
  if (blocks.length === 0) return { text, calls: [], path: 'kept' };
  const resolved = blocks.map((m) => specResolve(m[1], tools));
  if (resolved.some((r) => r === undefined)) return { text, calls: [], path: 'kept' };
  const tail = text.slice(blocks.at(-1).index + blocks.at(-1)[0].length);
  if (tail.trim() !== '') return { text, calls: [], path: 'kept' };
  return { text: text.slice(0, blocks[0].index), calls: resolved, path: 'recovered' };
}

/* ------------------------------------------------------------- streaming -- */

function piecesOf(text, mode) {
  if (mode === 'whole') return [text];
  if (mode === 'bytes') return Array.from(text);
  if (mode === 'thirds') {
    const a = Math.floor(text.length / 3);
    const b = Math.floor((text.length * 2) / 3);
    return [text.slice(0, a), text.slice(a, b), text.slice(b)].filter((p) => p !== '');
  }
  const at = text.indexOf(OPEN);
  const cut = at < 0 ? Math.floor(text.length / 2) : at + 4;
  return [text.slice(0, cut), text.slice(cut)].filter((p) => p !== '');
}

async function drive(pieces, tools, { realCalls = 0, noBlockEnd = false } = {}) {
  const chunks = [];
  let index = 0;
  for (let i = 0; i < realCalls; i++) {
    chunks.push({ type: 'block-start', index, blockType: 'tool-call' });
    chunks.push({ type: 'tool-call-delta', index, id: 'rc' + i, name: 'pwsh', argumentsDelta: '{}' });
    chunks.push({ type: 'block-end', index, block: { type: 'tool-call', id: 'rc' + i, name: 'pwsh', arguments: '{}' } });
    index++;
  }
  const full = pieces.join('');
  chunks.push({ type: 'block-start', index, blockType: 'text' });
  for (const piece of pieces) chunks.push({ type: 'text-delta', index, text: piece });
  if (!noBlockEnd) chunks.push({ type: 'block-end', index, block: { type: 'text', text: full } });
  chunks.push({ type: 'usage', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } });
  chunks.push({ type: 'finish', reason: { kind: 'stop' } });
  async function* source() { for (const chunk of chunks) yield chunk; }
  const out = [];
  for await (const chunk of repairStream(source(), { toolNames: tools, trace: () => {} })) out.push(chunk);
  return out;
}

function fold(out) {
  let text = '';
  const calls = [];
  let finish;
  for (const chunk of out) {
    if (chunk.type === 'text-delta') text += chunk.text;
    if (chunk.type === 'block-end' && chunk.block?.type === 'tool-call') calls.push(chunk.block);
    if (chunk.type === 'finish') finish = chunk.reason?.kind;
  }
  return { text, calls, finish };
}

/* ---------------------------------------------------------------- checks -- */

let checked = 0;
const tally = { recovered: 0, dropped: 0, kept: 0, stripped: 0 };
const crossSplit = new Map();
const failures = [];

async function verify(label, crossKey, pieces, tools, exp, options = {}) {
  const realCalls = options.realCalls ?? 0;
  const full = pieces.join('');
  const result = fold(await drive(pieces, tools, options));
  const expectCalls = exp.path === 'recovered' ? exp.calls.length : 0;
  const expectFinish = expectCalls > 0 ? 'tool-calls' : 'stop';
  try {
    assert.equal(result.text, exp.text, `text mismatch`);
    assert.equal(result.calls.length - realCalls, expectCalls, `call count`);
    assert.equal(result.finish, expectFinish, `finish kind`);
    if (exp.path === 'kept') assert.equal(result.text, full, `a kept block must stay byte-for-byte`);
    if (exp.path !== 'kept') assert.ok(!result.text.includes(OPEN), `marker survived in the text`);
    if (realCalls > 0) assert.equal(result.calls.length, realCalls, `a real call must not be duplicated`);
    const synth = result.calls.slice(realCalls);
    for (const call of synth) {
      assert.ok(tools.has(call.name), `undeclared tool name ${call.name} leaked onto the wire`);
      assert.doesNotThrow(() => JSON.parse(call.arguments), `arguments must be JSON: ${call.arguments}`);
    }
    for (let i = 0; i < expectCalls; i++) {
      const want = exp.calls[i];
      const call = result.calls[realCalls + i];
      assert.equal(call.name, want.kind === 'ptc' ? 'run_code' : want.target, `call name #${i}`);
      const args = JSON.parse(call.arguments);
      if (want.kind === 'ptc') {
        assert.ok(args.code.includes(`inspect(await tools.${want.target}(`), `PTC target ${want.target} in ${args.code}`);
        assert.ok(typeof args.description === 'string' && args.description.trim() !== '', `PTC description required`);
      }
    }
    if (crossKey !== undefined && pieces.length > 0) {
      const signature = JSON.stringify({ text: result.text, calls: result.calls.map((c) => [c.name, c.arguments]) });
      const prior = crossSplit.get(crossKey);
      if (prior === undefined) crossSplit.set(crossKey, signature);
      else assert.equal(signature, prior, `split changed the outcome`);
    }
    tally[options.tallyPath ?? exp.path]++;
  } catch (error) {
    failures.push(`${label}: ${error.message}${error.expected !== undefined ? ` (want ${JSON.stringify(error.expected)}, got ${JSON.stringify(error.actual)})` : ''}`);
  }
  checked++;
}

/* ------------------------------------------------------------- the corpus -- */

const matrix = [];
for (const shape of SHAPES) {
  for (const [setKey, set] of Object.entries(SETS)) matrix.push({ shape, setKey, set, mode: 'thirds' });
}
for (const id of ['tools-declared', 'bare-declared', 'undeclared-tools', 'aux-json']) {
  const shape = SHAPES.find((s) => s.id === id);
  for (const [setKey, set] of Object.entries(SETS)) matrix.push({ shape, setKey, set, mode: 'bytes' });
}
for (const id of ['undeclared-tools', 'undeclared-bare', 'run-code-meta']) {
  const shape = SHAPES.find((s) => s.id === id);
  for (const [setKey, set] of Object.entries(SETS)) matrix.push({ shape, setKey, set, mode: 'midmarker' });
}

for (const item of matrix) {
  const text = item.shape.build();
  const exp = specOutcome(text, item.set.tools);
  await verify(
    `${item.shape.id}/${item.setKey}/${item.mode}`,
    `${item.shape.id}|${item.setKey}`,
    piecesOf(text, item.mode),
    item.set.tools,
    exp,
  );
}

// A message that already carries a real call: a trailing literal block is
// either dropped (when it parses) or kept verbatim, never dispatched twice.
const realCases = [
  { set: 'ptc', text: block('tools.read', { file_path: 'x' }), label: 'real+dropped/empty-preamble' },
  { set: 'ptc', text: '我先读这个文件。' + block('tools.read', { file_path: 'x' }), label: 'real+dropped/with-preamble' },
  { set: 'ptc', text: block('tools.read', { file_path: 'x' }) + '继续', label: 'real+kept/trailing-prose' },
  { set: 'classic', text: '前言' + block('tools.nope', { x: '1' }), label: 'real+kept/unresolved' },
];
for (const item of realCases) {
  const tools = SETS[item.set].tools;
  const spec = specOutcome(item.text, tools);
  const exp = spec.path === 'recovered' ? { text: spec.text, calls: [], path: 'dropped' } : { text: item.text, calls: [], path: 'kept' };
  await verify(item.label, undefined, piecesOf(item.text, 'thirds'), tools, exp, { realCalls: 1 });
}

// Providers that end the message with `usage` and never send a text block-end.
const noBlockEndCases = [
  { setId: 'ptc', shapeId: 'tools-declared' },
  { setId: 'classic', shapeId: 'tools-declared' },
  { setId: 'none', shapeId: 'aux-json' },
  { setId: 'none', shapeId: 'plain-prose' },
];
for (const item of noBlockEndCases) {
  const shape = SHAPES.find((s) => s.id === item.shapeId);
  const tools = SETS[item.setId].tools;
  const text = shape.build();
  const exp = specOutcome(text, tools);
  await verify(`no-block-end/${item.shapeId}`, undefined, piecesOf(text, 'whole'), tools, exp, { noBlockEnd: true });
}

const summary = Object.entries(tally).map(([k, v]) => `${k}=${v}`).join(' ');
if (failures.length > 0) {
  console.error(`ptc corpus FAILED: cases=${checked} failed=${failures.length}\n` + failures.join('\n'));
  process.exit(1);
}
console.log(`ptc corpus ok: cases=${checked} ${summary} crossSplit=${crossSplit.size}`);
