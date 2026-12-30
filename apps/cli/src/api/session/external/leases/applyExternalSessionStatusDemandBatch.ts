import type {
    ExternalSessionStatusDemandChange,
} from './createExternalSessionStatusDemandReconciler';
import {
    resolveExternalSessionObservationLinkInput,
    resolveExternalSessionObservationLinkInputsBatch,
    type ExternalSessionObservationLinkedSession,
    type ExternalSessionObservationLinkInput,
} from './resolveExternalSessionObservationLinkInput';
import {
    loadLinkedExternalSession,
    loadLinkedExternalSessionFromRaw,
} from '@/api/session/external/takeover/loadLinkedExternalSession';
import {
    isCurrentExternalSessionLinkStorageState,
} from '@/api/session/external/linking/currentExternalSessionLinkStorageEligibility';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { fetchSessionRecordsBatch } from '@/session/transport/http/sessionsHttp';
import { readStoredCredentials, type StoredCredentials } from '@/persistence';

export type CurrentExternalSessionStatusDemandLink = Readonly<{
    machineId: string;
    linkGeneration: string;
    linked: ExternalSessionObservationLinkedSession;
}>;

export type ExternalSessionStatusDemandBatchResult =
    | Readonly<{ state: 'applied' }>
    | Readonly<{
        state: 'retryable-failure';
        phase: 'load-current-link' | 'resolve-link-input';
    }>;

const passCredentialsByLoadedLink = new WeakMap<
    CurrentExternalSessionStatusDemandLink,
    StoredCredentials
>();

function attachPassCredentials(
    link: CurrentExternalSessionStatusDemandLink,
    credentials: StoredCredentials,
): CurrentExternalSessionStatusDemandLink {
    passCredentialsByLoadedLink.set(link, credentials);
    return link;
}

function isUnsupportedBatchReadError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const record = error as Readonly<{
        code?: unknown;
        status?: unknown;
        details?: Readonly<{ reason?: unknown }>;
    }>;
    return record.code === 'update_required'
        || record.status === 404
        || record.details?.reason === 'session_read_batch_unsupported';
}

export async function loadCanonicalCurrentExternalSessionStatusDemandLink(
    input: Readonly<{
        sessionId: string;
        machineId: string;
        signal?: AbortSignal;
        deadlineAtMs?: number;
    }>,
): Promise<CurrentExternalSessionStatusDemandLink | null> {
    const credentials = await readStoredCredentials();
    if (!credentials) {
        throw new Error('External-session status demand credentials are unavailable');
    }
    const loaded = await loadLinkedExternalSession({
        credentials,
        sessionId: input.sessionId,
        machineId: input.machineId,
        ...(input.signal ? { signal: input.signal } : {}),
        ...(input.deadlineAtMs === undefined
            ? {}
            : { deadlineAtMs: input.deadlineAtMs }),
    });
    if (!loaded.ok) {
        if (loaded.errorCode === 'agent_unavailable') {
            throw new Error(loaded.error);
        }
        return null;
    }
    if (
        !isCurrentExternalSessionLinkStorageState(
            loaded.session.rawSession.currentStorageState,
            { allowReleasedServerOmission: true },
        )
    ) {
        return null;
    }
    return attachPassCredentials({
        machineId: loaded.session.machineId,
        linkGeneration: loaded.session.linkGeneration,
        linked: loaded.session,
    }, credentials);
}

/**
 * Batch counterpart of `loadCanonicalCurrentExternalSessionStatusDemandLink`:
 * loads up to 256 demanded session records with one credential read, one
 * encryption-currentness read, and one `/v2/sessions/read-batch` HTTP round-trip
 * (falling back cleanly to per-id reads only on legacy servers without batch read).
 */
