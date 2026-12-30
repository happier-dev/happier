import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { storage } from '@/sync/domains/state/storageStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
        resetServerFeaturesClientForTests();
        storage.setState({ artifactWorkflowPublicationArtifactsByRunId: {}, lastSyncAt: null });
    });

    it('bails out in O(1) on unrelated global Zustand mutations without rescanning approval groups', async () => {
        primeServerFeaturesSnapshot({ snapshot: {
            status: 'ready',
            features: createRootLayoutFeaturesResponse({ features: { workflows: { enabled: true } } }),
        } });
        storage.setState({ artifactWorkflowPublicationArtifactsByRunId: {
            'run-1': { 'art-1': { id: 'art-1', isDecrypted: true, title: null, header: { title: null, serverId: 'home-1' },
                headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } },
        } });
        const objectValuesSpy = vi.spyOn(Object, 'values');
        const hook = await renderHook(() => useWorkflowAttentionSource(), {
            wrapper: ({ children }: { children?: React.ReactNode }) => (
                <WorkflowAttentionSourceProvider>{children}</WorkflowAttentionSourceProvider>
            ),
        });

        expect(hook.getCurrent().runIds).toEqual(['run-2', 'run-3']);
        objectValuesSpy.mockClear();

        await act(async () => {
            for (let i = 1; i <= 100; i += 1) {
                storage.getState().setLastSyncAt(i);
            }
        });

        expect(objectValuesSpy).toHaveBeenCalledTimes(0);
        objectValuesSpy.mockRestore();
        await hook.unmount();
    });
});
