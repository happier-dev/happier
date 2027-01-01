import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, sealSessionDataKeyBundleV0 } from '@happier-dev/protocol';
import { projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

import { sealEnrolledRecipientKey } from '@/app/deployments/deploymentAccountRecipient.testkit';
import { readAccountPqModeConversionBindingInTx, readCurrentAccountPqBindingInTx } from '@/app/encryption/accountContentKeyAdmission';
import { db } from '@/storage/db';
import { createDbMaintenanceClient, onDbClientQuery } from '@/storage/prisma';
import { inTx } from '@/storage/inTx';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';

import { migrateArtifactAccountEncryptionInTx } from './artifactWriteService';

const provider = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL ? 'postgres' : process.env.HAPPIER_TEST_MYSQL_DATABASE_URL ? 'mysql' : 'sqlite';
let database: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => { database = await createDatabaseIntegrationHarness({ tempDirPrefix: 'artifact-conversion-publication-', initEncrypt: true }); }, 180_000);
afterAll(async () => { await database?.close(); });

it('publishes one batched Artifact change for all unprepared recipients during Account conversion', async () => {
    const createAccount = (encryptionMode: 'plain' | 'e2ee') =>
        db.account.create({ data: { encryptionMode, ...createSignedAccountContentBinding() } });
    const [{ accountId: ownerId }, { accountId: preparedId }, outsider] =
        [await createRotatedE2eeAccount(), await createRotatedE2eeAccount(), await createRotatedE2eeAccount()];
    const proof = await inTx(tx => readCurrentAccountPqBindingInTx(tx, ownerId));
    if (!proof) throw new Error('Missing current owner binding');
    const owner = await db.account.update({ where: { id: ownerId }, data: { encryptionMode: 'plain' } });
    const target = await inTx(tx => readAccountPqModeConversionBindingInTx(tx, ownerId, proof.proof));
    if (!target) throw new Error('Missing conversion recipient');
    const targetRecipient = projectVerifiedOtherResourceRecipientV1(target.binding);
    const prepared = await db.account.findUniqueOrThrow({ where: { id: preparedId } });
    // Nobody can seal a key for these yet: two never enrolled a current key, one is unencrypted.
    const [editor, viewer, plainViewer] = await Promise.all([createAccount('e2ee'), createAccount('e2ee'), createAccount('plain')]);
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
    const ownerKey = await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient: targetRecipient },
        purpose: 'artifact', dataKey, randomBytes: tweetnacl.randomBytes });
    const preparedKey = await sealEnrolledRecipientKey(prepared.id, dataKey, 'artifact');
    const outsiderKey = await sealEnrolledRecipientKey(outsider.accountId, dataKey, 'artifact');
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
            const convert = (recipientKeyEnvelopes: (typeof preparedKey)[]) => migrateArtifactAccountEncryptionInTx({
                tx, accountId: owner.id, fromMode: 'plain', toMode: 'e2ee', targetRecipient,
                directive: { action: 'migrate', items: [{
                    artifactId: artifact.id, expectedHeaderVersion: 1, expectedBodyVersion: 1,
                    expectedDataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    header: replacementHeader, body: replacementBody, dataEncryptionKey: ownerKey.encryptedDataKey,
                    revisions: [], blobs: [],
                    recipientKeyEnvelopes,
                }] },
            });
            // A key for somebody without access stops the whole conversion.
            expect(await convert([preparedKey, outsiderKey])).toMatchObject({ status: 'migration_incomplete' });
            expect(await convert([preparedKey])).toEqual({ status: 'applied' });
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
