#!/usr/bin/env node
// Versioned leaderboard catalog for the dispatch Skill.
//
// Scope: read a snapshot, validate it, report coverage, and sync one read-only
// snapshot from a user-configured source. This module never calls a model,
// never grants a route, effort, account or permission, and never touches host
// configuration. Landing in `mapping` is an observation, not authorization.
//
// Failure policy: a sync or validation failure leaves the previous snapshot
// file exactly as it was. Nothing is written unless the new snapshot already
// passed validation.

import { copyFile, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SCHEMA_VERSION = 1;
export const MAX_CATALOG_BYTES = 1024 * 1024;
export const MAX_SOURCE_BYTES = 4 * 1024 * 1024;

export const CODING_AXES = Object.freeze(['backend', 'aesthetic', 'knowledge', 'frontend', 'maintainability']);
export const CODING_TIERS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);
// Local handbook keys, kept as the site's eight writing sub-scores. Unknown
// values stay null; they are never filled with zero or borrowed from a tier.
export const WRITING_AXES = Object.freeze(['semantic', 'evidence', 'intent', 'rules', 'expression', 'style', 'narrative', 'completeness']);
export const TRACK_AXES = Object.freeze({ coding: CODING_AXES, writing: WRITING_AXES });
export const MAPPING_EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max', 'per-task']);
const SNAPSHOT_KEYS = ['id', 'sourceUrl', 'sourceKind', 'siteVersion', 'scoringRevision', 'capturedAt', 'redistribution', 'synthetic'];
const METRIC_KEYS = ['basis', 'value', 'unit', 'reference'];
const RECORD_REQUIRED = ['track', 'boardModelId', 'tier', 'axes', 'metrics'];
const MAPPING_REQUIRED = ['track', 'boardModelId', 'tier', 'route', 'effort', 'hostValidation'];
// Syntax only: match setup/profile.mjs (split at the first slash), not host permissions.
const EXACT_ROUTE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}\/[A-Za-z0-9][A-Za-z0-9_./:@-]{0,159}$/u;
export function isExactRoute(value) {
  return typeof value === 'string' && EXACT_ROUTE.test(value);
}
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u;

export class CatalogError extends Error {
  constructor(message, code = 'catalog-error') {
    super(message);
    this.name = 'CatalogError';
    this.code = code;
  }
}

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const keysOf = value => (isRecord(value) ? Object.keys(value) : []);
const isFiniteScore = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;
const isBasis = value => typeof value === 'string' && value.length > 0 && value.length <= 128 && value.trim() === value;

function exactKeys(value, required, optional, where, errors) {
  if (!isRecord(value)) { errors.push({ path: where, code: 'not-an-object', message: `${where} must be an object` }); return false; }
  const allowed = new Set([...required, ...optional]);
  const actual = keysOf(value);
  const unknown = actual.filter(key => !allowed.has(key));
  const missing = required.filter(key => !Object.hasOwn(value, key));
  if (unknown.length) errors.push({ path: where, code: 'unknown-key', message: `${where} has unsupported key(s): ${unknown.join(', ')}` });
  if (missing.length) errors.push({ path: where, code: 'missing-key', message: `${where} is missing: ${missing.join(', ')}` });
  return !unknown.length && !missing.length;
}

function validateMetric(value, where, errors) {
  if (value === null) return true;
  if (!exactKeys(value, ['basis', 'value'], ['unit', 'reference'], where, errors)) return false;
  let ok = true;
  if (!isBasis(value.basis)) { errors.push({ path: `${where}.basis`, code: 'invalid-basis', message: `${where}.basis must be a non-empty trimmed string of at most 128 characters` }); ok = false; }
  if (value.value !== null && !(typeof value.value === 'number' && Number.isFinite(value.value))) {
    errors.push({ path: `${where}.value`, code: 'invalid-metric-value', message: `${where}.value must be a finite number or null` }); ok = false;
  }
  if (Object.hasOwn(value, 'unit') && value.unit !== null && !(typeof value.unit === 'string' && value.unit.length > 0 && value.unit.length <= 64)) {
    errors.push({ path: `${where}.unit`, code: 'invalid-unit', message: `${where}.unit must be a string of 1-64 characters or null` }); ok = false;
  }
  if (Object.hasOwn(value, 'reference') && value.reference !== null && !(typeof value.reference === 'string' && value.reference.length > 0 && value.reference.length <= 512)) {
    errors.push({ path: `${where}.reference`, code: 'invalid-reference', message: `${where}.reference must be a string of 1-512 characters or null` }); ok = false;
  }
  return ok;
}

