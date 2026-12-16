import {readFileSync,existsSync} from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import YAML from 'yaml';
const root=new URL('../../',import.meta.url).pathname;
for(const name of ['release.yml','release-build-stack.yml','release-build-server.yml']) test(`${name}: one macOS signing allocation keeps both notarization paths`,()=>{
const job=YAML.parse(readFileSync(`${root}/.github/workflows/${name}`,'utf8')).jobs[name === 'release.yml' ? 'cli_node_finalize_darwin' : 'finalize_darwin'];
assert.equal(job['runs-on'],'macos-15');assert.equal(job.strategy,undefined);
assert.ok(job.steps.some(s=>s.uses==='./.github/actions/install-signing-dependencies'));
for(const arch of ['darwin-arm64','darwin-x64']){
const signing=job.steps.find(s=>s.name?.includes('Sign, notarize')&&(Object.values(s.env??{}).includes(arch)||s.run?.includes(`finalize_archive ${arch} &`)));assert.ok(signing,arch);assert.match(signing.run,/--verify-evidence/);
assert.ok(job.steps.some(s=>s.uses?.startsWith('actions/upload-artifact@')&&s.with.name.includes(arch)));
}
assert.doesNotMatch(JSON.stringify(job),/install-yarn-dependencies|install-pnpm-dependencies/);
});
for (const [name, admissionJob] of [['nightly-alpha.yml', 'resolve_resume']]) test(`${name}: nightly admission yields to a running release before candidate work`,()=>{
const workflow=YAML.parse(readFileSync(`${root}/.github/workflows/${name}`,'utf8'));
const job=workflow.jobs[admissionJob];
assert.ok(job.needs.includes('release_priority'));assert.match(job.if,/admitted/);
assert.equal(workflow.jobs.release_priority.uses, './.github/workflows/nightly-release-priority.yml');
assert.equal(workflow.jobs.release_priority.with?.dev_entry ?? false, name === 'release.yml');
});

for (const devEntry of [false, true]) test(`nightly priority dev=${devEntry} consumes the release API result and propagates transport failure`, async () => {
  const workflow=YAML.parse(readFileSync(`${root}/.github/workflows/nightly-release-priority.yml`,'utf8'));
  assert.equal(workflow.on.workflow_call.outputs.admitted.value, '${{ jobs.release_priority.outputs.admitted }}');
  assert.equal(workflow.on.workflow_call.inputs.dev_entry.default, false);
  const job=workflow.jobs.release_priority;
  assert.equal(job['timeout-minutes'], 15, 'retain the priority owner execution budget');
  const step=job.steps.find(s=>s.id==='release');
  assert.equal(step.env.DEV_ENTRY, '${{ inputs.dev_entry }}');
  assert.match(step.with.script, /checkNightlyReleasePriority/);
  const {checkNightlyReleasePriority} = await import('../pipeline/release/nightly-release-priority.mjs');
  const run=(github,context,core,process)=>checkNightlyReleasePriority({github,context,core,devEntry:process.env.DEV_ENTRY==='true'});
  const execute=(github, context, core)=>run(github,context,core,{env:{DEV_ENTRY:String(devEntry)}});
  for(const count of [0,1]) {
    const outputs={};
    await execute({rest:{actions:{listWorkflowRuns:async request=>{
      assert.equal(request.workflow_id,'release.yml');assert.equal(request.status,'in_progress');
      assert.equal(request.event, devEntry ? 'workflow_dispatch' : undefined, 'scheduled dev excludes itself while alpha preserves all active release admission');
      return {data:{workflow_runs: count ? [{ display_title: 'RELEASE — Publish (manual)' }] : []}};
    }}}},{eventName:'schedule',repo:{owner:'owner',repo:'repo'}},{setOutput:(key,value)=>outputs[key]=value,notice:()=>{}});
    assert.equal(outputs.admitted,String(count===0));
  }
  await assert.rejects(execute({rest:{actions:{listWorkflowRuns:async()=>{throw new Error('unavailable')}}}},{eventName:'schedule',repo:{}},{}),/unavailable/);
  if (devEntry) {
    const outputs = {};
    await execute({ rest: { actions: { listWorkflowRuns: async () => { throw new Error('manual admission must not query its own run'); } } } },
      { eventName: 'workflow_dispatch', repo: {} }, { setOutput: (key, value) => { outputs[key] = value; } });
    assert.equal(outputs.admitted, 'true');
  } else {
    const outputs = {};
    await execute({ rest: { actions: { listWorkflowRuns: async () => ({ data: { workflow_runs: [{ display_title: 'RELEASE — Publish (manual)' }] } }) } } },
      { eventName: 'workflow_dispatch', repo: {} }, { setOutput: (key, value) => { outputs[key] = value; }, notice: () => {} });
    assert.equal(outputs.admitted, 'false', 'alpha manual ingress retains its priority decision');
  }
});

