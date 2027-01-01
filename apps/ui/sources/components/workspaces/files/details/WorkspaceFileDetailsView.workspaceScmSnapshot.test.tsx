import * as React from 'react';
import { createHash } from 'node:crypto';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import { ScmStatusSnapshotRequestSchema, ScmWorkingEntrySchema, ScmWorkspaceWatchRequestSchema, type ScmWorkspaceWatchResponse } from '@happier-dev/protocol/scm';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { renderScreen, flushHookEffects, standardCleanup } from '@/dev/testkit';
import { createSessionFilesViewFixture, fileViewSnapshot, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import type { ScmCommitSelectionPatch, ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import type { Settings } from '@/sync/domains/settings/settings';
import { config } from '@/config';

installSessionFilesViewBoundaries({ platformOS: 'android', confirmResult: true });
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: key => key }));
await prepareSessionFilesViewTestkit();
const { FilePageHeader } = await import('@/components/workspaces/files/file/FilePageHeader');
const { FileContentPanel } = await import('@/components/workspaces/files/file/FileContentPanel');
const { FileEditorPanel } = await import('@/components/workspaces/files/file/editor/FileEditorPanel');
const { FileErrorState } = await import('@/components/workspaces/files/file/FileScreenState');
const { KeyboardShortcutProvider } = await import('@/keyboard/KeyboardShortcutProvider');
const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
const { scmDiffCache } = await import('@/scm/diffCache/scmDiffCacheSingleton');
const { buildWorkspaceCacheKey } = await import('@/sync/domains/workspaces/workspaceScope');
const { paneUiState } = await import('@/sync/domains/state/filePaneUiState');

let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>>;
let workspaceSnapshot: ScmWorkingSnapshot;
let workspaceCommitSelectionPatches: ScmCommitSelectionPatch[];
let activeFilePath: string;
let fileText: string;
let fileReadError: RpcError | null;
let fileDiff: string | null;
let fileSize: number;
let stageFails: boolean;
let nextDiff: (() => string) | null;
type OutsideWrites = {
    revision: number;
    connected: boolean;
    observers: Set<(result: ScmWorkspaceWatchResponse) => void>;
    waiting: { sinceRevision: number; reply: (result: ScmWorkspaceWatchResponse) => void } | null;
    statusReads: number;
    unchangedReads: number;
};
let outsideWrites: OutsideWrites | null;

function enableFileFeature(key: 'files.editor' | 'files.reviewComments') {
    const state = fixture.storage.getState();
    state.applySettingsLocal({ featureToggles: { ...state.settings.featureToggles, [key]: true } });
}
function applyFileViewAccountSettings(update: Partial<Settings>) {
    const { applySettingsForScope, settings, settingsScope } = fixture.storage.getState();
    if (!settingsScope) throw new Error('Expected the file-view fixture Account');
    applySettingsForScope(settingsScope, { ...settings, ...update }, 2);
}
function wrapFilePage(element: React.ReactElement) {
    fixture.storage.getState().updateWorkspaceScmSnapshot(fixture.scope, {
        ...workspaceSnapshot,
        entries: workspaceSnapshot.entries.map(entry => ({ ...entry, path: activeFilePath })),
    });
    for (const patch of workspaceCommitSelectionPatches) fixture.storage.getState().upsertWorkspaceScmCommitSelectionPatch(fixture.scope, patch);
    return fixture.wrap(<KeyboardShortcutProvider handlers={{}}><PluginSurfaceFocusEligibilityProvider active>
        {element}
    </PluginSurfaceFocusEligibilityProvider></KeyboardShortcutProvider>);
}
async function renderFileScreen(element: React.ReactElement) {
    const screen = await renderScreen(wrapFilePage(element));
    await flushHookEffects({ cycles: 20 });
    return screen;
}

