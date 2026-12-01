import { readFileSync } from 'node:fs';
import { isExactRoute, requireSnapshot } from './data/catalog.mjs';

const writingPolicy = JSON.parse(readFileSync(new URL('./references/writing-policy.json', import.meta.url), 'utf8'));
const writingAxes = Object.keys(writingPolicy.axes).filter(axis => axis !== 'speed');
const codingAxes = ['backend', 'aesthetic', 'knowledge', 'frontend', 'maintainability'];
const boardAxes = { coding: codingAxes, writing: writingAxes };
const speedBasis = 'comparable-first-pass-runtime';
const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = v => typeof v === 'string' && v.trim() !== '';
const score = v => Number.isFinite(v) && v >= 0 && v <= 100;
const amount = v => Number.isFinite(v) && v >= 0;
const round = v => Math.round(v * 1e6) / 1e6;
const key = c => `${c.route}:${c.effort}`;
const metricFields = ['group', 'basis', 'unit'];
function demand(ok, message) { if (!ok) throw new Error(message); }

function measurement(m, type, origin) {
  const direction = m?.direction ?? (type === 'cost' || ['ms', 's', 'seconds'].includes(m?.unit) ? 'lower' :
    ['tok/s', 'tokens/s'].includes(m?.unit) ? 'higher' : undefined);
  if (!record(m) || !amount(m.value) || (type === 'speed' && m.value === 0) ||
    !metricFields.every(f => text(m[f])) || !['lower', 'higher'].includes(direction) || (type === 'cost' && direction !== 'lower')) return null;
  return { value: m.value, group: m.group, basis: m.basis, unit: m.unit, direction, origin,
    ...(text(m.reference) ? { reference: m.reference } : {}) };
}

// Numeric compatibility needs provenance category, comparison group, basis, unit and direction.
const sameMetric = (a, b) => Boolean(a && b && [...metricFields, 'direction', 'origin'].every(f => a[f] === b[f]));
const metricDelta = (a, b) => (a.direction === 'lower' ? 1 : -1) * (b.value - a.value);

function readCatalog(catalog) {
  requireSnapshot(catalog);
  const indexes = { coding: new Map(), writing: new Map() };
  for (const row of catalog.records) {
    const id = row.track === 'coding' ? JSON.stringify([row.boardModelId, row.tier]) : row.boardModelId;
    indexes[row.track].set(id, { ...row, comparisonGroup: `${catalog.snapshot.id}:${row.track}` });
  }
  return indexes;
}

function catalogMetric(row, type) {
  const metric = row?.metrics[type];
  if (!metric) return null;
  return measurement({ ...metric, group: row.comparisonGroup }, type, 'catalog');
}

function lookup(indexes, mapping, board) {
  const target = mapping?.[board];
  if (!record(target) || !text(target.modelId)) return undefined;
  const id = board === 'coding' ? JSON.stringify([target.modelId, target.effort]) : target.modelId;
  return indexes[board].get(id);
}

function taskPolicy(input) {
  demand(record(input) && ['coding', 'writing', 'mixed'].includes(input.kind), 'Invalid task kind');
  const boards = input.kind === 'mixed' ? ['coding', 'writing'] : [input.kind];
  const validKeys = new Set(boards.flatMap(board => boardAxes[board].map(axis => `${board}.${axis}`)));
  const profile = input.writingTemplate && Object.hasOwn(writingPolicy.profiles, input.writingTemplate)
    ? writingPolicy.profiles[input.writingTemplate] : null;
  demand(input.writingTemplate === undefined || (profile && input.kind === 'writing' && input.weights === undefined),
    'Use one writingTemplate for a writing task, or explicit weights');
  const weights = profile ? Object.fromEntries(Object.entries(profile.weights).map(([k, v]) => [k === 'speed' ? k : `writing.${k}`, v])) : input.weights;
  demand(record(weights) && Object.entries(weights).every(([k, v]) => (k === 'speed' || validKeys.has(k)) && score(v)) &&
    Math.abs(Object.values(weights).reduce((a, b) => a + b, 0) - 100) < 1e-8 && weights.speed !== 100, 'Weights must total 100 and include quality');
  const usedWeights = Object.entries(weights).filter(([a, w]) => a !== 'speed' && w > 0);
  demand(boards.every(board => usedWeights.some(([axis]) => axis.startsWith(`${board}.`))), 'Need positive quality weight on each selected board');
  const gates = input.gates ?? {};
  demand(record(gates) && Object.entries(gates).every(([k, v]) => validKeys.has(k) && score(v)), 'Invalid quality gate');
  const preference = input.preference ?? 'balanced';
  demand(['balanced', 'economy', 'speed'].includes(preference), 'Invalid preference');
  const { budget, fixed } = input;
  demand(budget === undefined || (record(budget) && amount(budget.max) && metricFields.every(f => text(budget[f]))), 'Invalid hard budget');
  demand(fixed === undefined || (record(fixed) && (fixed.route !== undefined || fixed.effort !== undefined) &&
    (fixed.route === undefined || isExactRoute(fixed.route)) && (fixed.effort === undefined || efforts.includes(fixed.effort))), 'Invalid fixed route/effort');
  const restore = input.restore ?? [];
  demand(Array.isArray(restore) && restore.every(text), 'Invalid restore list');
  const nearMargin = input.nearMargin ?? 0.5;
  const perturbPoints = input.perturbPoints ?? 5;
  demand(score(nearMargin) && nearMargin <= 5 && score(perturbPoints) && perturbPoints <= 10, 'Invalid near-tie/perturbation range');
  demand(weights.speed === undefined || weights.speed === 0 || input.speedTargetMs === undefined || input.speedTargetMs > 0 && Number.isFinite(input.speedTargetMs), 'Invalid speed target');
  return { boards, profile, weights, usedWeights, gates, preference, budget, fixed, restore, nearMargin, perturbPoints };
}

