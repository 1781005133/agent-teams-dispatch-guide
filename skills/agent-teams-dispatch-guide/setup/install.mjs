import { spawnSync } from 'node:child_process';
import { copyFileSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const name = 'agent-teams-dispatch-guide';
const source = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const rootEntries = ['LICENSE', 'SKILL.md', 'README.md', 'score.mjs', 'score-personalized.mjs', 'data', 'references', 'setup', 'validation'];

function fail(code, message) { throw Object.assign(new Error(message), { code }); }
function entry(path) {
  try { return lstatSync(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
}
function checkedDir(path, missing = false) {
  const stat = entry(path);
  if (!stat && missing) return false;
  if (!stat?.isDirectory() || stat.isSymbolicLink()) fail('invalid-directory', `Not a directory or is a link: ${path}`);
  return true;
}
function absolute(path) {
  if (!path || !isAbsolute(path)) fail('absolute-path-required', 'Use an explicit absolute path confirmed for the intended workspace.');
  return path;
}
function destinations(mode, path) {
  if (mode === '--skills-dir') {
    checkedDir(absolute(path));
    const skillsDir = realpathSync(path);
    return { skillsDir, target: join(skillsDir, name), parents: [] };
  }
  checkedDir(absolute(path));
  const cwd = realpathSync(path);
  let root = cwd;
  for (let p = cwd; ; p = dirname(p)) {
    if (entry(join(p, '.git'))) { root = p; break; }
    if (dirname(p) === p) break;
  }
  const dshDir = join(root, '.dsh');
  const skillsDir = join(dshDir, 'skills');
  checkedDir(dshDir, true);
  checkedDir(skillsDir, true);
  return { projectRoot: root, skillsDir, target: join(skillsDir, name), parents: [dshDir, skillsDir] };
}
function sourceFiles() {
  const paths = [];
  function walk(path) {
    const stat = entry(path);
    if (stat?.isSymbolicLink()) fail('invalid-bundle', `Bundle contains a link: ${relative(source, path)}`);
    if (stat?.isDirectory()) {
      for (const child of readdirSync(path).sort()) {
        if (child.startsWith('.')) fail('invalid-bundle', 'Bundle contains hidden entries; use a fresh extraction.');
        walk(join(path, child));
      }
    } else if (stat?.isFile() && (relative(source, path) === 'LICENSE' || /\.(?:mjs|md|json)$/u.test(path))) paths.push(relative(source, path));
    else fail('invalid-bundle', `Missing or unexpected bundle entry: ${relative(source, path)}`);
  }
  const unexpected = readdirSync(source).filter(x => !rootEntries.includes(x) &&
    !(entry(join(source, x))?.isDirectory() && readdirSync(join(source, x)).length === 0));
  if (unexpected.length) {
    fail('invalid-bundle', 'Unexpected top-level entries; use a fresh extraction and keep personal files outside the Skill.');
  }
  for (const p of rootEntries) walk(join(source, p));
  return paths;
}
function run(args) {
  const result = spawnSync(process.execPath, args, { cwd: source, encoding: 'utf8', timeout: 20000, maxBuffer: 1024 * 1024 });
  if (result.error || result.status !== 0) fail('offline-verification-failed', `${args[0]}: ${result.error?.message ?? (result.stderr || result.stdout).trim().slice(-1200)}`);
  return result.stdout;
}
function preflight() {
  const files = sourceFiles();
  run(['validation/verify.mjs']);
  const preview = JSON.parse(run(['setup/cli.mjs', 'score-preview', 'setup/example.json', 'data/catalog.fixture.json']));
  if (preview.preview?.status !== 'advice-only' || preview.ranking?.snapshot?.synthetic !== true) {
    fail('offline-verification-failed', 'The synthetic demo must stay advice-only.');
  }
  return files;
}
function main(argv) {
  const [command, mode, path] = argv;
  if (!['check', 'install'].includes(command) || !([1, 3].includes(argv.length)) ||
      (argv.length === 3 && !['--dsh-cwd', '--skills-dir'].includes(mode)) || (command === 'install' && !mode)) {
    fail('usage', 'node setup/install.mjs check [--dsh-cwd <absolute-cwd> | --skills-dir <absolute-skills-dir>] ; install requires one of the two targets');
  }
  if (Number(process.versions.node.split('.')[0]) < 24) fail('node-version', 'Node.js 24 or newer is required.');
  const destination = mode ? destinations(mode, path) : null;
  if (destination && (entry(destination.target) || entry(join(destination.skillsDir, `${name}.md`)))) {
    fail('target-exists', `A Skill already exists at ${destination.target} or as a flat file in ${destination.skillsDir}; nothing was replaced.`);
  }
  const files = preflight();
  const result = { ok: true, status: command === 'check' ? 'checked' : 'installed-on-disk', name,
    ...(destination ? { target: destination.target, ...(destination.projectRoot ? { projectRoot: destination.projectRoot } : {}) } : {}),
    offline: 'passed', discovery: 'unverified', dispatch: 'unverified' };
  if (command === 'check') return result;
  for (const dir of destination.parents) if (!checkedDir(dir, true)) mkdirSync(dir);
  mkdirSync(destination.target); // Exclusive: never overwrite a previous install.
  try {
    // Publish the discovery file last, after every supporting file is in place.
    for (const file of [...files.filter(p => p !== 'SKILL.md'), 'SKILL.md']) {
      const to = join(destination.target, file);
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(join(source, file), to);
    }
  } catch (error) {
    rmSync(destination.target, { recursive: true, force: true });
    throw error;
  }
  return result;
}

try { console.log(JSON.stringify(main(process.argv.slice(2)))); }
catch (error) { console.log(JSON.stringify({ ok: false, code: error.code ?? 'install-error', message: error.message })); process.exitCode = 1; }
