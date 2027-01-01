// @vitest-environment jsdom
import * as React from 'react';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { COMPUTER_RECORDING_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { act, createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { createServedMachineActionRelay, servedMachineActionRelayInstallationPublicKey } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createHydratedPlainMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';

const probe = vi.hoisted(() => ({ rpc: vi.fn(), push: vi.fn(), query: {} as Record<string, string>, width: 1440 }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    params: () => ({ id: 'navigation-machine', serverId: 'srv_machine_navigation', page: 'computer', ...probe.query }),
    router: { push: probe.push },
}).module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    useWindowDimensions: () => ({ width: probe.width, height: 1000, scale: 1, fontScale: 1 }),
    Dimensions: { get: () => ({ width: probe.width, height: 1000, scale: 1, fontScale: 1 }),
        addEventListener: () => ({ remove: () => {} }) },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
    (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(probe.rpc));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
await import('@/sync/ops/actions/defaultActionExecutor');
const { MachineSubPageScreen } = await import('./MachineSubPageScreen');
const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
const { MachineTabSubHead } = await import('./MachineTabSubHead');
const { PageHeader } = await import('@/components/ui/layout/PageHeader');
const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
const { storage } = await import('@/sync/domains/state/storageStore');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const { MachineComputerScreen } = await import('@/components/computer/MachineComputerScreen');
const { publishComputerStreamReceipt } = await import('@/sync/domains/computer/computerControlClient');
const { VoiceSharingTrigger } = await import('@/components/voice/presence/VoiceBrowserControls');
const { Switch } = await import('@/components/ui/forms/Switch');
const { Modal, ModalProvider } = await import('@/modal');
const { getRegisteredVoiceVisualFeature, resetVoiceSessionStoreForTests, setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');

beforeEach(() => { installReactDomPortalBoundaryForTests(); });
afterEach(() => {
    Modal.hideAll();
    standardCleanup();
    vi.restoreAllMocks();
    probe.rpc.mockReset();
    probe.push.mockReset();
    probe.query = {};
    probe.width = 1440;
});

it('names the offline Machine in the page header and uses its canonical reachability cause in the viewer', async () => {
    const serverId = 'srv_machine_navigation';
    await prepareSessionDraftPersistenceStorage();
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://machine-navigation.example.test', serverIdentityId: serverId, accountId: 'owner' });
    onTestFinished(() => connection.dispose());
    const baseMachine = createMachineFixture();
    const machine = createMachineFixture({ id: 'navigation-machine', active: false, activeAt: 1, storageMode: 'plain',
        metadata: { ...baseMachine.metadata!, displayName: 'Studio' } });
    storage.setState({ isDataReady: true, isSessionDraftsReady: true, machines: { [machine.id]: machine },
        machineListByServerId: { [serverId]: [machine] }, machineListStatusByServerId: { [serverId]: 'idle' } });
    await publishMachineInventoryForTest({ serverId: connection.serverId, accountId: 'owner' }, [machine]);
    probe.rpc.mockRejectedValue(new Error('machine_unreachable'));
    const screen = await renderScreen(<AuthProvider initialCredentials={connection.credentials}><MachineSubPageScreen /></AuthProvider>);
    onTestFinished(() => screen.unmount());
    expect(screen.root.findByType(MachineTabSubHead).props.description).toContain('machine=Studio');
    await vi.waitFor(() => expect(screen.root.findAllByType(SurfaceStateCard)
        .some(card => card.props.title === 'projects.checkouts.outOfReach(machine=Studio)')).toBe(true));
    expect(screen.getTextContent()).not.toContain('computerUse.presentation.offlineBody');
});

it.each(['owner', 'manage', 'use'] as const)('opens Computer from the Machine page without a Session for %s', async role => {
    const serverId = 'srv_machine_navigation';
    await prepareSessionDraftPersistenceStorage();
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://machine-navigation.example.test', serverIdentityId: serverId });
    onTestFinished(() => connection.dispose());
    const machine = createMachineFixture({ id: 'navigation-machine', active: true, activeAt: Date.now(), storageMode: 'plain',
        ...(role === 'owner' ? { isShared: false } : { isShared: true, access: {
            custodian: { accountId: 'machine-owner', displayName: 'Owner' }, role, resourceMode: 'plain', accessState: 'ready',
        } }),
    });
    storage.setState({ isDataReady: true, isSessionDraftsReady: true, machines: { [machine.id]: machine },
        machineListByServerId: { [serverId]: [machine] }, machineListStatusByServerId: { [serverId]: 'idle' } });
    probe.rpc.mockImplementation(async request => {
        if (request.method === RPC_METHODS.DAEMON_COMPUTER_ACTION_EXECUTE || request.method === RPC_METHODS.DAEMON_COMPUTER_PERSONAL_ACTION_EXECUTE) {
            if (request.payload.actionId === COMPUTER_RECORDING_ACTION_IDS_V1.list) return { protocolVersion: 1, result: { recordings: [] } };
            return { protocolVersion: 1, result: { consentGranted: false, approvalDisplay: { machineDisplayName: 'Studio', requiresTargetSelection: true } } };
        }
        return new Promise(() => {});
    });
    const screen = await renderScreen(<AuthProvider initialCredentials={connection.credentials}><MachineSubPageScreen /></AuthProvider>);
    onTestFinished(() => screen.unmount());
    await vi.waitFor(() => {
        const computer = probe.rpc.mock.calls.map(([request]) => request).filter(request => request.payload?.actionId?.startsWith('computer.'));
        const target = computer.find(request => request.payload.actionId === 'computer.target.get');
        const recordings = computer.find(request => request.payload.actionId === COMPUTER_RECORDING_ACTION_IDS_V1.list);
        expect(target).toMatchObject({ machineId: machine.id, serverId, method: role === 'use'
            ? RPC_METHODS.DAEMON_COMPUTER_PERSONAL_ACTION_EXECUTE : RPC_METHODS.DAEMON_COMPUTER_ACTION_EXECUTE,
            payload: { input: { machineId: machine.id } } });
        expect(recordings).toMatchObject({ machineId: machine.id, serverId, payload: { input: { machineId: machine.id } } });
        expect(computer.map(request => request.payload.sessionId)).toEqual(computer.map(() => undefined));
    });
    expect(screen.findByTestId('machine-computer-screen')).not.toBeNull();
});

it('connects the person’s browser from the Machine page without a Session, on that Machine', async () => {
    probe.query = { page: 'browser' };
    const [serverId, serverUrl, accountId] = ['srv_machine_navigation', 'https://machine-navigation.example.test', 'owner'];
    await prepareSessionDraftPersistenceStorage();
    const machine = createHydratedPlainMachineFixture({ id: 'navigation-machine', accountId, machine: { active: true, activeAt: Date.now(),
        installationMlDsa65PublicKey: await servedMachineActionRelayInstallationPublicKey() } });
    const http = createHomeHubArtifactHttpBoundary(accountId, undefined, {
        machines: [createPlainMachineRowFixture({ id: machine.id, accountId, machine })],
    });
    const asked: Readonly<{ actionId: string; machineId: string; input: unknown }>[] = [];
    let installed = false;
    const relay = await createServedMachineActionRelay({
        homes: [{ serverId, serverUrl, serverIdentityId: serverId, accountId }], machineIds: [machine.id],
        actionIds: ['browser.bridge.status', 'browser.bridge.installHost'], requesterInvocation: 'none',
        execute: (actionId, input, target) => {
            asked.push({ actionId, machineId: target.machineId, input });
            if (actionId === 'browser.bridge.status') return { status: installed ? 'disconnected' : 'not_installed', attachedTabCount: 0 };
            installed = true;
            return { status: 'installed', writtenPaths: ['/home/ada/host.json'] };
        },
    });
    const connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: serverId, accountId,
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) },
        request: async (input, init) => {
            const url = new URL(String(input));
            if (['/v1/features', '/v1/features/authenticated'].includes(url.pathname)) {
                return Response.json(createRootLayoutFeaturesResponse({ features: { browser: { enabled: true } } }));
            }
            if (url.pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
            return await relay.handle({ url, method: init?.method ?? 'GET', headers: new Headers(init?.headers), body })
                ?? http.request(input, init);
        } });
    onTestFinished(() => connection.dispose());
    storage.setState({ isDataReady: true, isSessionDraftsReady: true });
    await publishMachineInventoryForTest({ serverId: connection.serverId, accountId }, [machine]);
    probe.rpc.mockImplementation(() => new Promise(() => {}));
    const screen = await renderScreen(<AuthProvider initialCredentials={connection.credentials}><MachineSubPageScreen /></AuthProvider>);
    onTestFinished(() => screen.unmount());
    await vi.waitFor(() => expect(screen.findByTestId('browser-tab-groups-connect')).not.toBeNull());
    expect(screen.root.findAllByType(PageHeader)).toHaveLength(0);
    await screen.pressByTestIdAsync('browser-tab-groups-connect');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('browserPresence.tabGroups.offlineBody'));
    const install = asked.filter(request => request.actionId === 'browser.bridge.installHost');
    expect(install).toEqual([{ actionId: 'browser.bridge.installHost', machineId: machine.id, input: { machineId: machine.id } }]);
});

