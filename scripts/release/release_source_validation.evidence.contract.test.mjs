import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';

test('unsigned desktop preparation overlaps source validation while each channel admits only its own preparation', async () => {
  const { jobs } = parse(await readFile(join(repoRoot, '.github', 'workflows', 'release.yml'), 'utf8'));
  assert.equal(Object.values(jobs).filter(job => job.uses === './.github/workflows/release-source-validation.yml').length, 1);
  for (const environment of ['preview', 'production']) {
    const prepare = jobs[`prepare_desktop_${environment}`];
    assert.ok(prepare, 'unsigned desktop preparation must start before platform validation finishes');
    assert.deepEqual(prepare.needs, ['release_preflight', `plan_${environment}`]);
    assert.equal(prepare.uses, './.github/workflows/build-tauri.yml');
    assert.equal(prepare.with.preparation_only, true);
    assert.equal(prepare.with.publish_release, false);
    assert.equal(prepare.with.source_ref, '${{ needs.release_preflight.outputs.source_sha }}');
    assert.equal(prepare.with.release_notes_id, '${{ inputs.release_notes_id }}');
    const needs = { release_preflight: { result: 'success' }, [`plan_${environment}`]: { result: 'success', outputs: { plan_json: JSON.stringify({ deploy_ui_requested: 'true', deploy_ui_desktop_mode: 'build_only' }) } } };
    const inputs = { environment, dry_run: false, resume_run_id: '' };
    assert.equal(evaluate(prepare.if, inputs, needs), true);
    for (const overrides of [{ dry_run: true }, { resume_run_id: '42' }]) {
      assert.equal(evaluate(prepare.if, { ...inputs, ...overrides }, needs), false);
    }
    for (const overrides of [{ deploy_ui_requested: 'false' }, { deploy_ui_desktop_mode: 'none' }]) {
      const plan = { deploy_ui_requested: 'true', deploy_ui_desktop_mode: 'build_only', ...overrides };
      assert.equal(evaluate(prepare.if, inputs, { ...needs, [`plan_${environment}`]: { result: 'success', outputs: { plan_json: JSON.stringify(plan) } } }), false);
    }
    const channel = jobs.release_channels;
    assert.ok(channel.needs.includes('source_validation'));
    assert.ok(channel.needs.includes(`prepare_desktop_${environment}`));
    assert.equal(channel.with.shared_desktop_prepared, "${{ needs[format('prepare_desktop_{0}', matrix.channel)].result == 'success' }}");
    const channelNeeds = Object.fromEntries(Object.keys(jobs).map(id => [id, { result: 'success' }]));
    const preparationAdmitted = needs => evaluate(channel.with.shared_preparation_success, inputs, needs, {}, {}, {}, { channel: environment });
    assert.equal(evaluate(channel.if, inputs, channelNeeds), true);
    assert.equal(preparationAdmitted(channelNeeds), true);
    assert.equal(evaluate(channel.if, inputs, { ...channelNeeds, source_validation: { result: 'failure' } }), false);
    for (const product of ['desktop', 'cli', 'stack', 'server', 'ui_web']) {
      assert.equal(preparationAdmitted({ ...channelNeeds, [`prepare_${product}_${environment}`]: { result: 'failure' } }), false);
      assert.equal(preparationAdmitted({ ...channelNeeds, [`prepare_${product}_${environment}`]: { result: 'skipped' } }), true);
      const other = environment === 'production' ? 'preview' : 'production';
      assert.equal(preparationAdmitted({ ...channelNeeds, [`plan_${other}`]: { result: 'failure', outputs: {} }, [`prepare_${product}_${other}`]: { result: 'failure' } }), true);
    }
    assert.equal(preparationAdmitted({ ...channelNeeds, [`plan_${environment}`]: { result: 'failure', outputs: {} } }), false);
    assert.equal(evaluate(prepare.if, inputs, { ...needs, [`plan_${environment}`]: { result: 'failure', outputs: {} } }), false);
  }
});

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('default deployment targets prepare changed CLI and stack from one canonical plan while docs-only source prepares neither', async () => {
  const load = async name => parse(await readFile(join(repoRoot, '.github', 'workflows', name), 'utf8'));
  const root = await load('release.yml');
  const needs = { release_preflight: { result: 'success', outputs: { deploy_targets: 'ui,server,website,docs' } }, plan_production: { result: 'success', outputs: { plan_json: JSON.stringify({ publish_cli_binaries_needed: 'true', publish_stack: 'true' }) } } };
  const inputs = { environment: 'production', dry_run: false, resume_run_id: '' };
  for (const product of ['cli', 'stack']) {
    assert.equal(evaluate(root.jobs[`prepare_${product}_production`].if, inputs, needs), true, `${product} selection belongs to the canonical plan, not deploy_targets`);
    assert.equal(evaluate(root.jobs[`prepare_${product}_production`].if, inputs, { ...needs, plan_production: { result: 'success', outputs: { plan_json: JSON.stringify({ publish_cli_binaries_needed: 'false', publish_stack: 'false' }) } } }), false, 'a docs-only release cannot depend on unused unsigned builds');
  }
  const producer = await load('release-channel-plan.yml');
  assert.equal(producer.on.workflow_call.outputs.plan_json.value, '${{ toJSON(jobs.plan.outputs) }}');
  const late = await load('release-channel.yml');
  for (const [id, job] of Object.entries(late.jobs)) {
    if (typeof job.if === 'string' && job.if.includes('fromJSON(needs.plan.outputs.value')) {
      const needs = Object.fromEntries(Object.keys(late.jobs).map(key => [key, { result: key === 'plan' ? 'failure' : 'skipped', outputs: { value: '' } }]));
      assert.doesNotThrow(() => evaluate(job.if, { dry_run: false, environment: 'production' }, needs), `${id} must settle after a failed plan without parsing an absent output`);
    }
  }
  const rootChannel = root.jobs.release_channels;
  const failedProduction = { plan_production: { result: 'failure', outputs: { plan_json: '' } }, plan_preview: { result: 'success', outputs: { plan_json: '{"source_sha":"preview"}' } } };
  assert.equal(evaluate(rootChannel.with.shared_plan_json, {}, failedProduction, {}, {}, {}, { channel: 'production' }), '', 'failed production must never fall back to the preview plan');
  const admission = late.jobs.plan.steps.find(step => step.env?.SHARED_PREPARATION_SUCCESS);
  for (const [result, status] of [['true', 0], ['false', 1]]) {
    assert.equal(spawnSync('bash', ['-c', admission.run], { env: { ...process.env, SHARED_PREPARATION_SUCCESS: result } }).status, status, 'each channel must fail before effects when its own preparation failed');
  }
  const consumer = (await load('release-channel.yml')).jobs.plan;
  assert.equal(consumer.outputs.value, '${{ inputs.shared_plan_json }}');
  assert.ok(producer.jobs.plan.steps.some(step => step.id === 'bump_plan'));
  assert.ok(!consumer.steps.some(step => ['bump_plan', 'versioned_plan'].includes(step.id)), 'channel replay consumes the admitted plan without recomputing it');
});

