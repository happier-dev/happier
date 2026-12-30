import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { createMachineFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { ACCOUNT_MODE_DOWNGRADE_UNVERIFIED } from '@happier-dev/protocol/account/encryptionMode';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import type { MachinePageState } from './machinePageContext';

installDisconnectedServerSocketBoundary();
const boundary = vi.hoisted(() => ({ rpc: vi.fn<() => Promise<unknown>>(() => new Promise(() => {})) }));
// Machine RPC is the external network boundary; the scope, readiness and page logic stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(boundary.rpc);
});
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { ModalProvider } = await import('@/modal');
const { storage } = await import('@/sync/domains/state/storageStore');
const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { MachinePageStateContext } = await import('./machinePageContext');
const { MachineOverview } = await import('./MachineOverview');
const { MachineWorkingCountsProvider } = await import('@/components/machines/work/machineWorkingCounts');
const { machineResourceStore } = await import('@/sync/domains/machines/resources/machineResourceStore');
const { useManagedEnrolledMachine } = await import('@/components/settings/machines/managed/ManagedMachineSections');
const { recordMachineRequestFailed, recordMachineRequestSucceeded, clearMachineRequestReachabilityForTest } = await import('@/sync/domains/machines/reachability/machineReachability');
const { useMachineDaemonReadTarget, useMachineDaemonReadTargets } = await import('@/sync/domains/machines/useMachineDaemonReadTarget');
const { useMachineWidgetMachine } = await import('../widgets/machineWidgetKit');
const { MachineDaemonSection } = await import('../daemon/MachineDaemonSection');
const { t } = await import('@/text');
const { MachineWorkHereSection } = await import('./MachineWorkHereSection');
const { MachineVitalsOverview } = await import('../vitals/MachineVitalsOverview');
const { ItemList } = await import('@/components/ui/lists/ItemList');

let accountConnection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;
afterEach(async () => { standardCleanup(); machineResourceStore.reset(); boundary.rpc.mockReset(); boundary.rpc.mockImplementation(() => new Promise(() => {})); clearMachineRequestReachabilityForTest(); await accountConnection?.dispose(); accountConnection = null; });

