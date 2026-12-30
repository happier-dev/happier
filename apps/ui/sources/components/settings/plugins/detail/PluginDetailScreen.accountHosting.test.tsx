import * as React from 'react';
import { act } from 'react-test-renderer';
import { CurtainProbe, startTestLaunchCurtain } from '@/dev/testkit/harness/launchCurtainHarness';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { PluginDetailScreen, PluginDetailView } from './PluginDetailScreen';
import { usePluginSettingsScreenState } from '../model/usePluginSettingsScreenState';

vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());

const PLUGIN_ID = 'example.tasks';

const declaration = PluginManifestV2Schema.parse({
    schemaVersion: 2,
    id: PLUGIN_ID,
    version: '2.0.0',
    displayName: 'Tasks',
    engines: { happier: '^1.0.0' },
    runtime: { apiVersion: 1 },
    contributes: {},
});

const accountAvailabilityReader = vi.hoisted(() => ({
    readCurrentSettingsDeclaration: vi.fn(() => ({
        kind: 'unavailable' as const,
        code: 'account_availability_not_loaded' as const,
    })),
    readCurrentAccountExecution: vi.fn(() => ({
        kind: 'unavailable' as const,
        code: 'account_availability_not_loaded' as const,
    })),
    readMaterializations: vi.fn(() => ({
        kind: 'unavailable' as const,
        code: 'account_availability_not_loaded' as const,
    })),
}));
const pluginSettingsState = vi.hoisted(() => ({
    pluginTruthSettled: true, refreshing: false, failed: false, machineHome: null as string | null,
}));

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: '/settings/plugins/acme.tools' }).module;
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/components/ui/lists/Item', () => ({ Item: 'Item' }));
vi.mock('@/components/ui/lists/ItemGroup', () => ({
    ItemGroup: (props: React.PropsWithChildren) => React.createElement('ItemGroup', props, props.children),
}));
vi.mock('@/components/ui/lists/ItemList', () => ({
    ItemList: (props: React.PropsWithChildren) => React.createElement('ItemList', props, props.children),
}));
vi.mock('@/components/ui/panels/PaneLoadingFallback', () => ({
    PaneLoadingFallback: 'PaneLoadingFallback',
}));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({
        spies: {
            prompt: vi.fn(),
            confirm: vi.fn(),
            alert: vi.fn(),
        },
    }).module;
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

vi.mock('@/components/settings/machines/MachineAdministrationTargetSelector', () => ({
    MachineAdministrationTargetSelector: 'MachineAdministrationTargetSelector',
}));
vi.mock('@/components/settings/machines/PluginMachineExecutionOriginSelector', () => ({
    PluginMachineExecutionOriginSelectorView: 'PluginMachineExecutionOriginSelectorView',
}));
vi.mock('@/sync/domains/machines/administration/usePluginExecutionOriginSelection', () => ({
    usePluginMachineExecutionOriginSelection: () => ({ candidates: [], selectedTarget: null }),
}));
vi.mock('@/sync/domains/plugins/availability/projection', () => ({
    useActivePluginAccountAvailabilityReader: () => accountAvailabilityReader,
    useActivePluginAccountAvailabilityReleaseClassifier: () => () => ({
        releaseContent: 'unknown',
        validation: { kind: 'rejected', reason: 'unknown' },
    }),
}));

vi.mock('./PluginDetailContributionsSection', () => ({ PluginDetailContributionsSection: 'PluginDetailContributionsSection' }));
vi.mock('./PluginDetailDiagnosticsSection', () => ({
    PluginDetailDiagnosticsSection: 'PluginDetailDiagnosticsSection',
    PluginDetailTechnicalDetails: 'PluginDetailTechnicalDetails',
}));
vi.mock('./PluginDetailGenericSettingsSection', () => ({ PluginDetailGenericSettingsSection: 'PluginDetailGenericSettingsSection' }));
vi.mock('./PluginDetailHeader', () => ({
    PluginDetailHeader: 'PluginDetailHeader',
    PluginDetailRecoveryHeader: 'PluginDetailRecoveryHeader',
}));
vi.mock('./PluginDetailInvocationLogsSection', () => ({
    PluginDetailInvocationLogsSection: 'PluginDetailInvocationLogsSection',
    PluginDetailInvocationLogsUnavailableSection: 'PluginDetailInvocationLogsUnavailableSection',
}));
vi.mock('../machines/PluginMachineMatrixSection', () => ({ PluginMachineMatrixSection: 'PluginMachineMatrixSection' }));
vi.mock('../PluginAccountDataEraseRecoverySection', () => ({ PluginAccountDataEraseRecoverySection: 'PluginAccountDataEraseRecoverySection' }));
vi.mock('./PluginDetailLeaveActions', () => ({ PluginDetailLeaveActions: 'PluginDetailLeaveActions' }));
vi.mock('../PluginAccountReleaseSelectionSection', () => ({ PluginAccountReleaseSelectionSection: 'PluginAccountReleaseSelectionSection' }));
vi.mock('../PluginReadOnlySnapshotNotice', () => ({ PluginReadOnlySnapshotNotice: 'PluginReadOnlySnapshotNotice' }));
vi.mock('../model/usePluginSettingsScreenState', () => ({
    usePluginSettingsScreenState: () => ({
        accountServerIdentityId: 'srv_hosting',
        administrationTargetSelection: {},
        canRefreshInstalledPlugins: false,
        daemonOperationsAvailable: false,
        daemonAdministrationAvailable: pluginSettingsState.machineHome !== null,
        executionMachineId: null,
        executionServerId: null,
        executionServerIdentityId: null,
        installedPluginById: new Map(),
        installedPlugins: [],
        installedPluginsRead: !pluginSettingsState.failed,
        isDaemonSettingsTargetCurrent: () => true,
        isPluginActionInFlight: () => false,
        pluginActionApproval: { approvalId: null, approvalPending: false, serverId: null, approvalSummary: null },
        pluginProjectionById: {},
        pluginProjectionV2: null,
        pluginTruthSettled: pluginSettingsState.pluginTruthSettled,
        readOnlySnapshotNotice: pluginSettingsState.failed ? { reason: 'projectionUnavailable' }
            : pluginSettingsState.refreshing ? { reason: 'refreshing' } : null,
        refreshPluginTruth: vi.fn(),
        registryDiagnostics: [],
        runInstalledPluginAction: vi.fn(),
        selectedServerIdentityId: pluginSettingsState.machineHome,
    }),
}));

