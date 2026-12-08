import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as privacyKit from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';

describe('new Review creation read cost', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'review-create-cost-', initEncrypt: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST: 'server_sealed' } });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    it('reuses create admission and writes its first round without looking for absent metadata', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const artifactId = randomUUID();
        const input = {
            actorUserId: account.id, artifactId,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: REVIEW_ARTIFACT_KIND_V1,
                v: 1, reviewId: artifactId, title: 'Read cost' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1,
                rounds: [{ ordinal: 1, state: 'running', startedAt: 10, finishedAt: null, reviewerIds: [], runs: [] }] }) })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            reviewMetadata: { projectSourceId: null, workflowId: null, subjectKind: 'repository' as const,
                sourceKind: 'direct' as const, state: 'running' as const, currentRoundOrdinal: 1, startedAt: 10, finishedAt: null },
        };
        const reads = { identity: 0, content: 0, metadata: 0 };
        const stop = observePrismaRequests(db, { before: request => {
            if (request.action !== 'findUnique') return;
            if (request.model === 'Artifact' && request.args && typeof request.args === 'object') {
                const select: unknown = Reflect.get(request.args, 'select');
                if (select && typeof select === 'object') {
                    if (Object.keys(select).length === 1 && Reflect.get(select, 'id') === true) reads.identity++;
                    if (Reflect.get(select, 'header') === true && Reflect.get(select, 'body') === true) reads.content++;
                }
            }
            if (request.model === 'ReviewMetadata') reads.metadata++;
        } });
        let created: Awaited<ReturnType<typeof createArtifact>>;
        try { created = await createArtifact(input); }
        finally { stop(); }
        expect(created).toMatchObject({ ok: true, didWrite: true, artifact: { id: artifactId, headerVersion: 1, bodyVersion: 1 } });
        expect(await db.reviewMetadata.findUnique({ where: { artifactId } })).toMatchObject({
            currentRoundOrdinal: 1, state: 'running', startedAt: new Date(10), finishedAt: null,
        });
        // Publication locks have provider-specific reads; count the create owner's duplicate work.
        expect(reads).toEqual({ identity: 1, content: 0, metadata: 0 });

        expect(await createArtifact(input)).toMatchObject({ ok: true, didWrite: false, artifact: { id: artifactId } });
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        expect(await createArtifact({ ...input, actorUserId: stranger.id })).toMatchObject({ ok: false, error: 'conflict' });
    });
});
