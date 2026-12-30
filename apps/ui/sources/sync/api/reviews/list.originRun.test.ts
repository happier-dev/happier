import { afterEach, describe, expect, it } from 'vitest';
import { ArtifactHttpReadV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ReviewArtifactBodyV1Schema, ReviewArtifactHeaderV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ReviewListHttpBodyV1Schema, ReviewListResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { encodeBase64 } from '@/encryption/base64';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { Encryption } from '@/sync/encryption/encryption';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
afterEach(async () => { await homes.reset(); });

describe('Reviews opened from an experiment Run', () => {
    it.each([true, false])('reads the scoped Run only when its Home supports the filter (%s)', async supported => {
        const serverUrl = supported ? 'https://origin-reviews.example' : 'https://older-origin-reviews.example';
        const accountId = 'alice';
        const secret = new Uint8Array(32).fill(37);
        const credentials = { token: createAccountTokenForTests(accountId), secret: encodeBase64(secret, 'base64url') };
        const serverId = await homes.addHome({ name: 'Encrypted Reviews', serverUrl, accountId, credentials, accountEncryptionMode: 'e2ee' });
        homes.answer(serverId, '/v1/account/encryption/currentness', { body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials) });
        const features = createRootLayoutFeaturesResponse({ features: { workflows: {
            enabled: true, ...(supported ? { reviewOriginRun: { enabled: true } } : {}),
        } } });
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        await import('@/sync/ops/actions/defaultActionExecutor');
        const { readReviewList } = await import('./list');
        const connection = await restoreServerAccountForTest({ serverUrl, accountId, credentials, request: homes.request });
        try {
            const { sync } = await import('@/sync/sync');
            await sync.awaitBootstrapForegroundAcquisition();
            const scopes = ['b', 'c'].map(value => ({ kind: 'revisionRange' as const, baseOid: 'a'.repeat(40), headOid: value.repeat(40) }));
            const reviewId = 'comparison-review';
            const originRunId = 'experiment-run';
            const body = ReviewArtifactBodyV1Schema.parse({ v: 1, rounds: scopes.map((source, index) => {
                const comparisonId = (index === 0 ? 'b' : 'c').repeat(64);
                return { ordinal: index + 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: ['reviewer'], runs: [],
                    comparisonId, comparisonCapture: { target: { kind: 'machine', machineId: 'machine' },
                        input: { comparisonId, cwd: '/repo', source } } };
            }) });
            const header = ReviewArtifactHeaderV1Schema.parse({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId, title: 'Review' });
            const key = new Uint8Array(32).fill(52);
            const codec = new ArtifactEncryption(key);
            const encryption = await Encryption.create(secret);
            const artifacts = homes.artifacts(serverId);
            artifacts.replaceStoredRow({
                id: reviewId, ownerAccountId: accountId, access: 'owner', publicAudience: 'none', encryptionMode: 'e2ee',
                headerVersion: 1, bodyVersion: 2, seq: 2, createdAt: 1, updatedAt: 2,
                dataEncryptionKey: encodeBase64(await encryption.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'artifact' })),
                header: await codec.encryptHeader(header),
                body: await codec.encryptBody({ body: JSON.stringify(body) }),
            });
            homes.answer(serverId, 'POST /v1/reviews/list', { select: (input, request) => {
                const query = ReviewListHttpBodyV1Schema.parse(input);
                expect(query).toMatchObject({ originRunId, cursor: 'earlier-page', limit: 3 });
                expect(new URL(request.url).searchParams.get('includeRoundEvidence')).toBe('true');
                return { body: ReviewListResponseV1Schema.parse({ cursor: null, items: [{
                    reviewId, projectSourceId: null, workflowId: null, workflowRunId: null, subjectKind: 'comparison',
                    sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 2, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2,
                    counts: { total: 0, needsDecision: 0 },
                    needsYou: { reviewId, roundOrdinal: 2, reason: 'review_needs_you', needsYou: false,
                        requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false },
                    roundEvidence: { contentArtifact: ArtifactHttpReadV1Schema.parse(artifacts.read(reviewId)),
                        rounds: [{ roundOrdinal: 2, requiredRepliesSettled: true, changesRequested: false, hasOpenFinding: false }] },
                }] }) };
            } });
            const result = await readReviewList({ serverId, accountId }, { originRunId, cursor: 'earlier-page', limit: 3 }, new AbortController().signal);
            if (supported) {
                expect(result).toMatchObject({ kind: 'completed', value: { cursor: null, items: [{
                    reviewId, state: 'completed', roundComparisons: [
                        { roundOrdinal: 1, comparison: scopes[0] }, { roundOrdinal: 2, comparison: scopes[1] },
                    ],
                }] } });
            } else {
                expect(result).toMatchObject({ kind: 'failed', failure: { kind: 'unsupported', retryable: false } });
                expect(homes.requestsFor('/v1/reviews/list')).toEqual([]);
            }
        } finally { await connection.dispose(); }
    });
});
