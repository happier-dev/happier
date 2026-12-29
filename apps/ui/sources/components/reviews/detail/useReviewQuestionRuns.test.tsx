import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { ExecutionRunPublicStateSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import type { ReviewRunReferenceV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import type { ReviewFindingsV2 } from '@happier-dev/protocol/messages/structured/reviewFindingsV2';
import { resolveEffectiveReviewFindingFollowUps } from '@happier-dev/protocol/reviews/resolveEffectiveReviewFindings';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { notifyExecutionRunActivity } from '@/sync/runtime/executionRuns/executionRunActivityBus';

import { act, flushHookEffects, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import { EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE } from '@/dev/testkit/fixtures/executionRunCapabilitiesDescribe';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit }
    from '@/components/sessions/files/views/sessionFilesViewTestkit';

installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => { standardCleanup(); await fixture?.dispose(); fixture = undefined; });

it('distinguishes an unreachable reviewer, missing retained output, and a successful read without questions', async () => {
    const runs = [{ kind: 'execution', machineId: 'm1', runId: 'review-run' }] satisfies ReviewRunReferenceV1[];
    const run = ExecutionRunPublicStateSchema.parse({
        runId: 'review-run', callId: 'review-call', sidechainId: 'review-side', intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'default',
        retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'streaming', status: 'succeeded', startedAtMs: 1,
    });
    let reply: unknown = { ok: false, errorCode: 'execution_run_target_unavailable', error: 'Disconnected' };
    fixture = await createSessionFilesViewFixture({ serverUrl: 'https://review-questions.test', rpc: request => {
        if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE;
        if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET) return reply;
        return undefined;
    } });
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { useReviewQuestionRuns } = await import('./useReviewQuestionRuns');
    const lifetime = captureActiveServerAccountScopeLifetime();
    expect(lifetime).not.toBeNull();
    const snapshots: ReturnType<typeof useReviewQuestionRuns>[] = [];
    function Reader() {
        const snapshot = useReviewQuestionRuns({ runs, accountLifetime: lifetime, enabled: true, includeStructured: false });
        React.useEffect(() => { snapshots.push(snapshot); }, [snapshot]);
        return null;
    }
    const screen = await fixture.render(<Reader />);
    const latest = () => snapshots.at(-1)!;
    try {
        await vi.waitFor(() => {
            expect(fixture?.requests.some(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET
                && request.targetId === 'm1')).toBe(true);
            expect(latest()).toMatchObject({ state: { kind: 'unavailable', reason: 'temporarily_unavailable' } });
        });
        expect(fixture.requests.find(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET)?.payload)
            .toMatchObject({ includeStructured: false });
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        reply = { ok: false, errorCode: 'execution_run_not_found', error: 'Not found' };
        await act(async () => {
            publishHomeAccountChange(lifetime!.scope.serverId, undefined, { source: 'connected', changesCatchUp: true });
        });
        await vi.waitFor(() => expect(latest()).toMatchObject({
            state: { kind: 'unavailable', reason: 'run_missing' },
        }));
        reply = { run };
        latest().retry();
        await vi.waitFor(() => expect(latest()).toMatchObject({ state: { kind: 'no_questions' } }));
        // The same read names who reviewed and how it ended, for the Runs tab (lab `detail-runs`).
        expect(latest().runs.get('review-run')).toMatchObject({ run: { status: 'succeeded', backendTarget: { agentId: 'claude' } } });
    } finally {
        await screen.unmount();
    }
});

