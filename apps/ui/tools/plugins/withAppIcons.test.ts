import { getConfig } from '@expo/config';
import { AndroidConfig, compileModsAsync, withPlugins } from '@expo/config-plugins';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const uiRoot = fileURLToPath(new URL('../..', import.meta.url));
const pluginPath = './plugins/withAppIcons.js';

it('registers the Expo SDK 55 app icons without making the launcher a second App Link handler', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-app-icons-'));
    try {
        const androidMain = join(root, 'android/app/src/main');
        await mkdir(androidMain, { recursive: true });
        const manifestPath = join(androidMain, 'AndroidManifest.xml');
        await writeFile(manifestPath, `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
            <application android:name=".MainApplication"><activity android:name=".MainActivity" android:exported="true">
                <intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter>
                <intent-filter android:autoVerify="true"><action android:name="android.intent.action.VIEW"/>
                    <category android:name="android.intent.category.BROWSABLE"/><data android:scheme="https" android:host="app.happier.dev"/>
                </intent-filter>
            </activity></application>
        </manifest>`);

        const iosSource = join(root, 'ios/HelloWorld');
        await mkdir(iosSource, { recursive: true });
        await cp(new URL('./fixtures/expo55/AppDelegate.swift', import.meta.url), join(iosSource, 'AppDelegate.swift'));
        const xcode = join(root, 'ios/HelloWorld.xcodeproj');
        await mkdir(xcode, { recursive: true });
        const pbxproj = join(xcode, 'project.pbxproj');
        await cp(new URL('./fixtures/expo55/project.pbxproj', import.meta.url), pbxproj);
        const assets = join(root, 'sources/assets/images');
        await mkdir(assets, { recursive: true });
        await cp(join(uiRoot, 'sources/assets/images/app-icons'), join(assets, 'app-icons'), { recursive: true });
        await cp(join(uiRoot, 'sources/assets/images/icon-adaptive.png'), join(assets, 'icon-adaptive.png'));

        const { exp } = getConfig(uiRoot, { skipSDKVersionRequirement: true });
        const plugins = (exp.plugins ?? []).filter(entry => entry === pluginPath);
        expect(plugins).toEqual([pluginPath]);
        await compileModsAsync(withPlugins(exp, [join(uiRoot, pluginPath)]), {
            projectRoot: root,
            platforms: ['android', 'ios'],
        });

        const manifest = await AndroidConfig.Manifest.readAndroidManifestAsync(manifestPath);
        const application = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
        const aliases = application['activity-alias'];
        if (!aliases) throw new Error('Expected the generated launcher aliases');
        expect(aliases.map(entry => entry.$?.['android:name'])).toEqual([
            '.MainActivityDefault', '.MainActivityNight', '.MainActivityPaper', '.MainActivityGold',
            '.MainActivityAurora', '.MainActivitySunrise', '.MainActivityBlueprint', '.MainActivityPixel',
        ]);
        for (const alias of aliases) {
            expect(alias['intent-filter']).toEqual([{
                action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }],
                category: [{ $: { 'android:name': 'android.intent.category.LAUNCHER' } }],
            }]);
        }
        const activity = AndroidConfig.Manifest.getMainActivityOrThrow(manifest);
        expect(activity['intent-filter']?.[0]?.data?.[0]?.$['android:scheme']).toBe('https');

        const buildSettings = await readFile(pbxproj, 'utf8');
        const alternates = [...buildSettings.matchAll(/ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES = \(([^)]+)\);/g)];
        expect(alternates.length).toBeGreaterThan(0);
        for (const [, names] of alternates) {
            expect(names.match(/[A-Za-z]+/g)).toEqual([
                'Night', 'Paper', 'Gold', 'Aurora', 'Sunrise', 'Blueprint', 'Pixel',
            ]);
        }
    } finally {
        await rm(root, { force: true, recursive: true });
    }
});
