import * as React from 'react';
import { Dimensions } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { flushHookEffects, renderScreen as renderBareScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createNavigationPropMock } from '@/dev/testkit/mocks/reactNavigation';
import type { MachineAdministrationTargetSelectionV1 } from '@/sync/domains/machines/administration/useTargetSelection';
import { getTempData, storeTempData, type NewSessionData } from '@/utils/sessions/tempDataStore';
import { machineAdministrationTargetPreferencesFixture, readMachineAdministrationTargetPreferencesFixture, setMachineAdministrationTargetPreferenceFixture } from '@/dev/testkit/fixtures/machineAdministrationFixture';

const routeBoundary = vi.hoisted(() => ({ params: {} as Record<string, string>, focused: true, dispatch: vi.fn(), push: vi.fn(), replace: vi.fn() }));
installApprovalCommonModuleMocks({
    modal: async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module,
    text: async () => vi.importActual<typeof import('@/text')>('@/text'),
    reactNavigation: async () => {
        const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
        return createReactNavigationNativeMock({ navigation: { isFocused: () => routeBoundary.focused } });
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ params: () => routeBoundary.params,
            router: { push: routeBoundary.push, replace: routeBoundary.replace },
            navigation: { dispatch: routeBoundary.dispatch, getState: () => ({ index: 1, routes: [
                { key: 'original-composer', name: 'new', params: { draftId: routeBoundary.params.draftId } },
                { key: 'add', name: 'settings/machines/add', params: routeBoundary.params },
            ] }) },
        }).module;
    },
});
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
async function renderScreen(element: React.ReactElement) {
    const { ModalProvider } = await import('@/modal');
    return renderBareScreen(<ModalProvider>{element}</ModalProvider>);
}
// Load the real route graph outside per-interaction budgets, as the picker harness does.
await import('./MachineAddDraftScreen');
await import('./MachineAddForm');
beforeEach(async () => { routeBoundary.params = {}; routeBoundary.focused = true; routeBoundary.dispatch.mockClear(); routeBoundary.push.mockClear(); routeBoundary.replace.mockClear(); await harness.reset(); });
afterEach(async () => { const { discardMachineAdd } = await import('./useMachineAddFlow'); const { Modal } = await import('@/modal'); await act(async () => { discardMachineAdd(); Modal.hideAll(); }); standardCleanup(); });

