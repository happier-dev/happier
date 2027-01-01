// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createToolCallMessageFixture, flushHookEffects, standardCleanup } from '@/dev/testkit';
import { createSessionFilesViewFixture, fileViewSnapshot, prepareSessionFilesViewTestkit, type FileViewRpcRequest } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { createSessionFileNativeTransferBoundary } from '@/components/sessions/files/sessionFileNativeTransferTestkit';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { getVitestNodeBuiltin } from '@/dev/vitestNodeBuiltins';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { ScmWorkingEntrySchema } from '@happier-dev/protocol/scm/workingSnapshot';
import { ScmComparisonSchema, type ScmComparison } from '@happier-dev/protocol/scm';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { clearMachineRequestReachabilityForMachine } from '@/sync/domains/machines/reachability/machineReachability';
import { buildWorkspaceCacheKey } from '@/sync/domains/workspaces/workspaceScope';
import { resolveHref } from 'expo-router/build/link/href';
import type { DestinationNavigation } from '@/components/appShell/workspace/destinationInstanceContext';

const clipboard = vi.hoisted(() => ({ setStringAsync: vi.fn(async (_text: string) => true) }));
const viewport = vi.hoisted(() => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }));
vi.mock('expo-clipboard', () => clipboard);
vi.mock('@legendapp/list/react-native', async importOriginal => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({ original: await importOriginal<Record<string, unknown>>() }).module;
});

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const { createCapturingFlatListMock } = await import('@/dev/testkit/mocks/virtualizedList');
    // The host renderer has no measured RN list viewport; real File code rows still render.
    return createReactNativeWebMock({ ...createCapturingFlatListMock({ renderItems: true }).module,
        Dimensions: { get: () => viewport } });
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});
// The packaged native TipTap runtime asset is a Metro/Expo bundler boundary.
vi.mock('@/components/ui/markdown/editor/bridge/tiptapWebViewBundle.generated', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/components/ui/markdown/editor/bridge/tiptapWebViewBundle.generated')>()),
    requireTiptapWebViewBundleAsset: () => 'tiptap-native-test-asset',
}));
vi.mock('expo-asset', async (importOriginal) => {
    const actual = await importOriginal<typeof import('expo-asset')>();
    return {
        ...actual,
        Asset: Object.assign(Object.create(actual.Asset), {
            fromModule: (asset: unknown) => (
                asset === 'tiptap-native-test-asset'
                    ? { localUri: 'file:///app/assets/tiptap-native-test-asset', downloadAsync: async () => {} }
                    : actual.Asset.fromModule(asset as Parameters<typeof actual.Asset.fromModule>[0])
            ),
        }),
    };
});

const filePath = 'src/retry.ts';
const svg = 'export const attempts = 3;\nexport function retryLabel(): string { return `Retry ${attempts}`; }\n';
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>>;
let transfer: ReturnType<typeof createSessionFileNativeTransferBoundary>;
let actionRequests: string[];
let readInputs: unknown[];
let scmDiff = '';
let workspaceRpc: ((request: FileViewRpcRequest) => unknown) | undefined;
let capturedComparison: ScmComparison | null = null;
let portalBoundary: ReturnType<typeof installReactDomPortalBoundaryForTests>;
let restoreEngineLoader: () => void;
// Compile and load the real runtime graph during collection, as the other composed File tests do.
await prepareSessionFilesViewTestkit();
const { readScmSnapshotCounts } = await import('@/scm/refresh/scmEntriesDemand');
const { WorkspaceFileDetailsView } = await import('./WorkspaceFileDetailsView');
const { ModalProvider } = await import('@/modal');
const { SelectionToolbar } = await import('@/components/ui/code/selection/SelectionToolbar');
const { ReviewCommentInlineComposer } = await import('@/components/ui/code/reviewComments/ReviewCommentInlineComposer');
const { resolveCodeLineAnchor } = await import('@/components/ui/code/reviewComments/resolveCodeLineAnchor');
const { buildCodeLinesFromUnifiedDiff } = await import('@/components/ui/code/model/buildCodeLinesFromUnifiedDiff');
const { HunkContextMenu } = await import('@/components/ui/code/diff/hunks/HunkContextMenu');
const { DiffViewer } = await import('@/components/ui/code/diff/DiffViewer');
beforeEach(async () => {
    standardCleanup();
    const { File } = await import('expo-file-system');
    const runtime = new File('file:///app/assets/tiptap-native-test-asset');
    if (!runtime.exists) await runtime.write(new TextEncoder().encode('/* test tiptap runtime */'));
    const { loadTiptapWebViewRuntime } = await import('@/components/ui/markdown/editor/bridge/tiptapWebViewRuntime');
    await loadTiptapWebViewRuntime();
    const previousRequire = window.require;
    const previousMonaco = window.monaco;
    // The renderer cannot execute AMD assets. Model a genuinely pending engine,
    // rather than depending on a prior fixture's loader timeout or failed script.
    window.monaco = undefined;
    window.require = Object.assign((_dependencies: unknown) => {}, { config: () => {} });
    restoreEngineLoader = () => { window.require = previousRequire; window.monaco = previousMonaco; };
    viewport.width = 1440;
    clipboard.setStringAsync.mockClear();
    // jsdom supplies the web modal DOM; Node supplies real, fetchable Blob URLs.
    vi.stubGlobal('Blob', getVitestNodeBuiltin<typeof import('node:buffer')>('node:buffer').Blob);
    vi.stubGlobal('URL', getVitestNodeBuiltin<typeof import('node:url')>('node:url').URL);
    portalBoundary = installReactDomPortalBoundaryForTests();
    actionRequests = [];
    readInputs = [];
    scmDiff = '';
    workspaceRpc = undefined;
    capturedComparison = null;
    transfer = createSessionFileNativeTransferBoundary({ bytes: new TextEncoder().encode(svg), name: filePath });
    const read = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://session-file-views.test',
        serverIdentityId: 'srv_edit_swap', accountId: 'alice', machineId: 'm1', tokenEpoch: 0,
        actionId: 'daemon.filesystem.readFile', execute: input => {
            readInputs.push(input);
            const request = { targetId: 'm1', method: RPC_METHODS.DAEMON_FILESYSTEM_READ_FILE, payload: input };
            return workspaceRpc?.(request) ?? transfer.rpc(request);
        } });
    fixture = await createSessionFilesViewFixture({ serverIdentityId: 'srv_edit_swap', machineCarrierOrigin: transfer.origin,
        // Private requester admission needs current Account provenance, not the legacy Home token default.
        credentials: { token: createAccountTokenForTests('alice', { currentAccount: true }) },
        request: async (url, init) => {
            const parsed = new URL(String(url));
            if (parsed.pathname.startsWith('/v1/actions/')) actionRequests.push(parsed.pathname);
            if (parsed.pathname === '/v1/machines/m1') return Response.json({ machine: read.machine });
            return await read.handle(parsed, init) ?? transfer.request(url, init);
        },
        rpc: request => workspaceRpc?.(request) ?? (request.method === 'scm.diff.file' ? { success: true, diff: scmDiff }
            : request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE && capturedComparison ? { success: true, comparison: capturedComparison,
                metadata: { sourceKey: capturedComparison.id, source: capturedComparison.source } }
            : transfer.rpc(request)) });
    // Each transport fixture reuses one workspace identity with different disk diffs.
    const { invalidateWorkspaceUnifiedDiffPath } = await import('@/scm/diff/fetchWorkspaceUnifiedDiffForPath');
    invalidateWorkspaceUnifiedDiffPath({ scope: fixture.scope, path: filePath });
    fixture.storage.getState().updateWorkspaceScmSnapshot(fixture.scope, fileViewSnapshot());
    // This page edits: the editor feature is on (the shared fixture leaves it off for read-only pages).
    fixture.storage.getState().applySettingsLocal({ experiments: true, featureToggles: { 'scm.writeOperations': true, 'files.reviewComments': false,
        'files.diffSyntaxHighlighting': false, 'files.editor': true } });
});
afterEach(async () => { standardCleanup(); await fixture?.dispose(); portalBoundary?.restore(); restoreEngineLoader?.(); vi.unstubAllGlobals(); });

