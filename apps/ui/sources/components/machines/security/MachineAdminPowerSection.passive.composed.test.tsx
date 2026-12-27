import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/adminAccessActionIdsV1';
import type { MachineAdminAccessObservationV1 } from '@happier-dev/protocol/machines/adminAccessV1';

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
        const panel = (refreshKey: number) => <ModalProvider><MachineAdminPowerSection serverId={serverId} machineId={machineId}
            machineName="Owned QA Machine" online={true} metadataVersion={1} metadataReadable={true} canManage={true}
            shared={false} onOpenApproval={vi.fn()} refreshKey={refreshKey} /></ModalProvider>;
        screen = await renderScreen(panel(0));
        const mounted = screen;
        await vi.waitFor(() => expect(mounted.findByTestId('machine-security-admin-preauthorization')).not.toBeNull());
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
        expect(rpc.machine).not.toHaveBeenCalled();
        await screen.update(panel(1));
        await vi.waitFor(() => expect(rpc.machine).toHaveBeenCalledOnce());
        expect(rpc.machine).toHaveBeenCalledWith(expect.objectContaining({ machineId, method: 'machines.setup.adminAccess.inspect' }));
        await screen.update(panel(1));
        expect(rpc.machine).toHaveBeenCalledOnce();
        await screen.pressByTestIdAsync('machine-security-admin-preauthorization-check');
        await vi.waitFor(() => expect(rpc.machine).toHaveBeenCalledTimes(2));
    } finally {
        await screen?.unmount();
        await connection.dispose();
        await homes.reset();
    }
});

it.each([
    { grant: 'preauthorized', managedDropIn: 'valid', passwordlessSudoToRoot: 'allowed', canRetry: true },
    { grant: 'ask', managedDropIn: 'unknown', passwordlessSudoToRoot: 'denied', reasonCode: 'needs_admin_to_check', canRetry: false },
    { grant: 'unknown', managedDropIn: 'unknown', passwordlessSudoToRoot: 'denied', reasonCode: 'observationFailed', canRetry: false },
] as const)('shows the right withdrawal recovery on a fresh Security mount ($grant)', async ({ grant, canRetry, ...facts }) => {
    const machineId = 'admin-access-withdrawal';
    const accountId = 'admin-access-withdrawal-owner';
    const serverUrl = 'https://admin-access-withdrawal.test';
    const policy = { version: 1, mode: 'none' } as const;
    const observation = { version: 1, observedAt: 1, daemonUid: 998, daemonUsername: 'happier',
        daemonPrimaryGroup: 'happier', daemonIdentity: 'nonRoot', rootEquivalentGroups: [], groupMembership: { state: 'current' },
        ...facts, tailscaledOperator: { authorization: 'unknown' } } satisfies MachineAdminAccessObservationV1;
    rpc.machine.mockReset().mockResolvedValue({ status: 'unchanged', policy, metadataVersion: 2,
        effect: { outcome: 'applied', observation: { ...observation, managedDropIn: 'absent', passwordlessSudoToRoot: 'denied' } } });
    const home = await homes.addHome({ name: 'Admin Access', serverUrl, accountId, currentAccount: true });
    homes.answer(home, 'POST /v1/machines/read-batch', { body: { results: [{ machineId, status: 'found',
        machine: createPlainMachineRowFixture({ id: machineId, accountId }) }] } });
    const connection = await restoreServerAccountForTest({ serverUrl, accountId,
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) }, request: homes.request });
    const { serverId } = connection;
    const { ModalProvider } = await import('@/modal');
    const { MachineAdminPowerSection } = await import('./MachineAdminPowerSection');
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
        await publishMachineInventoryForTest({ serverId, accountId }, [createMachineFixture({
            id: machineId, activeAt: Date.now(), storageMode: 'plain', isShared: false,
            metadata: { ...createMachineFixture().metadata!, adminAccess: policy },
            daemonState: { status: 'running', adminAccess: observation },
            access: { role: 'manage', custodian: { accountId, displayName: 'Owner' }, resourceMode: 'plain', accessState: 'ready' },
        })]);
        screen = await renderScreen(<ModalProvider><MachineAdminPowerSection serverId={serverId} machineId={machineId}
            machineName="Owned QA Machine" online={true} metadataVersion={2} metadataReadable={true} canManage={true}
            shared={false} onOpenApproval={vi.fn()} /></ModalProvider>);
        const mounted = screen;
        const retry = 'machine-security-admin-withdrawal-retry';
        if (!canRetry) {
            expect(mounted.findByTestId(retry)).toBeNull();
            const text = mounted.getTextContent();
            if (grant === 'ask') {
                expect(text).toContain('machineDetailPage.security.admin.withdrawalConsole');
                expect(text).not.toContain('machineDetailPage.security.admin.withdrawalPending');
            } else {
                expect(text).not.toContain('machineDetailPage.security.admin.withdrawalConsole');
            }
            expect(rpc.machine).not.toHaveBeenCalled();
            return;
        }
        await vi.waitFor(() => expect(mounted.findByTestId(retry)).not.toBeNull());
        expect(rpc.machine).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync(retry);
        // The person's own press is the answer: no second review opens in between.
        await vi.waitFor(() => expect(rpc.machine).toHaveBeenCalledOnce());
        expect(mounted.findByTestId('actions.confirmation-review.decision-approve')).toBeNull();
        expect(rpc.machine).toHaveBeenCalledWith(expect.objectContaining({ serverId, accountId, machineId,
            method: MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1,
            payload: expect.objectContaining({ adminAccess: policy, expectedAdminAccess: policy, expectedMetadataVersion: 2 }),
        }));
        await vi.waitFor(() => expect(mounted.getTextContent()).toContain('machineDetailPage.security.admin.saved'));
    } finally {
        await screen?.unmount();
        await connection.dispose();
        await homes.reset();
    }
});
