// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { Dimensions } from 'react-native';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { buildReviewUnits, buildScmReviewScopeId } from '@happier-dev/protocol/scm/comparisonOccurrences';
import { buildScmReviewedMarksKey } from '@happier-dev/protocol/scm/reviewedMarks';
import { flushHookEffects, standardCleanup } from '@/dev/testkit';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { encodeBase64StoredJsonContentEnvelope } from '@/sync/encryption/base64StoredJsonContent';
import type { ScmWorkspaceWatchRequest } from '@happier-dev/protocol/scm';
import { toTestIdSafeValue } from '@/utils/ui/toTestIdSafeValue';
import { createSessionFilesViewFixture, fileViewSnapshot, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from './sessionFilesViewTestkit';

installSessionFilesViewBoundaries({ platformOS: 'ios', renderItemLimit: 10 });
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
await prepareSessionFilesViewTestkit();

let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => {
    vi.restoreAllMocks();
    standardCleanup();
    await fixture?.dispose();
    fixture = undefined;
});

it.each(['session', 'project'] as const)('checks current marked files on the %s Files list and nowhere else', async surface => {
    const rootPath = '/reviewed-' + surface;
    const paths = Array.from({ length: 200 }, (_, index) => 'file-' + String(index).padStart(3, '0') + '.ts');
    const marked = paths.slice(0, 5);
    const diff = (content: string) => '@@ -1 +1 @@\n-old\n+' + content + '\n';
    const patch = new Map(paths.map(path => [path, diff('reviewed')]));
    const viewedFiles = marked.map(path => ({ path, changeKeys: buildReviewUnits(path, undefined, patch.get(path)!).map(unit => unit.key) }));
    const scopeId = buildScmReviewScopeId({ repositoryRootPath: rootPath, source: { kind: 'workingTree' } });
    const key = buildScmReviewedMarksKey(scopeId);
    const branchScopeId = buildScmReviewScopeId({ repositoryRootPath: rootPath, source: { kind: 'branch', base: 'main', head: 'topic' } });
    const branchKey = buildScmReviewedMarksKey(branchScopeId);
    const branchFile = { path: paths[5]!, changeKeys: buildReviewUnits(paths[5]!, undefined, patch.get(paths[5]!)!).map(unit => unit.key) };
    const kv = createAccountKvHttpFixture({ rows: new Map([
        [key, { key, version: 1, value: encodeBase64StoredJsonContentEnvelope({ t: 'plain', v: {
            v: 1, scopeId, reviewedChangeKeys: viewedFiles.flatMap(file => file.changeKeys),
            viewedFiles,
        } }) }],
        [branchKey, { key: branchKey, version: 1, value: encodeBase64StoredJsonContentEnvelope({ t: 'plain', v: {
            v: 1, scopeId: branchScopeId, reviewedChangeKeys: branchFile.changeKeys, viewedFiles: [branchFile],
        } }) }],
    ]) });
    const entries = paths.map(path => ({
        path, previousPath: null, kind: 'modified' as const, includeStatus: '', pendingStatus: '',
        hasIncludedDelta: false, hasPendingDelta: true,
        stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 1, pendingRemoved: 1, isBinary: false },
    }));
    const snapshot = (fetchedAt: number) => fileViewSnapshot({ rootPath, fetchedAt, entries,
        capabilities: { readDiffFile: true } });
    let current = snapshot(1);
    let watchRevision = 1;
    let publishChange: ((value: { status: 'changed'; revision: number }) => void) | undefined;
    const requests: string[] = [];
    fixture = await createSessionFilesViewFixture({ rootPath, request: kv.handleFetch, rpc: request => {
        if (request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT) return { success: true, snapshot: current };
        if (request.method === RPC_METHODS.SCM_WORKSPACE_WATCH) {
            const watch = request.payload as ScmWorkspaceWatchRequest;
            if (!watch.observationOnly && watch.sinceRevision === undefined) return { status: 'ready', revision: watchRevision };
            return new Promise(resolve => {
                if (!watch.observationOnly) publishChange = resolve;
            });
        }
        if (request.method === RPC_METHODS.LIST_DIRECTORY) return { success: true, gitIgnoreAvailable: true, truncated: false,
            entries: paths.map(name => ({ name, type: 'file' })) };
        if (request.method === RPC_METHODS.SCM_DIFF_FILE) {
            const path = (request.payload as { path: string }).path.split('/').at(-1)!;
            requests.push(path);
            return { success: true, diff: patch.get(path) ?? '' };
        }
        return undefined;
    } });
    const active = fixture;
    active.setSnapshot(current);
    const { SessionRepositoryTreeBrowserView } = await import('./SessionRepositoryTreeBrowserView');
    const { WorkspaceRepositoryTreeBrowserView } = await import('@/components/projects/files/WorkspaceRepositoryTreeBrowserView');
    function Browser() {
        return surface === 'session'
            ? <SessionRepositoryTreeBrowserView sessionId="s1" serverId={active.scope.serverId} onOpenFile={() => {}} />
            : <WorkspaceRepositoryTreeBrowserView scope={active.scope} onOpenFile={() => {}} />;
    }
    const { scmStatusSync } = await import('@/scm/scmStatusSync');
    const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
    // Keep the browser mounted as a navigation pane would while it is parked.
    const tree = (visible: boolean) => <PluginSurfaceFocusEligibilityProvider active={visible}><Browser /></PluginSurfaceFocusEligibilityProvider>;
    const sync = surface === 'session' ? scmStatusSync.getSync(active.session.id, active.scope.serverId) : scmStatusSync.getWorkspaceSync(active.scope);
    // Session chrome and ProjectShellHeaderHost retain this watch across navigation within the shell.
    const releaseWatch = scmStatusSync.retainAutoRefresh({
        ...(surface === 'session' ? { sessionId: active.session.id, serverId: active.scope.serverId } : { scope: active.scope }),
        refreshOnRetain: false, intervalMs: 0,
    });
    try {
        const screen = await active.render(tree(false));
        await React.act(async () => {
            await scmStatusSync.invalidateFromUserAndAwait(
                surface === 'session' ? active.session.id : active.scope, active.scope.serverId,
            );
        });
        await vi.waitFor(() => expect(publishChange).toBeDefined());
        await sync.awaitQueue();
        expect(requests).toEqual([]);
        await screen.update(active.wrap(tree(true)));
        const badge = (path: string) => screen.findAllByTestId('repository-tree-row-' + toTestIdSafeValue(path) + '-reviewed')
            .find(node => node.props.name === 'check-circle') ?? null;
        await vi.waitFor(() => {
            expect(badge(marked[0]!)).toBeTruthy();
            expect(badge(marked[4]!)).toBeTruthy();
        });
        expect(badge(marked[0]!)?.props.accessibilityLabel).toBe('hunkReview.fileReviewed');
        expect(badge(paths[5]!)).toBeNull();
        expect(kv.readRequests().filter(request => request.method === 'POST' && request.path === '/v1/kv/bulk')).toHaveLength(1);
        expect(requests.splice(0).sort()).toEqual(marked);

        const requestRefresh = () => React.act(async () => {
            if (surface === 'session') {
                // The Session's pane header owns menu placement, and forwards this refresh action.
                const files = screen.tree.root.find(node => typeof node.props.onRefreshScm === 'function' && node.props.scope?.rootPath === rootPath);
                files.props.onRefreshScm();
            } else {
                const menu = screen.findAllByTestId('workspace-repository-tree-view-menu')
                    .find(node => typeof node.props.onSelect === 'function')!;
                menu.props.onSelect('workspace-repository-tree-refresh');
            }
            await sync.awaitQueue();
        });
        current = snapshot(2);
        await requestRefresh();
        expect(badge(marked[0]!)).toBeTruthy();
        expect(requests.splice(0)).toEqual([]);

        const filesystemChange = async (revision: number) => {
            current = snapshot(revision);
            await React.act(async () => {
                publishChange?.({ status: 'changed', revision: ++watchRevision });
                await flushHookEffects({ cycles: 12 });
                await sync.awaitQueue();
            });
        };
        patch.set(marked[0]!, diff('rewritten'));
        await filesystemChange(1);
        await vi.waitFor(() => {
            expect(badge(marked[0]!)).toBeNull();
            expect(badge(marked[4]!)).toBeTruthy();
        });
        expect(requests.splice(0).sort()).toEqual(marked);

        await screen.update(active.wrap(tree(false)));
        patch.set(marked[4]!, diff('rewritten while hidden'));
        await filesystemChange(4);
        expect(requests.splice(0)).toEqual([]);

        await screen.update(active.wrap(tree(true)));
        await vi.waitFor(() => expect(badge(marked[1]!)).toBeTruthy());
        expect(badge(marked[4]!)).toBeNull();
        expect(requests.splice(0).sort()).toEqual(marked);
    } finally { releaseWatch(); }
});