describe('Add machine Connect and Create entry', () => {
    it.each([
        { foregroundMode: 'e2ee', targetMode: 'plain', width: 1440 },
        { foregroundMode: 'plain', targetMode: 'e2ee', width: 390 },
    ] as const)('describes the addressed $targetMode Home while the $foregroundMode Home is focused at $width px',
        async ({ foregroundMode, targetMode, width }) => {
            const viewport = vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 844, scale: 1, fontScale: 1 });
            const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
            const { createAccountTokenForTests } = await import('@/dev/testkit/fixtures/accountToken');
            const { MachineAddDraftScreen } = await import('./MachineAddDraftScreen');
            const { discardMachineAdd } = await import('./useMachineAddFlow');
            const credentials = { token: createAccountTokenForTests('foreground-owner') };
            const active = await harness.addHome({ name: 'Foreground', serverUrl: 'https://foreground.example',
                accountId: 'foreground-owner', credentials, accountEncryptionMode: foregroundMode });
            const target = await harness.addHome({ name: 'Target', serverUrl: 'https://target.example',
                accountId: 'target-owner', active: false, accountEncryptionMode: targetMode });
            const renderAdd = () => <InjectedAuthProvider credentials={credentials}><MachineAddDraftScreen /></InjectedAuthProvider>;
            routeBoundary.params = { serverId: active, intent: 'connect' };
            const screen = await renderScreen(renderAdd());
            const devicesRead = 'settings.machines.draft.form.disclosure.devicesRead';
            const serverReads = 'settings.machines.draft.form.disclosure.serverReads';
            try {
                await vi.waitFor(() => expect(screen.findAllByTestId(serverReads).length).toBeGreaterThan(0));
                expect(screen.findAllByTestId(devicesRead).length > 0).toBe(foregroundMode === 'e2ee');

                routeBoundary.params = { serverId: 'unknown-home', intent: 'connect' };
                await act(async () => { discardMachineAdd(); await screen.update(renderAdd()); });
                expect(screen.findAllByTestId(serverReads)).toHaveLength(0);

                routeBoundary.params = { serverId: target, intent: 'connect' };
                await act(async () => { discardMachineAdd(); await screen.update(renderAdd()); });
                await vi.waitFor(() => expect(screen.findAllByTestId(serverReads).length).toBeGreaterThan(0));
                expect(screen.findAllByTestId(devicesRead).length > 0).toBe(targetMode === 'e2ee');
            } finally {
                await screen.unmount();
                viewport.mockRestore();
            }
        });
    it('keeps the Inbox Create destination, Home name and disclosure together', async () => {
        const viewport = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1440, height: 900, scale: 1, fontScale: 1 });
        const { InvestigationPlacementChooser } = await import('@/components/inbox/detail/InvestigationPlacementChooser');
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { createAccountTokenForTests } = await import('@/dev/testkit/fixtures/accountToken');
        const { MachineAddDraftScreen } = await import('./MachineAddDraftScreen');
        const { t } = await import('@/text');
        const credentials = { token: createAccountTokenForTests('inbox-foreground') };
        await harness.addHome({ name: 'Inbox Foreground', serverUrl: 'https://inbox-foreground.example',
            accountId: 'inbox-foreground', credentials, accountEncryptionMode: 'e2ee' });
        const target = await harness.addHome({ name: 'Inbox Destination', serverUrl: 'https://inbox-destination.example',
            accountId: 'inbox-destination', active: false, accountEncryptionMode: 'plain' });
        const chooser = await renderScreen(<InvestigationPlacementChooser
            choice={{ kind: 'placement_choice_required', reason: 'controller_required', candidates: [], agents: [] }}
            serverId={target} pending={false} onChoose={() => {}} testID="investigation" />);
        let add: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            await chooser.pressByTestIdAsync('investigation.createMachine');
            const route = new URL(String(routeBoundary.push.mock.lastCall?.[0]), 'https://app.example');
            routeBoundary.params = Object.fromEntries(route.searchParams);
            add = await renderScreen(<InjectedAuthProvider credentials={credentials}><MachineAddDraftScreen /></InjectedAuthProvider>);
            const serverReads = 'settings.machines.draft.form.disclosure.serverReads';
            await vi.waitFor(() => expect(add?.findAllByTestId(serverReads).length).toBeGreaterThan(0));
            expect(add.getTextContent()).toContain(t('addFlows.machineJoinsHome', { home: 'Inbox Destination' }));
            expect(add.findAllByTestId('settings.machines.draft.form.disclosure.devicesRead')).toHaveLength(0);
        } finally {
            await add?.unmount();
            await chooser.unmount();
            viewport.mockRestore();
        }
    });
    it('opens the empty Fleet Create way in the widget Home when another Home is active', async () => {
        await harness.addHome({ name: 'Active Home', serverUrl: 'https://fleet-active.example', accountId: 'active-owner' });
        const target = await harness.addHome({ name: 'Fleet Home', serverUrl: 'https://fleet-target.example',
            accountId: 'fleet-owner', active: false });
        const { storage } = await import('@/sync/domains/state/storageStore');
        storage.setState(state => ({ settings: { ...state.settings, managedMachineCreationEnabled: false } }));
        harness.answer(target, '/v2/account/settings', { body: { content: { t: 'plain', v: { managedMachineCreationEnabled: true } }, version: 1 } });
        const { MachineAddWays } = await import('./MachineAddWays');
        const { MachineAddDraftScreen } = await import('./MachineAddDraftScreen');
        const { MachineProvisionerPicker } = await import('@/components/settings/machines/managed/MachineProvisionerPicker');
        const ways = await renderScreen(<MachineAddWays serverId={target} testIDPrefix="empty-fleet" />);
        let chooser: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            await waitForHomeGovernance(() => expect(ways.findAllByTestId('empty-fleet.way.create').length).toBeGreaterThan(0));
            await ways.pressByTestIdAsync('empty-fleet.way.create');
            const href: unknown = routeBoundary.push.mock.lastCall?.[0];
            expect(href).toBe(`/settings/machines/add?path=create&serverId=${encodeURIComponent(target)}`);
            const route = new URL(String(href), 'https://app.example');
            routeBoundary.params = Object.fromEntries(route.searchParams);
            chooser = await renderScreen(<MachineAddDraftScreen />);
            await waitForHomeGovernance(() => expect(chooser?.tree.findAllByType(MachineProvisionerPicker)[0]?.props.serverId).toBe(target));
        } finally {
            await chooser?.unmount();
            await ways.unmount();
        }
    });
    it('opens Create one in the shared flow sheet instead of embedding the provider grid', async () => {
        const target = await harness.addHome({ name: 'Create', serverUrl: 'https://create-sheet.example', accountId: 'owner' });
        harness.answer(target, '/v2/account/settings', { body: { content: { t: 'plain', v: { managedMachineCreationEnabled: true } }, version: 1 } });
        routeBoundary.params = { intent: 'connect' };
        const { MachineAddDraftScreen } = await import('./MachineAddDraftScreen');
        const screen = await renderScreen(<MachineAddDraftScreen />);
        try {
            await waitForHomeGovernance(() => expect(screen.findAllByTestId('settings.machines.draft.form.choice:create').length).toBeGreaterThan(0));
            await screen.pressByTestIdAsync('settings.machines.draft.form.choice:create');
            const { t } = await import('@/text');
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('common.continue')));
            expect(routeBoundary.push).not.toHaveBeenCalled();
        } finally { await screen.unmount(); }
    });
    it('opens the connection path for an explicit Connect entry when cloud creation is enabled', async () => {
        const target = await harness.addHome({ name: 'Connect', serverUrl: 'https://connect-entry.example', accountId: 'owner' });
        harness.answer(target, '/v2/account/settings', { body: { content: { t: 'plain', v: { managedMachineCreationEnabled: true } }, version: 1 } });
        routeBoundary.params = { intent: 'connect' };
        const { MachineAddDraftScreen } = await import('./MachineAddDraftScreen');
        const { readMachineAddFlowDraft } = await import('./machineAddFlowStore');
        const screen = await renderScreen(<MachineAddDraftScreen />);
        try {
            await waitForHomeGovernance(() => expect(screen.tree.findAll(node => node.props.testID === 'settings.machines.draft.form.choice:create').length).toBeGreaterThan(0));
            expect(readMachineAddFlowDraft()).toMatchObject({ creating: false, path: 'thisComputer' });
            expect(screen.tree.findAll(node => node.props.testID === 'managed-picker')).toHaveLength(0);
        } finally { await screen.unmount(); }
    });
    it('keeps the Add Machine draft quiet on retention edits and observes creation eligibility', async () => {
        const target = await harness.addHome({ name: 'Compute', serverUrl: 'https://draft-eligibility.example', accountId: 'owner' });
        const { MachineAddDraftScreen } = await import('./MachineAddDraftScreen');
        const { MachineAddFlowSheet } = await import('./MachineAddFlowSheet');
        const { saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
        const { settingsDefaults } = await import('@/sync/domains/settings/settings');
        const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const editable = { ...settingsDefaults, managedMachineCreationEnabled: true };
        harness.answer(target, '/v2/account/settings', { body: { content: { t: 'plain', v: editable }, version: 1 } });
        routeBoundary.params = { intent: 'connect' };
        const { renderHook } = await import('@/dev/testkit');
        const binding = await renderHook(() => useServerCredentialAccountScopeBinding(target).binding);
        const commits = vi.fn();
        const screen = await renderScreen(<React.Profiler id="add-machine-draft" onRender={commits}>
            <MachineAddDraftScreen />
        </React.Profiler>);
        const canCreate = () => screen.findByType(MachineAddFlowSheet).props.canCreate;
        try {
            await waitForHomeGovernance(() => expect(canCreate()).toBe(true));
            const scope = binding.getCurrent()?.scope;
            if (!scope) throw new Error('Expected a bound Account scope');
            await act(async () => saveAccountSettings(scope, editable, 1));
            await flushHookEffects();
            commits.mockClear();
            for (let version = 2; version <= 5; version++) {
                await act(async () => saveAccountSettings(scope, { ...editable, machineRetentionDefaultsV1: {
                    v: 1, local: { retention: { kind: 'unused', afterMs: 17_500 + version, effect: 'stop' },
                        wakeOnAcceptedMessage: true },
                } }, version));
                await flushHookEffects();
            }
            expect(commits).not.toHaveBeenCalled();
            await act(async () => saveAccountSettings(scope, { ...editable, managedMachineCreationEnabled: false }, 6));
            await waitForHomeGovernance(() => expect(canCreate()).toBe(false));
        } finally {
            await screen.unmount();
            await binding.unmount();
        }
    });
    it('opens Create in the addressed Home while retaining a connection draft for another Home', async () => {
        const connected = await harness.addHome({ name: 'Existing setup', serverUrl: 'https://retained-connect.example', accountId: 'owner' });
        const target = await harness.addHome({ name: 'Notice Home', serverUrl: 'https://notice-create.example', accountId: 'owner' });
        harness.answer(target, '/v2/account/settings', { body: { content: { t: 'plain', v: { managedMachineCreationEnabled: true } }, version: 1 } });
        const { updateMachineAddFlowDraft, readMachineAddFlowDraft } = await import('./machineAddFlowStore');
        updateMachineAddFlowDraft(current => ({ ...current, serverId: connected, path: 'ssh',
            sshDraft: { ...current.sshDraft, host: 'keep-this-host.example' } }));
        routeBoundary.params = { path: 'create', serverId: target };
        const { MachineAddDraftScreen } = await import('./MachineAddDraftScreen');
        const { MachineProvisionerPicker } = await import('@/components/settings/machines/managed/MachineProvisionerPicker');
        const screen = await renderScreen(<MachineAddDraftScreen />);
        try {
            await waitForHomeGovernance(() => expect(screen.tree.findAllByType(MachineProvisionerPicker)[0]?.props.serverId).toBe(target));
            expect(readMachineAddFlowDraft()).toMatchObject({ serverId: connected, sshDraft: { host: 'keep-this-host.example' } });
            expect(harness.requests.some(request => request.path.endsWith('/acquire'))).toBe(false);
        } finally { await screen.unmount(); }
    });
    it('comes back to the connection a person was filling in, not to Create one', async () => {
        const target = await harness.addHome({ name: 'Build', serverUrl: 'https://resume-connect.example', accountId: 'owner' });
        harness.answer(target, '/v2/account/settings', { body: { content: { t: 'plain', v: { managedMachineCreationEnabled: true } }, version: 1 } });
        const { updateMachineAddFlowDraft, readMachineAddFlowDraft } = await import('./machineAddFlowStore');
        updateMachineAddFlowDraft(current => ({ ...current, serverId: target, path: 'ssh', sshDraft: { ...current.sshDraft, host: 'keep-this-host.example' } }));
        const { MachineAddDraftScreen } = await import('./MachineAddDraftScreen');
        const screen = await renderScreen(<MachineAddDraftScreen />);
        try {
            await waitForHomeGovernance(() => expect(screen.tree.findAll(node => node.props.testID === 'settings.machines.draft.form.choice:create').length).toBeGreaterThan(0));
            await flushHookEffects({ cycles: 10 });
            expect(readMachineAddFlowDraft()).toMatchObject({ creating: false, path: 'ssh', sshDraft: { host: 'keep-this-host.example' } });
        } finally { await screen.unmount(); }
    });
    it('retains the explicitly chosen controller as the open Create way crosses to phone width', async () => {
        const serverId = await harness.addHome({ name: 'Build', serverUrl: 'https://resize-add.example',
            serverIdentityId: 'srv_resize_add', accountId: 'owner', currentAccount: true });
        harness.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: { managedMachineCreationEnabled: true } }, version: 1 } });
        const machines = ['first', 'other'].map(id => createMachineFixture({
            id, installationId: `${id}-installation`, activeAt: Date.now(),
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
        }));
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, machines);
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } =
            await import('@/sync/domains/machines/administration/selectionPreferences');
        const adminScope = { serverId: 'srv_resize_add', accountId: 'owner' };
        storage.setState(state => ({ settingsScope: adminScope,
            settings: { ...state.settings, managedMachineCreationEnabled: true, ...machineAdministrationTargetPreferencesFixture(setMachineAdministrationTargetPreferenceFixture(
                readMachineAdministrationTargetPreferencesFixture(adminScope), MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.managedMachines,
                { serverIdentityId: 'srv_resize_add', machineId: 'first' }), adminScope)} }));
        routeBoundary.params = { path: 'create', serverId };
        const { MachineAddDraftScreen } = await import('./MachineAddDraftScreen');
        const { MachineAdministrationTargetSelector } = await import('@/components/settings/machines/MachineAdministrationTargetSelector');
        const viewport = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1440, height: 844, scale: 1, fontScale: 1 });
        const listeners = new Set<Parameters<typeof Dimensions.addEventListener>[1]>();
        const addPlatformListener = Dimensions.addEventListener.bind(Dimensions);
        const events = vi.spyOn(Dimensions, 'addEventListener').mockImplementation((type, listener) => {
            const subscription = addPlatformListener(type, listener);
            const remove = subscription.remove.bind(subscription);
            listeners.add(listener);
            return Object.assign(subscription, { remove: () => {
                listeners.delete(listener);
                remove();
            } });
        });
        let screen = await renderScreen(<MachineAddDraftScreen />);
        try {
            const selection = (): MachineAdministrationTargetSelectionV1 | undefined => screen.tree.findAllByType(MachineAdministrationTargetSelector)
                .find(node => node.props.testIDPrefix === 'managed-picker.controller')?.props.selection;
            await waitForHomeGovernance(() => expect(selection()?.selectedTarget?.machineId).toBe('first'));
            const other = selection()?.pickerRows.find(row => row.candidate.target.machineId === 'other')?.candidate.target;
            expect(other).toBeDefined();
            await act(async () => selection()?.selectTarget(other!));
            expect(selection()?.selectedTarget?.machineId).toBe('other');
            expect(screen.findHostByTestId('settings.machines.draft.form.choice:create')).not.toBeNull();

            const phone = { width: 390, height: 844, scale: 1, fontScale: 1 };
            viewport.mockReturnValue(phone);
            await act(async () => {
                for (const listener of [...listeners]) listener({ window: phone, screen: phone });
            });
            expect(screen.findHostByTestId('settings.machines.draft.form.choice:create')).toBeNull();
            await waitForHomeGovernance(() => expect(selection()?.selectedTarget?.machineId).toBe('other'));

            // Settings can replace its navigator when the presentation changes.
            await screen.unmount();
            screen = await renderScreen(<MachineAddDraftScreen />);
            await waitForHomeGovernance(() => expect(selection()?.selectedTarget?.machineId).toBe('other'));
        } finally {
            await screen.unmount();
            events.mockRestore();
            viewport.mockRestore();
        }
    });
    it.each(['sheet', 'composer draft'] as const)('finishes SSH setup only with the Machine the task reports in the %s', async surface => {
        const { createMachineAddSshTaskAction } = await import('./machineAddSshTaskAction');
        const { createManualSystemTaskRunner } = await import('@/dev/testkit/harness/manualSystemTaskRunner');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
        const { MachineAddDraftScreen } = await import('./MachineAddDraftScreen');
        const { MachineAddSheetContent } = await import('./MachineAddSheetContent');
        const { ModalChromeHost } = await import('@/dev/testkit/harness/modalChromeHost');
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { NavigationContext } = await import('expo-router/build/react-navigation/native/index');
        const fixture = surface === 'sheet' ? 'ssh-sheet' : 'ssh-composer';
        const serverId = await harness.addHome({ name: 'SSH Home', serverUrl: `https://${fixture}.example`, accountId: 'owner' });
        const scope = { serverId, accountId: 'owner' };
        storage.setState({ settingsScope: scope });
        const manual = createManualSystemTaskRunner('tauri');
        const machineA = createMachineFixture({ id: `${fixture}-target-a`, active: false, activeAt: 1, presenceProtocolVersion: 1 });
        const machineB = createMachineFixture({ id: `${fixture}-unrelated-b`, active: false, activeAt: 1, presenceProtocolVersion: 1 });
        await publishMachineInventoryForTest(scope, [machineA, machineB]);

        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        const onUseMachine = vi.fn();
        try {
            // Call the real Action handler, with the desktop process behind its real runner.
            const start = createMachineAddSshTaskAction(manual.runner);
            const started = await start('machines.add.ssh.start', { serverId, host: 'target-a', authMode: 'password' },
                { surface: 'ui', authority: 'present_user', serverId });
            expect(started).toMatchObject({ taskId: expect.any(String) });
            if (!started || typeof started !== 'object' || !('taskId' in started) || typeof started.taskId !== 'string') {
                throw new Error('SSH bootstrap did not start');
            }
            const { taskId } = started;
            routeBoundary.params = { draftId: 'original-draft', path: 'ssh' };
            screen = await renderScreen(
                <NavigationContext.Provider value={createNavigationPropMock({ isFocused: () => true })}>
                    <InjectedAuthProvider credentials={null}>
                        {surface === 'sheet'
                            ? <ModalChromeHost>{setChrome => <MachineAddSheetContent purpose="session" serverId={serverId}
                                setChrome={setChrome} onClose={vi.fn()} onUseMachine={onUseMachine} />}</ModalChromeHost>
                            : <MachineAddDraftScreen />}
                    </InjectedAuthProvider>
                </NavigationContext.Provider>,
            );
            const mounted = screen;
            const expectWaiting = () => {
                if (surface === 'sheet') expect(mounted.findAllByTestId('machine-add-sheet.addAnother')).toHaveLength(0);
                else expect(routeBoundary.dispatch).not.toHaveBeenCalled();
            };
            const bringOnline = (id: string) => act(async () => {
                storage.getState().applyMachineActivityUpdates([{ id, active: true, activeAt: Date.now() }],
                    { sourceServerId: serverId, sourceAccountId: scope.accountId });
            });
            await bringOnline(machineB.id);
            expectWaiting();

            await act(async () => manual.emitResult(taskId, { protocolVersion: 1, taskId, ok: true, data: { machineId: machineA.id } }));
            expectWaiting();

            await bringOnline(machineA.id);
            const scopedServerId = resolveServerProfileScopeIdForIdentifier(serverId);
            if (surface === 'sheet') {
                await waitForHomeGovernance(() => expect(mounted.findAllByTestId('machine-add-sheet.addAnother').length).toBeGreaterThan(0));
                await mounted.pressByTestIdAsync('machine-add-sheet.primary');
                expect(onUseMachine).toHaveBeenCalledExactlyOnceWith({ machineId: machineA.id, serverId: scopedServerId });
            } else {
                await waitForHomeGovernance(() => expect(routeBoundary.dispatch).toHaveBeenCalledWith(expect.objectContaining({
                    type: 'SET_PARAMS', source: 'original-composer',
                    payload: { params: expect.objectContaining({ machineId: machineA.id, spawnServerId: scopedServerId }) },
                })));
                expect(routeBoundary.dispatch.mock.calls.filter(([action]) => action.type === 'SET_PARAMS')).toHaveLength(1);
            }
        } finally {
            await screen?.unmount();
        }
    });
    it.each([true, false])('returns an arrived machine to its original draft once and leaves a later Add open (focused initially: %s)', async focused => {
        const target = await harness.addHome({ name: 'Build', serverUrl: 'https://composer-return.example', serverIdentityId: 'srv_composer_return', accountId: 'owner' });
        harness.answer(target, '/v2/account/settings', { body: { content: { t: 'plain', v: { managedMachineCreationEnabled: false } }, version: 1 } });
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
        const { MachineAddDraftScreen } = await import('./MachineAddDraftScreen');
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { NavigationContext } = await import('expo-router/build/react-navigation/native/index');
        const renderAdd = () => <NavigationContext.Provider value={createNavigationPropMock({ isFocused: () => routeBoundary.focused })}><InjectedAuthProvider credentials={null}><MachineAddDraftScreen /></InjectedAuthProvider></NavigationContext.Provider>;
        const authoring = { prompt: 'Keep this prompt', agentType: 'claude', permissionMode: 'read-only' } satisfies NewSessionData;
        const dataId = storeTempData(authoring);
        routeBoundary.params = { draftId: 'original-draft', dataId, path: 'anotherComputer' };
        routeBoundary.focused = focused;
        storage.getState().applyMachines([], true, { sourceServerId: target });
        let screen = await renderScreen(renderAdd());
        try {
            await flushHookEffects({ cycles: 10 });
            const { readMachineAddFlowDraft } = await import('./machineAddFlowStore');
            expect(readMachineAddFlowDraft().startedAtMs).not.toBeNull();
            await act(async () => storage.getState().applyMachines([createMachineFixture({ id: 'joined', activeAt: Date.now() })], true, { sourceServerId: target }));
            if (!focused) {
                expect(routeBoundary.dispatch).not.toHaveBeenCalled();
                routeBoundary.focused = true;
                await act(async () => screen.update(renderAdd()));
            }
            await waitForHomeGovernance(() => expect(routeBoundary.dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'SET_PARAMS' })));
            const result = routeBoundary.dispatch.mock.calls.find(([action]) => action.type === 'SET_PARAMS')?.[0];
            expect(result).toMatchObject({ source: 'original-composer', payload: { params: { machineId: 'joined', spawnServerId: resolveServerProfileScopeIdForIdentifier(target) } } });
            expect(routeBoundary.params.draftId).toBe('original-draft');
            expect(getTempData<NewSessionData>(result.payload.params.dataId)).toMatchObject(authoring);
            expect(routeBoundary.push).not.toHaveBeenCalled();
            expect(routeBoundary.replace).not.toHaveBeenCalled();
            await screen.unmount();
            routeBoundary.dispatch.mockClear();
            screen = await renderScreen(renderAdd());
            await flushHookEffects({ cycles: 10 });
            expect(routeBoundary.dispatch).not.toHaveBeenCalled();
        } finally { await screen.unmount(); getTempData(dataId); }
    });
    it('hides Create for the addressed Account while keeping connection paths available', async () => {
        const target = await harness.addHome({ name: 'Build', serverUrl: 'https://creation-disabled.example', serverIdentityId: 'srv_creation_off', accountId: 'owner' });
        harness.answer(target, '/v2/account/settings', { body: { content: { t: 'plain', v: { managedMachineCreationEnabled: false } }, version: 1 } });
        const { MachineAddDraftScreen } = await import('./MachineAddDraftScreen');
        const screen = await renderScreen(<MachineAddDraftScreen />);
        await flushHookEffects({ cycles: 20 });
        expect(screen.tree.findAll(node => node.props.testID === 'settings.machines.draft.form.choice:create')).toHaveLength(0);
        expect(screen.tree.findAll(node => node.props.testID === 'settings.machines.draft.form.choice:ssh').length).toBeGreaterThan(0);
        expect(harness.requests.some(request => request.path.includes('machines.provisioners'))).toBe(false);
        await screen.unmount();
    });

    it('opens on Create one in the cloud in a browser, with Create one the last way, and opens its sheet only once continued (58d §D2, P-M7 order, REREVIEW-E-1208 #6)', async () => {
        const target = await harness.addHome({ name: 'Build', serverUrl: 'https://creation-on.example', serverIdentityId: 'srv_creation_on', accountId: 'owner' });
        harness.answer(target, '/v2/account/settings', { body: { content: { t: 'plain', v: { managedMachineCreationEnabled: true } }, version: 1 } });
        const { MachineAddDraftScreen } = await import('./MachineAddDraftScreen');
        const screen = await renderScreen(<MachineAddDraftScreen />);
        await waitForHomeGovernance(() => expect(screen.tree.findAll(node => node.props.testID === 'settings.machines.draft.form.choice:create').length).toBeGreaterThan(0));
        // Arriving opens nothing over the page: the person chooses a way first, as on a phone.
        await flushHookEffects({ cycles: 10 });
        expect(screen.tree.findAll(node => node.props.testID === 'managed-picker')).toHaveLength(0);
        await act(async () => screen.pressByTestId('settings.machines.draft.form.choice:create'));
        expect(screen.tree.findAll(node => node.props.testID === 'managed-picker')).toHaveLength(0);
        await act(async () => screen.pressByTestId('settings.machines.draft.form.primary'));
        await waitForHomeGovernance(() => expect(screen.tree.findAll(node => node.props.testID === 'managed-picker').length).toBeGreaterThan(0));
        // Create one is a way in beside the connection paths, not a second tab layer; it ends the ways.
        const segmentIds = screen.tree.findAll(node => typeof node.props.testID === 'string' && node.props.testID.startsWith('settings.machines.draft.form.choice:'))
            .map(node => node.props.testID as string).filter((id, index, all) => all.indexOf(id) === index);
        expect(segmentIds.at(-1)).toBe('settings.machines.draft.form.choice:create');
        expect(screen.tree.findAll(node => node.props.testID === 'settings.machines.draft.form.mode:create')).toHaveLength(0);
        const { readMachineAddFlowDraft } = await import('./machineAddFlowStore');
        expect(readMachineAddFlowDraft().creating).toBe(true);
        expect(harness.requests.some(request => request.path.endsWith('/acquire'))).toBe(false);
        // Close the sheet before choosing a connection path on the underlying page.
        const { Modal } = await import('@/modal');
        await act(async () => Modal.hideAll());
        await act(async () => screen.pressByTestId('settings.machines.draft.form.choice:ssh'));
        expect(screen.tree.findAll(node => node.props.testID === 'managed-picker')).toHaveLength(0);
        expect(readMachineAddFlowDraft().creating).toBe(false);
        await screen.unmount();
    });

    it('watches for an SSH machine only once its command is on screen, and says one waiting line for a pairing link', async () => {
        const target = await harness.addHome({ name: 'Build', serverUrl: 'https://watch-line.example', serverIdentityId: 'srv_watch_line', accountId: 'owner' });
        harness.answer(target, '/v2/account/settings', { body: { content: { t: 'plain', v: { managedMachineCreationEnabled: true } }, version: 1 } });
        const { MachineAddDraftScreen } = await import('./MachineAddDraftScreen');
        const { readMachineAddFlowDraft } = await import('./machineAddFlowStore');
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}><MachineAddDraftScreen /></InjectedAuthProvider>);
        await waitForHomeGovernance(() => expect(screen.tree.findAll(node => node.props.testID === 'settings.machines.draft.form.choice:ssh').length).toBeGreaterThan(0));
        const watchLines = () => screen.tree.findAll(node => typeof node.type === 'string' && typeof node.props.testID === 'string' && node.props.testID.endsWith('.watch'));
        // An empty SSH form has no command to run yet, so nothing can be on its way.
        await act(async () => screen.pressByTestId('settings.machines.draft.form.choice:ssh'));
        await flushHookEffects({ cycles: 5 });
        expect(readMachineAddFlowDraft().startedAtMs).toBeNull();
        expect(watchLines()).toHaveLength(0);
        // Another machine's command is on its own step: watching starts there, with one waiting line beside it.
        await act(async () => screen.pressByTestId('settings.machines.draft.form.choice:anotherComputer'));
        await flushHookEffects({ cycles: 5 });
        expect(readMachineAddFlowDraft().startedAtMs).toBeNull();
        await act(async () => screen.pressByTestId('settings.machines.draft.form.primary'));
        await flushHookEffects({ cycles: 5 });
        expect(readMachineAddFlowDraft().startedAtMs).not.toBeNull();
        expect(watchLines()).toHaveLength(1);
        // The pairing panel carries its own waiting line; arrival is still watched behind it.
        await act(async () => screen.pressByTestId('settings.machines.draft.form.useLink'));
        await flushHookEffects({ cycles: 5 });
        expect(readMachineAddFlowDraft().startedAtMs).not.toBeNull();
        expect(watchLines()).toHaveLength(0);
        await screen.unmount();
    });
});
