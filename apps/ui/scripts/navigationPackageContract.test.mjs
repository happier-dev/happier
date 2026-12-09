// @happier-test-preparation source
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import semver from 'semver';
import { parsePatch } from 'diff';
import { readPnpmPatches } from '../tools/postinstall/pnpmPatches.mjs';

const require = createRequire(import.meta.url);
function installedPath(name, ...segments) {
  return join(dirname(require.resolve(`${name}/package.json`)), ...segments);
}

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf-8'));
}

function readPodVersion(podfileLockContents, podName) {
  const escapedPodName = podName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = podfileLockContents.match(new RegExp(`^  - ${escapedPodName} \\(([^)]+)\\):?`, 'm'));
  return match?.[1] ?? null;
}

test('workspace vendor patches are syntactically valid native pnpm inputs', async () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
  const patches = readPnpmPatches(root);
  assert.ok(patches.length > 0);
  for (const { patchFile } of patches) {
    const effects = parsePatch(await readFile(patchFile, 'utf8'));
    assert.ok(effects.length > 0, patchFile);
    for (const effect of effects) assert.equal(typeof effect.newFileName, 'string', patchFile);
  }
});

test('apps/ui direct @react-navigation/native range satisfies navigator peer requirements', async () => {
  const scriptsDir = dirname(fileURLToPath(import.meta.url));
  const packageRoot = dirname(scriptsDir);

  const packageJson = await readJson(join(packageRoot, 'package.json'));
  const directNativeRange = packageJson?.dependencies?.['@react-navigation/native'];

  assert.equal(typeof directNativeRange, 'string');

  const navigatorPackages = [
    '@react-navigation/bottom-tabs',
    '@react-navigation/native-stack',
    '@react-navigation/drawer',
  ];

  for (const packageName of navigatorPackages) {
    const navigatorPackageJson = await readJson(
      require.resolve(`${packageName}/package.json`),
    );
    const requiredNativeRange = navigatorPackageJson?.peerDependencies?.['@react-navigation/native'];

    assert.equal(
      typeof requiredNativeRange,
      'string',
      `${packageName} should declare a @react-navigation/native peer range`,
    );
    assert.equal(
      semver.subset(directNativeRange, requiredNativeRange),
      true,
      `apps/ui declares @react-navigation/native ${directNativeRange}, but ${packageName} requires ${requiredNativeRange}`,
    );
  }
});

test('apps/ui fast test lane is read-only and leaves patch/vendor mutation to install', async () => {
  const scriptsDir = dirname(fileURLToPath(import.meta.url));
  const packageRoot = dirname(scriptsDir);

  const packageJson = await readJson(join(packageRoot, 'package.json'));
  const testScript = packageJson?.scripts?.test;
  const localTestScript = packageJson?.scripts?.['test:local'];
  const unitTestScript = packageJson?.scripts?.['test:unit'];
  const localUnitTestScript = packageJson?.scripts?.['test:unit:local'];
  const installScript = packageJson?.scripts?.['postinstall:real'];

  assert.equal(typeof testScript, 'string');
  assert.match(testScript, /--script=test:local/);
  assert.equal(typeof localTestScript, 'string');
  assert.match(localTestScript, /\btest:unit:local\b/);
  assert.match(localTestScript, /navigationPackageContract\.test\.mjs/);
  assert.match(
    localTestScript,
    /verifyReactNativeEnrichedMarkdownWebStreamingPatch\.test\.mjs/,
    'the full UI test lane should verify the patched enriched-markdown web streaming artifacts',
  );
  assert.equal(packageJson?.scripts?.['postinstall:patches'], undefined);
  assert.match(installScript, /tools\/postinstall\.mjs/);
  assert.equal(typeof unitTestScript, 'string');
  assert.match(unitTestScript, /--script=test:unit:local/);
  assert.equal(typeof localUnitTestScript, 'string');
  assert.doesNotMatch(localUnitTestScript, /\bpostinstall(?::patches)?\b/);
  assert.match(localUnitTestScript, /runVitestShards\.mjs/);
});

