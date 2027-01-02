import expoConstantsStub from './expoConstantsStub';
import expoModulesCoreStub from './expoModulesCoreStub';
import * as expoStub from './expoStub';
import { createNativeScreensMock } from './testkit/mocks/nativeScreens';
import * as expoNotificationsStub from './expoNotificationsStub';
import * as expoTaskManagerStub from './expoTaskManagerStub';
import * as posthogReactNativeStub from './posthogReactNativeStub';
import * as reactNativeGestureHandlerStub from './reactNativeGestureHandlerStub';
import * as reactNativeRootStub from './reactNativeStub';
import * as safeAreaContextStub from './reactNativeSafeAreaContextStub';
import reactNativeInternalProxy from './reactNativeInternalStub';
import reactNativeVirtualizedListsStub from './reactNativeVirtualizedListsStub';
import { getVitestNodeBuiltin } from './vitestNodeBuiltins';

type NodeModuleWithLoader = {
    _load?: (...args: unknown[]) => unknown;
    _extensions?: Record<string, (mod: { exports: unknown }, filename: string) => void>;
};

type NodeBuiltinModule = Readonly<{
    createRequire: (filename: string | URL) => NodeRequireWithCache;
}>;

type NodeCachedModule = { exports: unknown; loaded: boolean };
type NodeRequireWithCache = {
    (id: string): unknown;
    resolve: (id: string) => string;
    cache: Record<string, NodeCachedModule | undefined>;
};

function createNodeCacheRestorer(
    nodeRequire: NodeRequireWithCache,
    filename: string,
    cached: NodeCachedModule,
    previous: NodeCachedModule | undefined,
): () => void {
    // A suite hook may retain this handle after retirement. Keep the module
    // namespace only in releasable state, not in the handle's lexical closure.
    let state: Readonly<{ cached: NodeCachedModule; previous: NodeCachedModule | undefined }> | null = { cached, previous };
    return () => {
        const current = state;
        if (!current || nodeRequire.cache[filename] !== current.cached) return;
        state = null;
        if (current.previous) nodeRequire.cache[filename] = current.previous;
        else delete nodeRequire.cache[filename];
    };
}

type NodeBuiltinPath = Readonly<{
    dirname: (path: string) => string;
    isAbsolute: (path: string) => boolean;
    relative: (from: string, to: string) => string;
    resolve: (...paths: string[]) => string;
}>;

type NodeBuiltinUrl = Readonly<{
    fileURLToPath: (url: string | URL) => string;
}>;

type NodeBuiltinFs = Readonly<{
    existsSync: (path: string) => boolean;
    writeFileSync: (path: string, data: string) => void;
}>;

const { dirname, isAbsolute, relative, resolve } = getVitestNodeBuiltin<NodeBuiltinPath>('node:path');

export type VitestRnShimOptions = Readonly<{
    traceFile?: string | null;
}>;

const SHIM_INSTALLED_KEY = '__HAPPIER_VITEST_RN_SHIM_INSTALLED__';
const ASSET_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ttf', '.otf']);
const BUNDLED_PLUGIN_UI_CJS_ASSET = /^@happier-dev\/plugins-[^/]+\/happier-plugin-ui\/react-native\/[^/]+\/entry\.cjs\.bundle$/;
const DESIGN_ILLUSTRATIONS_ASSET = /^\.\.\/\.\.\/\.expo\/hstack\/illustrations\/[0-9a-f]{64}\.json\.bundle$/;
const ALIAS_REQUIRE_ALLOWLIST: readonly string[] = [];

function hasAssetExtension(path: string): boolean {
    for (const ext of ASSET_EXTENSIONS) {
        if (path.toLowerCase().endsWith(ext)) return true;
    }
    return false;
}

function isAllowedAliasRequire(aliasPath: string): boolean {
    if (hasAssetExtension(aliasPath)) return true;
    return ALIAS_REQUIRE_ALLOWLIST.some((prefix) => aliasPath.startsWith(prefix));
}

function isPathInsideDirectory(filePath: string, directoryPath: string): boolean {
    const relativePath = relative(directoryPath, filePath);
    return relativePath !== '' && !relativePath.startsWith('..') && !isAbsolute(relativePath);
}

function readParentModuleFilename(parent: unknown): string | null {
    const filename = (parent as { filename?: unknown } | null | undefined)?.filename;
    return typeof filename === 'string' && filename.length > 0 ? filename : null;
}

/** Bridge Metro's call-time require to a successfully imported real Vitest module. */
export async function loadVitestModuleForNodeRequire<T>(
    moduleUrl: URL,
    load: () => Promise<T>,
): Promise<Readonly<{ module: T; dispose: () => void }>> {
    // Never inspect Vitest's evaluated flag: it is also set for rejected modules.
    // Awaiting the actual import proves that no partial namespace is exposed.
    return installVitestModuleForNodeRequire(moduleUrl, await load());
}

