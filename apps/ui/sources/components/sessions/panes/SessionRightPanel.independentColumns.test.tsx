import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { createSessionFixture, createSessionMessagesFixture, renderScreen } from '@/dev/testkit';
import type { Message } from '@happier-dev/session-core/messages';
import { installSessionDetailsPanelCommonModuleMocks } from './sessionDetailsPanelTestHelpers';
import { installSessionPaneRuntimeTestHarness } from './sessionPaneRuntimeTestHarness';
import { createSessionPaneScopeId } from './sessionPaneScopeId';
import type { RightSidebarRailAction } from '@/components/appShell/rightSidebar/RightSidebarActionRail';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';

installSessionDetailsPanelCommonModuleMocks();
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
const runtime = installSessionPaneRuntimeTestHarness({
    scopeId: ({ sessionId, serverId }) => createSessionPaneScopeId(sessionId, serverId),
});
const { storage } = await import('@/sync/domains/state/storageStore');
const { AppPaneScopeHost } = await import('@/components/appShell/panes/AppPaneScopeHost');
const { SessionRightPanel, SessionPageTabs, SessionActionRail, SessionRightSidebarProvider, useSessionRightSidebarPresentation } = await import('./SessionRightPanel');
const { SessionTranscriptNavigationPane } = await import('./SessionTranscriptNavigationPane');
const { SessionBrowseFilesSurface } = await import('./surfaces/SessionBrowseFilesSurface');
const { invokeScopeAction } = await import('@/sync/ops/actions/scopeActionFamily');
const { RightSidebarActionRail } = await import('@/components/appShell/rightSidebar/RightSidebarActionRail');
const { PresentedDetailNavigationProvider } = await import('@/components/appShell/rightSidebar/usePresentedDetailNavigation');
const { SegmentedTabBar } = await import('@/components/ui/navigation/SegmentedTabBar');
const { RightSidebarIconTabBar } = await import('@/components/appShell/rightSidebar/RightSidebarIconTabBar');
const { RightSidebarPaneHeader } = await import('@/components/appShell/rightSidebar/RightSidebarPaneHeader');
const { RightSidebarActionsContext } = await import('@/components/appShell/rightSidebar/rightSidebarActions');
const { Modal } = await import('@/modal');
const { KeyboardShortcutProvider, useKeyboardCommand } = await import('@/keyboard/KeyboardShortcutProvider');

it('opens the full Companion Summary links in the Session’s Home', async () => {
    const { createSessionSummaryDestinations } = await import('../companion/summary/sessionSummaryDestinations');
    const { SessionCompanionScreen } = await import('../companion/SessionCompanionScreen');
    const { SessionSummaryCard } = await import('../companion/summary/SessionSummaryCard');
    const { SessionCompanionRevealPortProvider } = await import('../companion/presentation/SessionCompanionRevealPort');
    const scopeId = createSessionPaneScopeId('s1', runtime.serverId);
    const props = { sessionId: 's1', scopeId };
    const address = { sessionId: 's1', serverId: runtime.serverId };
    const navigate = vi.fn<(href: string) => void>();
    const summaryDestinations = createSessionSummaryDestinations({ address, navigate, approvalId: 'one-approval' });
    const paneProvider = { ...props, summaryDestinations };
    const preference = { v: 1, edge: 'trailing', density: 'compact',
        items: [{ kind: 'builtin', id: 'session_summary' }] } satisfies Omit<import('../companion/state/sessionCompanionPreference').SessionCompanionPreferenceV1, 'visible' | 'collapsed'>;
    const { buildRealmQualifiedSessionCompanionPreferenceKey } = await import('../companion/state/sessionCompanionPreferenceKey');
    const profileScope = storage.getState().profileScope;
    if (!profileScope) throw new Error('Expected the Home account for the Companion preference');
    const key = buildRealmQualifiedSessionCompanionPreferenceKey(profileScope, address.sessionId);
    if (!key) throw new Error('Expected the Home-qualified Companion key');
    storage.getState().applyLocalSettings({
        sessionCompanionPreferencesBySessionV1: { [key]: preference },
        paneArrangement: 'editor', uiMultiPanePanelsEnabled: true,
    }, { persist: false });
    const noop = () => {};
    const screen = await renderScreen(<runtime.Wrapper>
        <SessionCompanionRevealPortProvider address={address}
            openFullSurface={noop} revealAfterMutation={noop} revealBoardItem={noop}>
            <SessionRightSidebarProvider {...paneProvider}>
                <SessionRightPanel {...props} />
            </SessionRightSidebarProvider>
        </SessionCompanionRevealPortProvider>
    </runtime.Wrapper>);
    try {
        await act(async () => {
            runtime.pane.openRight({ tabId: 'companion' });
            runtime.pane.setRightTab('companion');
        });
        expect(runtime.pane.scopeState?.right).toMatchObject({ isOpen: true, activeTabId: 'companion' });
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(screen.findAllByType(SessionCompanionScreen)).toHaveLength(1);
        });
        const destinations = screen.findByType(SessionSummaryCard).props.destinations;
        expect(destinations).toBeDefined();
        destinations?.sessionInfo?.();
        destinations?.approvals?.();
        destinations?.workTab?.();
        expect(navigate.mock.calls.map(([href]) => new URL(href, 'https://app.test').searchParams.get('serverId')))
            .toEqual([address.serverId, address.serverId, address.serverId]);
        expect(navigate).toHaveBeenCalledWith(`/inbox/approvals/one-approval?serverId=${encodeURIComponent(address.serverId)}`);
    } finally { await screen.unmount(); }
});

