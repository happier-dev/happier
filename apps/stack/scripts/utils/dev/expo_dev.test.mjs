import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  buildExpoDevEnv,
  buildExpoStartArgs,
  createDirectExpoSourceAssetsReload,
  resolveExpoDevHost,
} from './expo_dev.mjs';
import { startDevReloadCoordinator } from './devReloadCoordinator.mjs';

test('resolveExpoDevHost defaults to lan and normalizes values', () => {
  assert.equal(resolveExpoDevHost({ env: {} }), 'lan');
  assert.equal(resolveExpoDevHost({ env: { HAPPIER_STACK_EXPO_HOST: 'LAN' } }), 'lan');
  assert.equal(resolveExpoDevHost({ env: { HAPPIER_STACK_EXPO_HOST: '  TuNnEl  ' } }), 'tunnel');
  assert.equal(resolveExpoDevHost({ env: { HAPPIER_STACK_EXPO_HOST: 'localhost' } }), 'localhost');
  assert.equal(resolveExpoDevHost({ env: { HAPPIER_STACK_EXPO_HOST: 'tunnel' } }), 'tunnel');
  assert.equal(resolveExpoDevHost({ env: { HAPPIER_STACK_EXPO_HOST: 'nope' } }), 'lan');
});

test('buildExpoDevEnv enables Expo Router web modal support', () => {
  const env = buildExpoDevEnv({
    baseEnv: { EXPO_UNSTABLE_WEB_MODAL: '0' },
    apiServerUrl: 'http://127.0.0.1:4000',
    wantDevClient: false,
    wantWeb: true,
  });

  assert.equal(env.EXPO_UNSTABLE_WEB_MODAL, '1');
});

test('buildExpoStartArgs builds dev-client args (preferred when mobile enabled)', () => {
  const args = buildExpoStartArgs({
    port: 8081,
    host: 'lan',
    wantWeb: true,
    wantDevClient: true,
    scheme: 'happy',
    clearCache: true,
  });
  assert.deepEqual(args, ['start', '--dev-client', '--host', 'lan', '--port', '8081', '--scheme', 'happy', '--clear']);
});

test('buildExpoStartArgs builds web args when dev-client is not requested', () => {
  const args = buildExpoStartArgs({
    port: 8081,
    host: 'lan',
    wantWeb: true,
    wantDevClient: false,
    scheme: '',
    clearCache: false,
  });
  assert.deepEqual(args, ['start', '--web', '--host', 'lan', '--port', '8081']);
});

test('buildExpoStartArgs omits --scheme when empty', () => {
  const args = buildExpoStartArgs({
    port: 8081,
    host: 'lan',
    wantWeb: false,
    wantDevClient: true,
    scheme: '',
    clearCache: false,
  });
  assert.deepEqual(args, ['start', '--dev-client', '--host', 'lan', '--port', '8081']);
});

test('buildExpoStartArgs accepts numeric port strings and does not add --clear when disabled', () => {
  const args = buildExpoStartArgs({
    port: '8082',
    host: 'localhost',
    wantWeb: true,
    wantDevClient: false,
    scheme: '',
    clearCache: false,
  });
  assert.deepEqual(args, ['start', '--web', '--host', 'localhost', '--port', '8082']);
  assert.equal(args.includes('--clear'), false);
});

test('buildExpoStartArgs throws on invalid requests', () => {
  assert.throws(
    () =>
      buildExpoStartArgs({
        port: 0,
        host: 'lan',
        wantWeb: true,
        wantDevClient: false,
        scheme: '',
        clearCache: false,
      }),
    /invalid Metro port/i
  );
  assert.throws(
    () =>
      buildExpoStartArgs({
        port: 8081,
        host: 'lan',
        wantWeb: false,
        wantDevClient: false,
        scheme: '',
        clearCache: false,
      }),
    /neither web nor dev-client requested/i
  );
});

test('createDirectExpoSourceAssetsReload refreshes source UI assets on explicit reloadNow when outputs are missing or scripts change', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-expo-source-reload-'));
  try {
    const uiDir = join(root, 'apps', 'ui');
    const stackBaseDir = join(root, 'stack-state');
    await mkdir(join(uiDir, 'scripts'), { recursive: true });
    await mkdir(join(uiDir, 'sources', 'text', 'translations'), { recursive: true });
    await writeFile(join(uiDir, 'scripts', 'sourceUiAssetPaths.mjs'), 'export const VERSION = 1;\n');
    await writeFile(join(uiDir, 'sources', 'text', 'translations', 'en.ts'), 'export const en = {};\n');

    let usableLastGreen = false;
    const calls = [];
    const reload = createDirectExpoSourceAssetsReload({
      uiDir,
      repoDir: root,
      stackBaseDir,
      env: {},
      hasUsableLastGreen: async () => usableLastGreen,
      prepareSourceAssets: async ({ uiPackageDir, inventoryPath }) => {
        calls.push({ uiPackageDir, inventoryPath });
        // Writing generated locale outputs must not self-trigger a second build.
        await writeFile(join(uiDir, 'sources', 'text', 'localeAssets.generated.js'), `export const gen = ${calls.length};\n`);
        usableLastGreen = true;
      },
    });

    const coordinator = startDevReloadCoordinator({
      enabled: true,
      observeChanges: false,
      descriptors: [reload.descriptor],
      executors: [reload.executor],
      logger: { log() {}, warn() {}, error() {} },
    });
    try {
      // Missing startup output triggers explicit reloadNow preparation exactly once.
      assert.deepEqual(await coordinator.reloadNow(), []);
      assert.equal(calls.length, 1);

      // With outputs present and no script edits, reloadNow is a no-op.
      assert.deepEqual(await coordinator.reloadNow(), []);
      assert.equal(calls.length, 1);

      // Editing a UI asset generator script triggers source asset preparation once on reloadNow.
      await writeFile(join(uiDir, 'scripts', 'sourceUiAssetPaths.mjs'), 'export const VERSION = 2;\n');
      assert.deepEqual(await coordinator.reloadNow(), []);
      assert.equal(calls.length, 2);

      // Follow-up reloadNow with no further edits remains a no-op.
      assert.deepEqual(await coordinator.reloadNow(), []);
      assert.equal(calls.length, 2);
    } finally {
      await coordinator.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
