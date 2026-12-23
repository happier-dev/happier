import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import type { MachineVitalsSnapshotV1 } from '@happier-dev/protocol/machines/vitals/machineVitalsRpcV1';
import type { MachineVitalsSampleV1 } from '@happier-dev/protocol/machines/vitals/machineVitalsSampleV1';

import { createDeferred, renderHook } from '@/dev/testkit';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import type { MachineResourceClients } from './machineResourceStore';
import type { MachineResourceRpcResult } from './machineRpc';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const transport = vi.hoisted(() => ({ snapshot: vi.fn(), stream: vi.fn() }));

vi.mock('./machineResourceStore', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./machineResourceStore')>();
    // Exercise the real resource store with a controllable snapshot/stream transport.
    return { ...actual, machineResourceStore: actual.createMachineResourceStore({
        snapshotClient: transport.snapshot,
        streamClient: transport.stream,
        watchClient: async () => ({ ok: false, reason: 'request_failed' }),
        historyClient: async () => ({ ok: false, reason: 'request_failed' }),
    }) };
});

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const { machineResourceStore } = await import('./machineResourceStore');
const { useMachineResourceRefreshing } = await import('./useMachineResourceSummary');

it('stays quiet for live samples across 400 passive keys and shows retained-summary revalidation', async () => {
    const homes = await serveAccountHomes({ homes: [{ key: 'main', serverUrl: 'https://resource-refresh.test',
        accountId: 'owner', currentAccount: true }], route: () => undefined });
    const serverId = homes.homes.main!.id;
    const sampledAt = Date.now();
    const sample: MachineVitalsSampleV1 = { v: 1, sampledAt, intervalMs: 15_000, cpu: { reported: true, busyPct: 20 },
        memory: { reported: true, totalBytes: 100, availableBytes: 80, usedBytes: 20, pressure: { level: 'calm', source: 'psi' } },
        disk: { reported: true, volumes: [] }, network: { reported: true, rxBps: 12, txBps: 3 } };
    const snapshot: MachineVitalsSnapshotV1 = { state: 'reporting', sample, series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } };
    const keys = Array.from({ length: 400 }, (_, index) => ({ serverId, expectedAccountId: 'owner',
        machineId: `worker-${index}`, view: 'summary' as const }));
    const key = keys[399]!;
    const answer = { ok: true, value: snapshot } as const;
    transport.snapshot.mockResolvedValue(answer);
    type StreamRequest = Parameters<NonNullable<MachineResourceClients['streamClient']>>[0];
    const opened = createDeferred<StreamRequest>();
    transport.stream.mockImplementation(async (request: StreamRequest) => {
        request.onDispatched();
        opened.resolve(request);
        await new Promise<void>(resolve => request.signal?.addEventListener('abort', () => resolve(), { once: true }));
        return { kind: 'closed', reasonCode: 'viewer_closed' };
    });

    const hook = await renderHook(() => useMachineResourceRefreshing(keys));
    const release = machineResourceStore.demand(key);
    const getState = vi.spyOn(machineResourceStore, 'getState');
    const pending = createDeferred<MachineResourceRpcResult<MachineVitalsSnapshotV1>>();
    const retainedPending = createDeferred<MachineResourceRpcResult<MachineVitalsSnapshotV1>>();
    const anotherPending = createDeferred<MachineResourceRpcResult<MachineVitalsSnapshotV1>>();
    const reads: Promise<void>[] = [];
    try {
        // The live stream fills a demanded Machine by itself; that is no refresh of kept values.
        const stream = await opened.promise;
        await act(async () => stream.onUpdate({ v: 1, kind: 'snapshot', snapshot }));
        expect(machineResourceStore.getState(key).summary?.sampledAt).toBe(sampledAt);
        expect(transport.snapshot).not.toHaveBeenCalled();
        expect(hook.getCurrent()).toBe(false);

        getState.mockClear();
        const nextAt = sampledAt + 15_000;
        await act(async () => stream.onUpdate({ v: 1, kind: 'sample', sample: { ...sample, sampledAt: nextAt } }));
        expect(getState).not.toHaveBeenCalled();
        expect(machineResourceStore.getState(key).summary?.sampledAt).toBe(nextAt);
        await act(async () => release());

        // A first read has nothing kept to refresh; a later one does.
        const other = keys[398]!;
        transport.snapshot.mockReturnValueOnce(pending.promise);
        await act(async () => { reads.push(machineResourceStore.read(other)); });
        expect(machineResourceStore.isRefreshing(other)).toBe(true);
        expect(hook.getCurrent()).toBe(false);
        await act(async () => { pending.resolve(answer); await reads[0]; });
        expect(hook.getCurrent()).toBe(false);

        transport.snapshot.mockReturnValueOnce(retainedPending.promise).mockReturnValueOnce(anotherPending.promise);
        await act(async () => { reads.push(machineResourceStore.read(key), machineResourceStore.read(other)); });
        expect(hook.getCurrent()).toBe(true);
        await act(async () => { retainedPending.resolve(answer); await reads[1]; });
        expect(hook.getCurrent()).toBe(true);
        await act(async () => { anotherPending.resolve(answer); await reads[2]; });
        expect(hook.getCurrent()).toBe(false);
    } finally {
        for (const held of [pending, retainedPending, anotherPending]) held.resolve(answer);
        await Promise.all(reads);
        getState.mockRestore();
        await hook.unmount();
        release();
        machineResourceStore.reset();
        await homes.dispose();
    }
});