// Returns { ok, errors }. Never throws: callers that need to stop use requireSnapshot.
export function validateSnapshot(snapshot) {
  const errors = [];
  if (!exactKeys(snapshot, ['schemaVersion', 'snapshot', 'tracks', 'records', 'mapping'], ['source'], 'snapshot file', errors)) {
    return { ok: false, errors };
  }
  if (snapshot.schemaVersion !== SCHEMA_VERSION) {
    errors.push({ path: 'schemaVersion', code: 'unsupported-schema', message: `schemaVersion must be ${SCHEMA_VERSION}` });
    return { ok: false, errors };
  }

  const meta = snapshot.snapshot;
  if (exactKeys(meta, SNAPSHOT_KEYS, ['note'], 'snapshot.snapshot', errors)) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(String(meta.id))) {
      errors.push({ path: 'snapshot.id', code: 'invalid-id', message: 'snapshot.id must be a short ASCII identifier' });
    }
    if (typeof meta.sourceUrl !== 'string' || !/^https?:\/\//iu.test(meta.sourceUrl)) {
      errors.push({ path: 'snapshot.sourceUrl', code: 'invalid-source-url', message: 'snapshot.sourceUrl must be an http(s) URL naming where this snapshot came from' });
    }
    if (!['read-only-http', 'local-export', 'offline-fixture'].includes(meta.sourceKind)) {
      errors.push({ path: 'snapshot.sourceKind', code: 'invalid-source-kind', message: 'snapshot.sourceKind must be read-only-http, local-export or offline-fixture' });
    }
    for (const field of ['siteVersion', 'scoringRevision']) {
      if (meta[field] !== null && !(typeof meta[field] === 'string' && meta[field].trim().length > 0 && meta[field].length <= 128)) {
        errors.push({ path: `snapshot.${field}`, code: 'invalid-version', message: `snapshot.${field} must be a non-empty string or null` });
      }
    }
    if (typeof meta.capturedAt !== 'string' || !ISO_WITH_OFFSET.test(meta.capturedAt) || Number.isNaN(Date.parse(meta.capturedAt))) {
      errors.push({ path: 'snapshot.capturedAt', code: 'invalid-timestamp', message: 'snapshot.capturedAt must be ISO 8601 with an explicit UTC offset' });
    }
    if (!['granted', 'not-granted', 'unknown'].includes(meta.redistribution)) {
      errors.push({ path: 'snapshot.redistribution', code: 'invalid-redistribution', message: 'snapshot.redistribution must be granted, not-granted or unknown' });
    }
    if (typeof meta.synthetic !== 'boolean') {
      errors.push({ path: 'snapshot.synthetic', code: 'invalid-synthetic-flag', message: 'snapshot.synthetic must be a boolean' });
    }
    if (Object.hasOwn(meta, 'note') && !(typeof meta.note === 'string' && meta.note.length <= 512)) {
      errors.push({ path: 'snapshot.note', code: 'invalid-note', message: 'snapshot.note must be at most 512 characters' });
    }
  }

  if (exactKeys(snapshot.tracks, ['coding', 'writing'], [], 'tracks', errors)) {
    const coding = snapshot.tracks.coding, writing = snapshot.tracks.writing;
    if (exactKeys(coding, ['axes', 'tierIsKey', 'tierEnum'], [], 'tracks.coding', errors)) {
      if (JSON.stringify(coding.axes) !== JSON.stringify(CODING_AXES)) errors.push({ path: 'tracks.coding.axes', code: 'axes-drift', message: `tracks.coding.axes must be ${JSON.stringify(CODING_AXES)}` });
      if (coding.tierIsKey !== true) errors.push({ path: 'tracks.coding.tierIsKey', code: 'tier-key-drift', message: 'coding scores are per model and effort, so tracks.coding.tierIsKey must be true' });
      if (JSON.stringify(coding.tierEnum) !== JSON.stringify(CODING_TIERS)) errors.push({ path: 'tracks.coding.tierEnum', code: 'tier-enum-drift', message: `tracks.coding.tierEnum must be ${JSON.stringify(CODING_TIERS)}` });
    }
    if (exactKeys(writing, ['axes', 'tierIsKey', 'tierEnum'], [], 'tracks.writing', errors)) {
      if (JSON.stringify(writing.axes) !== JSON.stringify(WRITING_AXES)) errors.push({ path: 'tracks.writing.axes', code: 'axes-drift', message: `tracks.writing.axes must be ${JSON.stringify(WRITING_AXES)}` });
      if (writing.tierIsKey !== false) errors.push({ path: 'tracks.writing.tierIsKey', code: 'tier-key-drift', message: 'writing scores are per model only; a tier is never a key' });
      if (!Array.isArray(writing.tierEnum) || writing.tierEnum.length !== 0) errors.push({ path: 'tracks.writing.tierEnum', code: 'tier-enum-drift', message: 'tracks.writing.tierEnum must be empty: writing has no tiered rows' });
    }
  }

  const seen = new Set();
  if (!Array.isArray(snapshot.records) || snapshot.records.length === 0 || snapshot.records.length > 2000) {
    errors.push({ path: 'records', code: 'invalid-records', message: 'records must be an array of 1-2000 entries' });
  } else {
    snapshot.records.forEach((row, index) => {
      const where = `records[${index}]`;
      if (!exactKeys(row, RECORD_REQUIRED, ['note'], where, errors)) return;
      const track = row.track;
      if (!Object.hasOwn(TRACK_AXES, track)) {
        errors.push({ path: `${where}.track`, code: 'invalid-track', message: `${where}.track must be coding or writing` });
        return;
      }
      // The board's own identifier, kept verbatim. Real ModelDial ids include
      // vendor slashes and tag colons (e.g. `nvidia/nemotron-3-ultra-550b-a55b:free`),
      // so those characters are allowed; the leading alnum rule still blocks
      // empty or path-like junk.
      if (typeof row.boardModelId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._+ /:@-]{0,127}$/u.test(row.boardModelId)) {
        errors.push({ path: `${where}.boardModelId`, code: 'invalid-model-id', message: `${where}.boardModelId must be the board's own model identifier as displayed` });
      }
      if (track === 'coding') {
        // The tier is kept as the site's own raw token. The site publishes five
        // dispatch-relevant tiers plus a literal `default` (and, for external
        // products, `unknown`). None of those is renamed onto the nearest
        // standard tier: lowercase-only is enforced so a casing variant such as
        // `High` cannot pass as the real `high`.
        if (typeof row.tier !== 'string' || !/^[a-z][a-z0-9+_-]{0,31}$/u.test(row.tier)) {
          errors.push({ path: `${where}.tier`, code: 'invalid-coding-tier', message: `${where}.tier must be the site's own lowercase effort token (one of ${CODING_TIERS.join('/')}, or a literal non-standard token such as default) — never a synonym or recased alias` });
        }
      } else if (row.tier !== null) {
        errors.push({ path: `${where}.tier`, code: 'writing-tier-not-allowed', message: `${where}.tier must be null: writing scores are per model, so a tier is not a key` });
      }
      const axes = TRACK_AXES[track];
      if (!exactKeys(row.axes, axes, [], `${where}.axes`, errors)) {
        // keep going: metric checks are independent
      } else {
        for (const axis of axes) {
          const value = row.axes[axis];
          if (value !== null && !isFiniteScore(value)) {
            errors.push({ path: `${where}.axes.${axis}`, code: 'invalid-axis-value', message: `${where}.axes.${axis} must be a finite 0-100 number or null for unknown` });
          }
        }
      }
      if (exactKeys(row.metrics, ['cost', 'speed'], [], `${where}.metrics`, errors)) {
        validateMetric(row.metrics.cost, `${where}.metrics.cost`, errors);
        validateMetric(row.metrics.speed, `${where}.metrics.speed`, errors);
      }
      if (Object.hasOwn(row, 'note') && !(typeof row.note === 'string' && row.note.length <= 512)) {
        errors.push({ path: `${where}.note`, code: 'invalid-note', message: `${where}.note must be at most 512 characters` });
      }
      const key = recordKey(row);
      if (seen.has(key)) errors.push({ path: where, code: 'duplicate-record', message: `duplicate record ${key}` });
      seen.add(key);
    });
  }

  if (exactKeys(snapshot.mapping, ['authorization', 'records'], [], 'mapping', errors)) {
    if (snapshot.mapping.authorization !== 'data-only') {
      errors.push({ path: 'mapping.authorization', code: 'mapping-must-be-data-only', message: 'mapping.authorization must be "data-only": this file cannot grant routes, efforts, accounts or permissions' });
    }
    if (!Array.isArray(snapshot.mapping.records) || snapshot.mapping.records.length > 2000) {
      errors.push({ path: 'mapping.records', code: 'invalid-mapping', message: 'mapping.records must be an array of at most 2000 entries' });
    } else {
      snapshot.mapping.records.forEach((row, index) => {
        const where = `mapping.records[${index}]`;
        if (!exactKeys(row, MAPPING_REQUIRED, ['checkedAt', 'note'], where, errors)) return;
        if (!isExactRoute(row.route)) {
          errors.push({ path: `${where}.route`, code: 'invalid-route', message: `${where}.route must use exact provider/model syntax` });
        }
        if (!MAPPING_EFFORTS.includes(row.effort)) {
          errors.push({ path: `${where}.effort`, code: 'invalid-effort', message: `${where}.effort must be one of ${MAPPING_EFFORTS.join('/')}` });
        }
        if (!['unverified', 'checked'].includes(row.hostValidation)) {
          errors.push({ path: `${where}.hostValidation`, code: 'invalid-host-validation', message: `${where}.hostValidation must be unverified or checked` });
        }
        if (row.hostValidation === 'checked' && (typeof row.checkedAt !== 'string' || !ISO_WITH_OFFSET.test(row.checkedAt) || Number.isNaN(Date.parse(row.checkedAt)))) {
          errors.push({ path: `${where}.checkedAt`, code: 'missing-check-timestamp', message: `${where}.checkedAt must record when the host was checked, as ISO 8601 with an offset` });
        }
        if (row.track === 'writing' && !['per-task', ...MAPPING_EFFORTS.slice(0, 5)].includes(row.effort)) {
          errors.push({ path: `${where}.effort`, code: 'invalid-effort', message: `${where}.effort must be per-task or a tier actually measured for that model` });
        }
        if (!seen.has(recordKey(row))) {
          errors.push({ path: where, code: 'orphan-mapping', message: `${where} maps ${recordKey(row)} but no catalog record has that track, model and tier` });
        }
      });
    }
  }

  return { ok: errors.length === 0, errors };
}

