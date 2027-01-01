import { afterEach, describe, expect, it, vi } from 'vitest';
import '@/sync/ops/actions/defaultActionExecutor';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import type { ReviewListItemV1, ReviewListRequestV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { deriveArtifactStoredKindV1, REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { SessionOrganizationChangeHintSchema } from '@happier-dev/protocol/changes';
import * as serverProfiles from '@/sync/domains/server/serverProfiles';
import { setActiveServerId } from '@/sync/domains/server/serverProfiles';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { planSyncActionsFromChanges } from '@/sync/runtime/orchestration/changesPlanner';
import { getReviewListSnapshot, reviewListKey } from '@/sync/store/domains/reviews/list';
import { loadMoreReviews, observeReviewList, refreshReviewList } from './list';
import { observeReviewHistory } from './history';
import { getReviewHistorySnapshot, reviewHistoryKey } from '@/sync/store/domains/reviews/history';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
afterEach(async () => { await homes.reset(); });
const input: ReviewListRequestV1 = { limit: 2 };
function row(reviewId: string): ReviewListItemV1 {
    return { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
        state: 'running', currentRoundOrdinal: 1, startedAt: 1, finishedAt: null, createdAt: 1, updatedAt: 1,
        counts: { total: 0, needsDecision: 0 } };
}
function listedRow(reviewId: string) {
    return { ...row(reviewId), needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you' as const,
        needsYou: false, requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } };
}

describe('demanded Review list through the real Action and Account transport', () => {
    it('defers a primary socket wake to its consumed page while preserving Review and coarse recovery reads', async () => {
        const serverId = await homes.addHome({ serverUrl: 'https://reviews-catch-up-wake.example', name: 'Reviews', accountId: 'alice' });
        await setActiveServerId(serverId, { scope: 'device' });
        const scope = { serverId, accountId: 'alice' };
        const historyInput = { workflowId: 'workflow', reviewId: 'selected' };
        const requests = { list: 0, history: 0 };
        homes.answer(serverId, 'POST /v1/reviews/list', { select: () => {
            requests.list += 1;
            return { body: { items: [{ ...listedRow('selected'), future: true }], cursor: null, future: true } };
        } });
        homes.answer(serverId, 'POST /v1/reviews/history/list', { select: () => {
            requests.history += 1;
            return { body: { previousReviewId: null, items: [] } };
        } });
        const releaseList = observeReviewList(scope, input);
        const releaseHistory = observeReviewHistory(scope, historyInput);
        const settle = () => new Promise<void>(resolve => setImmediate(resolve));
        try {
            await waitForHomeGovernance(() => {
                expect(getReviewListSnapshot(reviewListKey(scope, input)).status).toBe('ready');
                expect(getReviewHistorySnapshot(reviewHistoryKey(scope, historyInput)).status).toBe('ready');
            });
            expect(requests).toEqual({ list: 1, history: 1 });
            // The socket knows only the Artifact id. Its cursor owner will publish
            // the exact approval kind after consuming the detailed change page.
            publishHomeAccountChange(serverId, ['approval'], { source: 'socket', changesCatchUp: true, changeKinds: ['artifact'] });
            publishHomeAccountChange(serverId, ['approval'], { feedPageConsumed: true, changeKinds: ['artifact'],
                artifactKinds: [deriveArtifactStoredKindV1({ kind: 'approval_request.v1' })] });
            await settle();
            expect(requests).toEqual({ list: 1, history: 1 });

            publishHomeAccountChange(serverId, ['selected'], { feedPageConsumed: true, changeKinds: ['artifact'],
                artifactKinds: [deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 })] });
            await waitForHomeGovernance(() => expect(requests).toEqual({ list: 2, history: 2 }));
            await settle();
            // Missing kind hints, blocked-cursor repair, snapshot repair and a
            // secondary socket without catch-up keep their conservative reads.
            const recoveries = [
                { changeKinds: ['artifact'] as const, feedPageConsumed: true as const },
                { source: 'catch-up-pending' as const },
                { source: 'snapshot' as const },
                { source: 'socket' as const, changeKinds: ['artifact'] as const },
            ];
            for (const [index, details] of recoveries.entries()) {
                publishHomeAccountChange(serverId, undefined, details);
                await waitForHomeGovernance(() => expect(requests).toEqual({ list: index + 3, history: index + 3 }));
                await settle();
            }
        } finally { releaseList(); releaseHistory(); }
    });

    it('refreshes only the demanded personal space named by an organization membership publication', async () => {
        const serverId = await homes.addHome({ serverUrl: 'https://reviews-personal-space.example', name: 'Reviews', accountId: 'alice' });
        await setActiveServerId(serverId, { scope: 'device' });
        const scope = { serverId, accountId: 'alice' };
        const selected = { ...input, spaceId: 'release', spaceMembershipMode: 'manual_only' } as const;
        const other = { ...selected, spaceId: 'other' };
        let placed = false;
        const requests: ReviewListRequestV1[] = [];
        homes.answer(serverId, 'POST /v1/reviews/list', { select: request => {
            const parsed = request as ReviewListRequestV1;
            requests.push(parsed);
            return { body: { items: placed && parsed.spaceId === 'release' ? [listedRow('placed')] : [], cursor: null } };
        } });
        const release = observeReviewList(scope, selected);
        const releaseOther = observeReviewList(scope, other);
        const releaseAll = observeReviewList(scope, input);
        try {
            await waitForHomeGovernance(() => expect(requests).toHaveLength(3));
            await waitForHomeGovernance(() => expect(getReviewListSnapshot(reviewListKey(scope, selected)).status).toBe('ready'));
            placed = true;
            const plan = planSyncActionsFromChanges([{ cursor: 1, kind: 'account', entityId: 'session-organization', changedAt: 1,
                hint: SessionOrganizationChangeHintSchema.parse({ sessionOrganization: true, scope: 'resourceSpaceMemberships',
                    spaceIds: ['release'], resourceIds: ['placed'] }) }]);
            publishHomeAccountChange(serverId, ['session-organization'], { changeKinds: ['account'], feedPageConsumed: true,
                resourceSpaceMembershipSpaceIds: plan.resourceSpaceMembershipSpaceIds });
            await waitForHomeGovernance(() => expect(getReviewListSnapshot(reviewListKey(scope, selected)).items?.map(item => item.reviewId)).toEqual(['placed']));
            expect(requests.filter(request => request.spaceId === 'release')).toHaveLength(2);
            expect(requests.filter(request => request.spaceId === 'other')).toHaveLength(1);
            expect(requests.filter(request => request.spaceId === undefined)).toHaveLength(1);
        } finally { release(); releaseOther(); releaseAll(); }
    });

    it('shares one visible read, continues explicitly, ignores unrelated pushes, and recovers current headers on return', async () => {
        const serverId = await homes.addHome({ serverUrl: 'https://reviews-list.example', name: 'Reviews', accountId: 'alice' });
        await setActiveServerId(serverId, { scope: 'device' });
        const scope = { serverId, accountId: 'alice' };
        const key = reviewListKey(scope, input);
        const requests: ReviewListRequestV1[] = [];
        let state: ReviewListItemV1['state'] = 'running';
        homes.answer(serverId, 'POST /v1/reviews/list', { select: request => {
            const parsed = request as ReviewListRequestV1;
            requests.push(parsed);
            return { body: { items: [{ ...listedRow(parsed.cursor ? 'second' : 'first'), state }],
                cursor: parsed.cursor ? null : 'opaque:next' } };
        } });
        let release = observeReviewList(scope, input);
        let releaseOther = observeReviewList(scope, input);
        try {
            await waitForHomeGovernance(() => expect(getReviewListSnapshot(key).status).toBe('ready'));
            expect(requests).toEqual([input]);
            await Promise.all([loadMoreReviews(scope, input), loadMoreReviews(scope, input)]);
            expect(requests).toEqual([input, { ...input, cursor: 'opaque:next' }]);
            expect(getReviewListSnapshot(key).items?.map(item => item.reviewId)).toEqual(['first', 'second']);
            const reads = requests.length;
            for (let i = 0; i < 20; i++) publishHomeAccountChange(serverId, [`session-${i}`], { changeKinds: ['session'] });
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(requests).toHaveLength(reads);
            state = 'completed';
            publishHomeAccountChange(serverId, ['first'], { changeKinds: ['artifact'],
                artifactKinds: [deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 })] });
            await waitForHomeGovernance(() => expect(getReviewListSnapshot(key).items?.[0]?.state).toBe('completed'));
            expect(requests).toHaveLength(reads + 1);
            release(); release = () => {};
            releaseOther(); releaseOther = () => {};
            state = 'failed';
            const hiddenReads = requests.length;
            publishHomeAccountChange(serverId, ['first'], { changeKinds: ['artifact'],
                artifactKinds: [deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 })] });
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(requests).toHaveLength(hiddenReads);
            release = observeReviewList(scope, input);
            await waitForHomeGovernance(() => expect(getReviewListSnapshot(key).items?.[0]?.state).toBe('failed'));
        } finally { release(); releaseOther(); }
    });

    it('retains safe rows on a failed refresh and carries the transport classification', async () => {
        const serverId = await homes.addHome({ serverUrl: 'https://reviews-list-failure.example', name: 'Reviews', accountId: 'alice' });
        await setActiveServerId(serverId, { scope: 'device' });
        const scope = { serverId, accountId: 'alice' };
        const key = reviewListKey(scope, input);
        homes.answer(serverId, 'POST /v1/reviews/list', { body: { items: [listedRow('safe')], cursor: null } });
        const release = observeReviewList(scope, input);
        try {
            await waitForHomeGovernance(() => expect(getReviewListSnapshot(key).status).toBe('ready'));
            const before = getReviewListSnapshot(key).items;
            homes.answer(serverId, 'POST /v1/reviews/list', { status: 503, body: { error: 'home_temporarily_unavailable' } });
            await refreshReviewList(scope, input);
            expect(getReviewListSnapshot(key).items).toBe(before);
            expect(getReviewListSnapshot(key).error).toMatchObject({ kind: 'unknown', retryable: true, code: null, httpStatus: 503 });
        } finally { release(); }
    });

    it('skips target scanning and Map allocations on unrelated Home events via matchesWake for list and history loaders', async () => {
        const serverId = await homes.addHome({ serverUrl: 'https://reviews-matches-wake.example', name: 'Reviews', accountId: 'alice' });
        await setActiveServerId(serverId, { scope: 'device' });
        const scope = { serverId, accountId: 'alice' };
        const historyInput = { workflowId: 'wf-wake', reviewId: 'rev-wake' };
        homes.answer(serverId, 'POST /v1/reviews/list', { body: { items: [listedRow('rev-wake')], cursor: null } });
        homes.answer(serverId, 'POST /v1/reviews/history/list', { body: { previousReviewId: null, items: [] } });
        const releaseList = observeReviewList(scope, input);
        const releaseHistory = observeReviewHistory(scope, historyInput);
        try {
            await waitForHomeGovernance(() => {
                expect(getReviewListSnapshot(reviewListKey(scope, input)).status).toBe('ready');
                expect(getReviewHistorySnapshot(reviewHistoryKey(scope, historyInput)).status).toBe('ready');
            });
            const equivSpy = vi.spyOn(serverProfiles, 'areServerProfileIdentifiersEquivalent');
            try {
                for (let i = 0; i < 5; i++) {
                    publishHomeAccountChange(serverId, [`session-${i}`], { feedPageConsumed: true, changeKinds: ['session'] });
                    publishHomeAccountChange(serverId, [`machine-${i}`], { feedPageConsumed: true, changeKinds: ['machine'] });
                    publishHomeAccountChange(serverId, [`auto-${i}`], { feedPageConsumed: true, changeKinds: ['automation'] });
                    publishHomeAccountChange(serverId, [`mem-${i}`], {
                        feedPageConsumed: true,
                        changeKinds: ['artifact'],
                        artifactKinds: [deriveArtifactStoredKindV1({ kind: 'memory_doc.v1' })],
                    });
                }
                expect(equivSpy).toHaveBeenCalledTimes(0);
            } finally {
                equivSpy.mockRestore();
            }
        } finally {
            releaseList();
            releaseHistory();
        }
    });
});
