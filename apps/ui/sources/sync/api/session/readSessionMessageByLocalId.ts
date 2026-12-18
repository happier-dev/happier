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
) {
    return request(buildSessionMessageByLocalIdPath(sessionId, localId),
        { method: 'GET', signal }, { retry: 'none' });
}