export function recordKey(row) {
  return `${row.track}|${row.boardModelId}|${row.tier === null ? '-' : row.tier}`;
}

export function requireSnapshot(snapshot) {
  const result = validateSnapshot(snapshot);
  if (!result.ok) {
    const detail = result.errors.slice(0, 5).map(error => `[${error.code}] ${error.path}: ${error.message}`).join('; ');
    const more = result.errors.length > 5 ? ` (+${result.errors.length - 5} more)` : '';
    throw new CatalogError(`Invalid catalog snapshot: ${detail}${more}`, 'invalid-snapshot');
  }
  return snapshot;
}

// Only identical bases are comparable. Public API price is never converted into
// subscription quota, and public tok/s is never treated as local first-pass time.
export function comparability(left, right) {
  if (!isRecord(left) || !isRecord(right)) return { comparable: false, reason: 'missing-metric' };
  if (!isBasis(left.basis) || !isBasis(right.basis)) return { comparable: false, reason: 'missing-basis' };
  if (left.basis !== right.basis) return { comparable: false, reason: 'different-basis' };
  if (!(typeof left.value === 'number' && Number.isFinite(left.value)) || !(typeof right.value === 'number' && Number.isFinite(right.value))) {
    return { comparable: false, reason: 'missing-value' };
  }
  return { comparable: true, reason: 'same-basis' };
}