test('shared channel plan projection retains the existing planning budget', () => {
  for (const name of ['release-channel.yml', 'release-channel-plan.yml']) {
    const workflow = YAML.parse(readFileSync(`${root}/.github/workflows/${name}`, 'utf8'));
    assert.equal(workflow.jobs.plan['timeout-minutes'], 30, name);
  }
});

test('credential-bearing signing tooling uses the repository frozen dependency lock', () => {
  const action=readFileSync(`${root}/.github/actions/install-signing-dependencies/action.yml`,'utf8');
  const installerPath=`${root}/scripts/pipeline/release/install-signing-dependencies.mjs`;
  const source=action+(existsSync(installerPath)?readFileSync(installerPath,'utf8'):'');
  assert.match(source,/--frozen-lockfile/);
  assert.doesNotMatch(source,/execFileSync\('npm'/);
  for (const name of ['release.yml','release-build-stack.yml','release-build-server.yml']) {
    const job=YAML.parse(readFileSync(`${root}/.github/workflows/${name}`,'utf8')).jobs[name === 'release.yml' ? 'cli_node_finalize_darwin' : 'finalize_darwin'];
    for (const step of job.steps.filter(step=>step.name?.includes('Sign, notarize'))) {
      assert.equal(step.env?.NODE_OPTIONS,undefined,'artifact smoke children must not inherit the control source loader');
      const commands=step.run.split('\n').filter(line=>/^\s*node\s/.test(line));
      assert.ok(commands.length>0);
      for (const command of commands) {
        assert.match(command,/node --conditions=happier-source --import \.\/packages\/cli-common\/registerSourceRuntime\.mjs /,
          `${name} must load trusted signing tools from the frozen source closure`);
      }
    }
  }
});


test('dev priority consumes the same owner after actor admission and a yield starts nothing', async () => {
  const workflow=YAML.parse(readFileSync(`${root}/.github/workflows/release.yml`, 'utf8'));
  const steps=workflow.jobs.prepare_release_candidate.steps;
  const priority=steps.find(step=>step.id==='release');
  assert.match(priority.with.script,/checkNightlyReleasePriority/);
  assert.equal(priority.env.DEV_ENTRY,'true');
  assert.match(priority.if,/github.event_name == 'schedule'/);
  const decision=steps.find(step=>step.id==='release_need');
  const {spawnSync}=await import('node:child_process');
  const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
  const directory=mkdtempSync('/tmp/port03-yield-');
  const output=`${directory}/output`;
  try {
    writeFileSync(output,'');
    const result=spawnSync('bash',['-c',decision.run],{encoding:'utf8',env:{PATH:process.env.PATH,ADMITTED:'false',EVENT_NAME:'schedule',CI_AVAILABLE:'true',GITHUB_OUTPUT:output}});
    assert.equal(result.status,0,result.stderr);
    assert.equal(readFileSync(output,'utf8'),'');
    assert.match(workflow.jobs.plan_dev.if,/release_needed == 'true'/);
  } finally { rmSync(directory,{recursive:true,force:true}); }
});
