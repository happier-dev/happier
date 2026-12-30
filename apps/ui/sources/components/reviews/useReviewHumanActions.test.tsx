import { afterEach, expect, it } from 'vitest';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ReviewVerdictSubmitInputV1Schema, type ReviewHumanStateV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { useReviewHumanActions } = await import('./useReviewHumanActions');
const { useReviewDetail } = await import('./useReviewDetail');
await import('@/sync/ops/actions/defaultActionExecutor');

afterEach(async () => {
    await standardCleanup();
    await homes.reset();
});

it('requests the selected Team and submits the authenticated person’s verdict for the opened Review round', async () => {
    const serverId = await homes.addHome({ name: 'Home', serverUrl: 'https://review-human.example', accountId: 'alice', currentAccount: true });
    const scope = createServerAccountScope(serverId, 'alice')!;
    const human: ReviewHumanStateV1 = {
        reviewId: 'opened-review', roundOrdinal: 2, requests: [], verdicts: [],
        needsYou: { reviewId: 'opened-review', roundOrdinal: 2, reason: 'review_needs_you',
            requestedVerdict: true, pendingDecisions: false, needsYou: true, canSubmitVerdict: true },
    };
    const requestPath = '/v1/reviews/opened-review/reviewers';
    const verdictPath = '/v1/reviews/opened-review/verdicts';
    const reviewers = [{ principal: { kind: 'team' as const, teamId: 'review-team' }, required: true }];
    homes.answer(serverId, `POST ${requestPath}`, {
        body: { ...human, requests: [{ ...reviewers[0], id: 'asked', roundOrdinal: 2, needsAccess: true }] },
    });
    homes.answer(serverId, `POST ${verdictPath}`, {
        body: { ...human, verdicts: [{ accountId: 'alice', roundOrdinal: 2, verdict: 'request_changes', submittedAt: 1, revision: 1 }] },
    });

    const hook = await renderHook(() => useReviewHumanActions(scope, human));
    try {
        await waitForHomeGovernance(() => expect(hook.getCurrent().ready).toBe(true));
        const reviewersResult = await hook.getCurrent().setReviewers?.(reviewers);
        expect(reviewersResult, JSON.stringify(reviewersResult)).toMatchObject({
            ok: true, result: { requests: [{ needsAccess: true }] },
        });
        const verdictResult = await hook.getCurrent().submitVerdict?.('request_changes');
        expect(verdictResult, JSON.stringify(verdictResult)).toMatchObject({
            ok: true, result: { verdicts: [{ accountId: 'alice', roundOrdinal: 2, verdict: 'request_changes' }] },
        });
        expect(homes.requestsFor(requestPath).map(request => request.input)).toEqual([{ roundOrdinal: 2, reviewers }]);
        expect(homes.requestsFor(verdictPath).map(request => request.input)).toEqual([{ roundOrdinal: 2, verdict: 'request_changes', expectedRevision: 0 }]);
    } finally {
        await hook.unmount();
    }
});

