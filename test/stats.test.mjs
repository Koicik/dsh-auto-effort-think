/**
 * The decision snapshot the settings panel reads. It has to stay bounded
 * (the host answers it on every poll), keep newest-first order, and never
 * claim a level the request did not carry.
 */
import { createStats } from '../src/stats.js';

const failures = [];
function expect(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures.push(`${name}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
}

const stats = createStats({ limit: 3 });
stats.record({ provider: 'qwen', model: 'm1', purpose: 'agent', requested: 'auto', level: 'high', max: 4096 });
stats.record({ provider: 'qwen', model: 'm1', purpose: 'agent', requested: 'auto', level: 'low' });
stats.record({ provider: 'openai', model: 'g', level: undefined });
stats.record({ provider: 'qwen', model: 'm1', level: 'high', subagent: true });
const snap = stats.snapshot();

expect('total counts every call', snap.total, 4);
expect('ring keeps the newest', snap.recent.length, 3);
expect('newest first', snap.recent[0].level, 'high');
expect('newest first subagent flag', snap.recent[0].subagent, true);
expect('untouched call is labelled', snap.recent[1].level, '(未改动)');
expect('level histogram', snap.levels, { high: 2, low: 1, '(未改动)': 1 });
expect('route histogram', snap.routes.map((route) => route.key), ['qwen/m1', 'openai/g']);
expect('route total', snap.routes[0].total, 3);
const kept = createStats({ limit: 5 });
kept.record({ provider: 'q', model: 'm', level: 'high', max: 4096 });
expect('max survives as a number', kept.snapshot().recent[0].max, 4096);
expect('empty stats has no routes', createStats().snapshot().routes, []);

// Route list is capped so a snapshot cannot grow with the number of models.
const wide = createStats({ limit: 5 });
for (let i = 0; i < 12; i += 1) wide.record({ provider: 'p', model: `m${i}`, level: 'low' });
expect('route list capped', wide.snapshot().routes.length, 8);
expect('route list sorted by total', wide.snapshot().routes[0].key, 'p/m0');

if (failures.length > 0) {
  console.error('stats FAIL');
  for (const line of failures) console.error(' -', line);
  process.exit(1);
}
console.log('stats ok: 11 cases');
