// Offline checks for the tool-call leak repair. Run: node test/repair.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { repairStream, parseLeakedCalls, stripLeakedJson } from '../src/repair.js';

const OPEN = '<' + 'tool_call>';
const CLOSE = '<' + '/tool_call>';
const FN = '<' + 'function=';
const FNC = '<' + '/function>';
const PAR = '<' + 'parameter=';
const PARC = '<' + '/parameter>';

const fixtures = JSON.parse(fs.readFileSync(new URL('./leak-fixtures.json', import.meta.url), 'utf8'));
const TOOLS = new Set(['skill', 'pwsh', 'read', 'user_terminal_list', 'web_search', 'ask_user_question', 'run_code',
  'mnemon_recall', 'load_workspace_dependencies', 'mnemon_document']);

async function drive(chunks, tools = TOOLS) {
  async function* source() { for (const c of chunks) yield c; }
  const out = [];
  for await (const c of repairStream(source(), { toolNames: tools, trace: () => {} })) out.push(c);
  return out;
}

const fold = (chunks) => {
  const blocks = [];
  let finish;
  let text = '';
  for (const c of chunks) {
    if (c.type === 'text-delta') text += c.text;
    if (c.type === 'block-end') blocks.push(c.block);
    if (c.type === 'finish') finish = c.reason;
  }
  return { blocks, finish, text };
};

const asChunks = (full, splits = [0.33, 0.66]) => {
  const cuts = splits.map((f) => Math.floor(full.length * f));
  const parts = [];
  let prev = 0;
  for (const cut of cuts) { parts.push(full.slice(prev, cut)); prev = cut; }
  parts.push(full.slice(prev));
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    { type: 'reasoning-delta', index: 0, text: 'thinking' },
    { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'thinking' } },
    { type: 'block-start', index: 1, blockType: 'text' },
  ];
  for (const p of parts) chunks.push({ type: 'text-delta', index: 1, text: p });
  chunks.push({ type: 'block-end', index: 1, block: { type: 'text', text: full } });
  chunks.push({ type: 'usage', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } });
  chunks.push({ type: 'finish', reason: { kind: 'stop' }, replayState: { response: { kind: 'x' }, blocks: [{}, {}] } });
  return chunks;
};

let checked = 0;

// 1. Real leaked turns split into recoverable and literal (prose quoting the format).
for (const fx of fixtures) {
  const recoverable = fx.realCalls === 0 && parseLeakedCalls(fx.text, TOOLS) !== undefined;
  const { blocks, finish, text } = fold(await drive(asChunks(fx.text)));
  const calls = blocks.filter((b) => b.type === 'tool-call');
  const texts = blocks.filter((b) => b.type === 'text');
  if (recoverable) {
    const expected = parseLeakedCalls(fx.text, TOOLS);
    assert.ok(calls.length >= 1, `no call recovered for ${fx.session}`);
    assert.equal(finish.kind, 'tool-calls', `finish not upgraded for ${fx.session}`);
    assert.ok(!text.includes(OPEN), `raw marker still streamed for ${fx.session}`);
    assert.equal(texts.length, 1);
    assert.ok(!texts[0].text.includes(OPEN), `block text still carries the marker for ${fx.session}`);
    assert.equal(texts[0].text, expected.before, `preamble mismatch for ${fx.session}`);
    for (const call of calls) {
      assert.ok(TOOLS.has(call.name), `unknown tool name ${call.name}`);
      assert.doesNotThrow(() => JSON.parse(call.arguments));
    }
    checked++;
  } else {
    assert.equal(calls.length, 0, `unexpected call synthesized for ${fx.session}`);
    assert.equal(texts[0].text, fx.text, `literal text was mangled for ${fx.session}`);
    checked++;
  }
}

// 2. A turn that already had genuine calls never gains a second call.
for (const fx of fixtures) {
  if (fx.realCalls === 0) continue;
  const chunks = asChunks(fx.text);
  const withCall = chunks.slice(0, -2).concat([
    { type: 'block-start', index: 2, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 2, id: 'call_x', name: 'pwsh', argumentsDelta: '{}' },
    { type: 'block-end', index: 2, block: { type: 'tool-call', id: 'call_x', name: 'pwsh', arguments: '{}' } },
    chunks.at(-2), chunks.at(-1),
  ]);
  const { blocks } = fold(await drive(withCall));
  assert.equal(blocks.filter((b) => b.type === 'tool-call').length, 1, `extra call synthesized for ${fx.session}`);
  checked++;
}