export async function loadCanonicalCurrentExternalSessionStatusDemandLinksBatch(
    input: Readonly<{
        sessionIds: readonly string[];
        machineId: string;
        signal?: AbortSignal;
        deadlineAtMs?: number;
    }>,
): Promise<ReadonlyMap<string, CurrentExternalSessionStatusDemandLink | null>> {
    const uniqueIds = [...new Set(input.sessionIds)];
    const results = new Map<string, CurrentExternalSessionStatusDemandLink | null>();
    if (uniqueIds.length === 0) return results;
    if (uniqueIds.length === 1) {
        const onlyId = uniqueIds[0]!;
        results.set(onlyId, await loadCanonicalCurrentExternalSessionStatusDemandLink({
            sessionId: onlyId,
            machineId: input.machineId,
            ...(input.signal ? { signal: input.signal } : {}),
            ...(input.deadlineAtMs === undefined ? {} : { deadlineAtMs: input.deadlineAtMs }),
        }));
        return results;
    }

    const credentials = await readStoredCredentials();
    if (!credentials) {
        throw new Error('External-session status demand credentials are unavailable');
    }
    let rows: Awaited<ReturnType<typeof fetchSessionRecordsBatch>>;
    let currentness: Awaited<ReturnType<typeof readAccountEncryptionCurrentnessForRead>>;
    try {
        [rows, currentness] = await Promise.all([
            fetchSessionRecordsBatch({
                reason: 'session-control',
                token: credentials.token,
                sessionIds: uniqueIds,
                ...(input.signal ? { signal: input.signal } : {}),
            }),
            readAccountEncryptionCurrentnessForRead({
                credentials,
                token: credentials.token,
                ...(input.signal ? { signal: input.signal } : {}),
            }),
        ]);
    } catch (error) {
        if (isUnsupportedBatchReadError(error)) {
            const fallbackEntries = await Promise.all(uniqueIds.map(async (sessionId) => [
                sessionId,
                await loadCanonicalCurrentExternalSessionStatusDemandLink({
                    sessionId,
                    machineId: input.machineId,
                    ...(input.signal ? { signal: input.signal } : {}),
                    ...(input.deadlineAtMs === undefined ? {} : { deadlineAtMs: input.deadlineAtMs }),
                }),
            ] as const));
            for (const [sessionId, link] of fallbackEntries) {
                results.set(sessionId, link);
            }
            return results;
        }
        throw error;
    }

    await Promise.all(uniqueIds.map(async (sessionId) => {
        const rawSession = rows.get(sessionId);
        if (!rawSession) {
            results.set(sessionId, null);
            return;
        }
        const loaded = await loadLinkedExternalSessionFromRaw({
            credentials,
            rawSession,
            accountEncryptionMode: currentness.mode,
            machineId: input.machineId,
        });
        if (!loaded.ok) {
            if (loaded.errorCode === 'agent_unavailable') {
                throw new Error(loaded.error);
            }
            results.set(sessionId, null);
            return;
        }
        if (
            !isCurrentExternalSessionLinkStorageState(
                loaded.session.rawSession.currentStorageState,
                { allowReleasedServerOmission: true },
            )
        ) {
            results.set(sessionId, null);
            return;
        }
        results.set(sessionId, attachPassCredentials({
            machineId: loaded.session.machineId,
            linkGeneration: loaded.session.linkGeneration,
            linked: loaded.session,
        }, credentials));
    }));
    return results;
}

