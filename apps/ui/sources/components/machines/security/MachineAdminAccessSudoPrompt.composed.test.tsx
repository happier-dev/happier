import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/adminAccessActionIdsV1';
import type { MachineAdminAccessObservationV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import { ActionOperationSnapshotV1Schema, type ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';

import { installMachinesSettingsCommonModuleMocks } from '@/components/settings/machines/machinesSettingsTestHelpers';
import { createDeferred, renderScreen } from '@/dev/testkit';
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

it.each(['answer', 'cancel'] as const)('opens one Ask password question from Security Save and can %s it there', async decision => {
    const machineId = 'admin-access-ask';
    const accountId = 'admin-access-ask-owner';
    const serverUrl = 'https://admin-access-ask.test';
    const homeId = 'srv_admin_access_ask';
    const saved = { version: 1, mode: 'none' } as const;
    const policy = { version: 1, mode: 'ask', administratorUsername: 'ops.admin' } as const;
    const observation = { version: 1, observedAt: 1, daemonUid: 998, daemonUsername: 'happier',
        daemonPrimaryGroup: 'happier', daemonIdentity: 'nonRoot', rootEquivalentGroups: [], groupMembership: { state: 'current' },
        passwordlessSudoToRoot: 'denied', managedDropIn: 'absent', tailscaledOperator: { authorization: 'unknown' } } satisfies MachineAdminAccessObservationV1;
    const home = await homes.addHome({ name: 'Ask', serverUrl, accountId, serverIdentityId: homeId, currentAccount: true });
    homes.answer(home, 'POST /v1/machines/read-batch', { body: { results: [{ machineId, status: 'found',
        machine: createPlainMachineRowFixture({ id: machineId, accountId }) }] } });
    homes.answer(home, '/v2/account/settings', { body: { content: { t: 'plain', v: {
        actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'action.operations.cancel': ['ui'] } },
    } }, version: 1 } });
    const connection = await restoreServerAccountForTest({ serverUrl, accountId,
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) }, request: homes.request });
    const { serverId } = connection;
    const { Modal, ModalProvider } = await import('@/modal');
    const { MachineAdminPowerSection } = await import('./MachineAdminPowerSection');
    const { actionOperationPresentationCoordinator } = await import('@/components/inbox/actionOperations/actionOperationPresentationRuntime');
    // The window loads its content on demand; loading it here keeps a busy computer out of the waits below.
    await import('@/components/inbox/actionOperations/ActionOperationDetailModal');
    const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
    const { consumeActionOperationSnapshotPush } = await import('@/sync/domains/actionOperations/consumeActionOperationSnapshotPush');
    const response = createDeferred<unknown>();
    const submit = createDeferred<string>();
    const show = vi.mocked(Modal.show);
    show.mockClear();
    const settle = (effect: unknown) => response.resolve({ status: 'applied', policy, metadataVersion: 2, effect });
    let current: ActionOperationSnapshotV1;
    const push = (operation: ActionOperationSnapshotV1) => act(async () => {
        current = operation;
        await consumeActionOperationSnapshotPush({
            update: { type: 'action-operation-updated', machineId, content: { t: 'plain', v: operation } },
            accountEncryptionMode: 'plain', accountId, sourceServerId: serverId,
            readSnapshot: async () => ({ kind: 'found', operation: current }), onSnapshot: actionOperationPresentationCoordinator.observe,
        });
    });
    rpc.machine.mockReset().mockImplementation(async ({ method, requestId, payload }) => {
        if (method === MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1) {
            expect(payload).toMatchObject({ adminAccess: policy, expectedAdminAccess: saved, expectedMetadataVersion: 1 });
            expect(requestId).toEqual(expect.any(String));
            submit.resolve(requestId);
            return response.promise;
        }
        if (method === 'actionOperation.get.v2') return { kind: 'found', operation: current };
        if (method === 'capabilities.invoke' && decision === 'answer') {
            expect(payload.params).toMatchObject({ taskId: 'admin-task', expectedPromptKind: 'sudo.password',
                answer: { password: 'fixture-only-value' } });
            settle({ outcome: 'applied', observation });
            return { ok: true, result: { ok: true } };
        }
        if (method === 'actionOperation.cancel.v1' && decision === 'cancel') {
            expect(payload).toEqual({ operationId: current.operationId });
            settle({ outcome: 'not_applied', reasonCode: 'cancelled' });
            return { kind: 'requested' };
        }
        throw new Error(`Unexpected Ask RPC ${method}`);
    });
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
        await publishMachineInventoryForTest({ serverId, accountId }, [createMachineFixture({
            id: machineId, activeAt: Date.now(), storageMode: 'plain', isShared: false,
            metadata: { ...createMachineFixture().metadata!, adminAccess: saved },
            daemonState: { status: 'running', adminAccess: observation },
            access: { role: 'manage', custodian: { accountId, displayName: 'Owner' }, resourceMode: 'plain', accessState: 'ready' },
        })]);
        const page = await renderScreen(<ModalProvider><MachineAdminPowerSection serverId={serverId} machineId={machineId}
            machineName="Owned QA Machine" online={true} metadataVersion={1} metadataReadable={true} canManage={true}
            shared={false} onOpenApproval={vi.fn()} /></ModalProvider>);
        screen = page;
        await page.pressByTestIdAsync('machine-security-admin-access:ask');
        await act(async () => page.changeTextByTestId('machine-security-admin-administrator-input', policy.administratorUsername));
        expect(page.findHostByTestId('machine-security-admin-save')?.props.disabled).toBe(false);
        await page.pressByTestIdAsync('machine-security-admin-save');
        await vi.waitFor(() => expect(rpc.machine).toHaveBeenCalledWith(expect.objectContaining({ method: MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1 })));
        const running = ActionOperationSnapshotV1Schema.parse({
            version: 1, operationId: 'admin-operation', requestId: await submit.promise, revision: 1,
            actionId: MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1, state: 'running', scope: { accountId, machineId },
            title: 'Set administrator access', createdAt: 1, startedAt: 2, cancellation: 'supported',
        });
        await push(running);
        expect(show).not.toHaveBeenCalled();
        const question = ActionOperationSnapshotV1Schema.parse({ ...running, revision: 2,
            domainRef: { kind: 'machineSetup', serverId: homeId, machineId, setupTask: {
                id: 'admin-task', taskKind: 'machine.setup.apply.v1', prompt: { kind: 'sudo.password', adminUsername: policy.administratorUsername },
            } },
        });
        await push(question);
        await push(ActionOperationSnapshotV1Schema.parse({ ...question, revision: 3 }));
        expect(show).toHaveBeenCalledOnce();
        const password = 'action-operation-sudo-password';
        await vi.waitFor(() => expect(page.findHostByTestId(password)?.props.secureTextEntry).toBe(true));
        if (decision === 'answer') {
            await act(async () => page.changeTextByTestId(password, 'fixture-only-value'));
            await page.pressByTestIdAsync('action-operation-sudo-send');
            await vi.waitFor(() => expect(page.getTextContent()).toContain('machineDetailPage.security.admin.saved'));
        } else {
            await page.pressByTestIdAsync('action-operation-cancel');
            await vi.waitFor(() => expect(page.findHostByTestId('machine-security-admin-save')?.props.disabled).toBe(false));
        }
        await push(ActionOperationSnapshotV1Schema.parse({ ...running, revision: 4, settledAt: 3,
            state: decision === 'answer' ? 'succeeded' : 'cancelled' }));
        expect(page.findHostByTestId(password)).toBeNull();
        expect(show).toHaveBeenCalledOnce();
        expect(rpc.machine.mock.calls.filter(([request]) => request.method === MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1)).toHaveLength(1);
    } finally {
        response.resolve({ status: 'cancelled' });
        await act(async () => Modal.hideAll());
        await screen?.unmount();
        actionOperationStore.reset();
        actionOperationPresentationCoordinator.reset();
        rpc.machine.mockReset();
        await connection.dispose();
        await homes.reset();
    }
});
