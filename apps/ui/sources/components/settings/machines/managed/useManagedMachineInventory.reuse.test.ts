import { afterEach, describe, expect, it, vi } from 'vitest';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ManagedListInputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';

import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { act, flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { resetRuntimeFetch } from '@/utils/system/runtimeFetch';
import { readAdmittedManagedEnrollmentName } from './managedMachineInventorySnapshotReader';
import { useManagedMachineInventory } from './useManagedMachineInventory';
import { useManagedWorkerWake } from '@/components/projects/workers/useManagedWorkerWake';

installApprovalCommonModuleMocks();

afterEach(async () => {
    await standardCleanup();
    retireActiveServerAccountScopeLifetime();
    resetRuntimeFetch();
    invalidateAccountEncryptionModeCache();
    vi.restoreAllMocks();
});

describe('managed inventory reuse and narrowed worker wake (F11)', () => {
    it.each([false, true])('opens enrolled detail after the fleet unmounts (fleet changed: %s)', async fleetChanged => {
        const homeId = 'srv_enrolled_fleet_reuse';
        const managed = ManagedMachineV1Schema.parse({
            id: 'managed-one', homeId, custodianAccountId: 'owner', enrolledMachineId: 'enrolled-one',
            launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Build box', choices: {} },
            resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: { id: 'vm-one' } },
            allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        });
        const listPath = '/v1/machines/managed/actions/list';
        const homes = await serveAccountHomes({
            homes: [{ key: 'a', serverUrl: 'https://enrolled-fleet-reuse.test', serverIdentityId: homeId, accountId: 'owner' }],
            route: request => {
                if (request.path !== listPath) return undefined;
                const input = ManagedListInputV1Schema.parse(request.body);
                return Response.json({ machines: fleetChanged && input.enrolledMachineId ? [] : [managed] });
            },
        });
        const serverId = homes.homes.a!.id;
        try {
            const fleet = await renderHook(() => useManagedMachineInventory([serverId], undefined, undefined, true));
            try {
                await waitForHomeGovernance(() => expect(fleet.getCurrent().entries[serverId]?.status).toBe('ready'));
            } finally { await fleet.unmount(); }
            if (fleetChanged) await act(async () => publishHomeAccountChange(serverId, [managed.id], {
                changeKinds: ['account'], managedMachineChangedIds: [managed.id], managedMachineInventoryAffect: true,
            }));
            const detail = await renderHook(() => useManagedMachineInventory([serverId], undefined, undefined, false, managed.enrolledMachineId));
            try {
                await waitForHomeGovernance(() => expect(detail.getCurrent().entries[serverId]?.status).toBe('ready'));
                await flushHookEffects();
                expect(detail.getCurrent().machinesByServerId[serverId]?.map(row => row.id)).toEqual(fleetChanged ? [] : [managed.id]);
                expect(homes.requests.filter(request => request.path === listPath).map(request => request.body)).toEqual([
                    { homeId, archived: 'all' },
                    ...(fleetChanged ? [{ homeId, enrolledMachineId: managed.enrolledMachineId }] : []),
                ]);
            } finally { await detail.unmount(); }
        } finally { await homes.dispose(); }
    });

    it('reuses held full inventory for single-managedId lookups with zero machines.managed.get calls (F11)', async () => {
        const homeId = 'srv_managed_id_reuse';
        const first = ManagedMachineV1Schema.parse({
            id: 'managed-one', homeId, custodianAccountId: 'owner',
            launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Workspace One', choices: {} },
            resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: { id: 'vm-one' } },
            allocation: 'bound', creationState: 'active', enrolledMachineId: 'machine-1', desired: 'start', desiredWhen: 'now',
            intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        });
        const second = { ...first, id: 'managed-two', enrolledMachineId: 'machine-2', launch: { ...first.launch, name: 'Workspace Two' } };
        const homes = await serveAccountHomes({
            homes: [{ key: 'a', serverUrl: 'https://managed-id-reuse.test', serverIdentityId: homeId, accountId: 'owner' }],
            route: request => {
                if (request.path === '/v1/machines/managed/actions/list') return Response.json({ machines: [first, second] });
                if (request.path === '/v1/machines/managed/actions/get') return Response.json(first);
                return undefined;
            },
        });
        const serverId = homes.homes.a!.id;
        const full = await renderHook(() => useManagedMachineInventory([serverId]));
        let single: Awaited<ReturnType<typeof renderHook<ReturnType<typeof useManagedMachineInventory>>>> | undefined;
        try {
            await waitForHomeGovernance(() => expect(full.getCurrent().machinesByServerId[serverId]).toHaveLength(2));
            const getsBefore = homes.requests.filter(request => request.path === '/v1/machines/managed/actions/get').length;
            single = await renderHook(() => useManagedMachineInventory([serverId], first.id));
            await waitForHomeGovernance(() => expect(single!.getCurrent().entries[serverId]?.status).toBe('ready'));
            expect(single.getCurrent().machinesByServerId[serverId]).toMatchObject([{ id: first.id }]);
            expect(homes.requests.filter(request => request.path === '/v1/machines/managed/actions/get')).toHaveLength(getsBefore);
        } finally {
            await single?.unmount();
            await full.unmount();
            await homes.dispose();
        }
    });

    it('keeps the admitted name when a different computer changes', async () => {
        const homeId = 'srv_managed_name_continuity';
        const machine = ManagedMachineV1Schema.parse({
            id: 'named', homeId, custodianAccountId: 'owner', enrolledMachineId: 'enrolled',
            launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Build box', choices: {} },
            resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
            allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        });
        const homes = await serveAccountHomes({
            homes: [{ key: 'a', serverUrl: 'https://managed-name-continuity.test', serverIdentityId: homeId, accountId: 'owner' }],
            route: request => request.path === '/v1/machines/managed/actions/get' ? Response.json(machine) : undefined,
        });
        const serverId = homes.homes.a!.id;
        const detail = await renderHook(() => useManagedMachineInventory([serverId], machine.id));
        try {
            await waitForHomeGovernance(() => expect(detail.getCurrent().entries[serverId]?.status).toBe('ready'));
            const enrollment = { scope: { serverId, accountId: 'owner' }, homeId, managedId: machine.id, enrolledMachineId: 'enrolled' };
            expect(readAdmittedManagedEnrollmentName(enrollment)).toBe('Build box');
            await act(async () => publishHomeAccountChange(serverId, ['other'], {
                changeKinds: ['account'], managedMachineChangedIds: ['other'], managedMachineInventoryAffect: true,
            }));
            expect(readAdmittedManagedEnrollmentName(enrollment)).toBe('Build box');
        } finally {
            await detail.unmount();
            await homes.dispose();
        }
    });

    it('narrows useManagedWorkerWake to enrolledMachineId instead of fetching full managed inventory (F11)', async () => {
        const homeId = 'srv_worker_wake_narrow';
        const sleeping = ManagedMachineV1Schema.parse({
            id: 'managed-sleeper', homeId, custodianAccountId: 'owner',
            controller: { machineId: 'controller-1', installationId: 'install-1' },
            launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Sleeper', choices: {} },
            resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: { id: 'vm-1' } },
            allocation: 'bound', creationState: 'active', enrolledMachineId: 'worker-sleep', desired: 'stop', desiredWhen: 'now',
            intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
            observation: { observedAt: 1, availability: 'present', power: 'stopped', storage: 'retained' },
        });
        const listBodies: Array<ReturnType<typeof ManagedListInputV1Schema.parse>> = [];
        const homes = await serveAccountHomes({
            homes: [{ key: 'a', serverUrl: 'https://worker-wake-narrow.test', serverIdentityId: homeId, accountId: 'owner' }],
            route: request => {
                if (request.path === '/v1/machines/managed/actions/list') {
                    const input = ManagedListInputV1Schema.parse(request.body);
                    listBodies.push(input);
                    return Response.json({ machines: [sleeping] });
                }
                return undefined;
            },
        });
        const serverId = homes.homes.a!.id;
        const wake = await renderHook(() => useManagedWorkerWake(serverId, 'worker-sleep'));
        try {
            await waitForHomeGovernance(() => expect(wake.getCurrent()).toBe('asleep'));
            expect(listBodies).toEqual([{ homeId, enrolledMachineId: 'worker-sleep' }]);
        } finally {
            await wake.unmount();
            await homes.dispose();
        }
    });

    it('reuses a settled full inventory negative match for an unmanaged enrolledMachineId without extra list calls', async () => {
        const homeId = 'srv_enrolled_negative_reuse';
        const listPath = '/v1/machines/managed/actions/list';
        const homes = await serveAccountHomes({
            homes: [{ key: 'a', serverUrl: 'https://enrolled-negative-reuse.test', serverIdentityId: homeId, accountId: 'owner' }],
            route: request => {
                if (request.path !== listPath) return undefined;
                ManagedListInputV1Schema.parse(request.body);
                return Response.json({ machines: [] });
            },
        });
        const serverId = homes.homes.a!.id;
        try {
            const fleet = await renderHook(() => useManagedMachineInventory([serverId], undefined, undefined, true));
            try {
                await waitForHomeGovernance(() => expect(fleet.getCurrent().entries[serverId]?.status).toBe('ready'));
            } finally { await fleet.unmount(); }

            const detail = await renderHook(() => useManagedMachineInventory([serverId], undefined, undefined, false, 'local-daemon-unmanaged'));
            try {
                await waitForHomeGovernance(() => expect(detail.getCurrent().entries[serverId]?.status).toBe('ready'));
                await flushHookEffects();
                expect(detail.getCurrent().machinesByServerId[serverId]).toEqual([]);
                expect(homes.requests.filter(request => request.path === listPath).map(request => request.body)).toEqual([
                    { homeId, archived: 'all' },
                ]);

                await act(async () => publishHomeAccountChange(serverId));
                await waitForHomeGovernance(() => expect(homes.requests.filter(request => request.path === listPath)).toHaveLength(2));
                expect(homes.requests.filter(request => request.path === listPath).at(-1)?.body).toEqual({
                    homeId,
                    enrolledMachineId: 'local-daemon-unmanaged',
                });
            } finally { await detail.unmount(); }
        } finally { await homes.dispose(); }
    });
});