afterEach(() => {
    standardCleanup();
    pluginSettingsState.pluginTruthSettled = true;
    pluginSettingsState.refreshing = false;
    pluginSettingsState.machineHome = null;
    pluginSettingsState.failed = false;
    accountAvailabilityReader.readCurrentSettingsDeclaration.mockReturnValue({
        kind: 'unavailable',
        code: 'account_availability_not_loaded',
    });
});

describe('PluginDetailScreen Account hosting reachability', () => {
    it('keeps the cold Plugin page covered until its detail draws, then lets warm loading stay in-shell', async () => {
        const launch = startTestLaunchCurtain();
        const tree = (key: string) => <><PluginDetailScreen key={key} pluginId={PLUGIN_ID} /><CurtainProbe /></>;
        pluginSettingsState.pluginTruthSettled = false;
        pluginSettingsState.refreshing = true;
        const screen = await renderScreen(tree('cold'));
        const curtain = () => screen.root.findByType('CurtainProbe').props.state;
        try {
            expect(screen.findAllByType('Redirect')).toHaveLength(0);
            expect(screen.findAllByType('PaneLoadingFallback')).toHaveLength(1);
            launch.releaseShell();
            await launch.paint();
            expect(curtain()).toBe('up');

            accountAvailabilityReader.readCurrentSettingsDeclaration.mockReturnValue({
                kind: 'available', availabilityCursor: 7, declaration,
            } as never);
            pluginSettingsState.pluginTruthSettled = true;
            await screen.update(tree('ready'));
            expect(screen.findByTestId(`settings.plugins.detail.${PLUGIN_ID}.accountRelease`)).not.toBeNull();
            expect(screen.findAllByType('PaneLoadingFallback')).toHaveLength(0);
            await launch.paint();
            expect(curtain()).toBe('leaving');

            await act(async () => { launch.finish(); });
            accountAvailabilityReader.readCurrentSettingsDeclaration.mockReturnValue({
                kind: 'unavailable', code: 'account_availability_not_loaded',
            });
            pluginSettingsState.pluginTruthSettled = false;
            await screen.update(tree('warm'));
            expect(screen.findAllByType('PaneLoadingFallback')).toHaveLength(1);
            await launch.paint();
            expect(curtain()).toBe('gone');
        } finally {
            await screen.unmount();
            launch.dispose();
        }
    });

    it('does not claim an installation is missing when the settled machine read failed', async () => {
        pluginSettingsState.failed = true;
        const screen = await renderScreen(<PluginDetailScreen pluginId={PLUGIN_ID} />);
        expect(screen.findAllByType('PluginReadOnlySnapshotNotice')).toHaveLength(1);
        expect(screen.findByTestId(`settings.plugins.detail.${PLUGIN_ID}.notInstalled`)).toBeNull();
    });

    it.each([['srv_hosting', true], ['srv_other', false]] as const)(
        'keeps the confirmed Machine miss visible and offers hosting controls only for its Home (%s)',
        async (home, canManageHosting) => {
            pluginSettingsState.machineHome = home;
            accountAvailabilityReader.readCurrentSettingsDeclaration.mockReturnValue({
                kind: 'available', availabilityCursor: 7, declaration,
            } as never);
            function AddressedPlugin() {
                const state = usePluginSettingsScreenState();
                return <PluginDetailView pluginId={PLUGIN_ID} state={state} presentation="pane" machineQualified />;
            }
            const screen = await renderScreen(<AddressedPlugin />);
            expect(screen.findByTestId(`settings.plugins.detail.${PLUGIN_ID}.missing`)).not.toBeNull();
            expect(Boolean(screen.findByTestId(`settings.plugins.detail.${PLUGIN_ID}.accountRelease`))).toBe(canManageHosting);
        },
    );

    it('keeps the Account hosting lifecycle reachable when no machine holds the plugin', async () => {
        // The Account-hosted archive is exactly what a reader still needs to
        // inspect, disable, remove or uncache while every daemon that once
        // installed this plugin is offline or has uninstalled it.
        accountAvailabilityReader.readCurrentSettingsDeclaration.mockReturnValue({
            kind: 'available',
            availabilityCursor: 7,
            declaration,
        } as never);
        const screen = await renderScreen(<PluginDetailScreen pluginId={PLUGIN_ID} />);

        expect(screen.findAllByType('Redirect')).toHaveLength(0);
        expect(screen.findByTestId(`settings.plugins.detail.${PLUGIN_ID}.accountRelease`)?.props)
            .toMatchObject({
                pluginId: PLUGIN_ID,
                version: null,
                projection: null,
                daemon: { serverId: null, serverIdentityId: null, machineId: null },
            });
    });
});
