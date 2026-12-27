import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QualifiedConnectedAccountProfileV4Schema} from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { QualifiedConnectedAccountQuotaSnapshotV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { QualifiedConnectedAccountGroupV4Schema, type QualifiedConnectedAccountGroupV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { ConnectedServiceAuthGroupPolicyV2Schema } from '@happier-dev/protocol/connect/connected-service-schemas';
import { createRootLayoutFeaturesResponse, flushHookEffects, measureMountedCollections, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createCommittedFiberRenderCounter, readTestRendererRoot } from '@/dev/testkit/performance/committedFiberCounts';
import { getServerFeaturesSnapshot, primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { updateEffectiveHomeViewState } from '@/sync/domains/server/selection/homeViewSelectionState';
import { storage } from '@/sync/domains/state/storageStore';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { __resetConnectedServiceQuotaSnapshotStore } from './connectedServiceQuotaSnapshotStore';
import { __resetQualifiedConnectedAccountQuotaSnapshotStore } from '@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore';
import { buildQualifiedQuotaSnapshotScopeKey, getQualifiedQuotaSnapshotEntry, loadQualifiedQuotaSnapshotOnce, reloadQualifiedQuotaSnapshotAfterRecovery } from '@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore';
import { createQualifiedQuotaTestHarness, quotaTestRef as ref, quotaTestSnapshot, quotaTestResponse,
    quotaTestProviderUsageSnapshot, quotaTestProviderUsageResponse } from './qualifiedConnectedAccountQuotaTestHarness';
import { useConnectedServiceQuotaSnapshots, type ConnectedServiceQuotaSnapshotsResult } from './useConnectedServiceQuotaSnapshots';
import { useQualifiedConnectedAccountQuota } from './useQualifiedConnectedAccountQuota';
import { useQualifiedConnectedAccountGroups } from './useQualifiedConnectedAccountGroups';
import { useProviderAccountUsageSnapshots } from './useProviderAccountUsageSnapshots';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';

vi.mock('socket.io-client', async (importOriginal) => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@legendapp/list/react-native', async () => (
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true, memoizeItems: true })
));
const route = vi.hoisted(() => ({ poolId: undefined as string | undefined }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return { ...createExpoRouterMock().module, useLocalSearchParams: () => route };
});
installDisconnectedServerSocketBoundary();

const snapshot = QualifiedConnectedAccountQuotaSnapshotV4Schema.parse({
    ...quotaTestSnapshot,
    meters: [{ meterId: 'weekly', label: 'Weekly', used: 40, limit: 100, unit: 'count',
        utilizationPct: null, resetsAt: null, status: 'ok', confidence: 'exact', details: { limitCategory: 'usage_limit' } }],
});
const fresh = QualifiedConnectedAccountQuotaSnapshotV4Schema.parse({
    ...snapshot, fetchedAt: 2, meters: [{ ...snapshot.meters[0]!, meterId: 'server-b', label: 'Server B' }],
});
const profileInput = [{ serviceId: 'anthropic', profileId: 'work' }] as const;

