/**
 * Third corpus: stream shapes and latency, not leak shapes.
 *
 * Three things are checked here that the other corpora cannot see:
 *   1. blocks that are *not* assistant text (reasoning/thinking) must pass
 *      through untouched — a sample quoted in thinking would otherwise fire a
 *      tool the model never asked for,
 *   2. ordinary prose must not be delayed by the marker hold-back window,
 *   3. a stream that ends without `usage` and without a text `block-end` must
 *      still deliver every character.
 *
 * Run: node test/stream-shapes.test.mjs
 */
import { repairStream, parseLeakedCalls } from '../src/repair.js';
import { OPEN, FN, PAR, PARC, FNC, CLOSE } from './spec.mjs';

const failures = [];
const check = (name, ok, detail = '') => {
  if (!ok) failures.push(detail === '' ? name : `${name}: ${detail}`);
};

const PTC = new Set(['run_code']);
const CLASSIC = new Set(['pwsh', 'read']);

async function run(chunks, tools) {
  async function* source() { for (const chunk of chunks) yield chunk; }
  const out = [];
  for await (const chunk of repairStream(source(), { toolNames: tools, trace: () => {} })) out.push(chunk);
  return out;
}

const fold = (out) => {
  let text = '';
  const texts = [];
  const calls = [];
  let finish;
  for (const chunk of out) {
    if (chunk.type === 'text-delta') { text += chunk.text; texts.push(chunk); }
    if (chunk.type === 'block-end' && chunk.block?.type === 'tool-call') calls.push(chunk.block);
    if (chunk.type === 'finish') finish = chunk.reason?.kind;
  }
  return { text, calls, finish, deltas: texts };
};

const leak = OPEN + FN + 'tools.read>' + PAR + 'file_path>\nx\n' + PARC + FNC + CLOSE;

async function main() {
// 1. Reasoning blocks must never be rewritten, even when they quote a full
//    resolvable block. Both common labels are covered.
for (const blockType of ['reasoning', 'thinking']) {
  const chunks = [
    { type: 'block-start', index: 0, blockType },
    { type: 'text-delta', index: 0, text: '我先看一下这个示例：' + leak },
    { type: 'block-end', index: 0, block: { type: 'reasoning', text: '我先看一下这个示例：' + leak } },
    { type: 'block-start', index: 1, blockType: 'text' },
    { type: 'text-delta', index: 1, text: '就是这样。' },
    { type: 'block-end', index: 1, block: { type: 'text', text: '就是这样。' } },
    { type: 'usage', usage: { outputTokens: 1 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ];
  const res = fold(await run(chunks, PTC));
  check(`${blockType}-untouched`, res.calls.length === 0, `calls=${res.calls.length}`);
  check(`${blockType}-text-intact`, res.text.includes(leak), `text=${JSON.stringify(res.text).slice(0, 80)}`);
  check(`${blockType}-finish`, res.finish === 'stop', `finish=${res.finish}`);
  // The delta for the reasoning block must be forwarded byte-for-byte.
  const first = res.deltas.find((d) => d.index === 0);
  check(`${blockType}-delta-passthrough`, first !== undefined && first.text === '我先看一下这个示例：' + leak);
}

// 2. Latency: plain prose without a marker must be forwarded as each delta
//    arrives, not withheld for ten characters.
{
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: '你好' },
    { type: 'text-delta', index: 0, text: '，世界。' },
  ];
  const out = await run(chunks, PTC);
  const deltas = out.filter((c) => c.type === 'text-delta');
  check('latency-first-delta-emitted', deltas.length >= 1 && deltas[0].text.startsWith('你好'),
    `deltas=${JSON.stringify(deltas.map((d) => d.text))}`);
  const emitted = deltas.reduce((acc, d) => acc + d.text.length, 0);
  check('latency-no-withholding', emitted === 6, `emitted=${emitted}`);
}

// 3. A tail that could still become the marker must stay withheld, and the
//    marker must still be detected when completed afterwards.
{
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: '看看 <tool' },
  ];
  const out = await run(chunks, PTC);
  const emitted = out.filter((c) => c.type === 'text-delta').map((c) => c.text).join('');
  check('partial-marker-withheld', emitted === '看看 ', `emitted=${JSON.stringify(emitted)}`);
}

// 4. Loose '<' in prose (a comparison sign) must pass through untouched.
{
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: '要求 a < b 且 ' },
    { type: 'text-delta', index: 0, text: 'b > c。' },
    { type: 'block-end', index: 0, block: { type: 'text', text: '要求 a < b 且 b > c。' } },
    { type: 'finish', reason: { kind: 'stop' } },
  ];
  const res = fold(await run(chunks, PTC));
  check('loose-angle-intact', res.text === '要求 a < b 且 b > c。', `text=${JSON.stringify(res.text)}`);
  check('loose-angle-no-call', res.calls.length === 0);
}

// 5. No text block-end, no usage: only finish. Everything must still arrive.
{
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: '普通正文，没有块标记。' },
    { type: 'finish', reason: { kind: 'stop' } },
  ];
  const res = fold(await run(chunks, PTC));
  check('finish-only-text', res.text === '普通正文，没有块标记。', `text=${JSON.stringify(res.text)}`);
}

// 6. No text block-end, no usage, only finish — plus a real leak at the end.
{
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: '我来读一下这个文件。' },
    { type: 'text-delta', index: 0, text: leak },
    { type: 'finish', reason: { kind: 'stop' } },
  ];
  const res = fold(await run(chunks, PTC));
  check('finish-only-recovered', res.calls.length === 1, `calls=${res.calls.length}`);
  check('finish-only-prose', res.text === '我来读一下这个文件。', `text=${JSON.stringify(res.text)}`);
  check('finish-only-flipped', res.finish === 'tool-calls', `finish=${res.finish}`);
}

