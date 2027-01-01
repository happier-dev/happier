import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ScmComparisonSchema, type ScmComparisonSource } from '@happier-dev/protocol/scm';
import { buildScmFileReviewUnits, buildScmReviewScopeId } from '@happier-dev/protocol/scm/comparisonOccurrences';
import { buildScmReviewedMarksKey } from '@happier-dev/protocol/scm/reviewedMarks';
import { decodeBase64StoredJsonContentEnvelope, encodeBase64StoredJsonContentEnvelope } from '@/sync/encryption/base64StoredJsonContent';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import type { ReviewRoundComparisonCaptureV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ScmComparisonCaptureInputSchema, type ScmComparisonCaptureOutput } from '@happier-dev/protocol/scm/diffSummary';
import { createDeferred, flushHookEffects, standardCleanup } from '@/dev/testkit';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { t } from '@/text';
import { buildReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';

const viewport = { width: 900, height: 600, scale: 1, fontScale: 1 };
installSessionFilesViewBoundaries({ platformOS: 'web', reactNativeOverrides: { Dimensions: { get: () => viewport } } });
await prepareSessionFilesViewTestkit();
const [
    { ReviewChangesHost: RetainedReviewChangesHost },
    { loadSavedScmDiffSummaryResult, retireScmDiffSummaryScope },
    { WorkspaceScmReviewBody: RetainedReviewBody },
    { DiffViewer: RetainedReviewDiff },
    { DiffFileActionsMenu: RetainedFileActionsMenu },
    { SurfaceStateCard },
] = await Promise.all([
    import('./ReviewChangesHost'),
    import('@/sync/ops/scmDiffSummary/generate'),
    import('@/components/projects/scm/WorkspaceScmReviewBody'),
    import('@/components/ui/code/diff/DiffViewer'),
    import('@/components/ui/code/diff/DiffFileActionsMenu'),
    import('@/components/ui/surfaces/SurfaceStateCard'),
]);
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>>;
afterEach(async () => { standardCleanup(); await fixture?.dispose(); });

it.each([undefined, 'cold-session'])('starts one viewport capture and the reviewed-marks read together before the first layout (%s)', async sessionId => {
    const comparisonId = 'e'.repeat(64);
    const pendingCapture = createDeferred<ScmComparisonCaptureOutput>();
    const kv = createAccountKvHttpFixture();
    fixture = await createSessionFilesViewFixture({ rootPath: '/repo', machine: createMachineFixture({ id: 'm1',
        operationProtocolCapabilities: { scmComparisonIndexPaging: { protocolVersions: [1] } }, operationProtocolCapabilitiesRevision: 1 }), rpc: request => request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE
        ? pendingCapture.promise : undefined, request: kv.handleFetch });
    const { ReviewChangesHost } = await import('./ReviewChangesHost');
    const { resolveScmChangeCompactRowHeight } = await import('@/components/workspaces/scm/changes/ScmChangeRow');
    const { Dimensions } = await import('react-native');
    const screen = await fixture.render(<ReviewChangesHost reviewId="parallel-capture" roundOrdinal={1}
        scope={{ serverId: fixture.scope.serverId, accountId: 'alice' }}
        capture={{ target: { kind: 'machine', machineId: 'm1' }, input: { cwd: '/repo', comparisonId, source: { kind: 'workingTree' },
            ...(sessionId ? { sessionId } : {}) } }}
        comments={[]} view="files" onSelectView={() => {}} onOpenComment={() => {}} />);
    try {
        await vi.waitFor(() => expect(fixture.requests.filter(request => request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE)).toHaveLength(1));
        const capture = fixture.requests.find(request => request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE)!;
        expect(capture.payload).toMatchObject({ projection: { kind: 'index',
            limit: Math.ceil(Dimensions.get('window').height / resolveScmChangeCompactRowHeight(false)) } });
        await vi.waitFor(() => expect(kv.readRequests()).toEqual([{ method: 'POST', path: '/v1/kv/bulk' }]));
    } finally {
        pendingCapture.resolve({ success: false, errorCode: 'DIFF_UNAVAILABLE', error: 'Retained comparison unavailable' });
        await screen.unmount();
    }
});

it.each([
    { sessionId: undefined, sourceSession: false },
    { sessionId: 's1', sourceSession: false },
    { sessionId: 'source-session', sourceSession: true },
])('starts a Walkthrough against the retained comparison in its captured host $sessionId/$sourceSession', async ({ sessionId, sourceSession }) => {
    const comparisonId = 'c'.repeat(64);
    const { createSessionMetadataHttpBoundary } = await import('@/dev/testkit/harness/sessionMetadataHttpBoundary');
    const { createSessionReadBatchFetchBoundary } = await import('@/dev/testkit/harness/sessionReadBatchHttpBoundary');
    let capturedSession: typeof fixture.session | null = null;
    const sessions = createSessionMetadataHttpBoundary(() => capturedSession ? { [capturedSession.id]: capturedSession } : {});
    const coldSession = createDeferred<void>();
    fixture = await createSessionFilesViewFixture({ rootPath: '/repo', sessionId: sessionId ? 'walkthrough-control' : undefined,
        // The captured Session exists at the Home, but has not been opened on this client.
        request: createSessionReadBatchFetchBoundary(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (sessionId && (path === `/v2/sessions/${sessionId}` || path === `/v1/sessions/${sessionId}/turns`)) {
                await coldSession.promise;
                return sessions.handle(url, init);
            }
            return null;
        }),
        rpc: request => {
            if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return { protocolVersion: 1,
                capabilities: [{ id: 'tool.executionRuns', kind: 'tool', protocol: { version: 2, available: true,
                    features: { detachedScope: true, startAndWait: true, exactInputResults: true,
                        runScopedAgentBindings: true, secretReferenceOverlay: true } } }], checklists: {} };
            if (request.method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: {
                'tool.executionRuns': { ok: true, checkedAt: Date.now(), data: {
                    backends: { codex: { available: true, intents: ['scm_diff_summary'] } } } },
            } };
            if (request.method === RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_LIST) return {
                success: true, results: [], count: 0, bytes: 0,
                sevenDayCost: { status: 'unavailable', pricedRunCount: 0, unpricedRunCount: 0, sinceMs: 0, untilMs: 1 },
            };
            if (request.method === RPC_METHODS.SCM_DIFF_SUMMARY_GENERATE) return {
                success: false, errorCode: 'DIFF_UNAVAILABLE', error: 'Retained comparison unavailable',
            };
            return undefined;
        } });
    if (sessionId) capturedSession = { ...fixture.session, id: sessionId };
    const { ReviewChangesHost } = await import('./ReviewChangesHost');
    const { getScmDiffSummaryState } = await import('@/sync/ops/scmDiffSummary/generate');
    const capture: ReviewRoundComparisonCaptureV1 = { target: { kind: 'machine', machineId: 'm1' }, input: {
        cwd: '/repo', comparisonId, source: sourceSession ? { kind: 'session', sessionId: sessionId! } : { kind: 'workingTree' },
        ...(!sourceSession && sessionId ? { sessionId } : {}),
    } };
    // A real SCM destination on this same Home/Machine must reach generation before the Review host is tested.
    const { SessionWalkthroughView } = await import('@/components/sessions/files/walkthrough/SessionWalkthroughView');
    const { ScmWalkthroughView } = await import('@/components/sessions/files/walkthrough/ScmWalkthroughView');
    const { useWorkspaceScmDiffSummaryBinding } = await import('@/components/projects/scm/useWorkspaceScmDiffSummaryBinding');
    const controlProps = { serverId: fixture.scope.serverId, comparison: { kind: 'workingTree', comparisonId: 'd'.repeat(64) },
        scopeLabel: 'Control comparison', layout: 'wide', renderBar: () => null,
        onShowFiles() {}, onOpenFile() {}, onOpenComposer() {} } as const;
    function WorkspaceControl() {
        const bound = useWorkspaceScmDiffSummaryBinding({ machineId: 'm1', rootPath: '/repo', serverId: fixture.scope.serverId,
            comparison: controlProps.comparison, output: 'walkthrough' });
        return <ScmWalkthroughView {...controlProps} bound={bound} displayMachineId="m1" />;
    }
    const control = await fixture.render(sessionId ? <SessionWalkthroughView {...controlProps} sessionId={fixture.session.id} /> : <WorkspaceControl />);
    await vi.waitFor(() => expect(control.findByTestId('walkthrough-start')?.props.disabled, control.getTextContent()).toBe(false));
    await control.pressByTestIdAsync('walkthrough-start');
    await vi.waitFor(() => expect(fixture.requests.filter(request => request.method === RPC_METHODS.SCM_DIFF_SUMMARY_GENERATE)).toHaveLength(1));
    await control.unmount();
    if (sessionId) expect(fixture.storage.getState().sessions[sessionId]).toBeUndefined();
    const screen = await fixture.render(<ReviewChangesHost reviewId="walkthrough-review" roundOrdinal={1}
        scope={{ serverId: fixture.scope.serverId, accountId: 'alice' }} capture={capture} comments={[]}
        view="walkthrough" onSelectView={() => {}} onOpenComment={() => {}} />);
    try {
        // The pinned selection must survive the first render, before Session metadata can bind a Machine.
        const walkthrough = screen.findAllByType(ScmWalkthroughView)[0];
        expect(walkthrough?.props.comparison).toMatchObject({ comparisonId });
        expect(walkthrough?.props.bound.comparison).toMatchObject({ comparisonId });
        if (sessionId) expect(fixture.storage.getState().sessions[sessionId]).toBeUndefined();
    } finally { coldSession.resolve(); }
    await vi.waitFor(() => expect(screen.findByTestId('walkthrough-start')?.props.disabled, screen.getTextContent()).toBe(false));
    await screen.pressByTestIdAsync('walkthrough-start');
    await vi.waitFor(() => expect(fixture.requests.filter(request => request.method === RPC_METHODS.SCM_DIFF_SUMMARY_GENERATE)).toHaveLength(2));
    const generated = fixture.requests.filter(request => request.method === RPC_METHODS.SCM_DIFF_SUMMARY_GENERATE)[1]!;
    expect(generated.targetId).toBe('m1');
    expect(generated.payload).toMatchObject({ cwd: '/repo', comparisonId, source: capture.input.source, outputs: ['walkthrough'] });
    if (sessionId) expect(generated.payload).toMatchObject({ sessionId });
    else expect(generated.payload).not.toHaveProperty('sessionId');
    await vi.waitFor(() => expect(Object.values(getScmDiffSummaryState().entriesByKey)
        .find(entry => entry.input.comparisonId === comparisonId))
        .toMatchObject({ status: 'failed', error: { code: 'DIFF_UNAVAILABLE' } }));
    await screen.unmount();
});