// 2b. A real call first, then a trailing literal block that repeats it: the XML
//     must be dropped from the transcript, without adding a second call.
const lateBlock = 'preamble' + OPEN + FN + 'tools.read>' + PAR + 'file_path>' + '\nx\n' + PARC + FNC + CLOSE;
const callFirst = [
  { type: 'block-start', index: 0, blockType: 'tool-call' },
  { type: 'tool-call-delta', index: 0, id: 'c0', name: 'read', argumentsDelta: '{"file_path":"x"}' },
  { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'c0', name: 'read', arguments: '{"file_path":"x"}' } },
  { type: 'block-start', index: 1, blockType: 'text' },
  { type: 'text-delta', index: 1, text: 'preamble' },
  { type: 'text-delta', index: 1, text: lateBlock.slice('preamble'.length) },
  { type: 'block-end', index: 1, block: { type: 'text', text: lateBlock } },
  { type: 'usage', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } },
  { type: 'finish', reason: { kind: 'tool-calls' } },
];
const dupOut = fold(await drive(callFirst));
assert.equal(dupOut.blocks.filter((b) => b.type === 'tool-call').length, 1, 'the real call must not be duplicated');
assert.equal(dupOut.text, 'preamble', 'the trailing literal block must be dropped from the text');
assert.ok(!dupOut.text.includes(OPEN), 'no marker may survive next to a real call');
checked++;

// 3. An undeclared name: PTC-rewritten when run_code is declared, else kept.
const unknown = 'preamble' + OPEN + FN + 'tools.nope>' + PAR + 'x>' + '\n1\n' + PARC + FNC + CLOSE;
const ptcParsed = parseLeakedCalls(unknown, TOOLS);
assert.ok(ptcParsed !== undefined, 'tools.nope should rewrite via run_code when run_code is declared');
assert.equal(ptcParsed.calls[0].name, 'run_code');
const ptcArgs = JSON.parse(ptcParsed.calls[0].arguments);
assert.ok(ptcArgs.code.includes('inspect(await tools.nope('), 'ptc code must call the leaked tool');
assert.ok(ptcArgs.description.trim() !== '', 'run_code description is required');
assert.equal(parseLeakedCalls(unknown, new Set(['pwsh', 'read'])), undefined, 'no run_code declared: stays text');

// 4. Prose after the closing tag stays text.
const trailing = 'preamble' + OPEN + FN + 'tools.skill>' + PAR + 'name>' + '\noffice\n' + PARC + FNC + CLOSE + ' and then some words';
assert.equal(parseLeakedCalls(trailing, TOOLS), undefined);

// 5. Ordinary prose streams through untouched.
const plain = 'just a normal answer with <tool_like> text and no call.';
const plainOut = fold(await drive(asChunks(plain)));
assert.equal(plainOut.text, plain);
assert.equal(plainOut.finish.kind, 'stop');

// 6. Delta-only providers (no text block-end) are repaired before usage.
const noBlockEnd = asChunks(fixtures.find((f) => f.realCalls === 0).text).filter((c) => !(c.type === 'block-end' && c.block?.type === 'text'));
const noBlockEndOut = fold(await drive(noBlockEnd));
assert.ok(noBlockEndOut.blocks.some((b) => b.type === 'tool-call'));
assert.equal(noBlockEndOut.finish.kind, 'tool-calls');

// 7. Parameter values: JSON structures parse, free text stays a string.
const mixed = 'pre' + OPEN + FN + 'tools.ask_user_question>' + PAR + 'questions>' + '\n[{"label":"a"}]' + PARC + PAR + 'note>' + '\nline1\nline2\n' + PARC + FNC + CLOSE;
const parsed = parseLeakedCalls(mixed, TOOLS);
assert.equal(parsed.calls.length, 1);
const args = JSON.parse(parsed.calls[0].arguments);
assert.deepEqual(args.questions, [{ label: 'a' }]);
assert.equal(args.note, 'line1\nline2');
assert.equal(parsed.before, 'pre');

// 8. PTC session end to end: a bare leak of tools.read with only run_code
//    declared becomes exactly one run_code call carrying the model's intent.
const RUN_CODE_ONLY = new Set(['run_code']);
const ptcLeak = OPEN + FN + 'tools.read>' + PAR + 'file_path>' + '\nD:\\a\\b.txt\n' + PARC + FNC + CLOSE;
const ptcOut = fold(await drive(asChunks(ptcLeak), RUN_CODE_ONLY));
const ptcCalls = ptcOut.blocks.filter((b) => b.type === 'tool-call');
assert.equal(ptcCalls.length, 1);
assert.equal(ptcCalls[0].name, 'run_code');
const runArgs = JSON.parse(ptcCalls[0].arguments);
assert.ok(runArgs.code.includes('inspect(await tools.read({"file_path":"D:\\\\a\\\\b.txt"}))'), `unexpected code: ${runArgs.code}`);
assert.ok(!ptcOut.text.includes(OPEN), 'leaked marker must not reach the text');
assert.equal(ptcOut.finish.kind, 'tool-calls');

// 9. Multiple PTC leaks become one run_code call per leaked block.
const twoLeaks = OPEN + FN + 'tools.skill>' + PAR + 'name>' + '\noffice\n' + PARC + FNC + CLOSE + OPEN + FN + 'tools.pwsh>'
  + PAR + 'description>' + '\nList files\n' + PARC + PAR + 'command>' + '\nGet-ChildItem\n' + PARC + FNC + CLOSE;
