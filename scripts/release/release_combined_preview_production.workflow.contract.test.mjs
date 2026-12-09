import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { resolveNormalReleaseProfile } from '../pipeline/release-validation/resolve-profile.mjs';
import { admitRelease } from '../pipeline/release/admit-release.mjs';
import { parse } from 'yaml';
import { evaluate as evaluateCondition } from './releaseConditionsTestkit.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

async function workflow(name) {
  return parse(await readFile(join(repoRoot, '.github', 'workflows', name), 'utf8'));
}

test('the top-level release authority retains standard combined plumbing through one channel matrix', async () => {
  const release = await workflow('release.yml');
  assert.ok(release.on.workflow_dispatch.inputs.environment.options.includes('production'));
  assert.ok(!release.on.workflow_dispatch.inputs.environment.options.includes('preview'));
  const channel = release.jobs.release_channels;
  assert.equal(channel.uses, './.github/workflows/release-channel.yml');
  assert.deepEqual(evaluateCondition(channel.strategy.matrix.channel, { environment: 'preview-and-production' }, {
    schedule_admission: { outputs: { channels: '' } }, release_preflight: { outputs: { channels: '["preview","production"]' } },
  }), ['preview', 'production']);
  const confirm = (environment, matrixChannel) => Function('inputs', 'matrix', `return ${channel.with.confirm.slice(3, -2)};`)({ environment }, { channel: matrixChannel });
  assert.equal(confirm('preview-and-production', 'preview'), 'release dev to preview');
  assert.equal(confirm('preview-and-production', 'production'), 'release dev to main');
  assert.equal(channel.with.authorized_promotion_source_sha, '${{ needs.prepare_release_candidate.outputs.source_sha || needs.release_preflight.outputs.source_sha }}');
  assert.ok(release.jobs.snapshot_release_issues.outputs.preview_issues_json);
  const snapshot = release.jobs.snapshot_release_issues.steps.find(step => step.id === 'snapshot');
  assert.equal(snapshot.env.CANDIDATE_SHA, '${{ needs.release_preflight.outputs.source_sha }}');
  for (const line of snapshot.run.split('\n').filter(line => line.includes('reconcile-issue-stage.mjs snapshot'))) {
    assert.match(line, /--candidate-sha "\$CANDIDATE_SHA"/u);
  }
  assert.deepEqual(release.jobs.advance_release_issues.needs, ['snapshot_release_issues', 'release_channels']);
  assert.doesNotMatch(release.jobs.advance_release_issues.if, /needs\.release_channels\.outputs/u, 'matrix output races cannot decide issue advancement');
});

test('channel publication consumes shared source evidence without duplicating source gates', async () => {
  const [release, channel, sourceValidation] = await Promise.all([
    workflow('release.yml'), workflow('release-channel.yml'), workflow('release-source-validation.yml'),
  ]);
  assert.equal(channel.on.workflow_dispatch, undefined);
  assert.ok(channel.on.workflow_call);
  assert.equal(channel.concurrency.group, 'release-channel-${{ inputs.environment }}');
  for (const owner of [release, channel]) {
    for (const job of ['mysql_db_contract', 'platform_service_validation', 'trust_root_validation']) assert.equal(owner.jobs[job], undefined);
    assert.doesNotMatch(JSON.stringify(owner.jobs.release_preflight ?? owner.jobs.plan), /verify-existing-ci\.mjs/u);
  }
  assert.equal(release.jobs.source_validation.uses, './.github/workflows/release-source-validation.yml');
  assert.equal(release.jobs.source_validation.with.source_sha, '${{ needs.prepare_release_candidate.outputs.source_sha || needs.release_preflight.outputs.source_sha }}');
  assert.equal(release.jobs.release_preflight.steps.find(step => step.id === 'source').env.AUTHORIZED_PROMOTION_SOURCE_SHA, '${{ inputs.authorized_promotion_source_sha }}');
  assert.equal(sourceValidation.on.workflow_call.inputs.base_refs.type, 'string');
  const shared = release.jobs.release_channels;
  assert.ok(shared.needs.includes('source_validation'));
  for (const field of ['sha', 'ci_result', 'mysql_result', 'platform_result', 'trust_roots_result']) {
    const input = field === 'sha' ? 'shared_source_validation_sha' : 'shared_' + field;
    const output = field === 'sha' ? 'source_sha' : field;
    assert.equal(shared.with[input], '${{ needs.source_validation.outputs.' + output + ' }}');
  }
  assert.equal(release.on.workflow_dispatch.inputs.validation_profile.default, 'auto');
  assert.match(release.jobs.release_preflight.steps.find(step => step.id === 'profile').env.VALIDATION_PROFILE, /preview-and-production.*stable.*integrated/u);
  const advance = release.jobs.advance_release_issues;
  const reconcile = advance.steps.find(step => step.env?.TO_STAGE);
  assert.equal(reconcile.env.TO_STAGE, '${{ steps.channel_status.outputs.to_stage }}');
  assert.equal(reconcile.if, "${{ steps.channel_status.outputs.to_stage != '' }}");
  assert.match(reconcile.run, /--from-stage "stage:source"[\s\S]*--to-stage "\$TO_STAGE"/u);
  assert.match(reconcile.run, /--from-stage "stage:dev"[\s\S]*--to-stage "\$TO_STAGE"/u);
  assert.match(reconcile.run, /if \[ "\$TO_STAGE" = "stage:stable" \]; then[\s\S]*--from-stage "stage:preview"[\s\S]*--to-stage "\$TO_STAGE"/u);
  await assert.rejects(readFile(join(repoRoot, '.github/workflows/release-preview-and-production.yml')), { code: 'ENOENT' });
});