it.each(['settled', 'running', 'legacy'] as const)('%s round reads only the required execution runs', async kind => {
    const runs = ['r1', 'r2'].map(runId => ({ kind: 'execution' as const, machineId: 'm1', runId }));
    fixture = await createSessionFilesViewFixture({ serverUrl: 'https://review-summary.test', rpc: request => {
        if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE;
        if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET) return { ok: false, errorCode: 'execution_run_not_found' };
        return undefined;
    } });
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { useReviewQuestionRuns } = await import('./useReviewQuestionRuns');
    const lifetime = captureActiveServerAccountScopeLifetime();
    const round = { ordinal: 1, state: kind === 'running' ? 'running' as const : 'completed' as const,
        startedAt: 1, finishedAt: kind === 'running' ? null : 2, reviewerIds: ['first'], runs,
        reviewerDisplayNames: { first: 'Security' },
        ...(kind === 'legacy' ? {} : { reviewerQuestionSummaries: [{ reviewerId: 'first',
            runRef: { runId: 'r1', callId: 'call', backendId: 'claude' },
            overviewMarkdown: 'Generated files could not be inspected.',
            questions: [{ id: 'q', text: 'Which boundary?', status: 'open' as const }],
            assumptions: [{ id: 'a', text: 'Single writer' }] }] }) };
    let latest: ReturnType<typeof useReviewQuestionRuns> | undefined;
    function Reader() { latest = useReviewQuestionRuns({ runs, round, accountLifetime: lifetime, enabled: true }); return null; }
    const screen = await fixture.render(<Reader />);
    try {
        if (kind === 'settled') {
            expect(latest?.state).toEqual({ kind: 'ready' });
            expect(latest?.members).toMatchObject([{ reviewerLabel: 'Security', overviewMarkdown: 'Generated files could not be inspected.', questions: round.reviewerQuestionSummaries![0]!.questions,
                assumptions: round.reviewerQuestionSummaries![0]!.assumptions }]);
        } else {
            await vi.waitFor(() => expect(latest?.state.kind).toBe('unavailable'));
        }
        expect(fixture.requests.filter(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET)).toHaveLength(kind === 'settled' ? 0 : 2);
        if (kind === 'legacy') {
            const { socketApplyFrame } = await import('@/sync/engine/sessions/socketApplyFrame');
            await act(async () => {
                notifyExecutionRunActivity({ serverId: lifetime!.scope.serverId, machineId: 'm1' });
                socketApplyFrame.flushNow();
            });
            await flushHookEffects();
            expect(fixture.requests.filter(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET)).toHaveLength(2);
        }
    } finally { await screen.unmount(); }
});

it.each(['detached', 'session'] as const)('reads only the actionable settled reviewer and hides Answer when the Machine cannot return its questions (%s)', async placement => {
    const sessionId = 'retained-reviewer';
    const runs = [
        { kind: 'execution', machineId: 'm1', runId: 'actionable', ...(placement === 'session' ? { sessionId } : {}) },
        { kind: 'execution', machineId: 'm2', runId: 'other' },
    ] satisfies ReviewRunReferenceV1[];
    const question = { id: 'q', text: 'Which boundary?', status: 'open' as const };
    const runRef = { runId: 'actionable', callId: 'call', backendId: 'claude', retentionPolicy: 'resumable' as const };
    const round = { ordinal: 1, state: 'completed' as const, startedAt: 1, finishedAt: 2, reviewerIds: ['first', 'second'], runs,
        reviewerQuestionSummaries: [
            { reviewerId: 'first', runRef, questions: [question], assumptions: [] },
            { reviewerId: 'second', runRef: { runId: 'other', callId: 'other-call', backendId: 'claude' }, questions: [question], assumptions: [] },
        ] };
    let response: unknown = placement === 'detached'
        ? { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' }
        : { ok: false, errorCode: 'execution_run_target_unavailable', error: 'Disconnected' };
    fixture = await createSessionFilesViewFixture({ serverUrl: 'https://review-actionable.test', sessionId, rpc: request => {
        if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE;
        if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET) return response;
        return undefined;
    }, request: createSessionReadBatchFetchBoundary(async url => {
        const path = new URL(String(url)).pathname;
        if (path === `/v2/sessions/${sessionId}`) return Response.json(createPlainSessionByIdResponseFixture(
            createSessionFixture({ id: sessionId, metadata: { path: '/repo', host: 'test', machineId: 'm1' } })));
        return Response.json({}, { status: 404 });
    }) });
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { useReviewQuestionRuns } = await import('./useReviewQuestionRuns');
    const lifetime = captureActiveServerAccountScopeLifetime();
    let latest: ReturnType<typeof useReviewQuestionRuns> | undefined;
    function Reader() { latest = useReviewQuestionRuns({ runs, round, accountLifetime: lifetime, enabled: true }); return null; }
    const screen = await fixture.render(<Reader />);
    const reads = () => fixture!.requests.filter(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET);
    try {
        await vi.waitFor(() => expect(latest?.state.kind).toBe('unavailable'));
        expect(reads()).toHaveLength(1);
        expect(reads()[0]?.payload).toMatchObject({ runId: 'actionable', includeStructured: true });
        expect(latest?.members[0]).toMatchObject({ questions: [question], followUp: { available: false } });
        if (placement === 'detached') {
            expect(latest?.state).toEqual({ kind: 'unavailable', reason: 'temporarily_unavailable' });
            expect(latest?.members[0]?.followUp).toMatchObject({
                reason: t('session.reviewFindings.questionsMachineUnavailable'),
            });
        }
        const effective = resolveEffectiveReviewFindingFollowUps({ runRef, initialFindings: [], initialQuestions: [question],
            followUps: [{ parentRunRef: runRef, threadId: 'thread', replyToQuestionId: question.id,
                requestMarkdown: 'The service owns it.', answerMarkdown: 'Understood.', generatedAtMs: 3 }] });
        response = {
            run: ExecutionRunPublicStateSchema.parse({ ...runRef, sidechainId: 'side', intent: 'review',
                backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'default',
                runClass: 'bounded', ioMode: 'streaming', status: 'succeeded', startedAtMs: 1,
                lifecycle: { v: 1, state: 'unavailable' } }),
            reviewFindings: { runRef, summary: 'Review result', overviewMarkdown: 'Review result', generatedAtMs: 2, questions: [...effective.questions],
                assumptions: [], findings: [] } satisfies ReviewFindingsV2,
        };
        const { socketApplyFrame } = await import('@/sync/engine/sessions/socketApplyFrame');
        await act(async () => {
            const scope = placement === 'detached' ? { machineId: 'm1' } : { sessionId };
            notifyExecutionRunActivity({ serverId: lifetime!.scope.serverId, ...scope }, { runId: runRef.runId });
            socketApplyFrame.flushNow();
        });
        await vi.waitFor(() => expect(latest?.members[0]?.questions[0]?.status).toBe('answered'));
        expect(reads()).toHaveLength(2);
        expect(latest?.members[0]?.followUp).toMatchObject({
            available: false, reason: t('runPage.review.followUpUnavailable.resumeUnavailable'),
        });
        expect(latest?.members[1]?.questions).toEqual([question]);
    } finally { await screen.unmount(); }
    const reopened = await fixture.render(<Reader />);
    try {
        await vi.waitFor(() => expect(latest?.members[0]?.questions[0]?.status).toBe('answered'));
        expect(reads()).toHaveLength(3);
    } finally { await reopened.unmount(); }
});

