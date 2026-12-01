import assert from 'node:assert/strict';
import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { axes, snapshot } from '../score.mjs';
import { AUTO_EFFORTS } from '../setup/profile.mjs';

const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const paths = ['SKILL.md', 'references/calculator.md', 'references/model-data.md', 'references/evidence.md',
  'references/weighted-routing.md', 'setup/README.md', 'data/coverage.md', 'README.md', 'setup/INSTALL-AI.md'];
const docs = new Map(await Promise.all(paths.map(async p => [p, await readFile(resolve(root, p), 'utf8')])));
const skill = docs.get('SKILL.md');
const calculator = docs.get('references/calculator.md');
const setup = docs.get('setup/README.md');
const coverage = docs.get('data/coverage.md');

function check(file, patterns) {
  for (const [rule, pattern] of Object.entries(patterns))
    assert(pattern.test(docs.get(file)), `${file}: missing or inconsistent ${rule}`);
}

assert.match(skill, /^---\r?\nname: agent-teams-dispatch-guide\r?\ndescription: [^\r\n]+\r?\n---/u);
// The six canned scenes were replaced by a task-specific flow, not by a change in dispatch boundaries.
check('SKILL.md', {
  'both setup and per-task entry sections': /^## 首次配置[^\r\n]*[\s\S]*^## 每单流程/mu,
  'hard acceptance before preferences': /先[^。\n]*硬验收[^。\n]*(?:再|后)[^。\n]*(?:质量|成本|速度)/u,
  'three task kinds': /编程、中文文本及混合任务/u,
  'old six-axis coding entry': /六维编程[^\n]*\]\(references\/calculator\.md\)/u,
  'writing model-only scoring and separate effort': /中文文本[^。\n]*只[^。\n]*模型[^。\n]*(?:另[^。\n]*档位|不[^。\n]*升档[^。\n]*分)/u,
  'precheck only without dispatch when not authorized': /`advice-only`[^\n]*(?:不把建议[^\n]*执行|不启动成员)/u,
  'ordinary host boundary': /`ready`\s*\/\s*`ready-inherit-lock`[^\n]*`provider`[^\n]*`model`[^\n]*`reasoning_effort`/u,
  'team staging and human approval': /`stage-only`[^\n]*(?:人工批准|人审)[^\n]*`approval:\s*"required"`/u,
  'setup entry and personal outputs': /node\s+(?:\.\/)?setup\/cli\.mjs\s+init\b[^\n]*`profile\.json`[^\n]*`manual\.md`/u,
  'current host check': /node\s+(?:\.\/)?setup\/cli\.mjs\s+check\b/u,
  'offline score preview': /node\s+(?:\.\/)?setup\/cli\.mjs\s+score-preview\s+<input\.json>\s+<snapshot\.json>/u,
});
const nativeAuto = skill.match(/\bAuto\b[^。\n]*(?:范围|限于)\s*`([a-z]+(?:\s*\/\s*[a-z]+)*)`/u);
assert(nativeAuto, 'SKILL.md: Auto effort range must be stated explicitly');
assert.deepEqual(nativeAuto[1].split(/\s*\/\s*/u), ['low', 'medium', 'high'], 'SKILL.md: task Auto must end at high');
assert.deepEqual(AUTO_EFFORTS, ['low', 'medium', 'high'], 'setup/profile.mjs: runtime Auto must end at high');
check('setup/README.md', {
  'manual regeneration CLI': /node\s+(?:\.\/)?setup\/cli\.mjs\s+manual\s+<profile\.json>/u,
  'unauthorized ordinary route stays advisory': /未经授权[^。\n]*(?:只给建议|仅建议)/u,
  'unconfirmed status does not dispatch': /(?:其他状态不派发|未满足[^。\n]*仅建议)/u,
});
check('references/calculator.md', {
  'original score CLI with JSON stdin': /`node\s+(?:\.\/)?score\.mjs`[^\n]*标准输入[^\n]*JSON/u,
  'local model-data flag': /`node\s+(?:\.\/)?score\.mjs\s+--model-data\s+</u,
  'catalog flag': /`node\s+(?:\.\/)?score\.mjs\s+--catalog\s+</u,
});
for (const axis of axes) assert(calculator.includes(`\`${axis}\``), `references/calculator.md: missing original axis ${axis}`);
check('data/coverage.md', {
  'versioned snapshots and data-only authorization': /schemaVersion[^\n]*snapshot[^\n]*data-only/u,
  'writing tiers not scored': /`tierIsKey\s*:\s*false`[^\n]*档位不作键/u,
  'offline validate entry': /node\s+(?:\.\/)?data\/catalog\.mjs\s+validate\s+data\/catalog\.fixture\.json/u,
  'offline coverage report entry': /node\s+(?:\.\/)?data\/catalog\.mjs\s+report\s+data\/catalog\.fixture\.json/u,
});
const policy = JSON.parse(await readFile(resolve(root, 'references/writing-policy.json'), 'utf8'));
assert.equal(policy.compareWritingByEffort, false, 'writing-policy.json: effort must not change writing quality');

assert.equal(snapshot, null, 'Public builds must not supply a bundled benchmark');
check('references/weighted-routing.md', {
  'public scoring uses local evidence': /不内置[^。\n]*真实模型分数/u,
});

assert(setup.includes('`score-preview`') && coverage.includes('snapshot'), 'Setup and catalog entry documentation is incomplete');
function insideRoot(destination) {
  const path = relative(root, destination);
  return path && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}
async function assertLocalFile(destination, label) {
  assert(insideRoot(destination), `${label} escapes the standalone skill`);
  assert((await stat(destination)).isFile(), `${label} is not a regular file`);
  assert(insideRoot(await realpath(destination)), `${label} points outside the standalone skill`);
}
for (const p of ['score.mjs', 'setup/cli.mjs', 'data/catalog.mjs', 'setup/install.mjs']) await assertLocalFile(resolve(root, p), p);
check('setup/INSTALL-AI.md', {
  'explicit installer destinations': /install --dsh-cwd[\s\S]*install --skills-dir/u,
  'disk install is not discovery': /`installed-on-disk`[^。\n]*(?:文件|落盘)[^\n]*`unverified`/u,
});
const requiredLinks = new Map([
  ['README.md', ['setup/INSTALL-AI.md', 'LICENSE']],
  ['setup/INSTALL-AI.md', ['example.json', 'README.md']],
  ['SKILL.md', ['setup/README.md', 'references/calculator.md']],
  ['references/calculator.md', ['../SKILL.md', 'weighted-routing.md', 'evidence.md', 'model-data.md', 'writing-policy.json']],
  ['setup/README.md', ['example.json']],
  ['data/coverage.md', ['../SKILL.md', 'catalog.schema.json', 'catalog.fixture.json']],
]);
let links = 0;
for (const [src, body] of docs) {
  const localTargets = new Set();
  for (const [, raw] of body.matchAll(/\]\(([^)]+)\)/gu)) {
    const target = raw.trim().replace(/^<(.+)>$/u, '$1');
    if (/^https?:\/\//iu.test(target) || target.startsWith('#')) continue;
    const destination = resolve(root, dirname(src), target.split('#', 1)[0]);
    await assertLocalFile(destination, `${src} -> ${target}`);
    localTargets.add(target.split('#', 1)[0]);
    links++;
  }
  for (const required of requiredLinks.get(src) ?? [])
    assert(localTargets.has(required), `${src}: missing local link to ${required}`);
}
console.log(`PASS: standalone Skill frontmatter, personal setup and data entrypoints, dispatch boundaries, legacy six-axis input with local evidence, ${links} local links.`);
