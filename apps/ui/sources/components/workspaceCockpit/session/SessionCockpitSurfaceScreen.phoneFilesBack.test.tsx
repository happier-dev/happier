import * as React from 'react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { expect, it, onTestFinished, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { resolveHref } from 'expo-router/build/link/href';
import { createDeferred, flushHookEffects, invokeTestInstanceHandler, standardCleanup } from '@/dev/testkit';
import { createSessionFilesViewFixture, fileViewSnapshot, installSessionFilesViewBoundaries,
    prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import type { WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';

const route = { href: '/', params: {} as Record<string, string>, replace: vi.fn(), back: vi.fn() };
const routeListeners = new Set<() => void>();
let viewport = { width: 390, height: 844, scale: 1, fontScale: 1 };
type ViewportChange = { window: typeof viewport; screen: typeof viewport };
const viewportListeners = new Set<(event: ViewportChange) => void>();
function setViewportWidth(width: number) {
    viewport = { ...viewport, width };
    for (const listener of viewportListeners) listener({ window: viewport, screen: viewport });
}
function useTestViewport() {
    return React.useSyncExternalStore(listener => {
        viewportListeners.add(listener);
        return () => viewportListeners.delete(listener);
    }, () => viewport);
}
let resetRouteParams = () => {};
function isRouteHref(value: unknown): value is Parameters<typeof resolveHref>[0] {
    return typeof value === 'string' || (typeof value === 'object' && value !== null
        && 'pathname' in value && typeof value.pathname === 'string');
}

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installSessionFilesViewBoundaries();
vi.doMock('@/components/ui/code/editor/CodeEditor', () => import('@/components/ui/code/editor/CodeEditor.web'));
vi.doMock('expo-router', async () => {
    const mock = (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
        pathname: () => new URL(React.useSyncExternalStore(listener => {
            routeListeners.add(listener);
            return () => routeListeners.delete(listener);
        }, () => route.href), 'https://happier.test').pathname,
        params: () => route.params,
        router: {
            replace: (href: unknown) => {
                if (!isRouteHref(href)) throw new Error('Expected an Expo string or structured href');
                route.href = resolveHref(href);
                if (typeof window !== 'undefined' && new URL(route.href, window.location.href).href !== window.location.href) {
                    window.history.replaceState(window.history.state, '', route.href);
                }
                const address = new URL(route.href, 'https://happier.test');
                const sessionId = address.pathname.match(/^\/session\/([^/]+)/)?.[1];
                route.params = { ...(sessionId ? { id: decodeURIComponent(sessionId) } : {}), ...Object.fromEntries(address.searchParams) };
                // Replacing an Expo route replaces its params; setParams overlays
                // from the departing route must not survive in this boundary.
                resetRouteParams();
                route.replace(href);
                for (const listener of routeListeners) listener();
            },
            canGoBack: () => true,
            back: route.back,
        },
    });
    resetRouteParams = () => { mock.resetParams(); };
    return mock.module;
});
vi.doMock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock(
    { platformOS: 'ios' }, {
        useWindowDimensions: useTestViewport,
        Dimensions: {
            get: () => viewport,
            addEventListener: (_event: 'change', onChange: (event: ViewportChange) => void) => {
                viewportListeners.add(onChange);
                return { remove: () => viewportListeners.delete(onChange) };
            },
        },
    },
));
vi.mock('@react-navigation/native', async importOriginal => {
    const navigation = await importOriginal<typeof import('@react-navigation/native')>();
    return { ...navigation, NavigationContainer: ({ theme, children, onStateChange }:
        React.ComponentProps<typeof navigation.NavigationContainer>) => (
        <navigation.BaseNavigationContainer theme={theme ?? navigation.DefaultTheme} onStateChange={onStateChange}>
            {children}
        </navigation.BaseNavigationContainer>
    ) };
});
await prepareSessionFilesViewTestkit();
await import('./SessionCockpitShell');

function scmCaptureSourceKind(payload: unknown): unknown {
    if (!payload || typeof payload !== 'object' || !('source' in payload)) return undefined;
    const source = payload.source;
    return source && typeof source === 'object' && 'kind' in source ? source.kind : undefined;
}

function isPresented(nodes: readonly ReactTestInstance[]): boolean {
    return nodes.some(node => {
        for (let ancestor: ReactTestInstance | null = node; ancestor; ancestor = ancestor.parent) {
            if (typeof ancestor.type === 'string' && (ancestor.props.inert || ancestor.props['aria-hidden'] === true)) return false;
        }
        return true;
    });
}

