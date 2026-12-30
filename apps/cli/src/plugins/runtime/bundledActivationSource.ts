import { existsSync as nodeExistsSync, realpathSync } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';
import { defaultCanImportFirstPartyPluginSource, resolveAuthoritativePackagedRuntimeCustody,
    type AuthoritativePackagedRuntimeCustody } from '@/packagedRuntime/resolvePackagedRuntimeEntrypoint';
import { projectPathFromModuleUrl } from '@/projectPath';
import { ingestCanonicalPluginManifest } from '@/plugins/manifest/ingest';
import { readBundledPluginManifest, loadCurrentBundledPluginLocatorResult } from '@/plugins/projection/registry/builtIn/locators';
import {
    ingestBundledPluginManifest,
    readAdmittedBundledPluginActivationHeader,
    readBundledPluginActivationHeader,
    resolveContainedBundledPluginManifestPath,
    type BundledPluginActivationHeader,
} from '@/plugins/projection/registry/builtIn/manifestFile';
import type { LoadedPlugin } from '@/plugins/discovery/load/installed';
import type { CanonicalPluginManifest } from '@/plugins/manifest/types';
import { BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS, BUNDLED_FIRST_PARTY_PLUGIN_METADATA,
    BUNDLED_FIRST_PARTY_PLUGIN_PACKAGE_NAMES } from '@/plugins/projection/registry/sources/generatedBundledPluginManifests';

import {
    normalizeBundledWorkspaceNameFromPackageName,
    prepareSourceDevSharedDepsForBundledPluginRuntimeLoad,
    type SourceDevSharedDepsPreflightResult,
} from '@/subprocess/sourceDevSharedDepsPreflight';

import type { PluginDaemonModuleNamespace } from './types';
import {
    bindPluginRuntimeSourceAuthority,
    type BundledPackagedRuntimeCustody,
    type PluginRuntimeSourceAuthority,
} from './sourceAuthority';
import type {
    PluginRelativeModuleResolution,
} from './activationSources';
import { resolvePluginModuleCandidatePaths } from './loadPluginModule';
import { resolveBundledDaemonEntryPath } from '@happier-dev/cli-common/sourceRuntimeEntries';

type BundledActivationTarget = Readonly<{
    pluginId: string;
    daemonEntryPath: string | null;
    sourceSpec?: Readonly<{ kind: string; locator: string }>;
    pluginRootPath?: string;
    manifest?: CanonicalPluginManifest;
    account?: Readonly<{ artifactId: string; exportName: string }>;
}>;

export type BundledActivationSourceSelectionOptions = Readonly<{ realm?: 'account' }>;

type BundledActivationSource = Readonly<{
    kind: 'bundled';
    processEntry?: import('./activationSources').PluginActivationProcessEntry;
    sourceAuthority?: PluginRuntimeSourceAuthority;
    moduleId: string;
    prepare?: () => Promise<void>;
    isAccountRootCurrent?: () => boolean;
    load: () => Promise<PluginDaemonModuleNamespace>;
    resolveRelativeModule: (
        module: string,
    ) => Promise<PluginRelativeModuleResolution<Record<string, unknown>>>;
}>;

type ImportModule = (
    specifier: string,
    selection: Readonly<{ loadMode: 'immutable-js' | 'source-ts' }>,
) => Promise<PluginDaemonModuleNamespace>;

type PrepareSourceDevSharedDeps = (params: Readonly<{
    packageName: string;
    workspaceNames?: readonly string[];
}>) => Promise<SourceDevSharedDepsPreflightResult> | SourceDevSharedDepsPreflightResult;

type SourceDevSharedDepsPreflightCacheEntry = {
    promise: Promise<SourceDevSharedDepsPreflightResult> | null;
    result: SourceDevSharedDepsPreflightResult | null;
};

type BundledExecutablePluginTarget = Readonly<{
    pluginId: string;
    daemonEntryPath: string | null;
    sourceSpec: Readonly<{ kind: string }>;
}>;

type BundledPackagedPluginMetadata = Readonly<{
    pluginId: string;
    packageName: string;
}>;

type BundledPackagedPluginLocator = Readonly<{
    pluginId: string;
}> & Parameters<typeof readBundledPluginManifest>[0];

function parseContainedPackageNameSegments(packageName: string): readonly string[] {
    const segments = packageName.split('/');
    if (segments.some((segment) => (
        segment.length === 0
        || segment === '.'
        || segment === '..'
        || segment.includes('\\')
    ))) {
        throw new Error(`Bundled plugin package name is not contained: '${packageName}'`);
    }
    return segments;
}

