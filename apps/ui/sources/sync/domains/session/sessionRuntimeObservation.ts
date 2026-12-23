import { type ActivityInstanceAddress } from './sessionAddress';
import { projectSessionAwarenessRuntimeV1 } from '@happier-dev/protocol/sessions/awareness/runtime';

/** A copied Session shell does not establish a new full-document publication. */
export type SessionPublicationSource = 'full' | 'projection';

export type SessionRuntimeObservation = Readonly<{
    active: boolean;
    thinking?: boolean;
    activeAt: number;
    presence?: 'online' | number;
}>;

type StoredSessionRuntimeObservation = SessionRuntimeObservation & {
    fullPublicationUpdatedAt?: number;
    serverObservationCursor?: number;
    serverObservationAccountId?: string;
    exactListRowObservationCursor?: number;
};

type InternalObservationAccess = {
    readRaw: (serverId: string | null | undefined, sessionId: string | null | undefined) => StoredSessionRuntimeObservation | undefined;
    size: () => number;
    version: () => number;
};

const internalAccessBySource = new WeakMap<object, InternalObservationAccess>();

function fastTrim(value: string): string {
    const len = value.length;
    if (len === 0) return '';
    if (value.charCodeAt(0) > 32 && value.charCodeAt(len - 1) > 32) return value;
    return value.trim();
}

/** Retained runtime observations formerly owned by ActivityUpdateAccumulator. */
export function createSessionRuntimeObservationSource() {
    const observationsByServer = new Map<string | null, Map<string, StoredSessionRuntimeObservation>>();
    let totalSize = 0;
    let mutationVersion = 0;

    const getEntry = (serverId: string | null, sessionId: string): StoredSessionRuntimeObservation | undefined => {
        return observationsByServer.get(serverId)?.get(sessionId);
    };
    const setEntry = (serverId: string | null, sessionId: string, value: StoredSessionRuntimeObservation): void => {
        let bySession = observationsByServer.get(serverId);
        if (!bySession) {
            bySession = new Map();
            observationsByServer.set(serverId, bySession);
        }
        if (!bySession.has(sessionId)) totalSize += 1;
        bySession.set(sessionId, value);
        mutationVersion += 1;
    };
    const deleteEntry = (serverId: string | null, sessionId: string): void => {
        const bySession = observationsByServer.get(serverId);
        if (!bySession || !bySession.delete(sessionId)) return;
        totalSize -= 1;
        if (bySession.size === 0) observationsByServer.delete(serverId);
        mutationVersion += 1;
    };

    const source = {
        read: (address: ActivityInstanceAddress) => getEntry(address.serverId, address.sessionId),
        recordServerObservation: (address: ActivityInstanceAddress, cursor: number,
            baseline: Pick<SessionRuntimeObservation, 'active' | 'activeAt' | 'thinking'>, accountId: string,
            sourceKind?: 'exact-list-row'): void => {
            const previous = getEntry(address.serverId, address.sessionId);
            const sameAccount = previous?.serverObservationAccountId === accountId ? previous : undefined;
            const previousRowCursor = sameAccount?.exactListRowObservationCursor;
            const serverObservationCursor = Math.max(cursor, sameAccount?.serverObservationCursor ?? cursor);
            // A skinny socket publication can advance runtime observation without admitting list membership.
            const exactListRowObservationCursor = sourceKind === 'exact-list-row'
                ? Math.max(cursor, previousRowCursor ?? cursor)
                : previousRowCursor;
            if (sameAccount?.serverObservationCursor === serverObservationCursor
                && previousRowCursor === exactListRowObservationCursor) return;
            setEntry(address.serverId, address.sessionId, { ...baseline, ...previous,
                serverObservationCursor, serverObservationAccountId: accountId, exactListRowObservationCursor });
        },
        recordFullPublication: (address: ActivityInstanceAddress, updatedAt: number,
            baseline?: Pick<SessionRuntimeObservation, 'active' | 'activeAt' | 'thinking'>): void => {
            const previous = getEntry(address.serverId, address.sessionId);
            const runtime = previous ?? baseline;
            if (!runtime || updatedAt <= (previous?.fullPublicationUpdatedAt ?? 0)) return;
            // Content currentness is independent of runtime sample ordering: a
            // newer ephemeral may already have supplied a later activeAt. Seed
            // only compact incumbent facts, never content or inferred presence.
            setEntry(address.serverId, address.sessionId, { ...previous, active: runtime.active, activeAt: runtime.activeAt,
                thinking: runtime.thinking, presence: previous?.presence, fullPublicationUpdatedAt: updatedAt });
        },
        forget: (address: ActivityInstanceAddress): void => { deleteEntry(address.serverId, address.sessionId); },
        observe: (address: ActivityInstanceAddress, observation: SessionRuntimeObservation): boolean => {
            const previous = getEntry(address.serverId, address.sessionId);
            if (previous && observation.activeAt < previous.activeAt) return false;
            const thinking = observation.thinking ?? previous?.thinking;
            // A content receipt can be newer than the retained content row.
            // Reject replayed work before it reaches any awareness reader.
            if (previous?.thinking === false && thinking === true && observation.active
                && observation.activeAt <= (previous.fullPublicationUpdatedAt ?? 0)) return false;
            if (previous && observation.activeAt === previous.activeAt && (
                (!previous.active && observation.active)
                || (previous.thinking === false && thinking === true)
            )) return false;
            setEntry(address.serverId, address.sessionId, {
                ...previous,
                active: observation.active,
                activeAt: observation.activeAt,
                thinking,
                presence: observation.presence ?? (observation.active
                    ? previous?.active === false ? undefined : previous?.presence
                    : observation.activeAt),
                ...(previous?.fullPublicationUpdatedAt !== undefined
                    ? { fullPublicationUpdatedAt: previous.fullPublicationUpdatedAt } : {}),
            });
            return true;
        },
        clear: () => {
            if (totalSize === 0) return;
            observationsByServer.clear();
            totalSize = 0;
            mutationVersion += 1;
        },
    };
    internalAccessBySource.set(source, {
        readRaw: (serverId, sessionId) => {
            if (totalSize === 0 || typeof serverId !== 'string' || typeof sessionId !== 'string') return undefined;
            const normalizedServerId = fastTrim(serverId);
            if (normalizedServerId.length === 0) return undefined;
            const bySession = observationsByServer.get(normalizedServerId);
            if (!bySession) return undefined;
            const normalizedSessionId = fastTrim(sessionId);
            return normalizedSessionId.length > 0 ? bySession.get(normalizedSessionId) : undefined;
        },
        size: () => totalSize,
        version: () => mutationVersion,
    });
    return source;
}

