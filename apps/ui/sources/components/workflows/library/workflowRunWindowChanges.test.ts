import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { workflowRunListWindowStoreKey, workflowRunRowFromSummary } from '@/sync/store/domains/workflowRuns';

const listWorkflowRunsMock = vi.hoisted(() => vi.fn());

vi.mock('@/sync/domains/workflows/workflowRunListActions', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/workflows/workflowRunListActions')>();
    return {
        ...actual,
        listWorkflowRuns: (...args: unknown[]) => listWorkflowRunsMock(...args),
    };
});

import { refreshWorkflowRunWindowChanges } from './workflowRunWindowChanges';

function createDeferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function createLifetime(isCurrent = () => true): ServerAccountScopeLifetime {
    return {
        scope: { serverId: 'server-1', accountId: 'account-1' },
        isCurrent,
        onRetire: () => ({ dispose: () => {} }),
    } as unknown as ServerAccountScopeLifetime;
}

describe('refreshWorkflowRunWindowChanges', () => {
    beforeEach(() => {
        listWorkflowRunsMock.mockReset();
        storage.setState({
            workflowRunListWindows: {},
            workflowRunsById: {},
        });
    });

    it('paginates multiple selections concurrently while preserving exact upsert and membership order', async () => {
        const lifetime = createLifetime();
        const storeId = workflowRunListWindowStoreKey('all', lifetime.scope);
        const existingRun = createWorkflowRunSummaryFixture({
            id: 'run-existing',
            sourceArtifactId: 'src-a',
            createdAt: '2026-09-08T10:00:00.000Z',
        });
        storage.setState({
            workflowRunListWindows: {
                [storeId]: {
                    windowId: storeId,
                    runIds: [existingRun.id],
                    nextCursor: null,
                    frontier: null,
                    sourceArtifactIdsByRunId: { [existingRun.id]: 'src-a' },
                } as never,
            },
            workflowRunsById: {},
        });

        const firstSelectionDeferred = createDeferred<{
            runs: ReturnType<typeof createWorkflowRunSummaryFixture>[];
            metadataByRunId: Record<string, null>;
            nextCursor?: string;
        }>();
        const secondSelectionDeferred = createDeferred<{
            runs: ReturnType<typeof createWorkflowRunSummaryFixture>[];
            metadataByRunId: Record<string, null>;
            nextCursor?: string;
        }>();
        const thirdSelectionDeferred = createDeferred<{
            runs: ReturnType<typeof createWorkflowRunSummaryFixture>[];
            metadataByRunId: Record<string, null>;
            nextCursor?: string;
        }>();

        const startedFilters: Array<{ runIds?: readonly string[]; sourceArtifactId?: string }> = [];
        listWorkflowRunsMock.mockImplementation((input: { filter: { runIds?: readonly string[]; sourceArtifactId?: string } }) => {
            startedFilters.push({
                runIds: input.filter.runIds,
                sourceArtifactId: input.filter.sourceArtifactId,
            });
            if (input.filter.runIds) return firstSelectionDeferred.promise;
            if (input.filter.sourceArtifactId === 'src-a') return secondSelectionDeferred.promise;
            if (input.filter.sourceArtifactId === 'src-b') return thirdSelectionDeferred.promise;
            throw new Error(`unexpected filter: ${JSON.stringify(input.filter)}`);
        });

        const upsertedBatches: string[][] = [];
        const originalUpsert = storage.getState().upsertWorkflowRuns;
        storage.setState({
            upsertWorkflowRuns: ((rows: ReadonlyArray<{ id: string }>, scope: unknown) => {
                upsertedBatches.push(rows.map(row => row.id));
                return originalUpsert(rows as never, scope as never);
            }) as never,
        });

        const controller = new AbortController();
        const refreshPromise = refreshWorkflowRunWindowChanges(
            'all',
            { runIds: ['run-1'], sourceArtifactIds: ['src-a', 'src-b'] },
            lifetime,
            controller.signal,
        );

        await vi.waitFor(() => {
            expect(startedFilters).toHaveLength(3);
        }, { timeout: 250 });

        const run1 = createWorkflowRunSummaryFixture({ id: 'run-1', createdAt: '2026-09-08T10:03:00.000Z' });
        const runA = createWorkflowRunSummaryFixture({ id: 'run-a', sourceArtifactId: 'src-a', createdAt: '2026-09-08T10:02:00.000Z' });
        const runB = createWorkflowRunSummaryFixture({ id: 'run-b', sourceArtifactId: 'src-b', createdAt: '2026-09-08T10:01:00.000Z' });

        // Resolve out of order (3rd -> 2nd -> 1st) to verify deterministic selection order is preserved.
        thirdSelectionDeferred.resolve({ runs: [runB], metadataByRunId: { [runB.id]: null } });
        secondSelectionDeferred.resolve({ runs: [runA], metadataByRunId: { [runA.id]: null } });
        firstSelectionDeferred.resolve({ runs: [run1], metadataByRunId: { [run1.id]: null } });

        await expect(refreshPromise).resolves.toBe('changed');
        expect(upsertedBatches).toEqual([['run-1'], ['run-a'], ['run-b']]);
    });

    it('propagates listWorkflowRuns errors and does not upsert partial batches on failure', async () => {
        const lifetime = createLifetime();
        const storeId = workflowRunListWindowStoreKey('all', lifetime.scope);
        const existingRun = createWorkflowRunSummaryFixture({ id: 'run-existing', sourceArtifactId: 'src-a' });
        const existingRow = workflowRunRowFromSummary(existingRun, null);
        storage.setState({
            workflowRunListWindows: {
                [storeId]: {
                    windowId: storeId,
                    runIds: [existingRow.id],
                    nextCursor: null,
                    frontier: null,
                    sourceArtifactIdsByRunId: { [existingRow.id]: 'src-a' },
                } as never,
            },
            workflowRunsById: {},
        });

        const upsertedBatches: string[][] = [];
        storage.setState({
            upsertWorkflowRuns: ((rows: ReadonlyArray<{ id: string }>) => {
                upsertedBatches.push(rows.map(row => row.id));
            }) as never,
        });

        listWorkflowRunsMock.mockImplementation((input: { filter: { sourceArtifactId?: string } }) => {
            if (input.filter.sourceArtifactId === 'src-a') {
                return Promise.reject(new Error('selection_failed'));
            }
            return Promise.resolve({
                runs: [createWorkflowRunSummaryFixture({ id: 'run-b', sourceArtifactId: 'src-b' })],
                metadataByRunId: { 'run-b': null },
            });
        });

        const controller = new AbortController();
        await expect(refreshWorkflowRunWindowChanges(
            'all',
            { sourceArtifactIds: ['src-a', 'src-b'] },
            lifetime,
            controller.signal,
        )).rejects.toThrow('selection_failed');
        expect(upsertedBatches).toEqual([]);
    });
});