function parseContainedManifestModulePath(modulePath: string): readonly string[] {
    if (!modulePath.startsWith('./') || modulePath.includes('\\')) {
        throw new Error(`Bundled plugin daemon entry is not a contained relative path: '${modulePath}'`);
    }
    const segments = modulePath.slice(2).split('/');
    if (segments.some((segment) => (
        segment.length === 0 || segment === '.' || segment === '..'
    ))) {
        throw new Error(`Bundled plugin daemon entry is not a contained relative path: '${modulePath}'`);
    }
    return segments;
}

type ImmutablePackagedActivationHeaderCache = Map<string, BundledPluginActivationHeader>;

// Immutable packaged runtime roots (`cli_version_root`, `pinned_runner_snapshot`)
// ship fixed build-admitted declarations. Cache only `{ id, daemonEntrypoint }`
// keyed by canonical root identity; source/dev and unattested roots re-read from disk.
const immutablePackagedActivationHeadersByRootIdentity = new Map<string, ImmutablePackagedActivationHeaderCache>();

function tryRealpathSync(pathLike: string): string | null {
    try {
        return realpathSync(pathLike);
    } catch {
        return null;
    }
}

function resolveImmutablePackagedRuntimeRootIdentity(
    runtimeRoot: string,
    canonicalRuntimeRoot: string | null,
    custody: AuthoritativePackagedRuntimeCustody | null | undefined,
): string | null {
    if (!custody || !canonicalRuntimeRoot) return null;
    if (
        custody.provenance !== 'packaged-module'
        && custody.provenance !== 'packaged-snapshot'
        && custody.provenance !== 'packaged-launch'
        && custody.provenance !== 'packaged-shim'
    ) {
        return null;
    }
    const custodyIdentity = custody.packagedRuntime.kind === 'cli_version_root'
        ? `cli_version_root:${custody.packagedRuntime.versionRootId.trim()}`
        : custody.packagedRuntime.kind === 'pinned_runner_snapshot'
            ? `pinned_runner_snapshot:${custody.packagedRuntime.snapshotId.trim()}`
            : null;
    if (!custodyIdentity || custodyIdentity.endsWith(':')) return null;
    const canonicalCustodyRoot = resolve(custody.root) === runtimeRoot
        ? canonicalRuntimeRoot
        : tryRealpathSync(custody.root);
    if (!canonicalCustodyRoot || canonicalRuntimeRoot !== canonicalCustodyRoot) return null;
    return `${canonicalRuntimeRoot}\u0000${custody.provenance}\u0000${custodyIdentity}`;
}

/**
 * Resolves first-party packaged activation bytes directly inside the exact
 * runtime closure that contains the executing CLI. Semantic generated
 * metadata selects the package and manifest entry; no generated byte ledger
 * or plugin-store generation participates in this mapping.
 */
