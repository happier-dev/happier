import * as React from 'react';
import { v5 as uuidv5 } from 'uuid';
import { canonicalSessionDraftAddressV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import type { TriageEntryRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';

import { createDiscussionClient } from '@/sync/api/discussions/discussionActions';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getDiscussionRepository } from '@/sync/ops/discussions/discussionRepositoryRegistry';

const subscribeEmpty = () => () => {};

export function itemCommentKey(anchor: TriageEntryRefV1): string {
    return `item:${JSON.stringify([anchor.source, anchor.kindId, anchor.entryId, anchor.collisionScope ?? null])}`;
}

export function itemDiscussionDraftAddress(anchor: TriageEntryRefV1): { kind: 'newDiscussion'; draftId: string };
export function itemDiscussionDraftAddress(anchor: TriageEntryRefV1, discussionId: string | undefined):
    { kind: 'newDiscussion'; draftId: string } | { kind: 'discussion'; discussionId: string };
export function itemDiscussionDraftAddress(anchor: TriageEntryRefV1, discussionId?: string) {
    return discussionId ? { kind: 'discussion' as const, discussionId }
        : { kind: 'newDiscussion' as const, draftId: uuidv5(`happier.item-comment-draft.v1:${itemCommentKey(anchor)}`, uuidv5.URL) };
}

export function useItemDiscussion(lifetime: ServerAccountScopeLifetime | null, anchor: TriageEntryRefV1 | null) {
    const key = anchor ? JSON.stringify(anchor) : null;
    const query = React.useMemo(() => key === null ? null : { anchorTask: JSON.parse(key) as TriageEntryRefV1 }, [key]);
    const repository = React.useMemo(() => lifetime && query && lifetime.isCurrent() ? getDiscussionRepository({
        scope: lifetime.scope, address: { serverId: lifetime.scope.serverId }, accountLifetime: lifetime,
        client: createDiscussionClient({ scope: lifetime.scope, availability: 'available' }),
    }) : null, [lifetime, query]);
    const readList = React.useCallback(() => repository && query ? repository.getListSnapshot(query).lists.active : null, [query, repository]);
    const list = React.useSyncExternalStore(repository?.subscribe ?? subscribeEmpty, readList, readList);
    const refresh = React.useCallback(() => {
        if (repository && query) void repository.refreshList('active', undefined, query);
    }, [query, repository]);
    React.useEffect(() => {
        if (!repository || !query) return;
        const unmount = repository.mount(query);
        // Nobody was told of this item's changes while it was closed, so each opening reads it; what is held stays shown.
        refresh();
        return unmount;
    }, [query, refresh, repository]);
    return { list, refresh, repository };
}

/**
 * This device's own first comment on the item is on its way or not yet settled by its composer. The thread it makes is
 * listed as soon as the Home confirms it; the composer still has to hand over what was typed meanwhile.
 */
export function useIsCreatingItemDiscussion(repository: ReturnType<typeof useItemDiscussion>['repository'], draftId: string): boolean {
    const read = React.useCallback(() => {
        if (!repository) return false;
        const address = canonicalSessionDraftAddressV2({ kind: 'newDiscussion', draftId });
        return Object.values(repository.getSnapshot().mutations).some(mutation => mutation.kind === 'create' && mutation.status !== 'failed'
            && mutation.draftSubmission && canonicalSessionDraftAddressV2(mutation.draftSubmission.address) === address);
    }, [draftId, repository]);
    return React.useSyncExternalStore(repository?.subscribe ?? subscribeEmpty, read, read);
}
