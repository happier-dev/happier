import { afterEach, expect, it } from 'vitest';
import { ManagedMachineV1Schema, type ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { getStorage } from '@/sync/domains/state/storageStore';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { resetRuntimeFetch } from '@/utils/system/runtimeFetch';
import { t } from '@/text';
import { openHomeProvidedComputer } from '@/dev/testkit/fixtures/homeProvidedComputerFixture';
import { readWorkflowRunFailedStartComputer, readWorkflowRunOwnComputerHours, useWorkflowRunComputerStart } from './useWorkflowRunComputerStart';

installApprovalCommonModuleMocks();

afterEach(async () => {
    await standardCleanup();
    retireActiveServerAccountScopeLifetime();
    resetRuntimeFetch();
    invalidateAccountEncryptionModeCache();
});

it.each([
    ['made for this Run and on', {}, { kind: 'home', size: 'small' }],
    ['made for another Run', { creationRequestId: 'run-2' }, null],
    ['stopped', { observation: { observedAt: 1, availability: 'present', power: 'stopped' } }, null],
    ['told to stop', { desired: 'stop' }, null],
    ['being deleted', { desired: 'delete' }, null],
    ['kept after the Run', { homeStop: undefined, homePower: true }, null],
    ['the person made', { homeStop: undefined, creationRequestId: undefined }, null],
] as const)('reads the hours only of a computer that ends with the Run: %s', async (_case, facts, hours) => {
    const computer = await openHomeProvidedComputer({ homePower: undefined, homeStop: true, creationRequestId: 'run-1', ...facts });
    expect(readWorkflowRunOwnComputerHours(computer, 'run-1')).toEqual(hours);
});

it.each([
    ['ordered, the answer lost', {}, { ending: false, cancelDeletes: true }],
    ['ordered for another Run', { workflowRunId: 'run-2' }, null],
    ['its Delete accepted', { desired: 'delete' }, { ending: true, cancelDeletes: true }],
    ['its order cancelled, not confirmed', { creationState: 'canceled' }, { ending: true, cancelDeletes: true }],
    ['confirmed gone', { creationState: 'canceled', allocation: 'confirmed-absent' }, null],
    ['there, with another ending', { allocation: 'bound', enrolledMachineId: 'guest',
        creationScopeRetention: { source: { kind: 'run', source: { kind: 'workflow_run', runId: 'run-1' } }, effect: 'stop' } }, { ending: false, cancelDeletes: false }],
] as const)('names the computer a failed Run left behind: %s', (_case, facts, left) => {
    const machine = ManagedMachineV1Schema.parse({ id: 'managed-one', homeId: 'srv_left', custodianAccountId: 'owner', workflowRunId: 'run-1',
        launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Nightly', choices: {} },
        allocation: 'may-exist', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
        ...('enrolledMachineId' in facts ? { resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: { id: 'vm-one' } } } : {}),
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false, ...facts });
    expect(readWorkflowRunFailedStartComputer([machine as never], 'run-1')).toEqual(left && { managedId: 'managed-one', name: 'Nightly', ...left });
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
    const controller = { machineId: 'external-controller', installationId: 'its-installation' };
    let current = row({ controller });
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
        await waitForHomeGovernance(() => expect(shown.getCurrent()).toBe(starting));
        const showController = (active: boolean) => act(async () => {
            const at = Date.now();
            getStorage().getState().applyMachines([createMachineFixture({ id: controller.machineId,
                installationId: controller.installationId, updatedAt: at, active, activeAt: active ? at : at - 3_600_000,
                metadata: { ...createMachineFixture().metadata!, displayName: 'Manager' } })]);
        });
        await showController(false);
        await waitForHomeGovernance(() => expect(shown.getCurrent()).toBe(t('managedMachines.controller.required', { controller: 'Manager' })));
        await showController(true);
        await waitForHomeGovernance(() => expect(shown.getCurrent()).toBe(starting));
        await push(row({ controller, submittedNativeEffect: { requestId: waiting.id, intentRevision: 1, intent: 'start', controller } }));
        await waitForHomeGovernance(() => expect(shown.getCurrent()).toBe(starting));
        await push(row({ allocation: 'bound', resource }));
        await waitForHomeGovernance(() => expect(shown.getCurrent()).toBe(joinHappierFacts(starting, t('managedMachines.creation.install'))));
        await push(row({ allocation: 'bound', resource, enrolledMachineId: 'guest', preset,
            machineSetup: { setup: { scripts: [] }, state: 'running' } as unknown as ManagedMachineV1['machineSetup'] }));
        await waitForHomeGovernance(() => expect(shown.getCurrent()).toBe(joinHappierFacts(starting, t('managedMachines.creation.setup'))));
        // No room on its preset is a reason only while no computer is on its way, and only for a Run that waits.
        const full = await renderHook(() => useWorkflowRunComputerStart(serverId, { ...waiting, errorCode: 'preset_limit_reached' }, true));
        const noRoom = await renderHook(() => useWorkflowRunComputerStart(serverId, { ...waiting, id: 'run-3', errorCode: 'preset_limit_reached' }, true));
        const ended = await renderHook(() => useWorkflowRunComputerStart(serverId, { ...waiting, id: 'run-3', state: 'cancelled', errorCode: 'preset_limit_reached' }, true));
        await waitForHomeGovernance(() => expect(full.getCurrent()).toBe(joinHappierFacts(starting, t('managedMachines.creation.setup'))));
        expect(noRoom.getCurrent()).toBe(t('workflows.run.waitsForPresetRoom'));
        expect(ended.getCurrent()).toBeNull();
        for (const hook of [full, noRoom, ended]) await hook.unmount();
        await push(row({ allocation: 'bound', resource, desired: 'stop', intentRevision: 2,
            observation: { observedAt: 2, availability: 'present', power: 'suspended' } }));
        await waitForHomeGovernance(() => expect(shown.getCurrent()).toBe(t('workflows.run.waitsForMachineOnline', { machine: 'Always on' })));
        await push(row({ allocation: 'bound', resource, intentRevision: 3 }));
        await waitForHomeGovernance(() => expect(shown.getCurrent()).toBe(joinHappierFacts(starting, t('managedMachines.creation.install'))));
        const asleep = { observedAt: 4, availability: 'present', power: 'suspended' } as const;
        const enrolled = { allocation: 'bound', resource, enrolledMachineId: 'guest', preset, observation: asleep } as const;
        await push(row({ ...enrolled, desired: 'stop', intentRevision: 4 }));
        await waitForHomeGovernance(() => expect(shown.getCurrent()).toBe(t('workflows.run.waitsForMachineOnline', { machine: 'Always on' })));
        await push(row({ ...enrolled, intentRevision: 5 }));
        await waitForHomeGovernance(() => expect(shown.getCurrent()).toBe(t('managedWake.starting', { machine: 'Always on' })));
        await push(row({ creationState: 'canceled', allocation: 'confirmed-absent', intentRevision: 6 }));
        await waitForHomeGovernance(() => expect(shown.getCurrent()).toBeNull());
        expect(other.getCurrent()).toBeNull();
        expect(running.getCurrent()).toBeNull();
        for (const hook of [shown, other, running]) await hook.unmount();
    } finally { await homes.dispose(); }
});

