/**
 * Tool-call leak repair for prompt-style tool calling.
 *
 * <h2>What this fixes</h2>
 *
 * A prompt-style provider (here: a local Qwen on Strata) normally emits a tool
 * call as a `<tool_call><function=…><parameter=…>` block that the provider
 * parses into a native call. When the model writes a chat preamble *before*
 * that block, the provider's prefix-anchored parser misses it and the whole
 * block falls through as plain assistant text: the user sees raw XML and no
 * tool ever runs.
 *
 * This module taps the documented `llm/stream` waterfall, watches assistant
 * text for that exact block shape, and — only when the evidence is unambiguous
 * — re-emits it as real `tool-call` blocks and trims the text.
 *
 * <h2>Safety rules (all must hold before anything is rewritten)</h2>
 *
 * 1. The block sits at the very end of the text (nothing but whitespace after).
 * 2. Every `<function=…>` name resolves: either to a tool declared on this
 *    request (a leading `tools.` namespace prefix is stripped) → a direct
 *    tool-call block; or, when the request declares only `run_code` (PTC
 *    sessions), to a `run_code` program performing the call the model wrote.
 * 3. The message carried no genuine tool-call block of its own.
 *
 * When any rule fails the tap replays the swallowed text unchanged, so ordinary
 * prose, code samples and honest discussion of this format stay untouched.
 *
 * <h2>Tool-less requests (aux calls)</h2>
 *
 * Session titles, compaction, summaries and other host-owned calls declare no
 * tools, so no call can be synthesized: the harness would reject a tool name
 * the wire never advertised. Those prompts usually demand JSON, and a leading
 * `<tool_call>` marker then makes the caller's parse fail. When such a request
 * starts with the marker and the payload inside the wrappers is one complete
 * JSON value, the wrappers are stripped and only the JSON is kept. Every other
 * shape stays byte-for-byte, so prose is never rewritten for a caller that
 * wanted text.
 *
 * @module dsh-auto-effort-think/repair
 */

const OPEN = '<tool_call>';
const FN_TOKEN = '<function=';

/**
 * How much prose may follow a marker before it stops looking like a real leak.
 * A genuine leak names its function right after the marker; a paragraph that
 * merely mentions the format does not.
 */
const MARKER_PROBE = 128;

/**
 * Hard cap on a swallowed `<tool_call>` block that named a function but never
 * closed. It exists only to keep a broken stream from holding the rest of the
 * message forever; a real call is far shorter, so this never fires in practice.
 */
const MAX_XML_HOLD = 64 * 1024;

const BLOCK_RE = /<tool_call>\s*<function=([^>\s]+)>([\s\S]*?)<\/function>\s*<\/tool_call>/g;
const PARAM_RE = /<parameter=([^>\s]+)>([\s\S]*?)<\/parameter>/g;

/** A plausible provider-side tool name, usable verbatim inside a PTC program. */
const PTC_NAME_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/**
 * How many trailing characters of `text` could still grow into the marker.
 *
 * Only that tail has to be withheld; withholding a fixed window delays every
 * message by `HOLD` characters even when the text ends in an ordinary letter.
 */
function markerTail(text) {
  const max = Math.min(OPEN.length - 1, text.length);
  for (let k = max; k > 0; k--) if (text.endsWith(OPEN.slice(0, k))) return k;
  return 0;
}

/**
 * Resolve one leaked `<function=…>` name into the call we synthesize.
 *
 * - Declared on the request (with or without the `tools.` prefix): a direct
 *   tool-call block, exactly what the provider would have produced.
 * - Undeclared but the request declares `run_code` (PTC sessions declare only
 *   that one meta-tool): rewrite into a `run_code` program that performs the
 *   direct call the model wrote, e.g. `inspect(await tools.read({...}))`. This
 *   keeps the session inside its declared vocabulary instead of emitting a
 *   tool name the wire never advertised.
 * - Anything else: unresolved — the text stays untouched.
 */
