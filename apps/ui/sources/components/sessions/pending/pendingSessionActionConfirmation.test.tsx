import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { usePendingInputInterruptAndRunAction } = await import('./usePendingInputInterruptAndRunAction');
const { useTerminalComposerClearAction } = await import('../terminalComposer/useTerminalComposerClearAction');
const { storage } = await import('@/sync/domains/state/storageStore');

const rpc = vi.hoisted(() => vi.fn());
const confirm = vi.hoisted(() => vi.fn<() => Promise<boolean>>());
const alert = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc', () => ({
    sessionRpcWithServerScope: rpc,
}));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { confirm, alert } }).module;
});

describe('pending Session Actions admission ownership', () => {
    let serverId = '';
    beforeEach(async () => {
        rpc.mockReset();
        confirm.mockReset().mockResolvedValue(true);
        alert.mockReset();
        await homes.reset();
        serverId = await homes.addHome({ name: 'Pending owner', serverUrl: 'https://pending-owner.test', accountId: 'owner' });
        const machine = createMachineFixture({ activeAt: Date.now() });
        const session = createSessionFixture({ id: 'session-1', serverId, active: true });
        homes.answer(serverId, '/v2/sessions/session-1', { body: createPlainSessionByIdResponseFixture(session) });
        homes.answer(serverId, '/v1/machines/machine-1', { body: {
            machine: createPlainMachineRowFixture({ id: machine.id, accountId: 'owner', machine }),
        } });
        storage.getState().applySessions([session]);
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine]);
    });
    afterEach(async () => {
        await standardCleanup();
        await homes.reset();
    });

    it.each(['clear', 'interrupt'] as const)('dispatches the present user’s %s intent under the default policy', async kind => {
        rpc.mockResolvedValue(kind === 'clear'
            ? { ok: true, sessionId: 'session-1', status: 'cleared' }
            : { ok: true, sessionId: 'session-1', localId: 'pending-1', status: 'interrupted' });
        const hook = await renderHook(() => kind === 'clear'
            ? useTerminalComposerClearAction('session-1', serverId).clearTerminalComposer
            : usePendingInputInterruptAndRunAction('session-1', serverId).interruptAndRun);
        await act(async () => { await hook.getCurrent()({ localId: 'pending-1', expectedStateAtMs: 42 }); });
        expect(rpc).toHaveBeenCalledWith({ sessionId: 'session-1', serverId,
            signal: expect.any(AbortSignal),
            method: kind === 'clear' ? 'session.terminalComposer.clear' : 'session.pendingInput.interruptAndRun',
            payload: { sessionId: 'session-1', expectedStateAtMs: 42, ...(kind === 'interrupt' ? { localId: 'pending-1' } : {}) } });
        expect(confirm).not.toHaveBeenCalled();
        expect(alert).not.toHaveBeenCalled();
    });

    it('presents a native clear refusal using the composer status', async () => {
        rpc.mockResolvedValue({
            ok: false, status: 'capture_unavailable', sessionId: 'session-1',
            error: 'capture_failed:terminal read failed',
        });
        const { t } = await import('@/text');
        const hook = await renderHook(() => useTerminalComposerClearAction('session-1', serverId).clearTerminalComposer);
        await act(async () => { await hook.getCurrent()(); });
        expect(alert).toHaveBeenCalledWith(t('common.error'), t('session.pendingMessages.clearComposer.errors.captureUnavailable'));
    });

    it.each(['clear', 'interrupt'] as const)('keeps %s behind native confirmation when the person cancels Ask', async kind => {
        const actionId = kind === 'clear' ? 'session.terminalComposer.clear' : 'session.pendingInput.interruptAndRun';
        await homes.requireUiApproval(serverId, actionId);
        confirm.mockResolvedValueOnce(false);
        const hook = await renderHook(() => kind === 'clear'
            ? useTerminalComposerClearAction('session-1', serverId).clearTerminalComposer
            : usePendingInputInterruptAndRunAction('session-1', serverId).interruptAndRun);
        await act(async () => { await hook.getCurrent()({ localId: 'pending-1', expectedStateAtMs: 42 }); });
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(confirm).toHaveBeenCalledWith(kind === 'clear' ? 'Clear terminal composer' : 'Interrupt and run now', '');
        expect(rpc).not.toHaveBeenCalled();
        expect(homes.artifacts(serverId).list()).toHaveLength(0);
        expect(alert).not.toHaveBeenCalled();
    });

});