export function resolvePackagedBundledActivationPaths(params: Readonly<{
    runtimeRoot: string;
    activationTargets: readonly BundledExecutablePluginTarget[];
    metadata: readonly BundledPackagedPluginMetadata[];
    locators: readonly BundledPackagedPluginLocator[];
    bundledDeclarations?: readonly LoadedPlugin[];
    packagedRuntime?: AuthoritativePackagedRuntimeCustody | null;
}>): Readonly<{
    entryPathsByPackageName: ReadonlyMap<string, string>;
    rootPathsByPackageName: ReadonlyMap<string, string>;
}> {
    const runtimeRoot = resolve(params.runtimeRoot);
    const metadataByPluginId = new Map<string, BundledPackagedPluginMetadata>();
    const locatorByPluginId = new Map<string, BundledPackagedPluginLocator>();
    for (const metadata of params.metadata) {
        if (metadataByPluginId.has(metadata.pluginId)) {
            throw new Error(`Bundled plugin metadata is ambiguous for '${metadata.pluginId}'`);
        }
        metadataByPluginId.set(metadata.pluginId, metadata);
    }
    for (const locator of params.locators) {
        if (locatorByPluginId.has(locator.pluginId)) {
            throw new Error(`Bundled plugin locator is ambiguous for '${locator.pluginId}'`);
        }
        locatorByPluginId.set(locator.pluginId, locator);
    }

    const canonicalRuntimeRoot = tryRealpathSync(runtimeRoot);
    const immutableRootIdentity = resolveImmutablePackagedRuntimeRootIdentity(
        runtimeRoot,
        canonicalRuntimeRoot,
        params.packagedRuntime,
    );
    const admittedBundledById = new Map(immutableRootIdentity
        ? params.bundledDeclarations?.filter(declaration => declaration.sourceSpec.kind === 'bundled')
            .map(declaration => [declaration.pluginId, declaration] as const)
        : undefined);
    let cachedHeadersByManifestPath = immutableRootIdentity
        ? immutablePackagedActivationHeadersByRootIdentity.get(immutableRootIdentity)
        : undefined;

    const entryPathsByPackageName = new Map<string, string>();
    const rootPathsByPackageName = new Map<string, string>();
    for (const target of params.activationTargets) {
        if (
            target.sourceSpec.kind !== 'bundled'
            || !target.daemonEntryPath
        ) continue;
        const metadata = metadataByPluginId.get(target.pluginId);
        const locator = locatorByPluginId.get(target.pluginId);
        let manifestId: string | null = null;
        let daemonEntrypoint: string | null = null;
        let freshFileHeader: BundledPluginActivationHeader | null = null;
        if (locator) {
            if ('manifest' in locator) {
                const admission = ingestBundledPluginManifest(locator, locator.manifest);
                const manifest = admission.ok ? admission.manifest : null;
                manifestId = manifest?.id ?? null;
                daemonEntrypoint = manifest?.entrypoints?.daemon ?? null;
            } else {
                const cachedHeader = cachedHeadersByManifestPath?.get(locator.manifestRelativePath) ?? null;
                const admitted = admittedBundledById.get(target.pluginId);
                const admittedManifest = admitted?.sourceSpec.locator === metadata?.packageName ? admitted?.manifest : undefined;
                let header: BundledPluginActivationHeader | null;
                if (cachedHeader || admittedManifest) {
                    // Enforce manifest disk containment on every lookup, including warm
                    // hits from an immutable packaged runtime root header cache.
                    const containedManifestPath = resolveContainedBundledPluginManifestPath(locator, runtimeRoot);
                    header = cachedHeader ?? readAdmittedBundledPluginActivationHeader(admittedManifest, containedManifestPath);
                    if (!header) header = readBundledPluginActivationHeader(locator, runtimeRoot);
                } else {
                    header = readBundledPluginActivationHeader(locator, runtimeRoot);
                    if (header) {
                        freshFileHeader = header;
                    }
                }
                manifestId = header?.id ?? null;
                daemonEntrypoint = header?.daemonEntrypoint ?? null;
            }
        }
        if (
            !metadata
            || metadata.packageName !== target.daemonEntryPath
            || !manifestId
            || manifestId !== target.pluginId
            || !daemonEntrypoint
        ) {
            throw new Error(`Bundled plugin packaged activation metadata is invalid for '${target.pluginId}'`);
        }
        const packageRoot = resolve(
            runtimeRoot,
            'node_modules',
            ...parseContainedPackageNameSegments(metadata.packageName),
        );
        const entryPath = resolve(
            packageRoot,
            ...parseContainedManifestModulePath(daemonEntrypoint),
        );
        if (
            !isCanonicalAbsolutePathInsideRoot(runtimeRoot, packageRoot)
            || !isCanonicalAbsolutePathInsideRoot(packageRoot, entryPath)
        ) {
            throw new Error(`Bundled plugin packaged activation escapes the CLI runtime root for '${target.pluginId}'`);
        }
        if (canonicalRuntimeRoot) {
            const canonicalPackageRoot = tryRealpathSync(packageRoot);
            if (
                canonicalPackageRoot
                && !isCanonicalAbsolutePathInsideRoot(canonicalRuntimeRoot, canonicalPackageRoot)
            ) {
                throw new Error(`Bundled plugin packaged activation escapes the CLI runtime root for '${target.pluginId}'`);
            }
            const canonicalEntryPath = tryRealpathSync(entryPath);
            if (canonicalEntryPath) {
                const containmentPackageRoot = canonicalPackageRoot ?? packageRoot;
                if (
                    !isCanonicalAbsolutePathInsideRoot(canonicalRuntimeRoot, canonicalEntryPath)
                    || !isCanonicalAbsolutePathInsideRoot(containmentPackageRoot, canonicalEntryPath)
                ) {
                    throw new Error(`Bundled plugin packaged activation escapes the CLI runtime root for '${target.pluginId}'`);
                }
            }
        }
        if (freshFileHeader && immutableRootIdentity && locator && !('manifest' in locator)) {
            if (!cachedHeadersByManifestPath) {
                cachedHeadersByManifestPath = new Map();
                immutablePackagedActivationHeadersByRootIdentity.set(
                    immutableRootIdentity,
                    cachedHeadersByManifestPath,
                );
            }
            cachedHeadersByManifestPath.set(locator.manifestRelativePath, freshFileHeader);
        }
        entryPathsByPackageName.set(metadata.packageName, entryPath);
        rootPathsByPackageName.set(metadata.packageName, packageRoot);
    }
    return Object.freeze({
        entryPathsByPackageName,
        rootPathsByPackageName,
    });
}

function normalizePathSeparators(pathLike: string): string {
    return pathLike.replaceAll('\\', '/');
}

function parseFirstPartyPluginIdFromPackageName(packageName: string): string | null {
    const prefix = '@happier-dev/plugins-';
    if (!packageName.startsWith(prefix)) {
        return null;
    }
    const pluginId = packageName.slice(prefix.length).trim();
    if (!pluginId) {
        return null;
    }
    return pluginId;
}

