import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { createDeferred, createMachineFixture, renderHook, standardCleanup, flushHookEffects } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import type { MachineAgent } from '@/agents/machineAgents/machineAgentTypes';
import { getStorage } from '@/sync/domains/state/storageStore';

installApprovalCommonModuleMocks();
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { useManagedEnrolledMachine } = await import('./ManagedMachineSections');
const { useStartInstallsAgentDecision } = await import('@/components/machines/agents/useStartInstallsAgent');
const { useManagedMachineInventory } = await import('./useManagedMachineInventory');
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
beforeEach(async () => { await harness.reset(); });
afterEach(() => standardCleanup());

describe('enrolled managed association demand', () => {
    it.each([false, true])('keeps Start setup unknown until the enrolled computer answers (Home-made=%s)', async homeMade => {
        const homeId = 'srv_start_install';
        const accountId = 'owner';
        const machine = { id: 'guest', managedMachineRef: { homeId, managedId: 'managed-guest' } };
        const serverId = await harness.addHome({ name: 'Compute', serverUrl: 'https://start-install.test',
            serverIdentityId: homeId, accountId, currentAccount: true });
        const managed = ManagedMachineV1Schema.parse({
            id: machine.managedMachineRef.managedId, homeId, custodianAccountId: accountId, enrolledMachineId: machine.id,
            launch: { provider: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, name: 'Guest', choices: {} },
            ...(homeMade ? {} : { controller: { machineId: 'controller', installationId: 'installation' } }),
            allocation: 'bound', creationState: 'active',
            resource: { contributionRef: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, value: {} },
            desired: 'start', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        });
        const answer = createDeferred<void>();
        harness.answer(serverId, '/v1/machines/managed/actions/list', {
            select: async () => { await answer.promise; return { body: { machines: [managed] } }; },
        });
        const agent = {
            agentId: 'claude', title: 'Claude', state: 'notInstalled', installed: false,
            version: null, latestVersion: null, update: null,
            signIn: { status: 'signedOut', via: null, nativeLogin: 'terminal', connectedServices: [] },
            platform: { supported: true },
            install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null, requiresVendorConsent: false },
            dependencies: [], job: null, stale: false,
        } satisfies MachineAgent;
        const hook = await renderHook(() => useStartInstallsAgentDecision({ agent, machine, serverId, accountId }));
        try {
            await waitForHomeGovernance(() => expect(harness.requestsFor('/v1/machines/managed/actions/list')).toHaveLength(1));
            const pending = hook.getCurrent();
            answer.resolve();
            await waitForHomeGovernance(() => expect(hook.getCurrent()).toEqual({ startInstallsAgent: homeMade, isResolved: true }));
            expect(pending).toEqual({ startInstallsAgent: false, isResolved: false });
        } finally { answer.resolve(); await hook.unmount(); }
    });

    it.each([false, true])('selects one enrolled Machine without unrelated transfers and reuses an admitted inventory (warm=%s)', async warm => {
        const serverId = await harness.addHome({ name: 'Compute', serverUrl: 'https://enrolled-cost.test',
            serverIdentityId: 'srv_enrolled_cost', accountId: 'owner', currentAccount: true });
        const rows = Array.from({ length: 128 }, (_, index) => ManagedMachineV1Schema.parse({
            id: `managed-${index}`, homeId: 'srv_enrolled_cost', custodianAccountId: 'owner', enrolledMachineId: `guest-${index}`,
            launch: { provider: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, name: `Guest ${index}`, choices: {} },
            controller: { machineId: 'controller', installationId: 'installation' }, allocation: 'bound', creationState: 'active',
            resource: { contributionRef: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, value: {} },
            desired: 'start', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        }));
        let transferred = 0;
        harness.answer(serverId, '/v1/machines/managed/actions/list', { select: input => {
            const id = input && typeof input === 'object' && 'enrolledMachineId' in input ? input.enrolledMachineId : undefined;
            const selected = id ? rows.filter(row => row.enrolledMachineId === id) : rows;
            transferred += selected.filter(row => row.enrolledMachineId !== 'guest-64').length;
            return { body: { machines: selected } };
        } });
        const realExecute = createFrontDoorActionExecute(createDefaultActionExecutor());
        let readAdmissions = 0;
        // Observe real admission without substituting any Action logic.
        const executeAction: typeof realExecute = Object.assign((...args: Parameters<typeof realExecute>) => {
            if (args[0] === 'machines.managed.list') readAdmissions += 1;
            return realExecute(...args);
        }, { confirmed: realExecute.confirmed, prepare: realExecute.prepare });
        const broad = await renderHook(() => useManagedMachineInventory(warm ? [serverId] : [], undefined, executeAction));
        if (warm) await waitForHomeGovernance(() => expect(broad.getCurrent().entries.srv_enrolled_cost?.status).toBe('ready'));
        transferred = 0;
        const before = harness.requestsFor('/v1/machines/managed/actions/list').length;
        const hook = await renderHook(() => useManagedEnrolledMachine({ serverId, enrolledMachineId: 'guest-64', executeAction }));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().machine?.id).toBe('managed-64'));
            expect(transferred).toBe(0);
            const reads = harness.requestsFor('/v1/machines/managed/actions/list');
            expect(reads).toHaveLength(before + (warm ? 0 : 1));
            if (warm) expect(hook.getCurrent().machine).toBe(broad.getCurrent().machinesByServerId[serverId]?.[64]);
            else expect(reads.at(-1)?.input).toEqual({ homeId: 'srv_enrolled_cost', enrolledMachineId: 'guest-64' });
            const settledReads = reads.length;
            const settledAdmissions = readAdmissions;
            for (const kind of ['session', 'discussion'] as const) {
                await act(async () => publishHomeAccountChange(serverId, ['unrelated'], { source: 'socket', changeKinds: [kind] }));
                await flushHookEffects({ cycles: 30 });
            }
            await act(async () => publishHomeAccountChange(serverId, ['workflow-run:unrelated'], { source: 'socket', changeKinds: ['account'] }));
            await flushHookEffects({ cycles: 30 });
            expect(harness.requestsFor('/v1/machines/managed/actions/list')).toHaveLength(settledReads);
            expect(readAdmissions).toBe(settledAdmissions);
            rows[64] = { ...rows[64]!, intentRevision: 2 };
            await act(async () => publishHomeAccountChange(serverId));
            await waitForHomeGovernance(() => expect(hook.getCurrent().machine?.intentRevision).toBe(2));
            if (warm) {
                await broad.unmount();
                await act(async () => publishHomeAccountChange(serverId));
                await waitForHomeGovernance(() => expect(harness.requestsFor('/v1/machines/managed/actions/list').at(-1)?.input)
                    .toEqual({ homeId: 'srv_enrolled_cost', enrolledMachineId: 'guest-64' }));
            }
            harness.answer(serverId, '/v1/machines/managed/actions/list', { status: 403, body: { code: 'permission_denied' } });
            await act(async () => publishHomeAccountChange(serverId));
            await waitForHomeGovernance(() => expect(hook.getCurrent().machine).toBeUndefined());
            await flushHookEffects();
        } finally { await hook.unmount(); if (!warm) await broad.unmount(); }
    });

    it('skips managed inventory reads for confirmed-unmanaged machines across subpage remounts and wakes on enrollment', async () => {
        const homeId = 'srv_enrolled_unmanaged_skip';
        const serverId = await harness.addHome({
            name: 'Local',
            serverUrl: 'https://enrolled-unmanaged-skip.test',
            serverIdentityId: homeId,
            accountId: 'owner',
            currentAccount: true,
        });
        const managedRow = ManagedMachineV1Schema.parse({
            id: 'managed-late-1',
            homeId,
            custodianAccountId: 'owner',
            enrolledMachineId: 'local-daemon-1',
            launch: { provider: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, name: 'Build VM', choices: {} },
            controller: { machineId: 'controller', installationId: 'installation' },
            allocation: 'bound',
            creationState: 'active',
            resource: { contributionRef: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, value: {} },
            desired: 'start',
            desiredWhen: 'now',
            intentRevision: 1,
            retention: { kind: 'until-delete' },
            wakeOnAcceptedMessage: false,
        });
        harness.answer(serverId, '/v1/machines/managed/actions/list', { body: { machines: [managedRow] } });

        const store = getStorage();
        const previous = store.getState();
        const ordinary = createMachineFixture({ id: 'local-daemon-1', active: true, managedMachineRef: null });
        await act(async () => store.getState().applyMachines([ordinary], true, { sourceServerId: serverId }));
        try {
            for (let mount = 0; mount < 3; mount += 1) {
                const hook = await renderHook(() => useManagedEnrolledMachine({ serverId, enrolledMachineId: ordinary.id }));
                try {
                    await flushHookEffects({ cycles: 20 });
                    expect(hook.getCurrent().machine).toBeUndefined();
                } finally {
                    await hook.unmount();
                }
            }
            expect(harness.requestsFor('/v1/machines/managed/actions/list')).toHaveLength(0);

            const hook = await renderHook(() => useManagedEnrolledMachine({ serverId, enrolledMachineId: ordinary.id }));
            try {
                await act(async () => store.getState().applyMachines(
                    [{ ...ordinary, managedMachineRef: { homeId, managedId: managedRow.id } }],
                    true,
                    { sourceServerId: serverId },
                ));
                await waitForHomeGovernance(() => expect(hook.getCurrent().machine?.id).toBe(managedRow.id));
                expect(harness.requestsFor('/v1/machines/managed/actions/list')).toHaveLength(1);
            } finally {
                await hook.unmount();
            }
        } finally {
            store.setState(previous);
        }
    });
});