/** Publish a module whose Vitest import has already settled. */
export function installVitestModuleForNodeRequire<T>(
    moduleUrl: URL,
    namespace: T,
): Readonly<{ module: T; dispose: () => void }> {
    const { createRequire } = getVitestNodeBuiltin<NodeBuiltinModule>('node:module');
    const { fileURLToPath } = getVitestNodeBuiltin<NodeBuiltinUrl>('node:url');
    const nodeRequire = createRequire(moduleUrl);
    const filename = nodeRequire.resolve(fileURLToPath(moduleUrl));
    const Module = nodeRequire('node:module') as { new(filename: string): NodeCachedModule };
    const previous = nodeRequire.cache[filename];
    const cached = new Module(filename);
    cached.exports = namespace;
    cached.loaded = true;
    nodeRequire.cache[filename] = cached;
    return {
        module: namespace,
        dispose: createNodeCacheRestorer(nodeRequire, filename, cached, previous),
    };
}

const packagesForNodeRequire = new Map<string, unknown>();

/**
 * Answer Metro's call-time `require('<package>/<subpath>')` with the module Vitest imports for the
 * same name. Node resolves a workspace package to its built `dist`, which a clean checkout lacks.
 */
export async function loadVitestPackageForNodeRequire(specifier: string): Promise<() => void> {
    const namespace: unknown = await import(/* @vite-ignore */ specifier);
    packagesForNodeRequire.set(specifier, namespace);
    return () => {
        if (packagesForNodeRequire.get(specifier) === namespace) packagesForNodeRequire.delete(specifier);
    };
}