function assess(c, boards, indexes, policy) {
  const entries = Object.fromEntries(boards.map(board => [board,
    board === 'coding' && c.mapping?.coding?.effort !== c.effort ? undefined : lookup(indexes, c.mapping, board)]));
  const valueFor = axis => {
    const [board, dim] = axis.split('.');
    const v = entries[board]?.axes[dim];
    return score(v) ? v : null;
  };
  const checks = Object.entries(policy.gates).map(([axis, min]) => {
    const value = valueFor(axis);
    return { axis, min, value, status: value === null ? 'pending' : value < min ? 'failed' : 'passed' };
  });
  const evidence = Object.fromEntries(boards.map(board => {
    const row = entries[board];
    return [board, row ? { modelId: row.boardModelId, measuredEffort: row.tier, comparisonGroup: row.comparisonGroup ?? null } : null];
  }));
  const cost = measurement(c.metrics?.cost, 'cost', 'host');
  if (policy.budget) {
    const { max, ...basis } = policy.budget;
    const value = cost && metricFields.every(f => cost[f] === basis[f]) ? cost.value : null;
    checks.push({ axis: 'budget', max, value, status: value === null ? 'pending' : value > max ? 'failed' : 'passed' });
  }
  if (checks.some(g => g.status === 'failed')) return { checks, evidence, status: 'failed', reason: 'failed-hard-gate' };
  if (checks.some(g => g.status === 'pending')) return { checks, evidence, status: 'pending', reason: 'unknown-hard-gate' };
  const missing = policy.usedWeights.filter(([axis]) => valueFor(axis) === null).map(([axis]) => axis);
  if (missing.length) return { checks, evidence, missing, status: 'pending', reason: 'missing-capability-evidence' };
  const comparisons = boards.map(board => evidence[board]?.comparisonGroup);
  if (!comparisons.every(text)) return { checks, evidence, status: 'pending', reason: 'missing-comparison-group' };
  const qualityWeight = policy.usedWeights.reduce((sum, [, w]) => sum + w, 0);
  const components = policy.usedWeights.map(([axis, weight]) => ({ axis, value: valueFor(axis), weight }));
  const quality = components.reduce((sum, v) => sum + v.value * v.weight, 0) / qualityWeight;
  // Public effort-dependent metrics cannot be borrowed across host efforts or from model-only writing ranks.
  const coding = entries.coding;
  const attributable = coding && coding.tier === c.effort;
  // An explicit null / incomplete host measurement stays unknown, rather than silently switching basis.
  const metrics = Object.fromEntries(['cost', 'speed'].map(type => [type,
    Object.hasOwn(c.metrics ?? {}, type) ? measurement(c.metrics[type], type, 'host') :
      attributable ? catalogMetric(coding, type) : null]));
  return { checks, evidence, comparisons, status: 'passed', components, qualityWeight, quality, metrics };
}

const sameQuality = (a, b) => a.comparisons.every((g, i) => g === b.comparisons[i]);

