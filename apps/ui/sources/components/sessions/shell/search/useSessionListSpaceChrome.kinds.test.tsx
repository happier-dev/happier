import type { SessionListKindV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { Text } from '@/components/ui/text/Text';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { createSessionListViewFilterDefaults } from './sessionListViewFilters';
import { clearSessionListViewFilterRetentionForTests, useSessionListViewFilters } from './useSessionListViewFilters';
import { useSessionListViewFilterController, type SessionListViewFilterController } from './useSessionListViewFilterController';
import { AccountSettingsV2GetResponseSchema, AccountSettingsV2UpdateRequestSchema, AccountSettingsV2UpdateResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { HappierUiPlatformProvider } from '@happier-dev/plugin-ui/environment';
import { createSessionListQuerySourceHarness } from '@/dev/testkit/harness/sessionListQuerySourceHarness';
import { pressTestInstanceAsync } from '@/dev/testkit/render/renderScreen';
import { storage } from '@/sync/domains/state/storage';
import { settingsParse } from '@/sync/domains/settings/settings';
import { SessionListFilterControl } from './SessionListFilterControl';
import { t } from '@/text';
import { useSessionListSpaceChrome } from './useSessionListSpaceChrome';
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
// Native portals, routing and HTTP/socket adapters are the presentation/transport boundaries.
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/components/ui/popover/Popover', async importOriginal =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
// Third-party Markdown rendering is outside the list's kind selection contract.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({ splitStreamingRevealTextParts: () => [] }));
afterEach(() => { standardCleanup(); clearSessionListViewFilterRetentionForTests(); });

function Harness({ kinds = ['sessions', 'runs', 'discussions', 'reviews'] }: { kinds?: readonly SessionListKindV1[] | null }) {
        const defaults = createSessionListViewFilterDefaults({ homeServerIds: ['home-a'] });
        const retained = useSessionListViewFilters({ contextKey: 'kind-switch', defaults, accountScopeResolutions: new Map() });
        const controller: SessionListViewFilterController = {
            filters: retained.filters, displayFilters: retained.filters, defaultFilters: defaults, contextDefaultFilters: defaults, updateFilters: retained.updateFilters, setSearchQuery: vi.fn(),
            removeAuthoritativelyDeletedSelections: vi.fn(), resetFilters: vi.fn(), includeInactive: true,
            navigationRequest: null, acknowledgeNavigationRequest: vi.fn(),
            corpusStorage: 'active', setIncludeInactive: vi.fn(), setSource: vi.fn(), queryEnabled: true, identityConflictHomeIds: [],
            corpusPresentation: 'semantic_query', queryHomes: [], pagingHomes: [], followingAvailable: true,
            sourceAvailable: true, homeOptions: [{ serverId: 'home-a', label: 'Home A' }],
            viewContext: { kind: 'global' }, viewContextKey: 'global', retentionScopeKey: 'home-a',
            spaces: [], selectedSpaceId: 'my-work', selectedSpace: null, spacesReady: false,
            activeSpace: null, spacesEnabled: false,
            spaceSettingsScope: null, includeNeedsYouEverywhere: false, isSpaceModified: false,
        };
        const spaceDropRef = React.useRef(null);
        const chrome = useSessionListSpaceChrome({ controller, organizationProjectionsByServerId: {}, spaceDropRef, availableKinds: kinds ?? undefined });
        return <>{chrome.filterTokens}<Text testID="held-kinds">{JSON.stringify(retained.filters.show)}</Text></>;
}
describe('My work one-press kinds', () => {
    it('writes the shared retained draft, then returns to all kinds', async () => {
        const screen = await renderScreen(<Harness />);
        await screen.pressByTestIdAsync('session-list-kinds:runs');
        expect(screen.findByTestId('held-kinds')?.props.children).toBe('["runs"]');
        await screen.pressByTestIdAsync('session-list-kinds:all');
        expect(JSON.parse(screen.findByTestId('held-kinds')?.props.children)).toEqual(expect.arrayContaining(['sessions', 'runs', 'discussions', 'reviews']));
    });
    it('omits the line when only one kind has rows', async () => {
        const screen = await renderScreen(<Harness kinds={['sessions']} />);
        expect(screen.findByTestId('session-list-kinds:sessions')).toBeNull();
        expect(screen.findByTestId('session-list-kinds:runs')).toBeNull();
    });
    it('does not offer kind words when the pane has not requested kind availability', async () => {
        const screen = await renderScreen(<Harness kinds={null} />);
        expect(screen.findByTestId('session-list-kinds:all')).toBeNull();
        expect(screen.findByTestId('session-list-kinds:sessions')).toBeNull();
        expect(screen.findByTestId('session-list-kinds:runs')).toBeNull();
    });
    it('fits the desktop column: words that no longer fit move behind More, whole and in order; a phone keeps them all in its scrolling track', async () => {
        const { SegmentedTabBar } = await import('@/components/ui/navigation/SegmentedTabBar');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const { PhoneTabNavRowProvider } = await import('@/components/navigation/shell/phoneTabNavRow');
        // The band's row is as wide as the column; each word as wide as its letters (a 2× column holds about three).
        const layOut = (screen: Awaited<ReturnType<typeof renderScreen>>, rowWidth: number) => act(() => {
            const bar = screen.findAllByType(SegmentedTabBar)[0]!;
            const measurers = bar.findAll(node => typeof node.type === 'string' && typeof node.props.onLayout === 'function');
            for (const node of measurers) {
                const label = node.findAll(child => String(child.type) === 'Text')
                    .flatMap(child => child.children.filter((entry): entry is string => typeof entry === 'string')).join('');
                node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: node === measurers[0] ? rowWidth : label.length * 8 + 22, height: 24 } } });
            }
        });
        const desktop = await renderScreen(<Harness />);
        layOut(desktop, 2000);
        expect(desktop.findByTestId('session-list-kinds:more')).toBeNull();
        layOut(desktop, 200);
        const more = desktop.root.find(node => node.props.testID === 'session-list-kinds:more' && node.props.accessibilityRole === 'button');
        expect(more.props.accessibilityLabel).toBe(t('common.more'));
        const hidden = desktop.findAllByType(DropdownMenu)[0]!.props.items.map((item: { id: string }) => item.id);
        // The selected word (All) stays in the row; More holds exactly the kinds the row no longer shows, in the band's order.
        expect(desktop.findByTestId('session-list-kinds:all')).not.toBeNull();
        expect(hidden.length).toBeGreaterThan(0);
        expect(hidden).toEqual(['sessions', 'runs', 'discussions', 'reviews'].filter(kind => !desktop.findByTestId(`session-list-kinds:${kind}`)));
        await desktop.unmount();

        const phone = await renderScreen(<PhoneTabNavRowProvider leading="home-line" trailing="glyphs"><Harness /></PhoneTabNavRowProvider>);
        layOut(phone, 200);
        expect(phone.findByTestId('session-list-kinds:more')).toBeNull();
        for (const kind of ['all', 'sessions', 'runs', 'discussions', 'reviews']) expect(phone.findByTestId(`session-list-kinds:${kind}`)).not.toBeNull();
    });
});


