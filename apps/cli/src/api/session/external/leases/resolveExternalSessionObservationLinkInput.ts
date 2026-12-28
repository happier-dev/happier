import { ExternalAgentObservationResourceGroupingV1Schema } from '@happier-dev/protocol/sessions/external/externalAgentObservationV1';
import { PluginBackendExternalSessionSourceDeclarationV1Schema } from '@happier-dev/protocol/plugins/backendDefinitionV1';
import { readNonAuthoritativeLinkedExternalSessionV1FromMetadata } from '@happier-dev/protocol/sessions/external/linked-metadata';
import type { PluginBackendExternalSessionSourceDeclarationV1, ExternalAgentObservationTargetV1, PluginSourceCustodyV1 } from '@happier-dev/protocol';
import type {
    AgentExternalSessionObservationContribution,
} from '@happier-dev/plugin-sdk/sessions/external';
import type {
    AgentExternalSessionSource,
    AgentExternalSessionsResolvedIdentity,
} from '@happier-dev/plugin-sdk/sessions/external';

import {
    resolveLinkedExternalSessionQualifiedIdentity,
    type CurrentExternalSessionAgentIdentity,
} from '@/api/session/external/linking/qualifiedLinkIdentity';
import {
    readCurrentExternalSessionAgentIdentity,
} from '@/api/session/external/linking/qualifiedLinkIdentityRegistry';
import type {
    LoadedLinkedExternalSession,
} from '@/api/session/external/takeover/loadLinkedExternalSession';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { activateAgentRuntimeContributionOnDemand } from '@/agent/runtime/registry/activationDemand';
import {
    type BoundedAgentExternalSessionsContribution,
} from '@/session/external/agentExternalSessionsInvocation';
import {
    preservesExternalSessionSourceIdentity,
} from '@/session/external/sourceIdentity';
import {
    resolveExternalSessionSourceConnectedServiceProfile,
} from '@/plugins/projection/registry/externalSessionSources';
import { fetchAccountProfile } from '@/api/accountProfile';
import { readStoredCredentials, type StoredCredentials } from '@/persistence';

import type {
    ExternalSessionObservationLinkIdentity,
    ExternalSessionObservationResourceIdentity,
} from './createExternalSessionObservationReconciler';

export type ExternalSessionObservationLinkInput = Readonly<{
    resource: ExternalSessionObservationResourceIdentity;
    link: ExternalSessionObservationLinkIdentity;
    target: ExternalAgentObservationTargetV1;
    sourceCustody?: PluginSourceCustodyV1;
}>;

export type ExternalSessionObservationLinkedSession = Pick<
    LoadedLinkedExternalSession,
    'agentId' | 'linkGeneration' | 'metadata' | 'remoteSessionId' | 'source' | 'recordedNativeSource'
>;

type ResolveExternalSessionObservationLinkInputParams = Readonly<{
    linked: ExternalSessionObservationLinkedSession;
    sessionId: string;
    signal?: AbortSignal;
    deadlineAtMs?: number;
    accountProjection?: ExternalSessionConnectedServiceAccountProjection | null;
    credentials?: StoredCredentials;
}>;

type ExternalSessionConnectedServiceAccountProjection = Readonly<{
    connectedServicesV2: readonly Readonly<{
        serviceId: string;
        profiles: readonly Readonly<{
            profileId: string;
            status: string;
        }>[];
    }>[];
}>;

function isConnectedServiceProfileCurrent(
    projection: ExternalSessionConnectedServiceAccountProjection,
    reference: Readonly<{ serviceId: string; profileId: string }>,
): boolean {
    return projection.connectedServicesV2
        .find((service) => service.serviceId === reference.serviceId)
        ?.profiles.some(
            (profile) =>
                profile.profileId === reference.profileId
                && profile.status === 'connected',
        ) === true;
}

async function readCurrentAccountProjection(
    signal: AbortSignal,
    capturedCredentials?: StoredCredentials,
): Promise<ExternalSessionConnectedServiceAccountProjection | null> {
    const credentials = capturedCredentials ?? await readStoredCredentials();
    if (!credentials || signal.aborted) return null;
    return await fetchAccountProfile({
        token: credentials.token,
        signal,
    });
}

