import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, standardCleanup } from '@/dev/testkit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const storeRef = vi.hoisted(() => ({ current: null as unknown }));

vi.mock('@/sync/domains/state/storageStore', async () => {
    const { create } = await import('zustand');
    const store = create<{
        unrelatedCounter: number;
        artifactWorkflowPublicationArtifactsByRunId: Record<string, Record<string, { header?: { serverId?: string } }>>;
    }>()(() => ({
        unrelatedCounter: 0,
        artifactWorkflowPublicationArtifactsByRunId: {
            'run-1': { 'art-1': { header: { serverId: 'home-1' } } },
        },
    }));
    storeRef.current = store;
    return { storage: store, getStorage: () => store };
});

vi.mock('@/sync/domains/server/serverProfiles', () => ({
    areServerProfileIdentifiersEquivalent: (a: string, b: string) => a === b,
}));

vi.mock('@/components/workflows/gating/workflowsAvailability', () => ({
    useWorkflowsAvailability: () => ({ available: true, phase: 'ready' }),
}));

vi.mock('@/components/workflows/library/workflowLibraryReads', () => ({
    useWorkflowRunWindow: (kind: string) => ({
        serverId: 'home-1',
        runIds: kind === 'attention' ? ['run-1', 'run-2', 'run-3'] : [],
        status: 'ready',
        knownAt: 1,
        hasMore: false,
        loadingMore: false,
        loadMoreFailed: false,
        retry: () => {},
        loadMore: () => {},
    }),
}));

const { WorkflowAttentionSourceProvider, useWorkflowAttentionSource } = await import('./useWorkflowAttentionSource');

describe('useWorkflowAttentionSource perf contract (W2-15)', () => {
    afterEach(() => {
        standardCleanup();
    });

    it('bails out in O(1) on unrelated global Zustand mutations without rescanning approval groups', async () => {
        const objectValuesSpy = vi.spyOn(Object, 'values');
        const hook = await renderHook(() => useWorkflowAttentionSource(), {
            wrapper: ({ children }: { children: React.ReactNode }) => (
                <WorkflowAttentionSourceProvider>{children}</WorkflowAttentionSourceProvider>
            ),
        });

        expect(hook.getCurrent().runIds).toEqual(['run-2', 'run-3']);
        objectValuesSpy.mockClear();

        const store = storeRef.current as { setState: (partial: Record<string, unknown>) => void };
        await act(async () => {
            for (let i = 1; i <= 100; i += 1) {
                store.setState({ unrelatedCounter: i });
            }
        });

        expect(objectValuesSpy).toHaveBeenCalledTimes(0);
        objectValuesSpy.mockRestore();
        await hook.unmount();
    });
});
