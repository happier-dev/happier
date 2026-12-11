import { describe, expect, it } from 'vitest';
import { DEFAULT_WORKFLOW_LIST_FILTER_V1 } from '@happier-dev/protocol/workflows/listing/workflowListFilterV1';

import { createCollectionSpaceDraftStore } from './useCollectionSpaceFilter';

describe('collection space draft store', () => {
    const state = { lifetime: null, filters: { ...DEFAULT_WORKFLOW_LIST_FILTER_V1, view: 'hunts' as const },
        savedFilter: DEFAULT_WORKFLOW_LIST_FILTER_V1, selectedSpaceId: 'all-workflows', bound: true, spacesEnabled: true, searchQuery: '' };

    it('keeps the draft when one reader hands it to the next in the same turn, and drops it once none remains', async () => {
        const store = createCollectionSpaceDraftStore<'workflow'>();
        const leaveFirst = store.subscribe(() => {});
        store.set(state);
        // A responsive crossing remounts the reader: React runs the old reader's cleanup, then the new one's subscribe.
        leaveFirst();
        const leaveSecond = store.subscribe(() => {});
        await Promise.resolve();
        expect(store.get()).toBe(state);
        leaveSecond();
        await Promise.resolve();
        expect(store.get()).toBeNull();
    });
});