type ObservationRuntimeSnapshot = Readonly<{
    currentAgent: CurrentExternalSessionAgentIdentity;
    externalSessions: BoundedAgentExternalSessionsContribution;
    externalSessionObservation: AgentExternalSessionObservationContribution;
    occurrenceId: string;
    sourceCustody: PluginSourceCustodyV1;
    sourceDeclaration: PluginBackendExternalSessionSourceDeclarationV1;
    retirementSignal?: AbortSignal;
}>;

function readObservationRuntimeSnapshotFromRegistry(
    registry: Awaited<ReturnType<typeof acquireAuthoritativePluginRuntimeRegistryLease>>['registry'],
    agentId: string,
    sourceKind: string,
): ObservationRuntimeSnapshot | null {
    const runtimeLease = registry.agentRuntimesByAgentId.get(agentId);
    const agentDefinition = registry.contributes.agentDefinitionsById.get(agentId);
    const currentAgent = readCurrentExternalSessionAgentIdentity(agentDefinition);
    const sourceDeclarationCandidate =
        agentDefinition?.richDefinition?.definition.surfaces?.externalSession
            ?.sources.find((source) => source.sourceKind === sourceKind);
    const sourceDeclaration =
        PluginBackendExternalSessionSourceDeclarationV1Schema.safeParse(
            sourceDeclarationCandidate,
        );
    const occurrenceId = registry.readPluginOccurrenceId?.(
        runtimeLease?.pluginId ?? '',
    ) ?? null;
    const sourceCustody = registry.readPluginSourceCustody?.(
        runtimeLease?.pluginId ?? '',
    ) ?? null;
    if (
        !runtimeLease
        || !runtimeLease.isCurrent()
        || !runtimeLease.externalSessions
        || !runtimeLease.externalSessionObservation
        || !currentAgent
        || !sourceDeclaration.success
        || runtimeLease.pluginId !== currentAgent.identity.pluginId
        || !occurrenceId
        || !sourceCustody
    ) {
        return null;
    }
    return {
        currentAgent,
        externalSessions: runtimeLease.externalSessions,
        externalSessionObservation: runtimeLease.externalSessionObservation,
        occurrenceId,
        sourceCustody,
        sourceDeclaration: sourceDeclaration.data,
        retirementSignal: runtimeLease.retirementSignal,
    };
}

type ObservationLinkResolution = ExternalSessionObservationLinkInput | 'connected_profile_unavailable' | null;

