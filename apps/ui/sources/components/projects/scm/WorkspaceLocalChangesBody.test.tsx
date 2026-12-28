import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WidgetPresentationProvider } from '@happier-dev/plugin-ui';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { getWidgetSizeFootprintV1 } from '@happier-dev/protocol/widgets';

import { createDeferred, standardCleanup } from '@/dev/testkit';
import { ScmCommitComposerCard } from '@/components/workspaces/scm/commitComposer/ScmCommitComposerCard';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { t } from '@/text';
import {
    createSessionFilesViewFixture,
    fileViewSnapshot,
    installSessionFilesViewBoundaries,
    prepareSessionFilesViewTestkit,
} from '@/components/sessions/files/views/sessionFilesViewTestkit';

installSessionFilesViewBoundaries();
await prepareSessionFilesViewTestkit();
const { WorkspaceLocalChangesBody } = await import('./WorkspaceLocalChangesBody');
const { CheckoutFolderMissingScope } = await import('@/components/workspaces/reachability/checkoutFolderMissing');
const { RepositoryTreeRootErrorState } = await import('@/components/workspaces/files/repositoryTree/RepositoryTreeRootErrorState');
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => { standardCleanup(); await fixture?.dispose(); });

describe('WorkspaceLocalChangesBody', () => {
    it('replaces line selections in several rows when selecting all files for commit', async () => {
        const paths = ['a.ts', 'b.ts', 'c.ts'];
        const snapshot = fileViewSnapshot({
            rootPath: '/repo',
            capabilities: { writeCommit: true },
            entries: paths.map(path => ({
                path, previousPath: null, kind: 'modified', includeStatus: '', pendingStatus: 'M',
                hasIncludedDelta: false, hasPendingDelta: true,
                stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 2, pendingRemoved: 0, isBinary: false },
            })),
        });
        const currentFixture = await createSessionFilesViewFixture({
            rootPath: '/repo',
            settings: { scmCommitStrategy: 'atomic' },
            rpc: request => {
                if (request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT) return { success: true, snapshot };
                if (request.method === RPC_METHODS.SCM_COMMIT_CREATE) return { success: true, commitSha: 'abc' };
                return undefined;
            },
        });
        fixture = currentFixture;
        const { scope, storage } = currentFixture;
        storage.getState().updateWorkspaceScmSnapshot(scope, snapshot);
        for (const path of paths.slice(0, 2)) {
            storage.getState().upsertWorkspaceScmCommitSelectionPatch(scope, {
                path,
                patch: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1,2 @@\n original\n+Selected line\n`,
            });
        }
        const screen = await currentFixture.render(
            <WidgetPresentationProvider value={{
                size: 'tall', footprint: getWidgetSizeFootprintV1('home', 'tall')!, geometry: { width: 480, height: 640 },
            }}>
                <WorkspaceLocalChangesBody scope={scope} onOpenReview={() => {}} />
            </WidgetPresentationProvider>,
        );
        const all = screen.findAllByProps({ accessibilityLabel: t('common.all') })
            .find(node => typeof node.props.onPress === 'function');
        expect(all).toBeDefined();
        await act(async () => { all!.props.onPress(); });

        expect.soft(storage.getState().getWorkspaceScmCommitSelectionPaths(scope)).toEqual(paths);
        expect.soft(storage.getState().getWorkspaceScmCommitSelectionPatches(scope)).toEqual([]);
        const message = 'Commit the whole files';
        await act(async () => screen.changeTextByTestId('scm-commit-message', message));
        await screen.pressByTestIdAsync('scm-commit-submit');
        const commitRequest = () => currentFixture.requests.find(request => request.method === RPC_METHODS.SCM_COMMIT_CREATE);
        await vi.waitFor(() => expect(commitRequest()).toBeDefined());
        expect(commitRequest()?.payload).toMatchObject({ cwd: scope.rootPath, message, scope: { kind: 'paths', include: paths } });
        expect(commitRequest()?.payload).not.toHaveProperty('patches');
    });

    it('shows commit identity guidance and keeps the draft and selected paths', async () => {
        const diagnostic = 'Author identity unknown';
        const errorCode = 'COMMIT_IDENTITY_REQUIRED';
        const path = 'a.ts';
        const snapshot = fileViewSnapshot({
            rootPath: '/repo',
            capabilities: { writeCommit: true },
            entries: [{
                path, previousPath: null, kind: 'modified', includeStatus: '', pendingStatus: 'M',
                hasIncludedDelta: false, hasPendingDelta: true,
                stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 1, pendingRemoved: 0, isBinary: false },
            }],
        });
        const currentFixture = await createSessionFilesViewFixture({
            rootPath: '/repo',
            serverUrl: 'https://scm-commit-identity.test',
            settings: { scmCommitStrategy: 'atomic' },
            rpc: request => {
                if (request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT) return { success: true, snapshot };
                if (request.method === RPC_METHODS.SCM_COMMIT_CREATE) return {
                    success: false, errorCode, error: diagnostic,
                    outcome: { v: 1, kind: 'failed', errorCode, message: diagnostic, nextActions: [] },
                };
                return undefined;
            },
        });
        fixture = currentFixture;
        const { scope, storage } = currentFixture;
        storage.getState().updateWorkspaceScmSnapshot(scope, snapshot);
        storage.getState().markWorkspaceScmCommitSelectionPaths(scope, [path]);
        const screen = await currentFixture.render(<WorkspaceLocalChangesBody scope={scope} />);
        const draft = 'Keep this commit message';
        await act(async () => screen.changeTextByTestId('scm-commit-message', draft));
        await screen.pressByTestIdAsync('scm-commit-submit');

        await vi.waitFor(() => expect(storage.getState().getWorkspaceScmOperationLog(scope)[0]?.outcome)
            .toMatchObject({ kind: 'failed', errorCode }));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(
            'Set user.name and user.email for this repository or on this Machine',
        ));
        expect(screen.getTextContent()).not.toContain(diagnostic);
        expect(screen.findByTestId('scm-commit-message')?.props.value).toBe(draft);
        expect(storage.getState().getWorkspaceScmCommitSelectionPaths(scope)).toEqual([path]);
    });

    it('keeps manual managed commits usable without offering a controller-only message suggestion', async () => {
        const currentFixture = await createSessionFilesViewFixture({ rootPath: '/repo', settings: { scmCommitMessageGeneratorEnabled: true } });
        fixture = currentFixture;
        const controller = { id: 'controller-checkout', ...currentFixture.scope, createdAtMs: 1 };
        const managed = { v: 2 as const, kind: 'managed' as const, id: 'guest-checkout', serverId: controller.serverId,
            managedId: 'native', controller: { machineId: controller.machineId, installationId: 'installed' },
            rootPath: controller.rootPath, createdAtMs: 1 };
        applyProjectAccountRowsFixture(currentFixture.storage, { workspaceRefs: [controller, managed] });
        const guestScope = { ...currentFixture.scope, workspace: { v: 2 as const, kind: 'managed' as const,
            workspaceId: managed.id, serverId: managed.serverId, managedId: managed.managedId,
            controller: managed.controller, rootPath: managed.rootPath } };
        const snapshot = fileViewSnapshot({ rootPath: '/repo', capabilities: { writeCommit: true }, entries: [{ path: 'a.ts',
            previousPath: null, kind: 'modified', includeStatus: '', pendingStatus: 'M', hasIncludedDelta: false,
            hasPendingDelta: true, stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 1, pendingRemoved: 0, isBinary: false } }] });
        currentFixture.storage.getState().updateWorkspaceScmSnapshot(currentFixture.scope, snapshot);
        currentFixture.storage.getState().updateWorkspaceScmSnapshot(guestScope, snapshot);
        const screen = await currentFixture.render(<>
            <WorkspaceLocalChangesBody scope={currentFixture.scope} />
            <WorkspaceLocalChangesBody scope={guestScope} />
        </>);
        const composers = screen.findAllByType(ScmCommitComposerCard);
        expect(composers).toHaveLength(2);
        const suggestion = { accessibilityLabel: t('files.commitMessageEditor.generate') };
        expect(composers[0]!.findAllByProps(suggestion).length).toBeGreaterThan(0);
        expect(composers[1]!.findAllByProps(suggestion)).toHaveLength(0);
        expect(composers[1]!.findAllByProps({ testID: 'scm-commit-message' }).length).toBeGreaterThan(0);
    });
    it.each([true, false])('keeps a retained checkout answer visible through a failed refresh and Retry (isRepo=%s)', async isRepo => {
        const rootPath = `/repo/retained-${isRepo ? 'repository' : 'nonrepo'}`;
        const refresh = createDeferred<unknown>();
        const workspaceWatch = createDeferred<unknown>();
        const recovered = fileViewSnapshot({ rootPath, entries: [{ path: 'src/new.ts', previousPath: null,
            kind: 'modified', includeStatus: '', pendingStatus: 'M', hasIncludedDelta: false, hasPendingDelta: true,
            stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 1, pendingRemoved: 0, isBinary: false } }] });
        let retrying = false;
        const currentFixture = await createSessionFilesViewFixture({ rootPath, rpc: request => {
            // The external filesystem watcher stays connected while this test drives snapshot reads.
            if (request.method === 'scm.workspace.watch.v1') return workspaceWatch.promise;
            if (request.method === 'scm.status.snapshot') return retrying ? { success: true, snapshot: recovered } : refresh.promise;
            return undefined;
        } });
        fixture = currentFixture;
        currentFixture.storage.getState().updateWorkspaceScmSnapshot(currentFixture.scope, fileViewSnapshot({ rootPath, isRepo }));
        const screen = await currentFixture.render(<WorkspaceLocalChangesBody scope={currentFixture.scope} />);
        const retainedAnswer = isRepo ? 'workspace-local-changes-clean' : 'workspace-local-changes-not-repo';
        expect(screen.findHostByTestId(retainedAnswer)).not.toBeNull();
        expect(screen.findHostByTestId('workspace-local-changes-stale')).toBeNull();

        await act(async () => { refresh.resolve({ success: false, errorCode: 'BACKEND_UNAVAILABLE', error: 'Snapshot read failed' }); });
        await vi.waitFor(() => expect(currentFixture.storage.getState().getWorkspaceScmSnapshotError(currentFixture.scope))
            .toMatchObject({ errorCode: 'BACKEND_UNAVAILABLE' }));
        await vi.waitFor(() => expect(screen.findHostByTestId('workspace-local-changes-stale')).not.toBeNull());
        expect(screen.findHostByTestId(retainedAnswer)).not.toBeNull();
        expect(screen.findHostByTestId('workspace-local-changes-error')).toBeNull();

        retrying = true;
        await screen.pressByTestIdAsync('workspace-local-changes-stale-action');
        await vi.waitFor(() => expect(screen.findHostByTestId('workspace-local-changes-stale')).toBeNull());
        expect(screen.findHostByTestId(retainedAnswer)).toBeNull();
        expect(screen.findHostByTestId('workspace-local-changes-files')).not.toBeNull();
        expect(currentFixture.storage.getState().getWorkspaceScmSnapshotError(currentFixture.scope)).toBeNull();
    });

    it.each([
        ['ROOT_NOT_FOUND', true],
        ['BACKEND_UNAVAILABLE', false],
    ] as const)('after the computer answers %s, says the folder is gone: %s, once with a page above it', async (errorCode, missing) => {
        const rootPath = `/repo/${errorCode}`;
        const currentFixture = await createSessionFilesViewFixture({ rootPath, rpc: request =>
            request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT ? { success: false, errorCode, error: 'refused' } : undefined });
        fixture = currentFixture;
        const { scope } = currentFixture;
        const sentence = t('files.pane.rootMissingTitle', { machine: '' }).trim();
        const times = (text: string) => text.split(sentence).length - 1;
        const alone = await currentFixture.render(<WorkspaceLocalChangesBody scope={scope} />);
        await vi.waitFor(() => expect(alone.findHostByTestId('workspace-local-changes-error')).not.toBeNull());
        expect(times(alone.getTextContent())).toBe(missing ? 1 : 0);
        expect(alone.getTextContent().includes(t('projects.localChanges.unavailable'))).toBe(!missing);
        await act(async () => alone.unmount());

        const page = await currentFixture.render(<CheckoutFolderMissingScope scope={scope}>
            <WorkspaceLocalChangesBody scope={scope} />
            <RepositoryTreeRootErrorState error={missing ? 'root_not_found' : 'EACCES'} machineName="devbox" onRetry={() => {}} />
        </CheckoutFolderMissingScope>);
        await vi.waitFor(() => expect(page.findHostByTestId('workspace-local-changes-error')).not.toBeNull());
        expect(times(page.getTextContent())).toBe(missing ? 1 : 0);
        expect(page.findHostByTestId('project-checkout-folder-missing') !== null).toBe(missing);
    });

    it('says a stopped workspace is stopped instead of reporting unreadable changes', async () => {
        const refresh = createDeferred<unknown>();
        const currentFixture = await createSessionFilesViewFixture({ rootPath: '/repo/stopped', rpc: request =>
            request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT ? refresh.promise : undefined });
        fixture = currentFixture;
        const { serverId, machineId, rootPath } = currentFixture.scope;
        const scope = { serverId, machineId, rootPath, workspace: { v: 2 as const, kind: 'managed' as const, serverId, rootPath,
            workspaceId: 'stopped-checkout', managedId: 'guest', controller: { machineId, installationId: 'installed' } } };
        currentFixture.storage.getState().updateWorkspaceScmSnapshotError(scope, {
            message: 'Stopped', errorCode: 'managed_power_required', at: 1, nextAction: { kind: 'start_workspace' },
        });
        const screen = await currentFixture.render(<WorkspaceLocalChangesBody scope={scope} />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('files.pane.managedStoppedChangesReason')));
        expect(screen.getTextContent()).not.toContain(t('projects.localChanges.unavailable'));
    });

    it('keeps changes readable without offering writes when the snapshot has no capability declaration', async () => {
        const snapshot = fileViewSnapshot({ rootPath: '/repo', capabilities: { writeCommit: true }, entries: [{ path: 'src/a.ts', previousPath: null,
            kind: 'modified', includeStatus: '', pendingStatus: 'M', hasIncludedDelta: false, hasPendingDelta: true,
            stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 1, pendingRemoved: 0, isBinary: false } }] });
        const refresh = createDeferred<unknown>();
        const currentFixture = await createSessionFilesViewFixture({ rootPath: '/repo', rpc: request =>
            request.method === 'scm.status.snapshot' ? refresh.promise : undefined });
        fixture = currentFixture;
        const scope = { serverId: currentFixture.home.id, machineId: 'm1', rootPath: '/repo' };
        currentFixture.storage.getState().updateWorkspaceScmSnapshot(scope, snapshot);
        const screen = await currentFixture.render(<WorkspaceLocalChangesBody
            scope={scope} onOpenReview={() => {}} />);
        expect(screen.findByTestId('scm-commit-message'), screen.getTextContent()).not.toBeNull();
        // The public UI store accepts retained snapshots whose capability projection is absent.
        const retainedSnapshot = { ...snapshot };
        delete retainedSnapshot.capabilities;
        await act(async () => { currentFixture.storage.getState().updateWorkspaceScmSnapshot(scope, retainedSnapshot); });
        expect(screen.findByTestId('workspace-local-changes-files')).not.toBeNull();
        expect(screen.findByTestId('scm-commit-message')).toBeNull();
        await act(async () => { currentFixture.storage.getState().updateWorkspaceScmSnapshot(scope, snapshot); });
        expect(screen.findByTestId('scm-commit-message')).not.toBeNull();
    });

    it('summarizes staged lines separately from pending edits to the same file', async () => {
        const working = fileViewSnapshot({
            rootPath: '/repo',
            capabilities: { writeCommit: true, changeSetModel: 'index' },
            entries: [
                { path: 'src/a.ts', previousPath: null, kind: 'modified', includeStatus: 'M', pendingStatus: 'M',
                    hasIncludedDelta: true, hasPendingDelta: true,
                    stats: { includedAdded: 2, includedRemoved: 0, pendingAdded: 5, pendingRemoved: 0, isBinary: false } },
                { path: 'src/b.ts', previousPath: null, kind: 'modified', includeStatus: '', pendingStatus: 'M',
                    hasIncludedDelta: false, hasPendingDelta: true,
                    stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 3, pendingRemoved: 0, isBinary: false } },
            ],
        });
        const snapshot = { ...working, totals: { ...working.totals, includedFiles: 1, includedAdded: 2, pendingAdded: 8 } };
        const currentFixture = await createSessionFilesViewFixture({ rootPath: '/repo', settings: { scmCommitStrategy: 'git_staging' },
            rpc: request => request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT ? { success: true, snapshot } : undefined });
        fixture = currentFixture;
        const { scope, storage } = currentFixture;
        storage.getState().updateWorkspaceScmSnapshot(scope, snapshot);
        const screen = await currentFixture.render(<WorkspaceLocalChangesBody scope={scope} />);
        const summary = () => screen.findByType(ScmCommitComposerCard).props.selectionSummary;
        expect(screen.getTextContent()).toContain(t('projects.localChanges.filesNotCommitted', { count: 2 }));
        expect(summary()).toEqual({ fileCount: 1, linesAdded: 2, linesRemoved: 0 });

        await act(async () => storage.getState().applySettingsLocal({ scmCommitStrategy: 'atomic' }));
        expect(summary()).toEqual({ fileCount: 2, linesAdded: 10, linesRemoved: 0 });
        await act(async () => storage.getState().markWorkspaceScmCommitSelectionPaths(scope, ['src/b.ts']));
        expect(summary()).toEqual({ fileCount: 1, linesAdded: 3, linesRemoved: 0 });
        await act(async () => storage.getState().clearWorkspaceScmCommitSelectionPaths(scope));
    });

    it('says on the summary row how many files the shared Changes selection includes for commit', async () => {
        const entry = (path: string) => ({ path, previousPath: null, kind: 'modified' as const, includeStatus: '', pendingStatus: 'M',
            hasIncludedDelta: false, hasPendingDelta: true, stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 1, pendingRemoved: 0, isBinary: false } });
        const snapshot = fileViewSnapshot({ rootPath: '/repo', capabilities: { writeCommit: true },
            entries: ['src/a.ts', 'src/b.ts', 'src/c.ts'].map(entry) });
        const currentFixture = await createSessionFilesViewFixture({ rootPath: '/repo', settings: { scmCommitStrategy: 'atomic' },
            rpc: request => request.method === 'scm.status.snapshot' ? createDeferred<unknown>().promise : undefined });
        fixture = currentFixture;
        const scope = { serverId: currentFixture.home.id, machineId: 'm1', rootPath: '/repo' };
        currentFixture.storage.getState().updateWorkspaceScmSnapshot(scope, snapshot);
        const screen = await currentFixture.render(<WorkspaceLocalChangesBody scope={scope} onOpenReview={() => {}} />);
        const included = t('projects.localChanges.includedForCommit', { count: 2 });
        expect(screen.findByTestId('workspace-local-changes-files')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain(included);
        // The selection Changes edits is the one the row reads; nothing here keeps its own.
        await act(async () => { currentFixture.storage.getState().markWorkspaceScmCommitSelectionPaths(scope, ['src/a.ts', 'src/c.ts']); });
        expect(screen.getTextContent()).toContain(`${t('projects.localChanges.filesNotCommitted', { count: 3 })} · ${included}`);
        // The commit box says what Commit would commit: the two included files, not all three.
        const summary = (count: number, added: number) => t('files.commitMessageEditor.selectionMeta', { count, added, removed: 0 });
        expect(screen.getTextContent()).toContain(summary(2, 2));
        expect(screen.getTextContent()).not.toContain(summary(3, 3));
    });
});