it('says what happens to the saved computer a waiting Run is assigned to, asleep, starting and awake', async () => {
    const homes = await serveAccountHomes({
        homes: [{ key: 'a', serverUrl: 'https://run-computer-wake.test', serverIdentityId: 'srv_run_computer_wake', accountId: 'owner' }],
        route: request => request.path === '/v1/machines/managed/actions/list' ? Response.json({ machines: [] }) : undefined,
    });
    const serverId = homes.homes.a!.id;
    const show = (state: 'asleep' | 'starting' | null, active: boolean) => act(async () => {
        const at = Date.now();
        getStorage().getState().applyMachines([createMachineFixture({ id: 'guest', updatedAt: at, active, activeAt: active ? at : at - 3_600_000,
            metadata: { ...createMachineFixture().metadata!, displayName: 'Always on' },
            managedInputRuntime: { nativeReady: state === null, wakeState: state, state } })]);
    });
    const assigned = { id: 'run-1', state: 'queued' as const, machineId: 'guest' };
    try {
        await show('asleep', false);
        const shown = await renderHook(() => useWorkflowRunComputerStart(serverId, assigned, true));
        const running = await renderHook(() => useWorkflowRunComputerStart(serverId, { ...assigned, state: 'running' }, true));
        await waitForHomeGovernance(() => expect(shown.getCurrent()).toBe(t('workflows.run.waitsForMachineOnline', { machine: 'Always on' })));
        await show('starting', false);
        await waitForHomeGovernance(() => expect(shown.getCurrent()).toBe(t('managedWake.starting', { machine: 'Always on' })));
        expect(running.getCurrent()).toBeNull();
        await show(null, true);
        await waitForHomeGovernance(() => expect(shown.getCurrent()).toBeNull());
        // It is on, but works for another Run of its preset.
        const taken = await renderHook(() => useWorkflowRunComputerStart(serverId, { ...assigned, errorCode: 'preset_limit_reached' }, true));
        expect(taken.getCurrent()).toBe(t('workflows.run.waitsForPresetRoom'));
        for (const hook of [shown, running, taken]) await hook.unmount();
    } finally { await homes.dispose(); }
});
