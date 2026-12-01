import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { rank as rankWithLocalEvidence } from '../score.mjs';

const sol61 = 'openai-codex/gpt-6.1-sol';
const sol = 'openai-codex/gpt-6.2-sol';
const astra = 'openai-codex/gpt-6.2-astra';
const flash = 'deepseek-official/deepseek-v4.1-flash-1017';
const sampleFile = new URL('./model-profiles.synthetic.json', import.meta.url);
const modelData = JSON.parse(readFileSync(sampleFile, 'utf8'));
const profile = modelData.profiles[0];
const fifth = profile.route;
const entry = (route, effort = 'high', eligible = true, explicit = false) => ({ route, effort, eligible, explicit });
const args = (overrides = {}) => ({ mode: 'subagent', difficulty: 'ordinary',
  weights: { backend: 10, aesthetic: 5, knowledge: 5, frontend: 60, maintainability: 10, speed: 10 },
  candidates: [entry(sol), entry(astra)], ...overrides });
const teamArgs = (overrides = {}) => args({ mode: 'team-auto',
  weights: { backend: 20, aesthetic: 0, knowledge: 10, frontend: 50, maintainability: 10, speed: 10 },
  candidates: [entry(sol), entry(fifth)], ...overrides });
const catalog = (...profiles) => ({ schemaVersion: 1, profiles });
// Invented test-only numbers for the recognized route identifiers; not benchmark data.
const testProfiles = [
  [sol61, 'high', [60, 27, 74, 79, 64]], [sol, 'high', [66, 28, 82, 90, 53]],
  [sol, 'max', [70, 35, 87, 94, 55]], [astra, 'high', [69, 25, 87, 85, 75]],
  [flash, 'high', [46, 39, 68, 57, 44]], [flash, 'low', [null, null, null, null, null]],
].map(([route, effort, values]) => ({
  route, effort,
  axes: Object.fromEntries(Object.keys(profile.axes).map((axis, i) => [axis, values[i]])),
  provenance: { source: 'Invented test evidence', reference: 'fixture:legacy-scoring', revision: 'synthetic', method: 'Synthetic values for unit tests only' },
}));
const testCatalog = catalog(...testProfiles);
const rank = (input, evidence = testCatalog) => rankWithLocalEvidence(input, evidence);
const cli = (input, flags = []) => spawnSync(process.execPath, [fileURLToPath(new URL('../score.mjs', import.meta.url)), ...flags],
  { input: JSON.stringify(input), encoding: 'utf8', timeout: 5_000 });

test('recognized legacy routes do not supply distributed scores', () => {
  const r = rankWithLocalEvidence(args());
  assert.equal(r.snapshot, null);
  assert.equal(r.decision, 'insufficient-data');
  assert.deepEqual(r.rows, []);
  assert(r.excluded.every(row => row.reason === 'missing-effort-evidence'));
});

test('uses relevant axes and supplied evidence, not a bundled ranking', () => {
  const r = rank(args());
  assert.deepEqual(r.rows.map(c => [c.route, c.five, c.publicSpeedReference]), [
    [sol, [66, 28, 82, 90, 53], null],
    [astra, [69, 25, 87, 85, 75], null],
  ]);
  assert.equal(r.speedBasis, 'pending-comparable-local-metrics');
  const maintenance = rank(args({ weights: { backend: 10, aesthetic: 5, knowledge: 5, frontend: 10, maintainability: 60, speed: 10 } }));
  assert.equal(maintenance.rows[0].route, astra);
  const four = rank(teamArgs({ candidates: [entry(sol61), entry(sol), entry(astra), entry(flash)] }));
  assert.deepEqual(new Set(four.rows.map(c => c.route)), new Set([sol61, sol, astra, flash]));
  assert.equal(four.snapshot, null);
  assert(four.rows.every(row => row.provenance?.revision === 'synthetic'));
});

test('enforces every speed band boundary, integer weights and precise weight sum', () => {
  for (const [difficulty, lo, hi] of [['mechanical', 40, 60], ['simple', 20, 35], ['ordinary', 10, 20], ['difficult', 0, 10]]) {
    const input = speed => args({ difficulty, weights: { backend: 100 - speed, aesthetic: 0, knowledge: 0, frontend: 0, maintainability: 0, speed } });
    assert.doesNotThrow(() => rank(input(lo)));
    assert.doesNotThrow(() => rank(input(hi)));
    assert.throws(() => rank(input(hi + 1)), new RegExp(`${lo}–${hi}`, 'u'));
    if (lo > 0) assert.throws(() => rank(input(lo - 1)), new RegExp(`${lo}–${hi}`, 'u'));
    else assert.throws(() => rank(input(-1)), /integer weights/u);
  }
  assert.throws(() => rank(args({ weights: { ...args().weights, backend: 9 } })), /total 100/u);
  assert.throws(() => rank(args({ weights: { ...args().weights, backend: 9.5, aesthetic: 5.5 } })), /integer weights/u);
});

