import { SHARE_SHEET_HOST } from '@/components/sharing/shareSheetHost';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { MachineAccessGrantsListResponseV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { createMachineFixture, findTestInstanceByTypeWithProps, renderScreen } from '@/dev/testkit';
import { createServedHomeAccountToken, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { ShareSheet } from '@happier-dev/plugin-ui/components';
import { MachineAdminPowerSection } from '@/components/machines/security/MachineAdminPowerSection';
import { Item } from '@/components/ui/lists/Item';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createMachineShareAdapter } from './machineShareAdapter';
import { describeMachineRemovalConsequences, useMachineShareController } from './useMachineShareController';
import { presentMachineShareFailure } from './machineShareFailure';
import { t } from '@/text';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { getStorage } from '@/sync/domains/state/storage';
import { teamCapabilitiesFixture, teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { renderHook } from '@/dev/testkit/hooks/renderHook';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true });
});
const nativeReview = vi.hoisted(() => ({ answer: true }));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    const boundary = createModalModuleMock({ renderCustomModals: true, spies: { confirm: vi.fn(async () => true) } });
    const show = boundary.spies.show.getMockImplementation()!;
    boundary.spies.show.mockImplementation(config => {
        const id = show(config);
        if (config.chrome?.testID === 'actions.confirmation-review.modal') {
            const answer = nativeReview.answer;
            nativeReview.answer = true;
            queueMicrotask(() => {
                if (typeof config.props?.onAnswer === 'function') config.props.onAnswer(answer);
                boundary.module.Modal.hide(id);
            });
        }
        return id;
    });
    return boundary.module;
});
// Resolve the real Action and review graphs before per-case interaction deadlines.
const restoreActionExecutorLoader = await (await import('@/dev/testkit/harness/actionHomesHttpHarness')).installRealActionExecutorModuleLoader();
await import('@/components/approvals/ActionConfirmationReview');
afterAll(restoreActionExecutorLoader);

