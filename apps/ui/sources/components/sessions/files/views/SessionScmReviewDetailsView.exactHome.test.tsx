import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { flushHookEffects, invokeTestInstanceHandler, type renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionFilesViewFixture, fileViewSnapshot, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from './sessionFilesViewTestkit';

let recycler: import('@/dev/testkit/mocks/legendList').CapturingLegendListMockState;
installSessionFilesViewBoundaries({ platformOS: 'web', onRecycler: state => { recycler = state; } });
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>>;
beforeAll(prepareSessionFilesViewTestkit);
afterEach(async () => {
    vi.unstubAllGlobals();
    standardCleanup();
    if (fixture) {
        const { retireScmDiffSummaryScope } = await import('@/sync/ops/scmDiffSummary/generate');
        retireScmDiffSummaryScope({ serverId: fixture.scope.serverId, accountId: 'alice' });
    }
    await fixture?.dispose();
});

function snapshotWithFile(path: string) {
    return fileViewSnapshot({ rootPath: '/tmp/repo', entries: [{
        path, kind: 'modified', includeStatus: 'unmodified', pendingStatus: 'modified',
        hasIncludedDelta: false, hasPendingDelta: true, previousPath: null,
        stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 1, pendingRemoved: 0, isBinary: false },
    }], capabilities: { readDiffFile: true, writeCommit: true } });
}

/** The review list is one of several lists on the page; the recycler tells this one that it has drawn. */
function loadReviewList(screen: Awaited<ReturnType<typeof renderScreen>>) {
    const list = screen.root.findAll(node => node.props.testID === 'scm-review-list' && typeof node.props.onLoad === 'function')[0];
    if (!list) throw new Error('Expected the review list');
    list.props.onLoad({ elapsedTimeInMs: 0 });
}

/** A checkout answers counts alone until a list asks for its files. */
async function answerScmStatus(request: Readonly<{ payload: unknown }>, snapshot: ReturnType<typeof snapshotWithFile>) {
    const { readScmSnapshotCounts } = await import('@/scm/refresh/scmEntriesDemand');
    const asked = request.payload as Readonly<{ detail?: string; entriesPage?: unknown }>;
    return { success: true, snapshot: asked.detail === 'summary' ? readScmSnapshotCounts(snapshot)
        : asked.entriesPage ? { ...snapshot, entriesPage: { totalFiles: snapshot.entries.length, nextCursor: null } } : snapshot };
}

