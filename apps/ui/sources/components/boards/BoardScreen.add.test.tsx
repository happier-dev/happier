/** @vitest-environment jsdom */
import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { buildWorkBoardArtifactHeaderV1} from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { buildWorkBoardItemKeyV1, buildWorkBoardWidgetKeyV1, createWorkBoardV1, type WorkBoardV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { WidgetDefinitionV1Schema, type WidgetDefinitionV1 } from '@happier-dev/protocol/widgets';

import { normalizeSessionListFilterV1, type SessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';

import { createPlainSessionCurrentProjectionRecordFixture, createSessionOwnerViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createCompactSessionListFetchBoundary, createSessionListSourceFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createArtifactListHttpResponse, createArtifactReadBatchHttpResponse, createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installBrowserStorageLockBoundary } from '@/dev/testkit/harness/browserStorageLockBoundary';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred, createSessionFixture, standardCleanup } from '@/dev/testkit';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { storage } from '@/sync/domains/state/storageStore';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { disconnectActiveServerConnection, restoreConnectionToActiveServer } from '@/sync/runtime/orchestration/connectionManager';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';
import { getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';
import { CurrentUiContextProvider } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { CurrentUiContextActionHost } from '@/components/appShell/currentUiContext/currentUiContextVoiceToolPort';
import { CommandPaletteProvider } from '@/components/appShell/commandPalette/CommandPaletteProvider';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { ModalProvider } from '@/modal/ModalProvider';
import { resolveKeyboardPlatform } from '@/keyboard/runtime';
import { CurrentUiContextCommandsProvider, useCurrentUiContextCommandInventory } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { SideChatContext } from '@/components/sessions/sideChat/SideChatProvider';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { useDispatchWorkBoardIntent, useWorkBoardSaveState } from './model/useWorkBoards';
import { projectBoardMembership } from './model/boardMembership';
import { BoardScreen, FilteredBoardScreen } from './BoardScreen';
import { readFilteredBoardRoute } from './boardsRoutes';

const viewport = vi.hoisted(() => ({ width: 390, height: 844, scale: 1, fontScale: 1 }));
vi.mock('react-native', async () => ({
    ...await vi.importActual<typeof import('react-native-web')>('react-native-web'),
    useWindowDimensions: () => viewport,
    Dimensions: { get: () => viewport, addEventListener: () => ({ remove() {} }) },
}));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/boards/qa43-board' }).module);

vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
// jsdom cannot measure the native recycler. Render its rows through the real palette.
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));

// Saving a file is the platform's own effect.
vi.mock('@/sync/runtime/files/saveFileBytes', () => ({ saveFileBytes: vi.fn(async () => 'saved') }));

// The Account fixture's real readiness graph belongs to collection, not a UI interaction deadline.
await import('@/sync/syncEngine');
await import('@/components/appShell/search/UniversalSearchModal');
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let home: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
let restoreBrowserLocks: ReturnType<typeof installBrowserStorageLockBoundary>;
beforeEach(async () => {
    restoreBrowserLocks = installBrowserStorageLockBoundary();
    await prepareSessionDraftPersistenceStorage();
});
afterEach(async () => {
    try { await standardCleanup(); await disconnectActiveServerConnection(); await home?.dispose(); }
    finally { home = undefined; viewport.width = 390; viewport.height = 844; restoreBrowserLocks(); }
});

async function mountBoard(source?: WorkBoardV1['source'], prepare?: (serverId: string) => void,
    handleRequest?: (path: string, init?: RequestInit) => Promise<Response | null>, desktop = false, sharedWidget?: WidgetDefinitionV1,
    sharedAccess: 'view' | 'edit' = 'edit', arrange: (board: WorkBoardV1) => WorkBoardV1 = board => board, observer?: React.ReactNode, alongsideFiltered: boolean | ((serverId: string) => SessionListFilterV1) = false,
    commandContext?: Readonly<{ sideChat: React.ContextType<typeof SideChatContext>; palette?: true }>) {
    if (desktop) { viewport.width = 1440; viewport.height = 900; }
    // This fixture admits an Account directly instead of starting unrelated cold Sync
    // acquisitions. All Board reads, codecs, navigation and overlay owners remain real.
    home = await createPlainArtifactHomeFixture('https://board-phone.test', {
        accountId: sharedWidget ? 'viewer' : 'owner',
        ...(handleRequest ? { handleRequest } : {}),
        ...(alongsideFiltered ? { serverFeatures: createRootLayoutFeaturesResponse({
            features: { sessions: { enabled: true, filteredListing: { enabled: true } } },
        }) } : {}),
    });
    const credentials = await TokenStorage.getCredentialsForServerUrl(home.home.serverUrl);
    if (!credentials) throw new Error('Expected the Board Home credential');
    // A filtered Board reads its Sessions only while the Home is connected, so this Home answers the socket too.
    const socket = alongsideFiltered ? installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary,
        { serverUrl: home.home.serverUrl, token: credentials.token }) : null;
    // Boards read only for a sign-in the connection has admitted.
    await restoreConnectionToActiveServer(credentials);
    prepare?.(home.home.id);
    const board: WorkBoardV1 = { ...createWorkBoardV1({ id: 'qa43-board', name: 'QA43 Board' }), ...(desktop ? { mode: 'by_status' as const } : {}), ...(source ? { source } : {}) };
    const storedBoard: WorkBoardV1 = arrange(sharedWidget ? { ...board, widgets: [{ kind: 'widget', size: 'medium',
        ref: { surface: { serverId: home.home.id, accountId: 'owner', owner: { kind: 'workBoard', boardId: board.id } }, instanceId: sharedWidget.id },
        instance: { v: 1, id: sharedWidget.id, definition: { kind: 'inline', definition: sharedWidget }, bindings: {} },
    }] } : board);
    home.boundary.replaceStoredRow({
        id: board.id, header: encodePlainArtifactStoredContent(buildWorkBoardArtifactHeaderV1(storedBoard)),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(storedBoard) }),
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1,
        seq: 1, createdAt: 1, updatedAt: 1, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
    });
    if (sharedWidget) home.boundary.seedAccountGrant(board.id, 'viewer', sharedAccess);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const find = (testID: string) => document.querySelector<HTMLElement>(`[data-testid=${JSON.stringify(testID)}]`);
    const expectReady = (testID: string, present = true) => waitForHomeGovernance(async () => {
        await act(async () => {});
        if (present) expect(find(testID), document.body.textContent).not.toBeNull();
        else expect(find(testID), document.body.textContent).toBeNull();
    });
    const press = async (testID: string) => { await act(async () => { find(testID)!.click(); }); };
    const navigation = { push: vi.fn(), replace: vi.fn(), back: vi.fn() };
    const filter = typeof alongsideFiltered === 'function'
        ? alongsideFiltered(home.home.id)
        : normalizeSessionListFilterV1({ show: ['sessions'], scope: 'all_accessible', includeInactive: false, homeServerIds: [home.home.id] });
    const authority = commandContext && captureActiveServerAccountScopeLifetime();
    const setFocus = (target: 'saved' | 'filtered', filteredVisible = true) => act(async () => {
        const boardPanes = (
            <AppPaneProvider>
                <DestinationInstanceHost tabId="board" ref={{ kind: 'boards', params: { id: board.id } }}
                    pathname={`/boards/${board.id}`} focused={target === 'saved'} visible phone={!desktop}
                    navigation={navigation}>
                    <BoardScreen boardId={board.id} />
                    {observer}
                </DestinationInstanceHost>
                {alongsideFiltered ? <DestinationInstanceHost tabId="board-filtered" ref={{ kind: 'boards', params: {} }}
                    pathname="/boards" focused={target === 'filtered'} visible={filteredVisible} phone={!desktop} navigation={navigation}>
                    <FilteredBoardScreen filter={filter} />
                </DestinationInstanceHost> : null}
            </AppPaneProvider>
        );
        root.render(<InjectedAuthProvider credentials={credentials}>
            {commandContext?.palette ? <ModalProvider><MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <CurrentUiContextActionHost />
                <CommandPaletteProvider><SideChatContext.Provider value={commandContext.sideChat}>
                    {boardPanes}
                </SideChatContext.Provider></CommandPaletteProvider>
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider></ModalProvider>
            : commandContext ? <CurrentUiContextCommandsProvider authority={authority ?? null}>
                <SideChatContext.Provider value={commandContext.sideChat}>{boardPanes}</SideChatContext.Provider>
            </CurrentUiContextCommandsProvider> : boardPanes}
        </InjectedAuthProvider>);
    });
    await setFocus('saved', false);
    // jsdom has no layout engine: deliver the measured widths RNW would, so the real pane policy decides.
    const measure = async () => { for (const node of Array.from(container.querySelectorAll<HTMLElement>('*'))) {
        const handler = (node as HTMLElement & { __reactLayoutHandler?: (event: { nativeEvent: { layout: { x: number; y: number; width: number; height: number } } }) => void }).__reactLayoutHandler;
        if (handler) await act(async () => handler({ nativeEvent: { layout: { x: 0, y: 0, width: viewport.width, height: viewport.height } } }));
    } };
    return { serverId: home.home.id, find, expectReady, press, measure, navigation, setFocus, dispose: async () => { await act(async () => root.unmount()); container.remove(); socket?.dispose(); } };
}

