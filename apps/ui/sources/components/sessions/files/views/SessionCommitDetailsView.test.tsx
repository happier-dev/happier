import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { flushHookEffects, standardCleanup } from '@/dev/testkit';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import type { DiffFilesListViewProps } from '@/components/ui/code/diff/DiffFilesListView';
import {
    createSessionFilesViewFixture, fileViewSnapshot,
    installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit,
} from './sessionFilesViewTestkit';

installSessionFilesViewBoundaries({ platformOS: 'web', emitViewability: false });
// Static fixture dependencies also consume the OS port; install it before their graph loads.
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

const commitSha = 'abc';
const commitEntry = {
    sha: 'abc1234def5678', shortSha: 'abc1234', authorName: 'Leeroy Brun',
    authorEmail: 'leeroy@example.test', timestamp: 1_790_000_000,
    subject: 'Key the settings modal by route, not window width',
    body: 'Resizing the window remounted SettingsModal because its key included the width.',
};
const diffResponse = vi.fn();
const logResponse = vi.fn();
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>>;
let browser: Awaited<ReturnType<typeof installBrowserRuntimeForTests>>;
let screen: Awaited<ReturnType<typeof fixture.render>>;

function commitDiff(count = 1): string {
    return Array.from({ length: count }, (_, index) => {
        const path = `src/f${index}.ts`;
        return [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`,
            '@@ -1 +1 @@', `-v${index}`, `+v${index + 1}`, ''].join('\n');
    }).join('\n');
}

// Collect the real store and executor before interaction deadlines begin.
await prepareSessionFilesViewTestkit();
beforeEach(async () => {
    browser = await installBrowserRuntimeForTests({ url: 'http://localhost/' });
    vi.stubGlobal('Worker', class Worker {});
    diffResponse.mockReset().mockResolvedValue({ success: true, diff: commitDiff() });
    logResponse.mockReset().mockReturnValue({ success: true, queryApplied: true, entries: [commitEntry] });
    fixture = await createSessionFilesViewFixture({ rootPath: '/repo', rpc: request => {
        if (request.method === RPC_METHODS.SCM_DIFF_COMMIT) return diffResponse(request);
        if (request.method === RPC_METHODS.SCM_LOG_LIST) return logResponse(request.payload);
        return undefined;
    } });
    fixture.setSnapshot(fileViewSnapshot({ rootPath: '/repo' }));
    fixture.storage.getState().applySettingsLocal({
        wrapLinesInDiffs: true, showLineNumbers: true, filesDiffRendererMode: 'pierre',
    });
    fixture.storage.setState({ isDataReady: true });
});
afterEach(async () => {
    standardCleanup();
    await fixture?.dispose();
    browser?.restore();
});

function diffRequests() {
    return fixture.requests.filter(request => request.method === RPC_METHODS.SCM_DIFF_COMMIT);
}

async function renderCommitDetailsView(onOpenFile?: (path: string) => void) {
    const { SessionCommitDetailsView } = await import('./SessionCommitDetailsView');
    screen = await fixture.render(<SessionCommitDetailsView serverId={fixture.scope.serverId} sessionId={fixture.session.id} sha={commitSha} onOpenFile={onOpenFile} />);
    await vi.waitFor(() => expect(screen.findHostByTestId('scm-commit-details-loading')).toBeNull());
    return screen;
}

async function diffListProps(): Promise<DiffFilesListViewProps> {
    const { DiffFilesListView } = await import('@/components/ui/code/diff/DiffFilesListView');
    return screen.tree.root.findByType(DiffFilesListView).props;
}

async function expectWebControls() {
    expect(screen.findHostByTestId('diff-presentation:unified')).not.toBeNull();
    expect(screen.findHostByTestId('diff-presentation:split')).not.toBeNull();
    expect(screen.findHostByTestId('code-wrap-lines-toggle')).not.toBeNull();
}

async function reportVisibleFile(index: number) {
    const props = await diffListProps();
    await act(async () => props.onViewableItemsChanged?.({ viewableItems: [{ index }] }));
    await vi.waitFor(async () => {
        expect((await diffListProps()).expandedKeys.has(props.files[index]!.key)).toBe(true);
    });
}

describe('SessionCommitDetailsView', () => {
    it('retries a failed commit diff without leaving the details pane', async () => {
        diffResponse.mockResolvedValueOnce({ success: false, error: 'Temporary failure' });
        await renderCommitDetailsView();
        expect(screen.findHostByTestId('scm-commit-details-error')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain('Temporary failure');
        await screen.pressByTestIdAsync('scm-commit-details-error-details-toggle');
        expect(screen.getTextContent()).toContain('Temporary failure');
        await screen.pressByTestIdAsync('scm-commit-details-error-action');
        await vi.waitFor(() => expect(screen.findHostByTestId('scm-commit-details-error')).toBeNull());
        expect(diffRequests()).toHaveLength(2);
        expect((await diffListProps()).files).toHaveLength(1);
    });

    it('reads as the commit itself: its subject, author, short SHA and message', async () => {
        await renderCommitDetailsView();
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(commitEntry.subject));
        expect(screen.getTextContent()).toContain(commitEntry.authorName);
        expect(screen.getTextContent()).toContain(commitEntry.shortSha);
        expect(screen.getTextContent()).toContain('remounted SettingsModal');
        expect(fixture.requests).toEqual(expect.arrayContaining([expect.objectContaining({
            targetId: fixture.scope.machineId, method: RPC_METHODS.SCM_LOG_LIST,
            payload: expect.objectContaining({ cwd: '/repo', query: commitSha }),
        })]));
        // Found in the checkout's own history: nothing more is read.
        expect(fixture.requests.filter(request => request.method === RPC_METHODS.SCM_LOG_LIST)).toHaveLength(1);
    });

    it('names a commit that only the upstream has', async () => {
        logResponse.mockImplementation((payload: { range?: string }) => payload.range === 'incoming'
            ? { success: true, rangeApplied: true, entries: [commitEntry] }
            : { success: true, queryApplied: true, entries: [] });
        await renderCommitDetailsView();
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(commitEntry.subject));
        expect(screen.getTextContent()).toContain(commitEntry.authorName);
        expect(screen.getTextContent()).toContain('remounted SettingsModal');
        expect(fixture.requests.filter(request => request.method === RPC_METHODS.SCM_LOG_LIST)).toHaveLength(2);
    });

    it('leaves nothing behind when it closes while the upstream is read', async () => {
        let answer!: (value: unknown) => void;
        logResponse.mockImplementation((payload: { range?: string }) => payload.range === 'incoming'
            ? new Promise(resolve => { answer = resolve; })
            : { success: true, queryApplied: true, entries: [] });
        const unhandled = vi.fn();
        process.on('unhandledRejection', unhandled);
        try {
            await renderCommitDetailsView();
            await vi.waitFor(() => expect(answer).toBeTypeOf('function'));
            await act(async () => screen.tree.unmount());
            answer({ unreadable: true });
            await new Promise(resolve => setTimeout(resolve, 20));
            expect(unhandled).not.toHaveBeenCalled();
        } finally { process.off('unhandledRejection', unhandled); }
    });

    it('does not take an older computer\'s own history for incoming commits', async () => {
        logResponse.mockImplementation((payload: { range?: string }) => payload.range === 'incoming'
            ? { success: true, entries: [commitEntry] }
            : { success: true, queryApplied: true, entries: [] });
        await renderCommitDetailsView();
        await vi.waitFor(() => expect(fixture.requests.filter(request => request.method === RPC_METHODS.SCM_LOG_LIST)).toHaveLength(2));
        await flushHookEffects();
        expect(screen.getTextContent()).not.toContain(commitEntry.subject);
    });

    it('labels and opens complete paths from raw commit headers', async () => {
        diffResponse.mockResolvedValueOnce({ success: true, diff: [
            'diff --git a/docs/release notes.md b/docs/release notes.md',
            '--- a/docs/release notes.md',
            '+++ b/docs/release notes.md',
            '@@ -1 +1 @@', '-old', '+new',
            'diff --git a/docs/removed notes.md b/docs/removed notes.md',
            'deleted file mode 100644',
            '--- a/docs/removed notes.md',
            '+++ /dev/null',
            '@@ -1 +0,0 @@', '-old', '',
        ].join('\n') });
        const onOpenFile = vi.fn();
        await renderCommitDetailsView(onOpenFile);
        expect(screen.getTextContent()).toContain('release notes.md');
        expect(screen.getTextContent()).toContain('removed notes.md');
        await screen.pressByTestIdAsync('diff-files-open:docs/release notes.md::0');
        await screen.pressByTestIdAsync('diff-files-open:docs/removed notes.md::1');
        expect(onOpenFile.mock.calls).toEqual([['docs/release notes.md'], ['docs/removed notes.md']]);
    });

    it('renders the diff file list using virtualization', async () => {
        await renderCommitDetailsView();
        const { VirtualizedList } = await import('@/components/ui/lists/virtualized/VirtualizedList');
        expect(diffRequests()).toHaveLength(1);
        expect((await diffListProps()).virtualizeFileList).toBe(true);
        expect(screen.tree.root.findAllByType(VirtualizedList)).toHaveLength(1);
        await expectWebControls();
    });

    it('does not refetch the diff when the session object identity changes', async () => {
        await renderCommitDetailsView();
        expect(diffRequests()).toHaveLength(1);
        await act(async () => fixture.storage.getState().applySessions([{ ...fixture.session, updatedAt: fixture.session.updatedAt + 1 }]));
        const { SessionCommitDetailsView } = await import('./SessionCommitDetailsView');
        // Preserve the public renderer's SafeArea wrapper and the app providers.
        await screen.update(fixture.wrap(<SessionCommitDetailsView serverId={fixture.scope.serverId} sessionId={fixture.session.id} sha={commitSha} />));
        expect(diffRequests()).toHaveLength(1);
        expect((await diffListProps()).files).toHaveLength(1);
    });

    it('does not re-render the open commit view when another Session is published', async () => {
        const { SessionCommitDetailsView } = await import('./SessionCommitDetailsView');
        let commits = 0;
        screen = await fixture.render(
            <React.Profiler id="commit-view" onRender={() => { commits += 1; }}>
                <SessionCommitDetailsView serverId={fixture.scope.serverId} sessionId={fixture.session.id} sha={commitSha} />
            </React.Profiler>,
        );
        await vi.waitFor(() => expect(screen.findHostByTestId('scm-commit-details-loading')).toBeNull());
        await flushHookEffects({ cycles: 2 });
        const settled = commits;
        for (let index = 0; index < 5; index += 1) {
            await act(async () => fixture.storage.getState().applySessions([{
                ...fixture.session, id: `other-session-${index}`, updatedAt: fixture.session.updatedAt + index + 1,
            }]));
        }
        await flushHookEffects({ cycles: 2 });
        expect(commits - settled).toBe(0);
    });

    it('keeps rendering the loaded diff if session metadata temporarily becomes unavailable', async () => {
        await renderCommitDetailsView();
        const initialFiles = (await diffListProps()).files;
        await act(async () => fixture.storage.setState(state => ({
            sessions: { ...state.sessions, [fixture.session.id]: { ...state.sessions[fixture.session.id]!, metadata: null } },
        })));
        await flushHookEffects({ cycles: 2 });
        expect(diffRequests()).toHaveLength(1);
        expect((await diffListProps()).files).toBe(initialFiles);
        await expectWebControls();
    });

    it('does not refetch the diff when sessions storage readiness toggles after the diff loads', async () => {
        await renderCommitDetailsView();
        const initialFiles = (await diffListProps()).files;
        await act(async () => fixture.storage.setState({ isDataReady: false }));
        expect((await diffListProps()).files).toBe(initialFiles);
        await act(async () => fixture.storage.setState({ isDataReady: true }));
        expect(diffRequests()).toHaveLength(1);
        expect((await diffListProps()).files).toBe(initialFiles);
    });

    it('enables review comments rendering for inline diffs when the feature is enabled', async () => {
        fixture.storage.getState().applySettingsLocal({ featureToggles: {
            ...fixture.storage.getState().settings.featureToggles, 'files.reviewComments': true,
        } });
        await renderCommitDetailsView();
        const { DiffReviewCommentsViewer } = await import('@/components/ui/code/diff/reviewComments/DiffReviewCommentsViewer');
        expect(screen.tree.root.findAllByType(DiffReviewCommentsViewer)).toHaveLength(1);
    });

    it('starts large commits with the initial bounded prefetch window expanded', async () => {
        diffResponse.mockResolvedValueOnce({ success: true, diff: commitDiff(30) });
        await renderCommitDetailsView();
        const props = await diffListProps();
        expect([...props.expandedKeys]).toEqual(props.files.slice(0, 23).map(file => file.key));
        expect(props.onViewableItemsChanged).toEqual(expect.any(Function));
    });

    it('tracks the bounded prefetch window around the first visible file', async () => {
        diffResponse.mockResolvedValueOnce({ success: true, diff: commitDiff(50) });
        await renderCommitDetailsView();
        const initial = await diffListProps();
        expect(initial.files).toHaveLength(50);
        await reportVisibleFile(25);
        expect([...(await diffListProps()).expandedKeys]).toEqual(initial.files.slice(17, 40).map(file => file.key));
    });
});