test('apps/ui source validation does not prepare workspace runtime packages', async () => {
  const scriptsDir = dirname(fileURLToPath(import.meta.url));
  const packageRoot = dirname(scriptsDir);
  const packageJson = await readJson(join(packageRoot, 'package.json'));
  const scripts = packageJson?.scripts ?? {};

  for (const scriptName of [
    'test:unit:local',
    'test:integration:local',
    'test:integration:legend-native:local',
    'test:integration:legend-fabric:local',
    'test:activity-surfaces:local',
    'typecheck:local',
    'typecheck:activity-surfaces:local',
  ]) {
    const command = scripts[scriptName];
    assert.equal(typeof command, 'string', `${scriptName} must have a local source-validation command`);
    assert.doesNotMatch(command, /ensure:workspace:built|ensureWorkspacePackagesBuilt|syncSharedDepsForSourceDev|buildSharedDeps/);
  }

  assert.match(scripts.start, /ensure:workspace:built|ensureWorkspacePackagesBuilt\.mjs/);
  assert.match(scripts['tauri:dev'], /ensure:workspace:built|ensureWorkspacePackagesBuilt\.mjs/);
  assert.match(scripts['test:native-e2e:activity-surfaces'], /ensure:workspace:built|ensureWorkspacePackagesBuilt\.mjs/);
});

test('apps/ui declares patch and vendor sources as install freshness inputs', async () => {
  const scriptsDir = dirname(fileURLToPath(import.meta.url));
  const packageRoot = dirname(scriptsDir);
  const packageJson = await readJson(join(packageRoot, 'package.json'));
  const freshnessInputs = packageJson?.happier?.installFreshnessInputs;

  assert.ok(Array.isArray(freshnessInputs));
  assert.ok(freshnessInputs.includes('tools/postinstall.mjs'));
  assert.ok(freshnessInputs.includes('tools/resolveUiPostinstallTasks.mjs'));
  assert.ok(freshnessInputs.includes('tools/react-native-enriched-markdown'));
  assert.ok(freshnessInputs.includes('tools/diffs'));
  assert.ok(freshnessInputs.includes('tools/codemirror'));
  assert.ok(freshnessInputs.includes('tools/xterm'));
  assert.ok(freshnessInputs.includes('tools/tiptap'));
  for (const relativePath of freshnessInputs) {
    await assert.doesNotReject(
      () => stat(join(packageRoot, relativePath)),
      `install freshness input must exist: ${relativePath}`,
    );
  }
});

// SDK 58's vendored router is the dependency API used by WebRouteModalStackNavigator.
// Exercise it directly: the retired SDK 55 modal/history files are no longer patch targets.
function installedStackContract() {
  const { StackRouter, StackActions, getStackRoutes } = require(installedPath(
    'expo-router', 'build', 'react-navigation', 'routers', 'StackRouter.js',
  ));
  const { isActionHandled } = require(installedPath(
    'expo-router', 'build', 'react-navigation', 'routers', 'utils.js',
  ));
  const routeNames = ['index', 'settings', 'search'];
  return {
    router: StackRouter({ initialRouteName: 'index' }),
    StackActions,
    getStackRoutes,
    isActionHandled,
    config: { routeNames, routeParamList: {}, routeGetIdList: {} },
    initial: {
      stale: false,
      type: 'stack',
      key: 'navigator:root',
      routeKeySeq: 1,
      index: 0,
      routeNames,
      routes: [{ key: 'index:0', name: 'index' }],
    },
  };
}

test('apps/ui SDK58 stack actions return handled state and browser traversal instructions', () => {
  const { router, StackActions, isActionHandled, initial, config } = installedStackContract();
  const pushed = router.getStateForAction(initial, StackActions.push('settings'), config);
  assert.equal(isActionHandled(pushed), true);
  assert.deepEqual(pushed.state.routes.map((route) => route.name), ['index', 'settings']);
  assert.equal(pushed.state.index, 1);
  assert.deepEqual(pushed.browserHistory, { type: 'push' });

  const popped = router.getStateForAction(pushed.state, StackActions.pop(), config);
  assert.equal(isActionHandled(popped), true);
  assert.deepEqual(popped.state.routes, initial.routes);
  assert.deepEqual(popped.browserHistory, {
    type: 'pop', count: 1,
    target: { navigatorKey: initial.key, routeKey: initial.routes[0].key },
  });
  assert.equal(isActionHandled(router.getStateForAction(
    initial, StackActions.push('undeclared'), config,
  )), false);
});

