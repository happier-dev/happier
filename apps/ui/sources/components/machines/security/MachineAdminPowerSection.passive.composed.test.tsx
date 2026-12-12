import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { installMachinesSettingsCommonModuleMocks } from '@/components/settings/machines/machinesSettingsTestHelpers';
import { renderScreen } from '@/dev/testkit';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';

const rpc = vi.hoisted(() => ({ machine: vi.fn() }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(rpc.machine);
});

installMachinesSettingsCommonModuleMocks({
    modal: async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
        renderCustomModals: true,
    }).module,
});

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();

it('reads Preauthorized steps only when the person asks: opening Security runs no administrator inspect', async () => {
    const machineId = 'admin-access-passive';
    const accountId = 'admin-access-passive-owner';
    const serverUrl = 'https://admin-access-passive.test';
    rpc.machine.mockResolvedValue({ observation: { version: 1, observedAt: 2, daemonUid: 998, daemonUsername: 'happier',
        daemonPrimaryGroup: 'happier', daemonIdentity: 'nonRoot', rootEquivalentGroups: [], groupMembership: { state: 'current' },
        passwordlessSudoToRoot: 'denied', managedDropIn: 'absent', tailscaledOperator: { authorization: 'unknown' } },
        preauthorizationIssue: { cause: 'sudo_denied' }, checkedAt: 2,
        adminAccess: { version: 1, mode: 'preauthorized' }, metadataVersion: 1 });
    const home = await homes.addHome({ name: 'Admin Access', serverUrl, accountId, currentAccount: true });
    homes.answer(home, 'POST /v1/machines/read-batch', { body: { results: [{ machineId, status: 'found',
        machine: createPlainMachineRowFixture({ id: machineId, accountId }) }] } });
    const connection = await restoreServerAccountForTest({ serverUrl, accountId,
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) }, request: homes.request });
    const serverId = connection.serverId;
    const { ModalProvider } = await import('@/modal');
    const { MachineAdminPowerSection } = await import('./MachineAdminPowerSection');
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
        await publishMachineInventoryForTest({ serverId, accountId }, [createMachineFixture({
            id: machineId, activeAt: Date.now(), storageMode: 'plain', isShared: false,
            metadata: { ...createMachineFixture().metadata!, adminAccess: { version: 1, mode: 'preauthorized' } },
            daemonState: { status: 'running', adminAccess: { version: 1, observedAt: 1, daemonUid: 998, daemonUsername: 'happier',
                daemonPrimaryGroup: 'happier', daemonIdentity: 'nonRoot', rootEquivalentGroups: [], groupMembership: { state: 'current' },
                passwordlessSudoToRoot: 'denied', managedDropIn: 'absent', tailscaledOperator: { authorization: 'unknown' } } },
            access: { role: 'manage', custodian: { accountId, displayName: 'Owner' }, resourceMode: 'plain', accessState: 'ready' },
        })]);
        screen = await renderScreen(<ModalProvider><MachineAdminPowerSection serverId={serverId} machineId={machineId}
            machineName="Owned QA Machine" online={true} metadataVersion={1} metadataReadable={true} canManage={true}
            shared={false} onOpenApproval={vi.fn()} /></ModalProvider>);
        const mounted = screen;
        await vi.waitFor(() => expect(mounted.findByTestId('machine-security-admin-preauthorization')).not.toBeNull());
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
        expect(rpc.machine).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('machine-security-admin-preauthorization-check');
        await vi.waitFor(() => expect(rpc.machine).toHaveBeenCalledOnce());
        expect(rpc.machine).toHaveBeenCalledWith(expect.objectContaining({ machineId, method: 'machines.setup.adminAccess.inspect' }));
    } finally {
        await screen?.unmount();
        await connection.dispose();
        await homes.reset();
    }
});
