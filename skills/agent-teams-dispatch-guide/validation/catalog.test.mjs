import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CatalogError, CODING_AXES, WRITING_AXES, assertComparable, comparability, coverageReport,
  isExactRoute, normalizeSource, readSnapshot, requireSnapshot, summarize, syncFromSite, syncSnapshot, validateSnapshot, writeSnapshotAtomic,
} from '../data/catalog.mjs';
import {
  CODING_SOURCE_PATH, WRITING_CYCLE_ID, WRITING_SOURCE_PATH, WRITING_SUBAXIS_KEYS,
  buildSnapshot, importReport, normalizeCoding, normalizeWriting,
} from '../data/modeldial-normalize.mjs';
import { routeId } from '../setup/profile.mjs';

const fixturePath = fileURLToPath(new URL('../data/catalog.fixture.json', import.meta.url));
const normalizeFixturePath = fileURLToPath(new URL('../data/modeldial-normalize.fixture.json', import.meta.url));
const catalogCli = fileURLToPath(new URL('../data/catalog.mjs', import.meta.url));
const fixture = async () => JSON.parse(await readFile(fixturePath, 'utf8'));
const siteFixture = async () => JSON.parse(await readFile(normalizeFixturePath, 'utf8'));
const clone = value => JSON.parse(JSON.stringify(value));
const codes = result => result.errors.map(error => error.code);
const record = (snapshot, track, id) => snapshot.records.find(row => row.track === track && row.boardModelId === id);

async function scratch() {
  return mkdtemp(join(tmpdir(), 'dispatch-catalog-'));
}

// A fake source: no network. `responder` decides status/body per call.
const fakeGet = body => async () => new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });

test('offline fixture validates and reports both tracks without inventing coverage', async () => {
  const snapshot = requireSnapshot(await fixture());
  const summary = summarize(snapshot);
  assert.equal(summary.id, 'fixture-offline-v1');
  assert.equal(summary.synthetic, true);
  assert.equal(summary.redistribution, 'not-granted');
  assert.deepEqual(summary.tracks.coding, { records: 4, models: 4, tiers: 3, withCost: 2, withSpeed: 4 });
  assert.deepEqual(summary.tracks.writing, { records: 2, models: 2, tiers: 1, withCost: 1, withSpeed: 0 });
  assert.equal(summary.mapping, 4);
  assert.equal(summary.authorization, 'data-only');

  // No live read happened, so site row counts stay null rather than guessed.
  const report = coverageReport(snapshot);
  assert.equal(report.site.visibleRows, null);
  assert.equal(report.tracks.coding.importedRows, 4);
  assert.equal(report.tracks.coding.completeRows, 2, 'one row lacks cost, one lacks a comparable cost basis');
  const astra = report.tracks.coding.gaps.find(gap => gap.boardModelId === 'fixture-astra-a');
  assert.deepEqual(astra.missing, ['axes.aesthetic', 'metrics.cost']);
  const writerB = report.tracks.writing.gaps.find(gap => gap.boardModelId === 'fixture-writer-b');
  assert.ok(writerB.missing.includes('axes.narrative'));
  assert.equal(report.tracks.writing.missingByAxis.narrative, 1);
  assert.equal(report.mapping.authorization, 'data-only');
  assert.deepEqual([report.mapping.checked, report.mapping.unverified], [1, 3]);
});

test('mapping route syntax agrees with the setup and JSON Schema without granting permission', async () => {
  const snapshot = await fixture();
  const row = snapshot.mapping.records[0];
  const schema = JSON.parse(await readFile(new URL('../data/catalog.schema.json', import.meta.url), 'utf8'));
  const { type, pattern } = schema.properties.mapping.properties.records.items.properties.route;
  assert.equal(type, 'string');
  const schemaPattern = new RegExp(pattern, 'u');
  for (const [provider, model] of [['example-provider', 'namespace/model'], ['example:provider', 'Namespace/Model:v1@release'], ['a'.repeat(160), 'm/'.repeat(79) + 'xy']]) {
    row.route = routeId({ provider, model });
    assert.equal(row.route, `${provider}/${model}`);
    assert.equal(isExactRoute(row.route), true);
    assert.equal(schemaPattern.test(row.route), true);
    assert.equal(requireSnapshot(snapshot).mapping.authorization, 'data-only');
  }
  for (const invalid of ['missing-provider', '/namespace/model', 'provider//model', 'provider/namespace/model with space', 'provider/namespace/model\n', 'provider/namespace\\model', `p/${'m'.repeat(161)}`]) {
    row.route = invalid;
    assert.equal(isExactRoute(invalid), false);
    assert.equal(schemaPattern.test(invalid), false);
    assert.ok(codes(validateSnapshot(snapshot)).includes('invalid-route'));
  }
});