async function resolveObservationLinkInputWithSnapshot(params: Readonly<{
    linked: ExternalSessionObservationLinkedSession;
    sessionId: string;
    persistedLink: NonNullable<ReturnType<typeof readNonAuthoritativeLinkedExternalSessionV1FromMetadata>>;
    runtimeSnapshot: ObservationRuntimeSnapshot;
    signal: AbortSignal;
    deadlineAtMs?: number;
    readAccountProjection: () => Promise<ExternalSessionConnectedServiceAccountProjection | null>;
}>): Promise<ObservationLinkResolution> {
    const { persistedLink, runtimeSnapshot, signal } = params;
    try {
        const qualified = await resolveLinkedExternalSessionQualifiedIdentity(
            {
                ...persistedLink,
                source: params.linked.source,
                remoteSessionId: params.linked.remoteSessionId,
            },
            {
                resolveCurrentAgent: async () => runtimeSnapshot.currentAgent,
            },
        );
        if (!qualified.ok || !qualified.link.qualifiedIdentity) return null;
        const resolved = await runtimeSnapshot.externalSessions.resolveLinkedIdentity({
            source: qualified.link.source as AgentExternalSessionSource,
            ...(params.linked.recordedNativeSource ? { recordedNativeSource: true as const } : {}),
            remoteSessionId: qualified.link.remoteSessionId,
            linkData: qualified.link.linkData ?? {},
            signal,
            deadlineAtMs: params.deadlineAtMs,
        });
        if (
            !resolved.ok
            || resolved.value.remoteSessionId !== qualified.link.remoteSessionId
            || resolved.value.source.kind
                !== qualified.link.qualifiedIdentity.source.kind
            || !preservesExternalSessionSourceIdentity(
                qualified.link.source as AgentExternalSessionSource,
                resolved.value.source,
            )
        ) {
            return null;
        }
        const connectedServiceProfile =
            resolveExternalSessionSourceConnectedServiceProfile({
                declaration: runtimeSnapshot.sourceDeclaration,
                source: resolved.value.source,
            });
        if (connectedServiceProfile.kind === 'invalid') return null;
        if (connectedServiceProfile.kind === 'resolved') {
            const accountProjection = await params.readAccountProjection();
            if (!accountProjection || signal.aborted) return null;
            if (!isConnectedServiceProfileCurrent(accountProjection, connectedServiceProfile.profile)) {
                return 'connected_profile_unavailable';
            }
        }

        const grouping = ExternalAgentObservationResourceGroupingV1Schema.parse(
            runtimeSnapshot.externalSessionObservation.describeResource(
                resolved.value,
            ),
        );
        return {
            resource: {
                pluginId: qualified.link.qualifiedIdentity.agent.pluginId,
                agentLocalId: qualified.link.qualifiedIdentity.agent.localId,
                occurrenceId: runtimeSnapshot.occurrenceId,
                resourceKey: grouping.resourceKey,
                ...(runtimeSnapshot.retirementSignal
                    ? { retirementSignal: runtimeSnapshot.retirementSignal }
                    : {}),
            },
            link: {
                sessionId: params.sessionId,
                linkGeneration: params.linked.linkGeneration,
                linkKey: grouping.linkKey,
                linkedSource: resolved.value,
            },
            target: {
                qualifiedLinkIdentity: qualified.link.qualifiedIdentity,
                linkGeneration: params.linked.linkGeneration,
            },
            sourceCustody: runtimeSnapshot.sourceCustody,
        };
    } catch {
        return null;
    }
}

/**
 * Resolves a persisted external-session link into the occurrence-bound input
 * consumed by the sole observation projection. This is the canonical bridge
 * shared by status reads and daemon status-demand admission.
 */
export async function resolveExternalSessionObservationLinkInput(
    params: ResolveExternalSessionObservationLinkInputParams,
): Promise<ExternalSessionObservationLinkInput | null> {
    const persistedLink = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(params.linked.metadata);
    if (!persistedLink) return null;

    const runtimeRegistryLease = await acquireAuthoritativePluginRuntimeRegistryLease()
        .catch(() => null);
    if (!runtimeRegistryLease) return null;
    let runtimeSnapshot: ObservationRuntimeSnapshot | null = null;
    try {
        await activateAgentRuntimeContributionOnDemand(
            runtimeRegistryLease.registry,
            params.linked.agentId,
        );
        runtimeSnapshot = readObservationRuntimeSnapshotFromRegistry(
            runtimeRegistryLease.registry,
            params.linked.agentId,
            params.linked.source.kind,
        );
    } catch {
        return null;
    } finally {
        await runtimeRegistryLease.release().catch(() => undefined);
    }
    if (!runtimeSnapshot) return null;

    const signal = params.signal ?? new AbortController().signal;
    const resolution = await resolveObservationLinkInputWithSnapshot({
        linked: params.linked,
        sessionId: params.sessionId,
        persistedLink,
        runtimeSnapshot,
        signal,
        deadlineAtMs: params.deadlineAtMs,
        readAccountProjection: async () => (
            Object.hasOwn(params, 'accountProjection')
                ? params.accountProjection ?? null
                : await readCurrentAccountProjection(signal, params.credentials)
        ),
    });
    return resolution === 'connected_profile_unavailable' ? null : resolution;
}

/**
 * Batch counterpart of `resolveExternalSessionObservationLinkInput`: acquires
 * one authoritative plugin runtime registry lease to snapshot every distinct
 * `(agentId, sourceKind)` in the batch, releases it before invoking leaf calls,
 * and shares at most one lazy `fetchAccountProfile` request across the batch.
 */
