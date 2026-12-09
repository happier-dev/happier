import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');

test('publish-ui-mobile-dev defers TestFlight processing through the canonical recovery workflow', () => {
  const src = fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'publish-ui-mobile-dev.yml'), 'utf8');

  assert.match(src, /node scripts\/pipeline\/run\.mjs ui-mobile-release/);
  assert.match(src, /--action native_submit/);
  assert.match(src, /APP_STORE_CONNECT_PUBLICDEV_EXTERNAL_GROUPS:\s*\$\{\{\s*vars\.APP_STORE_CONNECT_PUBLICDEV_EXTERNAL_GROUPS\s*\}\}/);
  assert.match(src, /APP_STORE_CONNECT_PUBLICDEV_SUBMIT_BETA_REVIEW:\s*\$\{\{\s*vars\.APP_STORE_CONNECT_PUBLICDEV_SUBMIT_BETA_REVIEW\s*\}\}/);
  assert.match(src, /APP_STORE_CONNECT_PUBLICDEV_WAIT_PROCESSING:\s*\$\{\{\s*vars\.APP_STORE_CONNECT_PUBLICDEV_WAIT_PROCESSING\s*\}\}/);
  assert.match(src, /APP_STORE_CONNECT_PUBLICDEV_PROCESSING_TIMEOUT_SECONDS:\s*\$\{\{\s*vars\.APP_STORE_CONNECT_PUBLICDEV_PROCESSING_TIMEOUT_SECONDS\s*\}\}/);
  assert.doesNotMatch(src, /node scripts\/pipeline\/run\.mjs expo-testflight-distribute/);
  assert.match(src, /--build-json "\/tmp\/eas_build\.ios\.json"/);
  assert.equal(src.match(/--preflight-only/g)?.length, 1);

  const iosCloud = src.slice(src.indexOf('  ios_cloud:'), src.indexOf('  ios_local:'));
  for (const job of [iosCloud]) {
    assert.match(job, /name: Checkout trusted TestFlight preflight control bytes/);
    assert.match(job, /repository: \$\{\{ job\.workflow_repository \}\}/);
    assert.match(job, /ref: \$\{\{ job\.workflow_sha \}\}/);
    assert.match(job, /path: \.testflight-preflight-control/);
    assert.match(job, /working-directory: \.testflight-preflight-control/);
    assert.match(job, /HAPPIER_PIPELINE_REPO_ROOT:\s*\$\{\{ github\.workspace \}\}/);
    assert.match(job, /--testflight-distribution-mode deferred/);
    assert.match(job, /dispatch-testflight-reconciliation\.mjs/);
    assert.match(job, /actions: write/);
  }
  const workflow = YAML.parse(src);
  assert.ok(workflow.on.workflow_dispatch.inputs.environment.options.includes('alpha'));
  assert.equal(workflow.on.workflow_call.inputs.environment.default, 'dev');
  for (const job of [workflow.jobs.ios_cloud]) {
    const submit = job.steps.find((step) => step.run?.includes('--testflight-distribution-mode deferred'));
    const dispatch = job.steps.find((step) => step.run?.includes('dispatch-testflight-reconciliation.mjs'));
    assert.notEqual(submit['continue-on-error'], true);
    assert.equal(dispatch.if, "inputs.environment == 'dev' && success()", 'external groups are configured for dev submissions');
    assert.ok(job.steps.indexOf(dispatch) > job.steps.indexOf(submit));
  }
});

test('dev local TestFlight consumes the canonical deferred recovery owner', () => {
  const workflow = YAML.parse(fs.readFileSync(path.join(repoRoot, '.github/workflows/publish-ui-mobile-dev.yml'), 'utf8'));
  assert.equal(workflow.jobs.ios_local.uses, './.github/workflows/build-ui-mobile-local.yml');
  const owner = YAML.parse(fs.readFileSync(path.join(repoRoot, '.github/workflows/build-ui-mobile-local.yml'), 'utf8'));
  const job = owner.jobs.build_ios;
  const submit = job.steps.find(step => step.run?.includes('--testflight-distribution-mode deferred'));
  const dispatch = job.steps.find(step => step.run?.includes('dispatch-testflight-reconciliation.mjs'));
  assert.ok(submit);
  assert.ok(job.steps.indexOf(dispatch) > job.steps.indexOf(submit));
  assert.match(dispatch.if, /inputs.action == 'build_and_submit'/);
  assert.equal(job.permissions.actions, 'write');
});
