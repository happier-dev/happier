import {readFileSync,existsSync} from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import YAML from 'yaml';
const root=new URL('../../',import.meta.url).pathname;
for(const name of ['publish-cli-binaries.yml','publish-hstack-binaries.yml','publish-server-runtime.yml']) test(`${name}: one macOS signing allocation keeps both notarization paths`,()=>{
const job=YAML.parse(readFileSync(`${root}/.github/workflows/${name}`,'utf8')).jobs.finalize_darwin;
assert.equal(job['runs-on'],'macos-15');assert.equal(job.strategy,undefined);
assert.ok(job.steps.some(s=>s.uses==='./.github/actions/install-signing-dependencies'));
for(const arch of ['darwin-arm64','darwin-x64']){
const signing=job.steps.find(s=>s.name?.includes('Sign, notarize')&&(Object.values(s.env??{}).includes(arch)||s.run?.includes(`finalize_archive ${arch} &`)));assert.ok(signing,arch);assert.match(signing.run,/--verify-evidence/);
assert.ok(job.steps.some(s=>s.uses?.startsWith('actions/upload-artifact@')&&s.with.name.includes(arch)));
}
assert.doesNotMatch(JSON.stringify(job),/install-yarn-dependencies|install-pnpm-dependencies/);
});
for (const name of ['nightly-dev.yml', 'nightly-alpha.yml']) test(`${name}: nightly admission yields to a running release before candidate work`,()=>{
const workflow=YAML.parse(readFileSync(`${root}/.github/workflows/${name}`,'utf8'));
const job=workflow.jobs.resolve_resume;
assert.ok(job.needs.includes('release_priority'));assert.match(job.if,/admitted/);
assert.equal(workflow.jobs.release_priority.uses, './.github/workflows/nightly-release-priority.yml');
});

test('nightly admission consumes the release API result and propagates transport failure', async () => {
  const workflow=YAML.parse(readFileSync(`${root}/.github/workflows/nightly-release-priority.yml`,'utf8'));
  assert.equal(workflow.on.workflow_call.outputs.admitted.value, '${{ jobs.release_priority.outputs.admitted }}');
  const job=workflow.jobs.release_priority;
  const step=job.steps.find(s=>s.id==='release');
  const execute=new (Object.getPrototypeOf(async function(){}).constructor)('github','context','core',step.with.script);
  for(const count of [0,1]) {
    const outputs={};
    await execute({rest:{actions:{listWorkflowRuns:async request=>{
      assert.equal(request.workflow_id,'release.yml');assert.equal(request.status,'in_progress');
      return {data:{total_count:count}};
    }}}},{repo:{owner:'owner',repo:'repo'}},{setOutput:(key,value)=>outputs[key]=value,notice:()=>{}});
    assert.equal(outputs.admitted,String(count===0));
  }
  await assert.rejects(execute({rest:{actions:{listWorkflowRuns:async()=>{throw new Error('unavailable')}}}},{repo:{}},{}),/unavailable/);
});

test('credential-bearing signing tooling uses the repository frozen dependency lock', () => {
  const action=readFileSync(`${root}/.github/actions/install-signing-dependencies/action.yml`,'utf8');
  const installerPath=`${root}/scripts/pipeline/release/install-signing-dependencies.mjs`;
  const source=action+(existsSync(installerPath)?readFileSync(installerPath,'utf8'):'');
  assert.match(source,/--frozen-lockfile/);
  assert.doesNotMatch(source,/execFileSync\('npm'/);
  for (const name of ['publish-cli-binaries.yml','publish-hstack-binaries.yml','publish-server-runtime.yml']) {
    const job=YAML.parse(readFileSync(`${root}/.github/workflows/${name}`,'utf8')).jobs.finalize_darwin;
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
