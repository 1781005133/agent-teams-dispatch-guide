// Personal selections are local user data; benchmark synchronization never reads or writes them.
export const AUTO_EFFORTS = Object.freeze(['low', 'medium', 'high']);
export const PREFERENCES = Object.freeze(['economy', 'balanced', 'speed']);
export const POLICIES = Object.freeze(['routine', 'confirm', 'disabled']);
const GROUPS = ['routine', 'flagship'];
const WORD = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/u;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9_./:@-]{0,159}$/u;

export function token(value, label) {
  if (typeof value !== 'string' || !WORD.test(value)) throw new Error(`Invalid ${label}`);
  return value;
}

export function routeId({provider, model}) {
  token(provider, 'provider id');
  if (typeof model !== 'string' || !MODEL.test(model)) throw new Error('Invalid model id');
  return `${provider}/${model}`;
}

export function effortId(value) {
  token(value, 'effort id');
  if (value === 'auto' || value === 'default' || value.includes(':')) throw new Error('Expected an exact effort id, not a mode');
  return value;
}

export function tupleKey(route, effort) {
  return `${route}:${effortId(effort)}`;
}

export function routeIndex(host) {
  if (!Array.isArray(host?.routes)) throw new Error('host.routes must be a route array (use [] if unknown)');
  const index = new Map();
  for (const item of host.routes) {
    const route = routeId(item);
    if (index.has(route)) throw new Error(`Duplicate host route: ${route}`);
    for (const name of ['ordinaryEfforts', 'teamEfforts', 'autoEfforts']) {
      if (item[name] !== undefined) {
        if (!Array.isArray(item[name])) throw new Error(`Expected ${name} array`);
        item[name].forEach(effortId);
      }
    }
    index.set(route, item);
  }
  return index;
}

export function normalizeProfile({version, routes, preference, budget, sourceVersion}) {
  if (version !== 1) throw new Error('Expected personal configuration version 1');
  if (!PREFERENCES.includes(preference)) throw new Error('Invalid personal speed/cost preference');
  if (!Array.isArray(routes)) throw new Error('profile.routes must be an array');
  const seen = new Set();
  const result = {version, preference, routes: routes.map(item => {
    const route = routeId(item);
    if (!GROUPS.includes(item.group) || !POLICIES.includes(item.policy)) throw new Error(`Invalid group/policy for ${route}`);
    if (!Array.isArray(item.efforts) || item.efforts.length === 0) throw new Error(`Choose exact efforts for ${route}`);
    const efforts = item.efforts.map(effortId);
    for (const effort of efforts) {
      const key = tupleKey(route, effort);
      if (seen.has(key)) throw new Error(`Duplicate personal route + effort: ${key}`);
      seen.add(key);
    }
    return {provider:item.provider, model:item.model, efforts, group:item.group, policy:item.policy};
  })};
  if (sourceVersion !== undefined) result.sourceVersion = token(sourceVersion, 'setup source version');
  if (budget !== undefined) {
    if (!Number.isFinite(budget.max) || budget.max < 0) throw new Error('Invalid hard budget max');
    result.budget = {max:budget.max, group:token(budget.group, 'cost group'), basis:token(budget.basis, 'cost basis'), unit:token(budget.unit, 'cost unit')};
  }
  return result;
}

export function createPersonalProfile(choices, host) {
  const profile = normalizeProfile(choices);
  const routes = routeIndex(host);
  for (const row of profile.routes) {
    const key = routeId(row);
    const known = routes.get(key);
    const allowed = new Set([...(known?.ordinaryEfforts ?? []), ...(known?.teamEfforts ?? [])]);
    for (const effort of row.efforts) if (!allowed.has(effort)) throw new Error(`Not confirmed by host: ${tupleKey(key, effort)}`);
  }
  return profile;
}

export function renderManual(choices) {
  const profile = normalizeProfile(choices);
  const label = {routine:'常用', confirm:'需确认', disabled:'禁用'};
  const tier = {routine:'日常', flagship:'旗舰'};
  const preference = {economy:'省钱', balanced:'均衡', speed:'优先速度'};
  return [
    '# 我的派单手册', '', `- 偏好：${preference[profile.preference]}，只在过硬门之后起作用。`,
    profile.budget ? `- 硬预算：≤ ${profile.budget.max} ${profile.budget.unit}（${profile.budget.group} / ${profile.budget.basis}）；缺同口径宿主费用时不派。` : '- 未设硬预算；需确认路线仍不能静默使用。',
    ...(profile.sourceVersion ? [`- 配置时参考数据版本：${profile.sourceVersion}。`] : []), '',
    ...profile.routes.map(row => `- ${tier[row.group]} · ${label[row.policy]}：\`${routeId(row)}\` · ${row.efforts.join(' / ')}`),
    ...(profile.routes.length ? [] : ['- 尚未选择任何路线：仅建议。']), '',
    '先定本单硬验收，再看编程、中文文本或混合分项；文字档位由难度和宿主决定，不改变文风得分。剪枝只收起本单候选，可恢复。',
    '普通委派在授权范围内直传字段，只有费用例外另问；团队每单一句理由，在同一次原生审批中核对含费用例外的安排。锁档优先，不改已开始任务。',
    '每次核对当前宿主；无精确权限或字段时只给建议。重新同步榜单不改我的设置；修改个人配置后可单独再生本手册。', ''
  ].join('\n');
}