beforeEach(async () => {
    standardCleanup();
    activeFilePath = 'src/a.txt'; fileText = 'hello'; fileDiff = null; fileSize = 5; stageFails = false; nextDiff = null;
    fileReadError = null;
    workspaceCommitSelectionPatches = [];
    outsideWrites = null;
    workspaceSnapshot = fileViewSnapshot({ rootPath: '/repo', capabilities: {
        readDiffFile: true, writeInclude: true, writeExclude: true, writeCommitPathSelection: true, writeCommitLineSelection: true,
    }, entries: [ScmWorkingEntrySchema.parse({ path: activeFilePath, kind: 'modified', includeStatus: '.', pendingStatus: 'M',
        hasPendingDelta: true, stats: { pendingAdded: 1, pendingRemoved: 1 } })] });
    fixture = await createSessionFilesViewFixture({ rootPath: '/repo', serverIdentityId: 'srv_workspace_snapshot', settings: {
        scmCommitStrategy: 'atomic', actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
            'scm.change.include': ['ui'], 'scm.change.discard': ['ui'],
        } }),
    }, rpc: request => {
        if (outsideWrites && request.method === RPC_METHODS.SCM_WORKSPACE_WATCH) {
            const watch = ScmWorkspaceWatchRequestSchema.parse(request.payload);
            const network = outsideWrites;
            if (!network.connected) return { status: 'cancelled' };
            if (watch.observationOnly) return new Promise<ScmWorkspaceWatchResponse>(reply => network.observers.add(reply));
            if (watch.sinceRevision === undefined) return { status: 'ready', revision: network.revision };
            if (watch.sinceRevision !== network.revision) return { status: 'changed', revision: network.revision };
            const sinceRevision = watch.sinceRevision;
            return new Promise<ScmWorkspaceWatchResponse>(reply => { network.waiting = { sinceRevision, reply }; });
        }
        if (request.method === RPC_METHODS.DAEMON_FILESYSTEM_READ_FILE) {
            if (fileReadError) throw fileReadError;
            return { success: true, content: Buffer.from(fileText).toString('base64') };
        }
        if (request.method === RPC_METHODS.STAT_FILE) return { success: true, exists: true, kind: 'file', sizeBytes: fileSize };
        if (request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT) {
            if (!outsideWrites) return { success: true, snapshot: workspaceSnapshot };
            const scan = ScmStatusSnapshotRequestSchema.parse(request.payload);
            const fetchedAt = ++outsideWrites.statusReads;
            if (scan.detail) return { success: true, snapshot: { ...workspaceSnapshot, entries: [], detail: scan.detail, fetchedAt } };
            const listRevision = 'unchanged-list';
            if (scan.knownListRevision === listRevision) {
                outsideWrites.unchangedReads++;
                return { success: true, unchanged: true };
            }
            return { success: true, snapshot: { ...workspaceSnapshot, fetchedAt, listRevision } };
        }
        if (request.method === RPC_METHODS.SCM_DIFF_FILE) return { success: true, diff: nextDiff ? nextDiff() : fileDiff ?? '' };
        if (request.method === RPC_METHODS.SCM_CHANGE_INCLUDE) return stageFails
            ? { success: false, error: 'Machine fixture could not write the index', errorCode: 'COMMAND_FAILED' }
            : { success: true };
        if (request.method === RPC_METHODS.SCM_CHANGE_DISCARD) return { success: true, entries: [] };
        return { success: false, error: 'Unavailable boundary operation', errorCode: 'FEATURE_UNSUPPORTED' };
    } });
});
afterEach(async () => {
    standardCleanup();
    fixture.storage.getState().clearWorkspaceScmCommitSelectionPaths(fixture.scope);
    fixture.storage.getState().clearWorkspaceScmCommitSelectionPatches(fixture.scope);
    scmDiffCache.invalidateSession(buildWorkspaceCacheKey(fixture.scope));
    paneUiState.remove('workspace:srv1:m1:/repo');
    await fixture.dispose();
});

