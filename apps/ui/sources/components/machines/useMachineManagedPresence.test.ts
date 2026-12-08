import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';

import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { createMachineFixture, flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

installApprovalCommonModuleMocks();
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { useMachineManagedPresence } = await import('./useMachineManagedPresence');

beforeEach(async () => { await harness.reset(); });
afterEach(() => standardCleanup());

describe('useMachineManagedPresence', () => {
    it('skips managed inventory reads for confirmed-unmanaged machines across remounts', async () => {
        const serverId = await harness.addHome({
            name: 'Local',
            serverUrl: 'https://presence-unmanaged.test',
            serverIdentityId: 'srv_presence_unmanaged',
            accountId: 'owner',
            currentAccount: true,
        });
        harness.answer(serverId, '/v1/machines/managed/actions/list', { body: { machines: [] } });
        const ordinary = createMachineFixture({
            id: 'local-daemon-1',
            active: true,
            managedMachineRef: null,
        });

        for (let mount = 0; mount < 3; mount += 1) {
            const hook = await renderHook(() => useMachineManagedPresence(serverId, ordinary));
            try {
                await flushHookEffects({ cycles: 20 });
                expect(hook.getCurrent()).toBeNull();
            } finally {
                await hook.unmount();
            }
        }
        expect(harness.requestsFor('/v1/machines/managed/actions/list')).toHaveLength(0);
    });

    it('reads managed inventory when the machine is managed or transitions from unmanaged to enrolled', async () => {
        const homeId = 'srv_presence_managed';
        const serverId = await harness.addHome({
            name: 'Compute',
            serverUrl: 'https://presence-managed.test',
            serverIdentityId: homeId,
            accountId: 'owner',
            currentAccount: true,
        });
        const managedRow = ManagedMachineV1Schema.parse({
            id: 'managed-guest-1',
            homeId,
            custodianAccountId: 'owner',
            enrolledMachineId: 'guest-1',
            launch: { provider: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, name: 'Build VM', choices: {} },
            controller: { machineId: 'controller', installationId: 'installation' },
            allocation: 'bound',
            creationState: 'active',
            resource: { contributionRef: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, value: {} },
            desired: 'stop',
            desiredWhen: 'now',
            intentRevision: 1,
            retention: { kind: 'until-delete' },
            wakeOnAcceptedMessage: true,
            observation: { observedAt: 1, availability: 'present', power: 'stopped', storage: 'lost' },
        });
        harness.answer(serverId, '/v1/machines/managed/actions/list', { body: { machines: [managedRow] } });

        const unmanaged = createMachineFixture({ id: 'guest-1', active: false, managedMachineRef: null });
        const enrolled = createMachineFixture({
            id: 'guest-1',
            active: false,
            managedMachineRef: { homeId, managedId: managedRow.id },
        });

        const hook = await renderHook(
            ({ machine }: { machine: typeof unmanaged }) => useMachineManagedPresence(serverId, machine),
            { initialProps: { machine: unmanaged } },
        );
        try {
            await flushHookEffects({ cycles: 20 });
            expect(harness.requestsFor('/v1/machines/managed/actions/list')).toHaveLength(0);
            expect(hook.getCurrent()).toBeNull();

            await act(async () => {
                await hook.rerender({ machine: enrolled });
            });
            await waitForHomeGovernance(() => expect(hook.getCurrent()?.offline?.state).toBe('storage_lost'));
            expect(harness.requestsFor('/v1/machines/managed/actions/list')).toHaveLength(1);
        } finally {
            await hook.unmount();
        }
    });
});