const pinnedComparisonSources: readonly Readonly<{ source: ScmComparisonSource }>[] = [
    { source: { kind: 'workingTree' } },
    { source: { kind: 'session', sessionId: 'source-session' } },
];

it.each(pinnedComparisonSources)(
    'reads only the opened pinned $source.kind comparison without Session metadata, preserves its failure, and does no hidden Machine work', async ({ source }) => {
    fixture = await createSessionFilesViewFixture({ rootPath: '/repo',
        rpc: request => request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE
        ? { success: false, error: 'Captured comparison no longer available', errorCode: 'DIFF_UNAVAILABLE' } satisfies ScmComparisonCaptureOutput : undefined });
    const { ReviewChangesHost } = await import('./ReviewChangesHost');
    const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
    const capture: ReviewRoundComparisonCaptureV1 = { target: { kind: 'machine', machineId: 'm1' }, input: { cwd: '/repo', comparisonId: 'a'.repeat(64), source } };
    const props = { reviewId: 'review-1', roundOrdinal: 1, scope: { serverId: fixture.scope.serverId, accountId: 'alice' },
        capture, comments: [], view: 'files', onSelectView() {}, onOpenComment() {} } as const;
    const screen = await fixture.render(<ReviewChangesHost {...props} active={false} />);
    const captures = () => fixture.requests.filter(request => request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE);
    expect(captures()).toHaveLength(0);
    await screen.update(fixture.wrap(<ReviewChangesHost {...props} />));
    const { WorkspaceScmReviewBody } = await import('@/components/projects/scm/WorkspaceScmReviewBody');
    // The native viewport boundary is measured by layout in the running app.
    const measureViewport = async () => await act(async () => {
        screen.findAllByType(WorkspaceScmReviewBody)[0]?.findAll(node => typeof node.props.onLayout === 'function')[0]
            ?.props.onLayout({ nativeEvent: { layout: { width: 900, height: 360 } } });
    });
    await vi.waitFor(() => expect(screen.findAllByType(WorkspaceScmReviewBody)).toHaveLength(1));
    await measureViewport();
    await vi.waitFor(() => expect(captures(), screen.findAllByType(SurfaceStateCard).map(card => card.props.title).join('; ')).toHaveLength(1));
    expect(captures()[0]?.payload).toMatchObject({ comparisonId: capture.input.comparisonId, cwd: '/repo', source });
    if (source.kind === 'session') expect(captures()[0]?.payload).toMatchObject({ sessionId: source.sessionId });
    await vi.waitFor(() => expect(screen.findAllByType(SurfaceStateCard).some(card => card.props.title === 'Captured comparison no longer available'),
        screen.findAllByType(SurfaceStateCard).map(card => card.props.title).join('; ')).toBe(true));
    expect(fixture.requests.filter(request => request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT)).toEqual([]);
    await screen.update(fixture.wrap(<PluginSurfaceFocusEligibilityProvider active={false} presentationActive={false}>
        <ReviewChangesHost {...props} roundOrdinal={2} capture={{ ...capture, input: { ...capture.input, comparisonId: 'b'.repeat(64) } }} />
    </PluginSurfaceFocusEligibilityProvider>));
    await flushHookEffects({ cycles: 20 });
    await measureViewport();
    await flushHookEffects({ cycles: 20 });
    expect(captures()).toHaveLength(1);
    await screen.unmount();
});

