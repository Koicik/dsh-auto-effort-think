/**
 * Shared, implementation-independent expectations for the tool-call repair.
 *
 * The rules here are derived from the documented safety contract only:
 *   - a block must end the message (whitespace after is fine),
 *   - every `<function=…>` name must resolve (declared directly, declared
 *     behind `tools.`, or rewritable through `run_code` in a PTC session),
 *   - a message that already dispatched a real call never gains another,
 *   - a tool-less (aux) request may only lose its wrapper when what is inside
 *     is exactly one JSON payload.
 *
 * Nothing in this module imports the implementation's parser.
 */

import { repairStream } from '../src/repair.js';

export const OPEN = '<' + 'tool_call>';
export const CLOSE = '<' + '/tool_call>';
export const FN = '<' + 'function=';
export const FNC = '<' + '/function>';
export const PAR = '<' + 'parameter=';
export const PARC = '<' + '/parameter>';

export const BLOCK_SRC = String.raw`<tool_call>\s*<function=([^>\s]+)>([\s\S]*?)<\/function>\s*<\/tool_call>`;
export const PARAM_SRC = String.raw`<parameter=([^>\s]+)>([\s\S]*?)<\/parameter>`;
export const TAG_SRC = String.raw`<tool_call>|<\/tool_call>|<function=[^>\s]*>|<\/function>|<parameter=[^>\s]*>|<\/parameter>`;
const PTC_NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;

export const SETS = {
  ptc: new Set(['run_code']),
  classic: new Set(['pwsh', 'read', 'skill', 'web_search', 'ask_user_question', 'user_terminal_list']),
  mixed: new Set(['run_code', 'pwsh', 'read']),
  none: new Set(),
};

/** Build one literal `<tool_call>` block from a name and plain arguments. */
export function block(name, args) {
  let inner = '';
  for (const [key, value] of Object.entries(args)) {
    const raw = typeof value === 'string' ? value : JSON.stringify(value);
    inner += PAR + key + '>\n' + raw + '\n' + PARC;
  }
  return OPEN + FN + name + '>' + inner + FNC + CLOSE;
}