it('opens Session pages and companions from keyboard commands through the existing column admission', async () => {
    vi.stubGlobal('window', new EventTarget());
    storage.getState().applyLocalSettings({ paneArrangement: 'editor', uiMultiPanePanelsEnabled: true }, { persist: false });
    const scopeId = createSessionPaneScopeId('s1', runtime.serverId);
    let command: ReturnType<typeof useKeyboardCommand> = () => { throw new Error("Keyboard command provider has not mounted"); };
    function Commands() { command = useKeyboardCommand(); return null; }
    const wrap = (content: React.ReactElement) => <SessionRightSidebarProvider sessionId="s1" scopeId={scopeId}>
        <Commands />{content}
    </SessionRightSidebarProvider>;
    const screen = await renderScreen(<KeyboardShortcutProvider handlers={{}}><runtime.Wrapper>
        <AppPaneScopeHost scopeId={scopeId} arrangement="honour" main={<div>Chat</div>} wrapScopeContent={wrap} />
    </runtime.Wrapper></KeyboardShortcutProvider>);
    try {
        await act(async () => { expect(command('session.panel.navigation.open')).toBe(true); });
        await expect.poll(() => runtime.pane.scopeState?.mainTabId).toBe('navigation');
        await act(async () => { expect(command('session.panel.files.open')).toBe(true); });
        await expect.poll(() => runtime.pane.scopeState?.right.activeTabId).toBe('files');
        expect(runtime.pane.scopeState?.mainTabId).toBe('navigation');
        await act(async () => { expect(command('session.panel.info.open')).toBe(true); });
        await expect.poll(() => runtime.pane.scopeState?.mainTabId).toBe('info');
        await act(async () => { expect(command('session.panel.chat.open')).toBe(true); });
        await expect.poll(() => runtime.pane.scopeState?.mainTabId).toBeNull();
        expect(command('session.panel.tabs.open')).toBe(false);
        expect(command('session.panel.discussionDetails.open')).toBe(false);
        await act(async () => {
            storage.getState().applySettingsLocal({ actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
                actions: { 'shell.column.set': { enabled: false } } }) });
            command('session.panel.agents.open');
        });
        expect(runtime.pane.scopeState?.right.activeTabId).toBe('files');
    } finally { await screen.unmount(); vi.unstubAllGlobals(); }
});

