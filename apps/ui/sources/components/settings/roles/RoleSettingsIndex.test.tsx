import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { List } from '@happier-dev/plugin-ui/components';
import { SelectionActionBar } from '@/components/ui/selection/SelectionActionBar';

import { createDeferred, renderInCollectionLayout, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const boundary = vi.hoisted(() => ({
    list: vi.fn<() => Promise<{ ok: true; result: { items: unknown[] } }>>(),
    push: vi.fn(),
}));

vi.mock('react-native', async () => {
    const { createCapturingSectionListMock } = await import('@/dev/testkit/mocks/virtualizedList');
    return (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
        SectionList: createCapturingSectionListMock().module.SectionList,
    });
});

// Reuse RoleDetailScreen's Action front door: catalog reads and projection stay real.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
    createFrontDoorActionExecute: () => async (actionId: string) => {
        if (actionId === 'roles.list') return boundary.list();
        throw new Error(`Unexpected Action: ${actionId}`);
    },
}));

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: '/settings/roles', router: { push: boundary.push } }).module;
});

const { RoleSettingsIndex } = await import('./RoleSettingsIndex');
const { t } = await import('@/text');
const { RoleCollectionRail } = await import('./RoleCollectionRail');
const { invalidateRoleCatalog } = await import('@/components/roles/catalog/useRoleCatalog');
const { RolesRailDetail } = await import('@/components/roles/rail/RolesRailDetail');
const { CollectionList } = await import('@/components/ui/lists/collection/CollectionList');
const { OptionPickerOverlay } = await import('@/components/sessions/pickers/OptionPickerOverlay');
const { Item } = await import('@/components/ui/lists/Item');
const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
const { storage } = await import('@/sync/domains/state/storageStore');
const { applyPromptLibraryCatalogSnapshot, resetPromptLibraryCatalogSnapshotsForTests } = await import('@/sync/store/settings/promptLibraryCatalogSnapshot');
const { resetPromptLibraryCatalogEngineForTests } = await import('@/sync/engine/settings/promptLibraryCatalogEngine');
const { retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
installDisconnectedServerSocketBoundary();
beforeAll(loadSyncSingletonForTests);
let previousStorageState = storage.getState();
let previousSnapshot = getAppliedActiveServerSnapshot();
let previousAvailable = isAppliedActiveServerRuntimeAvailable();

async function renderLanding() {
    return renderInCollectionLayout(<RoleSettingsIndex />, 'split');
}

describe('Settings › Roles collection landing', () => {
    beforeEach(async () => {
        boundary.list.mockReset().mockResolvedValue({ ok: true, result: { items: [] } });
        boundary.push.mockReset();
        await act(async () => {
            previousStorageState = storage.getState();
            previousSnapshot = getAppliedActiveServerSnapshot();
            previousAvailable = isAppliedActiveServerRuntimeAvailable();
            publishAppliedActiveServerSnapshot({ serverId: 'server-1', serverUrl: 'https://roles.test', generation: 0 });
            storage.setState({ profileScope: { serverId: 'server-1', accountId: 'account-1' } });
            applyPromptLibraryCatalogSnapshot({ serverId: 'server-1', accountId: 'account-1' }, {
                catalog: { status: 'ready', rows: [{ record: { key: 'role-overrides', value: { v: 1, overrides: {} } }, revision: 1 }],
                    tombstones: [], diagnostics: [] },
                rawSettings: {}, sourceSettingsVersion: 0,
            }, true);
        });
    });

    afterEach(async () => {
        standardCleanup();
        await act(async () => {
            retireActiveServerAccountScopeLifetime();
            resetPromptLibraryCatalogEngineForTests();
            resetPromptLibraryCatalogSnapshotsForTests();
            storage.setState(previousStorageState);
            publishAppliedActiveServerSnapshot(previousSnapshot, previousAvailable);
        });
    });

    it('finishes an empty catalog read and offers creation instead of continued loading', async () => {
        const screen = await renderLanding();
        expect(screen.findByType(SurfaceStateCard).props.kind).toBe('empty');
        expect(Boolean(screen.findHostByTestId('settings.roles.landing-loading-spinner'))).toBe(false);
        await screen.pressByTestIdAsync('settings.roles.landing-action');
        expect(boundary.push).toHaveBeenCalledWith('/settings/roles/new');
    });

    it.each(['split', 'stacked'] as const)('uses one selection across role groups and skips roles that cannot be removed (%s)', async (mode) => {
        boundary.list.mockResolvedValue({ ok: true, result: { items: [
            { roleId: 'orchestrator', role: BUILT_IN_ROLES_V1.orchestrator, shared: false, viewOnly: false, migratedFromV0_2: false },
            { roleId: 'custom', role: { ...BUILT_IN_ROLES_V1.scout, name: 'Custom' }, revision: { headerVersion: 1, bodyVersion: 1 }, shared: false, viewOnly: false, migratedFromV0_2: false },
            { roleId: 'second', role: { ...BUILT_IN_ROLES_V1.scout, name: 'Second' }, revision: { headerVersion: 1, bodyVersion: 1 }, shared: false, viewOnly: false, migratedFromV0_2: false },
            { roleId: 'shared', role: { ...BUILT_IN_ROLES_V1.scout, name: 'Shared' }, revision: { headerVersion: 1, bodyVersion: 1 }, shared: true, viewOnly: false, migratedFromV0_2: false },
            ...Array.from({ length: 5 }, (_, index) => ({ roleId: `filler-${index}`, role: { ...BUILT_IN_ROLES_V1.scout, name: `Filler ${index}` }, shared: false, viewOnly: true, migratedFromV0_2: false })),
        ] } });
        const screen = await renderInCollectionLayout(mode === 'split' ? <RoleCollectionRail /> : <RoleSettingsIndex />, mode);
        const list = screen.findByType(List);
        const store = list.props.selection.multiple.store;
        const prefix = mode === 'split' ? 'settings.roles.row' : 'settings.roles.page.row';
        const key = async (id: string, key: string, modifiers = {}) => {
            const row = screen.findHostByTestId(`${prefix}.${id}`)!;
            await act(async () => { row.props.onFocus?.(); row.props.onKeyDown({ key, ...modifiers, preventDefault: vi.fn(), stopPropagation: vi.fn() }); });
        };
        await key('custom', 'x');
        expect(store.getSnapshot().selectedKeys).toEqual(new Set(['custom']));
        await key('custom', 'ArrowDown', { shiftKey: true });
        expect(store.getSnapshot().selectedKeys).toEqual(new Set(['custom', 'second']));
        expect(screen.findHostByTestId('settings.roles.bulk.remove')).toBeTruthy();
        await key('second', 'Escape');
        expect(screen.findAllByType(SelectionActionBar).filter(bar => bar.props.visible)).toHaveLength(0);
        await act(async () => { store.enter(); });
        await screen.pressByTestIdAsync(`${mode === 'split' ? 'settings.roles.row' : 'settings.roles.page.row'}.custom`);
        expect(store.getSnapshot().selectedKeys).toEqual(new Set(['custom']));
        await key('custom', ' ');
        expect(store.getSnapshot().selectedKeys.size).toBe(0);
        await key('custom', 'a', { ctrlKey: true });
        expect(store.getSnapshot().selectedKeys).toEqual(new Set(['custom', 'second']));
        expect(boundary.push).not.toHaveBeenCalled();
        if (mode === 'split') {
            await act(async () => { screen.findByType(CollectionList).props.search.onChangeText('Second'); });
            expect(store.getSnapshot().selectedKeys).toEqual(new Set(['custom', 'second']));
        }
    });

    it('keeps a pending catalog read loading until its empty result arrives', async () => {
        const pending = createDeferred<{ ok: true; result: { items: unknown[] } }>();
        boundary.list.mockReturnValue(pending.promise);
        const screen = await renderLanding();
        expect(screen.findByType(SurfaceStateCard).props.kind).toBe('loading');
        expect(screen.findHostByTestId('settings.roles.landing-loading-spinner')).toBeTruthy();
        expect(Boolean(screen.findHostByTestId('settings.roles.landing-action'))).toBe(false);
        await act(async () => { pending.resolve({ ok: true, result: { items: [] } }); });
        expect(Boolean(screen.findHostByTestId('settings.roles.landing-loading-spinner'))).toBe(false);
        expect(screen.findHostByTestId('settings.roles.landing-action')).toBeTruthy();
    });

    it('shows the first catalog read on the phone list before revealing its roles', async () => {
        const pending = createDeferred<{ ok: true; result: { items: unknown[] } }>();
        boundary.list.mockReturnValue(pending.promise);
        const screen = await renderInCollectionLayout(<RoleSettingsIndex />, 'stacked');
        expect(screen.findHostByTestId('settings.roles.page.loading-loading-spinner')).toBeTruthy();
        expect(screen.findHostByTestId('settings.roles.page.row.orchestrator')).toBeNull();
        await act(async () => { pending.resolve({ ok: true, result: { items: [{
            roleId: 'orchestrator', role: BUILT_IN_ROLES_V1.orchestrator,
            shared: false, viewOnly: false, migratedFromV0_2: false,
        }] } }); });
        expect(screen.findHostByTestId('settings.roles.page.loading-loading-spinner')).toBeNull();
        await screen.pressByTestIdAsync('settings.roles.page.row.orchestrator');
        expect(boundary.push).toHaveBeenCalledWith('/settings/roles/orchestrator');
    });

    it.each(['split', 'stacked'] as const)('offers Retry after a failed read and recovers to creation (%s)', async (mode) => {
        boundary.list.mockRejectedValueOnce(new Error('Roles transport unavailable'));
        const screen = await renderInCollectionLayout(<RoleSettingsIndex />, mode);
        const retryId = mode === 'split' ? 'settings.roles.landing-action' : 'settings.roles.page.failed-action';
        const createId = mode === 'split' ? 'settings.roles.landing-action' : 'settings.roles.page.add';
        expect(screen.findByType(SurfaceStateCard).props.kind).toBe('error');
        expect(Boolean(screen.findHostByTestId('settings.roles.landing-loading-spinner'))).toBe(false);
        expect(screen.findByTestId(retryId)!.props.accessibilityLabel).toBe(t('common.retry'));
        await screen.pressByTestIdAsync(retryId);
        if (mode === 'split') expect(screen.findByTestId(createId)!.props.accessibilityLabel).toBe(t('roles.settings.newRole'));
        else expect(screen.findHostByTestId('settings.roles.page.failed')).toBeNull();
        await screen.pressByTestIdAsync(createId);
        expect(boundary.push).toHaveBeenCalledWith('/settings/roles/new');
    });

    it.each(['split', 'stacked'] as const)('keeps saved roles visible and offers Retry when the catalog refresh fails (%s)', async (mode) => {
        const saved = {
            roleId: 'orchestrator', role: BUILT_IN_ROLES_V1.orchestrator,
            shared: false, viewOnly: false, migratedFromV0_2: false,
        };
        boundary.list.mockResolvedValue({ ok: true, result: { items: [saved] } });
        const screen = await renderInCollectionLayout(mode === 'split' ? <RoleCollectionRail /> : <RoleSettingsIndex />, mode);
        const row = mode === 'split' ? 'settings.roles.row.orchestrator' : 'settings.roles.page.row.orchestrator';
        const retry = mode === 'split' ? 'settings.roles.rail.failed-action' : 'settings.roles.page.failed-action';
        expect(screen.findHostByTestId(row)).toBeTruthy();

        boundary.list.mockRejectedValueOnce(new Error('Roles transport unavailable'));
        await act(async () => { invalidateRoleCatalog(); });
        expect(screen.findHostByTestId(row)).toBeTruthy();
        expect(screen.findByTestId(retry)?.props.accessibilityLabel).toBe(t('common.retry'));

        await screen.pressByTestIdAsync(retry);
        expect(screen.findByTestId(retry)).toBeNull();
        expect(screen.findHostByTestId(row)).toBeTruthy();
    });

    it('never labels the collection or open role picker empty before the first shared catalog answer', async () => {
        const pending = createDeferred<{ ok: true; result: { items: unknown[] } }>();
        boundary.list.mockReturnValue(pending.promise);
        const commits = vi.fn();
        const screen = await renderInCollectionLayout(<React.Profiler id="roles" onRender={commits}><RoleCollectionRail /><RolesRailDetail value={null} onChange={() => {}} /></React.Profiler>, 'split');
        expect(screen.findByType(CollectionList).props.count).toBeUndefined();
        expect(screen.findAllByType(Item).some(row => row.props.title === t('roles.rail.empty'))).toBe(false);
        expect(screen.findByType(OptionPickerOverlay).props.emptyText).toBe(t('common.loading'));
        expect(boundary.list).toHaveBeenCalledTimes(1);
        // The empty list, its rows' selection, and the Teams and Agents that say where a Role comes from.
        expect(commits).toHaveBeenCalledTimes(4);
        commits.mockClear();
        await act(async () => { pending.resolve({ ok: true, result: { items: [] } }); });
        expect(screen.findByType(CollectionList).props.count).toBe(0);
        // The count is said with what it counts ("Roles 0"), as every other settings collection does.
        expect(screen.findByType(CollectionList).props.title).toBe(t('roles.rail.label'));
        expect(screen.findByType(OptionPickerOverlay).props.emptyText).toBe(t('roles.rail.empty'));
        // The answer draws both once.
        expect(commits).toHaveBeenCalledTimes(1);
    });

    it('says in the open role picker where two roles with one name come from', async () => {
        const { builder, scout } = BUILT_IN_ROLES_V1;
        boundary.list.mockResolvedValue({ ok: true, result: { items: [
            { roleId: 'builder', role: builder, shared: false, viewOnly: false, migratedFromV0_2: false },
            { roleId: 'scout', role: scout, shared: false, viewOnly: false, migratedFromV0_2: false },
            { roleId: 'my-builder', role: builder, revision: { headerVersion: 1, bodyVersion: 1 },
                shared: false, viewOnly: false, migratedFromV0_2: false },
        ] } });
        const screen = await renderInCollectionLayout(<RolesRailDetail value={null} onChange={() => {}} />, 'split');
        await vi.waitFor(() => expect(screen.findByType(OptionPickerOverlay).props.options).toHaveLength(3));
        const suffixes = Object.fromEntries(screen.findByType(OptionPickerOverlay).props.options
            .map((option: { value: string; labelSuffix?: string }) => [option.value, option.labelSuffix]));
        expect(suffixes).toEqual({ builder: `· ${t('roles.settings.groupBuiltIn')}`, 'my-builder': `· ${t('projects.sources.groupYours')}`, scout: undefined });
    });

    it('lands on an available role instead of showing an empty invitation', async () => {
        boundary.list.mockResolvedValue({ ok: true, result: { items: [{
            roleId: 'orchestrator', role: BUILT_IN_ROLES_V1.orchestrator,
            shared: false, viewOnly: false, migratedFromV0_2: false,
        }] } });
        const screen = await renderLanding();
        expect(screen.findByType('Redirect').props.href).toBe('/settings/roles/orchestrator');
        expect(Boolean(screen.findHostByTestId('settings.roles.landing'))).toBe(false);
    });
    it.each(['split', 'stacked'] as const)('marks an edited role and explains a migrated one by name on the role list (%s)', async (mode) => {
        const { orchestrator, scout } = BUILT_IN_ROLES_V1;
        boundary.list.mockResolvedValue({ ok: true, result: { items: [
            { roleId: 'orchestrator', role: orchestrator, shared: false, viewOnly: false, migratedFromV0_2: false },
            { roleId: 'research', role: { ...scout, name: 'Research' }, revision: { headerVersion: 1, bodyVersion: 1 },
                shared: false, viewOnly: false, migratedFromV0_2: true },
        ] } });
        await act(async () => {
            applyPromptLibraryCatalogSnapshot({ serverId: 'server-1', accountId: 'account-1' }, {
                catalog: { status: 'ready', rows: [{ record: { key: 'role-overrides', value: { v: 1, overrides: {
                    orchestrator: { roleId: 'orchestrator', instructionsOverride: roleInstructionsFromTextV1('Lead, and run e2e before a pull request.') },
                } } }, revision: 2 }], tombstones: [], diagnostics: [] },
                rawSettings: {}, sourceSettingsVersion: 0,
            }, true);
        });
        const screen = await renderInCollectionLayout(mode === 'split' ? <RoleCollectionRail /> : <RoleSettingsIndex />, mode);
        const rowPrefix = mode === 'split' ? 'settings.roles.row' : 'settings.roles.page.row';
        await vi.waitFor(() => expect(screen.findHostByTestId(`${rowPrefix}.orchestrator`)).toBeTruthy());

        expect(screen.findHostByTestId(`${rowPrefix}.orchestrator.edited`)).toBeTruthy();
        expect(screen.findHostByTestId(`${rowPrefix}.research.edited`)).toBeNull();
        const note = screen.findAll(node => node.props?.testID === `${mode === 'split' ? 'settings.roles.rail' : 'settings.roles.page'}.migratedNote`
            && typeof node.props?.title === 'string')[0];
        expect(note?.props.title).toBe(t('roles.settings.migratedNote', { names: ['Research'] }));
    });
});
