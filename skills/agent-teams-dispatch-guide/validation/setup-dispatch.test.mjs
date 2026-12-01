import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createPersonalProfile, renderManual} from '../setup/profile.mjs';
import {checkHost, compareVisibleRoute, previewDispatch, rankingInput} from '../setup/dsh.mjs';

const cli = fileURLToPath(new URL('../setup/cli.mjs', import.meta.url));
const example = fileURLToPath(new URL('../setup/example.json', import.meta.url));
const snapshotFile = fileURLToPath(new URL('../data/catalog.fixture.json', import.meta.url));

test('score-preview consumes the shared synthetic catalog and never emits dispatch fields', () => {
  const result = spawnSync(process.execPath,[cli,'score-preview',example,snapshotFile],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const {ranking,preview} = JSON.parse(result.stdout);
  assert.equal(ranking.snapshot.synthetic,true);
  assert.equal(ranking.selected.effort,'medium');
  assert.equal(ranking.selected.evidence.writing.measuredEffort,null);
  assert.equal(preview.status,'advice-only');
  assert(!preview.fields);
});
const route = 'fixture/project/model';
const fRoute = 'fixture/flagship';
const t = (route, effort = 'high') => ({route, effort});
const high = t(route);
const flagship = t(fRoute);
const snapshot = {synthetic:false}; // Simulates policy input only; there is no real benchmark or host execution here.
const rank = (selected, permission) => ({snapshot, decision:selected ? 'advisory' : 'permission-required', selected, permission});
const make = (channel = 'ordinary') => ({
  channel,
  host:{platform:'dsh',currentSession:true,
    routes:[
      {provider:'fixture',model:'project/model',ordinaryEfforts:['medium','high','max'],teamEfforts:['medium','high','max'],autoEfforts:['medium','high']},
      {provider:'fixture',model:'flagship',ordinaryEfforts:['high'],teamEfforts:['high']}
    ],
    ordinary:{backend:'spawn',toolsPermitted:true,locksChecked:true,modelSelectionSettings:true,
      sessionPolicyEnabled:true,listSubagentModels:true,delegationDepthAvailable:true,toolFields:['provider','model','reasoning_effort']},
    team:{toolsPermitted:true,locksChecked:true,nativeStandardPlan:true,humanApproval:true,
      createFields:['name','plan','approval'],approvalValues:['required','automatic'],memberFields:['name','provider','model','reasoning_effort'],
      taskFields:['id','subject','description','assignee','effort_assessment'],taskEffortEnabled:true,autoModeSupported:true,
      assessmentFields:['level','reason','verification','rework']}
  },
  profile:{version:1,preference:'economy',sourceVersion:'sample-1',routes:[
    {provider:'fixture',model:'project/model',efforts:['high','max'],group:'routine',policy:'routine'},
    {provider:'fixture',model:'project/model',efforts:['medium'],group:'routine',policy:'disabled'},
    {provider:'fixture',model:'flagship',efforts:['high'],group:'flagship',policy:'confirm'}
  ]},
  task:{id:'t-1',kind:'coding',weights:{'coding.aesthetic':100},started:false},
  plan:{phase:'new',member:'maker',subject:'实现功能',description:'输出验收截图。',reason:'视觉验收为主，所选档位通过门槛',verification:'manual',rework:'local'},
  mappings:Object.fromEntries([high, flagship, t(route,'max'), t(route,'medium')].map(({route,effort})=>[`${route}:${effort}`, {
    taskEligible:true,mapping:{coding:{modelId:'fixture-coding',effort},writing:{modelId:'fixture-writing'}}
  }])),
  ranking:rank(high)
});

test('selects only exact confirmed tuples; settings and concise manual exclude arbitrary metadata', () => {
  const {profile,host} = make();
  const p = createPersonalProfile({...profile,apiKey:'not-saved'},host);
  assert.deepEqual(p,profile);
  assert.match(renderManual(p),/省钱[\s\S]+日常 · 常用[\s\S]+日常 · 禁用[\s\S]+旗舰 · 需确认/);
  profile.routes[0].efforts.push('xhigh');
  assert.throws(()=>createPersonalProfile(profile,host),/Not confirmed by host/);
  profile.routes[0].efforts.pop();
  profile.routes[0].efforts.push('high');
  assert.throws(()=>createPersonalProfile(profile,host),/Duplicate personal/);
});

test('local initialization creates separate files once; score input and regeneration never overwrite', () => {
  const root = mkdtempSync(join(tmpdir(),'dispatch-setup-'));
  const dir = join(root,'personal');
  try {
    const run = (...args) => spawnSync(process.execPath,[cli,...args],{encoding:'utf8'});
    assert.equal(run('init',example,dir).status,0);
    const profilePath = join(dir,'profile.json');
    const manualPath = join(dir,'manual.md');
    const initial = readFileSync(profilePath,'utf8');
    assert.equal(run('init',example,dir).status,1);
    assert.equal(run('manual',profilePath).stdout,readFileSync(manualPath,'utf8'));
    assert.equal(run('check',example).status,0);
    assert.equal(run('rank-input',example).status,0);
    assert.equal(readFileSync(profilePath,'utf8'),initial);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('unsupported or stale host path lists failed checks and yields only advice', () => {
  const input = make();
  assert.equal(checkHost(input.host,'ordinary').mode,'fields-ready');
  input.host.ordinary.sessionPolicyEnabled = false;
  input.host.ordinary.toolFields = ['provider','model'];
  delete input.host.currentSession;
  const out = previewDispatch(input);
  assert.equal(out.status,'advice-only');
  assert(!out.fields);
  assert.deepEqual(out.checks.checks.filter(c=>c.state !== 'confirmed'),[
    {item:'currentSession',state:'unknown'},{item:'sessionPolicyEnabled',state:'off'},{item:'subagentFields',state:'off'}]);
});

test('ranker projection prefers exact coding tier and maps writing style by model only', () => {
  const input = make();
  const r = rankingInput(input);
  assert.deepEqual(r.candidates[0].mapping,{coding:{modelId:'fixture-coding',effort:'high'},writing:{modelId:'fixture-writing'}});
  assert.equal(r.candidates[1].eligible,false); // ordinary Max excluded
  assert.equal(r.candidates[2].policy,'disabled');
  assert.equal(r.preference,'economy');
  input.task.kind = 'writing';
  assert.equal(rankingInput(input).candidates[0].eligible,null);
  input.task.writingEffortByRoute = {[route]:'high'};
  assert.equal(rankingInput(input).candidates[0].eligible,true);
  delete input.mappings[`${route}:high`].taskEligible;
  assert.equal(rankingInput(input).candidates[0].eligible,null);
});

test('ordinary dispatch passes exact fields only; disabled, synthetic, locked and started paths do not override', () => {
  const input = make();
  const result = previewDispatch(input);
  assert.equal(result.status,'ready');
  assert.deepEqual(result.fields,{provider:'fixture',model:'project/model',reasoning_effort:'high'});
  assert.deepEqual(compareVisibleRoute(result,result.expected),{status:'match'});
  assert.equal(compareVisibleRoute(result,{...result.expected,reasoning_effort:'medium'}).status,'mismatch');
  assert.equal(compareVisibleRoute(result,{taskId:'other'}).status,'unverified');
  input.ranking.snapshot = {synthetic:true};
  assert.equal(previewDispatch(input).reason,'score-source-not-live-data');
  input.ranking = rank(t(route,'medium'));
  assert.equal(previewDispatch(input).reason,'no-ranked-eligible-choice');
  input.ranking = rank(high);
  input.host.ordinary.pinned = {effort:'high'};
  assert.equal(previewDispatch(input).reason,'host-lock-effective-tuple-unconfirmed');
  input.host.ordinary.effective = high;
  assert.deepEqual(previewDispatch(input).fields,{});
  input.task.fixed = {effort:'medium'};
  assert.equal(previewDispatch(input).reason,'no-ranked-eligible-choice');
  input.task.started = true;
  assert.equal(previewDispatch(input).reason,'task-already-started');
});

test('ordinary exception requires one exact scoped consent; budget remains a hard gate', () => {
  const input = make();
  input.ranking = rank(null,{candidates:[flagship]});
  assert.equal(previewDispatch(input).status,'expense-confirmation');
  input.consent = {taskId:'other',key:`${fRoute}:high`,granted:true};
  input.ranking = rank(flagship);
  assert.equal(previewDispatch(input).reason,'expense-not-approved');
  input.consent.taskId = input.task.id;
  assert.equal(rankingInput(input).candidates.at(-1).approved,true);
  assert.equal(previewDispatch(input).status,'ready');
  input.profile.budget = {max:1,group:'USD',basis:'per-task',unit:'usd'};
  assert.equal(previewDispatch(input).status,'advice-only');
  const m = input.mappings[`${fRoute}:high`];
  m.metrics = {cost:{value:2,group:'USD',basis:'per-task',unit:'usd'}};
  assert.equal(previewDispatch(input).status,'advice-only');
  m.metrics.cost.value = 1;
  assert.equal(previewDispatch(input).status,'ready');
});

test('team fee exceptions are nominated for the single native review; Auto and fixed are distinct', () => {
  const input = make('team');
  let result = previewDispatch(input);
  assert.equal(result.status,'stage-only');
  assert.equal(result.approval,'native-human-once');
  assert.deepEqual(result.createFields,{approval:'required'});
  assert.deepEqual(result.memberFields,{name:'maker',provider:'fixture',model:'project/model',reasoning_effort:'high'});
  assert.match(result.taskFields.description,/实现|输出验收截图。/);
  assert.match(result.reason,/视觉验收/);
  input.plan.auto = true;
  result = previewDispatch(input);
  assert.equal(result.memberFields.reasoning_effort,'auto');
  assert.equal(result.taskFields.effort_assessment.level,'high');
  assert.equal(result.expected.reasoning_effort,'high');
  input.ranking = rank(t(route,'max'));
  assert.equal(previewDispatch(input).reason,'auto-ceiling-high');
  input.ranking = rank(high);
  input.task.fixed = {effort:'high'};
  assert.equal(previewDispatch(input).reason,'auto-would-replace-lock');
  delete input.task.fixed;
  delete input.plan.auto;
  input.ranking = rank(null,{candidates:[flagship]});
  assert.equal(previewDispatch(input).status,'team-exception-needs-nomination');
  input.plan.exceptionKey = `${fRoute}:high`;
  result = previewDispatch(input);
  assert.equal(result.status,'stage-only');
  assert(result.feeException);
  assert.match(result.reason,/本计划审批费用例外/);
  assert(!rankingInput(input).candidates.at(-1).approved);
  input.plan.phase = 'running';
  assert.equal(previewDispatch(input).reason,'only-new-or-staged-standard-plans');
});
