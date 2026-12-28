import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';

import type {
    ExternalSessionFollowIssueV1,
    ExternalSessionFollowStatusV1,
} from '@happier-dev/protocol';
import { isAgentExternalSessionsFailureCode } from '@happier-dev/plugin-sdk/sessions/external';

import { readHttpStatus } from '@/api/client/httpStatusError';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { admitExternalSessionViewerLink, ExpectedCurrentExternalSessionLinkIdentity, LoadedLinkedExternalSession } from '@/api/session/external/takeover/loadLinkedExternalSession';
import type { StoredCredentials } from '@/persistence';
import { logger } from '@/utils/logger';
import { isExternalSessionProviderFailureError } from '@/session/external/providerOps';
import {
    ExternalSessionFollowFailureError,
} from '@/session/external/externalSessionFollowFailure';


function describeAcquisitionTypeError(error: TypeError) {
    const message = typeof error.message === 'string' ? error.message : '';
    const missingMethod = /(?:^|\.)(array|optional|nullable|nullish|default|omit|extend|strict|passthrough|pick|partial|required|refine|superRefine|transform|merge) is not a function$/u.exec(message)?.[1];
    const category = message === 'External Agent observation descriptor requested an unauthorized file set'
        ? { typeErrorCode: 'observation_file_set_unauthorized' }
        : missingMethod
            ? { typeErrorCode: 'schema_method_unavailable', missingSchemaMethod: missingMethod }
            : {};
    // Only an exact own-module TypeError location is diagnostic data.
    const firstFrame = typeof error.stack === 'string'
        ? error.stack.split('\n').find((line) => /^\s+at /u.test(line))
        : undefined;
    const location = firstFrame?.trim().slice(3).replace(/^[^()\r\n]+ \(([^()\r\n]+)\)$/u, '$1');
    const coordinates = location?.startsWith(import.meta.url + ':')
        ? /^:([1-9]\d*):([1-9]\d*)$/u.exec(location.slice(import.meta.url.length))
        : null;
    const line = Number(coordinates?.[1]);
    const column = Number(coordinates?.[2]);
    return coordinates && Number.isSafeInteger(line) && Number.isSafeInteger(column)
        ? { ...category, sourceFrame: { file: basename(new URL(import.meta.url).pathname), line, column } }
        : category;
}

function describeAcquisitionFailure(error: unknown) {
    try {
        if (error instanceof ExternalSessionFollowFailureError
            && (error.kind === 'agent_unavailable' || error.kind === 'source_changed'
                || error.kind === 'follow_unavailable' || error.kind === 'daemon_unavailable')) {
            return { errorKind: 'host_follow', errorName: 'ExternalSessionFollowFailureError',
                errorCode: error.code ?? error.kind, message: 'Host follow lease acquisition failed' };
        }
        if (isExternalSessionProviderFailureError(error) && isAgentExternalSessionsFailureCode(error.code)) {
            return { errorKind: 'agent_failure', errorName: 'ExternalSessionProviderFailureError',
                errorCode: error.code, message: 'Agent follow lease acquisition failed' };
        }
        const status = readHttpStatus(error);
        if (status !== null && Number.isInteger(status) && status >= 100 && status <= 599) {
            return { errorKind: 'http_status', errorName: 'HttpStatusError', httpStatus: status,
                message: 'Follow lease HTTP request failed' };
        }
        if (error instanceof TypeError) {
            const detail = describeAcquisitionTypeError(error);
            return { errorKind: 'type_error', errorName: 'TypeError', ...detail,
                message: detail.typeErrorCode === 'schema_method_unavailable'
                    ? 'Follow lease schema method is unavailable'
                    : detail.typeErrorCode === 'observation_file_set_unauthorized'
                        ? 'Follow lease observation file set was rejected'
                        : 'Follow lease acquisition raised a TypeError' };
        }
        // A runner provider failure crosses the daemon boundary as a plain Error
        // carrying its typed code. Log that code only when it is a closed Agent
        // failure code or a host follow code, never free-form provider text.
        const code = error instanceof Error ? Reflect.get(error, 'code') : undefined;
        const typedCode = typeof code === 'string'
            && (isAgentExternalSessionsFailureCode(code) || /^plugin_[a-z0-9_]{1,120}$/u.test(code))
            ? { errorCode: code } : {};
        return error instanceof Error
            ? { errorKind: 'error', errorName: 'Error', ...typedCode, message: 'Follow lease acquisition failed' }
            : { errorKind: 'non_error', message: 'Follow lease acquisition threw a non-Error value' };
    } catch { return { errorKind: 'diagnostic_unavailable' }; }
}

function readAcquisitionHttpOrigin(): string {
    try {
        const url = new URL(resolveServerHttpBaseUrl());
        return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : 'unavailable';
    } catch {
        return 'unavailable';
    }
}

export type ExternalSessionFollowRefreshResult =
    | Readonly<{ outcome: 'already_current' | 'advanced' }>
    | Readonly<{
        outcome: 'gap_or_cursor_expired';
        /**
         * Authoritative paged resync. It resolves `{ outcome: 'resync_required' }`
         * when the gapped interval cannot be fully reconciled. The accepted cursor
         * stays untouched and the caller routes the existing `resync_required`
         * state. Resolving `void` means recovery committed a proven-continuous
         * accepted cursor after draining the existing page owner.
         */
        recover: () => Promise<Readonly<{ outcome: 'resync_required' }> | void>;
    }>
    | Readonly<{
        outcome: 'source_replaced' | 'source_unavailable' | 'read_failed';
    }>
    | Readonly<{ outcome: 'resync_required' }>;

export type ExternalSessionFollowLease = Readonly<{
    release: () => Promise<void>;
    readAcceptedCursor?: () => string | null;
    requestTranscriptRefresh?: () => Promise<ExternalSessionFollowRefreshResult | void>;
}>;

export type ExternalSessionFollowResource = Readonly<{
    linkGeneration: string;
    occurrenceId: string;
    retirementSignal?: AbortSignal;
}>;

type FollowLeaseAcquirer = (
    initialCursor?: string | null,
    admittedForAttach?: true,
) => Promise<ExternalSessionFollowLease | null>;
type ViewerFollowAdmission = Readonly<{
    link: ReturnType<typeof admitExternalSessionViewerLink>;
    expectedIdentity: ExpectedCurrentExternalSessionLinkIdentity;
}>;
type FollowStatusAdmission = Readonly<{
    credentials: StoredCredentials;
    rawSession: LoadedLinkedExternalSession['rawSession'];
}>;
type CursorRefreshRequester = (
    cursor: string,
    isCurrent: () => boolean,
) => Promise<ExternalSessionFollowRefreshResult | void>;

type FollowDemandRecord = {
    sessionId: string;
    leaseId: string;
    sourceKey: string;
    acceptedTailCursor: string | null;
    requestTranscriptRefresh: CursorRefreshRequester | null;
    onSourceReplaced: (() => Promise<void>) | null;
} & (
    | {
        refreshDelivery: 'session_invalidation';
        expiresAtMs: number;
        expiryTimer: ReturnType<typeof setTimeout> | null;
        admission?: ViewerFollowAdmission;
        retirementSignal?: AbortSignal;
    }
    | { refreshDelivery: 'scoped_listener' }
);

type DesiredFollowSource = {
    key: string;
    resource: ExternalSessionFollowResource | null;
    acquireFollowLease: FollowLeaseAcquirer | null;
    requestTranscriptRefresh: CursorRefreshRequester | null;
    removeRetirementListener: (() => void) | null;
};

type ActualFollowRecord = {
    key: string;
    resource: ExternalSessionFollowResource | null;
    release: () => Promise<void>;
    readAcceptedCursor: (() => string | null) | null;
    requestTranscriptRefresh:
        (() => Promise<ExternalSessionFollowRefreshResult | void>) | null;
    released: boolean;
};

type ActualReleaseResult = 'none' | 'released' | 'retained' | 'fenced';
type RefreshStatusPublicationMode = 'inline' | 'session_exclusive';

