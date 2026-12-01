import {AUTO_EFFORTS, effortId, normalizeProfile, routeId, routeIndex, tupleKey} from './profile.mjs';

const CHANNELS = ['ordinary', 'team'];
const ROUTE_FIELDS = ['provider', 'model', 'reasoning_effort'];
const ORDINARY_EFFORTS = ['low', 'medium', 'high', 'xhigh']; // Candidate scope, not a general DSH enum.
const matches = (lock, route, effort) => !lock || ((lock.route === undefined || lock.route === route) && (lock.effort === undefined || lock.effort === effort));
const fields = (have, required) => Array.isArray(have) && required.every(field => have.includes(field));
const effortList = channel => channel === 'ordinary' ? 'ordinaryEfforts' : 'teamEfforts';
const asFlag = value => value === true ? 'confirmed' : value === false ? 'off' : 'unknown';

function checkChannel(channel) {
  if (!CHANNELS.includes(channel)) throw new Error('Expected an ordinary or team channel');
}

export function checkHost(host, channel, {auto = false} = {}) {
  checkChannel(channel);
  const routes = routeIndex(host);
  const info = host[channel] ?? {};
  const named = {
    dsh:host.platform === undefined ? undefined : host.platform === 'dsh',
    currentSession:host.currentSession,
    toolsPermitted:info.toolsPermitted,
    locksChecked:info.locksChecked,
    ...(channel === 'ordinary' ? {
      spawn:info.backend === undefined ? undefined : info.backend === 'spawn',
      modelSelectionSettings:info.modelSelectionSettings,
      sessionPolicyEnabled:info.sessionPolicyEnabled,
      listSubagentModels:info.listSubagentModels,
      delegationDepthAvailable:info.delegationDepthAvailable,
      subagentFields:info.toolFields === undefined ? undefined : fields(info.toolFields, ROUTE_FIELDS)
    } : {
      nativeStandardPlan:info.nativeStandardPlan,
      humanApproval:info.humanApproval,
      stagedCreateFields:info.createFields === undefined || info.approvalValues === undefined ? undefined : fields(info.createFields,['name','plan','approval']) && fields(info.approvalValues,['required']),
      memberFields:info.memberFields === undefined ? undefined : fields(info.memberFields, ['name', ...ROUTE_FIELDS]),
      taskFields:info.taskFields === undefined ? undefined : fields(info.taskFields, ['id', 'subject', 'assignee', 'description']),
      ...(auto ? {
        taskEffortEnabled:info.taskEffortEnabled,
        autoModeSupported:info.autoModeSupported,
        effortAssessment:info.assessmentFields === undefined ? undefined : fields(info.assessmentFields, ['level','reason','verification','rework']) && fields(info.taskFields, ['effort_assessment'])
      } : {})
    }),
    exactRoutes:routes.size !== 0 && [...routes.values()].some(r => r[effortList(channel)]?.length > 0)
  };
  const checks = Object.entries(named).map(([item, value]) => ({item, state:asFlag(value)}));
  return {channel, mode:checks.every(c => c.state === 'confirmed') ? 'fields-ready' : 'advice-only', checks};
}