test('apps/ui SDK58 stack preloads remain outside active routes until promoted', () => {
  const { router, StackActions, getStackRoutes, isActionHandled, initial, config } = installedStackContract();
  const preloaded = router.getStateForAction(initial, {
    type: 'PRELOAD', payload: { name: 'settings', params: { section: 'account' } },
  }, config);
  assert.equal(isActionHandled(preloaded), true);
  const projected = getStackRoutes(preloaded.state);
  assert.deepEqual(projected.activeRoutes, initial.routes);
  assert.equal(projected.preloadedRoutes.length, 1);
  assert.equal(projected.preloadedRoutes[0].isPreloaded, true);
  assert.equal(preloaded.state.index, 0);
  assert.equal(preloaded.browserHistory, undefined);

  const promoted = router.getStateForAction(preloaded.state,
    StackActions.push('settings', { section: 'account' }), config);
  assert.equal(isActionHandled(promoted), true);
  assert.equal(promoted.state.routes[promoted.state.index].key, projected.preloadedRoutes[0].key);
  assert.equal(promoted.state.routes[promoted.state.index].isPreloaded, undefined);
  assert.deepEqual(getStackRoutes(promoted.state).preloadedRoutes, []);
  assert.deepEqual(promoted.browserHistory, { type: 'push' });
});

test('apps/ui SDK58 declared-route changes remove guarded screens and retain valid preloads', () => {
  const { router, StackActions, getStackRoutes, isActionHandled, initial, config } = installedStackContract();
  const pushed = router.getStateForAction(initial, StackActions.push('settings'), config);
  assert.equal(isActionHandled(pushed), true);
  const preloaded = router.getStateForAction(pushed.state, {
    type: 'PRELOAD', payload: { name: 'search' },
  }, config);
  assert.equal(isActionHandled(preloaded), true);
  const changed = router.getStateForAction(preloaded.state, {
    type: 'ROUTE_NAMES_CHANGED', payload: { routeNames: ['index', 'search'] },
  }, { ...config, routeNames: ['index', 'search'] });
  assert.equal(isActionHandled(changed), true);
  const projected = getStackRoutes(changed.state);
  assert.deepEqual(projected.activeRoutes.map((route) => route.name), ['index']);
  assert.deepEqual(projected.preloadedRoutes.map((route) => route.name), ['search']);
  assert.equal(projected.preloadedRoutes[0].key, getStackRoutes(preloaded.state).preloadedRoutes[0].key);
  assert.equal(projected.preloadedRoutes[0].isPreloaded, true);
  assert.equal(changed.state.index, 0);
});

test('apps/ui postinstall verifies enriched-markdown web WASM streaming patch targets', async () => {
  const packageRoot = dirname(fileURLToPath(import.meta.url));
  const postinstallPath = join(packageRoot, '..', 'tools', 'postinstall.mjs');
  const verifierPath = join(
    packageRoot,
    '..',
    'tools',
    'postinstall',
    'verifyReactNativeEnrichedMarkdownWebStreamingPatch.mjs',
  );
  const [postinstallContents, verifierContents] = await Promise.all([
    readFile(postinstallPath, 'utf-8'),
    readFile(verifierPath, 'utf-8'),
  ]);

  assert.match(postinstallContents, /install-react-native-enriched-markdown-web-wasm/);
  assert.match(postinstallContents, /md4c\.esm\.single-file\.js/);
  assert.match(postinstallContents, /verifyReactNativeEnrichedMarkdownWebStreamingPatch/);
  assert.match(verifierContents, /src\/web\/parseMarkdown\.ts/);
  assert.match(verifierContents, /lengthBytesUTF8\(markdown\)/);
  assert.match(verifierContents, /SINGLE_FILE_BINARY_ENCODE=0/);
  assert.match(verifierContents, /export default createMd4cModule/);
});

