import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GH_DEP_ID, INSTALLABLE_KEYS } from '@happier-dev/protocol/installables';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { flushHookEffects, renderSettingsView } from '@/dev/testkit';
import {
    createProviderSettingsAccountHarness,
    createProviderSettingsHarness,
    installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';
import type { InstallableDepDataLike, InstallableRegistryEntry } from '@/capabilities/installablesRegistry';
import { installMachineComponentCommonModuleMocks } from '../machineComponentTestHelpers';
import type { MachineToolRowProps } from './MachineToolRow';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installMachineComponentCommonModuleMocks({
    icons: () => ({ Ionicons: 'Ionicons' }),
    modal: async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: { alert: vi.fn() } }).module,
    reactNative: async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({ ActivityIndicator: 'ActivityIndicator' }),
    text: async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key: string) => key }),
    unistyles: async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock({ theme: { colors: { textSecondary: '#999999' } } }),
});

const rpc = createProviderSettingsHarness();
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();

const entry = {
    key: 'tool',
    capabilityId: 'dep.tool',
    canInstall: true,
    title: 'Tool',
    subtitle: null,
    experimental: false,
    iconName: 'terminal',
    setupUrl: null,
    installLabels: { install: 'install', update: 'update', reinstall: 'reinstall-label' },
} as unknown as InstallableRegistryEntry;

const dep = (fields: Partial<InstallableDepDataLike>): InstallableDepDataLike => ({
    installed: true,
    installedVersion: '1.0.0',
    sourceKind: 'managed',
    lastInstallLogPath: null,
    lastBackgroundUpdateCheckAtMs: null,
    ...fields,
});

async function renderRow(props: Partial<MachineToolRowProps>) {
    const { MachineToolRow } = await import('./MachineToolRow');
    const onPolicyChange = vi.fn();
    const screen = await renderSettingsView(
        <MachineToolRow
            entry={entry}
            machineId="machine-1"
            serverId="server-1"
            canManage
            status={null}
            capabilitiesStatus="loaded"
            policy={{ autoInstallWhenNeeded: false, autoUpdateMode: 'notify' }}
            autoUpdateModeOptions={[{ id: 'off', label: 'off' }, { id: 'notify', label: 'notify' }, { id: 'auto', label: 'auto' }]}
            onPolicyChange={onPolicyChange}
            refreshStatus={() => {}}
            showDivider={false}
            {...props}
        />,
    );
    return { screen, onPolicyChange };
}

await import('./MachineToolRow');