export async function applyExternalSessionStatusDemandBatch(params: Readonly<{
    machineId: string;
    changes: readonly ExternalSessionStatusDemandChange[];
    projection: Readonly<{
        reconcileFallbackDemandBatch(inputs: readonly Readonly<{
            sessionId: string;
            linkGeneration: string;
            resolved: ExternalSessionObservationLinkInput | null;
            demanded: boolean;
        }>[]): Promise<void>;
    }>;
    loadCurrentLink?: (
        input: Readonly<{ sessionId: string; machineId: string }>,
    ) => Promise<CurrentExternalSessionStatusDemandLink | null>;
    resolveLinkInput?: typeof resolveExternalSessionObservationLinkInput;
}>): Promise<ExternalSessionStatusDemandBatchResult> {
    const demandedChanges = params.changes.filter((change) => change.demand !== null);
    let loadedLinksBySessionId: ReadonlyMap<string, CurrentExternalSessionStatusDemandLink | null> | null = null;
    if (!params.loadCurrentLink && demandedChanges.length > 1) {
        try {
            loadedLinksBySessionId = await loadCanonicalCurrentExternalSessionStatusDemandLinksBatch({
                sessionIds: demandedChanges.map((change) => change.sessionId),
                machineId: params.machineId,
            });
        } catch {
            return {
                state: 'retryable-failure',
                phase: 'load-current-link',
            };
        }
    }

    const loadCurrentLink = params.loadCurrentLink
        ?? loadCanonicalCurrentExternalSessionStatusDemandLink;
    const loadedOutcomes = await Promise.all(params.changes.map(async (change) => {
        if (change.demand === null) {
            return {
                kind: 'release' as const,
                sessionId: change.sessionId,
                linkGeneration: change.linkGeneration,
            };
        }
        let current: CurrentExternalSessionStatusDemandLink | null;
        if (loadedLinksBySessionId) {
            current = loadedLinksBySessionId.get(change.sessionId) ?? null;
        } else {
            try {
                current = await loadCurrentLink({
                    sessionId: change.sessionId,
                    machineId: params.machineId,
                });
            } catch {
                return {
                    kind: 'retryable-failure' as const,
                    phase: 'load-current-link' as const,
                };
            }
        }
        if (
            current?.machineId !== params.machineId
            || current.linkGeneration !== change.linkGeneration
        ) {
            return {
                kind: 'release' as const,
                sessionId: change.sessionId,
                linkGeneration: change.linkGeneration,
            };
        }
        return {
            kind: 'admit' as const,
            sessionId: change.sessionId,
            linkGeneration: change.linkGeneration,
            current,
        };
    }));
    const loadFailure = loadedOutcomes.find(
        (outcome): outcome is Extract<(typeof loadedOutcomes)[number], Readonly<{ kind: 'retryable-failure' }>> =>
            outcome.kind === 'retryable-failure',
    );
    if (loadFailure) {
        return {
            state: 'retryable-failure',
            phase: loadFailure.phase,
        };
    }

    const admittedOutcomes = loadedOutcomes.filter(
        (outcome): outcome is Extract<(typeof loadedOutcomes)[number], Readonly<{ kind: 'admit' }>> =>
            outcome.kind === 'admit',
    );
    let resolvedByAdmittedIndex: Awaited<ReturnType<typeof resolveExternalSessionObservationLinkInputsBatch>> = [];
    if (admittedOutcomes.length > 0) {
        if (params.resolveLinkInput) {
            const resolveLinkInput = params.resolveLinkInput;
            resolvedByAdmittedIndex = await Promise.all(admittedOutcomes.map(async (outcome) =>
                await resolveLinkInput({
                    linked: outcome.current.linked,
                    sessionId: outcome.sessionId,
                }).catch(() => null)));
        } else {
            let sharedCredentials: StoredCredentials | undefined;
            for (const outcome of admittedOutcomes) {
                sharedCredentials = passCredentialsByLoadedLink.get(outcome.current);
                if (sharedCredentials) break;
            }
            resolvedByAdmittedIndex = await resolveExternalSessionObservationLinkInputsBatch({
                items: admittedOutcomes.map((outcome) => ({
                    linked: outcome.current.linked,
                    sessionId: outcome.sessionId,
                })),
                ...(sharedCredentials ? { credentials: sharedCredentials } : {}),
            });
        }
        if (resolvedByAdmittedIndex.some((resolved) => resolved === null)) {
            return {
                state: 'retryable-failure',
                phase: 'resolve-link-input',
            };
        }
    }

    let admittedCursor = 0;
    const resolvedInputs: Array<Readonly<{
        sessionId: string;
        linkGeneration: string;
        resolved: ExternalSessionObservationLinkInput | null;
        demanded: boolean;
    }>> = [];
    for (const outcome of loadedOutcomes) {
        if (outcome.kind === 'release') {
            resolvedInputs.push({
                sessionId: outcome.sessionId,
                linkGeneration: outcome.linkGeneration,
                resolved: null,
                demanded: false,
            });
            continue;
        }
        if (outcome.kind !== 'admit') continue;
        const resolution = resolvedByAdmittedIndex[admittedCursor++]!;
        const resolved = resolution === 'connected_profile_unavailable' ? null : resolution;
        resolvedInputs.push({
            sessionId: outcome.sessionId,
            linkGeneration: outcome.linkGeneration,
            resolved,
            demanded: resolved !== null,
        });
    }
    if (resolvedInputs.length > 0) {
        await params.projection.reconcileFallbackDemandBatch(resolvedInputs);
    }
    return { state: 'applied' };
}
