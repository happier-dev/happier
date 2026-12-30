import type { SessionPendingRequest } from '@happier-dev/session-core/pending';
import { resolvePendingRequestAttentionReasonV1 } from '@happier-dev/protocol/sessions/personal/attention';
import type { Settings } from '@/sync/domains/settings/settings';

export type PendingOccurrenceOrder = Settings['inboxShowFirst'];
export type PendingOccurrenceKind = 'approval' | 'wait' | 'continue' | 'other';
export type PendingOccurrenceRank = Readonly<{
    kind: PendingOccurrenceKind;
    createdAt: number | null;
    requestId: string;
}>;
type Scope = Readonly<{ serverId: string; sessionId: string }>;
export type ScopedPendingOccurrenceRank = PendingOccurrenceRank & Scope;

export function rankPendingRequest(request: SessionPendingRequest): PendingOccurrenceRank {
    const kind = resolvePendingRequestAttentionReasonV1(request) === 'permission_required'
        ? 'approval' : request.questionV1?.mode ?? 'other';
    return { kind, createdAt: request.createdAt, requestId: request.id };
}

const HOLDING_UP_WORK_RANK: Readonly<Record<PendingOccurrenceKind, number>> = {
    approval: 0, wait: 1, continue: 2, other: 3,
};

function compareId(left: string, right: string): number {
    return left < right ? -1 : left > right ? 1 : 0;
}

export function comparePendingOccurrences(
    left: ScopedPendingOccurrenceRank, right: ScopedPendingOccurrenceRank, order?: PendingOccurrenceOrder,
): number {
    const priority = order === 'oldest'
        ? Number(right.kind === 'approval') - Number(left.kind === 'approval')
        : HOLDING_UP_WORK_RANK[left.kind] - HOLDING_UP_WORK_RANK[right.kind];
    if (priority !== 0) return priority;
    const leftAt = Number.isFinite(left.createdAt) ? left.createdAt : null;
    const rightAt = Number.isFinite(right.createdAt) ? right.createdAt : null;
    if (leftAt !== rightAt) {
        if (leftAt === null) return 1;
        if (rightAt === null) return -1;
        return leftAt - rightAt;
    }
    return compareId(left.serverId, right.serverId)
        || compareId(left.sessionId, right.sessionId)
        || compareId(left.requestId, right.requestId);
}

function compareRequestsWithinSession(left: SessionPendingRequest, right: SessionPendingRequest, order?: PendingOccurrenceOrder): number {
    // All requests in this list share a Home and Session.
    const scope = { serverId: '', sessionId: '' };
    return comparePendingOccurrences({ ...rankPendingRequest(left), ...scope }, { ...rankPendingRequest(right), ...scope }, order);
}

export function sortSessionPendingRequests<T extends SessionPendingRequest>(requests: readonly T[], order?: PendingOccurrenceOrder): T[] {
    return [...requests].sort((left, right) => compareRequestsWithinSession(left, right, order));
}

export function selectFirstSessionPendingRequest<T extends SessionPendingRequest>(
    requests: readonly T[], order?: PendingOccurrenceOrder,
): T | null {
    let first: T | null = null;
    for (const request of requests) {
        if (!first || compareRequestsWithinSession(request, first, order) < 0) first = request;
    }
    return first;
}