it('keeps sealed finding excerpts readable without a capture or Machine read', async () => {
    fixture = await createSessionFilesViewFixture({ machine: null });
    const { ReviewChangesHost } = await import('./ReviewChangesHost');
    const comment = buildReviewCommentFixture({ id: 'sealed-finding', snapshot: { kind: 'text', selectedLinesHash: 'sealed-lines', contextWindowHash: 'sealed-context', capturedAt: 1, fileLength: 1, source: 'workingTree', isUncommitted: false, isUntracked: false, beforeContext: [], selectedLines: ['sealed text remains readable'], afterContext: [], truncated: false, hasBidiControls: false, likelyMinified: false } });
    const screen = await fixture.render(<ReviewChangesHost reviewId="shared-review" roundOrdinal={2}
        scope={{ serverId: fixture.scope.serverId, accountId: 'alice' }} capture={null} comments={[comment]}
        view="files" onSelectView={() => {}} onOpenComment={() => {}} />);
    expect(screen.findHostByTestId('review-changes-sealed-excerpts')).not.toBeNull();
    expect(screen.getTextContent()).toContain('sealed text remains readable');
    expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.noComparisonAvailable'));
    expect(screen.getTextContent()).not.toContain(t('reviewWalkthrough.detail.noMachineReason'));
    expect(fixture.requests).toEqual([]);
    await screen.unmount();
});

it.each([
    ['lines of the file', 'workingTree', undefined, true],
    ['a finding the computer read from one side of the changes', 'diffSide', { title: 'Finding', summary: 'Why', severity: 'low', category: 'correctness' }, true],
    ['added and deleted lines a person picked together', 'diffSide', undefined, false],
] as const)('numbers a saved excerpt only when it knows its lines: %s', async (_name, source, finding, numbered) => {
    fixture = await createSessionFilesViewFixture({ machine: null });
    const { ReviewChangesHost } = await import('./ReviewChangesHost');
    const comment = buildReviewCommentFixture({ id: 'excerpt', anchor: { kind: 'line', filePath: 'src/a.ts', line: 417 },
        ...(finding ? { finding: { id: 'excerpt', ...finding } } : {}),
        snapshot: { kind: 'text', selectedLinesHash: 'sealed-lines', contextWindowHash: 'sealed-context', capturedAt: 1, fileLength: 900, source,
            isUncommitted: false, isUntracked: false, beforeContext: [], selectedLines: ['picked line'], afterContext: ['line after it'],
            truncated: false, hasBidiControls: false, likelyMinified: false } });
    const screen = await fixture.render(<ReviewChangesHost reviewId="shared-review" roundOrdinal={2}
        scope={{ serverId: fixture.scope.serverId, accountId: 'alice' }} capture={null} comments={[comment]}
        view="files" onSelectView={() => {}} onOpenComment={() => {}} />);
    expect(screen.getTextContent()).toContain('line after it');
    expect(screen.getTextContent().includes('418')).toBe(numbered);
    await screen.unmount();
});

