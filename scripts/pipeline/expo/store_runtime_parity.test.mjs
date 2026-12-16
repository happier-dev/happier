import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { artifactPreparationProcessBoundary } from './nativeArtifactTestkit.mjs';
import { resolveMobileOtaRuntimeVersions } from './mobile-release-environments.mjs';

const root = path.resolve(import.meta.dirname, '../../..');
const fixedRuntime = JSON.parse(fs.readFileSync(path.join(root, 'apps/ui/package.json'))).happierExpoRuntimeVersion;

for (const profile of ['production', 'production-apk', 'preview', 'preview-apk', 'internalpreview', 'alpha', 'alpha-apk']) {
  test(`${profile} native builds and OTA policy share the fixed runtime`, () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'store-runtime-'));
    try {
      const bin = path.join(tmp, 'bin');
      fs.mkdirSync(bin);
      // Replace only external Expo/EAS commands, leaving both pipeline entries real.
      const stub = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const capture = () => ({
 runtime: require(require.resolve('expo/config', { paths: [process.cwd()] })).getConfig(process.cwd()).exp.runtimeVersion,
 fingerprint: process.env.EXPO_UPDATES_FINGERPRINT_OVERRIDE,
});
if (args.includes('fingerprint:generate')) {
 console.log(JSON.stringify({hash:'a'.repeat(40),sources:[{type:'contents',id:'native',hash:'native-source'}]}));
} else if (args.includes('build')) {
 fs.writeFileSync(process.env.RUNTIME_CAPTURE, JSON.stringify(capture()));
 if (args.includes('--local')) fs.writeFileSync(args[args.indexOf('--output')+1], Buffer.alloc(1000001));
 else console.log(JSON.stringify([{id:'scheduled',platform:'ios',status:'IN_QUEUE'}]));
} else if (args.includes('update')) {
 fs.appendFileSync(process.env.OTA_CAPTURE, JSON.stringify({ ...capture(), target: process.env.HAPPIER_EXPO_RUNTIME_VERSION })+'\\n');
}
`;
      for (const name of ['pnpm', 'npx']) fs.writeFileSync(path.join(bin, name), stub, { mode: 0o700 });
      const env = {
        ...process.env,
        NODE_OPTIONS: artifactPreparationProcessBoundary(tmp),
        PATH: `${bin}:${process.env.PATH}`,
        npm_execpath: path.join(bin, 'pnpm'),
        CI: 'true',
        EXPO_TOKEN: 'boundary-fixture',
        POSTHOG_API_KEY: 'phc_test',
        SENTRY_DSN: `https://${'0'.repeat(32)}@sentry.example.test/1`,
        SENTRY_AUTH_TOKEN: '',
        HAPPIER_RELEASE_SOURCE_CI_RESULT: 'success',
        HAPPIER_EXPO_RUNTIME_VERSION: 'stale-inherited-runtime',
        EXPO_UPDATES_FINGERPRINT_OVERRIDE: 'stale-inherited-fingerprint',
        HAPPIER_EXPO_RUNTIME_VERSION_POLICY: 'fingerprint',
        HAPPIER_PIPELINE_STAGE_EAS_LOCAL_BUILD: '0',
        RUNTIME_CAPTURE: path.join(tmp, 'native'),
        OTA_CAPTURE: path.join(tmp, 'ota'),
      };
      const run = (file, args) => execFileSync(process.execPath, [path.join(root, 'scripts/pipeline/expo', file), ...args], { cwd: root, env, stdio: 'pipe' });
      const environment = profile.replace(/-apk$/, '');
      const expectedRuntime = environment === 'alpha' ? `${fixedRuntime}-alpha` : fixedRuntime;
      const runOta = (...args) => run('ota-update.mjs', ['--environment', environment, '--platform', 'android', '--interactive', 'false', '--message', 'runtime parity test', ...args]);
      const readOta = () => fs.readFileSync(env.OTA_CAPTURE, 'utf8').trim().split('\n').map(line => JSON.parse(line));
      assert.deepEqual(resolveMobileOtaRuntimeVersions(environment, 'android'), [expectedRuntime]);
      if (environment === 'preview') {
        assert.throws(() => runOta(), { status: 1 });
        assert.equal(fs.existsSync(env.OTA_CAPTURE), false);
      } else {
        runOta();
        assert.deepEqual(readOta(), [{ runtime: expectedRuntime, fingerprint: '', target: expectedRuntime }]);
      }
      // Local Android was the incident path; cloud iOS must consume the same policy.
      for (const mode of ['local', 'cloud']) {
        run('native-build.mjs', ['--platform', mode === 'local' ? 'android' : 'ios', '--profile', profile, '--build-mode', mode, '--artifact-out', path.join(tmp, 'artifact.apk'), '--out', path.join(tmp, 'native.json'), '--wait', 'false', '--dump-view', 'false']);
        const native = JSON.parse(fs.readFileSync(env.RUNTIME_CAPTURE));
        assert.deepEqual(native, { runtime: expectedRuntime, fingerprint: '' });
      }
      if (environment === 'alpha') {
        assert.throws(() => runOta('--runtime-version', fixedRuntime), /Alpha OTA must use the alpha runtime/);
        assert.equal(readOta().length, 1);
      } else if (environment !== 'preview') {
        runOta('--runtime-version', 'historical-binary-runtime');
        assert.deepEqual(readOta().at(-1), { runtime: 'historical-binary-runtime', fingerprint: '', target: 'historical-binary-runtime' });
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

for (const platform of ['android', 'ios']) {
  test(`stable OTA excludes incompatible legacy ${platform} store runtimes`, () => {
    assert.deepEqual(resolveMobileOtaRuntimeVersions('production', platform), [fixedRuntime]);
    assert.deepEqual(resolveMobileOtaRuntimeVersions('internalpreview', platform), [fixedRuntime]);
    assert.deepEqual(resolveMobileOtaRuntimeVersions('production', platform, 'explicit-runtime'), ['explicit-runtime']);
  });
}
