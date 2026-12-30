import { injectJson } from "@/testkit/injectJson";
import type { InjectOptions } from 'fastify';
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import {
    ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION,
    PluginManifestV2Schema,
    sealPluginCollectionPrivatePayloadV1,
} from '@happier-dev/protocol';
import { PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 } from '@happier-dev/protocol/plugins/data/collectionQueryWireV1';
import { prepareVerifiedOtherResourceRecipientEnvelopeV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { openEncryptedDataKeyEnvelopeV1, sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1 as paths, PluginCollectionSharingListResponseV1Schema } from '@happier-dev/protocol/plugins/data/collectionSharingV1';
import { createAccountKvCipher, openAccountKvJsonRow } from '@happier-dev/protocol/crypto/accountKvCipher';
import { buildItemSharesKvKeyV1, createItemShareStoreV1, ItemSharesV1Schema } from '@happier-dev/protocol/teams/itemShareRecordV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import * as accountMlDsa65 from '@happier-dev/protocol/crypto/accountMlDsa65';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { createPluginCollectionSharingClientV1, repairOwedPluginCollectionRecipientsV1 } from '@happier-dev/protocol/plugins/data/collectionSharingClientV1';
import { PluginAccountCollectionContributionV1Schema, normalizePluginAccountCollectionContractV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createItemShareRecordForTest } from '@/testkit/itemShareRecord';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { createPluginAvailabilityOperations } from '@/app/plugins/availability/operations';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { admitTeamMemberInTx } from '@/app/teams/memberships/membershipService';
import { addTeamGroupMemberForActorInTx } from '@/app/teams/groups/groupService';
import { DATABASE_CONNECTION_COLLECTION_ID_V1 } from '@happier-dev/database-protocol/v1';
import { DatabaseConnectionV1Schema, type DatabaseConnectionV1 } from '../../../../../../../../packages/plugins/database-workbench/src/connectionRecords';
import { PLUGIN_MANIFEST as databaseManifest } from '../../../../../../../../packages/plugins/database-workbench/src/manifest';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { kvRoutes } from '@/app/api/routes/kv/kvRoutes';
import { registerAccountProfileRoute } from '@/app/api/routes/account/registerAccountProfileRoute';
import { pluginDataRoutes } from './pluginDataRoutes';

const manifest = PluginManifestV2Schema.parse({
    schemaVersion: 2,
    id: 'example.guest-sharing',
    version: '1.0.0',
    displayName: 'Guest sharing fixture',
    engines: { happier: '^1.0.0' },
    runtime: { apiVersion: 1 },
    contributes: { accountCollections: [{
        id: 'tasks', schemaVersion: 1, rowIdField: 'id',
        schema: { type: 'object', properties: {
            id: { type: 'string', maxLength: 256 },
            title: { type: 'string', maxLength: 256 },
            privateNote: { type: 'string', maxLength: 256 },
        }, required: ['id', 'title', 'privateNote'], additionalProperties: false },
        serverReadable: ['title'], indexes: [{ id: 'by-title', fields: [{ field: 'title', direction: 'asc' }] }],
    }] },
});

async function createAccount(mode: 'plain' | 'e2ee') {
    const rotated = mode === 'e2ee' ? await createRotatedE2eeAccount() : null;
    const id = rotated?.accountId ?? (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
    const token = await createAccountTokenForTests(id, { kind: 'account', authority: 'present_user' });
    return { id, rotated, headers: {
        authorization: `Bearer ${token}`,
        'x-happier-account-stored-content-protocol': String(ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION),
    } };
}

describe('Collection sharing Team guests through authenticated routes', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-collection-team-guests-', initAuth: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_TEAMS__ENABLED: '1', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                HAPPIER_SQL_TELEMETRY: '1', HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1' } });
    }, 120_000);

    afterAll(async () => { await harness?.close(); });

    it('keyset-pages a declared prefix across owners through the existing Team admission', async () => {
        const [owner, otherOwner, member, outsider] = await Promise.all(Array.from({ length: 4 }, () => createAccount('plain')));
        const team = await db.team.create({ data: { name: 'Indexed shares' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner' },
            { teamId: team.id, accountId: otherOwner.id, role: 'admin' },
            { teamId: team.id, accountId: member.id, role: 'member' },
        ] });
        for (const writer of [owner, otherOwner]) {
            await createPluginAvailabilityOperations().claimCollectionWriters({ accountId: writer.id, input: { manifest } });
        }
        const contract = await db.pluginCollectionContract.findFirstOrThrow({ where: { pluginId: manifest.id, collectionId: 'tasks' } });
        const ref = { pluginId: manifest.id, collectionId: 'tasks', schemaVersion: contract.schemaVersion, contractDigest: contract.contractDigest };
        const identity = { pluginId: ref.pluginId, collectionId: ref.collectionId };
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        pluginDataRoutes(app);
        await app.ready();
        try {
            const post = (actor: typeof owner, url: string, payload: InjectOptions["payload"]) =>
                app.inject({ method: 'POST', url, headers: actor.headers, payload });
            const seed = async (writer: typeof owner, rowId: string, title: string, share: boolean) => {
                const created = await post(writer, '/v1/plugins/data/mutate', {
                    ...identity, writerContext: { schemaVersion: ref.schemaVersion, contractDigest: ref.contractDigest },
                    operations: [{ kind: 'put', rowId, expectedRevision: 'absent', expectedAbsenceEpoch: 0,
                        content: { t: 'plain', v: { privateNote: 'Protected note' } }, projection: { title } }],
                });
                expect(created.statusCode, created.body).toBe(200);
                if (share) {
                    const grant = await post(writer, paths.setGrant, {
                        ...identity, ownerAccountId: writer.id, rowId, principal: { kind: 'team', teamId: team.id },
                        accessLevel: 'view', expectedRevision: 1,
                    });
                    expect(grant.statusCode, grant.body).toBe(200);
                }
            };
            await seed(owner, 'same', 'Match', true);
            await seed(otherOwner, 'same', 'Match', true);
            await seed(owner, 'private', 'Match', false);
            await seed(owner, 'outside', 'Other', true);

            const query = { indexId: 'by-title', prefix: ['Match'], order: 'asc', limit: 1 } as const;
            const own = await post(owner, '/v1/plugins/data/query', { ...identity, readerContext: ref, ...query, limit: 10 });
            expect(own.statusCode, own.body).toBe(200);
            expect(own.json().rows.map((row: { rowId: string }) => row.rowId)).toEqual(['private', 'same']);

            const read = async (actor: typeof owner, cursor?: string, sharedWithTeamId?: string) => {
                const result = await post(actor, paths.sharedWithMe, {
                    ...identity, readerContext: ref, query: { index: query.indexId, prefix: query.prefix, order: query.order, limit: query.limit, cursor }, sharedWithTeamId,
                });
                expect(result.statusCode, result.body).toBe(200);
                return PluginCollectionSharingListResponseV1Schema.parse(result.json());
            };
            const first = await read(member);
            expect(first.resources).toHaveLength(1);
            expect(first.nextCursor).toEqual(expect.any(String));
            const second = await read(member, first.nextCursor!);
            expect(second.resources).toHaveLength(1);
            expect(second.nextCursor).toBeNull();
            expect([...first.resources, ...second.resources].map(row => [row.ownerAccountId, row.rowId]).sort())
                .toEqual([[owner.id, 'same'], [otherOwner.id, 'same']].sort());
            expect((await read(member, undefined, team.id)).resources).toHaveLength(1);
            expect(await read(outsider)).toEqual({ resources: [], nextCursor: null });

            const readRecent = async (actor: typeof owner) => {
                const response = await post(actor, paths.sharedWithMe, {
                    ...identity, readerContext: ref,
                    query: { index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'desc', limit: 1 },
                });
                expect(response.statusCode, response.body).toBe(200);
                return PluginCollectionSharingListResponseV1Schema.parse(response.json());
            };
            const memberSeq = (await db.account.findUniqueOrThrow({ where: { id: member.id }, select: { seq: true } })).seq;
            const outsiderSeq = (await db.account.findUniqueOrThrow({ where: { id: outsider.id }, select: { seq: true } })).seq;
            expect(await readRecent(member)).toMatchObject({ changeCursor: memberSeq, resources: [expect.any(Object)] });
            expect(await readRecent(outsider)).toEqual({ changeCursor: outsiderSeq, resources: [], nextCursor: null });
        } finally { await app.close(); }
    });

    it('delivers owed Team keys on the owner\'s Team page, not an editor\'s, without separate recipient census requests', async () => {
        const owner = await createRotatedE2eeAccount({ seed: 58 });
        const peer = await createRotatedE2eeAccount({ seed: 59 });
        const later = await createRotatedE2eeAccount({ seed: 60 });
        const members = [owner.accountId, peer.accountId];
        for (let index = 0; index < 18; index++) {
            const member = await createRotatedE2eeAccount({ seed: 100 + index });
            members.push(member.accountId);
        }
        await makeShareEligibleForTest(owner.accountId, [peer.accountId]);
        const stableTeam = await db.team.create({ data: { name: 'Collection page Team' } });
        const changingTeam = await db.team.create({ data: { name: 'Collection Team with later member' } });
        await db.teamMembership.createMany({ data: [stableTeam.id, changingTeam.id].flatMap(teamId =>
            members.map(accountId => ({ teamId, accountId, role: accountId === owner.accountId ? 'owner' as const : 'member' as const }))) });
        await createPluginAvailabilityOperations().claimCollectionWriters({ accountId: owner.accountId, input: { manifest } });
        const contract = normalizePluginAccountCollectionContractV1({ pluginId: manifest.id,
            contribution: manifest.contributes!.accountCollections![0]! });
        const writerContext = { schemaVersion: contract.schemaVersion, contractDigest: contract.contractDigest };
        const pageRows = Array.from({ length: 21 }, (_, index) => ({
            id: `page-${index}`, title: index === 20 ? 'View only' : `Editor note ${index}`, privateNote: `Collection private body ${index}`,
        }));
        const row = pageRows[0]!;
        const viewRow = pageRows[20]!;
        const policy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 });
        const material = { type: 'contentRoot' as const, contentRoot: owner.rotatedRoot };
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        pluginDataRoutes(app);
        await app.ready();
        try {
            const kem = await loadXWingDraft11();
            const homeId = await getOrCreateServerIdentityId();
            const makeRequest = async (accountId: string) => {
                const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user' });
                return (url: string, payload: unknown) => injectJson(app, { method: 'POST', url, payload,
                    headers: { authorization: `Bearer ${token}`,
                        'x-happier-account-stored-content-protocol': String(ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION) } });
            };
            const ownerRequest = await makeRequest(owner.accountId);
            const created = await ownerRequest('/v1/plugins/data/mutate', { pluginId: contract.pluginId, collectionId: contract.collectionId,
                writerContext, operations: pageRows.map(item => ({ kind: 'put', rowId: item.id, expectedRevision: 'absent', expectedAbsenceEpoch: 0,
                    content: { t: 'encrypted', c: sealPluginCollectionPrivatePayloadV1({ writePolicy: policy, material,
                        payload: { privateNote: item.privateNote }, randomBytes }) }, projection: { title: item.title } })) });
            expect(created.statusCode).toBe(200);
            const isValid = (input: unknown): input is typeof row => input !== null && typeof input === 'object'
                && 'id' in input && typeof input.id === 'string' && 'title' in input && typeof input.title === 'string'
                && 'privateNote' in input && typeof input.privateNote === 'string';
            const observed: { url: string; status: number; bytes: number; owedRows: number; sqlCount: number; envelopeReads: number; txCount: number }[] = [];
            let failNextRepair = false;
            const client = async (account: typeof owner) => {
                const request = await makeRequest(account.accountId);
                const shareRecord = createItemShareRecordForTest('collection');
                return createPluginCollectionSharingClientV1<typeof row>({ accountId: account.accountId, accountMode: 'e2ee', contract,
                    openShareRecord: async () => shareRecord,
                    isValidLogicalValue: isValid, parseStoredLogicalValue: input => isValid(input) ? input : null,
                    requireCurrent: () => {}, readHomeId: () => homeId,
                    request: async (url, body) => {
                        if (url === paths.commitKeys && failNextRepair) {
                            failNextRepair = false;
                            observed.push({ url, status: 503, bytes: 0, owedRows: 0, sqlCount: 0, envelopeReads: 0, txCount: 0 });
                            return { status: 503, body: {} };
                        }
                        const { result, summary } = await captureSqlTelemetry(() => request(url, body));
                        const envelopeReads = (summary?.sqlFingerprints ?? [])
                            .filter(statement => statement.verb === 'SELECT' && statement.table === 'PluginCollectionKeyEnvelope')
                            .reduce((count, statement) => count + statement.count, 0);
                        const payload: unknown = result.json();
                        const owedRows = url === paths.sharedWithMe && payload !== null && typeof payload === 'object'
                            && 'recipientKeyCensuses' in payload && Array.isArray(payload.recipientKeyCensuses)
                            ? payload.recipientKeyCensuses.length : 0;
                        observed.push({ url, status: result.statusCode, bytes: Buffer.byteLength(result.body), owedRows,
                            sqlCount: summary?.sqlCount ?? 0, envelopeReads, txCount: summary?.txCount ?? 0 });
                        return { status: result.statusCode, body: payload };
                    },
                    crypto: { accountMaterial: { type: 'contentRoot', contentRoot: account.rotatedRoot },
                        readWritePolicy: async () => policy, randomBytes,
                        sealOwnDataKey: dataKey => encodeBase64(sealOwnResourceDataKeyEnvelopeV1({
                            purpose: 'collection', dataKey, contentRoot: account.rotatedRoot, randomBytes,
                        })),
                        readOwnXWingPublicKey: async () => account.currentRecipient.publicKey, openKey: async encryptedDataKey => {
                            const envelope = decodeBase64(encryptedDataKey);
                            expect(openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed: account.retiredContent.secretKey })).toBeNull();
                            const self = envelope[0] === ENCRYPTED_DATA_KEY_SELF_TAG;
                            const dataKey = self
                                ? openEncryptedDataKeyEnvelopeV1({ envelope, purpose: 'collection', contentRoot: account.rotatedRoot })
                                : openEncryptedDataKeyEnvelopeV1({ envelope, purpose: 'collection', recipient: account.currentRecipient, kem });
                            return dataKey ? { dataKey, ...(self ? { authoredBy: 'account' as const } : {}) } : null;
                        } },
                });
            };
            const ownerClient = await client(owner);
            for (const [index, item] of pageRows.entries()) {
                expect(await ownerClient.setGrant(item.id, {
                    principal: item === viewRow ? { kind: 'account', accountId: peer.accountId }
                        : { kind: 'team', teamId: index === 0 ? changingTeam.id : stableTeam.id },
                    accessLevel: item === viewRow ? 'view' : 'edit', expectedRevision: 1,
                })).toEqual({ changed: true, revision: 2 });
            }
            // The first item is also on the page of the Team that doesn't change.
            expect(await ownerClient.setGrant(row.id, { principal: { kind: 'team', teamId: stableTeam.id }, accessLevel: 'edit', expectedRevision: 2 }))
                .toMatchObject({ changed: true });
            const peerClient = await client(peer);
            const target = { ownerAccountId: owner.accountId, rowId: row.id };
            const viewTarget = { ownerAccountId: owner.accountId, rowId: viewRow.id };
            await expect(ownerClient.get(target)).resolves.toMatchObject({ value: row });
            await expect(peerClient.get(viewTarget)).resolves.toMatchObject({ access: 'view', value: viewRow });
            observed.length = 0;
            await expect(peerClient.sharedWithMe({ query: { index: 'by-title', order: 'asc', prefix: [viewRow.title] } }))
                .resolves.toMatchObject({ rows: [{ value: viewRow, access: 'view' }] });
            expect(observed.map(call => call.url)).toEqual([paths.sharedWithMe]);
            expect(observed.map(call => call.owedRows)).toEqual([0]);
            observed.length = 0;
            await expect(peerClient.sharedIdentities({ sharedWithTeamId: stableTeam.id }))
                .resolves.toMatchObject({ rows: [], identities: expect.arrayContaining([expect.objectContaining({ ownerAccountId: owner.accountId })]) });
            expect(observed.map(call => call.url)).toEqual([paths.sharedWithMe]);
            expect(observed.map(call => call.owedRows)).toEqual([0]);

            const readPage = async (phase: string, commits: number, status: number, reader: 'owner' | 'editor' = 'owner') => {
                observed.length = 0;
                const verification = vi.spyOn(accountMlDsa65, 'verifyAccountMlDsa65');
                const { page, verificationCount, distinctVerificationKeys } = await (async () => {
                    try {
                        const page = await (reader === 'owner' ? ownerClient.sharedWithMe({ sharedWithTeamId: stableTeam.id }) : peerClient.sharedWithMe());
                        const keys = new Set(verification.mock.calls.map(([, , key]) => Buffer.from(key).toString('hex')));
                        return { page, verificationCount: verification.mock.calls.length, distinctVerificationKeys: keys.size };
                    } finally {
                        verification.mockRestore();
                    }
                })();
                expect(page.rows.map(item => item.value).sort((a, b) => a.id.localeCompare(b.id)))
                    .toEqual(pageRows.filter(item => reader === 'editor' || item !== viewRow).sort((a, b) => a.id.localeCompare(b.id)));
                expect(observed.filter(call => call.url === paths.commitKeys).map(call => call.status)).toEqual(commits ? [status] : []);
                expect(observed.filter(call => call.url !== paths.commitKeys).every(call => call.status === 200)).toBe(true);
                const requests = {
                    list: observed.filter(call => call.url === paths.sharedWithMe).length,
                    census: observed.filter(call => call.url === paths.census).length,
                    commits: observed.filter(call => call.url === paths.commitKeys).length,
                    owedRows: observed.reduce((count, call) => count + call.owedRows, 0),
                };
                const reads = observed.filter(call => call.url !== paths.commitKeys);
                const sql = reads.reduce((total, call) => ({
                    bytes: total.bytes + call.bytes, sqlCount: total.sqlCount + call.sqlCount,
                    txCount: total.txCount + call.txCount, envelopeReads: total.envelopeReads + call.envelopeReads,
                }), { bytes: 0, sqlCount: 0, txCount: 0, envelopeReads: 0 });
                expect(sql.sqlCount).toBeGreaterThan(0);
                console.info(JSON.stringify({ phase, rows: page.rows.length, teamRecipients: members.length,
                    verificationCount, distinctVerificationKeys, ...requests, ...sql }));
                expect.soft(requests).toEqual({ list: 1, census: 0, commits, owedRows: commits });
            };

            await readPage('unchanged', 0, 200);
            const laterClient = await client(later);
            await db.teamMembership.create({ data: { teamId: changingTeam.id, accountId: later.accountId, role: 'member' } });
            await expect(laterClient.get(target)).rejects.toMatchObject({ code: 'collection_content_unavailable' });
            await readPage('an editor delivers nothing', 0, 200, 'editor');
            await expect(laterClient.get(target)).rejects.toMatchObject({ code: 'collection_content_unavailable' });
            failNextRepair = true;
            await readPage('failed repair still returns page', 1, 503);
            await expect(laterClient.get(target)).rejects.toMatchObject({ code: 'collection_content_unavailable' });
            await readPage('one newly owed envelope', 1, 200);
            await expect(laterClient.get(target)).resolves.toMatchObject({ value: row });
            await readPage('unchanged after delivery', 0, 200);
        } finally { await app.close(); }
    }, 120_000);

    it('returns the readable Team connection and names the one shared before its encrypted member joined', async () => {
        const [owner, member] = await Promise.all([createAccount('e2ee'), createAccount('e2ee')]);
        const team = await db.team.create({ data: { name: 'Database connections Team' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const contribution = databaseManifest.contributes?.accountCollections?.find(item => item.id === DATABASE_CONNECTION_COLLECTION_ID_V1);
        if (!contribution) throw new Error('Expected the Database Workbench connection collection');
        const contract = normalizePluginAccountCollectionContractV1({ pluginId: databaseManifest.id,
            contribution: PluginAccountCollectionContributionV1Schema.parse(contribution) });
        const ref = { pluginId: contract.pluginId, collectionId: contract.collectionId,
            schemaVersion: contract.schemaVersion, contractDigest: contract.contractDigest };
        await createPluginAvailabilityOperations().claimCollectionWriters({ accountId: owner.id, input: { manifest: databaseManifest } });
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        pluginDataRoutes(app);
        kvRoutes(app);
        registerAccountProfileRoute(app);
        await app.ready();
        try {
            const homeId = await getOrCreateServerIdentityId();
            const kem = await loadXWingDraft11();
            const policy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 });
            const post = (account: typeof owner, url: string, payload: unknown) =>
                injectJson(app, { method: 'POST', url, payload, headers: account.headers });
            const ownerRequests: string[] = [];
            let failRowRead = false;
            let failWithdrawalBeforeHome = false;
            let beforeWithdrawal: (() => Promise<void>) | undefined;
            let afterWithdrawal: (() => Promise<void>) | undefined;
            const failingRowId = '00-failing';
            const shareKey = buildItemSharesKvKeyV1('collection');
            const shareRecordPath = `/v1/kv/${encodeURIComponent(shareKey)}`;
            const client = (account: typeof owner) => {
                if (!account.rotated) throw new Error('Expected encrypted Account material');
                const { rotatedRoot, currentRecipient } = account.rotated;
                const cipher = createAccountKvCipher({
                    mode: 'e2ee', material: { type: 'contentRoot', contentRoot: rotatedRoot }, writePolicy: policy, randomBytes,
                    dataKeyCipher: () => { throw new Error('Rotated Account KV uses current content frames'); },
                });
                const readRecord = async () => {
                    if (account.id === owner.id) ownerRequests.push(shareRecordPath);
                    const reply = await injectJson(app, { method: 'GET', url: shareRecordPath, headers: account.headers });
                    if (reply.statusCode === 404) return { value: null, version: -1 };
                    expect(reply.statusCode).toBe(200);
                    return openAccountKvJsonRow({ row: reply.json(), cipher, requireCurrent: () => {} });
                };
                const store = createItemShareStoreV1('collection', {
                    read: readRecord,
                    compareAndSet: async (value, version) => {
                        const reply = await post(account, '/v1/kv', { mutations: [{ key: shareKey, version, value: await cipher.seal(value) }] });
                        if (reply.statusCode === 409) return { success: false, ...await readRecord() };
                        expect(reply.statusCode, reply.body).toBe(200);
                        return { success: true, version: reply.json().results[0].version };
                    },
                });
                return createPluginCollectionSharingClientV1<DatabaseConnectionV1>({
                    accountId: account.id, accountMode: 'e2ee', contract,
                    openShareRecord: async () => ({ mode: 'e2ee', accountId: account.id, store }),
                    isValidLogicalValue: (input): input is DatabaseConnectionV1 => DatabaseConnectionV1Schema.safeParse(input).success,
                    parseStoredLogicalValue: input => {
                        const parsed = DatabaseConnectionV1Schema.safeParse(input);
                        return parsed.success ? parsed.data : null;
                    },
                    requireCurrent: () => {}, readHomeId: () => homeId,
                    request: async (url, body) => {
                        if (account.id === owner.id) {
                            ownerRequests.push(url);
                            if (failWithdrawalBeforeHome && url === paths.revokeTeamGrants) return { status: 503, body: {} };
                            if (failRowRead && url === paths.get && typeof body === 'object' && body !== null
                                && 'rowId' in body && body.rowId === failingRowId) throw new Error('row response dropped');
                        }
                        if (url === paths.revokeTeamGrants) await beforeWithdrawal?.();
                        const response = await post(account, url, body);
                        if (url === paths.revokeTeamGrants && response.statusCode === 200) await afterWithdrawal?.();
                        return { status: response.statusCode, body: response.json() };
                    },
                    crypto: {
                        accountMaterial: { type: 'contentRoot', contentRoot: rotatedRoot },
                        readWritePolicy: async () => policy, randomBytes,
                        sealOwnDataKey: dataKey => encodeBase64(sealOwnResourceDataKeyEnvelopeV1({
                            purpose: 'collection', dataKey, contentRoot: rotatedRoot, randomBytes,
                        })),
                        readOwnXWingPublicKey: async () => currentRecipient.publicKey,
                        openKey: async encryptedDataKey => {
                            const envelope = decodeBase64(encryptedDataKey);
                            const self = envelope[0] === ENCRYPTED_DATA_KEY_SELF_TAG;
                            const dataKey = self
                                ? openEncryptedDataKeyEnvelopeV1({ envelope, purpose: 'collection', contentRoot: rotatedRoot })
                                : openEncryptedDataKeyEnvelopeV1({ envelope, purpose: 'collection', recipient: currentRecipient, kem });
                            return dataKey ? { dataKey, ...(self ? { authoredBy: 'account' as const } : {}) } : null;
                        },
                    },
                });
            };
            const ownerClient = client(owner);
            const share = async (connectionId: string, principal: PrincipalRefV1 = { kind: 'team', teamId: team.id }) => {
                const created = await post(owner, '/v1/plugins/data/mutate', {
                    pluginId: ref.pluginId, collectionId: ref.collectionId,
                    writerContext: { schemaVersion: ref.schemaVersion, contractDigest: ref.contractDigest },
                    operations: [{ kind: 'put', rowId: connectionId, expectedRevision: 'absent', expectedAbsenceEpoch: 0,
                        projection: { connectionId, ownerAccountId: owner.id, projectKey: connectionId },
                        content: { t: 'encrypted', c: sealPluginCollectionPrivatePayloadV1({
                            writePolicy: policy, material: { type: 'contentRoot', contentRoot: owner.rotated!.rotatedRoot },
                            payload: { label: connectionId, engine: 'postgresql', placement: 'machine', agentAccess: 'none',
                                savedSecretRef: 'personal:edit-login', teamReadSecretRef: 'shared:read-only-login' }, randomBytes,
                        }) },
                    }],
                });
                expect(created.statusCode, created.body).toBe(200);
                expect(await ownerClient.setGrant(connectionId, {
                    principal, accessLevel: 'view', expectedRevision: 1,
                })).toMatchObject({ changed: true });
            };
            await share('shared-before-join');
            const profileCandidates = async (account: typeof owner) => {
                const response = await injectJson(app, { method: 'GET', url: '/v1/account/profile?includeRepairCandidates=1', headers: account.headers });
                expect(response.statusCode).toBe(200);
                return response.json().repairCandidates;
            };
            expect(await profileCandidates(owner)).toMatchObject({ collections: true });
            expect(await profileCandidates(member)).toMatchObject({ collections: false });
            // The same sweep the App uses reads Home's owed work and the sealed Account share record.
            const wake = async (account: typeof owner, collection = ownerClient) => {
                await repairOwedPluginCollectionRecipientsV1({
                    accountId: account.id,
                    readOwed: async () => {
                        if (account.id === owner.id) ownerRequests.push(paths.owed);
                        const response = await injectJson(app, { method: 'GET', url: paths.owed, headers: account.headers });
                        expect(response.statusCode, response.body).toBe(200);
                        if (account.id !== owner.id) expect(response.json()).toEqual({ items: [] });
                        return response.json();
                    },
                    repair: async (_ref, items) => collection.repairOwedRecipients(items),
                });
            };

            const joined = await inTx(tx => admitTeamMemberInTx(tx, {
                teamId: team.id, accountId: member.id, role: 'member', historyAccess: 'all_existing',
            }));
            expect(joined).toMatchObject({ ok: true, outcome: 'added' });
            await share('shared-after-join');

            const memberClient = client(member);
            const selectedTeam = { sharedWithTeamId: team.id, query: { index: 'by-project-owner', prefix: [], order: 'asc' } } as const;
            const before = { ownerAccountId: owner.id, rowId: 'shared-before-join' };
            const after = { ownerAccountId: owner.id, rowId: 'shared-after-join' };
            await expect(memberClient.get(after)).resolves.toMatchObject({ value: { connectionId: after.rowId } });
            await expect(memberClient.sharedWithMe({ ...selectedTeam, query: { ...selectedTeam.query, prefix: [after.rowId] } }))
                .resolves.toMatchObject({ rows: [after] });
            await expect(memberClient.sharedIdentities(selectedTeam)).resolves.toMatchObject({
                identities: [after, before],
            });
            await expect(memberClient.get(before)).rejects.toMatchObject({ code: 'collection_content_unavailable' });
            await expect(memberClient.sharedWithMe(selectedTeam)).resolves.toMatchObject({ rows: [after], identities: [before] });

            const unrecordedTeam = await db.team.create({ data: { name: 'Team absent from the share record' } });
            await db.teamMembership.create({ data: { teamId: unrecordedTeam.id, accountId: owner.id, role: 'owner' } });
            const group = await db.teamGroup.create({ data: { teamId: team.id, name: 'Group named in the share record' } });
            await share(failingRowId, { kind: 'group', teamId: team.id, groupId: group.id });
            await share('shared-unrecorded', { kind: 'team', teamId: unrecordedTeam.id });
            const unrecordedRow = await db.pluginCollectionRow.findFirstOrThrow({
                where: { accountId: owner.id, rowId: 'shared-unrecorded' }, select: { id: true },
            });
            // Simulate Home keeping a grant the owner never recorded for this row.
            await db.pluginCollectionGrant.create({ data: { rowDbId: unrecordedRow.id, principalKind: 'team',
                teamId: team.id, accessLevel: 'view', createdByAccountId: owner.id } });
            expect(await inTx(tx => addTeamGroupMemberForActorInTx(tx, {
                teamId: team.id, actorAccountId: owner.id, groupId: group.id, accountId: member.id,
                historyAccess: 'all_existing', authentication: { authenticationAuthority: 'present_user' },
            }))).toMatchObject({ ok: true, value: { status: 'added' } });
            // Drop this Team from the unrecorded row's Home audience, keeping the unrelated Home grant.
            await db.pluginCollectionGrant.delete({ where: { rowDbId_teamId: { rowDbId: unrecordedRow.id, teamId: unrecordedTeam.id } } });
            const failing = { ownerAccountId: owner.id, rowId: failingRowId };
            const unrecorded = { ownerAccountId: owner.id, rowId: 'shared-unrecorded' };
            const owed = await injectJson(app, { method: 'GET', url: paths.owed, headers: owner.headers });
            expect(owed.statusCode, owed.body).toBe(200);
            expect(owed.json().items).toEqual(expect.arrayContaining([expect.objectContaining({
                census: expect.objectContaining({ rowId: unrecorded.rowId,
                    recipients: expect.arrayContaining([expect.objectContaining({ recipientAccountId: member.id })]) }),
                rosters: [{ principal: { kind: 'team', teamId: team.id }, accountIds: [member.id] }],
            })]));
            ownerRequests.length = 0;
            await wake(member, memberClient);
            await expect(memberClient.get(before)).rejects.toMatchObject({ code: 'collection_content_unavailable' });
            failRowRead = true;
            await expect(wake(owner)).resolves.toBeUndefined();
            await expect(memberClient.get(before)).resolves.toMatchObject({ value: { connectionId: before.rowId } });
            await expect(memberClient.get(failing)).rejects.toMatchObject({ code: 'collection_content_unavailable' });
            await expect(memberClient.get(unrecorded)).rejects.toMatchObject({ code: 'collection_content_unavailable' });
            expect(ownerRequests).toEqual([paths.owed, shareRecordPath, paths.get, paths.get, paths.commitKeys]);
            failRowRead = false;
            await expect(wake(owner)).resolves.toBeUndefined();
            await expect(memberClient.get(failing)).resolves.toMatchObject({ value: { connectionId: failing.rowId } });
            await db.pluginCollectionGrant.delete({ where: { rowDbId_teamId: { rowDbId: unrecordedRow.id, teamId: team.id } } });
            ownerRequests.length = 0;
            await wake(owner);
            expect(ownerRequests).toEqual([paths.owed]);

            const recordHasTeam = async () => {
                const response = await injectJson(app, { method: 'GET', url: shareRecordPath, headers: owner.headers });
                const cipher = createAccountKvCipher({
                    mode: 'e2ee', material: { type: 'contentRoot', contentRoot: owner.rotated!.rotatedRoot }, writePolicy: policy, randomBytes,
                    dataKeyCipher: () => { throw new Error('Expected current content frames'); },
                });
                const { value } = await openAccountKvJsonRow({ row: response.json(), cipher, requireCurrent: () => {} });
                return ItemSharesV1Schema.parse(value).items.find(item =>
                    item.id === JSON.stringify([contract.pluginId, contract.collectionId, after.rowId]))?.audience.teamIds.includes(team.id) ?? false;
            };
            expect(await recordHasTeam()).toBe(true);
            const missingRowId = 'never-created-' + randomUUID();
            await expect(ownerClient.revokeTeamGrants([after.rowId, missingRowId])).rejects.toMatchObject({
                code: 'collection_unavailable', outcome: 'refused', details: { error: 'collection_unavailable' },
            });
            await expect(memberClient.get(after)).resolves.toMatchObject({ value: { connectionId: after.rowId } });
            expect.soft(await recordHasTeam(), 'a definite refusal restores the owner record').toBe(true);

            const otherTab = client(owner);
            const reShare = async () => {
                const current = await otherTab.get(after);
                await otherTab.setGrant(after.rowId, {
                    principal: { kind: 'team', teamId: team.id }, accessLevel: 'view', expectedRevision: current!.revision,
                });
                expect(await recordHasTeam()).toBe(true);
            };
            await reShare();
            failWithdrawalBeforeHome = true;
            await expect(ownerClient.revokeTeamGrants([after.rowId])).rejects.toMatchObject({ outcome: 'uncertain' });
            expect(await recordHasTeam()).toBe(false);
            await expect(memberClient.get(after)).resolves.toMatchObject({ value: { connectionId: after.rowId } });
            failWithdrawalBeforeHome = false;
            await expect(ownerClient.revokeTeamGrants([after.rowId])).resolves.toEqual({ changed: true });
            await expect(memberClient.get(after)).rejects.toMatchObject({ code: 'collection_unavailable' });
            await expect(ownerClient.revokeTeamGrants([after.rowId])).resolves.toEqual({ changed: false });

            await reShare();
            afterWithdrawal = async () => {
                await expect(memberClient.get(after)).rejects.toMatchObject({ code: 'collection_unavailable' });
                await reShare();
            };
            await expect(ownerClient.revokeTeamGrants([after.rowId])).resolves.toEqual({ changed: true });
            afterWithdrawal = undefined;
            await expect(memberClient.get(after)).resolves.toMatchObject({ value: { connectionId: after.rowId } });
            expect.soft(await recordHasTeam(), 'successful withdrawal settlement preserves the newer share').toBe(true);

            beforeWithdrawal = async () => {
                expect(await recordHasTeam()).toBe(false);
                await reShare();
                await expect(memberClient.get(after)).resolves.toMatchObject({ value: { connectionId: after.rowId } });
            };
            await expect(ownerClient.revokeTeamGrants([after.rowId])).resolves.toEqual({ changed: true });
            beforeWithdrawal = undefined;
            await expect(memberClient.get(after)).rejects.toMatchObject({ code: 'collection_unavailable' });
            await expect(ownerClient.revokeTeamGrants([after.rowId])).resolves.toEqual({ changed: false });
            expect(await recordHasTeam()).toBe(false);
        } finally { await app.close(); }
    });

    it('reopens the same granted Collection row after replacing the reader binding', async () => {
        const owner = await createAccount('e2ee');
        if (!owner.rotated) throw new Error('Expected the encrypted Collection owner');
        const ownerRoot = owner.rotated.rotatedRoot;
        const contract = normalizePluginAccountCollectionContractV1({ pluginId: manifest.id,
            contribution: manifest.contributes!.accountCollections![0]! });
        const writerContext = { schemaVersion: contract.schemaVersion, contractDigest: contract.contractDigest };
        const target = { ownerAccountId: owner.id, pluginId: contract.pluginId,
            collectionId: contract.collectionId, rowId: randomUUID() };
        const team = await db.team.create({ data: { name: 'Retained Collection access' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        await createPluginAvailabilityOperations().claimCollectionWriters({ accountId: owner.id, input: { manifest } });
        const privatePayload = { privateNote: 'Collection content survives reader replacement' };
        const dataKey = randomBytes(32);
        const content = { t: 'encrypted' as const, k: 'collection' as const,
            c: sealPluginCollectionPrivatePayloadV1({ resourceDataKey: dataKey, sealedFor: target, payload: privatePayload, randomBytes }) };
        const ref = { pluginId: contract.pluginId, collectionId: contract.collectionId, ...writerContext };
        const get = { ...target, readerContext: ref };
        const projection = { title: 'Retained row' };
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        pluginDataRoutes(app);
        await app.ready();
        try {
            const post = (headers: typeof owner.headers, url: string, payload: unknown) =>
                injectJson(app, { method: 'POST', url, headers, payload });
            const headersFor = async (accountId: string) => ({
                ...owner.headers, authorization: `Bearer ${await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user' })}`,
            });
            const created = await post(owner.headers, '/v1/plugins/data/mutate', {
                pluginId: contract.pluginId, collectionId: contract.collectionId, writerContext,
                operations: [{ kind: 'put', rowId: target.rowId, expectedRevision: 'absent', expectedAbsenceEpoch: 0, projection,
                    content: { t: 'encrypted', c: sealPluginCollectionPrivatePayloadV1({
                        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
                        material: { type: 'contentRoot', contentRoot: ownerRoot }, payload: privatePayload, randomBytes,
                    }) } }],
            });
            expect(created.statusCode).toBe(200);
            let outgoingEnvelope: string | undefined;
            const reader = await createRotatedE2eeAccount({ beforeRotation: async (accountId) => {
                await db.teamMembership.create({ data: { teamId: team.id, accountId, role: 'member' } });
                const recipients = await inReadSnapshot(tx => readCurrentAccountResourceRecipientsInTx(tx, [owner.id, accountId]));
                const kem = await loadXWingDraft11();
                const wrap = (id: string) => {
                    const current = recipients.get(id);
                    if (!current) throw new Error('Expected the verified current recipient');
                    return prepareVerifiedOtherResourceRecipientEnvelopeV1({ purpose: 'collection', recipient: current.recipient,
                        dataKey, kem, randomBytes });
                };
                const readerKeyEnvelope = wrap(accountId);
                const granted = await post(owner.headers, paths.setGrant, {
                    ...target, principal: { kind: 'team', teamId: team.id }, accessLevel: 'edit', expectedRevision: 1,
                    promotion: { expectedRevision: 1, content, ownerKeyEnvelope: wrap(owner.id),
                        recipientKeyEnvelopes: [readerKeyEnvelope] },
                });
                expect(granted.statusCode).toBe(200);
                const opened = await post(await headersFor(accountId), paths.get, get);
                expect(opened.statusCode).toBe(200);
                outgoingEnvelope = readerKeyEnvelope.encryptedDataKey;
                expect(opened.json().encryptedDataKey === outgoingEnvelope).toBe(true);
            } });
            const headers = await headersFor(reader.accountId);
            const outsider = await createAccount('e2ee');
            const outside = await post(outsider.headers, paths.get, get);
            expect(outside.statusCode).toBe(404);
            expect(outside.json()).toEqual({ error: 'collection_unavailable' });
            const edit = await post(headers, paths.put, { ...target, writerContext: ref, projection, content, expectedRevision: 2 });
            expect(edit.statusCode).toBe(200);
            expect(edit.json()).toMatchObject({ access: 'edit', row: { revision: 3, projection } });
            const opened = await post(headers, paths.get, get);
            expect.soft(opened.statusCode).toBe(200);
            if (opened.statusCode === 200) {
                expect(opened.json()).toMatchObject({ access: 'edit', row: { revision: 3, projection } });
                expect(opened.json().encryptedDataKey === outgoingEnvelope).toBe(true);
            }
            const listed = await post(headers, paths.sharedWithMe, {
                pluginId: contract.pluginId, collectionId: contract.collectionId, readerContext: ref,
            });
            expect.soft(listed.statusCode).toBe(200);
            if (listed.statusCode === 200) {
                const page = PluginCollectionSharingListResponseV1Schema.parse(listed.json());
                expect(page.recipientKeyCensuses ?? []).toEqual([]);
                const resource = page.resources[0];
                expect(resource?.rowId).toBe(target.rowId);
                expect(resource?.encryptedDataKey === outgoingEnvelope).toBe(true);
            }
        } finally {
            dataKey.fill(0);
            await app.close();
        }
    });

    for (const mode of ['plain', 'e2ee'] as const) {
        it.each([
            { role: 'guest', audience: 'team', allowed: false },
            { role: 'guest', audience: 'group', allowed: true },
            { role: 'member', audience: 'team', allowed: true },
        ] as const)(`${mode}: $role with a $audience grant has the intended read, edit and key access`, async ({ role, audience, allowed }) => {
            const owner = await createAccount(mode);
            const recipient = await createAccount(mode);
            const team = await db.team.create({ data: { name: 'Collection sharing Team' } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
            const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: recipient.id, role } });
            const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Editors') } });
            await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id,
                teamMembershipId: membership.id, nativeContribution: true } });
            await createPluginAvailabilityOperations().claimCollectionWriters({ accountId: owner.id, input: { manifest } });
            const contract = await db.pluginCollectionContract.findFirstOrThrow({
                where: { pluginId: manifest.id, collectionId: 'tasks' },
            });
            const ref = { pluginId: manifest.id, collectionId: 'tasks', schemaVersion: contract.schemaVersion,
                contractDigest: contract.contractDigest };
            const address = { ownerAccountId: owner.id, pluginId: ref.pluginId, collectionId: ref.collectionId, rowId: randomUUID() };
            const principal = audience === 'team' ? { kind: 'team', teamId: team.id }
                : { kind: 'group', teamId: team.id, groupId: group.id };
            const privatePayload = { privateNote: 'Owner private note' };
            const dataKey = randomBytes(32);
            const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 });
            const content = owner.rotated ? { t: 'encrypted' as const,
                c: sealPluginCollectionPrivatePayloadV1({ writePolicy, material: { type: 'contentRoot', contentRoot: owner.rotated.rotatedRoot },
                    payload: privatePayload, randomBytes }) } : { t: 'plain' as const, v: privatePayload };
            const resourceContent = mode === 'plain' ? content : { t: 'encrypted' as const, k: 'collection' as const,
                c: sealPluginCollectionPrivatePayloadV1({ resourceDataKey: dataKey, sealedFor: address,
                    payload: privatePayload, randomBytes }) };
            const peer = mode === 'e2ee' && allowed ? await createAccount(mode) : null;
            const currentRecipients = mode === 'e2ee' ? await inReadSnapshot(tx => readCurrentAccountResourceRecipientsInTx(tx,
                [owner.id, recipient.id, ...(peer ? [peer.id] : [])])) : null;
            const kem = currentRecipients ? await loadXWingDraft11() : null;
            const wrap = (id: string) => {
                const current = currentRecipients?.get(id);
                if (!current || !kem) throw new Error('Expected the fixture Account’s current recipient');
                return prepareVerifiedOtherResourceRecipientEnvelopeV1({ purpose: 'collection', recipient: current.recipient, dataKey, kem, randomBytes });
            };
            const promotion = currentRecipients ? { expectedRevision: 1, content: resourceContent,
                ownerKeyEnvelope: wrap(owner.id), recipientKeyEnvelopes: [wrap(recipient.id)] } : null;
            const app = createAuthenticatedTestApp({ authentication: 'real' });
            pluginDataRoutes(app);
            await app.ready();
            try {
                const post = (account: typeof owner, url: string, payload: InjectOptions["payload"]) => app.inject({
                    method: 'POST', url, headers: account.headers, payload,
                });
                const created = await post(owner, '/v1/plugins/data/mutate', { pluginId: ref.pluginId, collectionId: ref.collectionId,
                    writerContext: { schemaVersion: ref.schemaVersion, contractDigest: ref.contractDigest }, operations: [{
                        kind: 'put', rowId: address.rowId, expectedRevision: 'absent', expectedAbsenceEpoch: 0,
                        content, projection: { title: 'Original' },
                    }] });
                expect(created.statusCode, JSON.stringify(created.json())).toBe(200);
                const granted = await post(owner, paths.setGrant, { ...address, principal, accessLevel: 'edit', expectedRevision: 1,
                    ...(promotion ? { promotion } : {}),
                });
                expect(granted.statusCode, JSON.stringify(granted.json())).toBe(200);
                const revision = mode === 'e2ee' ? 2 : 1;
                const stored = await db.pluginCollectionRow.findFirstOrThrow({ where: { accountId: owner.id, rowId: address.rowId } });
                if (promotion) {
                    // A well-framed wrap with a genuine recipient binding must still require a grant.
                    expect.soft(await db.pluginCollectionKeyEnvelope.count({ where: {
                        rowDbId: stored.id, recipientAccountId: recipient.id,
                    } })).toBe(allowed ? 1 : 0);
                    const committed = await post(owner, paths.commitKeys, { ...address,
                        expectedDataEncryptionKey: promotion.ownerKeyEnvelope.encryptedDataKey, recipientKeyEnvelopes: promotion.recipientKeyEnvelopes });
                    expect(committed.statusCode).toBe(200);
                    expect.soft(committed.json()).toEqual({ appliedRecipientAccountIds: allowed ? [recipient.id] : [],
                        skippedRecipientAccountIds: allowed ? [] : [recipient.id] });
                    expect.soft(await db.pluginCollectionKeyEnvelope.count({ where: {
                        rowDbId: stored.id, recipientAccountId: recipient.id,
                    } })).toBe(allowed ? 1 : 0);
                    if (peer) {
                        await db.pluginCollectionGrant.create({ data: { rowDbId: stored.id, principalKind: 'account',
                            accountId: peer.id, accessLevel: 'view', createdByAccountId: owner.id } });
                        const commitPeer = async (actor: typeof owner) => (await post(actor, paths.commitKeys, { ...address,
                            expectedDataEncryptionKey: promotion.ownerKeyEnvelope.encryptedDataKey, recipientKeyEnvelopes: [wrap(peer.id)] })).json();
                        expect(await commitPeer(recipient)).toEqual({ appliedRecipientAccountIds: [peer.id], skippedRecipientAccountIds: [] });
                        expect.soft(await commitPeer(recipient)).toEqual({ appliedRecipientAccountIds: [], skippedRecipientAccountIds: [peer.id] });
                        expect(await commitPeer(owner)).toEqual({ appliedRecipientAccountIds: [peer.id], skippedRecipientAccountIds: [] });
                    }
                }
                const read = await post(recipient, paths.get, { ...address, readerContext: ref });
                expect.soft(read.statusCode).toBe(allowed ? 200 : 404);
                if (allowed) expect(read.json()).toMatchObject({ access: 'edit', row: { revision, projection: { title: 'Original' } } });
                else expect.soft(read.json().error).toBe('collection_unavailable');
                const listing = await post(recipient, paths.sharedWithMe, { pluginId: ref.pluginId,
                    collectionId: ref.collectionId, readerContext: ref });
                expect(listing.statusCode).toBe(200);
                expect.soft(listing.json().resources).toHaveLength(allowed ? 1 : 0);
                const edit = await post(recipient, paths.put, { ...address, writerContext: ref, expectedRevision: revision,
                    content: resourceContent, projection: { title: 'Recipient edit' } });
                expect.soft(edit.statusCode).toBe(allowed ? 200 : 404);
                if (allowed) expect(edit.json()).toMatchObject({ access: 'edit', row: { revision: revision + 1,
                    projection: { title: 'Recipient edit' } } });
                else expect.soft(edit.json().error).toBe('collection_unavailable');
                const after = await db.pluginCollectionRow.findUniqueOrThrow({ where: { id: stored.id },
                    include: { projections: true } });
                expect.soft(after.revision).toBe(allowed ? revision + 1 : revision);
                expect.soft(after.projections.find(field => field.fieldId === 'title')?.typedEncodedValue)
                    .toBe(JSON.stringify(allowed ? 'Recipient edit' : 'Original'));
            } finally { await app.close(); }
        });
    }
});