const sharedTextWidget = () => WidgetDefinitionV1Schema.parse({ v: 1, id: 'shared-board-widget', name: 'Shared widget',
    sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' }, inputs: { fields: [] },
    inputSchema: { type: 'object', additionalProperties: false }, provenance: { source: { kind: 'authored' } },
    body: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'The shared body rendered' } } },
});

it('says a removed Board card is gone and offers no Retry', async () => {
    const board = createWorkBoardV1({ id: 'qa43-board', name: 'QA43 Board' });
    const isHomeMounted = () => true;
    const membership = projectBoardMembership(board, { isHomeMounted, sections: {}, filtered: null });
    let move: ReturnType<typeof useDispatchWorkBoardIntent> | undefined;
    function MoveObserver() {
        move = useDispatchWorkBoardIntent({ board, membership, isHomeMounted });
        return null;
    }
    const screen = await mountBoard(undefined, undefined, undefined, true, undefined, 'edit', value => value, <MoveObserver />);
    try {
        await screen.expectReady('board-header');
        const key = buildWorkBoardItemKeyV1({ kind: 'session', qualifiedId: { serverId: screen.serverId, id: 'removed-session' } });
        let result;
        await act(async () => { result = await move!({ kind: 'set_positions', boardId: board.id, positionsByItemRef: { [key]: { x: 48, y: 24 } } }); });
        expect(result).toMatchObject({ status: 'refused', code: 'board-item-gone' });
        await screen.expectReady('board-save-failed');
        const failure = screen.find('board-save-failed')!;
        expect(failure.textContent).toContain(t('entityDragDrop.reasons.gone'));
        expect(failure.textContent).not.toContain(t('boards.saveFailed.retry'));
    } finally { await screen.dispose(); }
});

it('renders the shared inline widget inside a Work Board opened by another Account', async () => {
    const widget = sharedTextWidget();
    const screen = await mountBoard(undefined, undefined, undefined, true, widget);
    try {
        const cardId = `board-widget:${widget.id}`;
        await screen.expectReady(cardId);
        await screen.measure();
        await waitForHomeGovernance(async () => {
            await act(async () => {});
            expect(screen.find(cardId)?.textContent).toContain('The shared body rendered');
        });
    } finally { await screen.dispose(); }
});

it('downloads a Board as a PDF with the widget nobody scrolled to', async () => {
    const near = sharedTextWidget();
    const far = WidgetDefinitionV1Schema.parse({ ...near, id: 'far-widget', name: 'Far widget',
        body: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'Far below the fold' } } } });
    const sent: string[] = [];
    const screen = await mountBoard(undefined, undefined, async (path, init) => {
        if (path !== '/v1/reports/board-digest/render') return null;
        sent.push(String(init?.body));
        return Response.json({ html: '', attachments: [{ filename: 'QA43 Board.pdf', mime: 'application/pdf', bytesBase64: 'JVBERi0=' }] });
    }, true, near, 'edit', board => {
        const [placed] = board.widgets!;
        const farRef = { ...placed!.ref, instanceId: far.id };
        return { ...board, mode: 'canvas', widgets: [placed!, { ...placed!, ref: farRef, instance: { ...placed!.instance, id: far.id, definition: { kind: 'inline', definition: far } } }],
            positionsByItemRef: { [buildWorkBoardWidgetKeyV1(placed!.ref)]: { x: 0, y: 0 }, [buildWorkBoardWidgetKeyV1(farRef)]: { x: 0, y: 40_000 } } };
    });
    try {
        await screen.expectReady(`board-widget:${far.id}`);
        await screen.measure();
        await waitForHomeGovernance(async () => {
            await act(async () => {});
            expect(document.body.textContent).toContain('The shared body rendered');
        });
        expect(document.body.textContent).not.toContain('Far below the fold');
        await screen.press('board-header.settings');
        await screen.expectReady('board-settings.download-pdf');
        await screen.press('board-settings.download-pdf');
        await waitForHomeGovernance(async () => { await act(async () => {}); expect(sent, document.body.textContent).toHaveLength(1); });
        expect(JSON.parse(sent[0]!).shownSnapshot.widgets.map((widget: { kind: string }) => widget.kind)).toEqual(['snapshot', 'snapshot']);
        expect(sent[0]).toContain('Far below the fold');
    } finally { await screen.dispose(); }
});

