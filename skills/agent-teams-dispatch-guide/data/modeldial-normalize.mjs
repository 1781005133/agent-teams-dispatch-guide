// Normalization from the live ModelDial site payloads into the catalog schema
// (see ./catalog.schema.json and validateSnapshot in ./catalog.mjs).
//
// Only the two structures the site itself publishes are read:
//   coding  — GET /data/overview.json  (raw JSON, no wrapper)
//   writing — GET /writing-snapshots/current.json  (same origin; the path is
//             hard-coded in the site's own client chunk, which also fixes the
//             only cycle it renders)
// Both were verified read-only against the user's local reference deployment.
//
// Rules this module refuses to bend:
//   * Coding keeps the site's own tier string, including valid literal `default`.
//     Neither site connections nor non-standard tiers become host routes/efforts.
//   * Writing is per model. `tier` is always null, and the eight site sub-scores
//     are mapped to the handbook's eight keys by the site's own Chinese keys.
//   * A missing sub-score stays null. It is never 0 and never copied from
//     another tier.
//   * Costs and speeds carry the site's own coverage/basis strings, so two rows
//     are only ever compared when those strings match.
//   * Nothing here grants a route, effort, account or permission. `mapping` stays
//     `authorization: 'data-only'` with `hostValidation: 'unverified'`.

import { CODING_AXES, CODING_TIERS, WRITING_AXES } from './catalog.mjs';

// Site reasoning-effort ordering, copied from the site's own client chunk so the
// "best configuration per model" choice matches what the page shows.
// A display tie only, not an effort alias for dispatch.
const EFFORT_RANK = { default: 0, minimal: 1, low: 2, medium: 3, high: 4, xhigh: 5, max: 6, ultra: 6 };

// The writing board's own axis keys (Chinese) → handbook keys. Taken verbatim
// from the site's writingAxisGroups definition.
export const WRITING_SUBAXIS_KEYS = Object.freeze({
  '语义与事实': 'semantic',
  '材料综合与取舍': 'evidence',
  '意图与语境': 'intent',
  '指令与边界': 'rules',
  '中文表达': 'expression',
  '文体与场景适配': 'style',
  '结构与推进': 'narrative',
  '内容完成度': 'completeness',
});
export const WRITING_CYCLE_ID = 'zh-writing-22-v1-api-v1-action-feedback-50-50-v3';

export const CODING_SOURCE_PATH = '/data/overview.json';
export const WRITING_SOURCE_PATH = '/writing-snapshots/current.json';

// Cost basis: the site computes these per axis from API usage × its own price
// snapshot. Coverage is recorded separately so an "estimated" figure is never
// silently treated as an exact one.
export const CODING_COST_BASIS = 'modeldial-estimated-api-cost-usd';
export const CODING_COST_UNIT = 'usd';
export const CODING_SPEED_UNIT = 'tok/s';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const finite = value => typeof value === 'number' && Number.isFinite(value);
const within = value => finite(value) && value >= 0 && value <= 100;
const clean = value => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

export class NormalizeError extends Error {
  constructor(message, code = 'normalize-error') {
    super(message);
    this.name = 'NormalizeError';
    this.code = code;
  }
}

// The site identifies a coding configuration as connection:model:effort, but the
// candidate_id is not reliable to split: a model id may itself contain a colon
// (e.g. `nvidia/nemotron-3-ultra-550b-a55b:free`) and the three external-product
// rows carry no colon at all. The site's own `connection_id` / `model_id` /
// `reasoning_effort` fields are authoritative, so use those and keep the
// candidate_id purely as an attribution string.
function codingCandidate(entry) {
  const candidateId = clean(entry?.candidate_id);
  const modelId = clean(entry?.model_id);
  if (!candidateId || !modelId) return null;
  return {
    candidateId,
    connectionId: clean(entry?.connection_id),
    modelId,
    effort: clean(entry?.reasoning_effort),
  };
}

function codingAxesFromEntry(entry) {
  const axes = {
    backend: within(entry.backend_score) ? entry.backend_score : null,
    aesthetic: within(entry.aesthetic_score) ? entry.aesthetic_score : null,
    knowledge: within(entry.knowledge_score) ? entry.knowledge_score : null,
    frontend: within(entry.frontend_score) ? entry.frontend_score : null,
    maintainability: within(entry.maintainability_score) ? entry.maintainability_score : null,
  };
  return Object.fromEntries(CODING_AXES.map(axis => [axis, axes[axis]]));
}

