import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const skill = fileURLToPath(new URL('../', import.meta.url));
const name = 'agent-teams-dispatch-guide';
function stage(t) {
  const root = mkdtempSync(join(tmpdir(), 'dispatch-skill-install-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
function run(script, args, cwd = skill) {
  const r = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', timeout: 30000 });
  assert.ifError(r.error);
  assert(r.stdout.trim(), r.stderr);
  return { exit: r.status, json: JSON.parse(r.stdout) };
}
const installer = (...args) => run('setup/install.mjs', args);

test('installer preflights without a target and makes no host claims', () => {
  const { exit, json } = installer('check');
  assert.equal(exit, 0);
  assert.deepEqual(json, { ok: true, status: 'checked', name, offline: 'passed', discovery: 'unverified', dispatch: 'unverified' });
  assert.equal(installer('install').json.code, 'usage');
  assert.equal(installer('install', '--dsh-cwd', 'relative').json.code, 'absolute-path-required');
});

test('DSH target uses nearest project root and preserves an existing Skill', t => {
  const root = stage(t);
  mkdirSync(join(root, '.git'));
  const cwd = join(root, 'sub dir');
  mkdirSync(cwd);
  const check = installer('check', '--dsh-cwd', cwd);
  assert.equal(check.exit, 0);
  const { target, projectRoot } = check.json;
  assert.equal(target, join(projectRoot, '.dsh', 'skills', name));
  assert.equal(existsSync(join(projectRoot, '.dsh')), false);
  const installed = installer('install', '--dsh-cwd', cwd);
  assert.equal(installed.exit, 0);
  assert.equal(installed.json.status, 'installed-on-disk');
  const preview = run('setup/cli.mjs', ['score-preview', 'setup/example.json', 'data/catalog.fixture.json'], target);
  assert.equal(preview.json.preview.status, 'advice-only');
  assert.equal(existsSync(join(target, 'setup', 'INSTALL-AI.md')), true);
  assert.deepEqual(readFileSync(join(target, 'LICENSE')), readFileSync(join(skill, 'LICENSE')));
  const sentinel = join(target, 'keep.txt');
  writeFileSync(sentinel, 'keep');
  const exists = installer('install', '--dsh-cwd', cwd);
  assert.equal(exists.exit, 1);
  assert.equal(exists.json.code, 'target-exists');
  assert.equal(readFileSync(sentinel, 'utf8'), 'keep');
});

test('custom discovery root is explicit and a flat Skill makes install stop', t => {
  const root = stage(t);
  const missing = join(root, 'not-discovered');
  assert.equal(installer('install', '--skills-dir', missing).json.code, 'invalid-directory');
  const flat = join(root, `${name}.md`);
  writeFileSync(flat, 'existing');
  const result = installer('install', '--skills-dir', root);
  assert.equal(result.exit, 1);
  assert.equal(result.json.code, 'target-exists');
  assert.equal(readFileSync(flat, 'utf8'), 'existing');
  assert.equal(existsSync(join(root, name)), false);
  rmSync(flat);
  assert.equal(installer('install', '--skills-dir', root).json.status, 'installed-on-disk');
  assert.equal(existsSync(join(root, name, 'SKILL.md')), true);
});
