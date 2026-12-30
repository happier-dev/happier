import * as React from 'react';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { MY_WORK_DISCUSSION_LIST_SCOPE } from '@/sync/ops/discussions/discussionRepository';
import { useDiscussionActiveListSnapshot } from '@/sync/ops/discussions/useDiscussionRepositorySnapshot';
import { useHomeDiscussionRepository } from './useDiscussionTitles';

/** The person's own Discussions they can post in, for choosing where something goes. Read while the choice is on screen. */
export function useWritableDiscussions(account: ServerAccountScope) {
    const address = React.useMemo(() => ({ serverId: account.serverId }), [account.serverId]);
    const opened = useHomeDiscussionRepository(address);
    const scope = opened.scope?.accountId === account.accountId ? opened.scope : null;
    const repository = scope ? opened.repository : null;
    React.useEffect(() => {
        if (!repository) return;
        const release = repository.mount(MY_WORK_DISCUSSION_LIST_SCOPE);
        void repository.loadCompleteList('active', undefined, MY_WORK_DISCUSSION_LIST_SCOPE);
        return release;
    }, [repository]);
    const list = useDiscussionActiveListSnapshot(repository, MY_WORK_DISCUSSION_LIST_SCOPE);
    // One whose title can't be opened has nothing to be chosen by.
    const discussions = React.useMemo(() => (list?.items ?? []).filter(row =>
        row.capabilities.postMessages && row.archivedAt === null && row.title?.trim()), [list?.items]);
    return { scope, repository, discussions, status: list?.status ?? 'idle' as const };
}