it.each(['page', 'page-chat', 'header', 'screen-header', 'presentation', 'published-main', 'published-side', 'back', 'close'] as const)(
    'admits the mounted %s control before changing its Session column', async control => {
        storage.getState().applyLocalSettings({ paneArrangement: 'editor', uiMultiPanePanelsEnabled: true }, { persist: false });
        const scopeId = createSessionPaneScopeId('s1', runtime.serverId);
        const panelPresentation = control === 'screen-header' ? 'screen' : 'pane';
        const selectsSide = control === 'header' || control === 'screen-header' || control === 'published-side';
        const published = React.createRef<import('@/components/appShell/rightSidebar/rightSidebarActions').RightSidebarActions | null>();
        let presentation: ReturnType<typeof useSessionRightSidebarPresentation>;
        function PresentationControl() { presentation = useSessionRightSidebarPresentation(); return null; }
        const wrap = (content: React.ReactElement) => <RightSidebarActionsContext.Provider value={published}>
            <SessionRightSidebarProvider sessionId="s1" scopeId={scopeId} presentation={panelPresentation}>
                <SessionPageTabs /><SessionRightPanel sessionId="s1" scopeId={scopeId} presentation={panelPresentation} />
                <SessionActionRail /><PresentationControl />{content}
            </SessionRightSidebarProvider>
        </RightSidebarActionsContext.Provider>;
        const screen = await renderScreen(<runtime.Wrapper><AppPaneScopeHost scopeId={scopeId} arrangement="honour"
            main={<div>Chat</div>} wrapScopeContent={wrap} /></runtime.Wrapper>);
        try {
            await act(async () => {
                if (control === 'back' || control === 'page-chat') runtime.pane.setMainTab('navigation');
                if (control === 'close') runtime.pane.openRight({ tabId: 'info' });
                storage.getState().applySettingsLocal({ actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
                    actions: { 'shell.column.set': { enabled: false } } }) });
            });
            const before = runtime.pane.scopeState;
            const select = () => {
                switch (control) {
                    case 'page': screen.findByType(SegmentedTabBar).props.onSelectTab('navigation'); break;
                    case 'page-chat': screen.findByType(SegmentedTabBar).props.onSelectTab('chat'); break;
                    case 'header':
                    case 'screen-header': screen.findByType(RightSidebarIconTabBar).props.onSelectTab('files'); break;
                    case 'presentation': presentation.selectTab('navigation'); break;
                    case 'published-main': published.current!.main!.selectTab('navigation'); break;
                    case 'published-side': published.current!.selectTab('files'); break;
                    case 'back': presentation.backToTranscript(); break;
                    case 'close': screen.findAllByType(RightSidebarPaneHeader)
                        .find(header => header.props.testID === 'session-rightpanel-header')!.props.onClose(); break;
                }
            };
            await act(async () => { select(); });
            expect(runtime.pane.scopeState).toEqual(before);
            await expect.poll(() => vi.mocked(Modal.alert).mock.calls.length).toBeGreaterThan(0);
            await act(async () => {
                storage.getState().applySettingsLocal({ actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1 }) });
                select();
            });
            await expect.poll(() => selectsSide
                ? runtime.pane.scopeState?.right.activeTabId
                : control === 'close' ? runtime.pane.scopeState?.right.isOpen
                    : runtime.pane.scopeState?.mainTabId).toBe(selectsSide
                ? 'files' : control === 'close' ? false : control === 'back' || control === 'page-chat' ? null : 'navigation');
        } finally { await screen.unmount(); }
    },
);

it('opens and closes People through the mounted rail without a Session Machine', async () => {
    storage.getState().applySessions([createSessionFixture({ id: 's1', serverId: runtime.serverId,
        metadata: { path: '/repo', host: 'test', homeDir: '/home/test' } })]);
    const scopeId = createSessionPaneScopeId('s1', runtime.serverId);
    const screen = await renderScreen(<runtime.Wrapper>
        <SessionRightSidebarProvider sessionId="s1" scopeId={scopeId}><SessionActionRail /></SessionRightSidebarProvider>
    </runtime.Wrapper>);
    try {
        const pressPeople = () => {
            const actions: readonly RightSidebarRailAction[] = screen.findByType(RightSidebarActionRail).props.actions;
            const people = actions.find(action => action.id === 'collaboration');
            expect(people).toMatchObject({ disabled: false });
            people!.onPress();
        };
        await act(async () => { pressPeople(); });
        await expect.poll(() => runtime.pane.scopeState?.right).toMatchObject({ isOpen: true, activeTabId: 'collaboration' });
        await act(async () => { pressPeople(); });
        await expect.poll(() => runtime.pane.scopeState?.right.isOpen).toBe(false);
    } finally { await screen.unmount(); }
});