it('retains known presence across socket withdrawal and changes daemon read admission only for its exact Account observations', async () => {
    const homeId = await home.addHome({ name: 'Presence Home', serverUrl: 'https://resource-presence.test', accountId: 'owner' });
    accountConnection = await restoreServerAccountForTest({ serverUrl: 'https://resource-presence.test', accountId: 'owner', request: home.request });
    const serverId = accountConnection.serverId;
    const machine = createMachineFixture({ id: 'presence-machine', active: true, activeAt: Date.now(), storageMode: 'plain',
        access: { custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine]);
    const hook = await renderHook(() => ({
        read: useMachineDaemonReadTarget({ serverId, machineId: machine.id }),
        fleet: useMachineDaemonReadTargets({ serverId, machineIds: [machine.id] }),
        widget: useMachineWidgetMachine({ serverId, machineId: machine.id }),
    }));
    await vi.waitFor(() => expect(hook.getCurrent().read.accountBinding?.isCurrent()).toBe(true));
    recordMachineRequestSucceeded({ serverId, accountId: 'owner', machineId: machine.id });
    await vi.waitFor(() => expect(hook.getCurrent().read.enabled).toBe(true));
    const scope = { serverId, accountId: 'owner' };
    // a4df3f74f0: socket loss supplies no new Machine activity or request fact.
    expect(hook.getCurrent().read).toMatchObject({ enabled: true, offline: false });
    expect(hook.getCurrent().fleet[0]).toMatchObject({ enabled: true, offline: false });
    expect(hook.getCurrent().widget.online).toBe(true);
    const daemon = await renderScreen(<MachineDaemonSection serverId={serverId} machine={machine} />);
    expect(daemon.findByProps({ title: t('machine.status') }).props.detail).toBe(t('machine.daemonStatus.likelyAlive'));
    expect(daemon.findByTestId('machine-detail-stop-daemon-button')?.props.disabled).toBe(false);
    await act(async () => { recordMachineRequestFailed({ ...scope, accountId: 'other', machineId: machine.id }); });
    expect(hook.getCurrent().read).toMatchObject({ enabled: true, offline: false });
    expect(hook.getCurrent().fleet[0]).toMatchObject({ enabled: true, offline: false });
    expect(hook.getCurrent().widget.online).toBe(true);
    await act(async () => { recordMachineRequestFailed({ ...scope, machineId: machine.id }); });
    expect(hook.getCurrent().read).toMatchObject({ enabled: false, offline: true });
    expect(hook.getCurrent().fleet[0]).toMatchObject({ enabled: false, offline: true });
    expect(hook.getCurrent().widget.online).toBe(false);
    expect(daemon.findByProps({ title: t('machine.status') }).props.detail).toBe(t('machine.daemonStatus.stopped'));
    expect(daemon.findByTestId('machine-detail-stop-daemon-button')?.props.disabled).toBe(true);
    await act(async () => {
        recordMachineRequestSucceeded({ ...scope, accountId: 'other', machineId: machine.id });
    });
    expect(hook.getCurrent().read).toMatchObject({ enabled: false, offline: true });
    expect(hook.getCurrent().fleet[0]).toMatchObject({ enabled: false, offline: true });
    expect(hook.getCurrent().widget.online).toBe(false);
    await act(async () => { recordMachineRequestSucceeded({ ...scope, machineId: machine.id }); });
    expect(hook.getCurrent().read).toMatchObject({ enabled: true, offline: false });
    expect(hook.getCurrent().fleet[0]).toMatchObject({ enabled: true, offline: false });
    expect(hook.getCurrent().widget.online).toBe(true);
    await act(async () => { await publishMachineInventoryForTest(scope, []); });
    expect(hook.getCurrent().read).toMatchObject({ enabled: false, offline: false });
    expect(hook.getCurrent().fleet[0]).toMatchObject({ enabled: false, offline: false });
    expect(hook.getCurrent().widget.online).toBeNull();
    expect(daemon.findByProps({ title: t('machine.status') }).props.detail).toBe(t('common.unknown'));
    expect(daemon.findByTestId('machine-detail-stop-daemon-button')?.props.disabled).toBe(true);
});

it('hides daemon Stop from a Use viewer while retaining status facts', async () => {
    const machine = createMachineFixture({ id: 'viewer-machine', access: {
        custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'use', resourceMode: 'plain', accessState: 'ready',
    } });
    const daemon = await renderScreen(<MachineDaemonSection serverId="viewer-home" machine={machine} />);
    expect(daemon.findByProps({ title: t('machine.status') })).not.toBeNull();
    expect(daemon.findByTestId('machine-detail-stop-daemon')).toBeNull();
});

it('shares the Account-qualified Overview sample and retries the same retained read from the range bar on its charts', async () => {
    const homeId = await home.addHome({ name: 'Freshness Home', serverUrl: 'https://overview-freshness.test', accountId: 'owner' });
    // The real resource Action needs the Home's authenticated runtime authority as well as stored credentials.
    home.answer(homeId, '/v1/machines', { body: [], respondAfter: new Promise<void>(() => {}) });
    accountConnection = await restoreServerAccountForTest({ serverUrl: 'https://overview-freshness.test', accountId: 'owner', request: home.request });
    const serverId = accountConnection.serverId;
    const machine = createMachineFixture({ id: 'freshness-machine', active: true, activeAt: Date.now(), presenceProtocolVersion: 1, storageMode: 'plain' });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine]);
    const authority = await renderHook(() => ({ binding: useServerCredentialAccountScopeBinding(serverId).binding,
        managedEnrolled: useManagedEnrolledMachine({ enrolledMachineId: machine.id, serverId }) }));
    await vi.waitFor(() => expect(authority.getCurrent().binding?.isCurrent()).toBe(true));
    recordMachineRequestSucceeded({ serverId: authority.getCurrent().binding!.scope.serverId, accountId: authority.getCurrent().binding!.scope.accountId, machineId: machine.id });
    const key = { serverId, expectedAccountId: 'owner', machineId: machine.id, view: 'overview' as const };
    let sampledAt = Date.now() - 60_000;
    let snapshot = { state: 'reporting', sample: { v: 1, sampledAt, intervalMs: 15_000,
        cpu: { reported: true, busyPct: 12 },
        memory: { reported: true, totalBytes: 128e9, availableBytes: 71e9, usedBytes: 57e9, pressure: { level: 'calm', source: 'psi' } },
        disk: { reported: true, volumes: [] }, network: { reported: true, rxBps: 12, txBps: 3 } },
        series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] }, attention: { level: 'calm', reasons: [] } };
    boundary.rpc.mockResolvedValue(snapshot);
    await machineResourceStore.read(key);
    expect(machineResourceStore.getState(key).status).toBe('ready');
    const state = { target: { machineId: machine.id, requestedServerId: serverId, serverId, activeServerId: serverId, machine,
        machineName: 'Freshness Machine', machineSentenceName: 'Freshness Machine', isServerSwitching: false, isHydratingMachine: false, switchReady: true },
        managedEnrolled: authority.getCurrent().managedEnrolled, refreshKey: 0, reload: async () => {} } satisfies MachinePageState;
    const screen = await renderScreen(<MachinePageStateContext.Provider value={state}>
        <ItemList><MachineVitalsOverview serverId={serverId} machine={machine} machineName="Freshness Machine" online /></ItemList>
    </MachinePageStateContext.Provider>);
    expect(screen.findByTestId('machine-vitals-retry')).not.toBeNull();
    expect(screen.findByTestId('machine-vitals-range:1h')).not.toBeNull();
    const pending = createDeferred<unknown>();
    boundary.rpc.mockImplementation(() => pending.promise);
    let refreshing!: Promise<void>;
    await act(async () => { refreshing = machineResourceStore.retry(key); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-vitals-checking')).not.toBeNull()); });
    expect(screen.findByTestId('machine-vitals-retry')).toBeNull();
    sampledAt = Date.now();
    snapshot = { ...snapshot, sample: { ...snapshot.sample, sampledAt } };
    await act(async () => { pending.resolve(snapshot); await refreshing; });
    // The retained read settled: no longer checking, and the bar says the sample it now holds. Live also needs a
    // presented surface's demand, which this bare body render does not hold.
    await vi.waitFor(() => expect(screen.findByTestId('machine-vitals-checking')).toBeNull());
    expect(machineResourceStore.getState(key).snapshot?.sample?.sampledAt).toBe(sampledAt);
    boundary.rpc.mockRejectedValue(new Error('transport unavailable'));
    await act(async () => { await machineResourceStore.retry(key); });
    expect(machineResourceStore.getState(key).snapshot?.sample?.sampledAt).toBe(sampledAt);
    expect(screen.findByTestId('machine-vitals-retry')).not.toBeNull();
    boundary.rpc.mockResolvedValue(snapshot);
    const readsBefore = boundary.rpc.mock.calls.length;
    await screen.pressByTestIdAsync('machine-vitals-retry');
    // Retry on the charts' bar reads again through the Machine boundary (the Overview's own read owner).
    await vi.waitFor(() => expect(boundary.rpc.mock.calls.length).toBeGreaterThan(readsBefore));
});

