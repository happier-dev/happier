import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { convertReleasedArtifactsToPlainInTx } from './artifactWriteService';

beforeEach(async () => {
    const testDatabase = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
    if (!testDatabase || process.env.DATABASE_URL !== testDatabase) throw new Error('Use the disposable PostgreSQL harness');
    vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
    vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST', 'none');
    initDbPostgres();
    await db.$connect();
});

afterEach(async () => {
    await shutdownDbClient();
    vi.unstubAllEnvs();
});

const writtenAt = new Date('2026-05-04T03:02:01.000Z');

/** Convert `count` released rows and one whose revision moved on after the owner read it. */
async function convertReleasedRows(count: number) {
    const binding = createSignedAccountContentBinding();
    const owner = await db.account.create({ data: { ...binding, encryptionMode: 'plain' } });
    const rows = Array.from({ length: count + 1 }, (_, index) => ({
        id: randomUUID(), accountId: owner.id, headerVersion: 1 + (index % 2), bodyVersion: 1, seq: 4, createdAt: writtenAt, updatedAt: writtenAt,
        header: randomBytes(96), body: randomBytes(512),
        dataEncryptionKey: sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy',
            dataKey: randomBytes(32), recipientPublicKey: binding.contentPublicKey, randomBytes }),
    }));
    await db.artifact.createMany({ data: rows });
    await db.discussion.createMany({ data: rows.map(({ id }) => ({ ownerAccountId: owner.id, createdByAccountId: owner.id, encryptionMode: 'e2ee',
        dataEncryptionKey: Uint8Array.of(1), artifactWrappedKey: Uint8Array.of(2), creationLocalId: randomUUID(), creationEqualityEvidenceV1: {},
        titleContent: {}, lastMessageAt: writtenAt, anchorArtifactId: id })) });
    const moved = await db.artifact.findUniqueOrThrow({ where: { id: rows[count]!.id } });
    const items = rows.map((row, index) => ({
        artifactId: row.id, expectedHeaderVersion: row.headerVersion, expectedBodyVersion: index === count ? 9 : row.bodyVersion,
        expectedDataEncryptionKey: Buffer.from(row.dataEncryptionKey).toString('base64'),
        header: encodePlainArtifactStoredContent({ v: 1, kind: 'prompt_doc.v2', title: `Prompt ${index}` }),
        body: encodePlainArtifactStoredContent({ body: `Body ${index}` }),
    }));
    const { result, summary } = await captureSqlTelemetry(() => inTx(tx => convertReleasedArtifactsToPlainInTx(tx, owner.id, items)));
    expect(result).toBe('applied');
    for (const [index, item] of items.slice(0, count).entries()) {
        const stored = await db.artifact.findUniqueOrThrow({ where: { id: item.artifactId } });
        expect(stored).toMatchObject({ headerVersion: rows[index]!.headerVersion + 1, bodyVersion: 2, seq: 5,
            kind: 'v1:prompt:prompt_doc.v2', createdAt: writtenAt, updatedAt: writtenAt });
        expect([stored.header, stored.body, stored.dataEncryptionKey].map(value => Buffer.from(value).toString('base64')))
            .toEqual([item.header, item.body, ARTIFACT_PLAIN_DATA_KEY_MARKER]);
    }
    expect(await db.artifact.findUniqueOrThrow({ where: { id: moved.id } })).toEqual(moved);
    // Comments lose the key copy that the converted Artifact's earlier key opened, and only those.
    expect(await db.discussion.findMany({ where: { ownerAccountId: owner.id, artifactWrappedKey: { not: null } }, select: { anchorArtifactId: true } }))
        .toEqual([{ anchorArtifactId: moved.id }]);
    return summary?.sqlCount;
}

it('stores released Artifacts in the Plain form with one PostgreSQL write, whatever their number', async () => {
    // The first conversion of a process also pays its one-time reads.
    await convertReleasedRows(2);
    const two = await convertReleasedRows(2);
    expect(two).toBeGreaterThan(0);
    expect(await convertReleasedRows(20)).toBe(two);
});