it('tells a teammate the changes are on a computer they do not have, and shows the excerpts', async () => {
    fixture = await createSessionFilesViewFixture({ machine: null, rootPath: '/repo', rpc: request => {
        if (request.method !== RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) return undefined;
        throw Object.assign(new Error('Forbidden'), { rpcErrorCode: RPC_ERROR_CODES.FORBIDDEN });
    } });
    const comment = buildReviewCommentFixture({ id: 'team-finding', snapshot: { kind: 'text', selectedLinesHash: 'sealed-lines', contextWindowHash: 'sealed-context', capturedAt: 1, fileLength: 1, source: 'workingTree', isUncommitted: false, isUntracked: false, beforeContext: [], selectedLines: ['the line it is about'], afterContext: [], truncated: false, hasBidiControls: false, likelyMinified: false } });
    const screen = await fixture.render(<RetainedReviewChangesHost reviewId="team-review" roundOrdinal={1}
        scope={{ serverId: fixture.scope.serverId, accountId: 'alice' }} comments={[comment]}
        capture={{ target: { kind: 'machine', machineId: 'teammates-computer' }, input: { cwd: '/repo', comparisonId: 'f'.repeat(64), source: { kind: 'workingTree' } } }}
        view="files" onSelectView={() => {}} onOpenComment={() => {}} />);
    await act(async () => {
        screen.findAllByType(RetainedReviewBody)[0]?.findAll(node => typeof node.props.onLayout === 'function')[0]
            ?.props.onLayout({ nativeEvent: { layout: { width: 900, height: 360 } } });
    });
    await vi.waitFor(() => expect(screen.findHostByTestId('review-changes-unavailable'), screen.getTextContent()).not.toBeNull());
    expect(screen.getTextContent()).toContain('the line it is about');
    expect(screen.findAllByType(SurfaceStateCard).some(card => card.props.action?.label === t('common.retry'))).toBe(false);
    await screen.unmount();
});

it('retries the same capture after a transient failure on a computer with unknown presence and after reopening', async () => {
    const source = { kind: 'workingTree' } as const;
    const comparisonId = 'c'.repeat(64);
    const comparison = ScmComparisonSchema.parse({ id: comparisonId, source, repository: { rootPath: '/repo' }, endpoints: {},
        inventory: { state: 'complete', reasons: [], files: [] } });
    const attempts: unknown[] = [];
    let available = false;
    const machineId = 'teammates-computer';
    const row = createPlainMachineRowFixture({ id: machineId, accountId: 'alice' });
    fixture = await createSessionFilesViewFixture({ machine: null, rootPath: '/repo', request: async (url, init) => {
        const path = new URL(typeof url === 'string' || url instanceof URL ? url : url.url).pathname;
        if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body, id => id === machineId ? row : null);
        if (path === `/v1/machines/${machineId}`) return Response.json({ machine: row });
        return null;
    }, rpc: request => {
        if (request.method !== RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) return undefined;
        attempts.push(request.payload);
        return available
            ? { success: true, comparison, metadata: { sourceKey: comparisonId, source } }
            : { success: false, errorCode: 'DIFF_UNAVAILABLE', error: 'Temporary capture read failure' };
    } });
    const comment = buildReviewCommentFixture({ id: 'transient-finding', snapshot: { kind: 'text', selectedLinesHash: 'sealed-lines',
        contextWindowHash: 'sealed-context', capturedAt: 1, fileLength: 1, source: 'workingTree', isUncommitted: false,
        isUntracked: false, beforeContext: [], selectedLines: ['the excerpt stays visible'], afterContext: [], truncated: false,
        hasBidiControls: false, likelyMinified: false } });
    const open = async (expectedAttempts: number) => {
        const screen = await fixture.render(<RetainedReviewChangesHost reviewId="transient-review" roundOrdinal={1}
            scope={{ serverId: fixture.scope.serverId, accountId: 'alice' }} comments={[comment]}
            capture={{ target: { kind: 'machine', machineId }, input: { cwd: '/repo', comparisonId, source } }}
            view="files" onSelectView={() => {}} onOpenComment={() => {}} />);
        await act(async () => {
            screen.findAllByType(RetainedReviewBody)[0]?.findAll(node => typeof node.props.onLayout === 'function')[0]
                ?.props.onLayout({ nativeEvent: { layout: { width: 900, height: 360 } } });
        });
        const retry = () => screen.findAllByType(SurfaceStateCard).flatMap(card => card.props.action?.label === t('common.retry')
            ? [card.props.action] : []);
        await vi.waitFor(() => expect(attempts).toHaveLength(expectedAttempts));
        await vi.waitFor(() => expect(retry(), screen.getTextContent()).toHaveLength(1));
        expect(screen.getTextContent()).toContain('the excerpt stays visible');
        return { screen, retry };
    };
    const first = await open(1);
    await act(async () => { first.retry()[0]?.onPress(); });
    await vi.waitFor(() => expect(attempts).toHaveLength(2));
    await vi.waitFor(() => expect(first.retry()).toHaveLength(1));
    await first.screen.unmount();

    const reopened = await open(2);
    expect(attempts).toHaveLength(2);
    available = true;
    await act(async () => { reopened.retry()[0]?.onPress(); });
    await vi.waitFor(() => expect(attempts).toHaveLength(3));
    await vi.waitFor(() => expect(reopened.screen.getTextContent()).not.toContain('the excerpt stays visible'));
    for (const attempt of attempts) expect(attempt).toMatchObject({ cwd: '/repo', comparisonId, source });
    await reopened.screen.unmount();
});

