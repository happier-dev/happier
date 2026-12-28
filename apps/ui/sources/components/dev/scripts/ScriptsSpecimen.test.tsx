import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { actionOperationAddressKey } from '@/sync/domains/actionOperations/qualifiedActionOperation';

import { ScriptsSpecimen } from './ScriptsSpecimen';

afterEach(() => {
    standardCleanup();
    actionOperationStore.reset();
});

it('preserves a live New Session handoff and acknowledgement across specimen frames and exit', async () => {
    const serverId = 'connected-home';
    const operation: ActionOperationSnapshotV1 = {
        version: 1, actionId: 'session.spawn_new', operationId: 'prepared-session', revision: 1,
        state: 'succeeded', scope: { accountId: 'signed-in-account', machineId: 'workstation' },
        title: 'Create session', createdAt: 100, settledAt: 200, cancellation: 'unsupported',
        result: { kind: 'prepared', repositoryPath: '/review' },
    };
    const address = { serverId, operationId: operation.operationId };
    const key = actionOperationAddressKey(address);
    const resume = vi.fn(async () => null);
    actionOperationStore.mergeSnapshots({ serverId, snapshots: [operation], snapshotComplete: true });
    expect(actionOperationStore.markTerminalSeen(address, 250)).toBe(true);
    expect(actionOperationStore.retainNewSessionContinuation(address, resume)).toBe(true);

    const screen = await renderScreen(<ScriptsSpecimen frame="SHARED" phone={false} />);
    expect(screen.findByTestId('scripts-specimen.shared')).not.toBeNull();
    await screen.update(<ScriptsSpecimen frame="REVIEWP" phone />);
    expect(screen.findByTestId('scripts-specimen.reviewPage')).not.toBeNull();
    await screen.unmount();

    const persisted = actionOperationStore.getSnapshot();
    expect(persisted.operationsByKey.get(key)?.snapshot).toEqual(operation);
    expect(persisted.seenAtByOperationKey.get(key)).toEqual({ seenAt: 250, revision: 1 });
    const continuation = actionOperationStore.takeNewSessionContinuation(address);
    expect(continuation).toBe(resume);
    await continuation?.();
    expect(resume).toHaveBeenCalledOnce();
});
