import { injectJson } from "@/testkit/injectJson";
import type { InjectOptions } from 'fastify';
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { encodeBase64 } from 'privacy-kit';
import {
    ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION,
    PluginManifestV2Schema,
    sealPluginCollectionPrivatePayloadV1,
    signAccountContentKeyBindingV1,
} from '@happier-dev/protocol';
import { PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 } from '@happier-dev/protocol/plugins/data/collectionQueryWireV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1 as paths, PluginCollectionSharingListResponseV1Schema } from '@happier-dev/protocol/plugins/data/collectionSharingV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { createPluginCollectionSharingClientV1 } from '@happier-dev/protocol/plugins/data/collectionSharingClientV1';
import { normalizePluginAccountCollectionContractV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { createPluginAvailabilityOperations } from '@/app/plugins/availability/operations';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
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
    const signing = tweetnacl.sign.keyPair();
    const content = tweetnacl.box.keyPair();
    const account = await db.account.create({ data: {
        encryptionMode: mode,
        ...(mode === 'plain' ? { publicKey: null } : {
            publicKey: Buffer.from(signing.publicKey).toString('hex'),
            contentPublicKey: new Uint8Array(content.publicKey),
            contentPublicKeySig: new Uint8Array(signAccountContentKeyBindingV1({
                accountSigningSecretKey: signing.secretKey, contentPublicKey: content.publicKey,
            })),
        }),
    } });
    const token = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' });
    return { id: account.id, content, headers: {
        authorization: `Bearer ${token}`,
        'x-happier-account-stored-content-protocol': String(ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION),
    } };
}

describe('Collection sharing Team guests through authenticated routes', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-collection-team-guests-', initAuth: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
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

    it('promotes and opens Collection data for two rotated Accounts through the sharing client', async () => {
        const owner = await createRotatedE2eeAccount({ seed: 58 });
        const peer = await createRotatedE2eeAccount({ seed: 59 });
        await makeShareEligibleForTest(owner.accountId, [peer.accountId]);
        await createPluginAvailabilityOperations().claimCollectionWriters({ accountId: owner.accountId, input: { manifest } });
        const contract = normalizePluginAccountCollectionContractV1({ pluginId: manifest.id,
            contribution: manifest.contributes!.accountCollections![0]! });
        const writerContext = { schemaVersion: contract.schemaVersion, contractDigest: contract.contractDigest };
        const row = { id: randomUUID(), title: 'Visible title', privateNote: 'Collection private body' };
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
                writerContext, operations: [{ kind: 'put', rowId: row.id, expectedRevision: 'absent', expectedAbsenceEpoch: 0,
                    content: { t: 'encrypted', c: sealPluginCollectionPrivatePayloadV1({ writePolicy: policy, material,
                        payload: { privateNote: row.privateNote }, randomBytes }) }, projection: { title: row.title } }] });
            expect(created.statusCode, created.body).toBe(200);
            const isValid = (input: unknown): input is typeof row => input !== null && typeof input === 'object'
                && 'id' in input && typeof input.id === 'string' && 'title' in input && typeof input.title === 'string'
                && 'privateNote' in input && typeof input.privateNote === 'string';
            const client = async (account: typeof owner) => {
                const request = await makeRequest(account.accountId);
                return createPluginCollectionSharingClientV1<typeof row>({ accountId: account.accountId, contract,
                    isValidLogicalValue: isValid, parseStoredLogicalValue: input => isValid(input) ? input : null,
                    requireCurrent: () => {}, readHomeId: () => homeId,
                    request: async (url, body) => {
                        const result = await request(url, body);
                        return { status: result.statusCode, body: result.json() };
                    },
                    crypto: { accountMaterial: { type: 'contentRoot', contentRoot: account.rotatedRoot },
                        readWritePolicy: async () => policy, randomBytes, openKey: async encryptedDataKey => {
                            const envelope = decodeBase64(encryptedDataKey);
                            expect(openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed: account.retiredContent.secretKey })).toBeNull();
                            return openEncryptedDataKeyEnvelopeV1({ envelope, purpose: 'collection', recipient: account.currentRecipient, kem });
                        } },
                });
            };
            const ownerClient = await client(owner);
            expect(await ownerClient.setGrant(row.id, {
                principal: { kind: 'account', accountId: peer.accountId }, accessLevel: 'view', expectedRevision: 1,
            })).toEqual({ changed: true });
            expect(await ownerClient.get({ ownerAccountId: owner.accountId, rowId: row.id })).toMatchObject({ value: row });
            const peerClient = await client(peer);
            expect(await peerClient.get({ ownerAccountId: owner.accountId, rowId: row.id })).toMatchObject({ value: row });
        } finally { await app.close(); }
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
            const material = { type: 'legacy' as const, secret: randomBytes(32) };
            const dataKey = randomBytes(32);
            const content = mode === 'plain' ? { t: 'plain' as const, v: privatePayload }
                : { t: 'encrypted' as const, c: sealPluginCollectionPrivatePayloadV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material, payload: privatePayload, randomBytes }) };
            const resourceContent = mode === 'plain' ? content : { t: 'encrypted' as const, k: 'collection' as const,
                c: sealPluginCollectionPrivatePayloadV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: { type: 'dataKey', machineKey: dataKey },
                    payload: privatePayload, randomBytes }) };
            const wrap = (account: typeof owner) => ({ recipientAccountId: account.id,
                encryptedDataKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'collection', suite: 'legacy', dataKey,
                    recipientPublicKey: account.content.publicKey, randomBytes })),
                recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(account.content.publicKey) });
            const ownerWrap = wrap(owner), recipientWrap = wrap(recipient);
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
                    ...(mode === 'e2ee' ? { promotion: { expectedRevision: 1, content: resourceContent,
                        ownerKeyEnvelope: ownerWrap, recipientKeyEnvelopes: [recipientWrap] } } : {}),
                });
                expect(granted.statusCode, JSON.stringify(granted.json())).toBe(200);
                const revision = mode === 'e2ee' ? 2 : 1;
                const stored = await db.pluginCollectionRow.findFirstOrThrow({ where: { accountId: owner.id, rowId: address.rowId } });
                if (mode === 'e2ee') {
                    // A well-framed wrap with a genuine recipient binding must still require a grant.
                    expect.soft(await db.pluginCollectionKeyEnvelope.count({ where: {
                        rowDbId: stored.id, recipientAccountId: recipient.id,
                    } })).toBe(allowed ? 1 : 0);
                    const committed = await post(owner, paths.commitKeys, { ...address,
                        expectedDataEncryptionKey: ownerWrap.encryptedDataKey, recipientKeyEnvelopes: [recipientWrap] });
                    expect(committed.statusCode).toBe(200);
                    expect.soft(committed.json()).toEqual({ appliedRecipientAccountIds: allowed ? [recipient.id] : [],
                        skippedRecipientAccountIds: allowed ? [] : [recipient.id] });
                    expect.soft(await db.pluginCollectionKeyEnvelope.count({ where: {
                        rowDbId: stored.id, recipientAccountId: recipient.id,
                    } })).toBe(allowed ? 1 : 0);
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