it('offers no PDF of a Board whose only widget no report can hold', async () => {
    const page = WidgetDefinitionV1Schema.parse({ ...sharedTextWidget(), id: 'page-widget', name: 'A page', body: { kind: 'builtin', id: 'usage_period_summary' } });
    const screen = await mountBoard(undefined, undefined, undefined, true, page);
    try {
        await screen.expectReady(`board-widget:${page.id}`);
        await screen.press('board-header.settings');
        await screen.expectReady('board-settings.schedule-digest');
        expect(screen.find('board-settings.download-pdf')).toBeNull();
    } finally { await screen.dispose(); }
});

it.each(['edit', 'view'] as const)('uses the owner widget key when a person with %s access moves it by keyboard', async access => {
    const widget = sharedTextWidget();
    let key = '';
    const screen = await mountBoard(undefined, undefined, undefined, true, widget, access, board => {
        key = buildWorkBoardWidgetKeyV1(board.widgets![0]!.ref);
        return { ...board, mode: 'canvas', positionsByItemRef: { [key]: { x: 48, y: 24 } } };
    });
    try {
        await screen.expectReady(`board-canvas-widget:${key}`);
        await screen.measure();
        const gripId = `board-canvas-organize:${key}`;
        await screen.expectReady(gripId, access === 'edit');
        const grip = screen.find(gripId);
        if (grip) {
            grip.focus();
            for (const movementKey of [' ', 'ArrowRight', 'Enter']) {
                await act(async () => { grip.dispatchEvent(new KeyboardEvent('keydown', { key: movementKey, bubbles: true, cancelable: true })); });
            }
        }
        await waitForHomeGovernance(() => {
            const row = home!.boundary.read('qa43-board')!;
            if (row.body === undefined) throw new Error('Expected the stored Board body');
            const body = decodePlainArtifactStoredContent(row.body) as { body: string };
            const board = JSON.parse(body.body) as WorkBoardV1;
            expect(Object.keys(board.positionsByItemRef)).toEqual([key]);
            expect(board.positionsByItemRef[key]).toEqual(access === 'edit' ? { x: 72, y: 24 } : { x: 48, y: 24 });
        });
    } finally { await screen.dispose(); }
});

it('reads a shown Board before focus while drag and card focus follow the active pane', async () => {
    const session = createSessionFixture({ id: 'filtered-card', active: true, activeAt: Date.now() });
    let requests = 0;
    let key = '';
    const request = createCompactSessionListFetchBoundary(async (path, init) => {
        if (path === '/v2/account/settings' && init.method !== 'POST') {
            return Response.json({ version: 1, content: { t: 'plain', v: {} } });
        }
        if (path.split('?')[0] !== '/v2/sessions/query') return createEmptyAccountBootstrapHttpResponse(path, init);
        requests += 1;
        return Response.json(createSessionListSourceFixture({ sessions: [{
            ...createPlainSessionCurrentProjectionRecordFixture({ id: session.id, active: true, activeAt: session.activeAt }),
            viewer: createSessionOwnerViewerFixture(session),
        }], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false }));
    });
    const screen = await mountBoard(undefined, undefined, request, true, sharedTextWidget(), 'edit', board => {
        key = buildWorkBoardWidgetKeyV1(board.widgets![0]!.ref);
        return { ...board, mode: 'canvas', positionsByItemRef: { [key]: { x: 48, y: 24 } } };
    }, undefined, true);
    try {
        const gripId = `board-canvas-organize:${key}`;
        await screen.expectReady(gripId);
        await screen.measure();
        const grip = screen.find(gripId)!;
        const filtered = screen.find('board-filter-view')!;
        expect(filtered).toBeTruthy();
        expect(requests).toBe(0);
        await screen.setFocus('saved');
        await waitForHomeGovernance(() => expect(requests).toBeGreaterThan(0));
        const findCard = () => filtered.querySelector<HTMLElement>('[data-testid^="board-status-card:"]');
        await waitForHomeGovernance(async () => { await act(async () => {}); expect(findCard()).not.toBeNull(); });
        const moveGrip = async () => {
            await act(async () => { grip.focus(); });
            for (const movementKey of [' ', 'ArrowRight', 'Enter']) {
                await act(async () => { grip.dispatchEvent(new KeyboardEvent('keydown', { key: movementKey, bubbles: true, cancelable: true })); });
            }
        };
        const position = () => {
            const storedBody = home!.boundary.read('qa43-board')?.body;
            if (storedBody === undefined) throw new Error('Expected the stored Board body');
            const body = decodePlainArtifactStoredContent(storedBody) as { body: string };
            return (JSON.parse(body.body) as WorkBoardV1).positionsByItemRef[key];
        };
        await screen.setFocus('filtered');
        await moveGrip();
        expect(position()).toEqual({ x: 48, y: 24 });
        const card = findCard()!;
        await act(async () => { card.click(); });
        await screen.setFocus('saved');
        await moveGrip();
        await waitForHomeGovernance(() => expect(position()).toEqual({ x: 72, y: 24 }));
        expect(document.activeElement).toBe(grip);
        await screen.setFocus('filtered');
        await waitForHomeGovernance(async () => {
            await act(async () => {});
            expect(screen.find('board-filter-view')).toBe(filtered);
            expect(document.activeElement).toBe(findCard());
        });
    } finally { await screen.dispose(); }
});

