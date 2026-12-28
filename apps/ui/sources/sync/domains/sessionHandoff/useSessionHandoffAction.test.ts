import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { createMachineFixture, createSessionFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { createWorkspaceSyncHarness } from '@/dev/testkit/harness/workspaceSyncHarness';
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
const { useInboxSessionHandoff } = await import('@/hooks/inbox/useInboxSessionHandoff');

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

            const otherHome = await home.home.addHome({
                serverUrl: 'https://other-handoff.test', name: 'Other Home', accountId: 'other-account', active: false,
            });
            await home.home.selectHomes([home.serverId, otherHome]);
            primeServerFeaturesSnapshot({ serverId: home.serverId, snapshot: { status: 'ready', features } });
            const otherFeatures = structuredClone(features);
            expect(tryWriteServerEnabledBitInPlace(otherFeatures, 'sessions.handoff', false)).toBe(true);
            primeServerFeaturesSnapshot({ serverId: otherHome, snapshot: { status: 'ready', features: otherFeatures } });
            const otherSession = { ...session, serverId: otherHome };

            const hook = await renderHook(() => {
                return {
                    enabled: useSessionHandoffAction({
                        sessionId: session.id, session, serverId: home.serverId, reachableMachineId: 'machine-a',
                        execute, placement,
                    }),
                    disabled: useSessionHandoffAction({
                        sessionId: otherSession.id, session: otherSession, serverId: otherHome, reachableMachineId: 'machine-a',
                        execute, placement,
                    }),
                    inboxEnabled: useInboxSessionHandoff(session),
                    inboxDisabled: useInboxSessionHandoff(otherSession),
                };
            });

            expect(hook.getCurrent().enabled.availability).toEqual({ available: true, reason: 'available' });
            expect(hook.getCurrent().disabled.availability.available).toBe(false);
            expect(hook.getCurrent().inboxEnabled.availability.available).toBe(true);
            expect(hook.getCurrent().inboxDisabled.availability.available).toBe(false);

            let run!: ReturnType<ReturnType<typeof useSessionHandoffAction>['run']>;
            await act(async () => {
                run = hook.getCurrent().enabled.run();
            });

            await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledOnce());
            expect(daemon.probes).toHaveLength(0);
            expect(Modal.alert).not.toHaveBeenCalled();
            expect(vi.mocked(Modal.show).mock.calls[0]?.[0].component).toBe(SessionHandoffPickerModal);

            vi.mocked(Modal.show).mock.calls[0]?.[0].onRequestClose?.();
            await expect(run).resolves.toBeNull();

            await act(async () => {
                run = hook.getCurrent().inboxEnabled.run();
            });
            await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledTimes(2));
            expect(vi.mocked(Modal.show).mock.calls[1]?.[0].component).toBe(SessionHandoffPickerModal);
            vi.mocked(Modal.show).mock.calls[1]?.[0].onRequestClose?.();
            await expect(run).resolves.toBeNull();
            await hook.unmount();
        },
    );
});
