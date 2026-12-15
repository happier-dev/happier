import YAML from 'yaml';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectReleaseStatus } from '../pipeline/release/project-release-status.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
async function workflow(name) { return YAML.parse(await readFile(join(repoRoot, '.github/workflows', name), 'utf8')); }
function needs(job) { return Array.isArray(job?.needs) ? job.needs : job?.needs ? [job.needs] : []; }

// REL-UNIFY-1209 step 2: release.yml owns both event identities; channel execution is shared.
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


for (const name of ['release.yml', 'release-source-validation.yml']) test(`${name} passes only declared reusable workflow inputs and all required inputs`, async () => {
  const caller = await workflow(name);
  for (const [id, job] of Object.entries(caller.jobs)) {
    if (!job.uses?.startsWith('./.github/workflows/')) continue;
    const called = await workflow(job.uses.split('/').at(-1));
    const inputs = called.on.workflow_call.inputs ?? {};
    for (const input of Object.keys(job.with ?? {})) assert.ok(Object.hasOwn(inputs, input), `${name}/${id}: undeclared ${input}`);
    for (const [input, schema] of Object.entries(inputs)) if (schema.required) assert.ok(Object.hasOwn(job.with ?? {}, input), `${name}/${id}: missing ${input}`);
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
