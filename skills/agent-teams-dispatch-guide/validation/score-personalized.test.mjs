import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { rank as legacyRank, rankPersonalized as rank } from '../score.mjs';
import { rankingInput } from '../setup/dsh.mjs';

const fixturePath = fileURLToPath(new URL('../data/catalog.fixture.json', import.meta.url));
const catalog = JSON.parse(readFileSync(fixturePath, 'utf8'));
const route = (suffix, extra = {}) => ({ route: `example-provider/fixture-sol-${suffix}`, effort: 'high', eligible: true, policy: 'routine',
  mapping: { coding: { modelId: `fixture-sol-${suffix}`, effort: 'high' }, writing: { modelId: `fixture-writer-${suffix}` } }, ...extra });
const speed = (value, extra = {}) => ({ group: 'example-task-v1', basis: 'comparable-first-pass-runtime', unit: 'ms', value, ...extra });
const cost = (value, extra = {}) => ({ group: 'example-task-v1', basis: 'host-cost-per-attempt', unit: 'credits', value, ...extra });
const coding = (candidates, extra = {}) => ({ kind: 'coding', weights: { 'coding.backend': 100 }, candidates, ...extra });
const ppt = (candidates, extra = {}) => ({ kind: 'mixed', candidates, gates: { 'coding.aesthetic': 25 },
  weights: { 'coding.aesthetic': 40, 'writing.expression': 12.5, 'writing.style': 12.5, 'writing.completeness': 20, 'writing.evidence': 10, 'writing.rules': 5 }, ...extra });

test('PPT uses distinct board contributions with a predeclared visual gate and no extra axe', () => {
  const candidates = [route('a', { metrics: { cost: null, speed: null } }), route('b')];
  const input = ppt(candidates);
  const out = rank(input, catalog);
  assert.equal(out.snapshot.id, catalog.snapshot.id);
  assert.equal(out.snapshot.synthetic, true);
  assert.equal(out.decision, 'near-tie');
  assert.equal(out.selected, null);
  assert.equal(out.rows[0].score, 54.2);
  assert.equal(out.rows[1].score, 54.35);
  assert.deepEqual(out.rows[0].contributions, { coding: 10.8, writing: 43.4 });
  assert.equal(out.rows[0].evidence.writing.measuredEffort, null);
  assert(out.nearTies[0].flippedBy.includes('writing.expression'));
  assert.equal(rank(ppt(candidates, { gates: { 'coding.aesthetic': 29 } }), catalog).selected.route, candidates[1].route);
});

test('mixed missing axis or unverified eligible route does not yield a combined recommendation', () => {
  const candidates = [route('a'), route('b', { mapping: { coding: { modelId: 'fixture-sol-b', effort: 'high' } } })];
  const out = rank(ppt(candidates), catalog);
  assert.equal(out.selected, null);
  assert.equal(out.decision, 'incomparable-evidence');
  assert(out.excluded[0].missing.includes('writing.expression'));
  assert.equal(rank(ppt([route('a'), route('b', { eligible: null })]), catalog).selected, null);
});

test('coding requires explicit model and measured tier; neither catalog mapping nor candidate effort fills the lookup', () => {
  const a = route('a');
  const options = [route('a', { mapping: undefined }), route('b', { mapping: { coding: { modelId: 'fixture-sol-b', effort: 'medium' } } })];
  const out = rank(coding(options), catalog);
  assert.equal(out.selected, null);
  assert(out.excluded.every(r => r.reason === 'missing-capability-evidence'));
  assert.equal(rank(coding([a]), catalog).selected.evidence.coding.measuredEffort, 'high');
  assert.equal(rank(coding([{ ...a, effort: 'medium' }]), catalog).selected, null);
});

test('namespaced route survives snapshot mapping, host projection and fixed ranking without bypassing eligibility', () => {
  const snapshot = structuredClone(catalog);
  const row = snapshot.mapping.records.find(r => r.track === 'coding' && r.boardModelId === 'fixture-sol-a');
  const provider = 'example-provider';
  const model = 'Namespace/Model:v1@release';
  row.route = `${provider}/${model}`;
  const fixed = { route: row.route, effort: row.effort };
  const key = `${row.route}:${row.effort}`;
  const input = {
    channel: 'team',
    host: { routes: [{ provider, model, teamEfforts: [row.effort] }] },
    profile: { version: 1, preference: 'balanced', routes: [{ provider, model, efforts: [row.effort], group: 'routine', policy: 'routine' }] },
    task: { kind: 'coding', weights: { 'coding.backend': 100 }, fixed },
    mappings: { [key]: { taskEligible: true, mapping: { coding: { modelId: row.boardModelId, effort: row.tier } } } },
  };
  const projected = rankingInput(input);
  assert.equal(projected.candidates[0].route, row.route);
  const chosen = rank(projected, snapshot);
  assert.deepEqual(chosen.fixed, fixed);
  assert.equal(chosen.selected.key, key);
  assert.equal(chosen.selected.evidence.coding.modelId, row.boardModelId);
  const denied = rank(rankingInput({ ...input, host: { routes: [{ provider, model, teamEfforts: [] }] } }), snapshot);
  assert.equal(denied.selected, null);
  assert.equal(denied.excluded[0].reason, 'failed-host-or-project-gate');
  const pending = rank(rankingInput({ ...input, host: { routes: [] } }), snapshot);
  assert.equal(pending.selected, null);
  assert.equal(pending.excluded[0].reason, 'unknown-host-or-project-gate');
  assert.equal(rank({ ...projected, fixed: { ...fixed, route: row.route.toLowerCase() } }, snapshot).selected, null);
  for (const route of ['example-provider//model', 'example-provider/namespace/model with space', [row.route]]) {
    assert.throws(() => rank({ ...projected, fixed: { ...fixed, route } }, snapshot), /Invalid fixed route/u);
    assert.throws(() => rank({ ...projected, candidates: [{ ...projected.candidates[0], route }] }, snapshot), /Invalid candidate route/u);
  }
  const modelData = JSON.parse(readFileSync(new URL('./model-profiles.synthetic.json', import.meta.url), 'utf8'));
  modelData.profiles[0].route = row.route;
  assert.throws(() => legacyRank({}, modelData), /Invalid route/u, 'legacy --model-data retains its older route grammar');
});

