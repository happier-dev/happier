import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const uiRoot = join(import.meta.dirname, '..');

test('Metro bundles the optional Voice entry with its source package absent', async () => {
    process.env.CI = '1';
    process.env.HAPPIER_UI_METRO_NARROW_WATCH_FOLDERS = '1';
    process.env.EXPO_NO_METRO_WORKSPACE_ROOT = '1';
    const Metro = require('metro/private/Server').default;
    const config = await require('metro').loadConfig({ cwd: uiRoot, config: join(uiRoot, 'metro.config.js') });
    config.serializer.customSerializer = null;
    const metro = new Metro(config, { watch: false });
    try {
        const { code } = await metro.build({
            ...Metro.DEFAULT_BUNDLE_OPTIONS,
            entryFile: join(uiRoot, 'sources/voice/visual/registerVoiceVisualFeature.ts'),
            platform: 'web',
            dev: true,
        });
        assert.ok(code.length > 0);
    } finally {
        await metro.end();
    }
});
