import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';

import { createDeferred, renderHook } from '@/dev/testkit';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { MachineDisplayRenderable } from '@/sync/domains/machines/machineDisplayRenderable';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const bindingState = vi.hoisted(() => ({ current: null as ServerCredentialAccountScopeBinding | null }));
const controllerState = vi.hoisted(() => ({ current: [] as MachineDisplayRenderable[] }));

vi.mock('@/sync/ops/actions/projectWorkerActions', () => ({
    executeProjectWorkerActionV1: vi.fn(() => createDeferred<unknown>().promise),
}));

vi.mock('@/sync/domains/scope/useServerCredentialAccountScopes', () => ({
    useServerCredentialAccountScopeBinding: () => ({ binding: bindingState.current, resolution: { kind: 'ready' } }),
}));

vi.mock('@/components/sessions/new/components/resolveMachinePickerPresence', () => ({
    resolveMachinePickerPresence: (machine: MachineDisplayRenderable) => ({ selectable: Boolean(machine.active) }),
}));

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
    useMachineListForServer: () => controllerState.current,
});
});

vi.mock('@/sync/domains/machines/reachability/machineReachability', () => ({
    subscribeMachineRequestReachability: () => () => {},
}));

vi.mock('@/sync/domains/workspaces/projectAccountRows', () => ({
    useProjectWorkerCopyStatusRevisions: () => new Map<string, number>(),
}));

const { useMachineDestinationWorkerStatus } = await import('./useMachineDestinationWorkerStatus');

function createBinding(): ServerCredentialAccountScopeBinding {
    return {
        serverId: 'home-1',
        accountId: 'acct-1',
        revision: 1,
        scope: { serverId: 'home-1', accountId: 'acct-1' },
        credentialKey: 'home-1:acct-1:1',
        isCurrent: () => true,
        onRetire: () => ({ dispose: () => {} }),
    } as unknown as ServerCredentialAccountScopeBinding;
}

function makeTrackedMachine(id: string, active: boolean, onIdRead: () => void, installationId?: string): MachineDisplayRenderable {
    const raw = {
        id,
        active,
        activeAt: 1_000,
        metadataVersion: 1,
        installationId,
        metadata: { host: id, platform: 'linux', homeDir: '/home/u', username: 'u' },
    };
    return new Proxy(raw, {
        get(target, prop, receiver) {
            if (prop === 'id') onIdRead();
            return Reflect.get(target, prop, receiver);
        },
    }) as unknown as MachineDisplayRenderable;
}

function makeManagedMachine(index: number): ManagedMachineV1 {
    return {
        id: `managed-${index}`,
        creationState: 'active',
        allocation: 'bound',
        enrolledMachineId: `guest-${index}`,
        wakeOnAcceptedMessage: true,
        controller: { machineId: `ctrl-${index}`, installationId: `inst-${index}` },
        resource: { externalId: `ext-${index}` },
        observation: { availability: 'present', power: 'stopped', storage: 'retained' },
        retention: { effect: 'stop', idleMinutes: 15 },
        reviewedFacts: { retentionCapabilities: { supportedIntents: ['stop', 'start'] } },
    } as unknown as ManagedMachineV1;
}

describe('useMachineDestinationWorkerStatus scaling cost contract', () => {
    beforeEach(() => {
        bindingState.current = createBinding();
        controllerState.current = [];
    });

    it('resolves managed wake offers in O(M + N) via indexed Maps instead of O(M * N) linear scans and avoids JSON.parse churn', async () => {
        const count = 150;
        let machineIdReads = 0;
        let controllerIdReads = 0;
        const machines = Array.from({ length: count }, (_, i) =>
            makeTrackedMachine(`guest-${i}`, false, () => { machineIdReads += 1; }),
        );
        const controllers = Array.from({ length: count }, (_, i) =>
            makeTrackedMachine(`ctrl-${i}`, true, () => { controllerIdReads += 1; }, `inst-${i}`),
        );
        const managedMachines = Array.from({ length: count }, (_, i) => makeManagedMachine(i));
        controllerState.current = controllers;

        const groups = [{ serverId: 'home-1', machines, loading: false, signedOut: false, error: false }];
        const parseSpy = vi.spyOn(JSON, 'parse');

        const hook = await renderHook(
            () => useMachineDestinationWorkerStatus({
                purpose: 'finite',
                workerPlacement: { workspace: { serverId: 'home-1', refId: 'ws-1' } },
                managedMachines,
                groups,
            }),
        );

        // Linear O(M + N) indexing instead of O(M * N) nested .find() (~22,500+ reads before fix).
        expect(machineIdReads).toBeLessThan(1_500);
        expect(controllerIdReads).toBeLessThan(1_500);
        // Zero JSON.parse calls during effect/subscription setup.
        expect(parseSpy).not.toHaveBeenCalled();

        // Functional spot-check: wake state still resolves accurately for the last managed machine.
        const facts = hook.getCurrent()(machines[count - 1]!, 'home-1');
        expect(facts.ownership).toBe('owned');
        expect(facts.managedWake).toBeDefined();

        await hook.unmount();
        parseSpy.mockRestore();
    });
});
