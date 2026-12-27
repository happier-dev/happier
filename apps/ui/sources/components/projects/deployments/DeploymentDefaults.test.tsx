import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { act, createMachineFixture, renderHook, renderSettingsView, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { settingsParse } from '@/sync/domains/settings/settings';
import { storage } from '@/sync/domains/state/storage';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { Modal } from '@/modal';
import type { presentActionInputForm } from '@/components/plugins/actions/presentActionInputForm';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { SETTINGS_PAGE_CATALOG } = await import('@/components/settings/catalog/pageCatalog');
const { SETTINGS_PAGE_DECLARATIONS } = await import('@/components/settings/catalog/settingsPageDeclarations');
const { FieldValueItem } = await import('@/components/ui/forms/FieldValueItem');
const { SessionMachineField } = await import('@/components/sessions/new/placement/SessionPlacementChips');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { t } = await import('@/text');
const { Item } = await import('@/components/ui/lists/Item');
const { IconButton } = await import('@/components/ui/buttons/IconButton');
const original = storage.getState();
afterEach(() => { standardCleanup(); storage.setState(original, true); router.resetParams(); vi.unstubAllGlobals(); });

it('reads an off-focus Home’s runner preference for deployments instead of the focused Home’s choice', async () => {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { useMountedActionExecution } = await import('@/components/approvals/useMountedActionExecution');
    const { DeploySuggestionRunnerSetting } = await import('@/components/settings/deployments/DeploySuggestionRunnerSetting');
    const { LlmTaskRunnerPicker } = await import('@/components/settings/llmTasks/LlmTaskRunnerPicker');
    const desired = { v: 1, mode: 'auto', permissionMode: 'read_only' } as const;
    const home = await createSecretSettingsTestHarness({ mode: 'plain', settings: settingsParse({ deploySuggestionRunnerV1: desired }) });
    const scope = (await captureLazyActionAccountContext(home.scope.serverId));
    storage.setState({ settingsScope: null, settingsVersion: null, settings: settingsParse({ deploySuggestionRunnerV1: null }) });
    function Harness() {
        const execution = useMountedActionExecution(scope.accountLifetime.scope);
        return <DeploySuggestionRunnerSetting serverId={scope.serverId} execution={execution} testIDPrefix="off-focus-runner" />;
    }
    const screen = await renderSettingsView(<InjectedAuthProvider credentials={home.credentials}><Harness /></InjectedAuthProvider>);
    try {
        await vi.waitFor(() => expect(screen.findAllByType(LlmTaskRunnerPicker)[0]?.props.value).toEqual(desired));
    } finally { await screen.unmount(); scope.dispose(); await home.dispose(); }
});

it('selects an online owned remote Machine on the Settings Home when no local daemon Machine is available', async () => {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { useMountedActionExecution } = await import('@/components/approvals/useMountedActionExecution');
    const { DeploySuggestionRunnerSetting } = await import('@/components/settings/deployments/DeploySuggestionRunnerSetting');
    const { LlmTaskRunnerPicker } = await import('@/components/settings/llmTasks/LlmTaskRunnerPicker');
    const home = await createSecretSettingsTestHarness({ mode: 'plain', settings: settingsParse({ deploySuggestionRunnerV1: null }) });
    const scope = (await captureLazyActionAccountContext(home.scope.serverId));
    // The Home's own machine list is what the setting reads; its inventory owner publishes it.
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    await publishMachineInventoryForTest(scope.accountLifetime.scope, [createMachineFixture({ id: 'remote-online-1',
        installationId: 'remote-installation', activeAt: Date.now() })]);
    function Harness() {
        const execution = useMountedActionExecution(scope.accountLifetime.scope);
        return <DeploySuggestionRunnerSetting serverId={scope.serverId} execution={execution} testIDPrefix="remote-runner" />;
    }
    const screen = await renderSettingsView(<InjectedAuthProvider credentials={home.credentials}><Harness /></InjectedAuthProvider>);
    try {
        await vi.waitFor(() => expect(screen.findAllByType(LlmTaskRunnerPicker)[0]?.props.machineId).toBe('remote-online-1'));
    } finally { await screen.unmount(); scope.dispose(); await home.dispose(); }
});

it('retries the off-focus Account Settings read while the suggestion runner stays mounted', async () => {
    const { serveAccountHomes } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const { WorkspaceRouteBody: AccountDefaults } = await import('@/app/(app)/settings/deployments');
    const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
    const { LlmTaskRunnerPicker } = await import('@/components/settings/llmTasks/LlmTaskRunnerPicker');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const runner = { v: 1, mode: 'auto', permissionMode: 'read_only' } as const;
    const saved = { deploymentDefaultsV1: { retainPreviousDeployments: 7 }, deploySuggestionRunnerV1: runner };
    let reads = 0;
    let settingsAvailable = false;
    const fixture = await serveAccountHomes({
        homes: [
            { key: 'target', serverUrl: 'https://deployment-defaults-retry.test', accountId: 'target-account', settings: saved },
            { key: 'focused', serverUrl: 'https://deployment-defaults-focused.test', accountId: 'focused-account' },
        ],
        route: () => undefined,
    });
    try {
        const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        const target = fixture.homes.target!;
        setRuntimeFetch(async (input, init) => {
            const url = new URL(String(input));
            if (url.origin === target.serverUrl && url.pathname === '/v2/account/settings' && (init?.method ?? 'GET') === 'GET') {
                reads++;
                if (!settingsAvailable) return Response.json({ error: 'settings_unavailable' }, { status: 403 });
            }
            return fixture.fetch(input, init);
        });
        router.spies.setParams({ serverId: target.id });
        const credentials = await TokenStorage.getCredentialsForServerUrl(fixture.homes.focused!.serverUrl);
        const screen = await renderSettingsView(<InjectedAuthProvider credentials={credentials!}><AccountDefaults /></InjectedAuthProvider>);
        const errorCard = () => screen.findAllByType(SurfaceStateCard).find(card => card.props.kind === 'error');
        const runnerChoice = () => screen.findAllByType(LlmTaskRunnerPicker)[0]?.props.value;
        await vi.waitFor(() => expect(errorCard()?.props.action).toBeDefined());
        expect(reads).toBe(1);
        expect(screen.findAllByType(LlmTaskRunnerPicker)).toHaveLength(1);
        expect(runnerChoice()).toBeUndefined();

        await act(async () => errorCard()!.props.action!.onPress());
        await vi.waitFor(() => expect(reads).toBe(2));
        expect(errorCard()?.props.action).toBeDefined();

        settingsAvailable = true;
        await act(async () => errorCard()!.props.action!.onPress());
        await vi.waitFor(() => expect(runnerChoice()).toEqual(runner));
        expect(reads).toBe(3);
        expect(errorCard()).toBeUndefined();
        expect(screen.findAllByType(FieldValueItem).find(row => row.props.testID === 'deployment-defaults.retention')?.props.value).toBe('7');
    } finally { standardCleanup(); await fixture.dispose(); }
});

describe('deployment defaults pages', () => {
    it.each(['plain', 'e2ee'] as const)('opens the searchable Account preference and saves through Settings Actions (%s)', async mode => {
        const pages = SETTINGS_PAGE_CATALOG.flatMap(root => root.children?.flatMap(group => group.children ?? []) ?? []);
        expect(pages.find(page => page.id === 'deployments')?.route).toBe('/settings/deployments');
        expect(SETTINGS_PAGE_DECLARATIONS.flatMap(page => Object.values(page.settings))
            .some(setting => setting.anchor === 'deployments.creationDefaults')).toBe(true);
        const baseline = settingsParse({ deploymentDefaultsV1: { buildMachineId: 'builder', controllerMachineId: 'controller', retainPreviousDeployments: 0 },
            actionsSettingsV1: { v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } } } });
        const account = await createSecretSettingsTestHarness({ mode, settings: baseline });
        try {
            const { WorkspaceRouteBody: AccountDefaults } = await import('@/app/(app)/settings/deployments');
            const screen = await renderSettingsView(<InjectedAuthProvider credentials={account.credentials}><AccountDefaults /></InjectedAuthProvider>);
            const retention = () => screen.findAllByType(FieldValueItem).find(row => row.props.testID === 'deployment-defaults.retention')!;
            await act(async () => { retention().props.onCommit('2'); });
            expect(account.persistedSettings.deploymentDefaultsV1.retainPreviousDeployments).toBe(0);
            await act(async () => account.replaceSettings(settingsParse({ ...baseline,
                actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } } })));
            await act(async () => { retention().props.onCommit('2'); });
            await vi.waitFor(() => expect(account.persistedSettings.deploymentDefaultsV1).toEqual({
                buildMachineId: 'builder', controllerMachineId: 'controller', retainPreviousDeployments: 2 }));
            const builder = () => screen.findAllByType(SessionMachineField).find(row => row.props.testID === 'deployment-defaults.builder')!;
            await act(async () => builder().props.defaultChoice!.onChoose());
            await vi.waitFor(() => expect(account.persistedSettings.deploymentDefaultsV1).toEqual({ controllerMachineId: 'controller', retainPreviousDeployments: 2 }));
            const select = (id: string) => screen.findAllByType(DropdownMenu).find(row => row.props.testID === id)!;
            const database = () => select('deployment-defaults.previewDatabase');
            const schedule = () => select('deployment-defaults.backupSchedule');
            // An unset default is a choice: Data and On a schedule are selects that lead with "Ask each time" (owner Q1, 2026-12-22).
            for (const row of [database(), schedule()]) {
                expect(row.props.selectedId).toBe('inherit');
                expect(row.props.items[0]).toMatchObject({ id: 'inherit', title: t('projects.deployments.defaultsEditor.askedAtSetup') });
            }
            expect(database().props.items.map((item: { id: string }) => item.id)).toEqual(['inherit', 'none', 'own', 'branch']);
            expect(schedule().props.items.map((item: { id: string }) => item.id)).toEqual(['inherit', 'off', 'on']);
            await act(async () => database().props.onSelect('branch'));
            await vi.waitFor(() => expect(account.persistedSettings.deploymentDefaultsV1.previewDatabase).toBe('branch'));
            expect(database().props.selectedId).toBe('branch');
            await act(async () => schedule().props.onSelect('off'));
            await vi.waitFor(() => expect(account.persistedSettings.deploymentDefaultsV1.backupSchedule).toBeNull());
            await act(async () => schedule().props.onSelect('inherit'));
            await vi.waitFor(() => expect(account.persistedSettings.deploymentDefaultsV1).not.toHaveProperty('backupSchedule'));
            const count = () => screen.findAllByType(FieldValueItem).find(row => row.props.testID === 'deployment-defaults.backupRetention.daily')!;
            await act(async () => count().props.onCommit('14'));
            await vi.waitFor(() => expect(account.persistedSettings.deploymentDefaultsV1.backupRetention).toEqual({ kind: 'keep', daily: 14 }));
            // Notifications is a boolean, so it is a switch (UI-FIDELITY-R4 R4-12).
            const alerts = () => screen.findAllByType(Item).find(row => row.props.testID === 'deployment-defaults.alertChannels')!.props.rightElement;
            expect(alerts()).toBeDefined();
            await act(async () => alerts().props.onValueChange(false));
            await vi.waitFor(() => expect(account.persistedSettings.deploymentDefaultsV1.alertChannels).toEqual([]));
            expect(alerts().props.value).toBe(false);
            const priorPresentations = vi.mocked(Modal.show).mock.calls.length;
            await act(async () => { alerts().props.onValueChange(true); });
            await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledTimes(priorPresentations + 1));
            // The platform modal boundary carries the real owner form.
            const readPresentedForm = () => vi.mocked(Modal.show).mock.calls.at(-1)![0].props!.form as Parameters<typeof presentActionInputForm>[0]['form'];
            await act(async () => { const form = readPresentedForm(); form.replaceInput({ channelId: 'builtin:expo_push' }); await form.submit(); });
            await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledTimes(priorPresentations + 2));
            await act(async () => { const form = readPresentedForm(); form.replaceInput({ channel: { channelId: 'builtin:expo_push' } }); await form.submit(); });
            await vi.waitFor(() => expect(account.persistedSettings.deploymentDefaultsV1.alertChannels).toEqual([{ channelId: 'builtin:expo_push' }]));
            // A chosen channel reads by its name, never by its id.
            await vi.waitFor(() => expect(screen.findAllByType(Item).find(row => row.props.testID === 'deployment-defaults.alertChannels.0')!.props.title)
                .toBe(t('settingsNotifications.push.title')));
            const addAlert = () => screen.findAllByType(Item).find(row => row.props.testID === 'deployment-defaults.alertChannels.add');
            expect(addAlert()).toBeDefined();
            await act(async () => { void addAlert()!.props.onPress(); });
            await act(async () => { const form = readPresentedForm(); form.replaceInput({ channelId: 'happier.channel.slack/alerts' }); await form.submit(); });
            const secondChannel = { channelId: 'happier.channel.slack/alerts', destination: { connectionId: 'production',
                endpoint: { kind: 'shared', audience: 'shared', id: 'slack:T1:channel:C1' } } };
            await act(async () => { const form = readPresentedForm(); form.replaceInput({ channel: secondChannel }); await form.submit(); });
            await vi.waitFor(() => expect(account.persistedSettings.deploymentDefaultsV1.alertChannels)
                .toEqual([{ channelId: 'builtin:expo_push' }, secondChannel]));
            const removeAlert = screen.findAllByType(IconButton).find(row => row.props.testID === 'deployment-defaults.alertChannels.remove.0');
            expect(removeAlert).toBeDefined();
            await act(async () => { removeAlert!.props.onPress(); });
            await vi.waitFor(() => expect(account.persistedSettings.deploymentDefaultsV1.alertChannels).toEqual([secondChannel]));
            // One reset at the foot returns every value to Happier's default.
            await screen.pressByTestIdAsync('deployment-defaults.reset.button');
            await vi.waitFor(() => expect(account.persistedSettings.deploymentDefaultsV1).toEqual({}));
            expect(screen.findByTestId('deployment-defaults.reset.button')).toBeNull();
        } finally { standardCleanup(); await account.dispose(); }
    });

});

