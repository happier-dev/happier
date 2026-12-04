import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';

import {
  resolveIosSimulatorDevice,
  runIosProfilingRuntime,
} from './ios_profiling_runtime.mjs';

test('resolveIosSimulatorDevice resolves an explicit simulator UDID from simctl JSON', async () => {
  const device = await resolveIosSimulatorDevice({
    device: 'SIM-2',
    runCapture: async () =>
      JSON.stringify({
        devices: {
          'iOS 26.4': [
            { udid: 'SIM-1', name: 'iPhone 17', state: 'Shutdown', isAvailable: true },
            { udid: 'SIM-2', name: 'Happier Perf', state: 'Booted', isAvailable: true },
          ],
        },
      }),
  });

  assert.deepEqual(device, { udid: 'SIM-2', name: 'Happier Perf', runtime: 'iOS 26.4', state: 'Booted' });
});

test('runIosProfilingRuntime builds with debug dylib disabled then installs and launches the same bundle', async t => {
  const fixture = await createTempFixture(t, { prefix: 'ios-release-profile-' });
  const appPath = fixture.path('Happier-Local.app');
  await mkdir(appPath);
  const bytes = Buffer.alloc(12);
  bytes.writeBigUInt64LE(0x1f1903c103bc1fc6n);
  bytes.writeUInt32LE(99, 8);
  const bundlePath = fixture.path('Happier-Local.app', 'main.jsbundle');
  await writeFile(bundlePath, bytes);
  const calls = [];
  const options = {
    uiDir: '/repo/apps/ui',
    device: 'SIM-1',
    configuration: 'Release',
    runCapture: async (cmd, args) => {
      calls.push(['capture', cmd, args]);
      if (cmd === 'xcrun') {
        return JSON.stringify({
          devices: {
            'iOS 26.4': [{ udid: 'SIM-1', name: 'Happier Perf', state: 'Booted', isAvailable: true }],
          },
        });
      }
      if (cmd === 'xcodebuild') {
        assert.ok(args.includes('ENABLE_DEBUG_DYLIB=NO'), `expected show settings to disable debug dylib: ${args.join(' ')}`);
        assert.ok(args.includes('ONLY_ACTIVE_ARCH=YES'), `expected show settings to use active simulator arch: ${args.join(' ')}`);
        assert.ok(args.includes('SENTRY_DISABLE_AUTO_UPLOAD=true'), `expected show settings to disable Sentry uploads: ${args.join(' ')}`);
        return `
          ENABLE_DEBUG_DYLIB = NO
          TARGET_BUILD_DIR = ${fixture.path()}
          FULL_PRODUCT_NAME = Happier-Local.app
          PRODUCT_BUNDLE_IDENTIFIER = dev.happier.stack.prof
        `;
      }
      throw new Error(`unexpected capture command ${cmd}`);
    },
    run: async (cmd, args) => {
      calls.push(['run', cmd, args]);
    },
  };
  const result = await runIosProfilingRuntime(options);

  const buildCall = calls.find((entry) => entry[0] === 'run' && entry[1] === 'xcodebuild');
  assert.ok(buildCall, `expected xcodebuild run call: ${JSON.stringify(calls)}`);
  assert.ok(buildCall[2].includes('ENABLE_DEBUG_DYLIB=NO'), `expected build to disable debug dylib: ${buildCall[2].join(' ')}`);
  assert.ok(buildCall[2].includes('ONLY_ACTIVE_ARCH=YES'), `expected build to use active simulator arch: ${buildCall[2].join(' ')}`);
  assert.ok(buildCall[2].includes('SENTRY_DISABLE_AUTO_UPLOAD=true'), `expected build to disable Sentry uploads: ${buildCall[2].join(' ')}`);
  assert.deepEqual(calls.at(-2), ['run', 'xcrun', ['simctl', 'install', 'SIM-1', appPath]]);
  assert.deepEqual(calls.at(-1), [
    'run',
    'xcrun',
    ['simctl', 'launch', '--terminate-running-process', 'SIM-1', 'dev.happier.stack.prof'],
  ]);
  assert.deepEqual(result, {
    appPath: appPath,
    bundleId: 'dev.happier.stack.prof',
    configuration: 'Release',
    debugDylib: 'NO',
    hermesBytecodeVersion: 99,
    device: { udid: 'SIM-1', name: 'Happier Perf', runtime: 'iOS 26.4', state: 'Booted' },
  });
  await writeFile(bundlePath, 'globalThis.a = 2;');
  calls.length = 0;
  await assert.rejects(runIosProfilingRuntime(options), /expected Hermes bytecode/i);
  assert.equal(calls.some(([kind, command]) => kind === 'run' && command === 'xcrun'), false);
});
