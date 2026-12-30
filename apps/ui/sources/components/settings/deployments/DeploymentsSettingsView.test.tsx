import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const runnerMountSpy = vi.fn();
const push = vi.fn();
let currentBinding: { scope: { serverId: string; accountId: string }; isCurrent: () => boolean } | null = null;
let addressedHome: string | undefined;
let resolveActualBinding = false;

vi.mock('@/components/appShell/workspace/destinationRoute', () => ({
    useIsFocused: () => true,
    useLocalSearchParams: () => ({ serverId: addressedHome }),
    usePathname: () => '/settings/deployments',
    useRouter: () => ({ push }),
}));
vi.mock('@/sync/store/hooks', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/store/hooks')>();
    return { ...actual, useAccountSettingsScope: () => ({ serverId: 'srv-1', accountId: 'acc-1' }) };
});
vi.mock('@/sync/domains/scope/useServerCredentialAccountScopes', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/scope/useServerCredentialAccountScopes')>();
    return { ...actual, useServerCredentialAccountScopeBinding: (serverId: string | null) => resolveActualBinding
        ? actual.useServerCredentialAccountScopeBinding(serverId)
        : { binding: currentBinding, resolution: { kind: currentBinding ? 'bound' : 'resolving' } } };
});
vi.mock('@/components/approvals/useMountedActionExecution', () => ({
    useMountedActionExecution: () => ({
        ready: Boolean(currentBinding),
        binding: currentBinding,
        resolution: { kind: currentBinding ? 'ready' : 'unavailable' },
        getSignal: () => undefined,
        execute: vi.fn(),
        approval: { approvalPending: false, approvalSummary: null, openApproval: vi.fn() },
    }),
}));
vi.mock('@/components/projects/deployments/useDeploymentAccountDefaults', () => ({
    useDeploymentAccountDefaults: () => ({
        preferences: null,
        error: null,
        retry: vi.fn(),
        accept: vi.fn(),
    }),
}));
vi.mock('@/components/projects/deployments/DeploymentExtraDefaultsRows', () => ({
    renderDeploymentDefaultsEditorRows: () => null,
}));
vi.mock('./DeploySuggestionRunnerSetting', () => ({
    DeploySuggestionRunnerSetting: () => {
        React.useEffect(() => {
            runnerMountSpy();
        }, []);
        return null;
    },
}));

import { DeploymentsSettingsView } from './DeploymentsSettingsView';

installDisconnectedServerSocketBoundary();

describe('DeploymentsSettingsView', () => {
    beforeEach(() => {
        runnerMountSpy.mockClear();
        push.mockReset();
        currentBinding = null;
        addressedHome = undefined;
        resolveActualBinding = false;
    });

    it('mounts DeploySuggestionRunnerSetting once when scope binding resolves (no unbound-to-bound remount)', async () => {
        const screen = await renderScreen(<DeploymentsSettingsView />);
        expect(runnerMountSpy).toHaveBeenCalledTimes(0);

        currentBinding = { scope: { serverId: 'srv-1', accountId: 'acc-1' }, isCurrent: () => true };
        await screen.update(<DeploymentsSettingsView />);
        expect(runnerMountSpy).toHaveBeenCalledTimes(1);
    });

    it('settles a removed Home as unavailable without reading defaults', async () => {
        const requested: string[] = [];
        const homes = await serveActionHomes({
            homes: [{ key: 'active', serverUrl: 'https://defaults-missing-home.example', accountId: 'acc-1', currentAccount: true }],
            route: request => { requested.push(request.path); return undefined; },
        });
        addressedHome = 'removed-deployments-home';
        resolveActualBinding = true;
        const screen = await renderScreen(<DeploymentsSettingsView />);
        try {
            await vi.waitFor(() => expect(screen.findByTestId('settings-deployments-unknown-home')).not.toBeNull());
            expect(requested).not.toContain('/v2/account/settings');
        } finally { await screen.unmount(); await homes.dispose(); }
    });

    it('links the Account-wide places deployments use: Connected Accounts, Saved Secrets, app catalogs, backup storage and notification channels', async () => {
        const { SETTINGS_ROUTES } = await import('@/components/settings/catalog/routes');
        const { buildPluginsHomeRoute } = await import('@/components/settings/plugins/model/pluginsSurfaceRoutes');
        const { Modal } = await import('@/modal');
        const homes = await serveActionHomes({
            homes: [{ key: 'active', serverUrl: 'https://deployments-settings-default.example', accountId: 'acc-1', currentAccount: true }],
            route: () => undefined,
        });
        addressedHome = homes.homes.active.id;
        currentBinding = { scope: { serverId: addressedHome, accountId: 'acc-1' }, isCurrent: () => true };
        const screen = await renderScreen(<DeploymentsSettingsView />);
        try {
        for (const id of ['connectedAccounts', 'savedSecrets', 'catalogSources', 'backupStorage', 'notifications']) {
            expect(screen.findByTestId(`deployment-defaults.${id}`)).toBeTruthy();
        }
        await screen.pressByTestIdAsync('deployment-defaults.connectedAccounts');
        expect(push).toHaveBeenLastCalledWith(SETTINGS_ROUTES.connectedServices);
        await screen.pressByTestIdAsync('deployment-defaults.savedSecrets');
        expect(push).toHaveBeenLastCalledWith(SETTINGS_ROUTES.secrets);
        await screen.pressByTestIdAsync('deployment-defaults.backupStorage');
        expect(push).toHaveBeenLastCalledWith(buildPluginsHomeRoute('app', { view: 'search', query: 'backup' }));
        await screen.pressByTestIdAsync('deployment-defaults.notifications');
        expect(push).toHaveBeenLastCalledWith(SETTINGS_ROUTES.notifications);
        await screen.pressByTestIdAsync('deployment-defaults.catalogSources');
        expect(Modal.show).toHaveBeenCalledWith(expect.objectContaining({
            props: expect.objectContaining({ sourceId: null, lifetime: currentBinding }),
        }));
        } finally {
            await screen.unmount();
            await homes.dispose();
        }
    });

    it('opens Account Settings on the addressed Home when another Account is active', async () => {
        const { SETTINGS_ROUTES } = await import('@/components/settings/catalog/routes');
        const homes = await serveActionHomes({
            homes: [
                { key: 'target', serverUrl: 'https://deployments-settings-target.example', accountId: 'target-account', currentAccount: true },
                { key: 'active', serverUrl: 'https://deployments-settings-active.example', accountId: 'active-account', currentAccount: true },
            ],
            route: () => undefined,
        });
        try {
            const { active, target } = homes.homes;
            expect(getActiveServerSnapshot().serverId).toBe(active.id);
            addressedHome = target.id;
            currentBinding = { scope: { serverId: target.id, accountId: 'target-account' }, isCurrent: () => true };
            const opened: string[] = [];
            push.mockImplementation(() => { opened.push(getActiveServerSnapshot().serverId); });
            const screen = await renderScreen(<DeploymentsSettingsView />);

            await screen.pressByTestIdAsync('deployment-defaults.notifications');

            await vi.waitFor(() => expect(push).toHaveBeenCalledWith(SETTINGS_ROUTES.notifications));
            expect(opened).toEqual([target.id]);
            await screen.unmount();
        } finally {
            await homes.dispose();
        }
    });
});
