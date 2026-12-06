import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import YAML from 'yaml';
import { inheritedCallerAdmission } from './guardAdmissionTestkit.mjs';
import { evaluate } from './releaseConditionsTestkit.mjs';
const workflow = file => YAML.parse(readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), 'utf8'));
const rootCaller = inheritedCallerAdmission('release-npm.yml');
test('root performs ref, control SHA, dispatch, source and actor admission in one runner before any child', () => {
  const { jobs } = workflow('release.yml');
  assert.equal(jobs.trusted_ref_guard, undefined);
  assert.equal(jobs.release_actor_guard, undefined);
  const admission = jobs.release_preflight;
  for (const name of ['Reject cross-repository or untrusted release control', 'Verify workflow-control SHA', 'Validate release dispatch', 'Authorize release actor']) {
    assert.ok(admission.steps.some(step => step.name === name), name);
  }
  assert.ok(admission.steps.some(step => step.id === 'source'), 'exact release source remains bound');
  for (const job of Object.values(jobs).filter(job => job.uses)) assert.ok(job.needs.includes('release_preflight') || job.needs.some(id => jobs[id]?.uses === './.github/workflows/release-channel.yml'));
});
test('channel has one preparation runner and preserves source, notes, risk admission, resume and deploy decisions', () => {
  const { jobs } = workflow('release-channel.yml');
  for (const removed of ['trusted_ref_guard', 'release_preflight', 'resolve_resume', 'admit_release_notes', 'release_admission', 'prepare_release_candidate', 'deploy_plan']) assert.equal(jobs[removed], undefined, removed);
  const plan = jobs.plan;
  for (const name of ['Validate release dispatch', 'Resolve resumable release candidates', 'Verify authorized promotion source', 'Enforce stable and risk-selected publication admission', 'Project approved release notes from exact candidate', 'Compute deploy plan (deploy/<env>/* behind release source?)']) assert.ok(plan.steps.some(step => step.name === name), name);
  assert.equal(plan.steps.filter(step => step.run?.includes('project-release-notes.mjs')).length, 1);
  assert.ok(plan.outputs.release_notes_github_markdown);
  assert.ok(plan.outputs.resume_cli_version);
  assert.ok(plan.outputs.deploy_server_needed);
});
test('reusable children skip duplicate trusted-ref runners only for the admitted release root', () => {
  const seen = new Set();
  function visit(file) {
    if (seen.has(file)) return;
    seen.add(file);
    for (const job of Object.values(workflow(file).jobs ?? {})) if (job.uses?.startsWith('./.github/workflows/')) visit(job.uses.split('/').at(-1));
  }
  visit('release.yml');
  const checked = new Set();
  for (const file of readdirSync(new URL('../../.github/workflows/', import.meta.url))) {
    const w = workflow(file);
    if (!seen.has(file) || !w.jobs?.trusted_ref_guard) continue;
    const producer = w.jobs.trusted_ref_guard;
    const guard = file === 'tests.yml' ? producer.steps[0] : producer;
    assert.ok(guard.if?.includes(rootCaller), file);
    const github = { repository: 'happier-dev/happier', event_name: 'workflow_dispatch', ref: 'refs/heads/dev', workflow_ref: 'happier-dev/happier/.github/workflows/release.yml@refs/heads/dev' };
    assert.equal(Boolean(evaluate(guard.if, {}, {}, github)), false, file);
    for (const changed of [{ repository: 'fork/happier', workflow_ref: 'fork/happier/.github/workflows/release.yml@refs/heads/dev' }, { workflow_ref: 'other/repo/.github/workflows/release.yml@refs/heads/dev' }, { event_name: 'pull_request' }, { ref: 'refs/heads/untrusted' }, { workflow_ref: `happier-dev/happier/.github/workflows/${file}@refs/heads/dev` }]) assert.equal(Boolean(evaluate(guard.if, {}, {}, { ...github, ...changed })), true, file);
    checked.add(file);
  }
  assert.deepEqual(checked, new Set([...seen].filter(file => workflow(file).jobs?.trusted_ref_guard)));
});

