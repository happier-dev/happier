import { projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { ArtifactPrivateRevisionMetadataV1Schema, recordArtifactVersionChecksV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { ArtifactAccessRecipientCensusResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { readAccountPqModeConversionBindingInTx, readCurrentAccountPqBindingInTx, readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as privacyKit from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import { ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveArtifactStoredKindV1, WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { openEncryptedDataKeyEnvelopeV1, sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, decodePlainArtifactStoredContent, sealSessionDataKeyBundleV0,
    sealEncryptedDataKeyEnvelopeV1, sealPublicShareDataKeyV1, openSessionDataKeyBundleV0, CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
    type AccountEncryptionMigrateArtifactsDirective } from '@happier-dev/protocol';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { migrateArtifactAccountEncryptionInTx, matchArtifactAccountEncryptionMigrationPostStateInTx } from './artifactWriteService';
import { readArtifactAccountEncryptionMigrationInventoryInTx } from './artifactAccountEncryptionMigrationInventory';
import { storePlainArtifactDbBytes } from './artifactStoredContent';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createEnrolledE2eeFixtureAccount, createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createDeferred } from '@/testkit/createDeferred';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { publicShareRoutes } from '@/app/api/routes/share/publicShareRoutes';
import { eventRouter } from '@/app/events/eventRouter';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

describe('Artifact private provenance (real SQLite and HTTP)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-artifact-provenance-', initEncrypt: true, initFiles: true, env: {
            HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test',
            HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN: 'preview.example.org',
            HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_RATE_LIMIT_CHECKER: '1',
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST: 'server_sealed',
            HAPPIER_SQL_TELEMETRY: '1',
            HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
        } });
    }, 180_000);
    afterAll(async () => { if (harness) await harness.close(); });
    afterEach(() => vi.restoreAllMocks());

    /** Seal as today's App does: to the exact current recipient the Home publishes for an enrolled Account. */
    async function currentRecipientSealer(accountId: string) {
        const recipient = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [accountId]))).get(accountId)?.recipient;
        if (!recipient) throw new Error('Missing current Account recipient');
        const seal = async (dataKey: Uint8Array, purpose: 'artifact' | 'artifact-provenance') => (await sealAccountRecipientDataKey({
            recipient: { kind: 'other', recipient }, purpose, dataKey, randomBytes: tweetnacl.randomBytes })).encryptedDataKey;
        return { seal, fingerprint: recipient.bindingFingerprint };
    }
    const sealLegacyArtifactKey = (dataKey: Uint8Array, recipientPublicKey: Uint8Array) => privacyKit.encodeBase64(new Uint8Array(
        sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey, recipientPublicKey, randomBytes: tweetnacl.randomBytes })));

    const selfTagged = (envelope: string) => {
        const bytes = privacyKit.decodeBase64(envelope);
        bytes[0] = ENCRYPTED_DATA_KEY_SELF_TAG;
        return privacyKit.encodeBase64(bytes);
    };

    it('reads additive persisted provenance through inventory and conversion without accepting it as new content', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        const metadata = (bodyVersion: number) => ({ v: 1, artifactId: id, bodyVersion,
            provenance: { savedBy: { kind: 'person', accountId: owner.id } } });
        const additive = encodePlainArtifactStoredContent({ ...metadata(1), future: true,
            provenance: { ...metadata(1).provenance, future: true } });
        const header = encodePlainArtifactStoredContent({ title: 'Stored transition' });
        const body = encodePlainArtifactStoredContent({ body: 'Stored body' });
        const key = privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER);
        const sealed = (value: string) => storePlainArtifactDbBytes({ accountId: owner.id, artifactId: id,
            field: 'provenance', content: privacyKit.decodeBase64(value) })!;
        await db.artifact.create({ data: { id, accountId: owner.id, header: privacyKit.decodeBase64(header),
            body: privacyKit.decodeBase64(body), dataEncryptionKey: key, provenance: sealed(additive),
            headerVersion: 1, bodyVersion: 1 } });
        const inventory = await inTx(tx => readArtifactAccountEncryptionMigrationInventoryInTx({ tx, accountId: owner.id, limit: 10 }));
        expect(inventory?.items).toMatchObject([{ id, provenance: additive, bodyVersion: 1 }]);
        const item = { artifactId: id, expectedHeaderVersion: 1, expectedBodyVersion: 1,
            expectedDataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, expectedProvenance: additive,
            expectedProvenanceDataEncryptionKey: null, header, body, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            provenance: encodePlainArtifactStoredContent(metadata(1)), provenanceDataEncryptionKey: null,
            revisions: [], recipientKeyEnvelopes: [], blobs: [] };
        const directive = { action: 'migrate', items: [item] } satisfies AccountEncryptionMigrateArtifactsDirective;
        const invalidDirective = { ...directive, items: [{ ...item,
            provenance: encodePlainArtifactStoredContent({ ...metadata(1), future: true }) }] };
        expect(await inTx(tx => migrateArtifactAccountEncryptionInTx({ tx, accountId: owner.id,
            fromMode: 'plain', toMode: 'plain', directive: invalidDirective }))).toEqual({ status: 'invalid_content' });
        expect(await inTx(tx => migrateArtifactAccountEncryptionInTx({ tx, accountId: owner.id,
            fromMode: 'plain', toMode: 'plain', directive: { ...directive, items: [{ ...item, provenance: encodePlainArtifactStoredContent(metadata(2)) }] },
        }))).toEqual({ status: 'invalid_content' });
        expect((await db.artifact.findUniqueOrThrow({ where: { id } })).bodyVersion).toBe(1);
        expect(await inTx(tx => migrateArtifactAccountEncryptionInTx({ tx, accountId: owner.id,
            fromMode: 'plain', toMode: 'plain', directive }))).toEqual({ status: 'applied' });
        expect(await inTx(tx => matchArtifactAccountEncryptionMigrationPostStateInTx({ tx, accountId: owner.id,
            toMode: 'plain', directive }))).toEqual({ status: 'matched' });
        const persisted = encodePlainArtifactStoredContent({ ...metadata(1), future: true });
        await db.artifact.update({ where: { id }, data: { provenance: sealed(persisted) } });
        expect(await inTx(tx => matchArtifactAccountEncryptionMigrationPostStateInTx({ tx, accountId: owner.id,
            toMode: 'plain', directive }))).toEqual({ status: 'mismatch' });
        expect(await inTx(tx => matchArtifactAccountEncryptionMigrationPostStateInTx({ tx, accountId: owner.id,
            toMode: 'plain', directive: { ...directive, items: [{ ...item, provenance: persisted }] } }))).toEqual({ status: 'matched' });
    });

    it('converts private head and retained metadata with independent transition keys and exact replay matching', async () => {
        const rotated = await createRotatedE2eeAccount({ seed: 32 });
        const proof = await inTx(tx => readCurrentAccountPqBindingInTx(tx, rotated.accountId));
        const owner = await db.account.update({ where: { id: rotated.accountId }, data: { encryptionMode: 'plain' } });
        const target = proof ? await inTx(tx => readAccountPqModeConversionBindingInTx(tx, owner.id, proof.proof)) : null;
        const targetRecipient = target ? projectVerifiedOtherResourceRecipientV1(target.binding) : undefined;
        if (!targetRecipient) throw new Error('Missing admitted target Account');
        const peer = await createRotatedE2eeAccount({ seed: 33 });
        const other = await createRotatedE2eeAccount({ seed: 34 });
        const recipientAccountIds = [peer.accountId, other.accountId];
        const recipients = await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, recipientAccountIds));
        const peerRecipient = recipients.get(peer.accountId)?.recipient;
        const otherRecipient = recipients.get(other.accountId)?.recipient;
        if (!peerRecipient || !otherRecipient) throw new Error('Missing admitted recipient Account');
        for (const accountId of recipientAccountIds) await makeShareEligibleForTest(owner.id, accountId);
        const id = crypto.randomUUID();
        const metadata = (bodyVersion: number) => ({ v: 1, artifactId: id, bodyVersion, provenance: { savedBy: { kind: 'person', accountId: owner.id } } });
        const plainHeader = encodePlainArtifactStoredContent({ title: 'Transition' });
        const plainBody1 = encodePlainArtifactStoredContent({ body: 'First' });
        const plainBody2 = encodePlainArtifactStoredContent({ body: 'Second' });
        const plainPrivate1 = encodePlainArtifactStoredContent(metadata(1));
        const plainPrivate2 = encodePlainArtifactStoredContent(metadata(2));
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const headers = { 'x-test-user-id': owner.id };
            expect((await app.inject({ method: 'POST', url: '/v1/artifacts', headers, payload: {
                id, header: plainHeader, body: plainBody1, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, provenance: plainPrivate1,
            } })).statusCode).toBe(200);
            expect((await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers, payload: {
                expectedBodyVersion: 1, body: plainBody2, provenance: plainPrivate2,
            } })).statusCode).toBe(200);
            for (const accountId of recipientAccountIds) {
                const granted = await app.inject({ method: 'PUT', url: `/v1/artifacts/${id}/access/grants`, headers,
                    payload: { artifactId: id, principal: { kind: 'account', accountId }, accessLevel: 'view' } });
                expect(granted.statusCode, granted.body).toBe(200);
            }
        });
        const contentKey = tweetnacl.randomBytes(32);
        const privateKey = tweetnacl.randomBytes(32);
        const seal = (recipient: typeof targetRecipient, dataKey: Uint8Array, purpose: 'artifact' | 'artifact-provenance') =>
            sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient }, purpose, dataKey, randomBytes: tweetnacl.randomBytes });
        const wrap = async (dataKey: Uint8Array, purpose: 'artifact' | 'artifact-provenance') =>
            (await seal(targetRecipient, dataKey, purpose)).encryptedDataKey;
        const peerEnvelope = { ...await seal(peerRecipient, contentKey, 'artifact'),
            encryptedProvenanceDataKey: (await seal(peerRecipient, privateKey, 'artifact-provenance')).encryptedDataKey };
        const otherEnvelope = { ...await seal(otherRecipient, contentKey, 'artifact'),
            encryptedProvenanceDataKey: (await seal(otherRecipient, privateKey, 'artifact-provenance')).encryptedDataKey };
        const encode = async (value: unknown, key: Uint8Array) => privacyKit.encodeBase64(new Uint8Array(await sealSessionDataKeyBundleV0(value, key)));
        const item = { artifactId: id, expectedHeaderVersion: 1, expectedBodyVersion: 2, expectedDataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            expectedProvenance: plainPrivate2, expectedProvenanceDataEncryptionKey: null,
            header: await encode({ title: 'Transition' }, contentKey), body: await encode({ body: 'Second' }, contentKey),
            dataEncryptionKey: await wrap(contentKey, 'artifact'), provenance: await encode(metadata(2), privateKey), provenanceDataEncryptionKey: await wrap(privateKey, 'artifact-provenance'),
            revisions: [{ bodyVersion: 1, expectedBody: plainBody1, body: await encode({ body: 'First' }, contentKey),
                expectedProvenance: plainPrivate1, provenance: await encode(metadata(1), privateKey) }],
            recipientKeyEnvelopes: [peerEnvelope, otherEnvelope], blobs: [] };
        const directive = { action: 'migrate', items: [item] } satisfies AccountEncryptionMigrateArtifactsDirective;
        const stale = { ...directive, items: [{ ...item, recipientKeyEnvelopes: [{ ...peerEnvelope,
            recipientContentPublicKeyFingerprint: targetRecipient.bindingFingerprint }, otherEnvelope] }] };
        expect(await inTx(tx => migrateArtifactAccountEncryptionInTx({ tx, accountId: owner.id,
            fromMode: 'plain', toMode: 'e2ee', directive: stale, targetRecipient }))).toEqual({ status: 'migration_incomplete' });
        expect(await db.artifactKeyEnvelope.count({ where: { artifactId: id } })).toBe(0);
        expect(await inTx(async tx => {
            const result = await migrateArtifactAccountEncryptionInTx({ tx, accountId: owner.id, fromMode: 'plain', toMode: 'e2ee', directive, targetRecipient });
            if (result.status === 'applied') await tx.account.update({ where: { id: owner.id }, data: { encryptionMode: 'e2ee' } });
            return result;
        })).toEqual({ status: 'applied' });
        expect(await inTx(tx => matchArtifactAccountEncryptionMigrationPostStateInTx({ tx, accountId: owner.id, toMode: 'e2ee', directive }))).toEqual({ status: 'matched' });
        const converted = await db.artifact.findUniqueOrThrow({ where: { id }, include: { revisions: true } });
        expect(converted).toMatchObject({ headerVersion: 2, bodyVersion: 2, bodyWrittenBy: owner.id });
        expect(converted.revisions.map(revision => revision.bodyVersion)).toEqual([1]);
        expect(await openSessionDataKeyBundleV0(new Uint8Array(converted.provenance!), privateKey))
            .toEqual({ status: 'authenticated', value: metadata(2) });
        expect(await openSessionDataKeyBundleV0(new Uint8Array(converted.revisions[0]!.provenance!), privateKey))
            .toEqual({ status: 'authenticated', value: metadata(1) });
        expect(privacyKit.encodeBase64(new Uint8Array(converted.provenanceDataEncryptionKey!))).toBe(item.provenanceDataEncryptionKey);
        const stored = await db.artifactKeyEnvelope.findUniqueOrThrow({ where: { artifactId_recipientAccountId: {
            artifactId: id, recipientAccountId: peerEnvelope.recipientAccountId,
        } } });
        expect(privacyKit.encodeBase64(stored.encryptedDataKey)).toBe(peerEnvelope.encryptedDataKey);
        expect(privacyKit.encodeBase64(stored.encryptedProvenanceDataKey!)).toBe(peerEnvelope.encryptedProvenanceDataKey);
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const url = `/v1/artifacts/${id}/access/recipients`;
            const { result, summary } = await captureSqlTelemetry(() => app.inject({ method: 'GET', url,
                headers: { 'x-test-user-id': peer.accountId } }));
            expect(result.statusCode, result.body).toBe(200);
            const census = ArtifactAccessRecipientCensusResponseV1Schema.parse(result.json());
            expect(census).toMatchObject({ artifactId: id, ownerAccountId: owner.id, access: 'view',
                callerDataEncryptionKey: peerEnvelope.encryptedDataKey,
                callerProvenanceDataEncryptionKey: peerEnvelope.encryptedProvenanceDataKey });
            expect(census.recipients).toHaveLength(3);
            expect(census.recipients).toEqual(expect.arrayContaining([
                expect.objectContaining({ recipientAccountId: owner.id, encryptedDataKey: item.dataEncryptionKey,
                    encryptedProvenanceDataKey: item.provenanceDataEncryptionKey }),
                ...[peerEnvelope, otherEnvelope].map(envelope => expect.objectContaining({
                    recipientAccountId: envelope.recipientAccountId, encryptedDataKey: envelope.encryptedDataKey,
                    encryptedProvenanceDataKey: envelope.encryptedProvenanceDataKey,
                })),
            ]));
            if (!summary?.sqlFingerprints) throw new Error('Expected request SQL telemetry');
            expect(summary.sqlFingerprints.filter(query => query.verb === 'SELECT' && query.table === 'ArtifactKeyEnvelope')
                .reduce((count, query) => count + query.count, 0)).toBe(1);
        });
        await db.artifactRevision.update({ where: { artifactId_bodyVersion: { artifactId: id, bodyVersion: 1 } }, data: { provenance: privacyKit.decodeBase64(item.provenance) } });
        expect(await inTx(tx => matchArtifactAccountEncryptionMigrationPostStateInTx({ tx, accountId: owner.id, toMode: 'e2ee', directive }))).toEqual({ status: 'mismatch' });
    });

    // The exact create a released 0.2 App sends for an encrypted Account that has not enrolled.
    it('creates an Artifact from a 0.2 App with a legacy key envelope on an unenrolled E2EE Account', async () => {
        vi.spyOn(eventRouter, 'emitUpdate').mockImplementation(() => {});
        const owner = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
        const contentKey = tweetnacl.randomBytes(32);
        const encode = async (value: unknown) => privacyKit.encodeBase64(new Uint8Array(await sealSessionDataKeyBundleV0(value, contentKey)));
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: { 'x-test-user-id': owner.id }, payload: {
                id: crypto.randomUUID(), header: await encode({ title: 'Legacy' }), body: await encode({ body: 'Legacy' }),
                dataEncryptionKey: sealLegacyArtifactKey(contentKey, owner.contentPublicKey!),
            } });
            expect(created.statusCode, created.body).toBe(200);
        });
    });

    it('keeps a 0.2 Artifact readable after its Account enrolls and rotates, and then refuses the 0.2 key format', async () => {
        vi.spyOn(eventRouter, 'emitUpdate').mockImplementation(() => {});
        const contentKey = tweetnacl.randomBytes(32);
        const encode = async (value: unknown) => privacyKit.encodeBase64(new Uint8Array(await sealSessionDataKeyBundleV0(value, contentKey)));
        const id = crypto.randomUUID();
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const create = async (accountId: string, artifactId: string,
                key: Readonly<{ dataEncryptionKey: string; expectedOwnerContentPublicKeyFingerprint?: string }>) => await app.inject({
                method: 'POST', url: '/v1/artifacts', headers: { 'x-test-user-id': accountId }, payload: {
                    id: artifactId, header: await encode({ title: 'Legacy' }), body: await encode({ body: 'Legacy' }), ...key,
                } });
            const readKey = async (accountId: string, content: tweetnacl.BoxKeyPair) => {
                const read = await app.inject({ method: 'GET', url: `/v1/artifacts/${id}`, headers: { 'x-test-user-id': accountId } });
                expect(read.statusCode, read.body).toBe(200);
                return openEncryptedDataKeyEnvelopeV1({ envelope: privacyKit.decodeBase64(read.json().dataEncryptionKey),
                    recipientSecretKeyOrSeed: content.secretKey });
            };
            let content!: tweetnacl.BoxKeyPair;
            const { accountId, retiredContent } = await createRotatedE2eeAccount({
                beforeEnrollment: async (ownerId, retainedContent) => {
                    content = retainedContent;
                    const legacyKey = sealLegacyArtifactKey(contentKey, content.publicKey);
                    // Only the exact 0.2 format: no newer key format, and no claim about a current recipient.
                    for (const key of [{ dataEncryptionKey: selfTagged(legacyKey) },
                        { dataEncryptionKey: legacyKey, expectedOwnerContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(content.publicKey) }]) {
                        expect((await create(ownerId, crypto.randomUUID(), key)).statusCode).toBe(400);
                    }
                    const created = await create(ownerId, id, { dataEncryptionKey: legacyKey });
                    expect(created.statusCode, created.body).toBe(200);
                },
                beforeRotation: async ownerId => {
                    const refused = await create(ownerId, crypto.randomUUID(), { dataEncryptionKey: sealLegacyArtifactKey(contentKey, content.publicKey) });
                    expect(refused.statusCode, refused.body).toBe(400);
                    expect(await readKey(ownerId, content)).toEqual(contentKey);
                },
            });
            expect(await readKey(accountId, retiredContent)).toEqual(contentKey);
            const refused = await create(accountId, crypto.randomUUID(), { dataEncryptionKey: sealLegacyArtifactKey(contentKey, content.publicKey) });
            expect(refused.statusCode, refused.body).toBe(400);
        });
    });

    it.each(['view', 'admin'] as const)('projects plain personal version details for a %s reader', async accessLevel => {
        // Socket delivery is the network boundary. The addressed events are built by the real write path.
        const events = vi.spyOn(eventRouter, 'emitUpdate').mockImplementation(() => {});
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        const url = `/v1/artifacts/${id}`;
        const details = (bodyVersion: number) => ({
            v: 1, artifactId: id, bodyVersion,
            provenance: {
                savedBy: { kind: 'agent', accountId: owner.id, sessionId: `writer-${bodyVersion}` },
                skillCreator: { kind: 'agent', accountId: owner.id, sessionId: 'creator' },
                source: { machineId: `machine-${bodyVersion}`, path: `src/${bodyVersion}.md`, sha: 'a'.repeat(64),
                    ...(bodyVersion === 1 ? { rootPath: '/private/workspace' } : { sessionId: 'source-session', runId: 'source-run' }) },
                ...(bodyVersion === 2 ? { restoredFromBodyVersion: 1 } : {}),
            },
        });
        const expected = (bodyVersion: number) => accessLevel === 'admin' ? details(bodyVersion) : ({
            v: 1, artifactId: id, bodyVersion,
            provenance: {
                savedBy: { kind: 'agent', accountId: owner.id },
                skillCreator: { kind: 'agent', accountId: owner.id },
                ...(bodyVersion === 2 ? { restoredFromBodyVersion: 1 } : {}),
            },
        });
        const ownerHeaders = { 'x-test-user-id': owner.id };
        const readerHeaders = { 'x-test-user-id': reader.id };
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: ownerHeaders, payload: {
                id, header: encodePlainArtifactStoredContent({ kind: 'text', title: 'Result' }),
                body: encodePlainArtifactStoredContent({ body: 'First' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                provenance: encodePlainArtifactStoredContent(details(1)),
            } });
            expect(created.statusCode, created.body).toBe(200);
            await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: id, accountId: reader.id, accessLevel,
                createdByAccountId: owner.id } });
            const updated = await app.inject({ method: 'POST', url, headers: ownerHeaders, payload: {
                body: encodePlainArtifactStoredContent({ body: 'Second' }), expectedBodyVersion: 1,
                provenance: encodePlainArtifactStoredContent(details(2)),
            } });
            expect(updated.statusCode, updated.body).toBe(200);
            const head = await app.inject({ method: 'GET', url, headers: readerHeaders });
            expect(head.statusCode, head.body).toBe(200);
            expect(decodePlainArtifactStoredContent(head.json().provenance)).toEqual(expected(2));
            const list = await app.inject({ method: 'GET', url: '/v1/artifacts', headers: readerHeaders });
            expect(list.statusCode, list.body).toBe(200);
            const listed = list.json().find((row: { id: string }) => row.id === id);
            expect(decodePlainArtifactStoredContent(listed.provenance)).toEqual(expected(2));
            const history = await app.inject({ method: 'GET', url: `${url}/revisions`, headers: readerHeaders });
            expect(history.statusCode, history.body).toBe(200);
            expect(history.json().revisions.map((revision: { provenance: string }) => decodePlainArtifactStoredContent(revision.provenance)))
                .toEqual([expected(1)]);
            const old = await app.inject({ method: 'GET', url: `${url}/revisions/1`, headers: readerHeaders });
            expect(old.statusCode, old.body).toBe(200);
            expect(decodePlainArtifactStoredContent(old.json().provenance)).toEqual(expected(1));
            const published = events.mock.calls.map(([event]) => event).find(event =>
                event.userId === reader.id && event.payload.body.t === 'update-artifact')?.payload.body;
            expect(published?.t).toBe('update-artifact');
            if (published?.t !== 'update-artifact' || !published.provenance) throw new Error('Expected published version details');
            expect(decodePlainArtifactStoredContent(published.provenance)).toEqual(expected(2));
        });
    });

    it('keeps an Edit reader’s new source and retains the old version’s source for its manager', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const editor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        const url = `/v1/artifacts/${id}`;
        const ownerHeaders = { 'x-test-user-id': owner.id };
        const editorHeaders = { 'x-test-user-id': editor.id };
        const header = encodePlainArtifactStoredContent({ kind: 'text', title: 'Result' });
        const body1 = encodePlainArtifactStoredContent({ body: 'First' });
        const body2 = encodePlainArtifactStoredContent({ body: 'Second' });
        const details = (bodyVersion: number, accountId: string) => ({
            v: 1, artifactId: id, bodyVersion,
            provenance: {
                savedBy: { kind: 'agent', accountId, sessionId: `writer-${bodyVersion}` },
                source: { machineId: `machine-${bodyVersion}`, path: `src/${bodyVersion}.md`, sha: 'a'.repeat(64), rootPath: '/workspace' },
            },
        });
        const original = details(1, owner.id);
        const replacement = details(2, editor.id);
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: ownerHeaders, payload: {
                id, header, body: body1, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                provenance: encodePlainArtifactStoredContent(original),
            } });
            expect(created.statusCode, created.body).toBe(200);
            await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: id, accountId: editor.id, accessLevel: 'edit',
                createdByAccountId: owner.id } });
            const payload = { body: body2, expectedBodyVersion: 1, provenance: encodePlainArtifactStoredContent(replacement) };
            const update = await app.inject({ method: 'POST', url, headers: editorHeaders, payload });
            expect(update.statusCode, update.body).toBe(200);
            expect(update.json()).toMatchObject({ success: true, bodyVersion: 2 });
            const head = await app.inject({ method: 'GET', url, headers: ownerHeaders });
            expect(head.statusCode, head.body).toBe(200);
            expect(decodePlainArtifactStoredContent(head.json().provenance)).toEqual(replacement);
            const old = await app.inject({ method: 'GET', url: `${url}/revisions/1`, headers: ownerHeaders });
            expect(old.statusCode, old.body).toBe(200);
            expect(decodePlainArtifactStoredContent(old.json().provenance)).toEqual(original);
            const conflict = await app.inject({ method: 'POST', url, headers: editorHeaders, payload });
            expect(conflict.json()).toEqual({ success: false, error: 'version-mismatch', currentBody: body2, currentBodyVersion: 2 });
        });
    });

    it('keeps the stored source and attribution when an Edit reader becomes Admin before recording checks', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const editor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        const url = `/v1/artifacts/${id}`;
        const ownerHeaders = { 'x-test-user-id': owner.id };
        const editorHeaders = { 'x-test-user-id': editor.id };
        const header = encodePlainArtifactStoredContent({ kind: 'text', title: 'Result' });
        const body = encodePlainArtifactStoredContent({ body: 'Words' });
        const author = { kind: 'agent', accountId: owner.id } as const;
        const source = { machineId: 'original', path: 'report.md', rootPath: '/workspace', sha: 'a'.repeat(64) };
        const original = {
            savedBy: { ...author, sessionId: 'writer' }, skillCreator: { ...author, sessionId: 'creator' }, source,
        };
        const details = (provenance: unknown) => ({ v: 1, artifactId: id, bodyVersion: 1, provenance });
        await makeShareEligibleForTest(owner.id, editor.id);
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: ownerHeaders, payload: {
                id, header, body, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                provenance: encodePlainArtifactStoredContent(details(original)),
            } });
            expect(created.statusCode, created.body).toBe(200);
            const grant = async (accessLevel: 'edit' | 'admin') => {
                const result = await app.inject({ method: 'PUT', url: `${url}/access/grants`, headers: ownerHeaders, payload: {
                    artifactId: id, principal: { kind: 'account', accountId: editor.id }, accessLevel,
                } });
                expect(result.statusCode, result.body).toBe(200);
            };
            await grant('edit');
            const read = async (headers: typeof ownerHeaders) => {
                const response = await app.inject({ method: 'GET', url, headers });
                expect(response.statusCode, response.body).toBe(200);
                return decodePlainArtifactStoredContent(response.json().provenance);
            };
            const shortened = { savedBy: author, skillCreator: author };
            const opened = ArtifactPrivateRevisionMetadataV1Schema.parse(await read(editorHeaders));
            expect(opened).toEqual(details(shortened));
            await grant('admin');
            expect(await read(editorHeaders)).toEqual(details(original));

            const checker = { kind: 'agent', accountId: editor.id, sessionId: 'checker' } as const;
            const report = recordArtifactVersionChecksV1(opened.provenance, [{ name: 'Links open', outcome: 'passed' }], checker, 1);
            const save = async (headers: typeof ownerHeaders, headerVersion: number, provenance: unknown) => {
                const result = await app.inject({ method: 'POST', url, headers, payload: {
                    header, expectedMetadataRevision: { headerVersion, bodyVersion: 1 },
                    provenance: encodePlainArtifactStoredContent(details(provenance)),
                } });
                expect(result.statusCode, result.body).toBe(200);
                expect(result.json()).toMatchObject({ success: true, headerVersion: headerVersion + 1, bodyVersion: 1 });
            };
            await save(editorHeaders, 1, report);
            expect.soft(await read(ownerHeaders)).toEqual(details({ ...original, checks: report.checks }));
            await grant('edit');
            expect(await read(editorHeaders)).toEqual(details({
                ...shortened,
                checks: { ...report.checks, by: { kind: 'agent', accountId: editor.id } },
            }));

            const cleared = recordArtifactVersionChecksV1(report, [], author, 2);
            expect(cleared).not.toHaveProperty('checks');
            await save(ownerHeaders, 2, { ...cleared, source: { ...source, path: 'replacement.md' } });
            expect(await read(ownerHeaders)).toEqual(details(original));
        });
    });

    it('rejects new plain version attribution for another Account and accepts unchanged checks', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const editor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        const url = `/v1/artifacts/${id}`;
        const ownerHeaders = { 'x-test-user-id': owner.id };
        const editorHeaders = { 'x-test-user-id': editor.id };
        const header = encodePlainArtifactStoredContent({ kind: 'text', title: 'Result' });
        const body = encodePlainArtifactStoredContent({ body: 'Original' });
        const author = { kind: 'person', accountId: owner.id };
        const original = { savedBy: author, checks: { by: author, at: 1, items: [{ name: 'Owner check', outcome: 'passed' }] } };
        const details = (bodyVersion: number, provenance: unknown) =>
            encodePlainArtifactStoredContent({ v: 1, artifactId: id, bodyVersion, provenance });
        await makeShareEligibleForTest(owner.id, editor.id);
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: ownerHeaders, payload: {
                id, header, body, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, provenance: details(1, original),
            } });
            expect(created.statusCode, created.body).toBe(200);
            const grant = await app.inject({ method: 'PUT', url: `${url}/access/grants`, headers: ownerHeaders, payload: {
                artifactId: id, principal: { kind: 'account', accountId: editor.id }, accessLevel: 'edit',
            } });
            expect(grant.statusCode, grant.body).toBe(200);
            const retitled = encodePlainArtifactStoredContent({ kind: 'text', title: 'Renamed' });
            const saveHeader = (headerVersion: number, provenance: unknown) => app.inject({ method: 'POST', url,
                headers: editorHeaders, payload: { header: retitled, provenance: details(1, provenance),
                    expectedMetadataRevision: { headerVersion, bodyVersion: 1 } } });
            const carried = await saveHeader(1, original);
            expect(carried.json()).toMatchObject({ success: true, headerVersion: 2, bodyVersion: 1 });
            const forged = await saveHeader(2, { ...original, checks: { ...original.checks, at: 2 } });
            expect.soft(forged.statusCode, forged.body).toBe(400);
            const saved = await app.inject({ method: 'GET', url, headers: ownerHeaders });
            expect.soft(decodePlainArtifactStoredContent(saved.json().provenance)).toEqual({
                v: 1, artifactId: id, bodyVersion: 1, provenance: original,
            });

            const impersonatedBody = await app.inject({ method: 'POST', url, headers: editorHeaders, payload: {
                body: encodePlainArtifactStoredContent({ body: 'Written by the editor' }), expectedBodyVersion: 1,
                provenance: details(2, { savedBy: author }),
            } });
            expect.soft(impersonatedBody.statusCode, impersonatedBody.body).toBe(400);
            const editorAgent = { kind: 'agent', accountId: editor.id, sessionId: 'edit-session' };
            const honest = await app.inject({ method: 'POST', url, headers: editorHeaders, payload: {
                body: encodePlainArtifactStoredContent({ body: 'Written by the editor with checks' }), expectedBodyVersion: 1,
                provenance: details(2, { savedBy: editorAgent, checks: { ...original.checks, by: editorAgent } }),
            } });
            expect.soft(honest.json()).toMatchObject({ success: true, bodyVersion: 2 });
        });
    });

    it('keeps all stored Team version details when an Edit reader sends other details', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const editor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Release notes' } });
        await db.teamMembership.createMany({ data: [{ teamId: team.id, accountId: owner.id, role: 'admin' },
            { teamId: team.id, accountId: editor.id, role: 'member' }] });
        const id = crypto.randomUUID();
        const url = `/v1/artifacts/${id}`;
        const ownerHeaders = { 'x-test-user-id': owner.id };
        const editorHeaders = { 'x-test-user-id': editor.id };
        const header = encodePlainArtifactStoredContent({ kind: 'text', title: 'Release notes' });
        const body = encodePlainArtifactStoredContent({ body: 'Notes for this release' });
        const savedBy = { kind: 'agent', accountId: owner.id, sessionId: 'author-session' };
        const source = { machineId: 'original', path: 'notes.md', rootPath: '/workspace', sha: 'a'.repeat(64) };
        const original = { v: 1, artifactId: id, bodyVersion: 1, provenance: { savedBy, source } };
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: ownerHeaders, payload: {
                id, owner: { kind: 'team', teamId: team.id }, header, body, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                provenance: encodePlainArtifactStoredContent(original),
            } });
            expect(created.statusCode, created.body).toBe(200);
            await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: id, accountId: editor.id, accessLevel: 'edit',
                createdByAccountId: owner.id } });
            const opened = await app.inject({ method: 'GET', url, headers: editorHeaders });
            expect(opened.statusCode, opened.body).toBe(200);
            expect(opened.json().provenance).toBeNull();

            const checker = { kind: 'person', accountId: editor.id };
            const checks = { by: checker, at: 1, items: [{ name: 'Links open', outcome: 'passed' }] };
            const result = await app.inject({ method: 'POST', url, headers: editorHeaders, payload: {
                header, expectedMetadataRevision: { headerVersion: 1, bodyVersion: 1 },
                provenance: encodePlainArtifactStoredContent({ ...original, provenance: { savedBy: checker, checks } }),
            } });
            expect(result.statusCode, result.body).toBe(200);
            expect(result.json()).toMatchObject({ success: true, bodyVersion: 1 });
            const read = await app.inject({ method: 'GET', url, headers: ownerHeaders });
            expect(decodePlainArtifactStoredContent(read.json().provenance)).toEqual({
                ...original, provenance: { ...original.provenance, checks },
            });
        });
    });

    it.each(['missing fields', 'no details'] as const)('keeps a plain version with %s when an Edit reader saves its header', async fixture => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const editor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        const url = `/v1/artifacts/${id}`;
        const ownerHeaders = { 'x-test-user-id': owner.id };
        const editorHeaders = { 'x-test-user-id': editor.id };
        const header = encodePlainArtifactStoredContent({ kind: 'text', title: 'Result' });
        const body = encodePlainArtifactStoredContent({ body: 'Notes' });
        const savedBy = { kind: 'person', accountId: owner.id };
        const original = { v: 1, artifactId: id, bodyVersion: 1, provenance: { savedBy } };
        const hasDetails = fixture === 'missing fields';
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: ownerHeaders, payload: {
                id, header, body, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                ...(hasDetails ? { provenance: encodePlainArtifactStoredContent(original) } : {}),
            } });
            expect(created.statusCode, created.body).toBe(200);
            await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: id, accountId: editor.id, accessLevel: 'edit',
                createdByAccountId: owner.id } });
            const save = (headerVersion: number, provenance?: string) => app.inject({ method: 'POST', url, headers: editorHeaders, payload: {
                header, expectedMetadataRevision: { headerVersion, bodyVersion: 1 }, provenance,
            } });
            expect((await save(1)).json()).toMatchObject({ success: true, headerVersion: 2, bodyVersion: 1 });
            const submitted = { ...original, provenance: { savedBy, skillCreator: { kind: 'person', accountId: editor.id }, restoredFromBodyVersion: 1 } };
            const result = await save(2, encodePlainArtifactStoredContent(submitted));
            if (hasDetails) {
                expect(result.statusCode, result.body).toBe(200);
                expect(result.json()).toMatchObject({ success: true, headerVersion: 3, bodyVersion: 1 });
            } else {
                expect.soft(result.statusCode, result.body).toBe(400);
                expect.soft(result.json()).toEqual({ error: 'Invalid parameters' });
            }
            const read = await app.inject({ method: 'GET', url, headers: ownerHeaders });
            expect(read.statusCode, read.body).toBe(200);
            expect(read.json().headerVersion).toBe(hasDetails ? 3 : 2);
            expect(read.json().provenance && decodePlainArtifactStoredContent(read.json().provenance)).toEqual(hasDetails ? original : null);
        });
    });

    it('edits a Workflow after replacing the Account key that sealed its own Artifact copy', async () => {
        const seed = 77;
        const id = crypto.randomUUID();
        const contentKey = tweetnacl.randomBytes(32);
        const retainedRoot = deriveAccountContentRootV2(new Uint8Array(32).fill(seed));
        const sealOwn = (contentRoot: Uint8Array) => privacyKit.encodeBase64(sealOwnResourceDataKeyEnvelopeV1({
            purpose: 'artifact', contentRoot, dataKey: contentKey, randomBytes: tweetnacl.randomBytes,
        }));
        const encode = async (value: unknown) => privacyKit.encodeBase64(new Uint8Array(await sealSessionDataKeyBundleV0(value, contentKey)));
        const headers = (accountId: string) => ({ 'x-test-user-id': accountId });
        const oldCopy = sealOwn(retainedRoot);

        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const owner = await createRotatedE2eeAccount({ seed, beforeRotation: async accountId => {
                const recipient = await currentRecipientSealer(accountId);
                const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: headers(accountId), payload: {
                    id, kind: deriveArtifactStoredKindV1({ kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 }),
                    header: await encode({ kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1, title: 'Before replacement' }),
                    body: await encode({ steps: ['old'] }), dataEncryptionKey: oldCopy,
                    expectedOwnerContentPublicKeyFingerprint: recipient.fingerprint,
                } });
                expect(created.statusCode, created.body).toBe(200);
            } });
            const recipient = await currentRecipientSealer(owner.accountId);
            const newCopy = sealOwn(owner.rotatedRoot);
            const opened = await openEncryptedDataKeyEnvelopeV1({ envelope: privacyKit.decodeBase64(oldCopy),
                purpose: 'artifact', contentRoot: retainedRoot });
            expect(opened).toEqual(contentKey);
            expect(await openEncryptedDataKeyEnvelopeV1({ envelope: privacyKit.decodeBase64(oldCopy),
                purpose: 'artifact', contentRoot: owner.rotatedRoot })).toBeNull();

            const refreshed = await app.inject({
                method: 'POST', url: `/v1/artifacts/${id}/access/key-envelopes`, headers: headers(owner.accountId),
                payload: { artifactId: id, expectedDataEncryptionKey: oldCopy, recipientKeyEnvelopes: [{
                    recipientAccountId: owner.accountId, recipientContentPublicKeyFingerprint: recipient.fingerprint, encryptedDataKey: newCopy,
                }] },
            });
            expect(refreshed.statusCode, refreshed.body).toBe(200);
            expect(refreshed.json()).toMatchObject({ appliedRecipientAccountIds: [owner.accountId] });

            const updated = await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers: headers(owner.accountId), payload: {
                expectedHeaderVersion: 1, expectedBodyVersion: 1, header: await encode({ title: 'After replacement' }),
                body: await encode({ steps: ['new'] }),
            } });
            expect(updated.statusCode, updated.body).toBe(200);
            const stored = await app.inject({ method: 'GET', url: `/v1/artifacts/${id}`, headers: headers(owner.accountId) });
            expect(stored.statusCode, stored.body).toBe(200);
            expect(stored.json()).toMatchObject({ headerVersion: 2, bodyVersion: 2, dataEncryptionKey: newCopy });
            const currentKey = await openEncryptedDataKeyEnvelopeV1({ envelope: privacyKit.decodeBase64(stored.json().dataEncryptionKey),
                purpose: 'artifact', contentRoot: owner.rotatedRoot });
            expect(currentKey).toEqual(contentKey);
            if (!currentKey) throw new Error('Expected the refreshed Workflow data key');
            expect(await openSessionDataKeyBundleV0(privacyKit.decodeBase64(stored.json().body), currentKey))
                .toEqual({ status: 'authenticated', value: { steps: ['new'] } });
        });
    });

    it('initializes a legacy E2EE private key once under the existing body CAS', async () => {
        // Socket delivery is the network boundary; CAS, access and event production stay real.
        const events = vi.spyOn(eventRouter, 'emitUpdate').mockImplementation(() => {});
        const owner = await createEnrolledE2eeFixtureAccount();
        const editor = await createEnrolledE2eeFixtureAccount();
        const ownerRecipient = await currentRecipientSealer(owner.id);
        const editorRecipient = await currentRecipientSealer(editor.id);
        const contentKey = tweetnacl.randomBytes(32);
        const privateKey = tweetnacl.randomBytes(32);
        const encode = async (value: unknown, key: Uint8Array) => privacyKit.encodeBase64(new Uint8Array(await sealSessionDataKeyBundleV0(value, key)));
        const id = crypto.randomUUID();
        const headers = (accountId: string) => ({ 'x-test-user-id': accountId });
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            // Saved by a 0.2 App before the upgrade: a legacy key envelope and no private metadata key.
            const original = await db.artifact.create({ data: { id, accountId: owner.id, headerVersion: 1, bodyVersion: 1,
                header: privacyKit.decodeBase64(await encode({ title: 'Legacy' }, contentKey)),
                body: privacyKit.decodeBase64(await encode({ body: 'Legacy' }, contentKey)),
                dataEncryptionKey: privacyKit.decodeBase64(sealLegacyArtifactKey(contentKey, owner.content.publicKey)) } });
            await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: id, accountId: editor.id, accessLevel: 'edit', createdByAccountId: owner.id } });
            const census = (await app.inject({ method: 'GET', url: `/v1/artifacts/${id}/access/recipients`, headers: headers(owner.id) })).json();
            const ownerWrap = await ownerRecipient.seal(privateKey, 'artifact-provenance');
            expect((await app.inject({ method: 'POST', url: `/v1/artifacts/${id}/access/key-envelopes`, headers: headers(owner.id), payload: {
                artifactId: id, expectedDataEncryptionKey: census.dataEncryptionKey,
                recipientKeyEnvelopes: [{ recipientAccountId: editor.id, recipientContentPublicKeyFingerprint: census.recipients.find((r: { recipientAccountId: string }) => r.recipientAccountId === editor.id).contentPublicKeyFingerprint,
                    encryptedDataKey: await editorRecipient.seal(contentKey, 'artifact') }],
            } })).statusCode).toBe(200);
            const metadata = await encode({ v: 1, artifactId: id, bodyVersion: 2, provenance: { savedBy: { kind: 'agent', accountId: editor.id, sessionId: 'agent-session' } } }, privateKey);
            const payload = { expectedHeaderVersion: original.headerVersion, expectedBodyVersion: 1,
                body: await encode({ body: 'Agent save' }, contentKey), provenance: metadata,
                provenanceDataEncryptionKey: ownerWrap, expectedOwnerContentPublicKeyFingerprint: ownerRecipient.fingerprint };
            const updated = await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers: headers(editor.id), payload });
            expect(updated.statusCode, updated.body).toBe(200);
            const persistedHead = await db.artifact.findUniqueOrThrow({ where: { id } });
            const persistedHistory = await db.artifactRevision.findMany({ where: { artifactId: id } });
            const expectedBytes = persistedHead.header.byteLength + persistedHead.body.byteLength + (persistedHead.provenance?.byteLength ?? 0)
                + persistedHistory.reduce((sum, revision) => sum + revision.body.byteLength + (revision.provenance?.byteLength ?? 0), 0);
            const usage = await app.inject({ method: 'GET', url: '/v1/artifacts/storage/usage', headers: headers(owner.id) });
            expect(usage.json()).toMatchObject({ usedBytes: expectedBytes });
            expect(updated.json()).toMatchObject({ success: true, bodyVersion: 2 });
            const ownerEvent = events.mock.calls.map(([event]) => event).find(event =>
                event.userId === owner.id && event.payload.body.t === 'update-artifact');
            expect(ownerEvent?.payload.body).toMatchObject({ provenance: metadata, provenanceDataEncryptionKey: ownerWrap });
            const editorEvent = events.mock.calls.map(([event]) => event).find(event =>
                event.userId === editor.id && event.payload.body.t === 'update-artifact');
            expect(editorEvent?.payload.body).toMatchObject({ provenance: null, provenanceDataEncryptionKey: null });
            const replay = await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers: headers(editor.id), payload });
            expect(replay.json()).toMatchObject({ success: false, error: 'version-mismatch' });
            expect((await app.inject({ method: 'GET', url: `/v1/artifacts/${id}`, headers: headers(owner.id) })).json()).toMatchObject({ provenance: metadata, provenanceDataEncryptionKey: ownerWrap });
            expect((await app.inject({ method: 'GET', url: `/v1/artifacts/${id}`, headers: headers(editor.id) })).json()).toMatchObject({ provenance: null, provenanceDataEncryptionKey: null });
            expect((await app.inject({ method: 'GET', url: `/v1/artifacts/${id}/revisions`, headers: headers(owner.id) })).json().revisions).toMatchObject([{ bodyVersion: 1, provenance: null }]);
            const editorPrivateWrap = await editorRecipient.seal(privateKey, 'artifact-provenance');
            expect((await app.inject({ method: 'POST', url: `/v1/artifacts/${id}/access/key-envelopes`, headers: headers(owner.id), payload: {
                artifactId: id, expectedDataEncryptionKey: census.dataEncryptionKey, expectedProvenanceDataEncryptionKey: ownerWrap,
                recipientKeyEnvelopes: [{ recipientAccountId: editor.id,
                    recipientContentPublicKeyFingerprint: census.recipients.find((r: { recipientAccountId: string }) => r.recipientAccountId === editor.id).contentPublicKeyFingerprint,
                    encryptedDataKey: await editorRecipient.seal(contentKey, 'artifact'), encryptedProvenanceDataKey: editorPrivateWrap }],
            } })).statusCode).toBe(200);
            const nextMetadata = await encode({ v: 1, artifactId: id, bodyVersion: 3,
                provenance: { savedBy: { kind: 'agent', accountId: editor.id, sessionId: 'agent-session' } } }, privateKey);
            const nextPayload = { expectedHeaderVersion: persistedHead.headerVersion, expectedBodyVersion: 2,
                body: await encode({ body: 'Another agent save' }, contentKey), provenance: nextMetadata };
            // A grant wrap is not the Artifact owner's persisted wrap.
            expect((await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers: headers(editor.id),
                payload: { ...nextPayload, provenanceDataEncryptionKey: editorPrivateWrap,
                    expectedOwnerContentPublicKeyFingerprint: ownerRecipient.fingerprint } })).statusCode).toBe(400);
            events.mockClear();
            expect((await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers: headers(editor.id), payload: nextPayload })).statusCode).toBe(200);
            for (const account of [owner, editor]) {
                const emitted = events.mock.calls.map(([event]) => event).find(event =>
                    event.userId === account.id && event.payload.body.t === 'update-artifact');
                expect(emitted?.payload.body).toMatchObject({ provenance: nextMetadata,
                    provenanceDataEncryptionKey: account.id === owner.id ? ownerWrap : editorPrivateWrap });
            }
        });
    });

    it.each(['plain', 'e2ee'] as const)('adds what was checked to the exact current %s version, and to no other', async mode => {
        const events = vi.spyOn(eventRouter, 'emitUpdate').mockImplementation(() => {});
        const owner = mode === 'e2ee' ? await createEnrolledE2eeFixtureAccount() : await db.account.create({ data: { encryptionMode: mode } });
        const sealer = mode === 'e2ee' ? await currentRecipientSealer(owner.id) : null;
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        const contentKey = tweetnacl.randomBytes(32);
        const privateKey = tweetnacl.randomBytes(32);
        const encode = async (value: unknown, key: Uint8Array) => mode === 'plain' ? encodePlainArtifactStoredContent(value)
            : privacyKit.encodeBase64(new Uint8Array(await sealSessionDataKeyBundleV0(value, key)));
        const details = (bodyVersion: number, ...names: string[]) => encode({ v: 1, artifactId: id, bodyVersion, provenance: {
            savedBy: { kind: 'person', accountId: owner.id },
            ...(names.length ? { checks: { by: { kind: 'person', accountId: owner.id }, at: 1, items: names.map(name => ({ name, outcome: 'failed' })) } } : {}) } }, privateKey);
        const header = await encode({ kind: 'text', title: 'Sale page' }, contentKey);
        const body = await encode({ body: 'Words' }, contentKey);
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const as = (accountId: string) => ({ 'x-test-user-id': accountId });
            const save = async (payload: Record<string, unknown>, accountId = owner.id) =>
                await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers: as(accountId), payload });
            const read = async (path = '') => (await app.inject({ method: 'GET', url: `/v1/artifacts/${id}${path}`, headers: as(owner.id) })).json();
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: as(owner.id), payload: { id, header, body,
                dataEncryptionKey: sealer ? await sealer.seal(contentKey, 'artifact') : ARTIFACT_PLAIN_DATA_KEY_MARKER, provenance: await details(1),
                ...(sealer ? { provenanceDataEncryptionKey: await sealer.seal(privateKey, 'artifact-provenance'), expectedOwnerContentPublicKeyFingerprint: sealer.fingerprint } : {}) } });
            expect(created.statusCode, created.body).toBe(200);

            const checked = await details(1, 'Every link opens', 'Opened on a phone and on a computer');
            const at = (headerVersion: number, bodyVersion: number) => ({ header, expectedMetadataRevision: { headerVersion, bodyVersion } });
            // Without the exact version it is about, or from somebody who may not edit, nothing is written.
            expect((await save({ header, expectedHeaderVersion: 1, provenance: checked })).statusCode).toBe(400);
            expect((await save({ ...at(1, 1), provenance: checked, provenanceDataEncryptionKey: sealer
                ? await sealer.seal(tweetnacl.randomBytes(32), 'artifact-provenance') : ARTIFACT_PLAIN_DATA_KEY_MARKER })).statusCode).toBe(400);
            await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: id, accountId: viewer.id, accessLevel: 'view', createdByAccountId: owner.id } });
            expect((await save({ ...at(1, 1), provenance: checked }, viewer.id)).statusCode).toBeGreaterThanOrEqual(400);
            if (mode === 'plain') expect((await save({ ...at(1, 1), provenance: await details(2, 'Another version') })).statusCode).toBe(400);
            expect(await read()).toMatchObject({ headerVersion: 1, bodyVersion: 1, provenance: created.json().provenance });

            const marked = await save({ ...at(1, 1), provenance: checked });
            expect(marked.statusCode, marked.body).toBe(200);
            expect(marked.json()).toMatchObject({ success: true, headerVersion: 2, bodyVersion: 1 });
            expect(events.mock.calls.map(([event]) => event).findLast(event => event.userId === owner.id)?.payload.body)
                .toMatchObject({ t: 'update-artifact', provenance: checked });
            const row = await db.artifact.findUniqueOrThrow({ where: { id } });
            const usage = await app.inject({ method: 'GET', url: '/v1/artifacts/storage/usage', headers: as(owner.id) });
            expect(usage.json()).toMatchObject({ usedBytes: row.header.byteLength + row.body.byteLength + row.provenance!.byteLength });

            // A header save without them leaves them; a new version starts without them and takes the old ones into history.
            expect((await save(at(2, 1))).json()).toMatchObject({ success: true, headerVersion: 3 });
            expect(await read()).toMatchObject({ provenance: checked });
            const second = await details(2);
            expect((await save({ body, expectedHeaderVersion: 3, expectedBodyVersion: 1, provenance: second })).json()).toMatchObject({ success: true, bodyVersion: 2 });
            // Saved in between: what was checked on version 1 reaches neither version.
            expect((await save({ ...at(3, 1), provenance: await details(1, 'Too late') })).json()).toMatchObject({ success: false, error: 'version-mismatch' });
            expect((await save({ body, expectedHeaderVersion: 3, expectedBodyVersion: 2, provenance: await details(3) })).json()).toMatchObject({ success: true, bodyVersion: 3 });
            expect((await read('/revisions')).revisions).toMatchObject([{ bodyVersion: 2, provenance: second }, { bodyVersion: 1, provenance: checked }]);
        });
    });

    it.each(['plain', 'e2ee'] as const)('keeps %s head/history attribution private to owner and grant recipients', async mode => {
        const events = vi.spyOn(eventRouter, 'emitUpdate').mockImplementation(() => {});
        const owner = mode === 'e2ee' ? await createEnrolledE2eeFixtureAccount() : await db.account.create({ data: { encryptionMode: mode } });
        // The E2EE recipient replaces its recovery key near the end, when `rotate` is released.
        const enrolled = createDeferred<string>();
        const rotate = createDeferred<void>();
        const rotation = mode === 'e2ee' ? createRotatedE2eeAccount({
            beforeRotation: async accountId => { enrolled.resolve(accountId); await rotate.promise; },
        }) : null;
        const recipient = rotation
            ? { id: await Promise.race([enrolled.promise, rotation.then(account => account.accountId)]) }
            : await db.account.create({ data: { encryptionMode: mode } });
        const ownerRecipient = mode === 'e2ee' ? await currentRecipientSealer(owner.id) : null;
        const recipientSealer = mode === 'e2ee' ? await currentRecipientSealer(recipient.id) : null;
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        const contentKey = tweetnacl.randomBytes(32);
        const privateKey = tweetnacl.randomBytes(32);
        const encode = async (value: unknown, key: Uint8Array) => mode === 'plain' ? encodePlainArtifactStoredContent(value)
            : privacyKit.encodeBase64(new Uint8Array(await sealSessionDataKeyBundleV0(value, key)));
        const ownerPrivateWrap = await ownerRecipient?.seal(privateKey, 'artifact-provenance');
        const ownerFacts = ownerRecipient ? { expectedOwnerContentPublicKeyFingerprint: ownerRecipient.fingerprint } : {};
        const provenance = (bodyVersion: number, restoredFromBodyVersion?: number) => ({ v: 1, artifactId: id, bodyVersion,
            provenance: { savedBy: { kind: 'person', accountId: owner.id }, ...(restoredFromBodyVersion ? { restoredFromBodyVersion } : {}) } });
        const private1 = await encode(provenance(1), privateKey);
        const attributed = provenance(2);
        const private2 = await encode({ ...attributed, provenance: { ...attributed.provenance, checks: {
            by: attributed.provenance.savedBy, at: 1, items: [{ name: 'Every link opens', outcome: 'failed' }] } } }, privateKey);
        const headers = (accountId: string) => ({ 'x-test-user-id': accountId,
            'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) });
        await withAuthenticatedTestApp(app => { artifactsRoutes(app); publicShareRoutes(app); }, async app => {
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: headers(owner.id), payload: {
                id, header: await encode({ kind: 'text', title: 'Public text' }, contentKey), body: await encode({ body: 'First' }, contentKey),
                dataEncryptionKey: ownerRecipient ? await ownerRecipient.seal(contentKey, 'artifact') : ARTIFACT_PLAIN_DATA_KEY_MARKER, ...ownerFacts,
                provenance: private1, ...(ownerPrivateWrap ? { provenanceDataEncryptionKey: ownerPrivateWrap } : {}),
            } });
            expect(created.statusCode, created.body).toBe(200);
            expect(created.json()).toMatchObject({ provenance: private1, provenanceDataEncryptionKey: ownerPrivateWrap ?? null });
            const createdEvent = events.mock.calls.map(([event]) => event).find(event =>
                event.userId === owner.id && event.payload.body.t === 'new-artifact');
            expect(createdEvent?.payload.body).toMatchObject({ provenance: private1, provenanceDataEncryptionKey: ownerPrivateWrap ?? null });
            const refused = await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers: headers(owner.id), payload: {
                body: await encode({ body: 'Refused' }, contentKey), expectedHeaderVersion: 1, expectedBodyVersion: 1,
                provenance: mode === 'plain' ? await encode(provenance(99), privateKey) : private2,
                provenanceDataEncryptionKey: ownerRecipient ? await ownerRecipient.seal(tweetnacl.randomBytes(32), 'artifact-provenance')
                    : sealLegacyArtifactKey(privateKey, tweetnacl.box.keyPair().publicKey), ...ownerFacts,
            } });
            expect(refused.statusCode, refused.body).toBe(400);
            expect(await db.artifactRevision.count({ where: { artifactId: id } })).toBe(0);
            if (mode === 'plain') {
                const substituted = await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers: headers(owner.id), payload: {
                    body: await encode({ body: 'Wrong revision' }, contentKey), expectedBodyVersion: 1,
                    provenance: await encode(provenance(99), privateKey),
                } });
                expect(substituted.statusCode, substituted.body).toBe(400);
            }
            await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: id, accountId: recipient.id, accessLevel: 'view', createdByAccountId: owner.id } });
            let recipientPrivateWrap: string | undefined;
            if (recipientSealer) {
                const census = await app.inject({ method: 'GET', url: `/v1/artifacts/${id}/access/recipients`, headers: headers(owner.id) });
                const fingerprint = census.json().recipients.find((row: { recipientAccountId: string }) => row.recipientAccountId === recipient.id).contentPublicKeyFingerprint;
                recipientPrivateWrap = await recipientSealer.seal(privateKey, 'artifact-provenance');
                const stale = await app.inject({ method: 'POST', url: `/v1/artifacts/${id}/access/key-envelopes`, headers: headers(owner.id), payload: {
                    artifactId: id, expectedDataEncryptionKey: created.json().dataEncryptionKey,
                    recipientKeyEnvelopes: [{ recipientAccountId: recipient.id, recipientContentPublicKeyFingerprint: fingerprint,
                        encryptedDataKey: await recipientSealer.seal(contentKey, 'artifact'), encryptedProvenanceDataKey: recipientPrivateWrap }],
                } });
                expect(stale.statusCode, stale.body).toBe(409);
                expect(stale.json()).toEqual({ error: 'artifact_data_key_changed' });
                const committed = await app.inject({ method: 'POST', url: `/v1/artifacts/${id}/access/key-envelopes`, headers: headers(owner.id), payload: {
                    artifactId: id, expectedDataEncryptionKey: created.json().dataEncryptionKey, expectedProvenanceDataEncryptionKey: ownerPrivateWrap,
                    recipientKeyEnvelopes: [{ recipientAccountId: recipient.id, recipientContentPublicKeyFingerprint: fingerprint,
                        encryptedDataKey: await recipientSealer.seal(contentKey, 'artifact'), encryptedProvenanceDataKey: recipientPrivateWrap }],
                } });
                expect(committed.statusCode, committed.body).toBe(200);
            }
            const updated = await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers: headers(owner.id), payload: {
                body: await encode({ body: 'Second' }, contentKey), expectedHeaderVersion: 1, expectedBodyVersion: 1, provenance: private2,
            } });
            expect(updated.statusCode, updated.body).toBe(200);
            for (const account of [owner, recipient]) {
                const updatedEvent = events.mock.calls.map(([event]) => event).find(event =>
                    event.userId === account.id && event.payload.body.t === 'update-artifact');
                expect(updatedEvent?.payload.body).toMatchObject({ provenance: private2, provenanceDataEncryptionKey: mode === 'plain' ? null
                    : account.id === owner.id ? ownerPrivateWrap : recipientPrivateWrap });
            }
            for (const account of [owner, recipient]) {
                const head = await app.inject({ method: 'GET', url: `/v1/artifacts/${id}`, headers: headers(account.id) });
                expect(head.statusCode, head.body).toBe(200);
                expect(head.json()).toMatchObject({ provenance: private2, provenanceDataEncryptionKey: mode === 'plain' ? null
                    : account.id === owner.id ? ownerPrivateWrap : recipientPrivateWrap });
                const fullList = await app.inject({ method: 'GET', url: '/v1/artifacts?includeBody=true', headers: headers(account.id) });
                expect(fullList.statusCode, fullList.body).toBe(200);
                expect(fullList.json()).toContainEqual(expect.objectContaining({ id, provenance: private2,
                    provenanceDataEncryptionKey: head.json().provenanceDataEncryptionKey }));
                const headerList = await app.inject({ method: 'GET', url: '/v1/artifacts', headers: headers(account.id) });
                expect(headerList.statusCode, headerList.body).toBe(200);
                const headerRow = headerList.json().find((row: { id: string }) => row.id === id);
                expect(headerRow).toMatchObject({ bodyVersion: 2, provenance: private2,
                    provenanceDataEncryptionKey: head.json().provenanceDataEncryptionKey });
                expect(headerRow).not.toHaveProperty('body');
                const history = await app.inject({ method: 'GET', url: `/v1/artifacts/${id}/revisions`, headers: headers(account.id) });
                expect(history.statusCode, history.body).toBe(200);
                expect(history.json().revisions).toMatchObject([{ bodyVersion: 1, provenance: private1 }]);
            }
            expect((await app.inject({ method: 'GET', url: `/v1/artifacts/${id}`, headers: headers(stranger.id) })).statusCode).toBe(404);
            const strangerUpdate = await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers: headers(stranger.id), payload: {
                body: await encode({ body: 'Unauthorized decision' }, contentKey),
                expectedHeaderVersion: created.json().headerVersion, expectedBodyVersion: 2, provenance: private2,
            } });
            expect(strangerUpdate.statusCode, strangerUpdate.body).toBe(404);
            const stored = await db.artifact.findUniqueOrThrow({ where: { id } });
            expect(stored.bodyVersion).toBe(2);

            if (mode === 'plain') expect(new TextDecoder().decode(stored.provenance!)).not.toContain(owner.id);
            if (mode === 'e2ee') expect(await openSessionDataKeyBundleV0(privacyKit.decodeBase64(private2), contentKey)).toEqual({ status: 'authentication_failed' });
            const lookupId = crypto.randomUUID();
            const shared = await app.inject({ method: 'POST', url: '/v1/public-shares', headers: headers(owner.id), payload: {
                subject: { kind: 'artifact', id }, lookupId, keyDerivation: 'fragment_v1',
                ...(mode === 'e2ee' ? { encryptedDataKey: sealPublicShareDataKeyV1({ dataKey: contentKey, secret: 'A'.repeat(43), randomBytes: tweetnacl.randomBytes }) } : {}),
            } });
            expect(shared.statusCode, shared.body).toBe(200);
            for (const accountId of [undefined, stranger.id]) {
                const publicRead = await app.inject({ method: 'GET', url: `/v1/public-shares/${lookupId}/content`, headers: {
                    host: new URL(shared.json().viewerOrigin).host, ...(accountId ? headers(accountId) : {}),
                } });
                expect(publicRead.statusCode, publicRead.body).toBe(200);
                const publicBody = publicRead.json().content.body;
                if (mode === 'plain') expect(decodePlainArtifactStoredContent(publicBody)).toEqual({ body: 'Second' });
                else expect(await openSessionDataKeyBundleV0(privacyKit.decodeBase64(publicBody), contentKey))
                    .toEqual({ status: 'authenticated', value: { body: 'Second' } });
                const publicHeader = publicRead.json().content.header;
                const openedHeader = JSON.stringify(mode === 'plain' ? decodePlainArtifactStoredContent(publicHeader)
                    : await openSessionDataKeyBundleV0(privacyKit.decodeBase64(publicHeader), contentKey));
                expect(openedHeader).toContain('Public text');
                expect(openedHeader).not.toContain('Every link opens');
                expect(publicRead.body).not.toContain('provenance');
                expect(publicRead.body).not.toContain(owner.id);
                expect(publicRead.body).not.toContain(private2);
                if (ownerPrivateWrap) expect(publicRead.body).not.toContain(ownerPrivateWrap);
            }
            const restoredPrivate = await encode(provenance(3, 1), privateKey);
            const restored = await app.inject({ method: 'POST', url: `/v1/artifacts/${id}/revisions/1/restore`, headers: headers(owner.id), payload: {
                header: created.json().header, expectedHeaderVersion: 1, expectedBodyVersion: 2, provenance: restoredPrivate,
            } });
            expect(restored.statusCode, restored.body).toBe(200);
            for (const account of [owner, recipient]) {
                const restoredEvent = events.mock.calls.map(([event]) => event).find(event => event.userId === account.id
                    && event.payload.body.t === 'update-artifact' && event.payload.body.body?.version === 3);
                expect(restoredEvent?.payload.body).toMatchObject({ provenance: restoredPrivate, provenanceDataEncryptionKey: mode === 'plain' ? null
                    : account.id === owner.id ? ownerPrivateWrap : recipientPrivateWrap });
            }
            expect((await app.inject({ method: 'GET', url: `/v1/artifacts/${id}`, headers: headers(owner.id) })).json()).toMatchObject({
                provenance: restoredPrivate, bodyVersion: 3,
            });
            if (rotation) {
                rotate.resolve();
                await rotation;
                const rebound = await currentRecipientSealer(recipient.id);
                const census = (await app.inject({ method: 'GET', url: `/v1/artifacts/${id}/access/recipients`, headers: headers(owner.id) })).json();
                const replacement = { recipientAccountId: recipient.id, recipientContentPublicKeyFingerprint: census.recipients.find((r: { recipientAccountId: string }) => r.recipientAccountId === recipient.id).contentPublicKeyFingerprint,
                    encryptedDataKey: await rebound.seal(contentKey, 'artifact') };
                expect((await app.inject({ method: 'POST', url: `/v1/artifacts/${id}/access/key-envelopes`, headers: headers(owner.id), payload: {
                    artifactId: id, expectedDataEncryptionKey: created.json().dataEncryptionKey, recipientKeyEnvelopes: [replacement],
                } })).statusCode).toBe(200);
                expect((await app.inject({ method: 'GET', url: `/v1/artifacts/${id}`, headers: headers(recipient.id) })).json()).toMatchObject({ provenance: null, provenanceDataEncryptionKey: null });
                const repaired = { ...replacement, encryptedProvenanceDataKey: await rebound.seal(privateKey, 'artifact-provenance') };
                expect((await app.inject({ method: 'POST', url: `/v1/artifacts/${id}/access/key-envelopes`, headers: headers(owner.id), payload: {
                    artifactId: id, expectedDataEncryptionKey: created.json().dataEncryptionKey, expectedProvenanceDataEncryptionKey: ownerPrivateWrap,
                    recipientKeyEnvelopes: [repaired],
                } })).statusCode).toBe(200);
                // Content-only preparation for the same binding preserves repaired private custody.
                expect((await app.inject({ method: 'POST', url: `/v1/artifacts/${id}/access/key-envelopes`, headers: headers(owner.id), payload: {
                    artifactId: id, expectedDataEncryptionKey: created.json().dataEncryptionKey, recipientKeyEnvelopes: [replacement],
                } })).statusCode).toBe(200);
                expect((await app.inject({ method: 'GET', url: `/v1/artifacts/${id}`, headers: headers(recipient.id) })).json()).toMatchObject({ provenance: restoredPrivate, provenanceDataEncryptionKey: repaired.encryptedProvenanceDataKey });
            }
            expect((await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers: headers(owner.id), payload: {
                body: await encode({ body: 'Untracked save' }, contentKey), expectedHeaderVersion: 2, expectedBodyVersion: 3,
            } })).statusCode).toBe(200);
            expect((await app.inject({ method: 'GET', url: `/v1/artifacts/${id}`, headers: headers(owner.id) })).json()).toMatchObject({ provenance: null });
        });
    });
});