test('coding keeps the site tier verbatim while writing has no tier key at all', async () => {
  const snapshot = await fixture();
  assert.deepEqual(snapshot.tracks.coding.axes, [...CODING_AXES]);
  assert.deepEqual(snapshot.tracks.writing.axes, [...WRITING_AXES]);
  assert.equal(snapshot.tracks.writing.tierIsKey, false);
  assert.deepEqual(snapshot.tracks.writing.tierEnum, []);
  // Writing rows are per model: tier null, one row per model.
  const writing = snapshot.records.filter(row => row.track === 'writing');
  assert.deepEqual(writing.map(row => row.tier), [null, null]);
  // Coding tiers are the raw site values, never renamed or inferred.
  const codingTiers = snapshot.records.filter(row => row.track === 'coding').map(row => row.tier);
  assert.deepEqual([...new Set(codingTiers)].sort(), ['high', 'low', 'xhigh']);

  const tiered = clone(snapshot);
  tiered.records.find(row => row.track === 'writing').tier = 'high';
  assert.ok(codes(validateSnapshot(tiered)).includes('writing-tier-not-allowed'));
  // A recased alias is not the site's token, so it is refused; the literal
  // non-standard token the site really publishes is accepted instead.
  const renamed = clone(snapshot);
  renamed.records.find(row => row.track === 'coding').tier = 'High';
  assert.ok(codes(validateSnapshot(renamed)).includes('invalid-coding-tier'));
  const literalDefault = clone(snapshot);
  const pivot = literalDefault.records.find(row => row.track === 'coding' && row.boardModelId === 'fixture-astra-a');
  pivot.tier = 'default';
  literalDefault.mapping.records.find(item => item.boardModelId === 'fixture-astra-a').tier = 'default';
  assert.equal(validateSnapshot(literalDefault).ok, true, 'the site publishes literal default rows and they must stay importable');
  const extraAxis = clone(snapshot);
  extraAxis.records.find(row => row.track === 'coding').axes.speed = 90;
  assert.ok(codes(validateSnapshot(extraAxis)).includes('unknown-key'));
});

test('scores and prices compare only on the same basis', async () => {
  const snapshot = await fixture();
  const flash = record(snapshot, 'coding', 'fixture-flash-a');
  const sol = record(snapshot, 'coding', 'fixture-sol-a');
  // Different cost bases: flat quota vs API list price must not be mixed.
  assert.deepEqual(comparability(flash.metrics.cost, sol.metrics.cost), { comparable: false, reason: 'different-basis' });
  assert.throws(() => assertComparable(flash.metrics.cost, sol.metrics.cost, 'cost'), /not comparable/u);
  // Same basis and real values are comparable.
  assert.equal(assertComparable(sol.metrics.cost, record(snapshot, 'coding', 'fixture-sol-b').metrics.cost, 'cost'), true);
  // Unknown values never become zero.
  const nullValue = { basis: 'api-list-usd-per-1m-tokens', value: null };
  assert.deepEqual(comparability(nullValue, sol.metrics.cost), { comparable: false, reason: 'missing-value' });
  // Cross-track sub-scores are separate cohorts: no blended rank is produced.
  assert.throws(
    () => assertComparable(sol.axes.backend, record(snapshot, 'writing', 'fixture-writer-a').axes.semantic, 'quality', { crossTrack: true }),
    error => error.code === 'cross-track-not-comparable',
  );
});

