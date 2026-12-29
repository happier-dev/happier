import { SESSION_MESSAGE_RETAINED_INPUT_QUERY_V1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';

import type { ServerAccountRequestOptions } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';

export function buildSessionMessageByLocalIdPath(sessionId: string, localId: string): string {
    return `/v2/sessions/${encodeURIComponent(sessionId)}/messages/by-local-id/${encodeURIComponent(localId)}`;
}

/** The existing exact transcript message read. The caller owns its response projection. */
export function readSessionMessageByLocalId(
    request: (path: string, init?: RequestInit, options?: ServerAccountRequestOptions) => Promise<Response>,
    sessionId: string,
    localId: string,
    signal?: AbortSignal,
    includeRetainedInput = false,
) {
    const path = buildSessionMessageByLocalIdPath(sessionId, localId);
    return request(includeRetainedInput ? `${path}?include=${SESSION_MESSAGE_RETAINED_INPUT_QUERY_V1}` : path,
        { method: 'GET', signal }, { retry: 'none' });
}
