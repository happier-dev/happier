import { dirname, join, resolve } from 'node:path';

import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { currentWorkspaceSource, type WorkspaceSource } from '@/workspaces/source/workspaceSource';
import { createScmBackendRegistry, type ScmBackendRegistry } from './registry';
import { readScmCommandRunner } from './runtime';
import type { ScmBackend } from './types';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import type { ScmBackendPluginRuntimeRegistry } from './pluginBackends/runtimeRegistry';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';

type BuiltInMarkerBackendKind = 'git' | 'sapling';

function isMissingPathError(error: unknown): boolean {
    if (!error || typeof error !== 'object' || !('code' in error)) return false;
    const code = (error as { code?: unknown }).code;
    return code === 'ENOENT' || code === 'ENOTDIR';
}

async function probePathExists(
    source: WorkspaceSource,
    targetPath: string,
): Promise<boolean | 'error'> {
    try {
        await source.lstat(targetPath);
        return true;
    } catch (error) {
        return isMissingPathError(error) ? false : 'error';
    }
}

/**
 * Cheap local marker probe so cold CLI starts do not activate `scm-sapling` inside a Git
 * checkout or activate Git/Sapling outside any repository. Returns `null` (fail open) whenever
 * the workspace is non-local, uses a custom command runner, or the path cannot be inspected.
 */
async function detectCandidateScmBackendKindsForCwd(
    cwd: string,
    runtimeRegistry: Pick<ScmBackendPluginRuntimeRegistry, 'scmCommandRunner'>,
): Promise<ReadonlySet<BuiltInMarkerBackendKind> | null> {
    const source = currentWorkspaceSource();
    if (source.kind !== 'local') return null;
    if (readScmCommandRunner() !== undefined || runtimeRegistry.scmCommandRunner !== undefined) return null;

    const resolvedCwd = resolve(cwd);
    let startDir: string;
    try {
        const stats = await source.stat(resolvedCwd);
        if (!stats.isDirectory()) return null;
        startDir = await source.realpath(resolvedCwd);
    } catch {
        return null;
    }

    const detected = new Set<BuiltInMarkerBackendKind>();
    const env = sessionProcessEnvironment();
    if (env.GIT_DIR || env.GIT_WORK_TREE || env.GIT_COMMON_DIR) {
        detected.add('git');
    }

    let current = startDir;
    let reachedRoot = false;
    for (let depth = 0; depth < 128; depth += 1) {
        const checks: Promise<void>[] = [];
        let probeError = false;
        if (!detected.has('git')) {
            checks.push(probePathExists(source, join(current, '.git')).then(async (exists) => {
                if (exists === 'error') {
                    probeError = true;
                    return;
                }
                if (exists) {
                    detected.add('git');
                    return;
                }
                // Bare Git repositories have `HEAD` and `objects/` without a `.git` entry.
                const hasHead = await probePathExists(source, join(current, 'HEAD'));
                if (hasHead === 'error') {
                    probeError = true;
                    return;
                }
                if (!hasHead) return;
                const hasObjects = await probePathExists(source, join(current, 'objects'));
                if (hasObjects === 'error') probeError = true;
                else if (hasObjects) detected.add('git');
            }));
        }
        if (!detected.has('sapling')) {
            checks.push(probePathExists(source, join(current, '.sl')).then((exists) => {
                if (exists === 'error') probeError = true;
                else if (exists) detected.add('sapling');
            }));
        }
        await Promise.all(checks);
        if (probeError) return null;
        if (detected.has('git') && detected.has('sapling')) return detected;
        const parent = dirname(current);
        if (parent === current) {
            reachedRoot = true;
            break;
        }
        current = parent;
    }
    return reachedRoot ? detected : null;
}

function readBuiltInMarkerBackendKind(
    definition: Readonly<{ id: string; kind?: string }>,
): BuiltInMarkerBackendKind | null {
    const candidate = definition.kind ?? definition.id;
    return candidate === 'git' || candidate === 'sapling' ? candidate : null;
}

async function activateScmHostingProviderContributionsOnDemand(
    runtimeRegistry: ScmBackendPluginRuntimeRegistry & Pick<
        ResolvedExecutablePluginRuntimeRegistry,
        'activateContributionsOnDemand'
    >,
): Promise<void> {
    const hostingProviderDemands = (runtimeRegistry.contributes.scmHostingProviders ?? []).flatMap((contribution) => (
        contribution.pluginId
            ? [{
                pluginId: contribution.pluginId,
                family: 'scmHostingProviders' as const,
                localId: contribution.definition.id,
            }]
            : []
    ));
    if (hostingProviderDemands.length > 0) {
        await runtimeRegistry.activateContributionsOnDemand(hostingProviderDemands);
    }
}