test('snapshot provenance is required: URL, version/time and redistribution state', async () => {
  const snapshot = await fixture();
  const noUrl = clone(snapshot); delete noUrl.snapshot.sourceUrl;
  assert.ok(codes(validateSnapshot(noUrl)).includes('missing-key'));
  const badUrl = clone(snapshot); badUrl.snapshot.sourceUrl = 'ftp://example.invalid/x.json';
  assert.ok(codes(validateSnapshot(badUrl)).includes('invalid-source-url'));
  const noTime = clone(snapshot); noTime.snapshot.capturedAt = '2026-11-24 09:21';
  assert.ok(codes(validateSnapshot(noTime)).includes('invalid-timestamp'));
  const noOffset = clone(snapshot); noOffset.snapshot.capturedAt = '2026-11-24T09:21:52';
  assert.ok(codes(validateSnapshot(noOffset)).includes('invalid-timestamp'));
  const noRights = clone(snapshot); delete noRights.snapshot.redistribution;
  assert.ok(codes(validateSnapshot(noRights)).includes('missing-key'));
  const badSchema = clone(snapshot); badSchema.schemaVersion = 2;
  assert.ok(codes(validateSnapshot(badSchema)).includes('unsupported-schema'));
});

test('the catalog cannot grant permission and mapping must match a real record', async () => {
  const snapshot = await fixture();
  const grants = clone(snapshot); grants.mapping.authorization = 'allowed';
  assert.ok(codes(validateSnapshot(grants)).includes('mapping-must-be-data-only'));
  const orphan = clone(snapshot);
  orphan.mapping.records[0].boardModelId = 'fixture-not-listed';
  assert.ok(codes(validateSnapshot(orphan)).includes('orphan-mapping'));
  const badRoute = clone(snapshot); badRoute.mapping.records[0].route = 'not-a-route';
  assert.ok(codes(validateSnapshot(badRoute)).includes('invalid-route'));
  const uncheckedClaim = clone(snapshot);
  delete uncheckedClaim.mapping.records[1].checkedAt;
  assert.ok(codes(validateSnapshot(uncheckedClaim)).includes('missing-check-timestamp'));
  // A writing map may pick per-task effort, but coding may not.
  const writingPerTask = clone(snapshot);
  assert.equal(writingPerTask.mapping.records[3].effort, 'per-task');
  assert.equal(validateSnapshot(writingPerTask).ok, true);
});

test('the source URL is user configuration: no public default and no credential-bearing URL', () => {
  assert.throws(() => normalizeSource(''), /No catalog source configured/u);
  assert.throws(() => normalizeSource(undefined), CatalogError);
  assert.throws(() => normalizeSource('file:///etc/passwd'), /http\(s\)/u);
  assert.throws(() => normalizeSource('https://user:token@example.invalid/x.json'), /credentials/u);
  assert.throws(() => normalizeSource('not a url'), /not a URL/u);
  // Explicit source, with no shipped default; this host is reserved for fixtures.
  assert.equal(normalizeSource('https://fixture.example.invalid/data/overview.json').href, 'https://fixture.example.invalid/data/overview.json');
  assert.equal(normalizeSource(' https://example.invalid/s.json#frag ').href, 'https://example.invalid/s.json');
});

test('a failed sync keeps the previous snapshot byte-identical', async () => {
  const dir = await scratch();
  const target = join(dir, 'catalog.json');
  await writeSnapshotAtomic(target, await fixture());
  const before = await readFile(target, 'utf8');

  const failing = [
    ['unreachable', async () => { throw new Error('ECONNREFUSED fixture.example.invalid'); }, 'source-unreachable'],
    ['html page', async () => new Response('<html>nope</html>', { status: 200 }), 'source-not-json'],
    ['not found', async () => new Response('{}', { status: 404 }), 'source-status'],
    ['raw site payload', fakeGet(JSON.stringify({ models: [{ name: 'x' }] })), 'source-not-catalog-snapshot'],
  ];
  for (const [label, httpGet, code] of failing) {
    const result = await syncSnapshot({ source: 'https://fixture.example.invalid/data/overview.json', snapshotPath: target, httpGet });
    assert.equal(result.ok, false, label);
    assert.equal(result.code, code, label);
    assert.equal(result.keptSnapshot, 'fixture-offline-v1', label);
    assert.equal(await readFile(target, 'utf8'), before, `${label} must not touch the previous snapshot`);
  }

  // An invalid-but-well-shaped snapshot is also refused, not written.
  const broken = clone(await fixture());
  broken.records[0].axes.frontend = 130;
  const rejected = await syncSnapshot({ source: 'https://example.invalid/s.json', snapshotPath: target, httpGet: fakeGet(JSON.stringify(broken)) });
  assert.equal(rejected.code, 'source-invalid-snapshot');
  assert.deepEqual(rejected.detail.map(item => item.code), ['invalid-axis-value']);
  assert.equal(await readFile(target, 'utf8'), before);
});

