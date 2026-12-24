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
    // The Expo CLI resolves these two when it serves or exports the App for the web; here Metro runs without it.
    const { resolveRequest } = config.resolver;
    config.resolver.resolveRequest = (context, moduleName, platform) => moduleName.startsWith('node:') ? { type: 'empty' }
        : resolveRequest(context, moduleName === '@react-native/assets-registry/registry' ? 'react-native-web/asset-registry' : moduleName, platform);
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
