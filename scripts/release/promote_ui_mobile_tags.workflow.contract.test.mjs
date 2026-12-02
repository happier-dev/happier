import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import YAML from 'yaml';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

test('native and desktop work starts after candidate validation while feed publication retains verification', async () => {
  const { jobs } = YAML.parse(await loadWorkflow('promote-ui.yml'));
  for (const name of ['mobile_native', 'mobile_apk_release', 'desktop']) {
    assert.ok(jobs[name].needs.includes('validate_candidate'), `${name} requires admitted candidate bytes`);
    assert.ok(jobs[name].needs.includes('apply_bump'));
    assert.ok(!jobs[name].needs.includes('promote'), `${name} overlaps web and OTA publication`);
    assert.match(jobs[name].if, /needs.validate_candidate.result == 'success'/);
  }
  const desktop = YAML.parse(await loadWorkflow('build-tauri.yml'));
  assert.ok(desktop.jobs.publish_stable_release.needs.includes('prepare_assets'));
  assert.ok(desktop.jobs.promote_stable_feed.needs.includes('publish_stable_release'));
});

test('full mobile promotion includes OTA, native store submission, and APK with actual candidate outputs', async () => {
  const workflow = YAML.parse(await loadWorkflow('promote-ui.yml'));
  assert.ok(workflow.on.workflow_dispatch.inputs.expo_action.options.includes('full'));
  assert.equal(workflow.jobs.resolve_source.outputs.candidate_sha, '${{ steps.candidate.outputs.authorized_sha }}');
  for (const jobName of ['validate_candidate', 'promote']) {
    for (const step of workflow.jobs[jobName].steps.filter((step) => step.run?.includes('ota-update.mjs'))) {
      assert.match(step.if, /inputs\.expo_action == 'full'/);
      assert.match(step.if, /!inputs\.ui_ota_complete/);
      if (jobName === 'promote') assert.equal(step.env.UPDATE_MESSAGE, '${{ needs.validate_candidate.outputs.release_notes_expo_message }}');
    }
  }
  for (const jobName of ['mobile_native', 'mobile_apk_release']) assert.match(workflow.jobs[jobName].if, /inputs\.expo_action == 'full'/);
  assert.match(workflow.jobs.mobile_native.with.action, /inputs\.expo_action == 'full'/);
});

async function loadWorkflow(name) {
  return readFile(join(repoRoot, '.github', 'workflows', name), 'utf8');
}

async function loadMobileReleaseEnvironmentsModule() {
  const moduleUrl = pathToFileURL(join(repoRoot, 'scripts', 'pipeline', 'expo', 'mobile-release-environments.mjs'));
  return import(`${moduleUrl.href}?cacheBust=${Date.now()}`);
}