it('reads and updates saved Walkthrough marks under the captured repository root before Files opens', async () => {
    const source = { kind: 'workingTree', area: 'pending' } as const;
    const comparison = ScmComparisonSchema.parse({ id: 'a'.repeat(64), source, repository: { rootPath: '/repo' }, endpoints: {},
        inventory: { state: 'complete', reasons: [], files: [{ path: 'total.ts', changeKind: 'modified', binary: false,
            generated: false, lockfile: false, occurrences: [{ id: 'total-change', alias: 'total-change', path: 'total.ts', position: 0,
                before: { startLine: 2, lineCount: 1 }, after: { startLine: 2, lineCount: 1 } }],
            evidence: { state: 'available', unifiedDiff: '@@ -2,1 +2,1 @@\n-before\n+after\n' } }] } });
    const requestedCwd = '/repo/subdir';
    const scopeId = buildScmReviewScopeId({ repositoryRootPath: comparison.repository.rootPath, source });
    const marksKey = buildScmReviewedMarksKey(scopeId);
    const otherKey = buildScmReviewedMarksKey(buildScmReviewScopeId({ repositoryRootPath: requestedCwd, source }));
    const reviewedChangeKeys = buildScmFileReviewUnits(comparison.inventory.files[0]!).map(unit => unit.key);
    const stored = { key: marksKey, version: 7, value: encodeBase64StoredJsonContentEnvelope({
        t: 'plain', v: { v: 1, scopeId, reviewedChangeKeys },
    }) };
    const kv = createAccountKvHttpFixture({ rows: new Map([[marksKey, stored]]) });
    const captures: { targetId: string; input: unknown }[] = [];
    const sessionId = 'capturing-session';
    const session = createSessionFixture({ id: sessionId, active: true,
        metadata: { path: '/repo', machineId: 'm1', host: 'tester.local' } });
    const requestedMarkKeys: string[] = [];
    const request = createSessionReadBatchFetchBoundary(async (url, init) => {
        const path = new URL(String(url)).pathname;
        const method = init?.method ?? 'GET';
        if (path === `/v2/sessions/${sessionId}` && method === 'GET') {
            return Response.json(createPlainSessionByIdResponseFixture(session));
        }
        const response = await kv.handleFetch(url, init);
        const bulk: { keys: string[] } = path === '/v1/kv/bulk' ? await new Response(init?.body).json() : { keys: [] };
        const keys = method === 'GET' && path.startsWith('/v1/kv/')
            ? [decodeURIComponent(path.slice('/v1/kv/'.length))] : bulk.keys;
        requestedMarkKeys.push(...keys.filter(key => key === marksKey || key === otherKey));
        return response;
    });
    fixture = await createSessionFilesViewFixture({ rootPath: '/repo', sessionId, request, rpc: async request => {
        if (request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) {
            captures.push({ targetId: request.targetId, input: request.payload });
            return { success: true, comparison, metadata: { sourceKey: comparison.id, source } };
        }
        if (request.method === RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_LIST) return { success: true, results: [], count: 0, bytes: 0,
            sevenDayCost: { status: 'unavailable', pricedRunCount: 0, unpricedRunCount: 0, sinceMs: 0, untilMs: 1 } };
        return undefined;
    } });
    const scope = { serverId: fixture.scope.serverId, accountId: 'alice' };
    const props = { reviewId: 'retained-root', roundOrdinal: 2, scope, comments: [], onSelectView() {}, onOpenComment() {},
        capture: { target: { kind: 'machine', machineId: 'm1' }, input: { cwd: requestedCwd, comparisonId: comparison.id, source,
            sessionId: fixture.session.id } } satisfies
            ReviewRoundComparisonCaptureV1 } as const;
    const stop = { id: 'saved', title: 'The changed sum', explanationMarkdown: 'The total changed.', changeRefs: ['total-change'] };
    loadSavedScmDiffSummaryResult({ cwd: '/repo', sessionId: fixture.session.id, scope, result: {
        resultId: 'saved-reviewed-comparison', revision: 1, canUndo: false, output: {
            success: true, sourceKey: comparison.id, metadata: { source, sourceKey: comparison.id }, comparison,
            requestedOutputs: ['walkthrough'], outputs: { walkthrough: { state: 'complete',
                value: { title: 'Saved Walkthrough', intro: '', stops: [stop], otherChangeRefs: [] } } },
            analysis: { suppliedChangeRefs: ['total-change'], analysedChangeRefs: ['total-change'], remainingChangeRefs: [] },
        },
    } });
    console.info('[review-host-walkthrough-root-stage] mounting saved Session Walkthrough');
    const screen = await fixture.render(<RetainedReviewChangesHost {...props} view="walkthrough" />);
    console.info('[review-host-walkthrough-root-stage] mounted');
    let stage = 'Walkthrough mounted';
    try {
        const toggle = () => screen.findByTestId('walkthrough-mark-saved') ?? screen.findByTestId('walkthrough-phone-mark');
        await vi.waitFor(() => expect(toggle()).not.toBeNull());
        stage = 'Saved Walkthrough control rendered';
        console.info('[review-host-walkthrough-root-stage]', stage);
        expect(captures).toEqual([]);
        await vi.waitFor(() => expect(requestedMarkKeys.length).toBeGreaterThan(0));
        expect(requestedMarkKeys[0], 'first Walkthrough marks read uses the captured repository').toBe(marksKey);
        await vi.waitFor(async () => {
            await flushHookEffects();
            expect(toggle()?.props['aria-pressed'], 'saved mark is visible before Files opens').toBe(true);
        });
        stage = 'Saved mark visible';
        const unmark = toggle();
        if (!unmark) throw new Error('The saved step must expose its reviewed control');
        expect(unmark.props.disabled).not.toBe(true);
        await screen.pressByTestIdAsync(unmark.props.testID);
        await vi.waitFor(() => expect(kv.read(marksKey)?.version).toBe(8));
        expect(decodeBase64StoredJsonContentEnvelope(kv.read(marksKey)!.value))
            .toMatchObject({ t: 'plain', v: { scopeId, reviewedChangeKeys: [] } });
        expect(kv.read(otherKey)).toBeUndefined();
        expect(kv.readRequests().filter(request => request.path === '/v1/kv' && request.method !== 'GET')).toHaveLength(1);
        expect(captures).toContainEqual(expect.objectContaining({
            input: expect.objectContaining({ cwd: '/repo', comparisonId: comparison.id, source }),
        }));
        await vi.waitFor(() => expect(toggle()?.props['aria-pressed']).toBe(false));
    } finally {
        console.info('[review-host-walkthrough-root-stage]', JSON.stringify({ stage, requests: kv.readRequests(), captures: captures.length }));
        await screen.unmount();
        retireScmDiffSummaryScope(scope);
    }
});