test('only complete comparable first-pass runtime enters the six-axis score and scores cap at 100', () => {
  const speed = { basis: 'comparable-first-pass-runtime', cohort: 'same host and fixture', targetMs: 1000, byCandidate: { [`${sol}:high`]: 2000 } };
  assert(rank(args({ speed })).rows.every(c => c.speedScore === null));
  speed.byCandidate[`${astra}:high`] = 500;
  const matched = rank(args({ speed }));
  assert.equal(matched.speedBasis, speed.cohort);
  assert.equal(matched.rows[0].route, astra);
  assert.equal(matched.rows[0].speedScore, 100);
  assert.equal(matched.rows[1].speedScore, 50);
  speed.byCandidate[`${astra}:high`] = 0;
  assert(rank(args({ speed })).rows.every(c => c.speedScore === null));
  speed.byCandidate[`${astra}:high`] = 500;
  speed.basis = 'public-tokens-per-second';
  assert(rank(args({ speed })).rows.every(c => c.speedScore === null));
});

test('ordinary GPT leaves Flash and Max out; hard failures never ranked', () => {
  const r = rank(args({ candidates: [entry(sol), entry(astra, 'xhigh', false), entry(flash), entry(sol, 'max')] }));
  assert.equal(r.rows.length, 1);
  assert.deepEqual(r.excluded.map(c => c.reason), ['failed-hard-gate', 'ordinary-subagent-limit', 'ordinary-subagent-limit']);
});

test('team Auto ends at high; XHigh/Max require explicit plans and cannot unlock Flash', () => {
  const candidates = [entry(sol, 'max', true, true), entry(astra, 'xhigh'), entry(sol), entry(flash, 'xhigh', true, true)];
  const auto = rank(args({ mode: 'team-auto', candidates }));
  assert.deepEqual(auto.rows.map(c => c.effort), ['high']);
  assert.deepEqual(auto.excluded.map(c => c.reason), Array(3).fill('team-auto-limit'));
  const plan = rank(args({ mode: 'team-plan', candidates }));
  assert(plan.rows.some(c => c.effort === 'max'));
  assert.deepEqual(plan.excluded.map(c => c.reason), ['requires-explicit-fixed-plan', 'unverified-flash-relay-effort']);
});

test('Flash missing data remains missing and operator pins are not replaced', () => {
  const candidates = [entry(flash, 'low'), entry(sol)];
  const r = rank(args({ mode: 'team-auto', candidates }));
  assert.equal(r.excluded[0].reason, 'missing-capability-evidence');
  const pinned = rank(args({ mode: 'team-auto', fixed: { route: flash, effort: 'low' }, candidates }));
  assert.equal(pinned.decision, 'operator-fixed-host-must-validate');
  assert.deepEqual(pinned.rows, []);
});

test('the original stdin CLI and explicit local evidence work end to end', () => {
  const baseline = cli(args());
  assert.equal(baseline.status, 0, baseline.stderr);
  assert.deepEqual(JSON.parse(baseline.stdout), rankWithLocalEvidence(args()));
  const extra = cli(teamArgs({ candidates: [entry(fifth)] }), ['--model-data', fileURLToPath(sampleFile)]);
  assert.equal(extra.status, 0, extra.stderr);
  const result = JSON.parse(extra.stdout);
  assert.equal(result.rows[0].route, fifth);
  assert.equal(result.rows[0].qualityScore, 91.06);
  assert.deepEqual(result.rows[0].provenance, profile.provenance);
  assert.equal(result.rows[0].publicSpeedReference, null);
});

test('custom evidence does not expand the caller list or stand in for exact host eligibility', () => {
  assert.deepEqual(rank(args(), catalog(...testProfiles, profile)), rank(args()));
  for (const candidate of [entry(fifth.toUpperCase()), { route: fifth, effort: 'high' }, entry(fifth, 'HIGH')]) {
    assert.throws(() => rank(teamArgs({ candidates: [candidate] }), modelData), /exact known route/u);
  }
  assert.throws(() => rank(teamArgs()), /exact known route/u);
  const disallowed = rank(teamArgs({ candidates: [entry(fifth, 'high', false)] }), modelData);
  assert.equal(disallowed.decision, 'insufficient-data');
  assert.equal(disallowed.excluded[0].reason, 'failed-hard-gate');
  const ordinary = rank(teamArgs({ mode: 'subagent', candidates: [entry(fifth)] }), modelData);
  assert.deepEqual(ordinary.excluded, [{ key: `${fifth}:high`, reason: 'ordinary-subagent-limit' }]);
});

