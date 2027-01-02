import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { WorkflowRunRow } from '@/sync/store/domains/workflowRuns';

import { useWorkflowRunCollection, useWorkflowRunCollectionHeader, type WorkflowRunCollectionRow } from './useWorkflowRunCollection';

const mockState = vi.hoisted(() => ({
    rows: [] as WorkflowRunRow[],
    viewerName: 'Alice',
    filters: {} as Record<string, unknown>,
    header: vi.fn(),
    inlineTitles: new Map<string, string | null>(),
    profiles: new Map<string, { profile: { name: string | null } | null }>(),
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
        filters: mockState.filters,
        searchQuery: '',
        selectedSpaceId: null,
        update: () => true,
        reset: () => {},
        setFilters: () => {},
    }),
}));

vi.mock('@/components/ui/lists/collection/useCollectionSpaceHeader', () => ({
    useCollectionSpaceHeader: mockState.header,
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

vi.mock('../triggers/useWorkflowTriggerSetsById', () => ({
    useWorkflowInlineLabelsById: () => mockState.inlineTitles,
}));

vi.mock('../useWorkflowSourcePeople', () => ({
    useWorkflowSourcePeople: () => ({
        profiles: mockState.profiles,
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
    mockState.inlineTitles = new Map();
    mockState.filters = {};
    mockState.profiles = new Map();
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

describe('useWorkflowRunCollection workflow group title', () => {
    it('names a queued trigger-started Run by its Workflow until the Run has its own name', async () => {
        const automationId = '7c1e2d3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f';
        mockState.inlineTitles = new Map([[automationId, 'Morning digest']]);
        mockState.rows = [{
            id: 'run-queued',
            summary: {
                runId: 'run-queued', state: 'queued', ownerAccountId: 'account-1', startedBy: 'automation',
                createdAt: '2026-11-29T10:00:00.000Z',
                origin: { kind: 'automation', automationId },
            },
        } as unknown as WorkflowRunRow];
        const snapshots: (readonly WorkflowRunCollectionRow[])[] = [];
        function Harness() {
            snapshots.push(useWorkflowRunCollection(true).rows);
            return null;
        }
        await renderScreen(<Harness />);
        const [row] = snapshots.at(-1)!;
        expect(row?.title).toBe('Morning digest');
        expect(row?.workflow).toEqual({ key: automationId, title: 'Morning digest' });
    });

    it('names an inline Workflow whose label is unavailable by its Run, never by a raw id', async () => {
        mockState.rows = [{
            id: 'run-inline',
            metadata: { kind: 'available', value: { title: 'Nightly dependency check' } },
            summary: {
                runId: 'run-inline', state: 'succeeded', ownerAccountId: 'account-1', startedBy: 'automation',
                createdAt: '2026-11-29T10:00:00.000Z',
                origin: { kind: 'automation', automationId: '21b9a4fe-2fa1-4f37-b640-f3d761ff5871' },
            },
        } as unknown as WorkflowRunRow];
        const snapshots: (readonly WorkflowRunCollectionRow[])[] = [];
        function Harness() {
            snapshots.push(useWorkflowRunCollection(true).rows);
            return null;
        }
        await renderScreen(<Harness />);
        const [row] = snapshots.at(-1)!;
        expect(row?.workflow).toEqual({ key: '21b9a4fe-2fa1-4f37-b640-f3d761ff5871', title: 'Nightly dependency check' });
    });
});

describe('useWorkflowRunCollection starter', () => {
    it('says former member only for an Account that is gone, and nothing for one not read', async () => {
        mockState.profiles = new Map([['named', { profile: { name: 'Ada Chen' } }], ['unnamed', { profile: { name: null } }], ['gone', { profile: null }]]);
        mockState.rows = ['named', 'unnamed', 'gone', 'unread'].map(ownerAccountId => {
            const run = makeRun(ownerAccountId, 'succeeded');
            return { ...run, summary: { ...run.summary, ownerAccountId, startedBy: 'user' } } as unknown as WorkflowRunRow;
        });
        const snapshots: (readonly WorkflowRunCollectionRow[])[] = [];
        function Harness() {
            snapshots.push(useWorkflowRunCollection(true).rows);
            return null;
        }
        await renderScreen(<Harness />);
        expect(snapshots.at(-1)!.map(row => row.startedBy))
            .toEqual(['Ada Chen', 'accountDisplay.unnamed', 'message.accountActorFormerMember', null]);
    });
});

describe('useWorkflowRunCollectionHeader Workflow filter', () => {
    it('names the Workflow a link chose although it has no Run yet', async () => {
        mockState.rows = [];
        mockState.filters = { workflows: { include: ['wf-never-run'], exclude: [] } };
        function Harness() {
            useWorkflowRunCollectionHeader(useWorkflowRunCollection(true), 'runs');
            return null;
        }
        await renderScreen(<Harness />);
        expect(mockState.header.mock.lastCall?.[0].bindings.fields.workflows.valueOptions)
            .toEqual([{ value: 'wf-never-run', label: 'Saved Workflow' }]);
    });
});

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

    it('skips building rows and title projections when focused is false', async () => {
        const refMod = await import('../presentation/workflowReferenceOptions');
        const titleSpy = vi.spyOn(refMod, 'useWorkflowReferenceTitles');
        try {
            mockState.rows = [makeRun('run-unfocused-1', 'running'), makeRun('run-unfocused-2', 'succeeded')];
            const snapshots: (readonly WorkflowRunCollectionRow[])[] = [];
            function Harness({ focused }: { focused: boolean }) {
                const collection = useWorkflowRunCollection(focused);
                snapshots.push(collection.rows);
                return null;
            }
            const screen = await renderScreen(<Harness focused={false} />);
            expect(snapshots.at(-1)).toEqual([]);
            const initialCalls = titleSpy.mock.calls.at(-1);
            expect(initialCalls?.[0]).toEqual([]);
            expect(initialCalls?.[1]).toBe(false);
            await screen.update(<Harness focused={true} />);
            expect(snapshots.at(-1)).toHaveLength(2);
        } finally {
            titleSpy.mockRestore();
        }
    });
});