it('keeps the viewed marks for one retained comparison across Files and Walkthrough', async () => {
    const source = { kind: 'workingTree', area: 'pending' } as const;
    const comparison = ScmComparisonSchema.parse({ id: 'a'.repeat(64), source, repository: { rootPath: '/repo' }, endpoints: {},
        inventory: { state: 'complete', reasons: [], files: [{ path: 'total.ts', changeKind: 'modified', binary: false,
            generated: false, lockfile: false, occurrences: [{ id: 'total-change', alias: 'total-change', path: 'total.ts', position: 0,
                before: { startLine: 2, lineCount: 1 }, after: { startLine: 2, lineCount: 1 } }],
            evidence: { state: 'available', unifiedDiff: '@@ -2,1 +2,1 @@\n-before\n+after\n' } }] } });
    const kv = createAccountKvHttpFixture();
    const marksKey = buildScmReviewedMarksKey(buildScmReviewScopeId({ repositoryRootPath: '/repo', source }));
    const captures: { targetId: string; input: unknown }[] = [];
    fixture = await createSessionFilesViewFixture({ rootPath: '/repo', request: kv.handleFetch, rpc: async request => {
        if (request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) {
            captures.push({ targetId: request.targetId, input: request.payload });
            return { success: true, comparison, metadata: { sourceKey: comparison.id, source } };
        }
        if (request.method === RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_LIST) return { success: true, results: [], count: 0, bytes: 0,
            sevenDayCost: { status: 'unavailable', pricedRunCount: 0, unpricedRunCount: 0, sinceMs: 0, untilMs: 1 } };
        return undefined;
    } });
    const scope = { serverId: fixture.scope.serverId, accountId: 'alice' };
    const props = { reviewId: 'viewed-round-trip', roundOrdinal: 1, scope, comments: [], onSelectView() {}, onOpenComment() {},
        capture: { target: { kind: 'machine', machineId: 'm1' }, input: { cwd: '/repo', comparisonId: comparison.id, source } } satisfies
            ReviewRoundComparisonCaptureV1 } as const;
    const stop = { id: 'saved', title: 'The changed sum', explanationMarkdown: 'The total changed.', changeRefs: ['total-change'] };
    loadSavedScmDiffSummaryResult({ cwd: '/repo', machineId: 'm1', scope, result: {
        resultId: 'saved-reviewed-comparison', revision: 1, canUndo: false, output: {
            success: true, sourceKey: comparison.id, metadata: { source, sourceKey: comparison.id }, comparison,
            requestedOutputs: ['walkthrough'], outputs: { walkthrough: { state: 'complete',
                value: { title: 'Saved Walkthrough', intro: '', stops: [stop], otherChangeRefs: [] } } },
            analysis: { suppliedChangeRefs: ['total-change'], analysedChangeRefs: ['total-change'], remainingChangeRefs: [] },
        },
    } });
    const screen = await fixture.render(<RetainedReviewChangesHost {...props} view="files" />);
    let stage = "Files mounted";
    try {
        await vi.waitFor(() => expect(screen.findAllByType(RetainedReviewBody)).toHaveLength(1));
        await act(async () => screen.findByType(RetainedReviewBody)
            .findAll(node => typeof node.props.onLayout === 'function')[0]?.props.onLayout({ nativeEvent: { layout: { width: 900, height: 360 } } }));
        await vi.waitFor(() => expect(screen.findAllByType(RetainedReviewDiff)).toHaveLength(1));
        stage = 'Files diff rendered';
        await vi.waitFor(() => expect(kv.readRequests()).toContainEqual({ method: 'POST', path: '/v1/kv/bulk' }));
        await screen.pressByTestIdAsync('diff-file-menu:total.ts');
        await vi.waitFor(() => {
            const viewed = screen.findByTestId('diff-file-viewed');
            expect(viewed).not.toBeNull();
            expect(viewed?.props.disabled).not.toBe(true);
        });
        stage = 'Files mark control enabled';
        await screen.pressByTestIdAsync('diff-file-viewed');
        const expectedKeys = buildScmFileReviewUnits(comparison.inventory.files[0]!).map(unit => unit.key);
        await vi.waitFor(() => expect(decodeBase64StoredJsonContentEnvelope(kv.read(marksKey)?.value ?? ''))
            .toMatchObject({ t: 'plain', v: { reviewedChangeKeys: expectedKeys } }));
        const reads = () => kv.readRequests().filter(request => request.method === 'GET' || request.path === '/v1/kv/bulk').length;
        const mutations = () => kv.readRequests().filter(request => request.path === '/v1/kv' && request.method !== 'GET').length;
        stage = 'Files mark committed';
        const fromFiles = reads();
        expect(fromFiles).toBeGreaterThan(0);
        await screen.update(fixture.wrap(<RetainedReviewChangesHost {...props} view="walkthrough" />));
        const walkthroughToggle = () => screen.findByTestId('walkthrough-mark-saved') ?? screen.findByTestId('walkthrough-phone-mark');
        await vi.waitFor(() => expect(walkthroughToggle()?.props['aria-pressed']).toBe(true));
        stage = 'Walkthrough displays marked';
        const fromWalkthrough = reads();
        await screen.update(fixture.wrap(<RetainedReviewChangesHost {...props} view="files" />));
        await vi.waitFor(() => expect(screen.findAllByType(RetainedReviewDiff)).toHaveLength(1));
        await flushHookEffects();
        stage = 'Files reopened';
        const reopenedFiles = reads();
        console.info('[review-host-walkthrough-marks-cost]', JSON.stringify({ fromFiles, fromWalkthrough, reopenedFiles, mutations: mutations() }));
        expect([fromWalkthrough, reopenedFiles]).toEqual([fromFiles, fromFiles]);

        await screen.update(fixture.wrap(<RetainedReviewChangesHost {...props} view="walkthrough" />));
        await vi.waitFor(() => expect(walkthroughToggle()?.props['aria-pressed']).toBe(true));
        stage = 'Walkthrough reopened before unmark';
        const beforeUnmark = mutations();
        const beforeUnmarkCapture = captures.length;
        const toggle = walkthroughToggle();
        if (!toggle) throw new Error('The saved step must expose its reviewed control');
        expect(toggle.props.disabled).not.toBe(true);
        await screen.pressByTestIdAsync(toggle.props.testID);
        await vi.waitFor(() => expect(decodeBase64StoredJsonContentEnvelope(kv.read(marksKey)?.value ?? ''))
            .toMatchObject({ t: 'plain', v: { reviewedChangeKeys: [] } }));
        // The App Action asks this Machine for captured evidence and writes through the current Account.
        expect(captures.slice(beforeUnmarkCapture)).toContainEqual(expect.objectContaining({ targetId: 'm1',
            input: expect.objectContaining({ cwd: '/repo', comparisonId: comparison.id, source }),
        }));
        stage = 'Walkthrough unmark committed';
        expect(mutations() - beforeUnmark).toBe(1);
        await screen.update(fixture.wrap(<RetainedReviewChangesHost {...props} view="files" />));
        await vi.waitFor(() => expect(screen.findAllByType(RetainedReviewDiff)).toHaveLength(1));
        await vi.waitFor(() => expect(screen.findAllByType(RetainedFileActionsMenu)
            .find(menu => menu.props.filePath === 'total.ts')?.props.fileReview?.reviewed).toBe(false));
    } finally {
        console.info('[review-host-walkthrough-marks-stage]', JSON.stringify({ stage, requests: kv.readRequests(), captures: captures.length }));
        await screen.unmount();
        retireScmDiffSummaryScope(scope);
    }
});

