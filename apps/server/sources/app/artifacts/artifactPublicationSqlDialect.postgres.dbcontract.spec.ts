import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { createArtifact } from './artifactWriteService';
import { acquireArtifactPublicationLocksInTx } from './artifactAccessService';

describe.skipIf(process.env.HAPPIER_DB_PROVIDER !== 'postgres')('Artifact publication PostgreSQL-compatible SQL dialects', () => {
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Requires the disposable PostgreSQL DB-contract harness');
        }
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST', 'none');
        initDbPostgres();
        await db.$connect();
    });
    afterAll(async () => { await shutdownDbClient(); vi.unstubAllEnvs(); });

    it.each(['private document', 'Team-shared Review'] as const)('reads the full %s audience once and checks the held cohort', async kind => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const artifactId = randomUUID();
        const review = kind === 'Team-shared Review';
        expect(await createArtifact({ actorUserId: account.id, artifactId,
            header: decodeBase64(encodePlainArtifactStoredContent({ title: kind,
                ...(review ? { v: 1, kind: REVIEW_ARTIFACT_KIND_V1, reviewId: artifactId } : {}) })),
            body: decodeBase64(encodePlainArtifactStoredContent({ body: 'Artifact content' })),
            dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            ...(review ? { reviewMetadata: { projectSourceId: null, workflowId: null, subjectKind: 'repository' as const,
                sourceKind: 'direct' as const, state: 'running' as const, currentRoundOrdinal: 1, startedAt: 10, finishedAt: null } } : {}),
        })).toMatchObject({ ok: true });
        if (review) {
            const recipient = await db.account.create({ data: { encryptionMode: 'plain' } });
            const team = await db.team.create({ data: { name: randomUUID() } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: recipient.id, role: 'member' } });
            await db.artifactGrant.create({ data: { principalKind: 'team', artifactId, teamId: team.id,
                createdByAccountId: account.id, accessLevel: 'view' } });
        }

        const reads: Array<{ loadsAudience: boolean; loadsAccountMode: boolean }> = [];
        await inTx(async tx => {
            const observed = new Proxy(tx, { get(inner, property, receiver) {
                if (property !== 'artifact') return Reflect.get(inner, property, receiver);
                return new Proxy(inner.artifact, { get(delegate, method, delegateReceiver) {
                    const query = Reflect.get(delegate, method, delegateReceiver);
                    if (method !== 'findUnique' && method !== 'findFirst' && method !== 'findMany') return query;
                    return (args: Parameters<typeof tx.artifact.findFirst>[0]) => {
                        reads.push({ loadsAudience: Boolean(args?.select?.grants), loadsAccountMode: Boolean(args?.select?.account) });
                        return Reflect.apply(query, delegate, [args]);
                    };
                } });
            } });
            await acquireArtifactPublicationLocksInTx(observed, artifactId);
        });
        expect(reads).toEqual([
            { loadsAudience: true, loadsAccountMode: false },
            { loadsAudience: false, loadsAccountMode: false },
            { loadsAudience: false, loadsAccountMode: false },
        ]);
    });

    it.each(['postgres', 'pglite'])('holds the Artifact parent publication lock for %s', async backend => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const artifactId = randomUUID();
        expect(await createArtifact({ actorUserId: account.id, artifactId,
            header: decodeBase64(encodePlainArtifactStoredContent({ title: 'Publication lock' })),
            body: decodeBase64(encodePlainArtifactStoredContent({ body: 'Artifact content' })),
            dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) })).toMatchObject({ ok: true });
        const previous = process.env.HAPPIER_DB_PROVIDER;
        try {
            // Keep the real PostgreSQL adapter while selecting PGlite's SQL dialect.
            process.env.HAPPIER_DB_PROVIDER = backend;
            await inTx(async tx => {
                await acquireArtifactPublicationLocksInTx(tx, artifactId);
                await expect(db.$transaction(peer => peer.$queryRawUnsafe(
                    'SELECT "id" FROM "Artifact" WHERE "id" = $1 FOR UPDATE NOWAIT', artifactId,
                ))).rejects.toThrow(/could not obtain lock on row/);
            });
        } finally {
            if (previous === undefined) delete process.env.HAPPIER_DB_PROVIDER;
            else process.env.HAPPIER_DB_PROVIDER = previous;
        }
        expect(await db.artifact.findUnique({ where: { id: artifactId }, select: { id: true } })).toEqual({ id: artifactId });
    });
});