test('both sync commands enforce the same fetch limits and keep the previous bytes', async t => {
  const dir = await scratch();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = join(dir, 'catalog.json');
  await writeSnapshotAtomic(target, await fixture());
  const before = await readFile(target, 'utf8');
  const normalize = { normalizeCoding, normalizeWriting, buildSnapshot, importReport };
  const failures = [
    ['source-no-response', async () => undefined],
    ['source-read-failed', async () => ({ status: 200, text: async () => { throw Error('fixture read failed'); } })],
    ['source-too-large', async () => ({ status: 200, headers: { get: () => '999999999' }, text: () => assert.fail('must reject before reading') })],
    ['source-not-json', async () => new Response('<html>not a catalog</html>')],
  ];
  for (const [code, httpGet] of failures) {
    const one = await syncSnapshot({ source: 'https://fixture.example.invalid/normalized.json', snapshotPath: target, httpGet });
    const two = await syncFromSite({ source: 'https://fixture.example.invalid/', snapshotPath: target, httpGet, normalize });
    assert.equal(one.code, code);
    assert.equal(two.code, 'site-import-incomplete');
    assert.deepEqual(two.failures.map(f => [f.track, f.code]), [['coding', code], ['writing', code]]);
    assert.equal(one.keptSnapshot, 'fixture-offline-v1');
    assert.equal(two.keptSnapshot, one.keptSnapshot);
    assert.equal(await readFile(target, 'utf8'), before);
  }
});

test('a successful sync replaces the snapshot and preserves the previous one', async () => {
  const dir = await scratch();
  const target = join(dir, 'catalog.json');
  await writeSnapshotAtomic(target, await fixture());
  const updated = clone(await fixture());
  updated.snapshot.id = 'fixture-offline-v2';
  updated.snapshot.capturedAt = '2026-11-25T01:00:00+08:00';
  updated.records[0].axes.backend = 70;
  const result = await syncSnapshot({
    source: 'https://example.invalid/updated.json', snapshotPath: target,
    httpGet: fakeGet(JSON.stringify(updated)),
  });
  assert.equal(result.ok, true);
  assert.equal(result.previousSnapshot, 'fixture-offline-v1');
  const saved = await readSnapshot(target);
  assert.equal(saved.snapshot.id, 'fixture-offline-v2');
  assert.equal(saved.records[0].axes.backend, 70);
  const previous = JSON.parse(await readFile(join(dir, 'catalog.prev.json'), 'utf8'));
  assert.equal(previous.snapshot.id, 'fixture-offline-v1');
});

test('writeSnapshotAtomic refuses an invalid snapshot and leaves no target behind', async () => {
  const dir = await scratch();
  const target = join(dir, 'catalog.json');
  const broken = clone(await fixture());
  broken.mapping.authorization = 'allowed';
  await assert.rejects(() => writeSnapshotAtomic(target, broken), CatalogError);
  await assert.rejects(() => stat(target), /ENOENT/u);
});

