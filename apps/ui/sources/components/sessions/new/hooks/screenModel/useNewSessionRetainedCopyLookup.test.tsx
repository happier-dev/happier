import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, standardCleanup } from '@/dev/testkit';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useNewSessionRetainedCopyLookup } from './useNewSessionRetainedCopyLookup';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: rpc }));
vi.mock('./newSessionPostPaint', () => ({ scheduleNewSessionAfterFirstPaint: (fn: () => void) => { fn(); return () => {}; } }));

afterEach(() => {
    rpc.mockReset();
    standardCleanup();
});

function binding(): ServerCredentialAccountScopeBinding {
    return { serverId: 'server-a', accountId: 'account-a', revision: 1, scope: { serverId: 'server-a', accountId: 'account-a' },
        isCurrent: () => true } as ServerCredentialAccountScopeBinding;
}

const workspace = { serverId: 'server-a', workspaceId: 'project-a', machineId: 'machine-a', rootPath: '/project' } as const;

describe('useNewSessionRetainedCopyLookup', () => {
    it('reads one selected requester-owned copy and exposes the typed result', async () => {
        rpc.mockResolvedValue({ kind: 'copy', retainedCopy: {
            folder: '/home/.happier/workspaces/copy', revision: '0123456789abcdef0123456789abcdef01234567', localChangeCount: 2,
            observedAtMs: 20, seededAtMs: 10, origin: workspace, comparison: 'unknown',
        } });
        const hook = await renderHook(() => useNewSessionRetainedCopyLookup({ machineId: 'machine-a', binding: binding(),
            sourceWorkspace: workspace, enabled: true }));
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
        expect(rpc).toHaveBeenCalledTimes(1);
        expect(rpc.mock.calls[0][0]).toMatchObject({ machineId: 'machine-a', accountId: 'account-a',
            payload: { requesterAccountId: 'account-a', sourceWorkspace: workspace } });
        await hook.rerender();
        expect(hook.getCurrent()).toMatchObject({ kind: 'copy', retainedCopy: { folder: '/home/.happier/workspaces/copy', localChangeCount: 2 } });
        await hook.unmount();
    });

    it('keeps an unavailable or unselected target not known without reading', async () => {
        const hook = await renderHook(() => useNewSessionRetainedCopyLookup({ machineId: null, binding: binding(),
            sourceWorkspace: workspace, enabled: true }));
        expect(hook.getCurrent()).toEqual({ kind: 'not_known' });
        expect(rpc).not.toHaveBeenCalled();
        await hook.unmount();
    });

    it('turns a failed preview into not known without affecting the start model', async () => {
        rpc.mockRejectedValue(new Error('offline'));
        const hook = await renderHook(() => useNewSessionRetainedCopyLookup({ machineId: 'machine-a', binding: binding(),
            sourceWorkspace: workspace, enabled: true }));
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
        expect(rpc).toHaveBeenCalledTimes(1);
        await hook.rerender();
        expect(hook.getCurrent()).toEqual({ kind: 'not_known' });
        await hook.unmount();
    });
});
