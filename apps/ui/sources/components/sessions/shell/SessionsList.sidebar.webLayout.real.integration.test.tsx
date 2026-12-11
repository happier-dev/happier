// @vitest-environment jsdom

import 'fake-indexeddb/auto';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Pressable, Text } from 'react-native';
import { expect, it, vi } from 'vitest';
import { HAPPIER_COLLECTION_ROW_METRICS } from '@happier-dev/plugin-ui/presentation';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { buildSessionListIndexNodeId } from '@/sync/domains/sessionList/sessionListIndex';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

const { SessionsListViewWithFilterController } = await import('./SessionsList');
const { useSessionListViewFilterController } = await import('./search/useSessionListViewFilterController');
const { SESSION_LIST_SURFACE_OWNER_SIDEBAR } = await import('./surface/sessionListSurfaceOwnership');
const { ColumnDestinationRows } = await import('@/components/appShell/destinations/ColumnDestinationRows');
const { CollectionShellColumnScope } = await import('@/components/ui/lists/collection/CollectionList');
const { HomeBotFacesRowView } = await import('@/components/hub/HomeBotFaces');
const { InboxSummaryProvider } = await import('@/hooks/inbox/useInboxSummary');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { CommandPaletteProvider } = await import('@/components/appShell/commandPalette/CommandPaletteProvider');

const viewport = { width: 1440, height: 540 };
const ignore = () => {};
const leading = (botFacesLayout?: 'grid') => <>
    <ColumnDestinationRows column="sessions" leadingRows={[{
        id: 'board', testID: 'pinned-board', title: 'Pinned board', icon: 'squares-four', selected: false, onPress: ignore,
    }]} />
    <HomeBotFacesRowView presentation="column" layout={botFacesLayout} visible names={['Build bot']} onOpenBot={ignore} onOpenRoster={ignore}
        bots={Array.from({ length: 13 }, (_, index) => ({
            key: `build-bot-${index}`, serverId: 'home', sessionId: `build-bot-${index}`,
            face: { seed: `build-bot-${index}`, face: null }, meaningfulActivityAt: 1, activity: 'needsYou',
        }))} />
</>;

function CurrentList({ interactive, botFacesLayout }: { interactive: boolean; botFacesLayout?: 'grid' }) {
    const filterController = useSessionListViewFilterController('active');
    const header = React.useMemo(() => leading(botFacesLayout), [botFacesLayout]);
    return <SessionsListViewWithFilterController corpusStorage="active" filterController={filterController}
        pathname="/" leading={header} surfaceOwnership={{ ownerKey: SESSION_LIST_SURFACE_OWNER_SIDEBAR, interactive }} />;
}

