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
    fs.writeFileSync(path.join(bin, 'pnpm'), `#!/usr/bin/env node
const fs = require('node:fs');
console.log(JSON.stringify({hash:'a'.repeat(40),sources:[{type:'contents',id:'native',hash:fs.readFileSync('native-input','utf8')}]}));
`, { mode: 0o700 });
    const roots = ['base', 'head'].map((name) => path.join(tmp, name));
    for (const [index, root] of roots.entries()) {
      const ui = path.join(root, 'apps/ui'); fs.mkdirSync(ui, { recursive: true });
      fs.writeFileSync(path.join(ui, 'package.json'), JSON.stringify({ happierExpoRuntimeVersion: 'runtime-a' }));
      fs.writeFileSync(path.join(ui, 'eas.json'), JSON.stringify({ build: { production: { env: { APP_ENV: 'production' } } } }));
      fs.writeFileSync(path.join(ui, 'native-input'), index ? 'native-b' : 'native-a');
      for (const name of ['appVariantConfig.cjs', 'appProjectConfig.cjs']) {
        fs.copyFileSync(new URL(`../../../apps/ui/${name}`, import.meta.url), path.join(ui, name));
      }
      const rings = path.join(root, 'packages/release-runtime');
      fs.mkdirSync(rings, { recursive: true });
      fs.copyFileSync(new URL('../../../packages/release-runtime/releaseRings.cjs', import.meta.url), path.join(rings, 'releaseRings.cjs'));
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
    // The historical snapshot has an App variant module but predates the shared resolver.
    fs.writeFileSync(path.join(roots[0], 'apps/ui/appVariantConfig.cjs'), 'module.exports = {};');
    const transition = run();
    assert.equal(transition.status, 0, transition.stderr);
    const decision = JSON.parse(transition.stdout);
    assert.equal(decision.storeBuildRequired, true);
    assert.ok(decision.platforms.every(({ nativeChanged, runtimeBumped }) => !nativeChanged && runtimeBumped));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('source CI requires the real native fingerprint/runtime comparison', async () => {
  const fs = await import('node:fs');
  const { default: YAML } = await import('yaml');
  const workflow = YAML.parse(fs.readFileSync(new URL('../../../.github/workflows/tests.yml', import.meta.url), 'utf8'));
  const job = workflow.jobs['native-runtime-policy'];
  assert.ok(workflow.jobs.ci_summary.needs.includes('native-runtime-policy'));
  assert.ok(workflow.jobs.gate.needs.includes('native-runtime-policy'));
  assert.match(JSON.stringify(workflow.jobs.gate.steps), /'native-runtime-policy': 'run_mobile_native'/);
  assert.match(JSON.stringify(job.steps), /check-native-runtime.mjs --base-dir/);
  assert.equal(job.steps.filter((step) => step.uses?.startsWith('actions\/checkout@')).length, 2);
  assert.ok(job.steps.some((step) => step.name === 'Install baseline native inputs independently'));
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