const bob = { kind: 'account' as const, accountId: 'bob' };
const machineDetail = createPlainMachineRowFixture({ id: 'machine', accountId: 'alice' });
const initial: MachineAccessGrantsListResponseV1 = {
    machineId: 'machine', custodian: { accountId: 'alice', displayName: 'Alice' },
    access: { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
    canManage: true, ownDirectGrant: false, ownAccessSources: [],
    grants: [{ machineId: 'machine', principal: bob, level: 'view', display: { name: 'Bob' }, readiness: 'ready',
        audience: [{ accountId: 'bob', displayName: 'Bob', readiness: 'ready', reason: null, canPrepareKeys: false }],
        removal: { losesAccessAccountIds: ['bob'] } }],
};

describe('Machine removal consequences', () => {
    const bobGrant = { accountId: 'bob', name: 'Bob' };

    it('names who loses access and the work each of them has running, with the natural boundary', () => {
        expect(describeMachineRemovalConsequences({ machine: 'Devbox', people: [bobGrant, { accountId: 'cara', name: 'Cara' }],
            requesters: [{ accountId: 'bob', displayName: 'Bob', sessions: 2, tasks: 1, terminals: 1 },
                { accountId: 'dana', displayName: 'Dana', sessions: 3, tasks: 0, terminals: 0 }] }))
            .toEqual([t('machines.sharing.effectiveLoss', { people: 'Bob, Cara', machine: 'Devbox' }),
                t('machines.sharing.removalWork', { person: 'Bob', work: `${t('machineWork.sessions', { count: 2 })} · ${t('machineWork.tasks', { count: 1 })} · ${t('machineWork.terminals', { count: 1 })}`, machine: 'Devbox' })]);
    });

    it('claims no running work when it could not be read or there is none', () => {
        const effect = t('machines.sharing.effectiveLoss', { people: 'Bob', machine: 'Devbox' });
        expect(describeMachineRemovalConsequences({ machine: 'Devbox', people: [bobGrant], requesters: null })).toEqual([effect]);
        expect(describeMachineRemovalConsequences({ machine: 'Devbox', people: [bobGrant],
            requesters: [{ accountId: 'bob', displayName: 'Bob', sessions: 0, tasks: 0, terminals: 0 }] })).toEqual([effect]);
    });

    it('says they keep access another way when nobody loses their last access', () => {
        expect(describeMachineRemovalConsequences({ machine: 'Devbox', people: [], requesters: null })).toEqual([t('machines.sharing.overlap')]);
    });
});

describe('Machine sharing through the canonical controller and sheet', () => {
    it('coalesces Home wakes while the Sharing tab is hidden and refreshes once on reveal', async () => {
        let snapshot = initial;
        const path = '/v1/machines/machine/access';
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-share-retained.test', accountId: 'alice' }],
            route: request => request.path === path && request.method === 'GET' ? Response.json(snapshot) : undefined });
        const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
        let latest: ReturnType<typeof useMachineShareController> | undefined;
        function Sharing() {
            latest = useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope });
            return null;
        }
        const tab = (active: boolean) => <PluginSurfaceFocusEligibilityProvider active={active}>
            <Sharing />
        </PluginSurfaceFocusEligibilityProvider>;
        const reads = () => home.requests.filter(request => request.path === path && request.method === 'GET').length;
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            screen = await renderScreen(tab(true));
            await vi.waitFor(() => expect(latest?.model.grants[0]?.level.value).toBe('view'));
            expect(reads()).toBe(1);
            await screen.update(tab(false));
            snapshot = { ...initial, grants: initial.grants.map(grant => ({ ...grant, level: 'admin' })) };
            await act(async () => { publishHomeAccountChange(scope.serverId, ['machine']); });
            await act(async () => { publishHomeAccountChange(scope.serverId, ['machine']); });
            expect(reads()).toBe(1);
            await screen.update(tab(true));
            await vi.waitFor(() => expect(latest?.model.grants[0]?.level.value).toBe('admin'));
            expect(reads()).toBe(2);
            await screen.update(tab(false));
            await screen.update(tab(true));
            expect(reads()).toBe(2);
        } finally { await screen?.unmount(); await home.dispose(); }
    });

    it('keeps an inactive resource audience unread and withdraws it when its accepted Account closes', async () => {
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-audience-demand.test', accountId: 'alice' }],
            route: request => request.path === '/v1/machines/machine/access' && request.method === 'GET' ? Response.json(initial) : undefined });
        const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
        const mount = () => renderHook(({ active }: { active: boolean }) => useMachineShareController({
            machineId: 'machine', machineName: 'Devbox', scope: active ? scope : null,
        }), { initialProps: { active: false } });
        let hook: Awaited<ReturnType<typeof mount>> | undefined;
        try {
            const mounted = await mount();
            hook = mounted;
            // Account bootstrap is independent of this exact Machine audience read.
            const reads = () => home.requests.filter(request => request.path === '/v1/machines/machine/access');
            expect(reads()).toEqual([]);
            expect(mounted.getCurrent().grantCount).toBeUndefined();
            expect(mounted.getCurrent().audience).toBeUndefined();
            await mounted.rerender({ active: true });
            await vi.waitFor(() => expect(mounted.getCurrent().audience).toEqual([{ kind: 'account', accountId: 'alice' }, bob]));
            expect(mounted.getCurrent().grantCount).toBe(1);
            await mounted.rerender({ active: false });
            expect(mounted.getCurrent().audience).toBeUndefined();
            expect(mounted.getCurrent().response).toBeNull();
            expect(mounted.getCurrent().grantCount).toBeUndefined();
            const beforeRetry = reads().length;
            await act(async () => { await mounted.getCurrent().retryContent(); });
            expect(reads()).toHaveLength(beforeRetry);
        } finally { await hook?.unmount(); await home.dispose(); }
    });
    it('publishes no new grant projection for five equal refreshes of 128 grants and retains unchanged rows on a real change', async () => {
        let snapshot: MachineAccessGrantsListResponseV1 = { ...initial, grants: Array.from({ length: 128 }, (_, index) => ({
            ...initial.grants[0]!, principal: { kind: 'account', accountId: `person-${index}` },
            display: { name: `Person ${index}` }, audience: [], removal: { losesAccessAccountIds: [`person-${index}`] },
        })) };
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-share-identity.test', accountId: 'alice' }],
            route: request => request.path === '/v1/machines/machine/access' && request.method === 'GET' ? Response.json(snapshot) : undefined });
        let hook: Awaited<ReturnType<typeof renderHook<ReturnType<typeof useMachineShareController>>>> | undefined;
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
            let projections = 0;
            hook = await renderHook(() => {
                const controller = useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope });
                React.useEffect(() => { projections += 1; }, [controller.model.grants]);
                return controller;
            });
            await vi.waitFor(() => expect(hook!.getCurrent().response?.grants).toHaveLength(128));
            const previous = hook.getCurrent();
            projections = 0;
            for (let index = 0; index < 5; index += 1) await act(async () => { await hook!.getCurrent().retryContent(); });
            expect(hook.getCurrent().response).toBe(previous.response);
            expect(hook.getCurrent().model.grants).toBe(previous.model.grants);
            expect(projections).toBe(0);
            snapshot = { ...snapshot, grants: snapshot.grants.map((grant, index) => index === 0 ? { ...grant, level: 'admin' } : grant) };
            await act(async () => { await hook!.getCurrent().retryContent(); });
            expect(hook.getCurrent().model.grants[0]?.level.value).toBe('admin');
            expect(hook.getCurrent().response?.grants[1]).toBe(previous.response?.grants[1]);
            expect(projections).toBe(1);
        } finally { await hook?.unmount(); await home.dispose(); }
    });
    it.each(['full', 'inline'] as const)('keeps isolation pending until the supported Machine policy arrives without changing grants (%s)', async (presentation) => {
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://guest-placement.test', accountId: 'alice' }],
            route: request => request.path === '/v1/machines/machine/access' && request.method === 'GET' ? Response.json(initial) : undefined });
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
            let current: ReturnType<typeof useMachineShareController> | undefined;
            function Surface() {
                current = useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope });
                return <><MachineAdminPowerSection serverId={scope.serverId} machineId="machine" machineName="Devbox"
                    online={true} metadataVersion={1} metadataReadable={true} canManage={true} shared={true} onOpenApproval={() => {}} />
                  <ShareSheet host={SHARE_SHEET_HOST} model={current.model} actions={current.actions}
                    adapter={createMachineShareAdapter({ machineName: 'Devbox', online: true, controller: current })}
                    presentation={presentation} testID="machine-share-editor" /></>;
            }
            screen = await renderScreen(<Surface />);
            await vi.waitFor(() => expect(current?.response?.canManage).toBe(true));
            // The page owns the introduction; the sheet's row (including its
            // measurement fallback) describes execution trust instead.
            expect(screen.getTextContent()).not.toContain(t('machines.sharing.description', { machine: 'Devbox' }));
            expect(current?.guestExecution.placement).toBeNull();
            // A cold isolation fact says it is pending, never the shared-user fallback.
            const pendingTrust = createMachineShareAdapter({ machineName: 'Devbox', online: true, controller: current! });
            expect(pendingTrust.notes).toContain(t('machineDetailPage.security.admin.isolationUnknown'));
            expect(pendingTrust.notes).not.toContain(t('machines.sharing.recipientTrustDetail', { machine: 'Devbox' }));
            for (const [platform, agentIsolation, placement, offer] of [
                ['linux', undefined, 'daemon', true],
                ['linux', { enabled: true }, 'sharedAgent', true],
                ['linux', { enabled: true, memberProvisioning: 'linuxUsersV1' }, 'member', false],
                ['linux', { enabled: false, memberProvisioning: 'linuxUsersV1' }, 'daemon', true],
                ['darwin', { enabled: false }, 'daemon', false],
                ['win32', { enabled: false }, 'daemon', false],
            ] as const) {
                const base = createMachineFixture({ id: 'machine' });
                await act(async () => getStorage().getState().applyMachines([
                    { ...base, metadata: { ...base.metadata!, platform, ...(agentIsolation ? { agentIsolation } : {}) } },
                ], true, { sourceServerId: scope.serverId }));
                expect(current?.guestExecution).toMatchObject({ placement, canEnableSeparateUsers: offer });
                // Isolation off: the share step tells the owner the people they add work as them; otherwise it says nothing of the kind.
                if (placement === 'daemon') expect.soft(screen.getTextContent()).toContain(t('machines.sharing.fallback.ownerLead', { machine: 'Devbox' }));
                else expect.soft(screen.getTextContent()).not.toContain(t('machines.sharing.fallback.ownerLead', { machine: 'Devbox' }));
                if (placement === 'member') {
                    expect.soft(screen.getTextContent()).toContain(t('machines.sharing.memberUsersLead', { machine: 'Devbox' }));
                    expect.soft(createMachineShareAdapter({ machineName: 'Devbox', online: true, controller: current! }).notes)
                        .toContain(t('machines.sharing.memberUsersDetail', { machine: 'Devbox' }));
                    expect.soft(screen.getTextContent()).not.toContain(t('machines.sharing.trustedOsLead', { machine: 'Devbox' }));
                    expect.soft(createMachineShareAdapter({ machineName: 'Devbox', online: true, controller: current! }).notes).not.toContain(t('machines.sharing.trustedOsDetail', { machine: 'Devbox' }));
                }
                if (placement === 'sharedAgent') {
                    expect.soft(screen.getTextContent()).toContain(t('machines.sharing.trustedOsLead', { machine: 'Devbox' }));
                    expect.soft(screen.getTextContent()).not.toContain(t('machines.sharing.fallback.lead', { machine: 'Devbox' }));
                }
            }
            const base = createMachineFixture({ id: 'machine' });
            await act(async () => getStorage().getState().applyMachines([
                { ...base, metadata: { ...base.metadata!, platform: 'linux', agentIsolation: { enabled: false } },
                    daemonState: { ...base.daemonState!, agentIsolation: { kind: 'unavailable', code: 'provisioning_unavailable' } } },
            ], true, { sourceServerId: scope.serverId }));
            // A successor's unavailable observation does not hide explicit review/repair.
            expect(current?.guestExecution.canEnableSeparateUsers).toBe(true);
            expect(screen.findAllByTestId('machine-share-separate-users-turn-on').length).toBeGreaterThan(0);
            // Security names the same policy as its one run-as value; the choice itself lives in Settings (owner, 12-04).
            await vi.waitFor(() => expect(findTestInstanceByTypeWithProps(screen!, Item, { testID: 'machine-security-admin-isolation' })?.props.detail)
                .toBe(t('machineDetailPage.security.admin.agentsRunAsDaemon')));
            expect(findTestInstanceByTypeWithProps(screen, Item, { testID: 'machine-security-admin-isolation' })?.props.subtitle)
                .toBe(t('machineDetailPage.security.admin.isolationOff'));
            expect(home.requests.filter(request => request.path.startsWith('/v1/machines/') && request.method !== 'GET')).toEqual([]);
        } finally {
            await screen?.unmount();
            getStorage().getState().applyMachines([], true, { sourceServerId: home.homes.machine!.id });
            const { clearMachineRequestReachabilityForTest } = await import('@/sync/domains/machines/reachability/machineReachability');
            clearMachineRequestReachabilityForTest();
            await home.dispose();
        }
    });

    it.each([
        ['content_unpublished', 'machines.sharing.unpublished', 'unavailable'],
        ['custodian_only', 'machines.sharing.custodianOnly', 'denied'],
        ['daemon_upgrade_required', 'machines.sharing.upgradeRequired', 'unavailable'],
    ] as const)(
        'says what a typed %s refusal means and who can fix it, without offering an ineffective retry', async (code, copy, kind) => {
            const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-closed-refusal.test', accountId: 'alice' }],
                route: request => request.path === '/v1/machines/machine/access' && request.method === 'GET'
                    ? Response.json({ kind: 'refused', code }) : undefined });
            let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
            let current: ReturnType<typeof useMachineShareController> | undefined;
            const { publishAppliedActiveServerSnapshot, publishAppliedActiveServerRuntimeAvailability } =
                await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
            const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
            const before = getStorage().getState();
            try {
                const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
                publishAppliedActiveServerSnapshot({ ...getActiveServerSnapshot(), serverId: scope.serverId }, true);
                // HTTP can return a definitive refusal before the Home socket finishes reconnecting.
                getStorage().setState({ endpointStatus: 'connecting', socketStatus: 'connecting' });
                function Surface() {
                    const controller = useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope });
                    current = controller;
                    return <ShareSheet host={SHARE_SHEET_HOST} model={controller.model} actions={controller.actions}
                        adapter={createMachineShareAdapter({ machineName: 'Devbox', online: true, controller, shared: true })}
                        presentation="full" testID="machine-share-editor" />;
                }
                screen = await renderScreen(<Surface />);
                await vi.waitFor(() => expect(current?.issue?.code).toBe(code));
                // Sharing cannot happen, so the cause leads and the trust explainer about sharing is not shown.
                expect(screen.getTextContent()).not.toContain(t('machines.sharing.recipientTrustLead', { machine: 'Devbox' }));
                expect(screen.getTextContent()).not.toContain(t('machines.sharing.trustedOsLead', { machine: 'Devbox' }));
                expect(current?.issue?.retryable).toBe(false);
                expect(current?.loading).toBe(false);
                expect(screen.getTextContent()).toContain(t(copy, { machine: 'Devbox' }));
                // Nothing failed: the sheet's message reads as unavailable until the owner acts, or as reserved to the owner.
                expect(screen.tree.findAll(node => node.props?.testID === 'machine-share-refused'
                    && typeof node.props?.kind === 'string')[0]?.props).toMatchObject({ kind, title: t(copy, { machine: 'Devbox' }) });
                expect(screen.tree.findAll(node => node.props?.testID === 'machine-share-read-error')).toHaveLength(0);
                expect(screen.getTextContent()).not.toContain(t('machines.sharing.unavailable', { machine: 'Devbox' }));
                expect(screen.getTextContent()).not.toContain(t('common.retry'));
                expect(home.requests.filter(request => request.path === '/v1/machines/machine/access')).toHaveLength(1);
                await act(async () => {
                    getStorage().setState({ endpointStatus: 'online', socketStatus: 'connected' });
                });
                expect(current?.issue?.code).toBe(code);
                expect(current?.loading).toBe(false);
                expect(home.requests.filter(request => request.path === '/v1/machines/machine/access')).toHaveLength(1);
            } finally {
                await screen?.unmount();
                publishAppliedActiveServerRuntimeAvailability(false);
                getStorage().setState({ endpointStatus: before.endpointStatus, socketStatus: before.socketStatus });
                await home.dispose();
            }
        });
    it('tells the person a machine is shared with whose user their work runs as, even without a readable census', async () => {
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-recipient-denied.test', accountId: 'bob' }],
            route: request => request.path === '/v1/machines/machine/access' && request.method === 'GET'
                ? Response.json({ kind: 'refused', code: 'access_denied' }) : undefined });
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        let current: ReturnType<typeof useMachineShareController> | undefined;
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'bob' };
            function Surface() {
                const controller = useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope });
                current = controller;
                return <ShareSheet host={SHARE_SHEET_HOST} model={controller.model} actions={controller.actions}
                    adapter={createMachineShareAdapter({ machineName: 'Devbox', online: true, controller, shared: true })}
                    presentation="full" testID="machine-share-editor" />;
            }
            screen = await renderScreen(<Surface />);
            await vi.waitFor(() => expect(current?.issue?.code).toBe('access_denied'));
            expect(screen.getTextContent()).toContain(t('machines.sharing.recipientTrustLead', { machine: 'Devbox' }));
            expect(screen.getTextContent()).not.toContain(t('machines.sharing.trustedOsLead', { machine: 'Devbox' }));
            for (const [agentIsolation, placement, detailKey] of [
                [{ enabled: false }, 'daemon', 'machines.sharing.fallback.lead'],
                [{ enabled: true }, 'sharedAgent', 'machines.sharing.trustedOsDetail'],
                [{ enabled: true, memberProvisioning: 'linuxUsersV1' }, 'member', 'machines.sharing.memberUsersDetail'],
            ] as const) {
                const base = createMachineFixture({ id: 'machine', isShared: true });
                await act(async () => getStorage().getState().applyMachines([
                    { ...base, metadata: { ...base.metadata!, platform: 'linux', agentIsolation } },
                ], true, { sourceServerId: scope.serverId }));
                expect(current?.guestExecution.placement).toBe(placement);
                expect.soft(createMachineShareAdapter({ machineName: 'Devbox', online: true, controller: current!, shared: true }).notes?.join(' '))
                    .toContain(t(detailKey, { machine: 'Devbox' }));
            }
        } finally { await screen?.unmount(); await home.dispose(); }
    });

    it('warns about the Home\'s files with isolation off for either desktop setup or confirmed remote placement', async () => {
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-share-home.test', accountId: 'alice', serverIdentityId: 'srv_home_here' }],
            route: request => /^\/v1\/machines\/(machine|elsewhere)\/access$/.test(request.path) && request.method === 'GET'
                ? Response.json({ ...initial, machineId: request.path.split('/')[3], grants: [] }) : undefined });
        const { Modal, ModalProvider } = await import('@/modal');
        const { showMachineShareSheet } = await import('./MachineSharingSection');
        const { adoptPersonalHomeProfileAndComplete } = await import('@/sync/domains/server/serverProfiles');
        const { getSystemTasksRunner } = await import('@/components/systemTasks/systemTasksRuntime');
        const { publishLocalDaemonStatus } = await import('@/components/settings/machines/localControl/localDaemonSharedState');
        const homeSentence = t('machines.sharing.fallback.ownerHome');
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            const { id: serverId, serverUrl } = home.homes.machine!;
            const scope = { serverId, accountId: 'alice' };
            const apply = (machineId: string, enabled: boolean, hostsHome?: boolean) => act(async () => {
                const base = createMachineFixture({ id: machineId });
                getStorage().getState().applyMachines([{ ...base, metadata: { ...base.metadata!, platform: 'linux',
                    agentIsolation: { enabled, ...(enabled ? { memberProvisioning: 'linuxUsersV1' as const } : {}) },
                    ...(hostsHome === undefined ? {} : { hostsHome }) } }], true, { sourceServerId: serverId });
            });
            const open = (machineId: string) => act(async () => showMachineShareSheet({ machineId, machineName: 'Devbox', scope, shared: false }));
            const ownerLead = t('machines.sharing.fallback.ownerLead', { machine: 'Devbox' });
            await apply('machine', false);
            await act(async () => publishLocalDaemonStatus(getSystemTasksRunner(), { machineId: 'machine' }));
            screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
            await open('machine');
            // This computer, but its Home was not set up here: nothing is claimed.
            await vi.waitFor(() => expect(screen!.getTextContent()).toContain(ownerLead));
            expect(screen.getTextContent()).not.toContain(homeSentence);
            await act(async () => { await adoptPersonalHomeProfileAndComplete({
                descriptor: { serverUrl, homeServerIdentityId: 'srv_home_here' }, source: 'desktop-personal-home' }); });
            await vi.waitFor(() => expect(screen!.getTextContent()).toContain(`${ownerLead} ${homeSentence}`));
            // The way out stays where it is: the existing separate-users offer.
            expect(screen.findByTestId('machine-share-separate-users-turn-on')).not.toBeNull();
            await apply('machine', true);
            await vi.waitFor(() => expect(screen!.getTextContent()).not.toContain(homeSentence));
            await act(async () => Modal.hideAll());
            await apply('elsewhere', false);
            await open('elsewhere');
            await vi.waitFor(() => expect(screen!.getTextContent()).toContain(ownerLead));
            expect(screen.getTextContent()).not.toContain(homeSentence);
            await apply('elsewhere', false, true);
            await vi.waitFor(() => expect(screen!.getTextContent()).toContain(`${ownerLead} ${homeSentence}`));
            expect(screen.getTextContent().split(homeSentence)).toHaveLength(2);
            expect(screen.findByTestId('machine-share-separate-users-turn-on')).not.toBeNull();
            await apply('elsewhere', true, true);
            await vi.waitFor(() => expect(screen!.getTextContent()).not.toContain(homeSentence));
            expect(screen.findByTestId('machine-share-separate-users-turn-on')).toBeNull();
            await apply('elsewhere', true);
            expect(screen.getTextContent()).not.toContain(homeSentence);
            expect(screen.findByTestId('machine-share-separate-users-turn-on')).toBeNull();
        } finally {
            await act(async () => { Modal.hideAll(); publishLocalDaemonStatus(getSystemTasksRunner(), null); });
            await screen?.unmount();
            await home.dispose();
        }
    });

    it.each(['asleep', 'starting'] as const)('keeps the mounted share modal on native %s instead of Offline', async state => {
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-share-native.test', accountId: 'alice' }],
            route: request => request.path === '/v1/machines/machine/access' && request.method === 'GET' ? Response.json(initial) : undefined });
        const { Modal, ModalProvider } = await import('@/modal');
        const { showMachineShareSheet } = await import('./MachineSharingSection');
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
            const machine = createMachineFixture({ id: 'machine', active: false, activeAt: 1,
                metadata: { ...createMachineFixture().metadata!, displayName: 'Devbox' },
                managedInputRuntime: { nativeReady: false, wakeState: null, state } });
            getStorage().getState().applyMachines([machine], true, { sourceServerId: scope.serverId });
            screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
            await act(async () => showMachineShareSheet({ machineId: machine.id, machineName: 'Devbox', scope, shared: false }));
            // Asleep says what it means for an access change (saved, applies when it wakes), not the bare word.
            await vi.waitFor(() => expect(screen!.getTextContent()).toContain(state === 'asleep'
                ? t('machines.sharing.asleep', { machine: 'Devbox' }) : t('managedWake.starting', { machine: 'Devbox' })));
            // The machine's state is the sheet's one notice and leads it (lab m-share S), before who has access.
            const text = screen.getTextContent();
            const stateLine = text.indexOf(state === 'asleep'
                ? t('machines.sharing.asleep', { machine: 'Devbox' }) : t('managedWake.starting', { machine: 'Devbox' }));
            expect(stateLine).toBeLessThan(text.indexOf(t('shareSheet.whoHasAccess')));
            expect(screen.findByTestId('machine-share-offline')).toBeNull();
            await act(async () => getStorage().getState().applyMachines([
                { ...machine, managedInputRuntime: { nativeReady: false, wakeState: null, state: null } },
            ], true, { sourceServerId: scope.serverId }));
            await vi.waitFor(() => expect(screen!.findByTestId('machine-share-offline')).not.toBeNull());
        } finally { await act(async () => Modal.hideAll()); await screen?.unmount(); await home.dispose(); }
    });

    it('keeps the mounted share modal presence bound to its exact Home and Account', async () => {
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-share-presence.test', accountId: 'alice' }],
            route: request => request.path === '/v1/machines/machine/access' && request.method === 'GET' ? Response.json(initial) : undefined });
        const { Modal, ModalProvider } = await import('@/modal');
        const { showMachineShareSheet } = await import('./MachineSharingSection');
        const { clearMachineRequestReachabilityForTest } =
            await import('@/sync/domains/machines/reachability/machineReachability');
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
            const machine = createMachineFixture({ id: 'machine', active: false, activeAt: 1 });
            const applyMachine = () => getStorage().getState().applyMachines([machine], true, { sourceServerId: scope.serverId });
            applyMachine();
            screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
            await act(async () => showMachineShareSheet({ machineId: machine.id, machineName: 'Devbox', scope, shared: false }));
            const offline = () => screen!.findByTestId('machine-share-offline') !== null;
            await vi.waitFor(() => expect(offline()).toBe(true));
            // a4df3f74f0: socket withdrawal supplies no new Machine fact; retain known offline presence.
            expect(offline()).toBe(true);
            expect(offline()).toBe(true);
            expect(offline()).toBe(true);
            await act(async () => { await home.switchAccount('machine', 'bob'); applyMachine(); });
            expect(offline()).toBe(false);
        } finally {
            await act(async () => Modal.hideAll());
            await screen?.unmount();
            clearMachineRequestReachabilityForTest();
            await home.dispose();
        }
    });

    it('says access was not removed, with the code, when the Home fails the request, and removes it on Retry', async () => {
        let snapshot: MachineAccessGrantsListResponseV1 = initial;
        let failing = true;
        const accountId = 'alice';
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-removal-refused.test', accountId, settings: {
            actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: {} },
        } }], route: request => {
            if (request.path === '/v1/machines/machine') return Response.json({ machine: machineDetail });
            if (request.path !== '/v1/machines/machine/access') return undefined;
            if (request.method === 'GET') return Response.json(snapshot);
            if (request.method !== 'DELETE') return undefined;
            if (failing) return Response.json({ error: 'internal' }, { status: 500 });
            snapshot = { ...snapshot, grants: [], ownDirectGrant: false, ownAccessSources: [] };
            return Response.json({ kind: 'removed', effectiveAccess: 'manage' });
        } });
        try {
            const scope = { serverId: home.homes.machine!.id, accountId };
            function Surface() {
                const controller = useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope });
                return <ShareSheet host={SHARE_SHEET_HOST} model={controller.model} actions={controller.actions}
                    adapter={createMachineShareAdapter({ machineName: 'Devbox', online: false, controller })}
                    presentation="full" testID="machine-share-editor" />;
            }
            const screen = await renderScreen(<Surface />);
            const rowId = 'machine-share-grant-account:bob';
            await vi.waitFor(() => expect(screen.findByTestId(rowId)).not.toBeNull());
            const deletes = () => home.requests.filter(request => request.method === 'DELETE');
            await screen.pressByTestIdAsync(rowId);
            await screen.pressByTestIdAsync('machine-share-remove:account:bob');
            await screen.pressByTestIdAsync('machine-share-remove-confirm:account:bob');
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-retry:account:bob')).not.toBeNull());
            expect(deletes()).toHaveLength(1);
            expect(screen.getTextContent()).toContain(t('errors.errorWithCode', {
                message: t('machines.sharing.removeFailed', { person: 'Bob', machine: 'Devbox' }), code: 'machine_access_request_failed' }));
            expect(screen.getTextContent()).not.toContain(t('machines.sharing.unavailable', { machine: 'Devbox' }));
            failing = false;
            await screen.pressByTestIdAsync('machine-share-retry:account:bob');
            await vi.waitFor(() => expect(screen.findByTestId(rowId)).toBeNull());
            expect(deletes()).toHaveLength(2);
        } finally {
            await home.dispose();
        }
    });
    it.each([
        ['machines.access.grant.remove', false], ['machines.access.grant.remove', true],
    ] as const)('asks in the row before %s with waiver=%s, then applies once on Confirm', async (actionId, waived) => {
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.confirm).mockClear();
        let snapshot: MachineAccessGrantsListResponseV1 = initial;
        const accountId = 'alice';
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-removal-waiver.test', accountId, settings: {
            actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: waived ? { [actionId]: ['ui'] } : {} },
        } }], route: request => {
            if (request.path === '/v1/machines/machine') return Response.json({ machine: machineDetail });
            if (request.path !== '/v1/machines/machine/access') return undefined;
            if (request.method === 'GET') return Response.json(snapshot);
            if (request.method === 'DELETE') {
                snapshot = { ...snapshot, grants: [], ownDirectGrant: false, ownAccessSources: [] };
                return Response.json({ kind: 'removed', effectiveAccess: 'manage' });
            }
            return undefined;
        } });
        try {
            const scope = { serverId: home.homes.machine!.id, accountId };
            function Surface() {
                const controller = useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope });
                return <ShareSheet host={SHARE_SHEET_HOST} model={controller.model} actions={controller.actions}
                    adapter={createMachineShareAdapter({ machineName: 'Devbox', online: true, controller })}
                    presentation="full" testID="machine-share-editor" />;
            }
            const screen = await renderScreen(<Surface />);
            const rowId = 'machine-share-grant-account:bob';
            await vi.waitFor(() => expect(screen.findByTestId(rowId)).not.toBeNull());
            await screen.pressByTestIdAsync(rowId);
            const deletes = () => home.requests.filter(request => request.method === 'DELETE');
            // At rest the row says nothing about removal; the request opens the review in place and changes nothing.
            expect(screen.findByTestId('machine-share-remove-consequence:account:bob')).toBeNull();
            await screen.pressByTestIdAsync('machine-share-remove:account:bob');
            expect(deletes()).toHaveLength(0);
            expect(screen.findByTestId('machine-share-remove-consequence:account:bob')?.props.children)
                .toBe(t('machines.sharing.effectiveLoss', { people: 'Bob', machine: 'Devbox' }));
            await screen.pressByTestIdAsync('machine-share-remove-cancel:account:bob');
            expect(screen.findByTestId('machine-share-remove-consequence:account:bob')).toBeNull();
            expect(deletes()).toHaveLength(0);
            await screen.pressByTestIdAsync('machine-share-remove:account:bob');
            await screen.pressByTestIdAsync('machine-share-remove-confirm:account:bob');
            await vi.waitFor(() => expect(deletes()).toHaveLength(1));
            expect(home.requests.find(request => request.method === 'DELETE')?.body).toEqual({ principal: bob });
            expect(Modal.confirm).not.toHaveBeenCalled();
        } finally { await home.dispose(); }
    });
    it.each([
        ['principal_not_found', 'session.access.subjectNotFound'],
        ['principal_ineligible', 'session.access.subjectIneligible'],
        ['unsupported_operation', 'machines.sharing.unsupportedOperation'],
    ] as const)('keeps a stale %s recipient refusal out of the same-input retry path', async (code, reasonKey) => {
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-stale-principal.test', accountId: 'alice', settings: {
            actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'machines.access.grant.set': ['ui'] } },
        } }], route: request => {
            if (request.path !== '/v1/machines/machine/access') return undefined;
            if (request.method === 'GET') return Response.json(initial);
            if (request.method === 'PUT') return Response.json({ kind: 'refused', code }, { status: 409 });
            return undefined;
        } });
        let hook: Awaited<ReturnType<typeof renderHook<ReturnType<typeof useMachineShareController>>>> | undefined;
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
            hook = await renderHook(() => useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope }));
            await vi.waitFor(() => expect(hook!.getCurrent().model.grants).toHaveLength(1));
            await act(async () => { hook!.getCurrent().actions.setAccessLevel(bob, 'admin'); });
            await vi.waitFor(() => expect(hook!.getCurrent().model.grants[0]?.operation).toMatchObject({
                kind: 'error', error: { code, retryable: false, message: t(reasonKey) },
            }));
            expect(hook.getCurrent().response?.grants[0]?.level).toBe('view');
            expect(hook.getCurrent().model.grants[0]?.level.value).toBe('admin');
            await act(async () => { hook!.getCurrent().actions.retryMutation(bob); });
            expect(home.requests.filter(request => request.method === 'PUT')).toHaveLength(1);
        } finally { await hook?.unmount(); await home.dispose(); }
    });

    it.each([true, false])('keeps a stale acknowledgement from replay while offering a manual access check in StrictMode, persisted=%s', async persisted => {
        let saved = initial;
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-uncertain-sharing.test', accountId: 'alice', settings: {
            actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'machines.access.grant.set': ['ui'] } },
        } }], route: request => {
            if (request.path !== '/v1/machines/machine/access') return undefined;
            if (request.method === 'GET') return Response.json(saved);
            if (request.method === 'PUT') {
                if (persisted) saved = { ...initial, grants: initial.grants.map(grant => ({ ...grant, level: 'admin' })) };
                return Response.json({ kind: 'saved' }); // The acknowledgement does not establish whether the effect saved.
            }
            return undefined;
        } });
        let current: ReturnType<typeof useMachineShareController> | undefined;
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
            function Surface() {
                const controller = useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope });
                current = controller;
                return <ShareSheet host={SHARE_SHEET_HOST} model={controller.model} actions={controller.actions}
                    adapter={createMachineShareAdapter({ machineName: 'Devbox', online: true, controller })}
                    presentation="full" testID="machine-share-editor" />;
            }
            screen = await renderScreen(<React.StrictMode><Surface /></React.StrictMode>);
            await vi.waitFor(() => expect(current?.response?.grants).toHaveLength(1));
            await act(async () => { current!.actions.setAccessLevel(bob, 'admin'); });
            await vi.waitFor(() => expect(current?.model.grants[0]?.operation).toMatchObject({
                kind: 'error', error: { code: 'outcome_unknown', retryable: false },
            }));
            expect(screen.getTextContent()).toContain(t('machines.sharing.outcomeUnknown'));
            expect(screen.getTextContent()).toContain(t('common.refresh'));
            const reads = home.requests.filter(request => request.method === 'GET').length;
            await screen.pressByTestIdAsync('machine-share-notice-action');
            await act(async () => { current!.actions.retryMutation(bob); });
            await vi.waitFor(() => expect(current?.response?.grants[0]?.level).toBe(persisted ? 'admin' : 'view'));
            await vi.waitFor(() => expect(current?.model.grants[0]?.operation.kind).toBe(persisted ? 'idle' : 'error'));
            if (persisted) expect(current?.notice).toBeUndefined();
            else {
                expect(current?.notice?.code).toBe('outcome_unknown');
                expect(current?.model.grants[0]?.level.value).toBe('admin');
            }
            expect(home.requests.filter(request => request.method === 'GET')).toHaveLength(reads + 1);
            expect(home.requests.filter(request => request.method === 'PUT')).toHaveLength(1);
        } finally { await screen?.unmount(); await home.dispose(); }
    });

    it('names what went wrong before the request was sent, when the confirmation itself fails', async () => {
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.show).mockImplementationOnce(() => { throw new Error('The review could not be drawn'); });
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-review-fails.test', accountId: 'alice' }],
            route: request => request.path === '/v1/machines/machine/access' && request.method === 'GET' ? Response.json(initial) : undefined });
        let hook: Awaited<ReturnType<typeof renderHook<ReturnType<typeof useMachineShareController>>>> | undefined;
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
            hook = await renderHook(() => useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope }));
            await vi.waitFor(() => expect(hook!.getCurrent().model.grants).toHaveLength(1));
            await act(async () => { hook!.getCurrent().actions.setAccessLevel(bob, 'admin'); });
            await vi.waitFor(() => expect(JSON.stringify(hook!.getCurrent().model.grants[0])).toContain('The review could not be drawn'));
            expect(JSON.stringify(hook.getCurrent().model.grants[0])).not.toContain('action_failed)');
            expect(home.requests.filter(request => request.path === '/v1/machines/machine/access' && request.method !== 'GET')).toHaveLength(0);
        } finally { await hook?.unmount(); await home.dispose(); }
    });

    it('returns a row to its saved level, with no error, when the person cancels the change', async () => {
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.show).mockClear();
        nativeReview.answer = false;
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-cancel-upgrade.test', accountId: 'alice' }],
            route: request => request.path === '/v1/machines/machine/access' && request.method === 'GET' ? Response.json(initial) : undefined });
        let hook: Awaited<ReturnType<typeof renderHook<ReturnType<typeof useMachineShareController>>>> | undefined;
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
            hook = await renderHook(() => useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope }));
            await vi.waitFor(() => expect(hook!.getCurrent().model.grants).toHaveLength(1));
            await act(async () => { hook!.getCurrent().actions.setAccessLevel(bob, 'admin'); });
            await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledTimes(1));
            await vi.waitFor(() => expect(hook!.getCurrent().model.grants[0]?.level.value).toBe('view'));
            expect(JSON.stringify(hook.getCurrent().model.grants[0])).not.toContain(t('machines.sharing.unavailable', { machine: 'Devbox' }));
            expect(home.requests.filter(request => request.path === '/v1/machines/machine/access' && request.method !== 'GET')).toHaveLength(0);
        } finally { await hook?.unmount(); await home.dispose(); }
    });

    it('retains dated census for transport loss, then clears it on denial and discards an older read', async () => {
        let mode: 'ready' | 'transport' | 'unavailable' | 'pending' | 'denied' = 'ready';
        let pending: { signal: AbortSignal | null | undefined; finish: (response: Response) => void } | undefined;
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-census-denial.test', accountId: 'alice' }],
            route: request => {
                if (request.path !== '/v1/machines/machine/access') return undefined;
                if (mode === 'transport') throw new TypeError('Network unavailable');
                if (mode === 'unavailable') return Response.json({ kind: 'refused', code: 'machine_unavailable' });
                if (mode === 'denied') return Response.json({ kind: 'refused', code: 'access_denied' });
                if (mode === 'pending') return new Promise<Response>(finish => { pending = { signal: request.signal, finish }; });
                return Response.json(initial);
            } });
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
            let current: ReturnType<typeof useMachineShareController> | undefined;
            function Surface() {
                const controller = useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope });
                current = controller;
                return <ShareSheet host={SHARE_SHEET_HOST} model={controller.model} actions={controller.actions}
                    adapter={createMachineShareAdapter({ machineName: 'Devbox', online: true, controller })}
                    presentation="full" testID="machine-share-editor" />;
            }
            const screen = await renderScreen(<Surface />);
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-grant-account:bob')).not.toBeNull());
            mode = 'transport';
            await act(async () => { publishHomeAccountChange(scope.serverId, ['machine']); });
            await vi.waitFor(() => expect(current?.model.stale).toBe(true));
            expect(screen.findByTestId('machine-share-grant-account:bob')).not.toBeNull();
            expect(current?.model.editable).toBe(false);
            // The Action result union also admits typed refusals in an HTTP-success response.
            mode = 'unavailable';
            await act(async () => { publishHomeAccountChange(scope.serverId, ['machine']); });
            await vi.waitFor(() => expect(current?.issue?.code).toBe('machine_unavailable'));
            expect(screen.findByTestId('machine-share-grant-account:bob')).not.toBeNull();
            mode = 'pending';
            await act(async () => { publishHomeAccountChange(scope.serverId, ['machine']); });
            await vi.waitFor(() => expect(pending).toBeDefined());
            mode = 'denied';
            await act(async () => { publishHomeAccountChange(scope.serverId, ['machine']); });
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-grant-account:bob')).toBeNull());
            expect(current?.model.owner).toBeNull();
            expect(current?.response).toBeNull();
            expect(current?.issue?.code).toBe('access_denied');
            expect(pending?.signal?.aborted).toBe(true);
            await act(async () => { pending?.finish(Response.json(initial)); });
            expect(screen.findByTestId('machine-share-grant-account:bob')).toBeNull();
            expect(current?.model.owner).toBeNull();
        } finally { await home.dispose(); }
    });

    it('reads a failed access check as loading while the Home is still being reached, and reports it once the Home has answered', async () => {
        const { publishAppliedActiveServerSnapshot, publishAppliedActiveServerRuntimeAvailability } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        let reads = 0;
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-settling.test', accountId: 'alice' }],
            route: request => {
                if (request.path !== '/v1/machines/machine/access') return undefined;
                reads++;
                throw new TypeError('Network unavailable');
            } });
        const before = getStorage().getState().endpointStatus;
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
            publishAppliedActiveServerSnapshot({ ...getActiveServerSnapshot(), serverId: scope.serverId }, true);
            let current: ReturnType<typeof useMachineShareController> | undefined;
            function Surface() {
                const controller = useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope });
                current = controller;
                return <ShareSheet host={SHARE_SHEET_HOST} model={controller.model} actions={controller.actions}
                    adapter={createMachineShareAdapter({ machineName: 'Devbox', online: true, controller })}
                    presentation="full" testID="machine-share-editor" />;
            }
            const screen = await renderScreen(<Surface />);
            // A read that fails against a Home that is not answering is a transport failure.
            await vi.waitFor(() => expect(current?.issue?.message).toBe(t('machines.sharing.readError', { machine: 'Devbox' })));

            // Right after a restart the Home is still being connected: the same failure has not settled.
            await act(async () => { getStorage().setState({ endpointStatus: 'connecting', socketStatus: 'connecting' }); });
            expect(current?.loading).toBe(true);
            expect(current?.issue).toBeUndefined();
            expect(screen.getTextContent()).not.toContain(t('machines.sharing.readError', { machine: 'Devbox' }));
            expect(screen.getTextContent()).not.toContain(t('machines.sharing.unavailable', { machine: 'Devbox' }));

            // Once the Home has answered the read is made again, and a failure that persists is reported.
            const beforeSettled = reads;
            await act(async () => { getStorage().setState({ endpointStatus: 'online', socketStatus: 'connected' }); });
            await vi.waitFor(() => expect(current?.issue?.message).toBe(t('machines.sharing.readError', { machine: 'Devbox' })));
            expect(reads).toBeGreaterThan(beforeSettled);
            expect(current?.loading).toBe(false);
        } finally {
            publishAppliedActiveServerRuntimeAvailability(false);
            getStorage().setState({ endpointStatus: before });
            await home.dispose();
        }
    });
    it('retires the census and in-flight read on credential removal, and restores with a fresh same-Account read', async () => {
        const localStorage = installLocalStorageMock();
        const serverUrl = 'https://machine-census-credential.test';
        let snapshot = initial;
        let delay = false;
        let pending: { signal: AbortSignal | null | undefined; finish: (response: Response) => void } | undefined;
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl, accountId: 'alice' }],
            route: request => request.path === '/v1/machines/machine/access'
                ? delay ? new Promise<Response>(finish => { pending = { signal: request.signal, finish }; }) : Response.json(snapshot)
                : undefined });
        try {
            const { TokenStorage } = await import('@/auth/storage/tokenStorage');
            const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
            const credentials = { token: 'header.eyJzdWIiOiJhbGljZSJ9.signature' };
            expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, scope, credentials)).toBe(true);
            let current: ReturnType<typeof useMachineShareController> | undefined;
            function Surface() {
                const controller = useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope });
                current = controller;
                return <ShareSheet host={SHARE_SHEET_HOST} model={controller.model} actions={controller.actions}
                    adapter={createMachineShareAdapter({ machineName: 'Devbox', online: true, controller })}
                    presentation="full" testID="machine-share-editor" />;
            }
            const screen = await renderScreen(<Surface />);
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-grant-account:bob')).not.toBeNull());
            delay = true;
            await act(async () => { publishHomeAccountChange(scope.serverId, ['machine']); });
            await vi.waitFor(() => expect(pending).toBeDefined());
            await act(async () => { expect(await TokenStorage.removeCredentialsForServerUrl(serverUrl, scope)).toBe(true); });
            expect(screen.findByTestId('machine-share-grant-account:bob')).toBeNull();
            expect(current?.model.owner).toBeNull();
            expect(current?.response).toBeNull();
            expect(pending?.signal?.aborted).toBe(true);
            delay = false;
            snapshot = { ...initial, grants: [{ ...initial.grants[0]!, principal: { kind: 'account', accountId: 'cara' },
                display: { name: 'Cara' }, audience: [{ accountId: 'cara', displayName: 'Cara', readiness: 'ready', reason: null, canPrepareKeys: false }],
                removal: { losesAccessAccountIds: ['cara'] } }] };
            await act(async () => { expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, scope, credentials)).toBe(true); });
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-grant-account:cara')).not.toBeNull());
            await act(async () => { pending?.finish(Response.json(initial)); });
            expect(screen.findByTestId('machine-share-grant-account:bob')).toBeNull();
            expect(screen.findByTestId('machine-share-grant-account:cara')).not.toBeNull();
        } finally { await home.dispose(); localStorage.restore(); }
    });

    it('names only the Team members whose work loses effective access when another grant overlaps', async () => {
        const team = { kind: 'team' as const, teamId: 'team' };
        const snapshot: MachineAccessGrantsListResponseV1 = { ...initial, grants: [{ ...initial.grants[0]!, principal: team,
            display: { name: 'Teammates' }, audience: [
                { accountId: 'bob', displayName: 'Bob', readiness: 'ready', reason: null, canPrepareKeys: false },
                { accountId: 'cara', displayName: 'Cara', readiness: 'ready', reason: null, canPrepareKeys: false },
            ], removal: { losesAccessAccountIds: ['bob'] } }] };
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-removal-actors.test', accountId: 'alice' }],
            route: request => request.path === '/v1/machines/machine/access' ? Response.json(snapshot) : undefined });
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
            function Surface() {
                const controller = useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope });
                return <ShareSheet host={SHARE_SHEET_HOST} model={controller.model} actions={controller.actions}
                    adapter={createMachineShareAdapter({ machineName: 'Devbox', online: true, controller })}
                    presentation="full" testID="machine-share-editor" />;
            }
            const screen = await renderScreen(<Surface />);
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-grant-team:team')).not.toBeNull());
            await screen.pressByTestIdAsync('machine-share-grant-team:team');
            await screen.pressByTestIdAsync('machine-share-remove:team:team');
            const consequences = screen.findAll(node => node.props.testID === 'machine-share-remove-consequence:team:team')
                .map(node => node.props.children).join(' ');
            expect(consequences).toContain('Bob');
            expect(consequences).not.toContain('Cara');
            expect(consequences).toContain(t('machines.sharing.effectiveLoss', { people: 'Bob', machine: 'Devbox' }));
        } finally { await home.dispose(); }
    });

    it('tells the owner a member waits on published details, not on a key or an unknown failure', async () => {
        const census: MachineAccessGrantsListResponseV1 = { ...initial, grants: [{ ...initial.grants[0]!, readiness: 'refused',
            audience: [{ accountId: 'bob', displayName: 'Bob', readiness: 'refused', reason: 'content_unpublished', canPrepareKeys: false }] }] };
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-unpublished-member.test', accountId: 'alice' }],
            route: request => request.path === '/v1/machines/machine/access' && request.method === 'GET' ? Response.json(census) : undefined });
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
            function Surface() {
                const controller = useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope });
                return <ShareSheet host={SHARE_SHEET_HOST} model={controller.model} actions={controller.actions}
                    adapter={createMachineShareAdapter({ machineName: 'Devbox', online: true, controller })}
                    presentation="full" testID="machine-share-editor" />;
            }
            screen = await renderScreen(<Surface />);
            await vi.waitFor(() => expect(screen!.getTextContent()).toContain(t('machines.sharing.unpublishedTag')));
            const text = screen.getTextContent();
            expect(text).not.toContain(t('machines.sharing.unavailable', { machine: 'Devbox' }));
            expect(text).not.toContain(t('machines.destinations.pendingKey'));
        } finally { await screen?.unmount(); await home.dispose(); }
    });

    it('offers the owner Share again instead of waiting when the computer has no record of the share', async () => {
        const census: MachineAccessGrantsListResponseV1 = { ...initial, access: { ...initial.access, resourceMode: 'e2ee' },
            grants: [{ ...initial.grants[0]!, readiness: 'key_pending',
                audience: [{ accountId: 'bob', displayName: 'Bob', readiness: 'key_pending', reason: 'recipient_key_pending', canPrepareKeys: true }] }] };
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-unrecorded-share.test', accountId: 'alice' }],
            route: request => request.path === '/v1/machines/machine/access' && request.method === 'GET' ? Response.json(census) : undefined });
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
            const error = presentMachineShareFailure('machine_owner_share_required', 'Devbox', 'Bob', undefined, 'machines.access.prepareKeys');
            function Surface({ failed }: { failed: boolean }) {
                const controller = useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope });
                const model = failed ? { ...controller.model, grants: controller.model.grants.map(row => ({ ...row, operation: { kind: 'error' as const, error } })) }
                    : controller.model;
                return <ShareSheet host={SHARE_SHEET_HOST} model={model} actions={controller.actions}
                    adapter={createMachineShareAdapter({ machineName: 'Devbox', online: true, controller })}
                    presentation="full" testID="machine-share-editor" />;
            }
            screen = await renderScreen(<Surface failed={false} />);
            await vi.waitFor(() => expect(screen!.findByTestId('machine-share-grant-account:bob')).not.toBeNull());
            await screen.pressByTestIdAsync('machine-share-grant-account:bob');
            expect(screen.findByTestId('machine-share-key-retry:account:bob')).not.toBeNull();
            await screen.update(<Surface failed />);
            expect(screen.findByTestId('machine-share-again:account:bob')).not.toBeNull();
            expect(screen.findByTestId('machine-share-key-pending:account:bob')).toBeNull();
            expect(screen.getTextContent()).toContain(t('machines.sharing.shareAgainNeeded', { machine: 'Devbox' }));
        } finally { await screen?.unmount(); await home.dispose(); }
    });
    it('keeps mixed Team levels editable and explains incompatible members without offering futile key preparation', async () => {
        const team = { kind: 'team' as const, teamId: 'team' };
        const audience = [
            { accountId: 'bob', displayName: 'Bob', readiness: 'ready' as const, reason: null, canPrepareKeys: false },
            { accountId: 'cara', displayName: 'Cara', readiness: 'refused' as const,
                reason: 'recipient_encryption_incompatible' as const, canPrepareKeys: false },
        ];
        let snapshot: MachineAccessGrantsListResponseV1 = { ...initial, access: { ...initial.access, resourceMode: 'e2ee' as const }, grants: [{
            machineId: 'machine', principal: team, level: 'view' as const, display: { name: 'Mixed Team' },
            readiness: 'refused' as const, audience, removal: { losesAccessAccountIds: ['bob', 'cara'] },
        }] };
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-mixed-team.test', accountId: 'alice', settings: {
            actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'machines.access.grant.set': ['ui'] } },
        } }], route: request => {
            if (request.path !== '/v1/machines/machine/access') return undefined;
            if (request.method === 'GET') return Response.json(snapshot);
            if (request.method === 'PUT') {
                snapshot = { ...snapshot, grants: snapshot.grants.map(row => ({ ...row, level: 'admin' })) };
                return Response.json({ kind: 'saved', grant: { machineId: 'machine', principal: team, level: 'admin' }, readiness: 'refused', canPrepareKeys: false });
            }
            return undefined;
        } });
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
            function Surface() {
                const controller = useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope });
                return <ShareSheet host={SHARE_SHEET_HOST} model={controller.model} actions={controller.actions}
                    adapter={createMachineShareAdapter({ machineName: 'Devbox', online: true, controller })}
                    presentation="full" testID="machine-share-editor" />;
            }
            const screen = await renderScreen(<Surface />);
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-grant-team:team')).not.toBeNull());
            await screen.pressByTestIdAsync('machine-share-grant-team:team');
            expect(screen.findByTestId('machine-share-level:team:team:admin')?.props.disabled).toBe(false);
            expect(screen.findByTestId('machine-share-incompatible:team:team:cara')).not.toBeNull();
            expect(screen.findByTestId('machine-share-key-retry:team:team')).toBeNull();
            await screen.pressByTestIdAsync('machine-share-level:team:team:admin');
            await vi.waitFor(() => expect(home.requests.filter(request => request.method === 'PUT').map(request => request.body))
                .toEqual([{ principal: team, level: 'admin' }]));
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-level:team:team:admin')?.props.accessibilityState.checked).toBe(true));
            expect(home.requests.filter(request => request.path.includes('data-key-envelopes'))).toEqual([]);
            // A later eligible joiner is recoverable even while Cara remains incompatible.
            snapshot = { ...snapshot, grants: snapshot.grants.map(row => ({ ...row, audience: [
                ...row.audience, { accountId: 'dana', displayName: 'Dana', readiness: 'key_pending', reason: 'recipient_key_pending', canPrepareKeys: true },
            ] })) };
            await act(async () => { publishHomeAccountChange(scope.serverId, ['machine']); });
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-key-retry:team:team')).not.toBeNull());
            expect(screen.findByTestId('machine-share-incompatible:team:team:cara')).not.toBeNull();
        } finally { await home.dispose(); }
    });

    it('loads after StrictMode effect replay and retires every captured request lifetime before late results settle', async () => {
        const requests: Array<{ signal: AbortSignal | null | undefined; finish: (response: Response) => void }> = [];
        const setups: Array<{ retired: boolean }> = [];
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-effect-replay.test', accountId: 'alice' }],
            route: request => request.path === '/v1/machines/machine/access'
                ? new Promise<Response>(finish => { requests.push({ signal: request.signal, finish }); }) : undefined });
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
            function Surface() {
                const controller = useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope });
                React.useEffect(() => {
                    const setup = { retired: false }; setups.push(setup);
                    return () => { setup.retired = true; };
                }, []);
                return <ShareSheet host={SHARE_SHEET_HOST} model={controller.model} actions={controller.actions}
                    adapter={createMachineShareAdapter({ machineName: 'Devbox', online: true, controller })}
                    presentation="full" testID="machine-share-editor" />;
            }
            const screen = await renderScreen(<Surface />, { wrapper: React.StrictMode });
            // Prove this renderer actually replayed setup/cleanup; a StrictMode wrapper alone is insufficient.
            expect(setups.map(setup => setup.retired)).toEqual([true, false]);
            await vi.waitFor(() => expect(requests.some(request => request.signal?.aborted === false)).toBe(true));
            const current = [...requests].reverse().find(request => request.signal?.aborted === false)!;
            await act(async () => { current.finish(Response.json(initial)); });
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-grant-account:bob')).not.toBeNull());
            await act(async () => { publishHomeAccountChange(scope.serverId, ['machine']); });
            const pending = [...requests].reverse().find(request => request !== current && request.signal?.aborted === false);
            expect(pending).toBeDefined();
            await screen.unmount();
            expect(setups.every(setup => setup.retired)).toBe(true);
            expect(pending?.signal?.aborted).toBe(true);
            expect(requests.filter(request => request !== current).every(request => request.signal?.aborted === true)).toBe(true);
            await act(async () => {
                for (const request of requests) request.finish(Response.json({ ...initial, grants: [] }));
            });
        } finally { await home.dispose(); }
    });

    it('refreshes external audience changes without losing a failed draft or expanded selection, ignoring another Home wake', async () => {
        let snapshot = initial;
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-freshness.test', accountId: 'alice', settings: {
            actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'machines.access.grant.set': ['ui'] } },
        } }], route: request => {
            if (request.path !== '/v1/machines/machine/access') return undefined;
            if (request.method === 'GET') return Response.json(snapshot);
            if (request.method === 'PUT') return Response.json({ kind: 'refused', code: 'machine_unavailable' }, { status: 503 });
            return undefined;
        } });
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
            getStorage().setState({ profile: AccountProfileSchema.parse({ id: 'alice', firstName: 'Alice' }), profileScope: scope });
            function Surface() {
                const controller = useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope });
                return <ShareSheet host={SHARE_SHEET_HOST} model={controller.model} actions={controller.actions}
                    adapter={createMachineShareAdapter({ machineName: 'Devbox', online: true, controller })}
                    presentation="full" testID="machine-share-editor" />;
            }
            const screen = await renderScreen(<Surface />);
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-grant-account:bob')).not.toBeNull());
            expect(screen.findAll(node => node.props.accessibilityLabel === `Alice, ${t('shareSheet.you')}`)).not.toHaveLength(0);
            screen.changeTextByTestId('machine-share-search', 'Bob');
            await screen.pressByTestIdAsync('machine-share-grant-account:bob');
            await screen.pressByTestIdAsync('machine-share-level:account:bob:admin');
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-retry:account:bob')).not.toBeNull());
            // The machine's effective role/content have not changed; only its weaker direct roster has.
            snapshot = { ...initial, grants: [...initial.grants, { machineId: 'machine', principal: { kind: 'account', accountId: 'cara' },
                level: 'view', display: { name: 'Cara' }, readiness: 'ready',
                audience: [{ accountId: 'cara', displayName: 'Cara', readiness: 'ready', reason: null, canPrepareKeys: false }],
                removal: { losesAccessAccountIds: ['cara'] } }] };
            const reads = home.requests.filter(request => request.path.endsWith('/access') && request.method === 'GET').length;
            publishHomeAccountChange('https://unrelated-home.test', ['machine']);
            publishHomeAccountChange(scope.serverId, ['unrelated-machine']);
            expect(home.requests.filter(request => request.path.endsWith('/access') && request.method === 'GET')).toHaveLength(reads);
            publishHomeAccountChange(scope.serverId, ['machine']);
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-grant-account:cara')).not.toBeNull());
            expect(home.requests.filter(request => request.path.endsWith('/access') && request.method === 'GET')).toHaveLength(reads + 1);
            expect(screen.findByTestId('machine-share-search')?.props.value).toBe('Bob');
            expect(screen.findByTestId('machine-share-retry:account:bob')).not.toBeNull();
            expect(screen.findByTestId('machine-share-level:account:bob:admin')?.props.accessibilityState.checked).toBe(true);
            expect(home.requests.filter(request => request.method === 'PUT')).toHaveLength(1);
        } finally { await home.dispose(); }
    });
    it.each(['alice', 'olga'])('lets a person who manages an encrypted Machine of %s share an existing grant again at its saved level', async owner => {
        const custodian = { accountId: owner, displayName: owner };
        const snapshot = { ...initial, custodian, access: { ...initial.access, custodian, resourceMode: 'e2ee' as const } };
        const writes: unknown[] = [];
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-share.test', accountId: 'alice',
            settings: { actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'machines.access.grant.set': ['ui'] } } } }],
            route: request => {
                if (request.path !== '/v1/machines/machine/access') return undefined;
                if (request.method === 'GET') return Response.json(snapshot);
                writes.push(request.body);
                return Response.json({ kind: 'saved', grant: { machineId: 'machine', principal: bob, level: initial.grants[0]!.level },
                    readiness: 'ready', canPrepareKeys: false });
            } });
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
            function Surface() {
                const controller = useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope });
                return <ShareSheet host={SHARE_SHEET_HOST} model={controller.model} actions={controller.actions}
                    adapter={createMachineShareAdapter({ machineName: 'Devbox', online: true, controller })}
                    presentation="full" testID="machine-share-editor" />;
            }
            const screen = await renderScreen(<Surface />);
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-grant-account:bob')).not.toBeNull());
            await screen.pressByTestIdAsync('machine-share-grant-account:bob');
            await screen.pressByTestIdAsync('machine-share-again:account:bob');
            await vi.waitFor(() => expect(writes).toEqual([{ principal: bob, level: initial.grants[0]!.level }]));
        } finally { await home.dispose(); }
    });

    it('offers Use and Manage, retains the exact failed level intent, and discloses effective loss in the same row', async () => {
        let snapshot = initial;
        let failSave = true;
        const writes: unknown[] = [];
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-share.test', accountId: 'alice', settings: {
            actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: {
                'machines.access.grant.set': ['ui'], 'machines.access.grant.remove': ['ui'],
            } },
        } }],
            route: (request) => {
                if (request.path === '/v1/machines/machine') return Response.json({ machine: machineDetail });
                if (request.path === '/v1/teams/list') return Response.json({ items: [teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) })], nextCursor: null });
                if (request.path === '/v1/teams/groups/list') return Response.json({ items: [], nextCursor: null });
                if (request.path !== '/v1/machines/machine/access') return undefined;
                if (request.method === 'GET') return Response.json(snapshot);
                writes.push(request.body);
                if (failSave) return Response.json({ kind: 'refused', code: 'machine_unavailable' }, { status: 503 });
                snapshot = { ...snapshot, grants: snapshot.grants.map(row => ({ ...row, level: 'admin' })) };
                return Response.json({ kind: 'saved', grant: { machineId: 'machine', principal: bob, level: 'admin' }, readiness: 'ready', canPrepareKeys: false });
            } });
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
            function Surface() {
                const controller = useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope });
                return <ShareSheet host={SHARE_SHEET_HOST} model={controller.model} actions={controller.actions}
                    adapter={createMachineShareAdapter({ machineName: 'Devbox', online: false, controller })}
                    presentation="full" testID="machine-share-editor" />;
            }
            const screen = await renderScreen(<Surface />);
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-grant-account:bob')).not.toBeNull());
            screen.changeTextByTestId('machine-share-search', 'Bob');
            await screen.pressByTestIdAsync('machine-share-grant-account:bob');
            expect(screen.findByTestId('machine-share-level:account:bob:edit')).toBeNull();
            await screen.pressByTestIdAsync('machine-share-level:account:bob:admin');
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-retry:account:bob')).not.toBeNull());
            expect(screen.findByTestId('machine-share-level:account:bob:admin')?.props.accessibilityState.checked).toBe(true);
            // The row shows the unsaved draft as chosen, so the failure says which change did not save and what holds.
            expect(screen.getTextContent()).toContain(t('machines.sharing.saveFailed', {
                person: 'Bob', draft: t('machines.sharing.manage'), current: t('machines.sharing.use') }));
            failSave = false;
            await screen.pressByTestIdAsync('machine-share-retry:account:bob');
            await vi.waitFor(() => {
                expect(writes).toHaveLength(2);
                expect(screen.findByTestId('machine-share-level:account:bob:admin')?.props.disabled).toBe(false);
            });
            expect(screen.findByTestId('machine-share-retry:account:bob')).toBeNull();
            expect(screen.findByTestId('machine-share-search')?.props.value).toBe('Bob');
            expect(writes).toEqual([{ principal: bob, level: 'admin' }, { principal: bob, level: 'admin' }]);
            expect(screen.findByTestId('machine-share-remove-consequence:account:bob')).toBeNull();
            expect(screen.findByTestId('machine-share-trusted-os')).not.toBeNull();
            expect(screen.getTextContent()).toContain(t('machines.sharing.recipientTrustLead', { machine: 'Devbox' }));
            // The trust fact is one line at the point of choice; its explanation waits behind Details.
            expect(screen.getTextContent()).not.toContain(t('machines.sharing.recipientTrustDetail', { machine: 'Devbox' }));
            expect(screen.findByTestId('machine-share-remove-confirm:account:bob')).toBeNull();
            expect(screen.findByTestId('machine-share-remove:account:bob')).not.toBeNull();
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-browse:team')).not.toBeNull());
            await screen.pressByTestIdAsync('machine-share-browse:team');
            expect(screen.findByTestId('machine-share-trusted-os')).not.toBeNull();
            await screen.pressByTestIdAsync('machine-share-editor:list:header:leading:back-chip');
            expect(screen.findByTestId('machine-share-search')?.props.value).toBe('Bob');
            expect(screen.findByTestId('machine-share-remove:account:bob')).not.toBeNull();
            // The open row says what Manage adds where the level is chosen.
            expect(screen.getTextContent()).toContain(`${t('machines.sharing.manage')} — ${t('machines.sharing.manageHelp', { machine: 'Devbox' })}`);
            // Details holds the same facts: why to trust them, what Manage adds (label and meaning as two parts,
            // never one run-on sentence) and the plain machine's readability.
            await screen.pressByTestIdAsync('machine-share-help');
            const details = screen.getTextContent();
            expect(details).toContain(t('machineDetailPage.security.admin.isolationUnknown'));
            expect(details).not.toContain(t('machines.sharing.recipientTrustDetail', { machine: 'Devbox' }));
            expect(details).toContain(`${t('machines.sharing.manage')} — ${t('machines.sharing.manageHelp', { machine: 'Devbox' })}`);
            expect(details).toContain(t('machines.sharing.plain'));
        } finally { await home.dispose(); }
    });

    it.each([
        { scenario: 'reduction', accountId: 'alice', runAs: 'member' },
        { scenario: 'widening', accountId: 'alice', runAs: 'member' },
        { scenario: 'new', accountId: 'alice', runAs: 'member' },
        { scenario: 'widening', accountId: 'alice', runAs: 'sharedAgent' },
        { scenario: 'widening', accountId: 'alice', runAs: 'unknown' },
        { scenario: 'widening', accountId: 'alice', runAs: 'daemon' },
        { scenario: 'widening', accountId: 'cara', runAs: 'daemon' },
    ] as const)('confirms sharing exposure once for $scenario by $accountId (agents run as $runAs)', async ({ scenario, accountId, runAs }) => {
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.confirm).mockClear();
        vi.mocked(Modal.show).mockClear();
        let snapshot: MachineAccessGrantsListResponseV1 = { ...initial, grants: scenario === 'new' ? [{
            ...initial.grants[0]!, principal: { kind: 'account', accountId: 'cara' }, level: 'admin', display: { name: 'Cara' },
            audience: [{ accountId: 'cara', displayName: 'Cara', readiness: 'ready', reason: null, canPrepareKeys: false }],
            removal: { losesAccessAccountIds: ['cara'] },
        }]
            : initial.grants.map(row => ({ ...row, level: scenario === 'reduction' ? 'admin' : 'view' })) };
        const level = scenario === 'reduction' || scenario === 'new' ? 'view' : 'admin';
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-share-confirm.test', accountId, settings: {
            actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: {} },
        } }],
            route: (request) => {
                if (request.path === '/v1/machines/machine') return Response.json({ machine: machineDetail });
                if (request.path === '/v1/user/search') return Response.json({ users: [{
                    id: 'bob', username: 'bob', firstName: 'Bob', lastName: null, avatar: null, bio: null,
                    status: 'none', publicKey: null,
                }], nextCursor: null });
                if (request.path === '/v1/teams/list') return Response.json({ items: [teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) })], nextCursor: null });
                if (request.path === '/v1/teams/groups/list') return Response.json({ items: [], nextCursor: null });
                if (request.path !== '/v1/machines/machine/access') return undefined;
                if (request.method === 'GET') return Response.json(snapshot);
                snapshot = { ...snapshot, grants: [...snapshot.grants.filter(row => row.principal.kind !== 'account'
                    || row.principal.accountId !== 'bob'), { ...initial.grants[0]!, level }] };
                return Response.json({ kind: 'saved', grant: { machineId: 'machine', principal: bob, level }, readiness: 'ready', canPrepareKeys: false });
            } });
        try {
            const scope = { serverId: home.homes.machine!.id, accountId };
            const base = createMachineFixture({ id: 'machine', isShared: accountId !== 'alice' });
            getStorage().getState().applyMachines([{ ...base, metadata: { ...base.metadata!, platform: runAs === 'unknown' ? '' : 'linux', displayName: 'Devbox',
                agentIsolation: runAs === 'member' ? { enabled: true, memberProvisioning: 'linuxUsersV1' } : { enabled: runAs === 'sharedAgent' } },
                daemonState: { ...base.daemonState!, ...(runAs === 'member' || runAs === 'sharedAgent'
                    ? { agentIsolation: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' } } : {}) } }], true, {
                sourceServerId: scope.serverId, sourceAccountId: scope.accountId,
            });
            function Surface() {
                const controller = useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope });
                return <ShareSheet host={SHARE_SHEET_HOST} model={controller.model} actions={controller.actions}
                    adapter={createMachineShareAdapter({ machineName: 'Devbox', online: true, controller })}
                    presentation="full" testID="machine-share-editor" />;
            }
            const screen = await renderScreen(<Surface />);
            if (scenario === 'new') {
                await vi.waitFor(() => expect(screen.findByTestId('machine-share-search')).not.toBeNull());
                screen.changeTextByTestId('machine-share-search', 'bob');
                await vi.waitFor(() => expect(screen.findByTestId('machine-share-candidate-account:bob')).not.toBeNull());
                await screen.pressByTestIdAsync('machine-share-candidate-account:bob');
            } else {
                await vi.waitFor(() => expect(screen.findByTestId('machine-share-grant-account:bob')).not.toBeNull());
                await screen.pressByTestIdAsync('machine-share-grant-account:bob');
                await screen.pressByTestIdAsync(`machine-share-level:account:bob:${level}`);
            }
            await vi.waitFor(() => expect(home.requests.filter(request => request.method === 'PUT')).toHaveLength(1));
            expect(home.requests.filter(request => request.method === 'PUT').map(request => request.body)).toEqual([{ principal: bob, level }]);
            if (scenario === 'reduction') {
                await vi.waitFor(() => expect(screen.findByTestId('machine-share-level:account:bob:view')?.props.disabled).toBe(false));
                expect(Modal.confirm).not.toHaveBeenCalled();
                expect(Modal.show).not.toHaveBeenCalled();
                return;
            }
            await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledTimes(1));
            const review = vi.mocked(Modal.show).mock.calls[0]![0];
            const title = review.chrome?.title ?? '';
            const message = review.chrome?.kind === 'card' ? review.chrome.subtitle ?? '' : '';
            expect(review.props?.confirmLabel).toBe('Share a machine');
            expect(title).toBe('Share a machine');
            const reviewScreen = await renderScreen(React.createElement(review.component, { ...review.props, onClose: () => {} }));
            await vi.waitFor(() => expect(reviewScreen.getTextContent()).toContain('Devbox'));
            const wholeCard = `${message}\n${reviewScreen.getTextContent()}`;
            await reviewScreen.unmount();
            expect(message).toContain('Bob');
            expect(message).toContain(t(level === 'admin' ? 'machines.sharing.manage' : 'machines.sharing.use'));
            const [trustLead, trustDetail] = runAs === 'member' ? ['machines.sharing.memberUsersLead', 'machines.sharing.memberUsersDetail'] as const
                : runAs === 'sharedAgent' ? ['machines.sharing.trustedOsLead', 'machines.sharing.trustedOsDetail'] as const
                    : runAs === 'unknown' ? ['machines.sharing.recipientTrustLead', 'machineDetailPage.security.admin.isolationUnknown'] as const
                        : accountId === 'alice' ? ['machines.sharing.fallback.ownerLead', 'machines.sharing.fallback.detail'] as const
                            : ['machines.sharing.recipientTrustLead', 'machines.sharing.fallback.lead'] as const;
            // The whole card says whom to trust once, and claims one shared Linux user only where that is how it runs.
            for (const key of [trustLead, trustDetail]) expect(wholeCard.split(t(key, { machine: 'Devbox' }))).toHaveLength(2);
            expect(wholeCard.split(t('machines.sharing.approval.share', { person: 'Bob', machine: 'Devbox' }))).toHaveLength(2);
            if (runAs !== 'sharedAgent') for (const key of ['machines.sharing.trustedOsLead', 'machines.sharing.trustedOsDetail'] as const) {
                expect(wholeCard).not.toContain(t(key, { machine: 'Devbox' }));
            }
        } finally {
            getStorage().getState().applyMachines([], true, { sourceServerId: home.homes.machine!.id });
            await home.dispose();
        }
    });

    it.each([false, null])('shows an offline recipient notice only for observed offline presence (%s)', async online => {
        const snapshot: MachineAccessGrantsListResponseV1 = { ...initial, canManage: false, grants: [], ownDirectGrant: false,
            access: { ...initial.access, role: 'use' }, ownAccessSources: [{ principal: { kind: 'team', teamId: 'team' }, displayName: 'Teammates' }] };
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-recipient.test', accountId: 'bob' }],
            route: request => request.path === '/v1/machines/machine/access' && request.method === 'GET' ? Response.json(snapshot) : undefined });
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'bob' };
            function Surface() {
                const controller = useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope });
                return <ShareSheet host={SHARE_SHEET_HOST} model={controller.model} actions={controller.actions}
                    adapter={createMachineShareAdapter({ machineName: 'Devbox', online, controller })}
                    presentation="full" testID="machine-share-editor" />;
            }
            const screen = await renderScreen(<Surface />);
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-your-access')).not.toBeNull());
            const text = screen.getTextContent();
            if (online === false) expect(text).toContain(t('machines.sharing.offlineRecipient', { machine: 'Devbox' }));
            else expect(text).not.toContain(t('machines.sharing.offlineRecipient', { machine: 'Devbox' }));
            expect(text).not.toContain(t('machines.sharing.offline', { machine: 'Devbox' }));
            expect(screen.findByTestId('machine-share-your-access-visual')).not.toBeNull();
        } finally { await home.dispose(); }
    });

    it('leaves directly, retries after failure and retains overlapping inherited access without exposing a manager roster', async () => {
        let failLeave = true;
        let snapshot: MachineAccessGrantsListResponseV1 = { ...initial, canManage: false, grants: [], ownDirectGrant: true,
            access: { ...initial.access, role: 'use' }, ownAccessSources: [
                { principal: bob, displayName: 'Bob' }, { principal: { kind: 'team', teamId: 'team' }, displayName: 'Teammates' },
            ] };
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-leave.test', accountId: 'bob', settings: {
            actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'machines.access.leave': ['ui'] } },
        } }], route: request => {
            if (request.path !== '/v1/machines/machine/access') return undefined;
            if (request.method === 'GET') return Response.json(snapshot);
            if (request.method === 'DELETE') {
                if (failLeave) return Response.json({ kind: 'refused', code: 'machine_unavailable' }, { status: 503 });
                snapshot = { ...snapshot, ownDirectGrant: false, ownAccessSources: snapshot.ownAccessSources.filter(source => source.principal.kind !== 'account') };
                return Response.json({ kind: 'left', effectiveAccess: 'use' });
            }
            return undefined;
        } });
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'bob' };
            function Surface() {
                const controller = useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope });
                return <ShareSheet host={SHARE_SHEET_HOST} model={controller.model} actions={controller.actions}
                    adapter={createMachineShareAdapter({ machineName: 'Devbox', online: true, controller })}
                    presentation="full" testID="machine-share-editor" />;
            }
            const screen = await renderScreen(<Surface />);
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-your-access')).not.toBeNull());
            // Someone it is shared with reads whose operating-system user their work runs as, not the owner's
            // exposure warning, and no Manage legend they cannot give; their access names the Team it comes through.
            const text = screen.getTextContent();
            expect(text).toContain(t('machines.sharing.recipientTrustLead', { machine: 'Devbox' }));
            expect(text).not.toContain(t('machines.sharing.trustedOsLead', { machine: 'Devbox' }));
            await screen.pressByTestIdAsync('machine-share-help');
            expect(screen.getTextContent()).toContain(t('machineDetailPage.security.admin.isolationUnknown'));
            expect(screen.getTextContent()).not.toContain(t('machines.sharing.recipientTrustDetail', { machine: 'Devbox' }));
            expect(screen.getTextContent()).not.toContain(t('machines.sharing.manageHelp', { machine: 'Devbox' }));
            expect(text).toContain(t('machines.sharing.through', { audience: 'Teammates' }));
            await screen.pressByTestIdAsync('machine-share-your-access');
            await screen.pressByTestIdAsync('machine-share-remove:account:bob');
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-retry:account:bob')).not.toBeNull());
            expect(screen.findByTestId('machine-share-remove-confirm:account:bob')).toBeNull();
            failLeave = false;
            await screen.pressByTestIdAsync('machine-share-retry:account:bob');
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-remove-reason:account:bob')).not.toBeNull());
            expect(screen.findByTestId('machine-share-remove:account:bob')).toBeNull();
            expect(screen.findByTestId('machine-share-grant-account:bob')).toBeNull();
            expect(home.requests.filter(request => request.method === 'DELETE').map(request => request.body)).toEqual([{}, {}]);
            expect(home.requests.filter(request => request.path.includes('data-key-envelopes'))).toEqual([]);
        } finally { await home.dispose(); }
    });

    describe('Machine grant access class', () => {
        const team = { kind: 'team' as const, teamId: 'team' };
        const group = { kind: 'group' as const, teamId: 'team', groupId: 'group' };
        const classGrants = [[team, 'team:team'], [group, 'group:team:group'], [bob, 'account:bob']] as const;
        const accessPath = '/v1/machines/machine/access';
        const choicePayload = (enabled: boolean) => createRootLayoutFeaturesResponse({
            features: { machines: { enabled: true, restrictedChoice: { enabled } } },
        });
        function choiceFeature(serverId: string, enabled: boolean) {
            primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: choicePayload(enabled) } });
        }
        const projects = (request: Readonly<{ url: URL }>) => request.url.searchParams.get('includeAccessClass') === '1';
        let current: ReturnType<typeof useMachineShareController> | undefined;
        function Surface(props: Readonly<{ scope: { serverId: string; accountId: string } }>) {
            const controller = useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope: props.scope });
            current = controller;
            return <ShareSheet host={SHARE_SHEET_HOST} model={controller.model} actions={controller.actions}
                adapter={createMachineShareAdapter({ machineName: 'Devbox', online: true, controller })}
                presentation="full" testID="machine-share-editor" />;
        }

        it.each(classGrants.flatMap(([principal]) => [false, true].flatMap(enabled => [false, true].map(initiallyRestricted => ({ principal, enabled, initiallyRestricted })))))(
            'gates becoming Restricted but preserves the escape ($enabled, $principal, $initiallyRestricted)', async ({ principal, enabled, initiallyRestricted }) => {
            let selfRestricted = initiallyRestricted;
            const snapshot = (): MachineAccessGrantsListResponseV1 => ({ ...initial, machineAccessClass: 'full', canManage: false, grants: [], ownDirectGrant: false,
                access: { ...initial.access, role: 'use', effectiveAccessClass: selfRestricted ? 'restricted' : 'full' },
                ownAccessSources: [{ principal, displayName: 'Shared with Bob', accessClass: 'full', selfRestricted }] });
            const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-member-class.test', accountId: 'bob', settings: {
                actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'machines.access.grant.set': ['ui'] } },
            } }], route: request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(choicePayload(enabled));
                if (request.path !== accessPath) return undefined;
                if (request.method === 'GET') {
                    if (projects(request) && (principal.kind === 'team' || request.url.searchParams.get('includeGrantAccessClass') === '1')) {
                        return Response.json(snapshot());
                    }
                    return Response.json({ ...initial, canManage: false, grants: [],
                        access: { ...initial.access, role: 'use', ...(projects(request) ? { effectiveAccessClass: 'full' } : {}) },
                        ownAccessSources: [{ principal, displayName: 'Shared with Bob' }] });
                }
                if (request.method === 'PUT') {
                    selfRestricted = (request.body as { restrictSelf: boolean }).restrictSelf;
                    getStorage().getState().applyMachines([{ ...createMachineFixture({ id: 'machine' }), accessClass: selfRestricted ? 'restricted' : 'full' }],
                        true, { sourceServerId: home.homes.machine!.id });
                    return Response.json({ kind: 'saved', grant: { machineId: 'machine', principal, level: 'view', accessClass: 'full' },
                        readiness: 'ready', canPrepareKeys: false });
                }
                return undefined;
            } });
            choiceFeature(home.homes.machine!.id, enabled);
            getStorage().getState().applyMachines([{ ...createMachineFixture({ id: 'machine' }), accessClass: initiallyRestricted ? 'restricted' : 'full' }],
                true, { sourceServerId: home.homes.machine!.id });
            try {
                const screen = await renderScreen(<Surface scope={{ serverId: home.homes.machine!.id, accountId: 'bob' }} />);
                await vi.waitFor(() => expect(screen.findByTestId('machine-share-own-access-class')).not.toBeNull());
                expect(screen.findByTestId('machine-share-own-access-class')?.props.accessibilityLabel).toBe(t(initiallyRestricted
                    ? 'machines.sharing.accessClass.restricted' : 'machines.sharing.accessClass.full'));
                // Use or Manage stays its own fact beside the access class.
                expect(screen.findByTestId('machine-share-own-level')).not.toBeNull();
                await screen.pressByTestIdAsync('machine-share-your-access');
                const toggle = () => screen.findByTestId('machine-share-restricted-for-me');
                if (!enabled && !initiallyRestricted) {
                    expect(toggle()).toBeNull();
                    expect(home.requests.filter(request => request.method === 'PUT')).toEqual([]);
                    await screen.unmount();
                    return;
                }
                if (!initiallyRestricted) {
                    expect(toggle()?.props.value).toBe(false);
                    await act(async () => { toggle()!.props.onValueChange(true); });
                }
                await vi.waitFor(() => expect(screen.findByTestId('machine-share-own-access-class')?.props.accessibilityLabel)
                    .toBe(t('machines.sharing.accessClass.restricted')));
                expect(toggle()?.props.value).toBe(true);
                expect(screen.findByTestId('machine-share-access-class-reason')?.props.children)
                    .toBe(t('machines.sharing.accessClass.restrictedForMeDetail', { machine: 'Devbox' }));
                // The member can undo their own choice; the one-time Full disclosure guards the next Full use, not this toggle.
                await act(async () => { toggle()!.props.onValueChange(false); });
                await vi.waitFor(() => expect(screen.findByTestId('machine-share-own-access-class')?.props.accessibilityLabel)
                    .toBe(t('machines.sharing.accessClass.full')));
                expect(home.requests.filter(request => request.method === 'PUT').map(request => request.body))
                    .toEqual(initiallyRestricted ? [{ principal, restrictSelf: false }]
                        : [{ principal, restrictSelf: true }, { principal, restrictSelf: false }]);
                if (!enabled) expect(toggle()).toBeNull();
            } finally { await home.dispose(); }
        });

        it.each([
            { principal: team, displayName: 'Teammates', owner: 'Alice',
                expected: t('machines.sharing.accessClass.reasonSource', { audience: 'Teammates' }) },
            { principal: bob, displayName: 'Bob', owner: 'Alice',
                expected: t('machines.sharing.accessClass.reasonDirect', { owner: 'Alice' }) },
            { principal: bob, displayName: 'Bob', owner: '',
                expected: t('machines.sharing.accessClass.reasonRestricted') },
        ].flatMap(entry => [false, true].map(selfRestricted => ({ ...entry, selfRestricted }))))('locks the recipient toggle and explains who set the Restricted grant (%j)', async ({
            principal, displayName, owner, expected, selfRestricted,
        }) => {
            const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-member-grant-restricted.test', accountId: 'bob' }],
                route: request => request.path === '/v1/features' || request.path === '/v1/features/authenticated' ? Response.json(choicePayload(true)) : request.path === accessPath && request.method === 'GET' ? Response.json({ ...initial, canManage: false, grants: [],
                    machineAccessClass: 'full', custodian: { ...initial.custodian, displayName: owner },
                    ownDirectGrant: false, access: { ...initial.access, role: 'use', effectiveAccessClass: 'restricted' },
                    ownAccessSources: [{ principal, displayName, accessClass: 'restricted', selfRestricted }] }) : undefined });
            choiceFeature(home.homes.machine!.id, true);
            try {
                const screen = await renderScreen(<Surface scope={{ serverId: home.homes.machine!.id, accountId: 'bob' }} />);
                await vi.waitFor(() => expect(screen.findByTestId('machine-share-own-access-class')?.props.accessibilityLabel)
                    .toBe(t('machines.sharing.accessClass.restricted')));
                await screen.pressByTestIdAsync('machine-share-your-access');
                expect(screen.findByTestId('machine-share-access-class-reason')?.props.children).toBe(expected);
                expect(screen.findByTestId('machine-share-restricted-for-me')).toBeNull();
                await act(async () => { current!.accessClass.setRestrictedForMe(false); current!.accessClass.setRestrictedForMe(true); });
                expect(home.requests.filter(request => request.method === 'PUT')).toEqual([]);
            } finally { await home.dispose(); }
        });

        // The share projection distinguishes the Machine class from the effective local row.
        async function withRestrictedMachine(serverId: string, run: () => Promise<void>) {
            await act(async () => getStorage().getState().applyMachines([{ ...createMachineFixture({ id: 'machine' }), accessClass: 'restricted' }],
                true, { sourceServerId: serverId }));
            try { await run(); } finally { getStorage().getState().applyMachines([], true, { sourceServerId: serverId }); }
        }

        it('tells a member a physical Restricted Machine decided and offers them no choice', async () => {
            const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-physical-restricted.test', accountId: 'bob' }],
                route: request => request.path === accessPath && request.method === 'GET' ? Response.json({ ...initial, machineAccessClass: 'restricted', canManage: false, grants: [],
                    ownDirectGrant: false, access: { ...initial.access, role: 'use', effectiveAccessClass: 'restricted' },
                    ownAccessSources: [{ principal: team, displayName: 'Teammates', accessClass: 'full', selfRestricted: true }] }) : undefined });
            try {
                await withRestrictedMachine(home.homes.machine!.id, async () => {
                    const screen = await renderScreen(<Surface scope={{ serverId: home.homes.machine!.id, accountId: 'bob' }} />);
                    await vi.waitFor(() => expect(screen.findByTestId('machine-share-own-access-class')).not.toBeNull());
                    await screen.pressByTestIdAsync('machine-share-your-access');
                    expect(screen.getTextContent()).toContain(t('machines.sharing.accessClass.reasonMachine', { machine: 'Devbox' }));
                    expect(screen.findByTestId('machine-share-restricted-for-me')).toBeNull();
                    expect(current?.accessClass.own).toBe('restricted');
                    await act(async () => { current!.accessClass.setRestrictedForMe(false); });
                    expect(home.requests.filter(request => request.method === 'PUT')).toEqual([]);
                    await screen.unmount();
                });
            } finally { await home.dispose(); }
        });

        it('shows the sharer why a physical Restricted Machine has no teammate default to choose', async () => {
            const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-physical-restricted-sharer.test', accountId: 'alice' }],
                route: request => request.path === accessPath && request.method === 'GET' ? Response.json({ ...initial, machineAccessClass: 'restricted',
                    access: { ...initial.access, effectiveAccessClass: 'restricted' }, grants: [{
                        machineId: 'machine', principal: team, level: 'view', accessClass: 'full', display: { name: 'Teammates' }, readiness: 'ready',
                        audience: [{ accountId: 'bob', displayName: 'Bob', readiness: 'ready', reason: null, canPrepareKeys: false, effectiveAccessClass: 'restricted' }],
                        removal: { losesAccessAccountIds: ['bob'] } }] }) : undefined });
            try {
                await withRestrictedMachine(home.homes.machine!.id, async () => {
                    const screen = await renderScreen(<Surface scope={{ serverId: home.homes.machine!.id, accountId: 'alice' }} />);
                    await vi.waitFor(() => expect(screen.findByTestId('machine-share-grant-team:team')).not.toBeNull());
                    await screen.pressByTestIdAsync('machine-share-grant-team:team');
                    expect(screen.findAllByType(DropdownMenu).filter(node => node.props.testID === 'machine-share-grant-access-class:team:team-field')).toEqual([]);
                    expect(screen.getTextContent()).toContain(t('machines.sharing.accessClass.reasonMachine', { machine: 'Devbox' }));
                    await screen.unmount();
                });
            } finally { await home.dispose(); }
        });

        it('offers no access class and no Restricted choice when the Home does not project them', async () => {
            const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-member-legacy.test', accountId: 'bob' }],
                route: request => request.path === accessPath && request.method === 'GET' ? Response.json({ ...initial, canManage: false, grants: [],
                    access: { ...initial.access, role: 'use' }, ownAccessSources: [{ principal: team, displayName: 'Teammates' }] }) : undefined });
            try {
                const screen = await renderScreen(<Surface scope={{ serverId: home.homes.machine!.id, accountId: 'bob' }} />);
                await vi.waitFor(() => expect(screen.findByTestId('machine-share-your-access')).not.toBeNull());
                await screen.pressByTestIdAsync('machine-share-your-access');
                expect(screen.findByTestId('machine-share-own-access-class')).toBeNull();
                expect(screen.findByTestId('machine-share-restricted-for-me')).toBeNull();
                expect(screen.getTextContent()).toContain(t('machines.sharing.upgradeRequired', { machine: 'Devbox' }));
                expect(home.requests.find(request => request.method === 'GET' && request.path === accessPath)?.url.searchParams.get('includeAccessClass')).toBe('1');
            } finally { await home.dispose(); }
        });

        it.each(classGrants.flatMap(([principal, key]) => [false, true].map(enabled => ({ principal, key, enabled }))))('gates the grant Restricted choice beside Use ($enabled, $key)', async ({ principal, key, enabled }) => {
            let accessClass: 'full' | 'restricted' = enabled ? 'full' : 'restricted';
            const snapshot = (): MachineAccessGrantsListResponseV1 => ({ ...initial, access: { ...initial.access, effectiveAccessClass: 'full' }, grants: [{
                machineId: 'machine', principal, level: 'view', accessClass, display: { name: 'Shared with Bob' }, readiness: 'ready',
                audience: [
                    { accountId: 'bob', displayName: 'Bob', readiness: 'ready', reason: null, canPrepareKeys: false, effectiveAccessClass: accessClass },
                    { accountId: 'cara', displayName: 'Cara', readiness: 'ready', reason: null, canPrepareKeys: false, effectiveAccessClass: 'restricted' },
                ],
                removal: { losesAccessAccountIds: ['bob', 'cara'] } }] });
            const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-sharer-class.test', accountId: 'alice', settings: {
                actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'machines.access.grant.set': ['ui'] } },
            } }], route: request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(choicePayload(enabled));
                if (request.path === '/v1/machines/machine') return Response.json({ machine: machineDetail });
                if (request.path !== accessPath) return undefined;
                if (request.method === 'GET') return Response.json(snapshot());
                if (request.method === 'PUT') {
                    accessClass = (request.body as { accessClass: typeof accessClass }).accessClass;
                    return Response.json({ kind: 'saved', grant: { machineId: 'machine', principal, level: 'view', accessClass },
                        readiness: 'ready', canPrepareKeys: false });
                }
                return undefined;
            } });
            choiceFeature(home.homes.machine!.id, enabled);
            try {
                const screen = await renderScreen(<Surface scope={{ serverId: home.homes.machine!.id, accountId: 'alice' }} />);
                await vi.waitFor(() => expect(screen.findByTestId(`machine-share-grant-${key}`)).not.toBeNull());
                await screen.pressByTestIdAsync(`machine-share-grant-${key}`);
                const field = () => screen.findAllByType(DropdownMenu)
                    .find(node => node.props.testID === `machine-share-grant-access-class:${key}-field`);
                expect(field()?.props.selectedId).toBe(enabled ? 'full' : 'restricted');
                const classRow = screen.findAllByType(Item).find(node => node.props.testID === `machine-share-grant-access-class:${key}`);
                const classLabel = t(enabled ? 'machines.sharing.accessClass.full' : 'machines.sharing.accessClass.restricted');
                expect(classRow?.findAll(node => node.props.children === classLabel).length).toBeGreaterThan(0);
                expect(field()?.props.items.map((item: { id: string }) => item.id)).toEqual(enabled ? ['full', 'restricted'] : ['full']);
                if (!enabled) { await screen.unmount(); return; }
                await act(async () => { field()!.props.onSelect('restricted'); });
                await vi.waitFor(() => expect(home.requests.filter(request => request.method === 'PUT').map(request => request.body))
                    .toEqual([{ principal, level: 'view', accessClass: 'restricted' }]));
                await vi.waitFor(() => expect(field()?.props.selectedId).toBe('restricted'));
            } finally { await home.dispose(); }
        });

        it.each([
            { enabled: true, machineAccessClass: 'full' as const, chosen: 'restricted' as const, sent: 'restricted' as const },
            // The sheet shows Full, so the request and the card that approves it say Full.
            { enabled: true, machineAccessClass: 'full' as const, chosen: null, sent: 'full' as const },
            { enabled: true, machineAccessClass: 'restricted' as const, chosen: null, sent: null },
            { enabled: false, machineAccessClass: 'full' as const, chosen: null, sent: null },
        ])('lets the owner choose Account access before adding someone (%j)', async ({ enabled, machineAccessClass, chosen, sent }) => {
            const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-add-class.test', accountId: 'alice', settings: {
                actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'machines.access.grant.set': ['ui'] } },
            } }], route: request => {
                if (request.path === '/v1/machines/machine') return Response.json({ machine: machineDetail });
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(choicePayload(enabled));
                if (request.path === '/v1/user/search') return Response.json({ users: [{ id: 'bob', username: 'bob', firstName: 'Bob', lastName: null,
                    avatar: null, bio: null, status: 'none', publicKey: null }], nextCursor: null });
                if (request.path !== accessPath) return undefined;
                if (request.method === 'GET') return Response.json({ ...initial, machineAccessClass, grants: [] });
                if (request.method === 'PUT') return Response.json({ kind: 'saved', grant: { machineId: 'machine', principal: bob, level: 'view' },
                    readiness: 'ready', canPrepareKeys: false });
                return undefined;
            } });
            choiceFeature(home.homes.machine!.id, enabled);
            try {
                const screen = await renderScreen(<Surface scope={{ serverId: home.homes.machine!.id, accountId: 'alice' }} />);
                await vi.waitFor(() => expect(screen.findByTestId('machine-share-search')).not.toBeNull());
                const field = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'machine-share-add-access-class-field');
                // At rest the sheet lists who has access; the choice comes with the people to add.
                expect(field()).toBeUndefined();
                screen.changeTextByTestId('machine-share-search', 'Bob');
                await vi.waitFor(() => expect(screen.findByTestId('machine-share-candidate-account:bob')).not.toBeNull());
                if (!enabled || machineAccessClass === 'restricted') expect(field()).toBeUndefined();
                else {
                    expect(field()?.props.selectedId).toBe('full');
                    expect(field()?.props.items.map((item: { id: string }) => item.id)).toEqual(['full', 'restricted']);
                }
                if (chosen) {
                    await act(async () => { field()!.props.onSelect(chosen); });
                    expect(field()?.props.selectedId).toBe(chosen);
                }
                await screen.pressByTestIdAsync('machine-share-candidate-account:bob');
                await vi.waitFor(() => expect(home.requests.filter(request => request.method === 'PUT').map(request => request.body))
                    .toEqual([{ principal: bob, level: 'view', ...(sent ? { accessClass: sent } : {}) }]));
                await screen.unmount();
            } finally { await home.dispose(); }
        });
    });

    it('leaves the only direct access on one press without opening a review', async () => {
        const snapshot: MachineAccessGrantsListResponseV1 = { ...initial, canManage: false, grants: [], ownDirectGrant: true,
            access: { ...initial.access, role: 'use' }, ownAccessSources: [{ principal: bob, displayName: 'Bob' }] };
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-leave-only.test', accountId: 'bob' }],
            route: request => request.path === '/v1/machines/machine/access'
                ? Response.json(request.method === 'GET' ? snapshot : { kind: 'left', effectiveAccess: 'none' }) : undefined });
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'bob' };
            function Surface() {
                const controller = useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope });
                return <ShareSheet host={SHARE_SHEET_HOST} model={controller.model} actions={controller.actions}
                    adapter={createMachineShareAdapter({ machineName: 'Devbox', online: true, controller })}
                    presentation="full" testID="machine-share-editor" />;
            }
            const screen = await renderScreen(<Surface />);
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-your-access')).not.toBeNull());
            await screen.pressByTestIdAsync('machine-share-your-access');
            await screen.pressByTestIdAsync('machine-share-remove:account:bob');
            await vi.waitFor(() => expect(home.requests.filter(request => request.method === 'DELETE')).toHaveLength(1));
            expect(screen.findByTestId('machine-share-remove-confirm:account:bob')).toBeNull();
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-your-access')).toBeNull());
        } finally { await home.dispose(); }
    });

    it('locks an incompatible directory candidate only after the typed Home refusal, retaining the query and exact target', async () => {
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-refusal.test', accountId: 'alice', settings: {
            actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'machines.access.grant.set': ['ui'] } },
        } }], route: request => {
            if (request.path === '/v1/user/search') return Response.json({ users: [{
                id: 'bob', username: 'bob', firstName: 'Bob', lastName: null, avatar: null, bio: null,
                status: 'none', publicKey: null,
            }], nextCursor: null });
            if (request.path !== '/v1/machines/machine/access') return undefined;
            if (request.method === 'GET') return Response.json({ ...initial, grants: [] });
            // Mode may have changed after the earlier list. Identity discovery is not mode authority.
            if (request.method === 'PUT') return Response.json({ kind: 'refused', code: 'recipient_encryption_incompatible' }, { status: 409 });
            return undefined;
        } });
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
            function Surface() {
                const controller = useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope });
                return <ShareSheet host={SHARE_SHEET_HOST} model={controller.model} actions={controller.actions}
                    adapter={createMachineShareAdapter({ machineName: 'Devbox', online: true, controller })}
                    presentation="full" testID="machine-share-editor" />;
            }
            const screen = await renderScreen(<Surface />);
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-search')).not.toBeNull());
            screen.changeTextByTestId('machine-share-search', 'Bob');
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-candidate-account:bob')).not.toBeNull());
            await screen.pressByTestIdAsync('machine-share-candidate-account:bob');
            await vi.waitFor(() => expect(home.requests.filter(request => request.method === 'PUT')).toHaveLength(1));
            await vi.waitFor(() => expect(screen.findAll(node => typeof node.props.children === 'string'
                && node.props.children.includes(t('machines.sharing.incompatible', { machine: 'Devbox', person: 'Bob' })))).not.toHaveLength(0));
            await screen.pressByTestIdAsync('machine-share-candidate-account:bob');
            expect(home.requests.filter(request => request.method === 'PUT')).toHaveLength(1);
            expect(screen.findByTestId('machine-share-search')?.props.value).toBe('Bob');
            expect(screen.findByTestId('machine-share-grant-account:bob')).toBeNull();
        } finally { await home.dispose(); }
    });
    it.each([
        { recipient: 'without encryption', readiness: { status: 'unavailable', reason: 'plain_account' }, asked: 0 },
        { recipient: 'with encryption', readiness: { status: 'available' }, asked: 1 },
    ])('asks the Home to share an encrypted Machine only with somebody who can open it ($recipient)', async ({ readiness, asked }) => {
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: `https://machine-readiness-${asked}.test`, accountId: 'alice',
            accountMode: 'e2ee', currentAccount: true, credentials: { token: createServedHomeAccountToken('alice', true),
                secret: Buffer.alloc(32, 7).toString('base64url') },
        }], route: request => {
            const person = { id: 'bob', username: 'bob', firstName: 'Bob', lastName: null, avatar: null, bio: null, status: 'none', publicKey: null };
            if (request.path === '/v1/user/search') return Response.json({ users: [person], nextCursor: null });
            if (request.path === '/v1/user/bob') return Response.json({ user: { ...person, badges: [], recipientEnvelopeReadiness: readiness } });
            if (request.path !== '/v1/machines/machine/access') return undefined;
            if (request.method === 'GET') return Response.json({ ...initial, access: { ...initial.access, resourceMode: 'e2ee' }, grants: [] });
            return Response.json({ kind: 'refused', code: 'recipient_encryption_incompatible' }, { status: 409 });
        } });
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
            function Surface() {
                const controller = useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope });
                return <ShareSheet host={SHARE_SHEET_HOST} model={controller.model} actions={controller.actions}
                    adapter={createMachineShareAdapter({ machineName: 'Devbox', online: true, controller })}
                    presentation="full" testID="machine-share-editor" />;
            }
            const screen = await renderScreen(<Surface />);
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-search')).not.toBeNull());
            screen.changeTextByTestId('machine-share-search', 'Bob');
            await vi.waitFor(() => expect(screen.findByTestId('machine-share-candidate-account:bob')).not.toBeNull());
            await screen.pressByTestIdAsync('machine-share-candidate-account:bob');
            // The same words name the cause and the way out, whether the sheet or the Home found it.
            await vi.waitFor(() => {
                const text = screen.getTextContent();
                expect(text).toContain(t('machines.sharing.incompatible', { machine: 'Devbox', person: 'Bob' }));
                expect(text).toContain(t('machines.sharing.incompatibleHelp', { person: 'Bob' }));
            });
            await screen.pressByTestIdAsync('machine-share-candidate-account:bob');
            expect(home.requests.filter(request => request.method === 'PUT')).toHaveLength(asked);
            await screen.unmount();
        } finally { await home.dispose(); }
    });
    it('keeps the Machine page roster as its content: Browse waits until someone starts adding (lab m-share A)', async () => {
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-share-page.test', accountId: 'alice' }],
            route: (request) => {
                if (request.path === '/v1/teams/list') return Response.json({ items: [teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) })], nextCursor: null });
                if (request.path === '/v1/teams/groups/list') return Response.json({ items: [], nextCursor: null });
                return request.path === '/v1/machines/machine/access' && request.method === 'GET' ? Response.json(initial) : undefined;
            } });
        const { MachineSharingSection } = await import('./MachineSharingSection');
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
            screen = await renderScreen(<MachineSharingSection machineId="machine" machineName="Devbox" scope={scope} shared={false} />);
            await vi.waitFor(() => expect(screen!.findByTestId('machine-share-grant-account:bob')).not.toBeNull());
            await vi.waitFor(() => expect(home.requests.some(request => request.path === '/v1/teams/list')).toBe(true));
            await act(async () => {});
            const browse = () => screen!.findAll(node => typeof node.props.testID === 'string'
                && node.props.testID.startsWith('machine-share-browse:'));
            // At rest the page reads as who has access, not a directory: no Browse rows trail the roster.
            expect(browse()).toHaveLength(0);
            // Adding starts at the search field; the directory's Browse entries come with it.
            screen.changeTextByTestId('machine-share-search', 'Sa');
            await vi.waitFor(() => expect(browse().length).toBeGreaterThan(0));
        } finally { await screen?.unmount(); await home.dispose(); }
    });
    it('keeps the Machine page to one callout: the rules wait behind Details instead of a second filled note (1202 §3)', async () => {
        const home = await serveActionHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-share-page-help.test', accountId: 'alice' }],
            route: (request) => {
                if (request.path === '/v1/teams/list') return Response.json({ items: [], nextCursor: null });
                if (request.path === '/v1/teams/groups/list') return Response.json({ items: [], nextCursor: null });
                return request.path === '/v1/machines/machine/access' && request.method === 'GET' ? Response.json(initial) : undefined;
            } });
        const { MachineSharingSection } = await import('./MachineSharingSection');
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
            screen = await renderScreen(<MachineSharingSection machineId="machine" machineName="Devbox" scope={scope} shared={false} />);
            await vi.waitFor(() => expect(screen!.findByTestId('machine-share-grant-account:bob')).not.toBeNull());
            // The trust fact is the page's one callout (D24); the rules are not a second note trailing the people.
            expect(screen.findByTestId('machine-share-trusted-os')).not.toBeNull();
            expect(screen.findByTestId('machine-share-help:note:0')).toBeNull();
            expect(screen.findByTestId('machine-share-help-content')).toBeNull();
            // They open from the one Details row, as in the full Share sheet.
            await screen.pressByTestIdAsync('machine-share-help');
            await vi.waitFor(() => expect(screen!.findByTestId('machine-share-help-content')).not.toBeNull());
        } finally { await screen?.unmount(); await home.dispose(); }
    });
});