export function assertComparable(left, right, label = 'metric', { crossTrack = false } = {}) {
  if (crossTrack) {
    throw new CatalogError(`${label}: coding and writing are different cohorts; keep their sub-scores separate instead of producing a blended rank`, 'cross-track-not-comparable');
  }
  const verdict = comparability(left, right);
  if (!verdict.comparable) throw new CatalogError(`${label} is not comparable (${verdict.reason})`, 'not-comparable');
  return true;
}

export function summarize(snapshot) {
  const byTrack = {};
  for (const track of Object.keys(TRACK_AXES)) {
    const rows = snapshot.records.filter(row => row.track === track);
    byTrack[track] = {
      records: rows.length,
      models: new Set(rows.map(row => row.boardModelId)).size,
      tiers: new Set(rows.map(row => row.tier ?? '-')).size,
      withCost: rows.filter(row => comparability(row.metrics.cost, row.metrics.cost).comparable).length,
      withSpeed: rows.filter(row => comparability(row.metrics.speed, row.metrics.speed).comparable).length,
    };
  }
  return {
    id: snapshot.snapshot.id,
    sourceUrl: snapshot.snapshot.sourceUrl,
    sourceKind: snapshot.snapshot.sourceKind,
    siteVersion: snapshot.snapshot.siteVersion,
    scoringRevision: snapshot.snapshot.scoringRevision,
    capturedAt: snapshot.snapshot.capturedAt,
    redistribution: snapshot.snapshot.redistribution,
    synthetic: snapshot.snapshot.synthetic,
    tracks: byTrack,
    mapping: snapshot.mapping.records.length,
    authorization: snapshot.mapping.authorization,
  };
}

