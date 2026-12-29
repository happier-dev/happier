import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { HappierUiPlatformProvider } from '@happier-dev/plugin-ui/environment';
import { compileEntityListFilterV1, type CollectionFilterMapV1 } from '@happier-dev/protocol/collections/filter/entityListFilterV1';
import type { EntityFilterRegistryV1 } from '@happier-dev/protocol/collections/filter/fieldRegistryV1';
import { createDefaultCollectionSpaceV1, type CollectionSpaceV1 } from '@happier-dev/protocol/collections/spaces/collectionSpacesV1';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { DEFAULT_WORKFLOW_LIST_FILTER_V1, workflowListFilterFieldsV1 } from '@happier-dev/protocol/workflows/listing/workflowListFilterV1';
import { DEFAULT_DISCUSSION_LIST_FILTER_V1, discussionListFilterFieldsV1 } from '@happier-dev/protocol/discussions/listing/discussionListFilterV1';
import { DEFAULT_DEPLOYMENT_ENVIRONMENT_LIST_FILTER_V1, deploymentEnvironmentListFilterFieldsV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentListFilterV1';
import { DEFAULT_REVIEW_LIST_FILTER_V1, reviewListFilterFieldsV1 } from '@happier-dev/protocol/reviews/reviewListFilterV1';
import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { settingsParse } from '@/sync/domains/settings/settings';
import { storage, useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { useCollectionSpaceFilter } from './useCollectionSpaceFilter';
import { useCollectionSpaceHeader } from './useCollectionSpaceHeader';
import { useCollectionSpaceEditing } from './useCollectionSpaceEditing';
import { useNewSessionOrganizationPlacement } from '@/components/sessions/new/organization/useNewSessionOrganizationPlacement';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { selectCollectionSpace } from '@/sync/domains/session/listing/sessionListSpaces';
import { readCollectionSpaceDefaultV1 } from '@/components/settings/session/collectionSpaceDefaults';
import CollectionSpacesSettingsView from '@/components/settings/session/CollectionSpacesSettingsView';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({ original: await importOriginal<Record<string, unknown>>(), renderItems: true }).module;
});
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
// Deleting a space asks once (P6 §7.1); the person confirms it here.
const { confirm } = vi.hoisted(() => ({ confirm: vi.fn(async () => true) }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    confirmResult: true, spies: { confirm },
}).module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/components/ui/popover', async original => (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(original));
vi.mock('socket.io-client', async original => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const originalState = storage.getState();
afterEach(() => { standardCleanup(); storage.setState(originalState, true); });

async function mountEntity<K extends 'workflow' | 'discussion' | 'deploymentEnvironment' | 'review', Facts>(input: {
    kind: K; defaultFilter: CollectionFilterMapV1[K]; narrowed: CollectionFilterMapV1[K];
    registry: EntityFilterRegistryV1<CollectionFilterMapV1[K], Facts>; rows: readonly (Facts & { id: string })[];
    mode?: 'plain' | 'e2ee';
    settingsVersion?: number;
}) {
    let offline = false;
    const account = await createSecretSettingsTestHarness({ mode: input.mode, settingsVersion: input.settingsVersion, settings: settingsParse({ actionsSettingsV1: ActionsSettingsV1Schema.parse({
        v: 1, approvalWaivedSurfaces: { 'settings.invoke': ['ui'] },
    }) }), handleRequest: async (path, init) => {
        if (offline && path === '/v2/account/settings' && init?.method === 'POST') throw new TypeError('Offline');
        return null;
    } });
    let view!: ReturnType<typeof useCollectionSpaceFilter<K>>;
    let header!: ReturnType<typeof useCollectionSpaceHeader<K, Facts>>;
    let ids: string[] = [];
    function Host() {
        const lifetime = useActiveServerAccountScopeLifetime();
        view = useCollectionSpaceFilter(input.kind, { lifetime, defaultName: 'All', defaultFilter: input.defaultFilter });
        header = useCollectionSpaceHeader({ entityKind: input.kind, testIDPrefix: 'joined', defaultName: 'All',
            view, registry: input.registry, bindings: {},
            defaultIcon: createDefaultCollectionSpaceV1(input.kind).icon });
        const match = compileEntityListFilterV1(input.registry, view.filters);
        ids = input.rows.filter(row => match(row) === 'match').map(row => row.id);
        return <>{header.titleControl}{header.strip}{header.conditionRow}{header.overlays}</>;
    }
    const element = <HappierUiPlatformProvider platform={{ platform: 'ios', colorScheme: 'light' }}><Host /></HappierUiPlatformProvider>;
    const screen = await renderScreen(element);
    const selectTitleMenuItem = async (testID: string) => {
        const menu = screen.tree.findAllByType(DropdownMenu).find(node => node.props.items.some((item: { testID?: string }) => item.testID === testID));
        expect(menu).toBeDefined();
        const item = menu!.props.items.find((item: { testID?: string }) => item.testID === testID);
        await act(async () => { menu!.props.onSelect(item.id); });
    };
    return { account, screen, element, view: () => view, header: () => header, ids: () => ids,
        edit: () => selectTitleMenuItem('joined-menu-edit'),
        saveAs: () => selectTitleMenuItem('joined-menu-save-as'),
        // An ordinary New Session entry mounted now: the Space it starts in, if any.
        newEntrySpaceId: async () => {
            const entry = await renderHook(() => useNewSessionOrganizationPlacement({
                serverId: null, executionTarget: null, directory: '', startInActiveSpace: true,
            }));
            const spaceId = entry.getCurrent().spaceMembership?.spaceId ?? null;
            await entry.unmount();
            return spaceId;
        },
        setOffline: (next: boolean) => { offline = next; } };
}

describe('saved Space deletion through the mounted Action owner', () => {
    it.each(['sessionWork', 'workflow', 'discussion', 'deploymentEnvironment'] as const)('%s consumes the editor confirmation once even with saved Ask', async entityKind => {
        confirm.mockClear();
        const base = createDefaultCollectionSpaceV1(entityKind);
        const saved = { ...base, id: 'release', name: 'Release' };
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({
            collectionSpacesV1: { v: 1, spaces: [saved] },
            actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, actions: {
                'settings.invoke': { approvalRequiredSurfaces: ['ui'] },
            } }),
        }) });
        let editing!: ReturnType<typeof useCollectionSpaceEditing>;
        const anchorRef = { current: null };
        function Host() {
            editing = useCollectionSpaceEditing({ entityKind, testIDPrefix: 'deletion', scope: account.scope,
                spaces: [saved], selectedSpace: saved, currentFilter: base.filter,
                suggestion: { name: 'Work', icon: base.icon }, summary: [], anchorRef });
            return editing.formOverlay;
        }
        const screen = await renderScreen(<HappierUiPlatformProvider platform={{ platform: 'ios', colorScheme: 'light' }}><Host /></HappierUiPlatformProvider>);
        try {
            await act(() => editing.openEdit());
            await screen.pressByTestIdAsync('deletion-delete');
            await vi.waitFor(() => expect(account.persistedSettings.collectionSpacesV1.spaces).toEqual([]));
            expect(confirm).toHaveBeenCalledTimes(1);
            expect(screen.findByTestId('deletion-form')).toBeNull();
        } finally { standardCleanup(); await account.dispose(); }
    });
});

