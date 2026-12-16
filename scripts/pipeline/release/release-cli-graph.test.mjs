import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { parse } from 'yaml';
import { evaluate } from '../../release/releaseConditionsTestkit.mjs';
import { projectReleaseStatus } from './project-release-status.mjs';
import { resolveReleaseResume } from './resolve-release-resume.mjs';

const repo = new URL('../../../', import.meta.url);
const workflow = async (name) => parse(await readFile(new URL(`.github/workflows/${name}.yml`, repo), 'utf8'));
const operation = import('./run-release-operation.mjs').catch((error) => {
  if (error.code !== 'ERR_MODULE_NOT_FOUND' || !error.message.includes("Cannot find module '" + new URL('./run-release-operation.mjs', import.meta.url).pathname + "'")) throw error;
  return {};
});
const repository = 'happier-dev/happier';
const workflowPath = '.github/workflows/release.yml';
const sourceSha = 'a'.repeat(40);
const controlSha = 'b'.repeat(40);
const version = '0.3.0-alpha.218';
const parentRunId = '720';
const runUrl = `https://github.com/${repository}/actions/runs/${parentRunId}`;
const operationId = 'rel_example_1234';
const request = {
  sourceSha, controlSha, parentRunId, repository, version, baseVersion: '0.3.0', environment: 'alpha',
  selected: true, plannedSourceSha: sourceSha, validatedSourceSha: sourceSha,
  ciResult: 'success', checksProfile: 'full', mutagenResult: 'success',
  dryRun: false, publishCliBinariesNeeded: true, publishServerRuntimeNeeded: false,
  risks: { mysqlContract: false, platformServices: true, trustRoots: false },
  gates: { mysql: 'skipped', platform: 'success', trustRoots: 'skipped' },
};
const github = {
  GITHUB_REPOSITORY: repository,
  WORKFLOW_REPOSITORY: repository,
  WORKFLOW_REF: `${repository}/${workflowPath}@refs/heads/v0.3`,
  CONTROL_SHA: controlSha,
  GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_ACTOR: 'happier-release-bot[bot]',
  GITHUB_TRIGGERING_ACTOR: 'happier-release-bot[bot]',
};

test('the existing public release dispatch has one CLI graph path', async () => {
  const { on, jobs } = await workflow('release');
  assert.equal(Object.keys(on.workflow_dispatch.inputs).length, 25);
  for (const field of ['public_sdk_release_approval', 'workflow_control_sha', 'authorized_promotion_source_sha',
    'hmaint_operation_id', 'hmaint_attempt_id', 'candidate_run_id', 'candidate_version', 'candidate_source_sha']) {
    assert.ok(on.workflow_dispatch.inputs[field], field);
  }
  const channels = await workflow('release-channel');
  const livePublishers = [...Object.values(jobs), ...Object.values(channels.jobs)]
    .filter((job) => job.uses === './.github/workflows/publish-cli-binaries.yml');
  assert.deepEqual(livePublishers.map((job) => job.name ?? job.uses), []);
  await assert.rejects(readFile(new URL('.github/workflows/publish-cli-binaries.yml', repo)), { code: 'ENOENT' });
  const nodeInputs = { environment: 'production', deploy_targets: 'cli-graph/cli:build' };
  const event = { event_name: 'workflow_dispatch' };
  assert.equal(evaluate(jobs.admit_cli_graph_node.if, nodeInputs, {}, event), true);
  for (const id of ['release_preflight', 'prepare_release_candidate', 'scheduled_idle_status']) {
    assert.equal(evaluate(jobs[id].if, nodeInputs, {}, event), false, id);
  }
  assert.equal(evaluate(jobs.admit_cli_graph_node.if, { ...nodeInputs, deploy_targets: 'cli' }, {}, event), false);
  assert.equal(channels.jobs.release_status.steps.find(step => step.env?.CLI_VERSION).env.CLI_VERSION,
    '${{ needs.publish_cli_binaries.outputs.version }}');
  for (const job of Object.values(jobs).filter(job => job.if?.includes('outputs.request'))) {
    assert.ok(job.needs.includes('admit_cli_graph_node'));
  }
});