const twoParsed = parseLeakedCalls(twoLeaks, RUN_CODE_ONLY);
assert.equal(twoParsed.calls.length, 2);
assert.ok(twoParsed.calls.every((c) => c.name === 'run_code'));
const secondArgs = JSON.parse(twoParsed.calls[1].arguments);
assert.equal(secondArgs.description, 'List files', 'leaked inner description becomes the run_code description');
assert.ok(secondArgs.code.includes('Get-ChildItem'));

// 10. A bare name without the tools. prefix is PTC-rewritten in a PTC session.
const bareUnknown = OPEN + FN + 'read>' + PAR + 'file_path>' + '\nx\n' + PARC + FNC + CLOSE;
const bareParsed = parseLeakedCalls(bareUnknown, RUN_CODE_ONLY);
assert.ok(bareParsed !== undefined, 'bare name should rewrite via run_code when run_code is declared');
assert.equal(bareParsed.calls[0].name, 'run_code');
assert.ok(JSON.parse(bareParsed.calls[0].arguments).code.includes('inspect(await tools.read('));
// The PTC-only meta names themselves are never routed through run_code.
assert.equal(parseLeakedCalls(OPEN + FN + 'inspect>' + PAR + 'code>' + '\n1\n' + PARC + FNC + CLOSE, RUN_CODE_ONLY), undefined);

// 11. A declared name next to run_code stays a direct call, not a rewrite.
const declaredDirect = OPEN + FN + 'tools.read>' + PAR + 'file_path>' + '\nx\n' + PARC + FNC + CLOSE;
const directParsed = parseLeakedCalls(declaredDirect, TOOLS);
assert.equal(directParsed.calls[0].name, 'read');

// 12. Tool-less request (aux call): a leading wrapper around one JSON payload is
//     stripped so the caller receives the JSON it asked for, and no call is made.
const AUX = new Set();
const auxPayload = '{"summary":"ok","steps":["a","b"]}';
const auxText = OPEN + FN + 'submit_report>' + PAR + 'json>' + '\n' + auxPayload + '\n' + PARC + FNC + CLOSE;
assert.equal(stripLeakedJson(auxText), auxPayload, 'wrapper must be stripped down to the payload');
const auxOut = fold(await drive(asChunks(auxText), AUX));
assert.equal(auxOut.blocks.filter((b) => b.type === 'tool-call').length, 0, 'a tool-less request must not gain a call');
assert.equal(auxOut.blocks.filter((b) => b.type === 'text')[0].text, auxPayload);
assert.equal(auxOut.finish.kind, 'stop');
assert.ok(!auxOut.text.includes(OPEN), 'marker must not survive');
assert.doesNotThrow(() => JSON.parse(auxOut.text.trim()), 'caller must be able to parse the streamed text');
checked++;

// 13. Tool-less request whose payload is not JSON stays byte-for-byte.
const auxPlain = OPEN + FN + 'tools.glob>' + PAR + 'pattern>' + '\n*.md\n' + PARC + FNC + CLOSE;
assert.equal(stripLeakedJson(auxPlain), undefined);
const auxPlainOut = fold(await drive(asChunks(auxPlain), AUX));
assert.equal(auxPlainOut.blocks.filter((b) => b.type === 'text')[0].text, auxPlain, 'non-JSON payload must stay literal');
assert.equal(auxPlainOut.blocks.filter((b) => b.type === 'tool-call').length, 0);
checked++;

// 14. A block that does not start the text is never stripped, even around JSON.
const auxProse = 'here you go: ' + auxText;
assert.equal(stripLeakedJson(auxProse), undefined, 'prose before the marker disqualifies stripping');
assert.equal(fold(await drive(asChunks(auxProse), AUX)).blocks.filter((b) => b.type === 'text')[0].text, auxProse);
checked++;

// 15. A request that declares tools never takes the strip path.
const auxBare = OPEN + FN + 'submit_report>' + PAR + 'json>' + '\n' + auxPayload + '\n' + PARC + FNC + CLOSE;
const declaredOut = fold(await drive(asChunks(auxBare), new Set(['pwsh'])));
assert.equal(declaredOut.blocks.filter((b) => b.type === 'tool-call').length, 0, 'bare name stays text when run_code is absent');
assert.ok(declaredOut.text.includes(OPEN), 'a declared-tool request keeps the literal marker');
checked++;

// 16. Several parameters: exactly one JSON parameter is handed back; two are ambiguous.
const auxNote = OPEN + FN + 'submit_report>' + PAR + 'note>' + '\nall done\n' + PARC + PAR + 'json>' + '\n' + auxPayload + '\n' + PARC + FNC + CLOSE;
assert.equal(stripLeakedJson(auxNote), auxPayload, 'the single JSON parameter wins over a prose note');
const auxTwoJson = OPEN + FN + 'submit_report>' + PAR + 'a>' + '\n{"x":1}\n' + PARC + PAR + 'b>' + '\n{"y":2}\n' + PARC + FNC + CLOSE;
assert.equal(stripLeakedJson(auxTwoJson), undefined, 'two JSON parameters are ambiguous and stay literal');
checked++;

console.log(`repair test ok: fixtures=${fixtures.length} checked=${checked}`);