it('opens the Session route from the main page with Files open or closed beside it', async () => {
    const { WorkspaceNavigationProvider } = await import('@/components/appShell/workspace/WorkspaceNavigationContext');
    const { createWorkspaceState } = await import('@/components/appShell/workspace/workspaceState');
    const { resolveCompactAppDestinations } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
    const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
    const { WORKSPACE_OPEN_IN_WINDOW_ID } = await import('@/components/appShell/workspace/useWorkspaceOpenActions');
    const popup = vi.fn<(href: string, target: string, features: string) => void>();
    vi.stubGlobal('window', Object.assign(new EventTarget(), { open: popup }));
    storage.getState().applyLocalSettings({ paneArrangement: 'editor', uiMultiPanePanelsEnabled: true }, { persist: false });
    const serverId = runtime.serverId;
    const scopeId = createSessionPaneScopeId('s1', serverId);
    const panelProps = { sessionId: 's1', scopeId };
    const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } });
    const target = { kind: 'session', params: { id: 's1', serverId } };
    const state = createWorkspaceState({ id: 'session-tab', target, pinned: true, preview: false });
    const workspace = {
        active: true, state, catalog, canGoBack: false, canGoForward: false,
        desktopPresentation: { serverId, accountId: 'account-a', layoutId: 'main' },
        openHref: () => false, activateTab: () => {}, closeTab: () => {}, closeTabs: () => {}, dispatch: () => {},
        navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
        registerBackStep: () => () => {}, back: () => {}, forward: () => {},
    };
    const screen = await renderScreen(<WorkspaceNavigationProvider value={workspace}><PresentedDetailNavigationProvider><runtime.Wrapper>
        <AppPaneScopeHost scopeId={scopeId} arrangement="honour"
            main={<div>Chat</div>} mainColumn={{ hideLabel: 'Hide Session', showLabel: 'Show Session', identity: { name: 'Test Session', mark: null } }}
            rightSidebarAdapter={{ render: () => <SessionRightPanel {...panelProps} />, renderActionRail: () => <SessionActionRail /> }}
            wrapScopeContent={content => <SessionRightSidebarProvider {...panelProps}>{content}</SessionRightSidebarProvider>} />
    </runtime.Wrapper></PresentedDetailNavigationProvider></WorkspaceNavigationProvider>);
    try {
        await act(async () => {
            runtime.pane.setMainTab('navigation');
            runtime.pane.openRight({ tabId: 'files' });
        });
        expect(runtime.pane.scopeState?.mainTabId).toBe('navigation');
        expect(runtime.pane.scopeState?.right).toMatchObject({ isOpen: true, activeTabId: 'files' });
        const select = async () => {
            const header = screen.findAllByType(RightSidebarPaneHeader).find(node => node.props.activeTabId === 'navigation');
            const menu = header?.findByType(DropdownMenu);
            expect(menu?.props.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: WORKSPACE_OPEN_IN_WINDOW_ID })]));
            await act(async () => { menu?.props.onSelect(WORKSPACE_OPEN_IN_WINDOW_ID); });
        };
        await select();
        await act(async () => { runtime.pane.closeRight(); });
        expect(runtime.pane.scopeState?.right.isOpen).toBe(false);
        await select();
        expect(popup.mock.calls.map(([href]) => {
            const params = new URL(href, 'https://app.test').searchParams;
            return { serverId: params.get('serverId'), address: JSON.parse(params.get('address') ?? 'null') };
        })).toEqual(Array.from({ length: 2 }, () => ({ serverId, address: { kind: 'destination', target } })));
    } finally { await screen.unmount(); vi.unstubAllGlobals(); }
});