async function createScmBackendCatalogWithPlugins(input: Readonly<{
    pluginRuntimeRegistry: ScmBackendPluginRuntimeRegistry;
    includeHostingProviders?: boolean;
    ensureHostingProvidersActivated?: () => Promise<void>;
}>): Promise<readonly ScmBackend[]> {
    const { createPluginScmBackendsFromRuntimeRegistry } = await import('./pluginBackends/runtimeRegistry');
    const runtimeRegistry = input.pluginRuntimeRegistry;
    // Local review needs repository facts, not forge deployment/account discovery.
    const localRuntimeRegistry = input.includeHostingProviders === false ? {
        ...runtimeRegistry,
        contributes: { ...runtimeRegistry.contributes, scmHostingProviders: [] },
        scmHostingProvidersById: new Map<never, never>(),
    } : runtimeRegistry;
    return Object.freeze([...createPluginScmBackendsFromRuntimeRegistry(
        localRuntimeRegistry,
        input.includeHostingProviders !== false && input.ensureHostingProvidersActivated
            ? { ensureHostingProvidersActivated: input.ensureHostingProvidersActivated }
            : undefined,
    )]);
}

export async function activateScmRuntimeContributionsOnDemand(
    runtimeRegistry: ScmBackendPluginRuntimeRegistry & Pick<
        ResolvedExecutablePluginRuntimeRegistry,
        'activateContributionsOnDemand'
    >,
    includeHostingProviders = true,
    options?: Readonly<{ cwd?: string }>,
): Promise<void> {
    const deferHostingProviders = options?.cwd !== undefined;
    if (includeHostingProviders && !deferHostingProviders) {
        await activateScmHostingProviderContributionsOnDemand(runtimeRegistry);
    }

    const detectedKinds = options?.cwd !== undefined
        ? await detectCandidateScmBackendKindsForCwd(options.cwd, runtimeRegistry)
        : null;
    const backendDemands = (runtimeRegistry.contributes.scmBackends ?? []).flatMap((contribution) => {
        if (!contribution.pluginId) return [];
        if (detectedKinds !== null) {
            const markerKind = readBuiltInMarkerBackendKind(contribution.definition);
            if (markerKind !== null && !detectedKinds.has(markerKind)) return [];
        }
        return [{
            pluginId: contribution.pluginId,
            family: 'scmBackends' as const,
            localId: contribution.definition.id,
        }];
    });
    if (backendDemands.length > 0) {
        await runtimeRegistry.activateContributionsOnDemand(backendDemands);
    }
}

export async function resolveDefaultScmBackendRegistry(input: Readonly<{
    pluginRuntimeRegistry: ScmBackendPluginRuntimeRegistry & Pick<
        ResolvedExecutablePluginRuntimeRegistry,
        'activateContributionsOnDemand'
    >;
    /** Omit optional forge activation and deployment discovery for local-only reads. */
    includeHostingProviders?: boolean;
    /** Narrow local backend activation to markers present on disk and defer hosting providers until needed. */
    cwd?: string;
}>): Promise<ScmBackendRegistry> {
    await activateScmRuntimeContributionsOnDemand(
        input.pluginRuntimeRegistry,
        input.includeHostingProviders,
        input.cwd !== undefined ? { cwd: input.cwd } : undefined,
    );
    let hostingActivationPromise: Promise<void> | null = null;
    const ensureHostingProvidersActivated = input.cwd !== undefined && input.includeHostingProviders !== false
        ? () => {
            if (!hostingActivationPromise) {
                hostingActivationPromise = activateScmHostingProviderContributionsOnDemand(
                    input.pluginRuntimeRegistry,
                ).catch((error) => {
                    hostingActivationPromise = null;
                    throw error;
                });
            }
            return hostingActivationPromise;
        }
        : undefined;
    return createScmBackendRegistry(await createScmBackendCatalogWithPlugins({
        pluginRuntimeRegistry: input.pluginRuntimeRegistry,
        includeHostingProviders: input.includeHostingProviders,
        ensureHostingProvidersActivated,
    }));
}

export async function runWithScmBackendRegistryLease<T>(
    registry: ScmBackendRegistry | undefined,
    run: (registry: ScmBackendRegistry) => Promise<T>,
    input?: Readonly<{ happyHomeDir?: string; includeHostingProviders?: boolean; cwd?: string }>,
): Promise<T> {
    if (registry) {
        return await run(registry);
    }

    const lease = await acquireAuthoritativePluginRuntimeRegistryLease({
        happyHomeDir: input?.happyHomeDir,
    });
    try {
        const resolvedRegistry = await resolveDefaultScmBackendRegistry({
            pluginRuntimeRegistry: lease.registry,
            includeHostingProviders: input?.includeHostingProviders,
            ...(input?.cwd !== undefined ? { cwd: input.cwd } : {}),
        });
        return await run(resolvedRegistry);
    } finally {
        await lease.release();
    }
}
