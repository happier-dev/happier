import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '../../..');
const fixedRuntime = JSON.parse(fs.readFileSync(path.join(root, 'apps/ui/package.json'))).happierExpoRuntimeVersion;

for (const profile of ['production', 'production-apk', 'internalpreview']) {
  test(`${profile} native builds and OTA publish the fixed store runtime`, async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'store-runtime-'));
    try {
      const bin = path.join(tmp, 'bin');
      fs.mkdirSync(bin);
      // Replace only external Expo/EAS commands, leaving both pipeline entries real.
      const stub = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('fingerprint:generate')) {
 console.log(JSON.stringify({hash:'a'.repeat(40),sources:[{type:'contents',id:'native',hash:'native-source'}]}));
} else if (args.includes('build')) {
 fs.writeFileSync(process.env.RUNTIME_CAPTURE, JSON.stringify({runtime:require(require.resolve('expo/config',{paths:[process.cwd()]})).getConfig(process.cwd()).exp.runtimeVersion, fingerprint:process.env.EXPO_UPDATES_FINGERPRINT_OVERRIDE}));
 if (args.includes('--local')) fs.writeFileSync(args[args.indexOf('--output')+1], Buffer.alloc(1000001));
 else console.log(JSON.stringify([{id:'scheduled',platform:'ios',status:'IN_QUEUE'}]));
} else if (args.includes('update')) {
 fs.appendFileSync(process.env.OTA_CAPTURE, (process.env.HAPPIER_EXPO_RUNTIME_VERSION || '')+'\\n');
}
`;
      for (const name of ['pnpm', 'npx']) fs.writeFileSync(path.join(bin, name), stub, { mode: 0o700 });
      const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, CI: 'true', EXPO_TOKEN: 'boundary-fixture', SENTRY_AUTH_TOKEN: '', HAPPIER_EXPO_RUNTIME_VERSION: 'stale-inherited-runtime', EXPO_UPDATES_FINGERPRINT_OVERRIDE: 'stale-inherited-fingerprint', HAPPIER_EXPO_RUNTIME_VERSION_POLICY: 'fingerprint', HAPPIER_PIPELINE_STAGE_EAS_LOCAL_BUILD: '0', RUNTIME_CAPTURE: path.join(tmp, 'native'), OTA_CAPTURE: path.join(tmp, 'ota') };
      const run = (file, args) => execFileSync(process.execPath, [path.join(root, 'scripts/pipeline/expo', file), ...args], { cwd: root, env, stdio: 'pipe' });
      const environment = profile.replace(/-apk$/, '');
      run('ota-update.mjs', ['--environment', environment, '--platform', 'android', '--interactive', 'false', '--message', 'runtime parity test']);
      const { resolveMobileOtaRuntimeVersions } = await import('./mobile-release-environments.mjs');
      assert.deepEqual(fs.readFileSync(env.OTA_CAPTURE, 'utf8').trim().split('\n'), resolveMobileOtaRuntimeVersions(environment, 'android'));
      // Local Android was the incident path; cloud iOS must consume the same policy.
      for (const mode of ['local', 'cloud']) {
        run('native-build.mjs', ['--platform', mode === 'local' ? 'android' : 'ios', '--profile', profile, '--build-mode', mode, '--artifact-out', path.join(tmp, 'artifact.apk'), '--out', path.join(tmp, 'native.json'), '--wait', 'false', '--dump-view', 'false']);
        const native = JSON.parse(fs.readFileSync(env.RUNTIME_CAPTURE));
        assert.equal(native.runtime, fixedRuntime);
        assert.ok(fs.readFileSync(env.OTA_CAPTURE, 'utf8').trim().split('\n').includes(native.runtime));
        assert.equal(native.fingerprint, '');
      }
      run('ota-update.mjs', ['--environment', environment, '--platform', 'android', '--interactive', 'false', '--message', 'pinned runtime test', '--runtime-version', 'historical-binary-runtime']);
      assert.equal(fs.readFileSync(env.OTA_CAPTURE, 'utf8').trim().split('\n').at(-1), 'historical-binary-runtime');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

for (const [platform, expectedLegacy] of [
  ['android', ['035d9fae05889441524323f0631e70e9665b823c', '282cb2462b67e2d98209616ac9554c7312028e91']],
  ['ios', ['cc977ef9c28521658facc255d7ffd68b6af5b6fa']],
]) {
  test(`stable OTA excludes incompatible legacy ${platform} store runtimes`, async () => {
    const { resolveMobileOtaRuntimeVersions } = await import('./mobile-release-environments.mjs');
    assert.deepEqual(resolveMobileOtaRuntimeVersions('production', platform), [fixedRuntime]);
    assert.deepEqual(resolveMobileOtaRuntimeVersions('internalpreview', platform), [fixedRuntime]);
    assert.deepEqual(resolveMobileOtaRuntimeVersions('production', platform, 'explicit-runtime'), ['explicit-runtime']);
  });
}
