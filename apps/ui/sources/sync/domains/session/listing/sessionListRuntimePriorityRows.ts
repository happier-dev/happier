import type { SessionRuntimeScheduledWake } from '@happier-dev/protocol/sessions/runtime/activity/sessionRuntimeActivity';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import {
    projectUiSessionRuntimeAwareness,
    readSessionRuntimePresentationFreshnessExpirations,
    readSessionRuntimeScheduledWakeDeadline,
    type SessionRuntimePresentationInput,
    type SessionRuntimePresentationState,
} from '@/sync/domains/session/attention/runtimePresentation';

import { buildSessionListRowScopeKey } from './sessionListKeyNormalization';

export type SessionListRuntimePriorityRow = Readonly<{
    id?: string | null;
    serverId?: string | null;
    active?: boolean | null;
    archivedAt?: number | null;
    thinking?: boolean | null;
    latestTurnStatus?: string | null;
    latestReadyEventSeq?: number | null;
    latestReadyEventAt?: number | null;
    hasUnreadMessages?: boolean | null;
    hasPendingPermissionRequests?: boolean | null;
    hasPendingUserActionRequests?: boolean | null;
    lastRuntimeIssue?: unknown | null;
    activeAt?: number | null;
    presence?: unknown;
    thinkingAt?: number | null;
    latestTurnStatusObservedAt?: number | null;
    runtimeActivityState?: 'active' | 'idle' | 'unknown' | null;
    runtimeActivityActiveCount?: number | null;
    runtimeActivityScheduledWake?: SessionRuntimeScheduledWake;
    runtimeActivityObservedAt?: number | null;
    runtimeActivityRevision?: number | null;
    pendingRequestObservedAt?: number | null;
}>;

export type SessionListRuntimePriorityRowStateByServerId = Readonly<
    Record<string, Readonly<Record<string, SessionListRuntimePriorityRow | undefined>> | undefined>
>;

function buildSessionListRuntimePriorityPresentationInput(
    row: SessionListRuntimePriorityRow,
    nowMs: number,
): SessionRuntimePresentationInput {
    return {
        id: row.id,
        serverId: row.serverId,
        active: row.active,
        activeAt: row.activeAt,
        archivedAt: row.archivedAt,
        presence: row.presence,
        thinking: row.thinking,
        thinkingAt: row.thinkingAt,
        latestTurnStatus: row.latestTurnStatus === 'in_progress'
            || row.latestTurnStatus === 'completed'
            || row.latestTurnStatus === 'cancelled'
            || row.latestTurnStatus === 'failed'
            ? row.latestTurnStatus
            : null,
        latestTurnStatusObservedAt: row.latestTurnStatusObservedAt,
        runtimeActivityState: row.runtimeActivityState,
        runtimeActivityActiveCount: row.runtimeActivityActiveCount,
        runtimeActivityScheduledWake: row.runtimeActivityScheduledWake,
        runtimeActivityObservedAt: row.runtimeActivityObservedAt,
        runtimeActivityRevision: row.runtimeActivityRevision,
        hasPendingPermissionRequests: row.hasPendingPermissionRequests,
        hasPendingUserActionRequests: row.hasPendingUserActionRequests,
        pendingRequestObservedAt: row.pendingRequestObservedAt,
        nowMs,
    };
}

type SessionListRuntimePriorityProjection = Readonly<{
    evaluatedAtMs: number;
    nextChangeAtMs: number | null;
    isPriority: boolean;
}>;

// Priority selection and its freshness timer read the same immutable store rows.
// Weak keys let retired rows go; clock rewinds and the runtime owner's deadline
// invalidate a projection even when the store preserves its row reference.
const runtimePriorityByRow = new WeakMap<SessionListRuntimePriorityRow, SessionListRuntimePriorityProjection>();

function hasRuntimePriority(runtime: SessionRuntimePresentationState): boolean {
    return runtime.working
        || runtime.runtime === 'background_active'
        || runtime.freshPermissionRequired
        || runtime.freshActionRequired
        || runtime.operational.primary === 'failed';
}

function readSessionListRuntimePriorityProjection(
    row: SessionListRuntimePriorityRow,
    nowMs: number,
): SessionListRuntimePriorityProjection {
    const previous = runtimePriorityByRow.get(row);
    if (
        previous
        && nowMs >= previous.evaluatedAtMs
        && (previous.nextChangeAtMs === null || nowMs < previous.nextChangeAtMs)
    ) {
        return previous;
    }

    const hasDurablePriority = row.active === true
        || row.hasPendingPermissionRequests === true
        || row.hasPendingUserActionRequests === true
        || row.lastRuntimeIssue != null;
    if (hasDurablePriority) {
        const projection = { evaluatedAtMs: nowMs, nextChangeAtMs: null, isPriority: true };
        runtimePriorityByRow.set(row, projection);
        return projection;
    }

    const input = buildSessionListRuntimePriorityPresentationInput(row, nowMs);
    const runtime = projectUiSessionRuntimeAwareness(input);
    const isPriority = hasRuntimePriority(runtime);
    let nextChangeAtMs: number | null = null;
    if (isPriority) {
        // A live thinking observation can outrun the row publication. Its owner supplies the
        // expiry; general observation age only changes badges. A pending wake can also expire.
        const deadlines = runtime.freshThinking ? [...readSessionRuntimePresentationFreshnessExpirations(input, nowMs)] : [];
        if (!runtime.freshThinking) {
            const wakeDeadline = readSessionRuntimeScheduledWakeDeadline(input.runtimeActivityScheduledWake, nowMs);
            if (wakeDeadline !== null) deadlines.push(wakeDeadline);
        }
        nextChangeAtMs = deadlines.sort((a, b) => a - b).find((deadline) => (
            !hasRuntimePriority(projectUiSessionRuntimeAwareness({ ...input, nowMs: deadline }))
        )) ?? null;
    }
    const projection = { evaluatedAtMs: nowMs, nextChangeAtMs, isPriority };
    runtimePriorityByRow.set(row, projection);
    return projection;
}

export function resolveSessionListRuntimePriorityRowNextChangeAtMs(
    row: SessionListRuntimePriorityRow | undefined,
    nowMs: number = Date.now(),
): number | null {
    return row ? readSessionListRuntimePriorityProjection(row, nowMs).nextChangeAtMs : null;
}

export function isSessionListRuntimePriorityRow(
    row: SessionListRuntimePriorityRow | undefined,
    nowMs: number = Date.now(),
): boolean {
    return row ? readSessionListRuntimePriorityProjection(row, nowMs).isPriority : false;
}

export function buildSessionListRuntimePriorityRowKeys(
    items: ReadonlyArray<SessionListIndexItem> | null | undefined,
    rowStateByServerId: SessionListRuntimePriorityRowStateByServerId | null | undefined,
    nowMs: number = Date.now(),
): ReadonlySet<string> {
    if (!items || items.length === 0 || !rowStateByServerId) return new Set();
    const keys = new Set<string>();
    for (const item of items) {
        if (item.type !== 'session') continue;
        const serverId = typeof item.serverId === 'string' ? item.serverId.trim() : '';
        const sessionId = typeof item.sessionId === 'string' ? item.sessionId.trim() : '';
        if (!serverId || !sessionId) continue;
        if (!isSessionListRuntimePriorityRow(rowStateByServerId[serverId]?.[sessionId], nowMs)) continue;
        const key = buildSessionListRowScopeKey(serverId, sessionId);
        if (key) keys.add(key);
    }
    return keys;
}