type PendingFollowStatusPublication = Readonly<{
    resource: ExternalSessionFollowResource | null;
    followStatusV1: ExternalSessionFollowStatusV1;
    lastFollowIssueV1?: ExternalSessionFollowIssueV1;
    sourceUnavailableOccurrenceAtMs?: number;
}>;

type SessionFollowState = {
    source: DesiredFollowSource | null;
    actual: ActualFollowRecord | null;
    acquisitionKey: string | null;
    authorityEpoch: number;
    suspensionReasons: Set<string>;
    refreshIssueCode: string | null;
    refreshInFlight: Promise<void> | null;
    refreshPending: boolean;
    reacquisitionCursor: string | null;
    pendingFollowStatus: PendingFollowStatusPublication | null;
    lastFollowStatusPublication: PendingFollowStatusPublication | null;
};

type ExternalSessionFollowLeaseManagerParams = Readonly<{
    now?: () => number;
    randomId?: () => string;
    setTimer?: typeof setTimeout;
    clearTimer?: typeof clearTimeout;
    writeFollowStatus?: (input: Readonly<{
        sessionId: string;
        expectedLinkGeneration?: string;
        followStatusV1: ExternalSessionFollowStatusV1;
        lastFollowIssueV1?: ExternalSessionFollowIssueV1;
        admittedSession?: FollowStatusAdmission;
    }>) => Promise<void>;
    publishSourceUnavailableOccurrence?: (input: Readonly<{
        sessionId: string;
        observedAtMs: number;
    }>) => void | Promise<void>;
}>;

function resourceKey(resource: ExternalSessionFollowResource | null | undefined): string {
    return resource
        ? JSON.stringify([resource.linkGeneration, resource.occurrenceId])
        : 'legacy';
}

function viewerLeaseKey(sessionId: string, leaseId: string): string {
    return JSON.stringify([sessionId, leaseId]);
}