test('unapproved and noncompeting options cannot change the active pool speed scale', () => {
  const a = route('a', { metrics: { cost: null, speed: speed(9000) } });
  const b = route('b', { metrics: { cost: null, speed: speed(100) } });
  const unapproved = { ...a, route: 'example-provider/confirmation-only', policy: 'confirm', metrics: { cost: null, speed: null } };
  const options = { weights: { 'coding.backend': 60, speed: 40 }, speedTargetMs: 100 };
  const simple = rank(coding([a, b], options), catalog);
  const routine = rank(coding([unapproved, a, b], options), catalog);
  assert.equal(routine.speedBasis, simple.speedBasis);
  assert.deepEqual(routine.selected, simple.selected);
  assert.equal(routine.selected.route, b.route);
  assert.equal(routine.rows.find(x => x.route === unapproved.route).components.some(x => x.axis === 'speed'), false);

  const approved = rank(coding([unapproved, ...[a, b].map(x => ({ ...x, policy: 'confirm', approved: true }))], options), catalog);
  assert.equal(approved.selected.route, b.route);
  assert.equal(approved.speedBasis, 'example-task-v1');
  const samePoolGap = rank(coding([a, { ...b, metrics: { cost: null, speed: null } }, unapproved], options), catalog);
  assert.equal(samePoolGap.selected.route, a.route);
  assert.equal(samePoolGap.speedBasis, 'pending-comparable-local-metrics');
});

test('a mandatory quality floor beats speed and low price even on an unweighted quality axis', () => {
  const a = route('a', { metrics: { speed: speed(9000), cost: cost(5) } });
  const b = route('b', { metrics: { speed: speed(10), cost: cost(0) } });
  const out = rank(coding([a, b], { weights: { 'coding.frontend': 50, speed: 50 }, gates: { 'coding.backend': 60 }, speedTargetMs: 100, preference: 'speed' }), catalog);
  assert.equal(out.selected.route, a.route);
  assert.deepEqual(out.excluded[0].checks[0], { axis: 'coding.backend', min: 60, value: 58, status: 'failed' });
});

test('writing templates keep all four vectors and ignore runtime effort for writing quality', () => {
  const vectors = {
    fact_summary: [15, 35, 5, 20, 5, 0, 0, 5, 15],
    directed_rewrite: [15, 10, 10, 20, 15, 15, 0, 5, 10],
    multi_source_document: [10, 25, 10, 15, 10, 10, 0, 15, 5],
    creative_draft: [5, 0, 10, 10, 20, 20, 20, 10, 5],
  };
  const keys = ['semantic','evidence','intent','rules','expression','style','narrative','completeness'].map(k => `writing.${k}`).concat('speed');
  for (const [writingTemplate, vector] of Object.entries(vectors)) {
    const out = rank({ kind: 'writing', writingTemplate, candidates: [route('a'), route('a', { effort: 'medium' }), route('b')] }, catalog);
    assert.deepEqual(keys.map(k => out.weights[k] ?? 0), vector);
    assert.equal(out.rows[0].qualityScore, out.rows[1].qualityScore);
    assert.equal(out.rows[0].evidence.writing.measuredEffort, null);
    if (writingTemplate === 'creative_draft') assert.deepEqual(out.excluded[0].missing, ['writing.narrative']);
  }
  const out = rank({ kind: 'writing', writingTemplate: 'fact_summary', candidates: [route('a'), route('a', { effort: 'medium' })] }, catalog);
  assert.equal(out.decision, 'near-tie');
  assert.equal(out.selected, null);
});