describe('What a person may do on a Board somebody shared with them', () => {
    const openMenu = async (screen: Awaited<ReturnType<typeof mountBoard>>, widget: WidgetDefinitionV1) => {
        await screen.expectReady(`board-widget:${widget.id}`);
        await screen.measure();
        await screen.expectReady(`board-widget:${widget.id}.menu`);
    };

    it('offers a viewer nothing that would change it, and says it is view only', async () => {
        const widget = sharedTextWidget();
        const screen = await mountBoard(undefined, undefined, undefined, true, widget, 'view');
        try {
            await openMenu(screen, widget);
            await screen.expectReady('board-header.view-only');
            for (const control of ['board-header.add', 'board-header.settings', 'board-header.source', 'board-header.layout:canvas']) {
                expect(screen.find(control), control).toBeNull();
            }
            await screen.press(`board-widget:${widget.id}.menu`);
            await waitForHomeGovernance(() => { expect(document.body.textContent).toContain(t('entityDragDrop.composer.mentionInComposer')); });
            expect(document.body.textContent).not.toContain(t('boards.widgets.remove'));
            expect(document.body.textContent).not.toContain(t('common.rename'));
        } finally { await screen.dispose(); }
    });

    it('publishes the commands for the available Board controls and withdraws them when those controls go away', async () => {
        let inventory: ReturnType<typeof useCurrentUiContextCommandInventory> | undefined;
        function ObserveCommands() {
            inventory = useCurrentUiContextCommandInventory();
            return null;
        }
        const sideChat = { openDraft: vi.fn() } as unknown as NonNullable<React.ContextType<typeof SideChatContext>>;
        const screen = await mountBoard(undefined, undefined, undefined, true, sharedTextWidget(), 'view',
            board => board, <ObserveCommands />, false, { sideChat });
        const commandKeys = () => inventory?.read().map(command => 'key' in command ? command.key : undefined) ?? [];
        try {
            await screen.expectReady('board-header.view-only');
            await screen.expectReady('board-header.ask-agent');
            expect(screen.find('board-header.settings')).toBeNull();
            expect(commandKeys()).not.toContain('board.scheduleDigest');

            home!.boundary.seedAccountGrant('qa43-board', 'viewer', 'edit');
            const account = await captureLazyActionAccountContext(screen.serverId);
            try {
                await act(async () => { await account.workflowArtifacts.read('qa43-board', { fresh: true }); });
            } finally { account.dispose(); }
            await screen.expectReady('board-header.settings');
            await screen.press('board-header.settings');
            await screen.expectReady('board-settings.schedule-digest');
            expect(inventory?.read()).toEqual(expect.arrayContaining([
                expect.objectContaining({ key: 'board.askAgent', title: t('sideChat.new') }),
                expect.objectContaining({ key: 'board.scheduleDigest', title: t('boards.digest.menu') }),
            ]));

            await screen.setFocus('filtered');
            await screen.expectReady('board-header.ask-agent', false);
            await screen.expectReady('board-settings.schedule-digest', false);
            expect(commandKeys()).not.toContain('board.askAgent');
            expect(commandKeys()).not.toContain('board.scheduleDigest');
        } finally { await screen.dispose(); }
    });

    it.each(['en', 'de'] as const)('opens the current Board commands from Ctrl+K in %s', async language => {
        const previousLanguage = getPreferredLanguage();
        await preloadTranslations(language);
        const openDraft = vi.fn();
        const sideChat = { openDraft } as unknown as NonNullable<React.ContextType<typeof SideChatContext>>;
        const screen = await mountBoard(undefined, () => storage.getState().applySettingsLocal({ preferredLanguage: language }),
            undefined, true, sharedTextWidget(), 'view', board => board, undefined, false, { sideChat, palette: true });
        const host = () => screen.find('universal-search-host');
        const row = (key: string) => host()?.querySelector<HTMLElement>(`[data-testid="command-palette:option:${key}"]`) ?? null;
        const keyDown = async (target: EventTarget, key: string, shortcut = false) => {
            const meta = ['macos', 'ios'].includes(resolveKeyboardPlatform());
            await act(async () => target.dispatchEvent(new KeyboardEvent('keydown', {
                key, code: shortcut ? 'KeyK' : key, bubbles: true, cancelable: true,
                metaKey: shortcut && meta, ctrlKey: shortcut && !meta,
            })));
        };
        const search = async (title: string) => {
            if (!host()) await keyDown(document, 'k', true);
            await screen.expectReady('universal-search-host');
            await waitForHomeGovernance(() => expect(host()?.querySelector('input')).toBeTruthy());
            const input = host()!.querySelector('input')!;
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, title);
                input.dispatchEvent(new Event('input', { bubbles: true }));
            });
        };
        const changeAccess = async (access: 'view' | 'edit') => {
            home!.boundary.seedAccountGrant('qa43-board', 'viewer', access);
            const account = await captureLazyActionAccountContext(screen.serverId);
            try {
                await act(async () => { await account.workflowArtifacts.read('qa43-board', { fresh: true }); });
            } finally { account.dispose(); }
        };
        try {
            await screen.expectReady('board-header.view-only');
            expect(getPreferredLanguage()).toBe(language);
            await screen.press('board-header.ask-agent');
            const headerCall = openDraft.mock.calls[0];
            expect(headerCall).toBeDefined();
            openDraft.mockClear();

            await search(t('sideChat.new'));
            await waitForHomeGovernance(() => expect(row('board.askAgent')?.textContent ?? '').toContain(t('sideChat.new')));
            await act(async () => { row('board.askAgent')!.click(); });
            await screen.expectReady('universal-search-host', false);
            await waitForHomeGovernance(() => expect(openDraft).toHaveBeenCalledExactlyOnceWith(...headerCall!));

            await search(t('boards.digest.menu'));
            expect(row('board.scheduleDigest')).toBeNull();
            await keyDown(host()!.querySelector('input')!, 'Escape');
            await screen.expectReady('universal-search-host', false);

            await changeAccess('edit');
            await screen.expectReady('board-header.settings');
            await search(t('boards.digest.menu'));
            await waitForHomeGovernance(() => expect(row('board.scheduleDigest')?.textContent ?? '').toContain(t('boards.digest.menu')));
            await act(async () => { row('board.scheduleDigest')!.click(); });
            await screen.expectReady('board-digest-sheet');
            expect(screen.find('board-digest-sheet')?.textContent).toContain(t('boards.digest.title', { board: 'QA43 Board' }));
            await keyDown(document.activeElement ?? document, 'Escape');
            await screen.expectReady('board-digest-sheet', false);

            await screen.press('board-header.settings');
            await screen.expectReady('board-settings.schedule-digest');
            await changeAccess('view');
            await screen.expectReady('board-header.view-only');
            await search(t('boards.digest.menu'));
            expect(row('board.scheduleDigest')).toBeNull();

            await screen.setFocus('filtered');
            await search(t('sideChat.new'));
            expect(row('board.askAgent')).toBeNull();
        } finally {
            await screen.dispose();
            setPreferredLanguageFromSettings(previousLanguage);
        }
    });

    it('lets an editor change it, without the Share and Delete only its owner has', async () => {
        const widget = sharedTextWidget();
        const screen = await mountBoard(undefined, undefined, undefined, true, widget, 'edit');
        try {
            await openMenu(screen, widget);
            expect(screen.find('board-header.view-only')).toBeNull();
            expect(screen.find('board-header.add')).not.toBeNull();
            await screen.press('board-header.settings');
            await screen.expectReady('board-settings.name');
            expect(screen.find('board-settings.share')).toBeNull();
            expect(screen.find('board-settings.delete')).toBeNull();
        } finally { await screen.dispose(); }
    });

    it('shows a withdrawn Board is gone after a failed rename and offers no resend', async () => {
        const id = 'qa43-board';
        const edited = 'Private unsaved Board name';
        const sentDraftTo: string[] = [];
        let withdrawn = false;
        const screen = await mountBoard(undefined, undefined, async (path, init) => {
            const body = String(init?.body ?? '');
            const url = new URL(path, 'https://board-phone.test');
            const payload = body ? JSON.parse(body) : {};
            const stored = [payload.header, payload.body].map(value =>
                typeof value === 'string' ? decodePlainArtifactStoredContent(value) : null,
            );
            if (body.includes(edited) || JSON.stringify(stored).includes(edited)) sentDraftTo.push(url.pathname);
            if (url.pathname === `/v1/artifacts/${id}` && init?.method === 'POST') {
                return Response.json({ error: 'unavailable' }, { status: 503 });
            }
            if (!withdrawn) return null;
            if (url.pathname === `/v1/artifacts/${id}` && (init?.method ?? 'GET') === 'GET') {
                return Response.json({ error: 'Artifact not found' }, { status: 404 });
            }
            if (url.pathname === '/v1/artifacts/read' && init?.method === 'POST') {
                return createArtifactReadBatchHttpResponse(JSON.parse(body), artifactId => ({
                    artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false,
                }));
            }
            if (url.pathname === '/v1/artifacts' && (init?.method ?? 'GET') === 'GET') {
                return createArtifactListHttpResponse(url, []);
            }
            return null;
        }, true, sharedTextWidget());
        try {
            await screen.expectReady('board-header.settings');
            await screen.press('board-header.settings');
            await screen.expectReady('board-settings.name');
            const input = screen.find('board-settings.name') as HTMLInputElement;
            await act(async () => {
                input.focus();
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, edited);
                input.dispatchEvent(new Event('input', { bubbles: true }));
            });
            expect(input.value).toBe(edited);
            await act(async () => { input.blur(); });
            await screen.expectReady('board-save-failed');
            const initialSends = sentDraftTo.slice();
            expect(new Set(initialSends)).toEqual(new Set([`/v1/artifacts/${id}`]));

            withdrawn = true;
            const account = await captureLazyActionAccountContext(screen.serverId);
            try {
                await act(async () => { expect(await account.workflowArtifacts.read(id, { fresh: true })).toBeNull(); });
            } finally { account.dispose(); }
            await screen.expectReady('board-not-found');
            expect(screen.find('board-not-found')?.textContent).toContain(t('boards.notFound.title'));
            expect(screen.find('board-create-failed')).toBeNull();
            expect(screen.find('board-save-failed')).toBeNull();
            expect(screen.find('board-settings.name')).toBeNull();
            expect(document.body.textContent).not.toContain(edited);
            expect(sentDraftTo).toEqual(initialSends);
            expect(home!.boundary.readPlainBody(id)).toContain('QA43 Board');
        } finally { await screen.dispose(); }
    });

    it.each(['draft', 'refused write', 'accepted write'] as const)(
        'settles a Board rename across edit → view → edit (%s)', async (phase) => {
            const id = 'qa43-board';
            const original = 'QA43 Board';
            const edited = 'Renamed shared Board';
            const writePath = `/v1/artifacts/${id}`;
            const releaseWrite = createDeferred<void>();
            const writes: Array<{ body: string }> = [];
            let saveState: ReturnType<typeof useWorkBoardSaveState> | undefined;
            function SaveObserver() {
                saveState = useWorkBoardSaveState();
                return null;
            }
            const screen = await mountBoard(undefined, undefined, async (path, init) => {
                if (path !== writePath || init?.method !== 'POST') return null;
                writes.push(JSON.parse(String(init.body)));
                // Either the Home has committed but its answer has not reached the app,
                // or the request reaches the Home's authorization boundary after the downgrade.
                if (phase === 'accepted write') {
                    const response = await home!.boundary.handle(path, init);
                    await releaseWrite.promise;
                    return response;
                }
                await releaseWrite.promise;
                return null;
            }, true, sharedTextWidget(), 'edit', board => board, <SaveObserver />);
            const expectTitle = (name: string) => expect(screen.find('board-header')?.textContent).toContain(name);
            const field = () => screen.find('board-settings.name') as HTMLInputElement | null;
            const changeAccess = async (access: 'view' | 'edit') => {
                home!.boundary.seedAccountGrant(id, 'viewer', access);
                // Open the changed Home row through the same publishing Artifact reader used by Boards.
                const account = await captureLazyActionAccountContext(screen.serverId);
                try {
                    await act(async () => { await account.workflowArtifacts.read(id, { fresh: true }); });
                } finally { account.dispose(); }
            };
            try {
                await screen.expectReady('board-header.settings');
                await screen.press('board-header.settings');
                await screen.expectReady('board-settings.name');
                const input = field()!;
                await act(async () => {
                    input.focus();
                    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, edited);
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                });
                expect(input.value).toBe(edited);
                if (phase !== 'draft') {
                    await act(async () => { input.blur(); });
                    await waitForHomeGovernance(() => {
                        expect(writes).toHaveLength(1);
                        expect(saveState?.pending).toMatchObject([{ kind: 'update', boardId: id, patch: { name: edited } }]);
                        if (phase === 'accepted write') expect(home!.boundary.read(id)?.headerVersion).toBe(2);
                    });
                    expectTitle(edited);
                    expect(decodePlainArtifactStoredContent(writes[0]!.body)).toEqual({ body: expect.stringContaining(edited) });
                }

                await changeAccess('view');
                await screen.expectReady('board-header.view-only');
                expect(screen.find('board-header.view-only')?.textContent).toContain(t('session.sharing.viewOnly'));
                expect(field()?.value).toBe(edited);
                expect(field()?.readOnly).toBe(true);
                await act(async () => { input.blur(); });
                expect(writes).toHaveLength(phase === 'draft' ? 0 : 1);

                await act(async () => { releaseWrite.resolve(); });
                await waitForHomeGovernance(async () => {
                    await act(async () => {});
                    expect(saveState?.pending).toEqual([]);
                });
                const savedName = phase === 'accepted write' ? edited : original;
                expect(writes).toHaveLength(phase === 'draft' ? 0 : 1);
                expect(home!.boundary.read(id)?.headerVersion).toBe(phase === 'accepted write' ? 2 : 1);
                expectTitle(savedName);
                expect(screen.find('board-header.view-only')).not.toBeNull();
                expect(screen.find('board-header.settings')).not.toBeNull();
                expect(field()?.value).toBe(edited);
                if (phase === 'refused write') {
                    await screen.expectReady('board-save-failed');
                    expect(saveState?.failures.at(-1)).not.toBeUndefined();
                    const dismiss = [...screen.find('board-save-failed')!.querySelectorAll<HTMLElement>('[role="button"],button')]
                        .find(button => button.textContent?.includes(t('boards.saveFailed.dismiss')));
                    expect(dismiss).toBeDefined();
                    await act(async () => { dismiss!.click(); });
                }
                await screen.expectReady('board-save-failed', false);
                expect(saveState?.failures.at(-1)).toBeUndefined();

                await changeAccess('edit');
                await screen.expectReady('board-header.settings');
                await screen.expectReady('board-header.view-only', false);
                if (!field()) await screen.press('board-header.settings');
                await screen.expectReady('board-settings.name');
                expect(field()!.value).toBe(edited);
                expect(field()?.readOnly).toBe(false);
                expectTitle(savedName);
                expect(saveState).toEqual({ pending: [], failures: [] });
                expect(writes).toHaveLength(phase === 'draft' ? 0 : 1);
            } finally {
                await act(async () => { releaseWrite.resolve(); });
                await screen.dispose();
            }
        },
    );

    it('offers its owner Share and Delete in Board settings', async () => {
        const screen = await mountBoard(undefined, undefined, undefined, true);
        try {
            await screen.expectReady('board-header.settings');
            await screen.press('board-header.settings');
            await screen.expectReady('board-settings.share');
            expect(screen.find('board-settings.delete')).not.toBeNull();
        } finally { await screen.dispose(); }
    });
});

