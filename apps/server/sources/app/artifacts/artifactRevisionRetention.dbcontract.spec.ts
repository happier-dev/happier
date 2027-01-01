import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { deleteArtifactRevisionsOutsideKeepSetInTx } from './artifactStorageService';

describe('Artifact revision retention with a large keep set', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'artifact-revision-retention-' });
    });

    afterAll(async () => { await harness?.close(); });

    it('trims both tables beyond the SQLite bind limit and preserves the accepted head', async () => {
        // Exceed the current SQLite driver's 32,766 binds, as well as the portable ceiling.
        const keep = Array.from({ length: 32_768 }, (_, index) => 2 * index + 1);
        const retainedVersions = [1, 32_769, 65_535];
        const removedVersions = Array.from({ length: 1_001 }, (_, index) => 2 * (index + 1));
        const acceptanceWithoutRevision = 2_004;
        const head = 65_536;
        const content = Buffer.from('retained bytes');
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { id: artifactId } = await db.artifact.create({
            data: {
                accountId: owner.id,
                id: randomUUID(),
                bodyVersion: head,
                dataEncryptionKey: content,
                header: content,
                body: content,
            },
        });
        const historicalVersions = [...retainedVersions, ...removedVersions];
        await db.artifactRevision.createMany({
            data: historicalVersions.map(bodyVersion => ({ artifactId, bodyVersion, body: content })),
        });
        const actorId = randomUUID();
        await db.artifactRevisionAcceptance.createMany({
            data: [...historicalVersions, acceptanceWithoutRevision, head].map(bodyVersion => ({
                artifactId, bodyVersion, acceptedBy: owner.id, actorKind: 'session', actorId,
            })),
        });

        const result = await inTx(tx => deleteArtifactRevisionsOutsideKeepSetInTx(tx, artifactId, head, keep));

        expect(result).toEqual({ count: removedVersions.length });
        const where = { artifactId };
        const select = { bodyVersion: true };
        const orderBy = { bodyVersion: 'asc' } as const;
        const revisions = await db.artifactRevision.findMany({ where, select, orderBy });
        const acceptances = await db.artifactRevisionAcceptance.findMany({
            where, select: { bodyVersion: true, actorKind: true, actorId: true }, orderBy,
        });
        expect(revisions.map(row => row.bodyVersion)).toEqual(retainedVersions);
        expect(acceptances).toEqual([...retainedVersions, head].map(bodyVersion => ({ bodyVersion, actorKind: 'session', actorId })));
    });
});
