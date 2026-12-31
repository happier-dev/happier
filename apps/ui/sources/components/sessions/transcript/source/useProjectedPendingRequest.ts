import type { SessionTranscriptSource } from './types';

/** The same pending projection for a transcript row, tray prompt, or plan card. */
export function useProjectedPendingRequest(
    source: SessionTranscriptSource,
    kind: 'permission' | 'user_action',
    requestId: string | null,
) {
    const useSingleRequest = kind === 'permission' ? source.usePendingPermissionRequest : source.usePendingUserActionRequest;
    if (useSingleRequest) return useSingleRequest.call(source, requestId);
    const lists = source.usePendingRequests(requestId !== null);
    const requests = kind === 'permission' ? lists.permissionRequests : lists.userActionRequests;
    return requests.find(request => request.id === requestId) ?? null;
}
