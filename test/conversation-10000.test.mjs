/**
 * Fifth corpus: 10000 messages
 *   25 leak shapes x 4 declared tool sets x 10 stream shells x 10 splits = 10000.
 *
 * Same fixtures as the 1000-case run (./conversation-spec.mjs), but every
 * message is replayed through all ten splits (whole / halves / thirds /
 * mid-marker / byte / 2 / 4 / 16 / fibonacci / seeded-random). Two properties
 * are asserted per message:
 *
 *   1. the outcome matches what ./spec.mjs derives independently, and
 *   2. all ten splits of one message fold to a byte-identical signature.
 *
 * (2) is the one the 1000-case run cannot prove: it only compares two splits.
 * A hold-back window that is too short survives a single favourable split and
 * dies here.
 *
 * Run: node test/conversation-10000.test.mjs
 */
import { block, SETS, specOutcome, piecesOf, OPEN } from './spec.mjs';
import { SHAPES, SHELLS, SPLITS, foldBlocks, play } from './conversation-spec.mjs';

const failures = [];
const tally = { recovered: 0, dropped: 0, kept: 0, stripped: 0 };
let messages = 0;
const signatureOf = (r) => JSON.stringify([r.calls.map((c) => [c.name, c.arguments]), [...r.byIndex.entries()], r.finish]);

for (const shape of SHAPES) {
  const text = shape.build();
  for (const [setKey, tools] of Object.entries(SETS)) {
    for (const shell of SHELLS) {
      const want = shell.want(text, tools);
      const realCount = shell.id === 'real-call-first' ? 1 : 0;
      const thoughtShell = shell.id === 'thinking-same-text' || shell.id === 'thinking-then-leak';
      const label = `${shape.id}/${setKey}/${shell.id}`;
      const sigs = new Map();

      for (const split of SPLITS) {
        const out = await play(shell.build(text, split.pieces(text), tools), tools);
        const res = foldBlocks(out);
        const bodyText = [...res.byIndex.entries()]
          .filter(([key]) => !(key === 0 && thoughtShell))
          .map(([, value]) => value)
          .join('');
        const tag = `${label}#${split.id}`;

        if (res.calls.length - realCount !== want.calls) failures.push(`${tag}: call count want ${want.calls} got ${res.calls.length - realCount}`);
        if (res.finish !== want.finish) failures.push(`${tag}: finish want ${want.finish} got ${res.finish}`);
        if (bodyText !== want.text) failures.push(`${tag}: text want ${JSON.stringify(want.text)} got ${JSON.stringify(bodyText)}`);
        if (want.thought !== undefined && (res.byIndex.get(0) || '') !== want.thought) {
          failures.push(`${tag}: thinking dropped or altered`);
        }
        if (want.keptWhole && !want.text.endsWith(text)) failures.push(`${tag}: a kept block must be left exactly as received`);
        if (want.calls > 0 && bodyText.includes(OPEN)) failures.push(`${tag}: marker survived into prose`);
        for (const call of res.calls.slice(realCount)) {
          if (!tools.has(call.name)) failures.push(`${tag}: undeclared tool name ${call.name}`);
          try { JSON.parse(call.arguments); } catch { failures.push(`${tag}: arguments not JSON`); }
        }

        const sig = signatureOf(res);
        if (!sigs.has(sig)) sigs.set(sig, []);
        sigs.get(sig).push(split.id);
        messages += 1;
      }

      if (sigs.size !== 1) {
        const groups = [...sigs.values()].map((ids) => ids.join(',')).join(' | ');
        failures.push(`${label}: ${sigs.size} different outcomes across 10 splits -> ${groups}`);
      }

      const spec = specOutcome(text, tools);
      if (want.calls > 0) tally.recovered += SPLITS.length;
      else if (shell.id === 'real-call-first' && spec.path === 'recovered') tally.dropped += SPLITS.length;
      else if (spec.path === 'stripped') tally.stripped += SPLITS.length;
      else tally.kept += SPLITS.length;
    }
  }
}

// No state may leak between messages over a 10000-message run.
{
  const tools = SETS.ptc;
  const text = block('tools.read', { file_path: 'x' });
  const first = foldBlocks(await play(SHELLS[0].build(text, piecesOf(text, 'thirds')), tools));
  const again = foldBlocks(await play(SHELLS[0].build(text, piecesOf(text, 'bytes')), tools));
  // Compare name+arguments only: a synthesized call carries a fresh id each
  // message, so ids would differ between two healthy parses.
  const shapeOf = (r) => JSON.stringify(r.calls.map((c) => [c.name, c.arguments]));
  if (shapeOf(first) !== shapeOf(again)) {
    failures.push('session-state: one parse reused state from an earlier message');
  }
}

if (messages !== 10000) failures.push(`message count is ${messages}, expected 10000`);

if (failures.length > 0) {
  console.error(`conversation 10000 FAILED: messages=${messages} failed=${failures.length}\n` + failures.slice(0, 40).join('\n'));
  process.exit(1);
}
const summary = Object.entries(tally).map(([k, v]) => `${k}=${v}`).join(' ');
console.log(`conversation 10000 ok: messages=${messages} ${summary} splits=${SPLITS.length} shells=${SHELLS.length} shapes=${SHAPES.length}`);
