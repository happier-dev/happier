import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

async function loadWorkflow(name) {
  return readFile(join(repoRoot, '.github', 'workflows', name), 'utf8');
}

test('promote-ui keeps workflow_dispatch inputs under GitHub limit with compact manual controls', async () => {
  const raw = await loadWorkflow('promote-ui.yml');
  const parsed = parse(raw);
  const inputs = parsed?.on?.workflow_dispatch?.inputs ?? {};
  const callInputs = parsed?.on?.workflow_call?.inputs ?? {};

  assert.ok(Object.keys(inputs).length <= 10, 'workflow_dispatch inputs must stay <= 10');

  for (const key of [
    'environment',
    'force_deploy',
    'run_tests',
    'source_ref',
    'allow_cross_promote',
    'bump',
    'deploy_web',
    'expo_action',
    'release_notes_id',
    'desktop_mode',
  ]) {
    assert.ok(inputs[key], `expected compact manual input ${key}`);
  }

  for (const legacyKey of ['expo_builder', 'expo_profile', 'expo_platform', 'desktop_build', 'desktop_publish_release']) {
    assert.equal(inputs[legacyKey], undefined, `manual input ${legacyKey} should be removed from workflow_dispatch`);
    assert.equal(callInputs[legacyKey], undefined, `workflow_call input ${legacyKey} should be removed from promote-ui`);
  }

  assert.ok(callInputs.desktop_mode, 'workflow_call should also define desktop_mode so reusable invocations validate');
});

test('promote-ui delegates web deploy branch promotion to pipeline script', async () => {
  const raw = await loadWorkflow('promote-ui.yml');
  const graph = parse(await loadWorkflow('release.yml'));
  const job = parse(raw).jobs.deploy_web;
  assert.equal(job.uses, './.github/workflows/release-product.yml');
  assert.match(job.if, /inputs\.deploy_web/u);
  assert.match(job.with.request, /hosted-ui/u);
  const deploy = graph.jobs.release_node_hosted_deploy;
  assert.match(deploy.if, /hosted-ui:deploy/u);
  const step = deploy.steps.find(({ run }) => run?.includes('dispatch-hosted-deploy.mjs'));
  assert.match(step.run, /node scripts\/pipeline\/github\/promote-deploy-branch\.mjs/u);
  assert.match(step.run, /node scripts\/pipeline\/deploy\/dispatch-hosted-deploy\.mjs --images "\$HOSTED_IMAGES"/u);
  assert.doesNotMatch(raw, /trigger-webhooks\.mjs/);
  assert.doesNotMatch(raw, /steps\.deploy_meta\.outputs\./, 'promote-ui should not reference outputs from a nonexistent deploy_meta step');
  assert.doesNotMatch(raw, /Wait for deploy workflow/i);
});

test('promote-ui verifies Mermaid on exact candidate preparation and reuses successful preparation', async () => {
  const raw = await loadWorkflow('promote-ui.yml');
  const parsed = parse(raw);
  const steps = parsed?.jobs?.validate_candidate?.steps ?? [];
  const verifyIndex = steps.findIndex((step) =>
    String(step?.run ?? '').includes('pnpm --dir apps/ui run verify:mermaid-webview-bundle')
  );

  assert.ok(verifyIndex >= 0, 'candidate promotion must run the exact Mermaid bundle verifier');
  assert.equal(steps[verifyIndex].if, '${{ !inputs.use_prepared }}');
  assert.equal(parsed.on.workflow_call.inputs.use_prepared.default, false);
  assert.ok(parsed.jobs.validate_candidate.needs.includes('apply_bump'));
  const checkout = steps.find(step => step.name === 'Checkout exact candidate');
  assert.equal(checkout.with.ref, '${{ needs.apply_bump.outputs.release_sha }}');

  const { jobs } = parse(await loadWorkflow('release-channel.yml'));
  const preparation = jobs.prepare_ui;
  const deploy = jobs.deploy_ui;
  assert.equal(preparation.uses, './.github/workflows/promote-ui.yml');
  assert.equal(preparation.with.preparation_only, true);
  assert.equal(preparation.with.use_prepared ?? false, false);
  assert.equal(preparation.with.source_ref, deploy.with.source_ref);
  assert.equal(deploy.uses, preparation.uses);
  assert.ok(deploy.needs.includes('prepare_ui'));
  assert.equal(deploy.with.use_prepared, "${{ needs.prepare_ui.result == 'success' }}");
});
