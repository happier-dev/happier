import {readFileSync,existsSync,mkdtempSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import YAML from 'yaml';
const root=new URL('../../',import.meta.url).pathname;
test('scheduled admission yields to a running standard release before candidate work',()=>{
const {jobs}=YAML.parse(readFileSync(`${root}/.github/workflows/release.yml`,'utf8'));
const step=jobs.prepare_release_candidate.steps.find(s=>s.id==='release_need');
assert.equal(step.env.ADMITTED,'${{ steps.release.outputs.admitted }}');
// No decision output means no planning, build or publication job starts.
const output=join(mkdtempSync(join(tmpdir(),'nightly-yield-')),'output');writeFileSync(output,'');
const result=spawnSync('bash',['-c',step.run],{env:{PATH:process.env.PATH,ADMITTED:'false',EVENT_NAME:'schedule',CI_AVAILABLE:'true',GITHUB_OUTPUT:output},encoding:'utf8'});
assert.equal(result.status,0,result.stderr);assert.equal(readFileSync(output,'utf8'),'');
assert.match(jobs.plan_dev.if,/release_needed == 'true'/);
});

test('scheduled admission ignores itself, yields to standard dispatch, and propagates API failure', async () => {
  const job=YAML.parse(readFileSync(`${root}/.github/workflows/release.yml`,'utf8')).jobs.prepare_release_candidate;
  const step=job.steps.find(s=>s.id==='release');
  assert.match(step.if,/github\.event_name == 'schedule'/);
  const execute=new (Object.getPrototypeOf(async function(){}).constructor)('github','context','core',step.with.script);
  for (const [runs, admitted] of [
    [[], true],
    [[{ id: 987, display_title: 'RELEASE — Publish (manual)' }], false],
    [[{ id: 987, display_title: 'RELEASE node (rel_fixture, npm-oidc)' }], true],
  ]) {
    const outputs={};
    const listWorkflowRuns = async request => {
      assert.equal(request.workflow_id,'release.yml');assert.equal(request.status,'in_progress');assert.equal(request.event,'workflow_dispatch');
      return { data: { total_count: runs.length, workflow_runs: runs } };
    };
    await execute({ rest: { actions: { listWorkflowRuns } }, paginate: async (method, request) => (await method(request)).data.workflow_runs },
      {repo:{owner:'owner',repo:'repo'}},{setOutput:(key,value)=>outputs[key]=value,notice:()=>{}});
    assert.equal(outputs.admitted, String(admitted));
  }
  await assert.rejects(execute({rest:{actions:{listWorkflowRuns:async()=>{throw new Error('unavailable')}}}, paginate: (method) => method()},{repo:{}},{}),/unavailable/);
});


test('credential-bearing signing tooling uses the repository frozen dependency lock', () => {
  const action=readFileSync(`${root}/.github/actions/install-signing-dependencies/action.yml`,'utf8');
  const installerPath=`${root}/scripts/pipeline/release/install-signing-dependencies.mjs`;
  const source=action+(existsSync(installerPath)?readFileSync(installerPath,'utf8'):'');
  assert.match(source,/--frozen-lockfile/);
  assert.doesNotMatch(source,/execFileSync\('npm'/);
});
