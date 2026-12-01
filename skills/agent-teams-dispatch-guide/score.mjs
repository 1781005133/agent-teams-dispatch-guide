import { closeSync, constants, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { rankPersonalized } from './score-personalized.mjs';
export { rankPersonalized };

export const axes = ['backend', 'aesthetic', 'knowledge', 'frontend', 'maintainability', 'speed'];
const qualityAxes = axes.slice(0, 5);
export const speedBands = { mechanical: [40, 60], simple: [20, 35], ordinary: [10, 20], difficult: [0, 10] };
const flash = 'deepseek-official/deepseek-v4.1-flash-1017';
const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
// These legacy identifiers are recognized syntax, not built-in scores or grants.
const legacyRoutes = new Set(['openai-codex/gpt-6.1-sol', 'openai-codex/gpt-6.2-sol', 'openai-codex/gpt-6.2-astra', flash]);
export const snapshot = null; // This public build ships no default benchmark snapshot.

function demand(ok, message) { if (!ok) throw new Error(message); }
function key(item) { return `${item.route}:${item.effort}`; }
function validAxis(n) { return n === null || (Number.isFinite(n) && n >= 0 && n <= 100); }
const validPositive = n => Number.isFinite(n) && n > 0;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasFields = (value, fields) => record(value) && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
const validText = (value, max) => typeof value === 'string' && value.length <= max && value.trim().length > 0 && !/[\u0000-\u001f\u007f]/u.test(value);
const exactRoute = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/u;
const provenanceFields = ['source', 'reference', 'revision', 'method'];
const MAX_PROFILES = 100;
const MAX_MODEL_DATA_BYTES = 256 * 1024;

function customCatalog(modelData) {
  const values = new Map();
  const known = new Set();
  if (modelData === undefined) return { values, known };
  demand(hasFields(modelData, ['schemaVersion', 'profiles']) && modelData.schemaVersion === 1 &&
    Array.isArray(modelData.profiles) && modelData.profiles.length > 0 && modelData.profiles.length <= MAX_PROFILES,
  `Model data needs schemaVersion 1 and 1–${MAX_PROFILES} profiles`);
  for (const [index, row] of modelData.profiles.entries()) {
    const where = `model data profile ${index + 1}`;
    demand(hasFields(row, ['route', 'effort', 'axes', 'provenance']) && typeof row.route === 'string' && exactRoute.test(row.route) && efforts.includes(row.effort),
      `Invalid route, effort, or fields in ${where}`);
    const k = key(row);
    demand(!values.has(k), `Duplicate model data profile: ${k}`);
    demand(hasFields(row.axes, qualityAxes) && qualityAxes.every(axis => validAxis(row.axes[axis])),
      `Specify five capability axes (finite 0–100 or null) in ${where}`);
    demand(hasFields(row.provenance, provenanceFields) && provenanceFields.every(field => validText(row.provenance[field], 512)),
      `Specify source, reference, revision and method provenance in ${where} (1–512 characters each)`);
    known.add(row.route);
    values.set(k, { five: qualityAxes.map(axis => row.axes[axis]), publicSpeedReference: null, provenance: { ...row.provenance } });
  }
  return { values, known };
}

// Caller-supplied candidates are not a grant from the host. This only compares evidence.
export function rank(input, modelData) {
  const { values, known } = customCatalog(modelData);
  const knownRoute = route => legacyRoutes.has(route) || known.has(route);
  const { mode, difficulty, weights, candidates, speed, fixed } = input ?? {};
  demand(['subagent', 'team-auto', 'team-plan'].includes(mode), 'Invalid delegation mode');
  demand(typeof difficulty === 'string' && Object.hasOwn(speedBands, difficulty), 'Invalid difficulty');
  demand(hasFields(weights, axes) && axes.every(a => Number.isInteger(weights[a]) && weights[a] >= 0 && weights[a] <= 100), 'Specify all six integer weights');
  demand(axes.reduce((n, a) => n + weights[a], 0) === 100, 'Weights must total 100');
  const [lo, hi] = speedBands[difficulty];
  demand(weights.speed >= lo && weights.speed <= hi, `Speed weight for ${difficulty} must be ${lo}–${hi}`);
  demand(Array.isArray(candidates) && candidates.length > 0 && candidates.length <= 40, 'Provide 1–40 current host-allowed candidates');
  demand(fixed == null || (record(fixed) && (fixed.route === undefined || knownRoute(fixed.route)) &&
    (fixed.effort === undefined || efforts.includes(fixed.effort)) && (fixed.route || fixed.effort)), 'Invalid fixed selection');
  const rows = [], excluded = [];
  const seen = new Set();
  for (const c of candidates) {
    demand(record(c) && knownRoute(c.route) && efforts.includes(c.effort) && typeof c.eligible === 'boolean', 'Each candidate needs an exact known route, effort, and hard-gate eligibility');
    const k = key(c);
    demand(!seen.has(k), `Duplicate candidate: ${k}`);
    seen.add(k);
    const reason = (fixed?.route && c.route !== fixed.route) || (fixed?.effort && c.effort !== fixed.effort) ? 'operator-fixed' :
      !c.eligible ? 'failed-hard-gate' :
      mode === 'subagent' && (!c.route.startsWith('openai-codex/gpt-') || c.effort === 'max') ? 'ordinary-subagent-limit' :
      mode === 'team-auto' && ['xhigh', 'max'].includes(c.effort) ? 'team-auto-limit' :
      c.route === flash && !['low', 'high'].includes(c.effort) ? 'unverified-flash-relay-effort' :
      mode === 'team-plan' && ['xhigh', 'max'].includes(c.effort) && c.explicit !== true ? 'requires-explicit-fixed-plan' :
      null;
    if (reason) { excluded.push({ key: k, reason }); continue; }
    const evidence = values.get(k);
    if (!evidence) { excluded.push({ key: k, reason: 'missing-effort-evidence' }); continue; }
    const { five, publicSpeedReference, provenance } = evidence;
    const attribution = provenance ? { provenance } : {};
    const missing = qualityAxes.filter((a, i) => weights[a] > 0 && five[i] === null);
    if (missing.length) { excluded.push({ key: k, reason: 'missing-capability-evidence', missing, ...attribution }); continue; }
    rows.push({ key: k, route: c.route, effort: c.effort, five, publicSpeedReference, ...attribution });
  }
  // Preserve the operator's fixed selection even when it has no rankable evidence.
  const qualityWeight = 100 - weights.speed;
  const speedMatched = weights.speed > 0 && rows.length > 0 && speed?.basis === 'comparable-first-pass-runtime' &&
    validPositive(speed.targetMs) && typeof speed.cohort === 'string' && speed.cohort.trim() &&
    rows.every(row => Object.hasOwn(speed.byCandidate ?? {}, row.key) && validPositive(speed.byCandidate[row.key]));
  rows.forEach(row => {
    const qualitySum = row.five.reduce((n, score, i) => n + (score ?? 0) * weights[axes[i]], 0);
    row.qualityScore = Math.round(100 * qualitySum / qualityWeight) / 100;
    row.speedScore = speedMatched ? 100 * Math.min(1, speed.targetMs / speed.byCandidate[row.key]) : null;
    row.score = speedMatched ? Math.round(qualitySum + row.speedScore * weights.speed) / 100 : row.qualityScore;
  });
  rows.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
  return { snapshot, mode, difficulty, weights, speedBasis: speedMatched ? speed.cohort : weights.speed ? 'pending-comparable-local-metrics' : 'not-weighted',
    decision: fixed?.route && fixed?.effort ? 'operator-fixed-host-must-validate' : rows.length ? 'advisory' : 'insufficient-data',
    ...(fixed ? { fixed } : {}), rows, excluded };
}

function readLocalData(filename, catalog = false) {
  const limit = catalog ? 16 * 1024 * 1024 : MAX_MODEL_DATA_BYTES;
  const label = catalog ? 'Catalog' : 'Model data';
  const limitLabel = catalog ? '16 MiB' : '256 KiB';
  demand(filename && !/^(?:[\\/]{2}|(?![a-zA-Z]:[\\/])[a-zA-Z][a-zA-Z0-9+.-]*:)/u.test(filename), `Use a local ${label.toLowerCase()} file path, not a URL or network/device path`);
  const fd = openSync(filename, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd);
    demand(stat.isFile() && stat.size <= limit, `${label} must be a regular local file of at most ${limitLabel}`);
    const buffer = Buffer.alloc(limit + 1);
    let length = 0, count;
    do {
      count = readSync(fd, buffer, length, buffer.length - length, null);
      length += count;
    } while (count > 0 && length < buffer.length);
    demand(length <= limit, `${label} exceeds ${limitLabel}`);
    return JSON.parse(buffer.toString('utf8', 0, length).replace(/^\uFEFF/u, ''));
  } finally {
    closeSync(fd);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const argv = process.argv.slice(2);
    if (argv.length !== 0 && !(argv.length === 2 && ['--model-data', '--catalog'].includes(argv[0]) && !argv[1].startsWith('--')))
      throw new Error('Usage: node score.mjs [--model-data <local-file.json> | --catalog <local-snapshot.json>]; pipe one JSON request on stdin');
    const catalogMode = argv[0] === '--catalog';
    const data = argv.length ? readLocalData(argv[1], catalogMode) : undefined;
    const input = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/u, ''));
    console.log(JSON.stringify(catalogMode ? rankPersonalized(input, data) : rank(input, data), null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
