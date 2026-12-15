import { readFileSync as readChannelPlanFile } from 'node:fs';
import { parse as parseChannelPlan } from 'yaml';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const workflowPath = join(repoRoot, '.github', 'workflows', 'release.yml');

async function loadWorkflow() {
  const raw = await readFile(workflowPath, 'utf8');
  return { raw, parsed: parse(raw) };
}

test('release workflow keeps workflow_dispatch inputs under GitHub current limit', async () => {
  const { parsed } = await loadWorkflow();
  const inputs = parsed?.on?.workflow_dispatch?.inputs ?? {};
  assert.ok(Object.keys(inputs).length <= 25, 'workflow_dispatch inputs must stay <= 25');
});

test('release workflow uses compact grouped inputs', async () => {
  const { parsed } = await loadWorkflow();
  const inputs = parsed?.on?.workflow_dispatch?.inputs ?? {};

  for (const key of ['validation_profile', 'deploy_targets', 'force_deploy', 'ui_expo_action', 'desktop_mode', 'waive_ci', 'include_validation_suites', 'waive_validation_suites', 'override_reason', 'confirm', 'authorized_promotion_source_sha', 'workflow_control_sha']) {
    assert.ok(inputs[key], `expected grouped input ${key}`);
  }
  assert.equal(inputs.checks_profile, undefined, 'the public release profile owns its checks mapping');
  assert.deepEqual(inputs.validation_profile.options, ['integrated', 'stable', 'hotfix']);
  assert.equal(inputs.validation_profile.default, 'integrated');
  assert.equal(inputs.workflow_control_sha.required, false);
  assert.equal(inputs.workflow_control_sha.default, '');
  assert.equal(inputs.release_message, undefined, 'release notes must come from the exact candidate rather than a manual input');
  assert.equal(inputs.bump, undefined, 'versions must already be materialized; maintainers do not choose a bump at dispatch');

  for (const legacyKey of [
    'custom_checks',
    'run_providers',
    'providers_preset',
    'providers_tier',
    'release_verify_profile',
    'ui_expo_builder',
    'ui_expo_profile',
    'ui_expo_platform',
    'bump_app_override',
    'bump_cli_override',
    'bump_stack_override',
  ]) {
    assert.equal(inputs[legacyKey], undefined, `workflow_dispatch input ${legacyKey} should be removed from the compact manual surface`);
  }
});
