import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { artifactPreparationProcessBoundary } from './nativeArtifactTestkit.mjs';
import { resolveMobileRuntimeVersion } from './mobile-release-environments.mjs';

const root = path.resolve(import.meta.dirname, '../../..');
const fixedRuntime = JSON.parse(fs.readFileSync(path.join(root, 'apps/ui/package.json'))).happierExpoRuntimeVersion;

test('prepared OTA for production-preview preserves the signed native runtime and preview channel', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'signed-ota-parity-'));
  try {
    const bin = path.join(tmp, 'bin');
    fs.mkdirSync(bin);
    const stub = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
if (args.includes('config') || args.includes('build') || args.includes('export') || args.includes('update')) {
 const cfg = require(require.resolve('expo/config', { paths: [process.cwd()] })).getConfig(process.cwd()).exp;
 if (args.includes('config')) {
   console.log(JSON.stringify(cfg));
   process.exit(0);
 }
 const signingArg = args.indexOf('--private-key-path');
 const signingPath = signingArg < 0 ? null : args[signingArg + 1];
 const record = {
   kind: args.includes('build') ? 'native' : args.includes('export') ? 'export' : 'publish',
   signingPath,
   signingFileMode: signingPath ? fs.statSync(signingPath).mode & 0o777 : null,
   runtime: cfg.runtimeVersion,
   channel: cfg.updates.requestHeaders['expo-channel-name'],
   app: cfg.ios.bundleIdentifier,
   signing: cfg.updates.codeSigningMetadata ?? null,
   signingInputInChild: Object.hasOwn(process.env, 'EXPO_UPDATES_CODE_SIGNING_PRIVATE_KEY'),
 };
 fs.appendFileSync(process.env.OTA_CAPTURE, JSON.stringify(record)+'\\n');
 if (record.kind === 'native') console.log(JSON.stringify([{id:'scheduled',platform:'ios',status:'IN_QUEUE'}]));
 if (record.kind === 'export') {
   const output = args[args.indexOf('--output-dir')+1];
   fs.mkdirSync(output, { recursive: true });
   fs.writeFileSync(path.join(output, 'bundle.js'), 'prepared bundle');
 }
}
`;
    for (const name of ['pnpm', 'npx']) fs.writeFileSync(path.join(bin, name), stub, { mode: 0o700 });
    const sha = 'a'.repeat(40);
    fs.writeFileSync(path.join(bin, 'git'), `#!/usr/bin/env node\nconsole.log('${sha}');\n`, { mode: 0o700 });
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      npm_execpath: path.join(bin, 'pnpm'),
      CI: 'true',
      GITHUB_ACTIONS: '',
      EXPO_TOKEN: 'process-boundary-fixture',
      POSTHOG_API_KEY: 'phc_test',
      SENTRY_DSN: `https://${'0'.repeat(32)}@sentry.example.test/1`,
      SENTRY_AUTH_TOKEN: '',
      HAPPIER_RELEASE_SOURCE_CI_RESULT: 'success',
      OTA_CAPTURE: path.join(tmp, 'records'),
    };
    delete env.EXPO_UPDATES_CODE_SIGNING_PRIVATE_KEY;
    const run = (file, args, childEnv = env) => execFileSync(
      process.execPath, [path.join(root, 'scripts/pipeline/expo', file), ...args],
      { cwd: root, env: childEnv, encoding: 'utf8', stdio: 'pipe' },
    );
    const profile = 'production-preview';
    const otaArgs = ['--environment', profile, '--platform', 'ios', '--input-dir', path.join(tmp, 'prepared')];
    run('ota-update.mjs', [...otaArgs, '--phase', 'prepare', '--source-sha', sha]);
    run('native-build.mjs', [
      '--platform', 'ios', '--profile', profile, '--out', path.join(tmp, 'native.json'),
      '--wait', 'false', '--dump-view', 'false',
    ]);
    const publishArgs = [...otaArgs, '--phase', 'publish', '--expected-source-sha', sha, '--message', 'parity'];
    assert.throws(() => run('ota-update.mjs', [...publishArgs, '--expected-source-sha', 'b'.repeat(40)]), /exact prepared source checkout/);
    assert.throws(() => run('ota-update.mjs', publishArgs), /required for signed Expo Updates/);
    assert.throws(() => run('ota-update.mjs', publishArgs, { ...env, GITHUB_ACTIONS: 'true' }), /requires the local release operator/);
    const readRecords = () => fs.readFileSync(env.OTA_CAPTURE, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(readRecords().length, 2, 'missing signing input must stop before invoking the publisher');
    run('ota-update.mjs', publishArgs, { ...env, EXPO_UPDATES_CODE_SIGNING_PRIVATE_KEY: 'stub fixture, not a key' });
    const [exported, native, { signingPath, signingFileMode, ...published }] = readRecords();
    assert.equal(native.kind, 'native');
    assert.equal(exported.kind, 'export');
    assert.deepEqual({ ...exported, kind: 'native' }, native);
    assert.deepEqual({ ...published, signingPath: null, signingFileMode: null, kind: 'native' }, native);
    assert.ok(signingPath, 'EAS must be invoked with a signing file');
    if (process.platform !== 'win32') assert.equal(signingFileMode, 0o600);
    assert.equal(fs.existsSync(signingPath), false);
    assert.equal(published.kind, 'publish');
    assert.equal(published.signingInputInChild, false);
    assert.equal(published.channel, 'preview');
    assert.equal(native.channel, 'preview');
    assert.equal(native.app, 'dev.happier.app');
    assert.notEqual(native.runtime, fixedRuntime);
    assert.deepEqual(native.signing, { keyid: 'main', alg: 'rsa-v1_5-sha256' });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

for (const profile of ['production', 'production-apk', 'production-preview-apk', 'preview', 'preview-apk', 'internalpreview', 'alpha', 'alpha-apk']) {
  test(`${profile} native builds and OTA policy share the fixed runtime`, () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'store-runtime-'));
    try {
      const bin = path.join(tmp, 'bin');
      fs.mkdirSync(bin);
      // Replace only external Expo/EAS commands, leaving both pipeline entries real.
      const stub = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const config = () => require(require.resolve('expo/config', { paths: [process.cwd()] })).getConfig(process.cwd()).exp;
const capture = () => ({
 runtime: config().runtimeVersion,
 fingerprint: process.env.EXPO_UPDATES_FINGERPRINT_OVERRIDE,
});
if (args.includes('fingerprint:generate')) {
 console.log(JSON.stringify({hash:'a'.repeat(40),sources:[{type:'contents',id:'native',hash:'native-source'}]}));
} else if (args.includes('config')) {
 console.log(JSON.stringify(config()));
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
        GITHUB_ACTIONS: '',
        EXPO_TOKEN: 'boundary-fixture',
        EXPO_UPDATES_CODE_SIGNING_PRIVATE_KEY: 'stub fixture, not a key',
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
      const signed = ['production', 'production-preview', 'internalpreview'].includes(environment);
      const expectedRuntime = environment === 'alpha' ? `${fixedRuntime}-alpha` : signed ? `${fixedRuntime}-ota-v1` : fixedRuntime;
      const runOta = (...args) => run('ota-update.mjs', ['--environment', environment, '--platform', 'android', '--interactive', 'false', '--message', 'runtime parity test', ...args]);
      const readOta = () => fs.readFileSync(env.OTA_CAPTURE, 'utf8').trim().split('\n').map(line => JSON.parse(line));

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
      } else if (signed) {
        assert.throws(() => runOta('--runtime-version', fixedRuntime), /Signed OTA must target runtime/);
        assert.equal(readOta().length, 1);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

test('store OTA selects the new signed runtime without the unsigned predecessor', () => {
  const source = { manifestRuntimeVersion: fixedRuntime, env: {} };
  assert.equal(resolveMobileRuntimeVersion('production', '', source), `${fixedRuntime}-ota-v1`);
  assert.equal(resolveMobileRuntimeVersion('internalpreview', '', source), `${fixedRuntime}-ota-v1`);
});