// Cost uses the axis the site folds into its overall figure; speed uses the only
// genuinely streamed measurement (frontend text stream), never a self-reported
// elapsed time dressed up as tokens per second.
function codingMetrics(overview, candidateId) {
  const metrics = isRecord(overview?.metrics) ? overview.metrics[candidateId] : null;
  const overall = isRecord(metrics?.overall) ? metrics.overall : null;
  const speed = metrics?.frontend?.output_speed;
  const policy = clean(overall?.cost_reference?.policy_id) ?? clean(overview?.scoringRelease?.cost_policy_id);
  const costBasis = policy && overall ? `${CODING_COST_BASIS}:${overall.cost_coverage}:${policy}` : null;
  const cost = costBasis && costBasis.length <= 128 && ['complete', 'estimated'].includes(overall.cost_coverage) && finite(overall.estimated_api_cost_usd) && overall.estimated_api_cost_usd >= 0
    ? {
      basis: costBasis,
      value: overall.estimated_api_cost_usd,
      unit: CODING_COST_UNIT,
      reference: `coverage=${overall.cost_coverage};cost_policy=${policy}`,
    }
    : null;
  const speedMethod = clean(speed?.method);
  const measured = speedMethod && speedMethod.length <= 119 && speed.status === 'measured' && finite(speed.tokens_per_second) && speed.tokens_per_second > 0
    ? {
      basis: `modeldial-${speedMethod}`,
      value: speed.tokens_per_second,
      unit: CODING_SPEED_UNIT,
      reference: `method=${clean(speed.method) ?? 'unstated'};source_result=${clean(speed.source_result_id) ?? 'unstated'}`,
    }
    : null;
  return { cost, speed: measured };
}

export function normalizeCoding(overview, { sourceUrl } = {}) {
  if (!isRecord(overview) || !isRecord(overview.snapshot) || !Array.isArray(overview.snapshot.entries)) {
    throw new NormalizeError('Coding payload has no snapshot.entries array', 'invalid-coding-payload');
  }
  const entries = overview.snapshot.entries;
  const hidden = new Set(Array.isArray(overview.hiddenModelIds) ? overview.hiddenModelIds : []);
  const capturedAt = clean(overview.snapshot.published_at);
  if (!capturedAt) throw new NormalizeError('Coding payload has no snapshot.published_at', 'missing-timestamp');
  const batchId = clean(overview.snapshot.batch_id);

  const records = [];
  const mapping = []; // Live feed contains no host route evidence.
  const excluded = [];
  const seen = new Set();
  let visibleRows = 0;
  let nonStandardRows = 0;

  for (const entry of entries) {
    const candidate = codingCandidate(entry);
    if (!candidate || !candidate.modelId) {
      excluded.push({ candidateId: clean(entry?.candidate_id), reason: 'no-model-identity' });
      continue;
    }
    if (hidden.has(candidate.modelId) || hidden.has(candidate.candidateId)) {
      excluded.push({ candidateId: candidate.candidateId, reason: 'hidden-by-site' });
      continue;
    }
    // External product/bot evaluations are not model configurations. They carry
    // their own mixed protocol and no model or effort, so they cannot enter a
    // model×effort comparison.
    if (entry.product_kind || (isRecord(entry.productEvaluation) && entry.productEvaluation.kind === 'external_product_evaluation')) {
      excluded.push({ candidateId: candidate.candidateId, reason: 'external-product-evaluation' });
      continue;
    }
    visibleRows += 1;
    // The board renders rows whose effort token is not one of the five dispatch
    // tiers — notably the literal `default` — and shows their scores. Dropping
    // them would understate coverage, so they are imported with the site's own
    // token kept verbatim and are marked non-standard. They never acquire a host
    // effort (see the mapping entry below).
    const standardTier = CODING_TIERS.includes(candidate.effort);
    if (!candidate.effort || !/^[a-z][a-z0-9+_-]{0,31}$/u.test(candidate.effort)) {
      excluded.push({ candidateId: candidate.candidateId, reason: 'unusable-tier-token', tier: candidate.effort ?? null });
      continue;
    }
    const axes = codingAxesFromEntry(entry);
    // model_id + tier is the catalog key, so a second connection for the same
    // model and tier would silently overwrite the first. Keep the first and say so.
    const boardModelId = candidate.modelId;
    const key = `${boardModelId}|${candidate.effort}`;
    if (seen.has(key)) {
      excluded.push({ candidateId: candidate.candidateId, reason: 'duplicate-model-tier', tier: candidate.effort });
      continue;
    }
    seen.add(key);
    if (!standardTier) nonStandardRows += 1;
    records.push({
      track: 'coding',
      boardModelId,
      tier: candidate.effort,
      axes,
      metrics: codingMetrics(overview, candidate.candidateId),
      note: `site candidate: ${candidate.candidateId}`.slice(0, 512),
    });
  }

  if (!records.length) throw new NormalizeError('Coding feed has no importable rows', 'empty-coding-feed');
  return {
    track: 'coding',
    capturedAt,
    siteVersion: batchId,
    publicationKey: clean(overview.publicationKey),
    scoringRevision: clean(overview.scoringRelease?.release_id),
    policyId: clean(overview.scoringRelease?.policy_id),
    generation: clean(overview.snapshot.generated_at) ?? null,
    sourceUrl: sourceUrl ?? null,
    records,
    mapping,
    excluded,
    counts: {
      entries: entries.length,
      visibleRows,
      imported: records.length,
      excluded: excluded.length,
      models: new Set(records.map(row => row.boardModelId)).size,
      configurations: new Set(records.map(row => `${row.boardModelId}|${row.tier}`)).size,
      // Split out so a reader can tell the five dispatch tiers from the site's
      // literal `default` rows, which are real scores but not host efforts.
      standardTierConfigurations: new Set(records.filter(row => CODING_TIERS.includes(row.tier)).map(row => `${row.boardModelId}|${row.tier}`)).size,
      nonStandardTierConfigurations: nonStandardRows,
    },
  };
}

