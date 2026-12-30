import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import { readOpenedAskedRequest as openAskedRequest } from '@happier-dev/protocol/discussions/askedRequests';

import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';

export { answeredAskedQuestions, discussionAskedReplies, isOwnDiscussionPost } from '@happier-dev/protocol/discussions/askedRequests';

export function readOpenedAskedRequest(message: DiscussionOpenedMessageV1, accountId: string) {
    const request = openAskedRequest(message, accountId);
    if (!request?.given) return request;
    return { ...request, given: { ...request.given, serverId: resolveServerProfileScopeIdForIdentifier(request.given.serverId) } };
}