it.each(['clean', 'file', 'blame', 'blame-turn', 'blame-unavailable', 'retained', 'retained-pane-pressure', 'stash', 'chat-file', 'chat-reopen', 'message-link', 'file-chat-file', 'split-files', 'resize-file-draft', 'retained-file-draft', 'address-file-draft', 'window-file-draft', 'board-retained-files', 'board-explicit-files', 'wide-reload-files', 'resize-review-draft', 'review-root-draft', 'review-subfolder-draft', 'review-turn-draft', 'review-session-draft', 'chat-link-draft'] as const)('preserves the opened Session surface and its Back destination (%s)', async (entry) => {
    const { Platform } = await import('react-native');
    const platform = Platform.OS;
    Object.assign(Platform, { OS: 'web' });
    onTestFinished(() => { Object.assign(Platform, { OS: platform }); });

    const { getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings, t } = await import('@/text');
    const previousLanguage = getPreferredLanguage();
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('de');
    onTestFinished(() => { setPreferredLanguageFromSettings(previousLanguage); });

    const rootPath = '/tmp/repo';
    const fromResizedPane = entry === 'resize-review-draft';
    const turnId = 'phone-review-turn';
    const reviewComparison = entry === 'review-turn-draft' ? { kind: 'turnCheckpoint' as const, turnId }
        : entry === 'review-session-draft' ? { kind: 'session' as const } : null;
    const fromReview = fromResizedPane || entry === 'review-root-draft' || entry === 'review-subfolder-draft' || reviewComparison !== null;
    const fromChatWithDraft = entry === 'chat-link-draft';
    const phoneDraft = fromReview || fromChatWithDraft;
    const sessionRootPath = entry === 'review-subfolder-draft' ? `${rootPath}/app` : rootPath;
    const fromChat = entry === 'chat-file' || entry === 'chat-reopen';
    const resize = entry === 'split-files';
    const retainedFileDraft = entry === 'retained-file-draft';
    const windowFileDraft = entry === 'window-file-draft';
    const addressFileDraft = entry === 'address-file-draft' || windowFileDraft;
    const resizeDraft = fromResizedPane || entry === 'resize-file-draft' || retainedFileDraft || addressFileDraft;
    const reloadFromWide = entry === 'wide-reload-files';
    const fromBoard = entry === 'board-retained-files' || entry === 'board-explicit-files';
    const retainedSurface = entry === 'board-retained-files' ? 'browse' : 'chat';
    const boardHref = '/boards/release';
    if (resize || resizeDraft || reloadFromWide) {
        const { installReactDomPortalBoundaryForTests } = await import('@/dev/testkit/mocks/reactDom');
        onTestFinished(installReactDomPortalBoundaryForTests().restore);
        setViewportWidth(1440);
    }
    const fileName = phoneDraft ? 'a.txt' : addressFileDraft ? 'a.md' : entry === 'retained' ? 'untracked.txt' : fromChat || resizeDraft ? 'note-a.txt' : 'README.md';
    const filePath = phoneDraft ? `shared/${fileName}` : fromChat ? `notes/${fileName}` : fileName;
    const reviewPath = entry === 'review-subfolder-draft' ? `app/${filePath}` : filePath;
    const directory = phoneDraft ? 'shared' : fromChat ? 'notes' : null;
    const { toTestIdSafeValue } = await import('@/utils/ui/toTestIdSafeValue');
    const fileRowTestId = `repository-tree-row-${toTestIdSafeValue(filePath)}`;
    const paths = phoneDraft ? [reviewPath] : resize ? ['note-a.txt', 'note-b.txt'] : entry === 'clean' || fromChat ? [] : [fileName];
    const { readScmSnapshotCounts } = await import('@/scm/refresh/scmEntriesDemand');
    const snapshot = fileViewSnapshot({ rootPath, isRepo: entry !== 'blame-unavailable', capabilities: { readStash: entry === 'stash', readDiffFile: resize || fromReview, readBlame: entry === 'blame' || entry === 'blame-turn' }, entries: paths.map(path => ({
        path,
        ...(entry === 'retained'
            ? { kind: 'untracked', includeStatus: '?', pendingStatus: '?' }
            : { kind: 'modified', includeStatus: 'unmodified', pendingStatus: 'modified' }),
        hasIncludedDelta: false, hasPendingDelta: true, previousPath: null,
        stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 1, pendingRemoved: entry === 'retained' ? 0 : 1, isBinary: false },
    })) });
    const { ScmComparisonSchema } = await import('@happier-dev/protocol/scm');
    const capturedComparison = reviewComparison && ScmComparisonSchema.parse({
        id: 'phone-review-evidence',
        source: reviewComparison.kind === 'turnCheckpoint' ? { ...reviewComparison, sessionId: 's1', evidenceMode: 'reconciled' }
            : { ...reviewComparison, sessionId: 's1' },
        repository: { rootPath },
        endpoints: {},
        inventory: { state: 'complete', reasons: [], files: [{
            path: reviewPath, changeKind: 'modified', binary: false, generated: false, lockfile: false, occurrences: [],
            evidence: { state: 'available', unifiedDiff: '@@ -1 +1 @@\n-old note\n+new note\n' },
        }] },
    });
    const fixture = await createSessionFilesViewFixture({
        serverUrl: phoneDraft ? `https://${entry}.test` : 'https://phone-intents.test',
        serverIdentityId: phoneDraft ? `srv_${entry.replaceAll('-', '_')}` : 'srv_phone_intents',
        rootPath: sessionRootPath,
        settings: resizeDraft || phoneDraft ? { featureToggles: { 'files.editor': true }, filesEditorWebMonacoEnabled: true, filesEditorAutoSave: false, ...(addressFileDraft ? { markdownDefaultEditMode: 'raw' } : {}) } : undefined,
        rpc: request => {
            if (request.method === RPC_METHODS.DAEMON_FILESYSTEM_READ_FILE || request.method === RPC_METHODS.READ_FILE) {
                return { success: true, content: Buffer.from(phoneDraft ? 'Session note contents\nSecond disk line' : 'Session note contents').toString('base64') };
            }
            if (request.method === RPC_METHODS.LIST_DIRECTORY) {
                const entries = directory && typeof request.payload === 'object' && request.payload !== null
                    && 'path' in request.payload && !String(request.payload.path).endsWith(`/${directory}`)
                    ? [{ name: directory, type: 'directory' }]
                    : [{ name: fileName, type: 'file' }, ...(fromChat ? [{ name: 'note-b.txt', type: 'file' }] : [])];
                return { success: true, truncated: false, entries };
            }
            if (request.method === RPC_METHODS.SCM_STASH_LIST) return { success: true, stashes: [
                { stashRef: 'stash@{0}', stashOid: 'a'.repeat(40), kind: 'branch', branch: 'main' },
                { stashRef: 'stash@{1}', stashOid: 'b'.repeat(40), kind: 'branch', branch: 'older' },
            ] };
            if (request.method === RPC_METHODS.SCM_STASH_SHOW) return { success: true, diff: [
                'diff --git a/old.md b/README.md', 'similarity index 100%', 'rename from old.md', 'rename to README.md', '',
            ].join('\n') };
            if (request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT) {
                if (!fromReview) return { success: true, snapshot };
                const asked = request.payload as Readonly<{ detail?: string; entriesPage?: unknown }>;
                return { success: true, snapshot: asked.detail === 'summary' ? readScmSnapshotCounts(snapshot)
                    : asked.entriesPage ? { ...snapshot, entriesPage: { totalFiles: paths.length, nextCursor: null } } : snapshot };
            }
            if (capturedComparison && request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE
                && scmCaptureSourceKind(request.payload) === capturedComparison.source.kind) {
                return { success: true, comparison: capturedComparison,
                    metadata: { sourceKey: capturedComparison.id, source: capturedComparison.source },
                    page: { totalFiles: 1, nextCursor: null } };
            }
            if ((resize || fromReview) && request.method === RPC_METHODS.SCM_DIFF_FILE) {
                return { success: true, diff: '@@ -1 +1 @@\n-old note\n+new note\n' };
            }
            return { success: true, exists: true, kind: 'file', sizeBytes: 16 };
        },
    });
    onTestFinished(async () => {
        await standardCleanup();
        await fixture.dispose();
        resetRouteParams();
        if (resize || resizeDraft) setViewportWidth(390);
    });
    fixture.setSnapshot(snapshot);
    if (reviewComparison?.kind === 'turnCheckpoint' || entry === 'blame-turn') {
        fixture.storage.setState(({ sessions }) => ({
            sessions: { ...sessions, s1: { ...sessions.s1, latestTurnId: turnId, latestTurnStatus: 'completed' } },
        }));
    }
    if (fromChat || fromChatWithDraft) {
        fixture.storage.getState().applyMessages('s1', [{
            id: 'notes-message', localId: null, createdAt: Date.now(), role: 'agent', isSidechain: false,
            content: [{ type: 'text', text: fromChatWithDraft
                ? `[Draft file](./${filePath}:2)` : '[Note A](./notes/note-a.txt) and [Note B](./notes/note-b.txt)',
                uuid: 'notes-reply', parentUUID: null }],
        }]);
    }
    fixture.storage.getState().applySettingsLocal({ mobileWorkspaceExperienceV1: 'cockpit' });
    fixture.storage.setState(state => ({
        isDataReady: true,
        localSettings: {
            ...state.localSettings,
            navigationSurfacePlacementsV1: { sessionTabBar: { orderedIds: [], placements: { browse: 'overflow' } } },
        },
    }));

    const { installBrowserRuntimeForTests } = await import('@/dev/testkit/harness/browserRuntimeHarness');
    route.href = '/sessions';
    route.params = {};
    route.back.mockClear();
    route.replace.mockClear();
    const browser = await installBrowserRuntimeForTests({ url: 'https://happier.test/sessions' });
    onTestFinished(() => browser.restore());
    if (addressFileDraft) {
        vi.stubGlobal('addEventListener', browser.window.addEventListener.bind(browser.window));
        vi.stubGlobal('removeEventListener', browser.window.removeEventListener.bind(browser.window));
        onTestFinished(() => { vi.unstubAllGlobals(); });
    }
    if (resizeDraft || phoneDraft) {
        // The test DOM cannot run the external AMD engine. Use the real fallback editor.
        window.require = Object.assign((_dependencies: unknown, _loaded: unknown, fail: (error: Error) => void) => {
            fail(new Error('Monaco assets are unavailable in the test DOM'));
        }, { config: () => {} });
    }

    const { WorkspaceShell } = await import('@/components/appShell/workspace/WorkspaceShell');
    const { registerWorkspaceRouteContext } = await import('@/components/appShell/workspace/workspaceRouteContext');
    registerWorkspaceRouteContext(key => {
        if (key === './(app)/index.tsx' || key === './(app)/sessions.tsx') return { WorkspaceRouteBody: () => null };
        if (key === './(app)/boards/[boardId].tsx') return import('@/app/(app)/boards/[boardId]');
        if (key === './(app)/files/captured.tsx') return import('@/app/(app)/files/captured');
        if (key === './(app)/session/[id]/files.tsx') return import('@/app/(app)/session/[id]/files');
        throw new Error(`Unexpected workspace route: ${key}`);
    });
    const { WorkspaceProvider } = await import('@/components/appShell/workspace/WorkspaceProvider');
    const { useWorkspacePresentation } = await import('@/components/appShell/workspace/useWorkspaceShellEnabled');
    const { useNavigateToSession } = await import('@/hooks/session/useNavigateToSession');
    const { usePersistSessionLastMobileSurface } = await import('@/sync/store/hooks');
    const { sessionLastMobileSurfaceState } = await import('@/sync/domains/state/navigationUiState');
    const { replacePersistentUiStateForTest } = await import('@/dev/testkit/harness/persistentUiState');
    const previousSurfaces = sessionLastMobileSurfaceState.readAll();
    if (fromBoard) onTestFinished(() => replacePersistentUiStateForTest(sessionLastMobileSurfaceState, previousSurfaces));
    if (entry === 'retained-pane-pressure') {
        const { paneUiState } = await import('@/sync/domains/state/filePaneUiState');
        const { appPaneReduce, createAppPaneState } = await import('@/components/appShell/panes/model/appPaneReducer');
        const { serializePersistedPaneScope } = await import('@/components/appShell/panes/model/paneScopePersistence');
        const { createSessionPaneScopeId } = await import('@/components/sessions/panes/sessionPaneScopeId');
        const previousPanes = paneUiState.readAll();
        onTestFinished(() => replacePersistentUiStateForTest(paneUiState, previousPanes));
        for (let index = 0; index < 12; index++) {
            const scopeId = createSessionPaneScopeId(`other-session-${index}`, fixture.home.id);
            const saved = appPaneReduce(createAppPaneState({ maxScopesInMemory: 12 }), {
                type: 'setMainHidden', scopeId, hidden: true,
            });
            paneUiState.set(scopeId, serializePersistedPaneScope(saved.scopes[scopeId], { preserveDesktopVisibility: false }));
        }
    }
    const { resolveCompactAppDestinations } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
    const { SessionCockpitChromeRegistryProvider } = await import('./SessionCockpitChromeRegistry');
    const { MobileBottomChromeHost } = await import('@/components/navigation/mobile/chrome/MobileBottomChromeHost');
    const { InboxSummaryProvider } = await import('@/hooks/inbox/useInboxSummary');
    const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
    const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
        externalSessions: false, inbox: false, workflows: false, friends: false,
    } });
    let workspace!: WorkspaceNavigationContextValue;
    let setChromeMounted!: React.Dispatch<React.SetStateAction<boolean>>;
    function PhoneChrome() {
        const [mounted, setMounted] = React.useState(true);
        setChromeMounted = setMounted;
        return mounted ? <MobileBottomChromeHost /> : null;
    }
    let openSearchResult!: () => Promise<void>;
    function BoardSearchResult() {
        const navigateToSession = useNavigateToSession();
        const persistSurface = usePersistSessionLastMobileSurface();
        React.useLayoutEffect(() => {
            persistSurface('s1', retainedSurface, fixture.home.id);
        }, [persistSurface]);
        openSearchResult = () => navigateToSession('s1', { serverId: fixture.home.id });
        return null;
    }
    function ResponsiveWorkspace() {
        const { width } = useTestViewport();
        const presentation = useWorkspacePresentation();
        const shell = resizeDraft ? presentation === 'shell' : width === 1440;
        const phone = resizeDraft ? presentation === 'phone' : width === 390;
        return <WorkspaceProvider enabled={shell} phone={phone} catalog={catalog}>{navigation => {
            workspace = navigation;
            return <><WorkspaceShell catalog={catalog} />{phone && <PhoneChrome />}{fromBoard && <BoardSearchResult />}</>;
        }}</WorkspaceProvider>;
    }
    const page = <InboxSummaryProvider><MainAppTabStateProvider><SessionCockpitChromeRegistryProvider>
        <ResponsiveWorkspace />
    </SessionCockpitChromeRegistryProvider></MainAppTabStateProvider></InboxSummaryProvider>;
    const screen = await fixture.render(page);
    const settle = async () => {
        await act(async () => {
            for (const host of screen.tree.findAll(node => typeof node.type === 'string' && typeof node.props.onLayout === 'function')) {
                // The header measures each of its pieces separately from its available width.
                const inHeader = (node: typeof host | null): boolean => node !== null
                    && (node.props.testID === 'file-details-header.root' || inHeader(node.parent));
                const width = (resizeDraft || phoneDraft) && inHeader(host.parent) ? 100 : viewport.width;
                invokeTestInstanceHandler(host, 'onLayout', { nativeEvent: { layout: { x: 0, y: 0, width, height: viewport.height } } });
            }
        });
        await flushHookEffects({ cycles: 20 });
    };

    const openFiles = async () => {
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        await screen.pressByTestIdAsync('session-cockpit-tab-more');
        const openMenu = () => screen.tree.findAll(node => node.type === DropdownMenu && node.props.open
            && (node.props.items as { id: string }[]).some(item => item.id === 'browse'))[0];
        await vi.waitFor(() => expect(openMenu()).toBeDefined());
        await act(async () => { (openMenu()!.props.onSelect as (id: string) => void)('browse'); });
        await settle();
        await vi.waitFor(() => {
            expect(new URL(window.location.href).searchParams.get('mobileSurface')).toBe('browse');
            expect(isPresented(screen.findAllHostsByTestId('session-cockpit-scene:browse'))).toBe(true);
        });
        if (directory) {
            const directoryRow = `repository-tree-row-${directory}`;
            await vi.waitFor(() => expect(isPresented(screen.findAllHostsByTestId(directoryRow))).toBe(true));
            await screen.pressByTestIdAsync(directoryRow);
            await settle();
        }
        await vi.waitFor(() => expect(isPresented(screen.findAllHostsByTestId(fileRowTestId))).toBe(true));
    };

    if (reloadFromWide) {
        await act(async () => { setViewportWidth(1440); });
        await settle();
        const params = new URLSearchParams({ serverId: fixture.home.id });
        await act(async () => { workspace.openHref(`/session/s1?${params}`); });
        await settle();
        await act(async () => { workspace.openHref(`/session/s1?${params}&details=file&path=README.md&fileOpenAs=preview`); });
        await settle();
        expect(workspace.state.tabs[workspace.state.groups[workspace.state.focusedGroupId].activeTabId]?.target).toMatchObject({
            kind: 'session', params: { details: 'file', path: 'README.md' },
        });
        await act(async () => { setViewportWidth(390); });
        await settle();
        const filesHref = `/session/s1/files?${params}`;
        await screen.update(<></>);
        route.href = filesHref;
        route.params = { id: 's1', ...Object.fromEntries(params) };
        window.history.replaceState(window.history.state, '', filesHref);
        await screen.update(fixture.wrap(page));
        await settle();
        await vi.waitFor(() => {
            expect(window.location.pathname).toBe('/session/s1');
            expect(new URL(window.location.href).searchParams.get('mobileSurface')).toBe('browse');
            expect(isPresented(screen.findAllByTestId('session-cockpit-scene:browse'))).toBe(true);
            expect(isPresented(screen.findAllByTestId('file-details-header'))).toBe(false);
        });
        return;
    }

    await settle();
    const params = new URLSearchParams({ serverId: fixture.home.id });
    if (fromBoard) {
        await act(async () => { workspace.openHref(boardHref); });
        await settle();
        expect(window.location.pathname).toBe(boardHref);
        await act(async () => { await openSearchResult(); });
        await settle();
        expect(window.location.pathname).toBe('/session/s1');
        expect(new URL(window.location.href).searchParams.get('mobileSurface')).toBeNull();
        await vi.waitFor(() => expect(isPresented(screen.findAllHostsByTestId(`session-cockpit-scene:${retainedSurface}`))).toBe(true));
        if (entry === 'board-explicit-files') {
            await openFiles();
            await screen.pressByTestIdAsync('session-header-back');
            await settle();
            expect(window.location.pathname).toBe('/session/s1');
            expect(new URL(window.location.href).searchParams.get('mobileSurface')).toBe('chat');
            expect(isPresented(screen.findAllHostsByTestId('session-cockpit-scene:chat'))).toBe(true);
        }
        await screen.pressByTestIdAsync('session-header-back');
        await settle();
        expect(window.location.pathname).toBe(boardHref);
        expect(route.back).not.toHaveBeenCalled();
        return;
    }
    await act(async () => { workspace.openHref(`/session/s1?${params}`); });
    await settle();
    if (resizeDraft) {
        const paneTab = workspace.state.groups[workspace.state.focusedGroupId].activeTabId;
        const addresses = {
            file: (path: string) => `/session/s1?details=file&path=${path}&fileOpenAs=preview`,
            restore: (path: string) => `/session/s1?details=file&path=${path}&fileView=edit`,
        };
        const { paneUiState } = await import('@/sync/domains/state/filePaneUiState');
        const priorPanes = addressFileDraft ? paneUiState.readAll() : null;
        if (priorPanes) onTestFinished(() => replacePersistentUiStateForTest(paneUiState, priorPanes));
        let windowView: React.ReactNode = null;
        const loadAddress = async (href: string) => {
            await act(async () => { browser.window.dispatchEvent(new Event('pagehide')); });
            await screen.update(<></>);
            route.href = href;
            route.params = { id: 's1', ...Object.fromEntries(new URL(href, window.location.origin).searchParams) };
            window.history.replaceState(null, '', href);
            await screen.update(fixture.wrap(<>{page}{windowView}</>));
            await settle();
        };
        if (addressFileDraft) await loadAddress(addresses.file(filePath));
        else await act(async () => { workspace.openHref(`/session/s1?${params}&details=file&path=${filePath}&fileOpenAs=preview`); });
        await settle();
        const { FilePageHeader } = await import('@/components/workspaces/files/file/FilePageHeader');
        const fileHeaders = () => screen.findAllByType(FilePageHeader).filter(header => isPresented([header]));
        await vi.waitFor(() => expect(fileHeaders()).toHaveLength(1));
        const { getActiveUnsavedChangesGuard, runUnsavedChangesGuard } = await import('@/utils/navigation/runGuardedNavigation');
        const { Modal } = await import('@/modal');
        const { StatusPill } = await import('@/components/ui/status/StatusPill');
        const { FileEditorPanel, FileMarkdownEditorPanel } = await import('@/components/workspaces/files/file/editor/FileEditorPanel');
        const { MonacoFallbackSurface } = await import('@/components/ui/code/editor/surfaces/MonacoFallbackSurface.web');
        const edit = () => fileHeaders().find(header => header.props.fileName === fileName)?.props.edit;
        const editor = () => screen.findAllByType(addressFileDraft ? FileMarkdownEditorPanel : FileEditorPanel).find(node => isPresented([node]));
        const typeDraft = async (value: string) => {
            const field = () => screen.findAllByType(MonacoFallbackSurface).find(node => isPresented([node]));
            await vi.waitFor(() => expect(field(), JSON.stringify({ editor: !!editor(), action: edit()?.kind, width: viewport.width })).toBeDefined());
            await act(async () => { field()!.props.onChangeText(value); });
        };
        const expectDraft = async (value: string) => {
            await vi.waitFor(() => {
                expect(editor()?.props.editorRef.current?.getValue()).toBe(value);
                const unsaved = screen.findAllByType(StatusPill).filter(pill => pill.props.testID === 'file-editor-status-pill'
                    && pill.props.label === t('files.editing.statusUnsaved'));
                expect(isPresented(unsaved), `Unsaved status at ${viewport.width}px`).toBe(true);
                expect(getActiveUnsavedChangesGuard()?.isDirtyRef.current).toBe(true);
            });
        };
        await vi.waitFor(() => expect(edit()?.kind).toBe('edit'));
        if (windowFileDraft) {
            const { WorkspaceFileDetailsView } = await import('@/components/workspaces/files/details/WorkspaceFileDetailsView');
            const { PaneTabDestination } = await import('@/components/appShell/panes/PaneTabDestination');
            const scopedFile = screen.findAllByType(WorkspaceFileDetailsView).find(node => isPresented([node]));
            expect(scopedFile?.props.filePath).toBe(filePath);
            const scopeId = scopedFile?.props.scopeId;
            if (!scopeId) throw new Error('Expected the addressed file pane');
            windowView = <div aria-hidden><PaneTabDestination address={{ kind: 'paneTab', scopeId, tabKey: `file:${filePath}`,
                serverId: fixture.home.id, accountId: 'alice', layoutId: 'separate-window' }} /></div>;
            await screen.update(fixture.wrap(<>{page}{windowView}</>));
            await settle();
            await vi.waitFor(() => expect(screen.findAllByType(WorkspaceFileDetailsView)
                .filter(node => node.props.filePath === filePath && node.props.scopeId === scopeId)).toHaveLength(2));
            expect(screen.findAllByType(FileMarkdownEditorPanel)).toHaveLength(0);
        }
        await act(async () => { const action = edit(); if (action?.kind === 'edit') action.onPress(); });
        const wideDraft = 'An unsaved note from the wide editor';
        await typeDraft('First wide edit');
        await typeDraft(wideDraft);
        await expectDraft(wideDraft);

        if (retainedFileDraft) {
            const expectRetainedWords = async (after: string) => {
                await vi.waitFor(() => {
                    expect(editor()?.props.editorRef.current?.getValue(), after).toBe(wideDraft);
                    expect(getActiveUnsavedChangesGuard()?.isDirtyRef.current, after).toBe(true);
                });
            };
            const { invokeWorkspaceAction } = await import('@/components/appShell/workspace/workspaceActionRuntime');
            const { DetailsTabStrip } = await import('@/components/appShell/panes/details/workspace/DetailsTabStrip');
            const tabId = workspace.state.groups[workspace.state.focusedGroupId].activeTabId;
            const target = { kind: 'session' as const, sessionId: 's1', serverId: fixture.home.id };
            const secondFile = 'note-b.txt';
            const prompt = vi.mocked(Modal.alert);
            prompt.mockClear();
            let opened: ReturnType<typeof invokeWorkspaceAction> | undefined;
            await act(async () => {
                opened = invokeWorkspaceAction({ actionId: 'workspace.tabs.open', input: {
                    file: { target, path: secondFile }, mode: 'preview',
                } });
            });
            await vi.waitFor(() => expect(
                prompt.mock.calls.length > 0 || new URL(window.location.href).searchParams.get('path') === secondFile,
            ).toBe(true));
            expect(prompt).not.toHaveBeenCalled();
            expect(await opened).toEqual({ ok: true });
            await settle();
            await vi.waitFor(() => {
                expect(fileHeaders().map(header => header.props.fileName)).toContain(secondFile);
                const strip = screen.findAllByType(DetailsTabStrip).find(node => isPresented([node]));
                expect(strip?.props.group.tabKeys).toEqual([`file:${filePath}`, `file:${secondFile}`]);
                expect(strip?.props.group.tabs.find((tab: { key: string }) => tab.key === `file:${filePath}`)?.isPinned).toBe(true);
            });

            await act(async () => workspace.back());
            await settle();
            await vi.waitFor(() => expect(new URL(window.location.href).searchParams.get('path')).toBe(filePath));
            await expectRetainedWords('returning to the first file');
            expect(prompt).not.toHaveBeenCalled();

            await act(async () => workspace.navigationForTab(tabId).push(`/session/s1?serverId=${fixture.home.id}&details=commit&sha=abc1234`));
            await vi.waitFor(() => expect(
                prompt.mock.calls.length > 0 || new URL(window.location.href).searchParams.get('details') === 'commit',
            ).toBe(true));
            expect(prompt).not.toHaveBeenCalled();
            await settle();
            await act(async () => workspace.back());
            await settle();
            await vi.waitFor(() => expect(new URL(window.location.href).searchParams.get('path')).toBe(filePath));
            await expectRetainedWords('returning from a commit');

            await act(async () => workspace.navigationForTab(tabId).push(`/session/s2?${params}`));
            await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce());
            expect(workspace.state.tabs[tabId]?.target.params.id).toBe('s1');
            const keepEditing = () => act(async () => { prompt.mock.calls[0][2]?.find(button => button.style === 'cancel')?.onPress?.(); });
            await keepEditing();
            await expectRetainedWords('keeping the draft in its Session');
            return;
        }

        if (windowFileDraft) {
            const owner = () => Object.values(paneUiState.readAll()).find(pane => pane.details.tabState[`file:${filePath}`]);
            const draft = () => owner()?.details.tabState[`file:${filePath}`];
            await act(async () => { browser.window.dispatchEvent(new Event('pagehide')); });
            expect(draft(), 'the clean window must leave the edited draft available after pagehide').toMatchObject({ editorText: wideDraft });
            windowView = null;
            await loadAddress(addresses.restore(filePath));
            await expectDraft(wideDraft);

            const prompt = vi.mocked(Modal.alert);
            prompt.mockClear();
            const navigate = vi.fn();
            const guard = getActiveUnsavedChangesGuard();
            if (!guard) throw new Error('Expected the restored draft to guard departure');
            let departure!: ReturnType<typeof runUnsavedChangesGuard>;
            await act(async () => { departure = runUnsavedChangesGuard(guard, navigate); });
            await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce());
            await act(async () => { prompt.mock.calls[0][2]?.find(button => button.style === 'destructive')?.onPress?.(); });
            expect(await departure).toBe(true);
            expect(navigate).toHaveBeenCalledOnce();
            expect(draft()).not.toMatchObject({ isEditingFile: true });
            await loadAddress(addresses.file('README.md'));
            await loadAddress(addresses.restore(filePath));
            await vi.waitFor(() => expect(editor()?.props.editorRef.current?.getValue()).toBe('Session note contents'));
            return;
        }

        await act(async () => { setViewportWidth(390); });
        await settle();
        await expectDraft(wideDraft);
        if (fromResizedPane) {
            expect(workspace.state.tabs[paneTab]?.target).toMatchObject({ kind: 'session', params: { details: 'file', path: filePath } });
            await screen.pressByTestIdAsync('session-cockpit-tab-git');
            await settle();
            await vi.waitFor(() => expect(screen.findHostByTestId('session-rightpanel-git-open-review')).not.toBeNull());
            await screen.pressByTestIdAsync('session-rightpanel-git-open-review');
            await settle();
            await vi.waitFor(() => expect(new URL(window.location.href).searchParams.get('details')).toBe('scmReview'));
            const reviewHref = window.location.href;
            const row = `scm-change-row-${toTestIdSafeValue(reviewPath)}`;
            await vi.waitFor(() => expect(screen.findHostByTestId(row)).not.toBeNull());
            const { DiffFileActionsMenu } = await import('@/components/ui/code/diff/DiffFileActionsMenu');
            const menu = () => screen.findAllByType(DiffFileActionsMenu).find(node => node.props.filePath === reviewPath);
            await vi.waitFor(() => expect(menu()?.props.onOpenFile).toBeTypeOf('function'));
            await act(async () => { menu()!.props.onOpenFile(); });
            await settle();
            await vi.waitFor(() => expect(new URL(window.location.href).searchParams.get('path')).toBe(filePath));
            expect(workspace.state.groups[workspace.state.focusedGroupId].activeTabId).toBe(paneTab);
            const { readActiveFileViewActionOwner } = await import('@/sync/ops/actions/scopeActionFamily');
            await vi.waitFor(() => expect(readActiveFileViewActionOwner()).toMatchObject({ mode: 'changes', changesScope: { kind: 'workingTree' } }));
            await screen.pressByTestIdAsync('session-header-back');
            await settle();
            expect(window.location.href).toBe(reviewHref);
            expect(workspace.state.tabs[paneTab]?.target.kind).toBe('session');
            await act(async () => { workspace.activateTab(workspace.state.focusedGroupId, paneTab); });
            await settle();
            if (!editor()) await act(async () => { const action = edit(); if (action?.kind === 'edit') action.onPress(); });
            await expectDraft(wideDraft);
            return;
        }
        const phoneDraft = 'A second unsaved edit from the phone layout';
        await typeDraft('First narrow edit');
        await typeDraft(phoneDraft);
        await expectDraft(phoneDraft);

        await act(async () => { setViewportWidth(1440); });
        await settle();
        await expectDraft(phoneDraft);

        if (addressFileDraft) {
            const prompt = vi.mocked(Modal.alert);
            prompt.mockClear();
            const drafts = () => Object.entries(paneUiState.readAll()).flatMap(([scopeId, pane]) => {
                const state = pane.details.tabState[`file:${filePath}`];
                return state && typeof state === 'object' && 'editorText' in state ? [[scopeId, state.editorText]] : [];
            });
            await act(async () => { browser.window.dispatchEvent(new Event('pagehide')); });
            const saved = drafts();
            expect(saved).toEqual([[expect.any(String), phoneDraft]]);
            for (const otherFile of ['README.md', 'editable.txt']) {
                await loadAddress(addresses.file(otherFile));
                await vi.waitFor(() => expect(fileHeaders().map(header => header.props.fileName)).toContain(otherFile));
                expect(drafts(), otherFile).toEqual(saved);
            }
            await loadAddress(addresses.restore(filePath));
            await expectDraft(phoneDraft);
            expect(prompt).not.toHaveBeenCalled();
            return;
        }

        const navigate = vi.fn();
        const guard = getActiveUnsavedChangesGuard()!;
        const prompt = vi.mocked(Modal.alert);
        prompt.mockClear();
        let departure!: ReturnType<typeof runUnsavedChangesGuard>;
        await act(async () => { departure = runUnsavedChangesGuard(guard, navigate); });
        await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce());
        await act(async () => { prompt.mock.calls[0][2]?.find(button => button.style === 'cancel')?.onPress?.(); });
        expect(await departure).toBe(false);
        expect(navigate).not.toHaveBeenCalled();
        await expectDraft(phoneDraft);
        return;
    }
    if (resize) {
        const href = (path: string) => `/session/s1/details?${params}&details=file&path=${path}&view=changes`;
        await act(async () => { workspace.openHref(href('note-a.txt'), { mode: 'newTab' }); });
        await settle();
        const leftGroupId = workspace.state.focusedGroupId;
        const alphaTabId = workspace.state.groups[leftGroupId].activeTabId;
        await act(async () => { workspace.openHref(href('note-b.txt'), { mode: 'newTab' }); });
        await settle();
        const betaTabId = workspace.state.groups[leftGroupId].activeTabId;
        const { createWorkspaceSplit } = await import('@/components/appShell/workspace/workspaceSplit');
        const split = createWorkspaceSplit(workspace.state, {
            groupId: leftGroupId, tabId: betaTabId, direction: 'right',
            availableSizePx: 1100, minimumExistingSizePx: 320, createId: () => 'notes-right',
        });
        if (!split) throw new Error('Expected the workspace to admit both file groups');
        await act(async () => {
            workspace.dispatch(split);
            workspace.activateTab(leftGroupId, alphaTabId);
            workspace.activateTab('notes-right', betaTabId);
        });
        await settle();
        const presented = (testId: string) => screen.findAllHostsByTestId(testId).filter(host => isPresented([host]));
        const { FilePageHeader } = await import('@/components/workspaces/files/file/FilePageHeader');
        const fileHeaders = () => screen.findAllByType(FilePageHeader).filter(header => isPresented([header]));
        const views = () => fileHeaders().map(({ props }) => [props.fileName, props.displayMode]).sort();
        await vi.waitFor(() => {
            expect(views()).toEqual([['note-a.txt', 'diff'], ['note-b.txt', 'diff']]);
        });
        await act(async () => {
            for (const header of fileHeaders()) invokeTestInstanceHandler(header, 'onDisplayMode', 'file');
        });
        await vi.waitFor(() => {
            expect(views()).toEqual([['note-a.txt', 'file'], ['note-b.txt', 'file']]);
            expect(presented('file-details-scroll')).toHaveLength(2);
        });
        await act(async () => { setViewportWidth(390); });
        await settle();
        expect(workspace.state.groups[workspace.state.focusedGroupId].activeTabId).toBe(betaTabId);
        const { SessionFileDetailsViewForPanel } = await import('@/components/sessions/panes/SessionDetailsPanelDetailViews');
        const phoneDetails = () => ({
            files: screen.findAllByType(SessionFileDetailsViewForPanel).map(({ props }) => ({
                file: props.filePath, active: props.active,
            })),
            visible: screen.tree.findAll(node => typeof node.type === 'string' && typeof node.props.testID === 'string'
                && /file|details|empty/.test(node.props.testID) && isPresented([node])).map(node => node.props.testID),
        });
        await vi.waitFor(() => {
            expect(views()).toEqual([['note-b.txt', 'file']]);
            expect(presented('file-details-scroll'), JSON.stringify(phoneDetails())).toHaveLength(1);
        });
        await act(async () => { setViewportWidth(1440); });
        await settle();
        expect(workspace.state.groups[leftGroupId].activeTabId).toBe(alphaTabId);
        expect(workspace.state.groups['notes-right'].activeTabId).toBe(betaTabId);
        await vi.waitFor(() => {
            expect(views()).toEqual([['note-a.txt', 'file'], ['note-b.txt', 'file']]);
            expect(presented('file-details-scroll')).toHaveLength(2);
        });
        return;
    }
    await vi.waitFor(() => expect(isPresented(screen.findAllHostsByTestId('session-cockpit-scene:chat'))).toBe(true));

    const openChatFiles = async (entries: readonly (readonly [string, 'app' | 'browser'])[]) => {
        const { MarkdownView } = await import('@/components/markdown/MarkdownView');
        for (const [path, back] of entries) {
            const linkMessage = () => screen.findAllByType(MarkdownView).find(node => node.props.markdown?.includes('[Note A]'));
            await vi.waitFor(() => expect(linkMessage()).toBeDefined());
            await act(async () => { linkMessage()!.props.onLinkPress(`./${path}`); });
            await settle();
            expect(window.location.pathname).toBe('/session/s1/details');
            expect(new URL(window.location.href).searchParams.get('path')).toBe(path);
            const fileBody = entry === 'chat-reopen' ? 'file-details-scroll' : 'file-details-header';
            await vi.waitFor(() => expect(isPresented(screen.findAllHostsByTestId(fileBody))).toBe(true));
            if (back === 'app') await screen.pressByTestIdAsync('session-header-back');
            else await act(async () => browser.window.history.back());
            await settle();
            await vi.waitFor(() => {
                expect(window.location.pathname).toBe('/session/s1');
                expect(isPresented(screen.findAllHostsByTestId('session-cockpit-scene:chat'))).toBe(true);
                if (entry === 'chat-file') expect(new URL(window.location.href).searchParams.get('mobileSurface')).toBe('chat');
                expect(isPresented(screen.findAllHostsByTestId(fileRowTestId))).toBe(false);
            });
        }
    };
    if (entry === 'chat-reopen') {
        const beta = 'notes/note-b.txt';
        await openChatFiles([[filePath, 'browser'], [beta, 'app'], [filePath, 'app'], [beta, 'browser']]);
        const { MarkdownView } = await import('@/components/markdown/MarkdownView');
        const linkMessage = () => screen.findAllByType(MarkdownView).find(node => node.props.markdown?.includes('[Note A]'));
        await vi.waitFor(() => expect(linkMessage()).toBeDefined());
        await act(async () => { linkMessage()!.props.onLinkPress(`./${beta}`); });
        await settle();
        const fileHref = window.location.href;
        expect(new URL(fileHref).searchParams.get('path')).toBe(beta);

        await screen.update(<></>);
        route.href = `${new URL(fileHref).pathname}${new URL(fileHref).search}`;
        route.params = { id: 's1', ...Object.fromEntries(new URL(fileHref).searchParams) };
        await screen.update(fixture.wrap(page));
        await settle();

        expect(window.location.href).toBe(fileHref);
        await vi.waitFor(() => expect(isPresented(screen.findAllHostsByTestId('file-details-scroll'))).toBe(true));

        // Browser Back after reload must use the earlier Session address even though device state still has the file.
        await act(async () => browser.window.history.back());
        await settle();
        const sessionUrl = new URL(window.location.href);
        expect(sessionUrl.pathname).toBe('/session/s1');
        expect(sessionUrl.searchParams.get('details')).toBeNull();
        expect(sessionUrl.searchParams.get('mobileSurface')).toBeNull();
        const expectChat = () => {
            expect(isPresented(screen.findAllHostsByTestId('session-cockpit-scene:chat'))).toBe(true);
            expect(isPresented(screen.findAllHostsByTestId('pane-details-empty-state'))).toBe(false);
        };
        await vi.waitFor(expectChat);

        await screen.update(<></>);
        route.href = sessionUrl.pathname + sessionUrl.search;
        route.params = { id: 's1', ...Object.fromEntries(sessionUrl.searchParams) };
        await screen.update(fixture.wrap(page));
        await settle();
        await vi.waitFor(expectChat);
        return;
    }

    if (entry === 'stash') {
        await screen.pressByTestIdAsync('session-cockpit-tab-git');
        await settle();
        await vi.waitFor(() => expect(screen.findHostByTestId('git-kept-aside-notice.secondaryAction')).not.toBeNull());
        await screen.pressByTestIdAsync('git-kept-aside-notice.secondaryAction');
        await settle();
        await vi.waitFor(() => expect(screen.findHostByTestId('diff-files-open:README.md::0')).not.toBeNull());
        await screen.pressByTestIdAsync('diff-files-open:README.md::0');
        await settle();
        expect(new URL(window.location.href).searchParams.get('path')).toBe('README.md');
        await screen.pressByTestIdAsync('session-header-back');
        await settle();
        expect(new URL(window.location.href).searchParams.get('details')).toBe('scmStash');
        expect(screen.findHostByTestId('diff-files-open:README.md::0')).not.toBeNull();
        await screen.pressByTestIdAsync('session-header-back');
        await settle();
        expect(new URL(window.location.href).searchParams.get('mobileSurface')).toBe('git');
        return;
    }

    await openFiles();

    if (entry === 'blame' || entry === 'blame-turn' || entry === 'blame-unavailable') {
        const openFileMenu = async () => {
            const row = screen.findAllHostsByTestId(fileRowTestId).find(host => typeof host.props.onLongPress === 'function');
            if (!row) throw new Error('Expected the Files row to handle a long press');
            await act(async () => { invokeTestInstanceHandler(row, 'onLongPress'); });
            await settle();
            expect(screen.findHostByTestId('repository-tree-menuitem-copy-path')).not.toBeNull();
        };
        if (entry === 'blame-unavailable') {
            await openFileMenu();
            expect(screen.findHostByTestId('repository-tree-menuitem-openWithBlame')).toBeNull();
            return;
        }

        const { readActiveFileViewActionOwner } = await import('@/sync/ops/actions/scopeActionFamily');
        const openWithBlame = async (visit: string) => {
            await openFileMenu();
            expect(screen.findHostByTestId('repository-tree-menuitem-openWithBlame')).not.toBeNull();
            await screen.pressByTestIdAsync('repository-tree-menuitem-openWithBlame');
            await settle();
            await vi.waitFor(() => expect(readActiveFileViewActionOwner(), visit).toMatchObject({ blame: true, blameAvailable: true }));
            expect(new URL(window.location.href).searchParams.get('path')).toBe(filePath);
        };
        if (entry === 'blame-turn') {
            const { buildSessionDetailsHref } = await import('@/components/sessions/panes/url/sessionPaneUrlState');
            await act(async () => { workspace.openHref(buildSessionDetailsHref({
                sessionId: 's1', serverId: fixture.home.id,
                details: { kind: 'file', path: filePath, openAs: 'preview', view: 'changes',
                    changes: { kind: 'turnCheckpoint', turnId } },
            }), { retainSourceTab: true }); });
            expect(new URL(window.location.href).pathname).toBe('/session/s1/details');
            await settle();
            await vi.waitFor(() => expect(readActiveFileViewActionOwner()).toMatchObject({
                mode: 'changes', changesScope: { kind: 'turn', turnId },
            }));
        } else {
            await openWithBlame('first open');
        }
        const fileTabId = workspace.state.groups[workspace.state.focusedGroupId].activeTabId;
        await act(async () => { await readActiveFileViewActionOwner()?.set({ blame: false }); });
        await vi.waitFor(() => expect(readActiveFileViewActionOwner()?.blame).toBe(false));
        await screen.pressByTestIdAsync('session-cockpit-tab-chat');
        await settle();
        await openFiles();
        if (entry === 'blame-turn') {
            expect(workspace.state.tabs[fileTabId]?.target).toMatchObject({
                kind: 'sessionDetails', params: { details: 'file', comparison: 'turnCheckpoint', turnId },
            });
        }
        await openWithBlame('reopen in the retained tab');
        expect(workspace.state.groups[workspace.state.focusedGroupId].activeTabId).toBe(fileTabId);
        return;
    }

    if (entry !== 'clean') {
        await screen.pressByTestIdAsync(fileRowTestId);
        await settle();
        const fileUrl = new URL(window.location.href);
        expect(fileUrl.pathname).toBe('/session/s1/details');
        expect(fileUrl.searchParams.get('path')).toBe(filePath);
        await vi.waitFor(() => expect(isPresented(screen.findAllHostsByTestId('file-details-header'))).toBe(true));

        if (phoneDraft) {
            const { FilePageHeader } = await import('@/components/workspaces/files/file/FilePageHeader');
            const { MonacoFallbackSurface } = await import('@/components/ui/code/editor/surfaces/MonacoFallbackSurface.web');
            const { FileEditorPanel } = await import('@/components/workspaces/files/file/editor/FileEditorPanel');
            const activeTab = () => workspace.state.tabs[workspace.state.groups[workspace.state.focusedGroupId].activeTabId];
            const originalFileTab = activeTab();
            expect(originalFileTab.target.kind).toBe('sessionDetails');
            const header = () => screen.findAllByType(FilePageHeader).find(node => isPresented([node]));
            const field = () => screen.findAllByType(MonacoFallbackSurface).find(node => isPresented([node]));
            const editor = () => screen.findAllByType(FileEditorPanel).find(node => isPresented([node]));
            const edit = async () => {
                await vi.waitFor(() => expect(header()?.props.edit?.kind).toBe('edit'));
                await act(async () => { header()!.props.edit.onPress(); });
                await settle();
            };
            await edit();
            await vi.waitFor(() => expect(field()).toBeDefined());
            const unsaved = 'Unsaved in the phone Files editor\nSecond line';
            await act(async () => { field()!.props.onChangeText(unsaved); });
            await vi.waitFor(() => expect(editor()?.props.editorRef.current?.getValue()).toBe(unsaved));

            if (reviewComparison) {
                await screen.pressByTestIdAsync('session-cockpit-tab-git');
                await settle();
                const { buildSessionDetailsHref } = await import('@/components/sessions/panes/url/sessionPaneUrlState');
                await act(async () => { workspace.openHref(buildSessionDetailsHref({
                    sessionId: 's1', serverId: fixture.home.id, details: { kind: 'scmReview', comparison: reviewComparison, view: 'files' },
                })); });
                await settle();
                await vi.waitFor(() => expect(new URL(window.location.href).searchParams.get('comparison'), window.location.href).toBe(reviewComparison.kind));
            } else if (fromReview) {
                await screen.pressByTestIdAsync('session-cockpit-tab-git');
                await settle();
                await vi.waitFor(() => expect(screen.findHostByTestId('session-rightpanel-git-open-review')).not.toBeNull());
                await screen.pressByTestIdAsync('session-rightpanel-git-open-review');
                await settle();
                await vi.waitFor(() => expect(new URL(window.location.href).searchParams.get('details')).toBe('scmReview'));
            } else {
                await screen.pressByTestIdAsync('session-cockpit-tab-chat');
                await settle();
                await vi.waitFor(() => expect(isPresented(screen.findAllHostsByTestId('session-cockpit-scene:chat'))).toBe(true));
            }
            const origin = activeTab();
            const originHref = window.location.href;

            if (reviewComparison) {
                const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
                const picker = () => screen.findAllByType(DropdownMenu)
                    .find(node => node.props.testID === 'scm-comparison-file-picker' && isPresented([node]));
                await vi.waitFor(async () => {
                    await settle();
                    expect(picker()?.props.itemSource?.indexById.has(reviewPath)).toBe(true);
                });
                await act(async () => { picker()!.props.onSelect(reviewPath); });
            } else if (fromReview) {
                const safePath = toTestIdSafeValue(reviewPath);
                const row = `scm-change-row-${safePath}`;
                await vi.waitFor(() => expect(screen.findHostByTestId(row)).not.toBeNull());
                if (entry === 'review-root-draft') {
                    const { DiffFileActionsMenu } = await import('@/components/ui/code/diff/DiffFileActionsMenu');
                    const menu = () => screen.findAllByType(DiffFileActionsMenu).find(node => node.props.filePath === reviewPath);
                    await vi.waitFor(() => expect(menu()?.props.onOpenFile).toBeTypeOf('function'));
                    await act(async () => { menu()!.props.onOpenFile(); });
                } else {
                    await screen.pressByTestIdAsync(row);
                    const menu = `diff-file-menu:${reviewPath}`;
                    await vi.waitFor(() => expect(isPresented(screen.findAllHostsByTestId(menu))).toBe(true));
                    await screen.pressByTestIdAsync(menu);
                    await settle();
                    await screen.pressByTestIdAsync('diff-file-open');
                }
            } else {
                const { MarkdownView } = await import('@/components/markdown/MarkdownView');
                const message = () => screen.findAllByType(MarkdownView).find(node => node.props.markdown?.includes('[Draft file]'));
                await vi.waitFor(() => expect(message()).toBeDefined());
                await act(async () => { message()!.props.onLinkPress(`./${filePath}:2`); });
            }
            await settle();
            const address = () => new URL(window.location.href).searchParams;
            await vi.waitFor(() => expect(address().get('path')).toBe(fromReview ? reviewPath : filePath));
            expect(activeTab().id).toBe(originalFileTab.id);
            if (fromReview) {
                expect(address().get('fileView')).toBe('changes');
                expect(address().get('comparison')).toBe(reviewComparison?.kind ?? 'workingTree');
            }
            if (fromChatWithDraft) expect(address().get('startLine')).toBe('2');
            const { readActiveFileViewActionOwner } = await import('@/sync/ops/actions/scopeActionFamily');
            await vi.waitFor(() => expect(readActiveFileViewActionOwner()?.mode).toBe(fromReview ? 'changes' : 'view'));
            if (reviewComparison) {
                const scope = reviewComparison.kind === 'turnCheckpoint' ? { kind: 'turn', turnId } : { kind: 'session' };
                await vi.waitFor(() => expect(readActiveFileViewActionOwner()?.changesScope).toEqual(scope));
            }
            await screen.pressByTestIdAsync('session-header-back');
            await settle();
            expect(activeTab().id).toBe(origin.id);
            expect(window.location.href).toBe(originHref);
            await act(async () => { workspace.activateTab(workspace.state.focusedGroupId, originalFileTab.id); });
            await settle();
            if (!editor()) await edit();
            await vi.waitFor(() => expect(editor()?.props.editorRef.current?.getValue()).toBe(unsaved));
            return;
        }

        if (entry === 'message-link') {
            // Files is the page this Session showed last; the link names a message, so the chat opens.
            for (const jumpSeq of ['7', '8']) {
                await act(async () => { workspace.openHref(`/session/s1?serverId=${fixture.home.id}&jumpSeq=${jumpSeq}`); });
                await settle();
                await vi.waitFor(() => expect(isPresented(screen.findAllHostsByTestId('session-cockpit-scene:chat'))).toBe(true));
                expect(isPresented(screen.findAllHostsByTestId(fileRowTestId))).toBe(false);
                if (jumpSeq === '7') await openFiles();
            }
            return;
        }

        if (entry === 'file-chat-file') {
            // The file's tab stays in the strip while the chat is read; opening the file again shows the file.
            for (let visit = 0; visit < 2; visit++) {
                await screen.pressByTestIdAsync('session-cockpit-tab-chat');
                await settle();
                await vi.waitFor(() => expect(isPresented(screen.findAllHostsByTestId('session-cockpit-scene:chat'))).toBe(true));
                await openFiles();
                await screen.pressByTestIdAsync(fileRowTestId);
                await settle();
                expect(window.location.pathname).toBe('/session/s1/details');
                await vi.waitFor(() => expect(isPresented(screen.findAllHostsByTestId('file-details-header'))).toBe(true));
                expect(isPresented(screen.findAllHostsByTestId('session-cockpit-scene:chat'))).toBe(false);
            }
            return;
        }

        if (entry === 'retained') {
            const fileTabId = workspace.state.groups[workspace.state.focusedGroupId].activeTabId;
            expect(workspace.state.tabs[fileTabId]?.target).toMatchObject({
                kind: 'sessionDetails', params: { path: fileName },
            });
            await act(async () => { workspace.openHref('/sessions', { section: true, mode: 'newTab' }); });
            await settle();
            expect(window.location.pathname).toBe('/sessions');
            await act(async () => { workspace.openHref(`/session/s1?${params}`); });
            await settle();
            expect(workspace.state.tabs[fileTabId]?.target).toMatchObject({
                kind: 'sessionDetails', params: { path: fileName },
            });
            await openFiles();
            await screen.pressByTestIdAsync(fileRowTestId);
            await settle();
            expect(workspace.state.groups[workspace.state.focusedGroupId].activeTabId).toBe(fileTabId);
            await vi.waitFor(() => expect(isPresented(screen.findAllHostsByTestId('file-details-header'))).toBe(true));
        }
        await screen.pressByTestIdAsync('session-header-back');
        await settle();
        expect(window.location.pathname).toBe('/session/s1');
        expect(new URL(window.location.href).searchParams.get('mobileSurface')).toBe('browse');
        expect(isPresented(screen.findAllHostsByTestId(fileRowTestId))).toBe(true);
    }

    // The app shell can defer its chrome while the retained Session is already interactive.
    if (fromChat) await act(async () => { setChromeMounted(false); });
    expect(screen.findAllHostsByTestId('session-header-back')).toHaveLength(1);
    await screen.pressByTestIdAsync('session-header-back');
    await settle();
    await vi.waitFor(() => expect(isPresented(screen.findAllHostsByTestId('session-cockpit-scene:chat'))).toBe(true));
    expect(new URL(window.location.href).searchParams.get('mobileSurface')).toBe('chat');

    if (fromChat) await openChatFiles([[filePath, 'app'], ['notes/note-b.txt', 'browser']]);

    await screen.pressByTestIdAsync('session-header-back');
    await settle();
    await vi.waitFor(() => expect(window.location.pathname).toBe('/sessions'));
    expect(route.back).not.toHaveBeenCalled();
});


