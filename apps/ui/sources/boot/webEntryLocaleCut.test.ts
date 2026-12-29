import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { OPAQUE_MODULE, UI_PACKAGE_ROOT, evaluateMetroModule, transformLikeMetro } from '@/dev/testkit/performance/metroModuleEvaluation';

const uiRequire = createRequire(join(UI_PACKAGE_ROOT, 'package.json'));
const babel = uiRequire('@babel/core') as typeof import('@babel/core');
const metroPlugins = uiRequire('metro-transform-plugins') as {
    inlinePlugin: unknown;
    constantFoldingPlugin: unknown;
};
const loadBabelConfig = uiRequire('./babel.config.js') as (api: unknown) => Record<string, unknown>;

function transformIndexForPlatform(platform: 'web' | 'ios' | 'android', envOverrides: Record<string, string> = {}): string {
    const indexPath = resolve(UI_PACKAGE_ROOT, 'index.ts');
    const source = readFileSync(indexPath, 'utf8');
    const previousEnv: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(envOverrides)) {
        previousEnv[k] = process.env[k];
        process.env[k] = v;
    }
    try {
        const cfg = loadBabelConfig({
            cache: { using: () => undefined },
            caller: (cb?: (caller: { platform: string }) => unknown) => cb?.({ platform }),
        });
        const caller = { name: 'metro', platform, isDev: false };
        const step1 = babel.transformSync(source, {
            filename: indexPath,
            babelrc: false,
            configFile: false,
            ...cfg,
            caller,
        });
        expect(step1?.code).toBeTruthy();
        const step2 = babel.transformSync(step1!.code!, {
            filename: 'index.js',
            babelrc: false,
            configFile: false,
            plugins: [
                [metroPlugins.inlinePlugin as never, { dev: false, platform }],
                metroPlugins.constantFoldingPlugin as never,
            ],
        });
        expect(step2?.code).toBeTruthy();
        return step2!.code!;
    } finally {
        for (const [k, prev] of Object.entries(previousEnv)) {
            if (prev === undefined) delete process.env[k];
            else process.env[k] = prev;
        }
    }
}