describe('File page View → Edit swap', () => {
    it.each(['fresh', 'retained'] as const)('recovers unsaved Project file text after reloading a %s preview', async scenario => {
        const { FilePageHeader } = await import('../file/FilePageHeader');
        const { FileMarkdownEditorPanel } = await import('../file/editor/FileEditorPanel');
        const { MonacoFallbackSurface } = await import('@/components/ui/code/editor/surfaces/MonacoFallbackSurface.web');
        const { KeyboardShortcutProvider } = await import('@/keyboard/KeyboardShortcutProvider');
        const { DestinationInstanceHost, useDestinationPaneScopeId } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { WorkspaceProvider } = await import('@/components/appShell/workspace/WorkspaceProvider');
        const { workspaceLayoutScopeKey } = await import('@/components/appShell/workspace/workspacePersistence');
        const { resolveCompactAppDestinations } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
        const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
        const { useProjectInitialResource } = await import('@/components/projects/detail/useProjectInitialResource');
        const { buildProjectPaneScopeId } = await import('@/components/projects/detail/projectPaneScope');
        const { readWorkspaceFileLinkView } = await import('@/utils/url/sessionFileDeepLink');
        const { paneUiState, workspaceLayoutsState } = await import('@/sync/domains/state/filePaneUiState');
        const { useActiveServerAccountScope } = await import('@/sync/domains/state/storage');
        const path = 'kiln-notes.md';
        const diskText = 'Kiln notes\n';
        const unsaved = 'Kiln notes Unsaved words\n';
        const project = { ...fixture.scope, id: 'editor-reload', createdAtMs: 1 };
        const layoutKey = workspaceLayoutScopeKey({ serverId: project.serverId, accountId: 'alice', windowId: 'main' });
        const previousLayout = workspaceLayoutsState.readStrict(layoutKey);
        const previousLocation = window.location.href;
        const previousHistoryState = window.history.state;
        const pathname = `/projects/${project.id}/code`;
        const address = `${pathname}?initialFile=${path}&serverId=${encodeURIComponent(project.serverId)}`;
        const resourceScopeId = buildProjectPaneScopeId(project.id, project.serverId);
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } });
        const tabKey = `file:${path}`;
        const paneIds = new Set<string>();
        let paneScopeId = '';
        let accountsAtFirstRender: (string | null)[] = [];
        let navigation: DestinationNavigation | undefined;
        function ProjectFile() {
            const scopeId = useDestinationPaneScopeId(resourceScopeId);
            const account = useActiveServerAccountScope(project.serverId);
            const pane = useAppPaneScope(scopeId);
            useProjectInitialResource(pane, project);
            const [firstAccount] = React.useState(() => account?.accountId ?? null);
            React.useLayoutEffect(() => { accountsAtFirstRender.push(firstAccount); }, [firstAccount]);
            paneScopeId = scopeId;
            paneIds.add(scopeId);
            const file = pane.scopeState?.details.tabs.find(tab => tab.key === pane.scopeState?.details.activeTabKey);
            return file?.kind === 'file' && file.key === tabKey ? <WorkspaceFileDetailsView scopeId={scopeId} scope={fixture.scope}
                filePath={path} initialView={readWorkspaceFileLinkView(file.resource)} sessionIdForAugmentation={null} /> : null;
        }
        // Keep the address and device stores across an unmount, as the cold address harness does.
        const mount = () => fixture.render(<ModalProvider><KeyboardShortcutProvider handlers={{}}>
            <WorkspaceProvider enabled catalog={catalog}>{workspace => {
                const state = workspace.state;
                const tab = state.tabs[state.groups[state.focusedGroupId].activeTabId];
                if (!workspace.active || tab?.target.kind !== 'project' || tab.target.params.workspaceRefId !== project.id) return null;
                navigation = workspace.navigationForTab(tab.id);
                return <DestinationInstanceHost key={tab.id} tabId={tab.id} ref={tab.target} pathname={pathname} visible focused
                    navigation={navigation}><ProjectFile /></DestinationInstanceHost>;
            }}</WorkspaceProvider>
        </KeyboardShortcutProvider></ModalProvider>);
        workspaceLayoutsState.remove(layoutKey);
        transfer.setPayload(new TextEncoder().encode(diskText), path);
        fixture.storage.getState().updateWorkspaceScmSnapshot(fixture.scope, fileViewSnapshot({ entries: [
            ScmWorkingEntrySchema.parse({ path, kind: 'modified', includeStatus: ' ', pendingStatus: 'M', hasPendingDelta: true }),
        ] }));
        scmDiff = '--- a/kiln-notes.md\n+++ b/kiln-notes.md\n@@ -1 +1 @@\n-Kiln\n+Kiln notes\n';
        fixture.storage.getState().applySettingsLocal({ markdownDefaultEditMode: 'raw' });
        fixture.storage.setState({ isDataReady: true });
        await act(async () => { window.history.replaceState(null, '', address); });
        let screen: Awaited<ReturnType<typeof mount>> | undefined;
        try {
            screen = await mount();
            const first = screen;
            await vi.waitFor(() => expect(first.findByType(FilePageHeader).props.edit?.kind).toBe('edit'));
            expect(accountsAtFirstRender).toEqual(['alice']);
            const editedScopeId = paneScopeId;
            await act(async () => { first.findByType(FilePageHeader).props.edit.onPress(); });
            await vi.waitFor(() => expect(first.findByType(MonacoFallbackSurface).props.value).toBe(diskText));
            await act(async () => { first.findByType(MonacoFallbackSurface).props.onChangeText(unsaved); });
            await act(async () => { globalThis.dispatchEvent(new Event('pagehide')); });
            const savedDraft = { accountId: 'alice', isEditingFile: true, editorOriginalHash: expect.any(String),
                editorText: unsaved, view: { mode: 'edit' } };
            expect(paneUiState.readOwn(editedScopeId)?.details.tabState[tabKey]).toMatchObject(savedDraft);
            if (scenario === 'retained') await act(async () => { navigation!.persistDraftPreview!(); });
            await first.unmount();
            screen = undefined;
            expect(window.location.pathname + window.location.search).toBe(address);
            accountsAtFirstRender = [];
            screen = await mount();
            expect(accountsAtFirstRender).toEqual(['alice']);
            expect(paneUiState.readOwn(editedScopeId)?.details.tabState[tabKey]).toMatchObject(savedDraft);
            expect(paneScopeId, 'the cold address must reuse the pane that owns the device draft').toBe(editedScopeId);
            expect(screen.findByType(FileMarkdownEditorPanel).props.value).toBe(unsaved);
        } finally {
            await screen?.unmount();
            for (const id of paneIds) paneUiState.remove(id);
            if (previousLayout === undefined) workspaceLayoutsState.remove(layoutKey);
            else workspaceLayoutsState.set(layoutKey, previousLayout);
            await act(async () => { window.history.replaceState(previousHistoryState, '', previousLocation); });
        }
    });

    it.each(['unchanged', 'changed'] as const)('keeps a reopened draft editable offline and settles Save when the file is %s', async diskVersion => {
        const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
        const { createWorkspaceFileDetailsTab } = await import('@/components/appShell/panes/details/fileDetailsTab');
        const { SessionDetailsPanel } = await import('@/components/sessions/panes/SessionDetailsPanel');
        const { KeyboardShortcutProvider } = await import('@/keyboard/KeyboardShortcutProvider');
        const { FilePageHeader } = await import('../file/FilePageHeader');
        const { MonacoFallbackSurface } = await import('@/components/ui/code/editor/surfaces/MonacoFallbackSurface.web');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { SurfaceFreshnessLine } = await import('@/components/ui/surfaces/SurfaceFreshnessLine');
        const { paneUiState } = await import('@/sync/domains/state/filePaneUiState');
        const { t } = await import('@/text');
        const { createHash } = getVitestNodeBuiltin<typeof import('node:crypto')>('node:crypto');
        const hash = (value: string) => createHash('sha256').update(value).digest('hex');
        const cleanTab = createWorkspaceFileDetailsTab('overview.md');
        const draftTab = createWorkspaceFileDetailsTab(diskVersion === 'unchanged' ? 'notes.md' : 'notes.txt');
        const original = 'Original notes\n';
        const draft = 'My draft\n';
        const newest = 'My draft with another line\n';
        const scopeId = `session:offline-draft-${diskVersion}`;
        let onDisk = original;
        let online = true;
        const offlineReads: string[] = [];
        const writes: Array<{ expectedHash: string | null | undefined; text: string }> = [];
        workspaceRpc = request => {
            if (request.method === RPC_METHODS.DAEMON_FILESYSTEM_READ_FILE || request.method === RPC_METHODS.STAT_FILE) {
                if (!online) {
                    offlineReads.push(request.method);
                    return { success: false, error: 'Machine unavailable' };
                }
                const { path } = request.payload as { path: string };
                const text = path.endsWith(draftTab.resource.path) ? onDisk : 'Overview\n';
                return request.method === RPC_METHODS.STAT_FILE
                    ? { success: true, exists: true, kind: 'file', sizeBytes: Buffer.byteLength(text) }
                    : { success: true, content: Buffer.from(text).toString('base64') };
            }
            if (request.method === RPC_METHODS.DAEMON_FILESYSTEM_WRITE_FILE) {
                const { content, expectedHash } = request.payload as { content: string; expectedHash?: string | null };
                const text = Buffer.from(content, 'base64').toString();
                writes.push({ expectedHash, text });
                if (expectedHash !== hash(onDisk)) return { success: false, error: 'File changed' };
                onDisk = text;
                return { success: true, hash: hash(text) };
            }
            return undefined;
        };
        const presence = async (active: boolean) => {
            online = active;
            const machine = fixture.storage.getState().machines[fixture.scope.machineId]!;
            await publishMachineInventoryForTest({ serverId: fixture.scope.serverId, accountId: 'alice' },
                [{ ...machine, presenceProtocolVersion: 1, active, activeAt: Date.now() }]);
        };
        fixture.storage.getState().applySettingsLocal({ markdownDefaultEditMode: 'raw', filesEditorAutoSave: false });
        let pane!: ReturnType<typeof useAppPaneScope>;
        function Scene() {
            pane = useAppPaneScope(scopeId);
            const details = pane.scopeState?.details;
            const tab = details?.tabs.find(item => item.key === details.activeTabKey);
            return tab ? <SessionDetailsPanel sessionId={fixture.session.id} routeServerId={fixture.scope.serverId}
                scopeId={scopeId} destinationTab={tab} /> : null;
        }
        const screen = await fixture.render(<ModalProvider><KeyboardShortcutProvider handlers={{}}><Scene /></KeyboardShortcutProvider></ModalProvider>);
        try {
            const header = () => screen.findByType(FilePageHeader).props;
            const editor = () => screen.findByType(MonacoFallbackSurface).props;
            await act(async () => { pane.openDetailsTab(cleanTab, { intent: 'pinned' }); });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Overview'));
            await act(async () => { pane.openDetailsTab(draftTab, { intent: 'pinned' }); });
            await vi.waitFor(() => expect(header().edit?.kind).toBe('edit'));
            await act(async () => { header().edit.onPress(); });
            await vi.waitFor(() => expect(editor().value).toBe(original));
            await act(async () => { editor().onChangeText(draft); });
            await act(async () => { globalThis.dispatchEvent(new Event('pagehide')); });
            expect(paneUiState.readOwn(scopeId)?.details.tabState[draftTab.key]).toMatchObject({
                editorText: draft, editorOriginalHash: hash(original), isEditingFile: true,
            });

            await act(async () => { await presence(false); });
            await vi.waitFor(() => expect(screen.findByTestId('file-editor-notice-offline')).toBeTruthy());
            await act(async () => { pane.setActiveDetailsTab(cleanTab.key); });
            expect(pane.scopeState?.details.activeTabKey).toBe(cleanTab.key);
            expect(screen.findAllByType(MonacoFallbackSurface)).toHaveLength(0);
            expect(screen.getTextContent()).not.toContain('Overview');
            expect(screen.findHostByTestId('file-details-unreachable')
                ?? screen.findHostByTestId('file-details-scope-unavailable')).toBeTruthy();
            expect(screen.findAllByType(FilePageHeader).some(node => node.props.edit?.kind === 'edit')).toBe(false);
            await act(async () => { pane.setActiveDetailsTab(draftTab.key); });
            expect(pane.scopeState?.details.activeTabKey).toBe(draftTab.key);
            await vi.waitFor(() => expect(screen.findAllByType(MonacoFallbackSurface).map(node => node.props.value)).toEqual([draft]));
            expect(editor().editable).toBe(true);
            expect(screen.findHostByTestId('file-details-editor-warming')).toBeNull();
            expect(screen.findHostByTestId('file-details-unreachable')).toBeNull();
            expect(header().edit?.kind).toBe('save');
            await act(async () => { header().edit.onPress(); });
            await vi.waitFor(() => expect(header().editor?.status).toBe('saving'));
            expect(screen.findAllByType(SurfaceFreshnessLine)
                .filter(node => node.props.testID === 'file-editor-notice-offline')).toHaveLength(1);
            expect(screen.getTextContent()).toContain(t('files.editing.offlineSaving'));
            expect(writes).toEqual([]);
            await act(async () => { editor().onChangeText(newest); });

            expect(offlineReads).toEqual([]);
            if (diskVersion === 'changed') onDisk = 'Changes on disk\n';
            await act(async () => { await presence(true); });
            if (diskVersion === 'changed') {
                await vi.waitFor(() => expect(screen.findHostByTestId('file-editor-conflict-use-theirs')).toBeTruthy());
                expect(writes).toEqual([]);
                expect(editor().value).toBe(newest);
            } else {
                await vi.waitFor(() => expect(header().editor?.status).toBe('clean'));
                expect(writes).toEqual([{ expectedHash: hash(original), text: newest }]);
                expect(onDisk).toBe(newest);
            }
        } finally {
            await screen.unmount();
            paneUiState.remove(scopeId);
        }
    });

    it.each(['session', 'project'] as const)('hands a cold %s edit launch seed to the native editor while its engine is warming', async host => {
        const { FileEditorPanel } = await import('../file/editor/FileEditorPanel');
        const { KeyboardShortcutProvider } = await import('@/keyboard/KeyboardShortcutProvider');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { FindBar } = await import('@/components/ui/find/FindBar');
        let consumed = 0;
        function SeededEditor() {
            const [seed, setSeed] = React.useState<import('@/components/appShell/panes/fileFindSeedHandoff').FileFindSeed | null>({
                query: 'retryLabel', options: { matchCase: true, regex: false },
                target: { kind: 'file', path: filePath, anchor: { kind: 'fileLine', startLine: 2 } },
            });
            return <KeyboardShortcutProvider handlers={{}}><PluginSurfaceFocusEligibilityProvider active>
                <WorkspaceFileDetailsView scopeId={`${host}:native-find-launch`} scope={fixture.scope} filePath={filePath}
                    sessionIdForAugmentation={host === 'session' ? fixture.session.id : null} initialView={{ view: 'edit' }}
                    findSeed={seed} onFindSeedConsumed={() => { consumed++; setSeed(null); }} />
            </PluginSurfaceFocusEligibilityProvider></KeyboardShortcutProvider>;
        }
        const screen = await fixture.render(<SeededEditor />);
        try {
            await vi.waitFor(() => expect(screen.findAllByType(FileEditorPanel)).toHaveLength(1));
            await flushHookEffects();
            expect(screen.findByType(FileEditorPanel).props.editorRef.current?.find?.getSnapshot()).toMatchObject({
                query: 'retryLabel', options: { matchCase: true, regex: false },
            });
            expect(consumed).toBe(1);
            // The read view remains painted during boot, but native Find owns the launch.
            expect(screen.findAllByType(FindBar)).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it.each([
        { path: filePath, before: svg, after: svg.replace('= 3', '= 4'), rich: false },
        { path: 'README.md', before: '# Retry three\n', after: '# Retry four\n', rich: true },
    ])('rereads a clean $path after an equal-count summary push', async ({ path, before, after, rich }) => {
        const { MonacoFallbackSurface } = await import('@/components/ui/code/editor/surfaces/MonacoFallbackSurface.web');
        const { RichMarkdownEditorPanel } = await import('@/components/ui/markdown/editor/RichMarkdownEditorPanel');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { useWorkspaceScmSnapshotController } = await import('@/hooks/workspaces/scm/useWorkspaceScmSnapshotController');
        const { SurfaceStateSizeProvider } = await import('@/components/ui/surfaces/surfaceStateSize');
        viewport.width = 390;
        if (rich) fixture.storage.getState().applySettingsLocal({ markdownDefaultEditMode: 'rich',
            featureToggles: { ...fixture.storage.getState().settings.featureToggles, 'files.markdownRichEditor': true } });
        const snapshot = fileViewSnapshot({ entries: [ScmWorkingEntrySchema.parse({
            path, previousPath: null, kind: 'modified', includeStatus: ' ', pendingStatus: 'M',
            hasIncludedDelta: false, hasPendingDelta: true,
            stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 1, pendingRemoved: 1, isBinary: false },
        })] });
        fixture.storage.getState().updateWorkspaceScmSnapshot(fixture.scope, snapshot);
        transfer.setPayload(new TextEncoder().encode(before), path);
        let change: ((reply: unknown) => void) | undefined;
        let respondSummary: (() => void) | undefined;
        let releasePage: (() => void) | undefined;
        let pushed = false;
        workspaceRpc = request => {
            if (request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT) {
                const payload = request.payload as { detail?: string };
                if (!pushed) return { success: true, snapshot };
                if (payload.detail === 'summary') return new Promise(resolve => {
                    respondSummary = () => resolve({
                        success: true, snapshot: readScmSnapshotCounts({ ...snapshot, fetchedAt: 2 }),
                    });
                });
                // Keep the summary and the following entries reply observable independently.
                return new Promise(resolve => {
                    releasePage = () => resolve({ success: true, snapshot: { ...snapshot, fetchedAt: 2 } });
                });
            }
            if (request.method !== RPC_METHODS.SCM_WORKSPACE_WATCH) return undefined;
            const payload = request.payload as { observationOnly?: boolean; sinceRevision?: number };
            if (payload.observationOnly) return new Promise(() => {});
            if (payload.sinceRevision === undefined) return { status: 'ready', revision: 1 };
            return new Promise(resolve => { change = resolve; });
        };
        function ProjectHeader() {
            useWorkspaceScmSnapshotController(fixture.scope, { detail: 'summary', refreshOnMount: false });
            return null;
        }
        const render = (presented: boolean) => <ModalProvider><SurfaceStateSizeProvider size="phone">
            <ProjectHeader />
            <PluginSurfaceFocusEligibilityProvider active presentationActive={presented}>
                <WorkspaceFileDetailsView scopeId="project:summary-push" scope={fixture.scope} filePath={path}
                    sessionIdForAugmentation={null} initialView={{ view: 'edit' }} />
            </PluginSurfaceFocusEligibilityProvider>
        </SurfaceStateSizeProvider></ModalProvider>;
        const screen = await fixture.render(render(true));
        try {
            const editor = () => rich ? screen.findByType(RichMarkdownEditorPanel) : screen.findByType(MonacoFallbackSurface);
            await vi.waitFor(() => expect(editor().props.value).toBe(before));
            await vi.waitFor(() => expect(change).toBeTypeOf('function'));
            await screen.update(fixture.wrap(render(false)));
            const readsBefore = readInputs.length;
            await act(async () => {
                pushed = true;
                transfer.setPayload(new TextEncoder().encode(after), path);
                change?.({ status: 'changed', revision: 2 });
            });
            // The pushed revision must cause a real summary RPC before the file comes back.
            await vi.waitFor(() => expect(respondSummary).toBeTypeOf('function'));
            await screen.update(fixture.wrap(render(true)));
            await act(async () => { respondSummary?.(); });
            expect(fixture.storage.getState().getWorkspaceScmSnapshot(fixture.scope)).toMatchObject({
                detail: 'summary', fetchedAt: 2, totals: snapshot.totals,
            });
            await vi.waitFor(() => expect(readInputs.length - readsBefore).toBe(1));
            await vi.waitFor(() => expect(editor().props.value).toBe(after));
        } finally {
            await screen.unmount();
            releasePage?.();
        }
    });

    it('follows pushed edits in a standalone file before and after reconnect and preserves a dirty draft', async () => {
        const { MonacoFallbackSurface } = await import('@/components/ui/code/editor/surfaces/MonacoFallbackSurface.web');
        const { SurfaceStateSizeProvider } = await import('@/components/ui/surfaces/surfaceStateSize');
        viewport.width = 390;
        fixture.storage.getState().updateWorkspaceScmSnapshot(fixture.scope, null);
        let revision = 0;
        let statusReads = 0;
        let attachments = 0;
        let observation: ((reply: unknown) => void) | undefined;
        let change: ((reply: unknown) => void) | undefined;
        workspaceRpc = request => {
            if (request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT) {
                statusReads++;
                return { success: true, snapshot: fileViewSnapshot({ fetchedAt: statusReads }) };
            }
            if (request.method !== RPC_METHODS.SCM_WORKSPACE_WATCH) return undefined;
            const payload = request.payload as { observationOnly?: boolean; sinceRevision?: number };
            if (payload.observationOnly) {
                attachments++;
                return new Promise(resolve => { observation = resolve; });
            }
            if (payload.sinceRevision === undefined) return { status: 'ready', revision };
            return new Promise(resolve => { change = resolve; });
        };
        const screen = await fixture.render(<ModalProvider><SurfaceStateSizeProvider size="phone">
            <WorkspaceFileDetailsView scopeId="session:standalone-file" scope={fixture.scope} filePath={filePath}
                sessionIdForAugmentation={fixture.session.id} initialView={{ view: 'edit' }} />
        </SurfaceStateSizeProvider></ModalProvider>);
        try {
            const editor = () => screen.findByType(MonacoFallbackSurface);
            const push = async (text: string) => {
                await vi.waitFor(() => expect(change).toBeTypeOf('function'));
                const before = readInputs.length;
                const beforeStatus = statusReads;
                transfer.setPayload(new TextEncoder().encode(text), filePath);
                await act(async () => {
                    const reply = change;
                    change = undefined;
                    reply?.({ status: 'changed', revision: ++revision });
                });
                await vi.waitFor(() => expect(readInputs.length - before).toBe(1));
                expect(statusReads - beforeStatus).toBe(1);
            };
            await vi.waitFor(() => expect(editor().props.value).toBe(svg));
            await vi.waitFor(() => expect(attachments).toBe(1));
            const first = svg.replace('= 3', '= 4');
            await push(first);
            await vi.waitFor(() => expect(editor().props.value).toBe(first));

            const beforeRecovery = statusReads;
            await act(async () => {
                observation?.({ status: 'unavailable', reason: { code: 'holder_disconnected', message: 'Connection lost' } });
                change?.({ status: 'cancelled' });
                change = undefined;
            });
            await act(async () => {
                clearMachineRequestReachabilityForMachine({ serverId: fixture.scope.serverId, accountId: 'alice' }, fixture.scope.machineId);
            });
            await vi.waitFor(() => expect(attachments).toBe(2));
            await vi.waitFor(() => expect(statusReads - beforeRecovery).toBe(1));
            const second = svg.replace('= 3', '= 5');
            await push(second);
            await vi.waitFor(() => expect(editor().props.value).toBe(second));

            const draft = svg.replace('= 3', '= 6');
            await act(async () => { editor().props.onChangeText(draft); });
            await push(svg.replace('= 3', '= 7'));
            await vi.waitFor(() => expect(screen.findHostByTestId('file-editor-conflict-use-theirs')).toBeTruthy());
            expect(editor().props.value).toBe(draft);
        } finally { await screen.unmount(); }
    });

    it('carries the reader\'s open Find into the editor\'s own Find on Edit, at the current match', async () => {
        const { FileEditorPanel } = await import('../file/editor/FileEditorPanel');
        const { FilePageHeader } = await import('../file/FilePageHeader');
        const { KeyboardShortcutProvider } = await import('@/keyboard/KeyboardShortcutProvider');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { FindBar } = await import('@/components/ui/find/FindBar');
        let rendered: Awaited<ReturnType<typeof fixture.render>> | undefined;
        let handedSeed: import('@/components/appShell/panes/fileFindSeedHandoff').FileFindSeed | null = null;
        const observeHandoff = () => {
            const panel = rendered?.findAllByType(FileEditorPanel)[0];
            if (panel?.props.findSeed) handedSeed = panel.props.findSeed;
        };
        function ReadingWithFind() {
            const [seed, setSeed] = React.useState<import('@/components/appShell/panes/fileFindSeedHandoff').FileFindSeed | null>({
                query: 'retryLabel', options: { matchCase: false, regex: false }, target: { kind: 'file', path: filePath },
            });
            return <React.Profiler id="edit-find-handoff" onRender={observeHandoff}><ModalProvider><KeyboardShortcutProvider handlers={{}}><PluginSurfaceFocusEligibilityProvider active>
                <WorkspaceFileDetailsView scopeId="project:find-into-edit" scope={fixture.scope} filePath={filePath}
                    sessionIdForAugmentation={null} findSeed={seed} onFindSeedConsumed={() => setSeed(null)} />
            </PluginSurfaceFocusEligibilityProvider></KeyboardShortcutProvider></ModalProvider></React.Profiler>;
        }
        const screen = await fixture.render(<ReadingWithFind />);
        rendered = screen;
        try {
            // The reader's Find is open on the query, its one match on line 2.
            await vi.waitFor(() => expect(screen.findAllByType(FindBar).map((bar) => bar.props.query)).toEqual(['retryLabel']));
            await vi.waitFor(() => expect(screen.findByType(FilePageHeader).props.edit?.kind).toBe('edit'));
            await act(async () => { screen.findByType(FilePageHeader).props.edit.onPress(); });
            await vi.waitFor(() => expect(screen.findAllByType(FileEditorPanel)).toHaveLength(1));
            await flushHookEffects({ cycles: 4 });
            expect(handedSeed).toMatchObject({ query: 'retryLabel', target: { path: filePath,
                anchor: { kind: 'fileLine', startLine: 2 } } });
            // The editor's own Find takes the query over at that match; nothing else keeps a second copy.
            expect(screen.findByType(FileEditorPanel).props.editorRef.current?.find?.getSnapshot()).toMatchObject({
                query: 'retryLabel', options: { matchCase: false, regex: false },
            });
        } finally { await screen.unmount(); }
    });

    it.each(['view', 'changes'] as const)('reveals a changed same-file navigation anchor after %s → Edit without replacing its editor', async origin => {
        const { FilePageHeader } = await import('../file/FilePageHeader');
        const { FileEditorPanel } = await import('../file/editor/FileEditorPanel');
        const { KeyboardShortcutProvider } = await import('@/keyboard/KeyboardShortcutProvider');
        const { createWorkspaceActionAdapter } = await import('@/components/appShell/workspace/workspaceActions');
        const { createWorkspaceNavigationAdapter } = await import('@/components/appShell/workspace/workspaceNavigationAdapter');
        const { createWorkspaceState, reduceWorkspaceState } = await import('@/components/appShell/workspace/workspaceState');
        const { resolveCompactAppDestinations } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { readFileTargetAnchorResource, readWorkspaceFileLinkView } = await import('@/utils/url/sessionFileDeepLink');
        const text = Array.from({ length: 56 }, (_, index) => `export const line${index + 1} = ${index + 1};`).join('\n');
        transfer = createSessionFileNativeTransferBoundary({ bytes: new TextEncoder().encode(text), name: filePath });
        scmDiff = `--- a/${filePath}\n+++ b/${filePath}\n@@ -0,0 +1,56 @@\n${text.split('\n').map(line => `+${line}`).join('\n')}\n`;
        fixture.storage.getState().updateWorkspaceScmSnapshot(fixture.scope, fileViewSnapshot({ entries: [
            ScmWorkingEntrySchema.parse({ path: filePath, kind: 'untracked', includeStatus: ' ', pendingStatus: '?', hasPendingDelta: true }),
        ] }));
        const params = { workspaceRefId: 'editor-navigation', serverId: fixture.scope.serverId,
            initialFile: filePath, source: 'file', anchor: 'fileLine', startLine: '52' };
        // QA retained an older Code destination before opening Changes in another tab.
        // Both address the same Project; navigation must keep the originating editor.
        let state = createWorkspaceState({ id: origin === 'changes' ? 'older-code' : 'editing', pinned: false, preview: false,
            target: { kind: 'project', params: { ...params, pageId: 'code' } } });
        if (origin === 'changes') state = reduceWorkspaceState(state, { type: 'openTab', groupId: state.focusedGroupId,
            tab: { id: 'editing', pinned: false, preview: false,
                target: { kind: 'project', params: { ...params, pageId: 'changes', fileView: 'changes' } } } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } });
        const navigation = createWorkspaceNavigationAdapter({ getState: () => state, getCatalog: () => catalog,
            dispatch: action => { state = reduceWorkspaceState(state, action); },
            // Browser URL writes are the external boundary; admission and File state remain real.
            transport: { commit: () => {} }, createId: () => 'new-tab', onChange: () => {} });
        const execute = createWorkspaceActionAdapter({ getState: () => state, navigation, readCanvas: () => null, createId: () => 'new-tab' });
        const destinationNavigation: DestinationNavigation = {
            push: href => { navigation.openHref(resolveHref(href), { tabId: 'editing' }); },
            replace: href => { navigation.openHref(resolveHref(href), { tabId: 'editing', replace: true }); },
            back: () => navigation.step(-1),
        };
        const render = () => {
            const target = state.tabs.editing.target;
            return <KeyboardShortcutProvider handlers={{}}><DestinationInstanceHost tabId="editing" ref={target}
                pathname={`/projects/editor-navigation/${target.params.pageId}`} visible
                navigation={destinationNavigation}
                focused={state.groups[state.focusedGroupId].activeTabId === 'editing'}>
                <WorkspaceFileDetailsView scopeId={`project:editor-navigation:${origin}`} scope={fixture.scope} filePath={filePath}
                    initialView={readWorkspaceFileLinkView(target.params)} sessionIdForAugmentation={null}
                    deepLinkAnchor={readFileTargetAnchorResource({ path: filePath, anchor: { kind: 'fileLine', startLine: Number(target.params.startLine) } })} />
            </DestinationInstanceHost></KeyboardShortcutProvider>;
        };
        const openLine = async (line: number) => {
            expect(execute('workspace.tabs.open', { file: { target: { kind: 'project', workspaceRefId: 'editor-navigation',
                ...fixture.scope }, path: filePath, anchor: { kind: 'fileLine', startLine: line } }, mode: 'preview' })).toEqual({ ok: true });
            await screen.update(fixture.wrap(render()));
            expect(state.groups[state.focusedGroupId].activeTabId).toBe('editing');
        };
        const screen = await fixture.render(render());
        try {
            await vi.waitFor(() => {
                expect(screen.findByType(FilePageHeader).props.edit?.kind).toBe('edit');
                expect(screen.findByType(FilePageHeader).props.displayMode).toBe(origin === 'changes' ? 'diff' : 'file');
            });
            await act(async () => { screen.findByType(FilePageHeader).props.edit.onPress(); });
            await vi.waitFor(() => expect(screen.findAllByType(FileEditorPanel)).toHaveLength(1));
            const editor = screen.findByType(FileEditorPanel);
            const handle = editor.props.editorRef.current;
            const reveal = vi.spyOn(handle, 'revealLine');
            await act(async () => { editor.props.onReady(); });
            reveal.mockClear();
            const resetKey = editor.props.resetKey;
            await openLine(18);
            await vi.waitFor(() => expect(reveal).toHaveBeenCalledWith(18, expect.objectContaining({ focus: true })));
            expect(screen.findByType(FileEditorPanel).props.editorRef.current).toBe(handle);
            expect(screen.findByType(FileEditorPanel).props.resetKey).toBe(resetKey);
            expect(handle.getValue()).toBe(text);
            reveal.mockClear();
            await screen.update(fixture.wrap(render()));
            expect(reveal).not.toHaveBeenCalled();
            await openLine(52);
            await vi.waitFor(() => expect(reveal).toHaveBeenCalledWith(52, expect.objectContaining({ focus: true })));
        } finally { await screen.unmount(); }
    });

    it.each(['file', 'diff', 'edit'] as const)('follows an agent write in %s, pauses on a browser wheel, and resumes to the same region', async mode => {
        const { createReducer } = await import('@happier-dev/session-core/reducer');
        const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
        const { createWorkspaceFileDetailsTab } = await import('@/components/appShell/panes/details/fileDetailsTab');
        const { useSessionTrack, TrackInputBoundary, TrackCapsule } = await import('@/components/sessions/files/track/SessionTrack');
        const { KeyboardShortcutProvider } = await import('@/keyboard/KeyboardShortcutProvider');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { FilePageHeader } = await import('../file/FilePageHeader');
        const { FileEditorPanel } = await import('../file/editor/FileEditorPanel');
        const { paneUiState } = await import('@/sync/domains/state/filePaneUiState');
        const { replacePersistentUiStateForTest } = await import('@/dev/testkit/harness/persistentUiState');
        const originalPanes = paneUiState.readAll();
        const content = Array.from({ length: 120 }, (_, index) => `export const line${index + 1} = ${index + 1};`).join('\n');
        transfer = createSessionFileNativeTransferBoundary({ bytes: new TextEncoder().encode(content), name: filePath });
        scmDiff = `--- a/${filePath}\n+++ b/${filePath}\n@@ -0,0 +1,120 @@\n${content.split('\n').map(line => `+${line}`).join('\n')}\n`;
        fixture.storage.getState().updateWorkspaceScmSnapshot(fixture.scope, fileViewSnapshot({ entries: [
            ScmWorkingEntrySchema.parse({ path: filePath, kind: 'untracked', includeStatus: ' ', pendingStatus: '?', hasPendingDelta: true }),
        ] }));
        fixture.storage.setState({ localSettings: { ...fixture.storage.getState().localSettings, filesTrackAgentEdits: false } });
        const root = document.createElement('div');
        document.body.append(root);
        const landings: number[] = [];
        let track!: ReturnType<typeof useSessionTrack>;
        let pane!: ReturnType<typeof useAppPaneScope>;
        const scopeId = `session:track-follow-${mode}`;
        function Scene() {
            pane = useAppPaneScope(scopeId);
            track = useSessionTrack({ scopeId, sessionAddress: { serverId: fixture.scope.serverId, sessionId: fixture.session.id },
                workspaceRoot: fixture.scope.rootPath, active: true });
            return <TrackInputBoundary track={track}><TrackCapsule track={track} />
                <WorkspaceFileDetailsView scopeId={scopeId} scope={fixture.scope} filePath={filePath}
                    sessionIdForAugmentation={null} />
            </TrackInputBoundary>;
        }
        const screen = await fixture.render(<ModalProvider><KeyboardShortcutProvider handlers={{}}>
            <PluginSurfaceFocusEligibilityProvider active><Scene /></PluginSurfaceFocusEligibilityProvider>
        </KeyboardShortcutProvider></ModalProvider>, { createNodeMock: node => {
            if (typeof node.props.nativeID === 'string') {
                const row = document.createElement('div'); row.id = node.props.nativeID;
                const dataSet = node.props.dataSet;
                const newLine = typeof dataSet === 'object' && dataSet !== null && 'codeLineNew' in dataSet
                    ? Number(dataSet.codeLineNew) : NaN;
                row.scrollIntoView = () => { landings.push(newLine); row.dispatchEvent(new Event('scroll', { bubbles: true })); };
                root.append(row);
                return row;
            }
            return node.type === 'View' ? root : null;
        } });
        try {
            await act(async () => { pane.openDetailsTab(createWorkspaceFileDetailsTab(filePath), { intent: 'pinned' }); });
            await vi.waitFor(() => expect(screen.findByType(FilePageHeader).props.edit?.kind).toBe('edit'));
            if (mode === 'edit') await act(async () => { screen.findByType(FilePageHeader).props.edit.onPress(); });
            else await act(async () => { screen.findByType(FilePageHeader).props.onDisplayMode(mode); });
            let editorReveal: ReturnType<typeof vi.spyOn> | undefined;
            if (mode === 'edit') {
                await vi.waitFor(() => expect(screen.findAllByType(FileEditorPanel)).toHaveLength(1));
                // The embedded editor is an external engine boundary. Its pending handle is real;
                // observe its reveal command while AMD remains pending in this host renderer.
                const handle = screen.findByType(FileEditorPanel).props.editorRef.current;
                editorReveal = vi.spyOn(handle, 'revealLine');
                await act(async () => { screen.findByType(FileEditorPanel).props.onReady(); });
                editorReveal.mockClear();
            }
            const message = createToolCallMessageFixture({ id: 'track-write', tool: { id: 'track-write', name: 'Edit',
                input: { file_path: filePath, old_string: 'export const line89 = 89;', new_string: 'export const line89 = 890;' },
                state: 'running', createdAt: 1, startedAt: 2, completedAt: null, description: null } });
            await act(async () => {
                fixture.storage.getState().applySessions([{ ...fixture.session, thinking: true, thinkingAt: Date.now(), latestTurnStatus: 'in_progress' }]);
                fixture.storage.setState({ localSettings: { ...fixture.storage.getState().localSettings, filesTrackAgentEdits: true },
                    sessionMessages: { [fixture.session.id]: { messageIdsOldestFirst: [message.id], messagesById: { [message.id]: message },
                        messagesMap: { [message.id]: message }, reducerState: createReducer(), messagesVersion: 1, isLoaded: true,
                        latestThinkingMessageId: null, latestThinkingMessageActivityAtMs: null } } });
            });
            if (mode === 'edit') await vi.waitFor(() => expect(editorReveal).toHaveBeenCalledWith(89, expect.objectContaining({ focus: false })));
            else await vi.waitFor(() => expect(landings).toContain(89));
            expect(track.paused).toBe(false);
            const before = mode === 'edit' ? editorReveal!.mock.calls.length : landings.length;
            await act(async () => { root.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 50 })); });
            expect(track.paused).toBe(true);
            await act(async () => { track.resume(); });
            await vi.waitFor(() => expect(mode === 'edit' ? editorReveal!.mock.calls.length : landings.length).toBeGreaterThan(before));
            expect(track.paused).toBe(false);
        } finally {
            await screen.unmount(); root.remove(); replacePersistentUiStateForTest(paneUiState, originalPanes);
        }
    });

    it.each([1440, 390])('keeps one unsaved buffer through Changes and View at width %s', async (width) => {
        viewport.width = width;
        const { FilePageHeader } = await import('../file/FilePageHeader');
        const { FileEditorPanel } = await import('../file/editor/FileEditorPanel');
        const { SurfaceStateSizeProvider } = await import('@/components/ui/surfaces/surfaceStateSize');
        const { SessionCockpitBottomChromeHeightContext } = await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
        scmDiff = '--- a/src/retry.ts\n+++ b/src/retry.ts\n@@ -1 +1 @@\n-export const attempts = 2;\n+export const attempts = 3;\n';
        fixture.storage.getState().updateWorkspaceScmSnapshot(fixture.scope, fileViewSnapshot({ entries: [
            ScmWorkingEntrySchema.parse({ path: filePath, kind: 'modified', includeStatus: ' ', pendingStatus: 'M', hasPendingDelta: true }),
        ] }));
        const screen = await fixture.render(<ModalProvider><SessionCockpitBottomChromeHeightContext.Provider value={width === 390 ? 84 : 0}>
            <SurfaceStateSizeProvider size={width === 390 ? 'phone' : 'page'}>
                <WorkspaceFileDetailsView scopeId={`project:buffer-${width}`} scope={fixture.scope} filePath={filePath}
                    sessionIdForAugmentation={null} />
            </SurfaceStateSizeProvider>
        </SessionCockpitBottomChromeHeightContext.Provider></ModalProvider>);
        try {
            await vi.waitFor(() => expect(screen.findByType(FilePageHeader).props.edit?.kind).toBe('edit'));
            await act(async () => { screen.findByType(FilePageHeader).props.edit.onPress(); });
            await vi.waitFor(() => expect(screen.findAllByType(FileEditorPanel)).toHaveLength(1));
            const draft = svg.replace('attempts = 3', 'attempts = 19');
            // Type through the engine's own surface (its document), as a person does; the state's draft follows it.
            const { MonacoFallbackSurface } = await import('@/components/ui/code/editor/surfaces/MonacoFallbackSurface.web');
            await act(async () => { screen.findByType(MonacoFallbackSurface).props.onChangeText(draft); });
            for (const mode of ['diff', 'file'] as const) {
                await act(async () => { await screen.findByType(FilePageHeader).props.onDisplayMode(mode); });
                await flushHookEffects();
                await act(async () => { screen.findByType(FilePageHeader).props.onStartEditingFile(); });
                await vi.waitFor(() => expect(screen.findAllByType(FileEditorPanel)).toHaveLength(1));
                expect(screen.findByType(FileEditorPanel).props.value).toBe(draft);
                const handle = screen.findByType(FileEditorPanel).props.editorRef.current;
                if (width === 390) await screen.pressByTestIdAsync('code-editor-accessory-undo');
                else await act(async () => { handle.runCommand('undo'); });
                expect(handle.getValue()).toBe(svg);
                await act(async () => { handle.runCommand('redo'); });
                expect(handle.getValue()).toBe(draft);
            }
        } finally { await screen.unmount(); }
    });

    it('stops saying "No changes" once the buffer is unsaved (QA-PROJECTS D7)', async () => {
        const { FilePageHeader } = await import('../file/FilePageHeader');
        const { FileEditorPanel } = await import('../file/editor/FileEditorPanel');
        const { t } = await import('@/text');
        fixture.storage.getState().updateWorkspaceScmSnapshot(fixture.scope, fileViewSnapshot({ entries: [] }));
        const screen = await fixture.render(<ModalProvider>
            <WorkspaceFileDetailsView scopeId="project:no-changes-dirty" scope={fixture.scope} filePath={filePath} sessionIdForAugmentation={null} />
        </ModalProvider>);
        try {
            const facts = () => (screen.findByType(FilePageHeader).props.summaryFacts ?? []) as readonly string[];
            await vi.waitFor(() => expect(facts()).toContain(t('detailsSurface.file.noChanges')));
            await act(async () => { screen.findByType(FilePageHeader).props.edit.onPress(); });
            await vi.waitFor(() => expect(screen.findAllByType(FileEditorPanel)).toHaveLength(1));
            await act(async () => { screen.findByType(FileEditorPanel).props.onChange(`${svg}\nedited`); });
            await vi.waitFor(() => expect(facts()).not.toContain(t('detailsSurface.file.noChanges')));
        } finally { await screen.unmount(); }
    });

    it('restores a clean retained Edit selection after the File scene remounts', async () => {
        const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
        const { createWorkspaceFileDetailsTab } = await import('@/components/appShell/panes/details/fileDetailsTab');
        const { FilePageHeader } = await import('../file/FilePageHeader');
        const { FileEditorPanel } = await import('../file/editor/FileEditorPanel');
        const { readWorkspaceFileView } = await import('./workspaceFileDetails/workspaceFileView');
        let pane!: ReturnType<typeof useAppPaneScope>;
        let show!: React.Dispatch<React.SetStateAction<boolean>>;
        function Scene() {
            pane = useAppPaneScope('session:clean-edit-return');
            const [visible, setVisible] = React.useState(true);
            show = setVisible;
            return visible ? <WorkspaceFileDetailsView scopeId={pane.scopeId} scope={fixture.scope} filePath={filePath}
                sessionIdForAugmentation={fixture.session.id} /> : null;
        }
        const screen = await fixture.render(<ModalProvider><Scene /></ModalProvider>);
        try {
            await act(async () => { pane.openDetailsTab(createWorkspaceFileDetailsTab(filePath), { intent: 'pinned' }); });
            await vi.waitFor(() => expect(screen.findByType(FilePageHeader).props.edit?.kind).toBe('edit'));
            await act(async () => { screen.findByType(FilePageHeader).props.edit.onPress(); });
            await vi.waitFor(() => expect(screen.findAllByType(FileEditorPanel)).toHaveLength(1));
            expect(readWorkspaceFileView(pane.scopeState?.details.tabState[`file:${filePath}`]).mode).toBe('edit');
            await act(async () => { show(false); });
            await act(async () => { show(true); });
            await vi.waitFor(() => expect(screen.findAllByType(FileEditorPanel)).toHaveLength(1));
            expect(screen.findByType(FileEditorPanel).props.value).toBe(svg);
            // Explicit Done chooses View; returning must not reopen an editor the person closed.
            await act(async () => { await screen.findByType(FilePageHeader).props.editor.onDone(); });
            expect(screen.findAllByType(FileEditorPanel)).toHaveLength(0);
            await act(async () => { show(false); });
            await act(async () => { show(true); });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('retryLabel'));
            expect(screen.findAllByType(FileEditorPanel)).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it('replaces settled attribution with the live writing note even with Track off, then restores it on settlement', async () => {
        const { createReducer } = await import('@happier-dev/session-core/reducer');
        const message = createToolCallMessageFixture({ id: 'writing-header', tool: { id: 'writing-header', name: 'Patch',
            input: { changes: [{ path: `${fixture.scope.rootPath}/${filePath}`, kind: { type: 'update' },
                diff: '@@ -1 +1 @@\n-export const attempts = 3;\n+export const attempts = 4;' }] },
            state: 'running', createdAt: 1, startedAt: 2, completedAt: null, description: null } });
        fixture.storage.setState({ localSettings: { ...fixture.storage.getState().localSettings, filesTrackAgentEdits: false } });
        fixture.storage.getState().applySessions([{ ...fixture.session, active: true, activeAt: Date.now(),
            thinking: true, thinkingAt: Date.now(), latestTurnStatus: 'in_progress' }]);
        fixture.storage.setState({ sessionMessages: { [fixture.session.id]: { messageIdsOldestFirst: [message.id],
            messagesById: { [message.id]: message }, messagesMap: { [message.id]: message }, reducerState: createReducer(),
            messagesVersion: 1, isLoaded: true, latestThinkingMessageId: null, latestThinkingMessageActivityAtMs: null } } });
        const screen = await fixture.render(<ModalProvider>
            <WorkspaceFileDetailsView scopeId="session:writing-header" scope={fixture.scope} filePath={filePath}
                sessionIdForAugmentation={fixture.session.id} />
        </ModalProvider>);
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('retryLabel'));
            await vi.waitFor(() => expect(screen.findHostByTestId('file-page-writing')).not.toBeNull());
            expect(screen.findHostByTestId('file-page-attribution')).toBeNull();
            await act(async () => { fixture.storage.getState().applySessions([{ ...fixture.session, active: false,
                thinking: false, latestTurnStatus: 'completed' }]); });
            await vi.waitFor(() => expect(screen.findHostByTestId('file-page-writing')).toBeNull());
        } finally { await screen.unmount(); }
    });

    it.each([
        { source: 'workingTree', direction: null },
        { source: 'session', direction: null },
        { source: 'workingTree', direction: 'forward' },
        { source: 'workingTree', direction: 'backward' },
    ] as const)('opens and saves a Changes selection from $source ($direction)', async ({ source, direction }) => {
        const selectedDiff = direction
            ? '--- a/src/retry.ts\n+++ b/src/retry.ts\n@@ -1,5 +1,4 @@\n one\n-old two\n+new two\n three\n-old four\n five\n'
            : '--- a/src/retry.ts\n+++ b/src/retry.ts\n@@ -1,2 +1,2 @@\n-old first\n-old second\n+new first\n+new second\n';
        scmDiff = source === 'workingTree' ? selectedDiff : '--- a/src/retry.ts\n+++ b/src/retry.ts\n@@ -1 +1 @@\n-other live text\n+unrelated live change\n';
        if (source === 'session') capturedComparison = ScmComparisonSchema.parse({ id: 'selection-comment-capture',
            source: { kind: 'session', sessionId: fixture.session.id }, repository: { rootPath: fixture.scope.rootPath }, endpoints: {},
            inventory: { state: 'complete', reasons: [], files: [{ path: filePath, changeKind: 'modified', binary: false, generated: false,
                lockfile: false, evidence: { state: 'available', unifiedDiff: selectedDiff }, occurrences: [{ id: 'capture:retry', alias: 'retry',
                    path: filePath, position: 0, before: { startLine: 1, lineCount: 2 }, after: { startLine: 1, lineCount: 2 } }] }] } });
        fixture.storage.getState().updateWorkspaceScmSnapshot(fixture.scope, fileViewSnapshot({ entries: [
            ScmWorkingEntrySchema.parse({ path: filePath, kind: 'modified', includeStatus: ' ', pendingStatus: 'M', hasPendingDelta: true }),
        ] }));
        fixture.storage.getState().applySettingsLocal({ filesDiffRendererMode: 'happier', experiments: true,
            featureToggles: { 'scm.writeOperations': true, 'files.reviewComments': true, 'files.diffSyntaxHighlighting': false, 'files.editor': false } });
        // The native renderer's DOM selection/geometry are the boundary; all page, comment and draft owners stay real.
        const root = document.createElement('div');
        const lines = buildCodeLinesFromUnifiedDiff({ unifiedDiff: selectedDiff, hideFilePrelude: true });
        for (const code of lines.filter(line => !line.renderIsHeaderLine)) {
            const line = document.createElement('div');
            line.dataset.codeLineKind = code.kind;
            if (code.oldLine !== null) line.dataset.codeLineOld = String(code.oldLine);
            if (code.newLine !== null) line.dataset.codeLineNew = String(code.newLine);
            line.append(document.createTextNode(code.renderCodeText));
            root.append(line);
        }
        document.body.append(root);
        const range = document.createRange();
        if (direction) {
            range.setStart(root.children[1]!.firstChild!, 0);
            range.setEnd(root.children[4]!.firstChild!, 'old four'.length);
        } else range.selectNodeContents(root.firstElementChild!);
        range.getBoundingClientRect = () => new DOMRect(20, 30, 60, 20);
        range.getClientRects = () => [new DOMRect(20, 30, 60, 20)] as unknown as DOMRectList;
        window.getSelection()!.removeAllRanges();
        if (direction === 'backward') {
            window.getSelection()!.setBaseAndExtent(range.endContainer, range.endOffset, range.startContainer, range.startOffset);
            const reversedRange = window.getSelection()!.getRangeAt(0);
            reversedRange.getBoundingClientRect = range.getBoundingClientRect;
            reversedRange.getClientRects = range.getClientRects;
        } else window.getSelection()!.addRange(range);
        const screen = await fixture.render(<ModalProvider>
            <WorkspaceFileDetailsView scopeId="project:selection-comment" scope={fixture.scope} filePath={filePath}
                initialView={{ view: 'changes' }} sessionIdForAugmentation={source === 'session' ? fixture.session.id : null} />
        </ModalProvider>, { createNodeMock: node => node.type === 'View' ? root : null });
        try {
            await vi.waitFor(() => expect(screen.findAllByType(SelectionToolbar), screen.getTextContent()).toHaveLength(1));
            await act(async () => { document.dispatchEvent(new Event('selectionchange')); });
            const toolbar = screen.findByType(SelectionToolbar);
            expect(toolbar.props.onComment).toEqual(expect.any(Function));
            await act(async () => { toolbar.props.onComment(); });
            await vi.waitFor(() => expect(screen.findAllByType(ReviewCommentInlineComposer)).toHaveLength(1));
            await act(async () => { screen.findByType(ReviewCommentInlineComposer).props.onChange('Explain the removal'); });
            await act(async () => { screen.findByType(ReviewCommentInlineComposer).props.onSave(); });
            const drafts = fixture.storage.getState().reviewCommentsDraftsByWorkspaceCacheKey[buildWorkspaceCacheKey(fixture.scope)];
            expect(drafts).toHaveLength(1);
            const draft = drafts![0]!;
            expect(draft).toMatchObject({ source: 'diff', filePath, body: 'Explain the removal' });
            expect(draft.anchor).toMatchObject(direction
                ? { kind: 'range', side: 'after', startLine: 2, endLine: 3 }
                : { kind: 'diffLine', side: 'before', oldLine: 1 });
            const reopened = resolveCodeLineAnchor({ filePath, source: 'diff', lines, anchor: draft.anchor });
            expect(reopened.lines.map(line => line.renderCodeText)).toEqual(direction ? ['new two', 'three'] : ['old first']);
        } finally { await screen.unmount(); root.remove(); window.getSelection()?.removeAllRanges(); }
    });

    it('opens the same inline comment composer from an ordinary Changes hunk menu', async () => {
        viewport.width = 390;
        scmDiff = '--- a/src/retry.ts\n+++ b/src/retry.ts\n@@ -1 +1 @@\n-old first\n+new first\n';
        fixture.storage.getState().updateWorkspaceScmSnapshot(fixture.scope, fileViewSnapshot({ entries: [
            ScmWorkingEntrySchema.parse({ path: filePath, kind: 'modified', includeStatus: ' ', pendingStatus: 'M', hasPendingDelta: true }),
        ] }));
        fixture.storage.getState().applySettingsLocal({ filesDiffRendererMode: 'happier', experiments: true,
            featureToggles: { 'scm.writeOperations': true, 'files.reviewComments': true, 'files.diffSyntaxHighlighting': false, 'files.editor': false } });
        const screen = await fixture.render(<ModalProvider>
            <WorkspaceFileDetailsView scopeId="project:hunk-comment" scope={fixture.scope} filePath={filePath}
                initialView={{ view: 'changes' }} sessionIdForAugmentation={null} />
        </ModalProvider>);
        try {
            await vi.waitFor(() => expect(screen.findAllByType(HunkContextMenu)).toHaveLength(1));
            expect(screen.findByType(DiffViewer).props.virtualized).toBe(true);
            const menu = screen.findByType(HunkContextMenu);
            expect(menu.props.review.actions.comment).toEqual(expect.any(Function));
            await act(async () => { menu.props.review.actions.comment(menu.props.hunk); });
            expect(screen.findAllByType(ReviewCommentInlineComposer)).toHaveLength(1);
        } finally { await screen.unmount(); }
    });

    it('opens the inline comment composer at an editor selection and anchors a dirty buffer to the saved bytes', async () => {
        fixture.storage.getState().applySettingsLocal({ experiments: true, featureToggles: { 'scm.writeOperations': true,
            'files.reviewComments': true, 'files.diffSyntaxHighlighting': false, 'files.editor': true } });
        const screen = await fixture.render(<ModalProvider>
            <WorkspaceFileDetailsView scopeId="project:editor-comment" scope={fixture.scope} filePath={filePath}
                sessionIdForAugmentation={null} />
        </ModalProvider>);
        try {
            const { FilePageHeader } = await import('../file/FilePageHeader');
            const { FileEditorPanel } = await import('../file/editor/FileEditorPanel');
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('retryLabel'));
            await flushHookEffects({ cycles: 4 });
            await vi.waitFor(() => expect(screen.findByType(FilePageHeader).props.edit?.kind).toBe('edit'));
            await act(async () => { screen.findByType(FilePageHeader).props.edit.onPress(); });
            await flushHookEffects({ cycles: 4 });
            await vi.waitFor(() => expect(screen.findAllByType(FileEditorPanel)).toHaveLength(1));
            // The editor engine is the platform boundary: a dirty buffer with a line typed above the selection.
            const live = `// typed above\n${svg}`;
            const selection = { startLine: 2, endLine: 2, text: 'export const attempts = 3;', rect: { x: 40, y: 60, width: 120, height: 18 } };
            const panel = screen.findByType(FileEditorPanel);
            (panel.props.editorRef as { current: unknown }).current = { getValue: () => live, flushPendingChange: async () => {},
                getSelection: () => selection, subscribeSelection: () => () => {} };
            await act(async () => { panel.props.onReady?.(); });
            await flushHookEffects({ cycles: 2 });
            await vi.waitFor(() => expect(screen.findAllByType(SelectionToolbar)).toHaveLength(1));
            const toolbar = screen.findByType(SelectionToolbar);
            expect(toolbar.props.onComment).toEqual(expect.any(Function));
            await act(async () => { toolbar.props.onComment(); });
            // The page's one inline composer opens in the editor, which stays mounted with its buffer.
            await vi.waitFor(() => expect(screen.findAllByType(ReviewCommentInlineComposer)).toHaveLength(1));
            expect(screen.findAllByType(FileEditorPanel)).toHaveLength(1);
            await act(async () => { screen.findByType(ReviewCommentInlineComposer).props.onChange('Why three?'); });
            await act(async () => { screen.findByType(ReviewCommentInlineComposer).props.onSave(); });
            const drafts = fixture.storage.getState().reviewCommentsDraftsByWorkspaceCacheKey[buildWorkspaceCacheKey(fixture.scope)];
            expect(drafts).toEqual([expect.objectContaining({ source: 'file', filePath, body: 'Why three?',
                anchor: expect.objectContaining({ startLine: 1, endLine: 1 }),
                snapshot: expect.objectContaining({ selectedLines: ['export const attempts = 3;'] }) })]);
            expect(screen.findAllByType(ReviewCommentInlineComposer)).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it('gives the bottom seat to the working capsule after a phone Ask is sent, and takes it back when the turn ends', async () => {
        viewport.width = 390;
        viewport.height = 844;
        const { SurfaceStateSizeProvider } = await import('@/components/ui/surfaces/surfaceStateSize');
        const { PhoneAskSheetProvider } = await import('@/components/sessions/composer/phoneAsk/phoneAskSheetState');
        const sheet = (phase: 'closed' | 'open' | 'working') => ({ phase, open: () => {}, close: () => {}, sent: () => {}, finish: () => {} });
        const page = (phase: 'closed' | 'open' | 'working') => <ModalProvider><PhoneAskSheetProvider value={sheet(phase)}>
            <SurfaceStateSizeProvider size="phone">
                <WorkspaceFileDetailsView scopeId="project:phone-ask-capsule" scope={fixture.scope} filePath={filePath}
                    sessionIdForAugmentation={null} />
            </SurfaceStateSizeProvider>
        </PhoneAskSheetProvider></ModalProvider>;
        let setPhase: (phase: 'closed' | 'open' | 'working') => void = () => {};
        function Harness() {
            const [phase, set] = React.useState<'closed' | 'open' | 'working'>('closed');
            setPhase = set;
            return page(phase);
        }
        const screen = await fixture.render(<Harness />);
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('retryLabel'));
            await flushHookEffects({ cycles: 4 });
            expect(screen.findHostByTestId('file-page-toolbar')).not.toBeNull();
            await act(async () => { setPhase('working'); });
            await flushHookEffects({ cycles: 2 });
            expect(screen.findHostByTestId('file-page-toolbar')).toBeNull();
            await act(async () => { setPhase('closed'); });
            await flushHookEffects({ cycles: 2 });
            expect(screen.findHostByTestId('file-page-toolbar')).not.toBeNull();
        } finally { await screen.unmount(); }
    });

    it('seats the phone selection bar above the floating tab bar, in place of the page toolbar', async () => {
        viewport.width = 390;
        viewport.height = 844;
        const { SessionCockpitBottomChromeHeightContext } = await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
        const { SurfaceStateSizeProvider } = await import('@/components/ui/surfaces/surfaceStateSize');
        const { SelectionActionBar } = await import('@/components/ui/selection/SelectionActionBar');
        const { StyleSheet } = await import('react-native');
        // The code view's DOM selection is the boundary: one selected row of the read body.
        const root = document.createElement('div');
        const line = document.createElement('div');
        line.id = 'file-view-f:1';
        line.append(document.createTextNode('export const attempts = 3;'));
        root.append(line);
        document.body.append(root);
        const range = document.createRange();
        range.selectNodeContents(line);
        range.getBoundingClientRect = () => new DOMRect(20, 30, 160, 20);
        range.getClientRects = () => [new DOMRect(20, 30, 160, 20)] as unknown as DOMRectList;
        const tabBarHeight = 84;
        const screen = await fixture.render(<ModalProvider><SessionCockpitBottomChromeHeightContext.Provider value={tabBarHeight}>
            <SurfaceStateSizeProvider size="phone">
                <WorkspaceFileDetailsView scopeId="project:phone-selection" scope={fixture.scope} filePath={filePath}
                    sessionIdForAugmentation={null} />
            </SurfaceStateSizeProvider>
        </SessionCockpitBottomChromeHeightContext.Provider></ModalProvider>, { createNodeMock: node => node.type === 'View' ? root : null });
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('retryLabel'));
            await flushHookEffects({ cycles: 4 });
            expect(screen.findHostByTestId('file-page-toolbar')).not.toBeNull();
            window.getSelection()!.removeAllRanges();
            window.getSelection()!.addRange(range);
            await act(async () => { document.dispatchEvent(new Event('selectionchange')); });
            await vi.waitFor(() => expect(screen.findByType(SelectionActionBar).props.visible).toBe(true));
            await flushHookEffects({ cycles: 2 });
            // The floating tab bar covers the page's bottom: the bar clears it, and the page toolbar steps aside.
            expect(StyleSheet.flatten(screen.findByType(SelectionActionBar).parent?.props.style)).toMatchObject({ bottom: tabBarHeight });
            expect(screen.findHostByTestId('file-page-toolbar')).toBeNull();
            // ✕ puts the bar away until the selection changes, and the page toolbar comes back.
            await screen.pressByTestIdAsync('selection-bar-dismiss');
            await flushHookEffects({ cycles: 2 });
            expect(screen.findByType(SelectionActionBar).props.visible).toBe(false);
            expect(screen.findHostByTestId('file-page-toolbar')).not.toBeNull();
        } finally { await screen.unmount(); root.remove(); window.getSelection()?.removeAllRanges(); }
    });

    it.each([
        ['View', 'src/retry.ts', 'export const attempts = 3;\n'],
        ['Preview', 'README.md', '# Retry\n\nThe attempts stay at three.\n'],
        ['Changes', 'src/retry.ts', 'export const attempts = 3;\n'],
    ] as const)('ends the phone %s above the page toolbar and the tab bar, and makes that room once', async (view, path, text) => {
        viewport.width = 390;
        viewport.height = 844;
        const { SessionCockpitBottomChromeHeightContext } = await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
        const { PageBottomBarSeatProvider } = await import('@/components/ui/layout/useFloatingChromeClearance');
        const { ComposerKeyboardFloatingInset } = await import('@/components/sessions/keyboardAvoidance/ComposerKeyboardFloatingInset');
        const { SurfaceStateSizeProvider } = await import('@/components/ui/surfaces/surfaceStateSize');
        const { StyleSheet } = await import('react-native');
        const tabBarHeight = 84;
        const barHeight = 52;
        transfer = createSessionFileNativeTransferBoundary({ bytes: new TextEncoder().encode(text), name: path });
        if (view === 'Changes') fixture.storage.getState().updateWorkspaceScmSnapshot(fixture.scope, fileViewSnapshot({ entries: [
            ScmWorkingEntrySchema.parse({ path, kind: 'modified', includeStatus: ' ', pendingStatus: 'M', hasPendingDelta: true }),
        ] }));
        if (view === 'Changes') scmDiff = 'diff --git a/src/retry.ts b/src/retry.ts\n--- a/src/retry.ts\n+++ b/src/retry.ts\n@@ -1 +1 @@\n-export const attempts = 2;\n+export const attempts = 3;\n';
        let openFind: (query: string) => void = () => {};
        function PhoneFile() {
            const [seed, setSeed] = React.useState<import('@/components/appShell/panes/fileFindSeedHandoff').FileFindSeed | null>(null);
            openFind = (query) => setSeed({ query, options: { matchCase: false, regex: false }, target: { kind: 'file', path } });
            return <ModalProvider><SessionCockpitBottomChromeHeightContext.Provider value={tabBarHeight}>
                <PageBottomBarSeatProvider><SurfaceStateSizeProvider size="phone">
                    <WorkspaceFileDetailsView scopeId={`project:phone-foot-${view}`} scope={fixture.scope} filePath={path}
                        initialView={view === 'Changes' ? { view: 'changes' } : undefined} sessionIdForAugmentation={null}
                        findSeed={seed} onFindSeedConsumed={() => setSeed(null)} />
                </SurfaceStateSizeProvider></PageBottomBarSeatProvider>
            </SessionCockpitBottomChromeHeightContext.Provider></ModalProvider>;
        }
        const screen = await fixture.render(<PhoneFile />);
        // The room after the body's last line: what the scrolling surface's own content is padded by.
        const room = () => screen.findAll((node) => typeof node.type === 'string'
            && (node.props.testID ?? node.props['data-testid']) === 'file-details-scroll')
            .flatMap((scroller) => scroller.findAll((node) => typeof node.type === 'string'))
            .map((node) => [node.props.style, node.props.contentContainerStyle].map((style) => Number(StyleSheet.flatten(style)?.paddingBottom) || 0))
            .flat().reduce((sum, value) => sum + value, 0);
        const layout = async (testID: string, height: number) => {
            let host = screen.findHostByTestId(testID);
            while (host && typeof host.props.onLayout !== 'function') host = host.parent;
            await act(async () => { host?.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height } } }); });
        };
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(view === 'Preview' ? 'attempts stay' : 'attempts'));
            await flushHookEffects({ cycles: 4 });
            const bar = view === 'Changes' ? 'file-review-bar' : 'file-page-toolbar';
            await vi.waitFor(() => expect(screen.findHostByTestId(bar)).not.toBeNull());
            await layout(bar, view === 'Changes' ? tabBarHeight + barHeight : barHeight);
            const covered = view === 'Changes' ? 0 : tabBarHeight + barHeight;
            // The body's own inset (at most one page gutter) comes on top of what the bars cover, and nothing else does.
            expect(room()).toBeGreaterThanOrEqual(covered);
            expect(room()).toBeLessThanOrEqual(covered + 16);
            if (view !== 'View') return;
            // Find takes the toolbar's place and reaches higher: the body ends above it while it is open.
            await act(async () => openFind('attempts'));
            await flushHookEffects({ cycles: 2 });
            await act(async () => { screen.findByType(ComposerKeyboardFloatingInset).props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 120 } } }); });
            expect(room()).toBeGreaterThanOrEqual(tabBarHeight + 120);
            expect(room()).toBeLessThanOrEqual(tabBarHeight + 120 + 16);
        } finally { await screen.unmount(); }
    });

    it('seats the phone selection bar above the Edit key row, so Save stays reachable while lines are selected', async () => {
        viewport.width = 390;
        viewport.height = 844;
        const { SessionCockpitBottomChromeHeightContext } = await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
        const { PageBottomBarSeatProvider } = await import('@/components/ui/layout/useFloatingChromeClearance');
        const { SurfaceStateSizeProvider } = await import('@/components/ui/surfaces/surfaceStateSize');
        const { SelectionActionBar } = await import('@/components/ui/selection/SelectionActionBar');
        const { FilePageHeader } = await import('../file/FilePageHeader');
        const { FileEditorPanel } = await import('../file/editor/FileEditorPanel');
        const { StyleSheet } = await import('react-native');
        const tabBarHeight = 84;
        const keyRowHeight = 44;
        const screen = await fixture.render(<ModalProvider><SessionCockpitBottomChromeHeightContext.Provider value={tabBarHeight}>
            <PageBottomBarSeatProvider><SurfaceStateSizeProvider size="phone">
                <WorkspaceFileDetailsView scopeId="project:phone-edit-selection" scope={fixture.scope} filePath={filePath}
                    sessionIdForAugmentation={null} />
            </SurfaceStateSizeProvider></PageBottomBarSeatProvider>
        </SessionCockpitBottomChromeHeightContext.Provider></ModalProvider>);
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('retryLabel'));
            await flushHookEffects({ cycles: 4 });
            await vi.waitFor(() => expect(screen.findByType(FilePageHeader).props.edit?.kind).toBe('edit'));
            await act(async () => { screen.findByType(FilePageHeader).props.edit.onPress(); });
            await flushHookEffects({ cycles: 4 });
            await vi.waitFor(() => expect(screen.findAllByType(FileEditorPanel)).toHaveLength(1));
            // The editor engine is the platform boundary: one selected line.
            const selection = { startLine: 1, endLine: 1, text: 'export const attempts = 3;', rect: { x: 40, y: 60, width: 120, height: 18 } };
            const panel = screen.findByType(FileEditorPanel);
            (panel.props.editorRef as { current: unknown }).current = { getValue: () => svg, flushPendingChange: async () => {},
                getSelection: () => selection, subscribeSelection: () => () => {} };
            await act(async () => { panel.props.onReady?.(); });
            await flushHookEffects({ cycles: 2 });
            // The key row pads by the tab bar, so its box reaches from the page's bottom to its top edge.
            const keyRow = screen.findHostByTestId('code-editor-accessory');
            expect(keyRow).not.toBeNull();
            // The seat report rides the sticky footer that wraps the bar (`EditorAccessoryBar`), so its layout is the nearest ancestor that takes one.
            let footer = keyRow?.parent ?? null;
            while (footer && typeof footer.props.onLayout !== 'function') footer = footer.parent;
            expect(footer).not.toBeNull();
            await act(async () => { footer?.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: tabBarHeight + keyRowHeight } } }); });
            await vi.waitFor(() => expect(screen.findByType(SelectionActionBar).props.visible).toBe(true));
            await flushHookEffects({ cycles: 2 });
            // The key row is in flow and cannot step aside; the selection's bar is the one that floats, so it rides above.
            const bottom = StyleSheet.flatten(screen.findByType(SelectionActionBar).parent?.props.style).bottom as number;
            expect(bottom).toBeGreaterThan(tabBarHeight + keyRowHeight);
        } finally { await screen.unmount(); }
    });

    it('composes raw Markdown editing like code: Ask on ready, language binding, and the typed phone accessory', async () => {
        viewport.width = 390;
        const markdownPath = 'README.md';
        const markdown = '# Retry\n\nThe attempts stay at three.\n';
        transfer = createSessionFileNativeTransferBoundary({ bytes: new TextEncoder().encode(markdown), name: markdownPath });
        fixture.storage.getState().applySettingsLocal({ experiments: true, featureToggles: { 'scm.writeOperations': true,
            'files.reviewComments': false, 'files.diffSyntaxHighlighting': false, 'files.editor': true, 'files.markdownRichEditor': false } });
        const { SurfaceStateSizeProvider } = await import('@/components/ui/surfaces/surfaceStateSize');
        const { SelectionActionBar } = await import('@/components/ui/selection/SelectionActionBar');
        const { FilePageHeader } = await import('../file/FilePageHeader');
        const { FileMarkdownEditorPanel } = await import('../file/editor/FileEditorPanel');
        const screen = await fixture.render(<ModalProvider><SurfaceStateSizeProvider size="phone">
            <WorkspaceFileDetailsView scopeId="project:raw-markdown" scope={fixture.scope} filePath={markdownPath}
                sessionIdForAugmentation={null} />
        </SurfaceStateSizeProvider></ModalProvider>);
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('attempts stay'));
            await flushHookEffects({ cycles: 4 });
            await vi.waitFor(() => expect(screen.findByType(FilePageHeader).props.edit?.kind).toBe('edit'));
            await act(async () => { screen.findByType(FilePageHeader).props.edit.onPress(); });
            await flushHookEffects({ cycles: 4 });
            await vi.waitFor(() => expect(screen.findAllByType(FileMarkdownEditorPanel)).toHaveLength(1));
            // The engine is the platform boundary: a ready raw handle with one selected line.
            const onPointerPosition = vi.fn(() => () => {});
            const selection = { startLine: 3, endLine: 3, text: 'The attempts stay at three.', rect: { x: 40, y: 60, width: 120, height: 18 } };
            const panel = screen.findByType(FileMarkdownEditorPanel);
            (panel.props.editorRef as { current: unknown }).current = { getValue: () => markdown, flushPendingChange: async () => {},
                getSelection: () => selection, subscribeSelection: () => () => {}, onPointerPosition };
            await act(async () => { panel.props.onReady?.(); });
            await flushHookEffects({ cycles: 2 });
            // Ask reaches the raw Markdown selection through the page's one control, and the page's one language
            // controller bound this ready engine, as it does for code.
            await vi.waitFor(() => expect(screen.findByType(SelectionActionBar).props.visible).toBe(true));
            expect(onPointerPosition).toHaveBeenCalled();
            // The phone key row is handed the page's language-intelligence port (Suggest / Expand / Shrink).
            expect(screen.findByType(FileMarkdownEditorPanel).props.accessory?.languageIntelligence).toBeTruthy();
        } finally { await screen.unmount(); }
    });

    it('keeps the read view up until the editor reports ready, then swaps to the editor', async () => {
        const screen = await fixture.render(<ModalProvider>
            <WorkspaceFileDetailsView scopeId="project:edit-swap" scope={fixture.scope} filePath={filePath}
                sessionIdForAugmentation={null} />
        </ModalProvider>);
        try {
            const { FilePageHeader } = await import('../file/FilePageHeader');
            const { FileContentPanel } = await import('../file/FileContentPanel');
            const { FileEditorPanel } = await import('../file/editor/FileEditorPanel');
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('retryLabel'));
            await flushHookEffects({ cycles: 4 });
            await vi.waitFor(() => expect(screen.findByType(FilePageHeader).props.edit?.kind).toBe('edit'));
            await act(async () => { screen.findByType(FilePageHeader).props.edit.onPress(); });
            await flushHookEffects({ cycles: 4 });
            // The engine is still loading (a cold Monaco has not booted): the editor mounts beneath, unseen and
            // untouchable, while the code view the person was reading stays on screen (P4 §3.5, files lab ED1).
            await vi.waitFor(() => expect(screen.findAllByType(FileEditorPanel)).toHaveLength(1));
            expect(screen.findAllByType(FileContentPanel)).toHaveLength(1);
            const warming = screen.findByTestId('file-details-editor-warming');
            expect(warming?.props.pointerEvents).toBe('none');
            // The engine reports ready: one swap, the read view leaves and the editor is the body.
            await act(async () => { screen.findByType(FileEditorPanel).props.onReady?.(); });
            await flushHookEffects({ cycles: 2 });
            expect(screen.findAllByType(FileContentPanel)).toHaveLength(0);
            expect(screen.findByTestId('file-details-editor-warming')).toBeNull();
            expect(screen.findAllByType(FileEditorPanel)).toHaveLength(1);
        } finally { await screen.unmount(); }
    });
});
