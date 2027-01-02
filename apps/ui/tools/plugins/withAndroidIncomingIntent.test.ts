import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { getConfig } from '@expo/config';
import { type ConfigPlugin, type ExportedConfig, withPlugins } from '@expo/config-plugins';
import { describe, expect, it } from 'vitest';

const uiRoot = join(__dirname, '../..');
const template = readFileSync(join(__dirname, 'fixtures/expo55/MainActivity.kt'), 'utf8');
const load = createRequire(import.meta.url);
const pluginPaths = [
    'plugins/withAndroidRootBackToBackground.js',
    'plugins/withAndroidIncomingIntent.js',
    'modules/happier-hardware-keyboard-shortcuts/app.plugin.js',
].map((path) => join(uiRoot, path));

const plugins: ConfigPlugin[] = pluginPaths.filter(existsSync).map((path) => load(path));

async function generate(order: ConfigPlugin[], contents = template): Promise<string> {
    const config: ExportedConfig = withPlugins({ name: 'Test App', slug: 'test-app', _internal: { projectRoot: uiRoot } }, order);
    const mod = config.mods?.android?.mainActivity;
    if (!mod) throw new Error('No MainActivity mods registered');

    const result = await mod({
        ...config,
        modRawConfig: config,
        modRequest: {
            projectRoot: uiRoot,
            platformProjectRoot: join(uiRoot, 'android'),
            platform: 'android',
            modName: 'mainActivity',
            introspect: false,
        },
        modResults: { contents, language: 'kt', path: 'MainActivity.kt' },
    });
    return result.modResults.contents;
}

describe('Android incoming links in the generated MainActivity', () => {
    it('registers the intent mod with the other MainActivity mods', () => {
        const { plugins: configured } = getConfig(uiRoot, { skipSDKVersionRequirement: true }).exp;
        expect(configured?.filter((plugin) => [
            'withAndroidRootBackToBackground',
            'withAndroidIncomingIntent',
            'withHappierHardwareKeyboardShortcuts',
        ].some((name) => plugin === name))).toEqual([
            'withAndroidRootBackToBackground',
            'withAndroidIncomingIntent',
            'withHappierHardwareKeyboardShortcuts',
        ]);
    });

    it('installs one intent override with both neighbouring mods, in either order', async () => {
        for (const order of [plugins, [...plugins].reverse()]) {
            const once = await generate(order);
            expect(once.match(/override fun onNewIntent\(/g)).toHaveLength(1);
            expect(once.match(/override fun invokeDefaultOnBackPressed\(/g)).toHaveLength(1);
            expect(once.match(/override fun dispatchKeyEvent\(/g)).toHaveLength(1);
            expect(await generate(order, once)).toBe(once);
        }
    });

    it('throws when the template does not have the expected startup hook', async () => {
        const renamed = template.replace('override fun onCreate(', 'fun changedStartup(');
        await expect(generate(plugins, renamed)).rejects.toThrow(/Unrecognized Expo MainActivity template/);
    });
});