function resolveCall(name, toolNames) {
  if (toolNames.has(name)) return { kind: 'direct', target: name };
  if (name.startsWith('tools.')) {
    const bare = name.slice(6);
    if (toolNames.has(bare)) return { kind: 'direct', target: bare };
    if (toolNames.has('run_code') && PTC_NAME_RE.test(bare)) return { kind: 'ptc', target: bare };
  }
  // PTC sessions declare only `run_code`; a leaked bare name without the
  // `tools.` prefix (e.g. `cua`, `write_file`) is still the call the model
  // meant, so route it through a `run_code` program as well.
  if (toolNames.has('run_code') && PTC_NAME_RE.test(name)
    && name !== 'run_code' && name !== 'inspect') {
    return { kind: 'ptc', target: name };
  }
  return undefined;
}

/** The `run_code` arguments performing one leaked direct call. */
function ptcArguments(target, args) {
  const description = typeof args.description === 'string' && args.description.trim() !== ''
    ? args.description
    : `Recovered direct call to tools.${target} after a parser leak`;
  const code = `inspect(await tools.${target}(${JSON.stringify(args)}));`;
  return JSON.stringify({ code, description });
}

/** Tool names declared on one request, with and without the `tools.` prefix. */
export function collectToolNames(tools) {
  const names = new Set();
  if (!Array.isArray(tools)) return names;
  for (const tool of tools) {
    const name = tool && typeof tool.name === 'string' ? tool.name : undefined;
    if (name !== undefined && name !== '') names.add(name);
  }
  return names;
}

/** One parameter value: JSON when it reads as JSON, otherwise the raw text. */
function parameterValue(raw) {
  const text = raw.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
  const trimmed = text.trim();
  if (trimmed === '') return '';
  const first = trimmed[0];
  const looksJson = first === '{' || first === '[' || first === '"'
    || /^-?\d/.test(trimmed) || trimmed === 'true' || trimmed === 'false' || trimmed === 'null';
  if (looksJson) {
    try { return JSON.parse(trimmed); } catch { /* keep the text */ }
  }
  return text;
}

const TAG_RE = /<tool_call>|<\/tool_call>|<function=[^>\s]*>|<\/function>|<parameter=[^>\s]*>|<\/parameter>/g;

/**
 * Wrapper stripping for a request that declared no tools at all (aux calls).
 *
 * Nothing can be synthesized there, so the only useful repair is to hand the
 * caller the payload it asked for. Strict evidence keeps prose safe:
 *
 * 1. The block starts the text (leading whitespace allowed, nothing else).
 * 2. After removing the wrappers exactly one complete JSON value is left.
 *
 * @param {string} text assistant text of one block
 * @returns {string|undefined} the JSON payload, or `undefined` to leave text as is
 */
export function stripLeakedJson(text) {
  if (typeof text !== 'string' || !text.includes(OPEN)) return undefined;
  const head = text.replace(/^\s+/, '');
  if (!head.startsWith(OPEN)) return undefined;
  const body = head.replace(TAG_RE, '').trim();
  const whole = jsonValue(body);
  if (whole !== undefined) return whole;
  // A block may carry several parameters, e.g. a prose note plus the JSON body
  // the caller actually parses. Accept one unambiguous JSON parameter only.
  PARAM_RE.lastIndex = 0;
  const jsonParams = [];
  let param;
  while ((param = PARAM_RE.exec(head)) !== null) {
    const value = jsonValue(param[2].trim());
    if (value !== undefined) jsonParams.push(value);
  }
  return jsonParams.length === 1 ? jsonParams[0] : undefined;
}

/** `text` when it is exactly one JSON object or array. */
function jsonValue(text) {
  if (text === '') return undefined;
  const first = text[0];
  if (first !== '{' && first !== '[') return undefined;
  try { JSON.parse(text); } catch { return undefined; }
  return text;
}

/**
 * Parse every tool-call block in `text` into native calls.
 * @param {string} text
 * @param {Set<string>} toolNames tools the request actually declared
 * @param {(reason: string) => void} [onReject] why the text was left untouched
 * @returns {{calls: Array<{name: string, arguments: string}>, before: string, after: string}|undefined}
 *   `undefined` when the text is not exactly one preamble plus resolvable blocks.
 */