describe('Kinds through the real space title and Filter editor', () => {
    it('shares quick/editor drafts in memory across spaces and reloads the saved kind set', async () => {
        const boundary = await createSessionListQuerySourceHarness();
        const home = boundary.serverIds[0]!;
        let mounted: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            await boundary.http.selectHomes([home]);
            const defaults = createSessionListViewFilterDefaults({ homeServerIds: [home] });
            const settings = settingsParse({ ...storage.getState().settings,
                collectionSpacesEnabled: true, sessionSpacesEnabled: true,
                actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'settings.invoke': ['ui'] } }),
                collectionSpacesV1: { v: 1, spaces: [
                    { entityKind: 'sessionWork', id: 'my-work', name: 'My work', icon: { kind: 'icon', name: 'list' },
                        filter: defaults, includeNeedsYouEverywhere: false, membership: { mode: 'filter_or_manual', tags: [] } },
                    { entityKind: 'sessionWork', id: 'sessions-space', name: 'Sessions saved', icon: { kind: 'icon', name: 'list' },
                        filter: { ...defaults, show: ['sessions'] }, includeNeedsYouEverywhere: false, membership: { mode: 'filter_or_manual', tags: [] } },
                ] },
            });
            boundary.http.answer(home, '/v2/account/settings', { select(input, request) {
                if (request.init?.method === 'POST') {
                    const write = AccountSettingsV2UpdateRequestSchema.parse(input);
                    return { body: AccountSettingsV2UpdateResponseSchema.parse({ success: true, version: write.expectedVersion + 1 }) };
                }
                return { body: AccountSettingsV2GetResponseSchema.parse({ content: { t: 'plain', v: settings }, version: 2 }) };
            } });
            storage.setState({ settings, settingsVersion: 2, settingsScope: { serverId: home, accountId: boundary.accountId(home) } });
            let current!: SessionListViewFilterController;
            function MountedList() {
                const controller = useSessionListViewFilterController();
                current = controller;
                const drop = React.useRef(null);
                const chrome = useSessionListSpaceChrome({ controller, organizationProjectionsByServerId: {}, spaceDropRef: drop,
                    availableKinds: ['sessions', 'runs', 'discussions', 'reviews'] });
                return <HappierUiPlatformProvider platform={{ platform: 'ios', colorScheme: 'light' }}>
                    <SessionListFilterControl controller={controller} spaceChrome={chrome} keyboardEnabled={false} />
                    {chrome.strip}{chrome.filterTokens}{chrome.filterMenu}{chrome.overlays}
                </HappierUiPlatformProvider>;
            }
            // Native/web node measurement is absent from react-test-renderer; submenu anchors need a laid-out box.
            const layout = { createNodeMock: () => ({ offsetTop: 0, offsetHeight: 32, offsetWidth: 280, getBoundingClientRect: () => ({ x: 0, y: 0, width: 280, height: 32 }), focus: () => {} }) };
            const screen = await renderScreen(<MountedList />, layout);
            mounted = screen;
            await vi.waitFor(() => expect(current.spacesReady && current.spacesEnabled).toBe(true));
            const requestStart = boundary.http.requests.length;
            const row = (label: string) => screen.tree.findAll(node => node.props.title === label && typeof node.props.onPress === 'function')[0];
            const openTitle = async () => {
                await screen.pressByTestIdAsync('session-list-space-title');
                await vi.waitFor(() => expect(screen.findByTestId('session-list-space-menu-filter')).not.toBeNull());
            };
            await screen.pressByTestIdAsync('session-list-kinds:runs');
            expect(current.filters.show).toEqual(['runs']);
            await screen.pressByTestIdAsync('session-list-kinds:all');
            expect(current.filters.show).toEqual(expect.arrayContaining(['sessions', 'runs', 'discussions', 'reviews']));
            await screen.pressByTestIdAsync('session-list-kinds:runs');
            await openTitle();
            await screen.pressByTestIdAsync('session-list-space-menu-filter');
            await vi.waitFor(() => expect(row(t('sessionsList.conditionKinds'))).toBeDefined());
            await pressTestInstanceAsync(row(t('sessionsList.conditionKinds')));
            await vi.waitFor(() => expect(row(t('sessionsList.filtersShowSessions'))).toBeDefined());
            expect(row(t('sessionsList.filtersShowSessions'))?.props.accessibilityChecked).toBe(false);
            expect(row(t('sessionsList.filtersShowRuns'))?.props.accessibilityChecked).toBe(true);
            const reviewLabel = t('homeSettings.groups.reviews');
            expect(row(reviewLabel)?.props.accessibilityChecked).toBe(false);
            await pressTestInstanceAsync(row(reviewLabel));
            expect(current.filters.show).toEqual(['runs', 'reviews']);
            await pressTestInstanceAsync(row(reviewLabel));
            await pressTestInstanceAsync(row(t('sessionsList.filtersShowSessions')));
            expect([...current.filters.show].sort()).toEqual(['runs', 'sessions']);
            // Space selection uses the real title menu and its existing device selection owner.
            await openTitle();
            await screen.pressByTestIdAsync('session-list-space-menu:sessions-space');
            await vi.waitFor(() => expect(current.selectedSpaceId).toBe('sessions-space'));
            expect(current.filters.show).toEqual(['sessions']);
            await screen.pressByTestIdAsync('session-list-kinds:runs');
            await openTitle();
            await screen.pressByTestIdAsync('session-list-space-menu:my-work');
            await vi.waitFor(() => expect(current.selectedSpaceId).toBe('my-work'));
            expect([...current.filters.show].sort()).toEqual(['runs', 'sessions']);
            await openTitle();
            await screen.pressByTestIdAsync('session-list-space-menu:sessions-space');
            await vi.waitFor(() => expect(current.selectedSpaceId).toBe('sessions-space'));
            expect(current.filters.show).toEqual(['runs']);
            // Edit a different tab while both views have live filters that differ from its saved conditions.
            await openTitle();
            await screen.pressByTestIdAsync('session-list-space-menu:my-work');
            await vi.waitFor(() => expect(current.selectedSpaceId).toBe('my-work'));
            const spaceTabs = screen.findAllByType(SegmentedTabBar).find(tab => tab.props.onTabContextMenu)!;
            await act(async () => spaceTabs.props.onTabContextMenu('sessions-space', layout.createNodeMock()));
            await vi.waitFor(() => expect(screen.findByTestId('session-list-spaces-menu-edit')).not.toBeNull());
            await screen.pressByTestIdAsync('session-list-spaces-menu-edit');
            await vi.waitFor(() => expect(screen.findByTestId('session-list-space-name')).not.toBeNull());
            const formWords = (formScreen: typeof screen) => formScreen.findByTestId('session-list-space-form')!
                .findAllByType(Text).map(node => node.props.children);
            expect(formWords(screen)).toContain(t('sessionsList.filtersShowSessions'));
            expect(formWords(screen)).not.toContain(t('sessionsList.filtersShowRuns'));
            await screen.pressByTestIdAsync('session-list-space-cancel');
            await vi.waitFor(() => expect(current.selectedSpaceId).toBe('sessions-space'));
            expect(current.filters.show).toEqual(['runs']);
            expect(boundary.http.requests.slice(requestStart).filter(request => request.path === '/v2/account/settings' && request.method !== 'GET')).toEqual([]);
            expect(storage.getState().settings.collectionSpacesV1).toEqual(settings.collectionSpacesV1);
            await screen.unmount();
            mounted = undefined;
            clearSessionListViewFilterRetentionForTests();
            const reloaded = await renderScreen(<MountedList />, layout);
            mounted = reloaded;
            await vi.waitFor(() => expect(current.selectedSpaceId).toBe('sessions-space'));
            expect(current.filters.show).toEqual(['sessions']);
            await reloaded.pressByTestIdAsync('session-list-kinds:runs');
            await reloaded.pressByTestIdAsync('session-list-space-title');
            await vi.waitFor(() => expect(reloaded.findByTestId('session-list-space-menu-save-as')).not.toBeNull());
            await reloaded.pressByTestIdAsync('session-list-space-menu-save-as');
            await vi.waitFor(() => expect(reloaded.findByTestId('session-list-space-name')).not.toBeNull());
            expect(formWords(reloaded)).toContain(t('sessionsList.filtersShowRuns'));
            await act(async () => reloaded.changeTextByTestId('session-list-space-name', 'Saved Runs'));
            await reloaded.pressByTestIdAsync('session-list-space-submit');
            const settingsWrites = () => boundary.http.requests.slice(requestStart)
                .filter(request => request.path === '/v2/account/settings' && request.method === 'POST');
            await vi.waitFor(() => expect(settingsWrites()).toHaveLength(1));
            const savedWrite = AccountSettingsV2UpdateRequestSchema.parse(settingsWrites()[0]!.input);
            if (savedWrite.content?.t !== 'plain') throw new Error('Expected the plain Account settings fixture');
            const savedSpace = settingsParse(savedWrite.content.v).collectionSpacesV1.spaces.find(space => space.name === 'Saved Runs');
            expect(savedSpace).toMatchObject({ entityKind: 'sessionWork', filter: { show: ['runs'] } });
            await reloaded.unmount();
            mounted = undefined;
        } finally {
            await mounted?.unmount();
            await boundary.dispose();
        }
    });
});
