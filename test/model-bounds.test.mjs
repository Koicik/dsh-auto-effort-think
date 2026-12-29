/**
 * Per-model bounds: the `provider/model=level` rule lists that keep a resolved
 * level inside the range one route can actually use.
 *
 * The cases pin the three things that are easy to get wrong: a ceiling wins
 * over a crossing floor, a bound that names an undeclared depth still lands on
 * a declared one, and a route no rule mentions is never touched.
 */
import { applyModelBounds, modelRuleLevel, resolveCallEffort } from '../src/policy.js';

const failures = [];
const depths = ['low', 'high', 'xhigh'];
const EFFORTS = [{ id: 'off' }, { id: 'low' }, { id: 'high' }, { id: 'xhigh' }];

function bound(level, caps, floors, provider = 'qwen', model = 'swift-qwen4-35b') {
  return applyModelBounds(level, depths, provider, model, { modelCaps: caps, modelFloors: floors });
}

function expect(name, got, want) {
  if (got !== want) failures.push(`${name}: got ${String(got)} want ${String(want)}`);
}

// No rule at all leaves the decision untouched, including `undefined`.
expect('no rules keeps level', bound('xhigh', [], []), 'xhigh');
expect('no rules keeps undefined', bound(undefined, [], []), undefined);
expect('undefined level with rules stays undefined', bound(undefined, ['qwen/*=low'], []), undefined);

// A ceiling pulls a too-strong level down; a route spelled differently is not hit.
expect('cap pulls down', bound('xhigh', ['qwen/*=high'], []), 'high');
expect('cap exact key', bound('xhigh', ['qwen/swift-qwen4-35b=low'], []), 'low');
expect('cap other provider untouched', bound('xhigh', ['openai/*=low'], [], 'qwen', 'swift-qwen4-35b'), 'xhigh');
expect('cap on bare model name', bound('xhigh', ['*swift*=high'], []), 'high');

// A floor lifts a too-weak level up.
expect('floor lifts up', bound('low', [], ['qwen/*=high']), 'high');
expect('floor already satisfied', bound('xhigh', [], ['qwen/*=high']), 'xhigh');

// Both crossing: the cheaper of the two applies.
expect('ceiling wins over crossing floor', bound('xhigh', ['qwen/*=low'], ['qwen/*=high']), 'low');

// A bound naming an undeclared depth still resolves onto a declared one.
expect('cap above deepest stays deepest', bound('xhigh', ['qwen/*=max'], []), 'xhigh');
expect('floor below shallowest stays shallowest', bound('low', [], ['qwen/*=off']), 'low');
expect('cap off is not a depth of ours', bound('high', ['qwen/*=off'], []), 'low');

// Rule parsing: malformed entries are skipped, first match wins.
expect('first rule wins', modelRuleLevel(['qwen/*=low', 'qwen/*=xhigh'], 'qwen/swift-qwen4-35b'), 'low');
expect('malformed skipped', modelRuleLevel(['qwen/*', '=low', 'qwen/*=high'], 'qwen/swift-qwen4-35b'), 'high');
expect('unknown level skipped', modelRuleLevel(['qwen/*=turbo', 'qwen/*=low'], 'qwen/swift-qwen4-35b'), 'low');
expect('non-array ignored', modelRuleLevel('qwen/*=low', 'qwen/swift-qwen4-35b'), undefined);

// End to end: an idea-level request on a capped route ends at the cap.
const cfg = {
  auxDowngrade: true,
  auxPurposes: [],
  learnEnabled: false,
  modelCaps: ['qwen/*=high'],
  modelFloors: [],
};
const xhighText = '我们应该重构这套架构，权衡一下几个方案的利弊和取舍，看看长远的可行性';
const capped = resolveCallEffort({
  requested: 'auto',
  efforts: EFFORTS,
  defaultEffort: 'off',
  text: xhighText,
  samples: [],
  provider: 'qwen',
  model: 'swift-qwen4-35b',
}, cfg);
expect('end-to-end xhigh capped to high', capped, 'high');

const uncapped = resolveCallEffort({
  requested: 'auto',
  efforts: EFFORTS,
  defaultEffort: 'off',
  text: xhighText,
  samples: [],
  provider: 'openai',
  model: 'gpt-x',
}, cfg);
expect('end-to-end other route keeps xhigh', uncapped, 'xhigh');

if (failures.length > 0) {
  console.error('model bounds FAIL');
  for (const line of failures) console.error(' -', line);
  process.exit(1);
}
console.log('model bounds ok: 19 cases');