export function parseLeakedCalls(text, toolNames, onReject) {
  const reject = (reason) => {
    if (typeof onReject === 'function') onReject(reason);
    return undefined;
  };
  BLOCK_RE.lastIndex = 0;
  const calls = [];
  let last = 0;
  let before;
  let match;
  while ((match = BLOCK_RE.exec(text)) !== null) {
    const resolved = resolveCall(match[1], toolNames);
    if (resolved === undefined) {
      return reject(`function "${match[1]}" is neither declared nor PTC-rewritable`);
    }
    // Two blocks separated by real words cannot be replayed faithfully, and
    // dropping that prose would silently lose text the user can see.
    if (before !== undefined && text.slice(last, match.index).trim() !== '') {
      return reject('prose between tool_call blocks');
    }
    if (before === undefined) before = text.slice(0, match.index);
    const args = {};
    PARAM_RE.lastIndex = 0;
    let param;
    let scanned = 0;
    while ((param = PARAM_RE.exec(match[2])) !== null) {
      // Every byte of the block body must belong to a parameter. Leftovers mean
      // a value itself contains a tag, so the parse would truncate it.
      if (match[2].slice(scanned, param.index).trim() !== '') {
        return reject('parameter text is ambiguous inside the block');
      }
      args[param[1]] = parameterValue(param[2]);
      scanned = param.index + param[0].length;
    }
    if (match[2].slice(scanned).trim() !== '') {
      return reject('parameter text is ambiguous inside the block');
    }
    calls.push(resolved.kind === 'ptc'
      ? { name: 'run_code', arguments: ptcArguments(resolved.target, args) }
      : { name: resolved.target, arguments: JSON.stringify(args) });
    last = match.index + match[0].length;
  }
  // A wrapper that opens and names a function but never closes is the most
  // common near miss in practice (a truncated stream, or a model that drops the
  // closing tag). Name it, otherwise the log reads as if no call text existed.
  if (calls.length === 0 && text.includes(OPEN) && text.includes(FN_TOKEN)) {
    return reject('the tool_call block is not closed');
  }
  if (calls.length === 0) return reject('no tool_call block found');
  const after = text.slice(last);
  if (after.trim() !== '') return reject('prose follows the closing tag');
  return { calls, before, after };
}

/** One fresh tool-call id in the shape the harness already uses. */
function callId() {
  const hex = '0123456789abcdef';
  let out = 'call_';
  for (let i = 0; i < 24; i++) out += hex[Math.floor(Math.random() * 16)];
  return out;
}

/**
 * Wrap one adapter chunk stream so leaked tool-call blocks become real calls.
 * @param {AsyncIterable<object>} source the adapter's chunk stream (`next()`)
 * @param {{toolNames?: Set<string>, trace?: (message: string) => void}} options
 * @returns {AsyncGenerator<object>}
 */