// `probe` carries what a live read observed. Omitting it reports site row counts
// as unknown instead of inventing coverage.
export function coverageReport(snapshot, probe) {
  const site = probe
    ? { visibleRows: Number.isInteger(probe.visibleRows) ? probe.visibleRows : null, note: typeof probe.note === 'string' ? probe.note : null, capturedAt: probe.capturedAt ?? null }
    : { visibleRows: null, note: 'no live read was performed for this snapshot', capturedAt: null };
  const tracks = {};
  for (const [track, axes] of Object.entries(TRACK_AXES)) {
    const rows = snapshot.records.filter(row => row.track === track);
    const gaps = [];
    const axisGaps = Object.fromEntries(axes.map(axis => [axis, 0]));
    for (const row of rows) {
      const missingAxes = axes.filter(axis => row.axes[axis] === null);
      const missingFields = missingAxes.map(axis => `axes.${axis}`);
      if (!comparability(row.metrics.cost, row.metrics.cost).comparable) missingFields.push('metrics.cost');
      if (!comparability(row.metrics.speed, row.metrics.speed).comparable) missingFields.push('metrics.speed');
      missingAxes.forEach(axis => { axisGaps[axis] += 1; });
      if (missingFields.length) gaps.push({ boardModelId: row.boardModelId, tier: row.tier, missing: missingFields });
    }
    tracks[track] = {
      importedRows: rows.length,
      completeRows: rows.length - gaps.length,
      incompleteRows: gaps.length,
      missingByAxis: axisGaps,
      gaps,
      tierKeyed: snapshot.tracks[track].tierIsKey,
    };
  }
  const mapped = snapshot.mapping.records;
  return {
    snapshot: { id: snapshot.snapshot.id, capturedAt: snapshot.snapshot.capturedAt, synthetic: snapshot.snapshot.synthetic },
    site,
    tracks,
    mapping: {
      authorization: snapshot.mapping.authorization,
      entries: mapped.length,
      checked: mapped.filter(row => row.hostValidation === 'checked').length,
      unverified: mapped.filter(row => row.hostValidation !== 'checked').length,
    },
  };
}

