import { createActivityLiveSessionTarget, LIVE_ACTIVITY_ASK_TARGET_PREFIX } from '@happier-dev/protocol/activity/live/remoteUpdates';

export { createLiveActivityAskTarget, LIVE_ACTIVITY_ASK_TARGET_PREFIX } from '@happier-dev/protocol/activity/live/remoteUpdates';

import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';

export const ACTIVITY_SURFACE_TARGETS = {
    openInbox: 'open-inbox',
    openPrimarySession: 'open-primary-session',
} as const;

const OPEN_SESSION_PREFIX = 'open-session:' as const;

export type ActivitySurfaceSessionTargetIdentity = Readonly<{
    sessionId: string;
    serverId: string | null;
}>;

function decodeTargetComponent(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

function readServerIdFromTargetQuery(query: string): string | null {
    for (const part of query.split('&')) {
        const [encodedKey = '', encodedValue = ''] = part.split('=');
        if (decodeTargetComponent(encodedKey).trim() !== 'serverId') {
            continue;
        }

        const serverId = decodeTargetComponent(encodedValue).trim();
        return serverId.length > 0 ? serverId : null;
    }

    return null;
}

export function parseActivitySurfaceSessionTarget(target: string): ActivitySurfaceSessionTargetIdentity | null {
    if (!target.startsWith(OPEN_SESSION_PREFIX)) {
        return null;
    }

    const payload = target.slice(OPEN_SESSION_PREFIX.length).trim();
    if (!payload) {
        return null;
    }

    const queryStartIndex = payload.indexOf('?');
    const encodedSessionId = queryStartIndex >= 0 ? payload.slice(0, queryStartIndex) : payload;
    const sessionId = decodeTargetComponent(encodedSessionId).trim();
    if (!sessionId) {
        return null;
    }

    const query = queryStartIndex >= 0 ? payload.slice(queryStartIndex + 1) : '';
    const serverId = query ? readServerIdFromTargetQuery(query) : null;

    return {
        sessionId,
        serverId,
    };
}

export function createActivitySurfaceSessionTarget(
    sessionId: string,
    serverId?: string | null,
): string {
    return createActivityLiveSessionTarget(sessionId, serverId);
}

export function createActivitySurfaceSessionRoute(
    sessionId: string,
    serverId?: string | null,
    query?: Readonly<Record<string, string>>,
): ReturnType<typeof buildScopedSessionRouteHref> {
    return buildScopedSessionRouteHref({ sessionId, serverId, query });
}

export function parseLiveActivityAskTarget(target: string): (ActivitySurfaceSessionTargetIdentity & {
    requestId: string;
    choiceId: string | null;
    requestCreatedAt?: number;
}) | null {
    if (!target.startsWith(LIVE_ACTIVITY_ASK_TARGET_PREFIX)) return null;
    try {
        const decoded: unknown = JSON.parse(decodeURIComponent(target.slice(LIVE_ACTIVITY_ASK_TARGET_PREFIX.length)));
        if (!Array.isArray(decoded) || (decoded.length !== 3 && decoded.length !== 4)) return null;
        const [sessionTarget, requestId, choiceId, requestCreatedAt] = decoded;
        if (requestCreatedAt !== undefined && (typeof requestCreatedAt !== 'number' || !Number.isSafeInteger(requestCreatedAt) || requestCreatedAt < 0)) return null;
        if (typeof sessionTarget !== 'string' || typeof requestId !== 'string' || !requestId.trim()) return null;
        if (choiceId !== null && (typeof choiceId !== 'string' || !choiceId.trim())) return null;
        const identity = parseActivitySurfaceSessionTarget(sessionTarget);
        return identity ? { ...identity, requestId, choiceId, ...(requestCreatedAt === undefined ? {} : { requestCreatedAt }) } : null;
    } catch {
        return null;
    }
}