export function installVitestRnShim(options: VitestRnShimOptions = {}): void {
    const globalState = globalThis as Record<string, unknown>;
    if (globalState[SHIM_INSTALLED_KEY] === true) return;
    globalState[SHIM_INSTALLED_KEY] = true;

    const traceFile = options.traceFile ?? process.env.VITEST_TRACE_LOAD ?? null;
    // Vitest transforms setup files in jsdom's client mode. Static `node:*` imports are replaced
    // with browser-external shims there even though the test still runs inside Node. Resolve the
    // genuine builtins from the host process so this shared setup works in both node and jsdom.
    const { createRequire } = getVitestNodeBuiltin<NodeBuiltinModule>('node:module');
    const { fileURLToPath } = getVitestNodeBuiltin<NodeBuiltinUrl>('node:url');
    const { writeFileSync, existsSync } = getVitestNodeBuiltin<NodeBuiltinFs>('node:fs');
    const sourcesDir = (() => {
        try {
            const url = new URL('..', import.meta.url);
            if (url.protocol === 'file:') return fileURLToPath(url);
        } catch {
            // ignore
        }
        // Some Vitest environments (for example jsdom) can evaluate modules with non-file URLs.
        // The canonical config supplies the package root: --root does not change cwd.
        return process.env.VITEST_UI_SOURCES_DIR ?? resolve(process.cwd(), 'sources');
    })();
    const requireBase = (() => {
        try {
            const url = new URL(import.meta.url);
            if (url.protocol === 'file:') return url;
        } catch {
            // ignore
        }
        return resolve(sourcesDir, 'dev', 'vitestRnShim.ts');
    })();
    const nodeRequire = createRequire(requireBase);
    const Module = nodeRequire('node:module') as NodeModuleWithLoader;
    const recentLoads: string[] = [];
    const nativeScreens = createNativeScreensMock();

    const resolveAlias = (request: string): string => resolve(sourcesDir, request.slice(2));
    /**
     * A relative `require()` whose caller AND target both live in this package's `sources/`.
     *
     * Vite-node injects `require: createRequire(<module href>)` into every module it
     * transforms, so such a require is Node's own CJS loader: it loads a second copy of the
     * target outside the Vitest module graph, where `vi.mock` does not apply and the
     * React Native / Expo / workspace aliases configured for the test run do not exist.
     * Data files (assets, JSON) carry no module-graph semantics and stay allowed.
     */
    const resolveFirstPartySourceRequire = (
        request: string,
        parent: unknown,
    ): Readonly<{ target: string; importer: string }> | null => {
        if (!request.startsWith('./') && !request.startsWith('../')) return null;
        if (hasAssetExtension(request) || request.toLowerCase().endsWith('.json')) return null;
        const importer = readParentModuleFilename(parent);
        if (!importer || !isPathInsideDirectory(importer, sourcesDir)) return null;
        const target = resolve(dirname(importer), request);
        if (!isPathInsideDirectory(target, sourcesDir)) return null;
        return { target, importer };
    };
    const loadAlias = (request: string): unknown => {
        const aliasPath = request.slice(2);
        if (!isAllowedAliasRequire(aliasPath)) {
            throw new Error(
                `[vitestRnShim] Unsupported alias require("${request}") in Node test runtime. ` +
                'Only asset paths and explicitly allowlisted modules are supported.',
            );
        }
        return nodeRequire(resolveAlias(request));
    };

    if (Module._load) {
        const originalLoad = Module._load;
        Module._load = function patchedLoad(...args: unknown[]): unknown {
            const request = args[0];
            if (typeof request === 'string') {
                if (traceFile) {
                    recentLoads.push(request);
                    if (recentLoads.length > 250) recentLoads.shift();
                }

                // The generated app preseed uses `require()` so Metro records
                // immutable CJS bundles as assets. Node must return the same
                // opaque asset reference instead of executing plugin code
                // during test-module collection.
                if (BUNDLED_PLUGIN_UI_CJS_ASSET.test(request)) return request;
                if (packagesForNodeRequire.has(request)) return packagesForNodeRequire.get(request);
                if (request === 'react-native') return reactNativeRootStub;
                if (request === 'expo') return expoStub;
                if (request === 'react-native-screens' || request === 'react-native-screens/experimental') return nativeScreens;
                if (request === 'react-native-safe-area-context') return safeAreaContextStub;
                if (request === 'react-native-gesture-handler') return reactNativeGestureHandlerStub;
                if (request.startsWith('react-native/')) return reactNativeInternalProxy;
                if (request === 'expo-constants' || request.startsWith('expo-constants/')) return expoConstantsStub;
                if (request === 'expo-modules-core' || request.startsWith('expo-modules-core/')) return expoModulesCoreStub;
                if (request === 'expo-notifications') return expoNotificationsStub;
                if (request === 'expo-task-manager') return expoTaskManagerStub;
                if (request === 'posthog-react-native' || request.startsWith('posthog-react-native/')) {
                    return posthogReactNativeStub;
                }
                if (request === '@react-native/virtualized-lists' || request.startsWith('@react-native/virtualized-lists/')) {
                    return reactNativeVirtualizedListsStub;
                }
                if (request === 'react-native-web' || request.startsWith('react-native-web/')) {
                    return reactNativeInternalProxy;
                }
                if (request.startsWith('@/')) {
                    return loadAlias(request);
                }

                // Metro selects platform files inside the Router SDK too. Node's
                // CommonJS loader otherwise picks its native browser-history adapter.
                const importer = readParentModuleFilename(args[1]);
                // Metro passes the catalog to Expo Asset instead of loading it as JavaScript.
                if (importer && DESIGN_ILLUSTRATIONS_ASSET.test(request)) {
                    return createRequire(importer).resolve(request);
                }
                if ((process.env.EXPO_OS === 'web' || typeof window !== 'undefined') && request.startsWith('.')
                    && /[\\/]node_modules[\\/](?:expo-router|expo-linking)[\\/]/.test(importer ?? '')) {
                    const target = resolve(dirname(importer!), request).replace(/\.js$/, '');
                    if (existsSync(`${target}.web.js`)) return originalLoad.call(this, `${target}.web.js`, ...args.slice(1));
                }

                const firstPartyRequire = resolveFirstPartySourceRequire(request, args[1]);
                if (firstPartyRequire) {
                    // Metro resolves extensionless TypeScript requests, while Node only searches
                    // its registered CJS extensions. Reuse only an already-loaded cache entry;
                    // this never evaluates another source module or exposes partial exports.
                    for (const filename of [firstPartyRequire.target, `${firstPartyRequire.target}.ts`, `${firstPartyRequire.target}.tsx`]) {
                        const cached = nodeRequire.cache[filename];
                        if (cached?.loaded) return cached.exports;
                    }
                    try {
                        return originalLoad.apply(this, args as []);
                    } catch (cause) {
                        throw new Error(
                            `[vitestRnShim] require("${request}") from ${firstPartyRequire.importer} `
                            + `loaded ${firstPartyRequire.target} through Node's loader instead of the `
                            + 'Vitest module graph, so its React Native / Expo / workspace imports bypass '
                            + 'this run\'s aliases and stubs. Inject the dependency through the caller seam, '
                            + 'or mock the module that owns this lazy require, instead of relying on the '
                            + `bundler-only require. Underlying loader error: ${String(
                                (cause as { message?: unknown } | null)?.message ?? cause,
                            )}`,
                            { cause },
                        );
                    }
                }
            }

            return originalLoad.apply(this, args as []);
        };
    }

    if (Module._extensions) {
        for (const ext of ASSET_EXTENSIONS) {
            if (!Module._extensions[ext]) {
                Module._extensions[ext] = (mod, filename) => {
                    mod.exports = filename;
                };
            }
        }
    }

    (globalThis as Record<string, unknown>).require = (id: string): unknown => {
        if (id.startsWith('@/')) {
            return loadAlias(id);
        }
        return nodeRequire(id);
    };

    if (traceFile) {
        const flush = (suffix: string) => {
            try {
                writeFileSync(traceFile, [...recentLoads, suffix].join('\n'));
            } catch {
                // best effort only
            }
        };

        process.once('exit', () => flush('[exit]'));
        process.once('uncaughtException', (err) => {
            flush(`[uncaughtException] ${String((err as Error)?.stack ?? err)}`);
        });
        process.once('unhandledRejection', (err) => {
            flush(`[unhandledRejection] ${String((err as Error)?.stack ?? err)}`);
        });
    }
}
