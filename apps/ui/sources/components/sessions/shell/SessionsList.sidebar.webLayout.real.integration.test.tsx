// @vitest-environment jsdom

import 'fake-indexeddb/auto';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Dimensions, Pressable, Text } from 'react-native';
import { expect, it, vi } from 'vitest';
import { HAPPIER_COLLECTION_ROW_METRICS } from '@happier-dev/plugin-ui/presentation';
import { createWorkBoardV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { buildWorkBoardArtifactHeaderV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createArtifactStoreBoundary, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createPlainAccountReadHttpResponse } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createCompactSessionListRowFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { installClampedWebScrollGeometry } from '@/dev/testkit/legend/webScrollGeometry';
import { buildSessionListIndexNodeId } from '@/sync/domains/sessionList/sessionListIndex';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const { View, ScrollView, Text } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
});
vi.unmock('@/components/ui/icons/Icon');
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

const { SessionsListViewWithFilterController } = await import('./SessionsList');
const { useSessionListViewFilterController } = await import('./search/useSessionListViewFilterController');
const { SESSION_LIST_SURFACE_OWNER_PHONE_ROOT, SESSION_LIST_SURFACE_OWNER_SIDEBAR } = await import('./surface/sessionListSurfaceOwnership');
const { ColumnDestinationRows } = await import('@/components/appShell/destinations/ColumnDestinationRows');
const { CollectionList, CollectionListGroupLabel, CollectionShellColumnScope } = await import('@/components/ui/lists/collection/CollectionList');
const { HomeBotFacesRowView } = await import('@/components/hub/HomeBotFaces');
const { ProjectGroupHeader } = await import('./sessionListChrome');
const { SESSION_LIST_SHEET_INSET_PX } = await import('./sessionListStyles');
const { InboxSummaryProvider } = await import('@/hooks/inbox/useInboxSummary');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { CommandPaletteProvider } = await import('@/components/appShell/commandPalette/CommandPaletteProvider');

const viewport = { width: 1440, height: 540 };
const ignore = () => {};
const leading = (botFacesLayout?: 'grid') => <>
    <ColumnDestinationRows column="sessions" />
    <HomeBotFacesRowView presentation="column" layout={botFacesLayout} visible names={['Build bot']} onOpenBot={ignore} onOpenRoster={ignore}
        bots={Array.from({ length: 13 }, (_, index) => ({
            key: `build-bot-${index}`, serverId: 'home', sessionId: `build-bot-${index}`,
            face: { seed: `build-bot-${index}`, face: null }, meaningfulActivityAt: 1, activity: 'needsYou',
        }))} />
</>;

function CurrentList({ interactive, botFacesLayout, ownerKey = SESSION_LIST_SURFACE_OWNER_SIDEBAR }: { interactive: boolean; botFacesLayout?: 'grid'; ownerKey?: string }) {
    const filterController = useSessionListViewFilterController('active');
    const header = React.useMemo(() => leading(botFacesLayout), [botFacesLayout]);
    return <SessionsListViewWithFilterController corpusStorage="active" filterController={filterController}
        pathname="/" leading={header} surfaceOwnership={{ ownerKey, interactive }} />;
}