it('updates an open Session Files list on a watch event without the composer', async () => {
    const rootPath = '/session-files-watch';
    const snapshot = fileViewSnapshot({ rootPath });
    let files = ['keep.txt', 'remove.txt'];
    let publishChange: ((value: { status: 'changed'; revision: number }) => void) | undefined;
    fixture = await createSessionFilesViewFixture({ rootPath, rpc: request => {
        if (request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT) return { success: true, snapshot };
        if (request.method === RPC_METHODS.SCM_WORKSPACE_WATCH) {
            const watch = request.payload as ScmWorkspaceWatchRequest;
            if (!watch.observationOnly && watch.sinceRevision === undefined) return { status: 'ready', revision: 1 };
            return new Promise(resolve => {
                if (!watch.observationOnly) publishChange = resolve;
            });
        }
        if (request.method === RPC_METHODS.LIST_DIRECTORY) return { success: true, gitIgnoreAvailable: true, truncated: false,
            entries: files.map(name => ({ name, type: 'file' })) };
        return undefined;
    } });
    const { SessionRepositoryTreeBrowserView } = await import('./SessionRepositoryTreeBrowserView');
    const screen = await fixture.render(<SessionRepositoryTreeBrowserView sessionId={fixture.session.id}
        serverId={fixture.scope.serverId} onOpenFile={() => {}} />);
    await vi.waitFor(() => expect(screen.findByTestId('repository-tree-row-remove.txt')).toBeTruthy());

    files = ['keep.txt'];
    await vi.waitFor(() => expect(publishChange).toBeDefined());
    await React.act(async () => publishChange?.({ status: 'changed', revision: 2 }));
    await vi.waitFor(() => expect(screen.findAllByTestId('repository-tree-row-remove.txt')).toHaveLength(0));
    expect(screen.findByTestId('repository-tree-row-keep.txt')).toBeTruthy();
});