export type SessionRuntimeObservationSource = ReturnType<typeof createSessionRuntimeObservationSource>;

// The sole production Sync injects this source and owns its existing reset boundaries.
export const sessionRuntimeObservations = createSessionRuntimeObservationSource();
const defaultObservationsAccess = internalAccessBySource.get(sessionRuntimeObservations)!;

/** Raw ordering/receipt witness; demand-scoped recency may read it without promoting content time. */
export function readSessionFullPublicationUpdatedAt(input: Readonly<{
    id?: string | null;
    serverId?: string | null;
    updatedAt?: number | null;
}>): number {
    const contentUpdatedAt = typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt) ? input.updatedAt : 0;
    const observedAt = defaultObservationsAccess.readRaw(input.serverId, input.id)?.fullPublicationUpdatedAt;
    return typeof observedAt === 'number' && Number.isFinite(observedAt)
        ? Math.max(contentUpdatedAt, observedAt) : contentUpdatedAt;
}

/**
 * A durable start proves nothing about device reachability, but the previous runtime's "last seen"
 * time no longer describes this Session. Leave it unknown until the new runtime's activity arrives.
 */
export function clearStoppedRuntimePresence(
    previous: Readonly<{ active?: boolean | null; presence?: unknown }>,
    nextActive: boolean,
): { presence?: undefined } {
    return previous.active === false && nextActive && typeof previous.presence === 'number' ? { presence: undefined } : {};
}

/** Finite request-local companion to inventory's captured immutable row baseline. */
export function captureSessionFullPublicationBaseline(serverId: string, sessionIds: readonly string[]): Readonly<Record<string, number | undefined>> {
    const out: Record<string, number | undefined> = {};
    for (let i = 0; i < sessionIds.length; i += 1) {
        const sessionId = sessionIds[i]!;
        out[sessionId] = defaultObservationsAccess.readRaw(serverId, sessionId)?.fullPublicationUpdatedAt;
    }
    return out;
}

