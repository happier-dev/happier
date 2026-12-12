import test from 'node:test';
import assert from 'node:assert/strict';
import { generateProjectFingerprintHash, compareMobileNativeRuntime } from './project-fingerprint.mjs';

test('native fingerprint changes require a fixed runtime bump; JS-only changes do not require a store build', () => {
  const baseline = { baseFingerprint: 'native-a', baseRuntimeVersion: 'runtime-a' };
  assert.deepEqual(compareMobileNativeRuntime({ ...baseline, currentFingerprint: 'native-a', currentRuntimeVersion: 'runtime-a' }), {
    nativeChanged: false, runtimeBumped: false, storeBuildRequired: false,
  });
  assert.throws(() => compareMobileNativeRuntime({ ...baseline, currentFingerprint: 'native-b', currentRuntimeVersion: 'runtime-a' }), { code: 'NATIVE_RUNTIME_BUMP_REQUIRED' });
  assert.deepEqual(compareMobileNativeRuntime({ ...baseline, currentFingerprint: 'native-a', currentRuntimeVersion: 'runtime-b' }), {
    nativeChanged: false, runtimeBumped: true, storeBuildRequired: true,
  });
  assert.deepEqual(compareMobileNativeRuntime({ ...baseline, currentFingerprint: 'native-b', currentRuntimeVersion: 'runtime-b' }), {
    nativeChanged: true, runtimeBumped: true, storeBuildRequired: true,
  });
});

test('CI command rejects a native dependency change until the runtime is bumped', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'native-policy-'));
  try {
    const bin = path.join(tmp, 'bin'); fs.mkdirSync(bin);
    // Only the external fingerprint tool is substituted; profile resolution, normalization,
    // runtime comparison and CI command are real.
    fs.writeFileSync(path.join(bin, 'yarn'), `#!/usr/bin/env node
const fs = require('node:fs');
console.log(JSON.stringify({sources:[{type:'contents',id:'native',hash:fs.readFileSync('native-input','utf8')}]}));
`, { mode: 0o700 });
    const roots = ['base', 'head'].map((name) => path.join(tmp, name));
    for (const [index, root] of roots.entries()) {
      const ui = path.join(root, 'apps/ui'); fs.mkdirSync(ui, { recursive: true });
      fs.writeFileSync(path.join(ui, 'package.json'), JSON.stringify({ happierExpoRuntimeVersion: 'runtime-a' }));
      fs.writeFileSync(path.join(ui, 'eas.json'), JSON.stringify({ build: { production: { env: { APP_ENV: 'production' } } } }));
      fs.writeFileSync(path.join(ui, 'native-input'), index ? 'native-b' : 'native-a');
    }
    const run = () => spawnSync(process.execPath, [path.join(import.meta.dirname, 'check-native-runtime.mjs'), '--base-dir', roots[0], '--head-dir', roots[1]], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8' });
    const refused = run();
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /NATIVE_RUNTIME_BUMP_REQUIRED/);
    fs.writeFileSync(path.join(roots[1], 'apps/ui/package.json'), JSON.stringify({ happierExpoRuntimeVersion: 'runtime-b' }));
    const admitted = run();
    assert.equal(admitted.status, 0, admitted.stderr);
    assert.equal(JSON.parse(admitted.stdout).storeBuildRequired, true);
    fs.writeFileSync(path.join(roots[1], 'apps/ui/native-input'), 'native-a');
    assert.equal(JSON.parse(run().stdout).storeBuildRequired, true, 'a new runtime needs a store binary even with identical native inputs');
    fs.writeFileSync(path.join(roots[1], 'apps/ui/package.json'), JSON.stringify({ happierExpoRuntimeVersion: 'runtime-a' }));
    assert.equal(JSON.parse(run().stdout).storeBuildRequired, false);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('source CI requires the real native fingerprint/runtime comparison', async () => {
  const fs = await import('node:fs');
  const { default: YAML } = await import('yaml');
  const workflow = YAML.parse(fs.readFileSync(new URL('../../../.github/workflows/tests.yml', import.meta.url), 'utf8'));
  const job = workflow.jobs['native-runtime-policy'];
  assert.ok(workflow.jobs.ci_summary.needs.includes('native-runtime-policy'));
  assert.match(JSON.stringify(job.steps), /check-native-runtime.mjs --base-dir/);
  assert.equal(job.steps.filter((step) => step.uses?.startsWith('actions\/checkout@')).length, 2);
  assert.ok(job.steps.some((step) => step.name === 'Install baseline native inputs independently'));
});

test('source CI compares native inputs with the latest stable release, so a superseded push cannot hide a change', async (t) => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const { default: YAML } = await import('yaml');
  const workflow = YAML.parse(fs.readFileSync(new URL('../../../.github/workflows/tests.yml', import.meta.url), 'utf8'));
  const steps = workflow.jobs['native-runtime-policy'].steps;
  const baseline = steps.find((step) => step.id === 'baseline');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'native-runtime-baseline-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const commit = (file, contents) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), contents);
    git('add', '.');
    git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', file);
    return git('rev-parse', 'HEAD');
  };
  const manifest = (runtime) => JSON.stringify({ happierExpoRuntimeVersion: runtime });
  git('init', '-q');
  // Use the real release-baseline owner; only Git/remote history is a fixture.
  commit('scripts/pipeline/release/compute-versioned-component-changes.mjs',
    `export { resolveLatestStableReleaseBaseline } from ${JSON.stringify(new URL('../release/compute-versioned-component-changes.mjs', import.meta.url).href)};`);
  const stable = commit('apps/ui/package.json', manifest('runtime-a'));
  git('branch', 'main');
  git('tag', 'ui-web-v0.2.0');
  const supersededNativeChange = commit('apps/ui/patches/native.patch', 'native change without a bump');
  const unrelatedPush = commit('apps/cli/fix.ts', 'unrelated');
  const bumped = commit('apps/ui/package.json', manifest('runtime-b'));
  git('clone', '-q', '--bare', '.', path.join(root, 'remote.git'));
  git('remote', 'add', 'origin', path.join(root, 'remote.git'));
  const resolve = (head, before) => {
    git('read-tree', '-u', '--reset', head);
    const output = path.join(root, `output-${head}`);
    execFileSync('bash', ['-c', baseline.run], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'],
      env: { ...process.env, HEAD_SHA: head, BASE_SHA: before, GITHUB_SHA: head, GITHUB_OUTPUT: output } });
    return Object.fromEntries(fs.readFileSync(output, 'utf8').trim().split('\n').map((line) => line.split('=')));
  };
  assert.deepEqual(resolve(unrelatedPush, supersededNativeChange), { sha: stable, same_runtime: 'true' });
  assert.deepEqual(resolve(bumped, unrelatedPush), { sha: stable, same_runtime: 'false' });

  // A new runtime already separates old binaries from new JavaScript, so the paired install has nothing to decide.
  const comparison = steps.slice(steps.indexOf(baseline) + 1);
  assert.ok(comparison.some((step) => /check-native-runtime\.mjs/.test(step.run ?? '')));
  for (const step of comparison) assert.equal(step.if, "${{ steps.baseline.outputs.same_runtime == 'true' }}", step.name ?? step.uses);
});