// Reachability of the site's per-axis evidence is not what we score; only the
// summary sub-scores on the current cycle are. A row missing any of the eight is
// still imported (the schema allows null), because the writing board publishes a
// model-level row and a downstream weight may legitimately ignore that axis.
export function normalizeWriting(payload, { sourceUrl } = {}) {
  if (!isRecord(payload) || payload.board_id !== 'writing' || !Array.isArray(payload.rows)) {
    throw new NormalizeError('Writing payload is not a writing board snapshot', 'invalid-writing-payload');
  }
  const capturedAt = clean(payload.published_at);
  if (!capturedAt) throw new NormalizeError('Writing payload has no published_at', 'missing-timestamp');
  const revision = clean(payload.revision);

  // The site renders one cycle only; rows from any other cycle are not on the
  // board and are reported instead of being merged in.
  const current = [];
  const excluded = [];
  for (const row of payload.rows) {
    if (!isRecord(row)) { excluded.push({ configurationId: null, reason: 'malformed-row' }); continue; }
    if (row.cycle_id !== WRITING_CYCLE_ID) {
      excluded.push({ configurationId: clean(row.configuration_id), modelId: clean(row.model_id), reason: 'other-cycle', cycle: clean(row.cycle_id) });
      continue;
    }
    current.push(row);
  }

  // The board shows one row per model: the highest effort actually measured.
  const best = new Map();
  for (const row of current) {
    const modelId = clean(row.model_id);
    const effort = clean(row.reasoning_effort);
    if (!modelId || !effort || !clean(row.configuration_id)) {
      excluded.push({ configurationId: clean(row.configuration_id), reason: 'no-model-identity' });
      continue;
    }
    const rank = Object.hasOwn(EFFORT_RANK, effort) ? EFFORT_RANK[effort] : 0;
    const prior = best.get(modelId);
    const duplicate = loser => excluded.push({ configurationId: clean(loser.configuration_id), modelId, reason: 'lower-effort-superseded' });
    const order = prior && (rank - prior.rank || (row.operation_sequence ?? 0) - (prior.row.operation_sequence ?? 0) ||
      row.configuration_id.localeCompare(prior.row.configuration_id));
    if (!prior || order > 0) {
      if (prior) duplicate(prior.row);
      best.set(modelId, { row, rank });
    } else duplicate(row);
  }

  const records = [];
  const mapping = []; // Live feed contains no host route evidence.
  for (const [modelId] of best) {
    const { row } = best.get(modelId);
    const subaxes = isRecord(row.summary?.subaxes) ? row.summary.subaxes : {};
    const axes = {};
    for (const axis of WRITING_AXES) {
      // Reverse lookup once, from the site's own Chinese key.
      const siteKey = Object.keys(WRITING_SUBAXIS_KEYS).find(key => WRITING_SUBAXIS_KEYS[key] === axis);
      const value = subaxes[siteKey]?.score;
      axes[axis] = within(value) ? value : null;
    }
    records.push({
      track: 'writing',
      boardModelId: modelId,
      // Per model, never per tier.
      tier: null,
      axes,
      // The writing board publishes no cost or latency column, so both stay null
      // rather than being borrowed from the coding board.
      metrics: { cost: null, speed: null },
      note: `site effort: ${clean(row.reasoning_effort)};score_origin: ${clean(row.score_origin) ?? 'unstated'}`,
    });
    // Do not infer a host route from either a ModelDial id or the site effort.
  }

  if (!records.length) throw new NormalizeError('Writing feed has no importable rows in the current cycle', 'empty-writing-feed');
  return {
    track: 'writing',
    capturedAt,
    siteVersion: revision,
    scoringRevision: clean(payload.revision),
    policyId: WRITING_CYCLE_ID,
    generation: null,
    sourceUrl: sourceUrl ?? null,
    records,
    mapping,
    excluded,
    counts: {
      rows: payload.rows.length,
      inCurrentCycle: current.length,
      visibleRows: WRITING_AXES.every(axis => records.every(row => row.axes[axis] !== null)) ? records.length : null,
      sourceConfigurations: new Set(current.map(row => clean(row.configuration_id)).filter(Boolean)).size,
      imported: records.length,
      excluded: excluded.length,
      models: new Set(records.map(row => row.boardModelId)).size,
      configurations: new Set(records.map(row => `${row.boardModelId}|${row.tier ?? '-'}`)).size,
      axisCoverage: Object.fromEntries(WRITING_AXES.map(axis => [axis, records.filter(row => row.axes[axis] !== null).length])),
    },
  };
}

