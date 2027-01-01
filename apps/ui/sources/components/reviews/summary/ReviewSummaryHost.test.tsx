import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import '@/sync/ops/actions/defaultActionExecutor';
import { flushHookEffects, renderScreen } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { setActiveServerId } from '@/sync/domains/server/serverProfiles';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { deriveArtifactStoredKindV1, REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { createPlainArtifactHttpFixture, projectArtifactBoundaryReadRow } from '@/dev/testkit/harness/artifactStoreBoundary';
import { t } from '@/text';
import { DestinationInstanceContext } from '@/components/appShell/workspace/destinationInstanceContext';
import { createWorkflowInvocationIndexFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { WorkflowProgressEnvelopeV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { ReviewSummaryHost } from './ReviewSummaryHost';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
afterEach(async () => { await homes.reset(); });

it.each([false, true])('opens an embedded verdict from the addressed Review metadata without reading its Artifact body', async (requestedVerdict) => {
    const serverId = await homes.addHome({ serverUrl: 'https://summary-review.example', name: 'Summary', accountId: 'alice' });
    const otherHome = await homes.addHome({ serverUrl: 'https://summary-active.example', name: 'Active', accountId: 'bob' });
    await setActiveServerId(otherHome, { scope: 'device' });
    homes.answer(serverId, 'POST /v1/reviews/get', { select: () => ({ body: {
        review: { reviewId: 'summary-review', projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
            state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2,
            counts: { total: 0, needsDecision: 0 } },
        human: { reviewId: 'summary-review', roundOrdinal: 1, requests: [], verdicts: [],
            needsYou: { reviewId: 'summary-review', roundOrdinal: 1, reason: 'review_needs_you', needsYou: false,
                requestedVerdict, pendingDecisions: false, canSubmitVerdict: false } },
    } }) });
    const open = vi.fn();
    const screen = await renderScreen(<ReviewSummaryHost reviewId="summary-review" scope={{ serverId, accountId: 'alice' }} onOpenReview={open} />);
    try {
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t(requestedVerdict ? 'reviewWalkthrough.detail.requestedFromYou' : 'reviewWalkthrough.detail.glanceNoFindings')));
        expect(homes.requestsFor('/v1/reviews/get').map(request => request.serverId)).toEqual([serverId]);
        expect(homes.requests.some(request => request.path.startsWith('/v1/artifacts'))).toBe(false);
        await screen.pressByTestIdAsync('review-summary:open');
        expect(open).toHaveBeenCalledOnce();
        homes.answer(serverId, 'POST /v1/reviews/get', { status: 503, body: { error: 'home_temporarily_unavailable' } });
        publishHomeAccountChange(serverId, ['summary-review'], { changeKinds: ['artifact'],
            artifactKinds: [deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 })] });
        await waitForHomeGovernance(() => expect(screen.findByTestId('review-summary:retry')).not.toBeNull());
        expect(screen.getTextContent()).toContain(t(requestedVerdict ? 'reviewWalkthrough.detail.requestedFromYou' : 'reviewWalkthrough.detail.glanceNoFindings'));
        await screen.update(<ReviewSummaryHost reviewId="summary-review" scope={{ serverId, accountId: 'different-account' }} onOpenReview={open} />);
        expect(screen.getTextContent()).not.toContain(t(requestedVerdict ? 'reviewWalkthrough.detail.requestedFromYou' : 'reviewWalkthrough.detail.glanceNoFindings'));
        expect(homes.requestsFor('/v1/reviews/get')).toHaveLength(2);
    } finally { await screen.unmount(); }
});

it.each([['sam'], ['sam', 'mika']])('names who still has to answer a Review that found nothing (%s, %s)', async (...awaited: string[]) => {
    const reviewId = 'awaited-review';
    const names: Readonly<Record<string, string>> = { sam: 'Sam Okafor', mika: 'Mika Tanaka' };
    const serverId = await homes.addHome({ serverUrl: 'https://awaited-review.example', name: 'Awaited', accountId: 'alice', active: true });
    homes.answer(serverId, 'POST /v1/session-access/principals/resolve', { body: { v: 1, principals: awaited.map(accountId => ({ kind: 'account', accountId, name: names[accountId], firstName: null, lastName: null, username: null, avatarUrl: null })) } });
    homes.answer(serverId, 'POST /v1/reviews/get', { select: () => ({ body: {
        review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
            state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2,
            counts: { total: 0, needsDecision: 0 } },
        human: { reviewId, roundOrdinal: 1, verdicts: [], requests: awaited.map(accountId => ({ id: accountId, roundOrdinal: 1,
            principal: { kind: 'account', accountId }, required: true, needsAccess: false, awaitingRequiredResponse: true })),
            needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: false,
                requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false, waitingForRequiredPerson: true } },
    } }) });
    const screen = await renderScreen(<ReviewSummaryHost reviewId={reviewId} scope={{ serverId, accountId: 'alice' }} />);
    try {
        await waitForHomeGovernance(() => { for (const accountId of awaited) expect(screen.getTextContent()).toContain(names[accountId]); });
        expect(screen.getTextContent()).toContain(awaited.length === 1 ? t('reviewWalkthrough.detail.waitingForPerson', { name: 'Sam Okafor' })
            : t('reviewWalkthrough.detail.waitingForPeople', { count: 2 }));
        expect(screen.getTextContent()).not.toContain(t('reviewWalkthrough.detail.glanceWaitingForRequired'));
    } finally { await screen.unmount(); }
});

