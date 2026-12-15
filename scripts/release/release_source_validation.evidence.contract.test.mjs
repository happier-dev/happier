import { planGraph } from '../pipeline/release/release-graph.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';

test('only the canonical source validation feeds the hosted channel and desktop node admission', async () => {
  const { jobs } = parse(await readFile(join(repoRoot, '.github', 'workflows', 'release.yml'), 'utf8'));
  assert.deepEqual(Object.keys(jobs).filter(id => jobs[id].uses === './.github/workflows/release-source-validation.yml'), ['source_validation']);
  const channel = jobs.release_channels;
  assert.ok(channel.needs.includes('source_validation'));
  const ready = Object.fromEntries(channel.needs.map(id => [id, {
    result: ['release_preflight', 'plan_production', 'source_validation'].includes(id) ? 'success' : 'skipped',
  }]));
  assert.equal(evaluate(channel.if, { environment: 'production' }, ready), true);
  assert.equal(evaluate(channel.if, { environment: 'production' }, { ...ready, source_validation: { result: 'failure' } }), false);
  assert.ok(planGraph({ environment: 'production', desktopMode: 'build_only' }).some(({ id }) => id.startsWith('desktop:build-')));
});

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('default deployment targets prepare changed CLI and stack from one canonical plan while docs-only source prepares neither', async () => {
  const load = async name => parse(await readFile(join(repoRoot, '.github', 'workflows', name), 'utf8'));
  const root = await load('release.yml');
  for (const product of ['cli', 'stack', 'server', 'ui_web']) {
    assert.equal(root.jobs[`prepare_${product}_production`], undefined);
  }
  const graph = (bumpPlan) => planGraph({ environment: 'production', bumpPlan: {
    publish_cli_binaries: 'false', publish_stack: 'false', publish_server_runtime_needed: 'false', publish_ui_web_needed: 'false', ...bumpPlan,
  }, deployTargets: ['ui', 'server', 'website', 'docs'] });
  assert.deepEqual(graph({}), []);
  const selected = graph({ publish_cli_binaries: 'true', publish_stack: 'true' }).map(({ id }) => id);
  assert.ok(selected.includes('cli:publish'));
  assert.ok(selected.includes('stack:publish'));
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
  const failedProduction = { plan_production: { result: 'failure', outputs: { plan_json: '' } }, plan_dev: { result: 'success', outputs: { plan_json: '{"source_sha":"dev"}' } } };
  assert.equal(evaluate(rootChannel.with.shared_plan_json, {}, failedProduction, {}, {}, {}, { channel: 'production' }), '', 'failed production must never fall back to the dev plan');
  const admission = late.jobs.plan.steps.find(step => step.env?.SHARED_PREPARATION_SUCCESS);
  for (const [result, status] of [['true', 0], ['false', 1]]) {
    assert.equal(spawnSync('bash', ['-c', admission.run], { env: { ...process.env, SHARED_PREPARATION_SUCCESS: result } }).status, status, 'each channel must fail before effects when its own preparation failed');
  }
  const consumer = (await load('release-channel.yml')).jobs.plan;
  assert.equal(consumer.outputs.value, '${{ inputs.shared_plan_json }}');
  assert.ok(producer.jobs.plan.steps.some(step => step.id === 'bump_plan'));
  assert.ok(!consumer.steps.some(step => ['bump_plan', 'versioned_plan'].includes(step.id)), 'channel replay consumes the admitted plan without recomputing it');
});

test('one source validation and existing preparation calls consume the admitted scheduled dev candidate', async () => {
  const { jobs } = parse(await readFile(join(repoRoot, '.github/workflows/release.yml'), 'utf8'));
  const source = jobs.source_validation;
  const sha = 'a'.repeat(40);
  const needs = {
    release_preflight: { result: 'skipped', outputs: {} },
    prepare_release_candidate: { result: 'success', outputs: { source_sha: sha, ci_run_id: '123', release_needed: 'true' } },
    plan_dev: { result: 'success', outputs: { plan_json: JSON.stringify({ publish_cli_binaries: 'true', publish_stack: 'true', publish_server_runtime_needed: 'true', publish_ui_web_needed: 'true', reuse_ui_web_version: '', resume_cli_version: '', resume_stack_version: '', resume_server_version: '', resume_ui_web_version: '' }) } },
    plan_production: { result: 'skipped', outputs: {} },
  };
  const github = { event_name: 'schedule' };
  const run = expression => evaluate(expression, {}, needs, github);
  assert.equal(jobs.verify_source_ci, undefined, 'both entry policies consume one exact-source validation call');
  assert.equal(run(source.if), true);
  assert.equal(run(source.with.source_sha), sha);
  assert.equal(run(source.with.ci_run_id), '123');
  assert.equal(run(source.with.source_branch), 'dev');
  assert.equal(run(source.with.validation_profile), 'stable');
  assert.equal(run(source.with.nightly), true);
  for (const key of ['dry_run', 'waive_ci', 'force_deploy', 'resume_cli_requested', 'resume_stack_requested', 'resume_server_requested']) assert.equal(run(source.with[key]), false, key);
  for (const release_needed of ['false', '']) assert.equal(evaluate(source.if, {}, { ...needs, prepare_release_candidate: { ...needs.prepare_release_candidate, outputs: { ...needs.prepare_release_candidate.outputs, release_needed } } }, github), false, 'waiting and no-op do not certify another source');
  assert.ok(jobs.release_channels.needs.includes('source_validation'));
  for (const product of ['stack', 'server', 'ui_web']) {
    assert.equal(jobs[`prepare_${product}_production`], undefined);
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
});