it('reuses settled run reads across tab demand changes and reads lean run headers when requested', async () => {
    const runs = [{ kind: 'execution', machineId: 'm1', runId: 'settled-run' }] satisfies ReviewRunReferenceV1[];
    let run = ExecutionRunPublicStateSchema.parse({
        runId: 'settled-run', callId: 'call', sidechainId: 'side', intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'default',
        retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'streaming', status: 'succeeded', startedAtMs: 1,
    });
    fixture = await createSessionFilesViewFixture({ serverUrl: 'https://settled-reuse.test', rpc: request => {
        if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE;
        if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET) return { run };
        return undefined;
    } });
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { useReviewQuestionRuns } = await import('./useReviewQuestionRuns');
    const lifetime = captureActiveServerAccountScopeLifetime();
    const round = { ordinal: 1, state: 'completed' as const, startedAt: 1, finishedAt: 2, reviewerIds: ['reviewer'], runs };
    let enabled = true;
    let includeStructured = false;
    let latest: ReturnType<typeof useReviewQuestionRuns> | undefined;
    function Reader() { latest = useReviewQuestionRuns({ runs, round, accountLifetime: lifetime, enabled, includeStructured }); return null; }
    const screen = await fixture.render(<Reader />);
    const reads = () => fixture!.requests.filter(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET);
    try {
        await vi.waitFor(() => expect(latest?.runs.get(run.runId)?.run?.status).toBe('succeeded'));
        expect(reads()).toHaveLength(1);
        enabled = false;
        await screen.update(fixture.wrap(<Reader />));
        enabled = true;
        includeStructured = false;
        await screen.update(fixture.wrap(<Reader />));
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(latest?.runs.get(run.runId)?.run).toEqual(run);
        expect(reads()).toHaveLength(1);
        run = { ...run, status: 'failed' };
        const { socketApplyFrame } = await import('@/sync/engine/sessions/socketApplyFrame');
        await act(async () => {
            notifyExecutionRunActivity({ serverId: lifetime!.scope.serverId, machineId: 'm1' }, { runId: 'another-run' });
            socketApplyFrame.flushNow();
        });
        await flushHookEffects();
        expect(reads()).toHaveLength(1);
        await act(async () => {
            notifyExecutionRunActivity({ serverId: lifetime!.scope.serverId, machineId: 'm1' }, { runId: run.runId });
            socketApplyFrame.flushNow();
        });
        await vi.waitFor(() => expect(reads()).toHaveLength(2));
        expect(reads()[1]?.payload).toMatchObject({ includeStructured: false });
        await vi.waitFor(() => expect(latest?.runs.get(run.runId)?.run?.status).toBe('failed'));
        includeStructured = true;
        await screen.update(fixture.wrap(<Reader />));
        await vi.waitFor(() => expect(reads()).toHaveLength(3));
        expect(reads()[2]?.payload).toMatchObject({ includeStructured: true });
    } finally { await screen.unmount(); }
});

