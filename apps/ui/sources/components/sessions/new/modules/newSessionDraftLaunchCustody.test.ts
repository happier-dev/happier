import { describe, expect, it } from 'vitest';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';

import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { reconcileActionOperationsOnce } from '@/sync/domains/actionOperations/actionOperationRuntime';
import { createActionOperationSelectors } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { createActionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import type { ActionOperationProjection } from '@/sync/domains/actionOperations/actionOperationSelectors';
import {
    isNewSessionDraftLaunchInCustody,
    resolveNewSessionDraftLaunchState,
} from './newSessionDraftLaunchCustody';

const ACCOUNT_ID = 'account-a';
const ATTEMPT_ID = 'attempt-a';

function operation(overrides: Partial<ActionOperationSnapshotV1> = {}): ActionOperationProjection {
    return {
        serverId: 'server-a',
        observation: 'available',
        isUnavailableProjection: false,
        snapshot: {
            version: 1,
            operationId: 'op-1',
            requestId: ATTEMPT_ID,
            revision: 1,
            actionId: 'session.spawn_new',
            state: 'running',
            scope: { accountId: ACCOUNT_ID, machineId: 'machine-a' },
            title: 'Start session',
            createdAt: 1,
            cancellation: 'unsupported',
            ...overrides,
        } as ActionOperationSnapshotV1,
    };
}

describe('new Session draft launch state', () => {
    it('reads the launch from the Action operation that owns it, never from a retained attempt id', () => {
        expect(resolveNewSessionDraftLaunchState({
            accountId: ACCOUNT_ID,
            launchUserAttemptId: ATTEMPT_ID,
            operations: [],
        })).toBeNull();
        expect(resolveNewSessionDraftLaunchState({
            accountId: ACCOUNT_ID,
            launchUserAttemptId: undefined,
            operations: [operation()],
        })).toBeNull();
    });

    it('reports a running launch as starting and a failed one as failed', () => {
        expect(resolveNewSessionDraftLaunchState({
            accountId: ACCOUNT_ID,
            launchUserAttemptId: ATTEMPT_ID,
            operations: [operation({ state: 'accepted' })],
        })).toBe('launching');
        expect(resolveNewSessionDraftLaunchState({
            accountId: ACCOUNT_ID,
            launchUserAttemptId: ATTEMPT_ID,
            operations: [operation({ state: 'failed', error: { errorCode: 'E', error: 'boom' } })],
        })).toBe('failed');
    });

    it('keeps a running draft launch through a partial computer list and releases it after a complete miss', async () => {
        const store = createActionOperationStore();
        const selectors = createActionOperationSelectors();
        const { snapshot, serverId } = operation({ startedAt: 2 });
        const scope = { serverId, accountId: ACCOUNT_ID, machineId: 'machine-a' };
        store.mergeSnapshots({ serverId, snapshots: [snapshot] });
        const waitingForPage = createDeferred<void>();
        const lastPage = createDeferred<{ items: ActionOperationSnapshotV1[]; nextCursor: null }>();
        const reading = reconcileActionOperationsOnce({ scope, store, list: async ({ request }) => {
            if (!request?.cursor) return { items: [], nextCursor: 'next-page' };
            waitingForPage.resolve();
            return lastPage.promise;
        } });
        const custody = () => {
            const params = { accountId: ACCOUNT_ID, launchUserAttemptId: ATTEMPT_ID,
                operations: selectors.selectAll(store.getSnapshot()) };
            return [resolveNewSessionDraftLaunchState(params), isNewSessionDraftLaunchInCustody(params)];
        };
        const receivedCustody: Array<ReturnType<typeof custody>> = [];
        const unsubscribe = store.subscribeRequest({ serverId, accountId: ACCOUNT_ID, requestId: ATTEMPT_ID },
            () => receivedCustody.push(custody()));
        try {
            await waitingForPage.promise;
            expect(custody()).toEqual(['launching', true]);
            expect(receivedCustody).toEqual([]);
        } finally {
            lastPage.resolve({ items: [], nextCursor: null });
            try { await reading; } finally { unsubscribe(); }
        }
        expect(selectors.selectById(store.getSnapshot(), { serverId, operationId: snapshot.operationId })?.isUnavailableProjection).toBe(true);
        expect(custody()).toEqual([null, false]);
        expect(receivedCustody).toEqual([[null, false]]);
    });

    it('says nothing once the launch succeeded, while its draft custody still holds', () => {
        const operations = [operation({ state: 'succeeded' })];
        expect(resolveNewSessionDraftLaunchState({
            accountId: ACCOUNT_ID,
            launchUserAttemptId: ATTEMPT_ID,
            operations,
        })).toBeNull();
        expect(isNewSessionDraftLaunchInCustody({
            accountId: ACCOUNT_ID,
            launchUserAttemptId: ATTEMPT_ID,
            operations,
        })).toBe(true);
    });

    it('ignores another Account, another Action and another attempt', () => {
        for (const other of [
            operation({ scope: { accountId: 'account-b', machineId: 'machine-a' } }),
            operation({ actionId: 'session.fork' }),
            operation({ requestId: 'attempt-b' }),
        ]) {
            expect(resolveNewSessionDraftLaunchState({
                accountId: ACCOUNT_ID,
                launchUserAttemptId: ATTEMPT_ID,
                operations: [other],
            })).toBeNull();
        }
    });

    it('still reports a failure while an unrelated operation of the same attempt settled', () => {
        expect(resolveNewSessionDraftLaunchState({
            accountId: ACCOUNT_ID,
            launchUserAttemptId: ATTEMPT_ID,
            operations: [
                operation({ operationId: 'op-2', state: 'cancelled' }),
                operation({ state: 'failed', error: { errorCode: 'E', error: 'boom' } }),
            ],
        })).toBe('failed');
    });
});
