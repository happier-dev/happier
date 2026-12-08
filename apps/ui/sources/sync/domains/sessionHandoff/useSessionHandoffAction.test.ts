import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { createMachineFixture, createSessionFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { createWorkspaceSyncHarness } from '@/dev/testkit/harness/workspaceSyncHarness';
import { observeMachinePresenceForTest } from '@/dev/testkit/harness/machinePresence';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const daemon = {
    probes: [] as string[],
    reply: (): unknown => { throw new Error('source daemon unavailable'); },
};
const home = createWorkspaceSyncHarness(input => {
    if (input.method !== RPC_METHODS.CAPABILITIES_DESCRIBE) throw new Error(`Unexpected RPC: ${input.method}`);
    daemon.probes.push(input.machineId);
    return daemon.reply();
});
await home.ready;

const { useSessionHandoffAction } = await import('./useSessionHandoffAction');
const { SessionHandoffPickerModal } = await import('@/components/sessions/handoff/SessionHandoffPickerModal');
const { storage } = await import('@/sync/domains/state/storage');
const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { Modal } = await import('@/modal');

describe('useSessionHandoffAction', () => {
    beforeEach(async () => {
        await home.reset();
        daemon.probes.length = 0;
        daemon.reply = () => { throw new Error('source daemon unavailable'); };
        vi.mocked(Modal.show).mockClear();
        vi.mocked(Modal.alert).mockClear();
    });

    afterEach(async () => {
        standardCleanup();
        await home.dispose();
    });

    it.each(['session_action_menu', 'session_info'] as const)(
        'opens SessionHandoffPickerModal directly at %s with zero blocking CAPABILITIES_DESCRIBE probes',
        async placement => {
            const features = createRootLayoutFeaturesResponse();
            for (const id of ['sessions', 'sessions.handoff', 'machines', 'machines.transfer', 'machines.transfer.directPeer'] as const) {
                expect(tryWriteServerEnabledBitInPlace(features, id, true)).toBe(true);
            }
            expect(tryWriteServerEnabledBitInPlace(features, 'machines.transfer.serverRouted', false)).toBe(true);
            primeServerFeaturesSnapshot({ serverId: home.serverId, snapshot: { status: 'ready', features } });

            const session = createSessionFixture({
                id: 'handoff-session',
                serverId: home.serverId,
                metadata: { machineId: 'machine-a', path: '/repo', host: 'source' },
            });
            const execute = vi.fn(async () => ({ ok: false as const, errorCode: 'unexpected', error: 'Unexpected transfer' }));
            storage.getState().applyMachines(
                [createMachineFixture({ id: 'machine-a', active: true, activeAt: Date.now() })],
                false,
                { sourceServerId: home.serverId, sourceAccountId: home.accountId },
            );
            observeMachinePresenceForTest({ serverId: home.serverId, accountId: home.accountId }, ['machine-a']);

            const hook = await renderHook(() => useSessionHandoffAction({
                sessionId: session.id,
                session,
                serverId: home.serverId,
                reachableMachineId: 'machine-a',
                sessionHandoffFeatureEnabled: true,
                execute,
                placement,
            }));

            expect(hook.getCurrent().availability).toEqual({ available: true, reason: 'available' });

            let run!: ReturnType<ReturnType<typeof useSessionHandoffAction>['run']>;
            await act(async () => {
                run = hook.getCurrent().run();
            });

            await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledOnce());
            expect(daemon.probes).toHaveLength(0);
            expect(Modal.alert).not.toHaveBeenCalled();
            expect(vi.mocked(Modal.show).mock.calls[0]?.[0].component).toBe(SessionHandoffPickerModal);

            vi.mocked(Modal.show).mock.calls[0]?.[0].onRequestClose?.();
            await expect(run).resolves.toBeNull();
            await hook.unmount();
        },
    );
});