it('retains structured reviewer results through a lean refresh and reuses their coverage once settled', async () => {
    const runs = [{ kind: 'execution', machineId: 'm1', runId: 'retained-run' }] satisfies ReviewRunReferenceV1[];
    let run = ExecutionRunPublicStateSchema.parse({
        runId: 'retained-run', callId: 'call', sidechainId: 'side', intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'default',
        retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'streaming', status: 'succeeded', startedAtMs: 1,
    });
    const reviewFindings = { runRef: { runId: run.runId, callId: 'call', backendId: 'claude', retentionPolicy: 'resumable' },
        summary: 'Review result', overviewMarkdown: 'Retained overview', generatedAtMs: 1,
        questions: [], assumptions: [], findings: [{ id: 'finding', title: 'Retained finding', summary: 'Keep the reviewer count.',
            category: 'correctness', severity: 'high' }] } satisfies ReviewFindingsV2;
    fixture = await createSessionFilesViewFixture({ serverUrl: 'https://lean-retained.test', rpc: request => {
        if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE;
        if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET) {
            const input = request.payload as { includeStructured?: boolean };
            return { run, ...(input.includeStructured ? { reviewFindings } : {}) };
        }
        return undefined;
    } });
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { useReviewQuestionRuns } = await import('./useReviewQuestionRuns');
    const { projectReviewRoundReviewers } = await import('../reviewRoundReviewers');
    const lifetime = captureActiveServerAccountScopeLifetime();
    let roundRunning = true;
    let includeStructured = true;
    let latest: ReturnType<typeof useReviewQuestionRuns> | undefined;
    const round = () => ({ ordinal: 1, state: roundRunning ? 'running' as const : 'completed' as const,
        startedAt: 1, finishedAt: roundRunning ? null : 2, reviewerIds: ['reviewer'], runs });
    function Reader() { latest = useReviewQuestionRuns({ runs, round: round(), accountLifetime: lifetime, enabled: true, includeStructured }); return null; }
    const screen = await fixture.render(<Reader />);
    const reads = () => fixture!.requests.filter(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET);
    try {
        await vi.waitFor(() => expect(latest?.runs.get(run.runId)?.findingsCount).toBe(1));
        expect(projectReviewRoundReviewers(round(), latest?.runs)[0]).toMatchObject({ outcome: 'completed', findingsCount: 1 });
        includeStructured = false;
        run = { ...run, finishedAtMs: 2 };
        await screen.update(fixture.wrap(<Reader />));
        await vi.waitFor(() => expect(latest?.runs.get(run.runId)?.run?.finishedAtMs).toBe(2));
        expect(reads()).toHaveLength(2);
        expect(reads()[1]?.payload).toMatchObject({ includeStructured: false });
        expect(projectReviewRoundReviewers(round(), latest?.runs)[0]).toMatchObject({ outcome: 'completed', findingsCount: 1 });
        expect(latest?.members[0]).toMatchObject({ overviewMarkdown: 'Retained overview', findings: [{ id: 'finding' }] });
        roundRunning = false;
        await screen.update(fixture.wrap(<Reader />));
        includeStructured = true;
        await screen.update(fixture.wrap(<Reader />));
        await flushHookEffects();
        expect(reads()).toHaveLength(2);
        expect(latest?.runs.get(run.runId)?.findingsCount).toBe(1);
    } finally { await screen.unmount(); }
});

