/**
 * Sixth corpus: 10000 messages, OPS-declared tool sets
 *   25 leak shapes x 4 OPS tool sets x 10 stream shells x 10 splits = 10000.
 *
 * The fifth corpus (./conversation-10000.test.mjs) varies the shapes but keeps
 * the four classic tool sets: ptc / classic / mixed / none. On a session that
 * runs in OPS mode the declared names carry the `ops_` prefix
 * (`ops_read_local_file`, `ops_inspect_local_file`, ...), so the interesting
 * question is whether the resolver still lands on the same branch when the
 * declared set is OPS-shaped:
 *
 *   - declared verbatim  -> replay the call as written (kind=direct)
 *   - not declared, but `run_code` is -> rewrite into a `run_code` program
 *   - not declared, no `run_code`     -> leave the block as prose
 *
 * Prefixes, underscores and hyphen-only names are all exercised, because a
 * name-matching rule that passes on `read` can still fail on
 * `ops_write_local_file` or `ops-glob-scan`.
 *
 * Same assertions as corpus five: (1) the outcome matches ./spec.mjs derived
 * independently from the fixtures, and (2) all ten splits of one message fold
 * to a byte-identical signature.
 *
 * Run: node test/ops-corpus-10000.test.mjs
 */
import { block, specOutcome, piecesOf, OPEN } from './spec.mjs';
import { SHAPES, SHELLS, SPLITS, foldBlocks, play } from './conversation-spec.mjs';

/** Four OPS-shaped declared tool sets. */
const OPS_SETS = {
  // A full OPS session: every ops_* tool the harness exposes plus the
  // ordinary shell/read pair the same session also declares.
  opsFull: new Set([
    'ops_read_local_file', 'ops_write_local_file', 'ops_inspect_local_file',
    'ops_glob_scan', 'ops_run_shell', 'ops_list_dir',
    'pwsh', 'read', 'skill', 'web_search', 'ask_user_question',
  ]),
  // A lean OPS session: only the three tools actually used by the shapes,
  // so everything else must be treated as undeclared.
  opsLean: new Set(['ops_read_local_file', 'ops_inspect_local_file', 'pwsh']),
  // OPS plus the PTC meta-tool, which is what a session that switched modes
  // mid-life ends up declaring: the fallback rewrite is reachable.
  opsWithPtc: new Set([
    'run_code', 'ops_read_local_file', 'ops_inspect_local_file',
    'ops_write_local_file', 'pwsh', 'read',
  ]),
  // No declarations at all: nothing may be dispatched, every block stays prose.
  opsNone: new Set(),
};

const failures = [];
const tally = { recovered: 0, dropped: 0, kept: 0, stripped: 0 };
/** Same counters split by declared set, so a lookup gap is visible per set. */
const perSet = {};
let messages = 0;
const signatureOf = (r) => JSON.stringify([r.calls.map((c) => [c.name, c.arguments]), [...r.byIndex.entries()], r.finish]);

for (const shape of SHAPES) {
  const text = shape.build();
  for (const [setKey, tools] of Object.entries(OPS_SETS)) {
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
        // OPS-specific invariant: a replayed call must keep the exact name the
        // model wrote, and the PTC rewrite must be the only substitute allowed.
        for (const call of res.calls.slice(realCount)) {
          if (call.name !== 'run_code' && !tools.has(call.name)) failures.push(`${tag}: name rewritten to an undeclared ${call.name}`);
          if (call.name === 'run_code' && tools.has('run_code')) {
            let program;
            try { program = JSON.parse(call.arguments).code; } catch { program = undefined; }
            if (typeof program !== 'string' || program.length === 0) failures.push(`${tag}: run_code rewrite carries no program`);
          }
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

      const bucket = (perSet[setKey] ||= { recovered: 0, dropped: 0, kept: 0, stripped: 0 });
      if (want.calls > 0) bucket.recovered += SPLITS.length;
      else if (shell.id === 'real-call-first' && spec.path === 'recovered') bucket.dropped += SPLITS.length;
      else if (spec.path === 'stripped') bucket.stripped += SPLITS.length;
      else bucket.kept += SPLITS.length;
    }
  }
}

// No state may leak between messages over a 10000-message OPS run.
{
  const tools = OPS_SETS.opsFull;
  const text = block('ops_read_local_file', { path: 'D:\\a.pdf' });
  const first = foldBlocks(await play(SHELLS[0].build(text, piecesOf(text, 'thirds')), tools));
  const again = foldBlocks(await play(SHELLS[0].build(text, piecesOf(text, 'bytes')), tools));
  const shapeOf = (r) => JSON.stringify(r.calls.map((c) => [c.name, c.arguments]));
  if (shapeOf(first) !== shapeOf(again)) {
    failures.push('session-state: one OPS parse reused state from an earlier message');
  }
}

if (messages !== 10000) failures.push(`message count is ${messages}, expected 10000`);

if (failures.length > 0) {
  console.error(`ops 10000 FAILED: messages=${messages} failed=${failures.length}\n` + failures.slice(0, 40).join('\n'));
  process.exit(1);
}
const summary = Object.entries(tally).map(([k, v]) => `${k}=${v}`).join(' ');
console.log(`ops 10000 ok: messages=${messages} ${summary} splits=${SPLITS.length} shells=${SHELLS.length} shapes=${SHAPES.length} sets=${Object.keys(OPS_SETS).length}`);
for (const [key, bucket] of Object.entries(perSet)) {
  console.log(`  ${key}: ` + Object.entries(bucket).map(([k, v]) => `${k}=${v}`).join(' '));
}
