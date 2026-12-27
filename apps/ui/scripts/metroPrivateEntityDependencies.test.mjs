// @happier-test-preparation source
import assert from 'node:assert/strict';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire, findPackageJSON } from 'node:module';
import path from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { resolver } = require('../metro.config.js');
const { resolve } = require('metro-resolver');
const uiRoot = path.resolve(import.meta.dirname, '..');

function getPackage(filename) {
    const stat = statSync(filename, { throwIfNoEntry: false });
    return stat?.isFile() ? JSON.parse(readFileSync(filename, 'utf8')) : null;
}

// Metro looks up package scopes before the requested export path exists.
function getPackageForModule(filename) {
    let rootPath = path.dirname(filename);
    while (path.dirname(rootPath) !== rootPath && path.basename(rootPath) !== 'node_modules') {
        const packageJson = getPackage(path.join(rootPath, 'package.json'));
        if (packageJson) return { rootPath, packageJson, packageRelativePath: path.relative(rootPath, filename) };
        rootPath = path.dirname(rootPath);
    }
    return null;
}

function resolveWeb(originModulePath, request, onWarning = () => {}) {
    return resolver.resolveRequest({
        ...resolver,
        originModulePath,
        preferNativePlatform: false,
        allowHaste: false,
        isESMImport: false,
        mainFields: resolver.resolverMainFields,
        assetExts: new Set(resolver.assetExts),
        nodeModulesPaths: [path.join(uiRoot, 'node_modules'), path.resolve(uiRoot, '../../node_modules')],
        resolveRequest: resolve,
        getPackage,
        getPackageForModule,
        fileSystemLookup(filename) {
            if ([resolver.blockList].flat().some(pattern => pattern.test(filename))) return { exists: false };
            const stat = statSync(filename, { throwIfNoEntry: false });
            return stat ? { exists: true, type: stat.isDirectory() ? 'd' : 'f', realPath: realpathSync(filename) }
                : { exists: false };
        },
        unstable_logWarning: onWarning,
    }, request, 'web');
}

for (const [consumer, request] of [
    ['parse5', 'entities/decode'],
    ['htmlparser2', 'entities/decode'],
    ['dom-serializer', 'entities'],
]) {
    test(`narrow Metro resolves ${consumer}'s installed ${request}`, () => {
        const originModulePath = require.resolve(consumer);
        const packagePath = findPackageJSON(consumer, path.join(uiRoot, 'package.json'));
        const expected = createRequire(packagePath).resolve(request);
        const resolution = resolveWeb(originModulePath, request);
        assert.deepEqual(resolution, { type: 'sourceFile', filePath: expected });
    });
}

test('web Metro resolves Babel-injected Unistyles components through package exports', () => {
    const origin = path.join(uiRoot, 'index.ts');
    const packagePath = findPackageJSON('react-native-unistyles', origin);
    const warnings = [];
    for (const component of ['View', 'Pressable']) {
        const result = resolveWeb(origin, `react-native-unistyles/components/native/${component}`, warning => warnings.push(warning));
        assert.deepEqual(result, {
            type: 'sourceFile',
            filePath: realpathSync(path.join(path.dirname(packagePath), 'lib/module/components/native', `${component}.js`)),
        });
    }
    assert.deepEqual(warnings, []);
});
