import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createDeferred, renderHook } from '@/dev/testkit';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { MachineDisplayRenderable } from '@/sync/domains/machines/machineDisplayRenderable';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const executeCalls = vi.hoisted(() => [] as Array<{
    actionId: string;
    input: { destination: { kind: string; machineId: string }; workspace: { serverId: string; refId: string } };
    options?: { expectedAccountId?: string; signal?: AbortSignal };
    deferred: ReturnType<typeof createDeferred<unknown>>;
}>);

const bindingState = vi.hoisted(() => ({ current: null as ServerCredentialAccountScopeBinding | null }));

vi.mock('@/sync/ops/actions/projectWorkerActions', () => ({
    executeProjectWorkerActionV1: vi.fn((actionId: string, input: any, options?: any) => {
        const deferred = createDeferred<unknown>();
        executeCalls.push({ actionId, input, options, deferred });
        return deferred.promise;
    }),
}));

vi.mock('@/sync/domains/scope/useServerCredentialAccountScopes', () => ({
    useServerCredentialAccountScopeBinding: () => ({ binding: bindingState.current, resolution: { kind: 'ready' } }),
}));

vi.mock('@/components/sessions/new/components/resolveMachinePickerPresence', () => ({
    resolveMachinePickerPresence: () => ({ selectable: true }),
}));

vi.mock('@/sync/domains/state/storage', () => ({
    useMachineListForServer: () => [],
}));

vi.mock('@/sync/domains/machines/reachability/machineReachability', () => ({
    subscribeMachineRequestReachability: () => () => {},
}));

vi.mock('@/sync/domains/workspaces/projectAccountRows', () => ({
    useProjectWorkerCopyStatusRevisions: () => new Map<string, number>(),
}));

const { useMachineDestinationWorkerStatus } = await import('./useMachineDestinationWorkerStatus');

function createBinding(serverId = 'home-1', accountId = 'acct-1', revision = 1): ServerCredentialAccountScopeBinding {
    const listeners = new Set<() => void>();
    let current = true;
    return {
        serverId,
        accountId,
        revision,
        scope: { serverId, accountId },
        credentialKey: `${serverId}:${accountId}:${revision}`,
        isCurrent: () => current,
        onRetire: (listener: () => void) => {
            listeners.add(listener);
            return { dispose: () => { listeners.delete(listener); } };
        },
        retire: () => {
            current = false;
            for (const listener of listeners) listener();
        },
    } as unknown as ServerCredentialAccountScopeBinding;
}

function makeMachine(id: string): MachineDisplayRenderable {
    return {
        id,
        active: true,
        activeAt: 1000,
        metadataVersion: 1,
        metadata: { host: id, platform: 'linux', homeDir: '/home/u', username: 'u' },
    } as unknown as MachineDisplayRenderable;
}

describe('useMachineDestinationWorkerStatus cancellation contract (F3)', () => {
    beforeEach(() => {
        executeCalls.length = 0;
        bindingState.current = createBinding();
    });

    it('passes an AbortSignal to every projects.worker.status probe and aborts all in-flight probes on unmount or target change', async () => {
        const machines = [makeMachine('worker-a'), makeMachine('worker-b'), makeMachine('worker-c')];
        const groups = [{ serverId: 'home-1', machines, loading: false, signedOut: false, error: false }];

        const hook = await renderHook(
            ({ refId }: { refId: string }) => useMachineDestinationWorkerStatus({
                purpose: 'finite',
                workerPlacement: { workspace: { serverId: 'home-1', refId } },
                groups,
            }),
            { initialProps: { refId: 'ws-1' } },
        );

        expect(executeCalls).toHaveLength(3);
        const initialCalls = [...executeCalls];
        for (const call of initialCalls) {
            expect(call.actionId).toBe('projects.worker.status');
            expect(call.options?.expectedAccountId).toBe('acct-1');
            expect(call.options?.signal).toBeInstanceOf(AbortSignal);
            expect(call.options?.signal?.aborted).toBe(false);
        }

        // Changing target workspace immediately aborts all superseded probes.
        await hook.rerender({ refId: 'ws-2' });
        for (const call of initialCalls) {
            expect(call.options?.signal?.aborted).toBe(true);
        }
        expect(executeCalls).toHaveLength(6);
        const secondCalls = executeCalls.slice(3);
        for (const call of secondCalls) {
            expect(call.options?.signal).toBeInstanceOf(AbortSignal);
            expect(call.options?.signal?.aborted).toBe(false);
        }

        // Closing the picker (unmount) immediately aborts all remaining in-flight probes.
        await act(async () => {
            await hook.unmount();
        });
        for (const call of secondCalls) {
            expect(call.options?.signal?.aborted).toBe(true);
        }
    });
});
