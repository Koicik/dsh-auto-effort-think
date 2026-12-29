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
 * Shapes and shells live in ./conversation-spec.mjs so the 10000-message run
 * uses the same definitions. Every expectation is derived by ./spec.mjs (which
 * documents the safety contract) and never by the implementation's own parser.
 * Each case is replayed twice with different splits, so a hold-back boundary
 * mistake cannot hide behind one favourable split.
 *
 * Run: node test/conversation-1000.test.mjs
 */
import { block, SETS, specOutcome, piecesOf, OPEN } from './spec.mjs';
import { SHAPES, SHELLS, foldBlocks, play } from './conversation-spec.mjs';

const failures = [];
const tally = { recovered: 0, dropped: 0, kept: 0, stripped: 0 };
let cases = 0;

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