async function importModule(specifier: string): Promise<PluginDaemonModuleNamespace> {
    return await import(specifier) as PluginDaemonModuleNamespace;
}

export function resolveBundledActivationSourceRepoRoot(
    moduleUrl: string | URL,
): string {
    const lexicalModulePath = fileURLToPath(moduleUrl);
    let modulePath = lexicalModulePath;
    try {
        modulePath = realpathSync(lexicalModulePath);
    } catch {
        // Packaged virtual filesystems do not necessarily expose a realpath.
    }
    return resolve(projectPathFromModuleUrl(pathToFileURL(modulePath).href), '..', '..');
}

function defaultRepoRoot(): string {
    return resolveBundledActivationSourceRepoRoot(import.meta.url);
}

let bundledDevelopmentPluginIdsByRoot: ReadonlyMap<string, string> | undefined;

/** Identify an exact product-build source root by its registered path. */
export function readBundledDevelopmentPluginIdAtRoot(registeredRootId: string): string | undefined {
    if (!bundledDevelopmentPluginIdsByRoot) {
        const repoRoot = defaultRepoRoot();
        bundledDevelopmentPluginIdsByRoot = new Map(BUNDLED_FIRST_PARTY_PLUGIN_METADATA.map(metadata => [
            resolve(repoRoot, 'packages', 'plugins', metadata.pluginPackageId), metadata.pluginId,
        ]));
    }
    return bundledDevelopmentPluginIdsByRoot.get(registeredRootId);
}

function resolveComparableFileIdentity(path: string): string {
    const absolutePath = resolve(path);
    try {
        return realpathSync(absolutePath);
    } catch {
        return absolutePath;
    }
}

export function resolveSourceDevelopmentBundledPackageNames(params: Readonly<{
    artifacts: readonly Readonly<{
        packageName: string;
        packageEntryRelativePath: string;
    }>[];
    canImportFirstPartyPluginSource?: () => boolean;
    existsSync?: (path: string) => boolean;
    repoRoot?: string;
    resolveBundledPackageEntry?: (packageName: string) => string;
}>): ReadonlySet<string> {
    const canImportFirstPartyPluginSource =
        params.canImportFirstPartyPluginSource ?? defaultCanImportFirstPartyPluginSource;
    if (!canImportFirstPartyPluginSource()) return new Set();
    const repoRoot = params.repoRoot ?? defaultRepoRoot();
    const existsSync = params.existsSync ?? nodeExistsSync;
    const resolveBundledPackageEntry =
        params.resolveBundledPackageEntry
        ?? createRequire(import.meta.url).resolve;
    const sourceDevelopmentPackageNames = new Set<string>();
    for (const artifact of params.artifacts) {
        const pluginId = parseFirstPartyPluginIdFromPackageName(artifact.packageName);
        const workspaceName = normalizeBundledWorkspaceNameFromPackageName(
            artifact.packageName,
        );
        if (!pluginId || !workspaceName) continue;
        const sourceEntryPath = resolve(
            repoRoot,
            'packages',
            'plugins',
            pluginId,
            'src',
            'index.ts',
        );
        if (!existsSync(sourceEntryPath)) continue;
        let resolvedPackageEntry: string;
        try {
            resolvedPackageEntry = resolve(resolveBundledPackageEntry(artifact.packageName));
        } catch {
            continue;
        }
        const sourceDevelopmentCopyEntry = resolve(
            repoRoot,
            'apps',
            'cli',
            'node_modules',
            '@happier-dev',
            workspaceName,
            ...artifact.packageEntryRelativePath.split('/'),
        );
        // The managed source checkout copies workspace output into this exact
        // dependency root. It is a development dependency closure, not the
        // generated immutable artifact whose inventory happens to describe a
        // subset of its files.
        if (
            resolveComparableFileIdentity(resolvedPackageEntry)
            === resolveComparableFileIdentity(sourceDevelopmentCopyEntry)
        ) {
            sourceDevelopmentPackageNames.add(artifact.packageName);
        }
    }
    return sourceDevelopmentPackageNames;
}

type AccountBundleRoot = Readonly<{
    runtimeRoot: string | undefined;
    declaredPath: string;
    canonicalPath: string;
}>;

// Runtime-owned declarations use the same bundled package paths across Account
// operations. Cache only the positive filesystem projection of those paths.
const currentAccountBundleRoots = new Map<string, AccountBundleRoot>();

