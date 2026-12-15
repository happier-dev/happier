import { act } from 'react-test-renderer';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { settingsParse } from '@/sync/domains/settings/settings';
import { storage } from '@/sync/domains/state/storage';
import { clearSessionListViewFilterRetentionForTests } from './useSessionListViewFilters';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const originalState = storage.getState();
afterEach(() => {
    standardCleanup();
    clearSessionListViewFilterRetentionForTests();
    storage.setState(originalState, true);
});

describe('Session space navigation', () => {
    it.each([false, true])('opens the machine row in global Sessions from a saved Space (cold list: %s)', async cold => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({}) });
        const { normalizeSessionListFilterV1 } = await import('@happier-dev/protocol/sessions/listFilter/sessionListFilterV1');
        const { useSessionListViewFilterController } = await import('./useSessionListViewFilterController');
        const { useSessionListSpaceNavigation } = await import('./useSessionListSpaceNavigation');
        const { MachineWorkHereSection } = await import('@/components/machines/page/MachineWorkHereSection');
        const { MachineWorkingCountsProvider } = await import('@/components/machines/work/machineWorkingCounts');
        const { router } = await import('expo-router');
        const { selectCollectionSpace } = await import('@/sync/domains/session/listing/sessionListSpaces');
        const { upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
        const { loadEffectiveHomeViewState, updateEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
        const homeViewBefore = loadEffectiveHomeViewState();
        const other = await upsertServerProfile({ serverUrl: 'https://other-machine-home.test', name: 'Other Home', source: 'manual' });
        await updateEffectiveHomeViewState(current => ({ ...current, activeTargetKind: 'server', activeTargetId: other.id }), { scope: 'device' });
        account.replaceSettings(settingsParse({ ...account.persistedSettings, collectionSpacesV1: { v: 1, spaces: [{
            entityKind: 'sessionWork', id: 'saved', name: 'Saved', icon: { kind: 'icon', name: 'filter' },
            includeNeedsYouEverywhere: false, filter: normalizeSessionListFilterV1({ source: 'direct' }),
        }] } }));
        selectCollectionSpace(account.scope, 'sessionWork', 'saved');
        const mountList = () => renderHook(() => {
            const controller = useSessionListViewFilterController();
            return { controller, navigation: useSessionListSpaceNavigation(controller) };
        });
        let list = cold ? null : await mountList();
        try {
            if (list) {
                await vi.waitFor(() => expect(list!.getCurrent().controller.spacesReady).toBe(true));
                await act(async () => list!.getCurrent().controller.setSearchQuery('discard previous narrowing'));
            }
            const work = await renderScreen(<MachineWorkingCountsProvider>
                <MachineWorkHereSection serverId={account.scope.serverId} machineId="target-machine"
                    accountScope={account.scope} online={false} isServerSwitching={false} />
            </MachineWorkingCountsProvider>);
            vi.mocked(router.navigate).mockClear();
            vi.mocked(router.dismissTo).mockClear();
            await work.pressByTestIdAsync('machine-work-here-sessions');
            // It opens the Sessions section (the app shell's section owner), so the filtered list is the one shown,
            // not Home under whatever column was open (live: Home beside the Machines column, 12-04 journey).
            await vi.waitFor(() => expect(router.dismissTo).toHaveBeenCalledWith('/'));
            expect(router.navigate).not.toHaveBeenCalled();
            if (!list) list = await mountList();
            await vi.waitFor(() => expect(list!.getCurrent().controller.filters.machines).toEqual({
                include: [{ serverId: account.scope.serverId, machineId: 'target-machine' }], exclude: [],
            }));
            expect(list.getCurrent().controller.selectedSpaceId).toBe('my-work');
            expect(list.getCurrent().controller.filters).toMatchObject({ homeServerIds: [account.scope.serverId],
                searchQuery: '', source: 'all' });
            expect(list.getCurrent().controller.queryHomes.map(home => home.serverId)).toEqual([account.scope.serverId]);
            expect(account.settingsWrites).toEqual([]);
        } finally {
            standardCleanup();
            await updateEffectiveHomeViewState(current => homeViewBefore ?? { ...current, activeTargetKind: null, activeTargetId: null }, { scope: 'device' });
            await account.dispose();
        }
    });

    it('switches the mounted Session list source without changing other filters or Account settings', async () => {
        vi.stubGlobal('window', new EventTarget());
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({}) });
        const { useSessionListViewFilterController } = await import('./useSessionListViewFilterController');
        const { useSessionListSourceShortcut } = await import('./useSessionListSourceShortcut');
        const { KeyboardShortcutProvider, useKeyboardCommand } = await import('@/keyboard/KeyboardShortcutProvider');
        let current!: ReturnType<typeof useSessionListViewFilterController>;
        let execute!: ReturnType<typeof useKeyboardCommand>;
        function Probe({ active }: { active: boolean }) {
            current = useSessionListViewFilterController();
            useSessionListSourceShortcut(current, active);
            execute = useKeyboardCommand();
            return null;
        }
        const content = (active: boolean) => <KeyboardShortcutProvider handlers={{}}><Probe active={active} /></KeyboardShortcutProvider>;
        const screen = await renderScreen(content(true));
        try {
            await act(async () => current.setSearchQuery('retain this search'));
            await act(async () => { expect(execute('sessionList.source.toggle')).toBe(true); });
            expect(current.displayFilters).toMatchObject({ source: 'direct', searchQuery: 'retain this search' });
            await act(async () => { execute('sessionList.source.toggle'); });
            expect(current.displayFilters).toMatchObject({ source: 'persisted', searchQuery: 'retain this search' });
            expect(account.settingsWrites).toEqual([]);
            await screen.update(content(false));
            expect(execute('sessionList.source.toggle')).toBe(false);
        } finally { await screen.unmount(); await account.dispose(); vi.unstubAllGlobals(); }
    });
    it('selects synchronously without settings Action admission or an Account-settings read', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({}) });
        const { useSessionListViewFilterController } = await import('./useSessionListViewFilterController');
        const { useSessionListSpaceNavigation } = await import('./useSessionListSpaceNavigation');
        const { readCollectionSpaceId } = await import('@/sync/domains/session/listing/sessionListSpaces');
        const { accountSettingsScopeKeySuffix } = await import('@/sync/domains/settings/scope/accountSettingsScope');
        const { normalizeSessionListFilterV1 } = await import('@happier-dev/protocol/sessions/listFilter/sessionListFilterV1');
        account.replaceSettings(settingsParse({ ...account.persistedSettings, collectionSpacesV1: { v: 1, spaces: [{
            entityKind: 'sessionWork', id: 'saved', name: 'Saved', icon: { kind: 'icon', name: 'filter' },
            includeNeedsYouEverywhere: false, filter: normalizeSessionListFilterV1({}),
        }] } }));
        const probe = await renderHook(() => {
            const controller = useSessionListViewFilterController();
            return useSessionListSpaceNavigation(controller);
        });
        try {
            const settingsReads = () => account.request.mock.calls.filter(([input, init]) =>
                String(input).includes('/v2/account/settings') && (init?.method ?? 'GET') === 'GET').length;
            const before = settingsReads();
            act(() => {
                expect(probe.getCurrent().selectSpace('saved')).toBe(true);
                expect(readCollectionSpaceId(accountSettingsScopeKeySuffix(account.scope), 'sessionWork')).toBe('saved');
            });
            expect(settingsReads()).toBe(before);
            expect(account.settingsWrites).toEqual([]);
            expect(account.artifacts.list()).toEqual([]);
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('selects an offered Space through the mounted view Action without saving settings', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({}) });
        const { normalizeSessionListFilterV1 } = await import('@happier-dev/protocol/sessions/listFilter/sessionListFilterV1');
        const { invokeScopeAction, registerSessionListScopeActionOwner } = await import('@/sync/ops/actions/scopeActionFamily');
        const { useSessionListViewFilterController } = await import('./useSessionListViewFilterController');
        const { useSessionListSpaceNavigation } = await import('./useSessionListSpaceNavigation');
        account.replaceSettings(settingsParse({ ...account.persistedSettings, collectionSpacesV1: { v: 1, spaces: [{
            entityKind: 'sessionWork', id: 'saved', name: 'Saved', icon: { kind: 'icon', name: 'filter' },
            includeNeedsYouEverywhere: false, filter: normalizeSessionListFilterV1({ startedBy: ['agents'] }),
        }] } }));
        const probe = await renderHook(() => {
            const controller = useSessionListViewFilterController();
            const { selectSpace } = useSessionListSpaceNavigation(controller);
            return { ...controller, selectSpace, coverage: 'complete' as const };
        });
        const unregister = registerSessionListScopeActionOwner(probe.getCurrent);
        const context = { serverId: account.scope.serverId, runtimeAccountId: account.scope.accountId };
        try {
            await vi.waitFor(() => expect(probe.getCurrent().spacesReady).toBe(true));
            await act(async () => {
                expect(await invokeScopeAction('session.list.view.set', { spaceId: 'saved' }, context)).toEqual({ ok: true });
            });
            expect(await invokeScopeAction('session.list.view.get', {}, context))
                .toMatchObject({ selectedSpaceId: 'saved', filters: { startedBy: ['agents'] } });
            expect(await invokeScopeAction('session.list.view.set', { spaceId: 'unknown' }, context))
                .toMatchObject({ ok: false, errorCode: 'client_control_unavailable' });
            expect(probe.getCurrent().selectedSpaceId).toBe('saved');
            expect(account.settingsWrites).toEqual([]);
        } finally { unregister(); await probe.unmount(); await account.dispose(); }
    });

    it('suspends saved filtering and navigation through Account enablement declarations, then restores selection', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({}) });
        const { normalizeSessionListFilterV1 } = await import('@happier-dev/protocol/sessions/listFilter/sessionListFilterV1');
        const { useSessionListViewFilterController } = await import('./useSessionListViewFilterController');
        const { useSessionListSpaceNavigation } = await import('./useSessionListSpaceNavigation');
        const { useSettingActionFeedback } = await import('@/components/settings/shell/useSettingActionFeedback');
        const space = { entityKind: 'sessionWork' as const, id: 'saved', name: 'Saved',
            icon: { kind: 'icon' as const, name: 'filter' as const }, includeNeedsYouEverywhere: true,
            filter: normalizeSessionListFilterV1({ homeServerIds: [account.scope.serverId], agents: { include: ['agent:happier.agent.codex/codex'], exclude: [] } }) };
        account.replaceSettings(settingsParse({ ...account.persistedSettings, collectionSpacesV1: { v: 1, spaces: [space] } }));
        const probe = await renderHook(() => {
            const controller = useSessionListViewFilterController();
            return { controller, navigation: useSessionListSpaceNavigation(controller), settings: useSettingActionFeedback() };
        });
        try {
            await vi.waitFor(() => expect(probe.getCurrent().controller.spaces.some(entry => entry.id === 'saved')).toBe(true));
            await act(async () => { expect(await probe.getCurrent().navigation.selectSpace('saved')).toBe(true); });
            expect(probe.getCurrent().controller.filters.agents?.include).toEqual(['agent:happier.agent.codex/codex']);
            for (const anchor of ['session.list.spacesEnabled', 'spaces.enabled']) {
                await act(async () => { expect(await probe.getCurrent().settings.setSetting({ anchor }, false)).toBe(true); });
                expect(probe.getCurrent().controller.spacesEnabled).toBe(false);
                expect(probe.getCurrent().controller.filters).toEqual(probe.getCurrent().controller.contextDefaultFilters);
                expect(probe.getCurrent().controller.includeNeedsYouEverywhere).toBe(false);
                expect(probe.getCurrent().controller.selectedSpaceId).toBe('saved');
                expect(probe.getCurrent().navigation.selectOrdinal(1)).toBe(false);
                expect(probe.getCurrent().navigation.selectRelative(-1)).toBe(false);
                expect(await probe.getCurrent().navigation.selectSpace('my-work')).toBe(false);
                act(() => { probe.getCurrent().controller.resetFilters(); });
                expect(probe.getCurrent().controller.filters.agents).toBeUndefined();
                expect(account.persistedSettings.collectionSpacesV1.spaces).toEqual([space]);
                await act(async () => { expect(await probe.getCurrent().settings.setSetting({ anchor }, true)).toBe(true); });
                expect(probe.getCurrent().controller.spacesEnabled).toBe(true);
                expect(probe.getCurrent().controller.filters.agents?.include).toEqual(['agent:happier.agent.codex/codex']);
                expect(probe.getCurrent().controller.selectedSpaceId).toBe('saved');
            }
        } finally { standardCleanup(); await account.dispose(); }
    });

    it.each(['my-work', 'saved'])('keeps the Settings Show coordinators intent when navigation replaces the mounted %s list', async initialSpaceId => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({}) });
        const { useSessionListViewFilterController } = await import('./useSessionListViewFilterController');
        const { useSessionListSpaceNavigation } = await import('./useSessionListSpaceNavigation');
        const { showOnlyCoordinatorsInSessionList } = await import('./useSessionListViewFilters');
        const renderList = () => renderHook(() => {
            const controller = useSessionListViewFilterController();
            return { controller, navigation: useSessionListSpaceNavigation(controller) };
        });
        try {
            const before = await renderList();
            await vi.waitFor(() => expect(before.getCurrent().controller.spacesReady).toBe(true));
            if (initialSpaceId === 'saved') {
                const { normalizeSessionListFilterV1 } = await import('@happier-dev/protocol/sessions/listFilter/sessionListFilterV1');
                await act(async () => { account.replaceSettings(settingsParse({ ...account.persistedSettings,
                    collectionSpacesV1: { v: 1, spaces: [{ entityKind: 'sessionWork', id: 'saved', name: 'Saved work',
                        icon: { kind: 'icon', name: 'filter' }, includeNeedsYouEverywhere: false,
                        filter: normalizeSessionListFilterV1({ homeServerIds: [account.scope.serverId], source: 'direct' }),
                    }] },
                })); });
                await act(async () => { expect(await before.getCurrent().navigation.selectSpace('saved')).toBe(true); });
                expect(before.getCurrent().controller.selectedSpaceId).toBe('saved');
            }
            act(() => { showOnlyCoordinatorsInSessionList(); });
            await before.unmount();
            const after = await renderList();
            await vi.waitFor(() => expect({ coordinator: after.getCurrent().controller.filters.coordinator,
                selectedSpaceId: after.getCurrent().controller.selectedSpaceId,
                pending: after.getCurrent().controller.navigationRequest,
            }).toEqual({ coordinator: 'coordinator', selectedSpaceId: 'my-work', pending: null }));
            expect(after.getCurrent().controller.selectedSpaceId).toBe('my-work');
            expect(account.settingsWrites).toEqual([]);
        } finally { standardCleanup(); await account.dispose(); }
    });

    it('navigates Session spaces through the declared local selection without changing saved definitions', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({}) });
        const { normalizeSessionListFilterV1 } = await import('@happier-dev/protocol/sessions/listFilter/sessionListFilterV1');
        const { CollectionSpacesV1Schema } = await import('@happier-dev/protocol/collections/spaces/collectionSpacesV1');
        const { useSessionListViewFilterController } = await import('@/components/sessions/shell/search/useSessionListViewFilterController');
        const { useSessionListSpaceNavigation } = await import('@/components/sessions/shell/search/useSessionListSpaceNavigation');
        const { showOnlyCoordinatorsInSessionList } = await import('@/components/sessions/shell/search/useSessionListViewFilters');
        const spaces = Array.from({ length: 10 }, (_, index) => ({
            entityKind: 'sessionWork' as const, id: `space-${index + 1}`, name: `Space ${index + 1}`,
            icon: { kind: 'icon' as const, name: 'filter' as const }, includeNeedsYouEverywhere: false,
            filter: normalizeSessionListFilterV1({ homeServerIds: [account.scope.serverId], includeInactive: index % 2 === 0 }),
        }));
        const workflowSpace = { entityKind: 'workflow' as const, id: 'other-workflows', name: 'Other workflows',
            icon: { kind: 'icon' as const, name: 'list' as const }, filter: { view: 'all' as const }, includeNeedsYouEverywhere: false };
        account.replaceSettings(settingsParse({ ...account.persistedSettings,
            collectionSpacesV1: CollectionSpacesV1Schema.parse({ v: 1, spaces: [workflowSpace, ...spaces] }) }));
        const probe = await renderHook(() => {
            const controller = useSessionListViewFilterController();
            return { controller, navigation: useSessionListSpaceNavigation(controller) };
        });
        try {
            await vi.waitFor(() => expect(probe.getCurrent().controller.spacesReady).toBe(true));
            const definitions = account.persistedSettings.collectionSpacesV1;
            expect(probe.getCurrent().controller.selectedSpaceId).toBe('my-work');
            await act(async () => { expect(probe.getCurrent().navigation.selectOrdinal(9)).toBe(true); });
            await vi.waitFor(() => expect(probe.getCurrent().controller.selectedSpaceId).toBe('space-8'));
            await act(async () => { probe.getCurrent().controller.setSearchQuery('discard this draft'); });
            await act(async () => { expect(await probe.getCurrent().navigation.selectSpace('space-10')).toBe(true); });
            await vi.waitFor(() => expect(probe.getCurrent().controller.selectedSpaceId).toBe('space-10'));
            expect(probe.getCurrent().controller.filters.searchQuery).toBe('');
            expect(probe.getCurrent().navigation.selectOrdinal(12)).toBe(false);
            expect(probe.getCurrent().navigation.selectRelative(1)).toBe(false);
            await act(async () => { expect(probe.getCurrent().navigation.selectRelative(-1)).toBe(true); });
            await vi.waitFor(() => expect(probe.getCurrent().controller.selectedSpaceId).toBe('space-9'));
            const reordered = { ...definitions, spaces: [workflowSpace, spaces[9]!, ...spaces.slice(0, 9)] };
            await act(async () => { account.replaceSettings(settingsParse({ ...account.persistedSettings, collectionSpacesV1: reordered })); });
            expect(probe.getCurrent().controller.selectedSpaceId).toBe('space-9');
            await act(async () => { expect(probe.getCurrent().navigation.selectOrdinal(2)).toBe(true); });
            await vi.waitFor(() => expect(probe.getCurrent().controller.selectedSpaceId).toBe('space-10'));
            await act(async () => { probe.getCurrent().controller.setSearchQuery('wait for the same Account catalog'); });
            const admittedVersion = storage.getState().settingsVersion;
            await act(async () => { storage.setState({ settingsVersion: null }); });
            await act(async () => { showOnlyCoordinatorsInSessionList(); });
            expect(probe.getCurrent().controller.spacesReady).toBe(false);
            expect(probe.getCurrent().controller.filters.searchQuery).toBe('wait for the same Account catalog');
            expect(probe.getCurrent().controller.filters.coordinator).toBeUndefined();
            expect(probe.getCurrent().controller.navigationRequest).toEqual({ kind: 'coordinators' });
            expect(probe.getCurrent().navigation.filterOpenRequested).toBe(false);
            await act(async () => { storage.setState({ settingsVersion: admittedVersion }); });
            await vi.waitFor(() => expect(probe.getCurrent().controller.selectedSpaceId).toBe('my-work'));
            await vi.waitFor(() => expect(probe.getCurrent().controller.filters.coordinator).toBe('coordinator'));
            expect(probe.getCurrent().controller.filters).toMatchObject({ ...probe.getCurrent().controller.contextDefaultFilters,
                coordinator: 'coordinator' });
            expect(probe.getCurrent().navigation.filterOpenRequested).toBe(true);
            expect(probe.getCurrent().controller.isSpaceModified).toBe(true);
            await act(async () => { probe.getCurrent().navigation.acknowledgeFilterOpenRequest(); });
            expect(probe.getCurrent().navigation.filterOpenRequested).toBe(false);
            const globalFilters = probe.getCurrent().controller.filters;
            const team = { serverId: account.scope.serverId, teamId: 'team-a' };
            const teamProbe = await renderHook(() => {
                const controller = useSessionListViewFilterController('active', { kind: 'team', team });
                return { controller, navigation: useSessionListSpaceNavigation(controller) };
            });
            await act(async () => { showOnlyCoordinatorsInSessionList(teamProbe.getCurrent().controller.viewContextKey); });
            await vi.waitFor(() => expect(teamProbe.getCurrent().controller.filters.coordinator).toBe('coordinator'));
            expect(teamProbe.getCurrent().controller.filters).toMatchObject({ scope: 'all_accessible',
                audiences: { include: [{ ...team, kind: 'team' }], exclude: [] } });
            expect(teamProbe.getCurrent().navigation.filterOpenRequested).toBe(true);
            expect(teamProbe.getCurrent().controller.isSpaceModified).toBe(true);
            expect(probe.getCurrent().controller.filters).toEqual(globalFilters);
            expect(account.persistedSettings.collectionSpacesV1).toEqual(reordered);
            expect(account.settingsWrites).toEqual([]);
            expect(account.artifacts.list()).toEqual([]);
        } finally { standardCleanup(); await account.dispose(); }
    });
});
