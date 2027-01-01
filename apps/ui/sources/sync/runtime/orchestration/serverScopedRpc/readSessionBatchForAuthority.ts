import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import type { ServerFetchOptions } from '@/sync/http/client';
import type { RequestOriginDeclaration } from '@happier-dev/protocol/telemetryRequestOrigin';
import { SESSION_READ_BATCH_DECISION_HISTORY_PROJECTION, SESSION_READ_BATCH_OWNER_METADATA_PROJECTION, SessionReadBatchRequestV1Schema, SessionReadBatchResponseV1Schema,
    type SessionReadBatchResponseV1 } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { SESSION_OWNER_METADATA_BATCH_MEDIA_TYPE, unpackSessionOwnerMetadataBatchV1 } from '@happier-dev/protocol/sessions/read/sessionOwnerMetadataBatchV1';
import { createServerHttpRequestBodyItemBudgetV1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import { OperationUpdateRequiredV1AnswerSchema, type OperationUpdateRequiredV1 } from '@happier-dev/protocol/compat/operationUpdateRequiredV1';
import type { ServerAccountRequestAuthority } from './createServerRequestWithServerScope';
import type { CapturedServerReadTransport } from './capturedServerReadTransport';
import { createScopedBatchResolutionSingleFlight, type ScopedBatchResolutionContext } from './scopedResolutionSingleFlight';

type SessionReadPart = SessionReadBatchResponseV1['results'][number] & Readonly<{ requestId?: string }>;
const sessionParts = createScopedBatchResolutionSingleFlight<SessionReadPart>({ materializePhysicalChunks: true });

type ActiveSessionPartsDemand = Readonly<{
    groupKey: string;
    includeSnapshot: boolean;
    ownerMetadataOnly: boolean;
    decisionHistory: boolean;
    includeTurns: boolean;
    turnIds: ReadonlySet<string> | null;
    includeMessages: boolean;
    initialTranscript: 'main' | null;
    latestMessageOnly: true | null;
    frontiersKey: string | null;
    execute: (
        ids: readonly string[],
        signal: AbortSignal,
        publish: (values: ReadonlyMap<string, SessionReadPart>) => void,
    ) => Promise<ReadonlyMap<string, SessionReadPart>>;
}>;
type ActiveReadScope = object | string;
// Tracks active non-fresh in-flight demands per (scope, compatibilityKey, sessionId) so
// subset readers (e.g. detail/list-projection without turns) join an already-in-flight
// superset read (e.g. snapshot+turns+initialTranscript) for the same Account & Session.
const activeSessionPartsByScope = new Map<ActiveReadScope, Map<string, Map<string, Set<ActiveSessionPartsDemand>>>>();

function normalizeBatchTurnIds(turnIds?: readonly string[]): string[] | undefined {
    if (!turnIds || turnIds.length === 0) return undefined;
    const unique = [...new Set(turnIds.map(id => id.trim()).filter(Boolean))].sort();
    return unique.length > 0 ? unique : undefined;
}

function isDemandSatisfiedBy(candidate: ActiveSessionPartsDemand, demand: ActiveSessionPartsDemand): boolean {
    if (demand.includeSnapshot && !candidate.includeSnapshot) return false;
    if (demand.includeSnapshot && !demand.ownerMetadataOnly && candidate.ownerMetadataOnly) return false;
    if (candidate.decisionHistory !== demand.decisionHistory) return false;
    if (demand.includeTurns) {
        if (!candidate.includeTurns) return false;
        const candidateHasAllTurns = candidate.initialTranscript === null && candidate.turnIds === null;
        if (!candidateHasAllTurns) {
            if (demand.initialTranscript === null && demand.turnIds === null) return false;
            if (demand.turnIds !== null) {
                if (!candidate.turnIds) return false;
                for (const id of demand.turnIds) {
                    if (!candidate.turnIds.has(id)) return false;
                }
            }
        }
    }
    if (demand.initialTranscript !== null && candidate.initialTranscript !== demand.initialTranscript) return false;
    if (demand.includeMessages) {
        if (!candidate.includeMessages) return false;
        if (candidate.latestMessageOnly !== demand.latestMessageOnly) return false;
        if (candidate.frontiersKey !== demand.frontiersKey) return false;
    }
    return true;
}

function findSatisfyingActiveSuperset(
    scope: ActiveReadScope,
    compatibilityKey: string,
    sessionId: string,
    demand: ActiveSessionPartsDemand,
): ActiveSessionPartsDemand | null {
    const candidates = activeSessionPartsByScope.get(scope)?.get(compatibilityKey)?.get(sessionId);
    if (!candidates) return null;
    for (const candidate of candidates) {
        if (candidate.groupKey !== demand.groupKey && isDemandSatisfiedBy(candidate, demand)) {
            return candidate;
        }
    }
    return null;
}

function registerActiveSessionPartsDemand(
    scope: ActiveReadScope,
    compatibilityKey: string,
    sessionIds: readonly string[],
    demand: ActiveSessionPartsDemand,
): () => void {
    let byCompatibility = activeSessionPartsByScope.get(scope);
    if (!byCompatibility) {
        byCompatibility = new Map();
        activeSessionPartsByScope.set(scope, byCompatibility);
    }
    let bySessionId = byCompatibility.get(compatibilityKey);
    if (!bySessionId) {
        bySessionId = new Map();
        byCompatibility.set(compatibilityKey, bySessionId);
    }
    for (const id of sessionIds) {
        let demands = bySessionId.get(id);
        if (!demands) {
            demands = new Set();
            bySessionId.set(id, demands);
        }
        demands.add(demand);
    }
    let released = false;
    return () => {
        if (released) return;
        released = true;
        const compatMap = activeSessionPartsByScope.get(scope);
        const sessionMap = compatMap?.get(compatibilityKey);
        if (!compatMap || !sessionMap) return;
        for (const id of sessionIds) {
            const demands = sessionMap.get(id);
            if (!demands) continue;
            demands.delete(demand);
            if (demands.size === 0) sessionMap.delete(id);
        }
        if (sessionMap.size === 0) compatMap.delete(compatibilityKey);
        if (compatMap.size === 0) activeSessionPartsByScope.delete(scope);
    };
}

export class SessionPartsHttpError extends Error {
    constructor(readonly httpStatus: number, readonly body: unknown, readonly updateRequired?: OperationUpdateRequiredV1) {
        super('Session batch unavailable');
    }
}

/** A response arrived, but cannot supply the exact Session parts requested. */
export class SessionPartsInvalidResponseError extends Error {
    constructor() { super('Invalid Session batch response'); }
}

export type SessionPartsReadOptions = Readonly<{
    request: (path: string, init: RequestInit, options?: ServerFetchOptions) => Promise<Response>;
    readTransport?: CapturedServerReadTransport;
    sessionIds: readonly string[];
    underSessionId?: string;
    includeSnapshot: boolean;
    /** A nonpublishing caller needs the admitted metadata and key tuple only. */
    ownerMetadataOnly?: true;
    decisionHistory?: true;
    includeTurns?: boolean;
    turnIds?: readonly string[];
    includeMessages: boolean;
    latestMessageOnly?: true;
    messageAfterSeqBySessionId?: ReadonlyMap<string, number>;
    initialTranscript?: 'main';
    accessProjectionVersion?: 1;
    signal?: AbortSignal;
    fresh?: boolean;
    retry?: 'none';
    assertCurrent: () => void;
    /** Validated parts from each settled physical batch, fenced per borrower. */
    onResult?: (sessionId: string, part: SessionReadPart, chunk: ScopedBatchResolutionContext) => void;
}>;

const REQUEST_ORIGIN = {
    owner: 'session-detail', purpose: 'read-session-parts',
    callSite: 'sync/runtime/orchestration/serverScopedRpc/readSessionBatchForAuthority.ts#prepareSessionPartsRead',
} satisfies RequestOriginDeclaration;

/** The one parsed Session-parts acquisition owner; admission and opening remain per borrower. */
export function prepareSessionPartsRead(params: Omit<SessionPartsReadOptions, 'sessionIds'>) {
    const assertCurrent = () => {
        params.assertCurrent();
        // Hermes AbortSignal implementations need not expose throwIfAborted.
        if (params.signal?.aborted) throw params.signal.reason ?? Object.assign(new Error('Session batch cancelled'), { name: 'AbortError' });
    };
    assertCurrent();
    const frontiers = params.messageAfterSeqBySessionId;
    const normalizedTurnIds = normalizeBatchTurnIds(params.turnIds);
    const demand = SessionReadBatchRequestV1Schema.parse({ sessionIds: [], includeSnapshot: params.includeSnapshot,
        includeMessages: params.includeMessages, includeTurns: params.includeTurns,
        ...(normalizedTurnIds ? { turnIds: normalizedTurnIds } : {}),
        ...(params.latestMessageOnly && { latestMessageOnly: params.latestMessageOnly }),
        ...(frontiers && { messageAfterSeqs: [] }),
        accessProjectionVersion: params.accessProjectionVersion, underSessionId: params.underSessionId });
    const includeTurns = demand.includeSnapshot && demand.includeTurns !== false;
    const emptyBody = { ...demand, includeTurns };
    const transport = params.readTransport;
    const transportKey = transport?.key;
    const scope = transport?.scope ?? transportKey;
    const ownerMetadataOnly = params.ownerMetadataOnly === true;
    const decisionHistory = params.decisionHistory === true;
    const path = params.initialTranscript === 'main' ? '/v2/sessions/read-batch?initialTranscript=main'
        : decisionHistory ? `/v2/sessions/read-batch?projection=${SESSION_READ_BATCH_DECISION_HISTORY_PROJECTION}`
        : ownerMetadataOnly ? `/v2/sessions/read-batch?projection=${SESSION_READ_BATCH_OWNER_METADATA_PROJECTION}`
        : '/v2/sessions/read-batch';
    const frontiersKey = frontiers ? JSON.stringify([...frontiers.entries()].sort()) : null;
    const groupKey = JSON.stringify([transportKey ?? null, params.includeSnapshot, includeTurns, normalizedTurnIds ?? null, params.includeMessages,
        params.accessProjectionVersion ?? null, params.retry ?? null, params.underSessionId ?? null, params.initialTranscript ?? null,
        params.latestMessageOnly ?? null, frontiers ? [...frontiers.entries()].sort() : null, ownerMetadataOnly, decisionHistory]);
    const compatibilityKey = JSON.stringify([transportKey ?? null, params.accessProjectionVersion ?? null,
        params.retry ?? null, params.underSessionId ?? null]);
    const reservation = sessionParts.reserve(groupKey, { scope, signal: params.signal, fresh: params.fresh || !transport });
    const executePhysicalBatch = async (
        ids: readonly string[],
        signal: AbortSignal,
        publish: (values: ReadonlyMap<string, SessionReadPart>) => void,
    ): Promise<ReadonlyMap<string, SessionReadPart>> => {
        const result = new Map<string, SessionReadPart>();
        let budget = createServerHttpRequestBodyItemBudgetV1(emptyBody);
        const batches: string[][] = [];
        let batch: string[] = [];
        for (const id of ids) {
            const item = frontiers ? [id, frontiers.get(id)] : id;
            if (!budget.tryAdmit(item)) {
                if (!batch.length) throw new Error('Session id exceeds the HTTP request body limit');
                batches.push(batch);
                batch = [];
                budget = createServerHttpRequestBodyItemBudgetV1(emptyBody);
                if (!budget.tryAdmit(item)) throw new Error('Session id exceeds the HTTP request body limit');
            }
            batch.push(id);
        }
        if (batch.length) batches.push(batch);
        for (const sessionIds of batches) {
            const input = SessionReadBatchRequestV1Schema.parse({ ...emptyBody, sessionIds,
                ...(frontiers && { messageAfterSeqs: sessionIds.map(id => frontiers.get(id)) }) });
            const init = { method: 'POST', headers: { 'Content-Type': 'application/json',
                ...(ownerMetadataOnly && { Accept: SESSION_OWNER_METADATA_BATCH_MEDIA_TYPE }) }, body: JSON.stringify(input), signal };
            const consume = async (response: Response) => {
                const requestId = response.headers?.get?.('x-request-id') ?? undefined;
                if (response.ok && ownerMetadataOnly && response.headers.get('content-type') === SESSION_OWNER_METADATA_BATCH_MEDIA_TYPE) {
                    try {
                        return { body: unpackSessionOwnerMetadataBatchV1(new Uint8Array(await response.arrayBuffer()), sessionIds), requestId };
                    } catch { throw new SessionPartsInvalidResponseError(); }
                }
                const payload: unknown = await response.json().catch(() => {
                    // fallback: the status or schema check below rejects an unreadable response.
                    return null;
                });
                if (!response.ok) {
                    const requirement = OperationUpdateRequiredV1AnswerSchema.safeParse(payload);
                    throw new SessionPartsHttpError(response.status, payload, requirement.success ? requirement.data
                        : response.status === 404 ? { kind: 'update_required', operation: 'session.detail', component: 'server',
                            reason: 'session_read_batch_unsupported' } : undefined);
                }
                const parsed = answerReader(SessionReadBatchResponseV1Schema).safeParse(payload);
                if (!parsed.success) throw new SessionPartsInvalidResponseError();
                return { body: parsed.data, requestId };
            };
            const { body, requestId } = transport
                ? await transport.read(path, init, { requestOrigin: REQUEST_ORIGIN, retry: params.retry }, consume)
                : await consume(await params.request(path, init, { requestOrigin: REQUEST_ORIGIN }));
            const expected = new Set(sessionIds);
            const completed = new Map<string, SessionReadPart>();
            for (const row of body.results) {
                if (!expected.delete(row.sessionId)
                    || (row.detail?.status === 200 && row.detail.body.session.id !== row.sessionId)
                    || (row.turns?.status === 200 && row.turns.body.sessionId !== row.sessionId)
                    || (params.includeSnapshot && !row.detail)
                    || (includeTurns && row.detail?.status === 200 && !row.turns)
                    || (params.includeMessages && (!params.includeSnapshot || row.detail?.status === 200) && !row.messages)) {
                    throw new SessionPartsInvalidResponseError();
                }
                completed.set(row.sessionId, requestId && row.detail && row.detail.status !== 200 ? { ...row, requestId } : row);
            }
            if (expected.size) throw new SessionPartsInvalidResponseError();
            for (const [id, row] of completed) result.set(id, row);
            publish(completed);
        }
        return result;
    };
    const ownDemand: ActiveSessionPartsDemand = {
        groupKey,
        includeSnapshot: params.includeSnapshot,
        ownerMetadataOnly,
        decisionHistory,
        includeTurns,
        turnIds: normalizedTurnIds ? new Set(normalizedTurnIds) : null,
        includeMessages: params.includeMessages,
        initialTranscript: params.initialTranscript ?? null,
        latestMessageOnly: params.latestMessageOnly ?? null,
        frontiersKey,
        execute: executePhysicalBatch,
    };
    const onResolved = (id: string, row: SessionReadPart, chunk?: ScopedBatchResolutionContext) => {
        assertCurrent();
        if (!chunk) throw new Error('Session physical chunk completion context is unavailable');
        params.onResult?.(id, row, chunk);
    };
    return {
        release: reservation.release,
        async read(sessionIds: readonly string[]): Promise<ReadonlyMap<string, SessionReadPart>> {
            let unregisterOwn: (() => void) | null = null;
            try {
                assertCurrent();
                const canShareSuperset = !params.fresh && transport !== undefined && scope !== undefined;
                if (!canShareSuperset) {
                    return await reservation.run(sessionIds, executePhysicalBatch, undefined, onResolved);
                }
                const uniqueIds = [...new Set(sessionIds)];
                const borrowedByCandidate = new Map<ActiveSessionPartsDemand, string[]>();
                const ownIds: string[] = [];
                for (const id of uniqueIds) {
                    const superset = findSatisfyingActiveSuperset(scope, compatibilityKey, id, ownDemand);
                    if (superset) {
                        let ids = borrowedByCandidate.get(superset);
                        if (!ids) {
                            ids = [];
                            borrowedByCandidate.set(superset, ids);
                        }
                        ids.push(id);
                    } else {
                        ownIds.push(id);
                    }
                }
                if (borrowedByCandidate.size === 0) {
                    if (ownIds.length > 0) {
                        unregisterOwn = registerActiveSessionPartsDemand(scope, compatibilityKey, ownIds, ownDemand);
                    }
                    return await reservation.run(sessionIds, executePhysicalBatch, undefined, onResolved);
                }
                // Join active supersets synchronously before awaiting so single-flight entries remain live.
                const runs: Promise<ReadonlyMap<string, SessionReadPart>>[] = [];
                for (const [candidate, borrowedIds] of borrowedByCandidate) {
                    const borrowedReservation = sessionParts.reserve(candidate.groupKey, {
                        scope,
                        signal: params.signal,
                        fresh: false,
                    });
                    runs.push(
                        borrowedReservation.run(borrowedIds, candidate.execute, undefined, onResolved)
                            .finally(() => borrowedReservation.release()),
                    );
                }
                if (ownIds.length > 0) {
                    unregisterOwn = registerActiveSessionPartsDemand(scope, compatibilityKey, ownIds, ownDemand);
                    runs.push(reservation.run(ownIds, executePhysicalBatch, undefined, onResolved));
                } else {
                    reservation.release();
                }
                const maps = await Promise.all(runs);
                const merged = new Map<string, SessionReadPart>();
                for (const id of uniqueIds) {
                    for (const partMap of maps) {
                        const row = partMap.get(id);
                        if (row !== undefined) {
                            merged.set(id, row);
                            break;
                        }
                    }
                }
                return merged;
            } finally {
                unregisterOwn?.();
                reservation.release();
                assertCurrent();
            }
        },
    };
}

export async function readSessionParts(params: SessionPartsReadOptions): Promise<ReadonlyMap<string, SessionReadPart>> {
    return await prepareSessionPartsRead(params).read(params.sessionIds);
}

/** Finite exact-Account batch facade; all projections use the same pending-only owner. */
export function readSessionBatchForAuthority(params: Omit<SessionPartsReadOptions, 'request' | 'readTransport'> & Readonly<{
    authority: ServerAccountRequestAuthority;
}>): Promise<ReadonlyMap<string, SessionReadPart>> {
    return readSessionParts({ ...params, request: params.authority.request, readTransport: params.authority.readTransport });
}

export function resetSessionPartsReadsForTests(): void {
    activeSessionPartsByScope.clear();
    sessionParts.reset();
}
