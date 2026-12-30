import type { PermissionToolCallMessageLocation } from './permissionToolCallLocationTypes';
import { isStableSessionMessageRouteId } from "@happier-dev/session-core/messages";

import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';

export function buildPermissionToolCallRoute(params: Readonly<{
    sessionId: string;
    serverId?: string | null;
    location: PermissionToolCallMessageLocation | null;
}>): string {
    const { sessionId, serverId, location } = params;
    if (!location) return buildScopedSessionRouteHref({ sessionId, serverId });
    if (location.kind === 'top' && typeof location.seq === 'number') {
        return buildScopedSessionRouteHref({ sessionId, serverId, query: { jumpSeq: location.seq } });
    }
    const messageId = location.kind === 'nested' ? location.parentMessageId : location.messageId;
    return buildScopedSessionRouteHref({ sessionId, serverId,
        suffix: `/message/${encodeURIComponent(messageId)}`,
        query: location.kind === 'nested' ? { jumpChildId: location.messageId } : undefined,
    });
}

export function canOpenPermissionToolCallRoute(location: PermissionToolCallMessageLocation | null): boolean {
    if (!location) return false;

    if (location.kind === 'top') {
        return typeof location.seq === 'number' || isStableSessionMessageRouteId(location.messageId);
    }

    return (
        isStableSessionMessageRouteId(location.parentMessageId)
        && isStableSessionMessageRouteId(location.messageId)
    );
}