describe('Opening a Board card', () => {
    const sessionRef = (id: string) => ({ kind: 'session' as const, qualifiedId: { serverId: 'https://board-phone.test', id } });
    const cardID = (ref: ReturnType<typeof sessionRef>) => `board-status-card:${buildWorkBoardItemKeyV1(ref)}`;
    // A Session card shows for a Session the Account's list knows: its row is the fixture, its reader stays real.
    const adopt = (...refs: ReturnType<typeof sessionRef>[]) => (serverId: string) => {
        for (const ref of refs) ref.qualifiedId.serverId = serverId;
        storage.setState({ sessionListRowsByServerId: { [serverId]: Object.fromEntries(refs.map(ref => [ref.qualifiedId.id,
            createSessionFixture({ id: ref.qualifiedId.id, serverId, active: true, metadata: { ...createSessionFixture().metadata!, name: `Session ${ref.qualifiedId.id}` } })])) } });
    };

    it('opens over the board on a desktop: no route change, the board stays, another card swaps it, Escape dismisses', async () => {
        const first = sessionRef('session-first');
        const second = sessionRef('session-second');
        const { find, expectReady, press, measure, navigation, dispose } = await mountBoard({ picked: [first, second], sections: [] }, adopt(first, second), undefined, true);
        try {
            await expectReady(cardID(first));
            await measure();
            const board = find('board-header');
            await press(cardID(first));
            await expectReady('board-card-details');
            await measure();
            await expectReady('multi-pane-details-overlay');
            expect(navigation.push).not.toHaveBeenCalled();
            expect(find('board-header')).toBe(board);
            // The board stays live under it: there is no scrim between the person and the next card.
            expect(find('multi-pane-details-scrim')).toBeNull();
            await press('inbox.detail.open');
            expect(JSON.stringify(navigation.push.mock.lastCall)).toContain(first.qualifiedId.id);
            navigation.push.mockClear();

            await press(cardID(second));
            await expectReady('multi-pane-details-overlay');
            expect(navigation.push).not.toHaveBeenCalled();
            await press('inbox.detail.open');
            expect(JSON.stringify(navigation.push.mock.lastCall)).toContain(second.qualifiedId.id);

            await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
            await expectReady('board-card-details', false);
            expect(find('board-header')).toBe(board);
        } finally { await dispose(); }
    });
    it('leaves every board control enabled while nothing is open', async () => {
        const ref = sessionRef('session-enabled');
        const { find, expectReady, measure, dispose } = await mountBoard({ picked: [ref], sections: [] }, adopt(ref), undefined, true);
        try {
            await expectReady(cardID(ref));
            await measure();
            expect(find(cardID(ref))!.closest('[aria-disabled="true"]')).toBeNull();
            expect(find('board-header.add')!.closest('[aria-disabled="true"]')).toBeNull();
        } finally { await dispose(); }
    });
    it('closes when the board itself is pressed, and only while a detail is open', async () => {
        const ref = sessionRef('session-only');
        const { find, expectReady, press, measure, dispose } = await mountBoard({ picked: [ref], sections: [] }, adopt(ref), undefined, true);
        // The page press is a pointer gesture on the board's own surface, as the responder system receives it.
        const pressBoard = async () => { for (const type of ['mousedown', 'mouseup']) await act(async () => {
            find('board-header')!.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 })); }); };
        try {
            await expectReady(cardID(ref));
            await measure();
            await pressBoard();
            expect(find('board-card-details')).toBeNull();
            await press(cardID(ref));
            await expectReady('board-card-details');
            await pressBoard();
            await expectReady('board-card-details', false);
        } finally { await dispose(); }
    });
    it('pushes the Session on a phone, with no overlay', async () => {
        const ref = sessionRef('session-phone');
        const { find, expectReady, press, navigation, dispose } = await mountBoard({ picked: [ref], sections: [] }, adopt(ref));
        try {
            await expectReady(cardID(ref));
            await press(cardID(ref));
            expect(navigation.push).toHaveBeenCalledTimes(1);
            expect(find('multi-pane-details-overlay')).toBeNull();
        } finally { await dispose(); }
    });
});