describe('saved My work views edited on two devices', () => {
    const base = createDefaultCollectionSpaceV1('sessionWork');
    const saved: CollectionSpaceV1<'sessionWork'> = { ...base, id: 'release', name: 'Release' };

    async function openView(original: CollectionSpaceV1<'sessionWork'>, mode: 'plain' | 'e2ee') {
        const account = await createSecretSettingsTestHarness({ mode, settings: settingsParse({
            collectionSpacesV1: { v: 1, spaces: [original] },
            actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'settings.invoke': ['ui'] } }),
        }) });
        let editing!: ReturnType<typeof useCollectionSpaceEditing<'sessionWork'>>;
        const anchorRef = { current: null };
        function Host() {
            const lifetime = useActiveServerAccountScopeLifetime();
            const view = useCollectionSpaceFilter('sessionWork', { lifetime, defaultName: base.name, defaultFilter: base.filter });
            editing = useCollectionSpaceEditing({
                entityKind: 'sessionWork', testIDPrefix: 'peer-space', scope: view.spaceSettingsScope,
                spaces: view.spaces, selectedSpace: view.activeSpace, currentFilter: view.filters,
                suggestion: { name: base.name, icon: base.icon }, summary: [], anchorRef, everywhereChoice: true,
            });
            return <><Text testID="peer-space-current">{view.activeSpace?.name}</Text>{editing.formOverlay}</>;
        }
        const screen = await renderScreen(<HappierUiPlatformProvider platform={{ platform: 'ios', colorScheme: 'light' }}><Host /></HappierUiPlatformProvider>);
        await act(async () => { selectCollectionSpace(account.scope, 'sessionWork', original.id); });
        await act(() => editing.openEdit());
        expect(screen.findByTestId('peer-space-name')?.props.value).toBe(original.name);
        return { account, screen, edit: () => act(() => editing.openEdit()),
            peerWrite: (spaces: CollectionSpaceV1<'sessionWork'>[]) => act(async () => account.replaceSettings(settingsParse({
                ...account.persistedSettings, collectionSpacesV1: { v: 1, spaces },
            }))) };
    }

    it('updates and deletes the mounted view after the Home answers', async () => {
        const { account, screen, edit } = await openView(saved, 'plain');
        try {
            await act(async () => screen.changeTextByTestId('peer-space-name', 'Renamed'));
            await screen.pressByTestIdAsync('peer-space-submit');
            await vi.waitFor(() => expect(screen.findByTestId('peer-space-current')?.props.children).toBe('Renamed'));
            expect(account.persistedSettings.collectionSpacesV1.spaces).toEqual([{ ...saved, name: 'Renamed' }]);
            expect(screen.findByTestId('peer-space-form')).toBeNull();
            await edit();
            await screen.pressByTestIdAsync('peer-space-delete');
            await vi.waitFor(() => expect(screen.findByTestId('peer-space-current')?.props.children).toBe(base.name));
            expect(account.persistedSettings.collectionSpacesV1.spaces).toEqual([]);
            expect(screen.findByTestId('peer-space-form')).toBeNull();
        } finally { standardCleanup(); await account.dispose(); }
    });

    it('returns to My work after a second delete when the Home already removed the view', async () => {
        const { account, screen } = await openView(saved, 'plain');
        try {
            const previousVersion = storage.getState().settingsVersion;
            if (previousVersion === null) throw new Error('The saved view has no Home settings version');
            const writesBefore = account.settingsWrites.slice();
            account.replaceSettings(settingsParse({ ...account.persistedSettings, collectionSpacesV1: { v: 1, spaces: [] } }),
                { version: previousVersion + 1, publish: false });
            expect(screen.findByTestId('peer-space-current')?.props.children).toBe(saved.name);
            await screen.pressByTestIdAsync('peer-space-delete');
            await vi.waitFor(() => expect(screen.findByTestId('peer-space-current')?.props.children).toBe(base.name));
            expect(screen.findByTestId('peer-space-form')).toBeNull();
            expect(account.persistedSettings.collectionSpacesV1.spaces).toEqual([]);
            expect(account.settingsWrites).toEqual(writesBefore);
            expect(screen.getTextContent()).not.toContain(t('settings.writeContextChanged'));
        } finally { standardCleanup(); await account.dispose(); }
    });

    it('saves the edited name and preserves a peer’s filter, membership, icon and switch', async () => {
        const { account, screen, peerWrite } = await openView(saved, 'e2ee');
        const peer: CollectionSpaceV1<'sessionWork'> = { ...saved, icon: { kind: 'icon', name: 'attention' },
            filter: { ...base.filter, homeServerIds: ['peer-home'] },
            membership: { mode: 'manual_only', tags: [] }, includeNeedsYouEverywhere: true };
        try {
            await peerWrite([peer]);
            await act(async () => screen.changeTextByTestId('peer-space-name', 'Ship'));
            await screen.pressByTestIdAsync('peer-space-submit');
            await vi.waitFor(() => expect(account.persistedSettings.collectionSpacesV1.spaces).toEqual([{ ...peer, name: 'Ship' }]));
        } finally { standardCleanup(); await account.dispose(); }
    });

    it('closes the deleted view’s form and leaves the default view alone', async () => {
        const { account, screen, peerWrite } = await openView(saved, 'plain');
        try {
            await peerWrite([]);
            expect(screen.findByTestId('peer-space-form')).toBeNull();
            expect(account.persistedSettings.collectionSpacesV1.spaces).toEqual([]);
        } finally { standardCleanup(); await account.dispose(); }
    });

    it('opens the requested saved view from Manage spaces without borrowing the list’s conditions', async () => {
        const { account, screen } = await openView({ ...saved, filter: { ...base.filter, show: ['runs'] } }, 'plain');
        try {
            await screen.unmount();
            const settings = await renderScreen(<HappierUiPlatformProvider platform={{ platform: 'ios', colorScheme: 'light' }}>
                <CollectionSpacesSettingsView />
            </HappierUiPlatformProvider>, { createNodeMock: () => ({ getBoundingClientRect: () => ({ x: 0, y: 0, width: 390, height: 844 }) }) });
            await settings.pressByTestIdAsync(`collection-spaces-settings.edit:${saved.id}`);
            const form = settings.findByTestId('collection-spaces-settings-form')!;
            expect(settings.findByTestId('collection-spaces-settings-name')?.props.value).toBe(saved.name);
            expect(form.findAllByType(Text).map(node => node.props.children)).not.toContain(t('sessionsList.filtersShowRuns'));
        } finally { standardCleanup(); await account.dispose(); }
    });

    it('applies a switched field over the defaults after a peer resets the built-in view', async () => {
        const { account, screen, peerWrite } = await openView({ ...base, name: 'My override',
            membership: { mode: 'manual_only', tags: [] }, filter: { ...base.filter, homeServerIds: ['override-home'] } }, 'plain');
        try {
            const defaults = readCollectionSpaceDefaultV1('sessionWork', account.persistedSettings);
            await peerWrite([defaults]);
            await act(async () => screen.findByTestId('peer-space-everywhere')!.props.onValueChange(true));
            await screen.pressByTestIdAsync('peer-space-submit');
            await vi.waitFor(() => expect(account.persistedSettings.collectionSpacesV1.spaces).toEqual([
                { ...defaults, includeNeedsYouEverywhere: true },
            ]));
        } finally { standardCleanup(); await account.dispose(); }
    });
});

