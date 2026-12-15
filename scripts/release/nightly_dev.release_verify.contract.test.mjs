import YAML from 'yaml';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
async function workflow(name) { return YAML.parse(await readFile(join(repoRoot, '.github/workflows', name), 'utf8')); }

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