test('release node transport refuses another source, missing CI and another actor', async () => {
  const { projectNodeDispatch, admitNodeDispatch } = await operation;
  assert.equal(typeof admitNodeDispatch, 'function', 'the coordinator provides node admission');
  const inputs = projectNodeDispatch({ id: 'cli:build' }, request);
  assert.equal(admitNodeDispatch(inputs, github).sourceSha, sourceSha);
  assert.throws(() => admitNodeDispatch({ ...inputs, authorized_promotion_source_sha: 'f'.repeat(40) }, github), /exact admitted source/);
  const failedCi = projectNodeDispatch({ id: 'cli:build' }, { ...request, ciResult: 'failure' });
  assert.throws(() => admitNodeDispatch(failedCi, github), /successful exact-SHA CI/);
  assert.throws(() => admitNodeDispatch(inputs, { ...github, GITHUB_ACTOR: 'another-maintainer' }), /release App actor/);
  assert.throws(() => admitNodeDispatch(inputs, { ...github, GITHUB_TRIGGERING_ACTOR: 'another-maintainer' }), /release App actor/);
  assert.throws(() => admitNodeDispatch(inputs, { ...github, CONTROL_SHA: 'f'.repeat(40) }), /control or operation identity/);
  assert.throws(() => admitNodeDispatch(projectNodeDispatch({ id: 'cli:promote' }, request), github), /verified immutable result/);
});

test('admitted CLI graph results flow to public v1 status and its exact resume reader', async () => {
  const { runReleaseOperation, projectNodeDispatch, admitNodeDispatch } = await operation;
  assert.equal(typeof runReleaseOperation, 'function', 'the coordinator provides a graph operation');
  const dispatched = [];
  const execute = async (node, inputs, onRun) => {
    const admitted = admitNodeDispatch(projectNodeDispatch(node, inputs), github);
    dispatched.push(admitted.node);
    const id = Number(parentRunId) + dispatched.length;
    await onRun({ id, url: `https://github.com/${repository}/actions/runs/${id}` });
    return { sourceSha: admitted.sourceSha, version: admitted.version };
  };
  const checkpoints = {};
  const outcome = await runReleaseOperation({ ...request, phase: 'candidate' }, {
    execute,
    save: async (id, value) => { checkpoints[id] = value; },
  });
  assert.deepEqual(dispatched, ['cli:build', 'cli:sign-darwin', 'cli:publish', 'cli:verify']);

  const status = projectReleaseStatus('standard', {
    RELEASE_RUN: parentRunId, RELEASE_RUN_URL: runUrl, RELEASE_RUN_NAME: `RELEASE — Publish (${operationId}, attempt_1)`,
    HMAINT_OPERATION_ID: operationId, RELEASE_CHANNEL: request.environment, SOURCE_SHA: outcome['cli:verify'].sourceSha,
    REQUEST_CLI: 'true', CLI_VERSION: outcome['cli:verify'].version,
    CLI_CANDIDATE_RESULT: 'success', CLI_RESUME_VERIFIED: 'true', IMMUTABLE_VERIFICATION_RESULT: 'success',
    CANDIDATE_RESULT: 'success', VERIFICATION_PROFILE: 'integrated',
  });
  assert.equal(status.kind, 'happier.release-status.v1');
  const digest = 'sha256:' + 'c'.repeat(64);
  const resume = resolveReleaseResume({
    originRun: { id: Number(parentRunId), repository: { full_name: repository }, head_repository: { full_name: repository },
      path: '.github/workflows/nightly-alpha.yml', status: 'completed', event: 'workflow_dispatch',
      head_branch: 'v0.3', head_sha: controlSha, html_url: runUrl },
    artifacts: { artifacts: [{ name: 'happier-release-status-alpha', expired: false, id: 64, digest,
      workflow_run: { id: Number(parentRunId), head_sha: controlSha } }] },
    status, downloadedDigest: digest,
    expected: { repository, workflowPath: '.github/workflows/nightly-alpha.yml', channel: request.environment, sourceSha,
      operationId, verificationPolicy: { profileId: 'integrated', includeSuiteIds: [], waiveSuiteIds: [] } },
  });
  assert.equal(resume.verifiedVersions.cli, version);
  const verifiedImmutable = { version: resume.verifiedVersions.cli, sourceSha: resume.sourceSha };
  dispatched.length = 0;
  await runReleaseOperation({ ...request, phase: 'candidate', verifiedImmutable }, { execute });
  assert.deepEqual(dispatched, []);
  await runReleaseOperation({ ...request, phase: 'promote', verifiedImmutable }, { execute });
  assert.deepEqual(dispatched, ['cli:promote']);

  dispatched.length = 0;
  await runReleaseOperation({ ...request, phase: 'candidate', dryRun: true }, { execute });
  assert.deepEqual(dispatched, []);
  const original = checkpoints['cli:build'].run;
  await runReleaseOperation({ ...request, phase: 'candidate' }, {
    previous: { 'cli:build': { run: original } },
    execute,
    reattach: async (node, run) => {
      assert.equal(node.id, 'cli:build');
      assert.deepEqual(run, original);
      return { sourceSha, version };
    },
  });
  assert.deepEqual(dispatched, ['cli:sign-darwin', 'cli:publish', 'cli:verify']);
});
