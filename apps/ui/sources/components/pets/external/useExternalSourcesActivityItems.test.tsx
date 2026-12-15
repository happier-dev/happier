import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';
import { EXTERNAL_SOURCES_RPC_METHODS, type ExternalSourcesSnapshotResponseV1 } from '@happier-dev/protocol';

const machineRpcWithServerScopeMock = vi.hoisted(() => vi.fn());
const machinesState = vi.hoisted(() => ({
    current: [{ id: 'machine-1', active: true }],
}));
const activeServerState = vi.hoisted(() => ({
    current: { serverId: 'server-1', serverUrl: 'https://example.test', generation: 1 },
}));

vi.mock('@/sync/domains/state/storage', () => ({
    useAllMachines: () => machinesState.current,
}));
vi.mock('@/hooks/server/useActiveServerSnapshot', () => ({
    useActiveServerSnapshot: () => activeServerState.current,
}));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: machineRpcWithServerScopeMock,
}));

import { useExternalSourcesActivityItems } from './useExternalSourcesActivityItems';
import { useMergedPetCompanionActivityModel } from './useMergedPetCompanionActivityModel';
import { useOpenExternalSourceTrayItem } from './useOpenExternalSourceTrayItem';

function snapshotWithSession(partial: Partial<ExternalSourcesSnapshotResponseV1 & { ok: true }> = {}) {
    return {
        ok: true as const,
        v: 1 as const,
        generatedAtMs: 1_000,
        sources: [{ id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true }],
        sessions: [{
            id: 'codex\0native-1',
            sourceId: 'codex',
            sourceName: 'Codex',
            sourceColor: '#68A879',
            sourceAdapter: 'codex',
            sessionId: 'native-1',
            runId: 'run-1',
            sequence: 2,
            kind: 'completed' as const,
            presentation: 'completed' as const,
            updatedAtMs: 2_000,
            title: 'Fix the parser',
            unread: true,
            waiting: false,
        }],
        notifications: { enabled: false, attention: true, terminal: true, showTitles: false },
        configurationIssues: [],
        ...partial,
    };
}

describe('useExternalSourcesActivityItems', () => {
    afterEach(() => {
        standardCleanup();
        machineRpcWithServerScopeMock.mockReset();
        machinesState.current = [{ id: 'machine-1', active: true }];
        activeServerState.current = { serverId: 'server-1', serverUrl: 'https://example.test', generation: 1 };
    });

    it('polls the local external sources snapshot and maps unread external sessions to tray items', async () => {
        machineRpcWithServerScopeMock.mockResolvedValue(snapshotWithSession());

        const hook = await renderHook(() => useExternalSourcesActivityItems(), {
            flushOptions: { cycles: 1, turns: 4 },
        });
        await flushHookEffects();

        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith({
            machineId: 'machine-1',
            serverId: 'server-1',
            method: EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT,
            payload: {},
        });
        expect(hook.getCurrent().items).toEqual([
            expect.objectContaining({
                origin: 'external',
                sessionId: 'native-1',
                sourceId: 'codex',
                sourceName: 'Codex',
                sourceColor: '#68A879',
                status: 'review',
                unread: true,
                waiting: false,
                actions: { open: true, dismiss: true, quickReply: false },
            }),
        ]);
        await hook.unmount();
    });

    it('marks an external session read only through the daemon action RPC and refreshes the snapshot', async () => {
        machineRpcWithServerScopeMock.mockResolvedValue(snapshotWithSession());
        const hook = await renderHook(() => useExternalSourcesActivityItems(), {
            flushOptions: { cycles: 1, turns: 4 },
        });
        await flushHookEffects();
        const item = hook.getCurrent().items[0]!;

        machineRpcWithServerScopeMock.mockReset();
        machineRpcWithServerScopeMock
            .mockResolvedValueOnce({ ok: true })
            .mockResolvedValueOnce(snapshotWithSession({ sessions: [] }));
        let result = false;
        await act(async () => {
            result = await hook.getCurrent().markRead(item);
        });
        await flushHookEffects();

        expect(result).toBe(true);
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith({
            machineId: 'machine-1',
            serverId: 'server-1',
            method: EXTERNAL_SOURCES_RPC_METHODS.MARK_READ,
            payload: { sourceId: 'codex', sessionId: 'native-1', runId: 'run-1' },
        });
        expect(hook.getCurrent().items).toEqual([]);
        await hook.unmount();
    });

    it('keeps managed and external sessions separate unless their source identity matches', async () => {
        machineRpcWithServerScopeMock.mockResolvedValue(snapshotWithSession());
        const managedModel = {
            state: 'running' as const,
            reason: 'running' as const,
            sessionId: 'managed-1',
            trayItems: [{
                id: 'running:managed-1:live',
                dismissKey: 'running:managed-1:live',
                sessionId: 'managed-1',
                status: 'running' as const,
                priority: 3,
                title: 'Managed task',
                subtitle: null,
                activityAtMs: null,
                expiresAtMs: null,
                actions: { open: true, dismiss: true, quickReply: true },
            }],
        };
        const hook = await renderHook(() => useMergedPetCompanionActivityModel(managedModel), {
            flushOptions: { cycles: 1, turns: 4 },
        });
        await flushHookEffects();

        expect(hook.getCurrent().trayItems.map((item) => item.origin)).toEqual(['external', 'managed']);
        expect(hook.getCurrent().state).toBe('review');
        expect(hook.getCurrent().trayItems.find((item) => item.origin === 'external')?.sourceColor).toBe('#68A879');
        await hook.unmount();
    });

    it('routes external capsule opening through the daemon open RPC and reports launch failures', async () => {
        const item = {
            id: 'external:codex:native-1:run-1:review:2',
            dismissKey: 'external:codex:native-1:run-1:review:2',
            sessionId: 'native-1',
            status: 'review' as const,
            priority: 2,
            title: 'Fix the parser',
            subtitle: null,
            activityAtMs: 2_000,
            expiresAtMs: null,
            actions: { open: true, dismiss: true, quickReply: false },
            origin: 'external' as const,
            sourceId: 'codex',
            sourceName: 'Codex',
            nativeSessionId: 'native-1',
            runId: 'run-1',
            sourceColor: '#68A879',
            unread: true,
        };
        const hook = await renderHook(() => useOpenExternalSourceTrayItem(), {
            flushOptions: { cycles: 1, turns: 4 },
        });
        machineRpcWithServerScopeMock.mockResolvedValueOnce({ ok: true, opened: 'session' });
        let opened = await hook.getCurrent()(item);
        expect(opened).toEqual({ ok: true, result: { opened: 'session' } });
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith({
            machineId: 'machine-1',
            serverId: 'server-1',
            method: EXTERNAL_SOURCES_RPC_METHODS.OPEN_SESSION,
            payload: { sourceId: 'codex', sessionId: 'native-1', runId: 'run-1' },
        });

        machineRpcWithServerScopeMock.mockResolvedValueOnce({
            ok: false,
            errorCode: 'launch_failed',
            error: 'Unable to open the external application.',
        });
        opened = await hook.getCurrent()(item);
        expect(opened).toEqual({
            ok: false,
            errorCode: 'launch_failed',
            error: 'Unable to open the external application.',
        });
        await hook.unmount();
    });
});