it('fits rows to content and scrolls boards, Bots and windowed sessions together under the pinned heading', async () => {
    installWebLayoutBridge();
    const scrollDescriptors = Object.getOwnPropertyDescriptors(HTMLElement.prototype);
    // jsdom omits browser scrolling; Legend consumes the canonical measured-scroll boundary.
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, writable: true, value() {} });
    installClampedWebScrollGeometry();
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
    // Board summaries and rows follow their real owners; only the Home's Artifact HTTP storage is seeded.
    const board = { ...createWorkBoardV1({ id: '22222222-2222-4222-8222-222222222240', name: 'Pinned board' }), pinnedInSessions: true };
    const boardHeader = buildWorkBoardArtifactHeaderV1(board);
    const boardTestId = `sessions-column:pinned-board:${board.id}`;
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'u1', encryptionMode: 'plain' });
    artifacts.replaceStoredRow(createPlainArtifactHttpFixture({
        id: board.id, title: board.name, header: { ...boardHeader, title: board.name }, rawHeader: boardHeader,
        body: JSON.stringify(board), isDecrypted: true, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    }, 'u1'));
    const account = await restoreServerAccountForTest({
        serverUrl, accountId: 'u1', request: async (input, init) => {
            const url = new URL(String(input));
            const path = url.pathname;
            const admission = createPlainAccountReadHttpResponse(path, init);
            if (admission) return admission;
            if (path === '/v1/account/profile') return Response.json(AccountProfileSchema.parse({ id: 'u1' }));
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: settings }, version: 1 });
            if (['/v2/sessions', '/v2/sessions/active', '/v2/sessions/attention'].includes(path)) {
                const sessions = Object.values(storage.getState().sessions)
                    .filter(session => session.serverId === serverId && (path !== '/v2/sessions/active' || session.active))
                    .map(session => createCompactSessionListRowFixture(createPlainSessionByIdResponseFixture(session).session));
                return Response.json({ sessions, nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false });
            }
            const artifactResponse = artifacts.handle(`${path}${url.search}`, init);
            if (artifactResponse) return await artifactResponse;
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
    const render = (interactive: boolean, botFacesLayout?: 'grid', ownerKey?: string) => act(async () => root.render(
        <div style={{ display: 'flex', width: 368, height: viewport.height, flexDirection: 'column' }}>
            <InjectedAuthProvider credentials={account.credentials}>
                <InboxSummaryProvider><AppPaneProvider><CommandPaletteProvider>
                    <CollectionShellColumnScope><CurrentList interactive={interactive} botFacesLayout={botFacesLayout} ownerKey={ownerKey} /></CollectionShellColumnScope>
                </CommandPaletteProvider></AppPaneProvider></InboxSummaryProvider>
            </InjectedAuthProvider>
        </div>,
    ));
    const rowId = (index: number) => `session-list-item-${buildSessionListIndexNodeId({
        type: 'session', serverId, sessionId: sessions[index]!.id,
    })}`;
    try {
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        expect(captureActiveServerAccountScopeLifetime()?.scope).toEqual({ serverId, accountId: 'u1' });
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
        expect.soft(layout.rect(boardTestId).height).toBe(titleOnlyPressHeight);
        expect.soft(layout.rect(boardTestId).left).toBe(SESSION_LIST_SHEET_INSET_PX);
        expect.soft(layout.rect(boardTestId).top).toBeGreaterThan(layout.rect('session-list-header:pinned-v1').top);
        expect.soft(layout.rect(boardTestId).top).toBeLessThan(layout.rect(rowId(0)).top);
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
        expect.soft(scroller.querySelector(`[data-testid="${boardTestId}"]`)).not.toBeNull();
        expect.soft(scroller.querySelector('[data-testid="home-bot-faces"]')).not.toBeNull();
        const mounted = scroller.querySelectorAll('[data-testid^="session-list-item-"]').length;
        expect(mounted).toBeGreaterThan(1);
        expect(mounted).toBeLessThan(100);
        console.info('[sidebar-layout]', { titleOnlyPressHeight, detailPressHeight, mounted, census: sessions.length, scrollOwners: scrollOwners.length });
        const focusTarget = [...layout.rects.keys()].filter(id => id.startsWith('session-list-item-'))
            .sort((left, right) => layout.rect(right).top - layout.rect(left).top)[0]!;
        expect(layout.rect(focusTarget).bottom).toBeGreaterThan(viewport.height);
        const scrolled = await measureWebLayout(container, { viewport, focusedTestId: focusTarget });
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

        // "Show in the Sessions list" holds on a phone too: its own list pins the Board the same way.
        await render(true, undefined, SESSION_LIST_SURFACE_OWNER_PHONE_ROOT);
        expect(container.querySelector(`[data-testid="${boardTestId}"]`)).not.toBeNull();
    } finally {
        await act(async () => root.unmount());
        container.remove();
        await disconnectActiveServerConnection();
        await account.dispose();
        storage.setState(previous, true);
        await home.reset();
        vi.restoreAllMocks();
        for (const key of ['scrollTo', 'scrollBy'] as const) {
            const descriptor = scrollDescriptors[key];
            if (descriptor) Object.defineProperty(HTMLElement.prototype, key, descriptor);
            else Reflect.deleteProperty(HTMLElement.prototype, key);
        }
    }
});

