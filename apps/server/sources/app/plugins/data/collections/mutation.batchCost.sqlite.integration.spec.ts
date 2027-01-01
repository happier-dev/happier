import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { AccountPqCurrentBindingProofSchema } from '@happier-dev/protocol/crypto/accountPqCurrentBinding';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION, signAccountContentKeyBindingV1 } from '@happier-dev/protocol';
import { projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { PLUGIN_COLLECTION_GET_HTTP_PATH_V1, PluginCollectionGetResultV1Schema, openPluginCollectionPrivatePayloadV1, sealPluginCollectionPrivatePayloadV1, type PluginCollectionMutationOperationV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';

import { readPluginsFeatureEnv } from '@/app/features/catalog/readFeatureEnv';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { pluginDataRoutes } from '@/app/api/routes/plugins/data/pluginDataRoutes';
import { createSignedAccountContentBinding, createWaitingComputerFixture, enrollE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import {
    materializePluginCollectionContractsFromManifestTx,
    preparePluginCollectionWritableContractsTx,
    readMaterializedPluginCollectionContract,
} from './contracts';
import {
    mutatePluginCollection,
    mutatePluginCollectionInTx,
    preparePluginCollectionDerivedStateForPromotionInTx,
} from './mutation';
import { listSharedCollectionResources } from './sharingResourceService';
import { backfillPluginCollectionUsageTotalsInTx } from './usageTotals';

const authentication = createPresentUserSessionAccessAuthentication();

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe('Plugin collection batch mutation & promotion SQL cost contracts (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-plugin-mutation-batch-cost-',
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);

    afterEach(async () => {
        await db.pluginCollectionKeyEnvelope.deleteMany();
        await db.pluginCollectionIndexEntry.deleteMany();
        await db.pluginCollectionIndexState.deleteMany();
        await db.pluginCollectionProjection.deleteMany();
        await db.pluginCollectionRelation.deleteMany();
        await db.pluginCollectionRow.deleteMany();
        await db.pluginCollectionAbsenceEpoch.deleteMany();
        await db.pluginCollectionContract.deleteMany();
        await db.accountPluginRelease.deleteMany();
        await db.accountPluginIntent.deleteMany();
        await db.accountChange.deleteMany();
        await db.machine.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    async function seedCollection(options: Readonly<{ indexCount?: number }> = {}) {
        const indexCount = options.indexCount ?? 2;
        const pluginId = `example.mutation.cost.${randomUUID().slice(0, 8)}`;
        const fieldProperties: Record<string, object> = {
            id: { type: 'string', maxLength: 64 },
            body: { type: 'string', maxLength: 256 },
            status: { type: 'string', enum: ['open', 'closed'] },
            score: { type: 'number' },
        };
        const serverReadable = ['id', 'status', 'score'];
        const indexes: Array<{ id: string; fields: Array<{ field: string; direction: 'asc' | 'desc' }> }> = [
            { id: 'by-status', fields: [{ field: 'status', direction: 'asc' }] },
            { id: 'by-score', fields: [{ field: 'score', direction: 'desc' }] },
        ];
        for (let i = 2; i < indexCount; i += 1) {
            const fieldName = `tag${i}`;
            fieldProperties[fieldName] = { type: 'string', maxLength: 64 };
            serverReadable.push(fieldName);
            indexes.push({ id: `by-${fieldName}`, fields: [{ field: fieldName, direction: 'asc' }] });
        }
        const manifest = {
            schemaVersion: 2,
            id: pluginId,
            version: '1.0.0',
            displayName: 'Mutation batch cost',
            engines: { happier: '^1.0.0' },
            runtime: { apiVersion: 1 },
            contributes: {
                accountCollections: [{
                    id: 'items',
                    schemaVersion: 1,
                    rowIdField: 'id',
                    schema: {
                        type: 'object',
                        properties: fieldProperties,
                        required: ['id', 'body', 'status', 'score'],
                        additionalProperties: false,
                    },
                    serverReadable,
                    indexes,
                }],
            },
        };
        const refs = await inTx((tx) => materializePluginCollectionContractsFromManifestTx({ tx, manifest }));
        const contractRef = refs[0]!;
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', seq: 0 },
            select: { id: true },
        });
        await db.accountPluginIntent.create({
            data: {
                accountId: account.id,
                pluginId,
                desiredVersion: '1.0.0',
                enabled: true,
                offlineUiHosting: 'disabled',
                writableCollections: [...refs],
            },
        });
        await db.accountPluginRelease.create({
            data: {
                accountId: account.id,
                pluginId,
                version: '1.0.0',
                archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                normalizedManifest: manifest,
                collectionContracts: [...refs],
                uiSlots: [],
            },
        });
        await inTx(async (tx) => {
            await preparePluginCollectionWritableContractsTx({ tx, accountId: account.id, pluginId, contracts: refs });
            await backfillPluginCollectionUsageTotalsInTx({ tx, accountId: account.id });
        });
        const contractRow = await db.pluginCollectionContract.findFirstOrThrow({
            where: { pluginId, collectionId: 'items' },
        });
        return {
            accountId: account.id,
            pluginId,
            contractRef,
            contractRow,
            mutate: (operations: PluginCollectionMutationOperationV1[]) => mutatePluginCollection({
                accountId: account.id,
                authentication,
                request: {
                    pluginId,
                    collectionId: 'items',
                    writerContext: {
                        schemaVersion: contractRef.schemaVersion,
                        contractDigest: contractRef.contractDigest,
                    },
                    operations,
                },
            }),
        };
    }

    it.each(['not enrolled', 'one computer waits for the new key'] as const)('creates a protected first row only together with its current owner envelope (%s)', async (account) => {
        const { accountId, pluginId, contractRef, mutate } = await seedCollection();
        const recoverySecret = tweetnacl.randomBytes(32);
        const recipient = tweetnacl.box.keyPair();
        await db.account.update({ where: { id: accountId }, data: { encryptionMode: 'e2ee',
            ...createSignedAccountContentBinding(recipient.publicKey, tweetnacl.sign.keyPair.fromSeed(recoverySecret)) } });
        if (account !== 'not enrolled') {
            await createWaitingComputerFixture(accountId);
            await enrollE2eeFixtureAccount(accountId, recoverySecret);
        }
        const rowDataKey = randomBytes(32);
        const payload = { body: 'Private scheduled delivery' };
        const content = { t: 'encrypted', k: 'collection', c: sealPluginCollectionPrivatePayloadV1({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: { type: 'dataKey', machineKey: rowDataKey }, payload, randomBytes,
        }) } as const;
        const operation = { kind: 'put', rowId: 'private-item', expectedRevision: 'absent', expectedAbsenceEpoch: 0,
            content, projection: { id: 'private-item', status: 'open', score: 0 } } as const;
        await expect(mutate([operation])).rejects.toMatchObject({ code: 'collection_content_mode_mismatch' });
        expect(await db.pluginCollectionRow.count({ where: { accountId, rowId: operation.rowId } })).toBe(0);

        const create = { accountId, authentication, deployment: readPluginsFeatureEnv(process.env).collectionLimits,
            request: { pluginId, collectionId: 'items', writerContext: {
                schemaVersion: contractRef.schemaVersion, contractDigest: contractRef.contractDigest,
            }, operations: [operation] }, firstWriteResourceDataKey: rowDataKey };
        expect(await inTx(tx => mutatePluginCollectionInTx({ tx, ...create }))).toMatchObject({ status: 'updated' });
        const row = await db.pluginCollectionRow.findFirstOrThrow({
            where: { accountId, rowId: operation.rowId }, include: { keyEnvelopes: true },
        });
        expect(row.contentEnvelope).toEqual(content);
        expect(row.keyEnvelopes.map(wrap => wrap.recipientAccountId)).toEqual([accountId]);
        const opened = openEncryptedDataKeyEnvelopeV1({ envelope: row.keyEnvelopes[0]!.encryptedDataKey,
            recipientSecretKeyOrSeed: recipient.secretKey });
        expect(opened).toEqual(new Uint8Array(rowDataKey));
        expect(openPluginCollectionPrivatePayloadV1({ material: { type: 'dataKey', machineKey: opened! },
            ciphertext: content.c })).toEqual(payload);
    });

    it('serves the first protected Collection row to its current signed recipient', async () => {
        const { accountId, pluginId, contractRef } = await seedCollection();
        const owner = await createRotatedE2eeAccount({ existingAccountId: accountId, seed: 208 });
        const outsider = await createRotatedE2eeAccount({ seed: 209 });
        await db.account.update({ where: { id: accountId }, data: { accountScopedWriteV2At: new Date() } });
        const rowDataKey = randomBytes(32);
        const rowId = 'private-rotated-item';
        const payload = { body: 'Private scheduled delivery' };
        const content = { t: 'encrypted', k: 'collection', c: sealPluginCollectionPrivatePayloadV1({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            material: { type: 'dataKey', machineKey: rowDataKey }, payload, randomBytes,
        }) } as const;
        const created = await inTx(tx => mutatePluginCollectionInTx({
            tx, accountId, authentication, deployment: readPluginsFeatureEnv(process.env).collectionLimits,
            request: { pluginId, collectionId: 'items', writerContext: {
                schemaVersion: contractRef.schemaVersion, contractDigest: contractRef.contractDigest,
            }, operations: [{ kind: 'put', rowId, expectedRevision: 'absent', expectedAbsenceEpoch: 0,
                content, projection: { id: rowId, status: 'open', score: 0 } }] },
            firstWriteResourceDataKey: rowDataKey,
        }));
        expect(created).toMatchObject({ status: 'updated' });
        await withAuthenticatedTestApp(pluginDataRoutes, async app => {
            const read = (actorAccountId: string) => app.inject({ method: 'POST', url: PLUGIN_COLLECTION_GET_HTTP_PATH_V1,
                headers: { 'x-test-user-id': actorAccountId, 'x-happier-account-stored-content-protocol': String(ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION) },
                payload: { pluginId, collectionId: 'items', readerContext: contractRef, rowId } });
            const denied = await read(outsider.accountId);
            expect(denied.statusCode).toBe(404);
            const response = await read(owner.accountId);
            expect(response.statusCode, response.body).toBe(200);
            const get = PluginCollectionGetResultV1Schema.parse(response.json());
            expect(get.row?.encryptedDataKey).toEqual(expect.any(String));
            const opened = openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(get.row!.encryptedDataKey!),
                recipient: owner.currentRecipient, purpose: 'collection', kem: await loadXWingDraft11() });
            expect(opened).toEqual(new Uint8Array(rowDataKey));
            expect(openPluginCollectionPrivatePayloadV1({ material: { type: 'dataKey', machineKey: opened! },
                ciphertext: content.c })).toEqual(payload);
        });
    });

    it('names who still waits for a key to the owner only, not to somebody who may edit the row', async () => {
        const { accountId, pluginId, contractRef } = await seedCollection();
        await createRotatedE2eeAccount({ existingAccountId: accountId, seed: 214 });
        const editor = await createRotatedE2eeAccount({ seed: 215 });
        const waiting = await createRotatedE2eeAccount({ seed: 216 });
        await db.account.updateMany({ data: { accountScopedWriteV2At: new Date() } });
        const rowDataKey = randomBytes(32);
        const rowId = 'team-item';
        const created = await inTx(tx => mutatePluginCollectionInTx({
            tx, accountId, authentication, deployment: readPluginsFeatureEnv(process.env).collectionLimits,
            request: { pluginId, collectionId: 'items', writerContext: {
                schemaVersion: contractRef.schemaVersion, contractDigest: contractRef.contractDigest,
            }, operations: [{ kind: 'put', rowId, expectedRevision: 'absent', expectedAbsenceEpoch: 0,
                content: { t: 'encrypted', k: 'collection', c: sealPluginCollectionPrivatePayloadV1({ resourceDataKey: rowDataKey,
                    sealedFor: { ownerAccountId: accountId, pluginId, collectionId: 'items', rowId }, payload: { body: 'Team item' }, randomBytes }) },
                projection: { id: rowId, status: 'open', score: 0 } }] },
            firstWriteResourceDataKey: rowDataKey,
        }));
        expect(created).toMatchObject({ status: 'updated' });
        const row = await db.pluginCollectionRow.findFirstOrThrow({ where: { accountId, rowId } });
        const team = await db.team.create({ data: { name: 'Collection keys', memberships: { create: [
            { accountId, role: 'owner' }, { accountId: editor.accountId, role: 'member' }, { accountId: waiting.accountId, role: 'member' },
        ] } } });
        onTestFinished(async () => { await db.team.delete({ where: { id: team.id } }); });
        await db.pluginCollectionGrant.create({ data: { principalKind: 'team', teamId: team.id, rowDbId: row.id, accessLevel: 'edit', createdByAccountId: accountId } });
        const { pqRecoveryRotationProofV1 } = await db.account.findUniqueOrThrow({ where: { id: editor.accountId } });
        const ownCopy = await sealAccountRecipientDataKey({ purpose: 'collection', dataKey: rowDataKey, randomBytes, recipient: { kind: 'other',
            recipient: projectVerifiedOtherResourceRecipientV1(AccountPqCurrentBindingProofSchema.parse(pqRecoveryRotationProofV1).binding) } });
        await db.pluginCollectionKeyEnvelope.create({ data: { rowDbId: row.id, recipientAccountId: editor.accountId,
            recipientContentPublicKeyFingerprint: ownCopy.recipientContentPublicKeyFingerprint, encryptedDataKey: Buffer.from(decodeBase64(ownCopy.encryptedDataKey)) } });
        const page = (actorAccountId: string) => listSharedCollectionResources(actorAccountId, { pluginId, collectionId: 'items',
            readerContext: contractRef, sharedWithTeamId: team.id });
        expect(await page(accountId)).toMatchObject({ resources: [{ rowId, access: 'owner' }],
            recipientKeyCensuses: [{ rowId, recipients: [{ recipientAccountId: waiting.accountId }] }] });
        const edited = await page(editor.accountId);
        expect(edited).toMatchObject({ resources: [{ rowId, access: 'edit' }] });
        expect(edited.recipientKeyCensuses).toBeUndefined();
    });

    it('refuses predecessor Account-keyed Collection writes while keeping existing rows', async () => {
        const { accountId, mutate } = await seedCollection();
        const auth = tweetnacl.sign.keyPair();
        const recipient = tweetnacl.box.keyPair();
        await db.account.update({ where: { id: accountId }, data: {
            encryptionMode: 'e2ee', publicKey: Buffer.from(auth.publicKey).toString('hex'),
            contentPublicKey: Buffer.from(recipient.publicKey),
            contentPublicKeySig: Buffer.from(signAccountContentKeyBindingV1({
                contentPublicKey: recipient.publicKey, accountSigningSecretKey: auth.secretKey,
            })),
        } });
        const material = { type: 'dataKey' as const, machineKey: randomBytes(32), contentRoot: randomBytes(32) };
        const seal = (accountScopedWriteV2At: number | null, body: string) => ({
            t: 'encrypted' as const,
            c: sealPluginCollectionPrivatePayloadV1({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At }),
                material, payload: { body }, randomBytes,
            }),
        });
        const predecessor = seal(null, 'existing');
        const put = { kind: 'put', rowId: 'private-item', projection: { id: 'private-item', status: 'open', score: 0 } } as const;
        await expect(mutate([{ ...put, expectedRevision: 'absent', expectedAbsenceEpoch: 0, content: predecessor }]))
            .resolves.toMatchObject({ status: 'updated' });
        const switchedAt = new Date();
        await db.account.update({ where: { id: accountId }, data: { accountScopedWriteV2At: switchedAt } });
        await expect(mutate([{ ...put, expectedRevision: 1, content: seal(null, 'predecessor replacement') }]))
            .rejects.toMatchObject({ code: 'collection_content_mode_mismatch' });
        await expect(db.pluginCollectionRow.findFirstOrThrow({ where: { accountId, rowId: put.rowId } }))
            .resolves.toMatchObject({ revision: 1, contentEnvelope: predecessor });
        const current = seal(switchedAt.getTime(), 'current replacement');
        await expect(mutate([{ ...put, expectedRevision: 1, content: current }]))
            .resolves.toMatchObject({ status: 'updated' });
        await expect(db.pluginCollectionRow.findFirstOrThrow({ where: { accountId, rowId: put.rowId } }))
            .resolves.toMatchObject({ revision: 2, contentEnvelope: current });
    });

    it('batches 16 creates, 16 updates, and 16 deletes in O(1) row/projection/index writes instead of 5N statements', async () => {
        const { accountId, pluginId, mutate } = await seedCollection();
        const N = 16;

        // 1. Batch CREATE of 16 rows
        const createOps: PluginCollectionMutationOperationV1[] = Array.from({ length: N }, (_, i) => ({
            kind: 'put' as const,
            rowId: `item-${String(i).padStart(2, '0')}`,
            expectedRevision: 'absent' as const,
            expectedAbsenceEpoch: 0,
            content: { t: 'plain' as const, v: { body: `hello-${i}` } },
            projection: { id: `item-${String(i).padStart(2, '0')}`, status: 'open', score: i },
        }));
        const createTelemetry = await captureSqlTelemetry(() => mutate(createOps));
        expect(createTelemetry.result.status).toBe('updated');

        const createRowIns = countTableVerb(createTelemetry.summary!, 'INSERT', 'PluginCollectionRow');
        const createProjIns = countTableVerb(createTelemetry.summary!, 'INSERT', 'PluginCollectionProjection');
        const createIdxIns = countTableVerb(createTelemetry.summary!, 'INSERT', 'PluginCollectionIndexEntry');
        const createDiag = `create N=${N} rowIns=${createRowIns} projIns=${createProjIns} idxIns=${createIdxIns} totalSql=${createTelemetry.summary!.sqlCount}`;
        expect(createRowIns, createDiag).toBeLessThanOrEqual(2);
        expect(createProjIns, createDiag).toBeLessThanOrEqual(2);
        expect(createIdxIns, createDiag).toBeLessThanOrEqual(2);

        const createdRows = await db.pluginCollectionRow.findMany({
            where: { accountId, pluginId, collectionId: 'items', deletedAt: null },
            orderBy: { rowId: 'asc' },
        });
        expect(createdRows).toHaveLength(N);
        expect(createdRows[0]!.revision).toBe(1);
        expect(createdRows[0]!.contentEnvelope).toEqual({ t: 'plain', v: { body: 'hello-0' } });
        expect(await db.pluginCollectionProjection.count({ where: { accountId, pluginId } })).toBe(N * 3);
        expect(await db.pluginCollectionIndexEntry.count({ where: { rowId: { in: createdRows.map((r) => r.rowId) } } })).toBe(N * 2);

        // 2. Batch UPDATE of 16 rows
        const updateOps: PluginCollectionMutationOperationV1[] = Array.from({ length: N }, (_, i) => ({
            kind: 'put' as const,
            rowId: `item-${String(i).padStart(2, '0')}`,
            expectedRevision: 1,
            content: { t: 'plain' as const, v: { body: `updated-${i}` } },
            projection: { id: `item-${String(i).padStart(2, '0')}`, status: i % 2 === 0 ? 'closed' : 'open', score: 100 + i },
        }));
        const updateTelemetry = await captureSqlTelemetry(() => mutate(updateOps));
        expect(updateTelemetry.result.status).toBe('updated');

        const updRowUpd = countTableVerb(updateTelemetry.summary!, 'UPDATE', 'PluginCollectionRow');
        const updProjDel = countTableVerb(updateTelemetry.summary!, 'DELETE', 'PluginCollectionProjection');
        const updProjIns = countTableVerb(updateTelemetry.summary!, 'INSERT', 'PluginCollectionProjection');
        const updIdxDel = countTableVerb(updateTelemetry.summary!, 'DELETE', 'PluginCollectionIndexEntry');
        const updIdxIns = countTableVerb(updateTelemetry.summary!, 'INSERT', 'PluginCollectionIndexEntry');
        const updDiag = `update N=${N} rowUpd=${updRowUpd} projDel=${updProjDel} projIns=${updProjIns} idxDel=${updIdxDel} idxIns=${updIdxIns} totalSql=${updateTelemetry.summary!.sqlCount}`;
        expect(updRowUpd, updDiag).toBeLessThanOrEqual(2);
        expect(updProjDel, updDiag).toBeLessThanOrEqual(2);
        expect(updProjIns, updDiag).toBeLessThanOrEqual(2);
        expect(updIdxDel, updDiag).toBeLessThanOrEqual(2);
        expect(updIdxIns, updDiag).toBeLessThanOrEqual(2);

        const updatedRows = await db.pluginCollectionRow.findMany({
            where: { accountId, pluginId, collectionId: 'items', deletedAt: null },
            orderBy: { rowId: 'asc' },
        });
        expect(updatedRows).toHaveLength(N);
        expect(updatedRows[5]!.revision).toBe(2);
        expect(updatedRows[5]!.contentEnvelope).toEqual({ t: 'plain', v: { body: 'updated-5' } });
        const scoreProj = await db.pluginCollectionProjection.findFirstOrThrow({
            where: { rowDbId: updatedRows[5]!.id, fieldId: 'score' },
        });
        expect(scoreProj.typedEncodedValue).toBe('105');
        expect(scoreProj.rowRevision).toBe(2);

        // 3. Batch DELETE of 16 rows
        const deleteOps: PluginCollectionMutationOperationV1[] = Array.from({ length: N }, (_, i) => ({
            kind: 'delete' as const,
            rowId: `item-${String(i).padStart(2, '0')}`,
            expectedRevision: 2,
        }));
        const deleteTelemetry = await captureSqlTelemetry(() => mutate(deleteOps));
        expect(deleteTelemetry.result.status).toBe('updated');

        const delRowUpd = countTableVerb(deleteTelemetry.summary!, 'UPDATE', 'PluginCollectionRow');
        const delProjDel = countTableVerb(deleteTelemetry.summary!, 'DELETE', 'PluginCollectionProjection');
        const delIdxDel = countTableVerb(deleteTelemetry.summary!, 'DELETE', 'PluginCollectionIndexEntry');
        const delDiag = `delete N=${N} rowUpd=${delRowUpd} projDel=${delProjDel} idxDel=${delIdxDel} totalSql=${deleteTelemetry.summary!.sqlCount}`;
        expect(delRowUpd, delDiag).toBeLessThanOrEqual(2);
        expect(delProjDel, delDiag).toBeLessThanOrEqual(2);
        expect(delIdxDel, delDiag).toBeLessThanOrEqual(2);

        const tombstones = await db.pluginCollectionRow.findMany({
            where: { accountId, pluginId, collectionId: 'items' },
            orderBy: { rowId: 'asc' },
        });
        expect(tombstones).toHaveLength(N);
        expect(tombstones.every((r) => r.revision === 3 && r.deletedAt !== null && r.contentEnvelope === null)).toBe(true);
        expect(await db.pluginCollectionProjection.count({ where: { accountId, pluginId } })).toBe(0);
        expect(await db.pluginCollectionIndexEntry.count({ where: { rowId: { in: tombstones.map((r) => r.rowId) } } })).toBe(0);
    });

    it('batches preparePluginCollectionDerivedStateForPromotionInTx across 8 indexes in O(1) SQL statements', async () => {
        const { accountId, contractRow } = await seedCollection({ indexCount: 8 });
        const contract = readMaterializedPluginCollectionContract(contractRow);
        expect(contract.indexes).toHaveLength(8);

        const telemetry = await captureSqlTelemetry(() =>
            inTx((tx) => preparePluginCollectionDerivedStateForPromotionInTx({
                tx,
                accountId,
                encryptionMode: 'plain',
                contractId: contractRow.id,
                contract,
            })),
        );

        const stateSelects = countTableVerb(telemetry.summary!, 'SELECT', 'PluginCollectionIndexState');
        const stateUpdates = countTableVerb(telemetry.summary!, 'UPDATE', 'PluginCollectionIndexState');
        const entryDeletes = countTableVerb(telemetry.summary!, 'DELETE', 'PluginCollectionIndexEntry');
        const diag = `promotion indexes=8 stateSel=${stateSelects} stateUpd=${stateUpdates} entryDel=${entryDeletes} totalSql=${telemetry.summary!.sqlCount}`;
        expect(stateSelects, diag).toBeLessThanOrEqual(3);
        expect(stateUpdates, diag).toBeLessThanOrEqual(2);
        expect(entryDeletes, diag).toBeLessThanOrEqual(2);
        expect(telemetry.result.indexStates).toHaveLength(8);
        expect(telemetry.result.indexStates.every((s) => s.buildState === 'building' && s.indexedThroughRevision === null)).toBe(true);
    });
});
