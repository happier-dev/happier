import { describe, expect, it, vi } from 'vitest';

import type { DiscussionRepositoryListSnapshot } from '@/sync/ops/discussions/discussionRepository';
import type { ReviewListSnapshot } from '@/sync/store/domains/reviews/list';

import { projectMyWorkSourceEntries, projectMyWorkSourceStatuses } from './myWorkSourceRows';
import { createSessionListViewFilterDefaults } from './search/sessionListViewFilters';
import type { MyWorkSourceState } from './useMyWorkSources';

const SERVER_ID = 'home-a';
const defaults = {
    ...createSessionListViewFilterDefaults(),
    scope: 'my_work',
    searchQuery: '',
} as const;

const binding = {
    serverId: SERVER_ID,
    scope: { serverId: SERVER_ID, accountId: 'account-a' },
    isCurrent: () => true,
} as never;
const sourceBase = { binding, retry: vi.fn(), loadMore: vi.fn(), read: vi.fn(), subscribe: vi.fn(), observe: vi.fn() };

function discussions(snapshot: Partial<DiscussionRepositoryListSnapshot>): MyWorkSourceState {
    return {
        kind: 'discussions',
        source: { ...sourceBase, kind: 'discussions' } as never,
        snapshot: { items: [], nextCursor: null, status: 'ready', errorCode: null, incomplete: false, ...snapshot },
    };
}

function reviews(snapshot: Partial<ReviewListSnapshot>): MyWorkSourceState {
    return {
        kind: 'reviews',
        source: { ...sourceBase, kind: 'reviews' } as never,
        snapshot: { items: [], cursor: null, status: 'ready', error: null, stale: false, ...snapshot },
    };
}

function statusIds(sources: readonly MyWorkSourceState[]) {
    return projectMyWorkSourceStatuses({
        sources,
        unboundHomes: new Map(),
        controller: {
            filters: defaults, defaultFilters: defaults, viewContext: { kind: 'global' }, includeInactive: false,
            resetFilters: vi.fn(), setIncludeInactive: vi.fn(),
        },
        isDataActive: () => true,
    }).map(status => status.id);
}

describe('projectMyWorkSourceEntries', () => {
    it('keeps a Discussion that mentions you out of "Needs you", as the Inbox does', () => {
        const [entry] = projectMyWorkSourceEntries({
            discussions: [{
                scope: { serverId: SERVER_ID, accountId: 'account-a' },
                items: [{ id: 'refund-window', anchor: null, unreadMentionCount: 2, latestMessage: { createdAt: 5 } } as never],
            }],
            reviews: [],
            showKindMarks: false,
        });
        expect(entry).toMatchObject({ updatedAt: 5, attention: false });
    });
});

describe('projectMyWorkSourceStatuses', () => {
    it('draws no per-kind line for a cold Home whose sources are empty or still answering', () => {
        // First open: Discussions settled empty, Reviews revalidating nothing. The Sessions
        // skeleton, then the one empty scene, speak for the list; no "Discussions · This Home" chains.
        expect(statusIds([discussions({}), reviews({ status: 'refreshing', items: null, stale: true })])).toEqual([]);
    });

    it('keeps the lines that carry a next step: more pages, and a refresh over retained rows', () => {
        expect(statusIds([discussions({ nextCursor: 'older' })])).toEqual([`my-work-source:discussions:${SERVER_ID}`]);
        expect(statusIds([reviews({ status: 'refreshing', items: [{} as never] })])).toEqual([`my-work-source:reviews:${SERVER_ID}`]);
    });
});
