import Module, { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const UI_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const REPO_ROOT = resolve(UI_DIR, '../..');

function loadMetroConfig(envOverrides: Record<string, string | null | undefined> = {}) {
    const require = createRequire(import.meta.url);
    const configPath = join(UI_DIR, 'metro.config.js');
    const resolved = require.resolve(configPath);
    const previousEnv = new Map<string, string | undefined>();
    for (const [key, value] of Object.entries(envOverrides)) {
        previousEnv.set(key, process.env[key]);
        if (value == null) delete process.env[key];
        else process.env[key] = String(value);
    }
    delete require.cache[resolved];
    try {
        return require(configPath);
    } finally {
        delete require.cache[resolved];
        for (const [key, prev] of previousEnv.entries()) {
            if (typeof prev === 'undefined') delete process.env[key];
            else process.env[key] = prev;
        }
    }
}

function normalizeCss(raw: string): string {
    return raw
        .replace(/\/\*[\s\S]*?\*\//gu, '')
        .replace(/\s+/gu, ' ')
        .replace(/\s*([{}:;,])\s*/gu, '$1')
        .replace(/;\}/gu, '}')
        .trim();
}

describe('W80 Web Cold Bundle P2 cuts (P03-1, P03-2, P03-7)', () => {
    it('P03-1: excludes /dev/* routes from production web export via expo-router/_ctx while honoring EXPO_PUBLIC_DEBUG=1 and dev builds', async () => {
        const expectedCtxPath = join(UI_DIR, 'scripts/expo-router/_ctx.web-production.js');
        expect(existsSync(expectedCtxPath)).toBe(true);
        expect(existsSync(join(UI_DIR, 'scripts/expoRouterWebProductionCtx.js'))).toBe(false);

        const prodConfig = loadMetroConfig({ NODE_ENV: 'production', EXPO_PUBLIC_DEBUG: null });
        const debugProdConfig = loadMetroConfig({ NODE_ENV: 'production', EXPO_PUBLIC_DEBUG: '1' });
        const devConfig = loadMetroConfig({ NODE_ENV: 'development', EXPO_PUBLIC_DEBUG: null });

        const sentinel = { type: 'sourceFile', filePath: '/sentinel/expo-router/_ctx' };
        const ctx = {
            originModulePath: join(UI_DIR, 'sources/app/_layout.tsx'),
            resolveRequest: () => sentinel,
        };

        // Production web excludes /dev/* via canonical ctx file; production native excludes /dev/* and /desktop/*
        expect(prodConfig.resolver.resolveRequest(ctx, 'expo-router/_ctx', 'web')).toEqual({
            type: 'sourceFile',
            filePath: expectedCtxPath,
        });
        const expectedAndroidCtxPath = join(UI_DIR, 'scripts/expo-router/_ctx.android-production.js');
        const expectedIosCtxPath = join(UI_DIR, 'scripts/expo-router/_ctx.ios-production.js');
        expect(existsSync(expectedAndroidCtxPath)).toBe(true);
        expect(existsSync(expectedIosCtxPath)).toBe(true);
        expect(prodConfig.resolver.resolveRequest(ctx, 'expo-router/_ctx', 'android')).toEqual({
            type: 'sourceFile',
            filePath: expectedAndroidCtxPath,
        });
        expect(prodConfig.resolver.resolveRequest(ctx, 'expo-router/_ctx', 'ios')).toEqual({
            type: 'sourceFile',
            filePath: expectedIosCtxPath,
        });

        // `expo export:embed --dev false` passes `context.dev === false` even when NODE_ENV is unset
        expect(devConfig.resolver.resolveRequest({ ...ctx, dev: false }, 'expo-router/_ctx', 'android')).toEqual({
            type: 'sourceFile',
            filePath: expectedAndroidCtxPath,
        });
        expect(devConfig.resolver.resolveRequest({ ...ctx, dev: false }, 'expo-router/_ctx', 'ios')).toEqual({
            type: 'sourceFile',
            filePath: expectedIosCtxPath,
        });

        // Debug production and dev mode keep default resolution on all platforms
        expect(debugProdConfig.resolver.resolveRequest(ctx, 'expo-router/_ctx', 'web')).toEqual(sentinel);
        expect(debugProdConfig.resolver.resolveRequest({ ...ctx, dev: false }, 'expo-router/_ctx', 'android')).toEqual(sentinel);
        expect(debugProdConfig.resolver.resolveRequest({ ...ctx, dev: false }, 'expo-router/_ctx', 'ios')).toEqual(sentinel);
        expect(devConfig.resolver.resolveRequest(ctx, 'expo-router/_ctx', 'web')).toEqual(sentinel);
        expect(devConfig.resolver.resolveRequest(ctx, 'expo-router/_ctx', 'android')).toEqual(sentinel);
        expect(devConfig.resolver.resolveRequest(ctx, 'expo-router/_ctx', 'ios')).toEqual(sentinel);
        expect(prodConfig.resolver.resolveRequest({ ...ctx, dev: true }, 'expo-router/_ctx', 'android')).toEqual(sentinel);
        expect(prodConfig.resolver.resolveRequest({ ...ctx, dev: true }, 'expo-router/_ctx', 'ios')).toEqual(sentinel);

        // Cache version distinguishes excluded vs included /dev/* builds
        expect(prodConfig.cacheVersion).not.toBe(debugProdConfig.cacheVersion);
        expect(prodConfig.cacheVersion).not.toBe(devConfig.cacheVersion);

        // Exercise Metro's real transform pipeline including @expo/cli's
        // pruneCustomTransformOptions (which strips asyncRoutes and resets routerRoot
        // unless the resolved ctx file path matches /\/expo-router\/_ctx/).
        // - `expo export --platform web` sets asyncRoutes="true" -> must inline "lazy"
        //   (stripping it inlines all routes synchronously into index-*.js!).
        // - `expo start --no-dev` omits asyncRoutes -> must inline "sync"
        //   (hard-coding "lazy" hands Router a Promise -> React #130 crash).
        const uiRequire = createRequire(join(UI_DIR, 'package.json'));
        const { getConfig } = uiRequire('@expo/config');
        const {
            getAsyncRoutesFromExpoConfig,
            getMetroDirectBundleOptionsForExpoConfig,
        } = uiRequire('@expo/cli/build/src/start/server/middleware/metroOptions');
        const { exp } = getConfig(UI_DIR);
        const routerPlugin = (exp.plugins ?? []).find((entry: unknown) => Array.isArray(entry) && entry[0] === 'expo-router');
        const configuredRoot = resolve(UI_DIR, String(routerPlugin?.[1]?.root ?? './app'));
        const ctxSource = readFileSync(expectedCtxPath, 'utf8');
        const ctxBuffer = Buffer.from(ctxSource, 'utf8');

        // Load real pruneCustomTransformOptions directly from @expo/cli (zero regex duplication)
        const instantiateMetroPath = uiRequire.resolve('@expo/cli/build/src/start/server/metro/instantiateMetro.js');
        const instantiateMetroMod = new Module(instantiateMetroPath);
        instantiateMetroMod.filename = instantiateMetroPath;
        instantiateMetroMod.paths = (Module as unknown as { _nodeModulePaths(dir: string): string[] })._nodeModulePaths(dirname(instantiateMetroPath));
        (instantiateMetroMod as unknown as { _compile(code: string, filename: string): void })._compile(
            readFileSync(instantiateMetroPath, 'utf8') + '\nexports.__pruneCustomTransformOptions = pruneCustomTransformOptions;\n',
            instantiateMetroPath,
        );
        const pruneCustomTransformOptions = instantiateMetroMod.exports.__pruneCustomTransformOptions as (
            projectRoot: string,
            filePath: string,
            transformOptions: Record<string, unknown>,
        ) => { customTransformOptions?: Record<string, unknown> };
        expect(typeof pruneCustomTransformOptions).toBe('function');

        const transformWorker = uiRequire(prodConfig.transformerPath);
        const directExportOptions = getMetroDirectBundleOptionsForExpoConfig(UI_DIR, exp, {
            mainModuleName: 'index',
            platform: 'web',
            mode: 'production',
            isExporting: true,
        });
        expect(getAsyncRoutesFromExpoConfig(exp, 'production', 'web')).toBe(true);
        expect(directExportOptions.customTransformOptions?.asyncRoutes).toBe('true');

        const transformViaMetro = async (asyncRoutes: boolean) => {
            const customTransformOptions: Record<string, unknown> = {
                ...directExportOptions.customTransformOptions,
            };
            if (asyncRoutes) {
                customTransformOptions.asyncRoutes = 'true';
            } else {
                delete customTransformOptions.asyncRoutes;
            }
            const pruned = pruneCustomTransformOptions(UI_DIR, expectedCtxPath, {
                dev: false,
                minify: false,
                platform: 'web',
                type: 'module',
                experimentalImportSupport: true,
                customTransformOptions: Object.assign(Object.create(null), customTransformOptions),
            });
            const transformed = await transformWorker.transform(
                prodConfig.transformer,
                UI_DIR,
                relative(UI_DIR, expectedCtxPath),
                ctxBuffer,
                pruned,
            );
            const contextDep = (transformed.dependencies ?? []).find(
                (dep: { data?: { contextParams?: unknown } }) => dep?.data?.contextParams != null,
            );
            return { pruned, contextDep };
        };

        const exportTransform = await transformViaMetro(true);
        expect(exportTransform.pruned.customTransformOptions?.asyncRoutes).toBe('true');
        expect(exportTransform.pruned.customTransformOptions?.routerRoot).toBe(
            directExportOptions.customTransformOptions?.routerRoot,
        );
        expect(exportTransform.contextDep?.data?.contextParams?.mode).toBe('lazy');
        expect(resolve(dirname(expectedCtxPath), String(exportTransform.contextDep?.name ?? ''))).toBe(configuredRoot);

        const noDevSyncTransform = await transformViaMetro(false);
        expect(noDevSyncTransform.pruned.customTransformOptions?.asyncRoutes).toBeUndefined();
        expect(noDevSyncTransform.contextDep?.data?.contextParams?.mode).toBe('sync');
        expect(resolve(dirname(expectedCtxPath), String(noDevSyncTransform.contextDep?.name ?? ''))).toBe(configuredRoot);

        // Verify exact regex contract in scripts/expo-router/_ctx.web-production.js
        const regexMatch = ctxSource.match(/(\/\^\(\?:\\\.\\\/\).+\/)/);
        expect(regexMatch).not.toBeNull();
        const pattern = new RegExp(regexMatch![1]!.slice(1, -1));

        for (const excluded of [
            './(app)/dev/index.tsx',
            './(app)/dev/_layout.tsx',
            './(app)/dev/device-info.tsx',
            './dev/always-on.tsx',
            './dev/voice-minutes.tsx',
        ]) {
            expect(pattern.test(excluded), `expected ${excluded} to be excluded`).toBe(false);
        }
        for (const retained of [
            './_layout.tsx',
            './(app)/_layout.tsx',
            './(app)/index.tsx',
            './(app)/desktop/activity-overlay.tsx',
            './embed/_layout.tsx',
            './(app)/settings/index.tsx',
            './(app)/settings/devices.tsx',
            './(app)/session/[id].tsx',
        ]) {
            expect(pattern.test(retained), `expected ${retained} to be retained`).toBe(true);
        }

        // Verify native production ctx files pass @expo/cli pruneCustomTransformOptions and exclude both /dev/* and /desktop/*
        for (const [nativePlatform, nativeCtxPath] of [
            ['android', expectedAndroidCtxPath],
            ['ios', expectedIosCtxPath],
        ] as const) {
            const nativeSource = readFileSync(nativeCtxPath, 'utf8');
            const nativeRegexMatch = nativeSource.match(/(\/\^\(\?:\\\.\\\/\).+\/)/);
            expect(nativeRegexMatch).not.toBeNull();
            const nativePattern = new RegExp(nativeRegexMatch![1]!.slice(1, -1));
            for (const excluded of [
                './(app)/dev/index.tsx',
                './(app)/dev/_layout.tsx',
                './dev/always-on.tsx',
                './(app)/desktop/capture.tsx',
                './(app)/desktop/capture-selection.tsx',
                './(app)/desktop/voice-guidance.tsx',
                './desktop/window.tsx',
                './desktop/app-window.tsx',
            ]) {
                expect(nativePattern.test(excluded), `${nativePlatform}: expected ${excluded} to be excluded`).toBe(false);
            }
            for (const retained of [
                './_layout.tsx',
                './(app)/_layout.tsx',
                './(app)/index.tsx',
                './(app)/settings/index.tsx',
                './(app)/session/[id].tsx',
                './+native-intent.tsx',
            ]) {
                expect(nativePattern.test(retained), `${nativePlatform}: expected ${retained} to be retained`).toBe(true);
            }
            const nativeDirectOptions = getMetroDirectBundleOptionsForExpoConfig(UI_DIR, exp, {
                mainModuleName: 'index',
                platform: nativePlatform,
                mode: 'production',
                isExporting: true,
            });
            const nativePruned = pruneCustomTransformOptions(UI_DIR, nativeCtxPath, {
                dev: false,
                minify: false,
                platform: nativePlatform,
                type: 'module',
                experimentalImportSupport: true,
                customTransformOptions: Object.assign(Object.create(null), nativeDirectOptions.customTransformOptions),
            });
            const nativeTransformed = await transformWorker.transform(
                prodConfig.transformer,
                UI_DIR,
                relative(UI_DIR, nativeCtxPath),
                Buffer.from(nativeSource, 'utf8'),
                nativePruned,
            );
            const nativeContextDep = (nativeTransformed.dependencies ?? []).find(
                (dep: { data?: { contextParams?: unknown } }) => dep?.data?.contextParams != null,
            );
            expect(resolve(dirname(nativeCtxPath), String(nativeContextDep?.name ?? ''))).toBe(configuredRoot);
        }
    });

    it('P03-2: resolves zod/v4 locales barrel to English-only shim on web, ios, and android while preserving zod/v4/locales/en.js', async () => {
        const expectedShimPath = join(UI_DIR, 'sources/platform/shims/zodV4LocalesWebShim.ts');
        expect(existsSync(expectedShimPath)).toBe(true);

        const config = loadMetroConfig({ NODE_ENV: 'production' });
        const sentinel = { type: 'sourceFile', filePath: '/sentinel/zod-locales' };

        const zodRoot = dirname(createRequire(join(UI_DIR, 'package.json')).resolve('zod/package.json'));
        const zodCoreOrigin = join(zodRoot, 'v4/core/index.js');
        const zodMiniOrigin = join(zodRoot, 'v4/mini/external.js');
        const zodClassicOrigin = join(zodRoot, 'v4/classic/external.js');

        for (const originModulePath of [zodCoreOrigin, zodMiniOrigin, zodClassicOrigin]) {
            for (const specifier of ['../locales/index.js', '../locales/index.cjs']) {
                expect(
                    config.resolver.resolveRequest({ originModulePath, resolveRequest: () => sentinel }, specifier, 'web'),
                    `${originModulePath} -> ${specifier} on web`,
                ).toEqual({ type: 'sourceFile', filePath: expectedShimPath });
            }
        }

        for (const specifier of ['zod/v4/locales', 'zod/v4/locales/index.js', 'zod/locales']) {
            expect(
                config.resolver.resolveRequest({ originModulePath: join(UI_DIR, 'index.ts'), resolveRequest: () => sentinel }, specifier, 'web'),
                `${specifier} on web`,
            ).toEqual({ type: 'sourceFile', filePath: expectedShimPath });
        }

        // Direct English locale import stays untouched on web
        expect(
            config.resolver.resolveRequest(
                { originModulePath: join(UI_DIR, 'sources/boot/configureZodLocale.ts'), resolveRequest: () => sentinel },
                'zod/v4/locales/en.js',
                'web',
            ),
        ).toEqual(sentinel);

        // Native platforms (ios/android) also resolve the locales barrel to the English-only shim while preserving direct en.js
        for (const nativePlatform of ['ios', 'android'] as const) {
            expect(
                config.resolver.resolveRequest({ originModulePath: zodCoreOrigin, resolveRequest: () => sentinel }, '../locales/index.js', nativePlatform),
                `../locales/index.js on ${nativePlatform}`,
            ).toEqual({ type: 'sourceFile', filePath: expectedShimPath });
            expect(
                config.resolver.resolveRequest(
                    { originModulePath: join(UI_DIR, 'sources/boot/configureZodLocale.ts'), resolveRequest: () => sentinel },
                    'zod/v4/locales/en.js',
                    nativePlatform,
                ),
                `direct en.js on ${nativePlatform}`,
            ).toEqual(sentinel);
        }

        // Shim exports only `en` and returns a valid Zod locale config
        const shim = await import(expectedShimPath);
        expect(Object.keys(shim)).toEqual(['en']);
        expect(typeof shim.en).toBe('function');
        expect(typeof shim.en().localeError).toBe('function');
    });

    it('P03-7: decouples xterm.css from static CSS import hoisting and injects idempotently on terminal mount without drift', async () => {
        const viewSource = readFileSync(join(UI_DIR, 'sources/components/terminal/xterm/XtermTerminalView.web.tsx'), 'utf8');
        expect(viewSource).not.toMatch(/import\s+['"]@xterm\/xterm\/css\/xterm\.css['"]/);

        const helperPath = join(UI_DIR, 'sources/components/terminal/xterm/ensureXtermStylesheet.web.ts');
        expect(existsSync(helperPath)).toBe(true);

        const { XTERM_CSS_TEXT, XTERM_STYLESHEET_ELEMENT_ID, ensureXtermStylesheet } = await import(helperPath);
        const installedCssPath = join(REPO_ROOT, 'node_modules/@xterm/xterm/css/xterm.css');
        const installedCss = readFileSync(installedCssPath, 'utf8');
        expect(normalizeCss(XTERM_CSS_TEXT)).toBe(normalizeCss(installedCss));

        // Verify idempotent injection when document.head is present
        const appended: Array<{ id: string; textContent: string }> = [];
        const fakeHead = {
            appendChild(el: { id: string; textContent: string }) {
                appended.push(el);
            },
        };
        const fakeDocument = {
            head: fakeHead,
            getElementById(id: string) {
                return appended.find(el => el.id === id) ?? null;
            },
            createElement() {
                return { id: '', textContent: '' };
            },
        };
        ensureXtermStylesheet(fakeDocument as unknown as Document);
        ensureXtermStylesheet(fakeDocument as unknown as Document);
        expect(appended).toHaveLength(1);
        expect(appended[0]!.id).toBe(XTERM_STYLESHEET_ELEMENT_ID);
        expect(appended[0]!.textContent.startsWith(XTERM_CSS_TEXT)).toBe(true);
    });
});
