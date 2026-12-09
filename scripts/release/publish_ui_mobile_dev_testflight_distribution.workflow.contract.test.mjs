import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');

test('publish-ui-mobile-dev keeps TestFlight external distribution logic inside the shared pipeline', () => {
  const src = fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'publish-ui-mobile-dev.yml'), 'utf8');

  assert.match(src, /node scripts\/pipeline\/run\.mjs ui-mobile-release/);
  assert.match(src, /--action native_submit/);
  assert.match(src, /APP_STORE_CONNECT_PUBLICDEV_EXTERNAL_GROUPS:\s*\$\{\{\s*vars\.APP_STORE_CONNECT_PUBLICDEV_EXTERNAL_GROUPS\s*\}\}/);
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
    assert.match(job, /node \.testflight-preflight-control\/scripts\/pipeline\/run\.mjs ui-mobile-release/);
    assert.match(job, /HAPPIER_PIPELINE_REPO_ROOT:\s*\$\{\{ github\.workspace \}\}/);
    assert.match(job, /--testflight-distribution-mode deferred/);
    assert.match(job, /dispatch-testflight-reconciliation\.mjs/);
  }
  const workflow = YAML.parse(src);
  for (const job of [workflow.jobs.ios_cloud]) {
    assert.equal(job.permissions.actions, 'write');
    const dispatch = job.steps.find((step) => step.run?.includes('dispatch-testflight-reconciliation.mjs'));
    const submit = job.steps.find((step) => step.run?.includes('--testflight-distribution-mode deferred'));
    assert.notEqual(submit['continue-on-error'], true);
    assert.equal(dispatch.if, undefined, 'dispatch keeps the default success gate after submission');
    assert.ok(job.steps.indexOf(dispatch) > job.steps.indexOf(submit));
    assert.equal(dispatch.env.GH_TOKEN, '${{ github.token }}');
    assert.match(dispatch.run, /--source-sha "\$\(git rev-parse HEAD\)"/);
    assert.match(dispatch.run, /--build-json "\/tmp\/eas_build\.ios\.json"/);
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
  assert.equal(job.permissions.contents, 'read', 'candidate code must never receive repository-write authority');
});

// Security fix round: no baseline can be advanced until trusted control has
// correlated fingerprint metadata with a confirmed VALID App Store Connect build.
test('native baseline writers remain isolated from candidate execution', () => {
  const workflow = YAML.parse(fs.readFileSync(path.join(repoRoot, '.github/workflows/build-ui-mobile-local.yml'), 'utf8'));
  const publisher = workflow.jobs.publish_android_apk;
  const checkouts = publisher.steps.filter(step => step.uses?.startsWith('actions/checkout@'));
  assert.equal(checkouts.length, 1);
  assert.equal(checkouts[0].with.repository, '${{ job.workflow_repository }}');
  assert.equal(checkouts[0].with.ref, '${{ job.workflow_sha }}');
  assert.equal(checkouts[0].with['persist-credentials'], false);
  const download = publisher.steps.find(step => step.uses?.startsWith('actions/download-artifact@'));
  assert.equal(download.with['artifact-ids'], '${{ needs.build_android.outputs.artifact_id }}');
  assert.equal(download.with['merge-multiple'], true);
  const token = publisher.steps.find(step => step.uses?.startsWith('actions/create-github-app-token@'));
  assert.equal(token.with['permission-contents'], 'write');
  const publish = publisher.steps.find(step => step.run?.includes('publish-apk-release.mjs'));
  assert.equal(publish.env.GH_TOKEN, '${{ steps.app_token.outputs.token }}');
  assert.equal(workflow.jobs.build_ios.permissions.contents, 'read');
  assert.equal(workflow.jobs.publish_ios_native_baseline, undefined, 'iOS publication stays disabled until processing and fingerprint identity are connected in trusted control');
});