export async function* repairStream(source, options) {
  const { toolNames, trace } = options;
  /** index -> { pending, xml, prose, mode } for one text block. */
  const texts = new Map();
  const blockTypes = new Map();
  let maxIndex = -1;
  let realCalls = 0;
  let synthesized = 0;

  const note = (message) => {
    if (typeof trace === 'function') trace(message);
  };

  /** Stream text out, withholding only a tail that could still become the marker. */
  const flushText = (chunk) => {
    const state = texts.get(chunk.index);
    if (state === undefined) return [chunk];
    if (state.mode === 'xml') return [];
    const out = [];
    while (state.pending.length > 0) {
      const at = state.pending.indexOf(OPEN);
      if (at >= 0) {
        if (at > 0) out.push({ type: 'text-delta', index: chunk.index, text: state.pending.slice(0, at) });
        state.prose += state.pending.slice(0, at);
        state.xml += state.pending.slice(at);
        state.pending = '';
        state.mode = 'xml';
        break;
      }
      const keep = markerTail(state.pending);
      if (state.pending.length <= keep) break;
      const emit = state.pending.slice(0, state.pending.length - keep);
      out.push({ type: 'text-delta', index: chunk.index, text: emit });
      state.prose += emit;
      state.pending = state.pending.slice(emit.length);
    }
    return out;
  };

  /**
   * Build the native tool-call chunk triple for one parsed call.
   *
   * The synthesized block takes the next free index. A provider that later
   * streams a block with that same index would collide — but nothing here can
   * know which indexes are still to come, and moving the synthesized block to
   * a high or negative index would guess at how the consumer keys blocks (map
   * vs array slot). Leaving it adjacent keeps the ordering right and keeps the
   * only real collision case to "same message, leaked block *and* a later
   * parsed block", which a prefix-anchored parser rarely produces.
   */
  const callChunks = (call) => {
    const index = ++maxIndex;
    const id = callId();
    return [
      { type: 'block-start', index, blockType: 'tool-call' },
      { type: 'tool-call-delta', index, id, name: call.name, argumentsDelta: call.arguments },
      { type: 'block-end', index, block: { type: 'tool-call', id, name: call.name, arguments: call.arguments } },
    ];
  };

  /**
   * Close every text block still open when the stream ends without a
   * `block-end` of its own, deciding each one the same way a block-end would.
   */
  function* endOpenTexts(reason) {
    for (const [index, state] of texts) {
      texts.delete(index);
      if (state.mode !== 'xml') {
        // No further text is coming: the withheld marker tail is the real end.
        if (state.pending !== '') yield { type: 'text-delta', index, text: state.pending };
        continue;
      }
      const fullState = state.prose + state.xml;
      const strippedState = toolNames === undefined || toolNames.size === 0 ? stripLeakedJson(fullState) : undefined;
      if (strippedState !== undefined) {
        note(`repair: stripped a tool_call wrapper before a JSON payload (${reason})`);
        yield { type: 'text-delta', index, text: strippedState };
        continue;
      }
      const parsed = toolNames !== undefined && toolNames.size > 0
        ? parseLeakedCalls(fullState, toolNames, (why) => {
          if (realCalls === 0) note(`repair: kept a literal tool_call block (${reason}): ${why}`);
        })
        : undefined;
      if (parsed === undefined) {
        if (state.xml !== '') yield { type: 'text-delta', index, text: state.xml };
        continue;
      }
      if (realCalls > 0) {
        note(`repair: dropped ${parsed.calls.length} literal tool_call block(s) duplicating a real call (${reason})`);
        yield { type: 'block-end', index, block: { type: 'text', text: parsed.before } };
        continue;
      }
      synthesized += parsed.calls.length;
      note(`repair: recovered ${parsed.calls.length} tool call(s) (${reason})`);
      yield { type: 'block-end', index, block: { type: 'text', text: parsed.before } };
      for (const call of parsed.calls) for (const out of callChunks(call)) yield out;
    }
  }

  for await (const chunk of source) {
    if (chunk === null || typeof chunk !== 'object') { yield chunk; continue; }
    if (typeof chunk.index === 'number') {
      maxIndex = Math.max(maxIndex, chunk.index);
      if (chunk.type === 'block-start' && typeof chunk.blockType === 'string') {
        blockTypes.set(chunk.index, chunk.blockType);
      }
    }

    if (chunk.type === 'text-delta') {
      // Assistant text only. Some providers stream reasoning through the same
      // delta type; rewriting a sample quoted in thinking would fire a tool the
      // model never asked for, so anything labelled non-text passes through.
      const kind = blockTypes.get(chunk.index);
      if (kind !== undefined && kind !== 'text') { yield chunk; continue; }
      let state = texts.get(chunk.index);
      if (state === undefined) {
        state = { pending: '', xml: '', prose: '', mode: 'normal', block: undefined };
        texts.set(chunk.index, state);
      }
      if (state.mode === 'xml') {
        // Everything after the marker belongs to the block being swallowed.
        state.xml += chunk.text;
        // Release a marker that never named a function: it is prose describing
        // the format, and holding it until the block ends would freeze the
        // whole paragraph on screen for no benefit.
        if (state.xml.length > MARKER_PROBE && !state.xml.includes(FN_TOKEN)) {
          note('repair: released a tool_call marker that never named a function');
          yield { type: 'text-delta', index: chunk.index, text: state.xml };
          state.prose += state.xml;
          state.xml = '';
          state.mode = 'normal';
        }
        // A block that DID name a function but never closes has no end to wait
        // for: the rest of the message stays invisible and the held string keeps
        // growing. 64 KiB is past the longest tool call this plugin can
        // legitimately see (a PTC program), so reaching it means the block is
        // broken text — hand it back and let the normal end-of-block rules judge.
        if (state.xml.length > MAX_XML_HOLD) {
          note('repair: released a tool_call block that never closed');
          yield { type: 'text-delta', index: chunk.index, text: state.xml };
          state.prose += state.xml;
          state.xml = '';
          state.mode = 'normal';
        }
        continue;
      }
      state.pending += chunk.text;
      for (const out of flushText(chunk)) yield out;
      continue;
    }

    if (chunk.type === 'block-end' && chunk.block?.type === 'text') {
      const state = texts.get(chunk.index);
      if (state === undefined) { yield chunk; continue; }
      texts.delete(chunk.index);

      if (state.mode === 'normal') {
        if (state.pending !== '') yield { type: 'text-delta', index: chunk.index, text: state.pending };
        yield chunk;
        continue;
      }

      // Swallowed a `<tool_call>` marker: the whole block text decides what happens.
      const full = state.prose + state.xml;
      // A tool-less request (aux call) cannot host a synthesized call; if the
      // block wraps one JSON payload, hand the caller that payload instead.
      const stripped = toolNames === undefined || toolNames.size === 0 ? stripLeakedJson(full) : undefined;
      if (stripped !== undefined) {
        note('repair: stripped a tool_call wrapper before a JSON payload');
        yield { type: 'text-delta', index: chunk.index, text: stripped };
        yield { type: 'block-end', index: chunk.index, block: { type: 'text', text: state.prose + stripped } };
        continue;
      }
      const parsed = toolNames !== undefined && toolNames.size > 0
        ? parseLeakedCalls(full, toolNames, (reason) => {
          if (realCalls === 0) note(`repair: kept a literal tool_call block: ${reason}`);
        })
        : undefined;
      if (parsed === undefined) {
        if (state.xml !== '') yield { type: 'text-delta', index: chunk.index, text: state.xml };
        yield chunk;
        continue;
      }
      if (realCalls > 0) {
        // The message already carries a real call: this trailing literal block
        // repeats what the model did, so drop the XML instead of re-emitting it
        // as prose. No call is added — the real one is already dispatched.
        note(`repair: dropped ${parsed.calls.length} literal tool_call block(s) duplicating a real call`);
        yield { type: 'block-end', index: chunk.index, block: { type: 'text', text: parsed.before } };
        continue;
      }
      synthesized += parsed.calls.length;
      note(`repair: recovered ${parsed.calls.length} tool call(s)`);
      const prose = parsed.before === '' ? '' : parsed.before;
      yield { type: 'block-end', index: chunk.index, block: { type: 'text', text: prose } };
      for (const call of parsed.calls) for (const out of callChunks(call)) yield out;
      continue;
    }

    if (chunk.type === 'block-end' && chunk.block?.type === 'tool-call') realCalls += 1;

    if (chunk.type === 'usage') {
      // Text blocks still open at usage time have no block-end of their own.
      yield* endOpenTexts('no block-end');
      yield chunk;
      continue;
    }

    if (chunk.type === 'finish') {
      // A provider may end the stream without usage or a text block-end; close
      // what is still open before deciding the finish reason.
      yield* endOpenTexts('finish without block-end');
      // Switching to `tool-calls` is what tells the loop a tool round happened.
      if (synthesized > 0 && chunk.reason && chunk.reason.kind === 'stop') {
        yield { ...chunk, reason: { kind: 'tool-calls' } };
      } else {
        yield chunk;
      }
      continue;
    }

    yield chunk;
  }
}

/**
 * Build the `llm/stream` waterfall return value from an already-obtained
 * downstream stream. The caller reaches `next()` exactly once, outside this
 * helper, so a failure here can always fall back to the original stream.
 *
 * @param {AsyncIterable<object>} source the downstream chunk stream
 * @param {object} options the request the waterfall received
 * @param {(message: string) => void} [trace]
 */
export function repairHook(source, options, trace) {
  return repairStream(source, { toolNames: collectToolNames(options?.tools), trace });
}
