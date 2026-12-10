import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolve as resolveMetro, type ResolutionContext } from 'metro-resolver';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const UI_DIR = fileURLToPath(new URL('../../..', import.meta.url));
const SOURCES_DIR = join(UI_DIR, 'sources');
const requireFromUi = createRequire(join(UI_DIR, 'package.json'));

function resolveLocalModule(fromFile: string, specifier: string): string | null {
    let base: string;
    if (specifier.startsWith('@/')) {
        base = join(SOURCES_DIR, specifier.slice(2));
    } else if (specifier.startsWith('.')) {
        base = resolve(dirname(fromFile), specifier);
    } else {
        return null;
    }
    const candidates = [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        `${base}.js`,
        `${base}.jsx`,
        join(base, 'index.ts'),
        join(base, 'index.tsx'),
        join(base, 'index.js'),
    ];
    for (const candidate of candidates) {
        if (existsSync(candidate) && statSync(candidate).isFile()) {
            return candidate;
        }
    }
    return null;
}

function collectTransitiveLocalGraph(entryFile: string, options?: Readonly<{ restrictSubtree?: string; includeDynamicImports?: boolean }>): Readonly<{
    files: ReadonlySet<string>;
    externalSpecifiers: ReadonlySet<string>;
}> {
    const files = new Set<string>();
    const externalSpecifiers = new Set<string>();
    const queue = [resolve(entryFile)];
    while (queue.length > 0) {
        const current = queue.pop()!;
        if (files.has(current)) continue;
        files.add(current);
        const sourceText = readFileSync(current, 'utf8');
        const sourceFile = ts.createSourceFile(current, sourceText, ts.ScriptTarget.Latest, true);
        const visit = (node: ts.Node): void => {
            let specifier: string | null = null;
            if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly && ts.isStringLiteral(node.moduleSpecifier)) {
                specifier = node.moduleSpecifier.text;
            } else if (ts.isExportDeclaration(node) && !node.isTypeOnly && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
                specifier = node.moduleSpecifier.text;
            } else if (
                ts.isCallExpression(node)
                && ((options?.includeDynamicImports !== false && node.expression.kind === ts.SyntaxKind.ImportKeyword)
                    || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
                && node.arguments[0]
                && ts.isStringLiteral(node.arguments[0])
            ) {
                specifier = node.arguments[0].text;
            }
            if (specifier) {
                const localTarget = resolveLocalModule(current, specifier);
                if (localTarget) {
                    if (!options?.restrictSubtree || localTarget.startsWith(options.restrictSubtree)) {
                        queue.push(localTarget);
                    }
                } else {
                    externalSpecifiers.add(specifier);
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(sourceFile);
    }
    return { files, externalSpecifiers };
}

function createMetroResolutionContext(config: any, originModulePath: string, platform: string): ResolutionContext {
    return {
        ...config.resolver,
        allowHaste: false,
        assetExts: new Set(config.resolver.assetExts),
        customResolverOptions: Object.create(null),
        dev: false,
        mainFields: config.resolver.resolverMainFields,
        nodeModulesPaths: config.resolver.nodeModulesPaths ?? [],
        originModulePath,
        preferNativePlatform: platform !== 'web',
        resolveRequest: resolveMetro,
        doesFileExist: existsSync,
        fileSystemLookup(filePath: string) {
            if (!existsSync(filePath)) return { exists: false };
            return {
                exists: true,
                type: statSync(filePath).isDirectory() ? 'd' : 'f',
                realPath: realpathSync(filePath),
            };
        },
        getPackage(filePath: string) {
            return existsSync(filePath) ? JSON.parse(readFileSync(filePath, 'utf8')) : null;
        },
        getPackageForModule(filePath: string) {
            for (let dir = dirname(filePath); dirname(dir) !== dir; dir = dirname(dir)) {
                const manifest = join(dir, 'package.json');
                if (existsSync(manifest)) {
                    return {
                        rootPath: dir,
                        packageRelativePath: relative(dir, filePath),
                        packageJson: JSON.parse(readFileSync(manifest, 'utf8')),
                    };
                }
                if (dir.endsWith('node_modules')) break;
            }
            return null;
        },
        resolveAsset: () => null,
        resolveHasteModule: () => null,
        resolveHastePackage: () => null,
        redirectModulePath: (modulePath: string) => modulePath,
        unstable_logWarning: () => {},
    };
}

describe('W77 mobile Hermes bundle slash cost contracts', () => {
    it('1. keeps @/text out of the Stream WebView bundle closure (< 1 MB esbuild output)', async () => {
        const graph = collectTransitiveLocalGraph(join(SOURCES_DIR, 'components/stream/renderers/webview/entry.tsx'));
        const relativeFiles = [...graph.files].map((file) => relative(SOURCES_DIR, file).replaceAll('\\', '/'));
        expect(relativeFiles.filter((file) => file.startsWith('text/'))).toEqual([]);

        const { buildStreamWebViewBundle } = await import('../../../tools/stream/buildStreamWebViewBundle.mjs');
        const built = await buildStreamWebViewBundle({ expoAppDir: UI_DIR, check: false });
        expect(built.bytes).toBeLessThan(1_000_000);
    }, 30_000);

    it('2a. excludes browser-only RevenueCat hybrid mappings on ios/android while preserving web', () => {
        const config = requireFromUi(join(UI_DIR, 'metro.config.js'));
        const purchasesEntry = requireFromUi.resolve('react-native-purchases/dist/purchases.js');

        for (const platform of ['ios', 'android'] as const) {
            const ctx = createMetroResolutionContext(config, purchasesEntry, platform);
            expect(config.resolver.resolveRequest(ctx, './browser/nativeModule', platform)).toEqual({ type: 'empty' });
            expect(config.resolver.resolveRequest(ctx, '@revenuecat/purchases-js-hybrid-mappings', platform)).toEqual({ type: 'empty' });
        }

        const webCtx = createMetroResolutionContext(config, purchasesEntry, 'web');
        const webResolved = config.resolver.resolveRequest(webCtx, './browser/nativeModule', 'web');
        expect(webResolved.type).toBe('sourceFile');
    });

    it('2b. eliminates transitive @tiptap/* and prosemirror-* imports from TiptapWebViewSurface.native.tsx', async () => {
        const graph = collectTransitiveLocalGraph(
            join(SOURCES_DIR, 'components/ui/markdown/editor/surfaces/TiptapWebViewSurface.native.tsx'),
            { restrictSubtree: join(SOURCES_DIR, 'components/ui/markdown/editor') },
        );
        const leaked = [...graph.externalSpecifiers].filter(
            (spec) => spec.startsWith('@tiptap/') || spec.startsWith('prosemirror-'),
        );
        expect(leaked).toEqual([]);

        const { resolveNativeOpenableMarkdownHref } = await import(
            '../../components/ui/markdown/editor/core/tiptap/markdownLinkOpening'
        );
        expect(resolveNativeOpenableMarkdownHref('https://example.com/docs')).toBe('https://example.com/docs');
        expect(resolveNativeOpenableMarkdownHref('  mailto:hello@example.com  ')).toBe('mailto:hello@example.com');
        expect(resolveNativeOpenableMarkdownHref('tel:+15551234567')).toBe('tel:+15551234567');
        expect(resolveNativeOpenableMarkdownHref('javascript:alert(1)')).toBeNull();
        expect(resolveNativeOpenableMarkdownHref('java\u0000script:alert(1)')).toBeNull();
        expect(resolveNativeOpenableMarkdownHref('data:text/html,<script>alert(1)</script>')).toBeNull();
        expect(resolveNativeOpenableMarkdownHref('/relative/path')).toBeNull();
        expect(resolveNativeOpenableMarkdownHref('   ')).toBeNull();
    });

    it('2c. excludes web-only @sentry/replay packages on ios/android while preserving web', () => {
        const config = requireFromUi(join(UI_DIR, 'metro.config.js'));
        const sentryBrowserOrigin = requireFromUi.resolve('@sentry/browser');

        for (const platform of ['ios', 'android'] as const) {
            const ctx = createMetroResolutionContext(config, sentryBrowserOrigin, platform);
            expect(config.resolver.resolveRequest(ctx, '@sentry/replay', platform)).toEqual({ type: 'empty' });
            expect(config.resolver.resolveRequest(ctx, '@sentry/replay-canvas', platform)).toEqual({ type: 'empty' });
            expect(config.resolver.resolveRequest(ctx, '@sentry-internal/replay', platform)).toEqual({ type: 'empty' });
        }

        const webCtx = createMetroResolutionContext(config, sentryBrowserOrigin, 'web');
        const webResolved = config.resolver.resolveRequest(webCtx, '@sentry/replay', 'web');
        expect(webResolved.type).toBe('sourceFile');
    });

    it('2d. guards web-only boot paths in index.ts with EXPO_OS === "web", skips bootWebRuntime for presenter routes, and covers all transparent overlays in unistyles.ts', () => {
        const indexSource = readFileSync(join(UI_DIR, 'index.ts'), 'utf8');
        expect(indexSource).toMatch(/process\.env\.EXPO_OS\s*===\s*['"]web['"][^\n]*installDesktopDeepLinks|process\.env\.EXPO_OS\s*===\s*['"]web['"][\s\S]{0,200}installDesktopDeepLinks/);
        expect(indexSource).toContain('resolveDesktopWindowContext');
        expect(indexSource).toMatch(/role\s*===\s*['"]presenter['"][\s\S]{0,160}unistyles/);
        expect(indexSource).toContain('ensureGlobalBuffer');

        const unistylesSource = readFileSync(join(SOURCES_DIR, 'unistyles.ts'), 'utf8');
        for (const route of [
            '/desktop/activity-overlay',
            '/desktop/pet-overlay',
            '/desktop/opening',
            '/desktop/capture-selection',
        ]) {
            expect(unistylesSource).toContain(route);
        }
    });

    it('3. decouples themeRuntimeLocalStatePersistence.ts and themeProfileRuntime.ts from monolithic persistence.ts', () => {
        for (const entry of ['sync/domains/state/themeRuntimeLocalStatePersistence.ts', 'theme/profiles/themeProfileRuntime.ts'] as const) {
            const graph = collectTransitiveLocalGraph(join(SOURCES_DIR, entry), { includeDynamicImports: false });
            const relFiles = [...graph.files].map((file) => relative(SOURCES_DIR, file).replaceAll('\\', '/'));
            expect(relFiles).not.toContain('sync/domains/state/persistence.ts');
            expect(relFiles).not.toContain('sync/domains/state/settingsPersistence.ts');
            expect(relFiles).not.toContain('agents/registry/registryCore.ts');
            expect(relFiles).not.toContain('agents/registry/generatedBundledPluginEntries.ts');
            expect([...graph.externalSpecifiers].filter((s) => s.includes('actionSpecFamilies'))).toEqual([]);
        }
    });

    it('4a. excludes unused @livekit/components-react UI exports from @livekit/react-native on ios/android while keeping registerGlobals', () => {
        const config = requireFromUi(join(UI_DIR, 'metro.config.js'));
        const livekitRnOrigin = requireFromUi.resolve('@livekit/react-native');

        for (const platform of ['ios', 'android'] as const) {
            const ctx = createMetroResolutionContext(config, livekitRnOrigin, platform);
            expect(config.resolver.resolveRequest(ctx, './hooks', platform)).toEqual({ type: 'empty' });
            expect(config.resolver.resolveRequest(ctx, './components/BarVisualizer', platform)).toEqual({ type: 'empty' });
            expect(config.resolver.resolveRequest(ctx, './components/LiveKitRoom', platform)).toEqual({ type: 'empty' });
            expect(config.resolver.resolveRequest(ctx, '@livekit/components-react', platform)).toEqual({ type: 'empty' });
            const entryRes = config.resolver.resolveRequest(
                createMetroResolutionContext(config, join(SOURCES_DIR, 'voice/runtime/nativeWebRtcRuntime.native.ts'), platform),
                '@livekit/react-native',
                platform,
            );
            expect(entryRes.type).toBe('sourceFile');
        }
    });

    it('4b. loads HugeIcons glyphs lazily on first access instead of evaluating all 274 icons eagerly', async () => {
        const { HUGE_ICON_REGISTRY } = await import('../../components/ui/icons/iconRegistryHuge.generated');
        const descriptor = Object.getOwnPropertyDescriptor(HUGE_ICON_REGISTRY, 'file');
        expect(typeof descriptor?.get).toBe('function');

        const { resolveHugeIconGlyph } = await import('../../components/ui/icons/resolveHugeIconGlyph');
        const source = readFileSync(join(SOURCES_DIR, 'components/ui/icons/resolveHugeIconGlyph.ts'), 'utf8');
        expect(source).not.toMatch(/Object\.entries\(source\)/);
        expect(resolveHugeIconGlyph('file', 'regular', 'hugeicons')).toBeDefined();
        const db = resolveHugeIconGlyph('database', 'regular', 'hugeicons') as unknown as ReadonlyArray<readonly [string, unknown]>;
        expect(db.some(([tag]) => tag === 'ellipse')).toBe(false);
    });
});
