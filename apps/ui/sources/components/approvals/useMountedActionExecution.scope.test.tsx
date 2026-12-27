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
    onTestFinished(() => { vi.unstubAllGlobals(); });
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
        return <React.Activity mode={hostState.mode}>
            <Probe revision={hostState.revision} />
        </React.Activity>;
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

it('writes held Alice picker skin tone while Bob is focused and refuses the retired Alice binding', async () => {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const { useSettingActionWriter } = await import('@/components/settings/catalog/useSettingActionWriter');
    const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
    const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    const { installHomeGovernanceBoundaries } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const { createEmptyAccountBootstrapHttpResponse } = await import('@/dev/testkit/fixtures/accountBootstrapHttpBoundary');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { createAccountTokenForTests } = await import('@/dev/testkit/fixtures/accountToken');
    const { storage } = await import('@/sync/domains/state/storage');
    const { setActionApprovalOverride } = await import('@happier-dev/protocol/actions/actionSettings');
    const actionsSettingsV1 = setActionApprovalOverride({
        settings: { v: 1, actions: {} }, actionId: 'settings.set', surface: 'ui', approvalRequired: true,
    });
    const alice = await account.restore({ accountId: 'picker-alice', currentAccount: true,
        settings: { expressionSkinTone: 'light', actionsSettingsV1 } });
    const sourceHome = account.home.findByServerUrl('https://provider-settings-account.test')!;
    const scopeHook = await renderHook(() => useServerCredentialAccountScopeBinding(alice.serverId));
    await vi.waitFor(() => expect(scopeHook.getCurrent().binding?.isCurrent()).toBe(true));
    const binding = scopeHook.getCurrent().binding!;
    const { Modal } = await import('@/modal');
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    const modal = createModalModuleMock({ renderCustomModals: true }).module;
    const show = vi.spyOn(Modal, 'show').mockImplementation(modal.Modal.show);
    const hide = vi.spyOn(Modal, 'hide').mockImplementation(modal.Modal.hide);
    const update = vi.spyOn(Modal, 'update').mockImplementation(modal.Modal.update);
    onTestFinished(() => { show.mockRestore(); hide.mockRestore(); update.mockRestore(); });
    const writer = await renderHook(
        (accountLifetime: typeof binding) => useSettingActionWriter({ accountLifetime }),
        { initialProps: binding, wrapper: modal.ModalProvider },
    );
    await vi.waitFor(() => expect(writer.getCurrent().ready).toBe(true));
    const bobUrl = 'https://picker-bob-settings.test';
    await account.addHome({ name: 'Focused Bob', serverUrl: bobUrl, accountId: 'picker-bob', currentAccount: true });
    const bobHome = account.home.findByServerUrl(bobUrl)!;
    const bobConnection = await restoreServerAccountForTest({ serverUrl: bobUrl, accountId: 'picker-bob',
        credentials: { token: bobHome.token! }, additionalRequestOrigins: [sourceHome.serverUrl],
        request: async (url, init) => {
            const response = await account.home.request(url, init);
            if (response?.status !== 404) return response;
            return createEmptyAccountBootstrapHttpResponse(new URL(String(url)).pathname, init) ?? response;
        } });
    onTestFinished(() => bobConnection.dispose());
    installHomeGovernanceBoundaries(account.home);
    expect(storage.getState().settingsScope?.accountId).toBe('picker-bob');
    expect(binding.isCurrent()).toBe(true);
    await vi.waitFor(() => expect(writer.getCurrent().ready).toBe(true));
    const retainedWrite = writer.getCurrent();
    expect(await retainedWrite({ anchor: 'transcript.expressionSkinTone' }, 'dark', { confirmed: true }))
        .toMatchObject({ ok: true });
    const aliceSettings = await account.home.request(new URL('/v2/account/settings', sourceHome.serverUrl), {
        headers: { Authorization: `Bearer ${sourceHome.token}` } });
    expect(await aliceSettings!.json()).toMatchObject({ content: { t: 'plain', v: { expressionSkinTone: 'dark' } } });
    expect(storage.getState().settingsScope?.accountId).toBe('picker-bob');
    expect(storage.getState().settings.expressionSkinTone).toBe('default');
    const countWrites = () => account.home.requestsFor('/v2/account/settings').filter(request => request.method === 'POST').length;
    const writesBeforeReview = countWrites();
    const aliceApprovals = account.home.artifacts(alice.serverId);
    const bobApprovals = account.home.artifacts(bobHome.serverId);
    const cancellation = new AbortController();
    onTestFinished(() => cancellation.abort());
    function readDecision(decision: 'approve' | 'reject') {
        return writer.tree.root.findAllByProps({ testID: `actions.confirmation-review.decision-${decision}` })
            .find(node => typeof node.props.onPress === 'function');
    }
    function expectReview(value: string, writes = writesBeforeReview) {
        expect(show).toHaveBeenLastCalledWith(expect.objectContaining({
            chrome: expect.objectContaining({ testID: 'actions.confirmation-review.modal' }),
            props: expect.objectContaining({ serverId: alice.serverId, actionId: 'settings.set',
                actionArgs: expect.objectContaining({ anchor: 'transcript.expressionSkinTone', value }) }),
        }));
        expect(aliceApprovals.list()).toEqual([]);
        expect(bobApprovals.list()).toEqual([]);
        expect(countWrites()).toBe(writes);
    }
    let declined!: ReturnType<typeof retainedWrite>;
    act(() => { declined = retainedWrite({ anchor: 'transcript.expressionSkinTone' }, 'medium',
        { signal: cancellation.signal }); });
    await vi.waitFor(() => expect(readDecision('reject')).toBeDefined());
    expectReview('medium');
    act(() => readDecision('reject')!.props.onPress());
    await expect(declined).resolves.toMatchObject({ ok: false, errorCode: 'approval_canceled' });
    expect(countWrites()).toBe(writesBeforeReview);

    const writesBeforeWithdrawal = countWrites();
    const otherScopeHook = await renderHook(() => useServerCredentialAccountScopeBinding(alice.serverId));
    await vi.waitFor(() => expect(otherScopeHook.getCurrent().binding?.isCurrent()).toBe(true));
    const otherBinding = otherScopeHook.getCurrent().binding!;
    expect(otherBinding.scope).toEqual(binding.scope);
    expect(otherBinding).not.toBe(binding);

    let withdrawn!: ReturnType<typeof retainedWrite>;
    act(() => { withdrawn = retainedWrite({ anchor: 'transcript.expressionSkinTone' }, 'light',
        { signal: cancellation.signal }); });
    await vi.waitFor(() => expect(readDecision('approve')).toBeDefined());
    expectReview('light', writesBeforeWithdrawal);
    await writer.rerender(otherBinding);
    expect(writer.getCurrent().ready).toBe(true);
    const oldReview = readDecision('approve');
    expect(oldReview === undefined, 'old native review after the mounted binding changes').toBe(true);
    await expect(withdrawn).resolves.toMatchObject({ ok: false, errorCode: 'approval_canceled' });
    expect(countWrites()).toBe(writesBeforeWithdrawal);
    expect(aliceApprovals.list()).toEqual([]);
    expect(bobApprovals.list()).toEqual([]);
    expect(storage.getState().settingsScope?.accountId).toBe('picker-bob');
    let accepted!: ReturnType<typeof retainedWrite>;
    act(() => { accepted = writer.getCurrent()({ anchor: 'transcript.expressionSkinTone' }, 'mediumLight',
        { signal: cancellation.signal }); });
    await vi.waitFor(() => expect(readDecision('approve')).toBeDefined());
    expectReview('mediumLight');
    act(() => readDecision('approve')!.props.onPress());
    const acceptedResult = await accepted;
    expect(acceptedResult.ok, acceptedResult.ok ? undefined : JSON.stringify({
        errorCode: acceptedResult.errorCode, details: acceptedResult.details,
    })).toBe(true);
    const reviewedSettings = await account.home.request(new URL('/v2/account/settings', sourceHome.serverUrl), {
        headers: { Authorization: `Bearer ${sourceHome.token}` } });
    expect(await reviewedSettings!.json()).toMatchObject({
        content: { t: 'plain', v: { expressionSkinTone: 'mediumLight' } },
    });
    expect(storage.getState().settingsScope?.accountId).toBe('picker-bob');
    expect(storage.getState().settings.expressionSkinTone).toBe('default');
    expect(aliceApprovals.list()).toEqual([]);
    expect(bobApprovals.list()).toEqual([]);
    const writes = countWrites();
    const replacement = await TokenStorage.setCredentialsForServerUrlWithRollback(sourceHome.serverUrl, { serverId: alice.serverId },
        { token: createAccountTokenForTests('picker-alice-replacement', { currentAccount: true }) });
    if (!replacement) throw new Error('Credential boundary refused replacement');
    onTestFinished(async () => {
        await replacement.rollback();
    });
    expect(binding.isCurrent()).toBe(false);
    expect(await retainedWrite({ anchor: 'transcript.expressionSkinTone' }, 'medium', { confirmed: true }))
        .toMatchObject({ ok: false, errorCode: 'action_account_scope_changed' });
    expect(account.home.requestsFor('/v2/account/settings').filter(request => request.method === 'POST')).toHaveLength(writes);
    await writer.unmount();
    await otherScopeHook.unmount();
    await scopeHook.unmount();
});

