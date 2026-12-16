import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import YAML from 'yaml';
import { inheritedCallerAdmission } from './guardAdmissionTestkit.mjs';
import { evaluate } from './releaseConditionsTestkit.mjs';
const workflow = file => YAML.parse(readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), 'utf8'));
const rootCaller = inheritedCallerAdmission('release-npm.yml');
test('root performs ref, control SHA, dispatch, source and actor admission before release children', () => {
  const { jobs } = workflow('release.yml');
  assert.equal(jobs.trusted_ref_guard, undefined);
  assert.equal(jobs.release_actor_guard, undefined);
  const admission = jobs.release_preflight;
  for (const name of ['Reject cross-repository or untrusted release control', 'Verify workflow-control SHA', 'Validate release dispatch', 'Authorize release actor']) {
    assert.ok(admission.steps.some(step => step.name === name), name);
  }
  assert.ok(admission.steps.some(step => step.id === 'source'), 'exact release source remains bound');
  for (const [id, job] of Object.entries(jobs).filter(([, job]) => job.uses)) {
    assert.ok(job.needs.includes('release_preflight') || job.needs.some(id => ['prepare_release_candidate', 'admit_cli_graph_node'].includes(id) || jobs[id]?.uses === './.github/workflows/release-channel.yml'));
  }
});
test('channel has one preparation runner and preserves source, notes, risk admission, resume and deploy decisions', () => {
  const { jobs } = workflow('release-channel.yml');
  for (const removed of ['trusted_ref_guard', 'release_preflight', 'resolve_resume', 'admit_release_notes', 'release_admission', 'prepare_release_candidate', 'deploy_plan']) assert.equal(jobs[removed], undefined, removed);
  const plan = workflow('release-channel-plan.yml').jobs.plan;
  const trusted = jobs.trusted_decisions;
  assert.ok(trusted, 'candidate code must not share the trusted decision process');
  for (const name of ['Resolve resumable release candidates', 'Verify authorized promotion source', 'Enforce stable and risk-selected publication admission', 'Project approved release notes from exact candidate', 'Compute deploy plan (deploy/<env>/* behind release source?)']) assert.ok([...plan.steps, ...trusted.steps].some(step => step.name === name), name);
  assert.equal(trusted.steps.filter(step => step.run?.includes('project-release-notes.mjs')).length, 1);
  assert.ok(trusted.outputs.release_notes_github_markdown);
  assert.ok(plan.outputs.resume_cli_version);
  assert.ok(trusted.outputs.deploy_server_needed);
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
    if (file === 'tests.yml' && !producer.steps.some(step => step.name === 'Admit trusted workflow control ref')) {
      assert.equal(producer.if, undefined);
      assert.equal(producer.steps.find(step => step.id === 'runner_pool').if, undefined, 'runner outputs must survive nested calls');
      checked.add(file);
      continue;
    }
    const guard = file === 'tests.yml' ? producer.steps.find(step => step.name === 'Admit trusted workflow control ref') : producer;
    assert.ok(guard.if?.includes('github.workflow_ref'), file);
    assert.ok(guard.if.includes('github.triggering_actor == github.actor'), file);
    const github = { repository: 'happier-dev/happier', event_name: 'workflow_dispatch', actor: 'admin', triggering_actor: 'admin', ref: 'refs/heads/dev', workflow_ref: 'happier-dev/happier/.github/workflows/release.yml@refs/heads/dev' };
    assert.equal(Boolean(evaluate(guard.if, {}, {}, github)), false, file);
    for (const changed of [{ triggering_actor: 'other-person' }, { repository: 'fork/happier', workflow_ref: 'fork/happier/.github/workflows/release.yml@refs/heads/dev' }, { workflow_ref: 'other/repo/.github/workflows/release.yml@refs/heads/dev' }, { event_name: 'pull_request' }, { ref: 'refs/heads/untrusted' }, { workflow_ref: `happier-dev/happier/.github/workflows/${file}@refs/heads/dev` }]) assert.equal(Boolean(evaluate(guard.if, {}, {}, { ...github, ...changed })), true, file);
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
  const plan = workflow('release-channel-plan.yml').jobs.plan;
  const inputs = { environment: 'preview', validation_profile: 'hotfix', deploy_targets: 'ui,stack,runner', force_deploy: false, ui_expo_action: 'none', desktop_mode: 'none' };
  for (const resumed of [false, true]) {
    const steps = planningSteps(plan);
    steps.request.outputs.request_json = JSON.stringify(inputs);
    steps.resolve_resume.outputs.ui_web_requested = resumed ? 'true' : 'false';
    steps.bump_plan.outputs.publish_ui_web = resumed ? 'false' : 'true';
    steps.resolve_resume.outputs.stack_requested = resumed ? 'true' : 'false';
    steps.bump_plan.outputs.publish_stack = resumed ? 'false' : 'true';
    if (steps.resolve_resume.outputs.runner_requested !== undefined) steps.resolve_resume.outputs.runner_requested = resumed ? 'true' : 'false';
    steps.bump_plan.outputs.publish_runner_binaries = resumed ? 'false' : 'true';
    const run = expression => evaluate(expression, inputs, {}, {}, steps, {});
    assert.equal(run(plan.outputs.deploy_ui_web), true, `UI web intent survives ${resumed ? 'resume' : 'fresh release'}`);
    const admission = workflow('release-channel.yml').jobs.trusted_decisions.steps.find(step => step.run?.includes('admit-release.mjs'));
    const needs = { plan: { outputs: Object.fromEntries(Object.entries(plan.outputs).map(([key, value]) => [key, key === 'plan_json' ? '{}' : String(run(value))])) } };
    const admitted = expression => evaluate(expression, inputs, needs);
    assert.equal(String(admitted(admission.env.PUBLISH_STACK)), 'true');
    assert.equal(String(admitted(admission.env.PUBLISH_RUNNER_BINARIES_NEEDED)), 'true');
  }
});