it('says that the app is being tried while only testers run', async () => {
    const reviewId = 'tried-review';
    const serverId = await homes.addHome({ serverUrl: 'https://tried-review.example', name: 'Tried', accountId: 'alice', active: true });
    const contentArtifact = projectArtifactBoundaryReadRow(createPlainArtifactHttpFixture({
        id: reviewId, title: 'Tried', isDecrypted: true, ownerAccountId: 'alice', access: 'owner', storageMode: 'plain',
        header: { kind: 'review.v1', v: 1, reviewId, title: 'Tried' },
        body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'running', startedAt: 1, finishedAt: null,
            reviewerIds: ['step-1-reviewer-1'], tryItReviewerIds: ['step-1-reviewer-1'], runs: [] }] }),
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    }, 'alice'));
    let releaseRecord!: () => void;
    const recordHeld = new Promise<void>(resolve => { releaseRecord = resolve; });
    homes.answer(serverId, `GET /v1/artifacts/${reviewId}`, { body: contentArtifact, respondAfter: recordHeld });
    homes.answer(serverId, 'POST /v1/reviews/get', { select: () => ({ body: {
        review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
            state: 'running', currentRoundOrdinal: 1, startedAt: 1, finishedAt: null, createdAt: 1, updatedAt: 1,
            counts: { total: 0, needsDecision: 0 } },
        human: { reviewId, roundOrdinal: 1, requests: [], verdicts: [],
            needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: false,
                requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } },
    } }) });
    const screen = await renderScreen(<ReviewSummaryHost reviewId={reviewId} scope={{ serverId, accountId: 'alice' }} />);
    try {
        await waitForHomeGovernance(() => expect(homes.requestsFor(`/v1/artifacts/${reviewId}`)).not.toHaveLength(0));
        await flushHookEffects();
        // Who works is still being read, so it names neither.
        expect(screen.getTextContent()).not.toContain(t('reviewWalkthrough.detail.glanceRunning'));
        releaseRecord();
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.testers.running')));
    } finally { await screen.unmount(); }
});

