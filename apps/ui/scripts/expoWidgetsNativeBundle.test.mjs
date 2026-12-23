// @happier-test-preparation source
// Run against the linked development dependency generation.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

test('the iOS ExpoWidgets bundle resolves the installed SwiftUI exports', async () => {
    const uiRoot = resolve(process.env.HAPPIER_EXPO_WIDGETS_TEST_UI_DIR ?? fileURLToPath(new URL('../', import.meta.url)));
    const require = createRequire(join(uiRoot, 'package.json'));
    const config = process.env.EXPO_OVERRIDE_METRO_CONFIG ?? require.resolve('expo-widgets/metro.config.js');
    const scratch = await mkdtemp(join(tmpdir(), 'happier-expo-widgets-bundle-'));
    const bundle = join(scratch, 'ExpoWidgets.bundle');
    try {
        await execFileAsync(process.execPath, [
            require.resolve('expo/bin/cli'),
            'export:embed',
            '--platform', 'ios',
            '--bundle-output', bundle,
            '--entry-file', require.resolve('expo-widgets/bundle/index.ts'),
            '--dev', 'false',
            '--skip-server',
            '--max-workers', '2',
        ], {
            cwd: uiRoot,
            env: {
                ...process.env,
                EXPO_OVERRIDE_METRO_CONFIG: config,
                EXPO_METRO_CACHE_OUTPUT_DIR: join(scratch, 'metro-cache'),
                TMPDIR: scratch,
            },
        });
        assert.ok((await stat(bundle)).size > 0);
    } finally {
        await rm(scratch, { recursive: true, force: true });
    }
});