describe('Board phone Add entry points', () => {
    it('shows the board page with its header while the board itself is still being read, never a blank page', async () => {
        // The network boundary: the Home's Artifact reads wait.
        let release: () => void = () => undefined;
        const held = new Promise<void>(resolve => { release = resolve; });
        const { find, expectReady, dispose } = await mountBoard(undefined, undefined, async (path) => {
            if (path.startsWith('/v1/artifacts')) await held;
            return null;
        });
        try {
            await expectReady('board-opening');
            expect(find('board-header')).not.toBeNull();
            expect(find('board-pending')).not.toBeNull();
            release();
            await expectReady('board-empty');
            expect(find('board-opening')).toBeNull();
        } finally { release(); await dispose(); }
    });
    it('opens a Workflow card on the Home named by its qualified target', async () => {
        const ref = { kind: 'workflow' as const, qualifiedId: { serverId: 'https://board-phone.test', id: 'workflow-home-test' } };
        const { expectReady, press, navigation, dispose } = await mountBoard({ picked: [ref], sections: [] }, serverId => {
            ref.qualifiedId.serverId = serverId;
        });
        try {
            const testID = `board-status-card:${buildWorkBoardItemKeyV1(ref)}`;
            await expectReady(testID);
            await press(testID);
            expect(navigation.push).toHaveBeenCalledWith({ pathname: '/workflows/[id]', params: {
                id: ref.qualifiedId.id, serverId: ref.qualifiedId.serverId,
            } });
        } finally { await dispose(); }
    });
    it('keeps the canvas total quiet while a selected source is still answering, even with an explicit pick', async () => {
        const serverId = 'https://board-phone.test';
        const { find, expectReady, dispose, serverId: admittedServerId } = await mountBoard({
            picked: [{ kind: 'machine', qualifiedId: { serverId, id: 'picked-machine' } }], sections: ['my_machines'],
        }, serverId => storage.setState({ machineListByServerId: { [serverId]: null }, machineListStatusByServerId: { [serverId]: 'loading' } }));
        try {
            await expectReady('board-header');
            expect(find('board-header')?.textContent).not.toMatch(/\d+ items?/);
            await act(async () => storage.setState({ machineListByServerId: { [admittedServerId]: [] },
                machineListStatusByServerId: { [admittedServerId]: 'idle' } }));
            await waitForHomeGovernance(async () => {
                await act(async () => {});
                expect(find('board-header')?.textContent).toMatch(/1 item/);
            });
        } finally { await dispose(); }
    });
    it('opens one Add surface from the empty CTA and again from the navigation overflow', async () => {
        const { find, expectReady, press, dispose } = await mountBoard();
        try {
        await expectReady('board-empty');
        // The empty state says the board is empty; the header meta does not say it again.
        expect(find('board-header')?.textContent ?? '').not.toMatch(/Nothing here yet|addedByHandNone/);
        expect(find('board-header.source')).not.toBeNull();
        expect(find('board-header.add')).toBeNull();
        await press('board-empty.add');
        await expectReady('board-add.popover');
        expect(document.querySelectorAll('[data-testid="board-add.popover"]')).toHaveLength(1);
        await press('popover-sheet.close');
        await expectReady('board-add.popover', false);
        await press('page-header-actions.trigger');
        await expectReady('board-header.add');
        await press('board-header.add');
        await expectReady('board-add.popover');
        expect(document.querySelectorAll('[data-testid="board-add.popover"]')).toHaveLength(1);
        } finally {
            await dispose();
        }
    });

    it('invites adding to a board whose source has answered and matches nothing, rather than leaving a bare canvas', async () => {
        const { find, expectReady, press, dispose } = await mountBoard({ picked: [], sections: ['my_machines'] }, serverId => {
            storage.setState({ machineListByServerId: { [serverId]: [] }, machineListStatusByServerId: { [serverId]: 'idle' } });
        });
        try {
            await expectReady('board-empty');
            expect(find('board-header.source')).not.toBeNull();
            await press('board-empty.add');
            await expectReady('board-add.popover');
        } finally {
            await dispose();
        }
    });

    it.each([false, true])('keeps the canvas until Machines answer (with items: %s)', async withItems => {
        const { serverId, find, expectReady, dispose } = await mountBoard({ picked: [], sections: ['my_machines'] }, serverId => {
            storage.setState({ machineListByServerId: { [serverId]: null }, machineListStatusByServerId: { [serverId]: 'loading' } });
        });
        try {
            await expectReady('board-header');
            expect(find('board-empty')).toBeNull();
            expect(find('board-by-status')).not.toBeNull();
            // The unanswered source says so quietly inside the canvas: neither empty nor a bare surface.
            expect(find('board-pending')).not.toBeNull();
            const machine = createMachineFixture({ id: 'fx124-machine' });
            await act(async () => storage.setState({
                machineListByServerId: { [serverId]: withItems ? [machine] : [] },
                machineListStatusByServerId: { [serverId]: 'idle' },
            }));
            await expectReady('board-empty', !withItems);
            expect(find('board-pending')).toBeNull();
            if (withItems) await waitForHomeGovernance(async () => {
                await act(async () => {});
                expect(document.querySelector('[data-testid^="board-status-card:"]')).not.toBeNull();
            });
        } finally {
            await dispose();
        }
    });
});