test('trusted channel control admits the top-level OIDC caller and rejects a leaf or obsolete caller', async () => {
  const [root, channel, npm] = await Promise.all([
    workflow('release.yml'), workflow('release-channel.yml'), workflow('release-npm.yml'),
  ]);
  // GitHub's reusable-workflow OIDC contract keeps caller workflow_ref distinct
  // from the called job_workflow_ref; npm validates the calling workflow name.
  const env = {
    ...process.env,
    CALLER_REPOSITORY: 'happier-dev/happier', WORKFLOW_REPOSITORY: 'happier-dev/happier',
    CALLER_WORKFLOW_REF: 'happier-dev/happier/.github/workflows/release.yml@refs/heads/dev',
    WORKFLOW_REF: 'happier-dev/happier/.github/workflows/release-channel.yml@refs/heads/dev',
  };
  const admitted = overrides => evaluateCondition(channel.jobs.plan.if, {}, {}, {
    repository: overrides.CALLER_REPOSITORY ?? env.CALLER_REPOSITORY,
    workflow_ref: overrides.CALLER_WORKFLOW_REF ?? env.CALLER_WORKFLOW_REF,
    event_name: 'workflow_dispatch', ref: 'refs/heads/dev',
  });
  assert.equal(admitted({}), true);
  for (const caller of ['release-channel.yml', 'release-preview-and-production.yml']) {
    assert.equal(admitted({ CALLER_WORKFLOW_REF: `happier-dev/happier/.github/workflows/${caller}@refs/heads/dev` }), false);
  }
  assert.equal(admitted({ CALLER_REPOSITORY: 'fork/happier' }), false);
  assert.equal(root.permissions['id-token'], 'write');
  assert.equal(root.jobs.release_channels.permissions['id-token'], 'write');
  assert.equal(channel.jobs.publish_npm.permissions['id-token'], 'write');
  assert.equal(channel.jobs.publish_npm.uses, './.github/workflows/release-npm.yml');
  assert.ok(Object.values(npm.jobs).some(job => job.permissions?.['id-token'] === 'write'));
  // Characterized GitHub limit: https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#onworkflow_dispatchinputs
  assert.ok(Object.keys(root.on.workflow_dispatch.inputs).length <= 25);
});

test('combined confirmation and automatic profile reach production admission through the existing owners', async () => {
  const root = await workflow('release.yml');
  const sourceSha = 'a'.repeat(40);
  const step = root.jobs.release_preflight.steps.find(entry => entry.name === 'Bind combined release to one explicit approved dev candidate');
  const env = { ...process.env, ENVIRONMENT: 'preview-and-production', CONFIRM: 'release dev to preview and main', SOURCE_SHA: sourceSha, CANDIDATE_RUN_ID: '' };
  assert.equal(spawnSync('bash', ['-c', step.run], { env }).status, 0);
  assert.notEqual(spawnSync('bash', ['-c', step.run], { env: { ...env, CONFIRM: 'release dev to preview' } }).status, 0);
  assert.notEqual(spawnSync('bash', ['-c', step.run], { env: { ...env, SOURCE_SHA: '' } }).status, 0);
  const expression = root.jobs.release_preflight.steps.find(entry => entry.id === 'profile').env.VALIDATION_PROFILE;
  const evaluate = inputs => Function('inputs', `return ${expression.replace(/^\$\{\{\s*|\s*\}\}$/gu, '')};`)(inputs);
  assert.deepEqual(resolveNormalReleaseProfile(evaluate({ environment: 'preview', validation_profile: 'auto' })), { profile: 'integrated', checksProfile: 'fast' });
  const profile = resolveNormalReleaseProfile(evaluate({ environment: env.ENVIRONMENT, validation_profile: 'auto' }));
  assert.deepEqual(profile, { profile: 'stable', checksProfile: 'full' });
  assert.deepEqual(admitRelease({
    checksProfile: profile.checksProfile, environment: 'production', plannedSourceSha: sourceSha, validatedSourceSha: sourceSha,
    ciResult: 'success', publishServerRuntimeNeeded: false, publishCliBinariesNeeded: false,
    risks: { mysqlContract: false, platformServices: false, trustRoots: false },
    gates: { mysql: 'skipped', platform: 'skipped', trustRoots: 'skipped' },
  }), { admitted: true });
});
