import { afterEach, expect, it } from 'vitest';

import { createSessionFixture, renderHook, standardCleanup } from '@/dev/testkit';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';
import { useSessionPendingActivationPresentation } from './useSessionPendingActivationPresentation';

afterEach(standardCleanup);

const waiting: PendingMessage = {
    id: 'row', localId: 'row', messageRole: 'user', text: 'Go on', createdAt: 2, updatedAt: 2, rawRecord: null,
    pendingDeliveryStatus: 'server_queued',
};

it.each([
    { where: 'the Home', placement: { runtimePlacement: { kind: 'home' as const } }, primaryAction: 'resume' },
    { where: 'a computer nobody has heard from yet', placement: {}, primaryAction: null },
])('offers Resume beside a waiting message by where the closed Session runs: $where', async ({ placement, primaryAction }) => {
    const session = createSessionFixture({ id: 's1', active: false, activeAt: 1, ...placement });
    const hook = await renderHook(() => useSessionPendingActivationPresentation({
        sessionId: 's1', session, ownerMetadata: {}, machineReachable: null, canWrite: true, canStart: true,
        pendingMessages: [waiting], managedWakeProjection: null,
    }));
    expect(hook.getCurrent().presentation).toMatchObject({ kind: 'queued', primaryAction });
});