function withScore(row, speedWeight, speedTarget) {
  const speedValue = speedWeight ? 100 * Math.min(1, speedTarget / row.metrics.speed.value) : null;
  const denominator = row.qualityWeight + speedWeight;
  const components = (speedWeight ? [...row.components, { axis: 'speed', value: speedValue, weight: speedWeight }] : row.components)
    .map(item => ({ ...item, contribution: round(item.value * item.weight / denominator) }));
  const raw = (row.quality * row.qualityWeight + (speedValue ?? 0) * speedWeight) / denominator;
  const contributions = Object.fromEntries(['coding', 'writing', 'speed'].flatMap(board => {
    const subset = components.filter(c => c.axis === board || c.axis.startsWith(`${board}.`));
    return subset.length ? [[board, round(subset.reduce((sum, c) => sum + c.contribution, 0))]] : [];
  }));
  return { ...row, components, contributions, score: round(raw), qualityScore: round(row.quality) };
}

function dominance(a, b) {
  if (a.approved !== b.approved || a.policy !== b.policy || !sameQuality(a, b) || a.quality < b.quality) return null;
  const { cost, speed } = a.metrics;
  if (!sameMetric(cost, b.metrics.cost) || !sameMetric(speed, b.metrics.speed)) return null;
  const costGain = metricDelta(cost, b.metrics.cost);
  const speedGain = metricDelta(speed, b.metrics.speed);
  if (costGain < 0 || speedGain < 0 || (a.quality === b.quality && costGain === 0 && speedGain === 0)) return null;
  return { key: b.key, dominatedBy: a.key, axes: {
    quality: { group: a.comparisons, by: a.qualityScore, candidate: b.qualityScore },
    cost: { ...cost, candidateValue: b.metrics.cost.value }, speed: { ...speed, candidateValue: b.metrics.speed.value },
  } };
}

function preferenceSelection(top, preference) {
  if (top.length < 2) return top[0] ?? null;
  const dimension = preference === 'economy' ? 'cost' : preference === 'speed' ? 'speed' : null;
  if (!dimension || !top.every(r => sameMetric(top[0].metrics[dimension], r.metrics[dimension]))) return null;
  const ordered = [...top].sort((a, b) => -metricDelta(a.metrics[dimension], b.metrics[dimension]));
  return metricDelta(ordered[0].metrics[dimension], ordered[1].metrics[dimension]) > 0 ? ordered[0] : null;
}

function compare(pool, policy) {
  if (!pool.length || !pool.every(r => sameQuality(pool[0], r))) return { comparable: pool.length === 0, top: [], nearTies: [], selected: null };
  const ordered = [...pool].sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
  const leader = ordered[0];
  const nearTies = [];
  const near = ordered.filter((row, i) => {
    if (i === 0) return true;
    const margin = round(leader.score - row.score);
    // A one-axis ±p sweep with re-normalization; a common positive denominator preserves sign.
    const numerator = leader.components.reduce((sum, axis, j) => sum + axis.weight * (axis.value - row.components[j].value), 0);
    const flippedBy = leader.components.filter((axis, j) => {
      const diff = axis.value - row.components[j].value;
      return numerator + (diff >= 0 ? -Math.min(axis.weight, policy.perturbPoints) : policy.perturbPoints) * diff < -1e-8;
    }).map(axis => axis.axis);
    if (margin > policy.nearMargin && !flippedBy.length) return false;
    nearTies.push({ key: row.key, comparedTo: leader.key, margin, flippedBy });
    return true;
  });
  return { comparable: true, top: near, nearTies, selected: preferenceSelection(near, policy.preference) };
}

