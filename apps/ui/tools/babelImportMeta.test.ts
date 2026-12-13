import { transformFileSync } from '@babel/core';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { expect, it } from 'vitest';

const uiRoot = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(new URL('../package.json', import.meta.url));
const zipModule = join(dirname(require.resolve('@zip.js/zip.js/package.json')), 'lib/core/external-assets.js');

it.each(['ios', 'android', 'web'])('compiles the actual ZIP dependency into a production %s script', platform => {
    // This is the same dependency source and app Babel configuration Metro uses.
    // Node/Vitest's own ESM loader accepts import.meta and cannot catch this bug.
    // Expo's Metro caller adds fields beyond Babel's standard caller type.
    const caller = { name: 'metro', bundler: 'metro', platform, engine: 'hermes', isDev: false, isServer: false, supportsStaticESM: false };
    const result = transformFileSync(zipModule, {
        cwd: uiRoot,
        configFile: join(uiRoot, 'babel.config.js'),
        babelrc: false,
        envName: 'production',
        caller,
    });
    expect(result?.code).toBeTruthy();
    // Metro emits a script on every platform, not a browser/native ES module.
    expect(() => new Script(result!.code!)).not.toThrow();
});

const hermescByPlatform = { darwin: 'osx-bin/hermesc', linux: 'linux64-bin/hermesc', win32: 'win64-bin/hermesc.exe' } as const;

// Metro resolves the package's `react-native` export condition for native bundles, which is not
// the `lib/zip-fs.js` file above. This file carries a `webpackIgnore` dynamic import that Expo's
// Metro leaves in place and Hermes cannot parse, so the app's native Babel config has to remove it.
it.each(['ios', 'android'])('compiles the native ZIP entry to Hermes bytecode for %s', platform => {
    const zipPackage = dirname(require.resolve('@zip.js/zip.js/package.json'));
    const manifest = JSON.parse(readFileSync(join(zipPackage, 'package.json'), 'utf8'));
    const nativeEntry = join(zipPackage, manifest.exports['.']['react-native'].default);
    const caller = { name: 'metro', bundler: 'metro', platform, engine: 'hermes', isDev: false, isServer: false, supportsStaticESM: false };
    const result = transformFileSync(nativeEntry, {
        cwd: uiRoot,
        configFile: join(uiRoot, 'babel.config.js'),
        babelrc: false,
        envName: 'production',
        caller,
    });
    expect(result?.code).toBeTruthy();

    const reactNativeRequire = createRequire(require.resolve('react-native/package.json'));
    const hermesc = join(dirname(reactNativeRequire.resolve('hermes-compiler/package.json')), 'hermesc', hermescByPlatform[process.platform as keyof typeof hermescByPlatform]);
    const dir = mkdtempSync(join(tmpdir(), 'happier-hermesc-'));
    try {
        const input = join(dir, 'zip-native.js');
        writeFileSync(input, result!.code!);
        // hermesc exits non-zero on a syntax error, which execFileSync raises with its diagnostics.
        execFileSync(hermesc, ['-w', '-emit-binary', '-out', join(dir, 'zip-native.hbc'), input], { stdio: 'pipe' });
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
