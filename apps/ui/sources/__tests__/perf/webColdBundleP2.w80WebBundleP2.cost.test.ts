import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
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
    it('P03-1: excludes /dev/* routes from production web export via expo-router/_ctx while honoring EXPO_PUBLIC_DEBUG=1 and dev builds', () => {
        const expectedCtxPath = join(UI_DIR, 'scripts/expoRouterWebProductionCtx.js');
        expect(existsSync(expectedCtxPath)).toBe(true);

        const prodConfig = loadMetroConfig({ NODE_ENV: 'production', EXPO_PUBLIC_DEBUG: null });
        const debugProdConfig = loadMetroConfig({ NODE_ENV: 'production', EXPO_PUBLIC_DEBUG: '1' });
        const devConfig = loadMetroConfig({ NODE_ENV: 'development', EXPO_PUBLIC_DEBUG: null });

        const sentinel = { type: 'sourceFile', filePath: '/sentinel/expo-router/_ctx' };
        const ctx = {
            originModulePath: join(UI_DIR, 'sources/app/_layout.tsx'),
            resolveRequest: () => sentinel,
        };

        // Production web excludes /dev/* via canonical ctx file
        expect(prodConfig.resolver.resolveRequest(ctx, 'expo-router/_ctx', 'web')).toEqual({
            type: 'sourceFile',
            filePath: expectedCtxPath,
        });

        // Debug production, dev mode, and native platforms keep default resolution
        expect(debugProdConfig.resolver.resolveRequest(ctx, 'expo-router/_ctx', 'web')).toEqual(sentinel);
        expect(devConfig.resolver.resolveRequest(ctx, 'expo-router/_ctx', 'web')).toEqual(sentinel);
        expect(prodConfig.resolver.resolveRequest(ctx, 'expo-router/_ctx', 'ios')).toEqual(sentinel);
        expect(prodConfig.resolver.resolveRequest(ctx, 'expo-router/_ctx', 'android')).toEqual(sentinel);

        // Cache version distinguishes excluded vs included /dev/* builds
        expect(prodConfig.cacheVersion).not.toBe(debugProdConfig.cacheVersion);
        expect(prodConfig.cacheVersion).not.toBe(devConfig.cacheVersion);

        // Verify root path and import mode stay locked to app.config.js (zero drift)
        const uiRequire = createRequire(join(UI_DIR, 'package.json'));
        const { getConfig } = uiRequire('@expo/config');
        const { getAsyncRoutesFromExpoConfig } = uiRequire('@expo/cli/build/src/start/server/middleware/metroOptions');
        const { exp } = getConfig(UI_DIR);
        const routerPlugin = (exp.plugins ?? []).find((entry: unknown) => Array.isArray(entry) && entry[0] === 'expo-router');
        const configuredRoot = resolve(UI_DIR, String(routerPlugin?.[1]?.root ?? './app'));
        const ctxSource = readFileSync(expectedCtxPath, 'utf8');
        const rootLiteral = ctxSource.match(/require\.context\(\s*"([^"]+)"/u)?.[1];
        expect(rootLiteral).toBeDefined();
        expect(resolve(dirname(expectedCtxPath), rootLiteral!)).toBe(configuredRoot);

        // The replaced ctx must load routes the way the bundle's expo-router runtime renders them.
        // `expo export` bundles with async routes (lazy); `expo start --no-dev` bundles without (sync).
        // A fixed "lazy" ctx in a sync bundle hands Router a Promise, so every route renders an
        // undefined component (React #130) — the 2026-12-10 cold-boot crash.
        const babel = uiRequire('@babel/core');
        const transformedImportMode = (asyncRoutes: boolean) => {
            const result = babel.transformFileSync(expectedCtxPath, {
                cwd: UI_DIR,
                root: UI_DIR,
                babelrc: false,
                configFile: join(UI_DIR, 'babel.config.js'),
                caller: {
                    name: 'metro',
                    bundler: 'metro',
                    platform: 'web',
                    isDev: false,
                    isServer: false,
                    asyncRoutes,
                    routerRoot: './sources/app',
                    projectRoot: UI_DIR,
                },
            });
            return String(result?.code ?? '').match(/["'](lazy|sync)["']\s*\)/u)?.[1];
        };
        expect(transformedImportMode(getAsyncRoutesFromExpoConfig(exp, 'production', 'web'))).toBe('lazy');
        expect(transformedImportMode(false)).toBe('sync');

        // Verify exact regex contract in expoRouterWebProductionCtx.js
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
    });

    it('P03-2: resolves zod/v4 locales barrel to English-only shim on web while preserving zod/v4/locales/en.js', async () => {
        const expectedShimPath = join(UI_DIR, 'sources/platform/shims/zodV4LocalesWebShim.ts');
        expect(existsSync(expectedShimPath)).toBe(true);

        const config = loadMetroConfig({ NODE_ENV: 'production' });
        const sentinel = { type: 'sourceFile', filePath: '/sentinel/zod-locales' };

        const zodCoreOrigin = join(REPO_ROOT, 'node_modules/zod/v4/core/index.js');
        const zodMiniOrigin = join(REPO_ROOT, 'node_modules/zod/v4/mini/external.js');
        const zodClassicOrigin = join(REPO_ROOT, 'node_modules/zod/v4/classic/external.js');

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

        // Native platforms are untouched by the web-only shim
        expect(
            config.resolver.resolveRequest({ originModulePath: zodCoreOrigin, resolveRequest: () => sentinel }, '../locales/index.js', 'ios'),
        ).toEqual(sentinel);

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
        expect(appended[0]!.textContent).toBe(XTERM_CSS_TEXT);
    });
});
