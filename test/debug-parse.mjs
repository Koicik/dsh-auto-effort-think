import fs from 'node:fs';
import { parseLeakedCalls } from '../src/repair.js';

const OPEN = '<' + 'tool_call>';
const fixtures = JSON.parse(fs.readFileSync(new URL('./leak-fixtures.json', import.meta.url), 'utf8'));
const TOOLS = new Set(['skill', 'pwsh', 'read', 'user_terminal_list', 'web_search', 'ask_user_question', 'run_code', 'mnemon_recall']);
for (const fx of fixtures) {
  const at = fx.text.indexOf(OPEN);
  const parsed = parseLeakedCalls(fx.text, TOOLS);
  console.log(`${fx.session} realCalls=${fx.realCalls} len=${fx.text.length} at=${at} parsed=${parsed ? parsed.calls.length : 'none'}`);
  console.log('  around: ' + JSON.stringify(fx.text.slice(at, at + 120)));
  console.log('  tail: ' + JSON.stringify(fx.text.slice(-40)));
}