it.each([
    { comparisonSessionId: undefined, renamed: false, fileOnly: false },
    { comparisonSessionId: 'cmwnalobm00h105mc6nucsgo7', renamed: false, fileOnly: false },
    { comparisonSessionId: undefined, renamed: true, fileOnly: false },
    { comparisonSessionId: undefined, renamed: false, fileOnly: true },
    { comparisonSessionId: undefined, renamed: true, fileOnly: true },
])('keeps saved gutter comments and Viewed marks in the captured comparison %j', async ({ comparisonSessionId, renamed, fileOnly }) => {
    // Retained QA Review f8c93a92 captured a working tree inside this Session namespace.
    const comparison = ScmComparisonSchema.parse({ id: '46dae58ca4a04ab832497525f9b8ece106f331bde36322d8ed070e7161c8b1f8', source: { kind: 'workingTree', area: 'pending' },
        repository: { rootPath: '/repo' }, endpoints: {}, inventory: { state: 'complete', reasons: [], files: [{
            path: 'total.ts', ...(renamed ? { previousPath: 'previous-total.ts' } : {}), changeKind: renamed ? 'renamed' : 'modified', binary: false, generated: false, lockfile: false,
            occurrences: [{ id: 'total-change', alias: 'total-change', path: 'total.ts', position: 0,
                before: { startLine: 2, lineCount: 1 }, after: { startLine: 2, lineCount: 1 } }],
            evidence: { state: 'available', unifiedDiff: '@@ -1,3 +1,3 @@\n export function total(prices: number[]) {\n-  return prices.reduce((sum, price) => sum + price, 0);\n+  return prices.reduce((sum, price) => sum - price, 0);\n }\n' },
        }] } });
    const kv = createAccountKvHttpFixture();
    const marksKey = buildScmReviewedMarksKey(buildScmReviewScopeId({ repositoryRootPath: '/repo', source: comparison.source }));
    fixture = await createSessionFilesViewFixture({ rootPath: '/repo', sessionId: comparisonSessionId, rpc: request => {
        if (request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) {
            const input = ScmComparisonCaptureInputSchema.parse(request.payload);
            // The retained evidence owner never searches another Session's shelf.
            return input.sessionId === comparisonSessionId ? { success: true, comparison,
                metadata: { sourceKey: comparison.id, source: comparison.source } }
                : { success: false, errorCode: 'DIFF_UNAVAILABLE', error: 'The captured comparison is unavailable in this namespace.' };
        }
        return undefined;
    }, request: kv.handleFetch });
    const { ReviewChangesHost } = await import('./ReviewChangesHost');
    const { WorkspaceScmReviewBody } = await import('@/components/projects/scm/WorkspaceScmReviewBody');
    const { DiffViewer } = await import('@/components/ui/code/diff/DiffViewer');
    const { ReviewCommentDraftFrame } = await import('@/components/ui/code/reviewComments/ReviewCommentDraftFrame');
    const comment = buildReviewCommentFixture({ id: 'saved-gutter', reviewId: 'gutter-review', roundOrdinal: 1,
        author: { kind: 'user', userId: 'alice' }, anchor: { kind: 'line', filePath: 'total.ts', line: 2, side: 'after' },
        body: 'Preserve addition: subtraction returns a negative total.', snapshot: { kind: 'none', capturedAt: 1 } });
    // A finding on the same line is the page's own row: under its line it is one line that opens it, not its body again.
    const finding = buildReviewCommentFixture({ id: 'saved-finding', reviewId: 'gutter-review', roundOrdinal: 1, findingId: 'f1',
        findingSeverity: 'high', anchor: fileOnly ? { kind: 'file', filePath: renamed ? 'previous-total.ts' : 'total.ts' }
            : { kind: 'line', filePath: renamed ? 'previous-total.ts' : 'total.ts', line: 2, side: renamed ? 'before' : 'after' }, snapshot: { kind: 'none', capturedAt: 1 },
        body: 'Total subtracts every price.', finding: { id: 'f1', title: 'Total subtracts every price', summary: 'The reducer subtracts.',
            severity: 'high', category: 'correctness' } });
    const onOpenComment = vi.fn();
    const props = { reviewId: 'gutter-review', roundOrdinal: 1, scope: { serverId: fixture.scope.serverId, accountId: 'alice' },
        capture: { target: { kind: 'machine', machineId: 'm1' }, input: { cwd: '/repo', comparisonId: comparison.id,
            source: comparison.source, ...(comparisonSessionId ? { sessionId: comparisonSessionId } : {}) } } satisfies ReviewRoundComparisonCaptureV1,
        comments: [comment, finding], view: 'files', onSelectView() {}, onOpenComment } as const;
    const screen = await fixture.render(<ReviewChangesHost {...props} />);
    await vi.waitFor(() => expect(screen.findAllByType(WorkspaceScmReviewBody)).toHaveLength(1));
    await act(async () => screen.findByType(WorkspaceScmReviewBody)
        .findAll(node => typeof node.props.onLayout === 'function')[0]?.props.onLayout({ nativeEvent: { layout: { width: 900, height: 360 } } }));
    await vi.waitFor(() => expect(screen.findAllByType(DiffViewer)).toHaveLength(1));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Preserve addition: subtraction returns a negative total.'));
    // A saved gutter comment keeps the card it was written in; the finding is not drawn a second time.
    expect(screen.findAllByType(ReviewCommentDraftFrame).map(card => card.props.testID)).toEqual(['review-comment-saved-gutter']);
    expect(screen.getTextContent()).not.toContain('The reducer subtracts.');
    await screen.pressByTestIdAsync('review-finding-anchor:saved-finding');
    expect(onOpenComment).toHaveBeenCalledWith('saved-finding');
    const lines = screen.findByType(DiffViewer).props.precomputedLines;
    const renderAfterLine = screen.findByType(DiffViewer).props.renderAfterLine;
    expect(Boolean(renderAfterLine(lines.find((line: { kind: string }) => line.kind === 'remove')))).toBe(renamed && !fileOnly);
    expect(renderAfterLine(lines.find((line: { kind: string }) => line.kind === 'add'))).not.toBeNull();
    await screen.pressByTestIdAsync('diff-file-menu:total.ts');
    await vi.waitFor(() => expect(screen.findByTestId('diff-file-viewed')).not.toBeNull());
    const viewedControl = screen.findByTestId('diff-file-viewed');
    if (!viewedControl) throw new Error('The file menu must expose its Viewed control');
    expect(viewedControl.props.disabled).not.toBe(true);
    await screen.pressByTestIdAsync('diff-file-viewed');
    const expectedKeys = buildScmFileReviewUnits(comparison.inventory.files[0]!).map(unit => unit.key);
    await vi.waitFor(() => expect(decodeBase64StoredJsonContentEnvelope(kv.read(marksKey)?.value ?? ''))
        .toMatchObject({ t: 'plain', v: { reviewedChangeKeys: expectedKeys } }));
    await screen.pressByTestIdAsync('diff-file-menu:total.ts');
    await screen.pressByTestIdAsync('diff-file-viewed');
    await vi.waitFor(() => expect(decodeBase64StoredJsonContentEnvelope(kv.read(marksKey)?.value ?? ''))
        .toMatchObject({ t: 'plain', v: { reviewedChangeKeys: [] } }));
    await screen.update(fixture.wrap(<ReviewChangesHost {...props} comments={[{ ...comment, body: '', flags: { redacted: true } }, finding]} />));
    expect(screen.getTextContent()).not.toContain('Preserve addition: subtraction returns a negative total.');
    await screen.unmount();
});