test('CLI validate/report/sync exit codes and messages', async () => {
  const ok = spawnSync(process.execPath, [catalogCli, 'validate', fixturePath], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  const parsed = JSON.parse(ok.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.tracks.writing.records, 2);

  const report = spawnSync(process.execPath, [catalogCli, 'report', fixturePath, '--visible-rows', '6'], { encoding: 'utf8' });
  assert.equal(report.status, 0, report.stderr);
  const coverage = JSON.parse(report.stdout);
  assert.equal(coverage.site.visibleRows, 6);
  assert.equal(coverage.tracks.coding.completeRows, 2);

  const dir = await scratch();
  const badPath = join(dir, 'broken.json');
  const broken = clone(await fixture());
  // A recased alias is not the site's own token: it must be refused, not
  // silently accepted as `ultra`.
  broken.records[0].tier = 'Ultra';
  await writeFile(badPath, JSON.stringify(broken), 'utf8');
  const invalid = spawnSync(process.execPath, [catalogCli, 'validate', badPath], { encoding: 'utf8' });
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /invalid-coding-tier/u);

  const noSource = spawnSync(process.execPath, [catalogCli, 'sync', '--out', join(dir, 'out.json')], { encoding: 'utf8' });
  assert.notEqual(noSource.status, 0);
  assert.match(noSource.stderr, /missing-source/u);
});