function resolveAccountBundleRoot(
    declaredPath: string,
    targetPath: string,
    runtimeRoot: string | undefined,
    packageName: string,
): string | null {
    try {
        const canonicalPath = realpathSync(declaredPath);
        if (targetPath !== declaredPath && realpathSync(targetPath) !== canonicalPath) return null;
        if (runtimeRoot) {
            const packagedPath = resolve(runtimeRoot, 'node_modules', ...parseContainedPackageNameSegments(packageName));
            if (packagedPath !== declaredPath && packagedPath !== targetPath
                && realpathSync(packagedPath) !== canonicalPath) return null;
        }
        return canonicalPath;
    } catch {
        // An unavailable bundle refuses this source, not the whole census.
        return null;
    }
}

/** Resolve admitted bundled identities in the executing runtime's filesystem.
 * Both the daemon and its managed guest use the same packaged source owner. */
export function createRuntimeBundledActivationSourceResolver(params: Readonly<{
    activationTargets: readonly BundledExecutablePluginTarget[];
    bundledDeclarations?: readonly LoadedPlugin[];
    signal?: AbortSignal;
    packagedRuntime?: AuthoritativePackagedRuntimeCustody | null;
    resolveDevelopmentSourceAuthority?: Parameters<typeof createBundledActivationSourceResolver>[0]['resolveDevelopmentSourceAuthority'];
}>) {
    const runtime = params.packagedRuntime === undefined ? resolveAuthoritativePackagedRuntimeCustody() : params.packagedRuntime;
    const paths = runtime ? resolvePackagedBundledActivationPaths({
        runtimeRoot: runtime.root, packagedRuntime: runtime, activationTargets: params.activationTargets,
        metadata: BUNDLED_FIRST_PARTY_PLUGIN_METADATA, locators: BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS,
        bundledDeclarations: params.bundledDeclarations,
    }) : null;
    return createBundledActivationSourceResolver({
        bundledPackageNames: BUNDLED_FIRST_PARTY_PLUGIN_PACKAGE_NAMES,
        bundledDeclarations: params.bundledDeclarations,
        signal: params.signal,
        immutableArtifactPackageNames: paths ? [...paths.entryPathsByPackageName.keys()] : [],
        ...(paths ? { immutableArtifactEntryPathsByPackageName: paths.entryPathsByPackageName,
            immutableArtifactRootPathsByPackageName: paths.rootPathsByPackageName } : {}),
        resolveDevelopmentSourceAuthority: params.resolveDevelopmentSourceAuthority,
        ...(runtime ? { packagedRuntime: runtime.packagedRuntime, packagedRuntimeRoot: runtime.root } : {}),
    }, currentAccountBundleRoots);
}

