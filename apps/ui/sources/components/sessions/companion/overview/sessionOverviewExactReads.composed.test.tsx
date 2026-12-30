import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ArtifactReadBatchHttpInputV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { MachineReadBatchRequestV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';

import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { serveSessionActionHome } from '@/dev/testkit/harness/sessionActionHome';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createDeferred, renderHook } from '@/dev/testkit';

vi.mock('socket.io-client', async (original) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

installDisconnectedServerSocketBoundary();
await import('@/sync/syncEngine');

it('releases historical Machine and approval body requests when Overview demand ends', async () => {
    const accountId = 'overview-account';
    const sessionId = 'overview-session';
    const machineId = 'overview-archived-machine';
    const artifactId = '11111111-1111-4111-8111-111111119991';
    const hold = createDeferred<void>();
    const signals = new Map<string, AbortSignal | null | undefined>();
    const home = await serveSessionActionHome({
        homes: [{ key: 'session', serverUrl: 'https://overview-exact-reads.test', accountId, currentAccount: true }],
        route: async (request) => {
            const machine = request.path === '/v1/machines/read-batch' && MachineReadBatchRequestV1Schema.parse(request.body).machineIds.includes(machineId);
            const body = request.path === '/v1/artifacts/read' && ArtifactReadBatchHttpInputV1Schema.parse(request.body);
            const approval = body && !('projection' in body) && body.artifactIds.includes(artifactId);
            if (!machine && !approval) return undefined;
            signals.set(request.path, request.signal);
            await hold.promise;
            return Response.json({ items: [] });
        },
    });
    const disconnect = await home.restoreActiveConnection();
    try {
        const { storage, useOpenApprovalArtifactsForSession, useServerScopedMachine } = await import('@/sync/domains/state/storage');
        const address = { serverId: home.serverId, sessionId };
        const approval = ApprovalRequestV2Schema.parse({
            v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'agent', sessionId }, requestedSurface: 'agent', actionId: 'session.capabilities.set',
            actionArgs: { sessionId, kind: 'skill', id: 'skill-1', state: 'on' }, summary: 'Change capabilities',
            executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller: { kind: 'host' },
                ...address, actionId: 'session.capabilities.set', requestId: 'request' },
        });
        const machine = createHydratedPlainMachineFixture({
            id: machineId, accountId, machine: { active: false, revokedAt: 1, metadata: null, historicalContentOmitted: true },
        });
        await vi.waitFor(() => expect(storage.getState().isDataReady).toBe(true));
        await act(async () => {
            storage.getState().applyMachines([machine], true, { sourceServerId: home.serverId, sourceAccountId: accountId });
            storage.getState().markMachineListSettled(home.serverId);
            storage.getState().applyArtifacts([{ id: artifactId, isDecrypted: true,
                header: buildApprovalRequestArtifactHeaderV1(approval), sourceServerId: home.serverId,
                title: approval.summary, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }]);
        });
        const hook = await renderHook(({ enabled }: { enabled: boolean }) => {
            useOpenApprovalArtifactsForSession(address, enabled);
            useServerScopedMachine(home.serverId, machineId, machine => machine?.id, enabled);
        }, { initialProps: { enabled: false } });
        try {
            expect([...signals.keys()]).toEqual([]);
            await hook.rerender({ enabled: true });
            await vi.waitFor(() => expect([...signals.keys()].sort()).toEqual(['/v1/artifacts/read', '/v1/machines/read-batch']));
            await hook.rerender({ enabled: false });
            expect([...signals.values()].map(signal => signal?.aborted)).toEqual([true, true]);
        } finally {
            hold.resolve();
            await hook.unmount();
        }
    } finally {
        hold.resolve();
        await disconnect();
        await home.dispose();
    }
});
