import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import YAML from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const workflow = file => YAML.parse(readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), 'utf8'));
test('root performs ref, control SHA, dispatch, source and actor admission in one runner before any child', () => {
  const { jobs } = workflow('release.yml');
  assert.equal(jobs.trusted_ref_guard, undefined);
  assert.equal(jobs.release_actor_guard, undefined);
  const admission = jobs.release_preflight;
  for (const name of ['Reject cross-repository or untrusted release control', 'Verify workflow-control SHA', 'Validate release dispatch', 'Authorize release actor']) {
    assert.ok(admission.steps.some(step => step.name === name), name);
  }
  assert.ok(admission.steps.some(step => step.id === 'source'), 'exact release source remains bound');
  const ancestors = id => [jobs[id].needs ?? []].flat().flatMap(parent => [parent, ...ancestors(parent)]);
  for (const [id, job] of Object.entries(jobs).filter(([, job]) => job.uses)) assert.ok(ancestors(id).some(parent => ['release_preflight', 'schedule_admission'].includes(parent)), id);
});
test('channel has one preparation runner and preserves source, notes, risk admission, resume and deploy decisions', () => {
  const { jobs } = workflow('release-channel.yml');
  for (const removed of ['trusted_ref_guard', 'release_preflight', 'resolve_resume', 'admit_release_notes', 'release_admission', 'prepare_release_candidate', 'deploy_plan']) assert.equal(jobs[removed], undefined, removed);
  const plan = workflow('release-channel-plan.yml').jobs.plan;
  for (const name of ['Resolve resumable release candidates', 'Verify authorized promotion source', 'Project approved release notes from exact candidate', 'Compute deploy plan (deploy/<env>/* behind release source?)']) assert.ok(plan.steps.some(step => step.name === name), name);
  assert.equal(plan.steps.filter(step => step.run?.includes('project-release-notes.mjs')).length, 1);
  assert.ok(plan.outputs.release_notes_github_markdown);
  assert.ok(plan.outputs.resume_cli_version);
  assert.ok(plan.outputs.deploy_server_requested);
  assert.ok(jobs.plan.steps.some(step => step.run?.includes('admit-release.mjs')));
  assert.equal(jobs.plan.outputs.value, '${{ inputs.shared_plan_json }}');
});
test('standard channel planning consumes the root admitted source, profile and publication facts', () => {
  const { jobs } = workflow('release.yml');
  const plan = workflow('release-channel-plan.yml').jobs.plan;
  const repeatedAdmission = plan.steps.filter(step => /node scripts\/pipeline\/(?:release-validation\/resolve-profile|release\/validate-release-dispatch)\.mjs/.test(step.run ?? ''));
  assert.equal(repeatedAdmission.length, 0, 'the channel must not re-admit a request already decided by preflight');
  for (const id of ['plan_preview', 'plan_production']) {
    assert.ok(jobs[id].needs.includes('release_preflight'));
    assert.equal(jobs[id].with.admission_json, '${{ toJSON(needs.release_preflight.outputs) }}');
  }
  const admitted = { source_sha: 'a'.repeat(40), source_ref: 'dev', source_branch: 'dev', base_ref: 'main', base_sha: 'b'.repeat(40), deploy_targets: 'server', ui_expo_action: 'none', desktop_mode: 'none', publish_ui_web: 'false', validation_profile: 'hotfix', checks_profile: 'fast' };
  for (const key of Object.keys(admitted)) assert.ok(jobs.release_preflight.outputs[key], `preflight produces ${key}`);
  const compose = plan.steps.find(step => step.id === 'request');
  const root = mkdtempSync(join(tmpdir(), 'admitted-release-plan-'));
  try {
    const output = join(root, 'outputs');
    const result = spawnSync('bash', ['-c', compose.run], { encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: output, REQUEST_JSON: JSON.stringify({ environment: 'production', validation_profile: 'stable', deploy_targets: 'ui,server', ui_expo_action: 'full', desktop_mode: 'build_and_publish', confirm: 'release dev to main' }), ADMISSION_JSON: JSON.stringify(admitted), RELEASE_ENVIRONMENT: 'production' } });
    assert.equal(result.status, 0, result.stderr);
    const request = JSON.parse(readFileSync(output, 'utf8').trim().slice('request_json='.length));
    for (const key of Object.keys(admitted).filter(key => key !== 'publish_ui_web')) assert.equal(request[key], admitted[key], key);
    const steps = { request: { outputs: { request_json: JSON.stringify(request) } } };
    for (const key of ['source_ref', 'base_ref', 'base_sha', 'validation_profile', 'checks_profile']) assert.equal(evaluate(plan.outputs[key], {}, {}, {}, steps), admitted[key], key);
    const changed = plan.steps.find(step => step.id === 'plan');
    for (const [key, fact] of Object.entries({ PLAN_SOURCE_REF: 'source_ref', PLAN_BASE_REF: 'base_ref', PLAN_BASE_SHA: 'base_sha' })) assert.equal(evaluate(changed.env[key], {}, {}, {}, steps), admitted[fact], key);
    assert.equal(request.authorized_promotion_source_sha, admitted.source_sha);
    assert.equal(request.publish_ui_web, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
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
test('scheduled dev planning fixes product policy and preserves admitted source and recovery facts', () => {
  const plan = workflow('release-channel-plan.yml').jobs.plan;
  const steps = planningSteps(plan);
  steps.request.outputs.request_json = JSON.stringify({ environment: 'dev', source_sha: 'a'.repeat(40), source_ref: 'dev', head_sha: 'b'.repeat(40), validation_profile: 'integrated', checks_profile: 'fast', release_message: 'Automated nightly dev release.' });
  const run = expression => evaluate(expression, { environment: 'dev' }, {}, {}, steps, {});
  for (const key of ['publish_cli_binaries_needed', 'publish_stack', 'publish_server_runtime_needed', 'publish_ui_web_needed', 'publish_docker_needed', 'publish_docker_relay_needed', 'publish_docker_dev_box_needed', 'publish_npm_needed', 'npm_publish_cli_needed', 'ui_mobile_requested', 'ui_desktop_requested']) assert.equal(String(run(plan.outputs[key])), 'true', key);
  for (const key of ['npm_publish_stack_needed', 'npm_publish_server_needed', 'publish_homebrew_tap_needed', 'deploy_ui_requested', 'deploy_server_requested', 'deploy_website_requested', 'deploy_docs_requested', 'deploy_ui_web', 'risk_mysql_contract', 'risk_platform_services', 'risk_trust_roots']) assert.equal(String(run(plan.outputs[key])), 'false', key);
  assert.equal(run(plan.outputs.source_head_sha), 'b'.repeat(40));
  assert.equal(run(plan.outputs.release_notes_github_markdown), 'Automated nightly dev release.');
  steps.resolve_resume.outputs.ui_mobile_complete = 'true';
  steps.resolve_resume.outputs.ui_desktop_complete = 'true';
  assert.equal(run(plan.outputs.resume_mobile_complete), 'true');
  assert.equal(run(plan.outputs.resume_desktop_complete), 'true');
  const resume = plan.steps.find(step => step.id === 'resolve_resume');
  assert.equal(evaluate(resume.with.expected_channel, { environment: 'dev' }, {}, {}, steps), 'dev');
  for (const step of plan.steps.filter(step => ['versioned_plan', 'bump_plan', 'ui_web_candidate', 'release_notes', 'deploy_plan'].includes(step.id))) assert.equal(Boolean(run(step.if)), false, step.id);
});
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
    if (steps.plan.outputs.changed_runner !== undefined) steps.plan.outputs.changed_runner = resumed ? 'false' : 'true';
    const run = expression => evaluate(expression, inputs, {}, {}, steps, {});
    assert.equal(run(plan.outputs.deploy_ui_web), true, `UI web intent survives ${resumed ? 'resume' : 'fresh release'}`);
    const admission = workflow('release-channel.yml').jobs.plan.steps.find(step => step.run?.includes('admit-release.mjs'));
    const shared_plan_json = JSON.stringify({ publish_stack: String(run(plan.outputs.publish_stack)) });
    assert.equal(evaluate(admission.env.PUBLISH_STACK, { shared_plan_json }, {}), 'true');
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