export function createBundledActivationSourceResolver(params: Readonly<{
    bundledPackageNames: readonly string[];
    bundledDeclarations?: readonly LoadedPlugin[];
    packagedRuntimeRoot?: string;
    signal?: AbortSignal;
    immutableArtifactPackageNames?: readonly string[];
    /**
     * The published daemon runtime bundle for each bundled package: the module that
     * activates the plugin and the directory its staged session-runner leaves live in.
     * It is not the package root export, which stays the compiler's own emit.
     */
    immutableArtifactEntryPathsByPackageName?: ReadonlyMap<string, string>;
    immutableArtifactRootPathsByPackageName?: ReadonlyMap<string, string>;
    unavailableImmutableArtifactPackageNames?: ReadonlySet<string>;
    canImportFirstPartyPluginSource?: () => boolean;
    existsSync?: (path: string) => boolean;
    importModule?: ImportModule;
    prepareSourceDevSharedDeps?: PrepareSourceDevSharedDeps;
    repoRoot?: string;
    packagedRuntime?: BundledPackagedRuntimeCustody;
    resolveDevelopmentSourceAuthority?: (input: Readonly<{
        pluginId: string;
        rootPath: string;
    }>) => Extract<PluginRuntimeSourceAuthority, { kind: 'development' }> | null;
}>, accountBundleRoots?: Map<string, AccountBundleRoot>) {
    const bundledPackageNames = new Set(params.bundledPackageNames);
    const immutableArtifactPackageNames = new Set(params.immutableArtifactPackageNames ?? []);
    const immutableArtifactEntryPathsByPackageName = params.immutableArtifactEntryPathsByPackageName ?? new Map();
    const immutableArtifactRootPathsByPackageName = params.immutableArtifactRootPathsByPackageName ?? new Map();
    const unavailableImmutableArtifactPackageNames = params.unavailableImmutableArtifactPackageNames ?? new Set();
    const canImportFirstPartyPluginSource =
        params.canImportFirstPartyPluginSource ?? defaultCanImportFirstPartyPluginSource;
    const existsSync = params.existsSync ?? nodeExistsSync;
    const loadImport = params.importModule ?? importModule;
    const prepareSourceDevSharedDeps =
        params.prepareSourceDevSharedDeps ?? prepareSourceDevSharedDepsForBundledPluginRuntimeLoad;
    const repoRoot = params.repoRoot ?? defaultRepoRoot();
    const sourceDevSharedDepsPreflightByPackageName = new Map<string, SourceDevSharedDepsPreflightCacheEntry>();

    function resolveSourceDevWorkspaceNames(packageName: string): readonly string[] {
        const workspaceName = normalizeBundledWorkspaceNameFromPackageName(packageName);
        return workspaceName ? Object.freeze([workspaceName]) : Object.freeze([]);
    }

    async function runSourceDevSharedDepsPreflightForPackage(
        packageName: string,
    ): Promise<SourceDevSharedDepsPreflightResult> {
        const existing = sourceDevSharedDepsPreflightByPackageName.get(packageName);
        if (existing?.result) {
            return existing.result;
        }
        if (existing?.promise) {
            return await existing.promise;
        }
        const workspaceNames = resolveSourceDevWorkspaceNames(packageName);
        const preflightPromise = Promise.resolve().then(() => prepareSourceDevSharedDeps({
            packageName,
            ...(workspaceNames.length > 0
                ? { workspaceNames }
                : {}),
        }));
        const entry: SourceDevSharedDepsPreflightCacheEntry = {
            promise: preflightPromise,
            result: null,
        };
        sourceDevSharedDepsPreflightByPackageName.set(packageName, entry);
        try {
            const result = await preflightPromise;
            if (sourceDevSharedDepsPreflightByPackageName.get(packageName) === entry) {
                entry.promise = null;
                if (result.type === 'error') {
                    sourceDevSharedDepsPreflightByPackageName.delete(packageName);
                } else {
                    entry.result = result;
                }
            }
            return result;
        } catch (error) {
            if (sourceDevSharedDepsPreflightByPackageName.get(packageName) === entry) {
                sourceDevSharedDepsPreflightByPackageName.delete(packageName);
            }
            throw error;
        }
    }

    return function resolveBundledActivationSource(target: BundledActivationTarget,
        options: BundledActivationSourceSelectionOptions = {}): BundledActivationSource | null {
        // Account portable code has declaration custody even when this bundled
        // package has no daemon entry. It is still selected by the existing
        // host declaration/root owner, never by an arbitrary local pathname.
        if (options.realm === 'account' || target.account || (!target.daemonEntryPath && target.sourceSpec?.kind === 'bundled')) {
            const packageName = target.sourceSpec?.kind === 'bundled' ? target.sourceSpec.locator : null;
            if (!packageName || !bundledPackageNames.has(packageName)) return null;
            const declaration = (params.bundledDeclarations ?? loadCurrentBundledPluginLocatorResult().loadedPlugins)
                .find(plugin => plugin.pluginId === target.pluginId && plugin.sourceSpec.kind === 'bundled'
                    && plugin.sourceSpec.locator === packageName);
            if (!declaration || !target.manifest || !target.pluginRootPath) return null;
            if (target.manifest.id !== declaration.manifest.id || target.manifest.version !== declaration.manifest.version) return null;
            if (!isAbsolute(declaration.pluginRootPath) || !isAbsolute(target.pluginRootPath)) return null;
            const runtimeRoot = params.packagedRuntimeRoot;
            if (runtimeRoot && !params.packagedRuntime) return null;
            const declaredPath = declaration.pluginRootPath;
            const targetPath = target.pluginRootPath;
            // Aliases supplied by a caller still require the full containment proof.
            const roots = options.realm === 'account' && declaredPath === targetPath ? accountBundleRoots : undefined;
            const previous = roots?.get(packageName);
            const heldRoot = previous?.runtimeRoot === runtimeRoot && previous?.declaredPath === declaredPath ? previous : undefined;
            const packageRoot = heldRoot?.canonicalPath ?? resolveAccountBundleRoot(declaredPath, targetPath, runtimeRoot, packageName);
            if (!packageRoot) return null;
            const admittedRoot = heldRoot ?? { runtimeRoot, declaredPath, canonicalPath: packageRoot };
            if (!heldRoot) roots?.set(packageName, admittedRoot);
            const sourceAuthority = bindPluginRuntimeSourceAuthority({ custody: {
                kind: 'bundled_first_party', packagedRuntime: params.packagedRuntimeRoot && params.packagedRuntime
                    ? params.packagedRuntime
                    : { kind: 'source_declaration', packageName },
            }, resolvedRoot: packageRoot });
            return {
                kind: 'bundled', moduleId: packageName, sourceAuthority,
                ...(roots ? { isAccountRootCurrent: () => {
                    // The census only projects declarations. Verify the selected
                    // package before using its artifact, including held modules.
                    if (resolveAccountBundleRoot(declaredPath, targetPath, runtimeRoot, packageName) === packageRoot) return true;
                    if (roots.get(packageName) === admittedRoot) roots.delete(packageName);
                    return false;
                } } : {}),
                prepare: async () => {
                    params.signal?.throwIfAborted();
                    const metadataPath = join(packageRoot, 'package.json');
                    const metadata = await lstat(metadataPath);
                    if (metadata.isSymbolicLink() || !metadata.isFile()) throw new Error('Bundled Account package metadata must be a regular file');
                    const packageMetadata: unknown = JSON.parse(await readFile(metadataPath, 'utf8'));
                    if (!packageMetadata || typeof packageMetadata !== 'object' || Reflect.get(packageMetadata, 'name') !== packageName) {
                        throw new Error('Bundled Account package identity mismatch');
                    }
                    if (params.packagedRuntimeRoot) {
                        const manifestPath = join(packageRoot, '.happier-plugin', 'plugin.json');
                        const metadata = await lstat(manifestPath);
                        if (metadata.isSymbolicLink() || !metadata.isFile()) throw new Error('Bundled Account manifest must be a regular file');
                        const admission = ingestCanonicalPluginManifest(await readFile(manifestPath), {
                            purpose: 'installedRead', manifestAuthority: 'bundled_first_party', sourceProvenance: 'localSource',
                        });
                        const manifest = admission.ok ? admission.manifest : null;
                        if (!manifest || manifest.id !== declaration.manifest.id || manifest.version !== declaration.manifest.version) {
                            throw new Error('Bundled Account declaration mismatch');
                        }
                    }
                },
                load: async () => { throw new Error('Bundled Account execution requires its declared Account artifact'); },
                resolveRelativeModule: async () => { throw new Error('Bundled Account execution requires its declared Account artifact'); },
            };
        }
        if (!target.daemonEntryPath || !bundledPackageNames.has(target.daemonEntryPath)) {
            return null;
        }
        const daemonEntryPath = target.daemonEntryPath;
        const resolveSourceDevEntry = (): Readonly<{
            entryPath: string;
            rootPath: string;
            loadMode: 'source-ts';
        }> | null => {
            if (!canImportFirstPartyPluginSource()) return null;
            if (immutableArtifactPackageNames.has(daemonEntryPath)) {
                return null;
            }
            const pluginId = parseFirstPartyPluginIdFromPackageName(daemonEntryPath);
            if (!pluginId) return null;
            const packageRoot = resolve(repoRoot, 'packages', 'plugins', pluginId);
            const entryPath = resolveBundledDaemonEntryPath(packageRoot, 'source', existsSync);
            return existsSync(entryPath)
                ? { entryPath, rootPath: packageRoot, loadMode: 'source-ts' }
                : null;
        };
        let prepared = false;
        const prepare = async (): Promise<void> => {
            params.signal?.throwIfAborted();
            if (prepared) return;
            const pluginId = parseFirstPartyPluginIdFromPackageName(daemonEntryPath);
            const sourceDevEntry = resolveSourceDevEntry();
            const canImportSource = canImportFirstPartyPluginSource();
            if (
                pluginId
                && !immutableArtifactEntryPathsByPackageName.has(daemonEntryPath)
                && canImportSource
                && !sourceDevEntry
                && !immutableArtifactPackageNames.has(daemonEntryPath)
            ) {
                // Authored source uses the registered workspace source loader,
                // not dist. Only a retained flat copy needs copy admission here.
                const preflight = await runSourceDevSharedDepsPreflightForPackage(daemonEntryPath);
                params.signal?.throwIfAborted();
                if (preflight.type === 'error') {
                    throw new Error(preflight.errorMessage);
                }
            }
            prepared = true;
        };

        const resolveSelectedEntry = (): Readonly<{
            entryPath: string;
            rootPath: string;
            loadMode: 'immutable-js' | 'source-ts';
        }> | null => {
            const immutableArtifactEntryPath = immutableArtifactEntryPathsByPackageName.get(daemonEntryPath);
            if (immutableArtifactEntryPath) {
                return {
                    entryPath: immutableArtifactEntryPath,
                    rootPath: immutableArtifactRootPathsByPackageName.get(daemonEntryPath)
                        ?? dirname(immutableArtifactEntryPath),
                    loadMode: 'immutable-js',
                };
            }
            const sourceDevEntry = resolveSourceDevEntry();
            if (sourceDevEntry) return sourceDevEntry;
            if (
                immutableArtifactPackageNames.has(daemonEntryPath)
                || unavailableImmutableArtifactPackageNames.has(daemonEntryPath)
            ) {
                return null;
            }
            const pluginId = parseFirstPartyPluginIdFromPackageName(daemonEntryPath);
            if (!pluginId) return null;
            const packageRoot = resolve(repoRoot, 'packages', 'plugins', pluginId);
            const distEntryPath = resolveBundledDaemonEntryPath(packageRoot, 'dist', existsSync);
            if (existsSync(distEntryPath)) {
                return { entryPath: distEntryPath, rootPath: packageRoot, loadMode: 'immutable-js' };
            }
            return null;
        };
        const selectedForAuthority = resolveSelectedEntry();
        // Custody follows where the bytes come from, not how they load: an
        // admitted immutable artifact belongs to the packaged runtime; the
        // checkout package root (its source, or its built `dist` when this host
        // cannot import source) is a first-party development root.
        const selectedPackagedArtifact = selectedForAuthority !== null
            && selectedForAuthority.entryPath === immutableArtifactEntryPathsByPackageName.get(daemonEntryPath);
        const sourceAuthority = selectedForAuthority
            ? selectedPackagedArtifact
                ? params.packagedRuntime
                    ? bindPluginRuntimeSourceAuthority({
                        custody: {
                            kind: 'bundled_first_party',
                            packagedRuntime: params.packagedRuntime,
                        },
                        resolvedRoot: selectedForAuthority.rootPath,
                    })
                    : null
                : params.resolveDevelopmentSourceAuthority?.({
                    pluginId: target.pluginId,
                    rootPath: selectedForAuthority.rootPath,
                }) ?? null
            : null;

        const resolveRelativeModuleFromSelected = async (
            module: string,
            selected: Readonly<{
                entryPath: string;
                rootPath: string;
                loadMode: 'immutable-js' | 'source-ts';
            }>,
        ): Promise<PluginRelativeModuleResolution<Record<string, unknown>>> => {
            const candidateBase = resolve(dirname(selected.entryPath), module);
            const extensionCandidates = resolvePluginModuleCandidatePaths({
                candidateBase,
                loadMode: selected.loadMode,
            });
            let existingCandidate: string | null = null;
            let lexicalModuleMetadata: Awaited<ReturnType<typeof lstat>> | null = null;
            for (const candidate of extensionCandidates) {
                if (!existsSync(candidate)) continue;
                const candidateMetadata = await lstat(candidate);
                if (
                    !candidateMetadata.isSymbolicLink()
                    && !candidateMetadata.isFile()
                ) {
                    continue;
                }
                existingCandidate = candidate;
                lexicalModuleMetadata = candidateMetadata;
                break;
            }
            if (!existingCandidate || !lexicalModuleMetadata) {
                throw new Error(`Runner module '${module}' was not found in bundled plugin '${daemonEntryPath}'`);
            }
            if (
                lexicalModuleMetadata.isSymbolicLink()
                || !lexicalModuleMetadata.isFile()
            ) {
                throw new Error(`Runner module '${module}' must be a real bundled plugin file`);
            }
            const entryPath = realpathSync(selected.entryPath);
            const modulePath = realpathSync(existingCandidate);
            const rootPath = realpathSync(selected.rootPath);
            const relativeModulePath = relative(rootPath, modulePath);
            if (
                modulePath === rootPath
                || !isCanonicalAbsolutePathInsideRoot(rootPath, modulePath)
            ) {
                throw new Error(`Runner module '${module}' escapes bundled plugin '${daemonEntryPath}'`);
            }
            if (modulePath === entryPath) {
                throw new Error(`Runner module '${module}' must be a leaf distinct from the plugin activation entry`);
            }
            const normalizedModulePath =
                relativeModulePath.split(sep).join('/');
            const moduleNamespace = (
                await loadImport(pathToFileURL(modulePath).href, { loadMode: selected.loadMode })
            ) as Record<string, unknown>;
            return Object.freeze({
                module: moduleNamespace,
                normalizedModulePath,
                loadMode: selected.loadMode,
            });
        };
        const resolveRelativeModule = async (
            module: string,
        ): Promise<PluginRelativeModuleResolution<Record<string, unknown>>> => {
            await prepare();
            const selected = resolveSelectedEntry();
            if (!selected) {
                throw new Error(`Bundled plugin '${daemonEntryPath}' has no file-backed runner module root`);
            }
            return await resolveRelativeModuleFromSelected(
                module,
                selected,
            );
        };

        return {
            kind: 'bundled' as const,
            moduleId: daemonEntryPath,
            get processEntry() {
                return resolveSelectedEntry() ?? undefined;
            },
            ...(sourceAuthority ? { sourceAuthority } : {}),
            prepare,
            resolveRelativeModule,
            load: async () => {
                await prepare();
                const selectedEntry = resolveSelectedEntry();
                if (selectedEntry) {
                    return await loadImport(
                        pathToFileURL(selectedEntry.entryPath).href,
                        { loadMode: selectedEntry.loadMode },
                    );
                }
                if (
                    immutableArtifactPackageNames.has(daemonEntryPath)
                    || unavailableImmutableArtifactPackageNames.has(daemonEntryPath)
                ) {
                    throw new Error(`Bundled immutable artifact is unavailable for '${daemonEntryPath}'`);
                }

                return await loadImport(daemonEntryPath, { loadMode: 'immutable-js' });
            },
        };
    };
}