it('refreshes an open deployment defaults page after an off-focus Account wake', async () => {
    const { saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const { useDeploymentAccountDefaults } = await import('./useDeploymentAccountDefaults');
    const settings = settingsParse({ deploymentDefaultsV1: { retainPreviousDeployments: 2 } });
    const home = await createSecretSettingsTestHarness({ mode: 'plain', settings });
    const context = await captureLazyActionAccountContext(home.scope.serverId);
    saveAccountSettings(home.scope, settings, 1);
    storage.setState({ settingsScope: null, settingsVersion: null });
    const screen = await renderHook(() => useDeploymentAccountDefaults(context.accountLifetime));
    try {
        await vi.waitFor(() => expect(screen.getCurrent().preferences?.retainPreviousDeployments).toBe(2));
        await act(async () => {
            home.replaceSettings(settingsParse({ ...settings, deploymentDefaultsV1: { retainPreviousDeployments: 4 } }),
                { version: 2, publish: false });
            publishHomeAccountChange(home.scope.serverId, ['self'], { changeKinds: ['account'], accountSettingsAffects: true });
        });
        await vi.waitFor(() => expect(screen.getCurrent().preferences?.retainPreviousDeployments).toBe(4));
    } finally { await screen.unmount(); context.dispose(); await home.dispose(); }
});