it.each(['section', 'project'] as const)('gives the sidebar Bot cells one section gap to the kinds band and first %s heading line', async (headingKind) => {
    installWebLayoutBridge();
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ ...Dimensions.get('window'), ...viewport });
    const { SegmentedTabBar } = await import('@/components/ui/navigation/SegmentedTabBar');
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
        await act(async () => root.render(
            <div style={{ display: 'flex', width: 368, height: viewport.height, flexDirection: 'column' }}>
                <CollectionShellColumnScope>
                    <CollectionList title="My work" conditions={
                        <div data-testid="kinds-band">
                            <SegmentedTabBar tabs={[{ id: 'all', label: 'All' }, { id: 'sessions', label: 'Sessions' }]}
                                activeTabId="all" onSelectTab={ignore} presentation="plain" overflow="scroll" />
                        </div>
                    } scrollContent={<>
                        <HomeBotFacesRowView presentation="column" bots={[]} visible names={[]}
                            onOpenBot={ignore} onOpenRoster={ignore} />
                        {headingKind === 'project' ? (
                            <ProjectGroupHeader
                                item={{ type: 'header', headerKind: 'project', title: 'First work group', groupKey: 'project:first' }}
                                displayTitle="First work group" hasCustomLabel={false} canOpenProject={false} newSessionEnabled={false}
                                onOpenProject={ignore} onCreateSession={ignore} onAddFolder={ignore} onRename={ignore} onReset={ignore}
                                first collapsed={false} onToggleCollapse={ignore}
                            />
                        ) : <CollectionListGroupLabel title="First work group" first />}
                    </>} />
                </CollectionShellColumnScope>
            </div>,
        ));
        const layout = await measureWebLayout(container, { viewport, settle: act, texts: ['First work group'] });
        const cell = layout.rect('home-bot-faces.all');
        const [heading] = layout.textRects('First work group');
        expect.soft(cell.top - layout.rect('kinds-band').bottom).toBeCloseTo(12, 0);
        expect(cell.height).toBe(32);
        expect(heading!.top - cell.bottom).toBeCloseTo(12, 0);
    } finally {
        await act(async () => root.unmount());
        container.remove();
        dimensions.mockRestore();
    }
});

it('rings only the heading line, never the gap above it, wherever the project stands', async () => {
    const { createSessionListHeaderHighlight } = await import('./sessionListHeaderHighlight');
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const positions = [
        { groupKey: 'opens-list', first: true },
        { groupKey: 'opens-section', firstInSection: true },
        { groupKey: 'follows-project' },
    ];
    try {
        for (const { groupKey, ...position } of positions) {
            const highlight = createSessionListHeaderHighlight();
            highlight.show(groupKey);
            await act(async () => root.render(
                <div style={{ display: 'flex', width: 368, flexDirection: 'column' }}>
                    <CollectionShellColumnScope>
                        <ProjectGroupHeader key={groupKey} highlight={highlight} {...position}
                            item={{ type: 'header', headerKind: 'project', title: groupKey, groupKey }}
                            displayTitle={groupKey} hasCustomLabel={false} canOpenProject={false} newSessionEnabled={false}
                            onOpenProject={ignore} onCreateSession={ignore} onAddFolder={ignore} onRename={ignore} onReset={ignore}
                            collapsed={false} onToggleCollapse={ignore} />
                    </CollectionShellColumnScope>
                </div>,
            ));
            const layout = await measureWebLayout(container, { viewport, texts: [groupKey] });
            const ring = layout.rect(`session-list-project-header:${groupKey}:highlight`);
            const label = layout.rect(`session-list-project-header:${groupKey}`);
            const [line] = layout.textRects(groupKey);
            expect.soft(ring.top, groupKey).toBeCloseTo(label.top, 0);
            expect.soft(ring.bottom, groupKey).toBeCloseTo(label.bottom, 0);
            expect.soft(ring.left, groupKey).toBeLessThan(line!.left);
            expect.soft(ring.left, groupKey).toBeGreaterThan(0);
        }
    } finally {
        await act(async () => root.unmount());
        container.remove();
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
