import { compareCodeUnits } from '@/utils/strings/compareCodeUnits';
import { arePluginMachineExecutionOriginsEqual, getPluginMachineExecutionOriginRef, type PluginMachineExecutionOriginV1 } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { buildQualifiedPluginContributionKey, createPluginContributionIdentity } from '@happier-dev/protocol/plugins/contribution-identity';
import type { PluginProjectedDragSourceEntryV1, PluginProjectedDropTargetEntryV1 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { PluginContributionClientPlatform } from '@happier-dev/protocol/plugins/contributions/catalog';
import type { PluginProjectedWorkItemsEntryV1 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { VoiceProviderContribution } from '@happier-dev/protocol/plugins/contributions/voice';
import type {
    PluginUiArtifactsManifestEntryV2,
    PluginUiArtifactDigestV1,
} from '@happier-dev/protocol/plugins/ui';

import type { PluginReactNativeExecutableModuleReference } from './loader';
import { readDaemonPluginUiArtifactByteIdentity, readPluginUiArtifactGraph } from '@/sync/domains/plugins/ui/artifactIdentityRead';
import { arePluginUiExecutableAuthoritiesEqual, readPluginUiAccountExecutableOrigin } from './executableModuleHost';
import {
    getPluginUiClientExecutableTargetAddressKey,
    type PluginUiClientExecutableActivation,
    type PluginUiClientExecutableTarget,
} from './clientExecutableContributions';
import {
    accountClientArtifactBundleId,
    isPluginProjectedActionExecutable,
    type PluginUiProjectionModel,
} from '@/sync/domains/plugins/ui/projection';
import {
    readPluginUiContributionOrigin,
    type PluginUiContributionOriginV1,
} from '@/sync/domains/plugins/ui/projectionUnion';
import { readPluginUiProjectionEntryOrPackageExecutionOrigin } from '@/sync/domains/plugins/ui/projectionOrigins';
import type { PluginReactNativeBundleCacheIdentity } from '@/sync/domains/plugins/ui/reactNativeRuntime';

type UnknownRecord = Readonly<Record<string, unknown>>;
type ProjectedConversationVoiceProvider = Extract<VoiceProviderContribution, Readonly<{ kind: 'conversation' }>>;

/**
 * A machine-scoped projection is already current at the direct currentness
 * owner. App unions carry the same fact on each contribution instead. These
 * are two input forms of one projection owner, not a local fallback.
 */
export type PluginUiClientExecutableProjectionSource = Readonly<{
    projection: PluginUiProjectionModel;
    directMachineAuthority?: Readonly<{
        machineId: string;
        serverId: string | null;
    }>;
}>;

type ClientExecutableProjectionFacts = Pick<PluginUiProjectionModel,
    'generation' | 'installedPackagesById' | 'reactNativeBundlesById' | 'actionsById' | 'resourcesById'
    | 'connectedAccountDescriptorsById' | 'accountProviderParsersById' | 'dragSourcesById' | 'dropTargetsById' | 'workItemsById' | 'voiceProvidersById'>;
type ExecutableProjectionSource = Omit<PluginUiClientExecutableProjectionSource, 'projection'> & Readonly<{
    projection: ClientExecutableProjectionFacts;
}>;

/** Presentation changes do not replace the inputs which admit executable targets. */
export function readPluginUiClientExecutableProjectionFacts(projection: PluginUiProjectionModel): ClientExecutableProjectionFacts {
    return {
        generation: projection.generation,
        installedPackagesById: projection.installedPackagesById,
        reactNativeBundlesById: projection.reactNativeBundlesById,
        actionsById: projection.actionsById,
        resourcesById: projection.resourcesById,
        connectedAccountDescriptorsById: projection.connectedAccountDescriptorsById,
        accountProviderParsersById: projection.accountProviderParsersById,
        dragSourcesById: projection.dragSourcesById,
        dropTargetsById: projection.dropTargetsById,
        workItemsById: projection.workItemsById,
        voiceProvidersById: projection.voiceProvidersById,
    };
}

export type PluginUiClientExecutableArtifactAnchor =
    | Readonly<{
        artifactOwnerKind: 'clientContribution';
        clientContribution: Readonly<{
            family: 'actions';
            action: Readonly<{
                pluginId: string;
                localId: string;
            }>;
        }>;
    }>
    | Readonly<{
        artifactOwnerKind: 'clientContribution';
        clientContribution: Readonly<{ family: 'resources' | 'connectedAccountDescriptors' | 'providers' | 'dragSources' | 'dropTargets' | 'workItems'; contribution: Readonly<{ pluginId: string; localId: string }> }>;
    }>
    | Readonly<{
        artifactOwnerKind: 'voiceProvider';
    }>;

/** Raw Voice facts retained only for the Voice-derived registration scope. */
export type PluginUiProjectedClientExecutableVoiceProvider = Readonly<{
    entry: PluginUiProjectionModel['voiceProvidersById'][string];
    declaration: ProjectedConversationVoiceProvider;
    cacheIdentity: PluginReactNativeBundleCacheIdentity;
}>;

/**
 * One fully normalized installed target. Projection owns all target/origin,
 * Artifact, cache, and family grouping decisions before activation sees it.
 */
export type PluginUiProjectedClientExecutableTarget = Readonly<{
    pluginId: string;
    occurrenceId: string;
    hostUiApiRange: string;
    pluginVersion?: string;
    immutableGenerationId?: string;
    actions: readonly PluginUiProjectionModel['actionsById'][string][];
    voiceProviders: readonly PluginUiProjectedClientExecutableVoiceProvider[];
    contributes: Readonly<Record<string, unknown>>;
    target: PluginUiClientExecutableTarget;
    /**
     * The materialization that owns effects, when the plugin has one. A
     * bundled or development plugin has none; `authority` (the projecting
     * daemon's transport) is then its only route, exactly as for bytes.
     */
    executionOrigin: PluginMachineExecutionOriginV1 | null;
    authority: PluginUiClientExecutableActivation['authority'];
    artifactGraph: PluginUiArtifactsManifestEntryV2;
    cacheIdentity: PluginReactNativeBundleCacheIdentity;
    moduleReference: PluginReactNativeExecutableModuleReference;
    artifactAnchor: PluginUiClientExecutableArtifactAnchor;
    artifactSelectionOwner?: 'accountRelease' | 'daemonProjection';
    consumerDemandKeys?: readonly string[];
}>;

type ProjectedExecutableOrigin = Readonly<{
    executionOrigin: PluginMachineExecutionOriginV1 | null;
    authority: PluginUiClientExecutableActivation['authority'];
}>;

type ResolvedProjectedClientExecutableContribution = Readonly<{
    family: 'actions' | 'resources' | 'connectedAccountDescriptors' | 'providers' | 'voiceProviders' | 'dragSources' | 'dropTargets' | 'workItems';
    localId: string;
    pluginId: string;
    occurrenceId: string;
    pluginVersion?: string;
    immutableGenerationId?: string;
    target: PluginUiClientExecutableTarget;
    /**
     * The materialization that owns effects, when the plugin has one. A
     * bundled or development plugin has none; `authority` (the projecting
     * daemon's transport) is then its only route, exactly as for bytes.
     */
    executionOrigin: PluginMachineExecutionOriginV1 | null;
    authority: PluginUiClientExecutableActivation['authority'];
    artifactGraph: PluginUiArtifactsManifestEntryV2;
    cacheIdentity: PluginReactNativeBundleCacheIdentity;
    moduleReference: PluginReactNativeExecutableModuleReference;
    artifactAnchor: PluginUiClientExecutableArtifactAnchor;
    artifactSelectionOwner?: 'accountRelease' | 'daemonProjection';
    action?: PluginUiProjectionModel['actionsById'][string];
    resource?: PluginUiProjectionModel['resourcesById'][string];
    connectedAccountDescriptor?: NonNullable<PluginUiProjectionModel['connectedAccountDescriptorsById']>[string];
    accountProviderParser?: NonNullable<PluginUiProjectionModel['accountProviderParsersById']>[string];
    entityDeclaration?: PluginProjectedDragSourceEntryV1['definition'] | PluginProjectedDropTargetEntryV1['definition'] | PluginProjectedWorkItemsEntryV1['definition'];
    voiceProvider?: PluginUiProjectedClientExecutableVoiceProvider;
}>;

type ProjectedClientExecutableTargetGroup = {
    first: ResolvedProjectedClientExecutableContribution;
    technicalKey: string;
    contributions: ResolvedProjectedClientExecutableContribution[];
    conflict: boolean;
};

function asRecord(value: unknown): UnknownRecord | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as UnknownRecord
        : null;
}

function isCurrentUnionOrigin(
    origin: PluginUiContributionOriginV1 | null,
): origin is PluginUiContributionOriginV1 {
    return origin !== null
        && origin.phase === 'current'
        && origin.interactionEnabled
        // The projecting daemon is the route. A materialization, when the
        // plugin has one, must live on that same machine.
        && (origin.executionOrigin === null
            || getPluginMachineExecutionOriginRef(origin.executionOrigin).machineId === origin.machineId);
}

/** A materialization, when present, must belong to the plugin it serves. */
function originServesPlugin(origin: ProjectedExecutableOrigin, pluginId: string): boolean {
    return origin.executionOrigin === null
        || getPluginMachineExecutionOriginRef(origin.executionOrigin).pluginId === pluginId;
}

function readCurrentProjectedExecutableOrigin(input: Readonly<{
    entry: unknown;
    source: ExecutableProjectionSource;
}>): ProjectedExecutableOrigin | null {
    if (asRecord(input.entry)?.hostAccountOrigin !== undefined) {
        const account = readPluginUiAccountExecutableOrigin(input.entry);
        return account ? { executionOrigin: null,
            authority: Object.freeze({ kind: 'account' as const, serverId: account.serverId,
                accountId: account.accountId, custodyId: account.custodyId }) } : null;
    }
    const directMachineAuthority = input.source.directMachineAuthority;
    if (!directMachineAuthority) {
        const unionOrigin = readPluginUiContributionOrigin(input.entry);
        if (!isCurrentUnionOrigin(unionOrigin)) return null;
        return {
            executionOrigin: unionOrigin.executionOrigin,
            authority: Object.freeze({
                serverId: unionOrigin.serverId,
                machineId: unionOrigin.machineId,
            }),
        };
    }

    const executionOrigin = readPluginUiProjectionEntryOrPackageExecutionOrigin(input.source.projection, input.entry);
    if (
        input.source.projection.generation === null
        || (executionOrigin !== null
            && getPluginMachineExecutionOriginRef(executionOrigin).machineId !== directMachineAuthority.machineId)
    ) {
        return null;
    }
    return {
        executionOrigin,
        authority: Object.freeze({
            serverId: directMachineAuthority.serverId,
            machineId: directMachineAuthority.machineId,
        }),
    };
}

function areProjectedExecutableOriginsEqual(
    left: ProjectedExecutableOrigin,
    right: ProjectedExecutableOrigin,
): boolean {
    return arePluginUiExecutableAuthoritiesEqual(left.authority, right.authority)
        && (left.executionOrigin === null || right.executionOrigin === null
            ? left.executionOrigin === right.executionOrigin
            : arePluginMachineExecutionOriginsEqual(left.executionOrigin, right.executionOrigin));
}

function readRuntimeFacts(bundle: UnknownRecord): Readonly<{
    state: string | null;
    source: string | null;
    artifactDigest: PluginUiArtifactDigestV1 | null;
}> {
    const runtime = asRecord(bundle.runtime);
    const decision = asRecord(runtime?.decision);
    const loadPolicy = asRecord(runtime?.loadPolicy);
    const identity = readDaemonPluginUiArtifactByteIdentity(runtime?.cacheIdentity);
    return {
        state: typeof decision?.state === 'string' ? decision.state : null,
        source: typeof loadPolicy?.source === 'string' ? loadPolicy.source : null,
        artifactDigest: identity === null ? null : identity.artifactDigest,
    };
}

function readModuleReference(input: Readonly<{
    pluginId: string;
    artifactId: string;
    target: PluginUiClientExecutableTarget;
    artifactGraph: PluginUiArtifactsManifestEntryV2;
}>): PluginReactNativeExecutableModuleReference | null {
    return input.artifactGraph.tier === 'reactNative'
        && input.artifactGraph.artifactId === input.artifactId
        && input.artifactGraph.executable.exports.includes(input.target.exportName)
        ? Object.freeze({ exportName: input.target.exportName })
        : null;
}

function readExecutablePluginVersion(
    projection: ClientExecutableProjectionFacts,
    bundle: PluginUiProjectionModel['reactNativeBundlesById'][string],
): string | undefined {
    // The admitted bundle carries its producer's version. The merged catalog
    // can show a different installation of the same plugin on a Machine.
    const version = bundle.pluginVersion ?? projection.installedPackagesById[bundle.pluginId]?.version;
    return typeof version === 'string' && version.trim().length > 0 ? version : undefined;
}

/**
 * Equivalent target names share executable evaluation only when their byte and
 * ABI identities agree. Plugin/package occurrences select physical activation
 * lifetimes; they are deliberately absent from this byte-sharing key.
 */
function targetTechnicalKey(candidate: ResolvedProjectedClientExecutableContribution): string {
    return [
        candidate.cacheIdentity.artifactDigest,
        candidate.moduleReference.exportName,
        candidate.cacheIdentity.platform,
        candidate.artifactGraph.hostUiApiRange,
    ].join('\u0000');
}

function readActionCandidate(input: Readonly<{
    action: PluginUiProjectionModel['actionsById'][string];
    source: ExecutableProjectionSource;
    platform: PluginContributionClientPlatform;
}>): ResolvedProjectedClientExecutableContribution | null {
    const { action } = input;
    if (!isPluginProjectedActionExecutable(action) || action.execution.target === 'daemon') return null;
    if (action.execution.target === 'client' && !action.execution.platforms.includes(input.platform)) return null;
    return readClientContributionCandidate({ ...input, family: 'actions', entry: action, localId: action.id,
        contributionId: action.id, client: action.execution.target === 'account' ? action.execution.account : action.execution.client, action });
}

type CachedSourceExtraction = Readonly<{
    baseCandidates: readonly ResolvedProjectedClientExecutableContribution[];
    consumerCandidates: readonly ResolvedProjectedClientExecutableContribution[];
    actionCandidates: readonly ResolvedProjectedClientExecutableContribution[];
    voiceCandidates: readonly ResolvedProjectedClientExecutableContribution[];
}>;

type CachedSingleActionResolution = Readonly<{
    targets: readonly PluginUiProjectedClientExecutableTarget[];
    targetByActionKey: ReadonlyMap<string, PluginUiProjectedClientExecutableTarget>;
}>;

const sourceExtractionCache = new WeakMap<object, Map<string, CachedSourceExtraction>>();
const singleActionResolutionCache = new WeakMap<object, Map<string, CachedSingleActionResolution>>();

function isFrozenOrAbsent(map: unknown): boolean {
    return map === undefined || map === null || (typeof map === 'object' && Object.isFrozen(map));
}

function isProjectionImmutableForExecutableCache(projection: ClientExecutableProjectionFacts): boolean {
    return Object.isFrozen(projection)
        && isFrozenOrAbsent(projection.installedPackagesById)
        && isFrozenOrAbsent(projection.reactNativeBundlesById)
        && isFrozenOrAbsent(projection.actionsById)
        && isFrozenOrAbsent(projection.resourcesById)
        && isFrozenOrAbsent(projection.connectedAccountDescriptorsById)
        && isFrozenOrAbsent(projection.accountProviderParsersById)
        && isFrozenOrAbsent(projection.dragSourcesById)
        && isFrozenOrAbsent(projection.dropTargetsById)
        && isFrozenOrAbsent(projection.workItemsById)
        && isFrozenOrAbsent(projection.voiceProvidersById);
}

function sourceCacheKey(source: ExecutableProjectionSource, platform: PluginContributionClientPlatform): string {
    const auth = source.directMachineAuthority;
    return auth ? `${platform}\u0000${auth.serverId ?? ''}\u0000${auth.machineId}` : platform;
}

function extractSourceCandidates(
    source: ExecutableProjectionSource,
    platform: PluginContributionClientPlatform,
    includeNonActions: boolean,
    includeActions: boolean,
    includeVoice: boolean,
): CachedSourceExtraction {
    const immutable = isProjectionImmutableForExecutableCache(source.projection);
    const cacheKey = immutable ? sourceCacheKey(source, platform) : '';
    if (immutable) {
        const byKey = sourceExtractionCache.get(source.projection);
        const cached = byKey?.get(cacheKey);
        if (cached) return cached;
    }
    const baseCandidates: ResolvedProjectedClientExecutableContribution[] = [];
    const consumerCandidates: ResolvedProjectedClientExecutableContribution[] = [];
    const actionCandidates: ResolvedProjectedClientExecutableContribution[] = [];
    const voiceCandidates: ResolvedProjectedClientExecutableContribution[] = [];

    const shouldExtractAll = immutable;
    const projection = source.projection;

    if (shouldExtractAll || includeNonActions) {
        const descriptors = projection.connectedAccountDescriptorsById;
        if (descriptors) {
            for (const key in descriptors) {
                if (!Object.hasOwn(descriptors, key)) continue;
                const descriptor = descriptors[key]!;
                const client = descriptor.definition.authentication.account;
                if (!client) continue;
                const candidate = readClientContributionCandidate({ family: 'connectedAccountDescriptors', entry: descriptor,
                    localId: descriptor.id, contributionId: `connectedAccountDescriptors/${descriptor.id}`, client,
                    connectedAccountDescriptor: descriptor, source, platform });
                if (candidate) baseCandidates.push(candidate);
            }
        }
        const providers = projection.accountProviderParsersById;
        if (providers) {
            for (const key in providers) {
                if (!Object.hasOwn(providers, key)) continue;
                const provider = providers[key]!;
                const client = provider.definition.accountParsers;
                if (!client) continue;
                const candidate = readClientContributionCandidate({ family: 'providers', entry: provider,
                    localId: provider.id, contributionId: `providers/${provider.id}`, client,
                    accountProviderParser: provider, source, platform });
                if (candidate) baseCandidates.push(candidate);
            }
        }
        const resources = projection.resourcesById;
        for (const key in resources) {
            if (!Object.hasOwn(resources, key)) continue;
            const resource = resources[key]!;
            if (resource.execution?.target !== 'account') continue;
            const candidate = readClientContributionCandidate({ family: 'resources', entry: resource,
                localId: resource.id, contributionId: `resources/${resource.id}`, client: resource.execution.account,
                resource, source, platform });
            if (candidate) baseCandidates.push(candidate);
        }
        for (const family of ['dragSources', 'dropTargets', 'workItems'] as const) {
            const entries = family === 'dragSources' ? projection.dragSourcesById
                : family === 'workItems' ? projection.workItemsById : projection.dropTargetsById;
            if (!entries) continue;
            for (const key in entries) {
                if (!Object.hasOwn(entries, key)) continue;
                const entry = entries[key]!;
                if (!entry.definition.platforms.includes(platform)) continue;
                const candidate = readClientContributionCandidate({ family, entry, localId: entry.definition.id,
                    contributionId: `${family}/${entry.definition.id}`, client: entry.definition.client,
                    entityDeclaration: entry.definition, source, platform });
                if (candidate) consumerCandidates.push(candidate);
            }
        }
    }

    if (shouldExtractAll || includeActions) {
        const actions = projection.actionsById;
        for (const key in actions) {
            if (!Object.hasOwn(actions, key)) continue;
            const action = actions[key]!;
            const candidate = readActionCandidate({ action, source, platform });
            if (candidate) actionCandidates.push(candidate);
        }
    }

    if (shouldExtractAll || includeVoice) {
        const voiceProviders = projection.voiceProvidersById;
        for (const key in voiceProviders) {
            if (!Object.hasOwn(voiceProviders, key)) continue;
            const entry = voiceProviders[key]!;
            const candidate = readVoiceCandidate({ entry, source, platform });
            if (candidate) voiceCandidates.push(candidate);
        }
    }

    const extracted: CachedSourceExtraction = {
        baseCandidates,
        consumerCandidates,
        actionCandidates,
        voiceCandidates,
    };
    if (immutable) {
        let byKey = sourceExtractionCache.get(source.projection);
        if (!byKey) {
            byKey = new Map();
            sourceExtractionCache.set(source.projection, byKey);
        }
        byKey.set(cacheKey, extracted);
    }
    return extracted;
}

function resolveSingleActionProjectionCached(
    source: ExecutableProjectionSource,
    platform: PluginContributionClientPlatform,
): CachedSingleActionResolution {
    const immutable = isProjectionImmutableForExecutableCache(source.projection);
    const cacheKey = immutable ? sourceCacheKey(source, platform) : '';
    if (immutable) {
        const cached = singleActionResolutionCache.get(source.projection)?.get(cacheKey);
        if (cached) return cached;
    }
    const targets = resolveProjectedPluginUiClientExecutablesUncached({
        actionProjection: source,
        platform,
    });
    const targetByActionKey = new Map<string, PluginUiProjectedClientExecutableTarget>();
    for (let i = 0; i < targets.length; i += 1) {
        const target = targets[i]!;
        for (let j = 0; j < target.actions.length; j += 1) {
            const action = target.actions[j]!;
            targetByActionKey.set(`${action.pluginId}\u0000${action.id}`, target);
        }
    }
    const resolved: CachedSingleActionResolution = { targets, targetByActionKey };
    if (immutable) {
        let byKey = singleActionResolutionCache.get(source.projection);
        if (!byKey) {
            byKey = new Map();
            singleActionResolutionCache.set(source.projection, byKey);
        }
        byKey.set(cacheKey, resolved);
    }
    return resolved;
}

/** Pending admission applies only to the exact target this complete set will activate. */
export function isProjectedPluginUiClientActionTarget(input: Readonly<{
    action: PluginUiProjectionModel['actionsById'][string];
    source: ExecutableProjectionSource;
    platform: PluginContributionClientPlatform;
}>): boolean {
    const { action, source, platform } = input;
    if (!isPluginProjectedActionExecutable(action) || action.execution.target === 'daemon') return false;
    if (action.execution.target === 'client' && !action.execution.platforms.includes(platform)) return false;
    const { targetByActionKey } = resolveSingleActionProjectionCached(source, platform);
    const matched = targetByActionKey.get(`${action.pluginId}\u0000${action.id}`);
    if (!matched) return false;
    // Fast identity path: when the action is the exact entry admitted in this projection, its target already passed full admission.
    if (matched.actions.includes(action)) return true;
    const expected = readActionCandidate(input);
    if (!expected) return false;
    return matched.occurrenceId === expected.occurrenceId
        && getPluginUiClientExecutableTargetAddressKey(matched) === getPluginUiClientExecutableTargetAddressKey(expected)
        && matched.cacheIdentity.artifactDigest === expected.cacheIdentity.artifactDigest;
}

/** The same artifact/currentness admission serves every client callback family. */
function readClientContributionCandidate(input: Readonly<{
    family: 'actions' | 'resources' | 'connectedAccountDescriptors' | 'providers' | 'dragSources' | 'dropTargets' | 'workItems';
    entry: UnknownRecord & Readonly<{ pluginId: string; occurrenceId?: string; releaseContributionId?: string }>;
    localId: string;
    contributionId: string;
    client: Readonly<{ artifactId: string; exportName: string }>;
    source: ExecutableProjectionSource;
    platform: PluginContributionClientPlatform;
    action?: PluginUiProjectionModel['actionsById'][string];
    resource?: PluginUiProjectionModel['resourcesById'][string];
    connectedAccountDescriptor?: NonNullable<PluginUiProjectionModel['connectedAccountDescriptorsById']>[string];
    accountProviderParser?: NonNullable<PluginUiProjectionModel['accountProviderParsersById']>[string];
    entityDeclaration?: PluginProjectedDragSourceEntryV1['definition'] | PluginProjectedDropTargetEntryV1['definition'] | PluginProjectedWorkItemsEntryV1['definition'];
}>): ResolvedProjectedClientExecutableContribution | null {
    const { entry, localId, client } = input;
    const contributionId = entry.releaseContributionId ?? input.contributionId;
    if (!entry.occurrenceId) return null;
    const origin = readCurrentProjectedExecutableOrigin({ entry, source: input.source });
    if (!origin || !originServesPlugin(origin, entry.pluginId)) return null;
    const accountRealm = input.action?.execution.target === 'account' || input.resource?.execution?.target === 'account'
        || input.connectedAccountDescriptor !== undefined || input.accountProviderParser !== undefined;
    if ((accountRealm && !('kind' in origin.authority))
        || ('kind' in origin.authority && entry.occurrenceId !== origin.authority.custodyId)) return null;
    const { reactNativeBundlesById } = input.source.projection;
    const bundleId = `reactNativeBundle:${entry.pluginId}:${contributionId}`;
    const bundle = reactNativeBundlesById[accountClientArtifactBundleId(bundleId, client.artifactId)] ?? reactNativeBundlesById[bundleId];
    if (
        !bundle
        || bundle.pluginId !== entry.pluginId
        || bundle.contributionId !== contributionId
        || bundle.generatedOwnerKind !== 'clientContribution'
    ) {
        return null;
    }
    const bundleOrigin = readCurrentProjectedExecutableOrigin({ entry: bundle, source: input.source });
    if (!bundleOrigin || !areProjectedExecutableOriginsEqual(origin, bundleOrigin)) return null;

    const artifactGraph = readPluginUiArtifactGraph(bundle.artifactGraph);
    const runtime = readRuntimeFacts(bundle);
    const cacheIdentity: PluginReactNativeBundleCacheIdentity | null = runtime.artifactDigest
        ? Object.freeze({
            pluginId: entry.pluginId,
            contributionId,
            artifactId: client.artifactId,
            artifactDigest: runtime.artifactDigest,
            platform: input.platform,
        })
        : null;
    if (
        artifactGraph === null
        || runtime.state !== 'load'
        || runtime.source !== 'installedArtifact'
        || cacheIdentity === null
        || artifactGraph.tier !== 'reactNative'
        || artifactGraph.artifactId !== client.artifactId
        || cacheIdentity.pluginId !== entry.pluginId
        || cacheIdentity.contributionId !== contributionId
        || cacheIdentity.artifactDigest !== artifactGraph.digest
        || cacheIdentity.platform !== input.platform
        || (bundle.artifactSelectionOwner !== undefined
            && bundle.artifactSelectionOwner !== 'accountRelease'
            && bundle.artifactSelectionOwner !== 'daemonProjection')
    ) {
        return null;
    }
    const target = Object.freeze({
        ...(accountRealm ? { realm: 'account' as const } : {}),
        artifactId: client.artifactId,
        exportName: client.exportName,
        platform: input.platform,
    });
    const moduleReference = readModuleReference({
        pluginId: entry.pluginId,
        artifactId: client.artifactId,
        target,
        artifactGraph,
    });
    if (!moduleReference) return null;

    const artifactAnchor: PluginUiClientExecutableArtifactAnchor = input.family === 'actions'
        ? Object.freeze({
            artifactOwnerKind: 'clientContribution',
            clientContribution: Object.freeze({ family: 'actions', action: Object.freeze({ pluginId: entry.pluginId, localId }) }),
        })
        : Object.freeze({
            artifactOwnerKind: 'clientContribution',
            clientContribution: Object.freeze({ family: input.family, contribution: Object.freeze({ pluginId: entry.pluginId, localId }) }),
        });
    const pluginVersion = readExecutablePluginVersion(input.source.projection, bundle);

    return {
        family: input.family,
        localId,
        pluginId: entry.pluginId,
        occurrenceId: entry.occurrenceId,
        immutableGenerationId: input.source.projection.installedPackagesById[entry.pluginId]?.immutableGenerationId,
        ...(pluginVersion === undefined ? {} : { pluginVersion }),
        target,
        executionOrigin: origin.executionOrigin,
        authority: origin.authority,
        artifactGraph,
        cacheIdentity,
        moduleReference,
        artifactAnchor,
        ...(bundle.artifactSelectionOwner
            ? { artifactSelectionOwner: bundle.artifactSelectionOwner }
            : {}),
        ...(input.action ? { action: input.action } : {}),
        ...(input.resource ? { resource: input.resource } : {}),
        ...(input.connectedAccountDescriptor ? { connectedAccountDescriptor: input.connectedAccountDescriptor } : {}),
        ...(input.accountProviderParser ? { accountProviderParser: input.accountProviderParser } : {}),
        ...(input.entityDeclaration ? { entityDeclaration: input.entityDeclaration } : {}),
    };
}

function readVoiceCandidate(input: Readonly<{
    entry: PluginUiProjectionModel['voiceProvidersById'][string];
    source: ExecutableProjectionSource;
    platform: PluginContributionClientPlatform;
}>): ResolvedProjectedClientExecutableContribution | null {
    const { entry } = input;
    const declaration = entry.definition;
    const occurrenceId = typeof entry.occurrenceId === 'string' && entry.occurrenceId.trim().length > 0
        ? entry.occurrenceId
        : null;
    if (
        declaration.kind !== 'conversation'
        || !declaration.platforms.includes(input.platform)
        || occurrenceId === null
    ) return null;
    const expectedId = buildQualifiedPluginContributionKey(createPluginContributionIdentity({
        pluginId: entry.pluginId,
        localId: declaration.id,
    }));
    if (entry.id !== expectedId || entry.contributionKey !== expectedId) return null;

    const origin = readCurrentProjectedExecutableOrigin({ entry, source: input.source });
    if (!origin || !originServesPlugin(origin, entry.pluginId)) return null;
    const bundle = input.source.projection.reactNativeBundlesById[
        `reactNativeBundle:${entry.pluginId}:${declaration.id}`
    ];
    if (
        !bundle
        || bundle.pluginId !== entry.pluginId
        || bundle.contributionId !== declaration.id
        || bundle.generatedOwnerKind !== 'voiceProvider'
    ) {
        return null;
    }
    const bundleOrigin = readCurrentProjectedExecutableOrigin({ entry: bundle, source: input.source });
    if (!bundleOrigin || !areProjectedExecutableOriginsEqual(origin, bundleOrigin)) return null;

    const artifactGraph = readPluginUiArtifactGraph(bundle.artifactGraph);
    const runtime = readRuntimeFacts(bundle);
    const cacheIdentity: PluginReactNativeBundleCacheIdentity | null = runtime.artifactDigest
        ? Object.freeze({
            pluginId: entry.pluginId,
            contributionId: declaration.id,
            artifactId: declaration.client.artifactId,
            artifactDigest: runtime.artifactDigest,
            platform: input.platform,
        })
        : null;
    if (
        artifactGraph === null
        || runtime.state !== 'load'
        || runtime.source !== 'installedArtifact'
        || cacheIdentity === null
        || artifactGraph.tier !== 'reactNative'
        || artifactGraph.artifactId !== declaration.client.artifactId
        || cacheIdentity.pluginId !== entry.pluginId
        || cacheIdentity.contributionId !== declaration.id
        || cacheIdentity.artifactDigest !== artifactGraph.digest
        || cacheIdentity.platform !== input.platform
        || (bundle.artifactSelectionOwner !== undefined
            && bundle.artifactSelectionOwner !== 'accountRelease'
            && bundle.artifactSelectionOwner !== 'daemonProjection')
    ) {
        return null;
    }
    const target = Object.freeze({
        artifactId: declaration.client.artifactId,
        exportName: declaration.client.exportName,
        platform: input.platform,
    });
    const moduleReference = readModuleReference({
        pluginId: entry.pluginId,
        artifactId: declaration.client.artifactId,
        target,
        artifactGraph,
    });
    if (!moduleReference) return null;
    const pluginVersion = readExecutablePluginVersion(input.source.projection, bundle);

    return {
        family: 'voiceProviders',
        localId: declaration.id,
        pluginId: entry.pluginId,
        occurrenceId,
        immutableGenerationId: input.source.projection.installedPackagesById[entry.pluginId]?.immutableGenerationId,
        ...(pluginVersion === undefined ? {} : { pluginVersion }),
        target,
        executionOrigin: origin.executionOrigin,
        authority: origin.authority,
        artifactGraph,
        cacheIdentity,
        moduleReference,
        artifactAnchor: Object.freeze({ artifactOwnerKind: 'voiceProvider' as const }),
        ...(bundle.artifactSelectionOwner
            ? { artifactSelectionOwner: bundle.artifactSelectionOwner }
            : {}),
        voiceProvider: Object.freeze({ entry, declaration, cacheIdentity }),
    };
}

function candidateSortKey(candidate: ResolvedProjectedClientExecutableContribution): string {
    return `${candidate.pluginId}\u0000${candidate.family}\u0000${candidate.localId}`;
}

/**
 * Resolves all installed external client executable families into one exact
 * target set. Voice-only targets intentionally reach this same projection;
 * app-bundled origin-less Voice keeps its separate approved bridge.
 */
export function resolveProjectedPluginUiClientExecutables(input: Readonly<{
    actionProjection?: ExecutableProjectionSource | null;
    /** Exact admitted Actions of live mounts, not ambient discovery. */
    mountedActionProjections?: readonly ExecutableProjectionSource[];
    voiceProjection?: ExecutableProjectionSource | null;
    voiceProviderIds?: ReadonlySet<string>;
    consumerDemand?: ReadonlySet<string>;
    platform: PluginContributionClientPlatform;
}>): readonly PluginUiProjectedClientExecutableTarget[] {
    if (
        input.actionProjection
        && (!input.mountedActionProjections || input.mountedActionProjections.length === 0)
        && !input.voiceProjection
        && (!input.consumerDemand || input.consumerDemand.size === 0)
    ) {
        return resolveSingleActionProjectionCached(input.actionProjection, input.platform).targets;
    }
    return resolveProjectedPluginUiClientExecutablesUncached(input);
}

function resolveProjectedPluginUiClientExecutablesUncached(input: Readonly<{
    actionProjection?: ExecutableProjectionSource | null;
    mountedActionProjections?: readonly ExecutableProjectionSource[];
    voiceProjection?: ExecutableProjectionSource | null;
    voiceProviderIds?: ReadonlySet<string>;
    consumerDemand?: ReadonlySet<string>;
    platform: PluginContributionClientPlatform;
}>): readonly PluginUiProjectedClientExecutableTarget[] {
    const candidates: ResolvedProjectedClientExecutableContribution[] = [];
    let consumerCandidates: readonly ResolvedProjectedClientExecutableContribution[] = [];
    if (input.actionProjection) {
        const extracted = extractSourceCandidates(input.actionProjection, input.platform, true, true, false);
        for (let i = 0; i < extracted.baseCandidates.length; i += 1) candidates.push(extracted.baseCandidates[i]!);
        for (let i = 0; i < extracted.actionCandidates.length; i += 1) candidates.push(extracted.actionCandidates[i]!);
        consumerCandidates = extracted.consumerCandidates;
    }
    const mounted = input.mountedActionProjections;
    if (mounted) {
        for (let s = 0; s < mounted.length; s += 1) {
            const extracted = extractSourceCandidates(mounted[s]!, input.platform, false, true, false);
            for (let i = 0; i < extracted.actionCandidates.length; i += 1) candidates.push(extracted.actionCandidates[i]!);
        }
    }
    const consumerDemandKey = (candidate: ResolvedProjectedClientExecutableContribution) =>
        `${candidate.family}/${candidate.pluginId}/${candidate.localId}`;
    const { consumerDemand } = input;
    const demandedConsumers: ResolvedProjectedClientExecutableContribution[] = [];
    if (consumerCandidates.length > 0 && consumerDemand?.size) {
        for (let i = 0; i < consumerCandidates.length; i += 1) {
            const candidate = consumerCandidates[i]!;
            if (consumerDemand.has(consumerDemandKey(candidate))) {
                demandedConsumers.push(candidate);
            }
        }
    }
    if (input.voiceProjection) {
        const voiceCandidates = extractSourceCandidates(input.voiceProjection, input.platform, false, false, true).voiceCandidates;
        if (voiceCandidates.length > 0) {
            // Demand is for an executable target. Its public activate(api) registers
            // every co-declared leaf, including Voice alongside an already demanded
            // Action. Keep that one transaction's complete rights without demanding
            // any additional Voice-only module.
            const demandedTargets = new Set<string>();
            for (let i = 0; i < candidates.length; i += 1) demandedTargets.add(getPluginUiClientExecutableTargetAddressKey(candidates[i]!));
            for (let i = 0; i < demandedConsumers.length; i += 1) demandedTargets.add(getPluginUiClientExecutableTargetAddressKey(demandedConsumers[i]!));
            if (input.voiceProviderIds && input.voiceProviderIds.size > 0) {
                for (let i = 0; i < voiceCandidates.length; i += 1) {
                    const candidate = voiceCandidates[i]!;
                    if (candidate.voiceProvider && input.voiceProviderIds.has(candidate.voiceProvider.entry.id)) {
                        demandedTargets.add(getPluginUiClientExecutableTargetAddressKey(candidate));
                    }
                }
            }
            for (let i = 0; i < voiceCandidates.length; i += 1) {
                const candidate = voiceCandidates[i]!;
                if (demandedTargets.has(getPluginUiClientExecutableTargetAddressKey(candidate))) {
                    candidates.push(candidate);
                }
            }
        }
    }

    if (consumerCandidates.length > 0) {
        const demandedTargets = new Set<string>();
        for (let i = 0; i < candidates.length; i += 1) demandedTargets.add(getPluginUiClientExecutableTargetAddressKey(candidates[i]!));
        for (let i = 0; i < demandedConsumers.length; i += 1) demandedTargets.add(getPluginUiClientExecutableTargetAddressKey(demandedConsumers[i]!));
        if (demandedTargets.size > 0) {
            for (let i = 0; i < consumerCandidates.length; i += 1) {
                const candidate = consumerCandidates[i]!;
                if (demandedTargets.has(getPluginUiClientExecutableTargetAddressKey(candidate))) {
                    candidates.push(candidate);
                }
            }
        }
    }

    const grouped = new Map<string, ProjectedClientExecutableTargetGroup>();
    for (const candidate of candidates.sort((left, right) => (
        compareCodeUnits(candidateSortKey(left), candidateSortKey(right))
    ))) {
        const groupKey = getPluginUiClientExecutableTargetAddressKey(candidate);
        const technicalKey = targetTechnicalKey(candidate);
        const existing = grouped.get(groupKey);
        if (!existing) {
            grouped.set(groupKey, {
                first: candidate,
                technicalKey,
                contributions: [candidate],
                conflict: false,
            });
            continue;
        }
        existing.contributions.push(candidate);
        if (
            existing.technicalKey !== technicalKey
            || existing.first.occurrenceId !== candidate.occurrenceId
        ) {
            // A declared target name never permits mixing distinct bytes or
            // physical plugin occurrences into one activate(api) transaction.
            existing.conflict = true;
        }
    }

    return Object.freeze([...grouped.values()]
        .filter((group) => !group.conflict)
        .map((group) => {
            // Overlapping ambient/mounted sources grant one right, while the
            // target/bytes/occurrence conflict check above still fails closed.
            const contributions = [...new Map(group.contributions.map(candidate => [
                `${candidate.family}\u0000${candidate.localId}`, candidate,
            ])).values()];
            const actions = Object.freeze(contributions.flatMap((candidate) => (
                candidate.action ? [candidate.action] : []
            )));
            const voiceProviders = Object.freeze(contributions.flatMap((candidate) => (
                candidate.voiceProvider ? [candidate.voiceProvider] : []
            )));
            const contributes = Object.freeze({
                providers: Object.freeze(contributions.flatMap(candidate => candidate.accountProviderParser
                    ? [candidate.accountProviderParser.definition] : [])),
                connectedAccountDescriptors: Object.freeze(contributions.flatMap(candidate => candidate.connectedAccountDescriptor
                    ? [candidate.connectedAccountDescriptor.definition] : [])),
                resources: Object.freeze(contributions.flatMap(candidate => candidate.resource ? [{
                    id: candidate.resource.id, source: 'dynamic' as const, kind: candidate.resource.resourceKind,
                    contentType: candidate.resource.contentType, scope: candidate.resource.scope, execution: candidate.resource.execution,
                }] : [])),
                ...Object.fromEntries((['dragSources', 'dropTargets', 'workItems'] as const).map(family => [family,
                    Object.freeze(contributions.flatMap(candidate => candidate.family === family && candidate.entityDeclaration ? [candidate.entityDeclaration] : []))])),
                ...(actions.length > 0 ? { actions } : {}),
                ...(voiceProviders.length > 0
                    ? { voiceProviders: Object.freeze(voiceProviders.map((provider) => provider.declaration)) }
                    : {}),
            });
            const consumerDemandKeys = consumerDemand?.size
                ? contributions.map(consumerDemandKey).filter(key => consumerDemand.has(key))
                : [];
            const first = group.first;
            return Object.freeze({
                pluginId: first.pluginId,
                occurrenceId: first.occurrenceId,
                hostUiApiRange: first.artifactGraph.hostUiApiRange,
                ...(first.pluginVersion === undefined ? {} : { pluginVersion: first.pluginVersion }),
                ...(first.immutableGenerationId === undefined ? {} : { immutableGenerationId: first.immutableGenerationId }),
                actions,
                voiceProviders,
                contributes,
                target: first.target,
                executionOrigin: first.executionOrigin,
                authority: first.authority,
                artifactGraph: first.artifactGraph,
                cacheIdentity: first.cacheIdentity,
                moduleReference: first.moduleReference,
                artifactAnchor: first.artifactAnchor,
                ...(consumerDemandKeys.length > 0 ? { consumerDemandKeys: Object.freeze(consumerDemandKeys) } : {}),
                ...(first.artifactSelectionOwner
                    ? { artifactSelectionOwner: first.artifactSelectionOwner }
                    : {}),
            });
        })
        .sort((left, right) => (
            compareCodeUnits(
                getPluginUiClientExecutableTargetAddressKey(left),
                getPluginUiClientExecutableTargetAddressKey(right),
            )
        )));
}