it('coalesces live bursts and drains task-separated activity into one trailing run read', async () => {
    // The frame source is a platform boundary; keep tasks separate while holding one paint.
    const frames: Array<() => void> = [];
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { frames.push(callback); return frames.length; });
    const paint = async () => { await act(async () => { for (const callback of frames.splice(0)) callback(); }); };
    const runs = [{ kind: 'execution', machineId: 'm1', runId: 'live-run' }] satisfies ReviewRunReferenceV1[];
    let run = ExecutionRunPublicStateSchema.parse({
        runId: 'live-run', callId: 'call', sidechainId: 'side', intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'default',
        retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'streaming', status: 'running', startedAtMs: 1,
    });
    let pending: Promise<void> | undefined;
    fixture = await createSessionFilesViewFixture({ serverUrl: 'https://live-bursts.test', rpc: async request => {
        if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE;
        if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET) { await pending; return { run }; }
        return undefined;
    } });
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { useReviewQuestionRuns } = await import('./useReviewQuestionRuns');
    const lifetime = captureActiveServerAccountScopeLifetime();
    const round = { ordinal: 1, state: 'running' as const, startedAt: 1, finishedAt: null, reviewerIds: ['reviewer'], runs };
    let latest: ReturnType<typeof useReviewQuestionRuns> | undefined;
    function Reader() { latest = useReviewQuestionRuns({ runs, round, accountLifetime: lifetime, enabled: true }); return null; }
    const screen = await fixture.render(<Reader />);
    const reads = () => fixture!.requests.filter(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET);
    const wake = () => notifyExecutionRunActivity({ serverId: lifetime!.scope.serverId, machineId: 'm1' }, { runId: run.runId });
    let finish: (() => void) | undefined;
    try {
        await vi.waitFor(() => expect(latest?.runs.get(run.runId)?.run?.status).toBe('running'));
        for (let index = 0; index < 5; index += 1) {
            await new Promise(resolve => setTimeout(resolve, 0));
            wake();
        }
        expect(reads()).toHaveLength(1);
        await paint();
        await vi.waitFor(() => expect(reads()).toHaveLength(2));
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(reads()).toHaveLength(2);
        pending = new Promise(resolve => { finish = resolve; });
        await act(async () => wake());
        await paint();
        await vi.waitFor(() => expect(reads()).toHaveLength(3));
        for (let index = 0; index < 5; index += 1) {
            await new Promise(resolve => setTimeout(resolve, 0));
            wake();
        }
        expect(reads()).toHaveLength(3);
        await paint();
        run = { ...run, status: 'succeeded' };
        finish!();
        await vi.waitFor(() => expect(latest?.runs.get(run.runId)?.run?.status).toBe('succeeded'));
        await paint();
        await vi.waitFor(() => expect(reads()).toHaveLength(4));
    } finally { finish?.(); await screen.unmount(); vi.unstubAllGlobals(); }
});

it('heads a panel reviewer\'s overview with the name the round card gives it, never its engine id', async () => {
    const runs = ['r1', 'r2', 'r3'].map(runId => ({ kind: 'execution' as const, machineId: 'm1', runId }));
    fixture = await createSessionFilesViewFixture({ serverUrl: 'https://review-panel-names.test', rpc: request => {
        if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE;
        return undefined;
    } });
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { useReviewQuestionRuns } = await import('./useReviewQuestionRuns');
    const { reviewRoundReviewerName } = await import('../reviewRoundReviewers');
    const lifetime = captureActiveServerAccountScopeLifetime();
    // Three Claude reviewers, one of them run through a review panel engine ("roborev").
    const reviewerIds = ['step-1-reviewer-1', 'step-1-reviewer-2', 'step-1-reviewer-3'];
    const round = { ordinal: 1, state: 'completed' as const, startedAt: 1, finishedAt: 2, reviewerIds, runs,
        reviewerAgentIds: Object.fromEntries(reviewerIds.map(id => [id, 'claude'])),
        reviewerQuestionSummaries: [{ reviewerId: 'step-1-reviewer-2', runRef: { runId: 'r2', callId: 'call', backendId: 'roborev' },
            overviewMarkdown: 'Deduplicates invoice lines before summing.', questions: [], assumptions: [] }] };
    let latest: ReturnType<typeof useReviewQuestionRuns> | undefined;
    function Reader() { latest = useReviewQuestionRuns({ runs, round, accountLifetime: lifetime, enabled: true }); return null; }
    const screen = await fixture.render(<Reader />);
    try {
        expect(latest?.members.map(member => member.reviewerLabel)).toEqual([reviewRoundReviewerName(round, 'step-1-reviewer-2')]);
        expect(latest?.members[0]?.reviewerLabel).not.toBe('roborev');
    } finally { await screen.unmount(); }
});
