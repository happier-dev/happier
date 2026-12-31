import { afterEach, describe, expect, it } from 'vitest';
import { ArtifactHttpReadV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ReviewArtifactBodyV1Schema, ReviewArtifactHeaderV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1, ReviewListHttpBodyV1Schema, ReviewListResponseV1Schema, type ReviewListResponseV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { encodeBase64 } from '@/encryption/base64';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { Encryption } from '@/sync/encryption/encryption';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
afterEach(async () => { await homes.reset(); });

describe('one Document’s Reviews', () => {
    it('opens the admitted encrypted pages past 50 and returns only the Document’s exact rounds', async () => {
        const serverUrl = 'https://document-reviews.example';
        const accountId = 'alice';
        const artifactId = 'saved-release-notes';
        const secret = new Uint8Array(32).fill(37);
        const credentials = { token: createAccountTokenForTests(accountId), secret: encodeBase64(secret, 'base64url') };
        const serverId = await homes.addHome({ name: 'Encrypted Reviews', serverUrl, accountId, credentials, accountEncryptionMode: 'e2ee' });
        homes.answer(serverId, '/v1/account/encryption/currentness', { body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials) });
        await import('@/sync/ops/actions/defaultActionExecutor');
        const { readReviewList } = await import('./list');
        const connection = await restoreServerAccountForTest({ serverUrl, accountId, credentials, request: homes.request });
        try {
            const { sync } = await import('@/sync/sync');
            await sync.awaitBootstrapForegroundAcquisition();
            const encryption = await Encryption.create(secret);
            const artifacts = homes.artifacts(serverId);
            type Item = ReviewListResponseV1['items'][number];

            async function review(reviewId: string, documentId: string, bodyVersions: readonly number[], locked = false): Promise<Item> {
                const currentRoundOrdinal = bodyVersions.length;
                const body = ReviewArtifactBodyV1Schema.parse({ v: 1, rounds: bodyVersions.map((bodyVersion, index) => ({
                    ordinal: index + 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: ['reviewer'], runs: [],
                    subject: { kind: 'document', artifactId: documentId, bodyVersion },
                })) });
                const header = ReviewArtifactHeaderV1Schema.parse({
                    kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId, title: 'Release notes',
                });
                const key = new Uint8Array(32).fill(52);
                const codec = new ArtifactEncryption(key);
                artifacts.replaceStoredRow({
                    id: reviewId, ownerAccountId: accountId, access: 'owner', publicAudience: 'none', encryptionMode: 'e2ee',
                    headerVersion: 1, bodyVersion: currentRoundOrdinal, seq: currentRoundOrdinal, createdAt: 1, updatedAt: 2,
                    dataEncryptionKey: encodeBase64(await encryption.encryptEncryptionKey(locked ? new Uint8Array(32).fill(64) : key,
                        { suite: 'legacy', purpose: 'artifact' })),
                    header: await codec.encryptHeader(header),
                    body: await codec.encryptBody({ body: JSON.stringify(body) }),
                });
                const contentArtifact = ArtifactHttpReadV1Schema.parse(artifacts.read(reviewId));
                return {
                    reviewId, projectSourceId: null, workflowId: null, workflowRunId: null, subjectKind: 'document', sourceKind: 'direct',
                    state: 'completed', currentRoundOrdinal, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2,
                    counts: { total: 0, needsDecision: 0 },
                    needsYou: { reviewId, roundOrdinal: currentRoundOrdinal, reason: 'review_needs_you', needsYou: false,
                        requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false },
                    roundEvidence: { contentArtifact, rounds: [{ roundOrdinal: currentRoundOrdinal,
                        requiredRepliesSettled: true, changesRequested: false, hasOpenFinding: false }] },
                };
            }

            const newer = await Promise.all(Array.from({ length: REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1 }, (_, index) =>
                review(`newer-review-${index}`, 'another-document', [5])));
            const matching = await review('older-review', artifactId, [2, 4]);
            const locked = await review('locked-review', artifactId, [1], true);
            const reads: unknown[] = [];
            let failContinuation = false;
            homes.answer(serverId, 'POST /v1/reviews/list', { select: (input, request) => {
                const query = ReviewListHttpBodyV1Schema.parse(input);
                const demand = new URL(request.url).searchParams.get('includeRoundEvidence');
                reads.push({ ...query, demand });
                if (query.cursor && failContinuation) return { status: 400, body: { error: 'review_comment_invalid_filter' } };
                return { body: ReviewListResponseV1Schema.parse(query.cursor
                    ? { items: [matching, locked], cursor: null }
                    : { items: newer, cursor: 'next-page' }) };
            } });
            const scope = { serverId, accountId };
            const signal = new AbortController().signal;
            const openedArtifact = expect.objectContaining({
                id: 'older-review', reviewContentValidator: expect.objectContaining({ tag: expect.any(String) }),
            });
            expect(await readReviewList(scope, { documentArtifactId: artifactId }, signal)).toEqual({
                kind: 'completed', value: { rounds: [
                    { reviewId: 'older-review', roundOrdinal: 1, bodyVersion: 2, round: expect.objectContaining({ ordinal: 1, state: expect.any(String), startedAt: expect.any(Number) }), openedArtifact },
                    { reviewId: 'older-review', roundOrdinal: 2, bodyVersion: 4, round: expect.objectContaining({ ordinal: 2 }), openedArtifact },
                ], complete: false },
            });
            expect(reads).toEqual([
                { subjectKind: 'document', limit: REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1, demand: 'true' },
                { subjectKind: 'document', limit: REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1, demand: 'true', cursor: 'next-page' },
            ]);

            failContinuation = true;
            expect(await readReviewList(scope, { documentArtifactId: artifactId }, signal)).toMatchObject({
                kind: 'failed', failure: { code: 'review_comment_invalid_filter', httpStatus: 400 },
            });
        } finally { await connection.dispose(); }
    });
});
