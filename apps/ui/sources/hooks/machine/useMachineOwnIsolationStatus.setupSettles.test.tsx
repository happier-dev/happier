import { afterAll, beforeEach, expect, it, vi } from 'vitest';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/sessionOpsNetworkBoundary')).createSessionOpsSocketIoClientBoundary(importOriginal));

import { act, createMachineFixture, createMachineMetadataFixture, renderHook, waitForTestEvent } from '@/dev/testkit';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';

const network = await installSessionOpsNetworkBoundary();
beforeEach(() => network.resetRequests());
afterAll(() => network.dispose());
const { useMachineOwnIsolationStatus } = await import('./useMachineOwnIsolationStatus');

// Real Action executor and Machine store; only the network is substituted.
it('reads the member folders again once the computer has finished applying separate users', async () => {
    const home = await network.addHome('https://server-a', 'account-a', { serverIdentityId: 'setup-settles-home' });
    const { resolveServerProfileScopeId } = await import('@/sync/domains/server/serverProfiles');
    const serverId = resolveServerProfileScopeId(home);
    const scope = { serverId, accountId: 'account-a' };
    const applying = createMachineFixture({ id: 'settling', isShared: true, active: true, activeAt: Date.now(),
        metadata: { ...createMachineMetadataFixture(), platform: 'linux',
            agentIsolation: { enabled: true, memberProvisioning: 'linuxUsersV1' } },
        daemonState: { status: 'running', agentIsolation: { kind: 'applying', phase: 'account' } } });
    await publishMachineInventoryForTest(scope, [applying]);
    network.respond('machines.agentIsolation.status', { protection: 'setup_pending', status: { kind: 'applying', phase: 'account' } });
    const reads = () => network.requests.filter(request => request.method === 'machines.agentIsolation.status').length;
    const hook = await renderHook(() => useMachineOwnIsolationStatus({ machineId: applying.id, machine: applying, serverId, enabled: true }));
    try {
        await waitForTestEvent(hook.subscribe, () => hook.getCurrent(), value => value.status !== null || value.failed);
        expect(hook.getCurrent().status).toMatchObject({ status: { kind: 'applying' } });
        expect(reads()).toBe(1);
        expect.soft(hook.getCurrent()).toMatchObject({ loading: true, failed: false });
        network.respond('machines.agentIsolation.status', { protection: 'setup_pending', status: { kind: 'member_not_prepared' } });
        await act(async () => { await publishMachineInventoryForTest(scope, [{ ...applying, daemonStateVersion: applying.daemonStateVersion + 1,
            daemonState: { status: 'running', agentIsolation: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' } } }]); });
        await waitForTestEvent(hook.subscribe, () => hook.getCurrent(), value => value.launchPreparable);
        expect(hook.getCurrent()).toMatchObject({ loading: false, failed: false });
        expect(reads()).toBe(2);
    } finally { await hook.unmount(); }
});

it.each([['pairing-guest', true], ['pairing-owner', false]])(
    'keeps the typed Machine refusal from the folder status read of a computer that %s holds', async (custodianAccountId, ownMachine) => {
    const home = await network.addHome('https://pairing-home', 'pairing-guest', { serverIdentityId: 'pairing-home' });
    const { resolveServerProfileScopeId } = await import('@/sync/domains/server/serverProfiles');
    const serverId = resolveServerProfileScopeId(home);
    const machine = createMachineFixture({ id: 'pairing-required', isShared: !ownMachine, active: true, activeAt: Date.now(),
        access: { custodian: { accountId: custodianAccountId, displayName: 'Owner' }, role: 'manage', resourceMode: 'plain',
            accessState: 'ready' } });
    await publishMachineInventoryForTest({ serverId, accountId: 'pairing-guest' }, [machine]);
    network.setRpcAckResponder(async request => ({
        ok: false,
        error: 'Pairing required',
        errorCode: request.method === 'machines.agentIsolation.status' ? 'machine_key_unconfirmed' : 'METHOD_NOT_FOUND',
    }));
    const hook = await renderHook(() => useMachineOwnIsolationStatus({ machineId: machine.id, machine, serverId, enabled: true }));
    try {
        await waitForTestEvent(hook.subscribe, () => hook.getCurrent(), value => value.failed);
        expect(network.requests.some(request => request.method === 'machines.agentIsolation.status')).toBe(true);
        expect(hook.getCurrent()).toMatchObject({ status: null, failed: true, failureCode: 'machine_key_unconfirmed', ownMachine });
    } finally { await hook.unmount(); }
});