test('publication admission checks exactly the products the plan will publish', () => {
  const admission = workflow('release-channel.yml').jobs.trusted_decisions.steps.find(step => step.run?.includes('admit-release.mjs'));
  const flags = {
    PUBLISH_SERVER_RUNTIME_NEEDED: 'publish_server_runtime_needed', PUBLISH_CLI_BINARIES_NEEDED: 'publish_cli_binaries_needed',
    PUBLISH_STACK: 'publish_stack', PUBLISH_RUNNER_BINARIES_NEEDED: 'publish_runner_binaries_needed',
  };
  // A docs-only hotfix and a server-only release both see unrelated changes and a forced deploy.
  for (const validation_profile of ['hotfix', 'standard']) for (const planned of ['true', 'false']) {
    const inputs = { environment: 'production', validation_profile, deploy_targets: 'docs', force_deploy: true, candidate_run_id: '' };
    const changed = Object.fromEntries(['ui', 'server', 'cli', 'shared', 'runner', 'cli_stack_shared'].map(key => [`changed_${key}`, 'true']));
    const outputs = { ...changed, ...Object.fromEntries(Object.values(flags).map(key => [key, planned])) };
    for (const [name, flag] of Object.entries(flags)) {
      assert.equal(String(evaluate(admission.env[name], inputs, { plan: { outputs } })), planned, `${name} follows ${flag} (${validation_profile})`);
    }
  }
});

test('Runner build follows node admission and transports the exact source to its isolated runner', () => {
   const graph = workflow('release.yml').jobs;
   const call = graph.product_node_build_runner;
   assert.deepEqual(call.needs, ['admit_cli_graph_node', 'product_node_prepare']);
   assert.equal(call.with.request, '${{ needs.admit_cli_graph_node.outputs.request }}');
   assert.match(call.if, /runner:build/);
   const build = workflow('release-build-runner.yml').jobs.build_candidate;
   assert.deepEqual(build.permissions, {});
   assert.ok(build.steps.some(step => step.with?.name === 'release-product-source-${{ fromJSON(inputs.request).sourceSha }}'));
 });

test('product coordination, verification and signing use the trusted Node toolchain', () => {
   const graph = workflow('release.yml').jobs;
   const coordinator = workflow('release-product.yml').jobs.run;
   for (const job of [coordinator, graph.product_node_publish_or_promote, graph.release_node_verify]) {
     const setup = job.steps.find(step => step.uses?.startsWith('actions/setup-node@'));
     assert.equal(setup?.with['node-version-file'], '.node-version');
   }
 });

// A skipped ancestor affects implicit success(), even beyond direct needs.
test('descendants of skipped ref admission use explicit dependency results', () => {
  for (const file of readdirSync(new URL('../../.github/workflows/', import.meta.url))) {
    const { jobs = {} } = workflow(file);
    if (!jobs.trusted_ref_guard?.if) continue;
    const ancestors = id => {
      const needs = [jobs[id].needs ?? []].flat();
      return [...needs, ...needs.flatMap(ancestors)];
    };
    for (const [id, job] of Object.entries(jobs)) {
      if (!ancestors(id).includes('trusted_ref_guard') || /^\$\{\{ !\(/.test(job.if ?? '')) continue;
      assert.match(job.if ?? '', /(?:!cancelled|always)\(\)/, `${file}:${id}: explicit status function`);
      assert.match(job.if, /needs\.[\w]+\.result\s*==\s*'success'/, `${file}:${id}: successful dependency required`);
    }
  }
});

test('trusted release decisions run only trusted control bytes and gate every plan consumer', () => {
  const { jobs } = workflow('release-channel.yml');
  const trusted = jobs.trusted_decisions;
  assert.ok(trusted);
  assert.deepEqual(trusted.needs, ['plan']);
  const checkouts = trusted.steps.filter(step => step.uses?.startsWith('actions/checkout@'));
  assert.equal(checkouts[0].with.ref, '${{ job.workflow_sha }}');
  assert.equal(checkouts[1].with.ref, '${{ needs.plan.outputs.source_sha }}');
  assert.equal(checkouts[1].with.path, 'release-source');
  for (const step of trusted.steps) {
    assert.ok(!step.run?.includes('pnpm'), 'no candidate dependency execution');
    assert.ok(!step.run?.includes('node scripts/') || !step['working-directory'], 'no candidate script execution');
  }
  assert.equal(jobs.plan.steps.some(step => step.run?.includes('admit-release.mjs')), false);
  for (const [id, job] of Object.entries(jobs)) {
    if (id === 'trusted_decisions' || ![job.needs ?? []].flat().includes('plan')) continue;
    assert.ok([job.needs].flat().includes('trusted_decisions'), id);
    if (id !== 'release_status' && /always\(\)|!cancelled\(\)/.test(job.if ?? '')) assert.match(job.if, /needs\.trusted_decisions\.result == 'success'/, id);
  }
});
