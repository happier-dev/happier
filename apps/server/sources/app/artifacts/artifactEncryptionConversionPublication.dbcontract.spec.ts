import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER, computeContentPublicKeyFingerprint, encodePlainArtifactStoredContent,
    sealEncryptedDataKeyEnvelopeV1, sealSessionDataKeyBundleV0,
} from '@happier-dev/protocol';

import { db, initDbMysql, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { createDbMaintenanceClient, onDbClientQuery } from '@/storage/prisma';
import { inTx } from '@/storage/inTx';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { migrateArtifactAccountEncryptionInTx } from './artifactWriteService';

const postgresUrl = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
const mysqlUrl = process.env.HAPPIER_TEST_MYSQL_DATABASE_URL;
const provider = postgresUrl ? 'postgres' : mysqlUrl ? 'mysql' : 'sqlite';
let closeDatabase: (() => Promise<void>) | undefined;
beforeAll(async () => {
    const url = postgresUrl ?? mysqlUrl;
    if (url) {
        if (process.env.DATABASE_URL !== url) throw new Error('Use the disposable DB-contract harness');
        if (provider === 'mysql') await initDbMysql(); else initDbPostgres();
        closeDatabase = shutdownDbClient;
        await db.$connect();
    } else {
        const harness = await createLightSqliteHarness({ tempDirPrefix: 'artifact-conversion-publication-', initAuth: false });
        closeDatabase = () => harness.close();
    }
}, 180_000);
afterAll(async () => { await closeDatabase?.(); });

it('publishes one batched Artifact change for all unprepared recipients during Account conversion', async () => {
    const createAccount = (encryptionMode: 'plain' | 'e2ee') =>
        db.account.create({ data: { encryptionMode, ...createSignedAccountContentBinding() } });
    const [owner, prepared, editor, viewer, plainViewer, outsider] = await Promise.all([
        createAccount('plain'), createAccount('e2ee'), createAccount('e2ee'),
        createAccount('e2ee'), createAccount('plain'), createAccount('e2ee'),
    ]);
    const header = { title: 'Shared note' };
    const body = { body: 'Shared text' };
    const artifact = await db.artifact.create({ data: {
        id: randomUUID(), accountId: owner.id, headerVersion: 1, bodyVersion: 1,
        header: Buffer.from(encodePlainArtifactStoredContent(header), 'base64'),
        body: Buffer.from(encodePlainArtifactStoredContent(body), 'base64'),
        dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'),
    } });
    const unprepared = [editor, viewer, plainViewer];
    await db.artifactGrant.createMany({ data: [prepared, ...unprepared].map(recipient => ({
        artifactId: artifact.id, principalKind: 'account', accountId: recipient.id,
        accessLevel: recipient.id === editor.id ? 'edit' : 'view', createdByAccountId: owner.id,
    })) });

    const dataKey = tweetnacl.randomBytes(32);
    const wrap = (publicKey: Uint8Array) => Buffer.from(sealEncryptedDataKeyEnvelopeV1({
        purpose: 'artifact',
        suite: 'legacy',
        dataKey, recipientPublicKey: publicKey, randomBytes: tweetnacl.randomBytes,
    })).toString('base64');
    const replacementHeader = Buffer.from(await sealSessionDataKeyBundleV0(header, dataKey)).toString('base64');
    const replacementBody = Buffer.from(await sealSessionDataKeyBundleV0(body, dataKey)).toString('base64');
    const publications: string[] = [];
    const client = await createDbMaintenanceClient(provider, undefined, { log: [{ emit: 'event', level: 'query' }] });
    onDbClientQuery(client, ({ query, params }) => {
        if (/\bINSERT(?: IGNORE)? INTO (?:["`][^"`]+["`]\.)?["`]AccountChange["`]/i.test(query)) publications.push(params);
    });
    const originalTransaction = db.$transaction;
    try {
        db.$transaction = client.$transaction.bind(client);
        await inTx(async tx => {
            const result = await migrateArtifactAccountEncryptionInTx({
                tx, accountId: owner.id, fromMode: 'plain', toMode: 'e2ee',
                directive: { action: 'migrate', items: [{
                    artifactId: artifact.id, expectedHeaderVersion: 1, expectedBodyVersion: 1,
                    expectedDataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    header: replacementHeader, body: replacementBody, dataEncryptionKey: wrap(owner.contentPublicKey!),
                    revisions: [], blobs: [],
                    recipientKeyEnvelopes: [prepared, outsider].map(recipient => ({
                        recipientAccountId: recipient.id,
                        encryptedDataKey: wrap(recipient.contentPublicKey!),
                        recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(recipient.contentPublicKey!),
                    })),
                }] },
            });
            expect(result).toEqual({ status: 'applied' });
            await tx.account.update({ where: { id: owner.id }, data: { encryptionMode: 'e2ee' } });
        });
    } finally {
        db.$transaction = originalTransaction;
        await client.$disconnect();
    }

    const changes = await db.accountChange.findMany({
        where: { kind: 'artifact', entityId: artifact.id }, select: { accountId: true, cursor: true, artifactId: true },
    });
    const recipients = [owner, prepared, ...unprepared];
    expect(changes).toHaveLength(recipients.length);
    expect(changes).toEqual(expect.arrayContaining(recipients.map(recipient => ({
        accountId: recipient.id, cursor: recipient.seq + 1, artifactId: artifact.id,
    }))));
    expect(await db.artifactKeyEnvelope.findMany({
        where: { artifactId: artifact.id }, select: { recipientAccountId: true },
    })).toEqual([{ recipientAccountId: prepared.id }]);

    const unpreparedPublications = publications.filter(params => unprepared.some(recipient => params.includes(recipient.id)));
    expect({ forUnpreparedRecipients: unpreparedPublications.length, forAllAccounts: publications.length })
        .toEqual({ forUnpreparedRecipients: 1, forAllAccounts: 3 });
});