// The packaged snapshot must stay offline: no live-fetched or local-only data is
// released. This asserts the shipped tree, not the fixture's contents.
test('shipped data directory carries only the fixtures and the readers', async () => {
  const dir = fileURLToPath(new URL('../data/', import.meta.url));
  const { readdir } = await import('node:fs/promises');
  const entries = (await readdir(dir)).sort();
  assert.deepEqual(entries, ['catalog.fixture.json', 'catalog.mjs', 'catalog.schema.json', 'coverage.md', 'modeldial-normalize.fixture.json', 'modeldial-normalize.mjs']);
  // No real board export may be checked in: a synced snapshot or its rollback
  // copy would re-publish third-party data from the repository.
  assert.deepEqual(entries.filter(name => /\.prev\.json$|^catalog\.json$|^snapshot/i.test(name)), []);
  const shipped = JSON.parse(await readFile(join(dir, 'catalog.fixture.json'), 'utf8'));
  assert.equal(shipped.snapshot.synthetic, true);
  assert.equal(shipped.snapshot.sourceKind, 'offline-fixture');
  assert.match(shipped.snapshot.sourceUrl, /^https:\/\/example\.invalid\//u);
});

// ---- site adaptor: raw ModelDial payloads → schemaVersion 1 snapshot ----

test('coding normalization keeps the site tier verbatim and never invents one', async () => {
  const site = await siteFixture();
  const coding = normalizeCoding(site.coding, { sourceUrl: 'https://example.invalid/data/overview.json' });

  // Every exclusion is attributed, so nothing disappears silently.
  const reasons = coding.excluded.map(item => item.reason).sort();
  assert.deepEqual(reasons, ['duplicate-model-tier', 'external-product-evaluation', 'hidden-by-site']);
  // The site publishes a literal `default` effort. It is imported as-is and
  // counted separately from the five dispatch tiers — never renamed to `high`.
  const betaDefault = coding.records.find(row => row.boardModelId === 'model-beta' && row.tier === 'default');
  assert.ok(betaDefault, 'the literal default row is imported');
  assert.equal(coding.counts.standardTierConfigurations, 4);
  assert.equal(coding.counts.nonStandardTierConfigurations, 1);
  // Scores are the site's own numbers, untouched.
  const alpha = coding.records.find(row => row.boardModelId === 'model-alpha' && row.tier === 'high');
  assert.deepEqual(alpha.axes, { backend: 60, aesthetic: 24, knowledge: 95, frontend: 80, maintainability: 55 });
  assert.deepEqual(coding.mapping, [], 'site identities never become host routes');
  // Hidden-by-site models are excluded, not scored.
  assert.equal(coding.records.some(row => row.boardModelId === 'model-hidden'), false);
});

test('cost and speed keep the site coverage/basis so unequal figures cannot be compared', async () => {
  const site = await siteFixture();
  const coding = normalizeCoding(site.coding, { sourceUrl: 'https://example.invalid/data/overview.json' });
  const alpha = coding.records.find(row => row.boardModelId === 'model-alpha' && row.tier === 'high');
  assert.match(alpha.metrics.cost.basis, /^modeldial-estimated-api-cost-usd:estimated:/u);
  assert.equal(alpha.metrics.cost.value, 10.5);
  // Coverage is carried in the reference string, so an estimate is never read as exact.
  assert.match(alpha.metrics.cost.reference, /coverage=estimated/u);
  const maxCost = coding.records.find(row => row.boardModelId === 'model-beta' && row.tier === 'max').metrics.cost;
  assert.match(maxCost.reference, /coverage=complete/u);
  assert.equal(comparability(alpha.metrics.cost, maxCost).comparable, false);
  // Rows with no usable figure stay null instead of becoming 0.
  const low = coding.records.find(row => row.boardModelId === 'model-beta' && row.tier === 'default');
  assert.equal(low.metrics.cost, null);
  assert.equal(low.metrics.speed, null);
  // A speed is only imported when the site marked it measured.
  assert.equal(alpha.metrics.speed.unit, 'tok/s');
  assert.match(alpha.metrics.speed.basis, /^modeldial-fixture_stream_v1$/u);
  assert.equal(coding.records.find(row => row.boardModelId === 'model-beta' && row.tier === 'max').metrics.speed, null, 'an unmeasured speed is not borrowed from an elapsed time');
});

test('writing is per model, eight handbook axes, and a missing sub-score stays null', async () => {
  const site = await siteFixture();
  const writing = normalizeWriting(site.writing, { sourceUrl: 'https://example.invalid/writing-snapshots/current.json' });

  // Eight axes, mapped from the site's own Chinese keys.
  assert.deepEqual(Object.values(WRITING_SUBAXIS_KEYS).sort(), [...WRITING_AXES].sort());
  const writerA = record({ records: writing.records }, 'writing', 'writer-a');
  assert.equal(writerA.tier, null, 'writing has no tier key');
  assert.deepEqual(writerA.axes, { semantic: 78, evidence: 62, intent: 72, rules: 70, expression: 80, style: 76, narrative: 74, completeness: 71 });
  // The board shows one row per model: the higher effort supersedes the lower.
  assert.equal(writing.records.filter(row => row.boardModelId === 'writer-a').length, 1);
  assert.equal(writerA.axes.expression, 80, 'the max row, not the high row, is kept');
  assert.ok(writing.excluded.some(item => item.reason === 'lower-effort-superseded'));
  // A row from another cycle is reported instead of being merged in.
  assert.ok(writing.excluded.some(item => item.reason === 'other-cycle'));
  // Unknown stays unknown.
  const writerB = record({ records: writing.records }, 'writing', 'writer-b');
  assert.equal(writerB.axes.narrative, null);
  // The writing board publishes no cost or speed column.
  assert.deepEqual(writerB.metrics, { cost: null, speed: null });
  // Writing never picks the dispatch effort.
  assert.deepEqual(writing.mapping, []);
  assert.equal(writing.counts.visibleRows, null, 'incomplete publication is not claimed as rendered');
  const alternate = site.writing.rows.find(row => row.model_id === 'writer-a' && row.reasoning_effort === 'high');
  assert.ok(writing.excluded.some(row => row.configurationId === alternate.configuration_id && row.reason === 'lower-effort-superseded'));
});

test('the two normalized boards build a valid snapshot that grants nothing', async () => {
  const site = await siteFixture();
  const coding = normalizeCoding(site.coding, { sourceUrl: 'https://example.invalid/data/overview.json' });
  const writing = normalizeWriting(site.writing, { sourceUrl: 'https://example.invalid/writing-snapshots/current.json' });
  const snapshot = buildSnapshot({ coding, writing });

  assert.equal(validateSnapshot(snapshot).ok, true);
  assert.equal(snapshot.snapshot.synthetic, false);
  assert.equal(snapshot.snapshot.sourceKind, 'read-only-http');
  assert.equal(snapshot.snapshot.redistribution, 'unknown');
  assert.match(snapshot.snapshot.note, /coding=https:\/\/example\.invalid/u);
  // Data never becomes authority.
  assert.equal(snapshot.mapping.authorization, 'data-only');
  assert.deepEqual(snapshot.mapping.records, []);
  // Both boards carry their own provenance for review.
  const report = importReport({ coding, writing });
  assert.equal(report.tracks.coding.counts.imported, 5);
  assert.equal(report.tracks.writing.counts.imported, 2);
  assert.equal(report.tracks.writing.counts.axisCoverage.narrative, 1, 'one writing row has no narrative score, and it stays unknown');});

test('a malformed site payload is refused rather than half-imported', async () => {
  assert.throws(() => normalizeCoding({}, {}), error => error.code === 'invalid-coding-payload');
  assert.throws(() => normalizeCoding({ snapshot: { published_at: '2026-11-24T00:00:00Z', entries: [] } }), { code: 'empty-coding-feed' });
  assert.throws(() => normalizeWriting({ board_id: 'writing', published_at: '2026-11-24T00:00:00Z', rows: [] }), { code: 'empty-writing-feed' });
  assert.throws(() => normalizeCoding({ snapshot: { entries: [] } }, {}), error => error.code === 'missing-timestamp');
  assert.throws(() => normalizeWriting({ board_id: 'coding', rows: [] }, {}), error => error.code === 'invalid-writing-payload');
  assert.throws(() => normalizeWriting({ board_id: 'writing', rows: [] }, {}), error => error.code === 'missing-timestamp');
});

test('sync-site imports both boards and leaves the old snapshot on any failure', async () => {
  const dir = await scratch();
  const target = join(dir, 'site.json');
  const site = await siteFixture();
  const normalize = { CODING_SOURCE_PATH, WRITING_SOURCE_PATH, normalizeCoding, normalizeWriting, buildSnapshot, importReport };

  // Routing by path proves only the two declared endpoints are read.
  const requested = [];
  const ok = async url => {
    requested.push(url);
    const body = url.endsWith(CODING_SOURCE_PATH) ? site.coding : url.endsWith(WRITING_SOURCE_PATH) ? site.writing : null;
    return body === null ? new Response('{}', { status: 404 }) : new Response(JSON.stringify(body), { status: 200 });
  };
  const result = await syncFromSite({ source: 'https://example.invalid/', snapshotPath: target, normalize, httpGet: ok });
  assert.equal(result.ok, true, JSON.stringify(result.detail ?? result.failures ?? result));
  assert.deepEqual(requested.map(url => new URL(url).pathname).sort(), [CODING_SOURCE_PATH, WRITING_SOURCE_PATH].sort());
  const saved = await readSnapshot(target);
  assert.equal(saved.records.length, 7);

  // Writing endpoint failing: nothing is written and the good snapshot survives byte-identical.
  const before = await readFile(target, 'utf8');
  const partial = async url => url.endsWith(CODING_SOURCE_PATH)
    ? new Response(JSON.stringify(site.coding), { status: 200 })
    : new Response('nope', { status: 503 });
  const failed = await syncFromSite({ source: 'https://example.invalid/', snapshotPath: target, normalize, httpGet: partial });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'site-import-incomplete');
  assert.deepEqual(failed.failures.map(item => item.track), ['writing']);
  assert.deepEqual(failed.producedTracks, ['coding'], 'a partial import is reported, never written');
  assert.equal(failed.keptSnapshot, saved.snapshot.id);
  assert.equal(await readFile(target, 'utf8'), before);

  // Unreachable site: the same guarantee, with no fabricated rows.
  const dead = await syncFromSite({ source: 'https://example.invalid/', snapshotPath: target, normalize, httpGet: async () => { throw new Error('ECONNREFUSED'); } });
  assert.equal(dead.ok, false);
  assert.equal(dead.code, 'site-import-incomplete');
  assert.equal(await readFile(target, 'utf8'), before);

  // A single-track import still writes only that track.
  const onlyWriting = join(dir, 'writing.json');
  const writingOnly = await syncFromSite({ source: 'https://example.invalid/', snapshotPath: onlyWriting, track: 'writing', normalize, httpGet: ok });
  assert.equal(writingOnly.ok, true);
  assert.deepEqual(Object.keys(writingOnly.report.tracks), ['writing']);
  assert.equal((await readSnapshot(onlyWriting)).records.every(row => row.track === 'writing'), true);
});