export async function readSnapshotDocument(path) {
  const info = await stat(path);
  if (!info.isFile()) throw new CatalogError(`Not a regular file: ${path}`, 'not-a-file');
  if (info.size > MAX_CATALOG_BYTES) throw new CatalogError(`Snapshot exceeds ${MAX_CATALOG_BYTES} bytes: ${path}`, 'snapshot-too-large');
  const body = await readFile(path, 'utf8');
  try {
    return JSON.parse(body.replace(/^\uFEFF/u, ''));
  } catch (error) {
    throw new CatalogError(`Snapshot is not valid JSON: ${error.message}`, 'invalid-json');
  }
}

export async function readSnapshot(path) {
  return requireSnapshot(await readSnapshotDocument(path));
}

// Validate before touching the target, then swap in place. The previous file is
// kept as `<name>.prev.json` so a bad source can be rolled back by hand.
export async function writeSnapshotAtomic(path, snapshot) {
  requireSnapshot(snapshot);
  const target = resolve(path);
  const directory = dirname(target);
  const temporary = join(directory, `.${Date.now()}-${process.pid}.catalog.tmp`);
  await writeFile(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  try {
    await stat(target);
    await copyFile(target, join(directory, 'catalog.prev.json'));
  } catch { /* first write: nothing to preserve */ }
  try {
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  return target;
}

// A user-configured source is mandatory: there is no built-in public default and
// no fallback to another host. Credentials in the URL are refused.
export function normalizeSource(source) {
  if (typeof source !== 'string' || source.trim() === '') {
    throw new CatalogError('No catalog source configured: pass --source <http(s) URL> or set AGENT_TEAMS_CATALOG_SOURCE', 'missing-source');
  }
  let url;
  try {
    url = new URL(source.trim());
  } catch {
    throw new CatalogError(`Catalog source is not a URL: ${source}`, 'invalid-source');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new CatalogError('Catalog source must be an http(s) URL', 'invalid-source-scheme');
  if (url.username || url.password) throw new CatalogError('Refusing a catalog source URL that carries credentials; configure access at the host instead', 'source-has-credentials');
  url.hash = '';
  return url;
}

async function defaultHttpGet(url, { timeoutMs = 15000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // redirect: 'error' — a redirect off the configured site is not followed, so
    // the read never silently falls back to another host.
    return await fetch(url, { method: 'GET', redirect: 'error', signal: controller.signal, headers: { accept: 'application/json' } });
  } finally {
    clearTimeout(timer);
  }
}

async function previousSnapshotId(path) {
  try { return (await readSnapshot(path)).snapshot.id; }
  catch { return null; }
}

// Share the transport and JSON boundary; each caller separately validates its
// own format and commits only once all its required inputs are valid.
async function readSourceJson(url, httpGet, timeoutMs) {
  const fail = (code, message) => ({ ok: false, code, url, message });
  let response;
  try {
    response = await httpGet(url, { timeoutMs });
  } catch (error) {
    return fail('source-unreachable', `Read-only fetch failed: ${error.message}`);
  }
  if (!response || typeof response.status !== 'number') return fail('source-no-response', 'The source returned no HTTP response');
  if (response.status < 200 || response.status > 299) return fail('source-status', `Source answered HTTP ${response.status}`);
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > MAX_SOURCE_BYTES) return fail('source-too-large', `Source declares ${declared} bytes, over the ${MAX_SOURCE_BYTES} byte cap`);
  let body;
  try {
    body = await response.text();
  } catch (error) {
    return fail('source-read-failed', `Could not read the response body: ${error.message}`);
  }
  if (Buffer.byteLength(body, 'utf8') > MAX_SOURCE_BYTES) return fail('source-too-large', `Source body exceeds the ${MAX_SOURCE_BYTES} byte cap`);
  try {
    return { ok: true, url, document: JSON.parse(body.replace(/^\uFEFF/u, '')) };
  } catch (error) {
    return fail('source-not-json', `Source is not JSON (${error.message})`);
  }
}

// Sync one normalized snapshot. A failure must not replace the existing file.
export async function syncSnapshot({ source, snapshotPath, httpGet = defaultHttpGet, now = () => new Date(), timeoutMs } = {}) {
  const url = normalizeSource(source);
  if (!snapshotPath) throw new CatalogError('No snapshot path given', 'missing-snapshot-path');
  const keptSnapshot = await previousSnapshotId(snapshotPath);
  const fail = (code, message, detail) => ({ ok: false, code, message, detail: detail ?? null, keptSnapshot, sourceUrl: url.href });
  const fetched = await readSourceJson(url.href, httpGet, timeoutMs);
  if (!fetched.ok) return fail(fetched.code, fetched.code === 'source-not-json'
    ? `${fetched.message}; export it locally and import instead of guessing a schema` : fetched.message);
  const { document } = fetched;
  // Only a document that already declares itself a snapshot is accepted. A raw
  // site payload has no stable, permitted schema here, so it is refused rather
  // than mapped by guesswork.
  if (!isRecord(document) || document.schemaVersion !== SCHEMA_VERSION || !isRecord(document.tracks)) {
    return fail('source-not-catalog-snapshot', 'Source is not a schemaVersion 1 catalog snapshot; keep importing a local export until the site exposes a stable, permitted structure');
  }
  const result = validateSnapshot(document);
  if (!result.ok) return fail('source-invalid-snapshot', 'Source snapshot failed validation', result.errors.slice(0, 5));
  if (document.snapshot.sourceUrl !== url.href && !/^https?:\/\//iu.test(String(document.snapshot.sourceUrl))) {
    return fail('source-url-mismatch', 'Source snapshot does not name where it came from');
  }
  const target = await writeSnapshotAtomic(snapshotPath, document);
  return { ok: true, snapshotPath: target, snapshot: summarize(document), previousSnapshot: keptSnapshot, fetchedAt: now().toISOString() };
}

// Import both boards straight from a running ModelDial deployment.
//
// This is the adaptor the site actually needs: `/data/overview.json` and
// `/writing-snapshots/current.json` are raw publication payloads, not
// schemaVersion 1 catalog snapshots, so `syncSnapshot` cannot consume them. Both
// paths are the site's own declared resources (found in its client bundle and in
// its rendered table), never guessed endpoints, and both are resolved against the
// user's configured origin only.
//
// Failure policy matches syncSnapshot: a track that fails is reported and its
// previous rows are kept by not writing at all unless the whole requested import
// succeeds.
export async function syncFromSite({ source, snapshotPath, track = 'both', normalize, httpGet = defaultHttpGet, now = () => new Date(), timeoutMs } = {}) {
  const base = normalizeSource(source);
  if (!snapshotPath) throw new CatalogError('No snapshot path given', 'missing-snapshot-path');
  if (!['both', 'coding', 'writing'].includes(track)) throw new CatalogError(`Unknown track: ${track}`, 'invalid-track');
  if (!normalize || typeof normalize.normalizeCoding !== 'function' || typeof normalize.normalizeWriting !== 'function') {
    throw new CatalogError('Normalizer must export normalizeCoding and normalizeWriting', 'missing-normalizer');
  }
  if (base.pathname !== '/' || base.search) throw new CatalogError('sync-site requires the origin root URL; use sync for a normalized catalog document', 'site-base-not-origin');
  const keptSnapshot = await previousSnapshotId(snapshotPath);
  const baseHref = base.origin;
  const read = path => readSourceJson(`${baseHref}${path}`, httpGet, timeoutMs);

  const wantCoding = track === 'both' || track === 'coding';
  const wantWriting = track === 'both' || track === 'writing';
  const failures = [];
  let coding = null;
  let writing = null;

  if (wantCoding) {
    const read_ = await read(normalize.CODING_SOURCE_PATH ?? '/data/overview.json');
    if (!read_.ok) failures.push({ track: 'coding', ...read_ });
    else {
      try {
        coding = normalize.normalizeCoding(read_.document, { sourceUrl: read_.url });
      } catch (error) {
        failures.push({ track: 'coding', code: error.code ?? 'normalize-failed', url: read_.url, message: error.message });
      }
    }
  }
  if (wantWriting) {
    const read_ = await read(normalize.WRITING_SOURCE_PATH ?? '/writing-snapshots/current.json');
    if (!read_.ok) failures.push({ track: 'writing', ...read_ });
    else {
      try {
        writing = normalize.normalizeWriting(read_.document, { sourceUrl: read_.url });
      } catch (error) {
        failures.push({ track: 'writing', code: error.code ?? 'normalize-failed', url: read_.url, message: error.message });
      }
    }
  }

  // Partial success is still a failure for the snapshot file: writing a snapshot
  // with only one board would silently drop the other board's rows.
  const requested = [wantCoding ? 'coding' : null, wantWriting ? 'writing' : null].filter(Boolean);
  const produced = [coding ? 'coding' : null, writing ? 'writing' : null].filter(Boolean);
  if (failures.length) {
    return {
      ok: false,
      code: 'site-import-incomplete',
      message: `Import failed for: ${failures.map(f => f.track).join(', ')}. The previous snapshot was left untouched.`,
      failures,
      producedTracks: produced,
      requestedTracks: requested,
      keptSnapshot,
      sourceUrl: baseHref,
      report: normalize.importReport ? normalize.importReport({ coding, writing }) : null,
    };
  }

  const snapshot = normalize.buildSnapshot({
    coding, writing,
    note: `Read-only import from ${baseHref}; coding=${normalize.CODING_SOURCE_PATH}, writing=${normalize.WRITING_SOURCE_PATH}.`,
  });
  const result = validateSnapshot(snapshot);
  if (!result.ok) {
    return { ok: false, code: 'normalized-snapshot-invalid', message: 'Normalized snapshot failed validation', detail: result.errors.slice(0, 5), keptSnapshot, sourceUrl: baseHref };
  }
  const target = await writeSnapshotAtomic(snapshotPath, snapshot);
  return {
    ok: true,
    snapshotPath: target,
    snapshot: summarize(snapshot),
    previousSnapshot: keptSnapshot,
    fetchedAt: now().toISOString(),
    sourceUrl: baseHref,
    report: normalize.importReport({ coding, writing }),
  };
}

async function main(argv) {
  const [command, ...rest] = argv;
  const flag = name => {
    const index = rest.indexOf(name);
    return index === -1 ? undefined : rest[index + 1];
  };
  const positional = rest.filter((value, index) => !value.startsWith('--') && !(index > 0 && rest[index - 1].startsWith('--')));
  if (command === 'validate') {
    const snapshot = await readSnapshot(positional[0] ?? '');
    process.stdout.write(`${JSON.stringify({ ok: true, ...summarize(snapshot) }, null, 2)}\n`);
    return 0;
  }
  if (command === 'report') {
    const snapshot = await readSnapshot(positional[0] ?? '');
    const visible = flag('--visible-rows');
    const report = coverageReport(snapshot, visible === undefined ? undefined : { visibleRows: Number(visible) });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return 0;
  }
  if (command === 'sync') {
    const result = await syncSnapshot({
      source: flag('--source') ?? process.env.AGENT_TEAMS_CATALOG_SOURCE,
      snapshotPath: flag('--out') ?? positional[0],
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return result.ok ? 0 : 1;
  }
  // Import straight from a running ModelDial deployment: one command, both boards,
  // normalized by ./modeldial-normalize.mjs. The base URL is user configuration;
  // the two paths are the site's own declared data resources, not guesses.
  if (command === 'sync-site') {
    const site = await import('./modeldial-normalize.mjs');
    const base = flag('--source') ?? process.env.AGENT_TEAMS_CATALOG_SOURCE;
    const result = await syncFromSite({
      source: base,
      snapshotPath: flag('--out') ?? positional[0],
      track: flag('--track') ?? 'both',
      normalize: site,
      httpGet: undefined,
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return result.ok ? 0 : 1;
  }
  process.stderr.write('Usage: node catalog.mjs validate <snapshot.json> | report <snapshot.json> [--visible-rows N] | sync --source <url> --out <snapshot.json> | sync-site --source <base-url> --out <snapshot.json> [--track both|coding|writing]\n');
  return 2;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }).catch(error => {
    process.stderr.write(`${error.code ?? 'error'}: ${error.message}\n`);
    process.exitCode = 1;
  });
}

export const catalogDir = dirname(fileURLToPath(import.meta.url));