/** A late receipt can change visible freshness even when active/thinking are unchanged. */
export function didSessionRuntimeObservationRecover(
    previous: (SessionRuntimeObservation & { archivedAt?: number | null }) | undefined,
    next: (SessionRuntimeObservation & { archivedAt?: number | null }) | undefined,
    nowMs: number,
): boolean {
    if (!previous || !next) return false;
    const freshness = (value: SessionRuntimeObservation & { archivedAt?: number | null }) => projectSessionAwarenessRuntimeV1({
        nowMs,
        lifecycle: { archivedAtMs: value.archivedAt },
        runtime: { active: value.active, thinking: value.thinking,
            presence: value.presence === 'online' ? 'online' : typeof value.presence === 'number' ? 'offline' : 'unknown',
            lastObservedAtMs: value.presence === 'online' ? null : value.activeAt },
        pending: {},
    }).freshness;
    return freshness(previous) === 'stale' && freshness(next) === 'live';
}

type ObservationReadCacheEntry = {
    version: number;
    observed: StoredSessionRuntimeObservation | undefined;
    serverId: string | null | undefined;
    id: string | null | undefined;
    activeAt: number | null | undefined;
    thinkingAt: number | null | undefined;
    active: boolean | null | undefined;
    thinking: boolean | null | undefined;
    presence: unknown;
    result: unknown;
};

const observationReadCache = new WeakMap<object, ObservationReadCacheEntry>();

/** Naked legacy ids cannot borrow another Home's observation; content time is never a witness. */
export function readSessionRuntimeObservation<T extends Readonly<{
    id?: string | null;
    serverId?: string | null;
    activeAt?: number | null;
    thinkingAt?: number | null;
    active?: boolean | null;
    thinking?: boolean | null;
    presence?: unknown;
}>>(input: T): T {
    if (defaultObservationsAccess.size() === 0) return input;
    const currentVersion = defaultObservationsAccess.version();
    const cached = observationReadCache.get(input);
    const sameInputFields = cached !== undefined
        && cached.serverId === input.serverId
        && cached.id === input.id
        && cached.activeAt === input.activeAt
        && cached.thinkingAt === input.thinkingAt
        && cached.active === input.active
        && cached.thinking === input.thinking
        && cached.presence === input.presence;
    if (sameInputFields && cached.version === currentVersion) {
        return cached.result as T;
    }
    const observed = defaultObservationsAccess.readRaw(input.serverId, input.id);
    if (sameInputFields && cached.observed === observed) {
        cached.version = currentVersion;
        return cached.result as T;
    }
    let result: T;
    if (!observed || observed.activeAt < (input.activeAt ?? 0)) {
        result = input;
    } else {
        const active = observed.activeAt === input.activeAt
            ? observed.active && input.active !== false : observed.active;
        const thinking = observed.activeAt === input.thinkingAt
            ? observed.thinking === false || input.thinking === false ? false : observed.thinking ?? input.thinking
            : observed.activeAt > (input.thinkingAt ?? 0) ? observed.thinking ?? input.thinking : input.thinking;
        const thinkingAt = observed.thinking === true && observed.activeAt > (input.thinkingAt ?? 0)
            ? observed.activeAt : input.thinkingAt;
        // A newer attachment observation without device presence cannot borrow
        // an older content row's online marker as evidence for its fresh clock.
        const presence = active ? observed.presence ?? (
            input.presence === 'online' && observed.activeAt > (input.activeAt ?? 0)
                ? undefined : input.presence
        )
            : typeof input.presence === 'number' ? input.presence
                : typeof observed.presence === 'number' ? observed.presence : undefined;
        result = active === input.active
            && observed.activeAt === input.activeAt
            && thinking === input.thinking
            && thinkingAt === input.thinkingAt
            && Object.is(presence, input.presence)
            ? input
            : {
                ...input,
                active,
                activeAt: observed.activeAt,
                // A delayed heartbeat cannot undo a later explicit thinking stop.
                thinking,
                thinkingAt,
                presence,
            };
    }
    if (cached !== undefined) {
        cached.version = currentVersion;
        cached.observed = observed;
        cached.serverId = input.serverId;
        cached.id = input.id;
        cached.activeAt = input.activeAt;
        cached.thinkingAt = input.thinkingAt;
        cached.active = input.active;
        cached.thinking = input.thinking;
        cached.presence = input.presence;
        cached.result = result;
    } else {
        observationReadCache.set(input, {
            version: currentVersion,
            observed,
            serverId: input.serverId,
            id: input.id,
            activeAt: input.activeAt,
            thinkingAt: input.thinkingAt,
            active: input.active,
            thinking: input.thinking,
            presence: input.presence,
            result,
        });
    }
    return result;
}