it.each(['addressed-home', 'home-resolved-by-read', 'stack-addressed-home', 'stack-home-resolved-by-read'] as const)(
    'opens the addressed phone file when a cold Session read follows device pane restore (%s)',
    async entry => {
        const { Platform } = await import('react-native');
        const platform = Platform.OS;
        Object.assign(Platform, { OS: 'web' });
        onTestFinished(() => { Object.assign(Platform, { OS: platform }); });

        const { createPlainSessionByIdResponseFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { WorkspaceProvider } = await import('@/components/appShell/workspace/WorkspaceProvider');
        const { WorkspaceShell } = await import('@/components/appShell/workspace/WorkspaceShell');
        const { createWorkspaceState } = await import('@/components/appShell/workspace/workspaceState');
        const { serializeWorkspaceLayout, workspaceLayoutScopeKey } = await import('@/components/appShell/workspace/workspacePersistence');
        const { resolveCompactAppDestinations } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
        const { InboxSummaryProvider } = await import('@/hooks/inbox/useInboxSummary');
        const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
        const { SessionCockpitChromeRegistryProvider } = await import('./SessionCockpitChromeRegistry');
        const { MobileBottomChromeHost } = await import('@/components/navigation/mobile/chrome/MobileBottomChromeHost');
        const { createSessionPaneScopeId } = await import('@/components/sessions/panes/sessionPaneScopeId');
        const { buildActiveDetailsRouteParams, createSessionPaneDetailsTab } = await import('@/components/sessions/panes/url/sessionPaneUrlState');
        const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
        const { appPaneReduce, createAppPaneState } = await import('@/components/appShell/panes/model/appPaneReducer');
        const { serializePersistedPaneScope } = await import('@/components/appShell/panes/model/paneScopePersistence');
        const { paneUiState, workspaceLayoutsState } = await import('@/sync/domains/state/filePaneUiState');
        const { installBrowserRuntimeForTests } = await import('@/dev/testkit/harness/browserRuntimeHarness');
        const { createSessionReadBatchFetchBoundary } = await import('@/dev/testkit/harness/sessionReadBatchHttpBoundary');
        const readStarted = vi.fn();
        const releaseRead = createDeferred<void>();
        const sessionId = `cold-phone-file-${entry}`;
        const path = 'r24-untracked-keep.txt';
        const content = 'cold phone file content';
        let byId: ReturnType<typeof createPlainSessionByIdResponseFixture> | undefined;
        const fixture = await createSessionFilesViewFixture({
            sessionId,
            serverUrl: 'https://phone-intents.test',
            serverIdentityId: 'srv_phone_intents',
            rootPath: '/tmp/repo',
            settings: { mobileWorkspaceExperienceV1: 'cockpit' },
            rpc: request => {
                if (request.method === RPC_METHODS.DAEMON_FILESYSTEM_READ_FILE || request.method === RPC_METHODS.READ_FILE) {
                    return { success: true, content: Buffer.from(content).toString('base64') };
                }
                if (request.method === 'scm.status.snapshot') return { success: true, snapshot: fileViewSnapshot({ rootPath: '/tmp/repo' }) };
                return { success: true, exists: true, kind: 'file', sizeBytes: content.length };
            },
            request: createSessionReadBatchFetchBoundary(async url => {
                const pathname = new URL(String(url)).pathname;
                if (!byId) return null;
                if (pathname === `/v2/sessions/${sessionId}`) {
                    readStarted();
                    await releaseRead.promise;
                    return Response.json(byId);
                }
                if (pathname === `/v1/sessions/${sessionId}/turns`) {
                    return Response.json({ v: 1, sessionId, updatedAt: byId.session.updatedAt, turns: [] });
                }
                if (pathname.endsWith('/messages')) return Response.json({ messages: [], hasMore: false });
                return null;
            }),
        });
        onTestFinished(async () => { releaseRead.resolve(); await standardCleanup(); await fixture.dispose(); resetRouteParams(); });
        byId = createPlainSessionByIdResponseFixture(fixture.session);
        fixture.storage.getState().deleteSession(sessionId, fixture.scope.serverId);
        fixture.storage.setState({ isDataReady: true });

        const stack = entry.startsWith('stack-');
        const tabId = `device-${sessionId}`;
        const scopeId = createSessionPaneScopeId(sessionId, fixture.scope.serverId, stack ? null : tabId);
        const tab = createSessionPaneDetailsTab({ kind: 'file', path, view: 'view' }, { serverId: fixture.scope.serverId, sessionId });
        if (!tab) throw new Error('Expected the addressed file to build a pane tab');
        const savedTab = stack ? createSessionPaneDetailsTab({ kind: 'file', path: 'before.txt' })! : tab;
        let saved = appPaneReduce(createAppPaneState({ maxScopesInMemory: 12 }), {
            type: 'openDetailsTab', scopeId, tab: savedTab, openAs: 'pinned',
        });
        if (!stack) {
            saved = appPaneReduce(saved, { type: 'splitDetailsGroup', scopeId, axis: 'horizontal' });
            const emptyGroupId = Object.values(saved.scopes[scopeId].details.groupsById).find(group => group.tabKeys.length === 0)?.id;
            if (!emptyGroupId) throw new Error('Expected the saved Details split to contain an empty group');
            saved = appPaneReduce(saved, { type: 'focusDetailsGroup', scopeId, groupId: emptyGroupId });
            saved = appPaneReduce(saved, { type: 'setMaximizedDetailsGroup', scopeId, groupId: emptyGroupId });
        }
        const pathname = `/session/${sessionId}/details`;
        const params = { id: sessionId, ...buildActiveDetailsRouteParams([tab], tab.key), sourceSurface: 'browse' };
        const target = { kind: 'sessionDetails' as const, params: { ...params, serverId: fixture.home.id } };
        route.params = entry.endsWith('addressed-home') ? target.params : params;
        const query = new URLSearchParams(route.params);
        query.delete('id');
        route.href = `${pathname}?${query}`;
        const browser = await installBrowserRuntimeForTests({ url: `https://happier.test${route.href}` });
        onTestFinished(() => browser.restore());
        paneUiState.set(scopeId, serializePersistedPaneScope(saved.scopes[scopeId], { preserveDesktopVisibility: false }));
        const layoutKey = workspaceLayoutScopeKey({ serverId: fixture.scope.serverId, accountId: 'alice', windowId: 'main' });
        workspaceLayoutsState.set(layoutKey, serializeWorkspaceLayout(createWorkspaceState({ id: tabId, target, pinned: true, preview: false })));
        onTestFinished(() => { paneUiState.remove(scopeId); workspaceLayoutsState.remove(layoutKey); });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });

        let restored: ReturnType<typeof useAppPaneScope>['scopeState'] | undefined;
        function PaneProbe() {
            restored = useAppPaneScope(scopeId).scopeState;
            return null;
        }
        const { default: SessionDetailsRouteEntry } = await import('@/app/(app)/session/[id]/details');
        let workspace!: WorkspaceNavigationContextValue;
        const screen = await fixture.render(
            <InboxSummaryProvider><MainAppTabStateProvider><SessionCockpitChromeRegistryProvider>
                <PaneProbe />
                {stack ? <SessionDetailsRouteEntry /> : <WorkspaceProvider enabled={false} phone catalog={catalog}>{navigation => {
                    workspace = navigation;
                    return <><WorkspaceShell catalog={catalog} /><MobileBottomChromeHost /></>;
                }}</WorkspaceProvider>}
            </SessionCockpitChromeRegistryProvider></MainAppTabStateProvider></InboxSummaryProvider>,
        );
        await act(async () => {
            for (const host of screen.tree.findAll(node => typeof node.type === 'string' && typeof node.props.onLayout === 'function')) {
                invokeTestInstanceHandler(host, 'onLayout', { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 844 } } });
            }
        });
        await vi.waitFor(() => expect(readStarted).toHaveBeenCalled());
        expect(fixture.storage.getState().sessions[sessionId]).toBeUndefined();
        expect(screen.findHostByTestId('workspace-destination-body-loading-rows')).not.toBeNull();
        expect(restored?.details.isOpen).toBe(false);
        expect(restored?.details.groups?.flatMap(group => group.tabs)).toContainEqual(expect.objectContaining({ key: savedTab.key, isPinned: true }));
        expect(restored?.details).toMatchObject({ focusedGroupId: saved.scopes[scopeId].details.focusedGroupId,
            maximizedGroupId: saved.scopes[scopeId].details.maximizedGroupId });
        await act(async () => { releaseRead.resolve(); });

        await vi.waitFor(() => expect(fixture.storage.getState().sessions[sessionId]).toBeDefined());
        const focusedTab = () => workspace.state.tabs[workspace.state.groups[workspace.state.focusedGroupId].activeTabId];
        if (!stack) expect(focusedTab()).toMatchObject({ id: tabId, target: { kind: 'sessionDetails' } });
        await vi.waitFor(() => expect(screen.findHostByTestId('file-details-scroll')).not.toBeNull());
        const visible = restored?.details;
        expect(visible?.activeTabKey).toBe(tab.key);
        expect(visible?.groups?.flatMap(group => group.tabs)).toContainEqual(expect.objectContaining({ key: savedTab.key, isPinned: true }));
        if (!stack) expect(visible?.groups).toHaveLength(2);
        expect(window.location.pathname).toBe(pathname);
        expect(new URL(window.location.href).searchParams.get('path')).toBe(path);
        await vi.waitFor(() => {
            const paneLayout = JSON.stringify({
                focused: restored?.details.focusedGroupId,
                maximized: restored?.details.maximizedGroupId,
                groups: restored?.details.groups?.map(group => [group.id, group.activeTabKey]),
                filePresented: isPresented(screen.findAllHostsByTestId('file-details-scroll')),
            });
            expect(isPresented(screen.findAllHostsByTestId('file-details-scroll')), paneLayout).toBe(true);
            expect(isPresented(screen.findAllHostsByTestId('pane-details-empty-state')), paneLayout).toBe(false);
        });
    },
);