test('the same casing and host cohort are required for weighted first-pass speed', () => {
  const a = route('a', { metrics: { speed: speed(2000) } });
  const b = route('b', { metrics: { speed: speed(500) } });
  const options = { weights: { 'coding.backend': 70, speed: 30 }, speedTargetMs: 1000 };
  const out = rank(coding([a, b], options), catalog);
  assert.equal(out.speedBasis, 'example-task-v1');
  assert.equal(out.rows[0].score, 59.8);
  assert.equal(out.rows[1].score, 70.6);
  for (const other of [route('b'), route('b', { metrics: { speed: speed(500, { group: 'different' }) } })]) {
    const absent = rank(coding([a, other], options), catalog);
    assert.equal(absent.speedBasis, 'pending-comparable-local-metrics');
    assert.deepEqual(absent.rows.map(r => r.score), [64, 58]);
  }
});

test('same-scope Pareto hide is reversible, but unknown speed or conflicted price/units retain both', () => {
  const a = route('a', { metrics: { cost: cost(1), speed: speed(500) } });
  const b = route('b', { metrics: { cost: cost(2), speed: speed(600) } });
  const result = rank(coding([a, b]), catalog);
  assert.deepEqual(result.rows.map(r => r.route), [a.route]);
  assert.equal(result.pruned[0].dominatedBy, `${a.route}:high`);
  assert.deepEqual(Object.keys(result.pruned[0].axes), ['quality', 'cost', 'speed']);
  assert.equal(rank(coding([a, b], { restore: [`${b.route}:high`] }), catalog).rows[1].restored, true);
  assert.equal(rank(coding([a, { ...b, protected: true }]), catalog).pruned.length, 0);
  for (const metrics of [
    { cost: cost(2), speed: null },
    { cost: cost(2), speed: speed(300) },
    { cost: cost(2, { basis: 'subscription' }), speed: speed(600) },
    { cost: cost(2, { unit: 'USD' }), speed: speed(600) },
    { cost: cost(2), speed: speed(600, { group: 'other' }) },
  ]) assert.equal(rank(coding([a, { ...b, metrics }]), catalog).pruned.length, 0);
});

test('throughput increases are preferred only in an otherwise comparable close contest', () => {
  const result = rank(coding([route('a'), route('b')], { weights: { 'coding.aesthetic': 66, 'coding.backend': 34 }, preference: 'speed' }), catalog);
  assert.equal(result.selected.route, route('b').route);
  assert.equal(result.selected.metrics.speed.direction, 'higher');
  assert.equal(result.selected.metrics.speed.origin, 'catalog');
});

test('flagship needs a proven missing routine path, not a higher score or pending routine evidence', () => {
  const routine = route('b');
  const flagship = route('a', { policy: 'confirm' });
  assert.equal(rank(coding([routine, flagship]), catalog).selected.route, routine.route);
  const task = { gates: { 'coding.backend': 60 } };
  const needs = rank(coding([routine, flagship], task), catalog);
  assert.equal(needs.selected, null);
  assert.equal(needs.decision, 'permission-required');
  assert.equal(needs.permission.candidates[0].route, flagship.route);
  assert.equal(needs.excluded[0].checks[0].status, 'failed');
  assert.equal(rank(coding([routine, { ...flagship, approved: true }], task), catalog).selected.route, flagship.route);
  assert.equal(rank(coding([{ ...routine, eligible: null }, flagship], task), catalog).permission, null);
  assert.equal(rank(coding([{ ...routine, mapping: null }, flagship], task), catalog).permission, null);
  assert.equal(rank(coding([routine, { ...flagship, policy: 'disabled', approved: true }], task), catalog).selected, null);
});

test('locked route and budget stay hard gates even when restoring or passing approval', () => {
  const a = route('a', { metrics: { cost: cost(5) }, policy: 'confirm', approved: true });
  const b = route('b', { metrics: { cost: cost(0) } });
  const fixed = { route: a.route, effort: a.effort };
  const budget = { max: 1, basis: cost(1).basis, group: cost(1).group, unit: cost(1).unit };
  const out = rank(coding([a, b], { budget, fixed, restore: [`${a.route}:high`] }), catalog);
  assert.equal(out.selected, null);
  assert.equal(out.decision, 'fixed-not-verified');
  assert.equal(out.excluded[0].checks[0].status, 'failed');
  assert.equal(out.excluded[1].reason, 'operator-fixed');
  assert.equal(rank(coding([route('a')], { fixed, budget }), catalog).excluded[0].checks[0].status, 'pending');
  assert.equal(rank(coding([b], { budget }), catalog).selected.route, b.route);
  const confirmation = rank(coding([{ ...a, approved: false, metrics: { cost: cost(1) } }, b], { fixed, budget }), catalog);
  assert.equal(confirmation.permission.reason, 'fixed-requires-permission');
});

test('CLI accepts versioned local catalog over stdin; invalid data and invalid arguments fail', () => {
  const cli = fileURLToPath(new URL('../score.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [cli, '--catalog', fixturePath], { input: JSON.stringify(coding([route('a')])), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).selected.route, route('a').route);
  assert.throws(() => rank(coding([route('a')]), { ...catalog, snapshot: null }), /snapshot/i);
  assert.notEqual(spawnSync(process.execPath, [cli, '--catalog', 'https://example.invalid/catalog.json'], { encoding: 'utf8' }).status, 0);
});