it('settles Computer provider installation before accepting Off or a default change', async () => {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
    const { createMachineFixture } = await import('@/dev/testkit');
    const { useComputerProviderSettings } = await import('@/sync/domains/computer/useComputerProviderSettings');
    const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
    const { useMountedActionExecution } = await import('./useMountedActionExecution');
    const { resolveComputerProviderRowState } = await import('@/components/machines/computer/computerProviderRowState');
    const machine = createMachineFixture({ id: 'computer-test-machine', activeAt: Date.now(), storageMode: 'plain' });
    const scope = await account.restore({
        machines: [machine],
        currentAccount: true,
        waivedActions: ['machines.capabilities.install', 'settings.set'],
    });
    let releaseInstall!: () => void;
    const pending = new Promise<void>(resolve => { releaseInstall = resolve; });
    rpc.intercept(RPC_METHODS.CAPABILITIES_INVOKE, async () => {
        await pending;
        return { ok: true, result: {} };
    });
    onTestFinished(() => { releaseInstall(); rpc.reset(); });
    const initial = { enabledProviders: ['cua'], defaultProvider: 'cua' } as const;
    const enabled = { enabledProviders: ['cua', 'agent-desktop'], defaultProvider: 'cua' } as const;
    const hook = await renderHook((preferences: typeof initial | typeof enabled) => {
        const { binding } = useServerCredentialAccountScopeBinding(scope.serverId);
        return {
            ready: useMountedActionExecution(scope).ready,
            settings: useComputerProviderSettings({ machineId: machine.id, serverId: scope.serverId,
                accountLifetime: binding, enabled: false, preferences }),
        };
    }, { initialProps: initial as typeof initial | typeof enabled });
    await vi.waitFor(() => expect(hook.getCurrent().ready).toBe(true));
    let install!: ReturnType<ReturnType<typeof hook.getCurrent>['settings']['setProviderEnabled']>;
    act(() => { install = hook.getCurrent().settings.setProviderEnabled('agent-desktop', true); });
    await vi.waitFor(() => expect(rpc.state.requests.some(request => request.method === RPC_METHODS.CAPABILITIES_INVOKE)).toBe(true));
    const { settings } = hook.getCurrent();
    const row = settings.providers.find(provider => provider.provider === 'agent-desktop')!;
    try {
        expect.soft(resolveComputerProviderRowState({ row, mutation: settings.mutation, online: true }).toggle?.disabled).toBe(true);
        await act(async () => {
            expect.soft(await settings.setProviderEnabled('agent-desktop', false)).toBeNull();
            expect.soft(await settings.setDefaultProvider('cua')).toBeNull();
        });
    } finally {
        await act(async () => {
            releaseInstall();
            const settled = await install;
            expect(settled, JSON.stringify(settled)).toMatchObject({ ok: true });
        });
    }
    await hook.rerender(enabled);
    await act(async () => {
        const result = await hook.getCurrent().settings.setDefaultProvider('agent-desktop');
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    });
    expect(rpc.state.requests.filter(request => request.method === RPC_METHODS.CAPABILITIES_INVOKE)).toHaveLength(1);
    await hook.unmount();
});
