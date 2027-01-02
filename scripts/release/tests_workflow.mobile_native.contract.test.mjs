import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';

const workflow = parse(readFileSync(new URL('../../.github/workflows/tests.yml', import.meta.url), 'utf8'));

function assertReclaimBeforeCompilation(steps) {
  const xcode = steps.findIndex(step => step.uses === './.github/actions/setup-xcode');
  const reclaim = steps.findIndex(step => step.uses === './.github/actions/reclaim-ios-runner-disk');
  assert.ok(reclaim >= 0, 'iOS compilation must reclaim unused runner SDKs');
  assert.equal(reclaim, xcode + 1, 'reclaim immediately after selecting the Xcode to preserve');
  assert.equal(steps[reclaim].if, steps[xcode].if, 'reclaim has the same platform guard as Xcode');
  assert.equal(steps[reclaim]['continue-on-error'], undefined);
  const compile = steps.findIndex(step => /ensureWorkspacePackagesBuilt|expo prebuild|xcodebuild|ui-mobile-release/.test(step.run ?? '')
    && !/--preflight-only/.test(step.run ?? ''));
  assert.ok(compile > reclaim, 'reclaim before the native build entry point or workspace compilation');
}

test('reclaim action preserves selected Xcode aliases and unrelated tools, and propagates failures', t => {
  const action = parse(readFileSync(new URL('../../.github/actions/reclaim-ios-runner-disk/action.yml', import.meta.url), 'utf8'));
  assert.equal(action.runs.using, 'composite');
  const script = action.runs.steps.find(step => step.run)?.run;
  assert.equal(typeof script, 'string');
  const root = mkdtempSync(join(tmpdir(), 'reclaim-ios-'));
  try {
    const applications = join(root, 'Applications with spaces');
    const selected = join(applications, 'Xcode_27.1.app');
    const stale = join(applications, 'Xcode_26.2.app');
    const sdk = join(root, 'Android/sdk');
    const runtime = join(root, 'Library/Developer/CoreSimulator/Profiles/Runtimes/iOS.simruntime');
    const bin = join(root, 'bin');
    for (const directory of [join(selected, 'Contents/Developer'), stale, sdk, runtime, bin, join(applications, 'Other.app'), join(applications, 'Xcode_27.2_Release_Candidate.app')]) {
      mkdirSync(directory, { recursive: true });
    }
    symlinkSync('Xcode_27.1.app', join(applications, 'Xcode_27.1.0.app'));
    symlinkSync('Xcode_27.1.0.app', join(applications, 'Xcode.app'));
    symlinkSync('Xcode_27.2_Release_Candidate.app', join(applications, 'Xcode_27.2.app'));
    symlinkSync('missing.app', join(applications, 'Xcode_dangling.app'));
    // Only OS commands are replaced; execute the actual composite action shell.
    writeFileSync(join(bin, 'xcode-select'), '#!/bin/bash\nset -euo pipefail\n[[ "$#" == 1 && "$1" == -p ]]\nprintf "%s\\n" "$RECLAIM_TEST_DEVELOPER_DIR"\n', { mode: 0o755 });
    writeFileSync(join(bin, 'sudo'), '#!/bin/bash\nset -euo pipefail\nif [[ "${RECLAIM_TEST_SUDO_FAILURE:-0}" == 1 ]]; then exit 73; fi\nexec "$@"\n', { mode: 0o755 });
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      IOS_RUNNER_APPLICATIONS_ROOT: applications,
      ANDROID_HOME: sdk,
      RECLAIM_TEST_DEVELOPER_DIR: join(applications, 'Xcode.app/Contents/Developer'),
      RECLAIM_TEST_SUDO_FAILURE: '0',
    };
    const run = overrides => spawnSync('/bin/bash', ['-c', script], { env: { ...env, ...overrides }, encoding: 'utf8' });
    const initial = readdirSync(applications).sort();
    const invalid = run({ RECLAIM_TEST_DEVELOPER_DIR: root });
    assert.notEqual(invalid.status, 0, 'an unresolved selected Xcode must prevent deletion');
    assert.deepEqual(readdirSync(applications).sort(), initial);
    assert.ok(existsSync(sdk));
    const denied = run({ RECLAIM_TEST_SUDO_FAILURE: '1' });
    assert.equal(denied.status, 73, 'sudo/removal failures must stop the action');
    assert.deepEqual(readdirSync(applications).sort(), initial);
    assert.ok(existsSync(sdk));
    const reclaimed = run({});
    assert.equal(reclaimed.status, 0, reclaimed.stderr);
    assert.deepEqual(readdirSync(applications).sort(), ['Other.app', 'Xcode.app', 'Xcode_27.1.0.app', 'Xcode_27.1.app']);
    assert.ok(existsSync(join(applications, 'Xcode.app/Contents/Developer')), 'selected aliases remain usable');
    assert.equal(existsSync(sdk), false);
    assert.ok(existsSync(runtime), 'simulator runtimes remain untouched');
    t.diagnostic(reclaimed.stdout);
    const repeated = run({});
    assert.equal(repeated.status, 0, repeated.stderr);
    assert.ok(existsSync(join(applications, 'Xcode.app/Contents/Developer')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('nightly selection and execution use the same source branch', () => {
  for (const id of ['ci_plan', 'self-host-schtasks-e2e', 'pre-release-packaged-cli', 'pre-release-mobile-native']) {
    const checkout = workflow.jobs[id].steps.find(step => step.uses?.startsWith('actions/checkout@'));
    const expression = checkout?.with.ref?.replace(/^\$\{\{\s*|\s*\}\}$/g, '');
    const ref = Function('inputs', 'github', `return (${expression});`)(
      { checkout_sha: '' }, { event_name: 'schedule', sha: 'default-branch-sha' });
    assert.equal(ref, 'v0.3', id);
  }
});

test('selected pre-release native validation compiles Android and iOS without publication credentials', () => {
  const job = workflow.jobs['pre-release-mobile-native'];
  assert.ok(job, 'native compilation must run before release');
  assert.deepEqual(job.needs, ['ci_plan']);
  assert.equal(job.if, "${{ !inputs.select_jobs_explicitly && needs.ci_plan.outputs.run_mobile_native == 'true' }}");
  const runnersFor = (event_name, ref_name) => {
    const github = { event_name, ref_name };
    const rows = job.strategy.matrix.include
      ?? evaluate(job.strategy.matrix.platform, {}, {}, github).map(platform => ({ platform }));
    return rows.map(row => [row.platform, evaluate(job['runs-on'], {}, {}, github, {}, {}, row)]);
  };
  const fullMatrix = [['android', 'ubuntu-24.04'], ['ios', 'xcode-27']];
  assert.deepEqual(runnersFor('push', 'v0.3'), [['android', 'ubuntu-24.04']]);
  assert.deepEqual(runnersFor('push', 'hotfix/0.3.1'), fullMatrix);
  assert.deepEqual(runnersFor('schedule', 'v0.3'), fullMatrix);
  assert.deepEqual(runnersFor('workflow_dispatch', 'v0.3'), fullMatrix);
  assert.deepEqual(job.permissions, { contents: 'read' });
  assert.equal(job.environment, undefined);
  assert.doesNotMatch(JSON.stringify(job), /secrets\.|EXPO_TOKEN|APPLE_API_PRIVATE_KEY|maestro|ui-mobile-release|eas build|eas submit/);

  const steps = job.steps;
  assertReclaimBeforeCompilation(steps);
  const checkout = steps.find(step => step.uses?.startsWith('actions/checkout@'));
  assert.equal(checkout?.with.ref, "${{ github.event_name == 'schedule' && 'v0.3' || github.sha }}");
  const commands = steps.map(step => step.run ?? '').join('\n');
  assert.match(commands, /resolveEasBuildProfileEnv/);
  assert.match(commands, /profileId: 'preview'/);
  assert.match(commands, /createEasLocalBuildEnv\(\{ baseEnv: profile, platform: 'android' \}\)/);
  const install = steps.findIndex(step => step.uses === './.github/actions/install-pnpm-dependencies');
  assert.equal(steps[install]?.env?.HAPPIER_INSTALL_SCOPE, 'release-runtime');
  assert.equal(steps[install]?.env?.HAPPIER_EAS_ENSURE_UI_WORKSPACES_BUILT, '0');
  assert.doesNotMatch(commands, /ensureWorkspacePackagesBuilt/);
  const rust = steps.findIndex(step => /ensure-rust-toolchain\.mjs --platform \$\{\{ matrix\.platform \}\}/.test(step.run ?? ''));
  const prebuild = steps.findIndex(step => /expo prebuild --platform/.test(step.run ?? ''));
  const patches = steps.findIndex(step => /run eas-build-post-install|yarn -s eas-build-post-install/.test(step.run ?? ''));
  assert.ok(install >= 0 && rust > install && prebuild > rust && patches > prebuild, 'install dependencies and Rust targets, generate native projects, then apply canonical native patches');
  const android = steps.find(step => /\.\/gradlew/.test(step.run ?? ''));
  assert.equal(android?.if, "${{ matrix.platform == 'android' }}");
  assert.match(android.run, /\.\/gradlew :app:assembleDebug/);
  // This gate compiles the patched source and runs native fixtures. The release
  // pipeline owns building and restoring the reusable Maven artifact.
  assert.ok(patches < steps.indexOf(android));
  const swap = steps.findIndex(step => step.uses === './.github/actions/add-swap' && step.if === "${{ matrix.platform == 'android' }}");
  assert.ok(swap >= 0 && swap < steps.indexOf(android), 'the compile peak needs swap on a 16 GB runner');
  assert.equal(steps.some(step => step.with?.path?.includes('react-native-android/')), false);
  assert.doesNotMatch(commands, /buildReactNativeAndroidArtifact\.mjs/);
  const vectors = steps.find(step => step.run?.includes('Android worker opens shared content vectors'));
  assert.ok(vectors && steps.indexOf(android) < steps.indexOf(vectors));
  assert.match(commands, /JAVA_HOME_17_X64/);
  const xcode = steps.find(step => step.uses === './.github/actions/setup-xcode');
  assert.equal(xcode?.with.xcode_version, '27.1');
  const pods = steps.findIndex(step => /pod install/.test(step.run ?? ''));
  const ios = steps.findIndex(step => /xcodebuild -workspace/.test(step.run ?? ''));
  assert.ok(pods > patches && ios > pods, 'compile the app with its patched CocoaPods closure');
  assert.equal(steps[ios].if, "${{ matrix.platform == 'ios' }}");
  assert.match(steps[ios].run, /-sdk iphonesimulator/);
  assert.match(steps[ios].run, /-destination 'generic\/platform=iOS Simulator'/);
  assert.match(steps[ios].run, /build CODE_SIGNING_ALLOWED=NO/);
});

for (const [file, jobId] of [
  ['build-ui-mobile-local.yml', 'build_ios'],
  ['publish-ui-mobile-dev.yml', 'ios_local'],
]) {
  test(`${file} compiles iOS with the same stable SDK as native validation`, () => {
    const release = parse(readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), 'utf8'));
    let job = release.jobs[jobId];
    if (job.uses) {
      assert.equal(job.uses, './.github/workflows/build-ui-mobile-local.yml');
      const owner = parse(readFileSync(new URL('../../.github/workflows/build-ui-mobile-local.yml', import.meta.url), 'utf8'));
      job = owner.jobs.build_ios;
    }
    assert.equal(job['runs-on'], 'xcode-27');
    const xcode = job.steps.find(step => step.uses === './.github/actions/setup-xcode');
    assert.equal(xcode?.with.xcode_version, '27.1');
    assertReclaimBeforeCompilation(job.steps);
  });
}

test('every build that comes close to the runner memory adds swap before it starts', () => {
  const read = (path) => parse(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8'));
  const action = read('.github/actions/add-swap/action.yml');
  assert.equal(action.inputs.size.default, '10G');
  assert.match(action.runs.steps[0].run, /fallocate -l "\$SWAP_SIZE"/);
  assert.equal(action.runs.steps[0].env.SWAP_SIZE, '${{ inputs.size }}');
  assert.match(action.runs.steps[0].run, /swapon/);
  for (const [workflow, job, build, size] of [
    ['build-ui-mobile-local', 'build_android', 'EAS build (local runner) (pipeline)'],
    ['build-tauri', 'prepare_web', 'Prepare desktop web export'],
    // The compiler of the whole CLI alone takes about 21 GB in these two.
    ['release-npm', 'pack_cli', 'npm pack (pipeline)', '20G'],
    ['release-npm', 'pack_public_sdks', 'npm pack (pipeline)'],
    ['cli-smoke-test', null, 'CLI smoke (pipeline)', '20G'],
  ]) {
    const { jobs } = read(`.github/workflows/${workflow}.yml`);
    const { steps } = job ? jobs[job] : Object.values(jobs).find(({ steps: all }) => all?.some(({ name }) => name === build));
    const swap = steps.findIndex(({ uses }) => uses?.endsWith('/.github/actions/add-swap'));
    assert.ok(swap >= 0 && swap < steps.findIndex(({ name }) => name === build), `${workflow} adds swap before its build`);
    assert.equal(steps[swap].with?.size, size);
  }
});
