import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MachineResourcesPolicyV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { MachinePublishedResourceSummaryV1Schema } from '@happier-dev/protocol/machines/resources/machineResourceSummaryV1';

import { createMachineFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { storage } from '@/sync/domains/state/storageStore';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

const HOME = 'srv_resources_policy_perf';
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();

const { useMachineMonitoringMode } = await import('./useMachineMonitoringMode');
const { useMachineDaemonReadTarget } = await import('../useMachineDaemonReadTarget');
const { useMachineResourceLiveDemand } = await import('./useMachineResourceLiveDemand');
const { useMachineResourcesPolicy } = await import('./useMachineResourcesPolicy');

const before = storage.getState();
beforeEach(async () => { await home.reset(); await actionHome(); });
afterEach(async () => {
    standardCleanup();
    storage.setState(before);
    await home.reset();
});

function machine(overrides: Partial<Machine> = {}) {
    return createMachineFixture({ id: 'machine', activeAt: Date.now(), storageMode: 'plain', isShared: false,
        access: { role: 'manage', custodian: { accountId: 'owner', displayName: 'Owner' }, resourceMode: 'plain', accessState: 'ready' },
        daemonState: { resources: { v: 1, vitals: { state: 'reporting' },
            host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 }, attention: { level: 'calm', reasons: [] } } },
        ...overrides });
}
async function actionHome() {
    const id = await home.addHome({ name: 'Policy Home', serverUrl: 'https://resources-policy.test', serverIdentityId: HOME, accountId: 'owner', currentAccount: true });
    home.answer(id, '/v2/account/settings', { body: { content: { t: 'plain', v: {} }, version: 1 } });
    storage.setState({ profileScope: { serverId: HOME, accountId: 'owner' } });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    return { id, portableId: HOME };
}

describe('Machine resources policy heartbeat cost', () => {
    it('does no render or policy parsing and serialization work on fleet and target heartbeats', async () => {
        const target = machine();
        const other = machine({ id: 'other' });
        const key = { serverId: HOME, machineId: target.id };
        const fleet = Array.from({ length: 100 }, (_, index) => machine({ id: `fleet-${index}` }));
        const publish = (selected: Machine, neighbor: Machine) => storage.setState({
            machines: { [selected.id]: selected, [neighbor.id]: neighbor },
            machineListByServerId: { [HOME]: [selected, neighbor, ...fleet] },
            machineListStatusByServerId: { [HOME]: 'idle' },
        });
        publish(target, other);

        const renders = { policy: 0, mode: 0, target: 0, demand: 0 };
        const policyHook = await renderHook(() => { renders.policy++; return useMachineResourcesPolicy(key); });
        const modeHook = await renderHook(() => { renders.mode++; return useMachineMonitoringMode(key); });
        const targetHook = await renderHook(() => {
            renders.target++;
            return useMachineDaemonReadTarget({ ...key, observeDaemonStateVersion: true });
        });
        const keys = [key];
        await renderHook(() => { renders.demand++; useMachineResourceLiveDemand(keys, { detail: 'summary', enabled: false }); });
        expect(policyHook.getCurrent().status).toBe('ready');
        expect(modeHook.getCurrent()).toBe('always');

        const policyParse = vi.spyOn(MachineResourcesPolicyV1Schema, 'parse');
        const summaryParse = vi.spyOn(MachinePublishedResourceSummaryV1Schema, 'safeParse');
        const stringify = vi.spyOn(JSON, 'stringify');
        const parse = vi.spyOn(JSON, 'parse');
        async function heartbeat(selected: Machine, neighbor: Machine) {
            Object.assign(renders, { policy: 0, mode: 0, target: 0, demand: 0 });
            for (const spy of [policyParse, summaryParse, stringify, parse]) spy.mockClear();
            await act(async () => { publish(selected, neighbor); });
            return { ...renders, policyParse: policyParse.mock.calls.length, summaryParse: summaryParse.mock.calls.length,
                stringify: stringify.mock.calls.length, parse: parse.mock.calls.length };
        }
        const neighborHeartbeat = { ...other, activeAt: other.activeAt + 1 };
        const targetHeartbeat = { ...target, activeAt: target.activeAt + 1 };
        let unrelated;
        let sameMachine;
        try {
            unrelated = await heartbeat(target, neighborHeartbeat);
            sameMachine = await heartbeat(targetHeartbeat, neighborHeartbeat);
        } finally {
            for (const spy of [policyParse, summaryParse, stringify, parse]) spy.mockRestore();
        }

        await act(async () => publish({ ...targetHeartbeat, metadataVersion: target.metadataVersion + 1, daemonStateVersion: 7,
            metadata: { ...target.metadata!, resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { mode: 'off' } }) },
        }, neighborHeartbeat));
        expect(policyHook.getCurrent()).toMatchObject({ status: 'ready', revision: target.metadataVersion + 1,
            policy: { monitoring: { mode: 'off' } } });
        expect(modeHook.getCurrent()).toBe('off');
        expect(targetHook.getCurrent().daemonStateVersion).toBe(7);

        const idle = { policy: 0, mode: 0, target: 0, demand: 0, policyParse: 0, summaryParse: 0, stringify: 0, parse: 0 };
        expect({ unrelated, sameMachine }).toEqual({ unrelated: idle, sameMachine: idle });
    });

    it('updates revision consumers without rendering a target that only needs its binding', async () => {
        const initial = machine({ daemonStateVersion: 7 });
        const key = { serverId: HOME, machineId: initial.id };
        const publish = (selected: Machine) => storage.setState({
            machines: { [selected.id]: selected },
            machineListByServerId: { [HOME]: [selected] },
            machineListStatusByServerId: { [HOME]: 'idle' },
        });
        publish(initial);
        let bindingRenders = 0;
        const bindingReader = await renderHook(() => {
            bindingRenders++;
            return useMachineDaemonReadTarget(key);
        });
        const versionReader = await renderHook(() => useMachineDaemonReadTarget({ ...key, observeDaemonStateVersion: true }));
        expect(versionReader.getCurrent().daemonStateVersion).toBe(7);
        const previousBinding = bindingReader.getCurrent().accountBinding;
        expect(previousBinding).not.toBeNull();
        const previousRenders = bindingRenders;

        await act(async () => publish({ ...initial, daemonStateVersion: 8 }));

        expect(versionReader.getCurrent().daemonStateVersion).toBe(8);
        expect(bindingReader.getCurrent().accountBinding).toBe(previousBinding);
        expect(bindingRenders - previousRenders).toBe(0);
    });
});