export async function resolveExternalSessionObservationLinkInputsBatch(params: Readonly<{
    items: readonly Readonly<{
        linked: ExternalSessionObservationLinkedSession;
        sessionId: string;
    }>[];
    signal?: AbortSignal;
    deadlineAtMs?: number;
    accountProjection?: ExternalSessionConnectedServiceAccountProjection | null;
    credentials?: StoredCredentials;
    concurrency?: number;
}>): Promise<Array<ObservationLinkResolution>> {
    if (params.items.length === 0) return [];
    const parsedItems = params.items.map((item) => ({
        ...item,
        persistedLink: readNonAuthoritativeLinkedExternalSessionV1FromMetadata(item.linked.metadata),
    }));
    const uniqueAgentIds = new Set<string>();
    const uniqueSnapshotKeys = new Map<string, Readonly<{ agentId: string; sourceKind: string }>>();
    for (const item of parsedItems) {
        if (!item.persistedLink) continue;
        uniqueAgentIds.add(item.linked.agentId);
        const key = `${item.linked.agentId}\u0000${item.linked.source.kind}`;
        if (!uniqueSnapshotKeys.has(key)) {
            uniqueSnapshotKeys.set(key, {
                agentId: item.linked.agentId,
                sourceKind: item.linked.source.kind,
            });
        }
    }
    if (uniqueSnapshotKeys.size === 0) {
        return params.items.map(() => null);
    }

    const runtimeRegistryLease = await acquireAuthoritativePluginRuntimeRegistryLease()
        .catch(() => null);
    if (!runtimeRegistryLease) {
        return params.items.map(() => null);
    }
    const snapshotsByKey = new Map<string, ObservationRuntimeSnapshot | null>();
    try {
        await Promise.all([...uniqueAgentIds].map(async (agentId) => {
            try {
                await activateAgentRuntimeContributionOnDemand(
                    runtimeRegistryLease.registry,
                    agentId,
                );
            } catch {
                // Activation refusal leaves the snapshot absent below.
            }
        }));
        for (const [key, { agentId, sourceKind }] of uniqueSnapshotKeys) {
            snapshotsByKey.set(
                key,
                readObservationRuntimeSnapshotFromRegistry(
                    runtimeRegistryLease.registry,
                    agentId,
                    sourceKind,
                ),
            );
        }
    } finally {
        await runtimeRegistryLease.release().catch(() => undefined);
    }

    const signal = params.signal ?? new AbortController().signal;
    const hasExplicitAccountProjection = Object.hasOwn(params, 'accountProjection');
    let sharedAccountProjectionPromise: Promise<ExternalSessionConnectedServiceAccountProjection | null> | null = null;
    const readSharedAccountProjection = (): Promise<ExternalSessionConnectedServiceAccountProjection | null> => {
        if (hasExplicitAccountProjection) {
            return Promise.resolve(params.accountProjection ?? null);
        }
        sharedAccountProjectionPromise ??= readCurrentAccountProjection(signal, params.credentials)
            .catch(() => null);
        return sharedAccountProjectionPromise;
    };

    const resolveOne = async (
        item: (typeof parsedItems)[number],
    ): Promise<ObservationLinkResolution> => {
        if (!item.persistedLink || signal.aborted) return null;
        const snapshot = snapshotsByKey.get(`${item.linked.agentId}\u0000${item.linked.source.kind}`) ?? null;
        if (!snapshot) return null;
        return await resolveObservationLinkInputWithSnapshot({
            linked: item.linked,
            sessionId: item.sessionId,
            persistedLink: item.persistedLink,
            runtimeSnapshot: snapshot,
            signal,
            deadlineAtMs: params.deadlineAtMs,
            readAccountProjection: readSharedAccountProjection,
        });
    };

    const concurrency = params.concurrency;
    if (concurrency === undefined || concurrency >= parsedItems.length) {
        return await Promise.all(parsedItems.map(resolveOne));
    }
    const results: Array<ObservationLinkResolution> = new Array(parsedItems.length);
    for (let offset = 0; offset < parsedItems.length; offset += concurrency) {
        if (signal.aborted) {
            results.fill(null, offset);
            break;
        }
        const slice = parsedItems.slice(offset, offset + concurrency);
        const batchResults = await Promise.all(slice.map(resolveOne));
        for (let index = 0; index < batchResults.length; index += 1) {
            results[offset + index] = batchResults[index] ?? null;
        }
    }
    return results;
}