it('submits prose on the opened round without rereading its human verdict state', async () => {
    const serverId = await homes.addHome({
        name: 'Home', serverUrl: 'https://review-verdict-cost.example', accountId: 'alice', currentAccount: true,
    });
    const scope = createServerAccountScope(serverId, 'alice')!;
    const reviewId = 'retained-verdict-review';
    const roundOrdinal = 2;
    const humanPath = `/v1/reviews/${reviewId}/human`;
    const verdictPath = `/v1/reviews/${reviewId}/verdicts`;
    const artifactPath = `/v1/artifacts/${reviewId}`;
    const detailPath = '/v1/reviews/get';
    const human: ReviewHumanStateV1 = {
        reviewId, roundOrdinal, requests: [],
        verdicts: [
            { accountId: 'bob', roundOrdinal, verdict: 'comment', submittedAt: 1, revision: 3 },
            { accountId: 'alice', roundOrdinal: 1, verdict: 'comment', submittedAt: 2, revision: 4 },
            { accountId: 'alice', roundOrdinal, verdict: 'request_changes', submittedAt: 3, revision: 5 },
        ],
        needsYou: { reviewId, roundOrdinal, reason: 'review_needs_you', requestedVerdict: true,
            pendingDecisions: false, needsYou: true, canSubmitVerdict: true },
    };
    homes.artifacts(serverId).replaceStoredRow({ id: reviewId, ownerAccountId: 'alice', access: 'owner',
        publicAudience: 'none', encryptionMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1,
        createdAt: 1, updatedAt: 1, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId, title: 'Retained verdict' }),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, rounds: [] }) }),
    });
    let homeHuman = human;
    homes.answer(serverId, `GET ${humanPath}`, { select: () => ({ body: homeHuman }) });
    homes.answer(serverId, `POST ${detailPath}`, { select: () => ({ body: {
        review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
            state: 'completed', currentRoundOrdinal: roundOrdinal, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2,
            counts: { total: 0, needsDecision: 0 } },
        human: homeHuman,
    } }) });
    homes.answer(serverId, `POST ${verdictPath}`, { select: input => {
        const payload = ReviewVerdictSubmitInputV1Schema.parse({ ...(typeof input === 'object' && input !== null ? input : {}), reviewId });
        const previous = homeHuman.verdicts[2]!;
        if (payload.expectedRevision !== previous.revision) return { status: 409, body: { error: 'review_verdict_revision_mismatch' } };
        const revision = previous.revision + 1;
        expect(payload).toMatchObject({ roundOrdinal, verdict: 'approve', expectedRevision: previous.revision,
            content: { t: 'plain', v: { reviewId, roundOrdinal, accountId: 'alice', revision, body: 'Ready to land' } },
        });
        homeHuman = { ...homeHuman, verdicts: [...homeHuman.verdicts.slice(0, 2),
            { accountId: 'alice', roundOrdinal, verdict: 'approve', submittedAt: 4, revision, content: payload.content }] };
        return { body: homeHuman };
    } });
    const hook = await renderHook(() => {
        const detail = useReviewDetail(reviewId, { scope });
        return { ...useReviewHumanActions(scope, detail.data?.human ?? null), detail };
    });
    try {
        await waitForHomeGovernance(() => expect(hook.getCurrent().ready).toBe(true));
        const start = homes.requests.length;
        const verdict = await hook.getCurrent().submitVerdict?.('approve', 'Ready to land');
        expect(verdict, JSON.stringify(verdict)).toMatchObject({
            ok: true, result: { verdicts: expect.arrayContaining([
                expect.objectContaining({ accountId: 'alice', roundOrdinal, body: 'Ready to land', revision: 6 }),
            ]) },
        });
        const observed = homes.requests.slice(start);
        const counts = {
            humanReads: observed.filter(request => request.path === humanPath && request.method === 'GET').length,
            artifactReads: observed.filter(request => request.path === artifactPath && request.method === 'GET').length,
            verdictWrites: observed.filter(request => request.path === verdictPath && request.method === 'POST').length,
        };
        console.info('[review-mounted-verdict-cost]', JSON.stringify(counts));
        expect(counts.verdictWrites).toBe(1);
        expect(counts.humanReads).toBe(0);

        // A newer verdict on another client can win before this opened draft is submitted.
        homeHuman = { ...human, verdicts: [...human.verdicts.slice(0, 2), { ...human.verdicts[2]!, revision: 11 }] };
        const conflictStart = homes.requests.length;
        await expect(hook.getCurrent().submitVerdict?.('approve', 'Ready to land')).resolves.toMatchObject({
            ok: false, errorCode: 'review_verdict_revision_mismatch',
        });
        await waitForHomeGovernance(() => expect(hook.getCurrent().detail.data?.human.verdicts[2]?.revision).toBe(11));
        expect(homes.requests.slice(conflictStart).map(request => request.path)
            .filter(path => path === verdictPath || path === detailPath || path === humanPath)).toEqual([verdictPath, detailPath]);
        await expect(hook.getCurrent().submitVerdict?.('approve', 'Ready to land')).resolves.toMatchObject({
            ok: true, result: { verdicts: expect.arrayContaining([expect.objectContaining({ accountId: 'alice', roundOrdinal, revision: 12 })]) },
        });
    } finally {
        await hook.unmount();
    }
});