it('uses the page Home credential scope rather than treating a reachable Machine as unavailable', async () => {
    const homeId = await home.addHome({ name: 'Overview Home', serverUrl: 'https://overview-scope.test', accountId: 'owner' });
    accountConnection = await restoreServerAccountForTest({ serverUrl: 'https://overview-scope.test', accountId: 'owner', request: home.request });
    const serverId = accountConnection.serverId;
    // The daemon can publish that it reports vitals before this App has read any sample.
    const machine = createMachineFixture({ id: 'overview-machine', active: true, activeAt: Date.now(), storageMode: 'plain',
        daemonStateVersion: 1, daemonState: { resources: { v: 1, vitals: { state: 'reporting' } } } });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine]);
    const authority = await renderHook(() => ({ binding: useServerCredentialAccountScopeBinding(serverId).binding,
        managedEnrolled: useManagedEnrolledMachine({ enrolledMachineId: machine.id, serverId }) }));
    await vi.waitFor(() => expect(authority.getCurrent().binding?.isCurrent()).toBe(true));
    recordMachineRequestSucceeded({ serverId: authority.getCurrent().binding!.scope.serverId, accountId: authority.getCurrent().binding!.scope.accountId, machineId: machine.id });
    const state = {
        target: { machineId: machine.id, requestedServerId: serverId, serverId, activeServerId: serverId, machine,
            machineName: 'Overview Machine', machineSentenceName: 'Overview Machine', isServerSwitching: false, isHydratingMachine: false, switchReady: true },
        managedEnrolled: authority.getCurrent().managedEnrolled, refreshKey: 0, reload: async () => {},
    } satisfies MachinePageState;
    const frame = (state: MachinePageState, online = true) => (
        <AuthProvider initialCredentials={{ token: `e30.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature` }}>
            <ModalProvider><MachineWorkingCountsProvider><MachinePageStateContext.Provider value={state}>
                <MachineOverview serverId={serverId} machineId={machine.id} machineName="Overview Machine" online={online}
                    params={{ id: 'overview' }} setParams={() => {}} />
            </MachinePageStateContext.Provider></MachineWorkingCountsProvider></ModalProvider>
        </AuthProvider>
    );
    const screen = await renderScreen(frame(state));
    expect(screen.findByTestId('machine-setup-tile-guard')).not.toBeNull();
    expect(screen.findByTestId('machine-detail-unavailable')).toBeNull();
    // The resting Ask line ends with where the question goes (lab b1).
    expect(JSON.stringify(screen.findByTestId('machine-resources-ask.line.target')?.props.children)).toContain('Overview Machine');
    // Work first (owner 2026-11-05, MPG-8 amendment): what the machine takes on and runs comes before its vitals.
    // The vitals body is a memo component; the rendered node carries its inner function.
    const vitalsType = (MachineVitalsOverview as unknown as { type: unknown }).type;
    const workType = (MachineWorkHereSection as unknown as { type: unknown }).type;
    const order = screen.findAll(node => node.type === workType || node.type === vitalsType)
        .map(node => node.type === vitalsType ? 'vitals' : 'work');
    // Vitals lead the Overview (machine-surfaces-1204 b1); Work here follows them.
    expect(order).toEqual(['vitals', 'work']);
    const refusedMachine = {
        ...machine,
        operationProtocolCapabilities: { enrollmentRecovery: ACCOUNT_MODE_DOWNGRADE_UNVERIFIED },
        operationProtocolCapabilitiesRevision: 1,
    };
    await screen.update(frame({ ...state, target: { ...state.target, machine: { ...refusedMachine, isShared: false } } }));
    expect(screen.findByTestId('machine-detail-enrollment-recovery')).not.toBeNull();
    expect(screen.getTextContent()).toMatch(/happier\s+auth\s+keep-encryption-keys/);
    await screen.update(frame({ ...state, target: { ...state.target, machine: { ...refusedMachine, isShared: true } } }));
    expect(screen.findByTestId('machine-detail-enrollment-recovery')).not.toBeNull();
    expect(screen.getTextContent()).toContain(t('machineDetailPage.recovery.enrollmentMember'));
    expect(screen.getTextContent()).not.toMatch(/happier\s+auth\s+keep-encryption-keys/);
    await screen.update(frame({ ...state, target: { ...state.target, machine: { ...refusedMachine,
        operationProtocolCapabilities: { enrollmentRecovery: null }, operationProtocolCapabilitiesRevision: 2 } } }));
    expect(screen.findByTestId('machine-detail-enrollment-recovery')).toBeNull();
    await act(async () => { recordMachineRequestFailed({ ...authority.getCurrent().binding!.scope, machineId: machine.id }); });
    await screen.update(frame(state, false));
    // Offline is said once, by the quiet banner above what the machine last reported (lab `rv` OS 3), never by the
    // checks for a machine that is online but cannot start sessions.
    expect(screen.findByTestId('machine-detail-unavailable')).toBeNull();
    expect(screen.findByTestId('machine-vitals-offline')).not.toBeNull();
    // One banner names the machine and the way back (lab b6): the daemon status check, then the update, as commands.
    // The header already says "Can't reach from this Home"; the banner says it once more only to name the machine.
    expect(screen.getTextContent()).toContain(t('machineDetailPage.unreachableBannerTitle', { machine: 'Overview Machine' }));
    expect(screen.getTextContent()).not.toContain(t('settingsOverview.machineUnreachableFromHome'));
    expect(screen.getTextContent()).not.toContain(t('machineDetailPage.offlineBannerTitle', { machine: 'Overview Machine' }));
    expect(screen.getTextContent()).not.toContain(t('pluginSurfaces.originReason.home_unreachable'));
    const suggestions = (await import('@/components/hub/composer/suggestions/HubComposerSuggestions')).HubComposerSuggestionList;
    expect(screen.findAll(node => node.type === Reflect.get(suggestions, 'type')).flatMap(node => node.props.suggestions)
        .some(entry => entry.kind === 'notifyWhenBack')).toBe(false);
    const offlineMachine = { ...machine, active: false, activeAt: Date.now() - 60_000 };
    await act(async () => { await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [offlineMachine]); });
    await screen.update(frame({ ...state, target: { ...state.target, machine: offlineMachine } }, false));
    expect(screen.getTextContent()).toContain(t('machineDetailPage.offlineBannerTitle', { machine: 'Overview Machine' }));
    expect(screen.getTextContent()).not.toContain(t('pluginSurfaces.originReason.home_unreachable'));
    expect(screen.findAll(node => node.type === Reflect.get(suggestions, 'type')).flatMap(node => node.props.suggestions)
        .some(entry => entry.kind === 'notifyWhenBack')).toBe(true);
    expect(screen.findByTestId('machine-vitals-offline.description.code.0')?.props.children).toBe('happier\u00a0daemon\u00a0status');
    expect(screen.findByTestId('machine-vitals-offline.description.code.1')?.props.children).toBe('happier\u00a0self\u00a0update');
    const vitalsOrder = () => screen.findAll(node => node.type === workType || node.type === vitalsType)
        .map(node => node.type === vitalsType ? 'vitals' : 'work');
    // The offline banner is the cause, so the vitals body that carries it leads the page.
    expect(vitalsOrder()).toEqual(['vitals', 'work']);
    // A created machine still running whose Happier went quiet says so once, on its recovery row (TH D6): the vitals
    // body adds no second offline banner.
    const { ManagedMachineFullV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachineV1');
    const runningGuest = ManagedMachineFullV1Schema.parse({ id: 'managed-overview', homeId: 'home', custodianAccountId: 'owner',
        launch: { provider: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, name: 'Overview Machine', choices: {} },
        allocation: 'bound', creationState: 'active', enrolledMachineId: machine.id,
        resource: { contributionRef: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, value: {} },
        observation: { observedAt: 1, availability: 'present', power: 'running', storage: 'retained' },
        desired: 'start', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
    await screen.update(frame({ ...state, managedEnrolled: { ...state.managedEnrolled, machine: runningGuest } }, false));
    expect(screen.findByTestId('machine-vitals-offline')).toBeNull();
    // Its own state row explains it (Asleep and what starts it, or the recovery) above the vitals, which keep their place.
    expect(vitalsOrder()).toEqual(['vitals', 'work']);
});

it('says what wakes a created machine that is asleep when this Account cannot read its managed record', async () => {
    const homeId = await home.addHome({ name: 'Wake Home', serverUrl: 'https://overview-wake.test', accountId: 'owner' });
    accountConnection = await restoreServerAccountForTest({ serverUrl: 'https://overview-wake.test', accountId: 'owner', request: home.request });
    const serverId = accountConnection.serverId;
    const machine = createMachineFixture({ id: 'wake-machine', active: false, storageMode: 'plain',
        managedMachineRef: { homeId, managedId: 'managed-elsewhere' },
        managedInputRuntime: { nativeReady: false, wakeState: 'asleep', state: 'asleep', asleepWake: 'onSend' } });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine]);
    const authority = await renderHook(() => useManagedEnrolledMachine({ enrolledMachineId: machine.id, serverId }));
    const state = (status: 'loading' | 'ready') => ({
        target: { machineId: machine.id, requestedServerId: serverId, serverId, activeServerId: serverId, machine,
            machineName: 'Lima', machineSentenceName: 'Lima', isServerSwitching: false, isHydratingMachine: false, switchReady: true },
        managedEnrolled: { ...authority.getCurrent(), machine: undefined, entry: { accountId: 'owner', machines: [], status } },
        refreshKey: 0, reload: async () => {},
    } satisfies MachinePageState);
    const frame = (value: MachinePageState) => (
        <AuthProvider initialCredentials={{ token: `e30.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature` }}>
            <ModalProvider><MachineWorkingCountsProvider><MachinePageStateContext.Provider value={value}>
                <MachineOverview serverId={serverId} machineId={machine.id} machineName="Lima" online={false}
                    params={{ id: 'overview' }} setParams={() => {}} />
            </MachinePageStateContext.Provider></MachineWorkingCountsProvider></ModalProvider>
        </AuthProvider>
    );
    // While the managed record is still being read, nothing claims a wake rule that record may say differently.
    const screen = await renderScreen(frame(state('loading')));
    expect(screen.getTextContent()).not.toContain(t('managedPower.asleepWakesOnSend'));
    // The picker says it starts when you send; the detail says the same rule, from the Home's projected wake.
    await screen.update(frame(state('ready')));
    expect(screen.getTextContent()).toContain(t('managedPower.asleepWakesOnSend'));
    // Asleep is not offline: nobody can type a command there, so the page doesn't ask for one.
    expect(screen.findByTestId('machine-vitals-offline')).toBeNull();
    expect(screen.getTextContent()).not.toMatch(/happier\s+daemon\s+status/);
});
