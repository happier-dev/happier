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

it('says that the Agent isn’t signed in, and where to sign in, instead of asking for a Provider key', async () => {
    const reviewId = 'signed-out-review';
    const serverId = await homes.addHome({ serverUrl: 'https://signed-out-review.example', name: 'Signed out', accountId: 'alice', active: true, serverIdentityId: 'srv_signedOut' });
    homes.answer(serverId, `GET /v1/artifacts/${reviewId}`, { body: projectArtifactBoundaryReadRow(createPlainArtifactHttpFixture({
        id: reviewId, title: 'Signed out', isDecrypted: true, ownerAccountId: 'alice', access: 'owner', storageMode: 'plain',
        header: { kind: 'review.v1', v: 1, reviewId, title: 'Signed out' },
        body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'failed', startedAt: 1, finishedAt: 2,
            reviewerIds: ['step-1-reviewer-1'], tryItReviewerIds: ['step-1-reviewer-1'], reviewerAgentIds: { 'step-1-reviewer-1': 'happier.agent.codex/codex' },
            runs: [{ kind: 'execution', runId: 'tester-run', machineId: 'machine-1' }],
            reviewerOutcomes: [{ reviewerId: 'step-1-reviewer-1', outcome: 'failed', runId: 'tester-run',
                reason: { run: 'failed', errorCode: 'provider_endpoint_auth_required',
                    runtimeIssue: { source: 'auth_error', code: 'provider_endpoint_auth_required' } } }] }] }),
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    }, 'alice')) });
    homes.answer(serverId, 'POST /v1/reviews/get', { select: () => ({ body: {
        review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
            state: 'failed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2,
            counts: { total: 0, needsDecision: 0 } },
        human: { reviewId, roundOrdinal: 1, requests: [], verdicts: [],
            needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: false,
                requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } },
    } }) });
    const screen = await renderScreen(<ReviewSummaryHost reviewId={reviewId} scope={{ serverId, accountId: 'alice' }}
        workflowFailureCode="provider_endpoint_auth_required" />);
    try {
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('session.agentAuthRequired.title', { agent: 'Codex' })));
        expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.glanceFailed'));
        expect(screen.getTextContent()).not.toContain('Saved Secret');
        expect(screen.findByTestId('review-summary:sign-in')).not.toBeNull();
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
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('common.error')));
        expect(screen.getTextContent()).toContain('Handle an empty selection');
        await screen.pressByTestIdAsync('review-summary:open');
        expect(open).toHaveBeenCalledOnce();
    } finally { await screen.unmount(); }
});