// Combine one coding and one writing normalization into a schemaVersion 1
// snapshot. `mapping` stays data-only; the two boards keep their own provenance,
// so a consumer can tell which site release a row came from.
export function buildSnapshot({ coding, writing, id, note, capturedAt } = {}) {
  if (!coding && !writing) throw new NormalizeError('Need at least one normalized track', 'empty-snapshot');
  const tracks = [coding, writing].filter(Boolean);
  const stamp = capturedAt ?? tracks.map(track => track.capturedAt).sort().at(-1);
  const sources = tracks.map(track => `${track.track}=${track.sourceUrl ?? 'unstated'}`).join('; ');
  return {
    schemaVersion: 1,
    snapshot: {
      // Sanitize the id the same way a caller-supplied one would be: the schema
      // only accepts a short ASCII token.
      id: (id ?? `modeldial-${stamp.replace(/[^0-9A-Za-z]/gu, '')}`).replace(/[^0-9A-Za-z._-]/gu, '-').slice(0, 128),
      sourceUrl: tracks[0].sourceUrl ?? 'https://example.invalid/unstated-source',
      sourceKind: 'read-only-http',
      siteVersion: [coding?.siteVersion, writing?.siteVersion].filter(Boolean).join(' + ').slice(0, 128) || null,
      scoringRevision: [coding?.scoringRevision, writing?.scoringRevision].filter(Boolean).join(' + ').slice(0, 128) || null,
      capturedAt: stamp,
      // The site's CC BY notice describes the public radar; its applicability
      // to this combined view or the writing snapshot is not assumed.
      redistribution: 'unknown',
      synthetic: false,
      note: [note ?? 'Read-only import from a user-configured ModelDial deployment.', sources].join(' ').slice(0, 512),
    },
    tracks: {
      coding: { axes: [...CODING_AXES], tierIsKey: true, tierEnum: [...CODING_TIERS] },
      writing: { axes: [...WRITING_AXES], tierIsKey: false, tierEnum: [] },
    },
    records: [...(coding?.records ?? []), ...(writing?.records ?? [])],
    mapping: { authorization: 'data-only', records: [...(coding?.mapping ?? []), ...(writing?.mapping ?? [])] },
  };
}

// Coverage/attribution summary that keeps model counts and configuration counts
// separate and preserves every exclusion reason.
export function importReport(normalized) {
  const tracks = {};
  for (const track of [normalized.coding, normalized.writing].filter(Boolean)) {
    tracks[track.track] = {
      sourceUrl: track.sourceUrl,
      capturedAt: track.capturedAt,
      siteVersion: track.siteVersion,
      scoringRevision: track.scoringRevision,
      policyId: track.policyId,
      publicationKey: track.publicationKey ?? null,
      visibleRowsBasis: track.track === 'coding' ? 'publication entries after removing hidden IDs and external products, before deduplication; not SSR model rows' : 'model-level client-cycle selection from the publication; not a browser render capture',
      missingByField: Object.fromEntries([...Object.keys(track.records[0].axes).map(key => [`axes.${key}`, track.records.filter(row => row.axes[key] === null).length]), ...['cost', 'speed'].map(key => [`metrics.${key}`, track.records.filter(row => row.metrics[key] === null).length])]),
      counts: track.counts,
      excluded: track.excluded,
      excludedByReason: track.excluded.reduce((acc, item) => { acc[item.reason] = (acc[item.reason] ?? 0) + 1; return acc; }, {}),
    };
  }
  return { tracks };
}
