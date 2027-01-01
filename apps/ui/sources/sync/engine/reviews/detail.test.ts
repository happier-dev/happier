import { afterEach, describe, expect, it, vi } from 'vitest';
import { observeReviewDetail, refreshReviewDetail } from './detail';
import { getReviewDetailSnapshot, reviewDetailKey, subscribeReviewDetail } from '@/sync/store/domains/reviews/detail';
import '@/sync/ops/actions/defaultActionExecutor';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { computeReviewContentArtifactTagV1, ReviewGetRequestV1Schema, ReviewGetResponseV1Schema, type ReviewGetResponseV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { deriveArtifactStoredKindV1, REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ArtifactHttpReadV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { projectReviewHandoverFactV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';
import * as serverProfiles from '@/sync/domains/server/serverProfiles';
import { setActiveServerId } from '@/sync/domains/server/serverProfiles';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { createPlainArtifactHttpFixture, projectArtifactBoundaryReadRow } from '@/dev/testkit/harness/artifactStoreBoundary';
import { observeReviewList } from './list';
import { getReviewListSnapshot, reviewListKey } from '@/sync/store/domains/reviews/list';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
afterEach(async () => { await homes.reset(); });

function detail(reviewId: string, needsDecision = 0): ReviewGetResponseV1 {
    return {
        review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
            state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2,
            counts: { total: 3, needsDecision } },
        human: { reviewId, roundOrdinal: 1, requests: [], verdicts: [],
            needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: needsDecision > 0,
                requestedVerdict: false, pendingDecisions: needsDecision > 0, canSubmitVerdict: false } },
    };
}

describe('demanded Review detail through the real Action and Account transport', () => {
    it('coalesces a comment burst for two mounted detail and list readers into one read plus one trailing read', async () => {
        const serverId = await homes.addHome({ serverUrl: 'https://review-comment-burst.example', name: 'Review burst', accountId: 'alice' });
        await setActiveServerId(serverId, { scope: 'device' });
        const scope = { serverId, accountId: 'alice' };
        const input = { limit: 2 };
        const counts = { detail: 0, list: 0 };
        let needsDecision = 3;
        let held: Promise<void> = Promise.resolve();
        homes.answer(serverId, 'POST /v1/reviews/get', { select: async () => {
            counts.detail += 1;
            const body = detail('selected', needsDecision);
            await held;
            return { body };
        } });
        homes.answer(serverId, 'POST /v1/reviews/list', { select: async () => {
            counts.list += 1;
            const value = detail('selected', needsDecision);
            const body = { items: [{ ...value.review, needsYou: value.human.needsYou }], cursor: null };
            await held;
            return { body };
        } });
        const releases = [observeReviewDetail(scope, 'selected'), observeReviewDetail(scope, 'selected'),
            observeReviewList(scope, input), observeReviewList(scope, input)];
        let finishRead = () => {};
        try {
            await waitForHomeGovernance(() => {
                expect(getReviewDetailSnapshot(reviewDetailKey(scope, 'selected')).status).toBe('ready');
                expect(getReviewListSnapshot(reviewListKey(scope, input)).status).toBe('ready');
            });
            expect(counts).toEqual({ detail: 1, list: 1 });
            held = new Promise<void>(resolve => { finishRead = resolve; });
            const wake = (revision: number) => publishHomeAccountChange(serverId, ['selected'], {
                changeKinds: ['artifact'], feedPageConsumed: true,
                artifactKinds: [deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 })],
                reviewCommentChanges: [{ reviewId: 'selected', commentId: 'finding', serverRevision: revision, state: 'open' }],
            });
            wake(2);
            await waitForHomeGovernance(() => expect(counts).toEqual({ detail: 2, list: 2 }));
            needsDecision = 0;
            for (let revision = 3; revision <= 22; revision += 1) wake(revision);
            expect(counts).toEqual({ detail: 2, list: 2 });
            finishRead();
            await waitForHomeGovernance(() => {
                expect(getReviewDetailSnapshot(reviewDetailKey(scope, 'selected')).data?.review.counts.needsDecision).toBe(0);
                expect(getReviewListSnapshot(reviewListKey(scope, input)).items?.[0]?.counts.needsDecision).toBe(0);
            });
            expect(counts).toEqual({ detail: 3, list: 3 });
        } finally { finishRead(); releases.forEach(release => release()); }
    });

    it.each(['current', 'legacy'] as const)('refreshes an opened Review across decision and mixed body changes on a %s Home', async (homeVersion) => {
        const serverId = await homes.addHome({ serverUrl: 'https://review-retained-body.example', name: 'Retained Review', accountId: 'alice' });
        await setActiveServerId(serverId, { scope: 'device' });
        const scope = { serverId, accountId: 'alice' };
        const key = reviewDetailKey(scope, 'retained');
        function storedRecord(version: number, title: string) {
            return createPlainArtifactHttpFixture({
                id: 'retained', title, isDecrypted: true,
                header: { kind: 'review.v1', v: 1, reviewId: 'retained', title },
                body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2,
                    reviewerIds: ['reviewer'], runs: [{ kind: 'workflow', runId: `run-${version}` }],
                    reviewerQuality: [{ reviewerId: 'reviewer', displayName: 'Reviewer', score: version,
                        rationale: 'Evidence '.repeat(version * 32) }] }] }),
                ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: version,
                bodyVersion: version, seq: version, createdAt: 1, updatedAt: version + 1,
            }, 'alice');
        }
        let stored = storedRecord(1, 'Original evidence');
        let needsDecision = 3;
        const bodyBytes: number[] = [];
        homes.artifacts(serverId).replaceStoredRow(stored);
        homes.answer(serverId, 'POST /v1/reviews/get', { select: (_input, request) => {
            const response = detail('retained', needsDecision);
            const query = new URL(request.url).searchParams;
            const contentArtifact = query.get('includeContentArtifact') === 'true'
                ? ArtifactHttpReadV1Schema.parse(projectArtifactBoundaryReadRow(stored))
                : undefined;
            const unchanged = homeVersion === 'current' && contentArtifact !== undefined
                && query.get('knownContentArtifactTag') === computeReviewContentArtifactTagV1(contentArtifact);
            bodyBytes.push(contentArtifact && !unchanged ? new TextEncoder().encode(contentArtifact.body).byteLength : 0);
            return { body: { ...response, ...(unchanged ? { contentArtifactUnchanged: true }
                : contentArtifact ? { contentArtifact } : {}) } };
        } });
        const wake = (serverRevision: number) => publishHomeAccountChange(serverId, ['retained'], {
            changeKinds: ['artifact'], feedPageConsumed: true,
            artifactKinds: [deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 })],
            reviewCommentChanges: [{ reviewId: 'retained', commentId: 'finding', serverRevision, state: 'open' }],
        });
        const start = homes.requests.length;
        const release = observeReviewDetail(scope, 'retained', { includeRecord: true });
        try {
            await waitForHomeGovernance(() => {
                expect(getReviewDetailSnapshot(key).data?.record?.title).toBe('Original evidence');
                expect(getReviewDetailSnapshot(key).data?.review.counts.needsDecision).toBe(3);
            });
            needsDecision = 2;
            wake(2);
            await waitForHomeGovernance(() => expect(getReviewDetailSnapshot(key).data?.review.counts.needsDecision).toBe(2));
            expect(getReviewDetailSnapshot(key).data?.record?.title).toBe('Original evidence');

            stored = storedRecord(2, 'Updated evidence');
            homes.artifacts(serverId).replaceStoredRow(stored);
            needsDecision = 1;
            // A retained change row can carry both a new body and comment facts.
            wake(3);
            await waitForHomeGovernance(() => {
                expect(getReviewDetailSnapshot(key).data?.review.counts.needsDecision).toBe(1);
                expect(getReviewDetailSnapshot(key).data?.record?.title).toBe('Updated evidence');
            });
            const fallbackReads = homes.requests.slice(start).filter(request => request.path === '/v1/artifacts/retained').length;
            console.info('REVIEW_RETAINED_BODY_COST', JSON.stringify({ homeVersion, bodyBytes, fallbackReads }));
            expect(fallbackReads).toBe(0);
            expect(bodyBytes).toHaveLength(3);
            expect(bodyBytes[0]).toBeGreaterThan(0);
            expect(bodyBytes[2]).toBeGreaterThan(bodyBytes[0]);
            expect(bodyBytes[1]).toBe(homeVersion === 'current' ? 0 : bodyBytes[0]);
        } finally { release(); }
    });
    it('revalidates the retained content when a reopened Review already supplies its body', async () => {
        const serverId = await homes.addHome({ serverUrl: 'https://review-reopen.example', name: 'Reopen Review', accountId: 'alice' });
        await setActiveServerId(serverId, { scope: 'device' });
        const scope = { serverId, accountId: 'alice' };
        const key = reviewDetailKey(scope, 'reopened');
        const stored = createPlainArtifactHttpFixture({
            id: 'reopened', title: 'Reopened evidence', isDecrypted: true,
            header: { kind: 'review.v1', v: 1, reviewId: 'reopened', title: 'Reopened evidence' },
            body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2,
                reviewerIds: [], runs: [{ kind: 'workflow', runId: 'first-run' }] }] }),
            ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1,
            seq: 1, createdAt: 1, updatedAt: 2,
        }, 'alice');
        homes.artifacts(serverId).replaceStoredRow(stored);
        const contentArtifact = ArtifactHttpReadV1Schema.parse(projectArtifactBoundaryReadRow(stored));
        const tag = computeReviewContentArtifactTagV1(contentArtifact);
        const validators: Array<string | null> = [];
        let revision = 1;
        homes.answer(serverId, 'POST /v1/reviews/get', { select: (_input, request) => {
            const query = new URL(request.url).searchParams;
            const validator = query.get('knownContentArtifactTag');
            validators.push(validator);
            const response = detail('reopened');
            const verdict = { accountId: 'alice', roundOrdinal: 1, revision, verdict: 'comment' as const, submittedAt: revision };
            const content = { t: 'plain' as const, v: { reviewId: 'reopened', accountId: 'alice', roundOrdinal: 1,
                revision, body: `Decision ${revision}` } };
            return { body: { ...response, human: { ...response.human, verdicts: [{ ...verdict, content }] },
                ...(query.get('includeContentArtifact') !== 'true' ? {} : validator === tag
                    ? { contentArtifactUnchanged: true } : { contentArtifact }) } };
        } });
        const initial = observeReviewDetail(scope, 'reopened', { includeRecord: true });
        try {
            await waitForHomeGovernance(() => expect(getReviewDetailSnapshot(key).data?.human.verdicts[0]?.body).toBe('Decision 1'));
            expect(getReviewDetailSnapshot(key).data?.contentArtifactTag).toBe(tag);
        } finally { initial(); }
        const reopen = observeReviewDetail(scope, 'reopened');
        try {
            const start = homes.requests.length;
            for (revision of [2, 3]) {
                await refreshReviewDetail(scope, 'reopened');
                expect(getReviewDetailSnapshot(key).data?.human.verdicts[0]?.body).toBe(`Decision ${revision}`);
            }
            expect(validators).toEqual([null, tag, tag]);
            expect(homes.requests.slice(start).filter(request => request.path.startsWith('/v1/artifacts'))).toHaveLength(0);
        } finally { reopen(); }
    });

    it('opens completed pull-request round evidence with its host read instead of a serial Artifact read', async () => {
        const serverId = await homes.addHome({ serverUrl: 'https://review-resource-round.example', name: 'Review round', accountId: 'alice' });
        await setActiveServerId(serverId, { scope: 'device' });
        const account = await resolveServerCredentialAccountScope(serverId);
        if (account.kind !== 'bound') throw new Error('Missing captured Review Account');
        const response = detail('round-record');
        const pullRequestResponse = { ...response, review: { ...response.review, subjectKind: 'pull_request' as const } };
        const artifact = createPlainArtifactHttpFixture({
            id: 'round-record', title: 'Round evidence', isDecrypted: true, header: { kind: 'review.v1', v: 1, reviewId: 'round-record', title: 'Round evidence' },
            body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2,
                reviewerIds: ['reviewer'], runs: [], reviewerQuality: [{ reviewerId: 'reviewer', displayName: 'Reviewer', score: 4, rationale: 'Ready' }] }] }), ownerAccountId: 'alice', access: 'owner', storageMode: 'plain',
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 2,
        }, 'alice');
        homes.artifacts(serverId).replaceStoredRow(artifact);
        homes.answer(serverId, 'POST /v1/reviews/get', { body: pullRequestResponse });
        homes.answer(serverId, 'POST /v1/reviews/get?includeContentArtifact=true', {
            body: { ...pullRequestResponse, contentArtifact: projectArtifactBoundaryReadRow(artifact) },
        });
        const { createPluginReviewDetailHostReadStore } = await import('@/components/plugins/surfaces/pluginReviewDetailHostRead');
        const store = createPluginReviewDetailHostReadStore({ lifetime: captureServerCredentialAccountScopeLifetime(account) });
        const selected = store.getEntry({ hostRead: 'review.get', input: { reviewId: 'round-record' } }).select({
            decode: (content: { bytes: Uint8Array }): unknown => JSON.parse(new TextDecoder().decode(content.bytes)),
        }, value => value);
        const before = homes.requests.length;
        const release = selected.subscribe(() => {}, true);
        try {
            await waitForHomeGovernance(() => expect(selected.getSnapshot().value).toMatchObject({ review: { reviewId: 'round-record' }, roundQuality: { roundOrdinal: 1, score: 4 } }));
            expect(homes.requests.slice(before).map(request => request.path).filter(path => path.startsWith('/v1/reviews/get') || path.startsWith('/v1/artifacts')))
                .toEqual(['/v1/reviews/get?includeContentArtifact=true']);
        } finally { release(); store.dispose(); }
    });
    it('publishes an opened Review Artifact only into its own focused Account store, never from another Home', async () => {
        const focused = await homes.addHome({ serverUrl: 'https://review-focused.example', name: 'Focused', accountId: 'alice' });
        const other = await homes.addHome({ serverUrl: 'https://review-other.example', name: 'Other', accountId: 'bob' });
        await setActiveServerId(focused, { scope: 'device' });
        const read = (serverId: string, accountId: string, reviewId: string) => {
            const artifact = createPlainArtifactHttpFixture({
                id: reviewId, title: `Review ${reviewId}`, isDecrypted: true,
                header: { kind: 'review.v1', v: 1, reviewId, title: `Review ${reviewId}` },
                body: JSON.stringify({ v: 1, rounds: [] }), ownerAccountId: accountId, access: 'owner', storageMode: 'plain',
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 2,
            }, accountId);
            homes.artifacts(serverId).replaceStoredRow(artifact);
            homes.answer(serverId, 'POST /v1/reviews/get?includeContentArtifact=true', {
                body: { ...detail(reviewId), contentArtifact: projectArtifactBoundaryReadRow(artifact) } });
            homes.answer(serverId, 'POST /v1/reviews/get', { body: detail(reviewId) });
        };
        read(focused, 'alice', 'mine');
        read(other, 'bob', 'theirs');
        const { storage } = await import('@/sync/domains/state/storage');
        // The admitted focused Account, as its settings bootstrap leaves it.
        const previousSettingsScope = storage.getState().settingsScope;
        storage.setState({ settingsScope: { serverId: focused, accountId: 'alice' } });
        const otherScope = { serverId: other, accountId: 'bob' };
        const releases = [observeReviewDetail({ serverId: focused, accountId: 'alice' }, 'mine', { includeRecord: true }),
            observeReviewDetail(otherScope, 'theirs', { includeRecord: true })];
        try {
            await waitForHomeGovernance(() => {
                expect(getReviewDetailSnapshot(reviewDetailKey(otherScope, 'theirs')).data?.record?.title).toBe('Review theirs');
                expect(storage.getState().artifacts['mine']).toBeDefined();
            });
            // The other Home's Review never joins the focused Account's Artifact store.
            expect(storage.getState().artifacts['theirs']).toBeUndefined();
        } finally { releases.forEach(release => release()); storage.setState({ settingsScope: previousSettingsScope }); }
    });

    it.each(['shared', 'unavailable'] as const)('settles a failed round when the body requested on metadata publication is %s', async access => {
        const accountId = 'reader';
        const serverId = await homes.addHome({ serverUrl: 'https://bot-review.example', name: 'Bot Review', accountId });
        await setActiveServerId(serverId, { scope: 'device' });
        const scope = { serverId, accountId };
        const reviewId = 'bot-review';
        const key = reviewDetailKey(scope, reviewId);
        const firstRun = { kind: 'workflow', runId: 'original-review-run' };
        const failedRun = { kind: 'workflow', runId: 'follow-up-run' };
        const failedRound = { ordinal: 2, state: 'failed', startedAt: 4, finishedAt: 5, reviewerIds: ['reviewer'],
            runs: [failedRun], reviewerOutcomes: [{ reviewerId: 'reviewer', outcome: 'failed',
                reason: { run: 'failed', errorCode: 'execution_run_invalid_action_input' } }] };
        const artifact = projectArtifactBoundaryReadRow(createPlainArtifactHttpFixture({
            id: reviewId, title: 'Review', isDecrypted: true, ownerAccountId: 'bot-owner', access: 'view', storageMode: 'plain',
            header: { kind: 'review.v1', v: 1, reviewId, title: 'Review' },
            body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2,
                reviewerIds: ['reviewer'], runs: [firstRun] }, failedRound] }),
            headerVersion: 1, bodyVersion: 3, seq: 3, createdAt: 1, updatedAt: 5,
        }, 'bot-owner'));
        const response = detail(reviewId);
        const body = ReviewGetResponseV1Schema.parse({
            review: { ...response.review, sourceKind: 'workflow', state: 'failed', currentRoundOrdinal: 2,
                workflowRunId: firstRun.runId, sourceSessionId: 'bot-session', sourceSessionSeq: 14, startedAt: 4, finishedAt: 5, updatedAt: 5,
                counts: { total: 1, needsDecision: 0 } },
            human: { ...response.human, roundOrdinal: 2, needsYou: { ...response.human.needsYou, roundOrdinal: 2 } },
        });
        const bundledPath = '/v1/reviews/get?includeContentArtifact=true';
        const artifactPath = `/v1/artifacts/${reviewId}`;
        homes.answer(serverId, 'POST /v1/reviews/get', { body });
        homes.answer(serverId, `POST ${bundledPath}`, {
            body: ReviewGetResponseV1Schema.parse(access === 'shared' ? { ...body, contentArtifact: artifact } : body),
        });
        if (access === 'unavailable') {
            homes.answer(serverId, `GET ${artifactPath}`, { status: 404, body: { error: 'Artifact not found' } });
        }

        let recordDemanded = false;
        let releaseRecord: (() => void) | undefined;
        const unsubscribe = subscribeReviewDetail(key, () => {
            if (!recordDemanded && getReviewDetailSnapshot(key).data?.review.state === 'failed') {
                recordDemanded = true;
                releaseRecord = observeReviewDetail(scope, reviewId, { includeRecord: true });
            }
        });
        const releaseMetadata = observeReviewDetail(scope, reviewId);
        try {
            // Join the initial flight before it publishes. Its completion includes any
            // queued demand, so a dropped body read fails without waiting on a timer.
            await refreshReviewDetail(scope, reviewId);
            const snapshot = getReviewDetailSnapshot(key);
            expect(snapshot.data?.review.currentRoundOrdinal, JSON.stringify(snapshot.error)).toBe(2);
            if (access === 'shared') {
                expect(snapshot.data?.record?.rounds[1]).toMatchObject(failedRound);
                expect(snapshot.data?.artifact?.access).toBe('view');
            } else {
                expect(snapshot.data?.record).toBeNull();
            }
            const paths = homes.requests.map(request => request.path)
                .filter(path => path.startsWith('/v1/reviews/get') || path === artifactPath);
            expect(paths).toEqual(['/v1/reviews/get', bundledPath, ...(access === 'unavailable' ? [artifactPath] : [])]);
        } finally { releaseRecord?.(); releaseMetadata(); unsubscribe(); }
    });

    it('opens the Review record only while a consumer demands it, sharing metadata with the summary', async () => {
        const serverId = await homes.addHome({ serverUrl: 'https://review-record.example', name: 'Review record', accountId: 'alice' });
        await setActiveServerId(serverId, { scope: 'device' });
        const scope = { serverId, accountId: 'alice' };
        const key = reviewDetailKey(scope, 'record');
        let reads = 0;
        homes.answer(serverId, 'POST /v1/reviews/get', { select: () => {
            reads += 1;
            return { body: detail('record') };
        } });
        const artifact = createPlainArtifactHttpFixture({
            id: 'record', title: 'Code review · Changes', isDecrypted: true,
            header: { kind: 'review.v1', v: 1, reviewId: 'record', title: 'Code review · Changes' },
            body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2,
                reviewerIds: [], runs: [{ kind: 'workflow', runId: 'original-run' }] }] }),
            ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1,
            seq: 1, createdAt: 1, updatedAt: 2,
        }, 'alice');
        homes.artifacts(serverId).replaceStoredRow(artifact);
        const bundledPath = '/v1/reviews/get?includeContentArtifact=true';
        homes.answer(serverId, `POST ${bundledPath}`, { select: input => {
            expect(input).toEqual({ reviewId: 'record' });
            reads += 1;
            return { body: { ...detail('record'), contentArtifact: projectArtifactBoundaryReadRow(artifact) } };
        } });
        const summary = observeReviewDetail(scope, 'record');
        await waitForHomeGovernance(() => expect(getReviewDetailSnapshot(key).status).toBe('ready'));
        expect(getReviewDetailSnapshot(key).data).not.toHaveProperty('record');
        const requestStart = homes.requests.length;
        const startedAt = performance.now();
        const workflow = observeReviewDetail(scope, 'record', { includeRecord: true });
        try {
            await waitForHomeGovernance(() => expect(getReviewDetailSnapshot(key).data).toHaveProperty('record.title', 'Code review · Changes'));
            const paths = homes.requests.slice(requestStart).map(request => request.path)
                .filter(path => path.startsWith('/v1/reviews/get') || path === '/v1/artifacts/record');
            if (process.env.HAPPIER_P03_JOURNEY_COST === '1') {
                console.info('P03_REVIEW_DETAIL_COST', JSON.stringify({ paths, elapsedMs: performance.now() - startedAt }));
            }
            expect(paths).toEqual([bundledPath]);
            expect(reads).toBe(2);
            const other = observeReviewDetail(scope, 'record', { includeRecord: true });
            other();
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(reads).toBe(2);
            const account = await resolveServerCredentialAccountScope(serverId);
            if (account.kind !== 'bound') throw new Error('Missing captured Review Account');
            const { createPluginReviewDetailHostReadStore } = await import('@/components/plugins/surfaces/pluginReviewDetailHostRead');
            const store = createPluginReviewDetailHostReadStore({ lifetime: captureServerCredentialAccountScopeLifetime(account) });
            const resource = store.getEntry({ hostRead: 'review.get', input: { reviewId: 'record' } }).select({
                decode: (content: { bytes: Uint8Array }): unknown => JSON.parse(new TextDecoder().decode(content.bytes)),
            }, value => value);
            const release = resource.subscribe(() => {}, true);
            try {
                // The Resource's published fields stay metadata/person state; opened history belongs to native detail.
                await waitForHomeGovernance(() => expect(resource.getSnapshot().value).toEqual(detail('record')));
            } finally { release(); store.dispose(); }
            // An older Home ignores the query hint and returns the metadata shape.
            homes.answer(serverId, `POST ${bundledPath}`, { body: detail('record') });
            const fallbackStart = homes.requests.length;
            await refreshReviewDetail(scope, 'record');
            expect(getReviewDetailSnapshot(key).data?.record?.title).toBe('Code review · Changes');
            expect(homes.requests.slice(fallbackStart).map(request => request.path))
                .toEqual(expect.arrayContaining([bundledPath, '/v1/artifacts/record']));
        } finally { workflow(); summary(); }
    });
    it('shares the Review owner with a live plugin Resource, explicit refresh, scoped pushes and refusal', async () => {
        const { createPluginReviewDetailHostReadStore } = await import('@/components/plugins/surfaces/pluginReviewDetailHostRead');
        const serverId = await homes.addHome({ serverUrl: 'https://review-resource.example', name: 'Review Resource', accountId: 'alice' });
        await setActiveServerId(serverId, { scope: 'device' });
        const account = await resolveServerCredentialAccountScope(serverId);
        if (account.kind !== 'bound') throw new Error('Missing captured Review Account');
        const lifetime = captureServerCredentialAccountScopeLifetime(account);
        let needsDecision = 1;
        let reads = 0;
        homes.answer(serverId, 'POST /v1/reviews/get', { select: request => {
            const { reviewId } = ReviewGetRequestV1Schema.parse(request);
            reads += 1;
            return { body: detail(reviewId, needsDecision) };
        } });
        const store = createPluginReviewDetailHostReadStore({ lifetime });
        const entry = store.getEntry({ hostRead: 'review.get', input: { reviewId: 'selected' } });
        const selected = entry.select({ decode: (content: { bytes: Uint8Array }) => JSON.parse(new TextDecoder().decode(content.bytes)) as ReviewGetResponseV1 }, value => value);
        const releaseNative = observeReviewDetail(lifetime.scope, 'selected');
        let release = selected.subscribe(() => {}, true);
        try {
            await waitForHomeGovernance(() => expect(selected.getSnapshot().value?.review.counts.needsDecision).toBe(1));
            expect(reads).toBe(1);
            needsDecision = 2;
            await selected.refresh();
            expect(selected.getSnapshot().value?.review.counts.needsDecision).toBe(2);
            expect(reads).toBe(2);
            publishHomeAccountChange(serverId, ['unrelated'], { changeKinds: ['artifact'],
                artifactKinds: [deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 })] });
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(reads).toBe(2);
            needsDecision = 0;
            publishHomeAccountChange(serverId, ['selected'], { changeKinds: ['artifact'],
                artifactKinds: [deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 })] });
            await waitForHomeGovernance(() => expect(selected.getSnapshot().value?.human.needsYou.needsYou).toBe(false));
            expect(reads).toBe(3);
            homes.answer(serverId, 'POST /v1/reviews/get', { status: 403, body: { error: 'forbidden' } });
            await selected.refresh();
            expect(selected.getSnapshot().value).toBeUndefined();
            expect(selected.getSnapshot().error).toMatchObject({ code: 'permission_denied', retryable: false });
            release(); release = () => {};
            releaseNative();
            const hiddenReads = reads;
            publishHomeAccountChange(serverId, ['selected'], { changeKinds: ['artifact'],
                artifactKinds: [deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 })] });
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(reads).toBe(hiddenReads);
        } finally { release(); releaseNative(); store.dispose(); }
    });
    it('shares reads and stable facts, routes pushes by Review, and rereads after a hidden interval', async () => {
        const serverId = await homes.addHome({ serverUrl: 'https://reviews-detail.example', name: 'Reviews', accountId: 'alice' });
        await setActiveServerId(serverId, { scope: 'device' });
        const scope = { serverId, accountId: 'alice' };
        const key = reviewDetailKey(scope, 'first');
        const reads: string[] = [];
        let needsDecision = 1;
        homes.answer(serverId, 'POST /v1/reviews/get', { select: request => {
            const { reviewId } = ReviewGetRequestV1Schema.parse(request);
            reads.push(reviewId);
            return { body: detail(reviewId, needsDecision) };
        } });
        let release = observeReviewDetail(scope, 'first');
        let releaseOther = observeReviewDetail(scope, 'first');
        try {
            await waitForHomeGovernance(() => expect(getReviewDetailSnapshot(key).status).toBe('ready'));
            expect(reads).toEqual(['first']);
            const before = getReviewDetailSnapshot(key).data;
            await refreshReviewDetail(scope, 'first');
            expect(getReviewDetailSnapshot(key).data).toBe(before);
            const count = reads.length;
            publishHomeAccountChange(serverId, ['some-session'], { changeKinds: ['session'] });
            publishHomeAccountChange(serverId, ['unopened-review'], { changeKinds: ['artifact'],
                artifactKinds: [deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 })] });
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(reads).toHaveLength(count);
            needsDecision = 0;
            publishHomeAccountChange(serverId, ['first'], { changeKinds: ['artifact'],
                artifactKinds: [deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 })] });
            await waitForHomeGovernance(() => expect(getReviewDetailSnapshot(key).data?.review.counts.needsDecision).toBe(0));
            expect(getReviewDetailSnapshot(key).data?.human.requests).toBe(before?.human.requests);
            release(); release = () => {};
            releaseOther(); releaseOther = () => {};
            const hiddenReads = reads.length;
            needsDecision = 2;
            publishHomeAccountChange(serverId, ['first'], { changeKinds: ['artifact'],
                artifactKinds: [deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 })] });
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(reads).toHaveLength(hiddenReads);
            release = observeReviewDetail(scope, 'first');
            await waitForHomeGovernance(() => expect(getReviewDetailSnapshot(key).data?.review.counts.needsDecision).toBe(2));
        } finally { release(); releaseOther(); }
    });

    it('keeps the captured Account, retains safe detail on transient failure, and withdraws it on refusal', async () => {
        const serverId = await homes.addHome({ serverUrl: 'https://reviews-detail-failure.example', name: 'Reviews', accountId: 'alice' });
        const otherHome = await homes.addHome({ serverUrl: 'https://reviews-other.example', name: 'Other', accountId: 'bob' });
        await setActiveServerId(otherHome, { scope: 'device' });
        const scope = { serverId, accountId: 'alice' };
        const key = reviewDetailKey(scope, 'safe');
        homes.answer(serverId, 'POST /v1/reviews/get', { body: detail('safe') });
        const release = observeReviewDetail(scope, 'safe');
        try {
            await waitForHomeGovernance(() => expect(getReviewDetailSnapshot(key).status).toBe('ready'));
            const before = getReviewDetailSnapshot(key).data;
            expect(getReviewDetailSnapshot(reviewDetailKey({ serverId: otherHome, accountId: 'bob' }, 'safe')).data).toBeNull();
            homes.answer(serverId, 'POST /v1/reviews/get', { status: 503, body: { error: 'home_temporarily_unavailable' } });
            await refreshReviewDetail(scope, 'safe');
            expect(getReviewDetailSnapshot(key).data).toBe(before);
            expect(getReviewDetailSnapshot(key).error).toMatchObject({ retryable: true, httpStatus: 503 });
            homes.answer(serverId, 'POST /v1/reviews/get', { status: 403, body: { error: 'forbidden' } });
            await refreshReviewDetail(scope, 'safe');
            expect(getReviewDetailSnapshot(key).data).toBeNull();
            expect(getReviewDetailSnapshot(key).error).toMatchObject({ kind: 'forbidden', retryable: false, httpStatus: 403 });
        } finally { release(); }
    });

    it('skips target scanning and Map allocations on unrelated Home events via matchesWake', async () => {
        const serverId = await homes.addHome({ serverUrl: 'https://reviews-detail-matches-wake.example', name: 'Reviews', accountId: 'alice' });
        await setActiveServerId(serverId, { scope: 'device' });
        const scope = { serverId, accountId: 'alice' };
        const key = reviewDetailKey(scope, 'rev-wake');
        homes.answer(serverId, 'POST /v1/reviews/get', { body: detail('rev-wake') });
        const release = observeReviewDetail(scope, 'rev-wake');
        try {
            await waitForHomeGovernance(() => expect(getReviewDetailSnapshot(key).status).toBe('ready'));
            const equivSpy = vi.spyOn(serverProfiles, 'areServerProfileIdentifiersEquivalent');
            try {
                for (let i = 0; i < 5; i++) {
                    publishHomeAccountChange(serverId, [`session-${i}`], { feedPageConsumed: true, changeKinds: ['session'] });
                    publishHomeAccountChange(serverId, [`machine-${i}`], { feedPageConsumed: true, changeKinds: ['machine'] });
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
            release();
        }
    });

    it.each([
        ['opens the message to the person who was given it', 'alice', 'alice', 'Please go on.'],
        ['keeps the Review when the message is bound to somebody else', 'alice', 'bob', null],
        ['has no message for anybody else', 'bob', 'bob', undefined],
    ])('%s', async (_name, recipient, boundTo, message) => {
        const serverId = await homes.addHome({ serverUrl: 'https://review-handover-note.example', name: 'Review handover', accountId: 'alice' });
        await setActiveServerId(serverId, { scope: 'device' });
        const scope = { serverId, accountId: 'alice' };
        const stored = createPlainArtifactHttpFixture({
            id: 'given', title: 'Given', isDecrypted: true, header: { kind: 'review.v1', v: 1, reviewId: 'given', title: 'Given' }, body: null,
            ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 2,
        }, 'alice');
        homes.artifacts(serverId).replaceStoredRow(stored);
        const handover = projectReviewHandoverFactV1({ handoverRecipientAccountId: recipient, readerAccountId: 'alice',
            handover: { roundOrdinal: 1, giverAccountId: 'mira', note: { t: 'plain', v: { reviewId: 'given', roundOrdinal: 1,
                fromAccountId: 'mira', toAccountId: boundTo, message: 'Please go on.' } } } });
        homes.answer(serverId, 'POST /v1/reviews/get', { select: () => {
            const response = detail('given');
            return { body: { ...response, review: { ...response.review, handover } } };
        } });
        const release = observeReviewDetail(scope, 'given');
        try {
            await waitForHomeGovernance(() => expect(getReviewDetailSnapshot(reviewDetailKey(scope, 'given')).status).toBe('ready'));
            const { data } = getReviewDetailSnapshot(reviewDetailKey(scope, 'given'));
            expect(data?.review.handover?.recipientAccountId).toBe(recipient);
            expect(data?.handoverMessage).toBe(message);
        } finally { release(); }
    });
});