test('promote-ui publishes mobile assets under ui-mobile-* GitHub release tags', async () => {
  const raw = await loadWorkflow('promote-ui.yml');

  assert.match(raw, /uses:\s*\.\/\.github\/workflows\/build-ui-mobile-local\.yml/);

  const { resolveMobileReleaseMetadata } = await loadMobileReleaseEnvironmentsModule();
  assert.equal(resolveMobileReleaseMetadata({ environment: 'production', appVersion: '1.2.3' }).tag, 'ui-mobile-stable');
  assert.equal(resolveMobileReleaseMetadata({ environment: 'preview', appVersion: '1.2.3' }).tag, 'ui-mobile-preview');
  assert.equal(resolveMobileReleaseMetadata({ environment: 'publicdev', appVersion: '1.2.3' }).tag, 'ui-mobile-dev');

  assert.doesNotMatch(raw, /echo "tag=ui-v/);
  assert.doesNotMatch(raw, /echo "tag=ui-preview"/);
  assert.doesNotMatch(raw, /format\('ui-v\{0\}'/);
  assert.doesNotMatch(raw, /'ui-preview'/);

  assert.doesNotMatch(raw, /publish_mobile_local:/);
  assert.doesNotMatch(raw, /uses:\s*\.\/\.github\/workflows\/publish-ui-release\.yml/);
  assert.doesNotMatch(raw, /needs\.promote\.outputs\.app_version/);
});

test('promote-ui labels mobile releases as UI Mobile for clarity', async () => {
  const raw = await loadWorkflow('promote-ui.yml');

  assert.match(raw, /uses:\s*\.\/\.github\/workflows\/build-ui-mobile-local\.yml/);

  const { resolveMobileReleaseMetadata } = await loadMobileReleaseEnvironmentsModule();
  assert.equal(resolveMobileReleaseMetadata({ environment: 'production', appVersion: '1.2.3' }).title, 'Happier UI Mobile Stable');
  assert.equal(resolveMobileReleaseMetadata({ environment: 'preview', appVersion: '1.2.3' }).title, 'Happier UI Mobile Preview');
  assert.equal(resolveMobileReleaseMetadata({ environment: 'publicdev', appVersion: '1.2.3' }).title, 'Happier UI Mobile Dev');

  assert.doesNotMatch(raw, /echo "title=Happier UI v/);
  assert.doesNotMatch(raw, /echo "title=Happier UI Preview"/);
  assert.doesNotMatch(raw, /format\('Happier UI v\{0\}'/);
  assert.doesNotMatch(raw, /'Happier UI Preview'/);
});

test('promote-ui runs a dedicated public APK release build for preview and production lanes', async () => {
  const raw = await loadWorkflow('promote-ui.yml');

  assert.match(raw, /uses:\s*\.\/\.github\/workflows\/build-ui-mobile-local\.yml/);
  assert.match(raw, /platform:\s*android/);
  assert.match(raw, /profile:\s*\$\{\{\s*inputs\.environment == 'production' && 'production-apk' \|\| 'preview-apk'\s*\}\}/);
  assert.match(raw, /publish_apk_release:\s*"true"/);
});

test('promote-ui passes the exact candidate release-note projection to desktop and APK publishers', async () => {
  const workflow = YAML.parse(await loadWorkflow('promote-ui.yml'));
  const raw = JSON.stringify(workflow);
  const promote = workflow.jobs?.promote;
  const projectionStep = workflow.jobs?.validate_candidate?.steps?.find(
    (step) => step.name === 'Project approved release notes from exact candidate',
  );
  assert.equal(promote?.outputs?.release_notes_github_markdown, '${{ needs.validate_candidate.outputs.release_notes_github_markdown }}');
  assert.equal(promote?.outputs?.release_notes_expo_message, '${{ needs.validate_candidate.outputs.release_notes_expo_message }}');
  assert.match(raw, /Project approved release notes from exact candidate/);
  assert.match(projectionStep?.run ?? '', /\$\{key\}<<\$\{delimiter\}\\n\$\{value\}\\n\$\{delimiter\}\\n/);
  assert.equal(
    workflow.jobs?.mobile_apk_release?.with?.release_message,
    '${{ needs.validate_candidate.outputs.release_notes_github_markdown }}',
  );
  assert.equal(
    workflow.jobs?.desktop?.with?.release_message,
    '${{ needs.validate_candidate.outputs.release_notes_github_markdown }}',
  );
});

test('production mobile APK publishing keeps an immutable version tag alongside the rolling stable tag', async () => {
  const { resolveMobileImmutableReleaseMetadata, resolveMobileReleaseMetadata } = await loadMobileReleaseEnvironmentsModule();
  const meta = resolveMobileReleaseMetadata({ environment: 'production', appVersion: '1.2.3' });
  const immutableMeta = resolveMobileImmutableReleaseMetadata({ environment: 'production', appVersion: '1.2.3' });

  assert.equal(meta.rollingTag, true);
  assert.equal(meta.prerelease, false);
  assert.equal(meta.generateNotes, false);
  assert.equal(immutableMeta?.tag, 'ui-mobile-v1.2.3');
  assert.equal(immutableMeta?.rollingTag, false);
  assert.equal(immutableMeta?.generateNotes, true);
});
