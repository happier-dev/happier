import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { everyTruthyPathRequires } from './guardAdmissionTestkit.mjs';
import { evaluate } from './releaseConditionsTestkit.mjs';

import { validateReleaseDispatch } from '../pipeline/release/validate-release-dispatch.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

async function loadWorkflow(name) {
  return readFile(join(repoRoot, '.github', 'workflows', name), 'utf8');
}

async function loadFile(rel) {
  return readFile(join(repoRoot, rel), 'utf8');
}

test('release workflow only promotes and publishes the exact prepared candidate source', async () => {
  const raw = await loadWorkflow('release-channel.yml');
  const planning = await loadWorkflow('release-channel-plan.yml');

  const jobs = parse(raw).jobs;
  for (const [id, job] of Object.entries(jobs)) {
    if (!String(job.if).includes("needs.plan.result == 'skipped'")) continue;
    assert.ok(everyTruthyPathRequires(job.if, (atom) => atom === "needs.plan.result == 'success'"),
      `${id} must not treat skipped admission as eligible for promotion/deploy`);
  }
  for (const required of ["needs.plan.result == 'success'", "inputs.dry_run != true", "inputs.environment == 'production'"]) {
    assert.ok(everyTruthyPathRequires(jobs.promote_main.if, (atom) => atom === required), `main promotion requires ${required}`);
  }
  assert.doesNotMatch(`${raw}\n${planning}`, /^  bump_versions_dev:/m);
  assert.doesNotMatch(`${raw}\n${planning}`, /needs\.bump_versions_dev/);
  assert.doesNotMatch(planning, /node scripts\/pipeline\/release\/validate-release-dispatch\.mjs/, 'channel planning consumes root admission');
  const previewDispatch = {
    authorizedPromotionSourceSha: 'a'.repeat(40),
    releaseNotesId: 'release-1',
    bump: 'none',
    deployTargets: 'ui,server',
    environment: 'preview',
    dryRun: false,
  };
  assert.throws(() => validateReleaseDispatch({ ...previewDispatch, confirm: 'release dev to preview' }), /no longer receives updates/u);
  assert.throws(
    () => validateReleaseDispatch({ ...previewDispatch, confirm: 'release dev to main' }),
    /no longer receives updates/u,
  );

  assert.match(raw, /source_ref:\s*\$\{\{ fromJSON\(needs\.plan\.outputs\.value \|\| '\{\}'\)\.source_sha \}\}/);
  assert.equal(jobs.release_graph.with.request, '${{ needs.plan.outputs.value }}');
  assert.match(raw, /deploy_ui:[\s\S]*?bump:\s*none/);
  for (const required of ["inputs.dry_run != true", "inputs.environment == 'production'", "needs.release_verify.result == 'success'"]) {
    assert.ok(everyTruthyPathRequires(jobs.sync_dev.if, (atom) => atom === required), `dev synchronization requires ${required}`);
  }
  assert.doesNotMatch(raw, /needs\.release_verify\.result == 'skipped'/, 'production sync must not accept skipped release verification');
  assert.match(planning, /Compute versioned component changes \(latest release tags\.\.release head\)[\s\S]*?compute-versioned-component-changes\.mjs/);
  assert.match(planning, /VERSIONED_APP_CHANGED:\s*\$\{\{\s*steps\.versioned_plan\.outputs\.changed_app\s*\}\}/);
  assert.match(planning, /VERSIONED_CLI_CHANGED:\s*\$\{\{\s*steps\.versioned_plan\.outputs\.changed_cli\s*\}\}/);
});

test('release workflow publishes server runner only when explicitly requested', async () => {
  const raw = await loadWorkflow('release-channel.yml');
  const planning = await loadWorkflow('release-channel-plan.yml');

  // Server runner publishing must be an explicit target so server deploy remains independent.
  // The logic lives in the shared pipeline script (not inline bash).
  assert.match(planning, /node \.\.\/scripts\/pipeline\/release\/resolve-bump-plan\.mjs/);
  assert.match(planning, /--deploy-targets "\$\{DEPLOY_TARGETS\}"/);

  assert.equal(parse(raw).jobs.release_graph.with.request, '${{ needs.plan.outputs.value }}');
  assert.match(
    raw,
    /deploy_server:[\s\S]*?publish_runtime_release:\s*false/,
    'SaaS server deploy must not implicitly publish rolling server runtime releases',
  );
});

