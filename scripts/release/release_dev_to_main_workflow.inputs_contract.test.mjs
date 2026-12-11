import { readFileSync as readChannelPlanFile } from 'node:fs';
import { parse as parseChannelPlan } from 'yaml';
const channelPlan = parseChannelPlan(readChannelPlanFile(new URL('../../.github/workflows/release-channel-plan.yml', import.meta.url), 'utf8')).jobs.plan;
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

test('release workflow resolves the public profile internally before CI and planning', async () => {
  const { raw, parsed } = await loadWorkflow();
  const resolver = parsed.jobs.release_preflight;
  const resolverStep = resolver?.steps?.find((step) => step?.id === 'profile');

  assert.ok(resolver, 'workflow dispatch must resolve profile ownership before callers can schedule checks');
  assert.equal(parsed.jobs.trusted_ref_guard, undefined);
  assert.ok(resolver.steps.findIndex(step => step.name?.includes('trusted workflow')) < resolver.steps.indexOf(resolverStep));
  assert.equal(resolver.outputs.validation_profile, '${{ steps.profile.outputs.profile }}');
  assert.equal(resolver.outputs.checks_profile, '${{ steps.profile.outputs.checks_profile }}');
  assert.equal(resolverStep?.env?.VALIDATION_PROFILE, '${{ inputs.validation_profile }}');
  assert.match(resolverStep?.run ?? '', /release-validation\/resolve-profile\.mjs/);
  assert.doesNotMatch(resolverStep?.run ?? '', /CHECKS_PROFILE/);

  assert.equal(parsed.jobs.source_validation.uses, './.github/workflows/release-source-validation.yml');
  assert.equal(evaluate(parsed.jobs.source_validation.with.ci_run_id, { ci_run_id: '123' }, { prepare_release_candidate: { outputs: {} } }), '123');
  const sourceValidation = parse(await readFile(join(repoRoot, '.github/workflows/release-source-validation.yml'), 'utf8'));
  const ci = sourceValidation.jobs.ci;
  assert.equal(ci.permissions.actions, 'read');
  assert.equal(ci.with, undefined, 'release admission consumes exact-SHA push CI');
  const channel = parse(await readFile(join(repoRoot, '.github/workflows/release-channel.yml'), 'utf8'));
  assert.equal(parsed.jobs.supported_old_relay_compatibility, undefined);
  assert.equal(channel.jobs.release_preflight, undefined);
  assert.equal(channelPlan.outputs.validation_profile, '${{ fromJSON(steps.request.outputs.request_json).validation_profile }}');
  assert.equal(channelPlan.outputs.checks_profile, '${{ fromJSON(steps.request.outputs.request_json).checks_profile }}');
  assert.equal(channelPlan.steps.find(step => step.id === 'profile'), undefined, 'standard planning consumes the root admitted profile');
  assert.doesNotMatch(raw, /inputs\.checks_profile/, 'no workflow path may retain a caller-selected checks profile');
});

test('release workflow derives promote mode from confirm and uses compact defaults for advanced options', async () => {
  const raw = await readFile(join(repoRoot, '.github/workflows/release-channel-plan.yml'), 'utf8');

  assert.match(raw, /CONFIRM:\s*\$\{\{ fromJSON\(steps\.request\.outputs\.request_json\)\.confirm \}\}/, 'confirm should cross the workflow boundary as environment data');
  const root = (await loadWorkflow()).parsed;
  assert.match(root.jobs.release_preflight.steps.find(step => step.id === 'dispatch').run, /node scripts\/pipeline\/release\/validate-release-dispatch\.mjs/, 'root admission owns promotion selection');
  assert.doesNotMatch(raw, /node scripts\/pipeline\/release\/validate-release-dispatch\.mjs/, 'the planner consumes the admitted promotion selection');
  assert.doesNotMatch(raw, /confirm="\$\{\{ fromJSON\(steps\.request\.outputs\.request_json\)\.confirm \}\}"/, 'workflow input must not be interpolated into shell source');
  assert.doesNotMatch(raw, /fromJSON\(steps\.request\.outputs\.request_json\)\.promote_mode/, 'workflow should not read promote_mode input anymore');

  assert.doesNotMatch(raw, /fromJSON\(steps\.request\.outputs\.request_json\)\.custom_checks/, 'manual release workflow should not expose custom check toggles');
  assert.doesNotMatch(raw, /fromJSON\(steps\.request\.outputs\.request_json\)\.run_providers/, 'manual release workflow should not wire provider checks directly');
  assert.doesNotMatch(raw, /fromJSON\(steps\.request\.outputs\.request_json\)\.providers_preset/, 'manual release workflow should not expose provider preset');
  assert.doesNotMatch(raw, /fromJSON\(steps\.request\.outputs\.request_json\)\.providers_tier/, 'manual release workflow should not expose provider tier');

  assert.match(raw, /contains\(format\(',\{0\},', fromJSON\(steps\.request\.outputs\.request_json\)\.deploy_targets\), ',ui,'\)/);
  assert.match(raw, /contains\(format\(',\{0\},', fromJSON\(steps\.request\.outputs\.request_json\)\.deploy_targets\), ',server,'\)/);
  assert.match(raw, /contains\(format\(',\{0\},', fromJSON\(steps\.request\.outputs\.request_json\)\.deploy_targets\), ',website,'\)/);
  assert.match(raw, /contains\(format\(',\{0\},', fromJSON\(steps\.request\.outputs\.request_json\)\.deploy_targets\), ',docs,'\)/);

  assert.match(raw, /deploy_ui_desktop_mode:\s*\$\{\{[^\n]*fromJSON\(steps\.request\.outputs\.request_json\)\.desktop_mode/);
  assert.doesNotMatch(raw, /desktop_build:\s*\$\{\{ fromJSON\(steps\.request\.outputs\.request_json\)\.desktop_mode != 'none' \}\}/);
  assert.doesNotMatch(raw, /desktop_publish_release:\s*\$\{\{ fromJSON\(steps\.request\.outputs\.request_json\)\.desktop_mode == 'build_and_publish' \}\}/);
  assert.doesNotMatch(raw, /expo_builder:\s*eas_cloud/);
  assert.doesNotMatch(raw, /expo_profile:\s*auto/);
  assert.doesNotMatch(raw, /expo_platform:\s*all/);
  assert.doesNotMatch(raw, /fromJSON\(steps\.request\.outputs\.request_json\)\.bump_app_override/);
  assert.doesNotMatch(raw, /fromJSON\(steps\.request\.outputs\.request_json\)\.bump_cli_override/);
  assert.doesNotMatch(raw, /fromJSON\(steps\.request\.outputs\.request_json\)\.bump_stack_override/);
});
