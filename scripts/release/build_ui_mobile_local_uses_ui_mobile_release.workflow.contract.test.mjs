import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');

test('iOS submission uses trusted control while retaining candidate build bytes and asynchronous recovery', () => {
  const workflow = YAML.parse(fs.readFileSync(path.join(repoRoot, '.github/workflows/build-ui-mobile-local.yml'), 'utf8'));
  const job = workflow.jobs.build_ios;
  const control = job.steps.find((step) => step.with?.path === '.testflight-control');
  assert.equal(control?.with?.ref, '${{ job.workflow_sha }}');
  const build = job.steps.find((step) => step.run?.includes('ui-mobile-release'));
  assert.match(build.run, /node \.testflight-control\/scripts\/pipeline\/run\.mjs/);
  assert.equal(build.env.HAPPIER_PIPELINE_REPO_ROOT, '${{ github.workspace }}');
  assert.match(build.run, /--testflight-distribution-mode deferred/);
  assert.notEqual(build['continue-on-error'], true);
  const prepare = job.steps.find((step) => step.run?.includes('--out-request'));
  assert.ok(job.steps.indexOf(prepare) > job.steps.indexOf(build));
  assert.match(prepare.if, /inputs\.action == 'build_and_submit'/);
  assert.doesNotMatch(prepare.if, /always\(|failure\(/);
  assert.notEqual(job.permissions.actions, 'write');
  const reconciliation = workflow.jobs.dispatch_testflight_reconciliation;
  assert.deepEqual(reconciliation.needs, ['build_ios']);
  assert.match(reconciliation.if, /needs\.build_ios\.result == 'success'/);
  const dispatch = reconciliation.steps.find((step) => step.run?.includes('dispatch-testflight-reconciliation.mjs'));
  assert.equal(dispatch.env.SOURCE_SHA, '${{ needs.build_ios.outputs.reconciliation_source_sha }}');
  assert.match(dispatch.run, /--source-sha "\$SOURCE_SHA"/);
  assert.match(dispatch.run, /--request "\$RUNNER_TEMP\/testflight-request\/testflight-request\.json"/);
  assert.equal(dispatch.env.APP_STORE_CONNECT_PUBLICDEV_EXTERNAL_GROUPS,
    '${{ vars.APP_STORE_CONNECT_PUBLICDEV_EXTERNAL_GROUPS }}');
});

test('build-ui-mobile-local workflow delegates selectable cloud or local builds to ui-mobile-release pipeline command', () => {
  const src = fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'build-ui-mobile-local.yml'), 'utf8');
  assert.match(src, /node \.mobile-control\/scripts\/pipeline\/run\.mjs ui-mobile-release/);
  assert.match(src, /native_build_mode:/);
  assert.match(src, /description: "EAS build runner"/);
  assert.match(src, /default: local/);
  assert.match(src, /- cloud/);
  assert.match(src, /- local/);
  assert.match(src, /--native-build-mode "\$\{\{ inputs\.native_build_mode \}\}"/);
  assert.doesNotMatch(src, /--native-build-mode local/);
  assert.match(src, /--action "\$\{\{\s*inputs\.action == 'build_and_submit' && 'native_submit' \|\| 'native'\s*\}\}"/);
  assert.match(src, /--publish-apk-release false/);
  assert.match(src, /APP_STORE_CONNECT_PUBLICDEV_EXTERNAL_GROUPS:\s*\$\{\{\s*vars\.APP_STORE_CONNECT_PUBLICDEV_EXTERNAL_GROUPS\s*\}\}/);
  assert.match(src, /APP_STORE_CONNECT_PREVIEW_EXTERNAL_GROUPS:\s*\$\{\{\s*vars\.APP_STORE_CONNECT_PREVIEW_EXTERNAL_GROUPS\s*\}\}/);
  assert.match(src, /APP_STORE_CONNECT_PRODUCTION_EXTERNAL_GROUPS:\s*\$\{\{\s*vars\.APP_STORE_CONNECT_PRODUCTION_EXTERNAL_GROUPS\s*\}\}/);
  assert.match(src, /-\s+internaldev\b/);
  assert.match(src, /-\s+internalpreview\b/);
  assert.match(src, /-\s+dev\b/);
  assert.match(src, /-\s+internaldev-store\b/);
  assert.match(src, /-\s+internalpreview-apk\b/);
  assert.match(src, /-\s+dev-apk\b/);
  assert.match(src, /-\s+preview-apk\b/);
  assert.match(src, /-\s+production-apk\b/);
  assert.match(src, /-\s+ota\b/);
  assert.doesNotMatch(src, /inputs\.environment == 'publicdev'/);
  assert.doesNotMatch(src, /\benv_name\b[\s\S]*?"publicdev"/);
  assert.doesNotMatch(src, /-\s+production-preview\b/);
  assert.doesNotMatch(src, /-\s+production-preview-apk\b/);
  assert.doesNotMatch(src, /node scripts\/pipeline\/run\.mjs expo-submit/);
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

test('build-ui-mobile-local passes approved release notes and projects exact retry-candidate notes', () => {
  const src = fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'build-ui-mobile-local.yml'), 'utf8');
  assert.match(src, /release_message:/);
  assert.match(src, /RELEASE_MESSAGE: \$\{\{\s*inputs\.release_message\s*\}\}/);
  assert.match(src, /--release-message(?:=|\s+)"\$RELEASE_MESSAGE"/);
  assert.doesNotMatch(src, /--release-message(?:=|\s+)"\$\{\{/);
  assert.match(src, /Project approved release notes from exact immutable candidate/);
  assert.match(src, /release-notes\.md/);
  assert.match(src, /ref: \$\{\{ steps\.source\.outputs\.authorized_sha \}\}[\s\S]*?path: candidate/);
  assert.doesNotMatch(src, /Project approved release notes from exact immutable candidate[\s\S]*?working-directory: candidate/);
  assert.match(src, /--changelog "\$GITHUB_WORKSPACE\/candidate\/apps\/ui\/CHANGELOG\.md"/);
  assert.match(src, /--release-message-file\s+"\$RUNNER_TEMP\/release-notes\.md"/);
  assert.doesNotMatch(src, /release_notes_github_markdown<</);
  assert.doesNotMatch(src, /RELEASE_MESSAGE:\s*\$\{\{\s*steps\.release_notes\.outputs/);
});

test('APK build stays on candidate bytes while trusted workflow control owns signing and publication', () => {
  const src = fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'build-ui-mobile-local.yml'), 'utf8');
  const workflow = YAML.parse(src);
  const build = workflow.jobs?.build_android;
  const publish = workflow.jobs?.publish_android_apk;
  assert.ok(build);
  assert.ok(publish);

  const buildSource = JSON.stringify(build);
  assert.match(buildSource, /inputs\.source_ref/);
  assert.match(buildSource, /--publish-apk-release false/);
  assert.doesNotMatch(buildSource, /create-github-app-token/);
  assert.ok(build.outputs?.candidate_sha);
  assert.ok(build.outputs?.app_version);
  assert.equal(build.outputs?.has_apk, '${{ steps.apk.outputs.has_apk }}');

  assert.deepEqual(publish.needs, ['release_actor_guard', 'build_android', 'trusted_ref_guard']);
  assert.match(publish.if, /needs\.build_android\.outputs\.has_apk == 'true'/);
  assert.equal(publish.permissions?.contents, 'write');
  const checkout = publish.steps.find((step) => step.name === 'Checkout trusted workflow control bytes');
  assert.equal(checkout?.with?.repository, '${{ job.workflow_repository }}');
  assert.equal(checkout?.with?.ref, '${{ job.workflow_sha }}');
  assert.equal(checkout?.with?.['persist-credentials'], false);
  const download = publish.steps.find((step) => step.name === 'Download built APK candidate');
  assert.equal(download?.with?.path, 'dist/ui-mobile');
  // Download by id nests the artifact under its name unless merged; the publish step reads native-build_android.json at the root.
  assert.equal(download?.with?.['merge-multiple'], true);

  const publishStep = publish.steps.find((step) => step.name === 'Sign and publish APK with trusted control');
  assert.equal(publishStep?.env?.AUTHORIZED_SHA, '${{ needs.build_android.outputs.candidate_sha }}');
  assert.equal(publishStep?.env?.APP_VERSION, '${{ needs.build_android.outputs.app_version }}');
  assert.equal(publishStep?.env?.RELEASE_MESSAGE, "${{ inputs.release_message }}");
  assert.match(publishStep?.run ?? '', /scripts\/pipeline\/expo\/publish-apk-release\.mjs/);
  assert.match(publishStep?.run ?? '', /--version "\$APP_VERSION"/);
  assert.match(publishStep?.run ?? '', /--target-sha "\$AUTHORIZED_SHA"/);
  assert.match(publishStep?.run ?? '', /--release-message(?:=|\s+)"\$RELEASE_MESSAGE"/);

  const install = publish.steps.findIndex((step) => step.uses === './.github/actions/install-signing-dependencies');
  assert.ok(install >= 0 && install < publish.steps.indexOf(publishStep));
  assert.equal(publish.steps.some(step => step.uses === './.github/actions/install-yarn-dependencies'), false);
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

test('local native builds reuse independent Android caches and honor fingerprint admission', () => {
  const workflow = YAML.parse(fs.readFileSync(path.join(repoRoot, '.github/workflows/build-ui-mobile-local.yml'), 'utf8'));
  assert.equal(workflow.on.workflow_call.inputs.fingerprint_mode.default, 'always');
  assert.equal(workflow.on.workflow_call.inputs.ios_best_effort.default, false);
  assert.equal(workflow.jobs.build_ios['continue-on-error'], '${{ inputs.ios_best_effort }}');
  for (const platform of ['android', 'ios']) {
    const job = workflow.jobs[`build_${platform}`];
    const build = job.steps.find(step => step.run?.includes('ui-mobile-release'));
    assert.match(build.run, /--fingerprint-mode "\$FINGERPRINT_MODE"/);
    assert.match(build.run, /--native-local-runtime host/);
    assert.equal(build.env.FINGERPRINT_MODE, '${{ inputs.fingerprint_mode }}');
    assert.equal(job.steps.find(step => step.uses?.startsWith('actions/checkout@')).with['fetch-depth'], 1);
  }
  const steps = workflow.jobs.build_android.steps;
  const cache = steps.find(step => step.uses?.startsWith('actions/cache/restore@'));
  assert.ok(cache);
  // A failed Gradle build still seeds the cache, so its retry does not re-download from Maven Central.
  const save = steps.find(step => step.uses?.startsWith('actions/cache/save@'));
  assert.ok(save);
  assert.ok(steps.indexOf(save) > steps.findIndex(step => step.name === 'EAS build (pipeline)'));
  assert.match(save.if, /always\(\)/);
  assert.match(save.if, new RegExp(`steps\\.${cache.id}\\.outputs\\.cache-hit != 'true'`));
  assert.equal(save.with.path, cache.with.path);
  assert.equal(save.with.key, `\${{ steps.${cache.id}.outputs.cache-primary-key }}`);
  for (const location of ['~/.gradle/caches', '~/.gradle/wrapper', '~/.ccache']) assert.ok(cache.with.path.includes(location));
  assert.match(cache.with.key, /android-native-v1-/);
  assert.doesNotMatch(cache.with.key, /modules-v1|candidate_sha/);
  assert.doesNotMatch(cache.with.key, /yarn\.lock|pnpm-lock\.yaml/);
  for (const nativeInput of ['apps/ui/eas.json', 'apps/ui/app.config.js', 'apps/ui/modules/**/android/**', 'packages/*-native/package.json', 'packages/*/android/**']) assert.ok(cache.with.key.includes(nativeInput));
  assert.equal(cache.with['restore-keys'].trim(), 'android-native-v1-${{ runner.os }}-');
  const toolchain = workflow.jobs.build_android.steps.find(step => step.name === 'Select hosted Android toolchain and compiler cache');
  assert.match(toolchain.run, /command -v ccache/);
  for (const variable of ['CCACHE_EXECUTABLE', 'CMAKE_C_COMPILER_LAUNCHER', 'CMAKE_CXX_COMPILER_LAUNCHER']) assert.ok(toolchain.run.includes(`${variable}=$ccache_executable`));

});

test('APK publication keeps fingerprint metadata from its separate native build', () => {
  const workflow = YAML.parse(fs.readFileSync(path.join(repoRoot, '.github/workflows/build-ui-mobile-local.yml'), 'utf8'));
  assert.equal(workflow.on.workflow_call.inputs.build_android_apk, undefined);
  const build = workflow.jobs.build_android.steps.find(step => step.run?.includes('ui-mobile-release'));
  assert.equal(build.env.GH_TOKEN, '${{ github.token }}');
  assert.doesNotMatch(build.run, /--apk-artifact-out/);
  const publish = workflow.jobs.publish_android_apk.steps.find(step => step.run?.includes('publish-apk-release.mjs'));
  assert.match(publish.run, /--build-json "dist\/ui-mobile\/native-build_android.json"/);
  assert.equal(publish.env.RELEASE_MESSAGE, '${{ inputs.release_message }}');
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


test('native cache writes are restricted to admitted release events, including failed builds', () => {
  const workflow = YAML.parse(fs.readFileSync(path.join(repoRoot, '.github/workflows/build-ui-mobile-local.yml'), 'utf8'));
  for (const platform of ['android', 'ios']) {
    const job = workflow.jobs[`build_${platform}`];
    assert.equal(job.environment, 'release-shared');
    assert.ok(job.needs.includes('trusted_ref_guard'));
    assert.ok(job.needs.includes('release_actor_guard'));
    assert.match(job.if, /needs\.trusted_ref_guard\.result == 'success'/);
    assert.match(job.if, /needs\.release_actor_guard\.result == 'success'/);
    const steps = job.steps;
    for (const save of steps.filter(step => step.uses?.startsWith('actions/cache/save@'))) {
      const cache = steps.find(step => save.if.includes(`steps.${step.id}.outputs.cache-hit`));
      assert.ok(cache, save.name);
      for (const event_name of ['workflow_dispatch', 'schedule', 'pull_request', 'pull_request_target', 'push'])
        for (const outcome of ['success', 'failure', 'skipped'])
          for (const hit of ['true', 'false'])
            for (const buildOutcome of ['success', 'failure']) {
              const result = evaluate(save.if.replaceAll('outputs.cache-hit', "outputs['cache-hit']"), { native_build_mode: 'local' }, {}, { event_name }, {
                [cache.id]: { outcome, outputs: { 'cache-hit': hit } },
                native_build: { outcome: buildOutcome, outputs: { skipped: 'false' } },
              });
              const completedArtifact = cache.id !== 'rn_android_artifact_cache' || buildOutcome === 'success';
              assert.equal(Boolean(result), ['workflow_dispatch', 'schedule'].includes(event_name) && outcome === 'success' && hit !== 'true' && completedArtifact,
                `${save.name}/${event_name}/${outcome}/${hit}/${buildOutcome}`);
            }
    }
  }
});

test('local iOS builds preserve CocoaPods downloads after failure without caching generated Pods', () => {
  const workflow = YAML.parse(fs.readFileSync(path.join(repoRoot, '.github/workflows/build-ui-mobile-local.yml'), 'utf8'));
  const steps = workflow.jobs.build_ios.steps;
  const restore = steps.find(step => step.id === 'ios_native_cache');
  const save = steps.find(step => step.name === 'Save iOS native build inputs');
  assert.ok(restore?.uses?.startsWith('actions/cache/restore@'));
  assert.ok(save?.uses?.startsWith('actions/cache/save@'));
  assert.equal(restore.with.path.trim(), '~/Library/Caches/CocoaPods');
  assert.equal(save.with.path, restore.with.path);
  assert.equal(save.with.key, '${{ steps.ios_native_cache.outputs.cache-primary-key }}');
  assert.doesNotMatch(restore.with.key, /yarn\.lock|pnpm-lock\.yaml/);
  assert.match(save.if, /always\(\)/);
  assert.match(save.if, /steps\.ios_native_cache\.outcome == 'success'/);
  const build = steps.find(step => step.run?.includes('ui-mobile-release'));
  assert.ok(steps.indexOf(restore) < steps.indexOf(build));
  assert.ok(steps.indexOf(save) > steps.indexOf(build));
});