test('release workflow accepts the public validation profile and routes its automatic suites', async () => {
  const raw = await loadWorkflow('release-channel.yml');
  const workflow = parse(raw);
  const validationProfile = parse(await loadWorkflow('release.yml')).on.workflow_dispatch.inputs.validation_profile;
  const candidateVerifier = workflow.jobs.release_graph;

  assert.equal(validationProfile?.type, 'choice');
  assert.equal(validationProfile?.default, 'integrated');
  assert.deepEqual(validationProfile?.options, ['integrated', 'stable', 'hotfix']);

  assert.equal(candidateVerifier.with.request, '${{ needs.plan.outputs.value }}');
  assert.equal(candidateVerifier?.with?.run_binary_smoke, undefined);
  assert.equal(candidateVerifier?.with?.run_session_continuity, undefined);
  assert.equal(candidateVerifier?.with?.run_cli_update_continuity, undefined);
  assert.equal(candidateVerifier?.with?.run_daemon_continuity, undefined);
  assert.equal(candidateVerifier?.with?.run_installers_smoke, undefined);
});

test('release workflow routes docker publishing through stable for production and preview for preview', async () => {
  const raw = await loadWorkflow('release-channel.yml');
  for (const [environment, channel] of [['production', 'stable'], ['dev', 'dev']]) assert.equal(evaluate(parse(raw).jobs.publish_docker.with.channel, { environment }, {}), channel);
  assert.match(
    raw,
    /publish_docker:[\s\S]*?source_ref:\s*\$\{\{\s*fromJSON\(needs\.plan\.outputs\.value \|\| '\{\}'\)\.source_sha\s*\}\}/,
    'docker publishing should build from the exact prepared candidate',
  );
});

test('release workflow delegates deploy plan computation to pipeline script', async () => {
  const raw = await loadWorkflow('release-channel-plan.yml');

  assert.match(
    raw,
    /- name: Compute deploy plan[\s\S]*?node \.\.\/scripts\/pipeline\/release\/compute-deploy-plan\.mjs/,
    'release.yml should delegate deploy plan computation to compute-deploy-plan.mjs',
  );
  assert.doesNotMatch(raw, /plan_one\(\)/, 'release.yml should not embed deploy plan logic in inline bash');
  assert.doesNotMatch(
    raw,
    /\/tmp\/changed_deploy_/,
    'release.yml should not write deploy plan path lists to /tmp (logic belongs in compute-deploy-plan.mjs)',
  );
});

