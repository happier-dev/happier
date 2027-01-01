/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { z } from 'zod/mini';
import { ScmComparisonSchema, ScmDiffSummaryResultSchema } from '@happier-dev/protocol/scm';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import type { ScmComparison } from '@happier-dev/protocol/scm';
import type { SessionScmReviewComparison } from '@/components/sessions/panes/details/sessionDetailsTabBuilders';
import type { DiscardChangeMessages } from '@/components/sessions/files/review/discardChange';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

// Account policy reads also cross HTTP before SCM dispatch; keep that boundary
// real-shaped alongside the Machine RPC boundary below.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

const boundary = vi.hoisted(() => ({ calls: [] as Array<{ method: string; payload: unknown; accountId?: string | null }>,
    response: null as unknown, pinnedFileResponse: null as unknown, savedResponse: null as unknown, savedResponses: null as Record<string, unknown> | null, savedInventory: null as unknown,
    list: null as import('@/dev/testkit/mocks/legendList').CapturingLegendListMockState | null }));
vi.mock('@/utils/web/reactDomCjs', async () => (await import('@/dev/testkit/mocks/reactDomCjs')).createReactDomCjsRendererMock());
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
// The platform recycler has no viewport in the renderer; the testkit renders its rows while all Files domain logic remains real.
vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    const mock = createCapturingLegendListMock({ original: await importOriginal<Record<string, unknown>>() });
    boundary.list = mock.state;
    return mock.module;
});
// Authenticated Machine RPC is the external boundary; source mapping, capture decoding and scope lifetime stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    const rpc = async (request: { method: string; payload: unknown; accountId?: string | null }) => {
        boundary.calls.push(request);
        if (request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) {
            if (boundary.response instanceof Error) throw boundary.response;
            return typeof boundary.response === 'function' ? boundary.response(request.payload) : boundary.response;
        }
        if (request.method === RPC_METHODS.SCM_DIFF_FILE) return typeof boundary.pinnedFileResponse === 'function'
            ? boundary.pinnedFileResponse() : boundary.pinnedFileResponse;
        if (request.method === RPC_METHODS.SCM_CHANGE_DISCARD) return boundary.response;
        if (request.method === RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_LIST) return boundary.savedInventory ?? { success: true,
            results: [], count: 0, bytes: 0, sevenDayCost: { status: 'unavailable', pricedRunCount: 0, unpricedRunCount: 0, sinceMs: 0, untilMs: 0 } };
        if (request.method === RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_READ && boundary.savedResponses) return boundary.savedResponses[(request.payload as { resultId: string }).resultId];
        if (request.method === RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_READ && boundary.savedResponse) return boundary.savedResponse;
        throw new Error(`Unexpected machine boundary: ${request.method}`);
    };
    return createServerScopedMachineRpcBoundaryMock(rpc as typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc').machineRpcWithServerScope);
});
const { renderHook, renderScreen: renderUnmeasuredScreen, standardCleanup, createSessionFixture, createAnsweredMachineFixture } = await import('@/dev/testkit');
const { getStorage } = await import('@/sync/domains/state/storage');
const { useSessionCapturedScmComparison } = await import('./useSessionCapturedScmComparison');
const { useFileChangesScope } = await import('@/components/workspaces/files/file/changes/useFileChangesScope');
const { useFileChangesActions } = await import('@/components/workspaces/files/file/changes/useFileChangesActions');
// Router mounts after the app entry publishes the real sync runtime; reproduce that bootstrap.
await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();
await (await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage')).prepareSessionDraftPersistenceStorage();
const { SessionScmReviewDetailsView } = await import('@/components/sessions/files/views/SessionScmReviewDetailsView');
const { WorkspaceScmReviewBody } = await import('@/components/projects/scm/WorkspaceScmReviewBody');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
const { readSessionScmReviewTarget } = await import('@/components/sessions/panes/url/sessionPaneUrlState');
const { loadSavedScmDiffSummaryResult, retireScmDiffSummaryScope } = await import('@/sync/ops/scmDiffSummary/generate');
const initialStorage = getStorage().getState();
const scopes: Array<{ serverId: string; accountId: string }> = [];
// The native layout boundary is absent from react-test-renderer. Existing screen
// scenarios open a presented viewport; the demand regression drives it explicitly.
async function renderScreen(...args: Parameters<typeof renderUnmeasuredScreen>) {
    const screen = await renderUnmeasuredScreen(...args);
    const measure = async () => {
        if (screen.tree.toJSON() === null) return;
        await act(async () => {
            for (const body of screen.findAllByType(WorkspaceScmReviewBody)) body
                .findAll(node => typeof node.props.onLayout === 'function')[0]?.props.onLayout({ nativeEvent: { layout: { width: 900, height: 360 } } });
        });
    };
    await measure();
    const update = screen.update;
    const measuredUpdate: typeof update = async (...updateArgs) => { await update(...updateArgs); await measure(); };
    return Object.assign(screen, { update: measuredUpdate });
}
// Saved-result discovery and host contribution discovery are not checkout reads.
function comparisonCalls() {
    return boundary.calls.filter(call => call.method !== RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_LIST
        && call.method !== RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_READ
        && call.method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
}
function PaneProbe({ scopeId }: { scopeId: string }) {
    return React.createElement('PaneProbe', { state: useAppPaneScope(scopeId).scopeState });
}
// The global UI cleanup resets runtimeFetch after every case. Reinstall the
// canonical HTTP boundary before the next case uses the real scoped request path.
beforeEach(() => installHomeGovernanceBoundaries(homes));
afterEach(async () => { standardCleanup(); for (const scope of scopes.splice(0)) retireScmDiffSummaryScope(scope);
    await homes.reset();
    getStorage().setState(initialStorage, true); boundary.calls = []; boundary.response = null; boundary.pinnedFileResponse = null; boundary.savedResponse = null; boundary.savedResponses = null; boundary.savedInventory = null; });

async function mount(comparison: SessionScmReviewComparison, active = true, pagingSupported = true, indexPageSize = 1) {
    const sessionId = `capture-${comparison.kind}`;
    const serverId = await homes.addHome({ name: sessionId, serverUrl: `https://${sessionId}.example.test`, accountId: 'captured-account' });
    scopes.push({ serverId, accountId: 'captured-account' });
    const machine = createAnsweredMachineFixture({ id: `machine:${sessionId}`, activeAt: Date.now(),
        operationProtocolCapabilities: pagingSupported ? { scmComparisonIndexPaging: { protocolVersions: [1] } } : undefined });
    const session = createSessionFixture({ id: sessionId, serverId, active: true,
        metadata: { path: '/repo/exact', host: 'tester.local', machineId: machine.id, flavor: 'codex' } });
    getStorage().setState({ sessions: { [sessionId]: session }, machines: { [machine.id]: machine }, machineListByServerId: { [serverId]: [machine] } });
    return renderHook<ReturnType<typeof useSessionCapturedScmComparison>, ScmComparison | null>(
        (knownComparison) => useSessionCapturedScmComparison({ sessionId, serverId, comparison, knownComparison, active, indexPageSize }), { initialProps: null });
}

// Review is only offered for a comparison that changed something.
const changedFile = { path: 'src/changed.ts', changeKind: 'modified', binary: false, generated: false, lockfile: false,
    evidence: { state: 'available', unifiedDiff: 'diff --git a/src/changed.ts b/src/changed.ts\n--- a/src/changed.ts\n+++ b/src/changed.ts\n@@ -1 +1 @@\n-old\n+new\n' }, occurrences: [] } as const;

describe('Files reads the canonical captured comparison through authenticated RPC', () => {
    it('loads Review through the Session Action when the daemon accepts only the older index projection', async () => {
        const comparison = ScmComparisonSchema.parse({ id: 'b'.repeat(64), source: { kind: 'session', sessionId: 'capture-session' },
            repository: { rootPath: '/repo/exact' }, endpoints: {},
            inventory: { state: 'complete', reasons: [], files: [changedFile] } });
        const legacyProjection = z.strictObject({ kind: z.literal('index'),
            cursor: z.optional(z.number().check(z.int(), z.nonnegative())), path: z.optional(z.string().check(z.minLength(1))) });
        boundary.response = (payload: { projection?: unknown }) => legacyProjection.safeParse(payload.projection).success
            ? { success: true, comparison, metadata: { sourceKey: comparison.id, source: comparison.source },
                page: { totalFiles: 1, nextCursor: null } }
            : { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
        const hook = await mount({ kind: 'session' }, true, false);
        await vi.waitFor(() => expect(hook.getCurrent().comparison).toEqual(comparison));
        expect(hook.getCurrent().error).toBeNull();
        expect(boundary.calls.filter(call => call.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE)).toEqual([
            expect.objectContaining({ payload: expect.objectContaining({ projection: { kind: 'index' } }) }),
        ]);
    });
    it('reads only presented viewport summaries from a 9119-file capture and pages on explicit demand', async () => {
        const setup = await mount({ kind: 'session' }, false);
        await setup.unmount();
        const sessionId = 'capture-session';
        const serverId = getStorage().getState().sessions[sessionId]!.serverId!;
        const { WorkspaceScmReviewBody } = await import('@/components/projects/scm/WorkspaceScmReviewBody');
        const { resolveScmChangeCompactRowHeight } = await import('@/components/workspaces/scm/changes/ScmChangeRow');
        const { CapturedComparisonFilesView } = await import('./CapturedComparisonFilesView');
        const files = Array.from({ length: 9119 }, (_, index) => ({ ...changedFile, path: `src/file-${index}.ts`,
            evidence: { state: 'unavailable', reason: 'This fixture contains summary evidence.' } }));
        const comparison = ScmComparisonSchema.parse({ id: '8'.repeat(64), source: { kind: 'session', sessionId },
            repository: { rootPath: '/repo/exact' }, endpoints: {}, inventory: { state: 'complete', reasons: [], files } });
        const responses: string[] = [];
        boundary.response = (payload: { projection?: { cursor?: number; limit?: number } }) => {
            const start = payload.projection?.cursor ?? 0;
            const end = Math.min(files.length, start + (payload.projection?.limit ?? files.length));
            const response = { success: true, comparison: { ...comparison, inventory: { ...comparison.inventory,
                files: comparison.inventory.files.slice(start, end) } }, page: { totalFiles: files.length, nextCursor: end < files.length ? end : null },
                metadata: { sourceKey: comparison.id, source: comparison.source } };
            responses.push(JSON.stringify(response));
            return response;
        };
        const destination = (active: boolean) => <AppPaneProvider><SessionScmReviewDetailsView sessionId={sessionId} serverId={serverId}
            active={active} scopeId={`session:${sessionId}`} target={{ comparison: { kind: 'session' }, view: 'files' }} /></AppPaneProvider>;
        const screen = await renderUnmeasuredScreen(destination(true));
        const captures = () => boundary.calls.filter(call => call.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE);
        expect(captures()).toHaveLength(0);
        const layout = async (height: number) => act(async () => screen.findByType(WorkspaceScmReviewBody)
            .findAll(node => typeof node.props.onLayout === 'function')[0]!.props.onLayout({ nativeEvent: { layout: { width: 900, height } } }));
        await screen.update(destination(false));
        await layout(360);
        expect(captures()).toHaveLength(0);
        await screen.update(destination(true));
        const expected = Math.ceil(360 / resolveScmChangeCompactRowHeight(false));
        await vi.waitFor(() => expect(screen.findByType(CapturedComparisonFilesView).props.comparison.inventory.files).toHaveLength(expected));
        expect(captures()).toHaveLength(1);
        expect(captures()[0]?.payload).toMatchObject({ projection: { kind: 'index', limit: expected } });
        expect(responses[0]!.length).toBeLessThan(JSON.stringify(comparison).length * expected / files.length * 2);
        await layout(720);
        expect(captures()).toHaveLength(1);
        // Paging belongs inside the virtualized Review, where both the rail and
        // phone/stream scroll owners can reach it, rather than below its flex body.
        expect(screen.findAll(node => node.props.testID === 'scm-review-load-more').length).toBeGreaterThan(0);
        await screen.pressByTestIdAsync('scm-review-load-more');
        await vi.waitFor(() => expect(captures()).toHaveLength(2));
        expect(captures()[1]?.payload).toMatchObject({ comparisonId: comparison.id,
            projection: { kind: 'index', cursor: expected, limit: Math.ceil(720 / resolveScmChangeCompactRowHeight(false)) } });
        expect(screen.findByType(CapturedComparisonFilesView).props.comparison.inventory.files).toHaveLength(expected * 3);
        await screen.unmount();
        // Finish the cursor at the same owner without asking the renderer's recycler
        // boundary to mount every row of the large inventory at once.
        const terminal = await renderHook(() => useSessionCapturedScmComparison({ sessionId, serverId,
            comparison: { kind: 'session' }, indexPageSize: files.length }));
        await act(async () => terminal.getCurrent().loadMore());
        expect(captures()).toHaveLength(3);
        expect(captures()[2]?.payload).toMatchObject({ comparisonId: comparison.id,
            projection: { kind: 'index', cursor: expected * 3, limit: files.length } });
        expect(terminal.getCurrent().page).toEqual({ totalFiles: files.length, nextCursor: null });
        expect(terminal.getCurrent().comparison?.inventory.files.map(file => file.path)).toEqual(files.map(file => file.path));
        await act(async () => terminal.getCurrent().loadMore());
        expect(captures()).toHaveLength(3);
        await terminal.unmount();
    });

    it('reports complete zero Viewed coverage after an empty marks read', async () => {
        const { projectCapturedScmViewed } = await import('./useCapturedScmComparison');
        const comparison = ScmComparisonSchema.parse({ id: '7'.repeat(64), source: { kind: 'session', sessionId: 'capture-session' },
            repository: { rootPath: '/repo/exact' }, endpoints: {}, inventory: { state: 'complete', reasons: [], files: [changedFile] } });
        const page = { totalFiles: 1, nextCursor: null };
        const marks = { record: null, pending: false, unavailableReason: null };
        expect(projectCapturedScmViewed(comparison, page, marks).progress).toEqual({ viewed: 0, total: 1, coverage: 'complete' });
        expect(projectCapturedScmViewed(comparison, page, { ...marks, pending: true }).progress)
            .toEqual({ viewed: 0, total: 1, coverage: 'unknown' });
        expect(projectCapturedScmViewed(comparison, page, { ...marks, unavailableReason: 'reviewed_marks_unavailable' }).progress)
            .toEqual({ viewed: 0, total: 1, coverage: 'unknown' });
    });

    it('reports partial Viewed coverage until the capture reader loads the page with a viewed file', async () => {
        const { applyScmReviewedMarkIntent } = await import('@happier-dev/protocol/scm/reviewedMarks');
        const { projectCapturedScmViewed } = await import('./useCapturedScmComparison');
        const { useCapturedComparisonEvidence } = await import('./useCapturedComparisonEvidence');
        const makeFile = (path: string, hunk: string) => ({ ...changedFile, path,
            evidence: { ...changedFile.evidence, unifiedDiff: changedFile.evidence.unifiedDiff.replaceAll(changedFile.path, path) },
            occurrences: [{ id: hunk, alias: hunk, path, position: 0,
                before: { startLine: 1, lineCount: 1 }, after: { startLine: 1, lineCount: 1 } }] });
        const laterFile = makeFile(changedFile.path, 'later-page:hunk');
        const allFiles = [...Array.from({ length: 100 }, (_, index) => makeFile(`src/file-${index}.ts`, `file-${index}:hunk`)), laterFile];
        const comparison = ScmComparisonSchema.parse({ id: '8'.repeat(64), source: { kind: 'session', sessionId: 'capture-session' },
            repository: { rootPath: '/repo/exact' }, endpoints: {}, inventory: { state: 'complete', reasons: [], files: allFiles } });
        const marks = applyScmReviewedMarkIntent(comparison, null, ['later-page:hunk'], true);
        const indexFiles = allFiles.map(file => ({ ...file, evidence: { state: 'deferred', reason: 'Captured file evidence is fetched when opened.' } }));
        boundary.response = (payload: { projection: { cursor?: number; limit: number } }) => {
            const start = payload.projection.cursor ?? 0;
            const end = Math.min(allFiles.length, start + payload.projection.limit);
            return { success: true, comparison: { ...comparison, inventory: { ...comparison.inventory, files: indexFiles.slice(start, end) } },
                page: { totalFiles: allFiles.length, nextCursor: end < allFiles.length ? end : null },
                metadata: { sourceKey: comparison.id, source: comparison.source } };
        };
        const capture = await mount({ kind: 'session' }, true, true, 100);
        const readProgress = (read: ScmComparison | null = capture.getCurrent().comparison) => {
            const { page } = capture.getCurrent();
            if (read === null) throw new Error('Expected the mounted capture reader to return evidence');
            return projectCapturedScmViewed(read, page, { record: marks, pending: false, unavailableReason: null }).progress;
        };
        await vi.waitFor(() => expect(capture.getCurrent().page?.nextCursor).toBe(100));
        expect(readProgress()).toEqual({ viewed: 0, total: 101, coverage: 'partial' });
        await act(async () => capture.getCurrent().loadMore());
        expect(capture.getCurrent().page?.nextCursor).toBeNull();
        expect(readProgress()).toEqual({ viewed: 0, total: 101, coverage: 'partial' });
        const sessionId = 'capture-session';
        const serverId = getStorage().getState().sessions[sessionId]!.serverId!;
        boundary.pinnedFileResponse = { success: true, capturedFile: laterFile, diff: laterFile.evidence.unifiedDiff };
        const evidence = await renderHook(() => useCapturedComparisonEvidence(capture.getCurrent().comparison, { host: { sessionId }, serverId }));
        await act(async () => { await evidence.getCurrent().read(laterFile.path); });
        expect(readProgress(evidence.getCurrent().comparison)).toEqual({ viewed: 1, total: 101, coverage: 'partial' });
        expect(readProgress(comparison)).toEqual({ viewed: 1, total: 101, coverage: 'complete' });
        expect(boundary.calls.filter(call => call.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE)).toHaveLength(2);
        expect(boundary.calls.filter(call => call.method === RPC_METHODS.SCM_DIFF_FILE)).toHaveLength(1);
        await evidence.unmount();
        await capture.unmount();
    });
    it.each(['unavailable', 'incomplete', 'complete'] as const)('shows an empty %s capture without claiming unavailable evidence has no changes', async state => {
        const prior = await mount({ kind: 'session' }, false);
        await prior.unmount();
        const sessionId = 'capture-session';
        const serverId = getStorage().getState().sessions[sessionId]!.serverId!;
        const { CapturedComparisonFilesView } = await import('./CapturedComparisonFilesView');
        const { KeyboardShortcutProvider } = await import('@/keyboard/KeyboardShortcutProvider');
        const comparison = ScmComparisonSchema.parse({ id: 'f'.repeat(64), source: { kind: 'session', sessionId },
            repository: { rootPath: '/repo/exact' }, endpoints: {}, inventory: { state,
                reasons: state === 'complete' ? [] : ['Repository evidence could not be captured.'], files: [] } });
        function RefreshableCapture() {
            const [current, setCurrent] = React.useState(comparison);
            return React.createElement(CapturedComparisonFilesView, { comparison: current, sessionId, serverId, maxFiles: 1, maxChangedLines: 100,
                onRefresh: () => setCurrent({ ...comparison, inventory: { state: 'complete', reasons: [], files: [] } }) });
        }
        const screen = await renderScreen(React.createElement(KeyboardShortcutProvider, null, React.createElement(RefreshableCapture)));
        try {
            expect(screen.findByTestId('changed-files-review-empty') !== null).toBe(state === 'complete');
            expect(screen.findByTestId('captured-comparison-unavailable') !== null).toBe(state !== 'complete');
            if (state !== 'complete') {
                expect(screen.getTextContent()).toContain(comparison.inventory.reasons[0]);
                await screen.pressByTestIdAsync('captured-comparison-unavailable-action');
                expect(screen.findByTestId('captured-comparison-unavailable') === null).toBe(true);
                expect(screen.findByTestId('changed-files-review-empty') !== null).toBe(true);
            }
        } finally {
            await screen.unmount();
        }
    });

    it.each([
        { latestTurnId: null, host: 'without a turn' },
        { latestTurnId: 'turn-1', host: 'with a turn' },
        { latestTurnId: undefined, host: 'without a scope picker' },
    ])('explains a Session start that was never saved $host without an error or Retry', async ({ latestTurnId }) => {
        const prior = await mount({ kind: 'session' }, false);
        await prior.unmount();
        const sessionId = 'capture-session';
        const serverId = getStorage().getState().sessions[sessionId]!.serverId!;
        const { CapturedComparisonFilesView } = await import('./CapturedComparisonFilesView');
        const { KeyboardShortcutProvider } = await import('@/keyboard/KeyboardShortcutProvider');
        const { t } = await import('@/text');
        const reason = 'Internal diagnostic for a missing start';
        const comparison = ScmComparisonSchema.parse({ id: 'e'.repeat(64), source: { kind: 'session', sessionId },
            repository: { rootPath: '/repo/exact' }, endpoints: {}, freshness: 'unknown', inventory: { state: 'unavailable',
                unavailableCode: 'session_start_not_saved', reasons: [reason], files: [] } });
        const screen = await renderScreen(React.createElement(KeyboardShortcutProvider, null,
            React.createElement(CapturedComparisonFilesView, { comparison, sessionId, serverId, maxFiles: 1, maxChangedLines: 100,
                onRefresh: () => {}, ...(latestTurnId === undefined ? {} : { scopeChoice: { latestTurnId } }) })));
        try {
            expect(screen.findByTestId('captured-comparison-no-session-start')).not.toBeNull();
            expect(screen.findByTestId('captured-comparison-unavailable')).toBeNull();
            expect(screen.findByTestId('captured-comparison-no-session-start-action')).toBeNull();
            expect(screen.findByTestId('captured-comparison-freshness')).toBeNull();
            const text = screen.getTextContent();
            expect(text).not.toContain(reason);
            expect(text.includes(t('scmComparison.scope.workingTree'))).toBe(latestTurnId !== undefined);
            expect(text.includes(t('scmComparison.scope.latestTurn'))).toBe(Boolean(latestTurnId));
        } finally {
            await screen.unmount();
        }
    });

    it('keeps captured hydration from replacing unchanged review rows or the pending-read fetcher', async () => {
        const prior = await mount({ kind: 'session' }, false);
        await prior.unmount();
        const sessionId = 'capture-session';
        const serverId = getStorage().getState().sessions[sessionId]!.serverId!;
        const { CapturedComparisonFilesView } = await import('./CapturedComparisonFilesView');
        const { ChangedFilesReview } = await import('@/components/workspaces/scm/review/ChangedFilesReview');
        const { KeyboardShortcutProvider } = await import('@/keyboard/KeyboardShortcutProvider');
        const { capturedScmFileReadKey, retainCapturedScmFile } = await import('@/sync/ops/scmDiffSummary/generate');
        const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const comparison = ScmComparisonSchema.parse({ id: 'a'.repeat(64), source: { kind: 'session', sessionId },
            repository: { rootPath: '/repo/exact' }, endpoints: {}, inventory: { state: 'complete', reasons: [],
                files: ['a.ts', 'b.ts', 'c.ts'].map(path => ({ ...changedFile, path, linesAdded: 1, linesRemoved: 1,
                    evidence: { state: 'deferred', reason: 'Captured evidence loads on demand.' } })) } });
        const screen = await renderScreen(React.createElement(KeyboardShortcutProvider, null,
            React.createElement(CapturedComparisonFilesView, { comparison, sessionId, serverId, maxFiles: 1, maxChangedLines: 100 })));
        const before = screen.findByType(ChangedFilesReview).props;
        const scope = await renderHook(() => useServerCredentialAccountScopeBinding(serverId));
        await vi.waitFor(() => expect(scope.getCurrent().binding).toBeTruthy());
        const binding = scope.getCurrent().binding!;
        const evidenceKey = capturedScmFileReadKey(binding.scope, { sessionId }, '/repo/exact', comparison.id);
        await act(async () => retainCapturedScmFile(binding, { sessionId, cwd: '/repo/exact' }, evidenceKey,
            { ...comparison.inventory.files[0]!, evidence: changedFile.evidence }));
        const after = screen.findByType(ChangedFilesReview).props;
        expect(after.providerDiffByPath.get('a.ts')).toBe(changedFile.evidence.unifiedDiff);
        expect(after.fetchUnifiedDiffForPath).toBe(before.fetchUnifiedDiffForPath);
        expect(after.allRepositoryChangedFiles).toBe(before.allRepositoryChangedFiles);
        expect(after.snapshot).toBe(before.snapshot);
        expect(after.initialCollapsedPaths).toBe(before.initialCollapsedPaths);
    });
    it.each(['phone resize', 'Home return'] as const)('retains paged evidence and recovery across %s', async (transition) => {
        const source = { kind: 'session' as const };
        const comparison = ScmComparisonSchema.parse({ id: '1'.repeat(64), source: { ...source, sessionId: 'capture-session' },
            repository: { rootPath: '/repo/exact' }, endpoints: {},
            inventory: { state: 'complete', reasons: [], files: [{ ...changedFile, occurrences: [{
                id: 'phone-recovery:hunk', alias: 'phone-recovery:hunk', path: changedFile.path, position: 0,
                before: { startLine: 1, lineCount: 1 }, after: { startLine: 1, lineCount: 1 },
            }] }] } });
        boundary.response = { success: true, comparison, metadata: { sourceKey: comparison.id, source: comparison.source },
            page: { totalFiles: 2, nextCursor: 1 } };
        const hook = await mount(source, false);
        await hook.unmount();
        boundary.calls = [];
        const sessionId = 'capture-session';
        const serverId = getStorage().getState().sessions[sessionId]!.serverId!;
        const { SessionViewerDestinationScope } = await import('@/components/sessions/viewer/SessionViewerDestinationScope');
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = await TokenStorage.getCredentialsForServerUrl('https://capture-session.example.test', { serverId });
        const destination = (layout: string) => <InjectedAuthProvider credentials={credentials}><SessionViewerDestinationScope sessionId={sessionId} serverId={serverId}>
            <AppPaneProvider><SessionScmReviewDetailsView key={layout} sessionId={sessionId} serverId={serverId}
                scopeId={`session:${sessionId}`} target={{ comparison: source, view: 'files' }} /></AppPaneProvider>
        </SessionViewerDestinationScope></InjectedAuthProvider>;
        const screen = await renderScreen(destination('desktop'));
        await vi.waitFor(() => expect(screen.findHostByTestId('scm-review-load-more')).toBeTruthy());
        boundary.response = new RpcError('RPC target disconnected after request submission', 'RPC_OUTCOME_UNKNOWN');
        await screen.pressByTestIdAsync('scm-review-load-more');
        await vi.waitFor(() => expect(screen.findByTestId('captured-comparison-refresh-error-action')).toBeTruthy());
        const readsBeforeResize = comparisonCalls().length;
        const { getScmDiffSummaryState } = await import('@/sync/ops/scmDiffSummary/generate');
        const retainedError = () => Object.values(getScmDiffSummaryState().capturedReadsByKey ?? {})
            .find(entry => entry.value.comparison?.id === comparison.id)?.value.error;
        // The real SCM read adapter preserves transport identity through the Action and captured owner.
        const failedRead = retainedError();
        expect(failedRead).toMatchObject({ code: 'RPC_OUTCOME_UNKNOWN', message: expect.any(String) });
        for (const layout of ['phone', 'desktop-again']) {
            if (transition === 'Home return') await screen.update(<React.Fragment />);
            await screen.update(destination(layout));
            const { SessionCapturedScmReviewDetailsView } = await import('@/components/sessions/files/views/SessionCapturedScmReviewDetailsView');
            await act(async () => screen.findByType(SessionCapturedScmReviewDetailsView)
                .findAll(node => typeof node.props.onLayout === 'function')[0]!
                .props.onLayout({ nativeEvent: { layout: { width: layout === 'phone' ? 390 : 1440 } } }));
            await vi.waitFor(() => expect(screen.findHostByTestId('captured-comparison-files')).toBeTruthy());
            expect(screen.findByTestId('captured-comparison-refresh-error-action')).toBeTruthy();
            expect(screen.getTextContent()).toContain('new');
            expect(screen.findHostByTestId('scm-review-load-more')).toBeTruthy();
            expect(comparisonCalls().slice(readsBeforeResize)).toEqual([]);
            expect(retainedError()).toEqual(failedRead);
        }
        const failedPageRequest = comparisonCalls().at(-1)?.payload;
        const secondPath = 'second-captured-file.ts';
        const firstFile = comparison.inventory.files[0]!;
        const secondFile = { ...firstFile, path: secondPath, occurrences: firstFile.occurrences.map(occurrence => ({
            ...occurrence, path: secondPath, id: 'second-captured-file:hunk', alias: 'second-captured-file:hunk',
        })) };
        boundary.response = { success: true, comparison: { ...comparison, inventory: { ...comparison.inventory, files: [secondFile] } },
            metadata: { sourceKey: comparison.id, source: comparison.source }, page: { totalFiles: 2, nextCursor: null } };
        await screen.pressByTestIdAsync('captured-comparison-refresh-error-action');
        await vi.waitFor(() => expect(screen.findByTestId('captured-comparison-refresh-error')).toBeNull());
        expect(screen.findHostByTestId('captured-comparison-files')).toBeTruthy();
        expect(comparisonCalls()).toHaveLength(readsBeforeResize + 1);
        expect(failedPageRequest).toMatchObject({ comparisonId: comparison.id, projection: { cursor: 1 } });
        expect(comparisonCalls().at(-1)?.payload).toEqual(failedPageRequest);
        expect(screen.getTextContent()).toContain('changed.ts');
        expect(screen.getTextContent()).toContain(secondPath);
    });
    it('restores the selected Review scope and loaded pages when Home reopens an untargeted Review', async () => {
        const source = { kind: 'session' as const };
        const file = (path: string) => ({ ...changedFile, path, occurrences: [{
            id: `selected-scope:${path}`, alias: path, path, position: 0,
            before: { startLine: 1, lineCount: 1 }, after: { startLine: 1, lineCount: 1 },
        }] });
        const comparison = ScmComparisonSchema.parse({ id: '3'.repeat(64), source: { ...source, sessionId: 'capture-session' },
            repository: { rootPath: '/repo/exact' }, endpoints: {},
            inventory: { state: 'complete', reasons: [], files: [file(changedFile.path)] } });
        boundary.response = { success: true, comparison, metadata: { sourceKey: comparison.id, source: comparison.source },
            page: { totalFiles: 3, nextCursor: 1 } };
        const setup = await mount(source, false);
        await setup.unmount();
        const sessionId = 'capture-session';
        const serverId = getStorage().getState().sessions[sessionId]!.serverId!;
        getStorage().setState({ sessions: { ...getStorage().getState().sessions,
            [sessionId]: { ...getStorage().getState().sessions[sessionId]!, latestTurnId: 'latest-turn' } } });
        const { SessionViewerDestinationScope } = await import('@/components/sessions/viewer/SessionViewerDestinationScope');
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { CapturedComparisonFilesView } = await import('./CapturedComparisonFilesView');
        const { ScmComparisonScopePicker } = await import('./ScmComparisonScopePicker');
        const credentials = await TokenStorage.getCredentialsForServerUrl('https://capture-session.example.test', { serverId });
        const destination = (target: import('@/components/sessions/panes/details/sessionDetailsTabBuilders').SessionScmReviewTarget) =>
            <InjectedAuthProvider credentials={credentials}><SessionViewerDestinationScope sessionId={sessionId} serverId={serverId}>
                <AppPaneProvider><SessionScmReviewDetailsView sessionId={sessionId} serverId={serverId}
                    scopeId={`session:${sessionId}`} target={target} /></AppPaneProvider>
            </SessionViewerDestinationScope></InjectedAuthProvider>;
        const screen = await renderScreen(destination({ comparison: source, view: 'files' }));
        await vi.waitFor(() => expect(screen.findAllByType(CapturedComparisonFilesView)).toHaveLength(1));
        boundary.response = { success: true,
            comparison: { ...comparison, inventory: { ...comparison.inventory, files: [file('src/second.ts')] } },
            metadata: { sourceKey: comparison.id, source: comparison.source }, page: { totalFiles: 3, nextCursor: 2 } };
        await screen.pressByTestIdAsync('scm-review-load-more');
        await vi.waitFor(() => expect(screen.findByType(CapturedComparisonFilesView).props.comparison.inventory.files).toHaveLength(2));
        const reads = comparisonCalls().length;
        await screen.update(<React.Fragment />);
        await screen.update(destination({ view: 'files' }));
        expect(screen.findByType(ScmComparisonScopePicker).props.current).toMatchObject(source);
        expect(screen.findByType(CapturedComparisonFilesView).props.comparison.inventory.files.map((file: { path: string }) => file.path))
            .toEqual(['src/changed.ts', 'src/second.ts']);
        expect(screen.findByType(CapturedComparisonFilesView).props.page).toEqual({ totalFiles: 3, nextCursor: 2 });
        // The pane reads the checkout's live status again; the retained comparison is not read a second time.
        expect(comparisonCalls().slice(reads).filter(call => call.method !== RPC_METHODS.SCM_STATUS_SNAPSHOT)).toEqual([]);
        // An explicit destination remains authoritative over the retained default.
        await screen.update(destination({ comparison: { kind: 'turnCheckpoint', turnId: 'explicit-turn' }, view: 'files' }));
        expect(screen.findByType(ScmComparisonScopePicker).props.current).toMatchObject({ kind: 'turnCheckpoint', turnId: 'explicit-turn' });
        await screen.unmount();
        const { getScmReviewComparison } = await import('@/sync/ops/scmDiffSummary/generate');
        const scope = { serverId, accountId: 'captured-account' };
        expect(getScmReviewComparison(scope, sessionId)).toMatchObject({ kind: 'turnCheckpoint', turnId: 'explicit-turn' });
        await TokenStorage.removeCredentialsForServerUrl('https://capture-session.example.test', { serverId });
        expect(getScmReviewComparison(scope, sessionId)).toBeNull();
    });
    it('restores successful pages on Home return and continues from the retained cursor', async () => {
        const source = { kind: 'session' as const };
        const comparison = ScmComparisonSchema.parse({ id: '2'.repeat(64), source: { ...source, sessionId: 'capture-session' },
            repository: { rootPath: '/repo/exact' }, endpoints: {},
            inventory: { state: 'complete', reasons: [], files: [changedFile] } });
        boundary.response = { success: true, comparison, metadata: { sourceKey: comparison.id, source: comparison.source },
            page: { totalFiles: 3, nextCursor: 1 } };
        const first = await mount(source);
        await vi.waitFor(() => expect(first.getCurrent().comparison).toEqual(comparison));
        const secondPage = { ...comparison, inventory: { ...comparison.inventory, files: [{ ...changedFile, path: 'src/second.ts' }] } };
        boundary.response = { success: true, comparison: secondPage, metadata: { sourceKey: comparison.id, source: comparison.source },
            page: { totalFiles: 3, nextCursor: 2 } };
        await act(async () => first.getCurrent().loadMore());
        const sessionId = 'capture-session';
        const serverId = getStorage().getState().sessions[sessionId]!.serverId!;
        const result = ScmDiffSummaryResultSchema.parse({ resultId: 'warm-reading', revision: 0, canUndo: false,
            output: { success: true, resultId: 'warm-reading', revision: 0, sourceKey: comparison.id,
                metadata: { sourceKey: comparison.id, source: comparison.source }, comparison,
                requestedOutputs: ['walkthrough'], outputs: { walkthrough: { state: 'pending' } },
                analysis: { suppliedChangeRefs: [], analysedChangeRefs: [], remainingChangeRefs: [] } } });
        await act(async () => { loadSavedScmDiffSummaryResult({ cwd: '/repo/exact', sessionId, scope: { serverId, accountId: 'captured-account' }, result }); });
        await first.unmount();
        const readsBeforeReturn = comparisonCalls().length;
        const returned = await renderHook(() => useSessionCapturedScmComparison({ sessionId, serverId, comparison: source, knownComparison: comparison, indexPageSize: 1 }));
        await vi.waitFor(() => expect(returned.getCurrent().comparison?.inventory.files.map(file => file.path))
            .toEqual(['src/changed.ts', 'src/second.ts']));
        expect(returned.getCurrent()).toMatchObject({ loading: false, page: { totalFiles: 3, nextCursor: 2 },
            comparison: { freshness: 'unknown' } });
        expect(comparisonCalls()).toHaveLength(readsBeforeReturn);
        boundary.response = { success: true, comparison: { ...comparison, inventory: { ...comparison.inventory, files: [] } },
            metadata: { sourceKey: comparison.id, source: comparison.source }, page: { totalFiles: 3, nextCursor: null } };
        await act(async () => returned.getCurrent().loadMore());
        expect(comparisonCalls().at(-1)?.payload).toMatchObject({ comparisonId: comparison.id, projection: { kind: 'index', cursor: 2 } });
        await returned.unmount();
        // The credential-owned lifetime, rather than any mounted reader, releases retained evidence.
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const url = 'https://capture-session.example.test';
        const credentials = (await TokenStorage.getCredentialsForServerUrl(url, { serverId }))!;
        const sessionState = getStorage().getState();
        await TokenStorage.removeCredentialsForServerUrl(url, { serverId });
        await TokenStorage.setCredentialsForServerUrl(url, { serverId }, credentials);
        getStorage().setState({ sessions: sessionState.sessions, machines: sessionState.machines,
            machineListByServerId: sessionState.machineListByServerId });
        boundary.response = { success: true, comparison: { ...comparison, id: '4'.repeat(64) },
            metadata: { sourceKey: comparison.id, source: comparison.source } };
        const reopened = await renderHook(() => useSessionCapturedScmComparison({ sessionId, serverId, comparison: source, indexPageSize: 1 }));
        await vi.waitFor(() => expect(reopened.getCurrent().comparison?.id).toBe('4'.repeat(64)));
    });
    it('retains a completed turn capture when navigation pins it before switching to Files', async () => {
        const source = { kind: 'turnCheckpoint' as const, turnId: 'completed-turn' };
        const comparison = ScmComparisonSchema.parse({ id: 'f'.repeat(64), source,
            repository: { rootPath: '/repo/exact' }, endpoints: { before: 'turn-start', after: 'turn-final' },
            inventory: { state: 'complete', reasons: [], files: [changedFile] } });
        boundary.response = { success: true, comparison, metadata: { sourceKey: comparison.id, source } };
        const prior = await mount(source, false);
        await prior.unmount();
        boundary.calls = [];
        const sessionId = 'capture-turnCheckpoint';
        const serverId = getStorage().getState().sessions[sessionId]!.serverId!;
        const hook = await renderHook<ReturnType<typeof useSessionCapturedScmComparison>, SessionScmReviewComparison>((selector) => useSessionCapturedScmComparison({
            sessionId, serverId, comparison: selector, indexPageSize: 1,
        }), { initialProps: source });
        await vi.waitFor(() => expect(hook.getCurrent().comparison).toEqual(comparison));
        boundary.response = { success: false, errorCode: 'DIFF_UNAVAILABLE', error: 'A second read must not replace evidence already loaded.' };
        await hook.rerender({ ...source, comparisonId: comparison.id });
        expect(hook.getCurrent()).toMatchObject({ comparison, loading: false, error: null });
        expect(comparisonCalls()).toHaveLength(1);
        // A different pinned identity must still read its own evidence and
        // must never inherit this turn's previous successful comparison.
        await hook.rerender({ ...source, comparisonId: 'e'.repeat(64) });
        await vi.waitFor(() => expect(hook.getCurrent().loading).toBe(false));
        expect(hook.getCurrent().comparison).toBeNull();
        expect(hook.getCurrent().error).toBeTruthy();
        expect(comparisonCalls()).toHaveLength(2);
    });
    it('reviews captured files with one keyboard cursor, numbering and content-key marks', async () => {
        const mounted = await mount({ kind: 'session' }, false);
        await mounted.unmount();
        const sessionId = 'capture-session';
        const serverId = getStorage().getState().sessions[sessionId]!.serverId!;
        const { buildReviewUnits } = await import('@happier-dev/protocol/scm/comparisonOccurrences');
        const { createScmReviewedMarksRecordPort } = await import('@happier-dev/protocol/scm/reviewedMarks');
        const { CapturedComparisonFilesView } = await import('./CapturedComparisonFilesView');
        const { DiffViewer } = await import('@/components/ui/code/diff/DiffViewer');
        const { KeyboardShortcutProvider } = await import('@/keyboard/KeyboardShortcutProvider');
        const comparison = ScmComparisonSchema.parse({ id: 'a'.repeat(64), source: { kind: 'session', sessionId },
            repository: { rootPath: '/repo/exact' }, endpoints: {}, inventory: { state: 'complete', reasons: [],
                files: ['a.ts', 'b.ts'].map(path => ({ ...changedFile, path, occurrences: [{
                    id: `capture:${path}`, alias: path, path, position: 0,
                    before: { startLine: 1, lineCount: 1 }, after: { startLine: 1, lineCount: 1 },
                }] })) } });
        const diff = changedFile.evidence.unifiedDiff;
        const keys = ['a.ts', 'b.ts'].flatMap(path => buildReviewUnits(path, undefined, diff).map(unit => unit.key));
        let value: unknown = null;
        let version = -1;
        const port = createScmReviewedMarksRecordPort({ source: { repositoryRootPath: '/repo/exact',
            source: { kind: 'session', sessionId }, changeKeys: keys }, transport: {
            read: async () => ({ value, version }),
            compareAndSet: async next => { value = next; version += 1; return { success: true, version }; },
        } });
        getStorage().setState({ settings: { ...getStorage().getState().settings,
            keyboardSingleKeyShortcutsEnabled: true, keyboardShortcutOverridesV1: {}, keyboardShortcutDisabledCommandIdsV1: [] } });
        function Review() {
            const [record, setRecord] = React.useState<import('@happier-dev/protocol/scm/reviewedMarks').ScmReviewedMarksRecord | null>(null);
            return <CapturedComparisonFilesView comparison={comparison} sessionId={sessionId} page={{ totalFiles: 2, nextCursor: null }}
                workspaceScope={{ serverId, machineId: `machine:${sessionId}`, rootPath: '/repo/exact' }}
                marks={{ record, pending: false, unavailableReason: null, setReviewed: () => {}, clear: () => {},
                    setReviewedKeys: (selected, reviewed) => { void port.setReviewedKeys(selected, reviewed).then(result => {
                        if (result.success) setRecord(result.record);
                    }); } }} comparisonChrome={{ indexPlacement: 'stream', renderBarLeading: () => null,
                    renderHeader: (_coverage, facts) => <>{facts?.viewed}{facts?.viewedFilter}</> }}
                maxFiles={10} maxChangedLines={100} />;
        }
        const screen = await renderScreen(<KeyboardShortcutProvider handlers={{}}><Review /></KeyboardShortcutProvider>);
        const rows = () => screen.findAllByType(DiffViewer);
        await vi.waitFor(() => expect(rows()).toHaveLength(1));
        expect(rows()[0]!.props.hunks.numbering.total()).toBe(2);
        await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', code: 'KeyJ', bubbles: true })); });
        // The recycler boundary has no viewport: report the rows revealed by the navigation scroll.
        const { DiffFilesListView } = await import('@/components/ui/code/diff/DiffFilesListView');
        await act(async () => screen.findByType(DiffFilesListView).props.onViewableItemsChanged({
            viewableItems: [0, 1].map(index => ({ index, isViewable: true, key: `${index}` })),
            changed: [],
        }));
        await vi.waitFor(() => expect(rows()).toHaveLength(2));
        expect(rows().map(row => row.props.hunks.numbering.offset())).toEqual([0, 1]);
        expect(rows().map(row => row.props.hunks.currentIndex)).toEqual([null, 0]);
        await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', code: 'KeyR', bubbles: true })); });
        await vi.waitFor(() => expect(value).toMatchObject({ reviewedChangeKeys: [keys[1]] }));
        const info = (await import('@/components/ui/code/diff/hunks/buildDiffHunkTable')).buildDiffHunkTable({ mode: 'unified', filePath: 'b.ts', unifiedDiff: diff }).hunks[0]!;
        expect(rows()[1]!.props.hunks.stateOf(info)).toBe('kept');
        const { ScmComparisonFactSentence } = await import('./ScmComparisonHeader');
        expect(screen.findByType(ScmComparisonFactSentence).props.counts).toEqual([1, 2]);
        await screen.pressByTestIdAsync('scm-comparison:hide-viewed');
        await vi.waitFor(() => expect(screen.findByType(DiffFilesListView).props.files.map((file: { key: string }) => file.key)).toEqual(['a.ts']));
        await screen.pressByTestIdAsync('scm-review-viewed-show');
        await vi.waitFor(() => expect(screen.findByType(DiffFilesListView).props.files.map((file: { key: string }) => file.key)).toEqual(['a.ts', 'b.ts']));
    });
    const messages = { moved_on: 'moved', update_required: 'update', unsupported: 'unsupported', unavailable: 'unavailable', unknown: 'unknown',
        discarded: 'discarded', restored: 'restored', kept_edited: 'edited', undone: 'undone', undo_conflict: 'conflict', undo: 'undo',
        note_failed: 'note failed', undo_unavailable: 'undo unavailable' } satisfies DiscardChangeMessages;
    it('offers restore-before-turn only for the turn scope while session keeps whole-file discard', async () => {
        const hook = await renderHook((selector: SessionScmReviewComparison) => useFileChangesActions({
            target: { serverId: 'home-a', machineId: 'machine-a', rootPath: '/repo/exact' }, filePath: 'src/a.ts', selector,
            comparison: ScmComparisonSchema.parse({ id: 'a'.repeat(64),
                source: selector.kind === 'session' ? { kind: 'session', sessionId: 'session-a' } : selector,
                repository: { rootPath: '/repo/exact' }, endpoints: {}, inventory: { state: 'complete', files: [], reasons: [] } }),
            messages, refresh: async () => {}, hasUnsavedEdits: () => false,
            onReplacedUnsavedEdits: () => {}, changed: true, confirmUnsaved: { title: 'Replace draft' },
        }), { initialProps: { kind: 'session' } });
        expect(hook.getCurrent().changes.discardAll).toBeTypeOf('function');
        expect(hook.getCurrent().changes.restoreBeforeTurn).toBeUndefined();
        await hook.rerender({ kind: 'turnCheckpoint', turnId: 'turn-4' });
        expect(hook.getCurrent().changes.discardAll).toBeTypeOf('function');
        expect(hook.getCurrent().changes.restoreBeforeTurn).toBeTypeOf('function');
    });
    it('keeps a rendered restore callback bound to its original file, turn and expected hash', async () => {
        const prior = await mount({ kind: 'session' }, false);
        await prior.unmount();
        boundary.calls = [];
        const sessionId = 'capture-session';
        const serverId = getStorage().getState().sessions[sessionId]!.serverId!;
        const first = { path: 'src/a.ts', turnId: 'turn-4', hash: 'b'.repeat(64), comparisonId: 'a'.repeat(64) };
        const second = { path: 'src/b.ts', turnId: 'turn-8', hash: 'd'.repeat(64), comparisonId: 'c'.repeat(64) };
        const hook = await renderHook((selected: typeof first) => useFileChangesActions({
            target: { serverId, machineId: 'machine:capture-session', rootPath: '/repo/exact' },
            filePath: selected.path, selector: { kind: 'turnCheckpoint', turnId: selected.turnId }, expectedHash: selected.hash,
            comparison: ScmComparisonSchema.parse({ id: selected.comparisonId, source: { kind: 'turnCheckpoint', turnId: selected.turnId },
                repository: { rootPath: '/repo/exact' }, endpoints: {}, inventory: { state: 'complete', files: [], reasons: [] } }),
            messages, refresh: async () => {}, hasUnsavedEdits: () => false,
            onReplacedUnsavedEdits: () => {}, changed: true, confirmUnsaved: { title: 'Replace draft' },
        }), { initialProps: first });
        const renderedRestore = hook.getCurrent().changes.restoreBeforeTurn!;
        await hook.rerender(second);
        boundary.response = { success: true, entries: [{ path: first.path, status: 'restored', hashBefore: first.hash, hashAfter: 'e'.repeat(64) }] };
        await act(async () => renderedRestore());
        expect(boundary.calls.find(call => call.method === RPC_METHODS.SCM_CHANGE_DISCARD)?.payload).toMatchObject({ entries: [{
            path: first.path, expectedHash: first.hash, against: { comparisonId: first.comparisonId, source: { kind: 'turnCheckpoint', turnId: first.turnId } },
        }] });
    });
    it('confirms whole-file restore only for unsaved editor content and retains it on cancellation', async () => {
        const prior = await mount({ kind: 'session' }, false);
        await prior.unmount();
        boundary.calls = [];
        boundary.response = { success: true, entries: [{ path: 'src/a.ts', status: 'restored', hashBefore: 'b'.repeat(64), hashAfter: 'a'.repeat(64) }] };
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.confirm).mockClear();
        vi.mocked(Modal.confirm).mockResolvedValue(false);
        const onReplacedUnsavedEdits = vi.fn();
        const sessionId = 'capture-session';
        const serverId = getStorage().getState().sessions[sessionId]!.serverId!;
        const hook = await renderHook((dirty: boolean) => useFileChangesActions({
            target: { serverId, machineId: 'machine:capture-session', rootPath: '/repo/exact' },
            filePath: 'src/a.ts', selector: { kind: 'workingTree' }, comparison: null, messages,
            refresh: async () => {}, hasUnsavedEdits: () => dirty,
            onReplacedUnsavedEdits, changed: true, confirmUnsaved: { title: 'Replace draft' },
        }), { initialProps: false });
        await act(async () => hook.getCurrent().changes.discardAll!());
        expect(boundary.calls.filter(call => call.method === RPC_METHODS.SCM_CHANGE_DISCARD)).toHaveLength(1);
        expect(Modal.confirm).not.toHaveBeenCalled();
        await hook.rerender(true);
        await act(async () => hook.getCurrent().changes.discardAll!());
        expect(Modal.confirm).toHaveBeenCalledOnce();
        expect(onReplacedUnsavedEdits).not.toHaveBeenCalled();
        expect(boundary.calls.filter(call => call.method === RPC_METHODS.SCM_CHANGE_DISCARD)).toHaveLength(1);
        vi.mocked(Modal.confirm).mockResolvedValue(true);
        await act(async () => hook.getCurrent().changes.discardAll!());
        expect(onReplacedUnsavedEdits).toHaveBeenCalledOnce();
    });
    it('offers the existing whole-turn rollback when a restore is unsupported or has moved on', async () => {
        const prior = await mount({ kind: 'session' }, false);
        await prior.unmount();
        boundary.calls = [];
        const sessionId = 'capture-session';
        const serverId = getStorage().getState().sessions[sessionId]!.serverId!;
        const comparison = ScmComparisonSchema.parse({ id: 'a'.repeat(64), source: { kind: 'turnCheckpoint', turnId: 'turn-4' },
            repository: { rootPath: '/repo/exact' }, endpoints: {}, inventory: { state: 'complete', files: [], reasons: [] } });
        const offerWholeTurnRollback = vi.fn();
        const hook = await renderHook(() => useFileChangesActions({
            target: { serverId, machineId: 'machine:capture-session', rootPath: '/repo/exact' },
            filePath: 'src/a.ts', selector: { kind: 'turnCheckpoint', turnId: 'turn-4' }, comparison, messages,
            refresh: async () => {}, hasUnsavedEdits: () => false,
            onReplacedUnsavedEdits: () => {}, changed: true, confirmUnsaved: { title: 'Replace draft' }, offerWholeTurnRollback,
        }));
        for (const errorCode of ['DISCARD_UNSUPPORTED', 'CHANGE_MOVED_ON']) {
            boundary.response = { success: false, errorCode, error: errorCode };
            await act(async () => hook.getCurrent().changes.restoreBeforeTurn!());
        }
        expect(offerWholeTurnRollback.mock.calls).toEqual([['turn-4'], ['turn-4']]);
    });
    it('keeps Uncommitted live without captures while tab state changes and agent writes arrive', async () => {
        const prior = await mount({ kind: 'session' }, false);
        await prior.unmount();
        boundary.calls = [];
        const sessionId = 'capture-session';
        const serverId = getStorage().getState().sessions[sessionId]!.serverId!;
        const hook = await renderHook((revision: number) => useFileChangesScope({
            host: { sessionId }, serverId, machine: { machineId: 'machine:capture-session', basePath: '/repo/exact' },
            identity: { machineId: 'machine:capture-session', basePath: '/repo/exact' },
            filePath: '/repo/exact/src/a.ts', liveChanged: true,
            view: { changesScope: { kind: 'workingTree' } }, onChangesScopeChange: () => {}, latestTurnId: 'turn-4',
        }), { initialProps: 0 });
        for (const revision of [1, 2, 3]) await hook.rerender(revision);
        expect(hook.getCurrent().current).toEqual({ kind: 'workingTree' });
        expect(hook.getCurrent().comparison).toBeNull();
        expect(comparisonCalls()).toEqual([]);
        expect(hook.getCurrent().options.map(option => option.sourceKind).sort()).toEqual(['session', 'turnCheckpoint', 'workingTree']);
        const pinned = await renderHook(() => useFileChangesScope({
            host: { sessionId }, serverId, machine: { machineId: 'machine:capture-session', basePath: '/repo/exact' },
            identity: { machineId: 'machine:capture-session', basePath: '/repo/exact' }, active: false,
            filePath: '/repo/exact/src/a.ts', liveChanged: true,
            onChangesScopeChange: () => {}, initialChanges: { kind: 'turnCheckpoint', turnId: 'turn-3', comparisonId: 'a'.repeat(64) }, latestTurnId: 'turn-4',
        }));
        expect(pinned.getCurrent().options.map(option => option.sourceKind).sort()).toEqual(['session', 'turnCheckpoint', 'workingTree']);
        expect(pinned.getCurrent().selector).toMatchObject({ turnId: 'turn-3', comparisonId: 'a'.repeat(64) });
    });
    it('restores a published walkthrough for Files Explain without first opening Walkthrough', async () => {
        const source = { kind: 'commit' as const, commit: 'saved-head' };
        const comparison = ScmComparisonSchema.parse({ id: 'published-comparison', source, repository: { rootPath: '/repo/exact' },
            endpoints: {}, inventory: { state: 'complete', files: [], reasons: [] } });
        const result = ScmDiffSummaryResultSchema.parse({ resultId: 'published-result', revision: 1, canUndo: false,
            output: { success: true, resultId: 'published-result', revision: 1, sourceKey: comparison.id,
                metadata: { sourceKey: comparison.id, source }, comparison, requestedOutputs: ['walkthrough'],
                outputs: { walkthrough: { state: 'complete', value: { title: 'Published reading', intro: 'Already generated', stops: [], otherChangeRefs: [] } } },
                analysis: { suppliedChangeRefs: [], analysedChangeRefs: [], remainingChangeRefs: [] } } });
        boundary.response = { success: true, comparison, metadata: { sourceKey: comparison.id, source } };
        boundary.savedResponse = { success: true, result };
        boundary.savedInventory = { success: true, results: [{ cwd: '/repo/exact', sessionId: 'capture-commit',
            resultId: result.resultId, revision: result.revision, comparisonId: comparison.id, source, bytes: 1, updatedAtMs: 1 }],
            count: 1, bytes: 1, sevenDayCost: { status: 'unavailable', pricedRunCount: 0, unpricedRunCount: 0, sinceMs: 0, untilMs: 1 } };
        const hook = await mount(source, false);
        await hook.unmount();
        const serverId = getStorage().getState().sessions['capture-commit']!.serverId!;
        scopes.push({ serverId, accountId: 'captured-account' });
        const screen = await renderScreen(<AppPaneProvider><SessionScmReviewDetailsView sessionId="capture-commit"
            serverId={serverId} scopeId="session:capture-commit" target={{ comparison: source, view: 'files' }} /></AppPaneProvider>);
        await vi.waitFor(() => expect(screen.findByTestId('captured-comparison-files')).toBeTruthy());
        await vi.waitFor(() => expect(screen.findByTestId('scm-comparison-explain')).toBeTruthy());
        expect(boundary.calls.some(call => call.method === RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_READ)).toBe(true);
        expect(boundary.calls.some(call => call.method === RPC_METHODS.SCM_DIFF_SUMMARY_GENERATE)).toBe(false);
    });
    it('keeps the published reading visible when a newer saved attempt failed before writing anything', async () => {
        const source = { kind: 'commit' as const, commit: 'saved-head' };
        const comparison = ScmComparisonSchema.parse({ id: 'published-comparison', source, repository: { rootPath: '/repo/exact' },
            endpoints: {}, inventory: { state: 'complete', files: [], reasons: [] } });
        const saved = (resultId: string, walkthrough: unknown) => ScmDiffSummaryResultSchema.parse({ resultId, revision: 1, canUndo: false,
            output: { success: true, resultId, revision: 1, sourceKey: comparison.id, metadata: { sourceKey: comparison.id, source },
                comparison, requestedOutputs: ['walkthrough'], outputs: { walkthrough },
                analysis: { suppliedChangeRefs: [], analysedChangeRefs: [], remainingChangeRefs: [] } } });
        const published = saved('published-result', { state: 'complete', value: { title: 'Published reading', intro: 'Already generated', stops: [], otherChangeRefs: [] } });
        const failedLater = saved('failed-later-result', { state: 'failed', reason: 'Generation failed' });
        boundary.response = { success: true, comparison, metadata: { sourceKey: comparison.id, source } };
        boundary.savedResponses = { 'published-result': { success: true, result: published }, 'failed-later-result': { success: true, result: failedLater } };
        const listed = (resultId: string, updatedAtMs: number) => ({ cwd: '/repo/exact', sessionId: 'capture-commit', resultId, revision: 1,
            comparisonId: comparison.id, source, bytes: 1, updatedAtMs });
        // The inventory is newest first: the failed attempt is what a plain "first match" restores.
        boundary.savedInventory = { success: true, results: [listed('failed-later-result', 2), listed('published-result', 1)],
            count: 2, bytes: 2, sevenDayCost: { status: 'unavailable', pricedRunCount: 0, unpricedRunCount: 0, sinceMs: 0, untilMs: 2 } };
        const hook = await mount(source, false);
        await hook.unmount();
        const serverId = getStorage().getState().sessions['capture-commit']!.serverId!;
        scopes.push({ serverId, accountId: 'captured-account' });
        const screen = await renderScreen(<AppPaneProvider><SessionScmReviewDetailsView sessionId="capture-commit"
            serverId={serverId} scopeId="session:capture-commit" target={{ comparison: source, view: 'files' }} /></AppPaneProvider>);
        await vi.waitFor(() => expect(screen.findByTestId('captured-comparison-files')).toBeTruthy());
        await vi.waitFor(() => expect(screen.findByTestId('scm-comparison-explain')).toBeTruthy());
    });
    it.each([
        { state: 'complete', reasons: [], before: 'initial-tree', after: 'initial-tree' },
        { state: 'unavailable', reasons: ['Session initial checkpoint is unavailable'], before: undefined, after: undefined },
    ] as const)('shows the Session checkpoint net as $state, preserving an empty reversion or missing baseline', async ({ state, reasons, before, after }) => {
        const source = { kind: 'session' as const };
        const comparison = ScmComparisonSchema.parse({ id: 's'.repeat(64), source: { ...source, sessionId: 'capture-session' },
            repository: { rootPath: '/repo/exact' }, endpoints: { before, after },
            inventory: { state, files: [], reasons } });
        boundary.response = { success: true, comparison, metadata: { sourceKey: comparison.id, source: comparison.source } };
        const hook = await mount(source, false);
        await hook.unmount();
        boundary.calls = [];
        const serverId = getStorage().getState().sessions['capture-session']!.serverId;
        const screen = await renderScreen(<AppPaneProvider><PaneProbe scopeId="session:capture-session" /><SessionScmReviewDetailsView sessionId="capture-session"
            serverId={serverId} scopeId="session:capture-session" target={{ comparison: source, view: 'files' }} /></AppPaneProvider>);
        await vi.waitFor(() => expect(screen.findByTestId('captured-comparison-files')).toBeTruthy());
        expect(Boolean(screen.findByTestId('captured-comparison-unavailable'))).toBe(state === 'unavailable');
        expect(Boolean(screen.findByTestId('changed-files-review-empty'))).toBe(state === 'complete');
        expect(comparisonCalls().map((call) => call.method)).toEqual([RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE]);
        const capturedView = screen.findByType((await import('./CapturedComparisonFilesView')).CapturedComparisonFilesView);
        expect(capturedView.props.comparison).toEqual(comparison);
        expect(capturedView.props.comparison.inventory.files).toEqual([]);
        const switchView = screen.findByType((await import('./ScmComparisonBar')).ScmComparisonViewSwitch);
        await act(async () => screen.pressByTestId('scm-comparison-view:walkthrough'));
        expect(screen.findByType('PaneProbe' as never).props.state.details.tabs[0]?.resource)
            .toMatchObject({ comparison: { kind: 'session', comparisonId: comparison.id }, view: 'walkthrough' });
        expect(switchView.props.view).toBe('files');
    });
    it('reopens the captured turn with its own overlap disclosure after a newer turn', async () => {
        const source = { kind: 'turnCheckpoint' as const, turnId: 'older' };
        const sessionId = 'capture-turnCheckpoint';
        const comparison = ScmComparisonSchema.parse({ id: 'a'.repeat(64), source,
            repository: { rootPath: '/repo/exact' }, endpoints: {},
            inventory: { state: 'complete', reasons: [], files: [changedFile] } });
        boundary.response = { success: true, comparison, metadata: { sourceKey: comparison.id, source } };
        const hook = await mount(source, false);
        await hook.unmount();
        const { createToolCallMessageFixture, createSessionMessagesFixture } = await import('@/dev/testkit');
        const messages = ['older', 'newer'].map((turnId, index) => createToolCallMessageFixture({
            id: turnId, seq: index + 1, tool: { name: 'Diff', state: 'completed', input: {
                files: [{ file_path: changedFile.path, change_kind: 'modified', unified_diff: changedFile.evidence.unifiedDiff }],
                _happier: { v: 2, protocol: 'codex', provider: 'codex', rawToolName: 'Diff', canonicalToolName: 'Diff',
                    sessionChangeScope: 'turn', turnId, sessionId, source: 'scm_checkpoint', confidence: 'exact',
                    turnStatus: 'completed', seqRange: { startSeqInclusive: index + 1, endSeqInclusive: index + 1 },
                    repositoryCheckpoint: { version: 1, scopeId: 'capture:/repo/exact', baseRefSource: 'turn_start',
                        contentConfidence: 'exact', attributionScope: index === 0 ? 'shared_worktree' : 'unknown', receipts: [] } },
            } },
        }));
        const session = getStorage().getState().sessions[sessionId]!;
        getStorage().setState({ sessions: { [sessionId]: { ...session, latestTurnId: 'newer' } },
            sessionMessages: { [sessionId]: createSessionMessagesFixture({
                messageIdsOldestFirst: messages.map(message => message.id),
                messagesById: Object.fromEntries(messages.map(message => [message.id, message])),
                isLoaded: true,
            }) } });
        const { t } = await import('@/text');
        for (const comparisonId of [undefined, comparison.id]) {
            const screen = await renderScreen(<AppPaneProvider><SessionScmReviewDetailsView sessionId={sessionId}
                serverId={session.serverId} scopeId={`session:${sessionId}`}
                target={{ comparison: { ...source, comparisonId }, view: 'files' }} /></AppPaneProvider>, {
                createNodeMock: () => Object.assign(document.createElement('div'), {
                    getBoundingClientRect: () => new DOMRect(10, 10, 24, 24),
                }),
            });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('changedFileEvidence.overlap.observed')));
            await screen.pressByTestIdAsync(`scm-review-attribution-${changedFile.path.replace(/[^a-zA-Z0-9._-]/g, '_')}`);
            await vi.waitFor(() => expect(screen.findByTestId('changed-file-evidence-details')).toBeTruthy());
            await screen.unmount();
        }
    });

    it.each([
        { kind: 'turnCheckpoint', turnId: 'deleted-file-turn' },
        { kind: 'branch', head: 'HEAD', base: 'main' },
        { kind: 'commit', commit: 'HEAD' },
        { kind: 'pullRequest', locator: { providerId: 'github', repository: 'owner/repo', number: 42 } },
    ] as const)('pins captured $kind evidence when Files opens its first Walkthrough', async (source) => {
        const deletedDiff = 'diff --git a/src/auth.js b/src/auth.js\ndeleted file mode 100644\n--- a/src/auth.js\n+++ /dev/null\n@@ -1 +0,0 @@\n-export const allowed = true;\n';
        const comparison = ScmComparisonSchema.parse({ id: 'a'.repeat(64), source,
            repository: { rootPath: '/repo/exact' }, endpoints: { before: 'captured-before', after: 'captured-after' },
            inventory: { state: 'complete', files: source.kind === 'turnCheckpoint' ? [{ ...changedFile,
                path: 'src/auth.js', changeKind: 'deleted', evidence: { state: 'available', unifiedDiff: deletedDiff },
                occurrences: [{ id: 'capture:deleted-auth', alias: 'deleted-auth', path: 'src/auth.js', position: 0,
                    before: { startLine: 1, lineCount: 1 }, after: { startLine: 0, lineCount: 0 } }],
            }] : [], reasons: [] } });
        boundary.response = { success: true, comparison, metadata: { sourceKey: comparison.id, source } };
        const hook = await mount(source, false);
        await hook.unmount();
        boundary.calls = [];
        const sessionId = `capture-${source.kind}`;
        const scopeId = `session:${sessionId}`;
        const serverId = getStorage().getState().sessions[sessionId]!.serverId;
        const screen = await renderScreen(<AppPaneProvider><PaneProbe scopeId={scopeId} /><SessionScmReviewDetailsView
            sessionId={sessionId} serverId={serverId} scopeId={scopeId} target={{ comparison: source, view: 'files' }} /></AppPaneProvider>);
        await vi.waitFor(() => expect(screen.findByTestId('captured-comparison-files')).toBeTruthy());
        expect(screen.findByType((await import('./CapturedComparisonFilesView')).CapturedComparisonFilesView).props.comparison.endpoints)
            .toEqual(comparison.endpoints);
        if (source.kind === 'turnCheckpoint') {
            const { DiffViewer } = await import('@/components/ui/code/diff/DiffViewer');
            await vi.waitFor(() => expect(screen.findAllByType(DiffViewer)).toHaveLength(1));
            expect(screen.findByType(DiffViewer).props.unifiedDiff).toBe(deletedDiff);
        }
        await act(async () => screen.pressByTestId('scm-comparison-view:walkthrough'));
        expect(screen.findByType('PaneProbe' as never).props.state.details.tabs[0]?.resource)
            .toMatchObject({ comparison: { ...source, comparisonId: comparison.id }, view: 'walkthrough' });
        expect(comparisonCalls().map((call) => call.method)).toEqual([RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE]);
    });
    it('loads PR inventory before any narration or working-copy snapshot exists', async () => {
        const source = { kind: 'pullRequest' as const, locator: { providerId: 'github', repository: 'owner/repo', number: 42 } };
        const comparison = ScmComparisonSchema.parse({ id: 'pinned-pr', source, repository: { rootPath: '/repo/exact' },
            endpoints: { before: 'base-oid', after: 'head-oid' }, freshness: 'unknown', inventory: { state: 'incomplete', files: [], reasons: ['page_failed'] } });
        boundary.response = { success: true, comparison, metadata: { sourceKey: comparison.id, source } };
        const hook = await mount(source);
        await vi.waitFor(() => expect(hook.getCurrent().comparison).toEqual(comparison));
        expect(boundary.calls).toEqual([expect.objectContaining({ method: RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE,
            payload: { sessionId: 'capture-pullRequest', cwd: '/repo/exact', source, projection: { kind: 'index', limit: 1 } } })]);
    });
    it('reads a pinned identity and preserves an unavailable response without recapturing source', async () => {
        const source = { kind: 'commit' as const, commit: 'old-ref' };
        boundary.response = { success: false, error: 'saved_evidence_missing', errorCode: 'DIFF_UNAVAILABLE' };
        const comparisonId = 'c'.repeat(64);
        const hook = await mount({ ...source, comparisonId });
        await vi.waitFor(() => expect(hook.getCurrent().error).toBe('saved_evidence_missing'));
        expect(hook.getCurrent().comparison).toBeNull();
        expect(boundary.calls).toEqual([expect.objectContaining({ payload: { sessionId: 'capture-commit', cwd: '/repo/exact', source, comparisonId, projection: { kind: 'index', limit: 1 } } })]);
    });
    it('clears a failed read when exact saved evidence becomes available without recapturing', async () => {
        const source = { kind: 'commit' as const, commit: 'old-ref' };
        const id = 'c'.repeat(64);
        boundary.response = { success: false, error: 'saved_evidence_missing', errorCode: 'DIFF_UNAVAILABLE' };
        const hook = await mount({ ...source, comparisonId: id });
        await vi.waitFor(() => expect(hook.getCurrent().error).toBe('saved_evidence_missing'));
        const saved = ScmComparisonSchema.parse({ id, source, repository: { rootPath: '/repo/exact' }, endpoints: { before: 'before', after: 'after' },
            inventory: { state: 'complete', files: [], reasons: [] } });
        await hook.rerender(saved);
        expect(hook.getCurrent()).toMatchObject({ comparison: saved, loading: false, error: null });
        expect(boundary.calls).toHaveLength(1);
    });
    it('renders captured Files without a checkout snapshot or checkout RPCs', async () => {
        const source = { kind: 'pullRequest' as const, locator: { providerId: 'github', repository: 'owner/repo', number: 42 } };
        const comparison = ScmComparisonSchema.parse({ id: 'captured-ui', source, repository: { rootPath: '/repo/exact' },
            endpoints: { before: 'base-oid', after: 'head-oid' }, freshness: 'unknown', inventory: { state: 'incomplete', reasons: ['page_failed'], files: [
                { path: 'new.ts', previousPath: 'old.ts', changeKind: 'renamed', binary: false, generated: false, lockfile: false,
                    evidence: { state: 'available', unifiedDiff: 'diff --git a/old.ts b/new.ts\n--- a/old.ts\n+++ b/new.ts\n@@ -1 +1 @@\n-old\n+new\n' },
                    occurrences: [{ id: 'capture:new', alias: 'new', path: 'new.ts', position: 0,
                        before: { startLine: 1, lineCount: 1 }, after: { startLine: 1, lineCount: 1 } }] },
                { path: 'missing.png', changeKind: 'added', binary: null, generated: false, lockfile: false,
                    evidence: { state: 'unavailable', reason: 'patch_unavailable' }, occurrences: [] },
                { path: 'captured-image.png', changeKind: 'added', binary: true, generated: false, lockfile: false,
                    evidence: { state: 'available', unifiedDiff: '' }, occurrences: [] },
            ] } });
        boundary.response = { success: true, comparison, metadata: { sourceKey: comparison.id, source } };
        const hook = await mount(source, false);
        await hook.unmount();
        boundary.calls = [];
        const serverId = getStorage().getState().sessions['capture-pullRequest']!.serverId;
        const screen = await renderScreen(<AppPaneProvider><SessionScmReviewDetailsView sessionId="capture-pullRequest"
            serverId={serverId} scopeId="session:capture-pullRequest" target={{ comparison: source, view: 'files' }} /></AppPaneProvider>);
        await vi.waitFor(() => expect(screen.findByTestId('captured-comparison-files')).toBeTruthy());
        expect(screen.findByTestId('captured-inventory-incomplete')).toBeTruthy();
        expect(screen.findByTestId('captured-comparison-freshness')).toBeTruthy();
        expect(screen.findByTestId('captured-comparison-endpoints')).toBeNull();
        expect(screen.findByTestId('captured-file-unavailable-missing.png')).toBeTruthy();
        expect(screen.findByTestId('scm-review-diff-area-menu')).toBeNull();
        expect(comparisonCalls().map((call) => call.method)).toEqual([RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE]);
    });
    it.each(['walkthrough', 'files'] as const)('cold-opens direct %s with one saved evidence read and no duplicate capture', async (view) => {
        const source = { kind: 'commit' as const, commit: 'old-ref' };
        boundary.response = { success: false, error: 'must_not_recapture', errorCode: 'DIFF_UNAVAILABLE' };
        const hook = await mount(source, false);
        await hook.unmount();
        boundary.calls = [];
        const serverId = getStorage().getState().sessions['capture-commit']!.serverId!;
        const scope = { serverId, accountId: 'captured-account' };
        scopes.push(scope);
        const id = 'c'.repeat(64);
        const result = ScmDiffSummaryResultSchema.parse({ resultId: 'saved-result', revision: 1, canUndo: false,
            output: { success: true, resultId: 'saved-result', revision: 1, sourceKey: id, metadata: { sourceKey: id, source },
                comparison: { id, source, repository: { rootPath: '/repo/exact' }, endpoints: { before: 'old-before', after: 'old-after' },
                    inventory: { state: 'complete', files: [{ ...changedFile, occurrences: [{
                        id: 'saved:changed', alias: 'changed', path: changedFile.path, position: 0,
                        before: { startLine: 1, lineCount: 1 }, after: { startLine: 1, lineCount: 1 },
                    }] }], reasons: [] } }, requestedOutputs: ['walkthrough'],
                outputs: { walkthrough: { state: 'pending' } }, analysis: { suppliedChangeRefs: ['saved:changed'], analysedChangeRefs: [], remainingChangeRefs: ['saved:changed'] } } });
        boundary.savedResponse = { success: true, result };
        boundary.savedInventory = { success: true, results: [{ cwd: '/repo/exact', sessionId: 'capture-commit',
            resultId: result.resultId, revision: result.revision, comparisonId: id, source, bytes: 1, updatedAtMs: 1 }],
            count: 1, bytes: 1 };
        const screen = await renderScreen(<AppPaneProvider><SessionScmReviewDetailsView sessionId="capture-commit"
            serverId={serverId} scopeId="session:capture-commit" target={{ comparison: { ...source, comparisonId: id }, view }} /></AppPaneProvider>);
        await vi.waitFor(() => expect(screen.findByTestId('scm-comparison-start-review')?.props.disabled).toBe(false));
        expect(boundary.calls.filter((call) => call.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE).length).toBe(0);
        expect(boundary.calls.filter((call) => call.method === RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_READ).length).toBe(1);
        expect(boundary.calls.find((call) => call.method === RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_READ)?.payload)
            .toEqual({ cwd: '/repo/exact', resultId: 'saved-result' });
    });
    it.each(['available', 'unavailable'] as const)('opens deferred saved captions with %s pinned evidence shared with Files Explain', async (availability) => {
        const source = { kind: 'commit' as const, commit: 'captioned-head' };
        const mounted = await mount(source, false);
        await mounted.unmount();
        const sessionId = 'capture-commit';
        const serverId = getStorage().getState().sessions[sessionId]!.serverId!;
        const id = 'f'.repeat(64);
        const occurrences = [1, 8].map((startLine, position) => ({ id: `captioned:${position}`, alias: `c${position + 1}`,
            path: changedFile.path, position, before: { startLine, lineCount: 1 }, after: { startLine, lineCount: 1 } }));
        const capturedFile = { ...changedFile, occurrences, evidence: { ...changedFile.evidence,
            unifiedDiff: changedFile.evidence.unifiedDiff + '@@ -8 +8 @@\n-previous\n+replacement\n' } };
        const deferred = { state: 'deferred', reason: 'Captured evidence loads on demand.' };
        const comparison = ScmComparisonSchema.parse({ id, source, repository: { rootPath: '/repo/exact' },
            endpoints: { before: 'before', after: 'after' }, inventory: { state: 'complete', reasons: [],
                files: [{ ...capturedFile, evidence: deferred },
                    { ...changedFile, path: 'unpresented.lock', generated: true, evidence: deferred }] } });
        const resultId = 'deferred-captions';
        const result = ScmDiffSummaryResultSchema.parse({ resultId, revision: 1, canUndo: false,
            output: { success: true, resultId, revision: 1, sourceKey: id, metadata: { sourceKey: id, source }, comparison,
                requestedOutputs: ['walkthrough'], outputs: { walkthrough: { state: 'complete', value: {
                    title: 'Saved captions', intro: 'Pinned code', otherChangeRefs: [],
                    stops: occurrences.map(({ id, alias, after }) => ({ id: alias, title: alias, explanationMarkdown: 'Explain the captured line.',
                        changeRefs: [id], captions: [{ changeRef: id, side: 'after', startLine: after.startLine,
                            endLine: after.startLine, text: 'Pinned caption' }] })),
                } } }, analysis: { suppliedChangeRefs: occurrences.map(item => item.id), analysedChangeRefs: occurrences.map(item => item.id), remainingChangeRefs: [] } } });
        boundary.savedResponse = { success: true, result };
        boundary.savedInventory = { success: true, results: [{ cwd: '/repo/exact', sessionId, resultId, revision: 1, comparisonId: id,
            source, bytes: 1, updatedAtMs: 1 }], count: 1, bytes: 1 };
        const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
        const patch = createDeferred<void>();
        boundary.pinnedFileResponse = async () => {
            await patch.promise;
            return availability === 'available' ? { success: true, capturedFile, diff: capturedFile.evidence.unifiedDiff }
                : { success: false, errorCode: 'FEATURE_UNSUPPORTED', error: 'The pinned patch is unavailable.' };
        };

        const reads = () => boundary.calls.filter(call => call.method === RPC_METHODS.SCM_DIFF_FILE);
        const scopeId = `session:${sessionId}:deferred-captions`;
        const pane = (view: 'walkthrough' | 'files', active: boolean) => <AppPaneProvider>
            <SessionScmReviewDetailsView sessionId={sessionId} serverId={serverId} scopeId={scopeId}
                target={{ comparison: { ...source, comparisonId: id }, view, explain: true }} active={active} />
        </AppPaneProvider>;
        const screen = await renderScreen(pane('walkthrough', false));
        expect(reads()).toEqual([]);
        await screen.update(pane('walkthrough', true));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Saved captions'));
        await vi.waitFor(() => expect(reads()).toHaveLength(1));
        expect(reads()[0]).toMatchObject({ accountId: 'captured-account',
            payload: { cwd: '/repo/exact', captured: { comparisonId: id, source, sessionId, path: changedFile.path } } });
        try {
            const { t } = await import('@/text');
            expect(screen.getTextContent()).toContain(t('common.loading'));
            expect(screen.getTextContent()).not.toContain(t('walkthrough.evidence.displayFailed'));
        } finally {
            await act(async () => patch.resolve());
        }
        if (availability === 'unavailable') {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('The pinned patch is unavailable.'));
            await screen.update(pane('walkthrough', false));
            expect(reads()).toHaveLength(1);
            await screen.unmount();
            return;
        }
        const { DiffViewer } = await import('@/components/ui/code/diff/DiffViewer');
        await vi.waitFor(() => expect(screen.findAllByType(DiffViewer).map(node => node.props.unifiedDiff))
            .toEqual(expect.arrayContaining([expect.stringContaining('\n+new'), expect.stringContaining('\n+replacement')])));
        await screen.update(pane('files', true));
        await vi.waitFor(() => expect(screen.findByTestId('captured-comparison-files')).toBeTruthy());
        // The recycler boundary in the renderer needs the visible row reported explicitly.
        const { DiffFilesListView } = await import('@/components/ui/code/diff/DiffFilesListView');
        const list = screen.findByType(DiffFilesListView);
        const index = list.props.files.findIndex((file: { key: string }) => file.key === changedFile.path);
        expect(index).toBeGreaterThanOrEqual(0);
        await act(async () => list.props.onViewableItemsChanged({
            viewableItems: [{ index, isViewable: true, key: changedFile.path }], changed: [],
        }));
        const { ChangedFilesReviewDiffBlock } = await import('@/components/workspaces/scm/review/ChangedFilesReviewDiffBlock');
        const collapseId = 'scm-change-collapse-src_changed.ts';
        const disclosure = screen.findByTestId(collapseId);
        if (disclosure?.props.expanded === false) await screen.pressByTestIdAsync(collapseId);
        await vi.waitFor(() => {
            expect(screen.findByTestId('walkthrough-caption-marker-A')).toBeTruthy();
            expect(screen.findByTestId('walkthrough-caption-marker-B')).toBeTruthy();
        });
        const block = screen.findAllByType(ChangedFilesReviewDiffBlock).find(node => node.props.filePath === changedFile.path)!;
        const diff = capturedFile.evidence.unifiedDiff;
        expect(block.props.hunkNotes.matches(changedFile.path, diff)).toBe(true);
        expect(block.props.hunkNotes.matches(changedFile.path, diff.replace('+new', '+changed since capture'))).toBe(false);
        expect(reads()).toHaveLength(1);
        expect(boundary.calls.filter(call => call.method === RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_READ)).toHaveLength(1);
        await screen.unmount();
        expect(reads()).toHaveLength(1);
    });
    it('keeps captured Files readable and disables review with a reason when its Machine goes offline', async () => {
        const source = { kind: 'commit' as const, commit: 'old-ref' };
        const comparison = ScmComparisonSchema.parse({ id: 'offline-comparison', source, repository: { rootPath: '/repo/exact' }, endpoints: {},
            inventory: { state: 'complete', files: [{ ...changedFile, occurrences: [{
                id: 'offline:changed', alias: 'changed', path: changedFile.path, position: 0,
                before: { startLine: 1, lineCount: 1 }, after: { startLine: 1, lineCount: 1 },
            }] }], reasons: [] } });
        boundary.response = { success: true, comparison, metadata: { sourceKey: comparison.id, source } };
        const hook = await mount(source, false);
        await hook.unmount();
        const sessionId = 'capture-commit';
        const serverId = getStorage().getState().sessions[sessionId]!.serverId!;
        const screen = await renderScreen(<AppPaneProvider><SessionScmReviewDetailsView sessionId={sessionId}
            serverId={serverId} scopeId={`session:${sessionId}`} target={{ comparison: source, view: 'files' }} /></AppPaneProvider>);
        await vi.waitFor(() => expect(screen.findByTestId('captured-comparison-files')).toBeTruthy());
        await vi.waitFor(() => expect(screen.findByTestId('scm-comparison-start-review')?.props.disabled).toBe(false));
        const machine = getStorage().getState().machineListByServerId[serverId]![0]!;
        const offline = createAnsweredMachineFixture({ ...machine, active: false, activeAt: 1 });
        await act(async () => getStorage().setState({ machines: { [machine.id]: offline }, machineListByServerId: { [serverId]: [offline] } }));
        const review = screen.findByTestId('scm-comparison-start-review');
        expect(review?.props.disabled).toBe(true);
        expect(review?.props.accessibilityHint).toEqual(expect.any(String));
        expect(screen.findHostByTestId('captured-comparison-files')).toBeTruthy();
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.show).mockClear();
        // Calling the owner handler directly must be safe even when a stale trigger fires.
        await act(async () => review!.props.onPress());
        expect(Modal.show).not.toHaveBeenCalled();
        const capturedView = screen.findByType((await import('@/components/sessions/files/views/SessionCapturedScmReviewDetailsView')).SessionCapturedScmReviewDetailsView);
        await act(async () => capturedView.findAll((node) => typeof node.props.onLayout === 'function')[0]!
            .props.onLayout({ nativeEvent: { layout: { width: 390 } } }));
        const menu = screen.findAllByType((await import('@/components/ui/forms/dropdown/DropdownMenu')).DropdownMenu)
            .find((node) => node.props.testID === 'scm-comparison-phone-actions')!;
        expect(menu.props.items.find((item: { id: string }) => item.id === 'start-review'))
            .toMatchObject({ disabled: true, subtitle: expect.any(String) });
        await act(async () => menu.props.onSelect('start-review'));
        expect(Modal.show).not.toHaveBeenCalled();
        const online = createAnsweredMachineFixture({ ...machine, active: true, activeAt: Date.now() });
        await act(async () => getStorage().setState({ machines: { [machine.id]: online }, machineListByServerId: { [serverId]: [online] } }));
        expect(screen.findAllByType((await import('@/components/ui/forms/dropdown/DropdownMenu')).DropdownMenu)
            .find((node) => node.props.testID === 'scm-comparison-phone-actions')!.props.items
            .find((item: { id: string }) => item.id === 'start-review').disabled).toBe(false);
    });
    it('recomposes phone Files into the standard header while keeping view and scope navigation reachable', async () => {
        const source = { kind: 'commit' as const, commit: 'old-ref' };
        const comparison = ScmComparisonSchema.parse({ id: 'phone-comparison', source, repository: { rootPath: '/repo/exact' }, endpoints: {},
            inventory: { state: 'complete', files: [], reasons: [] } });
        boundary.response = { success: true, comparison, metadata: { sourceKey: comparison.id, source } };
        const hook = await mount(source, false);
        await hook.unmount();
        const sessionId = 'capture-commit';
        const serverId = getStorage().getState().sessions[sessionId]!.serverId!;
        const scopeId = `session:${sessionId}`;
        const screen = await renderScreen(<AppPaneProvider><PaneProbe scopeId={scopeId} /><SessionScmReviewDetailsView sessionId={sessionId}
            serverId={serverId} scopeId={scopeId} target={{ comparison: source, view: 'files' }} /></AppPaneProvider>);
        await vi.waitFor(() => expect(screen.findByTestId('captured-comparison-files')).toBeTruthy());
        const { SessionCapturedScmReviewDetailsView } = await import('@/components/sessions/files/views/SessionCapturedScmReviewDetailsView');
        const root = screen.findByType(SessionCapturedScmReviewDetailsView).findAll((node) => typeof node.props.onLayout === 'function')[0]!;
        await act(async () => root.props.onLayout({ nativeEvent: { layout: { width: 390 } } }));
        expect(screen.findByTestId('scm-comparison-bar')).toBeNull();
        expect(screen.findByTestId('scm-comparison-phone-more')).toBeTruthy();
        const menu = screen.findAllByType((await import('@/components/ui/forms/dropdown/DropdownMenu')).DropdownMenu)
            .find((node) => node.props.testID === 'scm-comparison-phone-actions')!;
        await act(async () => menu.props.onSelect('view:walkthrough'));
        expect(screen.findByType('PaneProbe' as never).props.state.details.tabs[0]?.resource)
            .toMatchObject({ comparison: { ...source, comparisonId: comparison.id }, view: 'walkthrough' });
    });
    it('shows saved reading coverage in phone Files and opens the selected file on its exact capture', async () => {
        const { SPECIMEN_COMPARISON, SPECIMEN_WALKTHROUGH, SPECIMEN_ANALYSIS_COMPLETE } = await import('@/components/dev/changes/walkthroughSpecimenFixture');
        const source = { kind: 'commit' as const, commit: 'saved-ref' };
        const comparison = ScmComparisonSchema.parse({ ...SPECIMEN_COMPARISON, source, id: 'd'.repeat(64), repository: { rootPath: '/repo/exact' } });
        boundary.response = { success: true, comparison, metadata: { sourceKey: comparison.id, source } };
        const hook = await mount(source, false);
        await hook.unmount();
        const serverId = getStorage().getState().sessions['capture-commit']!.serverId!;
        const session = getStorage().getState().sessions['capture-commit']!;
        const machine = getStorage().getState().machineListByServerId[serverId]![0]!;
        getStorage().getState().activateProfileScope({ serverId, accountId: 'captured-account' });
        getStorage().getState().applySessions([session]);
        getStorage().getState().applyMachines([{ ...machine, presenceProtocolVersion: 1 }], true,
            { sourceServerId: serverId, sourceAccountId: 'captured-account' });
        const scope = { serverId, accountId: 'captured-account' };
        scopes.push(scope);
        const result = ScmDiffSummaryResultSchema.parse({ resultId: 'phone-reading', revision: 1, canUndo: false,
            output: { success: true, resultId: 'phone-reading', revision: 1, sourceKey: comparison.id,
                metadata: { sourceKey: comparison.id, source }, comparison, requestedOutputs: ['walkthrough'],
                producer: { kind: 'generation', modelId: 'fixture-model' },
                outputs: { walkthrough: { state: 'complete', value: SPECIMEN_WALKTHROUGH } }, analysis: SPECIMEN_ANALYSIS_COMPLETE } });
        loadSavedScmDiffSummaryResult({ cwd: '/repo/exact', sessionId: 'capture-commit', scope, result });
        const { createSessionPaneScopeId } = await import('@/components/sessions/panes/sessionPaneScopeId');
        // Earlier cases deliberately leave retained pane navigation behind. This is a new
        // mounted destination instance, so exercise its navigation without inheriting theirs.
        const savedFilesScopeId = createSessionPaneScopeId('capture-commit', serverId, 'saved-phone-files');
        // The real Details surface feeds its current pane resource back into the view after navigation.
        function SavedFilesPane() {
            const pane = useAppPaneScope(savedFilesScopeId);
            const tab = pane.scopeState?.details.tabs.find((candidate) => candidate.kind === 'scmReview');
            const target = tab ? readSessionScmReviewTarget(tab.resource)
                : { comparison: { ...source, comparisonId: comparison.id }, view: 'files' as const };
            return <SessionScmReviewDetailsView sessionId="capture-commit" serverId={serverId}
                scopeId={savedFilesScopeId} target={target} />;
        }
        const { WorkspaceProvider } = await import('@/components/appShell/workspace/WorkspaceProvider');
        const { resolveCompactAppDestinations } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
        let navigation: import('@/components/appShell/workspace/WorkspaceNavigationContext').WorkspaceNavigationContextValue | null = null;
        getStorage().setState({ isDataReady: true });
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } })}>{owner => {
            navigation = owner;
            return <AppPaneProvider><SavedFilesPane /></AppPaneProvider>;
        }}</WorkspaceProvider>);
        await vi.waitFor(() => expect(screen.findHostByTestId('captured-comparison-files')).toBeTruthy());
        const owner = screen.findByType((await import('@/components/sessions/files/views/SessionCapturedScmReviewDetailsView')).SessionCapturedScmReviewDetailsView);
        await act(async () => owner.findAll((node) => typeof node.props.onLayout === 'function')[0]!
            .props.onLayout({ nativeEvent: { layout: { width: 390 } } }));
        // Captured Files can render from cache before the saved reading's
        // credential-backed Account binding has finished resolving.
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(SPECIMEN_WALKTHROUGH.title));
        expect(screen.findByTestId('walkthrough-analysis-fact')).toBeTruthy();
        expect(screen.findByTestId('scm-comparison-explain')?.props.accessibilityState?.checked).toBe(false);
        expect(screen.findByTestId('scm-comparison-layout:list')).toBeTruthy();
        expect(screen.findByTestId('scm-comparison-layout:tree')).toBeTruthy();
        expect(screen.findByTestId('scm-comparison-file-control')).toBeTruthy();
        await act(async () => screen.pressByTestId('scm-comparison-explain'));
        expect(screen.findByTestId('scm-comparison-explain')?.props.accessibilityState?.checked).toBe(true);
        await act(async () => screen.pressByTestId('scm-comparison-explain'));
        expect(screen.findByTestId('scm-comparison-explain')?.props.accessibilityState?.checked).toBe(false);
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const control = screen.findAllByType(DropdownMenu)
            .find((node) => node.props.testID === 'scm-comparison-file-picker')!;
        boundary.list!.refHandle.scrollToIndex.mockClear();
        const secondPath = comparison.inventory.files[1]!.path;
        await act(async () => control.props.onSelect(secondPath));
        await vi.waitFor(() => expect(Object.values(navigation!.state.tabs).map(tab => tab.target))
            .toContainEqual(expect.objectContaining({ kind: 'captured-file', params: expect.objectContaining({
                path: secondPath, rootPath: '/repo/exact', comparison: 'commit', commit: 'saved-ref', comparisonId: comparison.id,
                evidenceSessionId: 'capture-commit',
            }) })));
        expect(boundary.list!.refHandle.scrollToIndex).not.toHaveBeenCalled();
    });
});
import * as React from 'react';