it('fits rows to content and scrolls boards, Bots and windowed sessions together under the pinned heading', async () => {
    installWebLayoutBridge();
    const { SESSION_ROW_LAYOUT_SLOTS } = await import('@happier-dev/protocol/account/settings/accountSettings');
    const { storage } = await import('@/sync/domains/state/storage');
    const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
    const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
    await prepareSessionDraftPersistenceStorage();
    const previous = storage.getState();
    await loadSyncSingletonForTests();
    const serverUrl = 'https://column-layout.test';
    const serverId = await home.addHome({ name: 'Column layout', serverUrl, accountId: 'u1' });
    const rowLayout: import('@happier-dev/protocol/account/settings/accountSettings').SessionRowLayout = {
        preset: 'custom',
        custom: {
            top: ['title', 'status'], middle: ['branch'], bottom: [], keepLines: false,
            hidden: SESSION_ROW_LAYOUT_SLOTS.filter(slot => slot !== 'title' && slot !== 'status' && slot !== 'branch' && slot !== 'spacer'),
        },
    };
    const settings = {
        sessionListLayoutV1: 'recent_activity', sessionListAttentionPlacementV1: 'inPlace',
        hideInactiveSessions: false,
        collectionDisplayPreferencesV1: { sessionWork: { rowLayout } },
    } as const;
    const account = await restoreServerAccountForTest({
        serverUrl, accountId: 'u1', request: async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: settings }, version: 1 });
            if (['/v2/sessions', '/v2/sessions/active', '/v2/sessions/attention'].includes(path)) {
                return Response.json({ sessions: [], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false });
            }
            return createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    const now = Date.now();
    // Session-list stress target from the UI performance contract.
    const sessions = Array.from({ length: 1000 }, (_, index) => createSessionFixture({
        id: `column-${index}`, serverId, owner: 'u1', seq: 1,
        active: true, activeAt: now - index * 1000, updatedAt: now - index * 1000,
        metadata: { name: `Session ${index}`, host: 'dev', path: '/repo/sidebar', flavor: 'claude',
            ...(index === 1 ? { branch: 'second-line' } : {}) },
    }));
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const render = (interactive: boolean, botFacesLayout?: 'grid') => act(async () => root.render(
        <div style={{ display: 'flex', width: 368, height: viewport.height, flexDirection: 'column' }}>
            <InjectedAuthProvider credentials={account.credentials}>
                <InboxSummaryProvider><AppPaneProvider><CommandPaletteProvider>
                    <CollectionShellColumnScope><CurrentList interactive={interactive} botFacesLayout={botFacesLayout} /></CollectionShellColumnScope>
                </CommandPaletteProvider></AppPaneProvider></InboxSummaryProvider>
            </InjectedAuthProvider>
        </div>,
    ));
    const rowId = (index: number) => `session-list-item-${buildSessionListIndexNodeId({
        type: 'session', serverId, sessionId: sessions[index]!.id,
    })}`;
    try {
        await storage.getState().activateSettingsScope({ serverId, accountId: 'u1' });
        storage.getState().applySettingsLocal(settings);
        storage.getState().applySessions(sessions);
        const rows = storage.getState().sessionListRowsByServerId[serverId]!;
        storage.getState().applyServerScopedSessionListRows(serverId, sessions.map(session => rows[session.id]!),
            { source: 'ordinary', mode: 'replace' });
        await render(true);
        const layout = await measureWebLayout(container, { viewport, settle: act, texts: ['second-line'] });
        const titleOnlyPressHeight = layout.rect(rowId(0)).height;
        const detailPressHeight = layout.rect(rowId(1)).height;
        expect.soft(layout.rect('pinned-board').height).toBe(titleOnlyPressHeight);
        expect.soft(detailPressHeight).toBeGreaterThan(titleOnlyPressHeight);
        expect.soft(layout.textRects('second-line')).not.toHaveLength(0);
        expect.soft(layout.rects.get('happier-list-row-rule') ?? []).toHaveLength(0);
        const rail = layout.rect('home-bot-faces');
        expect.soft(layout.rect('home-bot-faces.all').top).toBe(layout.rect('home-bot-faces.build-bot-0').top);
        expect.soft(rail.scrollWidth).toBeGreaterThan(rail.clientWidth!);
        const endOfRail = await measureWebLayout(container, { viewport, focusedTestId: 'home-bot-faces.all' });
        expect.soft(endOfRail.rect('home-bot-faces').scrollLeft).toBeGreaterThan(0);
        const scrollOwners = Array.from(container.querySelectorAll<HTMLElement>('div')).filter(element => {
            const { overflowY } = window.getComputedStyle(element);
            return overflowY === 'auto' || overflowY === 'scroll';
        });
        expect(scrollOwners).toHaveLength(1);
        const scroller = scrollOwners[0]!;
        expect.soft(scroller.querySelector('[data-testid="pinned-board"]')).not.toBeNull();
        expect.soft(scroller.querySelector('[data-testid="home-bot-faces"]')).not.toBeNull();
        const mounted = scroller.querySelectorAll('[data-testid^="session-list-item-"]').length;
        expect(mounted).toBeGreaterThan(1);
        expect(mounted).toBeLessThan(100);
        console.info('[sidebar-layout]', { titleOnlyPressHeight, detailPressHeight, mounted, census: sessions.length, scrollOwners: scrollOwners.length });
        const focusTarget = [...layout.rects.keys()].filter(id => id.startsWith('session-list-item-'))
            .sort((left, right) => layout.rect(right).top - layout.rect(left).top)[0]!;
        expect(layout.rect(focusTarget).bottom).toBeGreaterThan(viewport.height);
        const scrolled = await measureWebLayout(container, { viewport, focusedTestId: focusTarget });
        expect.soft(scrolled.rect('pinned-board').top).toBeLessThan(layout.rect('pinned-board').top);
        expect.soft(scrolled.rect('home-bot-faces').top).toBeLessThan(layout.rect('home-bot-faces').top);
        expect(scrolled.rect('session-list-search-chrome').top).toBe(layout.rect('session-list-search-chrome').top);
        const findFirstSession = () => Array.from(scroller.querySelectorAll<HTMLElement>('[data-testid^="session-list-item-"]'))
            .find(row => row.dataset.testid === rowId(0));
        const retainedRow = findFirstSession();
        expect(retainedRow).toBeDefined();
        scroller.scrollTop = 100;
        await act(async () => scroller.dispatchEvent(new Event('scroll', { bubbles: true })));
        await render(false);
        await render(true);
        expect(scroller.isConnected).toBe(true);
        expect(scroller.scrollTop).toBe(100);
        expect(findFirstSession()).toBe(retainedRow);

        await render(true, 'grid');
        const grid = await measureWebLayout(container, { viewport, settle: act });
        expect(grid.rect('home-bot-faces.all').top).toBeGreaterThan(grid.rect('home-bot-faces.build-bot-0').top);
        expect(grid.rect('home-bot-faces').scrollWidth).toBe(grid.rect('home-bot-faces').clientWidth);
    } finally {
        await act(async () => root.unmount());
        container.remove();
        await disconnectActiveServerConnection();
        await account.dispose();
        storage.setState(previous, true);
        await home.reset();
    }
});

it('gives the single-line Session its full desktop and touch hit target', async () => {
    const { SessionRowLayoutBody } = await import('./row/SessionRowLayoutBody');
    const { resolveSessionRowLayout } = await import('@/components/ui/lists/collection/collectionDisplaySettings');
    const layout = resolveSessionRowLayout({ preset: 'compact' });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
        await act(async () => root.render(<>
            {(['desktop', 'touch'] as const).map(mode => <SessionRowLayoutBody key={mode}
                layout={layout} sidebar density="compact" touchCompact={mode === 'touch'}
                title={<Text>Session</Text>}
                renderContainer={(content, style) => <Pressable testID={`compact-${mode}`} onPress={ignore} style={style}>{content}</Pressable>}
            />)}
        </>));
        const measurement = await measureWebLayout(container, { viewport });
        expect(measurement.rect('compact-desktop').height).toBe(HAPPIER_COLLECTION_ROW_METRICS.height.sidebar);
        expect(measurement.rect('compact-touch').height).toBe(HAPPIER_COLLECTION_ROW_METRICS.height.touchCompact);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});
