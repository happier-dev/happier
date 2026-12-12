import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';

const runnerMountSpy = vi.fn();
const push = vi.fn();
let currentBinding: { scope: { serverId: string; accountId: string }; isCurrent: () => boolean } | null = null;

vi.mock('@/components/appShell/workspace/destinationRoute', () => ({
    useIsFocused: () => true,
    useLocalSearchParams: () => ({}),
    usePathname: () => '/settings/deployments',
    useRouter: () => ({ push }),
}));
vi.mock('@/sync/store/hooks', () => ({
    useAccountSettingsScope: () => ({ serverId: 'srv-1', accountId: 'acc-1' }),
}));
vi.mock('@/sync/domains/scope/useServerCredentialAccountScopes', () => ({
    useServerCredentialAccountScopeBinding: () => ({ binding: currentBinding }),
}));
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
vi.mock('@/sync/domains/server/serverProfiles', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/server/serverProfiles')>();
    return { ...actual, getServerProfileById: () => null };
});
vi.mock('@/components/settings/server/homeDisplayName', () => ({
    useHomeDisplayLabel: () => 'Home',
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

describe('DeploymentsSettingsView', () => {
    beforeEach(() => {
        runnerMountSpy.mockClear();
        currentBinding = null;
    });

    it('mounts DeploySuggestionRunnerSetting once when scope binding resolves (no unbound-to-bound remount)', async () => {
        const screen = await renderScreen(<DeploymentsSettingsView />);
        expect(runnerMountSpy).toHaveBeenCalledTimes(0);

        currentBinding = { scope: { serverId: 'srv-1', accountId: 'acc-1' }, isCurrent: () => true };
        await screen.update(<DeploymentsSettingsView />);
        expect(runnerMountSpy).toHaveBeenCalledTimes(1);
    });

    it('links the Account-wide places deployments use: Connected Accounts, Saved Secrets, backup storage and notification channels', async () => {
        const { SETTINGS_ROUTES } = await import('@/components/settings/catalog/routes');
        const { buildPluginsHomeRoute } = await import('@/components/settings/plugins/model/pluginsSurfaceRoutes');
        currentBinding = { scope: { serverId: 'srv-1', accountId: 'acc-1' }, isCurrent: () => true };
        const screen = await renderScreen(<DeploymentsSettingsView />);
        for (const id of ['connectedAccounts', 'savedSecrets', 'backupStorage', 'notifications']) {
            expect(screen.findByTestId(`deployment-defaults.${id}`)).toBeTruthy();
        }
        await screen.pressByTestIdAsync('deployment-defaults.connectedAccounts');
        expect(push).toHaveBeenLastCalledWith(SETTINGS_ROUTES.connectedServices);
        await screen.pressByTestIdAsync('deployment-defaults.savedSecrets');
        expect(push).toHaveBeenLastCalledWith(SETTINGS_ROUTES.secrets);
        await screen.pressByTestIdAsync('deployment-defaults.backupStorage');
        expect(push).toHaveBeenLastCalledWith(buildPluginsHomeRoute('app', { view: 'search', query: 'backup' }));
    });
});
