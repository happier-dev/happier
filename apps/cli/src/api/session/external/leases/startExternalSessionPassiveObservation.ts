import { readExternalSessionsSettingsV1 } from '@happier-dev/protocol/sessions/external/followLifecycleV1';

import { readStoredCredentials } from '@/persistence';
import { fetchSessionRecordsBatch } from '@/session/transport/http/sessionsHttp';
import {
    getExternalSessionFollowInventory,
    readOptedInExternalSessionLink,
    subscribeExternalSessionFollowInventoryBootstrap,
} from '@/api/session/external/backgroundFollow/externalSessionFollowInventory';
import {
    tryDecryptSessionOwnerMetadataView,
} from '@/session/transport/encryption/sessionEncryptionContext';
import {
    acquireCanonicalExternalSessionFollowLease,
    canAttemptCanonicalExternalSessionLiveFollow,
} from '@/api/session/external/leases/acquireCanonicalExternalSessionFollowLease';
import {
    loadLinkedExternalSession,
    loadLinkedExternalSessionFromRaw,
    loadPersistedLinkedExternalSession,
    readPersistedLinkedExternalSessionFromAdmission,
    type ExpectedCurrentExternalSessionLinkIdentity,
    type LoadedLinkedExternalSession,
} from '@/api/session/external/takeover/loadLinkedExternalSession';
import { EXTERNAL_SESSIONS_INVOCATION_POLICY } from '@/session/external/agentExternalSessionsInvocation';
import { preservesExternalSessionSourceIdentity } from '@/session/external/sourceIdentity';
import { resolveOccurrenceBoundExternalSessionFollowSurface } from '@/session/actions/externalSessions/providerOpsResolution';
import { logExternalSessionsInternalError } from '@/session/actions/externalSessions/responseErrors';
import {
    getActiveAccountSettingsSnapshot,
    subscribeActiveAccountSettingsKeys,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol';
import { deepEqual } from '@/utils/deterministicJson';

import type {
    ExternalSessionObservationDemand,
} from './createExternalSessionObservationReconciler';
import type {
    createExternalSessionFollowLeaseManager,
} from './createExternalSessionFollowLeaseManager';
import {
    resolveExternalSessionObservationLinkInput,
    resolveExternalSessionObservationLinkInputsBatch,
    type ExternalSessionObservationLinkInput,
    type ExternalSessionObservationLinkedSession,
} from './resolveExternalSessionObservationLinkInput';

const PASSIVE_OBSERVATION_RESOLVE_CONCURRENCY = 8;

type Credentials = NonNullable<Awaited<ReturnType<typeof readStoredCredentials>>>;
type FollowCandidates = ReturnType<ReturnType<typeof getExternalSessionFollowInventory>['capture']>;

type PassiveFollowRestoreSource = Readonly<{
    credentials: Credentials;
    linked: ExternalSessionObservationLinkedSession & ExpectedCurrentExternalSessionLinkIdentity
        & Pick<LoadedLinkedExternalSession, 'rawSession'>;
}>;

type PassiveFollowRestoreAdmission = PassiveFollowRestoreSource & Readonly<{
    observation: ExternalSessionObservationLinkInput | null;
    surface?: Extract<ExternalSessionPassiveFollowAdmission, { state: 'active' }>['surface'];
}>;

export type ExternalSessionPassivePolicy = Readonly<{
    sessionId: string;
    observation: ExternalSessionObservationLinkInput | null;
    restoreSource?: PassiveFollowRestoreSource;
}>;

type CurrentExternalSessionPassivePolicy =
    | Readonly<{
        state: 'active';
        observation: ExternalSessionObservationLinkInput;
        linked: LoadedLinkedExternalSession;
        credentials: Credentials;
    }>
    | Readonly<{
        state: 'archived';
        backgroundFollow: boolean;
    }>
    | Readonly<{ state: 'disabled'; linkGeneration: string }>
    | Readonly<{ state: 'missing' }>
    | Readonly<{ state: 'unavailable' }>;

/** A finite Follow action hands its admitted result to the lifecycle owner.
 * Reconnect and unarchive still load their own current policy. */
export type ExternalSessionPassiveFollowAdmission =
    | Readonly<{ state: 'disabled'; linkGeneration: string }>
    | Readonly<{ state: 'archived'; backgroundFollow: boolean }>
    | Readonly<{
        state: 'active';
        observation: ExternalSessionObservationLinkInput;
        linked: LoadedLinkedExternalSession;
        credentials: Credentials;
        surface: Pick<Awaited<ReturnType<typeof resolveOccurrenceBoundExternalSessionFollowSurface>>, 'providerOps' | 'resource'>;
    }>;

export type ExternalSessionPassiveReconcileResult = Readonly<{
    status: 'settled' | 'unavailable' | 'stale';
}>;

export async function listCurrentExternalSessionPassivePolicies(params: Readonly<{
    machineId: string;
    signal: AbortSignal;
    readCredentials?: () => Promise<Credentials | null>;
    readFollowedSessionIds?: (credentials: Credentials) => Promise<FollowCandidates>;
    fetchExact?: typeof fetchSessionRecordsBatch;
    decryptOwnerMetadataView?: typeof tryDecryptSessionOwnerMetadataView;
    getAccountEncryptionCurrentness?: () => Promise<AccountEncryptionCurrentnessResponse>;
    resolveLinkInput?: typeof resolveExternalSessionObservationLinkInput;
}>): Promise<ExternalSessionPassivePolicy[]> {
    const readCredentials = params.readCredentials ?? readStoredCredentials;
    const credentials = await readCredentials();
    if (!credentials || params.signal.aborted) return [];

    const candidates = params.readFollowedSessionIds
        ? await params.readFollowedSessionIds(credentials)
        : getExternalSessionFollowInventory(credentials, params.machineId).capture();
    if (params.signal.aborted || candidates.sessionIds.length === 0) return [];

    const fetchExact = params.fetchExact ?? fetchSessionRecordsBatch;
    const decryptOwnerMetadataView = params.decryptOwnerMetadataView
        ?? tryDecryptSessionOwnerMetadataView;
    const resolveLinkInput = params.resolveLinkInput
        ?? resolveExternalSessionObservationLinkInput;
    const [rows, currentness] = await Promise.all([
        fetchExact({ token: credentials.token, sessionIds: candidates.sessionIds, signal: params.signal }),
        params.getAccountEncryptionCurrentness?.() ?? readAccountEncryptionCurrentnessForRead({
            credentials,
            token: credentials.token,
            signal: params.signal,
        }),
    ]);
    if (params.signal.aborted) return [];

    const discardedIds = new Set<string>();
    const linked = candidates.sessionIds.flatMap((sessionId) => {
        const rawSession = rows.get(sessionId);
        if (!rawSession) {
            if (rawSession === null) discardedIds.add(sessionId);
            return [];
        }
        const metadata = decryptOwnerMetadataView({
            credentials,
            rawSession,
            accountEncryptionMode: currentness.mode,
        });
        if (!metadata) return [];
        const persisted = readOptedInExternalSessionLink(metadata);
        if (persisted === undefined) return [];
        if (persisted === null || persisted.machineId !== params.machineId) {
            discardedIds.add(sessionId);
            return [];
        }
        if (typeof rawSession.archivedAt === 'number' && Number.isFinite(rawSession.archivedAt)) return [];
        const admitted = readPersistedLinkedExternalSessionFromAdmission({
            rawSession, ownerMetadata: metadata, accountEncryptionMode: currentness.mode,
            accountEncryptionCurrentness: currentness,
        }, params.machineId, {});
        return admitted.ok ? [{ sessionId, linked: admitted.session }] : [];
    });
    try {
        candidates.prune(discardedIds);
    } catch (error) {
        logExternalSessionsInternalError('external_session.passive_inventory_cleanup', error);
    }
    if (!params.resolveLinkInput) {
        if (params.signal.aborted) return [];
        const observations = await resolveExternalSessionObservationLinkInputsBatch({
            items: linked,
            credentials,
            signal: params.signal,
            concurrency: PASSIVE_OBSERVATION_RESOLVE_CONCURRENCY,
        });
        return linked.map((candidate, index) => {
            const resolution = observations[index];
            return {
                sessionId: candidate.sessionId,
                observation: resolution === 'connected_profile_unavailable' ? null : resolution ?? null,
                restoreSource: { credentials, linked: candidate.linked },
            };
        });
    }
    const resolved: ExternalSessionPassivePolicy[] = [];
    for (
        let offset = 0;
        offset < linked.length;
        offset += PASSIVE_OBSERVATION_RESOLVE_CONCURRENCY
    ) {
        if (params.signal.aborted) return [];
        const batch = linked.slice(offset, offset + PASSIVE_OBSERVATION_RESOLVE_CONCURRENCY);
        const batchResults = await Promise.all(batch.map(async (candidate) => ({
            sessionId: candidate.sessionId,
            observation: await resolveLinkInput({
                ...candidate,
                signal: params.signal,
            }).catch(() => null),
        })));
        resolved.push(...batchResults);
    }
    return resolved;
}

const PASSIVE_EVENT_DEMAND: ExternalSessionObservationDemand = Object.freeze({
    passiveEvent: true,
    persistedPolicy: true,
    fallbackDemand: false,
});

function isPassiveRestoreEnabledFromAccountSettings(): boolean {
    const settings = getActiveAccountSettingsSnapshot()?.settings;
    return readExternalSessionsSettingsV1(
        settings?.externalSessionsSettingsV1,
    )?.keepPassivelyFollowingAfterRestart === true;
}

function readPassiveRestoreAccountScopeKey(): string | null {
    return getActiveAccountSettingsSnapshot()?.scopeKey ?? null;
}

export function startExternalSessionPassiveObservation(params: Readonly<{
    machineId: string;
    projection: Readonly<{
        reconcileLink(input: ExternalSessionObservationLinkInput & Readonly<{
            demand: ExternalSessionObservationDemand;
        }>): Promise<unknown>;
        reconcileTranscriptDemand?(input: Readonly<{
            resolved: ExternalSessionObservationLinkInput;
            demanded: boolean;
        }>): Promise<Readonly<{ state: string }>>;
        clearPassiveDemand(input: Readonly<{ sessionId: string; linkGeneration: string }>): Promise<void>;
        removeLink(input: ExternalSessionObservationLinkInput['link']): Promise<unknown>;
        releaseLink(input: ExternalSessionObservationLinkInput['link']): Promise<unknown>;
    }>;
    listCurrentLinks?: (input: Readonly<{
        machineId: string;
        signal: AbortSignal;
    }>) => Promise<readonly ExternalSessionPassivePolicy[]>;
    loadCurrentSessionPolicy?: (input: Readonly<{
        machineId: string;
        sessionId: string;
        signal: AbortSignal;
    }>) => Promise<CurrentExternalSessionPassivePolicy>;
    restoreFollowPolicy?: (
        sessionId: string,
        signal: AbortSignal,
    ) => Promise<boolean | void>;
    pauseFollowPolicy?: (sessionId: string) => Promise<void>;
    disableFollowPolicy?: (sessionId: string, expectedLinkGeneration?: string) => Promise<void>;
    releaseFollowSession?: (sessionId: string) => Promise<void>;
    followLeaseManager?: ReturnType<typeof createExternalSessionFollowLeaseManager>;
    startPaused?: boolean;
    isRestoreEnabled?: () => boolean;
    subscribeRestoreEnabled?: (listener: () => void) => () => void;
    subscribeRuntimeReload?: (listener: () => void) => () => void;
    subscribeConnectedAccountInvalidations?: (listener: () => void) => () => void;
    reconcileSharedCredentialDemand?: () => Promise<void>;
}>) {
    const listCurrentLinks = params.listCurrentLinks
        ?? listCurrentExternalSessionPassivePolicies;
    const loadCurrentSessionPolicy = params.loadCurrentSessionPolicy
        ?? (async (input): Promise<CurrentExternalSessionPassivePolicy> => {
            const credentials = await readStoredCredentials();
            if (!credentials || input.signal.aborted) {
                return { state: 'unavailable' };
            }
            let persistedLoad: Awaited<
                ReturnType<typeof loadPersistedLinkedExternalSession>
            >;
            try {
                persistedLoad = await loadPersistedLinkedExternalSession({
                    credentials,
                    sessionId: input.sessionId,
                    machineId: input.machineId,
                    signal: input.signal,
                    follow: true,
                });
            } catch {
                return { state: 'unavailable' };
            }
            if (input.signal.aborted) return { state: 'unavailable' };
            if (!persistedLoad.ok) {
                return (
                    persistedLoad.error === 'session_not_found'
                    || persistedLoad.error === 'session_is_not_external'
                    || persistedLoad.error === 'machine_mismatch'
                )
                    ? { state: 'missing' }
                    : { state: 'unavailable' };
            }
            const optedInLink = readOptedInExternalSessionLink(persistedLoad.session.metadata);
            if (optedInLink === undefined) return { state: 'unavailable' };
            const backgroundFollow = optedInLink !== null;
            const archived =
                typeof persistedLoad.session.rawSession.archivedAt === 'number'
                && Number.isFinite(
                    persistedLoad.session.rawSession.archivedAt,
                );
            if (archived) {
                return { state: 'archived', backgroundFollow };
            }
            if (!backgroundFollow) {
                return { state: 'disabled', linkGeneration: persistedLoad.session.linkGeneration };
            }
            let loaded: Awaited<
                ReturnType<typeof loadLinkedExternalSessionFromRaw>
            >;
            try {
                loaded = await loadLinkedExternalSessionFromRaw({
                    credentials,
                    rawSession: persistedLoad.session.rawSession,
                    persistedSession: persistedLoad.session,
                    signal: input.signal,
                    accountEncryptionMode: persistedLoad.session.accountEncryptionMode,
                    machineId: input.machineId,
                });
                if (!loaded.ok || input.signal.aborted) {
                    return { state: 'unavailable' };
                }
                const observation =
                    await resolveExternalSessionObservationLinkInput({
                        linked: loaded.session,
                        sessionId: input.sessionId,
                        signal: input.signal,
                    });
                if (!observation || input.signal.aborted) {
                    return { state: 'unavailable' };
                }
                return { state: 'active', observation, linked: loaded.session, credentials };
            } catch {
                return { state: 'unavailable' };
            }
        });
    const trackedPolicies = new Map<string, ExternalSessionObservationLinkInput | null>();
    let disposed = false;
    let online = false;
    let generation = 0;
    let disabledThroughGeneration = -1;
    let hardReleasedThroughGeneration = -1;
    let localCustodyReleasedThroughGeneration = -1;
    let activeController: AbortController | null = null;
    let activeRestore: Promise<void> | null = null;
    let lifecycleTransition: Promise<void> = Promise.resolve();
    const releasedAtGenerationBySessionId = new Map<string, number>();
    const sessionReconcileRevisionBySessionId = new Map<string, number>();
    const isRestoreEnabled = params.isRestoreEnabled
        ?? isPassiveRestoreEnabledFromAccountSettings;
    let observedRestoreEnabled = isRestoreEnabled();
    let observedAccountScopeKey = readPassiveRestoreAccountScopeKey();

    const restoreFollowPolicy: ((
        sessionId: string, signal: AbortSignal, expectedLinkGeneration?: string,
        admission?: PassiveFollowRestoreAdmission,
    ) => Promise<boolean | void>) | undefined = params.restoreFollowPolicy
        ? (sessionId, signal) => params.restoreFollowPolicy!(sessionId, signal)
        : (params.followLeaseManager
            ? async (
                sessionId: string,
                signal: AbortSignal,
                expectedLinkGeneration?: string,
                admission?: PassiveFollowRestoreAdmission,
            ): Promise<boolean> => {
                const credentials = admission?.credentials ?? await readStoredCredentials();
                if (!credentials || signal.aborted) return false;
                const loaded = admission ? { ok: true as const, session: admission.linked } : await loadLinkedExternalSession({
                    credentials,
                    sessionId,
                    machineId: params.machineId,
                    signal,
                    follow: true,
                });
                if (
                    !loaded.ok
                    || signal.aborted
                    || (expectedLinkGeneration !== undefined && loaded.session.linkGeneration !== expectedLinkGeneration)
                    || !admission && !readOptedInExternalSessionLink(loaded.session.metadata)
                ) return false;
                const { providerOps, resource } =
                    admission?.surface ?? await resolveOccurrenceBoundExternalSessionFollowSurface(
                        loaded.session.agentId,
                        loaded.session.linkGeneration,
                        loaded.session.recordedNativeSource,
                        signal,
                    );
                const observation = admission ? admission.observation : await resolveExternalSessionObservationLinkInput({
                    linked: loaded.session,
                    sessionId,
                    signal,
                });
                const canObserveTranscript =
                    canAttemptCanonicalExternalSessionLiveFollow({
                        observation,
                        resource,
                        providerOps,
                    })
                    && typeof params.projection.reconcileTranscriptDemand === 'function';
                if (signal.aborted) return false;
                if (!canObserveTranscript || !observation) return false;
                await params.followLeaseManager!.setBackgroundFollowEnabled({
                    sessionId,
                    enabled: true,
                    resource,
                    admitAcquisition: loaded.session.recordedNativeSource,
                    acquireFollowLease: async (reacquisitionCursor, admittedForAttach) =>
                        await acquireCanonicalExternalSessionFollowLease({
                            sessionId,
                            machineId: params.machineId,
                            linked: loaded.session,
                            admittedForAttach,
                            resource,
                            observation,
                            providerOps,
                            initialCursor: reacquisitionCursor,
                            maxBytes: EXTERNAL_SESSIONS_INVOCATION_POLICY.readAfterTranscript.maxSerializedBytes,
                            maxItems: EXTERNAL_SESSIONS_INVOCATION_POLICY.readAfterTranscript.maxItems,
                            observationProjection: {
                                reconcileTranscriptDemand:
                                    params.projection.reconcileTranscriptDemand!,
                            },
                            credentials,
                        }),
                });
                await params.followLeaseManager!.resumeSession({
                    sessionId,
                    reason: 'daemon_disconnected',
                });
                return true;
            }
            : undefined);
    const pauseFollowPolicy = params.pauseFollowPolicy
        ?? (params.followLeaseManager
            ? async (sessionId: string): Promise<void> => {
                await params.followLeaseManager!.suspendSession({
                    sessionId,
                    reason: 'daemon_disconnected',
                });
            }
            : undefined);
    const disableFollowPolicy = params.disableFollowPolicy
        ?? (params.followLeaseManager
            ? async (sessionId: string, expectedLinkGeneration?: string): Promise<void> => {
                await params.followLeaseManager!.setBackgroundFollowEnabled({
                    sessionId,
                    enabled: false,
                    expectedLinkGeneration,
                });
            }
            : undefined);
    const releaseFollowSession = params.releaseFollowSession
        ?? (params.followLeaseManager
            ? async (sessionId: string): Promise<void> => {
                await params.followLeaseManager!.releaseSession({ sessionId });
            }
            : undefined);
    const pauseArchivedFollowSession = async (
        sessionId: string,
        preserveBackgroundFollow = false,
    ): Promise<boolean> => {
        if (!params.followLeaseManager) {
            await releaseFollowSession?.(sessionId);
            return true;
        }
        const hasManagerDemand =
            preserveBackgroundFollow
            || params.followLeaseManager.isBackgroundFollowEnabled(sessionId)
            || params.followLeaseManager.countActiveLeases(sessionId) > 0
            || params.followLeaseManager.hasBackgroundFollowLease(sessionId);
        if (!hasManagerDemand) return true;
        const archived = await params.followLeaseManager.archiveSession({
            sessionId,
            ...(preserveBackgroundFollow
                ? { preserveBackgroundFollow: true }
                : {}),
        });
        return archived.releaseSettled;
    };
    const readSessionReconcileRevision = (sessionId: string): number =>
        sessionReconcileRevisionBySessionId.get(sessionId) ?? 0;
    const invalidateSessionReconcile = (sessionId: string): number => {
        const revision = readSessionReconcileRevision(sessionId) + 1;
        sessionReconcileRevisionBySessionId.set(sessionId, revision);
        return revision;
    };

    const retireTrackedPassivePolicy = async (sessionId: string): Promise<void> => {
        const observation = trackedPolicies.get(sessionId);
        trackedPolicies.delete(sessionId);
        await disableFollowPolicy?.(sessionId);
        if (observation) {
            await params.projection.removeLink(observation.link);
        }
    };
    const releaseArchivedSessionNow = async (
        sessionId: string,
        preserveBackgroundFollow = false,
    ): Promise<boolean> => {
        const observation = trackedPolicies.get(sessionId);
        trackedPolicies.delete(sessionId);
        const releaseSettled = await pauseArchivedFollowSession(
            sessionId,
            preserveBackgroundFollow,
        );
        if (observation) {
            await params.projection.removeLink(observation.link);
        }
        return releaseSettled;
    };

    const wasReleasedForRestore = (
        sessionId: string,
        restoreGeneration: number,
    ): boolean =>
        (releasedAtGenerationBySessionId.get(sessionId) ?? -1)
        >= restoreGeneration;

    const releasesOnlyLocalCustody = (
        sessionId: string,
        restoreGeneration: number,
    ): boolean =>
        restoreGeneration <= localCustodyReleasedThroughGeneration
        && restoreGeneration > hardReleasedThroughGeneration
        && restoreGeneration > disabledThroughGeneration
        && !wasReleasedForRestore(sessionId, restoreGeneration);

    const releaseStaleProjection = async (
        sessionId: string,
        restoreGeneration: number,
        observation: ExternalSessionObservationLinkInput,
    ): Promise<void> => {
        if (releasesOnlyLocalCustody(sessionId, restoreGeneration)) {
            await params.projection.releaseLink(observation.link).catch(() => undefined);
        } else if (
            restoreGeneration > hardReleasedThroughGeneration
            && !wasReleasedForRestore(sessionId, restoreGeneration)
            && (restoreGeneration === generation || restoreGeneration <= disabledThroughGeneration)
        ) {
            await params.projection.clearPassiveDemand(observation.link).catch(() => undefined);
        } else {
            await params.projection.removeLink(observation.link).catch(() => undefined);
        }
    };

    const cleanupStaleRestore = async (
        sessionId: string,
        restoreGeneration: number,
    ): Promise<void> => {
        if (wasReleasedForRestore(sessionId, restoreGeneration)) {
            await pauseArchivedFollowSession(sessionId).catch(() => undefined);
            return;
        }
        if (releasesOnlyLocalCustody(sessionId, restoreGeneration)) {
            await releaseFollowSession?.(sessionId).catch(() => undefined);
            return;
        }
        if (restoreGeneration <= hardReleasedThroughGeneration) {
            await releaseFollowSession?.(sessionId).catch(() => undefined);
            return;
        }
        if (restoreGeneration <= disabledThroughGeneration) {
            await disableFollowPolicy?.(sessionId).catch(() => undefined);
            return;
        }
        if (restoreGeneration !== generation) {
            await pauseFollowPolicy?.(sessionId).catch(() => undefined);
        }
    };

    const restore = async (restoreGeneration: number, signal: AbortSignal): Promise<void> => {
        const sessionReconcileRevisionBaseline =
            new Map(sessionReconcileRevisionBySessionId);
        try {
            if (
                disposed
                || !online
                || signal.aborted
                || generation !== restoreGeneration
            ) {
                return;
            }
            const policies = await listCurrentLinks({
                machineId: params.machineId,
                signal,
            });
            if (
                disposed
                || !online
                || signal.aborted
                || generation !== restoreGeneration
            ) {
                return;
            }

            const nextSessionIds = new Set(policies.map((policy) => policy.sessionId));
            for (const [sessionId, observation] of trackedPolicies) {
                if (nextSessionIds.has(sessionId)) continue;
                const policyReconcileRevision =
                    sessionReconcileRevisionBaseline.get(sessionId) ?? 0;
                if (
                    readSessionReconcileRevision(sessionId)
                    !== policyReconcileRevision
                ) {
                    continue;
                }
                await disableFollowPolicy?.(sessionId, observation?.link.linkGeneration)
                    .catch(() => undefined);
                if (
                    readSessionReconcileRevision(sessionId)
                    !== policyReconcileRevision
                ) {
                    continue;
                }
                if (observation) {
                    await params.projection.clearPassiveDemand(observation.link)
                        .catch(() => undefined);
                }
                if (
                    readSessionReconcileRevision(sessionId)
                    !== policyReconcileRevision
                ) {
                    continue;
                }
                trackedPolicies.delete(sessionId);
            }

            for (
                let offset = 0;
                offset < policies.length;
                offset += PASSIVE_OBSERVATION_RESOLVE_CONCURRENCY
            ) {
                const batch = policies.slice(
                    offset,
                    offset + PASSIVE_OBSERVATION_RESOLVE_CONCURRENCY,
                );
                await Promise.all(batch.map(async (policy) => {
                    const policyReconcileRevision =
                        sessionReconcileRevisionBaseline.get(policy.sessionId)
                        ?? 0;
                    if (
                        disposed
                        || !online
                        || signal.aborted
                        || generation !== restoreGeneration
                        || readSessionReconcileRevision(policy.sessionId)
                            !== policyReconcileRevision
                        || wasReleasedForRestore(
                            policy.sessionId,
                            restoreGeneration,
                        )
                    ) {
                        return;
                    }
                    const previousObservation =
                        trackedPolicies.get(policy.sessionId);
                    if (!policy.observation && previousObservation) {
                        if (
                            readSessionReconcileRevision(policy.sessionId)
                            !== policyReconcileRevision
                        ) {
                            return;
                        }
                        await releaseFollowSession?.(policy.sessionId)
                            .catch(() => undefined);
                        if (
                            readSessionReconcileRevision(policy.sessionId)
                            !== policyReconcileRevision
                        ) {
                            return;
                        }
                        await params.projection.removeLink(
                            previousObservation.link,
                        ).catch(() => undefined);
                        if (
                            readSessionReconcileRevision(policy.sessionId)
                            !== policyReconcileRevision
                        ) {
                            return;
                        }
                        trackedPolicies.set(policy.sessionId, null);
                        return;
                    }
                    const observeBeforeFollow =
                        policy.observation?.link.changeObservation
                        === 'watch_file_changes';
                    const restoreIsStale = () => (
                        disposed
                        || !online
                        || signal.aborted
                        || generation !== restoreGeneration
                        || readSessionReconcileRevision(policy.sessionId)
                            !== policyReconcileRevision
                        || wasReleasedForRestore(
                            policy.sessionId,
                            restoreGeneration,
                        )
                    );
                    const wasArchived = params.followLeaseManager
                        ?.isSessionSuspended({
                            sessionId: policy.sessionId,
                            reason: 'session_archived',
                        }) === true;
                    if (wasArchived && params.followLeaseManager) {
                        const archived =
                            await params.followLeaseManager.archiveSession({
                                sessionId: policy.sessionId,
                            });
                        if (restoreIsStale()) {
                            await cleanupStaleRestore(
                                policy.sessionId,
                                restoreGeneration,
                            );
                            return;
                        }
                        if (!archived.releaseSettled) return;
                    }
                    if (policy.observation && observeBeforeFollow) {
                        await params.projection.reconcileLink({
                            ...policy.observation,
                            demand: PASSIVE_EVENT_DEMAND,
                        }).catch(() => undefined);
                    }
                    if (restoreIsStale()) {
                        if (policy.observation && observeBeforeFollow) {
                            await releaseStaleProjection(
                                policy.sessionId,
                                restoreGeneration,
                                policy.observation,
                            );
                        }
                        await cleanupStaleRestore(
                            policy.sessionId,
                            restoreGeneration,
                        );
                        return;
                    }
                    const followEstablished =
                        await restoreFollowPolicy?.(
                            policy.sessionId,
                            signal,
                            policy.observation?.link.linkGeneration,
                            policy.restoreSource && { ...policy.restoreSource, observation: policy.observation },
                        ).catch(() => false);
                    if (restoreIsStale()) {
                        if (policy.observation && observeBeforeFollow) {
                            await releaseStaleProjection(
                                policy.sessionId,
                                restoreGeneration,
                                policy.observation,
                            );
                        }
                        await cleanupStaleRestore(
                            policy.sessionId,
                            restoreGeneration,
                        );
                        return;
                    }
                    if (followEstablished === false) {
                        if (policy.observation && observeBeforeFollow) {
                            await params.projection.removeLink(
                                policy.observation.link,
                            ).catch(() => undefined);
                        }
                        return;
                    }
                    if (policy.observation && !observeBeforeFollow) {
                        await params.projection.reconcileLink({
                            ...policy.observation,
                            demand: PASSIVE_EVENT_DEMAND,
                        }).catch(() => undefined);
                    }
                    if (restoreIsStale()) {
                        if (policy.observation) {
                            await releaseStaleProjection(
                                policy.sessionId,
                                restoreGeneration,
                                policy.observation,
                            );
                        }
                        await cleanupStaleRestore(
                            policy.sessionId,
                            restoreGeneration,
                        );
                        return;
                    }
                    if (wasArchived) {
                        await params.followLeaseManager?.resumeSession({
                            sessionId: policy.sessionId,
                            reason: 'session_archived',
                        });
                        if (restoreIsStale()) {
                            if (policy.observation) {
                                await releaseStaleProjection(
                                    policy.sessionId,
                                    restoreGeneration,
                                    policy.observation,
                                );
                            }
                            await cleanupStaleRestore(
                                policy.sessionId,
                                restoreGeneration,
                            );
                            return;
                        }
                    }
                    trackedPolicies.set(policy.sessionId, policy.observation);
                }));
            }
            if (!disposed && online && !signal.aborted && generation === restoreGeneration) {
                for (const [sessionId, releasedGen] of releasedAtGenerationBySessionId) {
                    if (releasedGen < restoreGeneration) {
                        releasedAtGenerationBySessionId.delete(sessionId);
                    }
                }
                for (const [sessionId, rev] of sessionReconcileRevisionBySessionId) {
                    if (
                        !trackedPolicies.has(sessionId)
                        && sessionReconcileRevisionBaseline.get(sessionId) === rev
                    ) {
                        sessionReconcileRevisionBySessionId.delete(sessionId);
                    }
                }
            }
        } catch (error) {
            if (!signal.aborted && online && generation === restoreGeneration) {
                logExternalSessionsInternalError(
                    'external_session.passive_observation_startup',
                    error,
                );
            }
        }
    };

    const beginRestore = (): Promise<void> => {
        if (disposed) {
            return Promise.reject(
                new Error('External Session passive observation is disposed'),
            );
        }
        if (!online || !isRestoreEnabled()) {
            return Promise.resolve();
        }
        const restoreGeneration = ++generation;
        const controller = new AbortController();
        activeController = controller;
        const current = restore(restoreGeneration, controller.signal);
        const trackedRestore = current.finally(() => {
            if (activeRestore === trackedRestore) activeRestore = null;
            if (activeController === controller) activeController = null;
        });
        activeRestore = trackedRestore;
        return activeRestore;
    };

    const disableTrackedPolicies = async (): Promise<void> => {
        const tracked = [...trackedPolicies.entries()];
        trackedPolicies.clear();
        await Promise.all(tracked.map(async ([sessionId, observation]) => {
            await disableFollowPolicy?.(sessionId, observation?.link.linkGeneration)
                .catch(() => undefined);
            if (observation) {
                await params.projection.clearPassiveDemand(observation.link).catch(() => undefined);
            }
        }));
    };

    const releaseTrackedPoliciesForAccountScope = async (): Promise<void> => {
        const tracked = [...trackedPolicies.entries()];
        trackedPolicies.clear();
        await Promise.all(tracked.map(async ([sessionId, observation]) => {
            await releaseFollowSession?.(sessionId).catch(() => undefined);
            if (observation) {
                // An account-scope change releases only this daemon's current
                // custody. It must not rewrite the previous Account's
                // durable last-known observation as a new `unknown` fact.
                await params.projection.releaseLink(observation.link)
                    .catch(() => undefined);
            }
        }));
    };

    const retireTrackedPoliciesForCredentialLoss = async (): Promise<void> => {
        const tracked = [...trackedPolicies.entries()];
        trackedPolicies.clear();
        await Promise.all(tracked.map(async ([sessionId, observation]) => {
            await releaseFollowSession?.(sessionId).catch(() => undefined);
            if (observation) {
                await params.projection.removeLink(observation.link)
                    .catch(() => undefined);
            }
        }));
    };

    const enqueueLifecycleTransition = <Result>(
        operation: () => Promise<Result>,
    ): Promise<Result> => {
        const transition = lifecycleTransition.then(operation, operation);
        lifecycleTransition = transition.then(
            () => undefined,
            () => undefined,
        );
        return transition;
    };

    const invalidateActiveRestore = (): Readonly<{
        transitionGeneration: number;
        previousRestore: Promise<void> | null;
    }> => {
        const transitionGeneration = ++generation;
        const previousRestore = activeRestore;
        activeController?.abort();
        activeController = null;
        return { transitionGeneration, previousRestore };
    };

    const reconcileSession = (
        sessionId: string,
        admission?: ExternalSessionPassiveFollowAdmission,
    ): Promise<ExternalSessionPassiveReconcileResult> => {
        if (disposed) {
            return Promise.reject(
                new Error('External Session passive observation is disposed'),
            );
        }
        if (!online) {
            return Promise.resolve({ status: 'stale' });
        }
        const reconcileRevision = invalidateSessionReconcile(sessionId);
        const reconcileGeneration = generation;
        const reconcileAccountScopeKey = observedAccountScopeKey;
        const previousRestore = activeRestore;
        releasedAtGenerationBySessionId.delete(sessionId);
        const reconcile = enqueueLifecycleTransition(async (): Promise<ExternalSessionPassiveReconcileResult> => {
            await previousRestore?.catch(() => undefined);
            const isStale = (): boolean => (
                disposed
                || !online
                || generation !== reconcileGeneration
                || observedAccountScopeKey !== reconcileAccountScopeKey
                || readSessionReconcileRevision(sessionId) !== reconcileRevision
            );
            if (isStale()) return { status: 'stale' };

            const controller = new AbortController();
            activeController = controller;
            try {
                const current = admission ?? await loadCurrentSessionPolicy({
                    machineId: params.machineId,
                    sessionId,
                    signal: controller.signal,
                });
                if (controller.signal.aborted || isStale()) {
                    return { status: 'stale' };
                }

                const wasArchived = params.followLeaseManager
                    ?.isSessionSuspended({
                        sessionId,
                        reason: 'session_archived',
                    }) === true;
                if (current.state === 'unavailable') {
                    return { status: 'unavailable' };
                }

                if (current.state === 'archived') {
                    releasedAtGenerationBySessionId.set(
                        sessionId,
                        reconcileGeneration,
                    );
                    const releaseSettled = await releaseArchivedSessionNow(
                        sessionId,
                        current.backgroundFollow,
                    );
                    if (!current.backgroundFollow) {
                        await disableFollowPolicy?.(sessionId);
                    }
                    if (controller.signal.aborted || isStale()) {
                        return { status: 'stale' };
                    }
                    return {
                        status: releaseSettled
                            ? 'settled'
                            : 'unavailable',
                    };
                }

                if (
                    current.state === 'disabled'
                    || current.state === 'missing'
                ) {
                    let archiveReleaseSettled = true;
                    if (wasArchived && params.followLeaseManager) {
                        const archived =
                            await params.followLeaseManager.archiveSession({
                                sessionId,
                        });
                        archiveReleaseSettled = archived.releaseSettled;
                    }
                    if (controller.signal.aborted || isStale()) {
                        return { status: 'stale' };
                    }
                    if (current.state === 'missing') {
                        await retireTrackedPassivePolicy(sessionId);
                    } else {
                        const tracked = trackedPolicies.get(sessionId);
                        if (!tracked || tracked.link.linkGeneration === current.linkGeneration) {
                            trackedPolicies.delete(sessionId);
                        }
                        await disableFollowPolicy?.(sessionId, current.linkGeneration);
                        await params.projection.clearPassiveDemand({
                            sessionId,
                            linkGeneration: current.linkGeneration,
                        });
                    }
                    if (controller.signal.aborted || isStale()) {
                        return { status: 'stale' };
                    }
                    if (
                        !archiveReleaseSettled
                        && params.followLeaseManager
                        ?.hasBackgroundFollowLease(sessionId)
                    ) {
                        return { status: 'unavailable' };
                    }
                    await params.followLeaseManager?.resumeSession({
                        sessionId,
                        reason: 'session_archived',
                    });
                    return controller.signal.aborted || isStale()
                        ? { status: 'stale' }
                        : { status: 'settled' };
                }

                if (wasArchived && params.followLeaseManager) {
                    const archived =
                        await params.followLeaseManager.archiveSession({
                            sessionId,
                        });
                    if (
                        controller.signal.aborted
                        || isStale()
                        || !archived.releaseSettled
                    ) {
                        return controller.signal.aborted || isStale()
                            ? { status: 'stale' }
                            : { status: 'unavailable' };
                    }
                }
                const observation = current.observation;
                const observeBeforeFollow =
                    observation.link.changeObservation
                    === 'watch_file_changes';
                if (observeBeforeFollow) {
                    await params.projection.reconcileLink({
                        ...observation,
                        demand: PASSIVE_EVENT_DEMAND,
                    });
                }
                if (controller.signal.aborted || isStale()) {
                    if (observeBeforeFollow) {
                        await releaseStaleProjection(
                            sessionId,
                            reconcileGeneration,
                            observation,
                        );
                    }
                    await cleanupStaleRestore(
                        sessionId,
                        reconcileGeneration,
                    );
                    return { status: 'stale' };
                }

                const followEstablished =
                    await restoreFollowPolicy?.(sessionId, controller.signal, observation.link.linkGeneration,
                        current);
                if (controller.signal.aborted || isStale()) {
                    if (observeBeforeFollow) {
                        await releaseStaleProjection(
                            sessionId,
                            reconcileGeneration,
                            observation,
                        );
                    }
                    await cleanupStaleRestore(
                        sessionId,
                        reconcileGeneration,
                    );
                    return { status: 'stale' };
                }
                if (followEstablished === false) {
                    if (observeBeforeFollow) {
                        await params.projection.removeLink(observation.link)
                            .catch(() => undefined);
                    }
                    return { status: 'unavailable' };
                }

                if (!observeBeforeFollow) {
                    await params.projection.reconcileLink({
                        ...observation,
                        demand: PASSIVE_EVENT_DEMAND,
                    });
                }
                if (controller.signal.aborted || isStale()) {
                    await releaseStaleProjection(
                        sessionId,
                        reconcileGeneration,
                        observation,
                    );
                    await cleanupStaleRestore(
                        sessionId,
                        reconcileGeneration,
                    );
                    return { status: 'stale' };
                }

                await params.followLeaseManager?.resumeSession({
                    sessionId,
                    reason: 'session_archived',
                });
                if (controller.signal.aborted || isStale()) {
                    await releaseStaleProjection(
                        sessionId,
                        reconcileGeneration,
                        observation,
                    );
                    await cleanupStaleRestore(
                        sessionId,
                        reconcileGeneration,
                    );
                    return { status: 'stale' };
                }
                trackedPolicies.set(sessionId, observation);
                return { status: 'settled' };
            } finally {
                if (activeController === controller) {
                    activeController = null;
                }
            }
        });
        if (admission?.state !== 'active') return reconcile;
        return reconcile.then(async (result): Promise<ExternalSessionPassiveReconcileResult> => {
            const canJoinCredentialRestore = () => (
                hardReleasedThroughGeneration >= reconcileGeneration
                && localCustodyReleasedThroughGeneration < reconcileGeneration
                && disabledThroughGeneration < reconcileGeneration
            );
            if (result.status !== 'stale' || !canJoinCredentialRestore()) return result;

            // Wait outside the queue so the invalidation can release the old
            // observer and restore from the current Account inventory.
            let credentialGeneration: number;
            do {
                credentialGeneration = hardReleasedThroughGeneration;
                await lifecycleTransition;
                if (!canJoinCredentialRestore()) return result;
            } while (hardReleasedThroughGeneration !== credentialGeneration);

            const restored = trackedPolicies.get(sessionId);
            const currentRevision = sessionReconcileRevisionBySessionId.get(sessionId);
            if (
                (currentRevision !== undefined && currentRevision !== reconcileRevision)
                || wasReleasedForRestore(sessionId, reconcileGeneration)
            ) {
                return result;
            }
            if (
                !restored
                || !deepEqual(admission.observation.target, restored.target)
                || !preservesExternalSessionSourceIdentity(
                    admission.observation.link.linkedSource.source,
                    restored.link.linkedSource.source,
                )
            ) {
                return { status: 'unavailable' };
            }
            return { status: 'settled' };
        });
    };

    const resume = async (): Promise<void> => {
        if (disposed) {
            throw new Error('External Session passive observation is disposed');
        }
        if (online) {
            await activeRestore;
            return;
        }
        online = true;
        if (!isRestoreEnabled()) {
            disabledThroughGeneration = generation;
            await disableTrackedPolicies();
            return;
        }
        await beginRestore();
    };

    const pause = async (): Promise<void> => {
        if (disposed) return;
        if (!online) {
            await lifecycleTransition;
            return;
        }
        online = false;
        generation += 1;
        localCustodyReleasedThroughGeneration = Math.max(
            localCustodyReleasedThroughGeneration,
            generation,
        );
        activeController?.abort();
        activeController = null;
        const tracked = [...trackedPolicies.entries()];
        await Promise.all(tracked.map(async ([sessionId, observation]) => {
            await pauseFollowPolicy?.(sessionId).catch(() => undefined);
            if (observation) {
                await params.projection.releaseLink(observation.link).catch(() => undefined);
            }
        }));
        // Account-scope cleanup may already own the observation release.
        await lifecycleTransition;
    };

    const applyRestoreSettingChange = (): Promise<void> => {
        if (disposed) return Promise.resolve();
        const {
            transitionGeneration,
            previousRestore,
        } = invalidateActiveRestore();
        const restoreEnabled = isRestoreEnabled();
        if (!restoreEnabled) {
            disabledThroughGeneration = transitionGeneration;
        }
        return enqueueLifecycleTransition(async () => {
            await previousRestore?.catch(() => undefined);
            if (
                disposed
                || !online
                || generation !== transitionGeneration
            ) {
                return;
            }
            if (restoreEnabled) {
                await beginRestore();
                return;
            }
            await disableTrackedPolicies();
        });
    };

    const applyAccountScopeRotation = (): Promise<void> => {
        if (disposed) return Promise.resolve();
        const {
            transitionGeneration,
            previousRestore,
        } = invalidateActiveRestore();
        localCustodyReleasedThroughGeneration = Math.max(
            localCustodyReleasedThroughGeneration,
            transitionGeneration,
        );
        return enqueueLifecycleTransition(async () => {
            await previousRestore?.catch(() => undefined);
            await releaseTrackedPoliciesForAccountScope();
            if (
                disposed
                || !online
                || generation !== transitionGeneration
            ) {
                return;
            }
            if (!isRestoreEnabled()) {
                disabledThroughGeneration = transitionGeneration;
                return;
            }
            await beginRestore();
        });
    };
    const applyConnectedAccountInvalidation = (): Promise<void> => {
        if (disposed) return Promise.resolve();
        const {
            transitionGeneration,
            previousRestore,
        } = invalidateActiveRestore();
        hardReleasedThroughGeneration = Math.max(
            hardReleasedThroughGeneration,
            transitionGeneration,
        );
        return enqueueLifecycleTransition(async () => {
            await previousRestore?.catch(() => undefined);
            await retireTrackedPoliciesForCredentialLoss();
            await params.followLeaseManager
                ?.releaseSessionsForCredentialInvalidation();
            if (
                disposed
                || !online
                || generation !== transitionGeneration
            ) {
                return;
            }
            await params.reconcileSharedCredentialDemand?.();
            if (
                disposed
                || !online
                || generation !== transitionGeneration
            ) {
                return;
            }
            if (!isRestoreEnabled()) {
                disabledThroughGeneration = transitionGeneration;
                return;
            }
            await beginRestore();
        });
    };
    const unsubscribeRestoreEnabled = (
        params.subscribeRestoreEnabled
        ?? ((listener: () => void) => subscribeActiveAccountSettingsKeys(
            { settings: ['externalSessionsSettingsV1'] },
            () => listener(),
        ))
    )(() => {
        const nextRestoreEnabled = isRestoreEnabled();
        const nextAccountScopeKey = readPassiveRestoreAccountScopeKey();
        if (
            nextRestoreEnabled === observedRestoreEnabled
            && nextAccountScopeKey === observedAccountScopeKey
        ) {
            return;
        }
        const accountScopeChanged =
            nextAccountScopeKey !== observedAccountScopeKey;
        observedRestoreEnabled = nextRestoreEnabled;
        observedAccountScopeKey = nextAccountScopeKey;
        const reconcile = accountScopeChanged
            ? applyAccountScopeRotation
            : applyRestoreSettingChange;
        void reconcile().catch((error) => {
            logExternalSessionsInternalError(
                'external_session.passive_restore_settings_reconcile',
                error,
            );
        });
    });
    const unsubscribeRuntimeReload = (
        params.subscribeRuntimeReload
        ?? ((listener: () => void) => pluginReloadController.subscribe(
            () => listener(),
        ))
    )(() => {
        if (disposed || !online || !isRestoreEnabled()) return;
        const {
            transitionGeneration: reloadGeneration,
            previousRestore,
        } = invalidateActiveRestore();
        void enqueueLifecycleTransition(async () => {
            await previousRestore?.catch(() => undefined);
            if (
                disposed
                || !online
                || !isRestoreEnabled()
                || generation !== reloadGeneration
            ) {
                return;
            }
            await beginRestore();
        }).catch((error) => {
            logExternalSessionsInternalError(
                'external_session.passive_runtime_reload_reconcile',
                error,
            );
        });
    });
    const unsubscribeConnectedAccountInvalidations =
        params.subscribeConnectedAccountInvalidations?.(() => {
            void applyConnectedAccountInvalidation().catch((error) => {
                logExternalSessionsInternalError(
                    'external_session.connected_account_invalidation_reconcile',
                    error,
                );
            });
        }) ?? (() => {});

    const unsubscribeLegacyFollowBootstrap = subscribeExternalSessionFollowInventoryBootstrap((path, sessionIds) => {
        if (disposed || !online || !isRestoreEnabled()) return;
        const scope = observedAccountScopeKey;
        void readStoredCredentials().then(async credentials => {
            if (!credentials || disposed || !online || !isRestoreEnabled() || scope !== observedAccountScopeKey
                || getExternalSessionFollowInventory(credentials, params.machineId).path !== path) return;
            for (const sessionId of sessionIds) {
                if (disposed || !online || !isRestoreEnabled() || scope !== observedAccountScopeKey) break;
                await reconcileSession(sessionId);
            }
        }).catch(error => logExternalSessionsInternalError('external_session.passive_inventory_bootstrap', error));
    });

    const ready = params.startPaused === true ? Promise.resolve() : resume();

    const handle = {
        ready,
        pause,
        resume,
        reconcileSession,
        async releaseSession(sessionId: string): Promise<void> {
            invalidateSessionReconcile(sessionId);
            releasedAtGenerationBySessionId.set(sessionId, generation);
            await releaseArchivedSessionNow(sessionId);
        },
        async dispose(): Promise<void> {
            if (disposed) return;
            await pause();
            disposed = true;
            unsubscribeRestoreEnabled();
            unsubscribeRuntimeReload();
            unsubscribeLegacyFollowBootstrap();
            unsubscribeConnectedAccountInvalidations();
            generation += 1;
            activeController?.abort();
            activeController = null;
            await activeRestore?.catch(() => undefined);
            await lifecycleTransition.catch(() => undefined);
            trackedPolicies.clear();
            releasedAtGenerationBySessionId.clear();
            sessionReconcileRevisionBySessionId.clear();
        },
    };
    Object.defineProperty(handle, 'getRetainedStateCountsForTests', {
        enumerable: false,
        value: () => ({
            releasedAtGenerationCount: releasedAtGenerationBySessionId.size,
            sessionReconcileRevisionCount: sessionReconcileRevisionBySessionId.size,
        }),
    });
    return handle;
}
