import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, renderHook, standardCleanup } from '@/dev/testkit';
import type { FailureInvestigationSubject } from './accountNoticeInvestigation';
import {
    createProviderSettingsAccountHarness, createProviderSettingsHarness,
    installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';

const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
const { storage } = await import('@/sync/domains/state/storage');
const { useInvestigateFailure } = await import('./useInvestigateFailure');
const { InboxSummaryProvider } = await import('./useInboxSummary');
const { AccountNoticeInvestigationBoundary, useAccountNoticeInvestigation } = await import('./AccountNoticeInvestigationProvider');
const { getMountedWorkReadAddresses } = await import('@/sync/ops/actions/mountedWorkReadAction');

afterEach(async () => { standardCleanup(); await account.reset(); });

function ShellSummaryRoot({ children }: React.PropsWithChildren) {
    return <InboxSummaryProvider>{children}</InboxSummaryProvider>;
}

function FailurePageRoot({ children }: React.PropsWithChildren) {
    return <AccountNoticeInvestigationBoundary>{children}</AccountNoticeInvestigationBoundary>;
}

it('reaches Investigate from a receipt surface under the app shell without mounting the Inbox model', async () => {
    await account.restore({ machines: [] });
    const scope = storage.getState().profileScope!;
    const subject = { kind: 'deploymentReceipt', serverId: scope.serverId,
        environmentId: 'failed-environment', deploymentId: 'failed-receipt' } as const;
    const hook = await renderHook<ReturnType<typeof useInvestigateFailure>, FailureInvestigationSubject | null>(
        useInvestigateFailure, { initialProps: subject, wrapper: ShellSummaryRoot });
    try {
        expect(getMountedWorkReadAddresses().some(address => address.actionId === 'inbox.get')).toBe(false);
        expect(hook.getCurrent().outcome).toBeNull();
        await act(async () => { await hook.getCurrent().investigate(); });
        // This Home publishes no failure-actions contribution. The shell owner still
        // settles Investigate with a typed refusal without mounting the Inbox.
        expect(hook.getCurrent().outcome).toEqual({ kind: 'unavailable', code: 'failure_actions_unavailable' });
        await hook.rerender({ ...subject, deploymentId: 'another-failed-receipt' });
        expect(hook.getCurrent().outcome).toBeNull();
        expect(hook.getCurrent().pending).toBe(false);
    } finally { await hook.unmount(); }
});

it('mounts a managed setup surface without reads and retires its old Account owner on an Account switch', async () => {
    await account.restore({ machines: [] });
    const scope = storage.getState().profileScope!;
    const subject = { kind: 'managedMachineOperation', operation: { serverId: scope.serverId,
        machineId: 'setup-controller', operationId: 'failed-setup' } } as const;
    const httpBefore = account.home.requests.length;
    const rpcBefore = rpc.state.requests.length;
    const hook = await renderHook(() => ({ intent: useInvestigateFailure(subject), owner: useAccountNoticeInvestigation() }),
        { wrapper: FailurePageRoot });
    try {
        expect(account.home.requests).toHaveLength(httpBefore);
        expect(rpc.state.requests).toHaveLength(rpcBefore);
        const oldOwner = hook.getCurrent().owner;
        expect(oldOwner.isEligible(subject)).toBe(true);
        await act(async () => { await account.restore({ accountId: 'account-b', machines: [] }); });
        expect(oldOwner.isEligible(subject)).toBe(false);
        expect(hook.getCurrent().intent.outcome).toBeNull();
        expect(hook.getCurrent().owner.isEligible(subject)).toBe(true);
    } finally { await hook.unmount(); }
});

it('settles a guest receipt catalog after its Account census while passive Machine declarations remain establishing', async () => {
    await account.restore({ accountId: 'receipt-guest', machines: [] });
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const { createAppShellPluginUiProjectionPublication } = await import('@/components/appShell/plugins/appShellPluginUiProjectionPublication');
    const { AppShellPluginUiProjectionValueProvider, useAppShellPluginUiProjection } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
    const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
    const publication = createAppShellPluginUiProjectionPublication();
    const sources = { accountLifetime: lifetime, availabilityInputs: null, hostBundledUiEnabled: true,
        activeServerId: lifetime.scope.serverId, serverProfilesGeneration: 0, activeInventoryLoaded: true,
        onlineMachineIds: ['passive-machine'], selectableMachineIds: ['passive-machine'] } as const;
    publication.publishSources(sources);
    function Shell({ children }: React.PropsWithChildren) {
        const defaults = useAppShellPluginUiProjection(value => value);
        return <AppShellPluginUiProjectionValueProvider publication={publication}
            value={{ ...defaults, accountLifetime: lifetime, serverId: lifetime.scope.serverId }}>
            <AccountNoticeInvestigationBoundary>{children}</AccountNoticeInvestigationBoundary>
        </AppShellPluginUiProjectionValueProvider>;
    }
    const hook = await renderHook(() => useInvestigateFailure({ kind: 'deploymentReceipt',
        serverId: lifetime.scope.serverId, environmentId: 'shared-environment', deploymentId: 'failed-shared-receipt' },
    { agentActions: 'withDefault' }), { wrapper: Shell });
    try {
        expect(hook.getCurrent().catalogOutcome).toEqual({ kind: 'loading' });
        await act(async () => { publication.publishSources({ ...sources, availabilityInputs: {
            materializations: [], installedPlugins: undefined, accountUiProjection: EMPTY_PLUGIN_UI_PROJECTION,
        } }); });
        expect(publication.getSnapshot().accountCensusPending).toBe(false);
        expect(publication.getSnapshot().projectionUnion.hasEstablishingMembers).toBe(true);
        expect(hook.getCurrent().catalogOutcome).toEqual({ kind: 'unavailable', code: 'failure_actions_unavailable' });
    } finally { await hook.unmount(); publication.dispose(); }
});

it.each([
    { kind: 'deploymentEnvironment', environmentId: 'environment-b' },
    { kind: 'workflowRun', runId: 'run-b' },
] as const)('reads $kind on its addressed Home and refuses a subject from the focused Home', async (entry) => {
    await account.restore({ machines: [] });
    const focused = storage.getState().profileScope!;
    const serverId = await account.addHome({ name: 'Investigation Home', serverUrl: 'https://investigation-home.test',
        accountId: 'investigation-b', serverIdentityId: 'srv_investigation_home', currentAccount: true });
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const context = await captureLazyActionAccountContext(serverId);
    expect(context?.accountLifetime.scope.accountId).toBe('investigation-b');
    const options = { agentActions: 'subjectOnly', accountLifetime: context!.accountLifetime } as const;
    const hook = await renderHook((home: string) => useInvestigateFailure({ ...entry, serverId: home }, options),
        { initialProps: serverId, wrapper: FailurePageRoot });
    try {
        await vi.waitFor(() => expect(hook.getCurrent().catalogOutcome).toEqual({ kind: 'unavailable', code: 'failure_actions_unavailable' }));
        await act(async () => { await hook.getCurrent().investigate(); });
        expect(hook.getCurrent().outcome).toEqual({ kind: 'unavailable', code: 'failure_actions_unavailable' });
        await hook.rerender(focused.serverId);
        await vi.waitFor(() => expect(hook.getCurrent().catalogOutcome).toEqual({ kind: 'unavailable', code: 'action_account_scope_changed' }));
        expect(storage.getState().profileScope).toEqual(focused);
    } finally { await hook.unmount(); }
});

it('demands the Guest Account census when a receipt is the first plugin reader', async () => {
    await account.restore({ accountId: 'receipt-first-reader-guest', machines: [] });
    const { AppShellPluginUiProjectionProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
    const scope = storage.getState().profileScope!;
    function Shell({ children }: React.PropsWithChildren) {
        return <AppShellPluginUiProjectionProvider><AccountNoticeInvestigationBoundary>
            {children}
        </AccountNoticeInvestigationBoundary></AppShellPluginUiProjectionProvider>;
    }
    const hook = await renderHook(() => useInvestigateFailure({ kind: 'deploymentReceipt',
        serverId: scope.serverId, environmentId: 'shared-environment', deploymentId: 'failed-shared-receipt' },
    { agentActions: 'withDefault' }), { wrapper: Shell });
    try {
        await vi.waitFor(() => expect(hook.getCurrent().catalogOutcome).toEqual({
            kind: 'unavailable', code: 'failure_actions_unavailable',
        }));
    } finally { await hook.unmount(); }
});