test('all four unsigned publishers prepare before source validation and finalize the allocated version afterwards', async () => {
  const load = async name => parse(await readFile(join(repoRoot, '.github', 'workflows', name), 'utf8'));
  const root = await load('release.yml');
  const channel = await load('release-channel.yml');
  for (const [product, file, publisher] of [
    ['cli', 'publish-cli-binaries.yml', 'publish_cli_binaries'],
    ['stack', 'publish-hstack-binaries.yml', 'publish_hstack_binaries'],
    ['server', 'publish-server-runtime.yml', 'publish_server_runtime'],
    ['ui_web', 'publish-ui-web.yml', 'publish_ui_web'],
  ]) {
    const workflow = await load(file);
    assert.equal(workflow.on.workflow_call.inputs.preparation_only?.default, false, `${product} needs an unsigned phase`);
    assert.equal(workflow.on.workflow_call.inputs.prepared_version?.default, '');
    assert.match(workflow.on.workflow_call.outputs.version.value, /jobs\.prepare\.outputs\.version/u);
    for (const environment of ['preview', 'production']) {
      const prepared = root.jobs[`prepare_${product}_${environment}`];
      assert.deepEqual(prepared.needs, ['release_preflight', `plan_${environment}`]);
      assert.equal(prepared.with.preparation_only, true);
      assert.equal(prepared.with.publish_rolling, false);
      assert.equal(prepared.with.source_ref, '${{ needs.release_preflight.outputs.source_sha }}');
      assert.equal(prepared.with.authorized_sha, prepared.with.source_ref);
      assert.equal(prepared.with.channel, environment === 'production' ? 'stable' : 'preview');
      const needs = { release_preflight: { result: 'success', outputs: { deploy_targets: 'all', publish_ui_web: 'true' } }, [`plan_${environment}`]: { result: 'success', outputs: { plan_json: JSON.stringify({ publish_cli_binaries_needed: 'true', publish_stack: 'true', publish_server_runtime_needed: 'true', publish_ui_web_needed: 'true', reuse_ui_web_version: '' }) } } };
      const inputs = { environment, dry_run: false, resume_run_id: '' };
      assert.equal(evaluate(prepared.if, inputs, needs), true, `${product}:${environment} unsigned preparation must be reachable`);
      assert.equal(evaluate(prepared.if, { ...inputs, environment: 'preview-and-production' }, needs), true);
      assert.equal(evaluate(prepared.if, { ...inputs, dry_run: true }, needs), false);
      assert.equal(evaluate(prepared.if, { ...inputs, resume_run_id: '42' }, needs), false);
      const release = root.jobs.release_channels;
      assert.ok(release.needs.includes(`prepare_${product}_${environment}`));
      assert.equal(release.with[`shared_prepared_${product}_version`], `\${{ needs[format('prepare_${product}_{0}', matrix.channel)].outputs.version }}`);
    }
    assert.equal(channel.on.workflow_call.inputs[`shared_prepared_${product}_version`]?.default, '');
    assert.equal(channel.jobs[publisher].with.prepared_version, `\${{ inputs.shared_prepared_${product}_version }}`);
    for (const [id, job] of Object.entries(workflow.jobs)) {
      if (id.startsWith('build_') || id === 'prepare_ui') {
        assert.match(job.if, /inputs\.prepared_version == ''/u, `${product}:${id} must consume the prepared build`);
        assert.equal(evaluate(job.if, { prepared_version: '0.2.0' }, {}), false, `${product}:${id} must not rebuild admitted candidates`);
      }
      if (id.startsWith('finalize_') || id === 'publish' || id === 'admit_publication' || id === 'attest_native') {
        assert.match(job.if, /inputs\.preparation_only != true/u, `${product}:${id} cannot run before source validation`);
        assert.equal(evaluate(job.if, { preparation_only: true }, {}), false, `${product}:${id} must stay off during unsigned preparation`);
      }
    }
    const allocation = workflow.jobs.prepare.steps.find(step => step.id === 'version');
    assert.equal(allocation.env.PREPARED_VERSION, '${{ inputs.prepared_version }}');
    assert.match(allocation.run, /--version "\$PREPARED_VERSION"/u);
  }
});

