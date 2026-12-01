import * as React from 'react';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { act, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createProviderSettingsAccountHarness, createProviderSettingsHarness,
    installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import * as storageSubscriptions from '@/sync/domains/state/storageSubscriptions';
import * as connectionManager from '@/sync/runtime/orchestration/connectionManager';

const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
const { commitPreferredLanguage, getPreferredLanguage } = await import('@/text/preferredLanguage');
const { useMountedActionExecution } = await import('./useMountedActionExecution');

afterEach(async () => {
    await standardCleanup();
    await account.reset();
});

it('admits its own Account and refuses the captured scope after a real Account switch with request identity', async () => {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const scope = await account.restore({ machines: [], currentAccount: true });
    const hook = await renderHook(() => useMountedActionExecution(scope));
    await vi.waitFor(() => expect(hook.getCurrent().ready).toBe(true));
    const execute = hook.getCurrent().execute;
    expect(await execute('settings.get', { anchor: 'appearance.glassTint' })).toMatchObject({ ok: true });
    await act(async () => { await account.home.switchAccount(scope.serverId, 'replacement-account', { currentAccount: true }); });
    expect(await execute('settings.get', { anchor: 'appearance.glassTint' }, { actionRequestId: 'switched-account-request' }))
        .toMatchObject({ ok: false, errorCode: 'action_account_scope_changed', requestId: 'switched-account-request',
            details: { reason: 'client_account_scope_changed' } });
    await hook.unmount();
});

it('gives a retired mounted invocation a generated Request ID without dispatching it', async () => {
    const scope = await account.restore({ machines: [], currentAccount: true });
    const hook = await renderHook(() => useMountedActionExecution(scope));
    const execute = hook.getCurrent().execute;
    await hook.unmount();
    const nativeStatic = Object.getOwnPropertyDescriptor(AbortSignal, 'abort');
    Reflect.deleteProperty(AbortSignal, 'abort');
    onTestFinished(() => { if (nativeStatic) Object.defineProperty(AbortSignal, 'abort', nativeStatic); });
    expect(hook.getCurrent().getSignal().aborted).toBe(true);
    expect(await execute('settings.get', { anchor: 'appearance.glassTint' }))
        .toMatchObject({ ok: false, errorCode: 'action_account_scope_changed', requestId: expect.any(String),
            details: { reason: 'client_account_scope_changed' } });
});

it('allocates no cancellation controllers for idle mounted Action controls', async () => {
    const scope = await account.restore({ machines: [], currentAccount: true });
    const first = await renderHook(() => useMountedActionExecution(scope));
    await vi.waitFor(() => expect(first.getCurrent().ready).toBe(true));
    const NativeAbortController = globalThis.AbortController;
    let allocations = 0;
    vi.stubGlobal('AbortController', class extends NativeAbortController {
        constructor() {
            super();
            allocations++;
        }
    });
    onTestFinished(() => vi.unstubAllGlobals());
    const controls = await renderHook(() => [
        useMountedActionExecution(scope),
        useMountedActionExecution(scope),
        useMountedActionExecution(scope),
    ]);
    expect(controls.getCurrent().map(control => control.ready)).toEqual([true, true, true]);
    expect(allocations).toBe(0);
    const signal = controls.getCurrent()[0]!.getSignal();
    expect(signal.aborted).toBe(false);
    expect(allocations).toBe(1);
    await controls.unmount();
    expect(signal.aborted).toBe(true);
    await first.unmount();
});

it('ignores a language publication while mounted Action controls have no approval', async () => {
    const scope = await account.restore({ machines: [], currentAccount: true });
    const previous = getPreferredLanguage();
    onTestFinished(() => commitPreferredLanguage(previous));
    let renders = 0;
    const controls = await renderHook(() => {
        renders++;
        return useMountedActionExecution(scope);
    });
    await vi.waitFor(() => expect(controls.getCurrent().ready).toBe(true));
    const before = renders;
    await act(async () => { commitPreferredLanguage(previous === 'en' ? 'fr' : 'en'); });
    expect(renders - before).toBe(0);
    await controls.unmount();
});

it('registers no approval Account-scope listeners for idle mounted Action controls', async () => {
    const store = vi.spyOn(storageSubscriptions, 'subscribeStoragePaths');
    const appliedHome = vi.spyOn(connectionManager, 'subscribeAppliedActiveServer');
    onTestFinished(() => { store.mockRestore(); appliedHome.mockRestore(); });
    const controls = await renderHook(() => [
        useMountedActionExecution(null),
        useMountedActionExecution(null),
        useMountedActionExecution(null),
    ]);
    expect(controls.getCurrent().map(control => control.approval.approvalId)).toEqual([null, null, null]);
    expect(store.mock.calls.filter(([paths]) => paths.some(path => path.length === 1 || path[1] === 'profileScope'))).toHaveLength(0);
    expect(appliedHome).not.toHaveBeenCalled();
    await controls.unmount();
});

it('re-renders with ready === true when a retained surface replays its effect after cleanup aborted the controller', async () => {
    const scope = await account.restore({ machines: [], currentAccount: true });
    let latest: ReturnType<typeof useMountedActionExecution> | undefined;
    const Probe = React.memo(function Probe({ revision }: Readonly<{ revision: number }>) {
        void revision;
        latest = useMountedActionExecution(scope);
        return null;
    });
    let setHostState!: React.Dispatch<React.SetStateAction<{ mode: 'visible' | 'hidden'; revision: number }>>;
    function RetainedHost() {
        const [hostState, updateHostState] = React.useState<{ mode: 'visible' | 'hidden'; revision: number }>({
            mode: 'visible',
            revision: 0,
        });
        setHostState = updateHostState;
        return React.createElement(
            React.Activity,
            { mode: hostState.mode },
            React.createElement(Probe, { revision: hostState.revision }),
        );
    }

    const screen = await renderScreen(React.createElement(RetainedHost));
    await vi.waitFor(() => expect(latest?.ready).toBe(true));

    // Hiding the retained surface runs effect cleanup and aborts the lifetime controller.
    await act(async () => {
        setHostState({ mode: 'hidden', revision: 0 });
    });
    // A hidden render observes the aborted controller (ready === false).
    await act(async () => {
        setHostState({ mode: 'hidden', revision: 1 });
    });
    expect(latest?.ready).toBe(false);

    // Showing the retained surface replays the effect without changing props.
    // Replacing the aborted controller must trigger a render so ready returns to true.
    await act(async () => {
        setHostState({ mode: 'visible', revision: 1 });
    });
    expect(latest?.ready).toBe(true);
    expect(latest?.getSignal().aborted).toBe(false);
    await screen.unmount();
});
