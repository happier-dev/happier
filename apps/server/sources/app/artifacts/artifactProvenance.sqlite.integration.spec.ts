import { buildPlainArtifactRevisionFrameV1, encodeArtifactRevisionDetailsFrameV1, openPlainArtifactRevisionDetailsV1, openArtifactPrivateRevisionMetadata, readArtifactRevisionDetailsFrameV1, sealArtifactPrivateRevisionMetadata } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { ArtifactPrivateRevisionMetadataV1Schema, recordArtifactVersionChecksV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { ARTIFACT_REVISION_ACCEPTANCE_ACCEPT_V1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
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
import { convertReleasedArtifactsToPlainInTx, migrateArtifactAccountEncryptionInTx, matchArtifactAccountEncryptionMigrationPostStateInTx } from './artifactWriteService';
import { storePlainArtifactDbBytes, stripPlainArtifactHeaderLocation } from './artifactStoredContent';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createEnrolledE2eeFixtureAccount, createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createDeferred } from '@/testkit/createDeferred';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { readArtifactAccountEncryptionMigrationInventoryInTx } from './artifactAccountEncryptionMigrationInventory';
import { stripArtifactVersionDetailsFromHeaderV1 } from '@happier-dev/protocol/artifacts/artifactHeaderRestorationV1';
import { listHomeActionArtifacts } from './listHomeActionArtifacts';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { createProjectSourceInTx, readProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { publicShareRoutes } from '@/app/api/routes/share/publicShareRoutes';
import { eventRouter } from '@/app/events/eventRouter';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { initEncrypt } from '@/modules/encrypt';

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

    type PlainDetails = { v: number; artifactId: string; bodyVersion: number; provenance: unknown };
    function encodeDetails({ artifactId, bodyVersion, provenance }: PlainDetails): string {
        const facts = ArtifactPrivateRevisionMetadataV1Schema.shape.provenance.parse(provenance);
        return encodeArtifactRevisionDetailsFrameV1('plain', buildPlainArtifactRevisionFrameV1({ artifactId, bodyVersion, provenance: facts }));
    }

    function decodeDetails(artifactId: string, bodyVersion: number, stored: string | null) {
        const provenance = openPlainArtifactRevisionDetailsV1({ artifactId, bodyVersion, provenance: stored });
        return provenance && { v: 1, artifactId, bodyVersion, provenance };
    }

    async function sealDetails(mode: 'plain' | 'e2ee', details: PlainDetails,
        contentKey: Uint8Array, managerKey: Uint8Array): Promise<string> {
        if (mode === 'plain') return encodeDetails(details);
        const provenance = ArtifactPrivateRevisionMetadataV1Schema.shape.provenance.parse(details.provenance);
        const seal = (key: Uint8Array) => async (value: unknown) =>
            privacyKit.encodeBase64(new Uint8Array(await sealSessionDataKeyBundleV0(value, key)));
        return (await sealArtifactPrivateRevisionMetadata({
            mode, artifactId: details.artifactId, bodyVersion: details.bodyVersion, provenance,
            sealManagers: seal(managerKey), sealReaders: seal(contentKey),
        }))!;
    }

    function projectReaders(mode: 'plain' | 'e2ee', details: string): string {
        const frame = readArtifactRevisionDetailsFrameV1({ mode, provenance: details })!;
        return encodeArtifactRevisionDetailsFrameV1(mode, { readers: frame.readers });
    }

    it.each(['old form', 'private filing'] as const)('tells a View reader who asks for headers that a version with %s was accepted, and nothing private', async form => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(owner.id, reader.id);
        const id = crypto.randomUUID();
        const savedBy = { kind: 'agent' as const, accountId: owner.id, sessionId: 'making-session' };
        const details = form === 'old form' ? encodePlainArtifactStoredContent({ v: 1, artifactId: id, bodyVersion: 1, provenance: { savedBy } })
            : encodeDetails({ v: 1, artifactId: id, bodyVersion: 1, provenance: { savedBy, projectKey: '/private/letters' } });
        await db.artifact.create({ data: { id, accountId: owner.id,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: 'Letter' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'Dear Paul' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            provenance: storePlainArtifactDbBytes({ accountId: owner.id, artifactId: id, field: 'provenance', content: privacyKit.decodeBase64(details) }),
            headerVersion: 1, bodyVersion: 1 } });
        await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: id, accountId: reader.id,
            accessLevel: 'view', createdByAccountId: owner.id } });
        await db.artifactRevisionAcceptance.create({ data: { artifactId: id, bodyVersion: 1, acceptedBy: owner.id,
            actorKind: 'session', actorId: 'accepting-session' } });
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const read = async (accountId: string) => {
                const response = await app.inject({ method: 'POST', url: '/v1/artifacts/read', payload: { artifactIds: [id], projection: 'headers' },
                    headers: { 'x-test-user-id': accountId, accept: ARTIFACT_REVISION_ACCEPTANCE_ACCEPT_V1,
                        'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) } });
                expect(response.statusCode, response.body).toBe(200);
                return response.json().items[0].artifact;
            };
            const received = await read(reader.id);
            expect(received.acceptedVersions).toEqual([{ bodyVersion: 1, acceptedAt: expect.any(Number) }]);
            expect(received.provenance).toBe(form === 'old form' ? null : projectReaders('plain', details));
            expect(decodeDetails(id, 1, received.provenance)?.provenance).toEqual(form === 'old form' ? undefined
                : { savedBy: { kind: 'agent', accountId: owner.id } });
            const owned = await read(owner.id);
            expect(owned.acceptedVersions).toEqual([expect.objectContaining({ bodyVersion: 1 })]);
            expect(owned.provenance).toBe(form === 'old form' ? null : details);
        });
    });

    it.each(['old form', 'current frame'] as const)('lists %s details for the Account switch and supports the document lifecycle', async form => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const peer = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(owner.id, peer.id);
        const id = crypto.randomUUID();
        const headers = { 'x-test-user-id': owner.id };
        const obsolete = (bodyVersion: number) => encodePlainArtifactStoredContent({ v: 1, artifactId: id, bodyVersion,
            provenance: { savedBy: { kind: 'person', accountId: owner.id } } });
        const header = encodePlainArtifactStoredContent({ title: 'Stored development document' });
        const body = encodePlainArtifactStoredContent({ body: 'Stored body' });
        const currentFrame = encodeDetails({ v: 1, artifactId: id, bodyVersion: 1,
            provenance: { savedBy: { kind: 'person', accountId: owner.id } } });
        await db.artifact.create({ data: { id, accountId: owner.id, header: privacyKit.decodeBase64(header),
            body: privacyKit.decodeBase64(body), dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            provenance: storePlainArtifactDbBytes({ accountId: owner.id, artifactId: id,
                field: 'provenance', content: privacyKit.decodeBase64(form === 'old form' ? obsolete(1) : currentFrame) }),
            headerVersion: 1, bodyVersion: 1 } });
        const inventory = await inTx(tx => readArtifactAccountEncryptionMigrationInventoryInTx({ tx, accountId: owner.id, limit: 10 }));
        expect(inventory?.items).toEqual([expect.objectContaining({ id, body, provenance: form === 'old form' ? null : currentFrame })]);
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const url = `/v1/artifacts/${id}`;
            const read = await app.inject({ method: 'GET', url, headers });
            expect(read.statusCode, read.body).toBe(200);
            expect(read.json()).toMatchObject({ header, body, provenance: form === 'old form' ? null : currentFrame, bodyVersion: 1 });
            const update = await app.inject({ method: 'POST', url, headers, payload: {
                body, expectedHeaderVersion: 1, expectedBodyVersion: 1, provenance: obsolete(2),
            } });
            expect(update.statusCode, update.body).toBe(400);
            const nextBody = encodePlainArtifactStoredContent({ body: 'Edited document' });
            const edited = await app.inject({ method: 'POST', url, headers, payload: { body: nextBody, expectedBodyVersion: 1 } });
            expect(edited.statusCode, edited.body).toBe(200);
            const shared = await app.inject({ method: 'PUT', url: `${url}/access/grants`, headers,
                payload: { artifactId: id, principal: { kind: 'account', accountId: peer.id }, accessLevel: 'view' } });
            expect(shared.statusCode, shared.body).toBe(200);
            const peerHeaders = { 'x-test-user-id': peer.id };
            const received = await app.inject({ url, headers: peerHeaders });
            expect(received.statusCode, received.body).toBe(200);
            expect(received.json()).toMatchObject({ header, body: nextBody, provenance: null, bodyVersion: 2 });
            expect((await app.inject({ method: 'DELETE', url, headers })).statusCode).toBe(200);
            expect((await app.inject({ url, headers: peerHeaders })).statusCode).toBe(404);
        });
    });

    it.each(['current', 'earlier'] as const)('stops the Account switch while the storage key of the %s version details is missing', async version => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        const body = privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'Stored body' }));
        const frame = (bodyVersion: number) => encodeDetails({ v: 1, artifactId: id, bodyVersion,
            provenance: { savedBy: { kind: 'person', accountId: owner.id } } });
        const inventory = () => inTx(tx => readArtifactAccountEncryptionMigrationInventoryInTx({ tx, accountId: owner.id, limit: 10 }));
        const readStored = () => db.artifact.findUniqueOrThrow({ where: { id }, include: { revisions: true } });
        const sealingKey = { id: 'before', secret: crypto.randomUUID() };
        try {
            await initEncrypt(undefined, { active: sealingKey, previous: [] });
            const sealed = (bodyVersion: number) => storePlainArtifactDbBytes({ accountId: owner.id, artifactId: id,
                field: 'provenance', content: privacyKit.decodeBase64(frame(bodyVersion)) });
            await db.artifact.create({ data: { id, accountId: owner.id, body, headerVersion: 1, bodyVersion: 2,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: 'Stored document' })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                provenance: version === 'current' ? sealed(2) : null,
                revisions: { create: { bodyVersion: 1, body, provenance: version === 'earlier' ? sealed(1) : null } } } });
            const stored = await readStored();
            await initEncrypt(undefined, { active: { id: 'after', secret: crypto.randomUUID() }, previous: [] });
            expect(await inventory()).toBeNull();
            expect(await readStored()).toEqual(stored);
            await initEncrypt(undefined, { active: { id: 'after', secret: crypto.randomUUID() }, previous: [sealingKey] });
            expect((await inventory())?.items).toEqual([expect.objectContaining({ id,
                provenance: version === 'current' ? frame(2) : null,
                revisions: [expect.objectContaining({ bodyVersion: 1, provenance: version === 'earlier' ? frame(1) : null })] })]);
        } finally {
            await initEncrypt();
        }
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
        const metadata = (bodyVersion: number) => ({ v: 1, artifactId: id, bodyVersion, provenance: { savedBy: { kind: 'agent', accountId: owner.id, sessionId: 'original-agent-session' } } });
        const plainHeader = encodePlainArtifactStoredContent({ title: 'Transition' });
        const plainBody1 = encodePlainArtifactStoredContent({ body: 'First' });
        const plainBody2 = encodePlainArtifactStoredContent({ body: 'Second' });
        const plainPrivate1 = encodeDetails(metadata(1));
        const plainPrivate2 = encodeDetails(metadata(2));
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
                    payload: { artifactId: id, principal: { kind: 'account', accountId }, accessLevel: accountId === peer.accountId ? 'admin' : 'view' } });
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
            dataEncryptionKey: await wrap(contentKey, 'artifact'), provenance: await sealDetails('e2ee', metadata(2), contentKey, privateKey), provenanceDataEncryptionKey: await wrap(privateKey, 'artifact-provenance'),
            revisions: [{ bodyVersion: 1, expectedBody: plainBody1, body: await encode({ body: 'First' }, contentKey),
                expectedProvenance: plainPrivate1, provenance: await sealDetails('e2ee', metadata(1), contentKey, privateKey) }],
            recipientKeyEnvelopes: [peerEnvelope, otherEnvelope], blobs: [] };
        const directive = { action: 'migrate', items: [item] } satisfies AccountEncryptionMigrateArtifactsDirective;
        const stale = { ...directive, items: [{ ...item, recipientKeyEnvelopes: [{ ...peerEnvelope,
            recipientContentPublicKeyFingerprint: targetRecipient.bindingFingerprint }, otherEnvelope] }] };
        expect(await inTx(tx => migrateArtifactAccountEncryptionInTx({ tx, accountId: owner.id,
            fromMode: 'plain', toMode: 'e2ee', directive: stale, targetRecipient }))).toMatchObject({ status: 'migration_incomplete' });
        expect(await db.artifactKeyEnvelope.count({ where: { artifactId: id } })).toBe(0);
        expect(await inTx(async tx => {
            const result = await migrateArtifactAccountEncryptionInTx({ tx, accountId: owner.id, fromMode: 'plain', toMode: 'e2ee', directive, targetRecipient });
            if (result.status === 'applied') await tx.account.update({ where: { id: owner.id }, data: { encryptionMode: 'e2ee' } });
            return result;
        })).toEqual({ status: 'applied' });
        expect(await inTx(tx => matchArtifactAccountEncryptionMigrationPostStateInTx({ tx, accountId: owner.id, toMode: 'e2ee', directive }))).toEqual({ status: 'matched' });
        const converted = await db.artifact.findUniqueOrThrow({ where: { id } });
        expect(privacyKit.encodeBase64(new Uint8Array(converted.provenance!))).toBe(item.provenance);
        expect(privacyKit.encodeBase64(new Uint8Array(converted.provenanceDataEncryptionKey!))).toBe(item.provenanceDataEncryptionKey);
        expect(converted.bodyVersion).toBe(2);
        expect(await db.artifactRevision.count({ where: { artifactId: id } })).toBe(1);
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
            expect(census).toMatchObject({ artifactId: id, ownerAccountId: owner.id, access: 'admin',
                callerDataEncryptionKey: peerEnvelope.encryptedDataKey,
                callerProvenanceDataEncryptionKey: peerEnvelope.encryptedProvenanceDataKey });
            expect(census.recipients).toHaveLength(3);
            expect(census.recipients).toEqual(expect.arrayContaining([
                expect.objectContaining({ recipientAccountId: owner.id, encryptedDataKey: item.dataEncryptionKey,
                    encryptedProvenanceDataKey: item.provenanceDataEncryptionKey }),
                ...[peerEnvelope, otherEnvelope].map(envelope => expect.objectContaining({
                    recipientAccountId: envelope.recipientAccountId, encryptedDataKey: envelope.encryptedDataKey,
                    encryptedProvenanceDataKey: envelope.recipientAccountId === peer.accountId ? envelope.encryptedProvenanceDataKey : null,
                })),
            ]));
            if (!summary?.sqlFingerprints) throw new Error('Expected request SQL telemetry');
            expect(summary.sqlFingerprints.filter(query => query.verb === 'SELECT' && query.table === 'ArtifactKeyEnvelope')
                .reduce((count, query) => count + query.count, 0)).toBe(1);
        });
        await db.artifactRevision.update({ where: { artifactId_bodyVersion: { artifactId: id, bodyVersion: 1 } }, data: { provenance: privacyKit.decodeBase64(item.provenance) } });
        expect(await inTx(tx => matchArtifactAccountEncryptionMigrationPostStateInTx({ tx, accountId: owner.id, toMode: 'e2ee', directive }))).toEqual({ status: 'mismatch' });
    });

    it('opens and edits a converted 0.2 document while stripping only the three obsolete filing fields', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain', ...createSignedAccountContentBinding() } });
        const id = crypto.randomUUID();
        const header = { title: null, folderId: 'old-library-folder', tags: ['old-tag'],
            origin: { kind: 'manual' }, futureField: { keep: true } };
        const developedHeader = { ...header, returned: { obsolete: true }, projectKey: '/old/project', projectSourceId: 'old-source' };
        expect(stripArtifactVersionDetailsFromHeaderV1(developedHeader)).toEqual(header);
        expect(decodePlainArtifactStoredContent(privacyKit.encodeBase64(stripPlainArtifactHeaderLocation(
            privacyKit.decodeBase64(encodePlainArtifactStoredContent(developedHeader)),
        )))).toEqual(header);
        const contentKey = tweetnacl.randomBytes(32);
        const wrap = sealLegacyArtifactKey(contentKey, owner.contentPublicKey!);
        const encrypt = async (value: object) => new Uint8Array(await sealSessionDataKeyBundleV0(value, contentKey));
        await db.artifact.create({ data: { id, accountId: owner.id, headerVersion: 1, bodyVersion: 1,
            header: await encrypt(header), body: await encrypt({ body: 'Earlier prompt' }), dataEncryptionKey: privacyKit.decodeBase64(wrap) } });
        const body = encodePlainArtifactStoredContent({ body: 'Earlier prompt' });
        expect(await inTx(tx => convertReleasedArtifactsToPlainInTx(tx, owner.id, [{ artifactId: id, expectedHeaderVersion: 1,
            expectedBodyVersion: 1, expectedDataEncryptionKey: wrap, header: encodePlainArtifactStoredContent(header), body }])))
            .toBe('applied');
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const url = `/v1/artifacts/${id}`;
            const headers = { 'x-test-user-id': owner.id };
            const initial = await app.inject({ url, headers });
            expect(initial.statusCode, initial.body).toBe(200);
            expect(initial.json()).toMatchObject({ bodyVersion: 2, headerVersion: 2, body, provenance: null });
            expect(decodePlainArtifactStoredContent(initial.json().header)).toEqual(header);
            const edited = await app.inject({ method: 'POST', url, headers, payload: { expectedHeaderVersion: 2, expectedBodyVersion: 2,
                body: encodePlainArtifactStoredContent({ body: 'Edited prompt' }) } });
            expect(edited.statusCode, edited.body).toBe(200);
            const reopened = await app.inject({ url, headers });
            expect(reopened.json()).toMatchObject({ bodyVersion: 3, provenance: null });
            expect(decodePlainArtifactStoredContent(reopened.json().header)).toEqual(header);
        });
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
                provenance: encodeDetails(details(1)),
            } });
            expect(created.statusCode, created.body).toBe(200);
            await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: id, accountId: reader.id, accessLevel,
                createdByAccountId: owner.id } });
            const updated = await app.inject({ method: 'POST', url, headers: ownerHeaders, payload: {
                body: encodePlainArtifactStoredContent({ body: 'Second' }), expectedBodyVersion: 1,
                provenance: encodeDetails(details(2)),
            } });
            expect(updated.statusCode, updated.body).toBe(200);
            const head = await app.inject({ method: 'GET', url, headers: readerHeaders });
            expect(head.statusCode, head.body).toBe(200);
            expect(decodeDetails(id, head.json().bodyVersion, head.json().provenance)).toEqual(expected(2));
            const list = await app.inject({ method: 'GET', url: '/v1/artifacts', headers: readerHeaders });
            expect(list.statusCode, list.body).toBe(200);
            const listed = list.json().find((row: { id: string }) => row.id === id);
            expect(decodeDetails(id, listed.bodyVersion, listed.provenance)).toEqual(expected(2));
            const history = await app.inject({ method: 'GET', url: `${url}/revisions`, headers: readerHeaders });
            expect(history.statusCode, history.body).toBe(200);
            expect(history.json().revisions.map((revision: { provenance: string; bodyVersion: number }) => decodeDetails(id, revision.bodyVersion, revision.provenance)))
                .toEqual([expected(1)]);
            const old = await app.inject({ method: 'GET', url: `${url}/revisions/1`, headers: readerHeaders });
            expect(old.statusCode, old.body).toBe(200);
            expect(decodeDetails(id, 1, old.json().provenance)).toEqual(expected(1));
            const published = events.mock.calls.map(([event]) => event).find(event =>
                event.userId === reader.id && event.payload.body.t === 'update-artifact')?.payload.body;
            expect(published?.t).toBe('update-artifact');
            if (published?.t !== 'update-artifact' || !published.provenance) throw new Error('Expected published version details');
            expect(decodeDetails(id, 2, published.provenance)).toEqual(expected(2));
        });
    });

    it('keeps pictures out of a Project member’s reads and lists even when their provenance names the Project', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Shared workspace' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner' },
            { teamId: team.id, accountId: member.id, role: 'member' },
        ] });
        const serverId = 'home';
        const project = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, requestKey: crypto.randomUUID(), name: 'Shared workspace', audience: [],
            owner: { kind: 'team', teamId: team.id },
            repository: { provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub',
                baseUrl: 'https://github.com' }, repository: { nameWithOwner: 'example/workspace',
                cloneUrl: 'https://github.com/example/workspace.git', visibility: 'private' }, protocol: 'https' },
        }));
        if (!project.ok) throw new Error(project.error);
        const projectSourceId = project.source.id;
        expect(await inTx(tx => readProjectSourceInTx(tx, member.id, { serverId, sourceId: projectSourceId })))
            .toMatchObject({ ok: true, source: { id: projectSourceId } });

        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const headers = (accountId: string) => ({ 'x-test-user-id': accountId });
            for (const filing of [undefined, { projectSourceId, projectKey: crypto.randomUUID() }]) {
                const artifactId = crypto.randomUUID();
                const source = { machineId: 'owner-machine', sessionId: 'owner-session', path: 'picture.svg', sha: 'a'.repeat(64) };
                const provenance = encodeDetails({ v: 1, artifactId, bodyVersion: 1, provenance: {
                    source, savedBy: { kind: 'agent', accountId: owner.id, sessionId: source.sessionId }, ...filing,
                } });
                const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: headers(owner.id), payload: {
                    id: artifactId, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, provenance,
                    header: encodePlainArtifactStoredContent({ title: source.path, mime: 'image/svg+xml' }),
                    body: encodePlainArtifactStoredContent({ body: '<svg xmlns="http://www.w3.org/2000/svg"/>' }),
                } });
                expect(created.statusCode, created.body).toBe(200);
                const url = `/v1/artifacts/${artifactId}`;
                const opened = await app.inject({ url, headers: headers(owner.id) });
                expect(opened.statusCode, opened.body).toBe(200);
                expect(decodeDetails(artifactId, 1, opened.json().provenance)?.provenance)
                    .toMatchObject({ source, ...filing });
                for (const candidate of [url, `${url}?projectSourceId=${projectSourceId}`]) {
                    const refused = await app.inject({ url: candidate, headers: headers(member.id) });
                    expect(refused.statusCode, refused.body).toBe(404);
                }
                const ownList = await app.inject({ url: '/v1/artifacts', headers: headers(owner.id) });
                expect(ownList.statusCode, ownList.body).toBe(200);
                expect(ownList.json()).toContainEqual(expect.objectContaining({ id: artifactId }));
                const sharedList = await app.inject({ url: '/v1/artifacts', headers: headers(member.id) });
                expect(sharedList.statusCode, sharedList.body).toBe(200);
                expect(sharedList.json()).toEqual([]);
            }
        });
    });

    it('says a listed Project to its owner, a random one to an Editor and none to a View reader', async () => {
        const [owner, editor, viewer] = await Promise.all(Array.from({ length: 3 },
            () => db.account.create({ data: { encryptionMode: 'plain' } })));
        const encrypted = await createEnrolledE2eeFixtureAccount();
        const unknownMode = await db.account.create({ data: { encryptionMode: 'plain' } });
        const privateProject = '/work/private-project';
        const randomProject = crypto.randomUUID();
        const create = async (projectKey?: string) => {
            const id = crypto.randomUUID();
            await db.artifact.create({ data: {
                id, accountId: owner.id, headerVersion: 1, bodyVersion: 1,
                header: storePlainArtifactDbBytes({ accountId: owner.id, artifactId: id, field: 'header',
                    content: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: 'Result' })) })!,
                body: storePlainArtifactDbBytes({ accountId: owner.id, artifactId: id, field: 'body',
                    content: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'Document' })) })!,
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                ...(projectKey ? { provenance: storePlainArtifactDbBytes({ accountId: owner.id, artifactId: id, field: 'provenance',
                    content: privacyKit.decodeBase64(encodeDetails({ v: 1, artifactId: id, bodyVersion: 1,
                        provenance: { projectKey } })) }) } : {}),
                grants: { create: [
                    { principalKind: 'account', accountId: editor.id, accessLevel: 'edit' },
                    { principalKind: 'account', accountId: viewer.id, accessLevel: 'view' },
                ] },
            } });
            return id;
        };
        const privateId = await create(privateProject);
        const randomId = await create(randomProject);
        await withAuthenticatedTestApp(async app => {
            app.get<{ Querystring: { projectKey?: string } }>('/test-project-artifacts', {
                preHandler: app.authenticate,
            }, request => listHomeActionArtifacts(request, { ...request.query, includeFiling: true },
                request.userId === unknownMode.id ? undefined : request.userId === encrypted.id ? "e2ee" : "plain"));
        }, async app => {
            const list = async (accountId: string, projectKey?: string) => {
                const response = await app.inject({ url: '/test-project-artifacts',
                    ...(projectKey ? { query: { projectKey } } : {}), headers: { 'x-test-user-id': accountId } });
                expect(response.statusCode, response.body).toBe(200);
                return response.json();
            };
            const filed = async (accountId: string) => Object.fromEntries((await list(accountId)).result.items
                .map((item: { artifactId: string; filing?: unknown }) => [item.artifactId, item.filing ?? 'unknown']));
            expect(await list(owner.id, privateProject)).toMatchObject({ ok: true, result: { items: [{ artifactId: privateId }] } });
            for (const accountId of [editor.id, viewer.id]) {
                expect(await list(accountId, privateProject)).toEqual({ ok: true, result: { items: [] } });
            }
            for (const accountId of [owner.id, editor.id, viewer.id]) {
                const result = await list(accountId, randomProject);
                expect(result).toMatchObject({ ok: true, result: { items: [{ artifactId: randomId }] } });
                expect(result.result.items[0]).not.toHaveProperty('provenance');
            }
            const unfiledId = await create();
            expect(await filed(owner.id)).toEqual({ [privateId]: { projectKey: privateProject }, [randomId]: { projectKey: randomProject }, [unfiledId]: {} });
            // An Editor isn't told that a private Project exists, so an empty answer would be a guess.
            expect(await filed(editor.id)).toEqual({ [privateId]: 'unknown', [randomId]: { projectKey: randomProject }, [unfiledId]: 'unknown' });
            expect(await filed(viewer.id)).toEqual({ [privateId]: 'unknown', [randomId]: 'unknown', [unfiledId]: 'unknown' });
            expect(await list(owner.id, crypto.randomUUID())).toEqual({ ok: true, result: { items: [] } });
            expect(await list(encrypted.id, privateProject)).toMatchObject({ ok: false, errorCode: 'client_required' });
            // Without a known mode the Home can't tell whether it reads every Project, so an empty list would be a guess.
            expect(await list(unknownMode.id, privateProject)).toMatchObject({ ok: false, errorCode: 'client_required' });
        });
    });

    it('drops an Edit reader’s submitted source and retains the old version’s source for its manager', async () => {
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
                provenance: encodeDetails(original),
            } });
            expect(created.statusCode, created.body).toBe(200);
            await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: id, accountId: editor.id, accessLevel: 'edit',
                createdByAccountId: owner.id } });
            const payload = { body: body2, expectedBodyVersion: 1, provenance: encodeDetails(replacement) };
            const update = await app.inject({ method: 'POST', url, headers: editorHeaders, payload });
            expect(update.statusCode, update.body).toBe(200);
            expect(update.json()).toMatchObject({ success: true, bodyVersion: 2 });
            const head = await app.inject({ method: 'GET', url, headers: ownerHeaders });
            expect(head.statusCode, head.body).toBe(200);
            expect(decodeDetails(id, head.json().bodyVersion, head.json().provenance)).toEqual({ ...replacement, provenance: { savedBy: { kind: 'agent', accountId: editor.id } } });
            const old = await app.inject({ method: 'GET', url: `${url}/revisions/1`, headers: ownerHeaders });
            expect(old.statusCode, old.body).toBe(200);
            expect(decodeDetails(id, 1, old.json().provenance)).toEqual(original);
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
                provenance: encodeDetails(details(original)),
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
                return decodeDetails(id, 1, response.json().provenance);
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
                    provenance: encodeDetails(details(provenance)),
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
        const author = { kind: 'agent', accountId: owner.id, sessionId: 'original-agent' };
        const original = { savedBy: author, checks: { by: author, at: 1, items: [{ name: 'Owner check', outcome: 'passed' }] } };
        const details = (bodyVersion: number, provenance: unknown) =>
            encodeDetails({ v: 1, artifactId: id, bodyVersion, provenance });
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
            const shortened = { ...original, checks: { ...original.checks, by: { kind: 'agent', accountId: owner.id } } };
            const carried = await saveHeader(1, shortened);
            expect(carried.json()).toMatchObject({ success: true, headerVersion: 2, bodyVersion: 1 });
            const forged = await saveHeader(2, { ...original, checks: { ...original.checks, at: 2 } });
            expect.soft(forged.statusCode, forged.body).toBe(400);
            const saved = await app.inject({ method: 'GET', url, headers: ownerHeaders });
            expect.soft(decodeDetails(id, 1, saved.json().provenance)).toEqual({
                v: 1, artifactId: id, bodyVersion: 1, provenance: original,
            });

            const impersonatedBody = await app.inject({ method: 'POST', url, headers: editorHeaders, payload: {
                body: encodePlainArtifactStoredContent({ body: 'Written by the editor' }), expectedBodyVersion: 1,
                provenance: details(2, { savedBy: author }),
            } });
            expect.soft(impersonatedBody.statusCode, impersonatedBody.body).toBe(400);
            const editorAgent = { kind: 'agent', accountId: editor.id, sessionId: 'edit-session' };
            const honest = await app.inject({ method: 'POST', url, headers: editorHeaders, payload: {
                body: encodePlainArtifactStoredContent({ body: 'Written by the editor' }), expectedBodyVersion: 1,
                provenance: details(2, { savedBy: editorAgent }),
            } });
            expect(honest.json()).toMatchObject({ success: true, bodyVersion: 2 });
            const restore = (savedBy: unknown) => app.inject({ method: 'POST', url: `${url}/revisions/1/restore`,
                headers: ownerHeaders, payload: { header: retitled,
                    expectedHeaderVersion: carried.json().headerVersion, expectedBodyVersion: 2,
                    provenance: details(3, { savedBy, restoredFromBodyVersion: 1 }) } });
            const refusedRestore = await restore(editorAgent);
            expect.soft(refusedRestore.statusCode, refusedRestore.body).toBe(400);
            const restored = await restore(author);
            expect(restored.json()).toMatchObject({ success: true, bodyVersion: 3 });
            const restoredHead = await app.inject({ method: 'GET', url, headers: editorHeaders });
            expect(decodeDetails(id, 3, restoredHead.json().provenance)?.provenance).toEqual({
                savedBy: { kind: 'agent', accountId: owner.id }, restoredFromBodyVersion: 1,
            });
        });
    });

    it('allows the recorded skill creator to carry forward and refuses new attribution to another Account', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const editor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        const url = `/v1/artifacts/${id}`;
        const ownerHeaders = { 'x-test-user-id': owner.id };
        const editorHeaders = { 'x-test-user-id': editor.id };
        const originalCreator = { kind: 'agent', accountId: owner.id, sessionId: 'skill-author' };
        const writer = { kind: 'person', accountId: editor.id };
        const details = (bodyVersion: number, skillCreator: unknown) =>
            encodeDetails({ v: 1, artifactId: id, bodyVersion, provenance: { savedBy: bodyVersion === 1 ? originalCreator : writer, skillCreator } });
        const body = encodePlainArtifactStoredContent({ body: 'Skill instructions' });
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: ownerHeaders, payload: {
                id, header: encodePlainArtifactStoredContent({ kind: 'text', title: 'Skill instructions' }),
                body, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, provenance: details(1, originalCreator),
            } });
            expect(created.statusCode, created.body).toBe(200);
            await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: id, accountId: editor.id, accessLevel: 'edit',
                createdByAccountId: owner.id } });
            const save = (skillCreator: unknown) => app.inject({ method: 'POST', url, headers: editorHeaders, payload: {
                body, expectedBodyVersion: 1, provenance: details(2, skillCreator),
            } });
            const forged = await save({ kind: 'person', accountId: owner.id });
            expect(forged.statusCode, forged.body).toBe(400);
            const carried = await save({ kind: 'agent', accountId: owner.id });
            expect(carried.json()).toMatchObject({ success: true, bodyVersion: 2 });
            const head = await app.inject({ method: 'GET', url, headers: ownerHeaders });
            expect(decodeDetails(id, 2, head.json().provenance)?.provenance).toEqual({ savedBy: writer, skillCreator: originalCreator });
            expect.soft(readArtifactRevisionDetailsFrameV1({ mode: 'plain', provenance: head.json().provenance })?.managers?.from).toBe(1);
            const changed = await app.inject({ method: 'POST', url, headers: editorHeaders, payload: {
                body, expectedBodyVersion: 2, provenance: details(3, writer),
            } });
            expect(changed.json()).toMatchObject({ success: true, bodyVersion: 3 });
            const updated = await app.inject({ method: 'GET', url, headers: ownerHeaders });
            expect(decodeDetails(id, 3, updated.json().provenance)?.provenance).toEqual({ savedBy: writer, skillCreator: writer });
        });
    });

    it.each(['random', 'imported'] as const)('handles %s Project filing submitted by a plain Edit grantee', async kind => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const editor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        const header = encodePlainArtifactStoredContent({ title: 'Design' });
        const url = `/v1/artifacts/${id}`;
        const as = (accountId: string) => ({ 'x-test-user-id': accountId });
        const ownerFacts = { savedBy: { kind: 'person' as const, accountId: owner.id } };
        const frame = buildPlainArtifactRevisionFrameV1({ artifactId: id, bodyVersion: 1, provenance: ownerFacts });
        if (frame.readers?.t !== 'plain') throw new Error('Expected readers part');
        const reader = frame.readers;
        const projectKey = kind === 'random' ? crypto.randomUUID() + ':self:2' : '/work/legacy-project';
        const projectSourceId = kind === 'random' ? 'project-' + crypto.randomUUID() : 'https://code.example/legacy';
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: as(owner.id), payload: {
                id, header, body: encodePlainArtifactStoredContent({ body: 'Design' }),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, provenance: encodeArtifactRevisionDetailsFrameV1('plain', frame),
            } });
            expect(created.statusCode, created.body).toBe(200);
            for (const [accountId, accessLevel] of [[editor.id, 'edit'], [viewer.id, 'view']] as const) {
                await db.artifactGrant.create({ data: { artifactId: id, principalKind: 'account', accountId, accessLevel, createdByAccountId: owner.id } });
            }
            // Exercise the Home boundary directly, including an editor putting imported values in the reader slot.
            Object.assign(reader.v.facts, { projectKey, projectSourceId });
            const edited = await app.inject({ method: 'POST', url, headers: as(editor.id), payload: {
                header, expectedMetadataRevision: { bodyVersion: 1, headerVersion: 1 },
                provenance: encodeArtifactRevisionDetailsFrameV1('plain', frame),
            } });
            expect(edited.statusCode, edited.body).toBe(200);
            for (const accountId of [owner.id, viewer.id]) {
                const read = await app.inject({ method: 'GET', url, headers: as(accountId) });
                expect(read.statusCode, read.body).toBe(200);
                expect(decodeDetails(id, 1, read.json().provenance)?.provenance)
                    .toEqual(kind === 'random' ? { ...ownerFacts, projectKey, projectSourceId } : ownerFacts);
            }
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
                provenance: encodeDetails(original),
            } });
            expect(created.statusCode, created.body).toBe(200);
            await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: id, accountId: editor.id, accessLevel: 'edit',
                createdByAccountId: owner.id } });
            const opened = await app.inject({ method: 'GET', url, headers: editorHeaders });
            expect(opened.statusCode, opened.body).toBe(200);
            expect(decodeDetails(id, 1, opened.json().provenance)).toEqual({ ...original, provenance: { savedBy: { kind: 'agent', accountId: owner.id } } });

            const checker = { kind: 'person', accountId: editor.id };
            const checks = { by: checker, at: 1, items: [{ name: 'Links open', outcome: 'passed' }] };
            const result = await app.inject({ method: 'POST', url, headers: editorHeaders, payload: {
                header, expectedMetadataRevision: { headerVersion: 1, bodyVersion: 1 },
                provenance: encodeDetails({ ...original, provenance: { savedBy: checker, checks } }),
            } });
            expect(result.statusCode, result.body).toBe(200);
            expect(result.json()).toMatchObject({ success: true, bodyVersion: 1 });
            const read = await app.inject({ method: 'GET', url, headers: ownerHeaders });
            expect(decodeDetails(id, 1, read.json().provenance)).toEqual({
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
                ...(hasDetails ? { provenance: encodeDetails(original) } : {}),
            } });
            expect(created.statusCode, created.body).toBe(200);
            await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: id, accountId: editor.id, accessLevel: 'edit',
                createdByAccountId: owner.id } });
            const save = (headerVersion: number, provenance?: string) => app.inject({ method: 'POST', url, headers: editorHeaders, payload: {
                header, expectedMetadataRevision: { headerVersion, bodyVersion: 1 }, provenance,
            } });
            expect((await save(1)).json()).toMatchObject({ success: true, headerVersion: 2, bodyVersion: 1 });
            const submitted = { ...original, provenance: { savedBy, skillCreator: { kind: 'person', accountId: editor.id }, restoredFromBodyVersion: 1 } };
            const result = await save(2, encodeDetails(submitted));
            expect(result.statusCode, result.body).toBe(200);
            expect(result.json()).toMatchObject({ success: true, headerVersion: 3, bodyVersion: 1 });
            const read = await app.inject({ method: 'GET', url, headers: ownerHeaders });
            expect(read.statusCode, read.body).toBe(200);
            expect(read.json().headerVersion).toBe(3);
            expect(read.json().provenance && decodeDetails(id, 1, read.json().provenance)).toEqual(hasDetails ? original : null);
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

    it.each(['account', 'team'] as const)('adds the first managers key to a readers-only encrypted %s document', async ownerKind => {
        const owner = await createEnrolledE2eeFixtureAccount();
        const team = ownerKind === 'team' ? await db.team.create({ data: { name: 'Release notes',
            memberships: { create: { accountId: owner.id, role: 'admin' } } } }) : null;
        const recipient = await currentRecipientSealer(owner.id);
        const artifactId = crypto.randomUUID();
        const contentKey = tweetnacl.randomBytes(32);
        const seal = async (value: unknown) =>
            privacyKit.encodeBase64(await sealSessionDataKeyBundleV0(value, contentKey));
        const provenance = await sealArtifactPrivateRevisionMetadata({
            mode: 'e2ee', artifactId, bodyVersion: 1, sealReaders: seal,
            provenance: { savedBy: { kind: 'person', accountId: owner.id } },
        });
        expect(provenance).toEqual(expect.any(String));

        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const headers = { 'x-test-user-id': owner.id };
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers, payload: {
                id: artifactId, ...(team ? { owner: { kind: 'team', teamId: team.id } } : {}), header: await seal({ title: 'Result' }), body: await seal({ body: 'Content' }),
                dataEncryptionKey: await recipient.seal(contentKey, 'artifact'),
                expectedOwnerContentPublicKeyFingerprint: recipient.fingerprint,
                provenance,
            } });
            expect(created.statusCode, created.body).toBe(200);
            const opened = await app.inject({ method: 'GET', url: `/v1/artifacts/${artifactId}`, headers });
            expect(opened.statusCode, opened.body).toBe(200);
            expect(opened.json()).toMatchObject({ provenance, provenanceDataEncryptionKey: null });

            const detailsKey = tweetnacl.randomBytes(32);
            const firstManagerDetails = await sealArtifactPrivateRevisionMetadata({
                mode: 'e2ee', artifactId, bodyVersion: 1, sealReaders: seal,
                sealManagers: async value => privacyKit.encodeBase64(await sealSessionDataKeyBundleV0(value, detailsKey)),
                provenance: { savedBy: { kind: 'person', accountId: owner.id }, projectSourceId: 'old-source-name' },
            });
            const keyEnvelope = await recipient.seal(detailsKey, 'artifact-provenance');
            const filed = await app.inject({ method: 'POST', url: `/v1/artifacts/${artifactId}`, headers, payload: {
                header: await seal({ title: 'Result' }), expectedMetadataRevision: { headerVersion: 1, bodyVersion: 1 },
                provenance: firstManagerDetails, provenanceDataEncryptionKey: keyEnvelope,
                expectedOwnerContentPublicKeyFingerprint: recipient.fingerprint,
            } });
            expect(filed.statusCode, filed.body).toBe(200);
            expect(filed.json()).toMatchObject({ success: true, headerVersion: 2, bodyVersion: 1 });
            const afterFiling = await app.inject({ method: 'GET', url: `/v1/artifacts/${artifactId}`, headers });
            expect(afterFiling.json()).toMatchObject({ provenance: firstManagerDetails, provenanceDataEncryptionKey: keyEnvelope });
        });
    });

    it('refuses malformed ciphertext inside an encrypted readers frame', async () => {
        const owner = await createEnrolledE2eeFixtureAccount();
        const recipient = await currentRecipientSealer(owner.id);
        const artifactId = crypto.randomUUID();
        const contentKey = tweetnacl.randomBytes(32);
        const ciphertext = privacyKit.encodeBase64(await sealSessionDataKeyBundleV0({ title: 'Result' }, contentKey));
        const provenance = encodeArtifactRevisionDetailsFrameV1('e2ee', { readers: { t: 'encrypted', c: 'bad!' } });

        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const response = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: { 'x-test-user-id': owner.id }, payload: {
                id: artifactId, header: ciphertext, body: ciphertext,
                dataEncryptionKey: await recipient.seal(contentKey, 'artifact'),
                expectedOwnerContentPublicKeyFingerprint: recipient.fingerprint,
                provenance,
            } });
            expect(response.statusCode, response.body).toBe(400);
            expect(await db.artifact.findUnique({ where: { id: artifactId } })).toBeNull();
        });
    });

    it('keeps sealed personal revision details with managers through saves and changes of grant', async () => {
        const events = vi.spyOn(eventRouter, 'emitUpdate').mockImplementation(() => {});
        const [owner, editor, viewer, admin] = await Promise.all(Array.from({ length: 4 }, () => createEnrolledE2eeFixtureAccount()));
        const sealers = new Map(await Promise.all([owner, editor, viewer, admin].map(async account =>
            [account.id, await currentRecipientSealer(account.id)] as const)));
        const contentKey = tweetnacl.randomBytes(32);
        const privateKey = tweetnacl.randomBytes(32);
        const encode = async (value: unknown, key: Uint8Array) => privacyKit.encodeBase64(new Uint8Array(await sealSessionDataKeyBundleV0(value, key)));
        const id = crypto.randomUUID();
        const headers = (accountId: string) => ({ 'x-test-user-id': accountId });
        const ownerWrap = await sealers.get(owner.id)!.seal(privateKey, 'artifact-provenance');
        const author = { kind: 'agent', accountId: owner.id, sessionId: 'original-agent' } as const;
        const seal = (bodyVersion: number, provenance: unknown) => sealArtifactPrivateRevisionMetadata({
            artifactId: id, bodyVersion, mode: 'e2ee', provenance: ArtifactPrivateRevisionMetadataV1Schema.shape.provenance.parse(provenance),
            sealManagers: value => encode(value, privateKey), sealReaders: value => encode(value, contentKey),
        });
        const frame = (provenance: string | null) => readArtifactRevisionDetailsFrameV1({ mode: 'e2ee', provenance })!;
        const encodeFrame = (parts: Parameters<typeof encodeArtifactRevisionDetailsFrameV1>[1]) => encodeArtifactRevisionDetailsFrameV1('e2ee', parts);
        const readersOnly = (provenance: string | null) => encodeFrame({ readers: frame(provenance).readers });
        const details = (bodyVersion: number) => seal(bodyVersion, {
            savedBy: author, skillCreator: author, source: { machineId: 'owner-computer', path: '/work/result', sha: 'a'.repeat(64), sessionId: 'original-agent' },
            checks: { by: author, at: 4, items: [{ name: 'Owner check', outcome: 'passed' }] },
        });
        const [first, second, firstBody, secondBody] = await Promise.all([
            details(1), details(2), encode({ body: 'Original' }, contentKey), encode({ body: 'Second' }, contentKey),
        ]);
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const url = `/v1/artifacts/${id}`;
            const request = async (accountId: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => {
                const response = await app.inject({ method, url, headers: headers(accountId), ...(payload ? { payload } : {}) });
                expect(response.statusCode, response.body).toBe(200);
                return response.json();
            };
            const created = await request(owner.id, 'POST', '/v1/artifacts', {
                id, header: await encode({ title: 'Result' }, contentKey), body: firstBody,
                dataEncryptionKey: await sealers.get(owner.id)!.seal(contentKey, 'artifact'), provenance: first,
                provenanceDataEncryptionKey: ownerWrap, expectedOwnerContentPublicKeyFingerprint: sealers.get(owner.id)!.fingerprint,
            });
            const grant = (accountId: string, accessLevel: 'view' | 'edit' | 'admin') => request(owner.id, 'PUT', `${url}/access/grants`,
                { artifactId: id, principal: { kind: 'account', accountId }, accessLevel });
            for (const [account, level] of [[editor, 'edit'], [viewer, 'view'], [admin, 'admin']] as const) {
                await makeShareEligibleForTest(owner.id, account.id);
                await grant(account.id, level);
            }
            const census = async () => ArtifactAccessRecipientCensusResponseV1Schema.parse(await request(owner.id, 'GET', `${url}/access/recipients`));
            const envelopes = new Map(await Promise.all([editor, viewer, admin].map(async account => {
                const sealer = sealers.get(account.id)!;
                return [account.id, { recipientAccountId: account.id, recipientContentPublicKeyFingerprint: sealer.fingerprint,
                    encryptedDataKey: await sealer.seal(contentKey, 'artifact'), encryptedProvenanceDataKey: await sealer.seal(privateKey, 'artifact-provenance') }] as const;
            })));
            const { encryptedProvenanceDataKey: _unused, ...contentOnly } = envelopes.get(viewer.id)!;
            // A pre-upgrade editor already has a stored copy. Home must stop serving it.
            const legacyEditor = envelopes.get(editor.id)!;
            await db.artifactKeyEnvelope.create({ data: { artifactId: id, recipientAccountId: editor.id,
                recipientContentPublicKeyFingerprint: legacyEditor.recipientContentPublicKeyFingerprint,
                encryptedDataKey: privacyKit.decodeBase64(legacyEditor.encryptedDataKey),
                encryptedProvenanceDataKey: privacyKit.decodeBase64(legacyEditor.encryptedProvenanceDataKey) } });
            const commit = (...recipientKeyEnvelopes: object[]) => request(owner.id, 'POST', `${url}/access/key-envelopes`, {
                artifactId: id, expectedDataEncryptionKey: created.dataEncryptionKey,
                expectedProvenanceDataEncryptionKey: ownerWrap, recipientKeyEnvelopes,
            });
            const flags = async () => Object.fromEntries((await census()).recipients.map(row => [row.recipientAccountId, row.canReadProvenance]));
            expect(await flags()).toStrictEqual({ [owner.id]: true, [editor.id]: false, [viewer.id]: false, [admin.id]: true });
            // An older device can still deliver content even if it supplies an extra private wrap.
            await commit(envelopes.get(viewer.id)!, envelopes.get(admin.id)!);
            expect((await census()).recipients.find(row => row.recipientAccountId === viewer.id)).toMatchObject({
                encryptedDataKey: contentOnly.encryptedDataKey, encryptedProvenanceDataKey: null,
            });
            expect((await request(owner.id, 'GET', '/v1/artifacts/access/recipients/owed')).items).toStrictEqual([]);
            events.mockClear();
            const bodySave = { expectedHeaderVersion: created.headerVersion, expectedBodyVersion: 1, body: secondBody, provenance: second };
            expect(await request(owner.id, 'POST', url, bodySave)).toMatchObject({ success: true, bodyVersion: 2 });
            const persisted = await db.artifact.findUniqueOrThrow({ where: { id } });
            const kept = await db.artifactRevision.findMany({ where: { artifactId: id } });
            expect(await request(owner.id, 'GET', '/v1/artifacts/storage/usage')).toMatchObject({
                usedBytes: persisted.header.byteLength + persisted.body.byteLength + (persisted.provenance?.byteLength ?? 0)
                    + kept.reduce((sum, item) => sum + item.body.byteLength + (item.provenance?.byteLength ?? 0), 0),
            });
            expect(await request(owner.id, 'POST', url, bodySave)).toMatchObject({ success: false, error: 'version-mismatch' });
            let currentDetails = second;
            const read = async (accountId: string, detailsKey: string | null) => {
                const version = await request(accountId, 'GET', url);
                const { revisions } = await request(accountId, 'GET', `${url}/revisions`);
                const earlier = await request(accountId, 'GET', `${url}/revisions/1`);
                expect({ version: { body: version.body, provenance: version.provenance, key: version.provenanceDataEncryptionKey },
                    revisions: revisions.map(({ bodyVersion, provenance }: { bodyVersion: number; provenance: string | null }) => ({ bodyVersion, provenance })),
                    earlier: { body: earlier.body, provenance: earlier.provenance } }).toStrictEqual({
                    version: { body: secondBody, provenance: detailsKey ? currentDetails : readersOnly(currentDetails), key: detailsKey },
                    revisions: [{ bodyVersion: 1, provenance: detailsKey ? first : readersOnly(first) }],
                    earlier: { body: firstBody, provenance: detailsKey ? first : readersOnly(first) },
                });
            };
            for (const [account, key] of [[owner, ownerWrap], [editor, null], [viewer, null],
                [admin, envelopes.get(admin.id)!.encryptedProvenanceDataKey]] as const) {
                await read(account.id, key);
                const update = events.mock.calls.map(([event]) => event).find(event =>
                    event.userId === account.id && event.payload.body.t === 'update-artifact');
                expect(update?.payload.body).toMatchObject({ provenance: key ? second : readersOnly(second), provenanceDataEncryptionKey: key });
            }
            await grant(viewer.id, 'edit');
            await read(viewer.id, null);
            await grant(viewer.id, 'admin');
            expect((await census()).recipients.find(row => row.recipientAccountId === viewer.id)).toMatchObject({
                canReadProvenance: true, encryptedProvenanceDataKey: null,
            });
            await read(viewer.id, null);
            const head = await request(viewer.id, 'GET', url);
            const shortened = await seal(2, {
                savedBy: author,
                source: { machineId: 'replacement', path: '/other/result', sha: 'b'.repeat(64), sessionId: 'untrusted' },
                checks: { by: { kind: 'person', accountId: viewer.id }, at: 5, items: [{ name: 'New check', outcome: 'passed' }] },
            });
            currentDetails = encodeFrame({ managers: frame(second).managers, readers: frame(shortened).readers });
            expect(await request(viewer.id, 'POST', url, { header: head.header, provenance: shortened,
                expectedMetadataRevision: { headerVersion: head.headerVersion, bodyVersion: head.bodyVersion } }))
                .toMatchObject({ success: true, headerVersion: head.headerVersion + 1, bodyVersion: 2 });
            await read(owner.id, ownerWrap);
            await commit(envelopes.get(viewer.id)!);
            await read(viewer.id, envelopes.get(viewer.id)!.encryptedProvenanceDataKey);
            await grant(viewer.id, 'view');
            await read(viewer.id, null);
            const edited = await encode({ body: 'Edited' }, contentKey);
            const staleClientDetails = await details(3);
            expect(await request(editor.id, 'POST', url, { expectedHeaderVersion: head.headerVersion + 1, expectedBodyVersion: 2, body: edited, provenance: staleClientDetails }))
                .toMatchObject({ success: true, bodyVersion: 3 });
            const visible = await request(owner.id, 'GET', url);
            expect({ body: visible.body, provenance: visible.provenance, key: visible.provenanceDataEncryptionKey }).toStrictEqual({
                body: edited, key: ownerWrap,
                provenance: encodeFrame({ managers: { ...frame(second).managers!, from: 2 }, readers: frame(staleClientDetails).readers }),
            });
            expect((await request(owner.id, 'GET', `${url}/revisions/1`)).provenance).toBe(first);
        });
    });

    it('keeps the later filing when concurrent saves collide and a stale writer retries', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        const headers = { 'x-test-user-id': owner.id };
        const body = encodePlainArtifactStoredContent({ body: 'Concurrent document' });
        const details = (bodyVersion: number, projectKey: string) =>
            encodeDetails({ v: 1, artifactId: id, bodyVersion, provenance: { projectKey } });
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const url = `/v1/artifacts/${id}`;
            expect((await app.inject({ method: 'POST', url: '/v1/artifacts', headers, payload: {
                id, header: encodePlainArtifactStoredContent({ title: 'Concurrent document' }), body,
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, provenance: details(1, '/private/initial'),
            } })).statusCode).toBe(200);
            const edit = (bodyVersion: number, projectKey?: string) => app.inject({ method: 'POST', url, headers, payload: {
                expectedBodyVersion: bodyVersion, body,
                ...(projectKey ? { provenance: details(bodyVersion + 1, projectKey) } : {}),
            } });
            const [filed, unfiled] = await Promise.all([edit(1, '/private/later'), edit(1)]);
            expect([filed, unfiled].filter(reply => reply.json().success)).toHaveLength(1);
            const retry = await (filed.json().success ? edit(2) : edit(2, '/private/later'));
            expect(retry.json()).toMatchObject({ success: true, bodyVersion: 3 });
            const reopened = await app.inject({ url, headers });
            expect.soft(decodeDetails(id, 3, reopened.json().provenance)?.provenance).toEqual({ projectKey: '/private/later' });
            expect((await edit(3)).json()).toMatchObject({ success: true, bodyVersion: 4 });
            const savedAgain = await app.inject({ url, headers });
            expect(decodeDetails(id, 4, savedAgain.json().provenance)?.provenance).toEqual({ projectKey: '/private/later' });
        });
    });

    it.each(['plain', 'e2ee'] as const)('carries %s private filing through two Edit saves and pruning, then moves and clears it', async mode => {
        const events = vi.spyOn(eventRouter, 'emitUpdate').mockImplementation(() => {});
        const createAccount = () => mode === 'e2ee' ? createEnrolledE2eeFixtureAccount()
            : db.account.create({ data: { encryptionMode: 'plain' } });
        const [owner, editor, viewer] = await Promise.all([createAccount(), createAccount(), createAccount()]);
        const contentKey = tweetnacl.randomBytes(32);
        const managerKey = tweetnacl.randomBytes(32);
        const id = crypto.randomUUID();
        const encode = async (value: unknown, key: Uint8Array) => mode === 'plain' ? encodePlainArtifactStoredContent(value)
            : privacyKit.encodeBase64(new Uint8Array(await sealSessionDataKeyBundleV0(value, key)));
        const seal = (bodyVersion: number, projectKey?: string) => sealArtifactPrivateRevisionMetadata({
            mode, artifactId: id, bodyVersion, writeManagers: true,
            provenance: projectKey === undefined ? {} : { projectKey, projectSourceId: 'private-source' },
            sealManagers: value => encode(value, managerKey), sealReaders: value => encode(value, contentKey),
        });
        const wrap = mode === 'e2ee' ? await currentRecipientSealer(owner.id) : null;
        const initial = await seal(1, '/private/initial');
        const parts = (wire: string | null) => readArtifactRevisionDetailsFrameV1({ mode, provenance: wire });
        const retention = 'HAPPIER_ARTIFACT_REVISION_RETENTION_COUNT';
        const prev = process.env[retention];
        process.env[retention] = '1';
        try {
            await withAuthenticatedTestApp(artifactsRoutes, async app => {
                const url = `/v1/artifacts/${id}`;
                const request = async (accountId: string, method: 'GET' | 'POST', path: string, payload?: object) => {
                    const response = await app.inject({ method, url: path, headers: { 'x-test-user-id': accountId }, ...(payload ? { payload } : {}) });
                    expect(response.statusCode, response.body).toBe(200);
                    return response.json();
                };
                const header = await encode({ title: 'Private filing' }, contentKey);
                await request(owner.id, 'POST', '/v1/artifacts', { id, header, body: await encode({ body: 'Original' }, contentKey),
                    provenance: initial, dataEncryptionKey: wrap ? await wrap.seal(contentKey, 'artifact') : ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    ...(wrap ? { provenanceDataEncryptionKey: await wrap.seal(managerKey, 'artifact-provenance'),
                        expectedOwnerContentPublicKeyFingerprint: wrap.fingerprint } : {}) });
                for (const [peer, accessLevel] of [[editor, 'edit'], [viewer, 'view']] as const) {
                    await db.artifactGrant.create({ data: { artifactId: id, principalKind: 'account', accountId: peer.id,
                        accessLevel, createdByAccountId: owner.id } });
                    if (mode === 'e2ee') {
                        const recipient = await currentRecipientSealer(peer.id);
                        await db.artifactKeyEnvelope.create({ data: { artifactId: id, recipientAccountId: peer.id,
                            recipientContentPublicKeyFingerprint: recipient.fingerprint,
                            encryptedDataKey: privacyKit.decodeBase64(await recipient.seal(contentKey, 'artifact')) } });
                    }
                }
                const bodyForEdit = await encode({ body: 'Editor content' }, contentKey);
                const edit = (bodyVersion: number, provenance?: string | null) => request(editor.id, 'POST', url, {
                    body: bodyForEdit, expectedHeaderVersion: 1, expectedBodyVersion: bodyVersion, provenance,
                });
                const open = async () => {
                    const row = await request(owner.id, 'GET', url);
                    const manager = parts(row.provenance)?.managers;
                    const opened = manager?.t === 'encrypted'
                        ? await openSessionDataKeyBundleV0(privacyKit.decodeBase64(manager.c), managerKey) : undefined;
                    const sealed = opened?.status === 'authenticated' ? opened.value : manager?.t === 'plain' ? manager.v : undefined;
                    const joined = await openArtifactPrivateRevisionMetadata({
                        mode, artifactId: id, bodyVersion: row.bodyVersion, provenance: row.provenance,
                        openManagers: async value => {
                            const result = await openSessionDataKeyBundleV0(privacyKit.decodeBase64(value), managerKey);
                            return result.status === 'authenticated' ? result.value : undefined;
                        },
                    });
                    return { manager, sealed, joined };
                };
                const malicious = await seal(2, '/private/editor-cannot-move');
                const submitted = parts(malicious)?.managers;
                if (!submitted) throw new Error('Expected the editor fixture to include a managers part');
                const forgedFrom = await app.inject({ method: 'POST', url, headers: { 'x-test-user-id': editor.id }, payload: {
                    body: bodyForEdit, expectedHeaderVersion: 1, expectedBodyVersion: 1,
                    provenance: encodeArtifactRevisionDetailsFrameV1(mode, { managers: { ...submitted, from: 1 } }),
                } });
                expect(forgedFrom.statusCode, forgedFrom.body).toBe(400);
                events.mockClear();
                const saveWithFiling = await edit(1, malicious);
                expect(saveWithFiling).toMatchObject({ success: true, bodyVersion: 2 });
                expect(await edit(2)).toMatchObject({ success: true, bodyVersion: 3 });
                expect(await open()).toMatchObject({ manager: { ...parts(initial)?.managers, from: 1 },
                    sealed: { facts: { projectKey: '/private/initial' } },
                    joined: { projectKey: '/private/initial', projectSourceId: 'private-source' } });
                expect(await db.artifactRevision.findUnique({ where: { artifactId_bodyVersion: { artifactId: id, bodyVersion: 1 } } })).toBeNull();

                const observe = async (accountId: string, version: number) => {
                    const read = await request(accountId, 'GET', url);
                    const listed = await request(accountId, 'GET', '/v1/artifacts?audience=received&limit=10&includeStoredSize=true');
                    const item = listed.items.find((candidate: { id: string }) => candidate.id === id);
                    expect(item).toBeDefined();
                    const history = await request(accountId, 'GET', `${url}/revisions?projection=headers`);
                    const head = await request(accountId, 'GET', `${url}/revisions/${version}`);
                    for (const row of [read, item, head, ...history.revisions]) {
                        expect(parts(row.provenance)?.managers).toBeUndefined();
                        expect(parts(row.provenance) ?? {}).not.toHaveProperty('readers.from');
                    }
                    expect(read.provenanceDataEncryptionKey).toBeNull();
                    return { headSize: head.sizeBytes, listSize: item.storedSizeBytes };
                };
                const withFiling = await Promise.all([editor, viewer].map(account => observe(account.id, 3)));
                const replace = async (headerVersion: number, key?: string) => request(owner.id, 'POST', url, {
                    header, expectedMetadataRevision: { headerVersion, bodyVersion: 3 }, provenance: await seal(3, key),
                });
                expect(await replace(1, '/private/moved')).toMatchObject({ success: true, headerVersion: 2 });
                expect(await open()).toMatchObject({ sealed: { facts: { projectKey: '/private/moved' } } });
                expect(await replace(2)).toMatchObject({ success: true, headerVersion: 3 });
                expect((await open()).sealed).toHaveProperty('facts', {});
                const withoutFiling = await request(editor.id, 'POST', url, { body: bodyForEdit, expectedHeaderVersion: 3, expectedBodyVersion: 3 });
                expect(withoutFiling).toMatchObject({ success: true, bodyVersion: 4 });
                const carriedEmpty = await open();
                expect(carriedEmpty.manager).toMatchObject({ from: 3 });
                expect(carriedEmpty.sealed).toHaveProperty('facts', {});
                expect(withoutFiling).not.toHaveProperty('provenance');
                expect(saveWithFiling).not.toHaveProperty('provenance');
                expect(await Promise.all([editor, viewer].map(account => observe(account.id, 4)))).toEqual(withFiling);
                for (const account of [editor, viewer]) {
                    const retained = await request(account.id, 'GET', `${url}/revisions/3`);
                    const head = await request(account.id, 'GET', `${url}/revisions/4`);
                    expect(head.sizeBytes).toBe(retained.sizeBytes);
                    for (const revision of [retained, head]) expect(parts(revision.provenance)?.managers).toBeUndefined();
                    const saved = events.mock.calls.map(([event]) => event).filter(event =>
                        event.userId === account.id && event.payload.body.t === 'update-artifact');
                    expect(saved.length).toBeGreaterThan(0);
                    for (const { payload: { body } } of saved) {
                        if (body.t === 'update-artifact') {
                            expect(parts(body.provenance ?? null)?.managers).toBeUndefined();
                            expect(parts(body.provenance ?? null) ?? {}).not.toHaveProperty('readers.from');
                        }
                    }
                }
            });
        } finally {
            if (prev === undefined) delete process.env[retention];
            else process.env[retention] = prev;
        }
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
        const details = (bodyVersion: number, ...names: string[]) => sealDetails(mode, { v: 1, artifactId: id, bodyVersion, provenance: {
            savedBy: { kind: 'person', accountId: owner.id },
            ...(names.length ? { checks: { by: { kind: 'person', accountId: owner.id }, at: 1, items: names.map(name => ({ name, outcome: 'failed' })) } } : {}) } }, contentKey, privateKey);
        const header = await encode({ kind: 'text', title: 'Sale page' }, contentKey);
        const body = await encode({ body: 'Words' }, contentKey);
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const as = (accountId: string) => ({ 'x-test-user-id': accountId });
            const save = async (payload: Record<string, unknown>, accountId = owner.id) =>
                await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers: as(accountId), payload });
            const read = async (path = '') => (await app.inject({ method: 'GET', url: `/v1/artifacts/${id}${path}`, headers: as(owner.id) })).json();
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: as(owner.id), payload: { id, header, body,
                dataEncryptionKey: sealer ? await sealer.seal(contentKey, 'artifact') : ARTIFACT_PLAIN_DATA_KEY_MARKER, provenance: await details(1),
                ...(sealer ? { expectedOwnerContentPublicKeyFingerprint: sealer.fingerprint } : {}) } });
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

    it.each([
        ['account', 'plain'], ['account', 'e2ee'], ['team', 'plain'], ['team', 'e2ee'],
    ] as const)('projects whole version details for a %s %s document by audience', async (ownerKind, mode) => {
        const createAccount = () => mode === 'e2ee' ? createEnrolledE2eeFixtureAccount()
            : db.account.create({ data: { encryptionMode: mode } });
        const [owner, editor, viewer] = await Promise.all([createAccount(), createAccount(), createAccount()]);
        const team = ownerKind === 'team' ? await db.team.create({ data: { name: 'Release notes', memberships: {
            create: [{ accountId: owner.id, role: 'admin' }, { accountId: editor.id, role: 'member' }, { accountId: viewer.id, role: 'member' }],
        } } }) : null;
        const id = crypto.randomUUID();
        const contentKey = tweetnacl.randomBytes(32);
        const managerKey = tweetnacl.randomBytes(32);
        const ownerSealer = mode === 'e2ee' ? await currentRecipientSealer(owner.id) : null;
        const encode = async (value: unknown) => mode === 'plain' ? encodePlainArtifactStoredContent(value)
            : privacyKit.encodeBase64(await sealSessionDataKeyBundleV0(value, contentKey));
        const authorSessionId = crypto.randomUUID();
        const runId = crypto.randomUUID();
        const projectKey = crypto.randomUUID();
        const savedBy = { kind: 'agent', accountId: owner.id, sessionId: authorSessionId } as const;
        const facts = {
            savedBy, checks: { by: savedBy, at: 1, items: [{ name: 'Read once', outcome: 'passed' }] },
            returned: { v: 1, at: 1, by: { kind: 'execution_run', id: runId, sessionId: authorSessionId }, bodyVersion: 1 },
            projectKey, source: { sessionId: authorSessionId, machineId: 'private-machine', path: 'report.md', sha: 'a'.repeat(64) },
        };
        const frame = (bodyVersion: number) => sealDetails(mode, { v: 1, artifactId: id, bodyVersion, provenance: facts }, contentKey, managerKey);
        const [first, second] = await Promise.all([frame(1), frame(2)]);
        const wrap = await ownerSealer?.seal(managerKey, 'artifact-provenance');
        const headers = (accountId: string) => ({ 'x-test-user-id': accountId,
            'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) });
        const url = `/v1/artifacts/${id}`;
        const publicHeader = { kind: 'text', title: 'Release notes' };
        const publicBody = { body: 'These notes are ready.' };
        await withAuthenticatedTestApp(app => { artifactsRoutes(app); publicShareRoutes(app); }, async app => {
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: headers(owner.id), payload: {
                id, kind: deriveArtifactStoredKindV1(publicHeader), ...(team ? { owner: { kind: 'team', teamId: team.id } } : {}),
                header: await encode(publicHeader), body: await encode(publicBody), provenance: first,
                ...(ownerSealer ? { dataEncryptionKey: await ownerSealer.seal(contentKey, 'artifact'), provenanceDataEncryptionKey: wrap,
                    expectedOwnerContentPublicKeyFingerprint: ownerSealer.fingerprint } : { dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER }),
            } });
            expect(created.statusCode, created.body).toBe(200);
            await db.artifactGrant.createMany({ data: [{ principalKind: 'account', artifactId: id, accountId: editor.id, accessLevel: 'edit', createdByAccountId: owner.id },
                { principalKind: 'account', artifactId: id, accountId: viewer.id, accessLevel: 'view', createdByAccountId: owner.id }] });
            if (ownerSealer) {
                const recipients = await Promise.all([editor, viewer].map(async account => {
                    const sealer = await currentRecipientSealer(account.id);
                    return { recipientAccountId: account.id, recipientContentPublicKeyFingerprint: sealer.fingerprint,
                        encryptedDataKey: await sealer.seal(contentKey, 'artifact') };
                }));
                const committed = await app.inject({ method: 'POST', url: `${url}/access/key-envelopes`, headers: headers(owner.id), payload: {
                    artifactId: id, expectedDataEncryptionKey: created.json().dataEncryptionKey, recipientKeyEnvelopes: recipients,
                } });
                expect(committed.statusCode, committed.body).toBe(200);
            }
            const saved = await app.inject({ method: 'POST', url, headers: headers(owner.id), payload: {
                body: await encode(publicBody), provenance: second, expectedHeaderVersion: 1, expectedBodyVersion: 1,
            } });
            expect(saved.statusCode, saved.body).toBe(200);
            for (const account of [owner, editor, viewer]) {
                const manager = account === owner;
                const current = await app.inject({ method: 'GET', url, headers: headers(account.id) });
                const history = await app.inject({ method: 'GET', url: `${url}/revisions/1`, headers: headers(account.id) });
                expect(current.statusCode, current.body).toBe(200);
                expect(history.statusCode, history.body).toBe(200);
                expect(current.json().provenance).toEqual(manager ? second : projectReaders(mode, second));
                expect(history.json().provenance).toEqual(manager ? first : projectReaders(mode, first));
                expect(current.json().provenanceDataEncryptionKey).toEqual(manager ? wrap ?? null : null);
            }
            const lookupId = crypto.randomUUID();
            const link = await app.inject({ method: 'POST', url: '/v1/public-shares', headers: headers(owner.id), payload: {
                subject: { kind: 'artifact', id }, lookupId, keyDerivation: 'fragment_v1',
                ...(mode === 'e2ee' ? { encryptedDataKey: sealPublicShareDataKeyV1({ dataKey: contentKey, secret: 'A'.repeat(43), randomBytes: tweetnacl.randomBytes }) } : {}),
            } });
            if (team) expect(link.statusCode, link.body).toBe(403);
            else {
                expect(link.statusCode, link.body).toBe(200);
                const read = await app.inject({ method: 'GET', url: `/v1/public-shares/${lookupId}/content`,
                    headers: { host: new URL(link.json().viewerOrigin).host } });
                expect(read.statusCode, read.body).toBe(200);
                const { header, body } = read.json().content;
                const open = async (value: string) => mode === 'plain' ? decodePlainArtifactStoredContent(value)
                    : await openSessionDataKeyBundleV0(privacyKit.decodeBase64(value), contentKey);
                const projected = mode === 'plain' ? (value: unknown) => value : (value: unknown) => ({ status: 'authenticated', value });
                expect(await open(header)).toEqual(projected(publicHeader));
                expect(await open(body)).toEqual(projected(publicBody));
                for (const marker of [authorSessionId, runId, projectKey, owner.id, second]) expect(read.body).not.toContain(marker);
            }
            await db.artifactGrant.deleteMany({ where: { artifactId: id, accountId: viewer.id } });
            if (team) await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: viewer.id } });
            const withdrawn = await app.inject({ method: 'GET', url, headers: headers(viewer.id) });
            expect(withdrawn.statusCode, withdrawn.body).toBe(404);
            expect(withdrawn.json()).not.toHaveProperty('provenance');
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
            provenance: { savedBy: { kind: 'agent', accountId: owner.id, sessionId: 'manager-only-author-session' }, ...(restoredFromBodyVersion ? { restoredFromBodyVersion } : {}) } });
        const private1 = await sealDetails(mode, provenance(1), contentKey, privateKey);
        const attributed = provenance(2);
        const private2 = await sealDetails(mode, { ...attributed, provenance: { ...attributed.provenance, checks: {
            by: attributed.provenance.savedBy, at: 1, items: [{ name: 'Every link opens', outcome: 'failed' }] } } }, contentKey, privateKey);
        const headers = (accountId: string) => ({ 'x-test-user-id': accountId,
            'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) });
        await withAuthenticatedTestApp(app => { artifactsRoutes(app); publicShareRoutes(app); }, async app => {
            const publicHeader = { kind: 'text', title: 'Public text' };
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: headers(owner.id), payload: {
                id, kind: deriveArtifactStoredKindV1(publicHeader),
                header: await encode(publicHeader, contentKey), body: await encode({ body: 'First' }, contentKey),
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
                provenance: mode === 'plain' ? await sealDetails(mode, provenance(99), contentKey, privateKey) : private2,
                provenanceDataEncryptionKey: ownerRecipient ? await ownerRecipient.seal(tweetnacl.randomBytes(32), 'artifact-provenance')
                    : sealLegacyArtifactKey(privateKey, tweetnacl.box.keyPair().publicKey), ...ownerFacts,
            } });
            expect(refused.statusCode, refused.body).toBe(400);
            expect(await db.artifactRevision.count({ where: { artifactId: id } })).toBe(0);
            if (mode === 'plain') {
                const substituted = await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers: headers(owner.id), payload: {
                    body: await encode({ body: 'Wrong revision' }, contentKey), expectedHeaderVersion: 1, expectedBodyVersion: 1,
                    provenance: await sealDetails(mode, provenance(99), contentKey, privateKey),
                } });
                expect(substituted.statusCode, substituted.body).toBe(400);
            }
            await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: id, accountId: recipient.id, accessLevel: mode === 'e2ee' ? 'admin' : 'view', createdByAccountId: owner.id } });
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
            const projected = (accountId: string, value: string) => mode === 'plain' && accountId === recipient.id
                ? projectReaders(mode, value) : value;
            for (const account of [owner, recipient]) {
                const updatedEvent = events.mock.calls.map(([event]) => event).find(event =>
                    event.userId === account.id && event.payload.body.t === 'update-artifact');
                expect(updatedEvent?.payload.body).toMatchObject({ provenance: projected(account.id, private2), provenanceDataEncryptionKey: mode === 'plain' ? null
                    : account.id === owner.id ? ownerPrivateWrap : recipientPrivateWrap });
            }
            for (const account of [owner, recipient]) {
                const head = await app.inject({ method: 'GET', url: `/v1/artifacts/${id}`, headers: headers(account.id) });
                expect(head.statusCode, head.body).toBe(200);
                expect(head.json()).toMatchObject({ provenance: projected(account.id, private2), provenanceDataEncryptionKey: mode === 'plain' ? null
                    : account.id === owner.id ? ownerPrivateWrap : recipientPrivateWrap });
                const fullList = await app.inject({ method: 'GET', url: '/v1/artifacts?includeBody=true', headers: headers(account.id) });
                expect(fullList.statusCode, fullList.body).toBe(200);
                expect(fullList.json()).toContainEqual(expect.objectContaining({ id, provenance: projected(account.id, private2),
                    provenanceDataEncryptionKey: head.json().provenanceDataEncryptionKey }));
                const headerList = await app.inject({ method: 'GET', url: '/v1/artifacts', headers: headers(account.id) });
                expect(headerList.statusCode, headerList.body).toBe(200);
                const headerRow = headerList.json().find((row: { id: string }) => row.id === id);
                expect(headerRow).toMatchObject({ bodyVersion: 2, provenance: projected(account.id, private2),
                    provenanceDataEncryptionKey: head.json().provenanceDataEncryptionKey });
                expect(headerRow).not.toHaveProperty('body');
                const history = await app.inject({ method: 'GET', url: `/v1/artifacts/${id}/revisions`, headers: headers(account.id) });
                expect(history.statusCode, history.body).toBe(200);
                expect(history.json().revisions).toMatchObject([{ bodyVersion: 1, provenance: projected(account.id, private1) }]);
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
            if (mode === 'e2ee') {
                const frame = readArtifactRevisionDetailsFrameV1({ mode, provenance: private2 });
                if (frame?.managers?.t !== 'encrypted' || frame.readers?.t !== 'encrypted') throw new Error('Expected both sealed parts');
                expect(await openSessionDataKeyBundleV0(privacyKit.decodeBase64(frame.managers.c), contentKey)).toEqual({ status: 'authentication_failed' });
                expect(await openSessionDataKeyBundleV0(privacyKit.decodeBase64(frame.readers.c), contentKey)).toMatchObject({
                    status: 'authenticated', value: { artifactId: id, bodyVersion: 2, part: 'readers', facts: { savedBy: { accountId: owner.id } } },
                });
            }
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
            const restoredPrivate = await sealDetails(mode, provenance(3, 1), contentKey, privateKey);
            const restored = await app.inject({ method: 'POST', url: `/v1/artifacts/${id}/revisions/1/restore`, headers: headers(owner.id), payload: {
                header: created.json().header, expectedHeaderVersion: 1, expectedBodyVersion: 2, provenance: restoredPrivate,
            } });
            expect(restored.statusCode, restored.body).toBe(200);
            for (const account of [owner, recipient]) {
                const restoredEvent = events.mock.calls.map(([event]) => event).find(event => event.userId === account.id
                    && event.payload.body.t === 'update-artifact' && event.payload.body.body?.version === 3);
                expect(restoredEvent?.payload.body).toMatchObject({ provenance: projected(account.id, restoredPrivate), provenanceDataEncryptionKey: mode === 'plain' ? null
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
                expect((await app.inject({ method: 'GET', url: `/v1/artifacts/${id}`, headers: headers(recipient.id) })).json()).toMatchObject({ provenance: projectReaders(mode, restoredPrivate), provenanceDataEncryptionKey: null });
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
                body: await encode({ body: 'Legacy untracked save' }, contentKey), expectedHeaderVersion: 2, expectedBodyVersion: 3,
            } })).statusCode).toBe(200);
            const untracked = (await app.inject({ method: 'GET', url: `/v1/artifacts/${id}`, headers: headers(owner.id) })).json().provenance;
            // Nobody is named for this version; only the document's managers' part stays, bound to the version that sealed it.
            expect(readArtifactRevisionDetailsFrameV1({ mode, provenance: untracked })).toEqual({
                managers: { ...readArtifactRevisionDetailsFrameV1({ mode, provenance: restoredPrivate })!.managers, from: 3 } });
        });
    });
});
