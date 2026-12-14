import YAML from 'yaml';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectReleaseStatus } from '../pipeline/release/project-release-status.mjs';
import { createAdmittedDevPlan, evaluate } from './releaseConditionsTestkit.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
async function workflow(name) { return YAML.parse(await readFile(join(repoRoot, '.github/workflows', name), 'utf8')); }
function needs(job) { return Array.isArray(job?.needs) ? job.needs : job?.needs ? [job.needs] : []; }

// REL-UNIFY-1209 step 2: release.yml owns both event identities; channel execution is shared.
test('scheduled dev enters release.yml and retires the competing nightly execution DAG', async () => {
  const entry = await workflow('release.yml');
  assert.deepEqual(entry.on.schedule, [{ cron: '17 2 * * *' }]);
  await assert.rejects(access(join(repoRoot, '.github/workflows/nightly-dev.yml')), { code: 'ENOENT' });
  assert.ok(entry.on.workflow_dispatch, 'hmaint retains the standard dispatch ingress');
  assert.equal(entry.jobs.plan_dev.uses, './.github/workflows/release-channel-plan.yml');
  const release = entry.jobs.release_channels;
  assert.equal(release.uses, './.github/workflows/release-channel.yml');
  const github = { event_name: 'schedule' }, matrix = { channel: 'dev' };
  const source = 'a'.repeat(40);
  const context = {
    release_preflight: { result: 'skipped', outputs: {} },
    plan_production: { result: 'skipped', outputs: { plan_json: '{"source_sha":"standard"}' } },
    plan_dev: { result: 'success', outputs: { plan_json: '{"source_sha":"dev"}' } },
    source_validation: { result: 'success', outputs: { source_sha: source } },
  };
  assert.deepEqual(evaluate(release.strategy.matrix.channel, {}, context, github), ['dev']);
  assert.equal(evaluate(release.with.environment, {}, context, github, {}, {}, matrix), 'dev');
  assert.ok(needs(release).includes('plan_dev'));
  assert.ok(needs(release).includes('source_validation'));
  assert.equal(evaluate(release.with.shared_plan_json, {}, context, github, {}, {}, matrix), context.plan_dev.outputs.plan_json);
  assert.equal(evaluate(release.with.shared_source_validation_sha, {}, context, github, {}, {}, matrix), source);
});

test('scheduled source selection preserves certified ancestors, forward-only publication, waiting and no-op', async () => {
  const entry = await workflow('release.yml');
  const source = entry.jobs.source_validation;
  assert.equal(source.uses, './.github/workflows/release-source-validation.yml');
  const sourceSha = 'a'.repeat(40);
  const context = {
    prepare_release_candidate: { result: 'success', outputs: { source_sha: sourceSha, ci_run_id: '123' } },
    release_preflight: { result: 'skipped', outputs: { source_sha: 'b'.repeat(40), source_branch: 'main' } },
  };
  const github = { event_name: 'schedule' }, inputs = { ci_run_id: '456' };
  assert.equal(evaluate(source.with.source_sha, inputs, context, github), sourceSha);
  assert.equal(evaluate(source.with.source_branch, inputs, context, github), 'dev');
  assert.equal(evaluate(source.with.ci_run_id, inputs, context, github), '123');
  const prepare = entry.jobs.prepare_release_candidate;
  const scripts = prepare.steps.map(step => step.run ?? '').join('\n');
  assert.match(scripts, /actions\/workflows\/tests\.yml\/runs\?branch=dev&event=push&status=success&per_page=100/);
  assert.match(scripts, /head_branch == "dev"/);
  assert.match(scripts, /source_sha=\$candidate_sha/);
  assert.doesNotMatch(scripts, /actions\/workflows\/tests\.yml\/runs\?[^\n]*head_sha=/);
  assert.match(scripts, /compare\/\$\{actual\}\.\.\.\$\{SOURCE_SHA\}/);
  assert.match(scripts, /blocked_ci/);
  assert.match(scripts, /already_current/);
  assert.match(prepare.outputs.decision, /steps\.release_need\.outputs\.decision/);
  assert.match(entry.jobs.plan_dev.if, /release_needed == 'true'/);
  assert.match(entry.jobs.nightly_waiting_for_ci.steps.map(step => step.run ?? '').join('\n'), /exit 1/);
  assert.match(entry.jobs.nightly_noop.if, /release_needed == 'false'/);
  assert.match(scripts, /Automated nightly dev release/);
});

