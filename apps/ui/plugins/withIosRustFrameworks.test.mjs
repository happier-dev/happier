import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const withIosRustFrameworks = require('./withIosRustFrameworks.js');
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const resolveFromWorkspace = (specifier, options) => {
    assert.deepEqual(options, { paths: ['/workspace/apps/ui'] });
    return `/workspace/packages/${specifier.split('/')[1]}/package.json`;
};

test('iOS prebuild builds every linked Rust framework through its package script', () => {
    assert.deepEqual(withIosRustFrameworks.resolveIosRustFrameworkBuilds({
        projectRoot: '/workspace/apps/ui',
        excludedModules: ['@happier-dev/ssh-native'],
        requireResolve: resolveFromWorkspace,
    }), [{ packageName: '@happier-dev/iroh-native', command: 'bash', args: ['/workspace/packages/iroh-native/scripts/build-rust-ios.sh'] }]);
    assert.deepEqual(withIosRustFrameworks.resolveIosRustFrameworkBuilds({
        projectRoot: '/workspace/apps/ui',
        excludedModules: [],
        requireResolve: resolveFromWorkspace,
    }).map(build => build.packageName), ['@happier-dev/iroh-native', '@happier-dev/ssh-native']);
});

test('iOS prebuild fails when a framework build fails', async () => {
    const calls = [];
    await assert.rejects(withIosRustFrameworks.buildIosRustFrameworks({
        projectRoot: '/workspace/apps/ui',
        excludedModules: [],
        requireResolve: resolveFromWorkspace,
        run: async (command, args, options) => {
            calls.push([command, args, options.cwd]);
            if (args[0].includes('iroh-native')) throw new Error('cargo failed');
        },
    }), /cargo failed/);
    assert.deepEqual(calls, [['bash', ['/workspace/packages/iroh-native/scripts/build-rust-ios.sh'], '/workspace/packages/iroh-native']]);
});

test('the app prebuild is the only iOS Rust framework producer', async () => {
    const appConfig = await readFile(join(repoRoot, 'apps/ui/app.config.js'), 'utf8');
    assert.match(appConfig, /\["\.\/plugins\/withIosRustFrameworks\.js", \{ excludedModules: excludedOptionalNativeModules \}\]/);
    for (const podspec of ['packages/iroh-native/ios/HappierIrohNative.podspec', 'packages/ssh-native/ios/HappierSshNative.podspec']) {
        // CocoaPods skips prepare_command for the `:path` pods Expo autolinking installs.
        assert.doesNotMatch(await readFile(join(repoRoot, podspec), 'utf8'), /prepare_command/);
    }
});