/** Score caller-allowed routes against a fixed offline snapshot, without granting execution. */
export function rankPersonalized(input, catalog) {
  const policy = taskPolicy(input);
  const indexes = readCatalog(catalog);
  const { kind, candidates } = input;
  const { boards, fixed, restore } = policy;
  demand(Array.isArray(candidates) && candidates.length <= 500, 'Provide up to 500 caller-allowed candidates');
  const admitted = [], excluded = [];
  const seen = new Set();
  for (const c of candidates) {
    demand(record(c) && isExactRoute(c.route) && efforts.includes(c.effort) &&
      [true, false, null].includes(c.eligible) && ['routine', 'confirm', 'disabled'].includes(c.policy), 'Invalid candidate route, effort, eligibility or policy');
    const id = { route: c.route, effort: c.effort, key: key(c), policy: c.policy, approved: c.policy === 'confirm' && c.approved === true };
    demand(!seen.has(id.key), `Duplicate candidate: ${id.key}`);
    seen.add(id.key);
    if (c.policy === 'disabled' || fixed?.route && fixed.route !== c.route || fixed?.effort && fixed.effort !== c.effort || c.eligible !== true) {
      const reason = c.policy === 'disabled' ? 'disabled' : (fixed?.route && fixed.route !== c.route || fixed?.effort && fixed.effort !== c.effort) ? 'operator-fixed' :
        c.eligible === null ? 'unknown-host-or-project-gate' : 'failed-host-or-project-gate';
      excluded.push({ ...id, status: reason.startsWith('unknown') ? 'pending' : 'failed', reason });
      continue;
    }
    const result = { ...id, ...assess(c, boards, indexes, policy), protected: Boolean(fixed) || c.protected === true, restored: restore.includes(id.key) };
    if (result.status === 'passed') admitted.push(result);
    else excluded.push(result);
  }
  // Compare speed uniformly within the pool that can actually supply the
  // winner. Unapproved options are informational, and cannot change its score.
  const routinePending = excluded.some(r => r.policy === 'routine' && r.status === 'pending');
  const admittedRoutine = admitted.filter(r => r.policy === 'routine');
  const speedPool = admittedRoutine.length ? admittedRoutine : !routinePending ? admitted.filter(r => r.approved) : [];
  const runtime = speedPool[0]?.metrics.speed;
  const runtimeMatched = policy.weights.speed > 0 && input.speedTargetMs > 0 && runtime?.origin === 'host' && runtime.basis === speedBasis &&
    runtime.unit === 'ms' && runtime.direction === 'lower' && speedPool.every(r => sameMetric(runtime, r.metrics.speed));
  const speedMembers = new Set(runtimeMatched ? speedPool : []);
  const ranked = admitted.map(row => withScore(row, speedMembers.has(row) ? policy.weights.speed : 0, input.speedTargetMs));
  const mixedPending = row => kind === 'mixed' && excluded.some(r => r.status === 'pending' && r.policy === row.policy && r.approved === row.approved);
  const pruned = [];
  for (const b of ranked) {
    if (b.protected || b.restored || mixedPending(b)) continue;
    const dominated = ranked.map(a => dominance(a, b)).filter(Boolean);
    dominated.sort((a, b) => a.dominatedBy.localeCompare(b.dominatedBy));
    if (dominated.length) pruned.push(dominated[0]);
  }
  const hidden = new Map(pruned.map(p => [p.key, p]));
  // Every hidden route points to a visible, fully comparable dominator (dominance is transitive within a group).
  for (const entry of pruned) if (hidden.has(entry.dominatedBy)) {
    const b = ranked.find(r => r.key === entry.key);
    const visible = ranked.filter(a => !hidden.has(a.key)).sort((a, b) => a.key.localeCompare(b.key));
    const winner = visible.map(a => dominance(a, b)).find(Boolean);
    if (winner) Object.assign(entry, winner);
  }
  const rows = ranked.filter(r => !hidden.has(r.key));
  const routine = rows.filter(r => r.policy === 'routine');
  const alreadyApproved = rows.filter(r => r.approved);
  const eligible = routine.length ? routine : !routinePending ? alreadyApproved : [];
  const mixedIncomplete = kind === 'mixed' && (routinePending || (!routine.length && alreadyApproved.some(mixedPending)));
  const review = compare(mixedIncomplete ? [] : eligible, policy);
  const selected = mixedIncomplete ? null : review.selected;
  const consent = !routine.length && !routinePending && !alreadyApproved.length ? rows.filter(r => r.policy === 'confirm') : [];
  const permission = consent.length ? { reason: fixed ? 'fixed-requires-permission' : 'no-passing-routine-route',
    candidates: consent } : null;
  const incomparable = !review.comparable || mixedIncomplete;
  const decision = selected ? 'advisory' : permission ? 'permission-required' : incomparable ? 'incomparable-evidence' :
    eligible.length ? 'near-tie' : fixed ? 'fixed-not-verified' : 'insufficient-data';
  return { snapshot: catalog.snapshot, kind, weights: policy.weights, gates: policy.gates,
    ...(fixed ? { fixed } : {}), ...(policy.profile ? { writingHardGates: policy.profile.hardGates } : {}),
    speedBasis: runtimeMatched ? runtime.group : policy.weights.speed ? 'pending-comparable-local-metrics' : 'not-weighted',
    decision, selected, permission, nearTies: incomparable ? [] : review.nearTies, rows, excluded, pruned };
}