test('apps/ui patched expo-router native stack treats unavailable liquid glass as disabled', async () => {
  const scriptsDir = dirname(fileURLToPath(import.meta.url));
  const packageRoot = dirname(scriptsDir);

  const nativeStackPath = installedPath('expo-router',
    'build',
    'fork',
    'native-stack',
    'createNativeStackNavigator.js',
  );
  const nativeStackContents = await readFile(nativeStackPath, 'utf-8');

  assert.match(
    nativeStackContents,
    /function\s+isLiquidGlassNavigatorAvailable\(\)\s*{[\s\S]*try\s*{[\s\S]*isLiquidGlassAvailable[\s\S]*}\s*catch\s*{[\s\S]*return false;/,
    'expo-router native stack should not crash when ExpoGlassEffect is unavailable in a dev client',
  );
  assert.match(
    nativeStackContents,
    /require\("expo-glass-effect\/build\/isLiquidGlassAvailable"\)/,
    'expo-router native stack should import only the liquid-glass availability helper',
  );
  assert.doesNotMatch(
    nativeStackContents,
    /require\("expo-glass-effect"\)/,
    'expo-router native stack should avoid the expo-glass-effect root export side effects',
  );
  assert.doesNotMatch(
    nativeStackContents,
    /const GLASS = \(0, expo_glass_effect_1\.isLiquidGlassAvailable\)\(\);/,
    'expo-router native stack should not eagerly require ExpoGlassEffect without a fallback',
  );
});

test('apps/ui patched expo-crypto root import avoids eager AES native module loading', async () => {
  const scriptsDir = dirname(fileURLToPath(import.meta.url));
  const packageRoot = dirname(scriptsDir);
  const repoRoot = dirname(dirname(packageRoot));

  const cryptoPathCandidates = [
    installedPath('expo-crypto', 'build', 'Crypto.js'),
    join(repoRoot, 'node_modules', 'expo-crypto', 'build', 'Crypto.js'),
  ];
  let cryptoContents = '';
  for (const candidate of cryptoPathCandidates) {
    try {
      cryptoContents = await readFile(candidate, 'utf-8');
      break;
    } catch {
    }
  }

  assert.notEqual(cryptoContents, '', 'expo-crypto Crypto.js should exist in app or root node_modules');

  assert.doesNotMatch(
    cryptoContents,
    /export\s+\*\s+from\s+['"]\.\/aes['"]/,
    'expo-crypto root import should not eagerly load ExpoCryptoAES when only digest/random helpers are used',
  );
  assert.doesNotMatch(
    cryptoContents,
    /ExpoCryptoAES/,
    'expo-crypto root import should not mention the AES native module',
  );
});

test('apps/ui uses a React Native 0.83 compatible react-native-unistyles release', async () => {
  const scriptsDir = dirname(fileURLToPath(import.meta.url));
  const packageRoot = dirname(scriptsDir);

  const packageJson = await readJson(join(packageRoot, 'package.json'));
  const directUnistylesRange = packageJson?.dependencies?.['react-native-unistyles'];
  const installedUnistylesPackageJson = await readJson(
    installedPath('react-native-unistyles', 'package.json'),
  );

  assert.equal(typeof directUnistylesRange, 'string');

  assert.equal(
    semver.gte(semver.minVersion(directUnistylesRange), '3.2.4'),
    true,
    `apps/ui declares react-native-unistyles ${directUnistylesRange}, but Expo SDK 55 / React Native 0.83 needs 3.2.4 or newer`,
  );
  assert.equal(
    semver.gte(installedUnistylesPackageJson.version, '3.2.4'),
    true,
    `apps/ui installed react-native-unistyles ${installedUnistylesPackageJson.version}, but Expo SDK 55 / React Native 0.83 needs 3.2.4 or newer`,
  );
});

test('apps/ui installs Nitro Modules in the declared version range', async () => {
  const packageJson = await readJson(new URL('../package.json', import.meta.url));
  const directNitroRange = packageJson?.dependencies?.['react-native-nitro-modules'];
  const installedNitroPackageJson = await readJson(installedPath('react-native-nitro-modules', 'package.json'));

  assert.equal(typeof directNitroRange, 'string');
  assert.equal(
    semver.satisfies(installedNitroPackageJson.version, directNitroRange),
    true,
    `apps/ui installed react-native-nitro-modules ${installedNitroPackageJson.version}, but package.json declares ${directNitroRange}`,
  );
});

test('apps/ui generated iOS project resolves the installed Nitro Modules version', async (t) => {
  const installedNitroPackageJson = await readJson(installedPath('react-native-nitro-modules', 'package.json'));
  let podfileLockContents;
  try {
    podfileLockContents = await readFile(new URL('../ios/Podfile.lock', import.meta.url), 'utf-8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    t.skip('Requires an iOS prebuild with Pods installed');
    return;
  }
  assert.equal(
    readPodVersion(podfileLockContents, 'NitroModules'),
    installedNitroPackageJson.version,
    `apps/ui iOS Podfile.lock must resolve NitroModules ${installedNitroPackageJson.version}`,
  );
});