it('keeps the filtered Board Session visible while the Run read fails and retries', async () => {
    const coordinator = 'coordinator';
    const session = createSessionFixture({ id: 'matching-session', active: true, activeAt: Date.now() });
    const first = createDeferred<void>();
    const recover = createDeferred<void>();
    let runReads = 0;
    let runReadsFail = true;
    let sessionReads = 0;
    const runPage = { runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} };
    const request = createCompactSessionListFetchBoundary(async (path, init) => {
        if (path === '/v2/account/settings' && init.method !== 'POST') {
            return Response.json({ version: 1, content: { t: 'plain', v: {} } });
        }
        if (path === '/v3/automations/runs/workflow-storage') {
            const input = JSON.parse(String(init.body));
            if (input.operation === 'list' && input.request?.underSessionId === coordinator) {
                runReads += 1;
                if (runReadsFail) {
                    await first.promise;
                    return Response.json({ error: 'storage_unavailable' }, { status: 503 });
                }
                await recover.promise;
                return Response.json(runPage);
            }
            return Response.json(runPage);
        }
        if (path.split('?')[0] !== '/v2/sessions/query') return createEmptyAccountBootstrapHttpResponse(path, init);
        if (JSON.parse(String(init.body)).underSessionId !== coordinator) return Response.json(createSessionListSourceFixture({
            sessions: [], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
        }));
        sessionReads += 1;
        return Response.json(createSessionListSourceFixture({ sessions: [{
            ...createPlainSessionCurrentProjectionRecordFixture({ id: session.id, active: true, activeAt: session.activeAt }),
            viewer: createSessionOwnerViewerFixture(session),
        }], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false }));
    });
    const screen = await mountBoard(undefined, undefined, request, true, undefined, 'edit', undefined, undefined,
        serverId => readFilteredBoardRoute(JSON.stringify({
            show: ['sessions', 'runs'], startedBy: ['you'], scope: 'all_accessible', attention: 'any',
            underSessionId: coordinator, homeServerIds: [serverId], audiences: { include: [], exclude: [] },
            tagIds: { include: [], exclude: [] }, source: 'all',
        }))!);
    const cardId = `board-status-card:${buildWorkBoardItemKeyV1({ kind: 'session', qualifiedId: { serverId: screen.serverId, id: session.id } })}`;
    const line = 'board-undetermined';
    const retry = `${line}-run-action`;
    try {
        await screen.setFocus('filtered');
        await screen.measure();
        await waitForHomeGovernance(() => expect(sessionReads).toBeGreaterThan(0));
        await screen.expectReady(cardId);
        await waitForHomeGovernance(() => expect(runReads).toBe(1));
        expect(screen.find(line)).not.toBeNull();
        expect(screen.find(retry)).toBeNull();

        await act(async () => first.resolve());
        await waitForHomeGovernance(() => {
            expect(screen.find(retry), `After ${runReads} Run reads: ${screen.find(line)?.textContent}`).not.toBeNull();
        });
        expect(screen.find(cardId)).not.toBeNull();
        const failedReads = runReads;
        runReadsFail = false;
        await screen.press(retry);
        await waitForHomeGovernance(() => expect(runReads).toBeGreaterThan(failedReads));
        expect(screen.find(line)).not.toBeNull();
        expect(screen.find(cardId)).not.toBeNull();

        await act(async () => recover.resolve());
        await screen.expectReady(line, false);
        expect(screen.find(cardId)).not.toBeNull();
    } finally {
        first.resolve();
        recover.resolve();
        await screen.dispose();
    }
});