it.each(['execution', 'workflow', 'shared', 'old-round'] as const)('uses the failed reviewer’s computer for %s sign-in recovery when it is available', async placement => {
    const reviewId = 'signed-out-review';
    const runId = 'workflow-run';
    const reviewerId = 'step-1-reviewer-1';
    const otherReviewerId = 'step-1-reviewer-2';
    const accountId = placement === 'shared' ? 'bob' : 'alice';
    const serverId = await homes.addHome({ serverUrl: 'https://signed-out-review.example', name: 'Signed out', accountId, active: true, serverIdentityId: 'srv_signedOut' });
    homes.answer(serverId, `GET /v1/artifacts/${reviewId}`, { body: projectArtifactBoundaryReadRow(createPlainArtifactHttpFixture({
        id: reviewId, title: 'Signed out', isDecrypted: true, ownerAccountId: 'alice', access: placement === 'shared' ? 'view' : 'owner', storageMode: 'plain',
        header: { kind: 'review.v1', v: 1, reviewId, title: 'Signed out' },
        body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'failed', startedAt: 1, finishedAt: 2,
            reviewerIds: [reviewerId, otherReviewerId], tryItReviewerIds: [reviewerId, otherReviewerId],
            reviewerAgentIds: { [reviewerId]: 'happier.agent.codex/codex' },
            runs: placement === 'execution' ? [{ kind: 'execution', runId: 'tester-run', machineId: 'tester-machine' }] : [{ kind: 'workflow', runId }],
            reviewerOutcomes: [{ reviewerId, outcome: 'failed', ...(placement === 'execution' ? { runId: 'tester-run' } : {}),
                reason: { run: 'failed', errorCode: 'provider_endpoint_auth_required',
                    runtimeIssue: { source: 'auth_error', code: 'provider_endpoint_auth_required' } } }] }] }),
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    }, 'alice')) });
    const workflowRoute = '/v3/automations/runs/workflow-storage';
    if (placement === 'shared') {
        homes.answer(serverId, `POST ${workflowRoute}`, { status: 404, body: { error: 'run_not_found' } });
    } else if (placement !== 'execution') {
        const keyCensus = { runId, ownerAccountId: 'alice', access: 'owner', encryptionMode: 'plain',
            dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [], visibleTeamId: null,
            ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } };
        const invocations = [otherReviewerId, reviewerId].map((id, position) => createWorkflowInvocationIndexFixture({
            runId, id, lifecycle: 'completed', sequence: String(position), memberOrdinal: String(position), contentRevision: '1',
        }));
        const progressEnvelopesByInvocationId = Object.fromEntries(invocations.map(index => {
            const progress = WorkflowProgressEnvelopeV1Schema.parse({
                kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: index.id, scope: [] },
                logicalInvocationRecordId: index.id, attempt: index.attempt,
                execution: { kind: 'session_ready', sessionId: `${index.id}-session` },
                workspace: { descriptor: { machineId: index.id === reviewerId ? 'tester-machine' : 'other-machine',
                    directory: '/repo', checkoutRootPath: '/repo' } },
                result: { reviewRound: { reviewId, roundOrdinal: placement === 'old-round' ? 2 : 1 },
                    reviewedFingerprint: null, commentIds: [], perEngineOutcome: [{ key: index.id, outcome: 'failed',
                        errorCode: index.id === reviewerId ? 'provider_endpoint_auth_required' : 'agent_unavailable' }] },
            });
            return [index.id, serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                mode: 'plain', progress, binding: { v: 1, purpose: 'invocation_progress', accountId: 'alice',
                    runId, recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
                    memberOrdinal: index.memberOrdinal, attempt: index.attempt },
            }))];
        }));
        homes.answer(serverId, `POST ${workflowRoute}`, { body: { invocations, parentRevision: 1, keyCensus, progressEnvelopesByInvocationId } });
    }
    homes.answer(serverId, 'POST /v1/reviews/get', { select: () => ({ body: {
        review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
            state: 'failed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2,
            counts: { total: 0, needsDecision: 0 } },
        human: { reviewId, roundOrdinal: 1, requests: [], verdicts: [],
            needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: false,
                requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } },
    } }) });
    const push = vi.fn();
    const screen = await renderScreen(<DestinationInstanceContext.Provider value={{
        tabId: 'review-tab', ref: { kind: 'review', params: { id: reviewId, serverId } },
        pathname: `/reviews/${reviewId}`, focused: true, visible: true, isFocused: () => true,
        navigation: { push, replace: vi.fn(), back: vi.fn() },
    }}>
        <ReviewSummaryHost reviewId={reviewId} scope={{ serverId, accountId }} workflowFailureCode="provider_endpoint_auth_required" />
    </DestinationInstanceContext.Provider>);
    try {
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('session.agentAuthRequired.title', { agent: 'Codex' })));
        expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.glanceFailed'));
        expect(screen.getTextContent()).not.toContain('Saved Secret');
        if (placement === 'execution' || placement === 'workflow') {
            await waitForHomeGovernance(() => expect(screen.findByTestId('review-summary:sign-in')).not.toBeNull());
            await screen.pressByTestIdAsync('review-summary:sign-in');
            expect(push).toHaveBeenCalledWith(expect.stringContaining('machineId=tester-machine&serverIdentityId=srv_signedOut'));
        } else {
            await waitForHomeGovernance(() => expect(homes.requestsFor(workflowRoute)).not.toHaveLength(0));
            await flushHookEffects();
            expect(screen.findByTestId('review-summary:sign-in')).toBeNull();
        }
    } finally { await screen.unmount(); }
});

it('keeps transcript findings and the metadata retry visible after a cold Home failure', async () => {
    const serverId = await homes.addHome({ serverUrl: 'https://summary-review.example', name: 'Summary', accountId: 'alice' });
    homes.answer(serverId, 'POST /v1/reviews/get', { status: 503, body: { error: 'home_temporarily_unavailable' } });
    const open = vi.fn();
    const screen = await renderScreen(<ReviewSummaryHost reviewId="summary-review" scope={{ serverId, accountId: 'alice' }}
        transcriptGlance={{ sentence: 'One finding', tone: 'quiet', facts: [] }}
        rows={[{ rowId: 'finding-1', title: 'Handle an empty selection', severity: 'low', reviewer: 'Reviewer' }]}
        onOpenReview={open} />);
    try {
        // The Home named no reason: the line says what couldn't load, and nothing beside it.
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('pluginSurfaces.state.namedFailed', { name: t('detailsSurface.review.title') })));
        expect(screen.getTextContent()).not.toContain(t('common.error'));
        expect(screen.getTextContent()).toContain('Handle an empty selection');
        await screen.pressByTestIdAsync('review-summary:open');
        expect(open).toHaveBeenCalledOnce();
    } finally { await screen.unmount(); }
});