describe('useConnectedServiceQuotaSnapshots V4 transport', () => {
    let boundary: Awaited<ReturnType<typeof createQualifiedQuotaTestHarness>>;
    let selectedPool: QualifiedConnectedAccountGroupV4 | undefined;
    function Wrapper({ children }: React.PropsWithChildren) {
        return React.createElement(InjectedAuthProvider, { credentials: boundary.account.credentials, children });
    }

    function installAccountProfile(accountRef = ref) {
        storage.getState().applyProfile({ ...profileDefaults, id: 'quota-account', connectedAccountsV4: [
            QualifiedConnectedAccountProfileV4Schema.parse({
                ref: accountRef, status: 'connected', authenticationModeId: 'api-key',
                revisionSemantics: 'revisioned',
                credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationReady: true,
                configurationRevision: null, scopes: [],
            }),
        ] });
    }

    function installFeatures() {
        const features = createRootLayoutFeaturesResponse({ capabilities: {
            serverIdentity: { serverIdentityId: boundary.account.home.serverIdentityId! },
            connectedServices: { credentialDelete: { revisionGuard: true }, qualifiedAccounts: { protocolVersion: 4 } },
        } });
        boundary.features.mockImplementation(async () => Response.json(features));
        primeServerFeaturesSnapshot({ serverId: getActiveServerSnapshot().serverId, snapshot: { status: 'ready', features } });
        storage.getState().applySettingsLocal({ featureToggles: { connectedServices: true, 'connectedServices.quotas': true } });
    }

    async function selectFixtureHome() {
        const serverId = getActiveServerSnapshot().serverId;
        // The list feature gate follows the selected Home view, not merely the active connection.
        await updateEffectiveHomeViewState((current) => ({
            ...current, activeTargetKind: 'server', activeTargetId: serverId,
        }), { scope: 'device' });
    }

    function expectNoLegacyQuotaRequest() {
        expect(boundary.requests.filter(({ path }) => path.includes('/connect/') && !path.startsWith('/v4/connect/'))).toEqual([]);
    }

    beforeEach(async () => {
        standardCleanup();
        __resetConnectedServiceQuotaSnapshotStore();
        __resetQualifiedConnectedAccountQuotaSnapshotStore();
        resetServerFeaturesClientForTests();
        route.poolId = undefined;
        selectedPool = undefined;
        boundary = await createQualifiedQuotaTestHarness({ request: async input => {
            if (new URL(String(input)).pathname === '/v4/connect/qualified/group' && selectedPool) {
                return Response.json({ group: selectedPool });
            }
            return null;
        } });
        installAccountProfile();
        installFeatures();
        await selectFixtureHome();
        boundary.read.mockImplementation(async () => new Response(JSON.stringify(quotaTestResponse(snapshot)), { status: 200 }));
    });

    afterEach(async () => {
        standardCleanup();
        __resetConnectedServiceQuotaSnapshotStore();
        __resetQualifiedConnectedAccountQuotaSnapshotStore();
        await boundary?.dispose();
        resetServerFeaturesClientForTests();
        vi.restoreAllMocks();
    });

    it('uses the exact qualified V4 quota identity without issuing a legacy request', async () => {
        const hook = await renderHook(() => useConnectedServiceQuotaSnapshots(profileInput), { wrapper: Wrapper });
        await vi.waitFor(() => expect(hook.getCurrent().snapshotsByKey['anthropic/work']?.meters[0]?.meterId).toBe('weekly'));
        expect(boundary.read).toHaveBeenCalledWith(ref);
        expect(hook.getCurrent().usageRecordIdsByKey['anthropic/work']).toBe(quotaTestResponse(snapshot).sourceResolution.recordId);
        expect(boundary.controls).toEqual([]);
        expectNoLegacyQuotaRequest();
    });

    it('does no quota render work for Profile activity when the caller already supplies the exact V4 ref', async () => {
        const refs = [{ ref }];
        let renders = 0;
        const hook = await renderHook(() => {
            renders++;
            return useConnectedServiceQuotaSnapshots(refs);
        }, { wrapper: Wrapper });
        try {
            await vi.waitFor(() => expect(Object.values(hook.getCurrent().snapshotsByKey)[0]?.fetchedAt).toBe(snapshot.fetchedAt));
            await flushHookEffects();
            renders = 0;
            await act(async () => {
                const profile = storage.getState().profile;
                storage.getState().applyProfile({ ...profile, connectedAccountsV4: profile.connectedAccountsV4.map(account => ({
                    ...account, lastUsedAt: 123,
                })) });
            });
            expect(renders).toBe(0);
        } finally { await hook.unmount(); }
    });

    it('shows an account its pool saw refused as used up until the reset, on every way to name it', async () => {
        const until = Date.now() + 60 * 60_000;
        const refs = [{ ref }, ...profileInput];
        const hook = await renderHook(() => useConnectedServiceQuotaSnapshots(refs), { wrapper: Wrapper });
        const meters = () => Object.values(hook.getCurrent().snapshotsByKey).map(entry => entry?.meters[0]);
        const refuse = async (quotaExhaustedUntilMs: number | null, lastFailureProviderLimitId?: string) => await act(async () => {
            storage.getState().applyProfile({ ...storage.getState().profile, connectedAccountGroupsV4: [QualifiedConnectedAccountGroupV4Schema.parse({
                v: 1, ref: { service: ref.service, groupId: 'pool' }, displayName: 'Pool', policy: ConnectedServiceAuthGroupPolicyV2Schema.parse({}),
                activeConnectedAccountId: null, incarnation: 'group-row:pool', generation: 1, runtimeStateRevision: 1, state: {}, createdAt: 0, updatedAt: 0,
                members: [{ v: 1, connectedAccountId: ref.accountId, priority: 1, enabled: true, createdAt: 0, updatedAt: 0,
                    state: { quotaExhaustedUntilMs, lastFailureKind: 'usage_limit', lastFailureProviderLimitId } }],
            })] });
        });
        try {
            await vi.waitFor(() => expect(meters()).toMatchObject([{ used: 40 }, { used: 40 }]));
            await refuse(until);
            const exhausted = { meterId: 'weekly', remainingPct: 0, isExhausted: true, resetsAt: until };
            expect(meters()).toMatchObject([exhausted, exhausted]);
            const shown = hook.getCurrent();
            await act(async () => { storage.getState().applyProfile({ ...storage.getState().profile, connectedAccountGroupsV4: [
                ...storage.getState().profile.connectedAccountGroupsV4] }); });
            expect(hook.getCurrent()).toBe(shown);
            boundary.read.mockImplementation(async account => Response.json(quotaTestResponse({ ...fresh, ref: account,
                meters: ['weekly', 'weekly_model'].map(meterId => ({ ...snapshot.meters[0]!, meterId, label: meterId, resetsAt: until })) })));
            await act(async () => reloadQualifiedQuotaSnapshotAfterRecovery({ ref, serverBasis: boundary.context(ref).serverBasis }));
            const usedUp = () => Object.values(hook.getCurrent().snapshotsByKey)
                .map(entry => entry?.meters.filter(meter => meter.isExhausted).map(meter => meter.meterId));
            expect(usedUp()).toEqual([['weekly'], ['weekly']]);
            await refuse(until, 'weekly_model');
            expect(usedUp()).toEqual([['weekly_model'], ['weekly_model']]);
            boundary.read.mockImplementation(async account => Response.json(quotaTestResponse({ ...snapshot, fetchedAt: fresh.fetchedAt + 1, ref: account })));
            await act(async () => reloadQualifiedQuotaSnapshotAfterRecovery({ ref, serverBasis: boundary.context(ref).serverBasis }));
            await refuse(null);
            expect(meters()).toEqual([snapshot.meters[0], snapshot.meters[0]]);
        } finally { await hook.unmount(); }
    });

    it('keeps quota-status consumers idle when one account publishes a new snapshot', async () => {
        const other = { ...ref, accountId: 'other' };
        const refs = [{ ref }, { ref: other }];
        boundary.read.mockImplementation(async account => Response.json(quotaTestResponse({ ...snapshot, ref: account })));
        let statusCommits = 0;
        const StatusConsumer = React.memo(function StatusConsumer(_props: Pick<ConnectedServiceQuotaSnapshotsResult,
            'loadingByKey' | 'errorsByKey' | 'refreshingByKey' | 'readByKey' | 'backoffRetryAtByKey' | 'refreshableKeys' | 'usageRecordIdsByKey'>) {
            React.useLayoutEffect(() => { statusCommits++; });
            return null;
        });
        let current: ConnectedServiceQuotaSnapshotsResult | undefined;
        function Rail() {
            current = useConnectedServiceQuotaSnapshots(refs, { fetchPolicy: 'once' });
            return React.createElement(StatusConsumer, { loadingByKey: current.loadingByKey, errorsByKey: current.errorsByKey,
                refreshingByKey: current.refreshingByKey, readByKey: current.readByKey, backoffRetryAtByKey: current.backoffRetryAtByKey,
                refreshableKeys: current.refreshableKeys, usageRecordIdsByKey: current.usageRecordIdsByKey });
        }
        const screen = await renderScreen(React.createElement(Wrapper, { children: React.createElement(Rail) }));
        try {
            await vi.waitFor(() => expect(Object.values(current?.snapshotsByKey ?? {}).filter(Boolean)).toHaveLength(2));
            const before = current!;
            const otherKey = before.profiles.find(profile => profile.kind === 'qualified' && profile.ref.accountId === other.accountId)!.key;
            statusCommits = 0;
            boundary.read.mockImplementationOnce(async () => Response.json(quotaTestResponse(fresh)));
            await act(async () => reloadQualifiedQuotaSnapshotAfterRecovery({ ref, serverBasis: boundary.context(ref).serverBasis }));
            expect(Object.values(current!.snapshotsByKey).map(value => value?.fetchedAt)).toContain(fresh.fetchedAt);
            expect(current!.snapshotsByKey[otherKey]).toBe(before.snapshotsByKey[otherKey]);
            expect(statusCommits).toBe(0);
            expect(boundary.read.mock.calls.map(([account]) => account.accountId).sort()).toEqual(['other', 'work', 'work']);
        } finally { await screen.unmount(); }
    });

    it('shows the retained provider retry time when the Usage popover reopens during a backoff', async () => {
        const { SidebarUsagePopoverContent } = await import('@/components/navigation/shell/sidebarFooter/SidebarUsagePopoverContent');
        const now = Date.now();
        const retryAtMs = now + 45_000;
        const healthy = { ...snapshot, fetchedAt: now, state: 'loaded_data' as const };
        const refused = {
            ...healthy, state: 'error_last_known_good' as const,
            diagnostics: [{ kind: 'provider_http' as const, code: 'provider_backoff', status: 429, observedAtMs: now, retryAtMs }],
        };
        boundary.read.mockImplementation(async () => Response.json(quotaTestResponse(healthy)));
        const open = () => renderScreen(React.createElement(Wrapper, { children: React.createElement(SidebarUsagePopoverContent, {
            close: () => {}, maxHeight: 600,
        }) }));
        const first = await open();
        await vi.waitFor(() => expect(first.getTextContent()).toContain('60%'));
        boundary.read.mockImplementation(async () => Response.json(quotaTestResponse(refused, 'error')));
        await first.pressByTestIdAsync('sidebar-usage-refresh');
        await vi.waitFor(() => expect(first.findByTestId('sidebar-usage-refresh-error')).toBeTruthy());
        await first.unmount();

        const reopened = await open();
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(reopened.getTextContent()).toContain('60%');
        expect(reopened.getTextContent()).toContain(new Date(retryAtMs).toLocaleString());
    });

    it('keeps quota acquisition stable across one turn of account activity and reads one real allowance change', async () => {
        const hook = await renderHook(() => useConnectedServiceQuotaSnapshots(profileInput), { wrapper: Wrapper });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(boundary.read).toHaveBeenCalledTimes(1);
        const retained = hook.getCurrent().snapshotsByKey['anthropic/work'];
        // Exercise 27 activity updates, matching F4's observed request count.
        // lastUsedAt changes while the admitted quota transport/ref stays the same.
        for (let arrival = 1; arrival <= 27; arrival++) {
            await act(async () => {
                const profile = storage.getState().profile;
                storage.getState().applyProfile({ ...profile, connectedAccountsV4: profile.connectedAccountsV4.map(account => ({
                    ...account, lastUsedAt: arrival,
                })) });
                publishHomeAccountChange(getActiveServerSnapshot().serverId, ['turn-session'], { changeKinds: ['session'] });
            });
            await flushHookEffects({ cycles: 3, turns: 3 });
        }
        expect(boundary.read).toHaveBeenCalledTimes(1);
        expect(hook.getCurrent().snapshotsByKey['anthropic/work']).toBe(retained);
        boundary.read.mockImplementation(async () => Response.json(quotaTestResponse(fresh)));
        await act(async () => {
            publishHomeAccountChange(getActiveServerSnapshot().serverId,
                [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1], { changeKinds: ['account'] });
        });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(boundary.read).toHaveBeenCalledTimes(2);
        expect(hook.getCurrent().snapshotsByKey['anthropic/work']?.fetchedAt).toBe(fresh.fetchedAt);
    });

    it('PC-5 opens 20 cached pool members with reads only for stale keys and retries a failed member', async () => {
        const { QualifiedPoolDetail } = await import('@/components/settings/connectedServices/pools/QualifiedPoolDetail');
        const now = Date.now();
        const members = Array.from({ length: 20 }, (_, index) => ({ ref: { ...ref, accountId: `member-${index}` } }));
        selectedPool = QualifiedConnectedAccountGroupV4Schema.parse({
            v: 1, ref: { service: ref.service, groupId: 'pool-members' }, displayName: 'Pool members',
            policy: ConnectedServiceAuthGroupPolicyV2Schema.parse({}), activeConnectedAccountId: null,
            incarnation: 'group-row:pool-members', generation: 1, runtimeStateRevision: 1, state: {},
            members: members.map((member, index) => ({ v: 1, connectedAccountId: member.ref.accountId,
                priority: index, enabled: true, state: {}, createdAt: 0, updatedAt: 0 })),
            createdAt: 0, updatedAt: 0,
        });
        const snapshots = new Map(members.map((member, index) => [member.ref.accountId, {
            ...snapshot, ref: member.ref, fetchedAt: index < 3 ? now - 120_000 : now,
        }]));
        boundary.read.mockImplementation(async accountRef => Response.json(quotaTestResponse(snapshots.get(accountRef.accountId)!)));
        const keys = members.map(member => {
            const context = boundary.context(member.ref);
            const key = buildQualifiedQuotaSnapshotScopeKey(context);
            loadQualifiedQuotaSnapshotOnce(key, context);
            return key;
        });
        await vi.waitFor(() => expect(keys.every(key => getQualifiedQuotaSnapshotEntry(key).read)).toBe(true));
        boundary.read.mockClear();
        boundary.read.mockImplementation(async accountRef => {
            if (accountRef.accountId === 'member-0') return Response.json({ error: 'unavailable' }, { status: 400 });
            return Response.json(quotaTestResponse({ ...snapshots.get(accountRef.accountId)!, fetchedAt: now }));
        });

        const poolAccounts = members.map(member => QualifiedConnectedAccountProfileV4Schema.parse({
            ...storage.getState().profile.connectedAccountsV4[0]!, ref: member.ref,
        }));
        function SelectedPoolPage() {
            const groups = useQualifiedConnectedAccountGroups({
                serverId: getActiveServerSnapshot().serverId, service: ref.service, selectedGroupId: 'pool-members',
            });
            const group = groups.groups.find(value => value.ref.groupId === 'pool-members');
            return group ? React.createElement(QualifiedPoolDetail, {
                group, accounts: poolAccounts, serviceLabel: 'Pool accounts', mutations: groups,
            }) : null;
        }
        const groupReads = () => boundary.requests.filter(request => request.path === '/v4/connect/qualified/group');
        const opened = await renderScreen(React.createElement(Wrapper, { children: React.createElement(SelectedPoolPage) }));
        await vi.waitFor(() => expect(storage.getState().profile.connectedAccountGroupsV4
            .find(group => group.ref.groupId === 'pool-members')?.members).toHaveLength(20));
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(groupReads()).toHaveLength(1);
        expect(boundary.requests.filter(request => request.path === '/v4/connect/qualified/groups')).toEqual([]);
        expect(boundary.refresh).not.toHaveBeenCalled();
        expect(boundary.read.mock.calls.map(([accountRef]) => accountRef.accountId).sort()).toEqual(['member-0', 'member-1', 'member-2']);
        expect(getQualifiedQuotaSnapshotEntry(keys[0]!).error).not.toBeNull();
        expect(getQualifiedQuotaSnapshotEntry(keys[0]!).snapshot).not.toBeNull();
        await opened.unmount();

        boundary.read.mockClear();
        boundary.read.mockImplementation(async accountRef => Response.json(quotaTestResponse({ ...snapshots.get(accountRef.accountId)!, fetchedAt: now })));
        await renderScreen(React.createElement(Wrapper, { children: React.createElement(SelectedPoolPage) }));
        await vi.waitFor(() => expect(groupReads()).toHaveLength(2));
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(boundary.read.mock.calls.map(([accountRef]) => accountRef.accountId)).toEqual(['member-0']);
        expect(getQualifiedQuotaSnapshotEntry(keys[0]!).error).toBeNull();

        boundary.read.mockClear();
        await act(async () => publishHomeAccountChange(getActiveServerSnapshot().serverId,
            [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1], { changeKinds: ['account'] }));
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(boundary.read).toHaveBeenCalledTimes(20);
        expect(boundary.refresh).not.toHaveBeenCalled();
    });

    it('observes held quota across the edited pool legs without work when another pool changes', async () => {
        await selectFixtureHome();
        const { ConnectedServicesMultiProviderPoolsView } = await import('@/components/settings/connectedServices/ConnectedServicesMultiProviderPoolsView');
        const accounts = ['primary', 'secondary', 'unrelated'].map(accountId => ({ ...ref, accountId }));
        const groups = accounts.map(account => QualifiedConnectedAccountGroupV4Schema.parse({
            v: 1, ref: { service: account.service, groupId: `${account.accountId}-pool` }, displayName: `${account.accountId} pool`,
            policy: ConnectedServiceAuthGroupPolicyV2Schema.parse({}), activeConnectedAccountId: account.accountId,
            incarnation: `${account.accountId}-pool-row`, generation: 1, runtimeStateRevision: 1, state: {}, createdAt: 0, updatedAt: 0,
            members: [{ v: 1, connectedAccountId: account.accountId, priority: 1, enabled: true, state: {}, createdAt: 0, updatedAt: 0 }],
        }));
        storage.getState().applyProfile({ ...storage.getState().profile, connectedAccountGroupsV4: groups,
            connectedAccountsV4: accounts.map(account => QualifiedConnectedAccountProfileV4Schema.parse({
                ...storage.getState().profile.connectedAccountsV4[0], ref: account,
            })),
        });
        route.poolId = 'two-leg-pool';
        storage.getState().applySettingsLocal({ multiProviderPoolsV1: [{ id: route.poolId, label: 'Two legs',
            legs: groups.slice(0, 2).map(group => ({ group: group.ref })), models: [],
        }] });
        const readQuota = async (account: typeof ref) => {
            const context = boundary.context(account);
            const key = buildQualifiedQuotaSnapshotScopeKey(context);
            await act(async () => { loadQualifiedQuotaSnapshotOnce(key, context); });
            await vi.waitFor(() => expect(getQualifiedQuotaSnapshotEntry(key).read).toBe(true));
        };
        boundary.read.mockImplementation(async account => Response.json(quotaTestResponse({ ...snapshot, fetchedAt: Date.now(), ref: account })));
        await readQuota(accounts[0]!);
        const renders = vi.fn();
        const page = await renderScreen(React.createElement(Wrapper, { children: React.createElement(React.Profiler, { id: 'editor', onRender: renders },
            React.createElement(ConnectedServicesMultiProviderPoolsView)) }));
        try {
            await flushHookEffects({ cycles: 8, turns: 8 });
            expect(page.findByTestId('multi-provider-pool:leg:0:account:primary:meters'), page.getTextContent()).toBeTruthy();
            expect(page.findByTestId('multi-provider-pool:leg:1:account:secondary'), page.getTextContent()).toBeTruthy();
            expect(page.findByTestId('multi-provider-pool:leg:1:account:secondary:meters')).toBeNull();
            expect(boundary.read).toHaveBeenCalledTimes(1);
            expect(boundary.refresh).not.toHaveBeenCalled();
            renders.mockClear();
            await readQuota(accounts[2]!);
            await flushHookEffects({ cycles: 8, turns: 8 });
            expect(renders).not.toHaveBeenCalled();
            await readQuota(accounts[1]!);
            await vi.waitFor(() => expect(page.findByTestId('multi-provider-pool:leg:1:account:secondary:meters')).toBeTruthy());
            expect(boundary.read).toHaveBeenCalledTimes(3);
            expect(boundary.refresh).not.toHaveBeenCalled();
        } finally { await page.unmount(); }
    });

    it('updates usage on the populated index without rendering unrelated account rows', async () => {
        const { ConnectedServicesSettingsView } = await import('@/components/settings/connectedServices/ConnectedServicesSettingsView');
        const { ConnectedAccountIndexLiveFacts } = await import('@/components/settings/connectedServices/index/ConnectedAccountIndexRow');
        const { ConnectedServicesIndexView } = await import('@/components/settings/connectedServices/index/ConnectedServicesIndexView');
        const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
        const { router } = await import('expo-router');
        const native = await import('react-native');
        vi.spyOn(native, 'useWindowDimensions').mockReturnValue({ width: 1440, height: 940, scale: 1, fontScale: 1 });
        const accounts = Array.from({ length: 7 }, (_, index) => ({ ...ref, accountId: `work-${index}` }));
        const profile = storage.getState().profile;
        storage.getState().applyProfile({ ...profile, connectedAccountsV4: accounts.map(account => ({
            ...profile.connectedAccountsV4[0]!, ref: account,
        })) });
        const fetchedAt = Date.now();
        boundary.read.mockImplementation(async account => Response.json(quotaTestResponse({ ...snapshot, fetchedAt, ref: account })));
        const counts = createCommittedFiberRenderCounter();
        let currentRoot: ReturnType<typeof readTestRendererRoot> | undefined;
        const page = await renderScreen(React.createElement(Wrapper, { children: React.createElement(
            DestinationInstanceContext.Provider, {
                value: { tabId: 'services-overview', ref: { kind: 'settings', params: { view: 'all' } },
                    pathname: '/settings/connected-services', focused: true, isFocused: () => true, visible: true, navigation: router },
            }, React.createElement(React.Profiler, { id: 'connected-services', onRender: () => {
                if (currentRoot) counts.onCommitRoot(currentRoot());
            } }, React.createElement(ConnectedServicesSettingsView)),
        ) }));
        try {
            // The accounts are cards: the shared Collection places them at the width it measures on its first layout.
            await vi.waitFor(() => expect(page.findHostByTestId('connected-services-service:happier.agent.claude/anthropic:cards')).not.toBeNull());
            await measureMountedCollections(page);
            await vi.waitFor(() => expect(page.findHostByTestId('connected-services-account:happier.agent.claude/anthropic:work-6')).not.toBeNull());
            await flushHookEffects({ cycles: 8, turns: 8 });
            expect(boundary.read).not.toHaveBeenCalled();
            currentRoot = readTestRendererRoot(page.tree.root);
            counts.start();
            for (const account of accounts) {
                const context = boundary.context(account);
                const key = buildQualifiedQuotaSnapshotScopeKey(context);
                await act(async () => {
                    await loadQualifiedQuotaSnapshotOnce(key, context);
                });
                await vi.waitFor(() => expect(getQualifiedQuotaSnapshotEntry(key).snapshot?.fetchedAt).toBe(fetchedAt));
            }
            await flushHookEffects({ cycles: 8, turns: 8 });
            counts.stop();
            expect(page.findHostByTestId('connected-services-summary-as-of')).not.toBeNull();
            expect(boundary.read.mock.calls.map(([account]) => account)).toEqual(accounts);
            expect(boundary.refresh).not.toHaveBeenCalled();
            const work = counts.read();
            expect(work.rendersFor(ConnectedAccountIndexLiveFacts)).toBe(0);
            expect(work.rendersFor(ConnectedServicesIndexView)).toBe(0);
        } finally { await page.unmount(); }
    });

    it('shares visible summary and Session quota demand, retains facts on reopen, and revalidates once', async () => {
        const { useUsageSummary } = await import('@/components/hub/usage/useUsageSummary');
        const summary = await renderHook(() => useUsageSummary({ load: 'visible' }), { wrapper: Wrapper });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(boundary.read).toHaveBeenCalledTimes(1);
        expect(boundary.read).toHaveBeenCalledTimes(1);
        expect(summary.getCurrent().entries[0]?.fetchedAt).toBe(snapshot.fetchedAt);
        await summary.unmount();
        let finish!: (response: Response) => void;
        boundary.read.mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }));
        const reopened = await renderHook(() => useUsageSummary({ load: 'visible' }), { wrapper: Wrapper });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(reopened.getCurrent().entries[0]?.fetchedAt).toBe(snapshot.fetchedAt);
        expect(boundary.read).toHaveBeenCalledTimes(2);
        const joined = await renderHook(() => useConnectedServiceQuotaSnapshots(profileInput), { wrapper: Wrapper });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(joined.getCurrent().loadingByKey['anthropic/work']).toBe(false);
        expect(boundary.read).toHaveBeenCalledTimes(2);
        await act(async () => { finish(Response.json(quotaTestResponse(fresh))); });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(reopened.getCurrent().entries[0]?.fetchedAt).toBe(fresh.fetchedAt);
        await reopened.unmount(); await joined.unmount();
        await act(async () => { publishHomeAccountChange(getActiveServerSnapshot().serverId,
            [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1], { changeKinds: ['account'] }); });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(boundary.read).toHaveBeenCalledTimes(2);
    });

    it('refreshes retained quota on persisted usage changes without healthy GET polling', async () => {
        vi.useFakeTimers();
        try {
            const hook = await renderHook(() => useConnectedServiceQuotaSnapshots(profileInput), { wrapper: Wrapper });
            await flushHookEffects({ cycles: 8, turns: 8 });
            expect(hook.getCurrent().snapshotsByKey['anthropic/work']?.fetchedAt).toBe(1);
            await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
            expect(boundary.read).toHaveBeenCalledTimes(1);
            boundary.read.mockImplementation(async () => new Response(JSON.stringify(quotaTestResponse(fresh)), { status: 200 }));
            await act(async () => {
                publishHomeAccountChange(getActiveServerSnapshot().serverId,
                    [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1], { changeKinds: ['account'] });
            });
            await flushHookEffects({ cycles: 8, turns: 8 });
            expect(hook.getCurrent().snapshotsByKey['anthropic/work']?.fetchedAt).toBe(2);
            expect(boundary.read).toHaveBeenCalledTimes(2);
        } finally { vi.useRealTimers(); }
    });

    it('catches up a persisted change received during the admitted read and releases the observer on unmount', async () => {
        let finishFirst!: () => void;
        boundary.read.mockImplementationOnce(() => new Promise<Response>(resolve => {
            finishFirst = () => resolve(Response.json(quotaTestResponse(snapshot)));
        }));
        boundary.read.mockImplementation(async () => Response.json(quotaTestResponse(fresh)));
        const hook = await renderHook(() => useConnectedServiceQuotaSnapshots(profileInput), { wrapper: Wrapper });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(boundary.read).toHaveBeenCalledTimes(1);
        await act(async () => {
            publishHomeAccountChange(getActiveServerSnapshot().serverId, [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1]);
            publishHomeAccountChange(getActiveServerSnapshot().serverId, [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1]);
            finishFirst();
        });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(hook.getCurrent().snapshotsByKey['anthropic/work']?.fetchedAt).toBe(2);
        expect(boundary.read).toHaveBeenCalledTimes(2);
        await hook.unmount();
        publishHomeAccountChange(getActiveServerSnapshot().serverId, [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1]);
        await flushHookEffects({ cycles: 3, turns: 3 });
        expect(boundary.read).toHaveBeenCalledTimes(2);
    });

    it('ignores foreign and exact unrelated changes but catches up the connected Home wake', async () => {
        const hook = await renderHook(() => useConnectedServiceQuotaSnapshots(profileInput), { wrapper: Wrapper });
        await flushHookEffects({ cycles: 8, turns: 8 });
        boundary.read.mockImplementation(async () => Response.json(quotaTestResponse(fresh)));
        await act(async () => {
            publishHomeAccountChange('foreign-home', [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1]);
            publishHomeAccountChange(getActiveServerSnapshot().serverId, ['machine'], { changeKinds: ['machine'], usageQueryAffects: false });
        });
        await flushHookEffects({ cycles: 3, turns: 3 });
        expect(boundary.read).toHaveBeenCalledTimes(1);
        await act(async () => { publishHomeAccountChange(getActiveServerSnapshot().serverId, undefined,
            { source: 'connected', usageQueryAffects: false }); });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(hook.getCurrent().snapshotsByKey['anthropic/work']?.fetchedAt).toBe(2);
        expect(boundary.read).toHaveBeenCalledTimes(2);
    });

    it('shares retained provider-row acquisition, ages it locally, and consumes persisted usage changes', async () => {
        vi.useFakeTimers();
        try {
            const initial = quotaTestProviderUsageSnapshot();
            boundary.usageRead.mockImplementation(async () => Response.json(quotaTestProviderUsageResponse(initial)));
            const first = await renderHook(() => useProviderAccountUsageSnapshots([initial.recordId]), { wrapper: Wrapper });
            const second = await renderHook(() => useProviderAccountUsageSnapshots([initial.recordId]), { wrapper: Wrapper });
            await flushHookEffects({ cycles: 8, turns: 8 });
            expect(first.getCurrent().stateByRecordId[initial.recordId]).toBe('loaded_data');
            expect(boundary.usageRead).toHaveBeenCalledTimes(1);
            await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
            expect(first.getCurrent().stateByRecordId[initial.recordId]).toBe('stale_data');
            expect(boundary.usageRead).toHaveBeenCalledTimes(1);
            await first.unmount();
            const updated = { ...initial, observedAtMs: Date.now(), fetchedAtMs: Date.now() };
            boundary.usageRead.mockImplementation(async () => Response.json(quotaTestProviderUsageResponse(updated)));
            await act(async () => { publishHomeAccountChange(getActiveServerSnapshot().serverId,
                [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1], { changeKinds: ['account'] }); });
            await flushHookEffects({ cycles: 8, turns: 8 });
            expect(second.getCurrent().snapshotsByRecordId[initial.recordId]?.fetchedAtMs).toBe(updated.fetchedAtMs);
            expect(second.getCurrent().stateByRecordId[initial.recordId]).toBe('loaded_data');
            expect(boundary.usageRead).toHaveBeenCalledTimes(2);
            await second.unmount();
            publishHomeAccountChange(getActiveServerSnapshot().serverId, [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1]);
            await flushHookEffects({ cycles: 3, turns: 3 });
            expect(boundary.usageRead).toHaveBeenCalledTimes(2);
        } finally { vi.useRealTimers(); }
    });

    it('retains the last quota after failure without timed retries and recovers on a quota push', async () => {
        vi.useFakeTimers();
        try {
            const hook = await renderHook(() => useConnectedServiceQuotaSnapshots(profileInput), { wrapper: Wrapper });
            await flushHookEffects({ cycles: 8, turns: 8 });
            boundary.read.mockImplementationOnce(async () => new Response('{}', { status: 400 }));
            boundary.read.mockImplementation(async () => Response.json(quotaTestResponse(fresh)));
            await act(async () => { publishHomeAccountChange(getActiveServerSnapshot().serverId,
                [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1]); });
            await flushHookEffects({ cycles: 8, turns: 8 });
            expect(hook.getCurrent().snapshotsByKey['anthropic/work']?.fetchedAt).toBe(1);
            expect(boundary.read).toHaveBeenCalledTimes(2);
            await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
            await flushHookEffects({ cycles: 8, turns: 8 });
            expect(boundary.read).toHaveBeenCalledTimes(2);
            await act(async () => { publishHomeAccountChange(getActiveServerSnapshot().serverId,
                [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1], { changeKinds: ['account'] }); });
            await flushHookEffects({ cycles: 8, turns: 8 });
            expect(hook.getCurrent().snapshotsByKey['anthropic/work']?.fetchedAt).toBe(2);
            expect(boundary.read).toHaveBeenCalledTimes(3);
        } finally { vi.useRealTimers(); }
    });

    it('refuses a held provider-row response after the real Home generation changes', async () => {
        const initial = quotaTestProviderUsageSnapshot();
        let finishOld!: () => void;
        boundary.usageRead.mockImplementationOnce(() => new Promise<Response>(resolve => {
            finishOld = () => resolve(Response.json(quotaTestProviderUsageResponse(initial)));
        }));
        const hook = await renderHook(() => useProviderAccountUsageSnapshots([initial.recordId]), { wrapper: Wrapper });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(boundary.usageRead).toHaveBeenCalledTimes(1);
        const updated = { ...initial, meters: [{ ...initial.meters[0]!, used: 50 }] };
        await act(async () => {
            await boundary.dispose();
            boundary = await createQualifiedQuotaTestHarness({ serverUrl: 'https://qualified-quota-second.test', serverIdentityId: 'srv_qualified_quota_second' });
            installAccountProfile(); installFeatures(); await selectFixtureHome();
            boundary.usageRead.mockImplementation(async () => Response.json(quotaTestProviderUsageResponse(updated)));
        });
        await hook.rerender();
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(hook.getCurrent().snapshotsByRecordId[initial.recordId]?.meters[0]?.used).toBe(50);
        await act(async () => { finishOld(); });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(hook.getCurrent().snapshotsByRecordId[initial.recordId]?.meters[0]?.used).toBe(50);
    });

    it('drains a persisted wake after manual refresh settles without another provider probe', async () => {
        const hook = await renderHook(() => useQualifiedConnectedAccountQuota(ref), { wrapper: Wrapper });
        await flushHookEffects({ cycles: 8, turns: 8 });
        let finishRead!: () => void;
        boundary.read.mockImplementationOnce(() => new Promise<Response>(resolve => {
            finishRead = () => resolve(Response.json(quotaTestResponse(fresh)));
        }));
        const newest = { ...fresh, fetchedAt: 3 };
        boundary.read.mockImplementation(async () => Response.json(quotaTestResponse(newest)));
        let refresh!: Promise<void>;
        await act(async () => { refresh = hook.getCurrent().refresh(); });
        await vi.waitFor(() => expect(boundary.read).toHaveBeenCalledTimes(2));
        await act(async () => {
            publishHomeAccountChange(getActiveServerSnapshot().serverId, [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1]);
            finishRead(); await refresh;
        });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(hook.getCurrent().snapshot?.fetchedAt).toBe(3);
        expect(boundary.read).toHaveBeenCalledTimes(3);
        expect(boundary.refresh).toHaveBeenCalledTimes(1);
    });

    it('observes a novel qualified account without inventing a legacy service id', async () => {
        const novelRef = { service: { pluginId: 'acme.connected.accounts', localId: 'gateway' }, accountId: 'work' };
        const novelSnapshot = { ...snapshot, ref: novelRef };
        installAccountProfile(novelRef);
        boundary.read.mockImplementation(async () => new Response(JSON.stringify(quotaTestResponse(novelSnapshot)), { status: 200 }));
        const hook = await renderHook(() => useConnectedServiceQuotaSnapshots([{ ref: novelRef }]), { wrapper: Wrapper });
        const key = 'acme.connected.accounts%2Fgateway/work';
        await vi.waitFor(() => expect(hook.getCurrent().snapshotsByKey[key]).toMatchObject({ ref: novelRef }));
        expect(boundary.read).toHaveBeenCalledWith(novelRef);
        expect(hook.getCurrent().profiles).toContainEqual(expect.objectContaining({ kind: 'qualified', key, ref: novelRef }));
        expectNoLegacyQuotaRequest();
    });

    it('never exposes a prior-server V4 snapshot after the real active Home changes', async () => {
        const hook = await renderHook(() => useConnectedServiceQuotaSnapshots(profileInput), { wrapper: Wrapper });
        await vi.waitFor(() => expect(hook.getCurrent().snapshotsByKey['anthropic/work']?.meters[0]?.meterId).toBe('weekly'));
        const originalHome = getActiveServerSnapshot();
        await act(async () => {
            await boundary.dispose();
            boundary = await createQualifiedQuotaTestHarness({ serverUrl: 'https://qualified-quota-second.test', serverIdentityId: 'srv_qualified_quota_second', snapshot: fresh });
            installAccountProfile();
            installFeatures();
            await selectFixtureHome();
            boundary.read.mockImplementation(async () => new Response(JSON.stringify(quotaTestResponse(fresh)), { status: 200 }));
        });
        expect(getActiveServerSnapshot().serverId).not.toBe(originalHome.serverId);
        await hook.rerender();
        expect(hook.getCurrent().snapshotsByKey['anthropic/work']?.meters[0]?.meterId).not.toBe('weekly');
        await vi.waitFor(() => expect(hook.getCurrent().snapshotsByKey['anthropic/work']?.meters[0]?.meterId).toBe('server-b'));
        expect(boundary.read).toHaveBeenCalledWith(ref);
        expectNoLegacyQuotaRequest();
    });

    it('performs no quota operation when the advertised qualified protocol is not 4', async () => {
        await boundary.dispose();
        boundary = await createQualifiedQuotaTestHarness({
            serverUrl: 'https://qualified-quota-future.test',
            serverIdentityId: 'srv_qualified_quota_future',
            qualifiedAccountsProtocol: 5,
        });
        installAccountProfile();
        storage.getState().applySettingsLocal({ featureToggles: { connectedServices: true, 'connectedServices.quotas': true } });
        await selectFixtureHome();
        expect(await getServerFeaturesSnapshot()).toEqual({ status: 'unsupported', reason: 'invalid_payload', cause: 'schema' });
        await renderHook(() => useConnectedServiceQuotaSnapshots(profileInput), { wrapper: Wrapper });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(boundary.read).not.toHaveBeenCalled();
        expect(boundary.refresh).not.toHaveBeenCalled();
        expect(boundary.controls).toEqual([]);
        expectNoLegacyQuotaRequest();
    });

    it('shares one V4 quota entry between the list and detail readers', async () => {
        const hook = await renderHook(() => ({
            list: useConnectedServiceQuotaSnapshots(profileInput),
            detail: useQualifiedConnectedAccountQuota(ref),
        }), { wrapper: Wrapper });
        await vi.waitFor(() => expect(hook.getCurrent().detail.snapshot?.meters[0]?.meterId).toBe('weekly'));
        expect(hook.getCurrent().list.snapshotsByKey['anthropic/work']?.meters[0]?.meterId).toBe('weekly');
        expect(boundary.read).toHaveBeenCalledTimes(1);
    });

    it('refreshes selected list accounts with a shared read entry even when detail refresh is disabled', async () => {
        const hook = await renderHook(() => ({
            list: useConnectedServiceQuotaSnapshots(profileInput, { fetchPolicy: 'once' }),
            detail: useQualifiedConnectedAccountQuota(ref, { refreshMachineId: null }),
        }), { wrapper: Wrapper });
        await vi.waitFor(() => expect(hook.getCurrent().list.snapshotsByKey['anthropic/work']?.fetchedAt).toBe(1));
        let finishRefresh!: () => void;
        boundary.refresh.mockImplementationOnce(() => new Promise<Response>((resolve) => {
            finishRefresh = () => resolve(new Response(JSON.stringify({ success: true }), { status: 200 }));
        }));
        boundary.read.mockImplementation(async () => new Response(JSON.stringify(quotaTestResponse(fresh)), { status: 200 }));
        let refresh!: Promise<void>;
        await act(async () => { refresh = hook.getCurrent().list.refresh(['anthropic/work']); });
        await vi.waitFor(() => expect(boundary.refresh).toHaveBeenCalledWith(ref));
        expect(hook.getCurrent().list.refreshingByKey['anthropic/work']).toBe(true);
        expect(hook.getCurrent().list.snapshotsByKey['anthropic/work']?.fetchedAt).toBe(1);
        await act(async () => { finishRefresh(); await refresh; });
        expect(hook.getCurrent().list.snapshotsByKey['anthropic/work']?.fetchedAt).toBe(2);
        expect(hook.getCurrent().detail.snapshot?.fetchedAt).toBe(2);
        expect(hook.getCurrent().list.refreshingByKey['anthropic/work']).toBe(false);
        expect(hook.getCurrent().list.errorsByKey['anthropic/work']).toBeNull();
        expect(boundary.controls).toEqual([{ machineId: 'machine-selected', command: { operation: 'describeService', service: ref.service, requiredOperation: 'quota_refresh' } }]);
        boundary.refresh.mockClear();
        await act(async () => { await hook.getCurrent().list.refresh(['missing/account']); });
        expect(boundary.refresh).not.toHaveBeenCalled();
    });
});