// Job outputs are strings in Actions. Inlining their producers must preserve that
// scalar boundary when a downstream expression compares the result with 'true'.
function planningSteps(plan) {
  const steps = {};
  for (const [, id, key] of JSON.stringify(plan).matchAll(/steps\.([\w]+)\.outputs\.([\w]+)/g)) (steps[id] ??= { outputs: {} }).outputs[key] = '';
  return steps;
}
test('inlined publication decisions preserve fresh and resumed UI, stack and runner intent', () => {
  const plan = workflow('release-channel.yml').jobs.plan;
  const inputs = { environment: 'preview', validation_profile: 'hotfix', deploy_targets: 'ui,stack,runner', force_deploy: false, ui_expo_action: 'none', desktop_mode: 'none' };
  for (const resumed of [false, true]) {
    const steps = planningSteps(plan);
    steps.resolve_resume.outputs.ui_web_requested = resumed ? 'true' : 'false';
    steps.bump_plan.outputs.publish_ui_web = resumed ? 'false' : 'true';
    steps.resolve_resume.outputs.stack_requested = resumed ? 'true' : 'false';
    steps.bump_plan.outputs.publish_stack = resumed ? 'false' : 'true';
    if (steps.resolve_resume.outputs.runner_requested !== undefined) steps.resolve_resume.outputs.runner_requested = resumed ? 'true' : 'false';
    if (steps.plan.outputs.changed_runner !== undefined) steps.plan.outputs.changed_runner = resumed ? 'false' : 'true';
    const run = expression => evaluate(expression, inputs, {}, {}, steps, {});
    assert.equal(run(plan.outputs.deploy_ui_web), true, `UI web intent survives ${resumed ? 'resume' : 'fresh release'}`);
    const admission = plan.steps.find(step => step.run?.includes('admit-release.mjs'));
    assert.equal(String(run(admission.env.PUBLISH_STACK)), 'true');
    if (admission.env.PUBLISH_RUNNER_BINARIES_NEEDED) assert.equal(run(admission.env.PUBLISH_RUNNER_BINARIES_NEEDED), true);
  }
});

test('Runner preparation preserves fresh source transport and verified resume without an actor producer job', () => {
  const w = workflow('publish-runner-binaries.yml');
  assert.equal(w.jobs.release_actor_guard, undefined);
  const prepare = w.jobs.prepare;
  assert.equal(prepare.outputs.resume_version, '${{ steps.resume.outputs.version }}');
  assert.match(w.on.workflow_call.outputs.version.value, /jobs\.prepare\.outputs\.resume_version/);
  assert.deepEqual(w.jobs.promote_existing.needs, ['prepare']);
  const validation = prepare.steps.find(step => step.name === 'Validate Runner publisher channel');
  assert.ok(validation, 'channel validation must survive inherited ref admission');
  for (const [CHANNEL, expected] of [['stable', 0], ['dev', 0], ['alpha', 0], ['forged', 1]]) assert.equal(spawnSync('bash', ['-c', validation.run], { env: { ...process.env, CHANNEL } }).status, expected);
  const recovery = prepare.steps.find(step => step.name === 'Reject conflicting recovery modes');
  const verify = prepare.steps.find(step => step.id === 'resume');
  const source = prepare.steps.find(step => step.name === 'Package exact candidate source as inert transport data');
  for (const [retry_version, resume_version, fresh, resumed, valid] of [
    ['', '', true, false, true], ['', '1.2.3', false, true, true],
    ['1.2.3', '', false, false, true], ['1.2.3', '1.2.3', false, true, false],
  ]) {
    const inputs = { retry_version, resume_version };
    assert.equal(evaluate(source.if, inputs, {}), fresh);
    assert.equal(evaluate(verify.if, inputs, {}), resumed);
    assert.equal(spawnSync('bash', ['-c', recovery.run], { env: { ...process.env, RETRY_VERSION: retry_version, RESUME_VERSION: resume_version } }).status === 0, valid);
  }
  assert.match(verify.run, /--candidate-product runner/);
  assert.match(verify.run, /--candidate-source-sha "\$AUTHORIZED_SHA"/);
});

test('publisher preparation keeps the pinned Node toolchain for both fresh and resumed tooling', () => {
  for (const product of ['cli-binaries', 'hstack-binaries', 'ui-web', 'server-runtime', 'runner-binaries']) {
    const prepare = workflow(`publish-${product}.yml`).jobs.prepare;
    for (const [retry_version, resume_version, expected] of [['', '', 1], ['', '1.2.3', 1], ['1.2.3', '', 0]]) {
      const setup = prepare.steps.filter(step => step.uses?.startsWith('actions/setup-node@') && evaluate(step.if ?? '${{ true }}', { retry_version, resume_version }, {}));
      assert.equal(setup.length, expected, `${product}: retry=${retry_version} resume=${resume_version}`);
      if (setup.length) assert.equal(setup[0].with['node-version-file'], '.node-version');
    }
  }
});
