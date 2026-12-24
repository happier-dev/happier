import { afterEach, expect, it } from 'vitest';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';

import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { createAnsweredMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { getStorage } from '@/sync/domains/state/storage';
import { resetRuntimeFetch } from '@/utils/system/runtimeFetch';
import { useWorkflowModelMachineId } from './useWorkflowModelMachineId';

installApprovalCommonModuleMocks();

afterEach(async () => {
    await standardCleanup();
    retireActiveServerAccountScopeLifetime();
    resetRuntimeFetch();
    invalidateAccountEncryptionModeCache();
});

it('chooses models on the cloud computer of a preset while it is awake, and never on the own computer', async () => {
    const homeId = 'srv_model_machine';
    const row = (id: string, presetId: string, enrolledMachineId: string) => ManagedMachineV1Schema.parse({
        id, homeId, custodianAccountId: 'owner', enrolledMachineId,
        launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: id, choices: {} },
        preset: { id: presetId, revision: 1, contentEncryptionMode: 'plain' },
        resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: { id } },
        allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
    const machines = [row('managed-other', 'preset-other', 'guest-other'), row('managed-one', 'preset-one', 'guest-one')];
    const homes = await serveAccountHomes({
        homes: [{ key: 'a', serverUrl: 'https://model-machine.test', serverIdentityId: homeId, accountId: 'owner' }],
        route: request => request.path === '/v1/machines/managed/actions/list' ? Response.json({ machines })
            : request.path === '/v1/machines/managed/actions/get' ? Response.json({ items: machines.map(read => ({ managedId: read.id, read })) })
                : undefined,
    });
    const serverId = homes.homes.a!.id;
    const present = (guestAwake: boolean) => {
        const list = [createAnsweredMachineFixture({ id: 'own', active: true, activeAt: Date.now() }),
            createAnsweredMachineFixture({ id: 'guest-other', active: true, activeAt: Date.now() }),
            createAnsweredMachineFixture({ id: 'guest-one', active: guestAwake, activeAt: guestAwake ? Date.now() : 1 })];
        getStorage().setState({ machines: Object.fromEntries(list.map(machine => [machine.id, machine])),
            machineListByServerId: { [serverId]: list }, machineListStatusByServerId: { [serverId]: 'idle' } });
    };
    present(true);
    const placement = { kind: 'preset' as const, homeId, presetId: 'preset-one' };
    try {
        const onPreset = await renderHook(() => useWorkflowModelMachineId(serverId, 'own', placement));
        const onOwn = await renderHook(() => useWorkflowModelMachineId(serverId, 'own', undefined));
        await waitForHomeGovernance(() => expect(onPreset.getCurrent()).toBe('guest-one'));
        await act(async () => present(false));
        expect(onPreset.getCurrent()).toBeNull();
        expect(onOwn.getCurrent()).toBe('own');
        await Promise.all([onPreset.unmount(), onOwn.unmount()]);
    } finally { await homes.dispose(); }
});
