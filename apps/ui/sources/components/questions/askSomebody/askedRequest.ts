import type { DiscussionMessageContentV1 } from '@happier-dev/protocol/discussions/content';
import { readAskedRequest as openAskedRequest, writeAskedRequest as buildAskedRequest, type AskedRequest } from '@happier-dev/protocol/discussions/askedRequest';

import { buildComposerSessionReferenceSelection } from '@/sync/domains/input/composerReferenceSelection';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';

export { readAskedAnswer, writeAskedAnswer, writeGivenLink } from '@happier-dev/protocol/discussions/askedRequest';
export type { AskedAnswer, AskedQuestion, AskedRequest, AskedSource } from '@happier-dev/protocol/discussions/askedRequest';

export function writeAskedRequest(request: AskedRequest, sourceLabel: string) {
    return buildAskedRequest(request, sourceLabel, source => {
        const { payload, token } = buildComposerSessionReferenceSelection({ id: source.sessionId, title: source.title });
        return { t: 'reference', reference: { ...payload, token } };
    });
}

export function readAskedRequest(content: DiscussionMessageContentV1 | null | undefined, accountId: string): AskedRequest | null {
    const request = openAskedRequest(content, accountId);
    if (!request?.given) return request;
    return { ...request, given: { ...request.given, serverId: resolveServerProfileScopeIdForIdentifier(request.given.serverId) } };
}