describe('shared entity Space presentation through real settings Actions and HTTP persistence', () => {
    it('preserves Reviews search through the first settings read and clears it when selecting another Space', async () => {
        const saved = { ...createDefaultCollectionSpaceV1('review'), id: 'release', name: 'Release' };
        const settings = settingsParse({
            collectionSpacesEnabled: true,
            collectionSpacesV1: { v: 1, spaces: [saved] },
        });
        const account = await createSecretSettingsTestHarness({ settings });
        try {
            // Hold the real settings read at the storage ingress while the Review draft already accepts search.
            storage.setState({ settingsVersion: null });
            const hook = await renderHook(() => useCollectionSpaceFilter('review', {
                lifetime: useActiveServerAccountScopeLifetime(),
                defaultName: 'All',
                defaultFilter: DEFAULT_REVIEW_LIST_FILTER_V1,
            }));
            expect(hook.getCurrent().spacesReady).toBe(false);
            await act(async () => { hook.getCurrent().setSearchQuery('typed before settings'); });
            expect(hook.getCurrent().searchQuery).toBe('typed before settings');
            const selection = hook.getCurrent().selectedSpaceId;
            await act(async () => { account.replaceSettings(settings, { version: 2 }); });
            expect(hook.getCurrent().spacesReady).toBe(true);
            expect(hook.getCurrent().selectedSpaceId).toBe(selection);
            expect(hook.getCurrent().searchQuery).toBe('typed before settings');
            await act(async () => { selectCollectionSpace(account.scope, 'review', saved.id); });
            expect(hook.getCurrent().selectedSpaceId).toBe(saved.id);
            expect(hook.getCurrent().searchQuery).toBe('');
        } finally {
            standardCleanup();
            await account.dispose();
        }
    });

    it('persists a filtered Review space across remount and updates its membership mode', async () => {
        const mounted = await mountEntity({ kind: 'review', defaultFilter: DEFAULT_REVIEW_LIST_FILTER_V1,
            narrowed: { state: 'failed' }, registry: reviewListFilterFieldsV1,
            mode: 'e2ee', settingsVersion: 0,
            rows: [{ id: 'failed', state: 'failed' as const }, { id: 'completed', state: 'completed' as const }] });
        const { account, screen } = mounted;
        const savedReviewSpace = () => account.persistedSettings.collectionSpacesV1.spaces.find(space => space.entityKind === 'review');
        try {
            // QA Q09: Save as space after filtering to a failed Review on a fresh Account.
            await act(async () => { mounted.view().update({ filters: { state: 'failed' } }); });
            expect(mounted.ids()).toEqual(['failed']);
            await mounted.saveAs();
            await act(async () => screen.changeTextByTestId('joined-name', 'Release'));
            await screen.pressByTestIdAsync('joined-submit');
            await vi.waitFor(() => expect(savedReviewSpace()).toMatchObject({ name: 'Release',
                filter: { state: 'failed' }, membership: { mode: 'filter_or_manual' } }));
            expect(screen.findByTestId('joined-form')).toBeNull();
            await vi.waitFor(() => expect(mounted.view().selectedSpaceId).toBe(savedReviewSpace()?.id));
            await screen.update(<></>);
            await screen.update(mounted.element);
            expect(mounted.view().selectedSpaceId).toBe(savedReviewSpace()?.id);
            expect(mounted.view().filters).toEqual({ state: 'failed' });
            expect(mounted.ids()).toEqual(['failed']);
            await mounted.edit();
            await screen.pressByTestIdAsync('joined-membership:manual_only');
            await screen.pressByTestIdAsync('joined-submit');
            await vi.waitFor(() => expect(savedReviewSpace()?.membership).toEqual({ mode: 'manual_only' }));
        } finally { standardCleanup(); await account.dispose(); }
    });

    const cases = [
        { kind: 'workflow' as const, defaultFilter: DEFAULT_WORKFLOW_LIST_FILTER_V1, narrowed: { view: 'triggered' as const },
            registry: workflowListFilterFieldsV1, rows: [{ id: 'scheduled', triggered: true }, { id: 'ordinary', triggered: false }] },
        { kind: 'discussion' as const, defaultFilter: DEFAULT_DISCUSSION_LIST_FILTER_V1, narrowed: { ...DEFAULT_DISCUSSION_LIST_FILTER_V1, unreadOnly: true },
            registry: discussionListFilterFieldsV1, rows: [{ id: 'unread', state: 'active' as const, unread: true }, { id: 'read', state: 'active' as const, unread: false }] },
        // Services (owner D5): a saved view of what needs the person.
        { kind: 'deploymentEnvironment' as const, defaultFilter: DEFAULT_DEPLOYMENT_ENVIRONMENT_LIST_FILTER_V1,
            narrowed: { states: { include: ['needsYou' as const], exclude: [] } }, registry: deploymentEnvironmentListFilterFieldsV1,
            rows: [{ id: 'failing', projectSourceId: 'shop', state: 'needsYou' as const, machineId: 'machine-a' },
                { id: 'live', projectSourceId: 'shop', state: 'deployed' as const, machineId: 'machine-a' }] },
    ] as const;
    for (const input of cases) {
        it(`${input.kind}: creates, edits, reorders, reopens and deletes with the user policy Allowed against populated facts`, async () => {
            // Each discriminated case keeps its own real registry/facts; their common owner is generic.
            const mounted = input.kind === 'workflow' ? await mountEntity(input)
                : input.kind === 'discussion' ? await mountEntity(input) : await mountEntity(input);
            const { account, screen } = mounted;
            try {
                expect(mounted.ids()).toHaveLength(2);
                await act(async () => { mounted.view().update({ filters: input.narrowed }); });
                expect(mounted.ids()).toEqual([input.rows[0]!.id]);
                await mounted.saveAs();
                await act(async () => screen.changeTextByTestId('joined-name', 'My selection'));
                await screen.pressByTestIdAsync('joined-submit');
                await vi.waitFor(() => expect(account.persistedSettings.collectionSpacesV1.spaces).toHaveLength(1));
                const saved = account.persistedSettings.collectionSpacesV1.spaces[0]!;
                await vi.waitFor(() => expect(mounted.view().selectedSpaceId).toBe(saved.id));
                expect(saved.filter).toEqual(input.narrowed);
                await mounted.edit();
                await act(async () => screen.changeTextByTestId('joined-name', 'Renamed selection'));
                await screen.pressByTestIdAsync('joined-submit');
                await vi.waitFor(() => expect(account.persistedSettings.collectionSpacesV1.spaces[0]?.name).toBe('Renamed selection'));
                await act(async () => { expect(await mounted.header().reorder(saved.id, mounted.view().spaces[0]!.id)).toBe(true); });
                expect(mounted.view().spaces[0]?.id).toBe(saved.id);
                expect(mounted.view().selectedSpaceId).toBe(saved.id);
                await screen.update(<></>);
                await screen.update(mounted.element);
                expect(mounted.view().selectedSpaceId).toBe(saved.id);
                expect(mounted.ids()).toEqual([input.rows[0]!.id]);
                await mounted.edit();
                expect(screen.findByTestId('joined-name')?.props.value).toBe('Renamed selection');
                await screen.pressByTestIdAsync('joined-delete');
                await vi.waitFor(() => expect(account.persistedSettings.collectionSpacesV1.spaces.filter(space => space.id === saved.id)).toEqual([]));
                await vi.waitFor(() => expect(mounted.ids()).toHaveLength(2));
            } finally { standardCleanup(); await account.dispose(); }
        });
    }

    // SERVICES-ACCEPT-1116 F1: a Services condition is removed by dropping its key, so the header's whole next filter
    // must replace the draft rather than merge over it.
    const tokenField = { workflow: 'view', discussion: 'unreadOnly', deploymentEnvironment: 'states' } as const;
    for (const input of cases) {
        it(`${input.kind}: removing a condition's token through the header shows every row again`, async () => {
            const mounted = input.kind === 'workflow' ? await mountEntity(input)
                : input.kind === 'discussion' ? await mountEntity(input) : await mountEntity(input);
            const { account, screen } = mounted;
            try {
                await act(async () => { mounted.view().update({ filters: input.narrowed }); });
                expect(mounted.ids()).toEqual([input.rows[0]!.id]);
                await screen.pressByTestIdAsync(`joined-filter-token:${tokenField[input.kind]}:remove`);
                expect(mounted.ids()).toHaveLength(2);
                expect(mounted.view().filters).toEqual(input.defaultFilter);
                expect(screen.findByTestId(`joined-filter-token:${tokenField[input.kind]}`)).toBeNull();
            } finally { standardCleanup(); await account.dispose(); }
        });
    }

    it('retains a failed save draft and local selection until HTTP recovery accepts the definition', async () => {
        const mounted = await mountEntity(cases[0]!);
        const { account, screen } = mounted;
        try {
            await act(async () => { mounted.view().update({ filters: { view: 'triggered' } }); });
            const selectedBefore = mounted.view().selectedSpaceId;
            await mounted.saveAs();
            await act(async () => screen.changeTextByTestId('joined-name', 'Keep this draft'));
            mounted.setOffline(true);
            await screen.pressByTestIdAsync('joined-submit');
            await vi.waitFor(() => expect(screen.findByTestId('joined-submit')?.props.disabled).toBe(false));
            expect(screen.findByTestId('joined-name')?.props.value).toBe('Keep this draft');
            expect(account.persistedSettings.collectionSpacesV1.spaces).toEqual([]);
            expect(mounted.view().selectedSpaceId).toBe(selectedBefore);
            expect(mounted.ids()).toEqual(['scheduled']);
            mounted.setOffline(false);
            await screen.pressByTestIdAsync('joined-submit');
            await vi.waitFor(() => expect(account.persistedSettings.collectionSpacesV1.spaces[0]?.name).toBe('Keep this draft'));
            await vi.waitFor(() => expect(mounted.view().selectedSpaceId).toBe(account.persistedSettings.collectionSpacesV1.spaces[0]?.id));
            expect(screen.findByTestId('joined-form')).toBeNull();
            expect(mounted.ids()).toEqual(['scheduled']);
        } finally { standardCleanup(); await account.dispose(); }
    });

    it('receives peer definitions and order without moving this device selection, and suppresses New capture while the Account is off', async () => {
        const mounted = await mountEntity(cases[0]!);
        const { account, screen } = mounted;
        try {
            await act(async () => { mounted.view().update({ filters: { view: 'triggered' } }); });
            await mounted.saveAs();
            await act(async () => screen.changeTextByTestId('joined-name', 'Local choice'));
            await screen.pressByTestIdAsync('joined-submit');
            await vi.waitFor(() => expect(account.persistedSettings.collectionSpacesV1.spaces).toHaveLength(1));
            const local = account.persistedSettings.collectionSpacesV1.spaces[0]!;
            await vi.waitFor(() => expect(mounted.view().selectedSpaceId).toBe(local.id));
            const peer = { ...createDefaultCollectionSpaceV1('workflow'), id: 'peer-choice', name: 'Peer choice' };
            const sessionSpace = { ...createDefaultCollectionSpaceV1('sessionWork'), id: 'launch', name: 'Launch' };
            await act(async () => account.replaceSettings(settingsParse({ ...account.persistedSettings,
                collectionSpacesV1: { v: 1, spaces: [peer, createDefaultCollectionSpaceV1('workflow'), local, sessionSpace] },
            })));
            await act(async () => { selectCollectionSpace(account.scope, 'sessionWork', sessionSpace.id); });
            expect(mounted.view().spaces.map(space => space.id)).toEqual(['peer-choice', 'all-workflows', local.id]);
            expect(mounted.view().selectedSpaceId).toBe(local.id);
            expect(mounted.ids()).toEqual(['scheduled']);
            expect(await mounted.newEntrySpaceId()).not.toBeNull();
            await act(async () => account.replaceSettings(settingsParse({ ...account.persistedSettings, collectionSpacesEnabled: false })));
            expect(mounted.view().activeSpace).toBeNull();
            expect(mounted.view().selectedSpaceId).toBe(local.id);
            expect(mounted.ids()).toEqual(['scheduled', 'ordinary']);
            expect(await mounted.newEntrySpaceId()).toBeNull();
            await act(async () => account.replaceSettings(settingsParse({ ...account.persistedSettings, collectionSpacesEnabled: true })));
            expect(mounted.view().selectedSpaceId).toBe(local.id);
            expect(mounted.ids()).toEqual(['scheduled']);
            expect(await mounted.newEntrySpaceId()).not.toBeNull();
        } finally { standardCleanup(); await account.dispose(); }
    });
});

describe('the Space an ordinary New Session entry starts in', () => {
    it('starts in a saved Space but not in the default My work, which counts as no Space (r15 (2))', async () => {
        const saved = { ...createDefaultCollectionSpaceV1('sessionWork'), id: 'launch', name: 'Launch' };
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({ collectionSpacesV1: { v: 1, spaces: [saved] } }) });
        const entrySpaceId = async () => {
            const entry = await renderHook(() => useNewSessionOrganizationPlacement({
                serverId: null, executionTarget: null, directory: '', startInActiveSpace: true,
            }));
            const spaceId = entry.getCurrent().spaceMembership?.spaceId ?? null;
            await entry.unmount();
            return spaceId;
        };
        try {
            await act(async () => { selectCollectionSpace(account.scope, 'sessionWork', 'my-work'); });
            expect(await entrySpaceId()).toBeNull();
            await act(async () => { selectCollectionSpace(account.scope, 'sessionWork', saved.id); });
            expect(await entrySpaceId()).toBe(saved.id);
        } finally { standardCleanup(); await account.dispose(); }
    });
});
