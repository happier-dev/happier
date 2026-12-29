import * as React from 'react';

import { DiscussionRowMark, readDiscussionRowSecondLine } from '@/components/discussions/discussionRowContent';
import { createDiscussionClient } from '@/sync/api/discussions/discussionActions';
import { getCachedServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { resolveRuntimeFeatureDecisionFromSnapshot } from '@/sync/domains/features/featureDecisionRuntime';
import { buildComposerEntityReferenceSelection } from '@/sync/domains/input/composerReferenceSelection';
import { storage } from '@/sync/domains/state/storage';
import { MY_WORK_DISCUSSION_LIST_SCOPE, selectDiscussionListSearch } from '@/sync/ops/discussions/discussionRepository';
import { getDiscussionRepository } from '@/sync/ops/discussions/discussionRepositoryRegistry';
import { formatRelativeTimeShort } from '@/utils/time/formatShortRelativeTime';

import type { AutocompleteSuggestion } from './autocompleteTypes';
import type { ComposerSuggestionResolveContext } from './composerSuggestionKinds';

const NO_SOURCE_LABELS: ReadonlyMap<string, readonly string[]> = new Map();

/**
 * The composer Account's own Discussions from the list My work keeps, searched the way that list is.
 * Only typed text asks the Home, and only for what the list still misses. A Discussion whose title
 * can't be opened has nothing to match or to name its chip, so it is not offered.
 */
export async function resolveDiscussionSuggestions(
    context: ComposerSuggestionResolveContext,
): Promise<readonly AutocompleteSuggestion[]> {
    const lifetime = context.accountLifetime;
    if (!lifetime?.isCurrent()) return [];
    const { scope } = lifetime;
    const { serverId } = scope;
    if (resolveRuntimeFeatureDecisionFromSnapshot({
        featureId: 'sessions.conversations', settings: storage.getState().settings,
        snapshot: getCachedServerFeaturesSnapshot({ serverId }) ?? { status: 'loading' },
        scope: { scopeKind: 'spawn', serverId },
    })?.state !== 'enabled') return [];
    const repository = getDiscussionRepository({ scope, address: { serverId }, accountLifetime: lifetime,
        client: createDiscussionClient({ scope, availability: 'available' }) });

    const readRows = (): readonly AutocompleteSuggestion[] => {
        const list = selectDiscussionListSearch(repository.getListSnapshot(MY_WORK_DISCUSSION_LIST_SCOPE).lists.active,
            context.scopedQuery, NO_SOURCE_LABELS);
        const now = Date.now();
        return list.items.flatMap((discussion): AutocompleteSuggestion[] => {
            const title = discussion.title?.trim();
            if (!title) return [];
            const selection = buildComposerEntityReferenceSelection('discussion', discussion.id, title);
            return [{
                kind: 'discussion',
                key: discussion.id,
                text: selection.token,
                label: title,
                description: `${formatRelativeTimeShort(discussion.latestMessage.createdAt, now)} · ${
                    readDiscussionRowSecondLine(discussion, scope)}`,
                icon: React.createElement(DiscussionRowMark, { discussion, viewerScope: scope, showKindMark: true,
                    slotSize: 20, markSize: 16 }),
                structuredInput: selection.payload,
            }];
        }).slice(0, context.limit);
    };
    if (context.scopedQuery.trim().length === 0) return readRows();

    // The list keeps up with this Home while it is asked, as it does while My work shows it.
    const release = repository.mount(MY_WORK_DISCUSSION_LIST_SCOPE);
    try {
        const held = readRows();
        if (held.length > 0) context.publish?.(held);
        // Not tied to this query: the next letter joins the same read instead of starting another.
        await repository.loadCompleteList('active', undefined, MY_WORK_DISCUSSION_LIST_SCOPE);
    } finally {
        release();
    }
    return lifetime.isCurrent() ? readRows() : [];
}