export function createExternalSessionFollowLeaseManager(params?: ExternalSessionFollowLeaseManagerParams) {
    const now = params?.now ?? Date.now;
    const setTimer = params?.setTimer ?? setTimeout;
    const clearTimer = params?.clearTimer ?? clearTimeout;
    const randomId = params?.randomId ?? randomUUID;
    /**
     * The one owner of viewer-lease state, keyed by Session and lease identity. It
     * holds the lease's expiry alongside its cursor/refresh custody, so demand,
     * renewal and expiry are all decided from the same record.
     */
    const viewerLeasesById = new Map<string, FollowDemandRecord>();
    const viewerLeasesBySessionId = new Map<string, Map<string, FollowDemandRecord>>();
    const backgroundFollowEnabledBySessionId = new Map<string, boolean>();
    const statesBySessionId = new Map<string, SessionFollowState>();
    let disposed = false;
    let barrierOperations = Promise.resolve();
    const operationsBySessionId = new Map<string, Promise<void>>();

    const runSessionExclusive = <T>(
        sessionId: string,
        operation: () => Promise<T>,
    ): Promise<T> => {
        const priorSessionOperation = operationsBySessionId.get(sessionId)
            ?? Promise.resolve();
        const result = Promise.all([
            barrierOperations,
            priorSessionOperation,
        ]).then(() => operation());
        const settled = result.then(() => undefined, () => undefined);
        operationsBySessionId.set(sessionId, settled);
        void settled.then(() => {
            if (operationsBySessionId.get(sessionId) === settled) {
                operationsBySessionId.delete(sessionId);
            }
        });
        return result;
    };

    const runBarrierExclusive = <T>(operation: () => Promise<T>): Promise<T> => {
        const result = Promise.all([
            barrierOperations,
            ...operationsBySessionId.values(),
        ]).then(() => operation());
        barrierOperations = result.then(() => undefined, () => undefined);
        return result;
    };

    const stateFor = (sessionId: string): SessionFollowState => {
        const existing = statesBySessionId.get(sessionId);
        if (existing) return existing;
        const created: SessionFollowState = {
            source: null,
            actual: null,
            acquisitionKey: null,
            authorityEpoch: 0,
            suspensionReasons: new Set(),
            refreshIssueCode: null,
            refreshInFlight: null,
            refreshPending: false,
            reacquisitionCursor: null,
            pendingFollowStatus: null,
            lastFollowStatusPublication: null,
        };
        statesBySessionId.set(sessionId, created);
        return created;
    };

    const retryPendingFollowStatus = async (
        sessionId: string,
        state: SessionFollowState,
        admittedSession?: FollowStatusAdmission,
    ): Promise<boolean> => {
        const pending = state.pendingFollowStatus;
        if (!pending) return false;
        if (!params?.writeFollowStatus) {
            if (state.pendingFollowStatus === pending) {
                state.pendingFollowStatus = null;
            }
            return false;
        }
        try {
            await params.writeFollowStatus({
                sessionId,
                ...(pending.resource
                    ? { expectedLinkGeneration: pending.resource.linkGeneration }
                    : {}),
                followStatusV1: pending.followStatusV1,
                ...(pending.lastFollowIssueV1 === undefined
                    ? {}
                    : { lastFollowIssueV1: pending.lastFollowIssueV1 }),
                ...(admittedSession ? { admittedSession } : {}),
            });
            state.lastFollowStatusPublication = pending;
            if (state.pendingFollowStatus === pending) {
                state.pendingFollowStatus = null;
            }
            if (pending.sourceUnavailableOccurrenceAtMs !== undefined) {
                await Promise.resolve(params?.publishSourceUnavailableOccurrence?.({
                    sessionId,
                    observedAtMs: pending.sourceUnavailableOccurrenceAtMs,
                })).catch(() => {
                    logger.debug('[externalSessions.follow] Source-unavailable occurrence publication failed (non-fatal)', { sessionId });
                });
            }
            return true;
        } catch {
            logger.debug('[externalSessions.follow] Follow-status metadata write failed (non-fatal)', {
                sessionId,
                status: pending.followStatusV1.status,
                reason: pending.followStatusV1.reason,
            });
            return false;
        }
    };

    const publishFollowStatus = async (
        sessionId: string,
        resource: ExternalSessionFollowResource | null,
        status: ExternalSessionFollowStatusV1['status'],
        reason: string,
        lastFollowIssueV1?: ExternalSessionFollowIssueV1,
        updatedAtMs = now(),
        sourceUnavailableOccurrenceAtMs?: number,
        admittedSession?: FollowStatusAdmission,
    ): Promise<boolean> => {
        const state = stateFor(sessionId);
        const previous = state.pendingFollowStatus ?? state.lastFollowStatusPublication;
        // Timestamps describe a transition, not another attempt at the same status.
        // Only acknowledged writes deduplicate; pending writes retry at recovery.
        if (previous
            && previous.resource?.linkGeneration === resource?.linkGeneration
            && previous.followStatusV1.status === status
            && previous.followStatusV1.reason === reason
            && previous.lastFollowIssueV1?.code === lastFollowIssueV1?.code
            && previous.lastFollowIssueV1?.message === lastFollowIssueV1?.message
            && previous.lastFollowIssueV1?.retryable === lastFollowIssueV1?.retryable
            && sourceUnavailableOccurrenceAtMs === undefined) {
            return state.pendingFollowStatus
                ? await retryPendingFollowStatus(sessionId, state, admittedSession)
                : true;
        }
        const retainedOccurrenceAtMs = state.pendingFollowStatus?.followStatusV1.reason === reason
            ? state.pendingFollowStatus.sourceUnavailableOccurrenceAtMs
            : undefined;
        state.pendingFollowStatus = {
            resource,
            followStatusV1: { v: 1, status, reason, updatedAtMs },
            ...(lastFollowIssueV1 === undefined ? {} : { lastFollowIssueV1 }),
            ...(sourceUnavailableOccurrenceAtMs !== undefined
                ? { sourceUnavailableOccurrenceAtMs }
                : retainedOccurrenceAtMs !== undefined ? { sourceUnavailableOccurrenceAtMs: retainedOccurrenceAtMs } : {}),
        };
        return await retryPendingFollowStatus(sessionId, state, admittedSession);
    };

    const publishFollowFailure = async (
        sessionId: string,
        resource: ExternalSessionFollowResource | null,
        operation: 'acquire' | 'release',
        unavailable = false,
        retryable = true,
    ): Promise<void> => {
        const observedAtMs = now();
        const reason = unavailable ? 'lease_unavailable' : `lease_${operation}_failed`;
        await publishFollowStatus(sessionId, resource, 'error', reason, {
            v: 1,
            code: unavailable ? 'follow_lease_unavailable' : `follow_lease_${operation}_failed`,
            retryable,
            observedAtMs,
        }, observedAtMs);
    };

    const releaseActual = async (
        sessionId: string,
        state: SessionFollowState,
        transition: Readonly<{ status: 'disabled' | 'paused'; reason: string }> | null,
        failureFence?:
            | Readonly<{ kind: 'manager_terminal' }>
            | Readonly<{ kind: 'source_retired'; key: string }>,
    ): Promise<ActualReleaseResult> => {
        const actual = state.actual;
        if (!actual) return 'none';
        if (!state.source || state.source.key === actual.key) state.refreshPending = false;
        if (actual.released) return 'retained';
        actual.released = true;
        try {
            await actual.release();
        } catch {
            const fenced = failureFence?.kind === 'manager_terminal'
                || (
                    failureFence?.kind === 'source_retired'
                    && failureFence.key === actual.key
                );
            if (fenced) {
                if (state.actual === actual) state.actual = null;
            } else {
                actual.released = false;
            }
            if (transition) await publishFollowFailure(sessionId, actual.resource, 'release');
            else logger.debug('[externalSessions.follow] Retired viewer source release failed', { sessionId });
            return fenced ? 'fenced' : 'retained';
        }
        if (state.actual === actual) state.actual = null;
        if (transition) await publishFollowStatus(
            sessionId,
            actual.resource,
            transition.status,
            transition.reason,
        );
        return 'released';
    };

    const retireFollowSource = async (
        sessionId: string,
        state: SessionFollowState,
        sourceKey: string,
        transition: Parameters<typeof releaseActual>[2],
    ): Promise<void> => {
        if (state.source?.key === sourceKey) {
            state.source.removeRetirementListener?.();
            state.source = null;
            state.refreshPending = false;
            state.reacquisitionCursor = null;
        }
        if (!transition && state.pendingFollowStatus && resourceKey(state.pendingFollowStatus.resource) === sourceKey) {
            state.pendingFollowStatus = null;
        }
        // Plugin retirement also retries any retained custody under its generation fence.
        if (transition || state.actual?.key === sourceKey) {
            await releaseActual(sessionId, state, transition, { kind: 'source_retired', key: sourceKey });
        }
    };

    const hasDemand = (sessionId: string): boolean =>
        countActiveViewerLeases(sessionId) > 0
        || backgroundFollowEnabledBySessionId.get(sessionId) === true;

    const reconcile = async (
        sessionId: string,
        options: Readonly<{
            activeReason: 'viewer_attached' | 'background_follow';
            propagateAcquisitionError: boolean;
            admittedAcquirer?: FollowLeaseAcquirer;
            admittedSession?: FollowStatusAdmission;
        }>,
    ): Promise<Readonly<{ acquired: boolean; followLease?: ExternalSessionFollowLease }>> => {
        const state = stateFor(sessionId);
        if (disposed || !hasDemand(sessionId)) {
            state.refreshPending = false;
            state.reacquisitionCursor = null;
            const releaseResult = await releaseActual(sessionId, state, {
                status: 'disabled',
                reason: 'follow_demand_released',
            });
            if (releaseResult === 'retained') {
                return { acquired: false };
            }
            state.source?.removeRetirementListener?.();
            state.source = null;
            return { acquired: false };
        }
        const suspensionReason = state.suspensionReasons.values().next().value;
        if (suspensionReason) {
            await releaseActual(sessionId, state, {
                status: 'paused',
                reason: suspensionReason,
            });
            return { acquired: false };
        }
        const source = state.source;
        if (!source || source.resource?.retirementSignal?.aborted) {
            return { acquired: false };
        }
        if (state.actual?.key === source.key) {
            return { acquired: false };
        }
        if (state.actual) {
            state.reacquisitionCursor = null;
            const releaseResult = await releaseActual(sessionId, state, {
                status: 'paused',
                reason: 'follow_source_generation_changed',
            });
            if (releaseResult === 'retained') {
                return { acquired: false };
            }
            await publishFollowStatus(
                sessionId,
                source.resource,
                'reacquiring',
                'follow_source_generation_changed',
            );
        }

        if (!source.acquireFollowLease) {
            return { acquired: false };
        }

        let followLease: ExternalSessionFollowLease | null;
        state.acquisitionKey = source.key;
        try {
            const cursor = state.reacquisitionCursor ?? undefined;
            followLease = source.acquireFollowLease === options.admittedAcquirer
                ? await source.acquireFollowLease(cursor, true)
                : cursor ? await source.acquireFollowLease(cursor) : await source.acquireFollowLease();
        } catch (error) {
            logger.debug('[externalSessions.follow] Lease acquisition failed', {
                sessionId,
                phase: 'acquire',
                httpOrigin: readAcquisitionHttpOrigin(),
                ...describeAcquisitionFailure(error),
            });
            await publishFollowFailure(sessionId, source.resource, 'acquire', false,
                !(error instanceof ExternalSessionFollowFailureError && error.kind === 'follow_unavailable'));
            if (options.propagateAcquisitionError) throw error;
            return { acquired: false };
        } finally {
            if (state.acquisitionKey === source.key) {
                state.acquisitionKey = null;
            }
        }
        if (!followLease) {
            await publishFollowFailure(sessionId, source.resource, 'acquire', true);
            return { acquired: false };
        }

        if (
            disposed
            || !hasDemand(sessionId)
            || state.source?.key !== source.key
            || source.resource?.retirementSignal?.aborted
        ) {
            const actual: ActualFollowRecord = {
                key: source.key,
                resource: source.resource,
                release: followLease.release,
                readAcceptedCursor: followLease.readAcceptedCursor ?? null,
                requestTranscriptRefresh: followLease.requestTranscriptRefresh ?? null,
                released: false,
            };
            // Acquisition completed after its owner had already transitioned
            // away. Put this exact lease under the existing actual-lease owner
            // so the queued terminal transition retains and retries it rather
            // than losing a failed close acknowledgement.
            state.actual = actual;
            await releaseActual(sessionId, state, {
                status: disposed
                    ? 'paused'
                    : !hasDemand(sessionId)
                        ? 'disabled'
                        : 'paused',
                reason: disposed
                    ? 'daemon_disconnected'
                    : !hasDemand(sessionId)
                        ? 'follow_demand_released'
                        : source.resource?.retirementSignal?.aborted
                            ? 'plugin_generation_retired'
                            : 'follow_source_generation_changed',
            });
            return { acquired: false };
        }

        const actual: ActualFollowRecord = {
            key: source.key,
            resource: source.resource,
            release: followLease.release,
            readAcceptedCursor: followLease.readAcceptedCursor ?? null,
            requestTranscriptRefresh: followLease.requestTranscriptRefresh ?? null,
            released: false,
        };
        state.actual = actual;
        state.reacquisitionCursor = null;
        state.refreshIssueCode = null;
        await publishFollowStatus(
            sessionId,
            actual.resource,
            'active',
            options.activeReason,
            undefined, undefined, undefined, options.admittedSession,
        );
        if (state.refreshPending) {
            await startTranscriptRefresh(sessionId, state, 'inline');
        }
        return { acquired: true, followLease };
    };

    const updateSource = (
        sessionId: string,
        acquireFollowLease: FollowLeaseAcquirer | undefined,
        requestTranscriptRefresh: CursorRefreshRequester | undefined,
        resource: ExternalSessionFollowResource | undefined,
    ): void => {
        if (!acquireFollowLease && !requestTranscriptRefresh) return;
        const state = stateFor(sessionId);
        const key = resourceKey(resource);
        const previous = state.source;
        if (previous && previous.key !== key) {
            previous?.removeRetirementListener?.();
            const sessionLeases = viewerLeasesBySessionId.get(sessionId);
            if (sessionLeases) {
                for (const record of sessionLeases.values()) {
                    record.acceptedTailCursor = null;
                }
            }
            state.refreshPending = false;
            state.reacquisitionCursor = null;
        }
        const source: DesiredFollowSource = {
            key,
            resource: resource ?? null,
            acquireFollowLease: acquireFollowLease ?? (
                previous?.key === key ? previous.acquireFollowLease : null
            ),
            requestTranscriptRefresh: requestTranscriptRefresh ?? (
                previous?.key === key ? previous.requestTranscriptRefresh : null
            ),
            removeRetirementListener: null,
        };
        const retirementSignal = resource?.retirementSignal;
        if (retirementSignal) {
            const retire = () => {
                void runSessionExclusive(sessionId, async () => {
                    const current = statesBySessionId.get(sessionId);
                    if (!current || current.source !== source) return;
                    const sessionLeases = viewerLeasesBySessionId.get(sessionId);
                    if (sessionLeases) {
                        for (const record of sessionLeases.values()) {
                            record.acceptedTailCursor = null;
                        }
                    }
                    await retireFollowSource(sessionId, current, source.key, {
                        status: 'paused',
                        reason: 'plugin_generation_retired',
                    });
                    await retryPendingFollowStatus(sessionId, current);
                });
            };
            retirementSignal.addEventListener('abort', retire, { once: true });
            source.removeRetirementListener = () =>
                retirementSignal.removeEventListener('abort', retire);
        }
        previous?.removeRetirementListener?.();
        state.source = source;
    };

    const clearViewerTimer = (record: FollowDemandRecord | undefined): void => {
        if (record?.refreshDelivery === 'session_invalidation' && record.expiryTimer) {
            clearTimer(record.expiryTimer);
        }
    };

    const setViewerLease = (recordKey: string, record: FollowDemandRecord): void => {
        viewerLeasesById.set(recordKey, record);
        let sessionLeases = viewerLeasesBySessionId.get(record.sessionId);
        if (!sessionLeases) {
            sessionLeases = new Map();
            viewerLeasesBySessionId.set(record.sessionId, sessionLeases);
        }
        sessionLeases.set(recordKey, record);
    };

    const forgetViewerLease = (recordKey: string): void => {
        const record = viewerLeasesById.get(recordKey);
        if (!record) return;
        clearViewerTimer(record);
        viewerLeasesById.delete(recordKey);
        const sessionLeases = viewerLeasesBySessionId.get(record.sessionId);
        if (sessionLeases) {
            sessionLeases.delete(recordKey);
            if (sessionLeases.size === 0) {
                viewerLeasesBySessionId.delete(record.sessionId);
            }
        }
    };

    const pruneExpiredViewerLeases = (sessionId: string): void => {
        const sessionLeases = viewerLeasesBySessionId.get(sessionId);
        if (!sessionLeases || sessionLeases.size === 0) return;
        const cutoff = now();
        let expired = false;
        for (const [recordKey, record] of sessionLeases) {
            if (record.refreshDelivery === 'scoped_listener') continue;
            if (record.expiresAtMs > cutoff) continue;
            forgetViewerLease(recordKey);
            expired = true;
        }
        if (expired) {
            void runSessionExclusive(sessionId, async () => {
                await reconcile(sessionId, {
                    activeReason: 'background_follow',
                    propagateAcquisitionError: false,
                });
            });
        }
    };

    const countActiveViewerLeases = (sessionId: string): number => {
        pruneExpiredViewerLeases(sessionId);
        return viewerLeasesBySessionId.get(sessionId)?.size ?? 0;
    };

    const detachViewerLease = (input: Readonly<{
        sessionId: string;
        leaseId: string;
    }>): Readonly<{ detached: boolean }> => {
        pruneExpiredViewerLeases(input.sessionId);
        const recordKey = viewerLeaseKey(input.sessionId, input.leaseId);
        const detached = viewerLeasesById.has(recordKey);
        forgetViewerLease(recordKey);
        return { detached } as const;
    };

    /**
     * Resolves the identity and expiry a viewer lease is admitted with. The caller
     * writes the record itself, because attaching also settles the source and the
     * cursor custody that belong to the same record.
     */
    const admitViewerLease = (input: Readonly<{
        sessionId: string;
        leaseId?: string | null;
        ttlMs: number;
    }>): Readonly<{
        leaseId: string;
        expiresAtMs: number;
        renewed: boolean;
    }> => {
        pruneExpiredViewerLeases(input.sessionId);
        const requestedLeaseId =
            typeof input.leaseId === 'string' && input.leaseId.trim().length > 0
                ? input.leaseId.trim()
                : null;
        const existing = requestedLeaseId
            ? viewerLeasesById.get(
                viewerLeaseKey(input.sessionId, requestedLeaseId),
            ) ?? null
            : null;
        return {
            leaseId: existing?.leaseId ?? requestedLeaseId ?? randomId(),
            expiresAtMs: now() + input.ttlMs,
            renewed: existing !== null,
        } as const;
    };

    const hasCurrentTranscriptDemand = (input: Readonly<{
        sessionId: string;
        resource: ExternalSessionFollowResource;
    }>): boolean => {
        if (disposed || !hasDemand(input.sessionId)) return false;
        const state = statesBySessionId.get(input.sessionId);
        if (!state || state.suspensionReasons.size > 0) return false;
        const expectedKey = resourceKey(input.resource);
        if (
            state.source?.key !== expectedKey
            || input.resource.retirementSignal?.aborted === true
        ) {
            return false;
        }
        let hasCursorDemand = false;
        const sessionLeases = viewerLeasesBySessionId.get(input.sessionId);
        if (sessionLeases) {
            for (const record of sessionLeases.values()) {
                if (
                    record.acceptedTailCursor !== null
                    && (
                        record.requestTranscriptRefresh !== null
                        || state.source?.requestTranscriptRefresh !== null
                    )
                ) {
                    hasCursorDemand = true;
                    break;
                }
            }
        }
        const hasActualRefresh = state.actual?.key === expectedKey
            && state.actual.released === false
            && state.actual.requestTranscriptRefresh !== null;
        const isAcquiringCurrentSource = state.acquisitionKey === expectedKey;
        return hasCursorDemand || hasActualRefresh || isAcquiringCurrentSource;
    };

    const removeReplacedViewerDemands = (
        sessionId: string,
        matches: (record: FollowDemandRecord) => boolean,
    ): Array<() => Promise<void>> => {
        const settlements: Array<() => Promise<void>> = [];
        const sessionLeases = viewerLeasesBySessionId.get(sessionId);
        if (!sessionLeases) return settlements;
        for (const [recordKey, record] of sessionLeases) {
            if (!matches(record)) {
                continue;
            }
            forgetViewerLease(recordKey);
            if (record.onSourceReplaced) {
                settlements.push(record.onSourceReplaced);
            }
        }
        return settlements;
    };

    const handleRefreshResult = async (input: Readonly<{
        sessionId: string;
        state: SessionFollowState;
        result: ExternalSessionFollowRefreshResult | void;
        isCurrent: () => boolean;
        statusPublicationMode: RefreshStatusPublicationMode;
    }>): Promise<void> => {
        const refreshResult = input.result;
        if (!refreshResult || !input.isCurrent()) return;
        const applyStatusMutation = async (
            operation: () => Promise<void>,
        ): Promise<void> => input.statusPublicationMode === 'inline'
            ? await operation()
            : await runSessionExclusive(input.sessionId, operation);
        if (
            refreshResult.outcome === 'source_replaced'
            || refreshResult.outcome === 'resync_required'
        ) {
            const issueCode = `follow_refresh_${refreshResult.outcome}`;
            let sourceReplacementSettlements: Array<() => Promise<void>> = [];
            await applyStatusMutation(async () => {
                if (!input.isCurrent()) return;
                const resource =
                    input.state.actual?.resource
                    ?? input.state.source?.resource
                    ?? null;
                input.state.authorityEpoch += 1;
                input.state.refreshIssueCode = issueCode;
                input.state.refreshPending = false;
                input.state.reacquisitionCursor = null;
                input.state.source?.removeRetirementListener?.();
                input.state.source = null;
                const sessionLeases = viewerLeasesBySessionId.get(input.sessionId);
                if (sessionLeases) {
                    for (const record of sessionLeases.values()) {
                        record.acceptedTailCursor = null;
                    }
                }
                await releaseActual(
                    input.sessionId,
                    input.state,
                    {
                        status: 'paused',
                        reason: issueCode,
                    },
                    { kind: 'manager_terminal' },
                );
                const observedAtMs = now();
                await publishFollowStatus(
                    input.sessionId,
                    resource,
                    'error',
                    issueCode,
                    {
                        v: 1,
                        code: issueCode,
                        retryable: true,
                        observedAtMs,
                    },
                    observedAtMs,
                );
                if (refreshResult.outcome === 'source_replaced') {
                    sourceReplacementSettlements = removeReplacedViewerDemands(
                        input.sessionId, (record) => record.refreshDelivery === 'scoped_listener',
                    );
                }
            });
            await Promise.allSettled(sourceReplacementSettlements.map(async (settle) =>
                await settle()));
            return;
        }
        if (
            refreshResult.outcome === 'source_unavailable'
            || refreshResult.outcome === 'read_failed'
        ) {
            const issueCode = `follow_refresh_${refreshResult.outcome}`;
            await applyStatusMutation(async () => {
                if (!input.isCurrent()) return;
                const enteredSourceUnavailable = refreshResult.outcome === 'source_unavailable'
                    && input.state.refreshIssueCode !== issueCode;
                input.state.refreshIssueCode = issueCode;
                const observedAtMs = now();
                await publishFollowStatus(
                    input.sessionId,
                    input.state.actual?.resource ?? input.state.source?.resource ?? null,
                    'error',
                    issueCode,
                    {
                        v: 1,
                        code: issueCode,
                        retryable: true,
                        observedAtMs,
                    },
                    observedAtMs,
                    enteredSourceUnavailable ? observedAtMs : undefined,
                );
            });
            return;
        }
        if (refreshResult.outcome === 'gap_or_cursor_expired') {
            const issueCode = 'follow_refresh_gap_or_cursor_expired';
            let recoveryAdmitted = false;
            await applyStatusMutation(async () => {
                if (!input.isCurrent()) return;
                recoveryAdmitted = true;
                input.state.refreshIssueCode = issueCode;
                const observedAtMs = now();
                await publishFollowStatus(
                    input.sessionId,
                    input.state.actual?.resource ?? input.state.source?.resource ?? null,
                    'reacquiring',
                    issueCode,
                    {
                        v: 1,
                        code: issueCode,
                        retryable: true,
                        observedAtMs,
                    },
                    observedAtMs,
                );
            });
            if (!recoveryAdmitted) return;
            const recovery = await refreshResult.recover();
            if (recovery?.outcome === 'resync_required') {
                // Paged recovery could not account for the whole gapped interval.
                // Do NOT publish 'resynced' over a cursor that skipped history: route the
                // EXISTING resync_required state (same branch as a replaced source), which
                // retires this authority and forces a fresh acquisition.
                await handleRefreshResult({ ...input, result: recovery });
                return;
            }
            await applyStatusMutation(async () => {
                if (!input.isCurrent()) return;
                input.state.refreshIssueCode = null;
                const recoveredAtMs = now();
                await publishFollowStatus(
                    input.sessionId,
                    input.state.actual?.resource ?? input.state.source?.resource ?? null,
                    'active',
                    'follow_refresh_resynced',
                    {
                        v: 1,
                        code: issueCode,
                        retryable: false,
                        observedAtMs: recoveredAtMs,
                    },
                    recoveredAtMs,
                );
            });
            return;
        }
        if (input.state.refreshIssueCode === 'follow_refresh_resync_required') {
            return;
        }
        if (input.state.refreshIssueCode) {
            await applyStatusMutation(async () => {
                if (!input.isCurrent() || !input.state.refreshIssueCode) return;
                const recoveredIssueCode = input.state.refreshIssueCode;
                input.state.refreshIssueCode = null;
                const recoveredAtMs = now();
                await publishFollowStatus(
                    input.sessionId,
                    input.state.actual?.resource ?? input.state.source?.resource ?? null,
                    'active',
                    'follow_refresh_recovered',
                    {
                        v: 1,
                        code: recoveredIssueCode,
                        retryable: false,
                        observedAtMs: recoveredAtMs,
                    },
                    recoveredAtMs,
                );
            });
        }
    };

    const publishRefreshFailure = async (
        sessionId: string,
        state: SessionFollowState,
        isCurrent: () => boolean,
        statusPublicationMode: RefreshStatusPublicationMode,
    ): Promise<void> => {
        const operation = async (): Promise<void> => {
            if (!isCurrent()) return;
            const issueCode = state.refreshIssueCode
                === 'follow_refresh_gap_or_cursor_expired'
                ? 'follow_refresh_resync_failed'
                : 'follow_refresh_failed';
            state.refreshIssueCode = issueCode;
            const observedAtMs = now();
            await publishFollowStatus(
                sessionId,
                state.actual?.resource ?? state.source?.resource ?? null,
                'error',
                issueCode,
                {
                    v: 1,
                    code: issueCode,
                    retryable: true,
                    observedAtMs,
                },
                observedAtMs,
            );
        };
        if (statusPublicationMode === 'inline') {
            await operation();
        } else {
            await runSessionExclusive(sessionId, operation);
        }
    };

    const startTranscriptRefresh = (
        sessionId: string,
        state: SessionFollowState,
        statusPublicationMode: RefreshStatusPublicationMode,
    ): Promise<void> => {
        let pump: Promise<void>;
        let refreshSource: DesiredFollowSource | null = null;
        pump = (async () => {
            do {
                state.refreshPending = false;
                refreshSource = state.source;
                const refreshActual = state.actual;
                const refreshAuthorityEpoch = state.authorityEpoch;
                const viewerRefreshes: FollowDemandRecord[] = [];
                const sessionLeases = viewerLeasesBySessionId.get(sessionId);
                if (sessionLeases) {
                    for (const record of sessionLeases.values()) {
                        if (
                            record.acceptedTailCursor !== null
                            && record.requestTranscriptRefresh !== null
                        ) {
                            viewerRefreshes.push(record);
                        }
                    }
                }
                if (viewerRefreshes.length > 0) {
                    const refreshGroups: Array<Readonly<{
                        cursor: string;
                        representative: FollowDemandRecord;
                        delivery: FollowDemandRecord['refreshDelivery'];
                    }>> = [];
                    const ordinaryRefreshByCursor = new Map<
                        string,
                        (typeof refreshGroups)[number]
                    >();
                    for (const record of viewerRefreshes) {
                        const cursor = record.acceptedTailCursor!;
                        if (record.refreshDelivery === 'scoped_listener') {
                            refreshGroups.push({
                                cursor,
                                representative: record,
                                delivery: record.refreshDelivery,
                            });
                            continue;
                        }
                        if (ordinaryRefreshByCursor.has(cursor)) continue;
                        const group = {
                            cursor,
                            representative: record,
                            delivery: record.refreshDelivery,
                        } as const;
                        ordinaryRefreshByCursor.set(cursor, group);
                        refreshGroups.push(group);
                    }
                    await Promise.all(refreshGroups.map(async (group) => {
                        const record = group.representative;
                        const isCurrent = () =>
                            state.source === refreshSource
                            && state.authorityEpoch === refreshAuthorityEpoch
                            && (
                                refreshActual === null
                                || (
                                    state.actual === refreshActual
                                    && !refreshActual.released
                                )
                            )
                            && state.suspensionReasons.size === 0
                            && (
                                group.delivery === 'session_invalidation'
                                    ? (() => {
                                        const currentSessionLeases = viewerLeasesBySessionId.get(sessionId);
                                        if (!currentSessionLeases) return false;
                                        for (const currentRecord of currentSessionLeases.values()) {
                                            if (
                                                currentRecord.refreshDelivery === 'session_invalidation'
                                                && currentRecord.acceptedTailCursor === group.cursor
                                                && currentRecord.requestTranscriptRefresh !== null
                                            ) {
                                                return true;
                                            }
                                        }
                                        return false;
                                    })()
                                    : viewerLeasesById.get(
                                        viewerLeaseKey(record.sessionId, record.leaseId),
                                    ) === record
                            );
                        try {
                            const result = await record.requestTranscriptRefresh!(
                                group.cursor,
                                isCurrent,
                            );
                            await handleRefreshResult({
                                sessionId,
                                state,
                                result,
                                isCurrent,
                                statusPublicationMode,
                            });
                        } catch {
                            if (isCurrent()) {
                                await publishRefreshFailure(
                                    sessionId,
                                    state,
                                    isCurrent,
                                    statusPublicationMode,
                                );
                            }
                        }
                    }));
                } else {
                    const actual = state.actual;
                    if (!actual?.requestTranscriptRefresh) continue;
                    try {
                        const result = await actual.requestTranscriptRefresh();
                        if (
                            state.actual !== actual
                            || actual.released
                            || state.source !== refreshSource
                        ) {
                            continue;
                        }
                        await handleRefreshResult({
                            sessionId,
                            state,
                            result,
                            isCurrent: () =>
                                state.actual === actual
                                && !actual.released
                                && state.source === refreshSource,
                            statusPublicationMode,
                        });
                    } catch {
                        const isCurrent = () =>
                            state.actual === actual
                            && !actual.released
                            && state.source === refreshSource;
                        if (!isCurrent()) continue;
                        await publishRefreshFailure(
                            sessionId,
                            state,
                            isCurrent,
                            statusPublicationMode,
                        );
                    }
                }
            } while (
                state.refreshPending
                && !disposed
                && hasDemand(sessionId)
                && state.suspensionReasons.size === 0
                && state.source === refreshSource
                && refreshSource?.resource?.retirementSignal?.aborted !== true
            );
        })().finally(() => {
            if (state.refreshInFlight !== pump) {
                return;
            }
            state.refreshInFlight = null;
            const pendingResource = state.source?.resource;
            if (
                !state.refreshPending
                || !pendingResource
            ) {
                state.refreshPending = false;
                return;
            }
            if (state.suspensionReasons.size > 0) {
                return;
            }
            if (!hasCurrentTranscriptDemand({ sessionId, resource: pendingResource })) {
                state.refreshPending = false;
                return;
            }
            return startTranscriptRefresh(
                sessionId,
                state,
                statusPublicationMode,
            );
        });
        state.refreshInFlight = pump;
        return pump;
    };

    const scheduleExpiry = (leaseId: string, sessionId: string): void => {
        const recordKey = viewerLeaseKey(sessionId, leaseId);
        const record = viewerLeasesById.get(recordKey);
        if (!record || record.refreshDelivery !== 'session_invalidation') return;
        clearViewerTimer(record);
        record.expiryTimer = setTimer(() => {
            void runSessionExclusive(sessionId, async () => {
                const current = viewerLeasesById.get(recordKey);
                if (current !== record) return;
                forgetViewerLease(recordKey);
                await reconcile(sessionId, {
                    activeReason: 'background_follow',
                    propagateAcquisitionError: false,
                });
            });
        }, Math.max(0, record.expiresAtMs - now()));
    };

    const releaseSessionNow = async (
        sessionId: string,
        reason: 'archived' | 'connected_account_invalidated',
    ): Promise<Readonly<{
        releasedAttachedLeases: number;
        releasedBackgroundLease: boolean;
    }>> => {
        const attachedLeaseKeys = [...(viewerLeasesBySessionId.get(sessionId)?.keys() ?? [])];
        const hadBackgroundPolicy =
            backgroundFollowEnabledBySessionId.get(sessionId) === true;
        for (const recordKey of attachedLeaseKeys) {
            forgetViewerLease(recordKey);
        }
        backgroundFollowEnabledBySessionId.delete(sessionId);
        const state = statesBySessionId.get(sessionId);
        const releaseResult = state
            ? await releaseActual(sessionId, state, {
                status: 'paused',
                reason,
            }, {
                kind: 'manager_terminal',
            })
            : 'none';
        if (state) {
            await retryPendingFollowStatus(sessionId, state);
        }
        state?.source?.removeRetirementListener?.();
        statesBySessionId.delete(sessionId);
        // Only the takeover that paused following may end the pause.
        if (state?.suspensionReasons.has('takeover')) {
            stateFor(sessionId).suspensionReasons.add('takeover');
        }
        return {
            releasedAttachedLeases: attachedLeaseKeys.length,
            releasedBackgroundLease:
                releaseResult === 'released'
                && hadBackgroundPolicy
                && attachedLeaseKeys.length === 0,
        };
    };

    return {
        async renewViewer(input: Readonly<{
            sessionId: string;
            leaseId: string;
            ttlMs: number;
            acceptedTailCursor: string | null;
            matchesRequest: (expected: ExpectedCurrentExternalSessionLinkIdentity) => boolean;
            readCurrent: (admission: ViewerFollowAdmission) => Promise<'current' | 'retired' | 'unavailable'>;
        }>) {
            const outcome = await runSessionExclusive(input.sessionId, async () => {
                pruneExpiredViewerLeases(input.sessionId);
                const recordKey = viewerLeaseKey(input.sessionId, input.leaseId);
                const record = viewerLeasesById.get(recordKey);
                if (record?.refreshDelivery !== 'session_invalidation' || !record.admission) return null;
                if (!input.matchesRequest(record.admission.expectedIdentity)) return { kind: 'request_mismatch' } as const;
                const occurrenceRetired = () => record.retirementSignal?.aborted === true;
                const current = occurrenceRetired() ? 'retired' : await input.readCurrent(record.admission);
                if (current === 'retired' || occurrenceRetired()) {
                    const settlements = removeReplacedViewerDemands(input.sessionId, (viewer) => viewer.sourceKey === record.sourceKey);
                    await retireFollowSource(input.sessionId, stateFor(input.sessionId), record.sourceKey, null);
                    return { kind: 'retired', settlements } as const;
                }
                if (current === 'unavailable') {
                    throw new ExternalSessionFollowFailureError('agent_unavailable', 'The admitted viewer link is temporarily unavailable');
                }
                clearViewerTimer(record);
                record.expiresAtMs = now() + input.ttlMs;
                record.acceptedTailCursor = record.requestTranscriptRefresh && input.acceptedTailCursor?.trim()
                    ? input.acceptedTailCursor : null;
                scheduleExpiry(record.leaseId, record.sessionId);
                return {
                    kind: 'renewed', leaseId: record.leaseId, expiresAtMs: record.expiresAtMs,
                    acceptedTailCursor: record.acceptedTailCursor,
                } as const;
            });
            if (outcome?.kind === 'retired') {
                await Promise.allSettled(outcome.settlements.map(async (settle) => await settle()));
                throw new ExternalSessionFollowFailureError('source_retired', 'The admitted viewer link was retired');
            }
            return outcome;
        },

        async attach(input: Readonly<{
            sessionId: string;
            leaseId?: string | null;
            ttlMs: number;
            acceptedTailCursor?: string | null;
            resource?: ExternalSessionFollowResource;
            acquireFollowLease?: FollowLeaseAcquirer;
            requestTranscriptRefresh?: CursorRefreshRequester;
            admission?: ViewerFollowAdmission;
            admittedSession?: FollowStatusAdmission;
        }>) {
            return await runSessionExclusive(input.sessionId, async () => {
                if (disposed) {
                    throw new ExternalSessionFollowFailureError(
                        'daemon_unavailable',
                        'External Session follow lease manager is disposed',
                    );
                }
                const attached = admitViewerLease({
                    sessionId: input.sessionId,
                    leaseId: input.leaseId,
                    ttlMs: input.ttlMs,
                });
                const recordKey = viewerLeaseKey(input.sessionId, attached.leaseId);
                const existing = viewerLeasesById.get(recordKey);
                clearViewerTimer(existing);
                updateSource(
                    input.sessionId,
                    input.acquireFollowLease,
                    input.requestTranscriptRefresh,
                    input.resource,
                );
                setViewerLease(recordKey, {
                    sessionId: input.sessionId,
                    leaseId: attached.leaseId,
                    sourceKey: resourceKey(input.resource ?? stateFor(input.sessionId).source?.resource),
                    expiresAtMs: attached.expiresAtMs,
                    acceptedTailCursor: input.requestTranscriptRefresh
                        && input.resource?.retirementSignal?.aborted !== true
                        && typeof input.acceptedTailCursor === 'string'
                        && input.acceptedTailCursor.trim().length > 0
                        ? input.acceptedTailCursor.trim()
                        : null,
                    requestTranscriptRefresh: input.requestTranscriptRefresh ?? null,
                    onSourceReplaced: null,
                    refreshDelivery: 'session_invalidation',
                    expiryTimer: null,
                    ...(input.admission ? { admission: input.admission } : {}),
                    ...(input.resource?.retirementSignal ? { retirementSignal: input.resource.retirementSignal } : {}),
                });
                try {
                    await reconcile(input.sessionId, {
                        activeReason: 'viewer_attached',
                        propagateAcquisitionError: true,
                        ...(input.admission && input.acquireFollowLease ? { admittedAcquirer: input.acquireFollowLease } : {}),
                        ...(input.admittedSession ? { admittedSession: input.admittedSession } : {}),
                    });
                } catch (error) {
                    forgetViewerLease(recordKey);
                    throw error;
                }
                scheduleExpiry(attached.leaseId, input.sessionId);
                const acceptedTailCursor =
                    viewerLeasesById.get(recordKey)?.acceptedTailCursor ?? null;
                return {
                    ...attached,
                    ...(acceptedTailCursor ? { acceptedTailCursor } : {}),
                };
            });
        },

        async attachScoped(input: Readonly<{
            sessionId: string;
            acceptedTailCursor: string | null;
            resource: ExternalSessionFollowResource;
            acquireFollowLease: FollowLeaseAcquirer;
            /** The Session read that admitted this link. */
            admittedSession?: FollowStatusAdmission;
            requestTranscriptRefresh: CursorRefreshRequester;
            onSourceReplaced?: () => Promise<void>;
        }>) {
            const attached = await runSessionExclusive(input.sessionId, async () => {
                if (disposed) {
                    throw new ExternalSessionFollowFailureError(
                        'daemon_unavailable',
                        'External Session follow lease manager is disposed',
                    );
                }
                const leaseId = randomId();
                const recordKey = viewerLeaseKey(input.sessionId, leaseId);
                updateSource(
                    input.sessionId,
                    input.acquireFollowLease,
                    undefined,
                    input.resource,
                );
                setViewerLease(recordKey, {
                    sessionId: input.sessionId,
                    leaseId,
                    sourceKey: resourceKey(input.resource),
                    acceptedTailCursor: input.acceptedTailCursor,
                    requestTranscriptRefresh: input.requestTranscriptRefresh,
                    onSourceReplaced: input.onSourceReplaced ?? null,
                    refreshDelivery: 'scoped_listener',
                });
                let reconciliation: Awaited<ReturnType<typeof reconcile>>;
                try {
                    reconciliation = await reconcile(input.sessionId, {
                        activeReason: 'viewer_attached',
                        propagateAcquisitionError: true,
                        ...(input.admittedSession ? { admittedAcquirer: input.acquireFollowLease, admittedSession: input.admittedSession } : {}),
                    });
                } catch (error) {
                    forgetViewerLease(recordKey);
                    throw error;
                }
                const state = stateFor(input.sessionId);
                const acceptedTailCursor = input.acceptedTailCursor?.trim()
                    || reconciliation.followLease?.readAcceptedCursor?.()?.trim()
                    || state.actual?.readAcceptedCursor?.()?.trim()
                    || null;
                if (!acceptedTailCursor) {
                    forgetViewerLease(recordKey);
                    await reconcile(input.sessionId, {
                        activeReason: 'background_follow',
                        propagateAcquisitionError: false,
                    });
                    throw new ExternalSessionFollowFailureError(
                        'follow_unavailable',
                        'External Session follow did not establish an accepted cursor',
                    );
                }
                const record = viewerLeasesById.get(recordKey);
                if (!record) {
                    throw new ExternalSessionFollowFailureError(
                        'follow_unavailable',
                        'External Session scoped follow retired during admission',
                    );
                }
                record.acceptedTailCursor = acceptedTailCursor;
                return { leaseId, acceptedTailCursor };
            });
            let released = false;
            return Object.freeze({
                leaseId: attached.leaseId,
                acceptedTailCursor: attached.acceptedTailCursor,
                release: async () => {
                    if (released) return;
                    released = true;
                    await runSessionExclusive(input.sessionId, async () => {
                        forgetViewerLease(
                            viewerLeaseKey(input.sessionId, attached.leaseId),
                        );
                        await reconcile(input.sessionId, {
                            activeReason: 'background_follow',
                            propagateAcquisitionError: false,
                        });
                    });
                },
            });
        },

        async detach(input: Readonly<{ sessionId: string; leaseId: string }>) {
            return await runSessionExclusive(input.sessionId, async () => {
                const detached = detachViewerLease(input);
                if (!detached.detached) return detached;
                await reconcile(input.sessionId, {
                    activeReason: 'background_follow',
                    propagateAcquisitionError: false,
                });
                return detached;
            });
        },

        async setBackgroundFollowEnabled(input: Readonly<{
            sessionId: string;
            enabled: boolean;
            expectedLinkGeneration?: string;
            resource?: ExternalSessionFollowResource;
            acquireFollowLease?: FollowLeaseAcquirer;
            admitAcquisition?: true;
        }>) {
            return await runSessionExclusive(input.sessionId, async () => {
                if (disposed) {
                    throw new ExternalSessionFollowFailureError(
                        'daemon_unavailable',
                        'External Session follow lease manager is disposed',
                    );
                }
                const currentGeneration = statesBySessionId.get(input.sessionId)?.source?.resource?.linkGeneration;
                if (
                    input.expectedLinkGeneration !== undefined
                    && currentGeneration !== undefined
                    && input.expectedLinkGeneration !== currentGeneration
                ) {
                    return {
                        enabled: backgroundFollowEnabledBySessionId.get(input.sessionId) === true,
                        leaseAcquired: false,
                    } as const;
                }
                backgroundFollowEnabledBySessionId.set(input.sessionId, input.enabled);
                updateSource(
                    input.sessionId,
                    input.acquireFollowLease,
                    undefined,
                    input.resource,
                );
                const result = await reconcile(input.sessionId, {
                    activeReason: countActiveViewerLeases(input.sessionId) > 0
                        ? 'viewer_attached'
                        : 'background_follow',
                    propagateAcquisitionError: input.enabled,
                    ...(input.admitAcquisition ? { admittedAcquirer: input.acquireFollowLease } : {}),
                });
                return result.acquired && result.followLease
                    ? {
                        enabled: input.enabled,
                        leaseAcquired: true,
                        followLease: result.followLease,
                    } as const
                    : { enabled: input.enabled, leaseAcquired: false } as const;
            });
        },

        async archiveSession(input: Readonly<{
            sessionId: string;
            preserveBackgroundFollow?: boolean;
        }>) {
            return await runSessionExclusive(input.sessionId, async () => {
                if (disposed) {
                    throw new ExternalSessionFollowFailureError(
                        'daemon_unavailable',
                        'External Session follow lease manager is disposed',
                    );
                }
                if (input.preserveBackgroundFollow === true) {
                    backgroundFollowEnabledBySessionId.set(
                        input.sessionId,
                        true,
                    );
                }
                const attachedLeaseKeys = [...(viewerLeasesBySessionId.get(input.sessionId)?.keys() ?? [])];
                for (const recordKey of attachedLeaseKeys) {
                    forgetViewerLease(recordKey);
                }

                const backgroundFollowEnabled =
                    backgroundFollowEnabledBySessionId.get(input.sessionId)
                    === true;
                const existingState = statesBySessionId.get(input.sessionId);
                if (!existingState && !backgroundFollowEnabled) {
                    return {
                        releasedAttachedLeases: attachedLeaseKeys.length,
                        releaseSettled: true,
                    } as const;
                }
                const state = existingState ?? stateFor(input.sessionId);
                const reacquisitionCursor =
                    backgroundFollowEnabled
                        ? state.actual?.readAcceptedCursor?.()?.trim() || null
                        : null;
                state.authorityEpoch += 1;
                state.suspensionReasons.add('session_archived');
                const releaseResult = await releaseActual(
                    input.sessionId,
                    state,
                    {
                        status: 'paused',
                        reason: 'session_archived',
                    },
                );
                if (backgroundFollowEnabled && reacquisitionCursor !== null) {
                    state.reacquisitionCursor = reacquisitionCursor;
                    state.refreshPending = true;
                }
                if (releaseResult === 'none' && backgroundFollowEnabled) {
                    await publishFollowStatus(
                        input.sessionId,
                        state.source?.resource ?? null,
                        'paused',
                        'session_archived',
                    );
                }
                return {
                    releasedAttachedLeases: attachedLeaseKeys.length,
                    releaseSettled: releaseResult !== 'retained',
                } as const;
            });
        },

        async suspendSession(input: Readonly<{
            sessionId: string;
            reason: string;
        }>) {
            return await runSessionExclusive(input.sessionId, async () => {
                const state = stateFor(input.sessionId);
                let hasViewerCatchUp = false;
                const sessionLeases = viewerLeasesBySessionId.get(input.sessionId);
                if (sessionLeases) {
                    for (const record of sessionLeases.values()) {
                        if (
                            record.acceptedTailCursor !== null
                            && (
                                record.requestTranscriptRefresh !== null
                                || state.source?.requestTranscriptRefresh !== null
                            )
                        ) {
                            hasViewerCatchUp = true;
                            break;
                        }
                    }
                }
                const reacquisitionCursor = hasViewerCatchUp
                    ? null
                    : state.actual?.readAcceptedCursor?.()?.trim() || null;
                const shouldCatchUpAfterResume = hasDemand(input.sessionId)
                    && (
                        reacquisitionCursor !== null
                        || hasViewerCatchUp
                    );
                state.authorityEpoch += 1;
                state.suspensionReasons.add(input.reason);
                const releaseResult = await releaseActual(input.sessionId, state, {
                    status: 'paused',
                    reason: input.reason,
                });
                if (shouldCatchUpAfterResume) {
                    state.reacquisitionCursor = reacquisitionCursor;
                    state.refreshPending = true;
                }
                return releaseResult === 'released' || releaseResult === 'fenced';
            });
        },

        isSessionSuspended(input: Readonly<{
            sessionId: string;
            reason?: string;
        }>): boolean {
            const suspensionReasons =
                statesBySessionId.get(input.sessionId)?.suspensionReasons;
            if (!suspensionReasons || suspensionReasons.size === 0) return false;
            return input.reason === undefined
                || suspensionReasons.has(input.reason);
        },

        async resumeSession(input: Readonly<{
            sessionId: string;
            reason: string;
        }>) {
            return await runSessionExclusive(input.sessionId, async () => {
                if (disposed) {
                    throw new ExternalSessionFollowFailureError(
                        'daemon_unavailable',
                        'External Session follow lease manager is disposed',
                    );
                }
                const state = statesBySessionId.get(input.sessionId);
                if (!state || !state.suspensionReasons.delete(input.reason)) {
                    return { resumed: false, leaseAcquired: false } as const;
                }
                if (state.suspensionReasons.size > 0) {
                    return { resumed: true, leaseAcquired: false } as const;
                }
                if (hasDemand(input.sessionId)) {
                    await publishFollowStatus(
                        input.sessionId,
                        state.source?.resource ?? null,
                        'reacquiring',
                        'follow_suspension_released',
                    );
                }
                const result = await reconcile(input.sessionId, {
                    activeReason: countActiveViewerLeases(input.sessionId) > 0
                        ? 'viewer_attached'
                        : 'background_follow',
                    propagateAcquisitionError: false,
                });
                return {
                    resumed: true,
                    leaseAcquired: result.acquired,
                } as const;
            });
        },

        async releaseSession(input: Readonly<{ sessionId: string }>) {
            return await runSessionExclusive(input.sessionId, async () =>
                await releaseSessionNow(input.sessionId, 'archived'));
        },

        async releaseSessionsForCredentialInvalidation() {
            return await runBarrierExclusive(async () => {
                const sessionIds = new Set([
                    ...statesBySessionId.keys(),
                    ...backgroundFollowEnabledBySessionId.keys(),
                    ...viewerLeasesBySessionId.keys(),
                ]);
                // Inventory changes do not retire an admitted host operation.
                // Its scoped listener and source retirement signal own that
                // lifetime; dropping it here leaves the live subscriber ready
                // with no observation demand to advance its cursor.
                for (const record of viewerLeasesById.values()) {
                    if (record.refreshDelivery === 'scoped_listener') {
                        sessionIds.delete(record.sessionId);
                    }
                }
                for (const sessionId of sessionIds) {
                    await releaseSessionNow(
                        sessionId,
                        'connected_account_invalidated',
                    );
                }
                return { releasedSessions: sessionIds.size } as const;
            });
        },

        async dispose() {
            return await runBarrierExclusive(async () => {
                if (disposed) return;
                disposed = true;
                for (const record of viewerLeasesById.values()) clearViewerTimer(record);
                viewerLeasesById.clear();
                viewerLeasesBySessionId.clear();
                backgroundFollowEnabledBySessionId.clear();
                for (const [sessionId, state] of statesBySessionId) {
                    state.source?.removeRetirementListener?.();
                    await releaseActual(sessionId, state, {
                        status: 'paused',
                        reason: 'daemon_disconnected',
                    }, {
                        kind: 'manager_terminal',
                    });
                    await retryPendingFollowStatus(sessionId, state);
                }
                statesBySessionId.clear();
            });
        },

        countActiveLeases(sessionId: string): number {
            return countActiveViewerLeases(sessionId);
        },

        isBackgroundFollowEnabled(sessionId: string): boolean {
            return backgroundFollowEnabledBySessionId.get(sessionId) ?? false;
        },

        hasBackgroundFollowLease(sessionId: string): boolean {
            return backgroundFollowEnabledBySessionId.get(sessionId) === true
                && Boolean(statesBySessionId.get(sessionId)?.actual);
        },

        hasTranscriptDemand(input: Readonly<{
            sessionId: string;
            resource: ExternalSessionFollowResource;
        }>): boolean {
            return hasCurrentTranscriptDemand(input);
        },

        async requestTranscriptRefresh(input: Readonly<{
            sessionId: string;
            resource: ExternalSessionFollowResource;
        }>) {
            if (!hasDemand(input.sessionId)) {
                return { requested: false, reason: 'not-demanded' } as const;
            }
            const state = statesBySessionId.get(input.sessionId);
            const expectedKey = resourceKey(input.resource);
            if (!state?.source) {
                return { requested: false, reason: 'not-demanded' } as const;
            }
            if (
                state.source.key !== expectedKey
                || (state.actual && state.actual.key !== expectedKey)
            ) {
                return { requested: false, reason: 'stale-source' } as const;
            }
            if (!hasCurrentTranscriptDemand(input)) {
                return { requested: false, reason: 'not-demanded' } as const;
            }
            let hasCursorRefresh = false;
            const sessionLeases = viewerLeasesBySessionId.get(input.sessionId);
            if (sessionLeases) {
                for (const record of sessionLeases.values()) {
                    if (
                        record.acceptedTailCursor !== null
                        && (
                            record.requestTranscriptRefresh !== null
                            || state.source?.requestTranscriptRefresh !== null
                        )
                    ) {
                        hasCursorRefresh = true;
                        break;
                    }
                }
            }
            if (
                !hasCursorRefresh
                && !state.actual?.requestTranscriptRefresh
                && state.acquisitionKey !== expectedKey
            ) {
                return { requested: false, reason: 'unavailable' } as const;
            }
            if (
                !hasCursorRefresh
                && !state.actual?.requestTranscriptRefresh
                && state.acquisitionKey === expectedKey
            ) {
                state.refreshPending = true;
                return { requested: true, coalesced: true } as const;
            }
            if (state.refreshInFlight) {
                state.refreshPending = true;
                return { requested: true, coalesced: true } as const;
            }
            await startTranscriptRefresh(
                input.sessionId,
                state,
                'session_exclusive',
            );
            return { requested: true, coalesced: false } as const;
        },
    };
}
