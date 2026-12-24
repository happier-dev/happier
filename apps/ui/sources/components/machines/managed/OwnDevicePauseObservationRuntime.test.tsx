import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineActivityForTest, publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import type { MachineActivityFacts } from '@/sync/domains/machines/machineActivity';
import { clearMachineRequestReachabilityForTest } from '@/sync/domains/machines/reachability/machineReachability';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { OwnDevicePauseObservationRuntime } = await import('./OwnDevicePauseObservationRuntime');
const { storage } = await import('@/sync/domains/state/storageStore');
const initialStorage = storage.getState();

const scope = { serverId: 'srv_pause', accountId: 'account-a' };
/** What the Home still knows of a computer that its provider paused: it last ran, and only this person's device can ask or start it. */
const oneOff = { nativeReady: true, wakeState: null, state: null,
    newSessionWake: { kind: 'unavailable' as const, reason: 'no_controller' as const } };
const computer = (id: string, active: boolean, overrides: Parameters<typeof createMachineFixture>[0] = {}) => createMachineFixture({ id, active,
    activeAt: active ? Date.now() : Date.now() - 600_000, presenceProtocolVersion: 1,
    managedMachineRef: { homeId: scope.serverId, managedId: `managed-${id}` }, managedInputRuntime: oneOff, ...overrides });

beforeEach(async () => {
    await home.reset();
    storage.setState(initialStorage, true);
    await home.addHome({ name: 'Pause Home', serverUrl: 'https://pause.example.test', serverIdentityId: scope.serverId, accountId: scope.accountId });
});
afterEach(async () => {
    clearMachineRequestReachabilityForTest();
    standardCleanup();
    await home.reset();
});

describe('a one-off computer that its provider paused', () => {
    const mount = async () => {
        const asked: unknown[] = [];
        // The provider call is the boundary: what it answers reaches the App through the Home.
        const execute = async (actionId: string, input: unknown): Promise<ActionExecuteResult> => {
            asked.push([actionId, input]);
            return { ok: false, errorCode: 'provider_unavailable', error: 'provider_unavailable' };
        };
        return { asked, screen: await renderScreen(<OwnDevicePauseObservationRuntime executeAction={execute} />) };
    };
    const inspects = (id: string) => ['machines.managed.inspect', { homeId: scope.serverId, managedId: `managed-${id}` }];

    it('asks the provider once when the computer goes quiet, and again only after it was back', async () => {
        const awake = computer('sleeper', true);
        await publishMachineInventoryForTest(scope, [awake]);
        const { asked, screen } = await mount();
        try {
            await act(async () => {});
            expect(asked).toEqual([]);
            const heard = (activity: MachineActivityFacts) => act(async () =>
                publishMachineActivityForTest([storage.getState().machines.sleeper!], activity));
            const quiet = { active: false, activeAt: awake.activeAt };
            await heard(quiet);
            await waitForHomeGovernance(() => expect(asked).toEqual([inspects('sleeper')]));
            // The provider said it runs, or didn't answer: the computer stays offline and nobody keeps asking.
            await heard(quiet);
            expect(asked).toHaveLength(1);
            // It came back and went quiet again.
            await heard({ active: true, activeAt: awake.activeAt + 5_000 });
            await heard({ active: false, activeAt: awake.activeAt + 5_000 });
            await waitForHomeGovernance(() => expect(asked).toHaveLength(2));
        } finally { await screen.unmount(); }
    });

    it('asks for one that was already quiet when the App opened, and for no other computer', async () => {
        await publishMachineInventoryForTest(scope, [
            computer('already-quiet', false),
            computer('online', true),
            computer('known-asleep', false, { managedInputRuntime: { ...oneOff, nativeReady: false, wakeState: 'asleep', state: 'asleep' } }),
            computer('home-made', false, { managedInputRuntime: { ...oneOff, newSessionWake: { kind: 'available' } } }),
            computer('gone', false, { managedInputRuntime: { ...oneOff, nativeReady: false, state: 'absent' } }),
            computer('someone-elses', false, { isShared: true }),
            computer('laptop', false, { managedInputRuntime: null, managedMachineRef: null }),
        ]);
        const { asked, screen } = await mount();
        try {
            await waitForHomeGovernance(() => expect(asked).toEqual([inspects('already-quiet')]));
            await act(async () => {});
            expect(asked).toHaveLength(1);
        } finally { await screen.unmount(); }
    });
});