// Evidence inputs are manually reduced from the current session. No credentials, profile files or provider API.
export function rankingInput({host, profile, channel, mappings = {}, task, consent}) {
  checkChannel(channel);
  if (!['coding','writing','mixed'].includes(task?.kind)) throw new Error('Expected a coding, writing or mixed task');
  const configured = normalizeProfile(profile);
  const routes = routeIndex(host);
  const candidates = [];
  const hasFixed = !!(task.fixed?.route || task.fixed?.effort);
  const hostLock = host[channel]?.pinned;
  const lockActive = !!(hostLock?.route || hostLock?.effort);
  const taskFields = ['kind','weights','writingTemplate','gates','fixed','restore','speedTargetMs'];
  for (const personal of configured.routes) {
    const route = routeId(personal);
    const known = routes.get(route);
    const compatible = known?.[effortList(channel)];
    for (const effort of personal.efforts) {
      const key = tupleKey(route, effort);
      const fixture = Object.hasOwn(mappings, key) ? mappings[key] : {};
      const text = task.kind === 'writing';
      // If text has no prechosen difficulty effort, keep it visible as pending, not automatically ranked.
      const decidedTextEffort = task.fixed?.effort ?? hostLock?.effort ?? task.writingEffortByRoute?.[route] ?? task.writingEffort;
      const eligible = (channel === 'ordinary' && !ORDINARY_EFFORTS.includes(effort)) ||
        compatible?.includes(effort) === false || !matches(task.fixed, route, effort) || !matches(hostLock, route, effort) ||
        (text && decidedTextEffort !== undefined && decidedTextEffort !== effort) || fixture.taskEligible === false ? false :
        compatible?.includes(effort) && (!text || decidedTextEffort === effort) && fixture.taskEligible === true ? true : null;
      // This receipt is a fact reported by the caller for one ordinary task, not granted here.
      const approved = channel === 'ordinary' && personal.policy === 'confirm' && typeof task.id === 'string' && task.id.length > 0 &&
        consent?.taskId === task.id && consent?.key === key && consent?.granted === true;
      candidates.push({route, effort, eligible, policy:personal.policy, mapping:fixture.mapping ?? {},
        ...(fixture.metrics ? {metrics:fixture.metrics} : {}),
        ...((hasFixed || lockActive) && matches(task.fixed, route, effort) && matches(hostLock, route, effort) ? {protected:true} : {}),
        ...(approved ? {approved:true} : {})});
    }
  }
  return {...Object.fromEntries(taskFields.filter(k => task[k] !== undefined).map(k => [k,task[k]])),
    candidates, preference:configured.preference, ...(configured.budget ? {budget:configured.budget} : {})};
}

const nonempty = s => typeof s === 'string' && s.trim().length > 0;
function oneLine(s) {
  if (!nonempty(s) || /[\r\n]/u.test(s) || s.length > 180) throw new Error('A short single-line reason is required for each team task');
  return s.trim();
}

