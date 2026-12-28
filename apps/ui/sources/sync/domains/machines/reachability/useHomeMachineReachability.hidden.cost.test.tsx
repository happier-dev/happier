import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMachineFixture, createMachineMetadataFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import * as storageSubscriptions from '@/sync/domains/state/storageSubscriptions';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);

const { storage } = await import('@/sync/domains/state/storageStore');
const { clearMachineRequestReachabilityForTest, recordMachineRequestFailed, resolveMachineReachability } = await import('./machineReachability');
const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
const { useHomeMachineReachability } = await import('./useHomeMachineReachability');

const initialStorage = storage.getState();
const HOME = { serverId: 'srv_hidden_card', accountId: 'account-hidden' };
const OTHER_HOME = { ...HOME, serverId: 'srv_other_card' };
const MACHINE_ROOTS = new Set<PropertyKey>(['machines', 'machineListByServerId', 'machineRecordsByServerId',
    'machineListStatusByServerId', 'machinePresenceByServerId', 'machinePresenceById', 'machineDisplayById']);

/** Live registrations a storage write can reach: an unscoped reader, or one that names Machine facts. */
function observeLiveMachineSubscriptions() {
    let live = 0;
    const register = storageSubscriptions.subscribeStoragePaths;
    const spy = vi.spyOn(storageSubscriptions, 'subscribeStoragePaths').mockImplementation((paths, listener) => {
        const release = register(paths, listener);
        if (!paths.some(path => path[0] === 'state' && (path.length === 1 || MACHINE_ROOTS.has(path[1]!)))) return release;
        live += 1;
        let released = false;
        return () => {
            if (!released) { released = true; live -= 1; }
            release();
        };
    });
    return { get live() { return live; }, restore: () => spy.mockRestore() };
}

type Reachability = ReturnType<typeof useHomeMachineReachability>;
let current: Reachability;
let renders = 0;
const Card = React.memo(function Card() {
    renders += 1;
    current = useHomeMachineReachability({ serverId: HOME.serverId });
    return null;
});
const Page = ({ shown }: { shown: boolean }) => <PluginSurfaceFocusEligibilityProvider active={shown}><Card /></PluginSurfaceFocusEligibilityProvider>;
const machines = (count: number, name = 'Studio') => Array.from({ length: count }, (_, index) => {
    const now = Date.now();
    return createMachineFixture({ id: `machine-${index}`, active: true, activeAt: now, updatedAt: now,
        metadata: createMachineMetadataFixture({ displayName: `${name} ${index}` }) });
});

describe('a hidden Home card', () => {
    beforeEach(async () => {
        await home.reset();
        storage.setState(initialStorage, true);
        await home.addHome({ name: 'Hidden card', serverUrl: 'https://hidden-card.example.test',
            serverIdentityId: HOME.serverId, accountId: HOME.accountId });
    });
    afterEach(async () => {
        clearMachineRequestReachabilityForTest();
        await standardCleanup();
        vi.restoreAllMocks();
        storage.setState(initialStorage, true);
        await home.reset();
    });

    it.each([2, 20])('follows none of %i computers while hidden and shows the current ones when seen again', async (count) => {
        await publishMachineInventoryForTest(HOME, machines(count));
        await home.addHome({ name: 'Other Home', serverUrl: 'https://other-card.example.test',
            serverIdentityId: OTHER_HOME.serverId, accountId: OTHER_HOME.accountId, active: false });
        const otherMachine = createMachineFixture({
            id: 'machine-0', active: true, activeAt: Date.now(), updatedAt: Date.now(),
            metadata: createMachineMetadataFixture({ displayName: 'Other Home computer' }),
        });
        await publishMachineInventoryForTest(OTHER_HOME, [otherMachine]);
        const subscriptions = observeLiveMachineSubscriptions();
        const screen = await renderScreen(<Page shown />);
        try {
            expect(current.machines).toHaveLength(count);
            expect(subscriptions.live).toBeGreaterThan(0);
            const seen = current;

            await screen.update(<Page shown={false} />);
            expect(subscriptions.live).toBe(0);
            expect(current.machines).toBe(seen.machines);

            // Unchanged while hidden: coming back shows the same rows.
            await screen.update(<Page shown />);
            expect(current.machines).toEqual(seen.machines);
            await screen.update(<Page shown={false} />);

            const hiddenRenders = renders;
            const hiddenRequests = home.requests.length;
            expect(resolveMachineReachability(OTHER_HOME, otherMachine)).toBe('reachable');
            await act(async () => recordMachineRequestFailed({ ...OTHER_HOME, machineId: otherMachine.id }));
            expect(resolveMachineReachability(OTHER_HOME, otherMachine)).toBe('unreachable');
            await act(async () => publishMachineInventoryForTest(HOME, machines(count, 'Renamed')));
            expect(subscriptions.live).toBe(0);
            expect(home.requests).toHaveLength(hiddenRequests);
            expect(renders).toBe(hiddenRenders);
            expect(current.machines[0]?.presence.name).toBe('Studio 0');

            await screen.update(<Page shown />);
            expect(current.machines[0]).toMatchObject({ presence: { name: 'Renamed 0', reachability: 'reachable' }, outage: null });
            expect(current.availability.kind).toBe('present');
        } finally {
            await screen.unmount();
            subscriptions.restore();
        }
    });
});