describe('WorkspaceFileDetailsView (workspace SCM snapshot)', () => {
    it('names the unreachable Home in the file preview warning above captured Changes', async () => {
        fileReadError = new RpcError('server_unreachable', 'server_unreachable');
        const { WorkspaceFileDetailsView } = await import('./WorkspaceFileDetailsView');
        const screen = await renderFileScreen(
            <WorkspaceFileDetailsView scopeId="session:preview-offline" scope={fixture.scope}
                filePath={activeFilePath} sessionIdForAugmentation="s1" initialView={{ view: 'changes' }} />,
        );
        await vi.waitFor(() => {
            expect(screen.findByTestId('file-preview-unavailable-banner')).not.toBeNull();
            expect(screen.getTextContent()).toContain('settingsPlugins.targetSelection.unreachableThisHome');
        });
        expect(screen.getTextContent()).not.toContain('server_unreachable');
    });

    it('states that file details are unavailable when the machine scope is missing', async () => {
        const { WorkspaceFileDetailsView } = await import('./WorkspaceFileDetailsView');
        const screen = await renderFileScreen(
            <WorkspaceFileDetailsView
                scopeId="session:offline-session"
                scope={null}
                filePath={activeFilePath}
                sessionIdForAugmentation="offline-session"
            />,
        );
        expect(screen.findByTestId('file-details-scope-unavailable')).not.toBeNull();
        expect(screen.getTextContent()).toContain('errors.daemonUnavailableBody');
    });

    it('keeps line selection active after the toolbar starts explicit commit selection mode', async () => {
        // Select lines is a commit-selection write: the ⋯ item exists only with SCM writes on.


        fileDiff = 'diff --git a/src/a.txt b/src/a.txt\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1 @@\n-old\n+new\n';
        fileText = 'new';

        const { WorkspaceFileDetailsView } = await import('./WorkspaceFileDetailsView');

        const screen = await renderFileScreen(
            <WorkspaceFileDetailsView
                scopeId="workspace:srv1:m1:/repo"
                scope={fixture.scope}
                filePath={activeFilePath}
                sessionIdForAugmentation={null}
            />,
        );

        await act(async () => {});

        let toolbar = screen.findAllByType(FilePageHeader)[0];
        expect(toolbar?.props.lineSelectionEnabled).toBe(true);
        expect(toolbar?.props.lineSelectionActive).toBe(false);

        await act(async () => {
            toolbar?.props.menuActions.find((action: { id: string }) => action.id === 'selectLines')?.onSelect();
        });

        toolbar = screen.findAllByType(FilePageHeader)[0];
        const contentPanel = screen.findAllByType(FileContentPanel)[0];
        expect(toolbar?.props.lineSelectionActive).toBe(true);
        expect(contentPanel?.props.lineSelectionEnabled).toBe(true);
    });

    it('stages the chosen pending line after Select lines switches from the combined diff', async () => {
        applyFileViewAccountSettings({
            scmCommitStrategy: 'git_staging',
            scmDefaultDiffModeByBackend: { git: 'both' },
        });
        workspaceSnapshot = {
            ...workspaceSnapshot,
            entries: workspaceSnapshot.entries.map(entry => ({
                ...entry, hasIncludedDelta: true, includeStatus: 'M',
                stats: { ...entry.stats, includedAdded: 1, includedRemoved: 1 },
            })),
        };
        const header = 'diff --git a/src/a.txt b/src/a.txt\n--- a/src/a.txt\n+++ b/src/a.txt\n';
        fileDiff = header + '@@ -1 +1 @@\n-index\n+working\n';
        fileText = 'working';

        const { WorkspaceFileDetailsView } = await import('./WorkspaceFileDetailsView');
        const screen = await renderFileScreen(
            <WorkspaceFileDetailsView scopeId="project:combined-diff" scope={fixture.scope}
                filePath={activeFilePath} sessionIdForAugmentation={null} />,
        );
        try {
            const toolbar = () => screen.findByType(FilePageHeader);
            expect(toolbar().props.diffMode).toBe('both');
            const selectLines = toolbar().props.menuActions.find((action: { id: string }) => action.id === 'selectLines');
            expect(selectLines).toBeDefined();
            nextDiff = () => header + '@@ -1 +1 @@\n-staged\n+pending\n';
            await act(async () => { selectLines.onSelect(); });
            await flushHookEffects({ cycles: 20 });
            expect(toolbar().props.diffMode).toBe('pending');
            expect(screen.findByType(FileContentPanel).props.diffContent).toContain('+pending');
            expect(toolbar().props.lineSelectionActive).toBe(true);
            await act(async () => { screen.findByType(FileContentPanel).props.onToggleLine('additions:1'); });
            await act(async () => { await toolbar().props.onApplySelectedLines(); });
            expect(fixture.requests.filter(request => request.method === RPC_METHODS.SCM_CHANGE_INCLUDE)).toEqual([
                expect.objectContaining({ payload: expect.objectContaining({
                    patch: header + '@@ -1,1 +1,2 @@\n staged\n+pending\n',
                }) }),
            ]);
        } finally { await screen.unmount(); }
    });

    it('owns range selection state and passes it to file content while selecting commit lines', async () => {
        // Select lines is a commit-selection write: the ⋯ item exists only with SCM writes on.


        fileDiff = 'diff --git a/src/a.txt b/src/a.txt\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1 @@\n-old\n+new\n';
        fileText = 'new';

        const { WorkspaceFileDetailsView } = await import('./WorkspaceFileDetailsView');

        const screen = await renderFileScreen(
            <WorkspaceFileDetailsView
                scopeId="workspace:srv1:m1:/repo"
                scope={fixture.scope}
                filePath={activeFilePath}
                sessionIdForAugmentation={null}
            />,
        );

        await act(async () => {});

        let toolbar = screen.findAllByType(FilePageHeader)[0];
        await act(async () => {
            toolbar?.props.menuActions.find((action: { id: string }) => action.id === 'selectLines')?.onSelect();
        });

        toolbar = screen.findAllByType(FilePageHeader)[0];
        let contentPanel = screen.findAllByType(FileContentPanel)[0];
        expect(toolbar?.props.rangeSelectionActive).toBe(false);
        expect(contentPanel?.props.rangeSelectionActive).toBe(false);

        await act(async () => {
            toolbar?.props.onStartRangeSelection();
        });

        toolbar = screen.findAllByType(FilePageHeader)[0];
        contentPanel = screen.findAllByType(FileContentPanel)[0];
        expect(toolbar?.props.rangeSelectionActive).toBe(true);
        expect(contentPanel?.props.rangeSelectionActive).toBe(true);

        await act(async () => {
            contentPanel?.props.onToggleLine('additions:1');
        });

        toolbar = screen.findAllByType(FilePageHeader)[0];
        contentPanel = screen.findAllByType(FileContentPanel)[0];
        expect(toolbar?.props.rangeSelectionActive).toBe(false);
        expect(contentPanel?.props.rangeSelectionActive).toBe(false);
        expect(toolbar?.props.selectedLineCount).toBe(1);
    });

    it('passes explicit review comment mode from the toolbar into markdown file content', async () => {
        enableFileFeature('files.reviewComments');
        activeFilePath = 'README.md';
        fileDiff = null;
        fileText = '# Title\n\nBody';

        const { WorkspaceFileDetailsView } = await import('./WorkspaceFileDetailsView');

        const screen = await renderFileScreen(
            <WorkspaceFileDetailsView
                scopeId="workspace:srv1:m1:/repo"
                scope={fixture.scope}
                filePath="README.md"
                sessionIdForAugmentation={null}
            />,
        );

        await act(async () => {});

        let toolbar = screen.findAllByType(FilePageHeader)[0];
        let contentPanel = screen.findAllByType(FileContentPanel)[0];
        expect(toolbar?.props.reviewCommentsEnabled).toBe(true);
        expect(toolbar?.props.commentModeActive).toBe(false);
        expect(contentPanel?.props.reviewCommentModeActive).toBe(false);

        await act(async () => {
            toolbar?.props.onToggleCommentMode(true);
        });

        toolbar = screen.findAllByType(FilePageHeader)[0];
        contentPanel = screen.findAllByType(FileContentPanel)[0];
        expect(toolbar?.props.commentModeActive).toBe(true);
        expect(contentPanel?.props.reviewCommentModeActive).toBe(true);
    });

    it('clears range selection state when applying or canceling commit line selection', async () => {
        // Select lines is a commit-selection write: the ⋯ item exists only with SCM writes on.


        fileDiff = 'diff --git a/src/a.txt b/src/a.txt\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1 @@\n-old\n+new\n';
        fileText = 'new';

        const { WorkspaceFileDetailsView } = await import('./WorkspaceFileDetailsView');

        const screen = await renderFileScreen(
            <WorkspaceFileDetailsView
                scopeId="workspace:srv1:m1:/repo"
                scope={fixture.scope}
                filePath={activeFilePath}
                sessionIdForAugmentation={null}
            />,
        );

        await act(async () => {});

        let toolbar = screen.findAllByType(FilePageHeader)[0];
        await act(async () => {
            toolbar?.props.menuActions.find((action: { id: string }) => action.id === 'selectLines')?.onSelect();
        });

        let contentPanel = screen.findAllByType(FileContentPanel)[0];
        await act(async () => {
            contentPanel?.props.onToggleLine('additions:1');
        });

        toolbar = screen.findAllByType(FilePageHeader)[0];
        await act(async () => {
            toolbar?.props.onStartRangeSelection();
        });

        expect(screen.findAllByType(FileContentPanel)[0]?.props.rangeSelectionActive).toBe(true);

        toolbar = screen.findAllByType(FilePageHeader)[0];
        await act(async () => {
            await toolbar?.props.onApplySelectedLines();
        });

        expect(screen.findAllByType(FileContentPanel)[0]?.props.rangeSelectionActive).toBe(false);
        expect(screen.findAllByType(FilePageHeader)[0]?.props.lineSelectionActive).toBe(false);

        toolbar = screen.findAllByType(FilePageHeader)[0];
        await act(async () => {
            toolbar?.props.menuActions.find((action: { id: string }) => action.id === 'selectLines')?.onSelect();
        });
        toolbar = screen.findAllByType(FilePageHeader)[0];
        await act(async () => {
            toolbar?.props.onStartRangeSelection();
        });

        expect(screen.findAllByType(FileContentPanel)[0]?.props.rangeSelectionActive).toBe(true);

        toolbar = screen.findAllByType(FilePageHeader)[0];
        await act(async () => {
            toolbar?.props.onClearSelection();
        });

        expect(screen.findAllByType(FileContentPanel)[0]?.props.rangeSelectionActive).toBe(false);
        expect(screen.findAllByType(FilePageHeader)[0]?.props.lineSelectionActive).toBe(false);
    });

    it('shows applied partial commit selection when reopening file details', async () => {

        workspaceCommitSelectionPatches = [{
            path: 'src/a.txt',
            patch: [
                'diff --git a/src/a.txt b/src/a.txt',
                '--- a/src/a.txt',
                '+++ b/src/a.txt',
                '@@ -1 +1 @@',
                '-old',
                '+new',
                '',
            ].join('\n'),
        }];
        fileDiff = 'diff --git a/src/a.txt b/src/a.txt\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1 @@\n-old\n+new\n';
        fileText = 'new';

        const { WorkspaceFileDetailsView } = await import('./WorkspaceFileDetailsView');

        const screen = await renderFileScreen(
            <WorkspaceFileDetailsView
                scopeId="workspace:srv1:m1:/repo"
                scope={fixture.scope}
                filePath={activeFilePath}
                sessionIdForAugmentation={null}
            />,
        );

        await act(async () => {});

        const toolbar = screen.findAllByType(FilePageHeader)[0];
        const contentPanel = screen.findAllByType(FileContentPanel)[0];
        expect(toolbar?.props.lineSelectionActive).toBe(false);
        expect(toolbar?.props.selectedLineCount).toBe(0);
        expect(contentPanel?.props.selectedLineKeys.size).toBe(2);
        expect(contentPanel?.props.lineSelectionEnabled).toBe(false);
        expect(contentPanel?.props.selectedLineKeys).toEqual(new Set(['deletions:1', 'additions:1']));
    });

    it('seeds explicit line selection from an applied partial commit selection', async () => {
        // Select lines is a commit-selection write: the ⋯ item exists only with SCM writes on.


        workspaceCommitSelectionPatches = [{
            path: 'src/a.txt',
            patch: [
                'diff --git a/src/a.txt b/src/a.txt',
                '--- a/src/a.txt',
                '+++ b/src/a.txt',
                '@@ -1 +1 @@',
                '-old',
                '+new',
                '',
            ].join('\n'),
        }];
        fileDiff = 'diff --git a/src/a.txt b/src/a.txt\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1 @@\n-old\n+new\n';
        fileText = 'new';

        const { WorkspaceFileDetailsView } = await import('./WorkspaceFileDetailsView');

        const screen = await renderFileScreen(
            <WorkspaceFileDetailsView
                scopeId="workspace:srv1:m1:/repo"
                scope={fixture.scope}
                filePath={activeFilePath}
                sessionIdForAugmentation={null}
            />,
        );

        await act(async () => {});

        let toolbar = screen.findAllByType(FilePageHeader)[0];
        await act(async () => {
            toolbar?.props.menuActions.find((action: { id: string }) => action.id === 'selectLines')?.onSelect();
        });

        toolbar = screen.findAllByType(FilePageHeader)[0];
        const contentPanel = screen.findAllByType(FileContentPanel)[0];
        expect(toolbar?.props.lineSelectionActive).toBe(true);
        expect(toolbar?.props.selectedLineCount).toBe(2);
        expect(contentPanel?.props.lineSelectionEnabled).toBe(true);
        expect(contentPanel?.props.selectedLineKeys).toEqual(new Set(['deletions:1', 'additions:1']));
    });

    it('keeps explicit line selection active when applying selected lines fails', async () => {
        // Select lines is a commit-selection write: the ⋯ item exists only with SCM writes on.


        stageFails = true;
        applyFileViewAccountSettings({ scmCommitStrategy: 'git_staging' });
        workspaceCommitSelectionPatches = [{
            path: 'src/a.txt',
            patch: [
                'diff --git a/src/a.txt b/src/a.txt',
                '--- a/src/a.txt',
                '+++ b/src/a.txt',
                '@@ -1 +1 @@',
                '-old',
                '+new',
                '',
            ].join('\n'),
        }];
        fileDiff = 'diff --git a/src/a.txt b/src/a.txt\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1 @@\n-old\n+new\n';
        fileText = 'new';

        const { WorkspaceFileDetailsView } = await import('./WorkspaceFileDetailsView');

        const screen = await renderFileScreen(
            <WorkspaceFileDetailsView
                scopeId="workspace:srv1:m1:/repo"
                scope={fixture.scope}
                filePath={activeFilePath}
                sessionIdForAugmentation={null}
            />,
        );

        await act(async () => {});

        let toolbar = screen.findAllByType(FilePageHeader)[0];
        await act(async () => {
            toolbar?.props.menuActions.find((action: { id: string }) => action.id === 'selectLines')?.onSelect();
        });

        toolbar = screen.findAllByType(FilePageHeader)[0];
        expect(toolbar?.props.lineSelectionActive).toBe(true);

        await act(async () => {
            screen.findByType(FileContentPanel).props.onToggleLine('additions:1');
        });
        await act(async () => {
            await screen.findByType(FilePageHeader).props.onApplySelectedLines();
        });

        toolbar = screen.findAllByType(FilePageHeader)[0];
        expect(fixture.requests.filter(request => request.method === RPC_METHODS.SCM_CHANGE_INCLUDE)).toHaveLength(1);
        expect(toolbar?.props.lineSelectionActive).toBe(true);
    });

    it('defaults markdown files to markdown view when the diff is not renderable', async () => {
        activeFilePath = 'README.md';
        fileDiff = 'No changes';
        fileText = '# Title';

        const { WorkspaceFileDetailsView } = await import('./WorkspaceFileDetailsView');

        const screen = await renderFileScreen(
            <WorkspaceFileDetailsView
                scopeId="workspace:srv1:m1:/repo"
                scope={fixture.scope}
                filePath="README.md"
                sessionIdForAugmentation={null}
            />,
        );

        await act(async () => {});

        const toolbar = screen.findAllByType(FilePageHeader)[0];
        expect(toolbar?.props.displayMode).toBe('markdown');
    });

    it('passes workspace file entry kind into refreshWorkspaceFileDetails', async () => {
        const { WorkspaceFileDetailsView } = await import('./WorkspaceFileDetailsView');

        await renderFileScreen(
            <WorkspaceFileDetailsView
                scopeId="workspace:srv1:m1:/repo"
                scope={fixture.scope}
                filePath={activeFilePath}
                sessionIdForAugmentation={null}
            />,
        );

        expect(fixture.requests.filter(request => request.method === RPC_METHODS.SCM_DIFF_FILE)).toEqual([
            expect.objectContaining({ targetId: fixture.scope.machineId, payload: expect.objectContaining({ path: activeFilePath }) }),
        ]);
    });

    it('refreshes file details when the SCM snapshot refreshes with the same file fingerprint', async () => {
        let call = 0;
        const firstDiff = 'diff --git a/src/a.txt b/src/a.txt\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1 @@\n-old\n+first\n';
        const refreshedDiff = 'diff --git a/src/a.txt b/src/a.txt\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1 @@\n-old\n+refreshed\n';
        nextDiff = () => (++call === 1 ? firstDiff : refreshedDiff);

        const { WorkspaceFileDetailsView } = await import('./WorkspaceFileDetailsView');

        const screen = await renderFileScreen(
            <WorkspaceFileDetailsView
                scopeId="workspace:srv1:m1:/repo"
                scope={fixture.scope}
                filePath={activeFilePath}
                sessionIdForAugmentation={null}
            />,
        );
        await act(async () => {});

        expect(screen.findAllByType(FileContentPanel)[0]?.props.diffContent).toBe(firstDiff);
        expect(screen.root.findAllByType('View').some((view) => (
            view.props.style?.position === 'relative'
            && view.props.style?.flex === 1
            && view.props.style?.minHeight === 0
        ))).toBe(true);

        workspaceSnapshot = {
            ...workspaceSnapshot,
            fetchedAt: 2,
        };

        await act(async () => {
            // Filesystem pushes publish changed bytes even when status and line counts are equal.
            fixture.storage.getState().updateWorkspaceScmSnapshot(fixture.scope, workspaceSnapshot, { contentChanged: true });
            await screen.update(wrapFilePage(
                <WorkspaceFileDetailsView
                    scopeId="workspace:srv1:m1:/repo"
                    scope={fixture.scope}
                    filePath={activeFilePath}
                    sessionIdForAugmentation={null}
                />));
        });
        await act(async () => {});

        expect(screen.findAllByType(FileContentPanel)[0]?.props.diffContent).toBe(refreshedDiff);
    });

    it('follows consecutive equal-count writes and a reconnect when the full status list is unchanged', async () => {
        const { WorkspaceFileDetailsView } = await import('./WorkspaceFileDetailsView');
        const { useWorkspaceScmSnapshot } = await import('@/sync/store/scmHooks');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const machine = fixture.storage.getState().machines[fixture.scope.machineId]!;
        let activityAt = machine.activeAt;
        const publishMachine = async (active: boolean) => {
            const row = { ...machine, active, activeAt: ++activityAt, daemonStateVersion: active ? 2 : 1,
                daemonState: active ? { status: 'running' as const, runtimeId: 'replacement-daemon' } : null };
            await publishMachineInventoryForTest({ serverId: fixture.scope.serverId, accountId: 'alice' }, [row]);
        };
        const network: OutsideWrites = outsideWrites = { revision: 1, connected: true, observers: new Set(), waiting: null, statusReads: 0, unchangedReads: 0 };
        fileText = 'zero';
        // A co-present Changes list retains full-list demand, as it does beside an open file.
        function OpenFileAndChanges() {
            useWorkspaceScmSnapshot(fixture.scope);
            return <WorkspaceFileDetailsView scopeId="project:follow" scope={fixture.scope} filePath={activeFilePath} sessionIdForAugmentation={null} initialView={{ view: 'view' }} />;
        }
        const screen = await fixture.render(<KeyboardShortcutProvider handlers={{}}><PluginSurfaceFocusEligibilityProvider active>
            <OpenFileAndChanges />
        </PluginSurfaceFocusEligibilityProvider></KeyboardShortcutProvider>);
        const readShownText = () => screen.findAllByType(FileContentPanel)[0]?.props.fileContent;
        const waitForRead = async (after: number) => {
            await vi.waitFor(() => {
                expect(network.waiting?.sinceRevision).toBe(network.revision);
                expect(network.unchangedReads).toBeGreaterThan(after);
            });
            await flushHookEffects({ cycles: 20 });
        };
        try {
            await vi.waitFor(() => {
                expect(network.waiting?.sinceRevision).toBe(network.revision);
                expect(network.statusReads).toBeGreaterThan(0);
            });
            await flushHookEffects({ cycles: 20 });
            await vi.waitFor(() => expect(readShownText()).toBe(fileText));
            for (const text of ['eins', 'zwei', 'drei']) {
                const before = network.unchangedReads;
                await act(async () => {
                    fileText = text;
                    network.waiting?.reply({ status: 'changed', revision: ++network.revision });
                });
                await waitForRead(before);
                expect.soft(readShownText()).toBe(fileText);
            }

            const before = network.unchangedReads;
            await act(async () => {
                network.connected = false;
                network.waiting?.reply({ status: 'cancelled' });
                network.waiting = null;
                for (const reply of network.observers) reply({ status: 'cancelled' });
                network.observers.clear();
            });
            await vi.waitFor(() => expect(fixture.storage.getState().getWorkspaceScmSnapshotError(fixture.scope)?.errorCode).toBe('cancelled'));
            await act(async () => { await publishMachine(false); });
            fileText = 'vier';
            network.revision++;
            await act(async () => {
                network.connected = true;
                await publishMachine(true);
            });
            await waitForRead(before);
            expect(readShownText()).toBe(fileText);
        } finally {
            await screen.unmount();
        }
    });

    it('does not switch away from file mode while the file editor is active during an SCM refresh', async () => {
        enableFileFeature('files.editor');
        let call = 0;
        const firstDiff = 'diff --git a/src/a.txt b/src/a.txt\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1 @@\n-old\n+first\n';
        const refreshedDiff = 'diff --git a/src/a.txt b/src/a.txt\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1 @@\n-old\n+refreshed\n';
        nextDiff = () => (++call === 1 ? firstDiff : refreshedDiff);

        const { WorkspaceFileDetailsView } = await import('./WorkspaceFileDetailsView');

        const screen = await renderFileScreen(
            <WorkspaceFileDetailsView
                scopeId="workspace:srv1:m1:/repo"
                scope={fixture.scope}
                filePath={activeFilePath}
                sessionIdForAugmentation={null}
            />,
        );
        await act(async () => {
            screen.findByType(FilePageHeader).props?.onDisplayMode?.('file');
        });
        await act(async () => { screen.findByType(FilePageHeader).props.onStartEditingFile(); });
        await act(async () => {
            await screen.update(wrapFilePage(
                <WorkspaceFileDetailsView
                    scopeId="workspace:srv1:m1:/repo"
                    scope={fixture.scope}
                    filePath={activeFilePath}
                    sessionIdForAugmentation={null}
                />));
        });
        expect(screen.findAllByType(FileEditorPanel)).toHaveLength(1);

        workspaceSnapshot = {
            ...workspaceSnapshot,
            fetchedAt: 2,
        };

        await act(async () => {
            // Match the native workspace-change producer rather than advancing only its read clock.
            fixture.storage.getState().updateWorkspaceScmSnapshot(fixture.scope, workspaceSnapshot, { contentChanged: true });
            await screen.update(wrapFilePage(
                <WorkspaceFileDetailsView
                    scopeId="workspace:srv1:m1:/repo"
                    scope={fixture.scope}
                    filePath={activeFilePath}
                    sessionIdForAugmentation={null}
                />));
        });
        await act(async () => {});

        expect(screen.findAllByType(FileEditorPanel)).toHaveLength(1);
    });

    it('keeps the toolbar edit callback stable across unchanged file-detail rerenders', async () => {
        const { WorkspaceFileDetailsView } = await import('./WorkspaceFileDetailsView');
        const onStartEditingFile = vi.fn();

        const screen = await renderFileScreen(
            <WorkspaceFileDetailsView
                scopeId="workspace:srv1:m1:/repo"
                scope={fixture.scope}
                filePath={activeFilePath}
                sessionIdForAugmentation={null}
                onStartEditingFile={onStartEditingFile}
            />,
        );
        await act(async () => {});

        const firstCallback = screen.findByType(FilePageHeader).props?.onStartEditingFile;
        expect(typeof firstCallback).toBe('function');

        await act(async () => {
            await screen.update(wrapFilePage(
                <WorkspaceFileDetailsView
                    scopeId="workspace:srv1:m1:/repo"
                    scope={fixture.scope}
                    filePath={activeFilePath}
                    sessionIdForAugmentation={null}
                    onStartEditingFile={onStartEditingFile}
                />));
        });
        await act(async () => {});

        expect(screen.findByType(FilePageHeader).props?.onStartEditingFile).toBe(firstCallback);
    });

    it('keeps the selected-line apply callback stable across unchanged file-detail rerenders', async () => {
        const { WorkspaceFileDetailsView } = await import('./WorkspaceFileDetailsView');

        const screen = await renderFileScreen(
            <WorkspaceFileDetailsView
                scopeId="workspace:srv1:m1:/repo"
                scope={fixture.scope}
                filePath={activeFilePath}
                sessionIdForAugmentation={null}
            />,
        );
        await act(async () => {});

        const firstCallback = screen.findByType(FilePageHeader).props?.onApplySelectedLines;
        expect(typeof firstCallback).toBe('function');

        await act(async () => {
            await screen.update(wrapFilePage(
                <WorkspaceFileDetailsView
                    scopeId="workspace:srv1:m1:/repo"
                    scope={fixture.scope}
                    filePath={activeFilePath}
                    sessionIdForAugmentation={null}
                />));
        });
        await act(async () => {});

        expect(screen.findByType(FilePageHeader).props?.onApplySelectedLines).toBe(firstCallback);
    });

    it('offers Edit and a workspace Download when a text preview is too large', async () => {
        enableFileFeature('files.editor');
        fileDiff = null;
        fileSize = (config.filesPreviewMaxBytes ?? 0) + 1;

        const { WorkspaceFileDetailsView } = await import('./WorkspaceFileDetailsView');

        const screen = await renderFileScreen(
            <WorkspaceFileDetailsView
                scopeId="workspace:srv1:m1:/repo"
                scope={fixture.scope}
                filePath={activeFilePath}
                sessionIdForAugmentation={null}
                // A modified file opens in Changes, where the body is the diff; the too-large body is View's.
                initialView={{ view: 'view' }}
            />,
        );

        await act(async () => {});

        expect(screen.findAllByType(FileErrorState)).toHaveLength(0);
        expect(screen.findAllByType(FilePageHeader)).toHaveLength(1);
        // One cause, one place: no second banner; Download stays reachable without a Session.
        expect(screen.findAllHostsByTestId('file-preview-unavailable-banner')).toHaveLength(0);
        const header = screen.findByType(FilePageHeader).props;
        expect(header.menuActions.map((action: { id: string }) => action.id)).toContain('download');
        expect(header.edit?.kind).toBe('edit');
        await act(async () => { header.edit?.onPress(); });
        await flushHookEffects({ cycles: 20 });
        expect(screen.findAllHostsByTestId('file-preview-unavailable-banner')).toHaveLength(1);
        expect(screen.findAllByType(FileEditorPanel)).toHaveLength(0);
        const { FileTooLargeState } = await import('@/components/workspaces/files/file/FilePageStates');
        expect(screen.findByType(FileTooLargeState).props.sizeBytes).toBe(fileSize);
    });

    it('discards the whole file through the comparison arm in View, with one Discard item and no HEAD arm', async () => {

        fileDiff = 'diff --git a/src/a.txt b/src/a.txt\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1 @@\n-old\n+new\n';
        fileText = 'new';
        const { WorkspaceFileDetailsView } = await import('./WorkspaceFileDetailsView');
        const screen = await renderFileScreen(
            <WorkspaceFileDetailsView
                scopeId="workspace:srv1:m1:/repo"
                scope={fixture.scope}
                filePath={activeFilePath}
                sessionIdForAugmentation={null}
                initialView={{ view: 'view' }}
            />,
        );
        await act(async () => {});
        const readHeader = () => screen.findAllByType(FilePageHeader)[0];
        const readDiscardItems = () => readHeader()?.props.menuActions.filter((action: { id: string }) => action.id === 'discard') ?? [];
        // The item is offered once this file's change has been read.
        await vi.waitFor(() => expect(readDiscardItems()).toHaveLength(1));
        const discards = readDiscardItems();
        expect(readHeader()?.props.displayMode).not.toBe('diff');
        await act(async () => { await discards[0].onSelect(); });
        const readDiscards = () => fixture.requests.filter(request => request.method === RPC_METHODS.SCM_CHANGE_DISCARD);
        await vi.waitFor(() => expect(readDiscards()).toHaveLength(1));
        const discardsSent = readDiscards();
        const request = discardsSent[0]?.payload as { entries: unknown[] };
        expect(request.entries).toEqual([expect.objectContaining({
            kind: 'comparison', path: 'src/a.txt', against: { source: { kind: 'workingTree' } }, expectedHash: createHash('sha256').update(fileText).digest('hex'),
        })]);
    });
    it('keeps the header props stable when the page re-renders with unchanged facts', async () => {
        // One open re-renders this page about twenty times (store, pane and parent commits); the header is
        // expensive, so a render that changes no header fact must hand it identical props and let it bail out.
        fileDiff = 'diff --git a/src/a.txt b/src/a.txt\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1 @@\n-old\n+new\n';
        fileText = 'new';
        const { WorkspaceFileDetailsView } = await import('./WorkspaceFileDetailsView');
        // The parent memoizes its scope; only handler props are fresh closures on each parent render.
        const scope = fixture.scope;
        const element = () => (
            <WorkspaceFileDetailsView
                scopeId="workspace:srv1:m1:/repo"
                scope={scope}
                filePath={activeFilePath}
                sessionIdForAugmentation={null}
                onRevealInFilesTree={() => {}}
            />
        );
        const screen = await renderFileScreen(element());
        await act(async () => {});
        const before = screen.findAllByType(FilePageHeader)[0]!.props as Record<string, unknown>;
        await act(async () => { await screen.update(wrapFilePage(element())); });
        await act(async () => {});
        const after = screen.findAllByType(FilePageHeader)[0]!.props as Record<string, unknown>;
        const changed = Object.keys({ ...before, ...after }).filter(key => !Object.is(before[key], after[key]));
        expect(changed.join(',')).toBe('');
    });
});