it.each(['needs_you', 'running'] as const)('says a saved Board could not read its Runs (%s), not that nothing is here, until a Retry succeeds', async section => {
    let failing = true;
    let runReads = 0;
    const request = createCompactSessionListFetchBoundary(async (path, init) => {
        if (path === '/v2/account/settings' && init.method !== 'POST') {
            return Response.json({ version: 1, content: { t: 'plain', v: {} } });
        }
        if (path === '/v3/automations/runs/workflow-storage') {
            runReads += 1;
            return failing ? Response.json({ error: 'storage_unavailable' }, { status: 503 })
                : Response.json({ runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} });
        }
        if (path.split('?')[0] === '/v2/sessions/query') return Response.json(createSessionListSourceFixture({
            sessions: [], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
        }));
        return createEmptyAccountBootstrapHttpResponse(path, init);
    });
    const screen = await mountBoard({ picked: [], sections: [section] }, undefined, request, true, undefined, 'edit', undefined, undefined, true);
    const retry = 'board-undetermined-run-action';
    try {
        await screen.measure();
        await waitForHomeGovernance(() => expect(runReads).toBeGreaterThan(0));
        await screen.expectReady(retry);
        // The read has ended: the error line with its Retry stands alone, nothing is still being checked.
        await screen.expectReady('board-pending', false);
        expect(document.body.textContent).not.toContain(t('boards.empty.sourcedTitle'));

        failing = false;
        await screen.press(retry);
        await screen.expectReady('board-undetermined', false);
        await screen.expectReady('board-empty');
        expect(document.body.textContent).toContain(t('boards.empty.sourcedTitle'));
    } finally { await screen.dispose(); }
});

it('names a Board of everything under a coordinator after that coordinator', async () => {
    home = await createPlainArtifactHomeFixture('https://board-phone.test', { accountId: 'owner' });
    const serverId = home.home.id;
    storage.setState({ sessionListRowsByServerId: { [serverId]: { coordinator: createSessionFixture({ id: 'coordinator', serverId, active: true,
        metadata: { ...createSessionFixture().metadata!, name: 'Payments coordinator' } }) } } });
    // The coordinator menu's route shape ("Open as Board"): the Home, everything under that Session.
    const filter = readFilteredBoardRoute(JSON.stringify({ show: ['sessions', 'runs'], startedBy: ['you'], scope: 'all_accessible', attention: 'any',
        underSessionId: 'coordinator', homeServerIds: [serverId], audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] }, source: 'all' }))!;
    const credentials = await TokenStorage.getCredentialsForServerUrl(home.home.serverUrl);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<InjectedAuthProvider credentials={credentials}>
        <AppPaneProvider><DestinationInstanceHost tabId="board" ref={{ kind: 'boards', params: {} }} pathname="/boards" focused visible phone
            navigation={{ push: vi.fn(), replace: vi.fn(), back: vi.fn() }}>
            <FilteredBoardScreen filter={filter} />
        </DestinationInstanceHost></AppPaneProvider>
    </InjectedAuthProvider>));
    try {
        await waitForHomeGovernance(async () => {
            await act(async () => {});
            const view = document.querySelector('[data-testid="board-filter-view"]');
            expect(view?.textContent, document.body.textContent).toContain('Payments coordinator');
        });
    } finally { await act(async () => root.unmount()); container.remove(); }
});