/** The optional plugin owns resolution, not this adapter. An Auto proposal is never a resolution claim. */
export function previewDispatch(input) {
  const {host, profile, channel, task, ranking, plan} = input;
  const auto = channel === 'team' && plan?.auto === true;
  const checks = checkHost(host, channel, {auto});
  const index = routeIndex(host);
  const computed = rankingInput(input);
  const candidateByKey = new Map(computed.candidates.map(c => [tupleKey(c.route, c.effort), c]));
  const usable = r => {
    if (!r || typeof r.route !== 'string' || typeof r.effort !== 'string') return undefined;
    const c = candidateByKey.get(tupleKey(r.route,r.effort));
    if (c?.eligible !== true || c.policy === 'disabled') return undefined;
    const b = computed.budget;
    const cost = c.metrics?.cost;
    if (b && (!cost || !Number.isFinite(cost.value) || cost.value < 0 || cost.value > b.max ||
        !['group','basis','unit'].every(k => b[k] === cost[k]))) return undefined;
    return c;
  };
  const exception = (ranking?.permission?.candidates ?? []).map(usable).filter(c => c?.policy === 'confirm' && !c.approved);
  const selected = usable(ranking?.selected);
  const exceptionChoice = channel === 'team' && !selected ? exception.find(c => tupleKey(c.route,c.effort) === plan?.exceptionKey) : undefined;
  const choice = selected ?? exceptionChoice;
  const advice = (reason, recommendation) => ({status:'advice-only', checks, reason, ...(recommendation ? {recommendation} : {})});
  const resultChoice = c => ({route:c.route, effort:c.effort});
  if (task.started !== false) return advice(task.started === true ? 'task-already-started' : 'task-start-state-unconfirmed');
  if (channel === 'team' && plan?.phase !== 'new' && plan?.phase !== 'staged') return advice('only-new-or-staged-standard-plans');
  if (checks.mode !== 'fields-ready') return advice('host-check-failed', choice && resultChoice(choice));
  if (ranking?.snapshot?.synthetic !== false) return advice('score-source-not-live-data', choice && resultChoice(choice));
  if (!nonempty(task.id)) return advice('task-id-required', choice && resultChoice(choice));
  if (!choice) {
    if (!exception.length) return advice('no-ranked-eligible-choice');
    return {status:channel === 'ordinary' ? 'expense-confirmation' : 'team-exception-needs-nomination', checks,
      candidates:exception.map(resultChoice)};
  }
  const key = tupleKey(choice.route, choice.effort);
  if (choice.policy === 'confirm' && !choice.approved && choice !== exceptionChoice) return advice('expense-not-approved', resultChoice(choice));
  const row = index.get(choice.route);
  const requested = {provider:row.provider, model:row.model, reasoning_effort:choice.effort};
  const expected = {taskId:task.id, ...requested};
  if (channel === 'ordinary') {
    const lock = host.ordinary?.pinned;
    if (lock?.route || lock?.effort) {
      const effective = host.ordinary.effective;
      if (effective?.route !== choice.route || effective?.effort !== choice.effort) return advice('host-lock-effective-tuple-unconfirmed', resultChoice(choice));
      return {status:'ready-inherit-lock', checks, tool:'subagent', fields:{}, expected, record:{key, decision:ranking.decision}};
    }
    return {status:'ready', checks, tool:'subagent', fields:requested, expected, record:{key, decision:ranking.decision}};
  }
  if (!nonempty(plan.member) || !nonempty(plan.subject)) throw new Error('Plan member and task subject are required');
  const priceNote = exceptionChoice ? '；本单仅随本计划审批费用例外' : '';
  const sentence = `派单理由：${choice.route} · ${choice.effort} — ${oneLine(plan.reason)}${priceNote}。`;
  const taskFields = {id:task.id, subject:plan.subject, assignee:plan.member,
    description:[plan.description, sentence].filter(nonempty).join('\n\n')};
  if (auto) {
    if (!AUTO_EFFORTS.includes(choice.effort)) return advice('auto-ceiling-high', resultChoice(choice));
    if (task.fixed?.effort !== undefined || host.team?.pinned?.effort !== undefined) return advice('auto-would-replace-lock', resultChoice(choice));
    if (!row.autoEfforts?.includes(choice.effort)) return advice('auto-route-effort-unconfirmed', resultChoice(choice));
    // A fee exception purchases an exact tuple; Auto is intentionally not offered for it.
    if (exceptionChoice) return advice('expense-exception-needs-fixed-effort', resultChoice(choice));
    if (!['mechanical','partial','manual'].includes(plan.verification) || !['local','downstream','critical'].includes(plan.rework)) throw new Error('Supply native verification/rework enum values for Auto');
    requested.reasoning_effort = 'auto';
    taskFields.effort_assessment = {level:choice.effort, reason:oneLine(plan.reason), verification:plan.verification, rework:plan.rework};
  }
  return {status:'stage-only', checks, ...(plan.phase === 'new' ? {tool:'agent_teams_create', createFields:{approval:'required'}} : {}),
    approval:'native-human-once', feeException:!!exceptionChoice, reason:sentence,
    memberFields:{name:plan.member,...requested}, taskFields, expected};
}

/** Compare a fresh visible native card/result against the tuple: never approve, restart or retry. */
export function compareVisibleRoute(preview, visible) {
  const e = preview?.expected;
  if (!e || !visible || visible.taskId !== e.taskId || !ROUTE_FIELDS.every(f => nonempty(visible[f]))) return {status:'unverified'};
  return ROUTE_FIELDS.every(f => visible[f] === e[f]) ? {status:'match'} :
    {status:'mismatch', expected:e, actual:{taskId:visible.taskId,...Object.fromEntries(ROUTE_FIELDS.map(f => [f,visible[f]]))}};
}