it('jumps from Navigation to Chat while keeping the open Files companion', async () => {
    const prompt = {
        id: 'm1', localId: null, seq: 1, createdAt: 1000, kind: 'user-text',
        text: 'Open the project', displayText: 'Open the project',
    } satisfies Message;
    storage.setState({ sessionMessages: { s1: createSessionMessagesFixture({
        isLoaded: true, messageIdsOldestFirst: [prompt.id], messagesById: { [prompt.id]: prompt },
    }) } });
    const { transcriptNavigationPaneStore } = await import('@/components/sessions/transcript/navigation/transcriptNavigationPaneStore');
    const { TranscriptNavigationPanel } = await import('@/components/sessions/transcript/navigation/TranscriptNavigationPanel');
    const onEntryPress = vi.fn(() => ({ status: 'scrolled' as const }));
    transcriptNavigationPaneStore.set('s1', { onEntryPress });
    storage.getState().applyLocalSettings({ paneArrangement: 'editor', uiMultiPanePanelsEnabled: true }, { persist: false });
    const scopeId = createSessionPaneScopeId('s1', runtime.serverId);
    const panelProps = { sessionId: 's1', scopeId };
    const sidebar = { render: () => <SessionRightPanel {...panelProps} />,
        renderActionRail: () => <SessionActionRail /> };
    const wrap = (content: React.ReactElement) => <SessionRightSidebarProvider {...panelProps}>{content}</SessionRightSidebarProvider>;
    const screen = await renderScreen(<PresentedDetailNavigationProvider><runtime.Wrapper><AppPaneScopeHost scopeId={scopeId} arrangement="honour"
        mainColumn={{ hideLabel: 'Hide Session', showLabel: 'Show Session', identity: { name: 'Test Session', mark: null } }} main={<div>Chat</div>}
        rightSidebarAdapter={sidebar} wrapScopeContent={wrap} /></runtime.Wrapper></PresentedDetailNavigationProvider>);
    try {
        const { readShellColumnActionOwner } = await import('@/sync/ops/actions/scopeActionFamily');
        const { Modal } = await import('@/modal');
        await act(async () => { await readShellColumnActionOwner('main')?.openNavigationCustomizer?.(); });
        const props = vi.mocked(Modal.show).mock.calls.at(-1)?.[0].props as import('@/components/ui/navigation/NavigationPlacementCustomizer').DetailNavigationCustomizerProps;
        expect(props).toMatchObject({ pageKind: 'session', device: 'desktop', testID: 'session-navigation-customizer' });
        expect(props.desktop.map(section => section.id)).toEqual(['pages', 'companions']);
        expect(props.desktop[0]?.fixedItems).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'chat' })]));
        await act(async () => {
            expect(await invokeScopeAction('shell.column.set', { column: 'main', visible: true, tab: 'navigation' })).toEqual({ ok: true });
        });
        expect(runtime.pane.scopeState?.mainTabId).toBe('navigation');
        expect(screen.findAllByType(SessionTranscriptNavigationPane)).toHaveLength(1);
        const navigationBody = screen.findByType(SessionTranscriptNavigationPane);
        await act(async () => {
            expect(await invokeScopeAction('shell.column.set', { column: 'side', visible: true, tab: 'files' })).toEqual({ ok: true });
        });
        expect(runtime.pane.scopeState?.mainTabId).toBe('navigation');
        expect(runtime.pane.scopeState?.right.activeTabId).toBe('files');
        expect(screen.findByType(SessionTranscriptNavigationPane)).toBe(navigationBody);
        expect(screen.findAllByType(SessionBrowseFilesSurface)).toHaveLength(1);
        expect(await invokeScopeAction('shell.column.get', { column: 'main' })).toMatchObject({ activeTab: 'navigation' });
        expect(await invokeScopeAction('shell.column.get', { column: 'side' })).toMatchObject({ activeTab: 'files', visible: true });
        await act(async () => {
            expect(await invokeScopeAction('shell.column.set', { column: 'side', visible: false })).toEqual({ ok: true });
        });
        expect(runtime.pane.scopeState?.mainTabId).toBe('navigation');
        expect(screen.findByType(SessionTranscriptNavigationPane)).toBe(navigationBody);
        await act(async () => {
            expect(await invokeScopeAction('shell.column.set', { column: 'side', visible: true, tab: 'files' })).toEqual({ ok: true });
        });
        const panel = screen.findByType(TranscriptNavigationPanel);
        const firstTurn = panel.props.entries[0];
        expect(firstTurn).toMatchObject({ id: 's1:user-turn:1' });
        await act(async () => { await panel.props.onEntryPress(firstTurn); });
        expect(runtime.pane.scopeState?.mainTabId).toBeNull();
        expect(runtime.pane.scopeState?.right).toMatchObject({ isOpen: true, activeTabId: 'files' });
        await vi.waitFor(() => expect(onEntryPress).toHaveBeenCalledWith(firstTurn));
    } finally {
        transcriptNavigationPaneStore.set('s1', null);
        await screen.unmount();
    }
});

it('keeps the selected plugin side panel visible while Chat is open', async () => {
    storage.getState().applyLocalSettings({ paneArrangement: 'editor', uiMultiPanePanelsEnabled: true }, { persist: false });
    const scopeId = createSessionPaneScopeId('s1', runtime.serverId);
    const panelProps = { sessionId: 's1', scopeId };
    const screen = await renderScreen(<PresentedDetailNavigationProvider><runtime.Wrapper>
        <AppPaneScopeHost scopeId={scopeId} arrangement="honour" main={<div>Chat</div>}
            mainColumn={{ hideLabel: 'Hide Session', showLabel: 'Show Session', identity: { name: 'Test Session', mark: null } }}
            rightSidebarAdapter={{ render: () => <SessionRightPanel {...panelProps} />, renderActionRail: () => <SessionActionRail /> }}
            wrapScopeContent={content => <SessionRightSidebarProvider {...panelProps}>{content}</SessionRightSidebarProvider>} />
    </runtime.Wrapper></PresentedDetailNavigationProvider>);
    try {
        await act(async () => {
            runtime.pane.selectRightDestination({
                kind: 'plugin', destination: { pluginId: 'acme.review', localId: 'review-panel' },
            });
        });
        expect(await invokeScopeAction('shell.column.get', { column: 'main' })).toMatchObject({ activeTab: 'chat' });
        expect(await invokeScopeAction('shell.column.get', { column: 'side' })).toMatchObject({ visible: true });
        expect(screen.findByTestId('plugin-rn-ui-unavailable')).toBeTruthy();
    } finally { await screen.unmount(); }
});