test('unsigned server preparation defers source contracts to the admitted finalize phase', () => {
  const result = spawnSync(process.execPath, ['scripts/pipeline/release/publish-server-runtime.mjs', '--channel', 'preview', '--phase', 'build-candidate', '--run-contracts', 'false', '--check-installers', 'false', '--dry-run'], {
    cwd: repoRoot, encoding: 'utf8', env: { ...process.env, GH_REPO: 'happier-dev/happier', GH_TOKEN: '', HAPPIER_RELEASE_SOURCE_CONTRACTS_RESULT: '', HAPPIER_RELEASE_PUBLISHED_VERSIONS_JSON: JSON.stringify({ github: {}, npm: {} }) },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /test:release:contracts/u);
});

async function readEvidenceScript() {
  const workflow = parse(await readFile(join(repoRoot, '.github', 'workflows', 'release-source-validation.yml'), 'utf8'));
  const step = Object.values(workflow.jobs).flatMap((job) => job.steps ?? []).find((candidate) => candidate.id === 'evidence');
  assert.ok(step?.run, 'expected the source-validation evidence step');
  return step.run;
}

async function runEvidence(env) {
  const dir = await mkdtemp(join(tmpdir(), 'source-evidence-'));
  try {
    const output = join(dir, 'output');
    const result = spawnSync('bash', ['-c', await readEvidenceScript()], {
      env: {
        PATH: process.env.PATH,
        GITHUB_OUTPUT: output,
        DRY_RUN: 'false',
        SOURCE_PLAN_RESULT: 'success',
        SOURCE_SHA: 'a'.repeat(40),
        SOURCE_CONTRACTS_RESULT: 'success',
        RUN_MYSQL: 'true',
        RUN_PLATFORM: 'true',
        RUN_TRUST_ROOTS: 'true',
        TRUST_ROOTS_RESULT: 'success',
        ...env,
      },
      encoding: 'utf8',
    });
    return result.status;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('a CI waiver accepts the source-only MySQL and platform gates it skips', async () => {
  // Release run 45608053282: waive_ci skipped both jobs, then this projection required them.
  assert.equal(await runEvidence({ WAIVE_CI: 'true', CI_RESULT: 'skipped', MYSQL_RESULT: 'skipped', PLATFORM_RESULT: 'skipped' }), 0);
});

test('without a waiver the selected MySQL and platform gates must succeed', async () => {
  const passing = { WAIVE_CI: 'false', CI_RESULT: 'success', MYSQL_RESULT: 'success', PLATFORM_RESULT: 'success' };
  assert.equal(await runEvidence(passing), 0);
  assert.notEqual(await runEvidence({ ...passing, MYSQL_RESULT: 'skipped' }), 0);
  assert.notEqual(await runEvidence({ ...passing, PLATFORM_RESULT: 'failure' }), 0);
});

test('a waiver still requires source contracts and selected trust roots', async () => {
  const waived = { WAIVE_CI: 'true', CI_RESULT: 'skipped', MYSQL_RESULT: 'skipped', PLATFORM_RESULT: 'skipped' };
  assert.notEqual(await runEvidence({ ...waived, SOURCE_CONTRACTS_RESULT: 'failure' }), 0);
  assert.notEqual(await runEvidence({ ...waived, TRUST_ROOTS_RESULT: 'skipped' }), 0);
});

test('one publisher phase admission rejects mixed unsigned, prepared, retry and resume requests before effects', async () => {
  const { validatePublisherPhaseInputs } = await import('../pipeline/release/lib/release-arguments.mjs');
  assert.equal(typeof validatePublisherPhaseInputs, 'function');
  const exact = { authorizedSha: 'a'.repeat(40) };
  for (const phase of [{}, { preparationOnly: true }, { preparedVersion: '0.2.0' }]) {
    assert.doesNotThrow(() => validatePublisherPhaseInputs({ ...exact, ...phase }));
  }
  for (const phase of [{ preparationOnly: true }, { preparedVersion: '0.2.0' }]) {
    for (const recovery of [{ retryVersion: '0.2.0' }, { resumeVersion: '0.2.0' }]) {
      assert.throws(() => validatePublisherPhaseInputs({ ...exact, ...phase, ...recovery }), /mutually exclusive/);
    }
    for (const authorizedSha of ['', 'dev', 'A'.repeat(40)]) assert.throws(() => validatePublisherPhaseInputs({ ...phase, authorizedSha }), /authorized_sha/);
  }
  assert.throws(() => validatePublisherPhaseInputs({ ...exact, preparationOnly: true, preparedVersion: '0.2.0' }), /mutually exclusive/);
  const load = async name => parse(await readFile(join(repoRoot, '.github', 'workflows', name), 'utf8'));
  for (const file of ['publish-cli-binaries.yml', 'publish-hstack-binaries.yml', 'publish-server-runtime.yml', 'publish-ui-web.yml']) {
    const { jobs } = await load(file);
    const steps = jobs.prepare.steps;
    const guard = steps.find(step => step.name === 'Validate same-run unsigned phase inputs');
    const guardIndex = steps.indexOf(guard);
    assert.match(guard.run, /node scripts\/pipeline\/release\/lib\/release-arguments\.mjs/);
    assert.ok(steps.findIndex(step => step.uses?.startsWith('actions/setup-node@')) < guardIndex);
    assert.ok(guardIndex < steps.findIndex(step => step.name === 'Authorize release actor'));
    for (const [id, job] of Object.entries(jobs).filter(([id]) => id.startsWith('promote_existing'))) {
      assert.equal(evaluate(job.if, { retry_version: '0.2.0', resume_version: '' }, { prepare: { result: 'failure' } }), false, `${file}/${id} cannot publish after rejected preparation`);
    }
  }
});