test('dev admission queues one runner and binds its source without checking it out', async () => {
  const { jobs } = await workflow('release.yml');
  const roots = Object.entries(jobs).filter(([, job]) => needs(job).length === 0).map(([id]) => id).sort();
  assert.deepEqual(roots, ['prepare_release_candidate', 'release_preflight'], 'each entry admits on its own single runner');
  assert.deepEqual(needs(jobs.plan_dev), ['prepare_release_candidate']);
  const { steps, outputs } = jobs.prepare_release_candidate;
  const checkouts = steps.filter(step => step.uses?.startsWith('actions/checkout@'));
  assert.deepEqual(checkouts.map(step => step.with.ref), ['${{ job.workflow_sha }}'], 'only trusted control bytes are checked out');
  const actor = steps.findIndex(step => step.uses === './.github/actions/release-actor-guard');
  for (const id of ['resolve', 'identity', 'ci_evidence', 'release_need']) assert.ok(actor < steps.findIndex(step => step.id === id), `${id} follows actor admission`);
  assert.deepEqual(Object.keys(outputs).sort(), ['ci_run_id', 'decision', 'head_sha', 'release_message', 'release_needed', 'source_sha', 'waiting_for_ci']);
});

test('scheduled source decisions distinguish absent CI, certified ancestors, waiting heads and unchanged releases', async (t) => {
  const entry = await workflow('release.yml');
  const selection = entry.jobs.prepare_release_candidate.steps.find(step => step.id === 'ci_evidence');
  const releaseNeed = entry.jobs.prepare_release_candidate.steps.find(step => step.id === 'release_need');
  const scratch = await mkdtemp(join(tmpdir(), 'happier-scheduled-source-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  // gh is the external API boundary; execute both real source-decision shell steps.
  await writeFile(join(scratch, 'gh'), `#!/bin/sh
case "$2" in
  *actions/workflows/tests.yml/runs*) printf '%s\\n' "$CI_EVIDENCE" ;;
  *git/ref/tags/*) printf 'commit %s\\n' "$ROLLING_SHA" ;;
  *compare/*) printf '%s\\n' "$COMPARE_RESULT" ;;
  *actions/runs/*) printf '%s\\n' "$RUN_FACTS" ;;
  *) printf 'Unexpected API request: %s\\n' "$2" >&2; exit 93 ;;
esac
`, { mode: 0o755 });
  const source = 'a'.repeat(40), head = 'b'.repeat(40), old = 'c'.repeat(40);
  async function run(step, env) {
    const output = join(scratch, 'output'); await writeFile(output, '');
    const summary = join(scratch, 'summary'); await writeFile(summary, '');
    execFileSync('bash', ['-c', step.run], { cwd: repoRoot, env: { ...process.env,
      PATH: `${scratch}:${process.env.PATH}`, EVENT_NAME: 'schedule', GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary, GITHUB_REPOSITORY: 'happier-dev/happier',
      HEAD_SHA: head, ...env } });
    return Object.fromEntries((await readFile(output, 'utf8')).trim().split('\n').map(line => line.split('=')));
  }
  const absent = await run(selection, { CI_EVIDENCE: '', COMPARE_RESULT: 'ahead' });
  assert.equal(absent.ci_available, 'false');
  const unavailable = await run(releaseNeed, { SOURCE_SHA: absent.source_sha, CI_AVAILABLE: absent.ci_available });
  assert.deepEqual(unavailable, { release_needed: 'false', waiting_for_ci: 'true', decision: 'blocked_ci' });
  const certified = await run(selection, { CI_EVIDENCE: `123 ${source}`, COMPARE_RESULT: 'ahead' });
  assert.deepEqual(certified, { ci_run_id: '123', source_sha: source, ci_available: 'true' });
  await assert.rejects(run(selection, { CI_EVIDENCE: `123 ${source}`, COMPARE_RESULT: 'diverged' }), /not an ancestor/);
  const publish = await run(releaseNeed, { SOURCE_SHA: source, CI_AVAILABLE: 'true', ROLLING_SHA: old, COMPARE_RESULT: 'ahead' });
  assert.deepEqual(publish, { release_needed: 'true', waiting_for_ci: 'false', decision: 'publish' });
  await assert.rejects(run(releaseNeed, { SOURCE_SHA: source, CI_AVAILABLE: 'true', ROLLING_SHA: old, COMPARE_RESULT: 'behind' }));
  const waiting = await run(releaseNeed, { SOURCE_SHA: source, CI_AVAILABLE: 'true', ROLLING_SHA: source, COMPARE_RESULT: 'identical' });
  assert.deepEqual(waiting, { release_needed: 'false', waiting_for_ci: 'true', decision: 'blocked_ci' });
  const unchanged = await run(releaseNeed, { HEAD_SHA: source, SOURCE_SHA: source, CI_AVAILABLE: 'true', ROLLING_SHA: source, COMPARE_RESULT: 'identical' });
  assert.deepEqual(unchanged, { release_needed: 'false', waiting_for_ci: 'false', decision: 'already_current' });
  const manual = { EVENT_NAME: 'workflow_dispatch', PINNED_SOURCE: head, REQUESTED_CI_RUN_ID: '456' };
  const bound = await run(selection, { ...manual, RUN_FACTS: `${head} dev push completed success .github/workflows/tests.yml` });
  assert.deepEqual(bound, { ci_run_id: '456', source_sha: head, ci_available: 'true' });
  for (const facts of [`${source} dev push completed success .github/workflows/tests.yml`, `${head} feature push completed success .github/workflows/tests.yml`, `${head} dev pull_request completed success .github/workflows/tests.yml`, `${head} dev push completed failure .github/workflows/tests.yml`, `${head} dev push completed success .github/workflows/other.yml`]) {
    await assert.rejects(run(selection, { ...manual, RUN_FACTS: facts }), undefined, `manual CI run must be canonical dev push CI for the exact SHA: ${facts}`);
  }
  await assert.rejects(run(selection, { ...manual, REQUESTED_CI_RUN_ID: '45;6', RUN_FACTS: '' }));
  const manualWithoutCi = await run(releaseNeed, { EVENT_NAME: 'workflow_dispatch', SOURCE_SHA: head, CI_AVAILABLE: 'false' });
  assert.deepEqual(manualWithoutCi, { release_needed: 'false', waiting_for_ci: 'true', decision: 'blocked_ci' });
  const manualCertified = await run(releaseNeed, { EVENT_NAME: 'workflow_dispatch', SOURCE_SHA: head, CI_AVAILABLE: 'true', ROLLING_SHA: old, COMPARE_RESULT: 'ahead' });
  assert.deepEqual(manualCertified, { release_needed: 'true', waiting_for_ci: 'false', decision: 'publish' });
  // A manual request (or a rerun of an older one) must never move dev tags backwards.
  await assert.rejects(run(releaseNeed, { EVENT_NAME: 'workflow_dispatch', SOURCE_SHA: old, CI_AVAILABLE: 'true', ROLLING_SHA: head, COMPARE_RESULT: 'behind' }));
  // Re-requesting the current release republishes it, so a partial failure can be repaired.
  const manualRepair = await run(releaseNeed, { EVENT_NAME: 'workflow_dispatch', SOURCE_SHA: head, CI_AVAILABLE: 'true', ROLLING_SHA: head, COMPARE_RESULT: 'identical' });
  assert.deepEqual(manualRepair, { release_needed: 'true', waiting_for_ci: 'false', decision: 'publish' });
});

test('shared channel verifies exact immutable candidates before rolling promotion and native publication', async () => {
  const channel = await workflow('release-channel.yml');
  const verify = channel.jobs.verify_candidates;
  assert.equal(verify.uses, './.github/workflows/release-verify.yml');
  assert.match(verify.with.candidate_source_sha, /source_sha/);
  for (const [publish, promote, product] of [
    ['publish_cli_binaries', 'promote_cli_binaries', 'cli'],
    ['publish_hstack_binaries', 'promote_hstack_binaries', 'stack'],
    ['publish_server_runtime', 'promote_server_runtime', 'server'],
    ['publish_ui_web', 'promote_ui_web', 'ui_web'],
  ]) {
    assert.equal(channel.jobs[publish].with.publish_rolling, false);
    assert.ok(needs(verify).includes(publish));
    assert.match(verify.with[`candidate_${product}_version`], new RegExp(`needs\\.${publish}\\.outputs\\.version`));
    assert.ok(needs(channel.jobs[promote]).includes('verify_candidates'));
    assert.match(channel.jobs[promote].if, new RegExp(`${product}_verified == 'true'`));
    assert.match(channel.jobs[promote].with.authorized_sha, /source_sha/);
  }
  assert.ok(needs(channel.jobs.publish_ui_desktop).includes('verify_candidates'), 'desktop waits for its embedded CLI proof');
  assert.match(channel.jobs.publish_ui_desktop.if, /cli_verified == 'true'/);
  assert.ok(needs(channel.jobs.publish_ui_mobile).includes('verify_release_candidates'), 'dev mobile waits until every selected candidate is verified');
  assert.match(channel.jobs.publish_ui_mobile.if, /needs\.verify_release_candidates\.result == 'success'/);
  for (const native of ['publish_ui_mobile', 'publish_ui_desktop']) {
    assert.ok(needs(channel.jobs[native]).includes('plan'), `${native} consumes the source-admitted channel plan`);
    assert.ok(needs(channel.jobs.release_verify).includes(native));
  }
  for (const consumer of ['publish_ui_mobile', 'publish_ui_desktop', 'publish_docker']) {
    assert.ok(!needs(verify).includes(consumer), 'candidate proof must precede public consumers');
  }
  const referenceProof = channel.jobs.release_verify.steps.find(step => /resolve-authorized-release-source/.test(step.run ?? ''));
  assert.ok(referenceProof);
  assert.match(referenceProof.run, /ui-mobile/);
  assert.match(referenceProof.run, /ui-desktop/);
});

test('shared npm publication uses dev identity and only selected verified package versions', async () => {
  const channel = await workflow('release-channel.yml');
  const npm = channel.jobs.publish_npm;
  assert.equal(npm.uses, './.github/workflows/release-npm.yml');
  assert.equal(npm.permissions['id-token'], 'write');
  assert.ok(needs(npm).includes('verify_candidates'));
  const plan = { source_sha: 'a'.repeat(40), source_ref: 'dev', npm_publish_cli_needed: 'true', npm_publish_stack_needed: 'false', npm_publish_server_needed: 'false' };
  const context = { plan: { result: 'success', outputs: { value: JSON.stringify(plan) } } };
  assert.equal(evaluate(npm.with.npm_tag, { environment: 'dev' }, context), 'dev');
  assert.equal(evaluate(npm.with.channel, { environment: 'dev' }, context), 'dev');
  for (const [field, expected] of [['publish_cli', true], ['publish_stack', false], ['publish_server', false]]) assert.equal(evaluate(npm.with[field], { environment: 'dev' }, context), expected);
  assert.equal(evaluate(npm.with.authorized_sha, {}, context), plan.source_sha);
  assert.equal(evaluate(npm.with.promotion_source_ref, {}, context), 'dev');
});

test('dev issue advancement consumes the initial source snapshot only after exact rolling reference proof', async () => {
  const channel = await workflow('release-channel.yml');
  const snapshot = channel.jobs.snapshot_release_issues;
  const advance = channel.jobs.advance_release_issues;
  assert.equal(snapshot.permissions.issues, 'read');
  assert.equal(advance.permissions.issues, 'write');
  assert.ok(needs(advance).includes('snapshot_release_issues'));
  assert.ok(needs(advance).includes('release_verify'));
  const source = 'a'.repeat(40);
  const plan = { source_sha: source, source_head_sha: source };
  const context = {
    plan: { result: 'success', outputs: { value: JSON.stringify(plan) } },
    snapshot_release_issues: { result: 'success', outputs: { eligible: 'true' } },
    release_verify: { result: 'success' }, release_status: { result: 'failure' },
  };
  const inputs = { environment: 'dev', dry_run: false, combined_preview_production: false };
  assert.equal(Boolean(evaluate(snapshot.if, inputs, context)), true);
  assert.equal(Boolean(evaluate(advance.if, inputs, context)), true, 'verified dev rolling references advance even if a separate npm/Docker publication failed');
  context.release_verify.result = 'failure';
  assert.equal(Boolean(evaluate(advance.if, inputs, context)), false);
  context.release_verify.result = 'success';
  context.plan.outputs.value = JSON.stringify({ ...plan, source_head_sha: 'b'.repeat(40) });
  assert.equal(Boolean(evaluate(snapshot.if, inputs, context)), false, 'a certified ancestor cannot advance issues from a newer head');
  assert.equal(Boolean(evaluate(advance.if, inputs, context)), false);
  const reconcile = advance.steps.find(step => step.env?.SOURCE_ISSUES_JSON);
  assert.equal(reconcile.env.SOURCE_ISSUES_JSON, '${{ needs.snapshot_release_issues.outputs.source_issues_json }}');
  assert.equal(evaluate(reconcile.env.TO_STAGE, inputs, context), 'stage:dev');
  assert.match(reconcile.run, /reconcile-issue-stage\.mjs advance/);
  assert.match(reconcile.run, /--from-stage "stage:source"/);
});

test('every channel advances issues only to a later stage', async () => {
  const channel = await workflow('release-channel.yml');
  const job = channel.jobs.advance_release_issues;
  const step = job.steps.find(candidate => candidate.env?.SOURCE_ISSUES_JSON);
  // Empty snapshots validate every transition in the real reconciler without any GitHub request.
  for (const environment of ['dev', 'production']) {
    const run = spawnSync('bash', ['-c', step.run], { encoding: 'utf8', cwd: repoRoot, env: { ...process.env,
      GITHUB_REPOSITORY: 'happier-dev/happier', GITHUB_TOKEN: 'unused',
      SOURCE_ISSUES_JSON: '[]', DEV_ISSUES_JSON: '[]', PREVIEW_ISSUES_JSON: '[]',
      INCLUDE_PREVIEW_STAGE: String(evaluate(step.env.INCLUDE_PREVIEW_STAGE, { environment }, {})),
      TO_STAGE: evaluate(step.env.TO_STAGE, { environment }, {}),
    } });
    assert.equal(run.status, 0, `${environment}: ${run.stderr}`);
  }
});

test('nightly status projector emits the strict summarizer contract', () => {
  const sourceSha = 'a'.repeat(40);
  const producerEnv = {
      ...process.env,
      GITHUB_RUN_ID: '12345',
      RELEASE_RUN: '12345',
      RELEASE_RUN_URL: 'https://github.com/happier-dev/happier/actions/runs/12345',
      RELEASE_RUN_NAME: 'NIGHTLY — Dev Releases',
      SOURCE_SHA: sourceSha,
      CANDIDATE_RESULT: 'success',
      IMMUTABLE_VERIFICATION_RESULT: 'success',
      CLI_CANDIDATE_RESULT: 'success',
      CLI_CANDIDATE_VERSION: '0.2.10-dev.1',
      STACK_CANDIDATE_RESULT: 'success',
      STACK_CANDIDATE_VERSION: '0.2.10-dev.1',
      SERVER_CANDIDATE_RESULT: 'success',
      SERVER_CANDIDATE_VERSION: '0.2.10-dev.1',
      UI_WEB_CANDIDATE_RESULT: 'success',
      UI_WEB_CANDIDATE_VERSION: '0.2.10-dev.1',
      CLI_RESULT: 'success',
      STACK_RESULT: 'success',
      SERVER_RESULT: 'success',
      UI_WEB_RESULT: 'success',
      MOBILE_RESULT: 'success',
      DESKTOP_RESULT: 'success',
      DOCKER_RESULT: 'success',
      NPM_RESULT: 'success',
      POST_PROMOTION_RESULT: 'success',
      VERIFY_RESULT: 'success',
      PROMOTE_SERVER_RESULT: 'success',
      PROMOTE_HSTACK_RESULT: 'success',
      PROMOTE_CLI_RESULT: 'success',
      PROMOTE_UI_WEB_RESULT: 'success',
      UI_MOBILE_RESULT: 'success',
      UI_DESKTOP_RESULT: 'success',
      VERIFY_PROMOTED_RESULT: 'success',
  };
  const summary = projectReleaseStatus('nightly', producerEnv);

  assert.deepEqual(summary.run, {
    id: 12345,
    url: 'https://github.com/happier-dev/happier/actions/runs/12345',
    name: 'NIGHTLY — Dev Releases',
  });
  assert.equal(summary.terminal, 'published');
  assert.ok(summary.surfaces.every((surface) => surface.evidence === 'verified' || surface.evidence === 'accepted'));

  const unverifiedSummary = projectReleaseStatus('nightly', {
    ...producerEnv,
    IMMUTABLE_VERIFICATION_RESULT: 'failure',
  });
  for (const id of [
    'cli-immutable-candidate',
    'hstack-immutable-candidate',
    'server-immutable-candidate',
    'ui-web-immutable-candidate',
  ]) {
    const surface = unverifiedSummary.surfaces.find((entry) => entry.id === id);
    assert.equal(surface?.state, 'partial', `${id} must not become resumable without grouped candidate verification`);
    assert.equal(surface?.identity?.verified, false);
  }
});


for (const name of ['release.yml', 'release-channel.yml']) test(`${name} passes only declared reusable workflow inputs and all required inputs`, async () => {
  const caller = await workflow(name);
  for (const [id, job] of Object.entries(caller.jobs)) {
    if (!job.uses?.startsWith('./.github/workflows/')) continue;
    const called = await workflow(job.uses.split('/').at(-1));
    const inputs = called.on.workflow_call.inputs ?? {};
    for (const input of Object.keys(job.with ?? {})) assert.ok(Object.hasOwn(inputs, input), `${name}/${id}: undeclared ${input}`);
    for (const [input, schema] of Object.entries(inputs)) if (schema.required) assert.ok(Object.hasOwn(job.with ?? {}, input), `${name}/${id}: missing ${input}`);
  }
});

// Run 2 owner amendment: manual dev uses the same admitted execution policy.
test('manual dev and resume enter the dev plan without standard admission or production policy', async () => {
  const entry = await workflow('release.yml');
  for (const resume_run_id of ['', '123']) {
    const inputs = { channel: 'dev', resume_run_id };
    const github = { event_name: 'workflow_dispatch' };
    assert.equal(evaluate(entry.jobs.release_preflight.if, inputs, {}, github), false);
    assert.equal(evaluate(entry.jobs.prepare_release_candidate.if, inputs, {}, github), true);
    const context = { prepare_release_candidate: { result: 'success', outputs: { release_needed: 'true', source_sha: 'a'.repeat(40) } },
      plan_dev: { result: 'success', outputs: { plan_json: '{}' } }, release_preflight: { result: 'skipped', outputs: {} } };
    assert.equal(evaluate(entry.jobs.source_validation.if, inputs, context, github), true);
    assert.equal(evaluate(entry.jobs.source_validation.with.nightly, inputs, context, github), true);
    assert.equal(evaluate(entry.jobs.prepare_cli_production.with.channel, inputs, context, github), 'dev');
    assert.equal(evaluate(entry.jobs.prepare_cli_production.with.allow_stable, inputs, context, github), false);
    assert.equal(entry.jobs.plan_dev.with.request_json, '${{ toJSON(inputs) }}');
  }
});

test('manual dev entry rejects production fields, overrides and non-dev without hmaint', async () => {
  const { validateReleaseEntryInputs } = await import('../pipeline/release/validate-release-dispatch.mjs');
  for (const inputs of [{ channel: 'dev' }, { channel: 'dev', resume_run_id: '123' },
    { channel: 'dev', source_ref: 'a'.repeat(40), ci_run_id: '456' }]) {
    assert.doesNotThrow(() => validateReleaseEntryInputs(inputs));
  }
  for (const field of ['environment', 'confirm', 'deploy_targets', 'ui_expo_action', 'desktop_mode',
    'waive_ci', 'force_deploy', 'override_reason', 'waive_validation_suites', 'include_validation_suites',
    'authorized_promotion_source_sha', 'workflow_control_sha', 'hmaint_operation_id', 'hotfix_base_ref', 'release_notes_id']) {
    assert.throws(() => validateReleaseEntryInputs({ channel: 'dev', [field]: 'production' }), /dev/i, field);
  }
  assert.throws(() => validateReleaseEntryInputs({ channel: 'dev', validation_profile: 'hotfix' }), /dev/i);
  assert.throws(() => validateReleaseEntryInputs({ channel: 'dev', source_ref: 'dev' }), /SHA/);
  assert.throws(() => validateReleaseEntryInputs({ channel: 'dev', source_ref: 'a'.repeat(40) }), /ci_run_id/);
  assert.throws(() => validateReleaseEntryInputs({ environment: 'production' }), /hmaint/);
  assert.throws(() => validateReleaseEntryInputs({ channel: 'production' }), /hmaint/);
  assert.doesNotThrow(() => validateReleaseEntryInputs({environment: 'production',
    hmaint_operation_id: 'rel_12345678', hmaint_attempt_id: 'attempt_1',
    confirm: 'release dev to main', authorized_promotion_source_sha: 'a'.repeat(40)}));
});

test('manual dev schema defaults pass the real hosted policy step and preserve resume into the plan', async (t) => {
  const entry = await workflow('release.yml');
  const inputs = Object.fromEntries(Object.entries(entry.on.workflow_dispatch.inputs).map(([key, spec]) => [key, spec.default ?? '']));
  inputs.channel = 'dev'; inputs.resume_run_id = '123';
  const step = entry.jobs.prepare_release_candidate.steps.find(step => step.name === 'Validate release entry policy');
  execFileSync('bash', ['-c', step.run], { cwd: repoRoot, env: { ...process.env, REQUEST_JSON: JSON.stringify(inputs) } });
  const planner = (await workflow('release-channel-plan.yml')).jobs.plan;
  const compose = planner.steps.find(step => step.id === 'request');
  const scratch = await mkdtemp(join(tmpdir(), 'release-manual-resume-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const output = join(scratch, 'output');
  execFileSync('bash', ['-c', compose.run], { cwd: repoRoot, env: { ...process.env,
    REQUEST_JSON: JSON.stringify(inputs), ADMISSION_JSON: JSON.stringify({source_sha: 'a'.repeat(40)}),
    RELEASE_ENVIRONMENT: 'dev', GITHUB_OUTPUT: output } });
  const request = (await readFile(output, 'utf8')).trim().slice('request_json='.length);
  const resolver = planner.steps.find(step => step.id === 'resolve_resume');
  assert.equal(evaluate(resolver.with.origin_run_id, {}, {}, {}, {request: {outputs: {request_json: request}}}), '123');
  const plan = createAdmittedDevPlan();
  for (const key of ['deploy_ui_requested', 'deploy_server', 'deploy_website', 'deploy_docs', 'publish_homebrew']) {
    if (key in plan) assert.notEqual(plan[key], 'true', key);
  }
});

test('manual dev retains trusted dev control and rejects an actor without release authority', async (t) => {
  const entry = await workflow('release.yml');
  const admission = entry.jobs.prepare_release_candidate;
  const control = admission.steps.find(step => step.name === 'Reject cross-repository or untrusted nightly control');
  const env = { ...process.env, CALLER_REPOSITORY: 'happier-dev/happier', WORKFLOW_REPOSITORY: 'happier-dev/happier' };
  for (const ref of ['main', 'preview', 'untrusted']) {
    assert.throws(() => execFileSync('bash', ['-c', control.run], {env: {...env,
      WORKFLOW_REF: `happier-dev/happier/.github/workflows/release.yml@refs/heads/${ref}`}, stdio: 'pipe'}));
  }
  execFileSync('bash', ['-c', control.run], {env: {...env,
    WORKFLOW_REF: 'happier-dev/happier/.github/workflows/release.yml@refs/heads/dev'}});
  assert.ok(admission.steps.some(step => step.uses === './.github/actions/release-actor-guard' && !step.if));
  const action = YAML.parse(await readFile(join(repoRoot, '.github/actions/release-actor-guard/action.yml'), 'utf8'));
  const authorize = action.runs.steps.find(step => step.name === 'Verify triggering actor is in release admin team');
  const scratch = await mkdtemp(join(tmpdir(), 'manual-dev-actor-'));
  t.after(() => rm(scratch, {recursive: true, force: true}));
  // curl is the GitHub permission boundary; admission logic executes unchanged.
  await writeFile(join(scratch, 'curl'), `#!/bin/sh
while [ "$#" -gt 0 ]; do
  if [ "$1" = -o ]; then shift; printf '{"permission":"%s"}' "$TEST_PERMISSION" > "$1"; fi
  shift
done
printf 200
`, {mode: 0o755});
  const actorEnv = {...process.env, PATH: `${scratch}:${process.env.PATH}`, ACTOR: 'requester', ORG: 'happier-dev',
    TEAM_SLUG: 'release-admins', INPUT_TRUSTED_ACTORS: '', APP_TOKEN: '', REPO: 'happier-dev/happier', REPO_TOKEN: 'fixture'};
  assert.throws(() => execFileSync('bash', ['-c', authorize.run], {env: {...actorEnv, TEST_PERMISSION: 'read'}, stdio: 'pipe'}));
  execFileSync('bash', ['-c', authorize.run], {env: {...actorEnv, TEST_PERMISSION: 'admin'}, stdio: 'pipe'});
});