// Expo 0.15.4 labels the complete config require graph expoConfigPlugins.
// Substitute only the external Expo CLI, leaving comparison and hashing real.
for (const change of ['releaseRings', 'configDependency', 'nativeModule', 'expoConfig', 'nativeDir', 'pluginOutput', 'gradle', 'podfile', 'sharedNativeInput']) {
  test(`native comparison classifies ${change} without changing runtime fingerprints`, async () => {
    const sources = [
      { type: 'file', filePath: '../../packages/release-runtime/releaseRings.cjs', reasons: ['expoConfigPlugins'], hash: 'rings-a' },
      { type: 'file', filePath: '../../node_modules/semver/index.js', reasons: ['expoConfigPlugins'], hash: 'js-a' },
      { type: 'contents', id: 'expoAutolinkingConfig:android', reasons: ['expoAutolinkingAndroid'], hash: 'module-v1' },
      { type: 'contents', id: 'expoConfig', reasons: ['expoConfig'], hash: 'permissions-a' },
      { type: 'dir', filePath: 'android', reasons: ['bareNativeDir'], hash: 'native-a' },
      { type: 'file', filePath: 'ios/plugin-output.plist', reasons: ['bareNativeDir'], hash: 'plugin-a' },
      { type: 'file', filePath: 'android/build.gradle', reasons: ['bareNativeDir'], hash: 'gradle-a' },
      { type: 'file', filePath: 'ios/Podfile', reasons: ['bareNativeDir'], hash: 'pods-a' },
      { type: 'file', filePath: 'native-input.js', reasons: ['expoConfigPlugins', 'additional'], hash: 'shared-a' },
    ];
    const changed = structuredClone(sources);
    changed[['releaseRings', 'configDependency', 'nativeModule', 'expoConfig', 'nativeDir', 'pluginOutput', 'gradle', 'podfile', 'sharedNativeInput'].indexOf(change)].hash += '-changed';
    const hash = (inputs, purpose) => generateProjectFingerprintHash({
      uiDir: new URL('../../../apps/ui', import.meta.url).pathname, platform: 'android', profile: 'production', env: {}, purpose,
      capture: () => JSON.stringify({ hash: 'a'.repeat(40), sources: inputs }),
    });
    const baseline = { baseFingerprint: await hash(sources, 'native-comparison'), baseRuntimeVersion: 'runtime-a', currentRuntimeVersion: 'runtime-a' };
    const currentFingerprint = await hash(changed, 'native-comparison');
    if (['releaseRings', 'configDependency'].includes(change)) {
      assert.equal(compareMobileNativeRuntime({ ...baseline, currentFingerprint }).storeBuildRequired, false);
      assert.notEqual(await hash(sources), await hash(changed), 'runtime fingerprint must keep config evaluation sources');
    } else {
      assert.throws(() => compareMobileNativeRuntime({ ...baseline, currentFingerprint }), { code: 'NATIVE_RUNTIME_BUMP_REQUIRED' });
    }
  });
}