it('uses the open comparison on Keep and removes the badge on un-Keep and Reset', async () => {
    vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1024, height: 900, fontScale: 1, scale: 1 });
    const rootPath = '/open-review';
    const path = 'file.ts';
    const diff = 'diff --git a/file.ts b/file.ts\n--- a/file.ts\n+++ b/file.ts\n@@ -1 +1 @@\n-old\n+new\n@@ -12 +12 @@\n-another old\n+another new\n';
    const snapshot = fileViewSnapshot({ rootPath, capabilities: { readDiffFile: true }, entries: [{
        path, previousPath: null, kind: 'modified', includeStatus: '', pendingStatus: '',
        hasIncludedDelta: false, hasPendingDelta: true,
        stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 2, pendingRemoved: 2, isBinary: false },
    }] });
    const kv = createAccountKvHttpFixture();
    const diffAreas: string[] = [];
    fixture = await createSessionFilesViewFixture({ rootPath, request: kv.handleFetch, rpc: request => {
        if (request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT) return { success: true, snapshot };
        if (request.method === RPC_METHODS.LIST_DIRECTORY) return { success: true, gitIgnoreAvailable: true,
            truncated: false, entries: [{ name: path, type: 'file' }] };
        if (request.method === RPC_METHODS.SCM_DIFF_FILE) {
            diffAreas.push((request.payload as { area: string }).area);
            return { success: true, diff };
        }
        return undefined;
    } });
    const active = fixture;
    active.setSnapshot(snapshot);
    const { WorkspaceRepositoryTreeBrowserView } = await import('@/components/projects/files/WorkspaceRepositoryTreeBrowserView');
    const { WorkspaceFileDetailsView } = await import('@/components/workspaces/files/details/WorkspaceFileDetailsView');
    const screen = await active.render(<>
        <WorkspaceRepositoryTreeBrowserView scope={active.scope} scmSnapshot={snapshot} onOpenFile={() => {}} />
        <WorkspaceFileDetailsView scope={active.scope} scopeId="project:open-review" filePath={path} initialView={{ view: 'changes' }} />
    </>);
    const badge = () => screen.findAllByTestId('repository-tree-row-' + toTestIdSafeValue(path) + '-reviewed')
        .find(node => node.props.name === 'check-circle') ?? null;
    await vi.waitFor(() => expect(screen.findByTestId('review-strip-keep-all')).toBeTruthy());
    expect(badge()).toBeNull();
    expect(diffAreas.splice(0)).toEqual(['pending']);

    const scopeId = buildScmReviewScopeId({ repositoryRootPath: rootPath, source: { kind: 'workingTree' } });
    const key = buildScmReviewedMarksKey(scopeId);
    // The test Home models the same post-write notification a live Account receives.
    const { dispatchKvBatchUpdate } = await import('@/sync/engine/socket/kvUpdateDispatcher');
    const publishMarks = async (version: number) => {
        await vi.waitFor(() => expect(kv.read(key)?.version).toBe(version));
        await React.act(async () => dispatchKvBatchUpdate({
            kvUpdate: { changes: [kv.read(key)!] }, credentials: active.credentials, shouldContinue: () => true,
        }));
    };
    await screen.pressByTestIdAsync('diff-hunk-keep-0');
    await publishMarks(0);
    expect(badge()).toBeNull();
    expect(diffAreas.splice(0)).toEqual(['pending']);

    await screen.pressByTestIdAsync('diff-hunk-keep-1');
    await publishMarks(1);
    await vi.waitFor(() => expect(badge()).toBeTruthy());
    // The Action reads this one-sided file once. The list shares the open file's cached diff.
    expect(diffAreas.splice(0)).toEqual(['pending']);

    await screen.pressByTestIdAsync('diff-hunk-keep-0');
    await publishMarks(2);
    expect(badge()).toBeNull();

    await screen.pressByTestIdAsync('diff-hunk-keep-0');
    await publishMarks(3);
    await vi.waitFor(() => expect(badge()).toBeTruthy());
    await screen.pressByTestIdAsync('review-strip-more');
    await vi.waitFor(() => expect(screen.findAllHostsByTestId('review-strip-reset-review')).not.toHaveLength(0));
    await screen.pressByTestIdAsync('review-strip-reset-review');
    await publishMarks(4);
    expect(badge()).toBeNull();
});
