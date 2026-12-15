import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');

test('the legacy mobile dispatch accepts recovery actions only', () => {
  const workflow = YAML.parse(fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'build-ui-mobile-local.yml'), 'utf8'));
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
  const { action } = workflow.on.workflow_dispatch.inputs;
  assert.deepEqual(action.options,
    ['retry_android_store_submit', 'retry_testflight_distribution', 'retry_store_publication']);
  const successfulGuards = { trusted_ref_guard: { result: 'success' }, release_actor_guard: { result: 'success' } };
  const recovery = Object.entries(workflow.jobs).filter(([id]) => !Object.hasOwn(successfulGuards, id));
  assert.deepEqual(recovery.map(([id]) => id).sort(), [...action.options, 'promote_existing_apk'].sort());
  for (const choice of action.options) {
    const active = recovery.filter(([, job]) => evaluate(job.if, { action: choice, retry_version: '' }, successfulGuards));
    assert.deepEqual(active.map(([id]) => id), [choice]);
  }
  assert.equal(evaluate(workflow.jobs.promote_existing_apk.if, { retry_version: '1.2.3' }, successfulGuards), true);
});

test('build-ui-mobile-local exposes immutable APK retry recovery as a workflow input', () => {
  const src = fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'build-ui-mobile-local.yml'), 'utf8');
  assert.match(src, /retry_version:/);
  assert.match(src, /Production version — Reproject an existing immutable APK release without rebuilding/);
  assert.match(src, /promote_existing_apk:/);
  assert.match(src, /inputs\.retry_version\s*!=\s*''/);
  assert.match(src, /resolve-authorized-release-source\.mjs/);
  assert.match(src, /refs\/tags\/ui-mobile-v\$RETRY_VERSION/);
  assert.match(src, /pipeline\/expo\/publish-apk-release\.mjs/);
  assert.match(src, /--retry-version\s+"\$RETRY_VERSION"/);
  assert.match(src, /--target-sha\s+"\$AUTHORIZED_SHA"/);
});

test('build-ui-mobile-local projects release notes from the exact retry candidate', () => {
  const src = fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'build-ui-mobile-local.yml'), 'utf8');
  assert.match(src, /Project approved release notes from exact immutable candidate/);
  assert.match(src, /release-notes\.md/);
  assert.match(src, /ref: \$\{\{ steps\.source\.outputs\.authorized_sha \}\}[\s\S]*?path: candidate/);
  assert.doesNotMatch(src, /Project approved release notes from exact immutable candidate[\s\S]*?working-directory: candidate/);
  assert.match(src, /--changelog "\$GITHUB_WORKSPACE\/candidate\/apps\/ui\/CHANGELOG\.md"/);
  assert.match(src, /--release-message-file\s+"\$RUNNER_TEMP\/release-notes\.md"/);
  assert.doesNotMatch(src, /release_notes_github_markdown<</);
  assert.doesNotMatch(src, /RELEASE_MESSAGE:\s*\$\{\{\s*steps\.release_notes\.outputs/);
});

test('immutable APK recovery installs the release verifier runtime before promotion', () => {
  const workflow = YAML.parse(fs.readFileSync(path.join(repoRoot, '.github/workflows/build-ui-mobile-local.yml'), 'utf8'));
  const publish = workflow.jobs.promote_existing_apk;
  const install = publish.steps.find((step) => step.uses === './.github/actions/install-yarn-dependencies');
  assert.equal(install?.env?.HAPPIER_INSTALL_SCOPE, 'release-runtime');
  assert.ok(publish.steps.find((step) => step.uses === './.github/actions/enable-corepack-yarn'));
  assert.ok(publish.steps.findIndex((step) => step.uses === './.github/actions/install-yarn-dependencies')
    < publish.steps.findIndex((step) => step.name === 'Recover rolling APK projection from immutable bytes'));
});

test('candidate source checkouts never persist the job token beside native build secrets', () => {
  const workflow = YAML.parse(fs.readFileSync(path.join(repoRoot, '.github/workflows/build-ui-mobile-local.yml'), 'utf8'));
  const checkouts = Object.entries(workflow.jobs).flatMap(([job, def]) => (def.steps ?? [])
    .filter(step => step.uses?.startsWith('actions/checkout@'))
    .map(step => ({ job, step })));
  assert.ok(checkouts.length > 0);
  for (const { job, step } of checkouts) {
    assert.equal(step.with?.['persist-credentials'], false, `${job} / ${step.name} must not persist credentials`);
  }
});
