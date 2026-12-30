import * as React from 'react';
import { act } from 'react-test-renderer';
import { decodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { MachineUpdateMetadataRequestSchema } from '@happier-dev/protocol/machines/metadataUpdate';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { machineIsolationMetadataFieldV1, mutateMachineIsolationV1 } from '@happier-dev/protocol/machines/machineIsolationPolicyV1';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMachineFixture, renderScreen, standardCleanup, waitForTestEvent } from '@/dev/testkit';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';
import { resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';

installSettingsViewCommonModuleMocks({ storage: 'real' });
const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { loadEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
const { useMachineThisMachineSummaries } = await import('./MachineThisMachineSection');
/** The Settings cards' summaries owner, mounted alone so its commits are the ones counted. */
let summarized: ReturnType<typeof useMachineThisMachineSummaries> | null = null;
function MachineThisMachineSection(props: Parameters<typeof useMachineThisMachineSummaries>[0]) {
    summarized = useMachineThisMachineSummaries(props);
    return null;
}
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { Switch } = await import('@/components/ui/forms/Switch');
const { resolveEffectiveWindowsRemoteSessionLaunchMode } = await import('@/sync/domains/session/spawn/windowsRemoteSessionLaunchMode');
const { MachineWindowsLaunchSection } = await import('../windows/MachineWindowsLaunchSection');
const { MachineTerminalSettingsSection } = await import('../terminal/MachineTerminalSettingsSection');
const { MachineComputerUseSection } = await import('../computer/MachineComputerUseSection');
const { MachineInstallablesSection } = await import('../installables/MachineInstallablesSection');
const { MachineRolesSection } = await import('../security/MachineRolesSection');
const { MachineIsolationPage } = await import('../security/isolation/MachineIsolationPage');
const { MachineIsolationPageView } = await import('../security/isolation/MachineIsolationPageView');
const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
const { Modal } = await import('@/modal');
const { t } = await import('@/text');
const { MachineToolRow } = await import('../installables/MachineToolRow');
const { SegmentedChoiceItem } = await import('@/components/ui/lists/SegmentedChoiceItem');
const { getInstallablesRegistryEntries } = await import('@/capabilities/installablesRegistry');
const { holdSettingWrite } = await import('@/sync/store/settingsPreview');
const { buildMachineTerminalSettingsPatch } = await import('@/sync/domains/settings/terminalSettings');
const { Item } = await import('@/components/ui/lists/Item');
const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
const { HappierSwitchNative } = await import('@happier-dev/plugin-ui/presentation');

afterEach(async () => { standardCleanup(); await account.reset(); });

describe('Machine settings subscriptions', () => {
    it.each([
        { control: 'Windows launch', actionId: 'machines.metadata.update' },
        { control: 'terminal', actionId: 'settings.set' },
        { control: 'roles', actionId: 'machines.roles.set' },
    ] as const)('explains the $control refusal and keeps the previous setting', async ({ control, actionId }) => {
        const machine = createHydratedPlainMachineFixture({ id: 'shop', accountId: 'account-a', machine: {
            isShared: false, active: true, activeAt: Date.now(), metadata: { ...createMachineFixture().metadata!, platform: 'win32' },
        } });
        await account.restore({ currentAccount: true, machines: [machine], settings: {
            actionsSettingsV1: { v: 1, actions: { [actionId]: { enabled: false } } },
        } });
        const serverId = account.serverId;
        const screen = await renderScreen(control === 'Windows launch'
            ? <MachineWindowsLaunchSection serverId={serverId} machine={machine} windowsTerminalAvailable />
            : control === 'terminal'
                ? <MachineTerminalSettingsSection serverId={serverId} machineId={machine.id} tmuxAvailable />
                : <MachineRolesSection serverId={serverId} machine={machine} machineName="shop" online />);
        try {
            await act(async () => { await resolveServerCredentialAccountScope(serverId); });
            const findControl = () => {
                const row = screen.findAllByType(Item).find(node => control === 'roles'
                    ? node.props.testID === 'machine-roles-row-sessions'
                    : node.props.title === t(control === 'Windows launch' ? 'machine.windows.remoteSessionModeOverrideTitle' : 'machine.tmux.overrideTitle'));
                return (row?.props.rightElement as React.ReactElement<{
                    value: boolean; onValueChange: (value: boolean) => void | Promise<void>;
                }> | undefined)?.props;
            };
            const value = control === 'roles';
            expect(findControl()?.value).toBe(value);
            await act(async () => { await findControl()?.onValueChange(!value); });
            await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledWith(expect.any(String), t('actionConfirmations.turnedOffUnnamedMessage')));
            expect(findControl()?.value).toBe(value);
        } finally { await screen.unmount(); }
    });

    it('waits for an available Windows launch mode before writing a Machine override', async () => {
        const machine = createHydratedPlainMachineFixture({ id: 'windows-shop', accountId: 'account-a', machine: {
            isShared: false, active: true, activeAt: Date.now(),
            metadata: { ...createMachineFixture().metadata!, platform: 'win32' },
        } });
        const inheritedMode = 'windows_terminal';
        const writes: unknown[] = [];
        await account.restore({ currentAccount: true, machines: [machine],
            settings: { sessionWindowsRemoteSessionLaunchMode: inheritedMode },
            waivedActions: ['machines.metadata.update'],
            captureSocket: socket => {
                const emitWithAck = socket.emitWithAck.bind(socket);
                socket.emitWithAck = async (event, ...args) => {
                    if (event !== 'machine-update-metadata') return emitWithAck(event, ...args);
                    const request = MachineUpdateMetadataRequestSchema.parse(args[0]);
                    writes.push(decodePlainMachineStoredContent(request.metadata));
                    return { result: 'success', version: request.expectedVersion + 1, metadata: request.metadata };
                };
            },
        });
        const screen = await renderScreen(<MachineWindowsLaunchSection
            serverId={account.serverId} machine={machine} windowsTerminalAvailable={false}
        />);
        const overrideSwitch = () => {
            const row = screen.findAllByType(Item).find(node => node.props.title === t('machine.windows.remoteSessionModeOverrideTitle'))!;
            return (row.props.rightElement as React.ReactElement<React.ComponentProps<typeof Switch>>).props;
        };
        try {
            await act(async () => { await resolveServerCredentialAccountScope(account.serverId); });
            expect(overrideSwitch().value).toBe(false);
            await act(async () => { await overrideSwitch().onValueChange?.(true); });
            expect(writes).toEqual([]);
            expect(overrideSwitch().value).toBe(false);
            const [menu] = screen.findAllByType(DropdownMenu);
            expect(menu?.props.open).toBe(true);
            expect(menu.props.items.find((item: { id: string }) => item.id === inheritedMode)?.disabled).toBe(true);
            await act(async () => { menu.props.onOpenChange(false); menu.props.onSelect('console'); });
            await vi.waitFor(() => {
                expect(writes).toEqual([expect.objectContaining({ windowsRemoteSessionLaunchMode: 'console' })]);
                const { machines, settings } = storage.getState();
                expect(resolveEffectiveWindowsRemoteSessionLaunchMode({
                    machineMetadata: machines[machine.id]?.metadata, settings,
                }).mode).toBe('console');
            });
        } finally { await screen.unmount(); }
    });

    it('explains the Account’s Computer default-provider refusal without changing the setting', async () => {
        const machine = createMachineFixture({ id: 'computer-preferences', isShared: false, active: true });
        const preferences = { enabledProviders: ['cua', 'agent-desktop'] as const, defaultProvider: 'cua' as const };
        await account.restore({ currentAccount: true, machines: [machine], settings: {
            actionsSettingsV1: { v: 1, actions: { 'settings.set': { enabled: false } } },
            computerUseByMachineId: { [machine.id]: { ...preferences, enabledProviders: [...preferences.enabledProviders] } },
        } });
        const screen = await renderScreen(<MachineComputerUseSection serverId={account.serverId}
            machineId={machine.id} machineName="Computer Preferences" online={false} />);
        try {
            await act(async () => { await resolveServerCredentialAccountScope(account.serverId); });
            vi.mocked(Modal.alert).mockClear();
            await screen.pressByTestIdAsync('machine-computer-use-provider-agent-desktop.makeDefault');
            await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledWith(t('computerUse.providers.saveFailed'),
                t('actionConfirmations.turnedOffUnnamedMessage'), expect.arrayContaining([
                    expect.objectContaining({ text: t('approvals.technicalDetails') }),
                ])));
            expect(storage.getState().settings.computerUseByMachineId[machine.id]?.defaultProvider).toBe('cua');
        } finally { await screen.unmount(); }
    });

    it.each([
        { intent: 'auto-install policy', actionId: 'settings.set' },
        { intent: 'check again', actionId: 'machines.capabilities.detect' },
    ] as const)('explains a refused Tools $intent', async ({ intent, actionId }) => {
        const machine = createMachineFixture({ id: 'tools', isShared: false, active: true, activeAt: Date.now(), presenceProtocolVersion: 1 });
        const tool = getInstallablesRegistryEntries().find(entry => entry.canInstall && entry.enabledWhen())!;
        const scope = await account.restore({ currentAccount: true, machines: [machine], settings: {
            actionsSettingsV1: { v: 1, actions: { [actionId]: { enabled: false } } },
            installablesPolicyByMachineId: { [machine.id]: { [tool.key]: { autoInstallWhenNeeded: false } } },
        } });
        if (intent === 'check again') await publishMachineInventoryForTest(scope, [machine]);
        const screen = await renderScreen(<ListPresentationProvider value="page">
            <MachineInstallablesSection
                serverId={account.serverId} machineId={machine.id} machineSentenceName="Tools Machine" canManage />
        </ListPresentationProvider>);
        try {
            await act(async () => { await resolveServerCredentialAccountScope(account.serverId); });
            vi.mocked(Modal.alert).mockClear();
            if (intent === 'check again') {
                await vi.waitFor(() => expect(screen.findByTestId('machine-tools-check-again')).not.toBeNull());
                await screen.pressByTestIdAsync('machine-tools-check-again');
            } else {
                const toolId = `machine-tool-${tool.key}`;
                await screen.pressByTestIdAsync(toolId);
                await screen.pressByTestIdAsync(`${toolId}.autoInstall`);
            }
            await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledWith(expect.any(String), t('actionConfirmations.turnedOffUnnamedMessage')));
            if (intent === 'auto-install policy') {
                expect(storage.getState().settings.installablesPolicyByMachineId[machine.id]?.[tool.key]?.autoInstallWhenNeeded).toBe(false);
            }
        } finally { await screen.unmount(); }
    });

    it('explains a refused Isolation change and preserves the saved policy', async () => {
        const machine = createMachineFixture({ id: 'isolation', isShared: false });
        const successor = createMachineFixture({ id: 'other-isolation', isShared: false });
        await account.restore({ currentAccount: true, machines: [machine, successor], settings: {
            actionsSettingsV1: { v: 1, actions: { 'machines.isolation.set': { enabled: false } } },
        } });
        const screen = await renderScreen(<MachineIsolationPage serverId={account.serverId}
            machine={machine} machineName="Isolation Machine" online />);
        try {
            await act(async () => { await resolveServerCredentialAccountScope(account.serverId); });
            await screen.pressByTestIdAsync('machine-isolation-native');
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('actionConfirmations.turnedOffUnnamedMessage')));
            expect(storage.getState().machines[machine.id]?.metadata?.isolationPolicyV1).toEqual(machine.metadata?.isolationPolicyV1);
            await screen.update(<MachineIsolationPage serverId={account.serverId}
                machine={successor} machineName="Other Machine" online />);
            expect(screen.findByTestId('machine-isolation-save-failure')).toBeNull();
        } finally { await screen.unmount(); }
    });

    it.each(['policy', 'unrelated metadata'] as const)('retries an Isolation save after a newer change to %s', async change => {
        const defaultPolicy = machineIsolationMetadataFieldV1.defaultValue();
        const originalPolicy: typeof defaultPolicy = { ...defaultPolicy, agentNativeSandboxEnabled: true };
        const remotePolicy = { ...originalPolicy, configuredSandboxes: {
            remote: { provisioner: { pluginId: 'happier.machine.docker-sandboxes', localId: 'docker-sandboxes' }, presetId: 'remote-preset' },
        } };
        const machine = createMachineFixture({ id: 'isolation-retry', isShared: false, activeAt: Date.now() });
        let metadata = { ...machine.metadata!, isolationPolicyV1: originalPolicy };
        let metadataVersion = 1;
        let unavailable = true;
        const attempts = installSessionActionRpcBoundary(request => {
            if (!request.method.endsWith(RPC_METHODS.MACHINES_ISOLATION_SET)) throw new Error('Unexpected Machine RPC');
            const { machineId: _machineId, serverId: _serverId, ...mutation } = request.params as Record<string, unknown>;
            return mutateMachineIsolationV1(mutation, {
                read: async () => unavailable ? { status: 'unavailable' } : { status: 'ready', metadata, metadataVersion },
                compareAndSwap: async input => {
                    expect(input.expectedMetadataVersion).toBe(metadataVersion);
                    metadata = { ...metadata, ...input.metadata };
                    return { status: 'applied', metadata, metadataVersion: ++metadataVersion };
                },
            }, { validateConfiguredSandboxes: async () => 'valid' });
        });
        const row = () => ({ ...machine, metadata, metadataVersion });
        await account.restore({ currentAccount: true, machines: [row()] });
        const page = () => <MachineIsolationPage serverId={account.serverId} machine={row()} machineName="Isolation Machine" online />;
        const screen = await renderScreen(page());
        const failure = () => screen.findAllByType(SurfaceStateCard).find(card => card.props.testID === 'machine-isolation-save-failure');
        try {
            await act(async () => { await resolveServerCredentialAccountScope(account.serverId); });
            await screen.pressByTestIdAsync('machine-isolation-native');
            await vi.waitFor(() => expect(failure()?.props.diagnosticCode).toBe('unavailable'));
            expect(attempts).toHaveLength(1);
            unavailable = false;
            metadata = { ...metadata, displayName: 'Renamed elsewhere',
                isolationPolicyV1: change === 'policy' ? defaultPolicy : originalPolicy };
            metadataVersion = 2;
            await screen.update(page());
            if (change === 'policy') {
                metadata = { ...metadata, isolationPolicyV1: remotePolicy };
                metadataVersion = 3;
            }
            await act(async () => { failure()!.props.action.onPress(); });
            if (change === 'policy') {
                await vi.waitFor(() => expect(failure()?.props.title).toBe(t('machineDetailPage.isolation.changed')));
                expect(failure()?.props.action).toBeUndefined();
                expect(metadata.isolationPolicyV1).toEqual(remotePolicy);
                expect(screen.findByType(MachineIsolationPageView).props.policy).toEqual(remotePolicy);
            } else {
                await vi.waitFor(() => expect(metadata.isolationPolicyV1.agentNativeSandboxEnabled).toBe(false));
                expect(metadata.displayName).toBe('Renamed elsewhere');
                expect(failure()).toBeUndefined();
            }
            expect(attempts.map(({ params }) => params)).toEqual([
                expect.objectContaining({ expectedMetadataVersion: 1, expectedPolicy: originalPolicy }),
                expect.objectContaining({ expectedMetadataVersion: 1, expectedPolicy: originalPolicy }),
            ]);
        } finally { await screen.unmount(); }
    });

    it.each(['summary', 'terminal', 'computer', 'installables'] as const)('%s ignores sibling Machine overrides and presents selected changes', async kind => {
        const machine = createMachineFixture({ active: false });
        const tool = getInstallablesRegistryEntries().find(entry => entry.canInstall && entry.enabledWhen())!;
        await account.restore({ machines: [machine], settings: {
            sessionTerminalHost: 'none', sessionUseTmux: false,
            sessionTerminalHostByMachineId: { [machine.id]: 'zellij' },
            computerUseByMachineId: { [machine.id]: { enabledProviders: ['cua'], defaultProvider: 'cua' } },
            installablesPolicyByMachineId: { [machine.id]: { [tool.key]: { autoUpdateMode: 'off' } } },
        } });
        expect(storage.getState().settings.sessionTerminalHostByMachineId[machine.id]).toBe('zellij');
        let commits = 0;
        const screen = await renderScreen(<React.Profiler id={kind} onRender={() => { commits++; }}>
            {kind === 'summary' ? <MachineThisMachineSection serverId={account.serverId} machine={machine} />
                : kind === 'terminal' ? <MachineTerminalSettingsSection serverId={account.serverId} machineId={machine.id} tmuxAvailable />
                    : kind === 'computer' ? <MachineComputerUseSection serverId={account.serverId} machineId={machine.id} machineName="devbox" online={false} />
                        : <MachineInstallablesSection serverId={account.serverId} machineId={machine.id} machineSentenceName="devbox" />}
        </React.Profiler>);
        // Settle the mounted readers' shared credential lookup before measuring settings publications.
        await act(async () => { await resolveServerCredentialAccountScope(account.serverId); });
        if (kind === 'terminal' || kind === 'computer') {
            // The Switch defers its first mount; measure publications after the control is present.
            await waitForTestEvent(screen.subscribe, () => screen.findAllByType(HappierSwitchNative).length, count => count > 0);
        }
        commits = 0;
        const initialHomeView = loadEffectiveHomeViewState();
        for (let index = 0; index < 3; index++) {
            await act(async () => {
                const settings = storage.getState().settings;
                storage.getState().applySettingsLocal({
                    sessionTerminalHostByMachineId: { ...settings.sessionTerminalHostByMachineId, [`sibling-${index}`]: 'herdr' },
                    sessionTmuxByMachineId: { ...settings.sessionTmuxByMachineId,
                        [`sibling-${index}`]: { useTmux: true, sessionName: 'other', isolated: false, tmpDir: null } },
                    computerUseByMachineId: { ...settings.computerUseByMachineId,
                        [`sibling-${index}`]: { enabledProviders: ['agent-desktop'], defaultProvider: 'agent-desktop' } },
                    installablesPolicyByMachineId: { ...settings.installablesPolicyByMachineId,
                        [`sibling-${index}`]: { [tool.key]: { autoUpdateMode: 'auto' } } },
                });
            });
        }
        expect(loadEffectiveHomeViewState()).toBe(initialHomeView);
        expect(commits).toBe(0);
        await act(async () => {
            const settings = storage.getState().settings;
            storage.getState().applySettingsLocal(kind === 'computer' || kind === 'summary'
                ? { computerUseByMachineId: { ...settings.computerUseByMachineId,
                    [machine.id]: { enabledProviders: ['cua', 'agent-desktop'], defaultProvider: 'cua' } } }
                : kind === 'installables'
                    ? { installablesPolicyByMachineId: { ...settings.installablesPolicyByMachineId,
                        [machine.id]: { [tool.key]: { autoUpdateMode: 'auto' } } } }
                    : { sessionTerminalHostByMachineId: { ...settings.sessionTerminalHostByMachineId, [machine.id]: 'herdr' } });
        });
        expect(commits).toBe(1);
        if (kind === 'summary') expect(summarized?.summaries.computer).toBe(t('computerUse.providers.summaryPair', { first: 'Cua', second: 'Agent Desktop' }));
        if (kind === 'terminal') {
            expect(screen.findAllByType(SegmentedChoiceItem)[0]?.props.value).toBe('herdr');
            let release!: () => void;
            await act(async () => { release = holdSettingWrite({ anchor: 'machines.terminal.host' }, { host: 'tmux' },
                settings => buildMachineTerminalSettingsPatch({ settings, machineId: machine.id, host: 'tmux' })); });
            expect(screen.findAllByType(SegmentedChoiceItem)[0]?.props.value).toBe('tmux');
            await act(async () => { release(); });
            expect(screen.findAllByType(SegmentedChoiceItem)[0]?.props.value).toBe('herdr');
            await act(async () => {
                const { [machine.id]: _selected, ...siblings } = storage.getState().settings.sessionTerminalHostByMachineId;
                storage.getState().applySettingsLocal({ sessionTerminalHostByMachineId: siblings,
                    sessionTerminalHost: 'legacy', sessionUseTmux: true });
            });
            expect(screen.findAllByType(Item).find(node => node.props.testID === 'machine-terminal-effective-host')?.props.subtitle).toBe('tmux');
        }
        if (kind === 'computer') {
            expect(screen.findAllByType(HappierSwitchNative).find(node => node.props.testID === 'machine-computer-use-provider-agent-desktop.switch')?.props.value).toBe(true);
            // Changing the default replaces the newly-default row's Switch with the Default label.
            await act(async () => {
                const settings = storage.getState().settings;
                storage.getState().applySettingsLocal({ computerUseByMachineId: { ...settings.computerUseByMachineId,
                    [machine.id]: { enabledProviders: ['cua', 'agent-desktop'], defaultProvider: 'agent-desktop' } } });
            });
            expect(screen.findByTestId('machine-computer-use-provider-agent-desktop.default')).not.toBeNull();
            expect(screen.findByTestId('machine-computer-use-provider-cua.switch')).not.toBeNull();
        }
        if (kind === 'installables') expect(screen.findAllByType(MachineToolRow).find(node => node.props.entry.key === tool.key)?.props.policy.autoUpdateMode).toBe('auto');
    });

    it.each(['summary', 'windows'] as const)('%s ignores unrelated preferences and commits once for a consumed key', async kind => {
        const base = createMachineFixture({ metadata: { ...createMachineFixture().metadata!, platform: 'win32' } });
        const machine = createHydratedPlainMachineFixture({ id: base.id, accountId: 'account-a', machine: base });
        await account.restore({ waivedActions: ['settings.set'], machines: [machine], settings: {
            sessionTerminalHost: 'none', sessionUseTmux: false, sessionWindowsRemoteSessionLaunchMode: 'hidden',
        } });
        let commits = 0;
        const screen = await renderScreen(<React.Profiler id={kind} onRender={() => { commits++; }}>
            {kind === 'summary'
                ? <MachineThisMachineSection serverId={account.serverId} machine={machine} />
                : <MachineWindowsLaunchSection serverId={account.serverId} machine={machine} windowsTerminalAvailable />}
        </React.Profiler>);
        // Settle the mounted readers' shared credential lookup before measuring settings publications.
        await act(async () => { await resolveServerCredentialAccountScope(account.serverId); });
        if (kind === 'windows') {
            // The Switch defers its first mount; measure publications after the control is present.
            await waitForTestEvent(screen.subscribe, () => screen.findAllByType(HappierSwitchNative).length, count => count > 0);
        }
        commits = 0;
        await act(async () => { storage.setState({ settings: { ...storage.getState().settings, analyticsOptOut: !storage.getState().settings.analyticsOptOut } }); });
        expect(commits).toBe(0);
        await act(async () => { storage.setState({ settings: { ...storage.getState().settings,
            ...(kind === 'summary'
                ? { computerUseByMachineId: { [machine.id]: { enabledProviders: ['cua' as const], defaultProvider: 'cua' as const } } }
                : { sessionWindowsRemoteSessionLaunchMode: 'console' as const }),
        } }); });
        expect(commits).toBe(1);
        if (kind === 'summary') expect(summarized?.summaries.computer).toBe('Cua');
    });
});