export function specResolve(name, tools) {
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

const isJson = (text) => {
  if (text === '' || (text[0] !== '{' && text[0] !== '[')) return false;
  try { JSON.parse(text); return true; } catch { return false; }
};

export function specStrip(text) {
  if (!text.includes(OPEN)) return undefined;
  const head = text.replace(/^\s+/, '');
  if (!head.startsWith(OPEN)) return undefined;
  const body = head.replace(new RegExp(TAG_SRC, 'g'), '').trim();
  if (isJson(body)) return body;
  const params = [];
  for (const m of head.matchAll(new RegExp(PARAM_SRC, 'g'))) {
    const value = m[2].trim();
    if (isJson(value)) params.push(value);
  }
  return params.length === 1 ? params[0] : undefined;
}

/**
 * @returns {{text: string, calls: Array<{kind: string, target: string}>,
 *   path: 'recovered'|'kept'|'stripped'}}
 */
export function specOutcome(text, tools) {
  if (tools.size === 0) {
    const stripped = specStrip(text);
    return stripped === undefined
      ? { text, calls: [], path: 'kept' }
      : { text: stripped, calls: [], path: 'stripped' };
  }
  const blocks = [...text.matchAll(new RegExp(BLOCK_SRC, 'g'))];
  if (blocks.length === 0) return { text, calls: [], path: 'kept' };
  // Prose between two blocks would be dropped by a replay, so refuse it.
  for (let i = 1; i < blocks.length; i++) {
    const gap = text.slice(blocks[i - 1].index + blocks[i - 1][0].length, blocks[i].index);
    if (gap.trim() !== '') return { text, calls: [], path: 'kept' };
  }
  const resolved = blocks.map((m) => specResolve(m[1], tools));
  if (resolved.some((r) => r === undefined)) return { text, calls: [], path: 'kept' };
  // Every byte of a block body has to belong to a parameter, otherwise a value
  // containing a tag would be truncated on replay.
  for (const m of blocks) {
    let scanned = 0;
    for (const p of m[2].matchAll(new RegExp(PARAM_SRC, 'g'))) {
      if (m[2].slice(scanned, p.index).trim() !== '') return { text, calls: [], path: 'kept' };
      scanned = p.index + p[0].length;
    }
    if (m[2].slice(scanned).trim() !== '') return { text, calls: [], path: 'kept' };
  }
  const tail = text.slice(blocks.at(-1).index + blocks.at(-1)[0].length);
  if (tail.trim() !== '') return { text, calls: [], path: 'kept' };
  return { text: text.slice(0, blocks[0].index), calls: resolved, path: 'recovered' };
}

/** Three deterministic stream splits, including one that cuts inside the marker. */
export function piecesOf(text, mode) {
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

export async function drive(pieces, tools, { realCalls = 0, realName = 'pwsh', noBlockEnd = false, finishKind = 'stop' } = {}) {
  const chunks = [];
  let index = 0;
  for (let i = 0; i < realCalls; i++) {
    chunks.push({ type: 'block-start', index, blockType: 'tool-call' });
    chunks.push({ type: 'tool-call-delta', index, id: 'rc' + i, name: realName, argumentsDelta: '{}' });
    chunks.push({ type: 'block-end', index, block: { type: 'tool-call', id: 'rc' + i, name: realName, arguments: '{}' } });
    index++;
  }
  const full = pieces.join('');
  chunks.push({ type: 'block-start', index, blockType: 'text' });
  for (const piece of pieces) chunks.push({ type: 'text-delta', index, text: piece });
  if (!noBlockEnd) chunks.push({ type: 'block-end', index, block: { type: 'text', text: full } });
  chunks.push({ type: 'usage', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } });
  chunks.push({ type: 'finish', reason: { kind: finishKind } });
  async function* source() { for (const chunk of chunks) yield chunk; }
  const out = [];
  for await (const chunk of repairStream(source(), { toolNames: tools, trace: () => {} })) out.push(chunk);
  return out;
}

export function fold(out) {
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

/**
 * Verify one case against the spec plus whole-stream invariants.
 * @returns {string|undefined} a failure message
 */
export async function checkCase(pieces, tools, exp, options = {}) {
  const realCalls = options.realCalls ?? 0;
  const full = pieces.join('');
  const result = fold(await drive(pieces, tools, options));
  const expectCalls = exp.path === 'recovered' ? exp.calls.length : 0;
  const expectFinish = options.expectFinish ?? (expectCalls > 0 ? 'tool-calls' : options.finishKind ?? 'stop');
  if (result.text !== exp.text) return { error: `text mismatch: want ${JSON.stringify(exp.text)} got ${JSON.stringify(result.text)}` };
  if (result.calls.length - realCalls !== expectCalls) return { error: `call count: want ${expectCalls} got ${result.calls.length - realCalls}` };
  if (result.finish !== expectFinish) return { error: `finish: want ${expectFinish} got ${result.finish}` };
  if (exp.path === 'kept' && result.text !== full) return { error: `kept text changed` };
  if (exp.path !== 'kept' && result.text.includes(OPEN)) return { error: `marker survived` };
  if (realCalls > 0 && result.calls.length !== realCalls) return { error: `real call duplicated` };
  for (const call of result.calls) {
    if (!tools.has(call.name)) return { error: `undeclared tool name ${call.name}` };
    try { JSON.parse(call.arguments); } catch { return { error: `arguments not JSON: ${call.arguments}` }; }
  }
  for (let i = 0; i < expectCalls; i++) {
    const want = exp.calls[i];
    const call = result.calls[realCalls + i];
    const wantName = want.kind === 'ptc' ? 'run_code' : want.target;
    if (call.name !== wantName) return { error: `call #${i} name: want ${wantName} got ${call.name}` };
    if (want.kind === 'ptc') {
      const args = JSON.parse(call.arguments);
      if (!args.code.includes(`inspect(await tools.${want.target}(`)) return { error: `PTC code misses ${want.target}` };
      if (typeof args.description !== 'string' || args.description.trim() === '') return { error: `PTC description missing` };
    }
  }
  return { error: undefined, result };
}