test('release workflows do not embed invalid JS escaping in node -p/-e snippets', async () => {
  const release = await loadWorkflow('release-channel.yml');
  const planning = await loadWorkflow('release-channel-plan.yml');
  const releaseNpm = await loadWorkflow('release-npm.yml');
  const promoteServer = await loadWorkflow('promote-server.yml');

  // These sequences produce broken JavaScript (backslashes are passed literally to Node).
  for (const raw of [release, planning, releaseNpm, promoteServer]) {
    assert.doesNotMatch(raw, /require\(\\"/, 'do not use require(\\") style escaping in workflows');
    assert.doesNotMatch(raw, /require\(\\"node:fs\\"/, 'do not escape quotes inside node -e single-quoted strings');
  }
});

test('release-npm resolves source ref from channel and checks out resolved source', async () => {
  const raw = await loadWorkflow('release-npm.yml');

  assert.equal(parse(raw).on.workflow_dispatch, undefined);
  assert.match(raw, /workflow_call:[\s\S]*?inputs:[\s\S]*?source_ref:/);

  assert.match(raw, /if \[ "\$src" = "auto" \]; then[\s\S]*?if \[ "\$channel" = "preview" \]; then[\s\S]*?src="preview"[\s\S]*?src="main"/);
  assert.match(raw, /ref:\s*\$\{\{ steps\.resolve_source\.outputs\.ref \}\}/);
});

test('release-npm embeds build feature policy defaults by channel', async () => {
  const raw = await loadWorkflow('release-npm.yml');
  assert.match(
    raw,
    /HAPPIER_EMBEDDED_POLICY_ENV:\s*\$\{\{\s*inputs\.channel\s*==\s*'production'\s*&&\s*'production'\s*\|\|\s*'preview'\s*\}\}/,
    'npm publishing should set HAPPIER_EMBEDDED_POLICY_ENV to production for production channel releases',
  );
});

test('release-npm is compatible with npm trusted publishing (OIDC)', async () => {
  const raw = await loadWorkflow('release-npm.yml');

  assert.match(raw, /node scripts\/pipeline\/npm\/publish-tarball\.mjs/, 'trusted release control should invoke the canonical npm tarball publisher directly');
  assert.match(raw, /trusted-control\/scripts\/pipeline\/npm\/release-packages\.mjs/, 'release-npm should prepare packs with trusted workflow-control code');
  assert.match(raw, /--repo-root "\$GITHUB_WORKSPACE"/, 'trusted npm control must operate on the exact candidate checkout');
  assert.doesNotMatch(raw, /npm pack --ignore-scripts --json/, 'release-npm should not embed npm pack json parsing boilerplate (use release-packages.mjs)');
  assert.doesNotMatch(raw, /npm install --global npm@11/, 'release-npm should avoid global npm installs (use pinned npm via npx inside the pipeline)');
  assert.doesNotMatch(raw, /NPM_TOKEN is required for npm publish\./);
});

test('release-npm installs Sapling before cli integration tests', async () => {
  const raw = await loadWorkflow('release-npm.yml');

  const runner = parse(raw).jobs.release['runs-on'];
  for (const publish_cli of [false, true]) {
    for (const run_tests of [false, true]) {
      assert.equal(
        evaluate(runner, { publish_cli, run_tests }, {}),
        publish_cli && run_tests ? 'ubuntu-22.04' : 'ubuntu-24.04',
        `release runner for cli=${publish_cli}, tests=${run_tests}`,
      );
    }
  }
  assert.doesNotMatch(
    raw,
    /MINISIGN_|bootstrap-minisign|release-prepare-binary-assets/,
    'npm candidate packing must not cross the binary-signing trust boundary',
  );
  assert.match(
    raw,
    /- name: Install Sapling[\s\S]*?if:\s*inputs\.publish_cli && inputs\.run_tests[\s\S]*?bash scripts\/ci\/install_sapling_ubuntu22\.sh/,
    'release-npm should install Sapling in the cli test lane before running sapling integration tests',
  );
  assert.match(raw, /- name: Run cli tests[\s\S]*?yarn --cwd apps\/cli test:integration/);
});

test('release-npm derives unique preview prerelease versions from base versions', async () => {
  const raw = await loadWorkflow('release-npm.yml');

  assert.doesNotMatch(raw, /version_bump_cli/);
  assert.doesNotMatch(raw, /version_bump_stack/);
  assert.doesNotMatch(raw, /function bumpBase\(base, bump\)/);
  assert.match(raw, /node scripts\/pipeline\/run\.mjs npm-set-preview-versions/);
  assert.doesNotMatch(raw, /function setPreviewVersion\(pkgPath\)/);
  assert.doesNotMatch(raw, /\$\{base\}-preview\.\$\{run\}\.\$\{attempt\}/);
  assert.match(raw, /publish_server/, 'release-npm should expose publish_server for server runner publishing');

  // Server runner package is canonicalized under packages/relay-server.
  assert.doesNotMatch(raw, /packages\/server\//, 'release-npm must not reference removed packages/server');
  assert.match(raw, /dir="packages\/relay-server"/);
  assert.match(raw, /SERVER_RUNNER_DIR:\s*\$\{\{ steps\.server_runner\.outputs\.dir \}\}/);
  assert.match(raw, /SERVER_RUNNER_DIR:\s*\$\{\{ steps\.server_runner\.outputs\.dir \}\}[\s\S]*?yarn --cwd "\$\{SERVER_RUNNER_DIR\}" test/);
  assert.match(raw, /trusted-control\/scripts\/pipeline\/npm\/release-packages\.mjs[\s\S]*?--server-runner-dir "\$\{SERVER_RUNNER_DIR\}"/);

  const script = await loadFile('scripts/pipeline/npm/set-preview-versions.mjs');
  assert.match(script, /resolveRollingPublishVersion/);
  assert.doesNotMatch(script, /GITHUB_RUN_NUMBER/);
});

test('release-npm reuses caller-bound candidate versions instead of allocating replacements', async () => {
  const workflow = parse(await loadWorkflow('release-npm.yml'));
  const inputs = workflow?.on?.workflow_call?.inputs ?? {};
  for (const name of ['cli_version', 'stack_version', 'server_version']) {
    assert.equal(inputs[name]?.required, false);
    assert.equal(inputs[name]?.default, '');
    assert.equal(inputs[name]?.type, 'string');
  }

  const metadata = workflow?.jobs?.release?.steps?.find((step) => step.name === 'Release metadata');
  assert.equal(metadata?.env?.INPUT_CLI_VERSION, '${{ inputs.cli_version }}');
  assert.equal(metadata?.env?.INPUT_STACK_VERSION, '${{ inputs.stack_version }}');
  assert.equal(metadata?.env?.INPUT_SERVER_VERSION, '${{ inputs.server_version }}');
  assert.match(metadata?.run ?? '', /--cli-version "\$\{INPUT_CLI_VERSION\}"/);
  assert.match(metadata?.run ?? '', /--stack-version "\$\{INPUT_STACK_VERSION\}"/);
  assert.match(metadata?.run ?? '', /--server-version "\$\{INPUT_SERVER_VERSION\}"/);
});

test('final release workflows only consume already-materialized version bumps', async () => {
  const orchestrator = await loadWorkflow('release-channel.yml');
  const control = `${orchestrator}\n${await loadWorkflow('release-channel-plan.yml')}`;
  const releaseNpm = await loadWorkflow('release-npm.yml');
  const workflow = parse(orchestrator);

  for (const event of ['workflow_dispatch', 'workflow_call']) {
    assert.equal(workflow.on[event]?.inputs.qualified_v4_activation_approval, undefined,
      '0.2 release ingress must not advertise an unsupported activation');
  }

  assert.equal(
    workflow?.on?.workflow_dispatch?.inputs?.bump,
    undefined,
    'manual final release dispatch must not advertise version mutations',
  );

  assert.doesNotMatch(control, /bump-versions-dev\.mjs/);
  assert.doesNotMatch(control, /BUMP_STACK:\s*\$\{\{ fromJSON\(needs\.plan\.outputs\.value \|\| '\{\}'\)\.bump_stack \}\}/);
  assert.doesNotMatch(control, /--bump-stack "\$BUMP_STACK"/);
  assert.doesNotMatch(control, /node scripts\/release\/bump-version\.mjs --component stack/, 'release.yml should delegate version bumps to the pipeline script');
  assert.doesNotMatch(control, /BUMP="\$\{\{ fromJSON\(needs\.plan\.outputs\.value \|\| '\{\}'\)\.bump_stack \}\}" node - <<'NODE'/);

  // The final release consumes an already committed source, so release-npm must not create its own version bumps.
  assert.doesNotMatch(releaseNpm, /bump-version\.mjs --component cli/, 'release-npm should not bump cli on main');
  assert.doesNotMatch(releaseNpm, /bump-version\.mjs --component stack/, 'release-npm should not bump stack on main');
  assert.doesNotMatch(releaseNpm, /npm version "\$\{\{ inputs\.version_bump_stack \}\}"/, 'release-npm must not use npm version for stack bumps');
});

test('release-npm does not manage deploy/* branches (deploy is for server/web apps)', async () => {
  const raw = await loadWorkflow('release-npm.yml');
  assert.doesNotMatch(raw, /update_deploy_branch:/, 'release-npm should not expose update_deploy_branch input');
  assert.doesNotMatch(raw, /deploy\/\$\{\{\s*inputs\.channel\s*\}\}\/cli/, 'release-npm should not promote deploy/<channel>/cli');
  assert.doesNotMatch(raw, /deploy\/\$\{\{\s*inputs\.channel\s*\}\}\/stack/, 'release-npm should not promote deploy/<channel>/stack');
});

test('publish-github-release delegates release creation + asset upload to the pipeline script', async () => {
  const raw = await loadWorkflow('publish-github-release.yml');
  assert.match(raw, /node scripts\/pipeline\/run\.mjs github-publish-release/);
  assert.doesNotMatch(raw, /gh release upload/, 'publish-github-release should not embed gh release upload logic');
  assert.doesNotMatch(raw, /gh api -X DELETE/, 'publish-github-release should not embed release asset pruning logic');
});

test('promote-ui native_submit uses the shared Expo submit script and reports preview credential gaps after preserving siblings', async () => {
  const promoteUi = await loadWorkflow('promote-ui.yml');
  assert.match(promoteUi, /uses:\s*\.\/\.github\/workflows\/build-ui-mobile-local\.yml/);
  assert.match(promoteUi, /action:\s*\$\{\{\s*\(inputs\.expo_action == 'native_submit' \|\| inputs\.expo_action == 'full'\) && 'build_and_submit' \|\| 'build_only'\s*\}\}/);

  const buildUiMobileLocal = await loadWorkflow('build-ui-mobile-local.yml');
  assert.match(buildUiMobileLocal, /node \.mobile-control\/scripts\/pipeline\/run\.mjs ui-mobile-release/);
  assert.match(buildUiMobileLocal, /--action "\$\{\{\s*inputs\.action == 'build_and_submit' && 'native_submit' \|\| 'native'\s*\}\}"/);
  assert.doesNotMatch(buildUiMobileLocal, /node scripts\/pipeline\/run\.mjs expo-submit/);

  const run = await loadFile('scripts/pipeline/run.mjs');
  assert.match(run, /fileURLToPath\(new URL\('\.\/expo\/submit\.mjs',\s*import\.meta\.url\)\)/,
    'submission must use the trusted control script, not candidate-owned code');

  const script = await loadFile('scripts/pipeline/expo/submit.mjs');
  assert.match(script, /\['ios', 'android'\]/);
  assert.match(script, /for \(const platform of platforms\)/);
  assert.match(script, /allowsBestEffortSubmit\(environment\)/);
  assert.match(script, /::warning::Expo submit failed for/);
  assert.match(script, /process\.exitCode = 1/);
});

test('promote-ui full publication prepares OTA and publishes native and APK surfaces', async () => {
  const promoteUi = await loadWorkflow('promote-ui.yml');
  assert.match(promoteUi, /- full\b/);
  assert.match(promoteUi, /inputs\.expo_action == 'ota' \|\| inputs\.expo_action == 'full'/);
  assert.match(promoteUi, /inputs\.expo_action == 'native_submit' \|\| inputs\.expo_action == 'full'/);
  assert.match(promoteUi, /inputs\.expo_action == 'native' \|\| inputs\.expo_action == 'native_submit' \|\| inputs\.expo_action == 'full'/);
  assert.match(promoteUi, /\(inputs\.expo_action == 'native_submit' \|\| inputs\.expo_action == 'full'\) && 'build_and_submit'/);
});

test('promote-ui prepares OTA bytes without secrets and publishes the exact bound artifacts with trusted control', async () => {
  const raw = await loadWorkflow('promote-ui.yml');
  const workflow = parse(raw);
  const validate = workflow?.jobs?.validate_candidate;
  const promote = workflow?.jobs?.promote;
  const validateText = JSON.stringify(validate);
  const promoteText = JSON.stringify(promote);

  assert.ok(validate, 'promote-ui must validate the exact candidate in a separate job');
  assert.equal(validate.environment, undefined, 'candidate OTA preparation must not receive release secrets');
  assert.doesNotMatch(validateText, /EXPO_TOKEN|RELEASE_BOT_PRIVATE_KEY/);
  assert.match(validateText, /--phase prepare/);
  assert.match(validateText, /--platform android/);
  assert.match(validateText, /--platform ios/);
  assert.match(validateText, /actions\/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02/);

  assert.equal(promote?.environment, 'release-shared');
  assert.match(promoteText, /actions\/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093/);
  assert.match(promoteText, /--phase publish/);
  assert.match(promoteText, /--expected-source-sha/);
  assert.match(promoteText, /EXPO_TOKEN/);
  assert.doesNotMatch(promoteText, /ui-mobile-release/);
  for (const step of promote.steps ?? []) {
    assert.doesNotMatch(String(step?.run ?? ''), /\$\{\{\s*inputs\.expo_update_message\s*\}\}/);
  }

  const script = await loadFile('scripts/pipeline/expo/ota-update.mjs');
  assert.match(script, /eas-cli@\$\{easCliVersion\}/);
  assert.match(script, /resolveMobileAppEnvironmentConfig\(normalizedEnvironment\)\.updatesChannel/);
  assert.match(script, /--channel/);
  assert.match(script, /resolveExpoInteractivity/);
  assert.match(script, /--message/);
  assert.match(script, /--skip-bundler/);
  assert.match(script, /--input-dir/);
});

test('release workflow lets promote-ui derive exact-candidate Expo notes from the approved release ID', async () => {
  const raw = await loadWorkflow('release-channel.yml');
  const workflow = parse(raw);
  assert.equal(workflow?.on?.workflow_dispatch?.inputs?.release_message, undefined, 'release.yml must not accept operator-authored release notes');
  assert.match(raw, /deploy_ui:[\s\S]*?uses:\s*\.\/\.github\/workflows\/promote-ui\.yml/);
  assert.equal(workflow.jobs.deploy_ui.with.run_tests, false, 'release admission owns source tests; UI promotion must not rerun them after artifact verification');
  assert.doesNotMatch(raw, /deploy_ui:[\s\S]*?expo_update_message:/);
});

test('local release planning resolves remote identities without changing local refs', async () => {
  const run = await loadFile('scripts/pipeline/run.mjs');

  assert.doesNotMatch(run, /'--prune'/);
  assert.doesNotMatch(run, /refs\/tags\/[^'"]+:[^'"]+/);
});
