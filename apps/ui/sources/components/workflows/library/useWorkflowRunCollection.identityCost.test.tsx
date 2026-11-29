import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { WorkflowRunRow } from '@/sync/store/domains/workflowRuns';

import { useWorkflowRunCollection, type WorkflowRunCollectionRow } from './useWorkflowRunCollection';

const mockState = vi.hoisted(() => ({
    rows: [] as WorkflowRunRow[],
    viewerName: 'Alice',
}));

vi.mock('@/text', async () => ({
    ...(await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
    usePreferredLanguage: () => 'en',
}));

vi.mock('./workflowLibraryReads', () => ({
    useWorkflowRunWindow: () => ({
        rows: mockState.rows,
        status: 'loaded' as const,
        hasMore: false,
        loadingMore: false,
        loadMoreFailed: false,
        loadMore: () => {},
        serverId: 'server-1',
        accountLifetime: null,
    }),
}));

vi.mock('@/components/ui/lists/collection/useCollectionSpaceFilter', () => ({
    createCollectionSpaceDraftStore: () => ({}),
    useCollectionSpaceFilter: () => ({
        bound: true,
        filters: {},
        searchQuery: '',
        selectedSpaceId: null,
        update: () => true,
        reset: () => {},
        setFilters: () => {},
    }),
}));

vi.mock('@/components/ui/lists/collection/useCollectionDisplayOptions', () => ({
    useWorkflowRunDisplayOptions: () => ({
        groupBy: 'date' as const,
        details: {},
    }),
}));

vi.mock('@/components/ui/lists/collection/useCollectionListExtensions', () => ({
    useCollectionListExtensions: () => ({ details: [] }),
    readCollectionPluginDetails: () => [],
}));

vi.mock('@/sync/domains/state/storage', () => ({
    useProjectAccountRows: () => null,
    useSessionDisplayNameProjections: () => [],
    useMachineDisplayNamesById: () => ({}),
}));

vi.mock('../presentation/workflowReferenceOptions', () => ({
    useWorkflowReferenceTitles: () => () => 'Saved Workflow',
}));

vi.mock('../triggers/useWorkflowTriggerSets', () => ({
    useWorkflowTriggerSetsById: () => new Map(),
    useWorkflowInlineLabelsById: () => new Map(),
}));

vi.mock('../useWorkflowSourcePeople', () => ({
    useWorkflowSourcePeople: () => ({
        profiles: new Map(),
        viewerAccountId: 'account-1',
    }),
}));

vi.mock('@/components/account/useSyncedAccountName', () => ({
    useSyncedAccountName: () => ({ label: mockState.viewerName }),
}));

vi.mock('@/sync/ops/discussions/useDiscussionRepositorySnapshot', () => ({
    useDiscussionTitleProjections: () => [],
}));

vi.mock('./workflowLibraryProjectGroups', () => ({
    useWorkflowProjectGroupDisplay: () => new Map(),
}));

afterEach(() => {
    standardCleanup();
    vi.clearAllMocks();
});

function makeRun(id: string, state: 'running' | 'succeeded'): WorkflowRunRow {
    return {
        id,
        metadata: { title: `Run ${id}` },
        summary: {
            runId: id,
            state,
            ownerAccountId: 'account-1',
            startedBy: 'automation',
            sourceArtifactId: 'wf-1',
            createdAt: '2026-11-29T10:00:00.000Z',
            origin: { kind: 'direct' },
        },
    } as unknown as WorkflowRunRow;
}

describe('F11: useWorkflowRunCollection per-row identity cost contract', () => {
    it('retains exact row object identity for unchanged runs when another run or auxiliary input updates', async () => {
        const runA = makeRun('run-a', 'running');
        const runB = makeRun('run-b', 'running');
        mockState.rows = [runA, runB];
        mockState.viewerName = 'Alice';

        const snapshots: (readonly WorkflowRunCollectionRow[])[] = [];
        function Harness({ tick }: { tick: number }) {
            void tick;
            const collection = useWorkflowRunCollection(true);
            snapshots.push(collection.rows);
            return null;
        }

        const screen = await renderScreen(<Harness tick={1} />);
        const initial = snapshots.at(-1)!;
        expect(initial).toHaveLength(2);

        // Auxiliary dependency changes (viewerName), runs are unaffected (both startedBy: 'automation').
        mockState.viewerName = 'Alice Updated';
        await screen.update(<Harness tick={2} />);
        const afterAuxiliary = snapshots.at(-1)!;
        expect(afterAuxiliary).toBe(initial);
        expect(afterAuxiliary[0]).toBe(initial[0]);
        expect(afterAuxiliary[1]).toBe(initial[1]);

        // Only run-b changes state; run-a must keep its exact object identity while run-b updates.
        mockState.rows = [runA, makeRun('run-b', 'succeeded')];
        await screen.update(<Harness tick={3} />);
        const afterSingleRunChange = snapshots.at(-1)!;
        expect(afterSingleRunChange[0]).toBe(initial[0]);
        expect(afterSingleRunChange[1]).not.toBe(initial[1]);
        expect(afterSingleRunChange[1]?.facts.results).toBe('succeeded');
    });
});