describe('Web entry bundle & locale boot cuts (W22-A)', () => {
    it('eliminates native-only background wake tasks and splits syncEngine/unistyles/desktopDeepLinks off Web index.ts while preserving native sync boot', () => {
        const webCode = transformIndexForPlatform('web');
        expect(webCode).not.toContain('defineLiveActivityBackgroundWakeTask');
        expect(webCode).not.toContain('defineSessionChangedBackgroundWakeTask');
        expect(webCode).not.toContain('iosNotificationBackgroundResponses');
        expect(webCode).not.toContain('workspaceBrowserTransport');
        expect(webCode).toContain('workspaceBrowserHistory');
        // Web loads sync+unistyles and Tauri deep links dynamically instead of statically requiring syncEngine in index-*.js.
        expect(webCode).not.toMatch(/require\(["']\.\/sources\/sync\/syncEngine["']\)/);
        expect(webCode).not.toMatch(/require\(["']\.\/sources\/unistyles["']\)/);
        expect(webCode).toContain('bootWebRuntime');
        expect(webCode).not.toMatch(/require\(["']\.\/sources\/desktop\/deepLinks\/installDesktopDeepLinks["']\)/);

        // Production web exports must install Metro's async chunk loader (`globalThis.__loadBundleAsync`)
        // before any entry-level dynamic `import(...)` executes ahead of `expo-router/entry`.
        const asyncRequireIdx = webCode.indexOf('expo/src/async-require');
        const desktopDeepLinksIdx = webCode.indexOf('installDesktopDeepLinks');
        const bootWebRuntimeIdx = webCode.indexOf('bootWebRuntime');
        expect(asyncRequireIdx).toBeGreaterThan(-1);
        expect(desktopDeepLinksIdx).toBeGreaterThan(asyncRequireIdx);
        expect(bootWebRuntimeIdx).toBeGreaterThan(asyncRequireIdx);

        const iosCode = transformIndexForPlatform('ios');
        expect(iosCode).toContain('defineLiveActivityBackgroundWakeTask');
        expect(iosCode).toContain('defineSessionChangedBackgroundWakeTask');
        expect(iosCode).toContain('iosNotificationBackgroundResponses');
        expect(iosCode).toContain('sources/sync/syncEngine');
        expect(iosCode).toContain('sources/unistyles');

        const demoWebCode = transformIndexForPlatform('web', { EXPO_PUBLIC_HAPPIER_DEMO_BUILD: '1' });
        expect(demoWebCode).toContain('demoBoot');
        expect(demoWebCode).not.toContain('bootWebRuntime');
        expect(demoWebCode).not.toContain('syncEngine');
    });

    it('englishBootCopy strips non-English locale payloads and prunes dead top-level locale declarations while preserving plain-text maps', () => {
        const englishBootCopy = uiRequire('./scripts/englishBootCopy.cjs');
        const filename = resolve(UI_PACKAGE_ROOT, 'sources/text/translations/sampleFeatureTranslations.ts');
        const source = [
            "const helper = (s: string) => s;",
            "const en = { title: helper('English Title') };",
            "const ca = { title: 'Títol Català', nested: { msg: 'Hola món' } };",
            "const fr = { title: 'Titre Français', nested: { msg: 'Bonjour monde' } };",
            "const zhHans = { title: '简体中文标题' };",
            "export const sampleTranslations = { en, ca, fr, 'zh-Hans': zhHans, de: { title: 'Deutscher Titel' } };",
            "export const languageNames = { en: 'English', fr: 'Français' };",
        ].join('\n');

        const result = babel.transformSync(source, {
            filename,
            babelrc: false,
            configFile: false,
            plugins: [englishBootCopy],
            parserOpts: { plugins: ['typescript'] },
        });
        expect(result?.code).toBeTruthy();
        const out = result!.code!;
        expect(out).toContain('English Title');
        expect(out).toContain("fr: 'Français'");
        expect(out).not.toContain('Títol Català');
        expect(out).not.toContain('Titre Français');
        expect(out).not.toContain('简体中文标题');
        expect(out).not.toContain('Deutscher Titel');
    });

    it('leaves Metro’s cache key request, which names no file, outside the English boot copy', () => {
        expect(uiRequire('./scripts/englishBootCopy.cjs').appliesTo(undefined)).toBe(false);
    });

    it('retains the device-language failure panel copy in Metro before locale assets load', () => {
        const failureCopy = resolve(UI_PACKAGE_ROOT, 'sources/text/translations/launchShellLoadFailureTranslations.ts');
        const exports = evaluateMetroModule(transformLikeMetro(failureCopy, 'web'), () => OPAQUE_MODULE);
        expect(exports.launchShellLoadFailureTranslations).toMatchObject({
            de: { title: 'Happier konnte nicht starten', retry: 'Erneut versuchen' },
        });
    });

    it('localeBundlesSync does not eagerly require English translations at module load and resolves English synchronously on first read', async () => {
        const localeBundlesSyncPath = resolve(UI_PACKAGE_ROOT, 'sources/text/localeBundlesSync.ts');
        const requiredAtLoad: string[] = [];
        const exportsObj = evaluateMetroModule(transformLikeMetro(localeBundlesSyncPath), (specifier) => {
            requiredAtLoad.push(specifier);
            if (specifier === './translations/en') return { en: { tabs: { inbox: 'Inbox' } } };
            if (specifier === './bundledPluginTranslations/en.generated') return { BUNDLED_PLUGIN_TRANSLATIONS: { 'plugin.ok': 'OK' } };
            return OPAQUE_MODULE;
        }) as {
            hasLocaleBundle?: (lang: string) => boolean;
            readLocaleBundle: (lang: string) => { host: Record<string, unknown>; plugins: Record<string, string | undefined> } | undefined;
        };

        // Module evaluation and readiness checks must not pull translations/en or en.generated eagerly.
        expect(requiredAtLoad).not.toContain('./translations/en');
        expect(requiredAtLoad).not.toContain('./bundledPluginTranslations/en.generated');
        expect(typeof exportsObj.hasLocaleBundle).toBe('function');
        expect(exportsObj.hasLocaleBundle!('en')).toBe(true);
        expect(exportsObj.hasLocaleBundle!('fr')).toBe(false);
        expect(requiredAtLoad).not.toContain('./translations/en');
        expect(requiredAtLoad).not.toContain('./bundledPluginTranslations/en.generated');

        // First read of English initializes synchronously with zero flash.
        const enBundle = exportsObj.readLocaleBundle('en');
        expect(enBundle?.host).toEqual({ tabs: { inbox: 'Inbox' } });
        expect(enBundle?.plugins).toEqual({ 'plugin.ok': 'OK' });
    });

    it('workspaceBrowserHistory keeps plugin-ui/presentation and keyboard focus modules off its static imports', () => {
        const historyPath = resolve(UI_PACKAGE_ROOT, 'sources/components/appShell/workspace/workspaceBrowserHistory.ts');
        const source = readFileSync(historyPath, 'utf8');
        expect(source).not.toContain('@/keyboard/escape');
        expect(source).not.toContain('webFocusableElements');
        expect(source).not.toContain('@happier-dev/plugin-ui');
    });
});