test('custom provenance is kept per exact effort; never borrows axes across tiers', () => {
  const candidates = [entry(fifth), entry(fifth, 'medium')];
  const r = rank(args({ mode: 'team-auto', candidates }), modelData);
  assert.deepEqual(r.rows, []);
  assert.deepEqual(r.excluded, [
    { key: `${fifth}:high`, reason: 'missing-capability-evidence', missing: ['aesthetic'], provenance: profile.provenance },
    { key: `${fifth}:medium`, reason: 'missing-effort-evidence' },
  ]);
  const pinned = rank(teamArgs({ fixed: { route: fifth, effort: 'medium' }, candidates: [entry(fifth, 'medium'), entry(sol)] }), modelData);
  assert.equal(pinned.decision, 'operator-fixed-host-must-validate');
  assert.deepEqual(pinned.rows, []);
});

test('custom profiles obey the same fixed-plan and Auto effort ceilings', () => {
  const data = catalog(profile, { ...profile, effort: 'xhigh' });
  const input = teamArgs({ candidates: [entry(fifth, 'xhigh', true, true)] });
  assert.equal(rank(input, data).excluded[0].reason, 'team-auto-limit');
  assert.equal(rank({ ...input, mode: 'team-plan' }, data).rows[0].route, fifth);
  assert.equal(rank({ ...input, mode: 'team-plan', candidates: [entry(fifth, 'xhigh')] }, data).excluded[0].reason, 'requires-explicit-fixed-plan');
});

test('local evidence may supply legacy routes but cannot duplicate rows or add authority fields', () => {
  const known = { ...profile, route: sol };
  const onlyKnown = rank(teamArgs({ candidates: [entry(sol)] }), catalog(known));
  assert.deepEqual(onlyKnown.rows[0].provenance, known.provenance);
  assert.throws(() => rank(teamArgs(), catalog(profile, profile)), /Duplicate model data/u);
  assert.throws(() => rank(teamArgs(), catalog({ ...profile, eligible: true })), /Invalid route, effort, or fields/u);
  assert.throws(() => rank(teamArgs(), catalog({ ...profile, route: 'provider/model:alias' })), /Invalid route/u);
  assert.throws(() => rank(teamArgs(), catalog({ ...profile, effort: 'auto' })), /Invalid route, effort/u);
  assert.throws(() => rank(teamArgs(), catalog({ ...profile, provenance: { ...profile.provenance, reference: '  ' } })), /provenance/u);
  assert.throws(() => rank(teamArgs(), catalog({ ...profile, provenance: { ...profile.provenance, source: 'x'.repeat(513) } })), /provenance/u);
  assert.throws(() => rank(teamArgs(), { ...modelData, schemaVersion: 2 }), /schemaVersion 1/u);
});

test('bounds candidate/profile count, scores and types', () => {
  const many = Array.from({ length: 101 }, (_, i) => ({ ...profile, route: `example-provider/model-${i}` }));
  assert.throws(() => rank(teamArgs(), catalog()), /1–100 profiles/u);
  assert.throws(() => rank(teamArgs(), catalog(...many)), /1–100 profiles/u);
  assert.doesNotThrow(() => rank(args(), catalog(...many.slice(0, 100))));
  const entries = many.slice(0, 41).map(p => entry(p.route));
  assert.throws(() => rank(teamArgs({ candidates: entries }), catalog(...many.slice(0, 100))), /1–40/u);
  assert.equal(rank(teamArgs({ candidates: entries.slice(0, 40) }), catalog(...many.slice(0, 100))).rows.length, 40);
  assert.throws(() => rank(args({ candidates: [entry(sol), entry(sol)] })), /Duplicate candidate/u);
  for (const value of [-0.1, 100.1, Infinity, NaN, '91', undefined]) {
    assert.throws(() => rank(teamArgs(), catalog({ ...profile, axes: { ...profile.axes, backend: value } })), /finite 0–100 or null/u);
  }
  const r = rank(teamArgs(), catalog({ ...profile, axes: { ...profile.axes, backend: 0, frontend: 100 } }));
  assert.deepEqual(r.rows.find(row => row.route === fifth).five, [0, null, 84, 100, 81]);
});

test('CLI rejects URLs, UNC paths, directories and unknown flags', () => {
  for (const [flags, message] of [
    [['--model-data', 'https://example.invalid/profiles.json'], /local model data file path/u],
    [['--model-data', '\\\\example.invalid\\share\\profiles.json'], /local model data file path/u],
    [['--model-data', fileURLToPath(new URL('./', import.meta.url))], /regular local file/u],
    [['--bad-flag'], /Usage/u],
  ]) {
    const r = cli(args(), flags);
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, message);
  }
});
