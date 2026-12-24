import { afterEach, expect, it } from 'vitest';
import { ManagedMachineV1Schema, type ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { resetRuntimeFetch } from '@/utils/system/runtimeFetch';
import { t } from '@/text';
import { useWorkflowRunComputerStart } from './useWorkflowRunComputerStart';

installApprovalCommonModuleMocks();

afterEach(async () => {
    await standardCleanup();
    retireActiveServerAccountScopeLifetime();
    resetRuntimeFetch();
    invalidateAccountEncryptionModeCache();
});

it('follows the computer made for a waiting Run through each step as the Home pushes it', async () => {
    const homeId = 'srv_run_computer_start';
    const row = (over: Partial<ManagedMachineV1>) => ManagedMachineV1Schema.parse({
        id: 'managed-one', homeId, custodianAccountId: 'owner', creationRequestId: 'run-1',
        launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Always on', choices: {} },
        allocation: 'may-exist', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false, ...over });
    const resource = { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: { id: 'vm-one' } };
    const preset = { id: 'preset', revision: 1, contentEncryptionMode: 'plain' as const };
    let current = row({});
    const homes = await serveAccountHomes({
        homes: [{ key: 'a', serverUrl: 'https://run-computer-start.test', serverIdentityId: homeId, accountId: 'owner' }],
        route: request => request.path === '/v1/machines/managed/actions/list' ? Response.json({ machines: [current] })
            : request.path === '/v1/machines/managed/actions/get' ? Response.json('managedIds' in (request.body as object)
                ? { items: [{ managedId: current.id, read: current }] } : current)
                : undefined,
    });
    const serverId = homes.homes.a!.id;
    const waiting = { id: 'run-1', state: 'queued' as const, machineId: null };
    const push = (next: ManagedMachineV1) => act(async () => {
        current = next;
        publishHomeAccountChange(serverId, [current.id], { changeKinds: ['account'], managedMachineChangedIds: [current.id], managedMachineInventoryAffect: true });
    });
    const starting = t('managedMachines.creation.starting', { name: 'Always on' });
    try {
        const shown = await renderHook(() => useWorkflowRunComputerStart(serverId, waiting, true));
        const other = await renderHook(() => useWorkflowRunComputerStart(serverId, { ...waiting, id: 'run-2' }, true));
        const running = await renderHook(() => useWorkflowRunComputerStart(serverId, { ...waiting, state: 'running' }, true));
        await waitForHomeGovernance(() => expect(shown.getCurrent()).toBe(joinHappierFacts(starting, t('managedMachines.creation.create'))));
        await push(row({ allocation: 'bound', resource }));
        await waitForHomeGovernance(() => expect(shown.getCurrent()).toBe(joinHappierFacts(starting, t('managedMachines.creation.install'))));
        await push(row({ allocation: 'bound', resource, enrolledMachineId: 'guest', preset,
            machineSetup: { setup: { scripts: [] }, state: 'running' } as unknown as ManagedMachineV1['machineSetup'] }));
        await waitForHomeGovernance(() => expect(shown.getCurrent()).toBe(joinHappierFacts(starting, t('managedMachines.creation.setup'))));
        await push(row({ creationState: 'canceled', allocation: 'confirmed-absent' }));
        await waitForHomeGovernance(() => expect(shown.getCurrent()).toBeNull());
        expect(other.getCurrent()).toBeNull();
        expect(running.getCurrent()).toBeNull();
        await Promise.all([shown, other, running].map(hook => hook.unmount()));
    } finally { await homes.dispose(); }
});