describe('MachineToolRow', () => {
    afterEach(() => flushHookEffects({ cycles: 1 }));

    it('keeps a tool to one row until opened, and its policy stays reachable and writable once open', async () => {
        const { screen, onPolicyChange } = await renderRow({ status: dep({ installed: false, installedVersion: null }) });
        expect(screen.findRowByTitle('common.install')).not.toBeNull();
        expect(screen.findRowByTitle('machineDetailPage.toolsPage.autoInstallTitle')).toBeNull();
        expect(screen.findRowByTitle('machineDetailPage.toolsPage.autoUpdateTitle')).toBeNull();

        await act(async () => { screen.pressRow('machine-tool-tool'); });
        await vi.waitFor(() => expect(screen.findRowByTitle('machineDetailPage.toolsPage.autoUpdateTitle')).not.toBeNull());
        await act(async () => { screen.pressRowByTitle('machineDetailPage.toolsPage.autoInstallTitle'); });
        expect(onPolicyChange).toHaveBeenCalledWith('tool', { autoInstallWhenNeeded: true });
        await screen.unmount();
    });

    it.each([
        { installed: false, installedVersion: null },
        { installed: true, latestVersionCheck: { ok: true, latestVersion: '1.0.0', label: 'latest' } as const },
        { installed: true, latestVersionCheck: { ok: true, latestVersion: '2.0.0', label: 'latest' } as const },
    ])('offers Azure setup without managed install controls (%j)', async fields => {
        const { getInstallablesRegistryEntries } = await import('@/capabilities/installablesRegistry');
        const azure = getInstallablesRegistryEntries().find(entry => entry.key === 'az')!;
        const { screen } = await renderRow({ entry: azure, status: dep(fields) });
        try {
            await act(async () => { screen.pressRow('machine-tool-az'); });
            expect(screen.findRow('machine-tool-az.setupGuide')).not.toBeNull();
            expect(screen.findRow('machine-tool-az.action')).toBeNull();
            expect(screen.findRow('machine-tool-az.autoInstall')).toBeNull();
            expect(screen.findRow('machine-tool-az.reinstall')).toBeNull();
            expect(screen.findRowByTitle('machineDetailPage.toolsPage.autoUpdateTitle')).toBeNull();
        } finally {
            await screen.unmount();
        }
    });

    it('offers Update only when a newer version is out, and Reinstall only from the open row', async () => {
        const outdated = await renderRow({ status: dep({ latestVersionCheck: { ok: true, latestVersion: '2.0.0', label: 'latest' } }) });
        expect(outdated.screen.findRowByTitle('common.update')).not.toBeNull();
        await outdated.screen.unmount();

        const current = await renderRow({ status: dep({ latestVersionCheck: { ok: true, latestVersion: '1.0.0', label: 'latest' } }) });
        expect(current.screen.findRowByTitle('common.update')).toBeNull();
        expect(current.screen.findRowByTitle('reinstall-label')).toBeNull();
        await act(async () => { current.screen.pressRow('machine-tool-tool'); });
        await vi.waitFor(() => expect(current.screen.findRowByTitle('reinstall-label')).not.toBeNull());
        await current.screen.unmount();
    });

    it.each([false, true])('offers installation only when the exact first-party runtime is absent (installed: %s)', async (installed) => {
        const { getInstallablesRegistryEntries } = await import('@/capabilities/installablesRegistry');
        const runtime = getInstallablesRegistryEntries().find(entry => entry.key === INSTALLABLE_KEYS.IROH_NATIVE);
        if (!runtime) throw new Error('Expected the Iroh runtime in the installables registry');
        const { screen } = await renderRow({ entry: runtime, status: dep({
            installed, installedVersion: installed ? '1.0.0' : null, sourceKind: 'first_party_runtime',
        }) });
        const row = `machine-tool-${runtime.key}`;
        try {
            await act(async () => { screen.pressRow(row); });
            expect(screen.findRow(`${row}.reinstall`)).toBeNull();
            expect(Boolean(screen.findRow(`${row}.action`))).toBe(!installed);
        } finally {
            await screen.unmount();
        }
    });

    it.each(['1.0.0', '2.0.0'])('keeps the selected system GitHub CLI visible when latest is %s', async (latestVersion) => {
        const ghEntry = { ...entry, key: 'gh', capabilityId: 'dep.gh' as const, title: 'GitHub CLI' };
        const releaseSource = { resolvedSource: 'system' as const };
        const { screen } = await renderRow({ entry: ghEntry, status: dep({
            ...releaseSource,
            sourceKind: 'github_release_binary',
            latestVersionCheck: { ok: true, latestVersion, label: 'latest' },
        }) });
        try {
            await act(async () => { screen.pressRow('machine-tool-gh'); });
            expect(screen.findRowByTitle('machineDetailPage.toolsPage.autoUpdateTitle')).not.toBeNull();
            expect(screen.findRowByTitle('GitHub CLI')).not.toBeNull();
            expect(screen.findRowByTitle('common.update')).toBeNull();
            expect(screen.findRowByTitle('reinstall-label')).toBeNull();
        } finally {
            await screen.unmount();
        }
    });

    it('shows the refreshed installed version after updating managed GitHub CLI', async () => {
        const { MachineInstallablesSection } = await import('./MachineInstallablesSection');
        const machine = rpc.state.machines[0]!;
        const { serverId } = await account.restore({
            machines: rpc.state.machines, currentAccount: true, waivedActions: ['machines.capabilities.install'],
        });
        const publishVersion = (installedVersion: string) => rpc.setResponse(RPC_METHODS.CAPABILITIES_DETECT, {
            protocolVersion: 1,
            results: { [GH_DEP_ID]: { ok: true, checkedAt: Date.now(), data: dep({
                resolvedSource: 'managed', installedVersion,
                sourceKind: 'github_release_binary',
                latestVersionCheck: { ok: true, latestVersion: '2.0.0', label: 'latest' },
            }) } },
        });
        publishVersion('1.0.0');
        const invoke = vi.fn(async () => {
            publishVersion('2.0.0');
            return { ok: true, result: {} };
        });
        rpc.intercept(RPC_METHODS.CAPABILITIES_INVOKE, invoke);
        const screen = await renderSettingsView(
            <MachineInstallablesSection machineId={machine.id} serverId={serverId} machineSentenceName="Test Machine" />,
        );
        try {
            await vi.waitFor(() => {
                expect(screen.findRow('machine-tool-gh')?.props.titleAccessory?.props.children).toBe('1.0.0');
                expect(screen.findRow('machine-tool-gh.action')).not.toBeNull();
            });
            await act(async () => { screen.pressRow('machine-tool-gh.action'); });
            await vi.waitFor(() => {
                expect(screen.findRow('machine-tool-gh')?.props.titleAccessory?.props.children).toBe('2.0.0');
                expect(screen.findRow('machine-tool-gh.action')).toBeNull();
            });
            expect(invoke).toHaveBeenCalledOnce();
            expect(invoke).toHaveBeenCalledWith(
                expect.objectContaining({ payload: { id: GH_DEP_ID, method: 'upgrade' } }),
                expect.any(Function),
            );
        } finally {
            await screen.unmount();
            await account.reset();
            rpc.reset();
        }
    });

    it('offers no install while the machine cannot answer', async () => {
        const { screen } = await renderRow({ status: dep({ installed: false, installedVersion: null }), capabilitiesStatus: 'idle' });
        expect(screen.findRowByTitle('common.install')).toBeNull();
        await screen.unmount();
    });

    it('hides install and policy controls when the viewer cannot manage the machine', async () => {
        const { screen, onPolicyChange } = await renderRow({
            status: dep({ installed: false, installedVersion: null }),
            canManage: false,
        });
        expect(screen.findRowByTitle('common.install')).toBeNull();
        await act(async () => { screen.pressRow('machine-tool-tool'); });
        await vi.waitFor(() => expect(screen.findRowByTitle('machineDetailPage.toolsPage.autoInstallTitle')).not.toBeNull());
        await act(async () => { screen.pressRowByTitle('machineDetailPage.toolsPage.autoInstallTitle'); });
        expect(onPolicyChange).not.toHaveBeenCalled();
        await screen.unmount();
    });
});
