import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { useWorkspaceDetailsMachineName } = await import('./useWorkspaceDetailsMachineName');

beforeEach(() => homes.reset());
afterEach(async () => { standardCleanup(); await homes.reset(); });

it.each(['ordinary', 'managed'] as const)('uses the checkout Home alias for a %s folder', async kind => {
    const before = storage.getState();
    const active = await homes.addHome({ name: 'Focused Home', serverUrl: 'https://details-focused.test',
        accountId: 'active-account', serverIdentityId: 'srv_details_active' });
    const homeId = 'srv_details_other';
    const serverId = await homes.addHome({ name: 'Checkout Home', serverUrl: 'https://details-checkout.test',
        accountId: 'checkout-account', serverIdentityId: homeId, active: false });
    const machine = createMachineFixture({ metadataVersion: 1, metadata: { host: 'fixture', displayName: 'Active alias',
        platform: 'linux', happyCliVersion: '1', happyHomeDir: '.happy', homeDir: '/home/fixture' } });
    const otherMachine = { ...machine, metadata: { ...machine.metadata!, displayName: 'Other Home alias' } };
    const controller = { machineId: machine.id, installationId: 'installation' };
    const ref = { id: 'checkout', serverId, rootPath: '/repo', createdAtMs: 1 };
    const checkout = kind === 'ordinary' ? { ...ref, machineId: machine.id } : {
        ...ref, v: 2 as const, kind: 'managed' as const, managedId: 'guest', controller,
    };
    if (kind === 'managed') {
        const provider = { pluginId: 'fixture.compute', localId: 'vm' };
        const guest = ManagedMachineV1Schema.parse({ id: 'guest', homeId, custodianAccountId: 'checkout-account', controller,
            launch: { provider, schemaVersion: 1, name: 'Studio guest', choices: {} },
            allocation: 'bound', creationState: 'active', desired: 'stop', desiredWhen: 'now',
            resource: { contributionRef: provider, schemaVersion: 1, value: {} },
            intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true });
        homes.answer(serverId, 'POST /v1/machines/managed/actions/get', { body: guest });
    }
    try {
        storage.setState({ machines: { [machine.id]: machine }, machineListByServerId: { [active]: [machine], [serverId]: [otherMachine] } });
        const hook = await renderHook(() => useWorkspaceDetailsMachineName(checkout));
        try {
            if (kind === 'managed') await vi.waitFor(() => expect(hook.getCurrent()).toContain('Studio guest'));
            expect(hook.getCurrent()).toContain('Other Home alias');
        } finally { await hook.unmount(); }
    } finally { storage.setState(before); }
});

it('does not republish Details chrome for runtime arrivals, but follows a real Machine rename', async () => {
    const before = storage.getState();
    const serverId = getActiveServerSnapshot().serverId;
    let machine = createMachineFixture({ metadataVersion: 1,
        metadata: { host: 'fixture', displayName: 'Fixture', platform: 'linux',
            happyCliVersion: '1', happyHomeDir: '.happy', homeDir: '/home/fixture' } });
    const ref = { id: 'checkout', serverId, machineId: machine.id, rootPath: '/repo', createdAtMs: 1 };
    let renders = 0;
    try {
        storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
        const hook = await renderHook(() => { renders++; return useWorkspaceDetailsMachineName(ref); });
        try {
            expect(hook.getCurrent()).toBe('Fixture');
            const mounted = renders;
            for (let arrival = 1; arrival <= 20; arrival++) {
                machine = { ...machine, seq: machine.seq + 1, daemonStateVersion: arrival,
                    daemonState: { contributionRegistryProjectionRevision: arrival } };
                await act(async () => storage.getState().applyMachines([machine], false, { sourceServerId: serverId }));
            }
            expect(renders - mounted).toBe(0);
            machine = { ...machine, seq: machine.seq + 1, metadataVersion: 2,
                metadata: { ...machine.metadata!, displayName: 'Renamed fixture' } };
            await act(async () => storage.getState().applyMachines([machine], false, { sourceServerId: serverId }));
            expect(hook.getCurrent()).toBe('Renamed fixture');
            expect(renders - mounted).toBe(1);
        } finally { await hook.unmount(); }
    } finally { storage.setState(before); }
});