describe('SessionScmReviewDetailsView (exact Home)', () => {
    it.each([
        { reviewPath: 'shared/a.txt', filesPath: null },
        { reviewPath: 'nested/a.txt', filesPath: 'a.txt' },
    ])('reads the file opened from a subfolder Session Review ($reviewPath)', async ({ reviewPath, filesPath }) => {
        const snapshot = snapshotWithFile(reviewPath);
        const { toTestIdSafeValue } = await import('@/utils/ui/toTestIdSafeValue');
        const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
        const { transferMachine } = await import('../sessionFileTransferTestkit');
        const { SessionScmReviewDetailsView } = await import('./SessionScmReviewDetailsView');
        const { SessionFileDetailsView } = await import('./SessionFileDetailsView');
        const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
        const { createSessionPaneScopeId } = await import('@/components/sessions/panes/sessionPaneScopeId');
        const { createWorkspaceFileDetailsTab } = await import('@/components/appShell/panes/details/fileDetailsTab');
        const { readFileTabChanges } = await import('@/components/sessions/panes/url/sessionPaneUrlState');
        const { readWorkspaceFileLinkView } = await import('@/utils/url/sessionFileDeepLink');
        const { createSessionFileNativeTransferBoundary, SESSION_FILE_MACHINE_CARRIER_ORIGIN } = await import('../sessionFileNativeTransferTestkit');
        const transfer = createSessionFileNativeTransferBoundary({ bytes: new TextEncoder().encode('right file'), name: 'a.txt' });
        fixture = await createSessionFilesViewFixture({
            rootPath: '/tmp/repo/nested',
            machine: transferMachine({ id: 'm1', storageMode: 'plain' }),
            machineCarrierOrigin: SESSION_FILE_MACHINE_CARRIER_ORIGIN, request: transfer.request,
            rpc: request => {
                if (request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT) return answerScmStatus(request, snapshot);
                if (request.method === RPC_METHODS.STAT_FILE) return { success: true, exists: true, kind: 'file', sizeBytes: 10 };
                return transfer.rpc(request);
            },
        });
        fixture.setSnapshot(snapshot);
        const { id: sessionId } = fixture.session;
        const { serverId } = fixture.scope;
        const scopeId = createSessionPaneScopeId(sessionId, serverId);
        let pane: ReturnType<typeof useAppPaneScope> | undefined;
        function Host() {
            pane = useAppPaneScope(scopeId);
            const resource = pane.scopeState?.details.tabs.find(tab => tab.key === pane?.scopeState?.details.activeTabKey)?.resource;
            const path = resource && typeof resource === 'object' && 'path' in resource && typeof resource.path === 'string'
                ? resource.path : null;
            return <>
                <SessionScmReviewDetailsView sessionId={sessionId} serverId={serverId} scopeId={scopeId}
                    target={{ comparison: { kind: 'workingTree' }, view: 'files' }} />
                {path && <SessionFileDetailsView sessionId={sessionId} serverId={serverId} scopeId={scopeId}
                    filePath={path} initialView={readWorkspaceFileLinkView(resource)} initialChanges={readFileTabChanges(resource)} />}
            </>;
        }
        const screen = await fixture.render(<Host />);
        const filesTab = filesPath ? createWorkspaceFileDetailsTab(filesPath) : null;
        const draft = { accountId: 'alice', isEditingFile: true, editorOriginalHash: null, editorText: 'unsaved from Files' };
        if (filesTab) await act(async () => {
            pane!.openDetailsTab(filesTab, { intent: 'pinned', present: false });
            pane!.setDetailsTabState(filesTab.key, draft);
        });
        const row = `scm-change-row-${toTestIdSafeValue(reviewPath)}`;
        await vi.waitFor(() => expect(screen.findByTestId(row)).not.toBeNull());
        await act(async () => invokeTestInstanceHandler(screen.findHostByTestId(row), 'onDoubleClick', {}));
        const absolutePath = `/tmp/repo/${reviewPath}`;
        await vi.waitFor(() => expect(fixture.requests.filter(request => request.method === RPC_METHODS.STAT_FILE)
            .map(request => request.payload)).toContainEqual(expect.objectContaining({ path: absolutePath })));
        await vi.waitFor(() => expect(pane?.scopeState?.details.tabs.find(tab => tab.key === pane?.scopeState?.details.activeTabKey)?.resource)
            .toMatchObject({ fileView: 'changes' }));
        expect(pane?.scopeState?.details.tabs.filter(tab => tab.kind === 'file')).toHaveLength(1);
        expect(pane?.scopeState?.details.tabs.find(tab => tab.key === pane?.scopeState?.details.activeTabKey)?.resource)
            .toMatchObject({ path: reviewPath, rootPath: '/tmp/repo' });
        if (!filesTab) {
            const { getActionSpec } = await import('@happier-dev/protocol/actions/actionSpecs');
            const method = getActionSpec('daemon.filesystem.readFile').bindings?.rpcMethod;
            await act(async () => pane!.patchDetailsTabState(pane!.scopeState!.details.activeTabKey!, { view: { mode: 'file' } }));
            await vi.waitFor(() => expect(fixture.requests.filter(request => request.method === method)
                .map(request => request.payload)).toContainEqual(expect.objectContaining({ path: absolutePath })));
        }
        if (filesTab) {
            expect(pane?.scopeState?.details.activeTabKey).toBe(filesTab.key);
            expect(pane?.scopeState?.details.tabState[filesTab.key]).toMatchObject(draft);
        }
    });

    it.each([
        { contentHeight: 769, expectedTop: 300, revealBeforeLoad: false },
        { contentHeight: 654, expectedTop: 250, revealBeforeLoad: false },
        { contentHeight: 769, expectedTop: 0, revealBeforeLoad: true },
    ])('restores a captured working-tree comparison on a newly measured Files viewport ($contentHeight → $expectedTop)', async ({ contentHeight, expectedTop, revealBeforeLoad }) => {
        // Browser layout is the boundary: a newly mounted recycler initially has no scroll range.
        const frames: FrameRequestCallback[] = [];
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
        vi.stubGlobal('cancelAnimationFrame', vi.fn());
        const createViewport = (scrollHeight: number) => {
            let top = 0;
            return { clientHeight: 404, scrollHeight, clientWidth: 900, scrollWidth: 900, parentElement: null,
                style: { setProperty: vi.fn() }, querySelectorAll: () => [],
                get scrollTop() { return top; },
                set scrollTop(value: number) { top = Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight)); },
            };
        };
        let scroller = createViewport(769);
        vi.stubGlobal('window', { document: { querySelector: (selector: string) => selector === '[data-testid="scm-review-list"]' ? scroller : null },
            getComputedStyle: () => ({ overflowY: 'auto', overflowX: 'hidden' }) });
        const flushFrame = async () => {
            const pending = frames.splice(0);
            await act(async () => { for (const callback of pending) callback(0); });
        };
        fixture = await createSessionFilesViewFixture({ rootPath: '/tmp/repo' });
        const { ScmDiffSummaryResultSchema } = await import('@happier-dev/protocol/scm');
        const { loadSavedScmDiffSummaryResult } = await import('@/sync/ops/scmDiffSummary/generate');
        const result = ScmDiffSummaryResultSchema.parse({ resultId: 'captured-scroll', revision: 0, canUndo: false,
            output: { success: true, resultId: 'captured-scroll', revision: 0, sourceKey: 'captured-scroll',
                metadata: { sourceKey: 'captured-scroll', source: { kind: 'workingTree' } }, requestedOutputs: ['walkthrough'],
                comparison: { id: 'captured-scroll', source: { kind: 'workingTree' }, repository: { rootPath: '/tmp/repo' }, endpoints: {},
                    inventory: { state: 'complete', reasons: [], files: [{ path: 'README.md', changeKind: 'modified',
                        binary: false, generated: false, lockfile: false,
                        evidence: { state: 'available', unifiedDiff: 'diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-before\n+after\n' }, occurrences: [{
                            id: 'readme-change', alias: 'c1', path: 'README.md', position: 0,
                            before: { startLine: 1, lineCount: 1 }, after: { startLine: 1, lineCount: 1 },
                        }] }] } },
                outputs: { walkthrough: { state: 'pending' } },
                analysis: { suppliedChangeRefs: [], analysedChangeRefs: [], remainingChangeRefs: ['readme-change'] } } });
        loadSavedScmDiffSummaryResult({ cwd: '/tmp/repo', sessionId: 's1', scope: { serverId: fixture.scope.serverId, accountId: 'alice' }, result, savedAtMs: 1 });
        const { SessionScmReviewDetailsView } = await import('./SessionScmReviewDetailsView');
        const { ChangedFilesReview } = await import('@/components/workspaces/scm/review/ChangedFilesReview');
        const { readSessionScmReviewTarget } = await import('@/components/sessions/panes/url/sessionPaneUrlState');
        function Host() {
            const [target, setTarget] = React.useState<import('@/components/sessions/panes/details/sessionDetailsTabBuilders').SessionScmReviewTarget>({
                comparison: { kind: 'workingTree', comparisonId: 'captured-scroll' }, view: 'files',
            });
            return <SessionScmReviewDetailsView sessionId="s1" serverId={fixture.scope.serverId} scopeId="session:s1" target={target}
                onOpenDetailsTab={tab => { if (tab.kind === 'scmReview') setTarget(readSessionScmReviewTarget(tab.resource)); }} />;
        }
        const screen = await fixture.render(<Host />);
        // The recycler names the element it scrolls.
        recycler.refHandle.getScrollableNode.mockImplementation(() => scroller);
        await flushFrame();
        // The saved comparison shows once the Home's Account is bound.
        await vi.waitFor(() => expect(screen.findByTestId('scm-change-collapse-README.md')).not.toBeNull());
        await screen.pressByTestIdAsync('scm-change-collapse-README.md');
        for (let frame = 0; frame < 12; frame += 1) await flushFrame();
        scroller.scrollTop = 300;
        recycler.refHandle.scrollToOffset.mockImplementation(({ offset }: { offset: number }) => {
            scroller.scrollTop = offset;
            return Promise.resolve();
        });
        await act(async () => invokeTestInstanceHandler(screen.findHostByTestId('scm-review-list'), 'onScroll', {
            nativeEvent: { contentOffset: { y: 300 } },
        }));
        await screen.pressByTestIdAsync('scm-comparison-view:walkthrough');
        const detachedScroller = scroller;
        scroller = createViewport(404);
        await screen.pressByTestIdAsync('scm-comparison-view:files');
        expect(screen.findByType(ChangedFilesReview).props.initialScrollTop).toBe(300);
        await act(async () => invokeTestInstanceHandler(screen.findHostByTestId('scm-review-list'), 'onScroll', {
            nativeEvent: { contentOffset: { y: 0 } },
        }));
        for (let frame = 0; frame < 20; frame += 1) await flushFrame();
        expect(screen.findByType(ChangedFilesReview).props.initialScrollTop).toBe(300);
        expect(scroller.scrollTop).toBe(0);
        scroller.scrollHeight = contentHeight;
        if (revealBeforeLoad) {
            const { activeReviewFileKeyForSession, requestActiveReviewFile } = await import('@/components/workspaces/scm/review/activeReviewFile');
            recycler.refHandle.scrollToIndex.mockClear();
            recycler.refHandle.scrollToIndex.mockImplementation(() => { scroller.scrollTop = 0; return Promise.resolve(); });
            await act(async () => {
                expect(requestActiveReviewFile(activeReviewFileKeyForSession('s1', fixture.scope.serverId), 'README.md')).toBe(true);
            });
            await vi.waitFor(() => expect(recycler.refHandle.scrollToIndex).toHaveBeenCalled());
            for (let frame = 0; frame < 12; frame += 1) await flushFrame();
        }
        await act(async () => loadReviewList(screen));
        for (let frame = 0; frame < 12; frame += 1) await flushFrame();
        expect(scroller.scrollTop).toBe(expectedTop);
        expect(detachedScroller.scrollTop).toBe(300);
        expect(screen.findByType(ChangedFilesReview).props.initialCollapsedPaths).toEqual(revealBeforeLoad ? [] : ['README.md']);
    });
    it('keeps a restored pending comparison count before the live checkout snapshot arrives', async () => {
        const pendingSnapshots: Array<() => void> = [];
        fixture = await createSessionFilesViewFixture({ rootPath: '/tmp/repo', rpc: request =>
            request.method === 'scm.status.snapshot' ? new Promise(resolve => pendingSnapshots.push(() =>
                resolve({ success: true, snapshot: fileViewSnapshot({ rootPath: '/tmp/repo' }) }))) : undefined });
        const { ScmDiffSummaryResultSchema } = await import('@happier-dev/protocol/scm');
        const { loadSavedScmDiffSummaryResult } = await import('@/sync/ops/scmDiffSummary/generate');
        const result = ScmDiffSummaryResultSchema.parse({ resultId: 'restored-pending-count', revision: 0, canUndo: false,
            output: { success: true, resultId: 'restored-pending-count', revision: 0, sourceKey: 'saved-pending-count',
                metadata: { sourceKey: 'saved-pending-count', source: { kind: 'workingTree' } }, requestedOutputs: ['walkthrough'],
                comparison: { id: 'saved-pending-count', source: { kind: 'workingTree' }, repository: { rootPath: '/tmp/repo' }, endpoints: {},
                    inventory: { state: 'complete', reasons: [], files: [{ path: 'src/saved.ts', changeKind: 'modified',
                        binary: false, generated: false, lockfile: false, evidence: { state: 'available', unifiedDiff: '' }, occurrences: [] }] } },
                outputs: { walkthrough: { state: 'pending' } },
                analysis: { suppliedChangeRefs: [], analysedChangeRefs: [], remainingChangeRefs: [] } } });
        loadSavedScmDiffSummaryResult({ cwd: '/tmp/repo', sessionId: 's1', scope: { serverId: fixture.scope.serverId, accountId: 'alice' }, result, savedAtMs: 1 });
        const { SessionScmReviewDetailsView } = await import('./SessionScmReviewDetailsView');
        const { ScmComparisonScopePicker } = await import('@/components/sessions/files/comparison/ScmComparisonScopePicker');
        const screen = await fixture.render(<SessionScmReviewDetailsView sessionId="s1" serverId={fixture.scope.serverId}
            scopeId="session:s1" target={{ comparison: { kind: 'workingTree' }, view: 'walkthrough' }} />);
        try {
            await vi.waitFor(() => expect(screen.findByType(ScmComparisonScopePicker).props.fileCount).toBe(1));
            expect(screen.findByType(ScmComparisonScopePicker).props.options.find((option: { sourceKind: string }) => option.sourceKind === 'workingTree').fileCount).toBe(1);
        } finally {
            await act(async () => {
                for (const complete of pendingSnapshots) complete();
                await flushHookEffects();
            });
        }
    });

    it('promotes a pending file from a historical Walkthrough to working-tree Files through the same focus owner', async () => {
        const snapshot = snapshotWithFile('src/pending.ts');
        fixture = await createSessionFilesViewFixture({ rootPath: '/tmp/repo', rpc: request =>
            request.method === 'scm.status.snapshot' ? answerScmStatus(request, snapshot) : undefined });
        const { WorkspaceScmReviewDetailsView } = await import('@/components/projects/panes/details/views/WorkspaceScmReviewDetailsView');
        const { ChangedFilesReview } = await import('@/components/workspaces/scm/review/ChangedFilesReview');
        const { WorkspaceScmReviewBody } = await import('@/components/projects/scm/WorkspaceScmReviewBody');
        const { activeReviewFileKeyForWorkspace, requestActiveReviewFileForComparison, readActiveReviewFile } = await import('@/components/workspaces/scm/review/activeReviewFile');
        function Host() {
            const [target, setTarget] = React.useState<NonNullable<React.ComponentProps<typeof WorkspaceScmReviewDetailsView>['onSelectTarget']> extends (input: infer T) => void ? T : never>({
                comparison: { kind: 'branch', head: 'feature', base: 'main' }, view: 'walkthrough', explain: false,
            });
            return <WorkspaceScmReviewDetailsView scopeId="project:workspace"
                machineId="m1" serverId={fixture.scope.serverId} rootPath="/tmp/repo" {...target} onSelectTarget={setTarget} />;
        }
        const screen = await fixture.render(<Host />);
        const key = activeReviewFileKeyForWorkspace(fixture.scope);
        expect(requestActiveReviewFileForComparison(key, 'src/pending.ts', { kind: 'workingTree' })).toBe(true);
        const { flushHookEffects } = await import('@/dev/testkit');
        await flushHookEffects({ cycles: 20 });
        // The Files list asks for as many changes as its measured height shows.
        await act(async () => screen.findByType(WorkspaceScmReviewBody).props.onVisibleFileRowCountChange(20));
        await vi.waitFor(() => expect(screen.root.findAllByType(ChangedFilesReview)).toHaveLength(1));
        expect(screen.findByTestId('workspace-walkthrough')).toBeNull();
        expect(screen.findByType(ChangedFilesReview).props.allRepositoryChangedFiles.map((file: { fullPath: string }) => file.fullPath)).toEqual(['src/pending.ts']);
        expect(readActiveReviewFile(key).focusRequest).toMatchObject({ path: 'src/pending.ts' });
        expect(readActiveReviewFile(key).focusRequest?.comparison).toBeUndefined();
    });
    it('uses the same Files and Walkthrough body for a workspace without any Session', async () => {
        // Browser recycler geometry is the platform boundary. The review's actual restoration path must
        // move a new viewport, rather than merely pass the retained offset back into its props.
        const createViewport = () => ({ scrollTop: 0, clientHeight: 404, scrollHeight: 769,
            clientWidth: 900, scrollWidth: 900, parentElement: null,
            style: { setProperty: vi.fn() }, querySelectorAll: () => [],
        });
        let scroller = createViewport();
        vi.stubGlobal('window', { document: { querySelector: (selector: string) => selector === '[data-testid="scm-review-list"]' ? scroller : null },
            getComputedStyle: () => ({ overflowY: 'auto', overflowX: 'hidden' }) });
        const snapshot = snapshotWithFile('src/workspace.ts');
        fixture = await createSessionFilesViewFixture({ rootPath: '/tmp/repo', rpc: (request) =>
            request.method === 'scm.status.snapshot' ? answerScmStatus(request, snapshot) : undefined });
        fixture.setSnapshot(snapshot);
        fixture.storage.setState({ sessions: {} });
        const { WorkspaceScmReviewDetailsView } = await import('@/components/projects/panes/details/views/WorkspaceScmReviewDetailsView');
        const { ChangedFilesReview } = await import('@/components/workspaces/scm/review/ChangedFilesReview');
        const { WorkspaceScmReviewBody } = await import('@/components/projects/scm/WorkspaceScmReviewBody');
        const screen = await fixture.render(<WorkspaceScmReviewDetailsView scopeId="project:workspace-row"
            machineId="m1"
            rootPath="/tmp/repo" serverId={fixture.scope.serverId} view="files" comparison={{ kind: 'workingTree' }} />);
        // The Files list asks for as many changes as its measured height shows.
        await act(async () => screen.findByType(WorkspaceScmReviewBody).props.onVisibleFileRowCountChange(20));
        recycler.refHandle.getScrollableNode.mockImplementation(() => scroller);
        recycler.refHandle.scrollToOffset.mockImplementation(({ offset }: { offset: number }) => {
            scroller.scrollTop = offset;
            return Promise.resolve();
        });
        await vi.waitFor(() => expect((screen.findByType(ChangedFilesReview).props as React.ComponentProps<typeof ChangedFilesReview>)
            .allRepositoryChangedFiles.map((file) => file.fullPath)).toEqual(['src/workspace.ts']));
        const review = screen.findByType(ChangedFilesReview).props as React.ComponentProps<typeof ChangedFilesReview>;
        expect(review.sessionId).toBeUndefined();
        const { activeReviewFileKeyForWorkspace, publishActiveReviewFile, readActiveReviewFile, requestActiveReviewFile } = await import('@/components/workspaces/scm/review/activeReviewFile');
        expect(review.reviewScopeKey).toBe(activeReviewFileKeyForWorkspace(fixture.scope));
        expect(screen.findByTestId('scm-comparison-view:walkthrough')).not.toBeNull();
        const activeKey = activeReviewFileKeyForWorkspace(fixture.scope);
        await act(async () => {
            publishActiveReviewFile(activeKey, { presented: true, activePath: 'src/workspace.ts' });
            // The list must observe the scroll too, so its unmount flush retains it.
            scroller.scrollTop = 300;
            invokeTestInstanceHandler(screen.findHostByTestId('scm-review-list'), 'onScroll', {
                nativeEvent: { contentOffset: { y: 300 } },
            });
        });
        const { t } = await import('@/text');
        const collapse = screen.findHostByTestId('scm-change-collapse-src_workspace.ts');
        if (!collapse) throw new Error('Missing file collapse button');
        expect(collapse.props.role ?? collapse.props.accessibilityRole).toBe('button');
        expect(collapse.props.accessibilityLabel).toBe(`${t('common.collapse')}: src/workspace.ts`);
        expect(collapse.props['aria-expanded']).toBe(true);
        await act(async () => invokeTestInstanceHandler(collapse, 'onPress'));
        const { DiffFilesListView } = await import('@/components/ui/code/diff/DiffFilesListView');
        expect(screen.findByType(DiffFilesListView).props.expandedKeys.has('src/workspace.ts')).toBe(false);
        await screen.pressByTestIdAsync('scm-comparison-view:walkthrough');
        expect(screen.findByTestId('workspace-walkthrough')).not.toBeNull();
        expect(readActiveReviewFile(activeKey)).toMatchObject({ presented: true, activePath: 'src/workspace.ts' });
        const focusBeforeSwitch = readActiveReviewFile(activeKey).focusRequest;
        const detachedScroller = scroller;
        scroller = createViewport();
        await screen.pressByTestIdAsync('scm-comparison-view:files');
        expect(readActiveReviewFile(activeKey).focusRequest).toBe(focusBeforeSwitch);
        const restored = screen.findByType(ChangedFilesReview).props as React.ComponentProps<typeof ChangedFilesReview>;
        expect(restored.initialScrollTop).toBe(300);
        await act(async () => loadReviewList(screen));
        await vi.waitFor(() => expect(scroller.scrollTop).toBe(300));
        expect(detachedScroller.scrollTop).toBe(300);
        expect(restored.initialCollapsedPaths).toEqual(['src/workspace.ts']);
        expect(screen.findByType(DiffFilesListView).props.expandedKeys.has('src/workspace.ts')).toBe(false);
        expect(restored.workspaceScope).toEqual({
            serverId: fixture.scope.serverId, machineId: 'm1', rootPath: '/tmp/repo',
        });
        await screen.pressByTestIdAsync('scm-comparison-view:walkthrough');
        expect(requestActiveReviewFile(activeKey, 'src/workspace.ts')).toBe(true);
        const { flushHookEffects } = await import('@/dev/testkit');
        await flushHookEffects({ cycles: 5 });
        expect(screen.findByTestId('workspace-walkthrough')).toBeNull();
        expect(screen.findByType(DiffFilesListView).props.expandedKeys.has('src/workspace.ts')).toBe(true);
        expect(fixture.requests.filter((request) => request.targetId === 's1')).toEqual([]);
    });
    it('reviews the working tree of the Home named by the route, not a same-id match', async () => {
        const routeSnapshot = snapshotWithFile('src/home-b.ts');
        fixture = await createSessionFilesViewFixture({ rootPath: '/tmp/repo', rpc: (request) =>
            request.method === 'scm.status.snapshot' ? { success: true, snapshot: routeSnapshot } : undefined,
        });
        fixture.setSnapshot(routeSnapshot);
        const { upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
        const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { transferMachine } = await import('../sessionFileTransferTestkit');
        const otherHome = await upsertServerProfile({ serverUrl: 'https://scm-review-other.test' });
        const otherSession = createSessionFixture({
            ...fixture.session, serverId: otherHome.id, updatedAt: fixture.session.updatedAt + 1,
        });
        fixture.storage.setState((state) => ({
            machineListByServerId: { ...state.machineListByServerId, [otherHome.id]: [transferMachine({ id: 'm1', storageMode: 'plain' })] },
        }));
        fixture.storage.getState().applySessions([otherSession]);
        fixture.storage.getState().publishSessionProjectScmSnapshots([{
            sessionId: 's1', serverId: otherHome.id, snapshot: snapshotWithFile('src/home-a.ts'), status: null,
        }]);
        // Both scoped rows exist, while the id-keyed entity holds the other Home.
        const state = fixture.storage.getState();
        expect(state.sessions.s1?.serverId).toBe(otherHome.id);
        expect(state.sessionListRowsByServerId[fixture.scope.serverId]?.s1).toBeTruthy();
        expect(state.sessionListRowsByServerId[otherHome.id]?.s1).toBeTruthy();
        const { SessionScmReviewDetailsView } = await import('./SessionScmReviewDetailsView');
        const { ChangedFilesReview } = await import('@/components/workspaces/scm/review/ChangedFilesReview');
        const { WorkspaceScmReviewBody } = await import('@/components/projects/scm/WorkspaceScmReviewBody');
        const screen = await fixture.render(<SessionScmReviewDetailsView
            sessionId="s1" serverId={fixture.scope.serverId} scopeId="session:s1"
        />);
        await vi.waitFor(() => expect(screen.findByType(ChangedFilesReview).props.snapshot).toBeTruthy());
        const review = screen.findByType(ChangedFilesReview).props as React.ComponentProps<typeof ChangedFilesReview>;
        expect(review.allRepositoryChangedFiles.map(file => file.fullPath)).toEqual(['src/home-b.ts']);
        expect(review.snapshot).toMatchObject(routeSnapshot);
        expect(fixture.requests.filter(request => request.method === 'scm.status.snapshot')).toEqual([
            expect.objectContaining({ targetId: 'm1', payload: expect.objectContaining({ cwd: '/tmp/repo' }) }),
        ]);
    });

    it('draws the destination body until the first Review snapshot arrives', async () => {
        fixture = await createSessionFilesViewFixture({ rootPath: '/tmp/repo', rpc: request =>
            request.method === 'scm.status.snapshot' ? new Promise(() => {}) : undefined });
        const { SessionScmReviewDetailsView } = await import('./SessionScmReviewDetailsView');
        const screen = await fixture.render(<SessionScmReviewDetailsView
            sessionId="s1" serverId={fixture.scope.serverId} scopeId="session:s1"
        />);

        expect(screen.findHostByTestId('session-scm-review-loading-header')).not.toBeNull();
    });

    it('draws the destination body while Review opens a captured comparison', async () => {
        fixture = await createSessionFilesViewFixture({ rootPath: '/tmp/repo' });
        const { SessionScmReviewDetailsView } = await import('./SessionScmReviewDetailsView');
        const screen = await fixture.render(<SessionScmReviewDetailsView
            sessionId="s1" serverId={fixture.scope.serverId} scopeId="session:s1"
            target={{ comparison: { kind: 'session' }, view: 'files' }}
        />);

        expect(screen.findHostByTestId('captured-comparison-loading-header')).not.toBeNull();
    });

    it('says the Machine is offline with Retry, instead of loading without end, when no snapshot can arrive', async () => {
        fixture = await createSessionFilesViewFixture({ rootPath: '/tmp/repo', rpc: request =>
            request.method === 'scm.status.snapshot' ? new Promise(() => {}) : undefined });
        const { SessionScmReviewDetailsView } = await import('./SessionScmReviewDetailsView');
        const lastHeartbeat = Date.now();
        // An inactive heartbeat stays reachable during the presence owner's grace: move only the clock.
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            vi.setSystemTime(lastHeartbeat + 24 * 60 * 60 * 1000);
            const rows = fixture.storage.getState().machineListByServerId[fixture.scope.serverId] ?? [];
            await act(async () => fixture.storage.getState().applyMachines(rows.map(row => ({ ...row, active: false,
                activeAt: lastHeartbeat, seq: row.seq + 1, updatedAt: Date.now() })), true,
                { sourceServerId: fixture.scope.serverId, sourceAccountId: 'alice' }));
            const screen = await fixture.render(<SessionScmReviewDetailsView sessionId="s1" serverId={fixture.scope.serverId} scopeId="session:s1" />);
            await flushHookEffects({ cycles: 12 });
            expect(screen.findByTestId('session-scm-review-loading')).toBeNull();
            expect(screen.findByTestId('session-scm-review-unreachable')).not.toBeNull();
        } finally { vi.useRealTimers(); }
    });
});