it.each([
    { summonShare: 'front_window', offers: 'window', width: 1440 },
    { summonShare: 'whole_display', offers: 'window', width: 1440 },
    { summonShare: 'front_window', offers: 'display', width: 390 },
    { summonShare: 'front_window', offers: 'nothing', width: 1440 },
    { summonShare: 'front_window', offers: 'offline', width: 1440 },
    { summonShare: 'whole_display', offers: 'offline', width: 390 },
] as const)('shows Voice a source from one card: $summonShare preferred, the Machine offers $offers, $width px', async ({ summonShare, offers, width }) => {
    probe.width = width;
    const serverId = 'srv_machine_navigation';
    await prepareSessionDraftPersistenceStorage();
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://machine-navigation.example.test', serverIdentityId: serverId, accountId: 'owner' });
    const scope = { serverId: connection.serverId, accountId: 'owner' };
    const { settings, settingsScope } = storage.getState();
    onTestFinished(async () => {
        resetVoiceSessionStoreForTests();
        storage.setState({ settings, settingsScope });
        await connection.dispose();
    });
    const presence = offers === 'offline' ? { active: false, activeAt: 1 } : { active: true, activeAt: Date.now() };
    const fixture = createMachineFixture();
    const machine = createMachineFixture({ id: 'navigation-machine', ...presence, storageMode: 'plain',
        metadata: { ...fixture.metadata!, displayName: 'Studio' } });
    const other = { ...machine, id: 'other-machine', metadata: { ...machine.metadata!, displayName: 'Attic' } };
    const machines = offers === 'nothing' ? [] : offers === 'offline' ? [machine] : [machine, other];
    storage.setState({ isDataReady: true, isSessionDraftsReady: true, machines: Object.fromEntries(machines.map(row => [row.id, row])),
        machineListByServerId: { [serverId]: machines }, machineListStatusByServerId: { [serverId]: 'idle' },
        settingsScope: scope, settings: { ...settings, voice: { ...settings.voice, visual: { ...settings.voice.visual, summonShare, defaultAccess: 'see' } } },
    });
    await publishMachineInventoryForTest(scope, machines);
    const display = { kind: 'display', displayId: ':77' } as const;
    const window = { kind: 'window', displayId: ':77', pid: 123, windowId: 456 } as const;
    const grants = { capture: 'granted', input: 'granted' };
    let selected: unknown = { consentGranted: false, approvalDisplay: { machineDisplayName: 'Studio', requiresTargetSelection: true } };
    probe.rpc.mockImplementation(async ({ payload }) => {
        switch (payload?.actionId) {
            case 'computer.target.get': return { protocolVersion: 1, result: selected };
            case 'computer.targets.list': return { protocolVersion: 1, result: { grants, targets: [
                { target: display, title: 'Desk' }, ...(offers === 'window' ? [{ target: window, title: 'Editor' }] : []),
            ] } };
            case 'computer.target.select': return { protocolVersion: 1, result: selected = { consentGranted: true, access: payload.input.access,
                selectedTarget: payload.input.target, provider: 'cua', sourceId: 'computer:1',
                approvalDisplay: { machineDisplayName: 'Studio', requiresTargetSelection: false } } };
            case 'computer.control.status': return { protocolVersion: 1, result: { target: payload.input.target ?? display, provider: 'cua',
                sourceId: 'computer:1', controller: 'idle', controlEpoch: 0, stopping: false, uncertain: false } };
            default: return new Promise(() => {});
        }
    });
    setVoiceSessionSnapshot({ adapterId: 'local_conversation', sessionId: 'voice-1', status: 'connected', mode: 'idle', canStop: true },
        null, { accountScope: scope, conversationScope: null });
    const feature = await getRegisteredVoiceVisualFeature();
    if (!feature?.available) return;
    const screen = await renderScreen(<AuthProvider initialCredentials={connection.credentials}>
        <ModalProvider><VoiceSharingTrigger canUseBrowserTools={false} processor="Local" /></ModalProvider>
    </AuthProvider>);
    onTestFinished(() => screen.unmount());
    const card = (name: string) => screen.findByTestId(`voice-show-happier-${name}`);
    const press = (name: string) => screen.pressByTestIdAsync(`voice-show-happier-${name}`);
    const listed = () => probe.rpc.mock.calls.map(([request]) => request)
        .filter(request => request.payload?.actionId === 'computer.targets.list').map(request => request.machineId);
    const asked = () => probe.rpc.mock.calls.map(([request]) => request.payload).filter(payload => payload?.actionId === 'computer.target.select');
    // The preference opens the card by itself, on its own kind of source.
    await vi.waitFor(() => expect(screen.findByTestId('voice-show-happier')).not.toBeNull());
    expect(card('display-exposure') !== null).toBe(summonShare === 'whole_display');
    // This call has no Browser to work in, so the card offers none.
    expect(card('tab:browser')).toBeNull();
    if (offers === 'nothing') {
        await vi.waitFor(() => expect(card('no-machines')).not.toBeNull());
        expect(card('share')!.props.disabled).toBe(true);
        return;
    }
    if (offers === 'offline') {
        // The Account has a computer: it is named with the machine picker's own word, and nothing asks it.
        await vi.waitFor(() => expect(card(`machine:${machine.id}`)).not.toBeNull());
        expect(screen.getTextContent()).toContain('Studio');
        expect(screen.getTextContent()).toContain('settingsOverview.machineOffline');
        expect(card('no-machines')).toBeNull();
        expect(card('share')!.props.disabled).toBe(true);
        expect(listed()).toEqual([]);
        return;
    }
    if (offers === 'display') {
        await vi.waitFor(() => expect(card('computer-empty')).not.toBeNull());
        expect(card('share')!.props.disabled).toBe(true);
        await press('tab:display');
    }
    await vi.waitFor(() => expect(card('share')!.props.disabled).toBeFalsy());
    // Listing starts a computer's driver, so only one is asked; another when the person opens it.
    expect(listed()).toEqual([machine.id]);
    const source = offers === 'display' ? other : machine;
    if (source === other) {
        await press(`machine:${other.id}`);
        await vi.waitFor(() => expect(card('share')!.props.disabled).toBeFalsy());
        expect(listed()).toEqual([machine.id, other.id]);
    }
    const sharesWindow = summonShare === 'front_window' && offers === 'window';
    if (sharesWindow) {
        // Letting Voice click is its own yes; keeping See only goes back to the card with nothing shared.
        const confirm = vi.mocked(Modal.confirm);
        confirm.mockClear();
        confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        await press('access:use');
        await press('share');
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(asked()).toEqual([]);
        await press('access:use');
        await press('share');
        expect(confirm).toHaveBeenCalledTimes(2);
    } else {
        // A whole display is asked again on its own page, where using it is off until the person turns it on.
        await press('share');
        expect(card('display-question')).not.toBeNull();
        expect(asked()).toEqual([]);
        const [viewing, input] = screen.root.findAllByType(Switch);
        expect([viewing!.props.value, input!.props.value]).toEqual([true, false]);
        if (offers === 'window') await act(async () => { input!.props.onValueChange!(true); });
        await press('share-display');
    }
    const target = sharesWindow ? window : display;
    await vi.waitFor(() => expect(feature.readComputerShare()).toMatchObject({
        access: offers === 'window' ? 'use' : 'see', title: sharesWindow ? 'Editor' : 'Desk', source: { machineId: source.id, target },
    }));
    expect(asked()).toEqual([expect.objectContaining({ input: expect.objectContaining({ target, agentConsent: true }) })]);
    // The Machine's page holds the live picture; the card is done.
    expect(probe.push).toHaveBeenCalledOnce();
    expect(new URL(probe.push.mock.calls[0]![0], 'https://app.example.test').pathname).toBe(`/machines/${source.id}/computer`);
    expect(screen.findByTestId('voice-show-happier')).toBeNull();
    // The page says what the person allowed Voice, also where the computer itself would allow more.
    const page = await renderScreen(<AuthProvider initialCredentials={connection.credentials}>
        <MachineComputerScreen serverId={connection.serverId} machineId={source.id} />
    </AuthProvider>);
    await vi.waitFor(() => expect(page.getTextContent())
        .toContain(`computerUse.presentation.${offers === 'window' ? 'agentCanUse' : 'agentCanSee'}(agent=voicePresence.title`));
    // Escape takes control exactly where the page offers Take control.
    const interrupts = () => probe.rpc.mock.calls.filter(([request]) => request.payload?.actionId === 'computer.control.interrupt').length;
    const escape = () => act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    expect(page.findByTestId('machine-computer-screen-presence-take-control') !== null).toBe(offers === 'window');
    if (offers === 'display') {
        await escape();
        expect(interrupts()).toBe(0);
    }
    // It opens by itself once: with the share ended, the person asks for it.
    await act(async () => {
        if (!sharesWindow) return feature.stopSharing(feature.readComputerShare()!);
        publishComputerStreamReceipt({ serverId: connection.serverId, machineId: source.id, source: { kind: 'machine-person', personId: 'owner' } },
            'computer:1', { terminal: true, reasonCode: 'target_not_found' });
    });
    expect(feature.readComputerShare()).toBeNull();
    if (!sharesWindow) {
        // Voice is gone and no agent ever had it: the page names nobody and offers no control to take.
        await vi.waitFor(() => expect(page.getTextContent()).toContain('computerUse.presentation.openHere('));
        expect(page.getTextContent()).toContain('computerUse.presentation.openHereDetail');
        expect(page.getTextContent()).not.toMatch(/agentCan(Use|See)|presentation\.canSee|seeOnly/);
        expect(page.findByTestId('machine-computer-screen-presence-take-control')).toBeNull();
        await escape();
        expect(interrupts()).toBe(0);
    }
    await page.unmount();
    // A window that closed by itself is said; the person's own Stop needs no reason.
    expect(feature.readComputerWindowClosed()).toBe(sharesWindow);
    expect(screen.findByTestId('voice-show-happier')).toBeNull();
    const before = listed().length;
    await screen.pressByTestIdAsync('voice-sharing-trigger');
    expect(screen.findByTestId('voice-show-happier')).not.toBeNull();
    // It starts at the computer that was shared last.
    await vi.waitFor(() => expect(listed().slice(before)).toEqual([source.id]));
});