// 7. No block-start at all: a bare text-delta stream must still repair.
{
  const chunks = [
    { type: 'text-delta', index: 0, text: '读文件：' + leak },
    { type: 'block-end', index: 0, block: { type: 'text', text: '读文件：' + leak } },
    { type: 'usage', usage: { outputTokens: 1 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ];
  const res = fold(await run(chunks, CLASSIC));
  check('bare-delta-recovered', res.calls.length === 1, `calls=${res.calls.length}`);
  check('bare-delta-name', res.calls[0]?.name === 'read', `name=${res.calls[0]?.name}`);
}

// 8. Two text blocks in one stream are independent: a leak in the second must
//    not disturb the first, and the first must not be swallowed.
{
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: '第一段。' },
    { type: 'block-end', index: 0, block: { type: 'text', text: '第一段。' } },
    { type: 'block-start', index: 1, blockType: 'text' },
    { type: 'text-delta', index: 1, text: leak },
    { type: 'block-end', index: 1, block: { type: 'text', text: leak } },
    { type: 'usage', usage: { outputTokens: 1 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ];
  const res = fold(await run(chunks, CLASSIC));
  check('two-text-blocks-call', res.calls.length === 1, `calls=${res.calls.length}`);
  check('two-text-blocks-text', res.text === '第一段。', `text=${JSON.stringify(res.text)}`);
}

// 9. Throughput guard: 100k characters delivered in small deltas must stay
//    fast, because every text message on the wire passes through here.
{
  const body = 'x'.repeat(100000);
  const chunks = [{ type: 'block-start', index: 0, blockType: 'text' }];
  for (let i = 0; i < body.length; i += 3) chunks.push({ type: 'text-delta', index: 0, text: body.slice(i, i + 3) });
  chunks.push({ type: 'block-end', index: 0, block: { type: 'text', text: body } });
  chunks.push({ type: 'usage', usage: { outputTokens: 1 } });
  chunks.push({ type: 'finish', reason: { kind: 'stop' } });
  const started = process.hrtime.bigint();
  const res = fold(await run(chunks, PTC));
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  check('throughput-text-intact', res.text === body, `len=${res.text.length}`);
  check('throughput-under-1s', ms < 1000, `${ms.toFixed(0)}ms`);
  if (ms >= 1000) failures.push(`throughput detail: ${ms.toFixed(0)}ms for 100k chars`);
}

// 10. A paragraph that merely mentions the marker must not stay frozen until
//     the block ends: the prose has to arrive while it streams.
{
  const tail = '这里只是说明格式，并没有真的调用任何工具，所以这段文字应该照常显示。'.repeat(4);
  const out = await run([
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: OPEN },
    { type: 'text-delta', index: 0, text: tail },
  ], CLASSIC);
  const emitted = out.filter((c) => c.type === 'text-delta').map((c) => c.text).join('');
  check('mention-released', emitted.includes('这里只是说明'), `emitted=${emitted.length} chars`);
  check('mention-marker-visible', emitted.startsWith(OPEN), 'marker was swallowed from prose');
  check('mention-complete', emitted === OPEN + tail, `len=${emitted.length}`);
}

// 11. The probe must not disturb a genuine leak whose function follows at once.
{
  const out = await run([
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: '我先读。' + leak },
    { type: 'block-end', index: 0, block: { type: 'text', text: '我先读。' + leak } },
    { type: 'finish', reason: { kind: 'stop' } },
  ], CLASSIC);
  const res = fold(out);
  check('probe-does-not-break-leak', res.calls.length === 1, `calls=${res.calls.length}`);
  check('probe-prose', res.text === '我先读。', `text=${JSON.stringify(res.text)}`);
}

// 12. The text block delivered at block-end must equal what the deltas already
//     said, otherwise a consumer that appends would show the text twice.
{
  const body = '正文一。' + leak;
  const out = await run([
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: body },
    { type: 'block-end', index: 0, block: { type: 'text', text: body } },
    { type: 'finish', reason: { kind: 'stop' } },
  ], CLASSIC);
  const res = fold(out);
  const blockText = out.filter((c) => c.type === 'block-end' && c.block?.type === 'text').at(-1)?.block.text;
  check('block-text-matches-deltas', blockText === res.text, `block=${JSON.stringify(blockText)} deltas=${JSON.stringify(res.text)}`);
}

// 13. The common near miss: a wrapper that names a function but never closes.
//     It must be kept, and the log must say so instead of "no block found",
//     because that wording makes a real leak attempt invisible in the trace.
{
  const text = '我这就读。' + OPEN + FN + 'read>' + PAR + 'file_path>\nx\n' + PARC + FNC;
  let reason = '';
  const got = parseLeakedCalls(text, CLASSIC, (why) => { reason = why; });
  check('unclosed-kept', got === undefined, `got=${JSON.stringify(got && got.calls)}`);
  check('unclosed-reason', reason === 'the tool_call block is not closed', `reason=${reason}`);
}

  if (failures.length > 0) {
    console.error(`stream shapes FAILED: ${failures.length}\n` + failures.join('\n'));
    process.exit(1);
  }
  console.log('stream shapes ok: 13 groups (reasoning/thinking passthrough, latency, partial marker, loose angle, finish-only ×2, bare delta, two blocks, throughput, mention-release, probe, block-text, unclosed-block)');
}

main().catch((error) => { console.error(error); process.exit(1); });
