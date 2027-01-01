import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import {
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
} from '@happier-dev/protocol/actions/externalActionApi';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import {
  computeExternalActionRequestEnvelopeDigestV1,
  encodeExternalActionHttpBodyV1,
  encodeExternalActionResolvedTargetV1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ARTIFACT_DESIGN_BUILD_UPLOAD_PATH_V1, ArtifactDesignBuildAudienceWidenedV1Schema } from '@happier-dev/protocol/artifacts/artifactDesignBuildUploadV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { openSessionDataKeyBundleV0, sealAesGcmPayloadWebCrypto, sealSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { frameSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ArtifactDesignBuildStoredV1Schema, ArtifactDesignBuildSummariesV1Schema, openArtifactDesignBuildDecisionData } from '@happier-dev/protocol/artifacts/artifactDesignBuildV1';
import { deriveArtifactStoredKindV1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ARTIFACT_UPLOAD_CONTENT_TYPE_V1, iterateBinaryUploadFrameV1 } from '@happier-dev/transfers';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { auth } from '@/app/auth/auth';
import type { InjectOptions } from 'fastify';
import { createAuthenticatedTestApp, withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { artifactKeyFields, createEncryptionFixtureAccount, sealEnrolledRecipientKey } from '@/app/deployments/deploymentAccountRecipient.testkit';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import * as clientConstruction from '@/storage/prismaClientConstruction';
import { prismaRuntime } from '@/storage/prisma';
import { resolveLocalPrivateFilesDir } from '@/storage/privateFiles/privateFilesLocal';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { artifactsRoutes } from './artifactsRoutes';
import { registerArtifactDesignBuildRoutes } from './registerArtifactDesignBuildRoutes';
import { registerArtifactUploadRoutes } from './registerArtifactUploadRoutes';

function registerBuildRoutes(app: ReturnType<typeof createAuthenticatedTestApp>) {
    registerArtifactUploadRoutes(app);
    registerArtifactDesignBuildRoutes(app);
}

function fixtureApp(accountId: () => string, present = () => true) {
    const app = createAuthenticatedTestApp();
    artifactsRoutes(app);
    return {
        app,
        inject: (options: InjectOptions) => app.inject({ ...options, headers: {
            ...options.headers, 'x-test-user-id': accountId(), 'x-test-auth-token-legacy': present() ? 'false' : 'true',
        } }),
    };
}

let harness: LightSqliteHarness;
let observedSql: string[] | undefined;
const createClient = clientConstruction.createGeneratedPrismaClient;
let observeSql: { mockRestore(): void };
beforeAll(async () => {
    // The read snapshot has its own SQLite client.
    observeSql = vi.spyOn(clientConstruction, 'createGeneratedPrismaClient').mockImplementation((provider, url, options) =>
        createClient(provider, url, { ...options, onSqliteStatementAttempt: sql => observedSql?.push(sql) }));
    harness = await createLightSqliteHarness({ tempDirPrefix: 'aaw-built-save-routes-', initAuth: true, initEncrypt: true, initFiles: true,
        env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
}, 180_000);
afterAll(async () => {
    await harness?.close();
    observeSql?.mockRestore();
});
it('refuses widening before writes and returns typed states when the owner saves, reopens and deletes', async () => {
    const [owner, reader] = await Promise.all([
        db.account.create({ data: { encryptionMode: 'plain' } }),
        db.account.create({ data: { encryptionMode: 'plain', username: 'build-reader' } }),
    ]);
    const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', currentStorageState: 'hosted' } });
    const artifactId = randomUUID();
    const stored = (value: unknown) => decodeBase64(encodePlainArtifactStoredContent(value));
    expect(await createArtifact({ artifactId, actorUserId: owner.id,
        header: stored({ kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Ledger' }),
        body: stored({ body: 'work' }), dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
    })).toMatchObject({ ok: true });
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==', 'base64');
    const reference = { blobId: randomUUID(), width: 1, height: 1, mime: 'image/png', sizeBytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex') };
    const built = { ...reference, blobId: randomUUID() };
    const metadata = { requestId: randomUUID(), sessionId: session.id,
        manifest: { t: 'plain', v: { views: [{ reference, built }] } },
        blobs: [reference, built].map(({ blobId }) => ({ blobId, upload: { t: 'plain', storedSizeBytes: bytes.length } })),
    };
    const chunks: Uint8Array[] = [];
    for await (const chunk of iterateBinaryUploadFrameV1(metadata,
        [reference, built].map(() => ({ bytes, storedSizeBytes: bytes.length })))) chunks.push(chunk);
    const payload = Buffer.concat(chunks);
    let actionAccountId = owner.id;
    let present = true;
    const { app, inject } = fixtureApp(() => actionAccountId, () => present);
    const url = `/v1/artifacts/${artifactId}/design-builds`;
    const append = () => inject({ method: 'POST', url, headers: { 'content-type': ARTIFACT_UPLOAD_CONTENT_TYPE_V1 }, payload });

    try {
        const newestUrl = `${url}/summaries?projection=newest`;
        const expectNewest = async (number: number | null) => {
            const sql: string[] = [];
            observedSql = sql;
            try {
                const answer = await inject({ url: newestUrl });
                expect(answer.statusCode, answer.body).toBe(200);
                expect.soft(answer.json()).toEqual({ builds: [], newestBuildNumber: number });
                expect.soft(ArtifactDesignBuildSummariesV1Schema.safeParse(answer.json()).success).toBe(true);
                const builtQueries = sql.filter(statement => /["`]ArtifactDesignBuild["`]/i.test(statement));
                expect.soft(builtQueries).toHaveLength(1);
                expect.soft(builtQueries.join(' ')).not.toMatch(/["`](manifest|blobIds|storedSizeBytes)["`]/i);
                expect.soft(sql.some(statement => /["`]ArtifactBlob["`]/i.test(statement))).toBe(false);
                console.info('BUILT_NEWEST_COST', { number, requests: 1, bytes: answer.rawPayload.byteLength, sql: sql.length });
            } finally { observedSql = undefined; }
        };
        await expectNewest(null);
        const preview = await inject({ method: 'POST', url: `${url}/admission`,
            payload: { sessionId: session.id, requestId: metadata.requestId } });
        expect(preview.statusCode, preview.body).toBe(200);
        expect(preview.json()).toEqual({ readers: [] });
        const grant = await db.artifactGrant.create({ data: { artifactId, principalKind: 'account', accountId: reader.id,
            accessLevel: 'view', createdByAccountId: owner.id } });

        const widened = await append();
        expect(widened.statusCode, widened.body).toBe(409);
        expect(widened.json()).toMatchObject({ error: 'artifact_design_build_audience_widened', buildNumber: 1,
            readers: [{ principal: { kind: 'account', accountId: reader.id }, display: { kind: 'person', name: 'build-reader' } }] });
        expect(await db.artifactDesignBuild.count({ where: { artifactId } })).toBe(0);
        expect(await db.artifactBlob.count({ where: { artifactId } })).toBe(0);

        // The guest owns the destination and can read the original Session. Neither grants publication custody.
        const guestArtifactId = randomUUID();
        expect(await createArtifact({ artifactId: guestArtifactId, actorUserId: reader.id,
            header: stored({ kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Guest Design' }),
            body: stored({ body: 'work' }), dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        })).toMatchObject({ ok: true });
        await db.sessionGrant.create({ data: { sessionId: session.id, principalKind: 'account',
            createdByAccountId: owner.id, accountId: reader.id, accessLevel: 'edit' } });
        actionAccountId = reader.id;
        const guestPreview = await inject({ method: 'POST',
            url: `/v1/artifacts/${guestArtifactId}/design-builds/admission`,
            payload: { sessionId: session.id, requestId: metadata.requestId } });
        expect(guestPreview.statusCode, guestPreview.body).toBe(503);
        expect(guestPreview.json()).toEqual({ error: 'artifact_content_unavailable' });
        const guest = await inject({ method: 'POST', url: `/v1/artifacts/${guestArtifactId}/design-builds`,
            headers: { 'content-type': ARTIFACT_UPLOAD_CONTENT_TYPE_V1 }, payload });
        expect(guest.statusCode, guest.body).toBe(503);
        expect(guest.json()).toEqual({ error: 'artifact_content_unavailable' });
        expect(await db.artifactDesignBuild.count({ where: { artifactId: guestArtifactId } })).toBe(0);
        expect(await db.artifactBlob.count({ where: { artifactId: guestArtifactId } })).toBe(0);
        actionAccountId = owner.id;

        const confirmed = async (designArtifactId: string) => {
            const chunks: Uint8Array[] = [];
            for await (const chunk of iterateBinaryUploadFrameV1({
                ...metadata, audienceApproval: {
                    requesterAccountId: owner.id, designArtifactId, sessionId: session.id,
                    principals: ArtifactDesignBuildAudienceWidenedV1Schema.parse(widened.json()).readers.map(reader => reader.principal),
                },
            }, [reference, built].map(() => ({ bytes, storedSizeBytes: bytes.length })))) chunks.push(chunk);
            return inject({ method: 'POST', url, headers: { 'content-type': ARTIFACT_UPLOAD_CONTENT_TYPE_V1 },
                payload: Buffer.concat(chunks) });
        };
        present = false;
        expect((await confirmed(artifactId)).json()).toEqual({ error: 'credential_scope_denied' });
        present = true;
        expect((await confirmed(guestArtifactId)).json()).toEqual({ error: 'credential_scope_denied' });
        expect(await db.artifactDesignBuild.count({ where: { artifactId } })).toBe(0);
        const created = await confirmed(artifactId);
        await db.artifactGrant.delete({ where: { id: grant.id } });
        expect(created.statusCode, created.body).toBe(200);
        expect(created.json()).toEqual({ number: 1 });
        const admission = (requestId: string, sessionId: string) => inject({
            method: 'POST', url: `${url}/admission`, payload: { sessionId, requestId },
        });
        const receipt = await admission(metadata.requestId, session.id);
        expect(receipt.statusCode, receipt.body).toBe(200);
        expect.soft(receipt.json()).toEqual({ readers: [], savedBuildNumber: 1 });
        expect((await admission(randomUUID(), session.id)).json()).toEqual({ readers: [] });

        const readerSession = await db.session.create({ data: {
            accountId: reader.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', currentStorageState: 'hosted',
        } });
        const editorGrant = await db.artifactGrant.create({ data: { artifactId, principalKind: 'account', accountId: reader.id,
            accessLevel: 'edit', createdByAccountId: owner.id } });
        expect((await admission(metadata.requestId, session.id)).json()).toEqual({ readers: [], savedBuildNumber: 1 });
        await db.sessionGrant.create({ data: { sessionId: readerSession.id, principalKind: 'account',
            createdByAccountId: reader.id, accountId: owner.id, accessLevel: 'edit' } });
        actionAccountId = reader.id;
        const fresh = await admission(randomUUID(), readerSession.id);
        expect(fresh.statusCode, fresh.body).toBe(200);
        expect(fresh.json()).toEqual({ readers: [] });
        const foreign = await admission(metadata.requestId, readerSession.id);
        expect.soft(foreign.statusCode, foreign.body).toBe(fresh.statusCode);
        expect.soft(foreign.json()).toEqual(fresh.json());
        const foreignChunks: Uint8Array[] = [];
        for await (const chunk of iterateBinaryUploadFrameV1({ ...metadata, sessionId: readerSession.id },
            [reference, built].map(() => ({ bytes, storedSizeBytes: bytes.length })))) foreignChunks.push(chunk);
        const foreignAppend = await inject({ method: 'POST', url,
            headers: { 'content-type': ARTIFACT_UPLOAD_CONTENT_TYPE_V1 }, payload: Buffer.concat(foreignChunks) });
        expect.soft(foreignAppend.statusCode, foreignAppend.body).toBe(200);
        expect.soft(foreignAppend.json()).toEqual({ number: 1 });
        const foreignOwnerSession = await admission(metadata.requestId, session.id);
        expect(foreignOwnerSession.statusCode, foreignOwnerSession.body).toBe(503);
        await db.artifactGrant.update({ where: { id: editorGrant.id }, data: { accessLevel: 'view' } });
        const viewOnly = await admission(metadata.requestId, readerSession.id);
        expect(viewOnly.statusCode, viewOnly.body).toBe(403);
        expect(viewOnly.json()).toEqual({ error: 'artifact_view_only' });
        await db.artifactGrant.delete({ where: { id: editorGrant.id } });
        actionAccountId = owner.id;
        const otherSession = await db.session.create({ data: {
            accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', currentStorageState: 'hosted',
        } });
        const otherSessionReply = await admission(metadata.requestId, otherSession.id);
        expect(otherSessionReply.statusCode, otherSessionReply.body).toBe(200);
        expect.soft(otherSessionReply.json()).toEqual({ readers: [] });

        const guestGrant = await db.artifactGrant.create({ data: { artifactId: guestArtifactId, principalKind: 'account',
            accountId: owner.id, accessLevel: 'edit', createdByAccountId: reader.id } });
        const guestUrl = `/v1/artifacts/${guestArtifactId}/design-builds`;
        const admitOnGuestDesign = () => inject({ method: 'POST', url: `${guestUrl}/admission`,
            payload: { sessionId: session.id, requestId: metadata.requestId } });
        expect((await admitOnGuestDesign()).json()).toEqual({ readers: [] });
        const guestReference = { ...reference, blobId: randomUUID() };
        const guestBuilt = { ...built, blobId: randomUUID() };
        const guestChunks: Uint8Array[] = [];
        for await (const chunk of iterateBinaryUploadFrameV1({ ...metadata,
            manifest: { t: 'plain', v: { views: [{ reference: guestReference, built: guestBuilt }] } },
            blobs: [guestReference, guestBuilt].map(({ blobId }) => ({ blobId, upload: { t: 'plain', storedSizeBytes: bytes.length } })),
        }, [guestReference, guestBuilt].map(() => ({ bytes, storedSizeBytes: bytes.length })))) guestChunks.push(chunk);
        const savedOnGuestDesign = await inject({ method: 'POST', url: guestUrl,
            headers: { 'content-type': ARTIFACT_UPLOAD_CONTENT_TYPE_V1 }, payload: Buffer.concat(guestChunks) });
        expect(savedOnGuestDesign.statusCode, savedOnGuestDesign.body).toBe(200);
        expect((await admitOnGuestDesign()).json()).toEqual({ readers: [], savedBuildNumber: 1 });
        await db.artifactGrant.update({ where: { id: guestGrant.id }, data: { accessLevel: 'view' } });
        const withdrawn = await admitOnGuestDesign();
        expect(withdrawn.statusCode, withdrawn.body).toBe(403);
        expect(withdrawn.json()).toEqual({ error: 'artifact_view_only' });

        // Older Builds have no saved audience scope.
        await db.artifactDesignBuild.update({ where: { artifactId_number: { artifactId, number: 1 } },
            data: { audienceApproval: prismaRuntime.DbNull } });
        const legacyAdmission = await admission(metadata.requestId, session.id);
        expect.soft(legacyAdmission.statusCode, legacyAdmission.body).toBe(200);
        expect.soft(legacyAdmission.json()).toEqual({ readers: [] });
        const replay = await append();
        expect.soft(replay.statusCode, replay.body).toBe(200);
        expect.soft(replay.json()).toEqual({ number: 1 });
        expect(await db.artifactDesignBuild.count({ where: { artifactId } })).toBe(1);
        expect(await db.artifactBlob.count({ where: { artifactId } })).toBe(2);

        const retained = await inject({ url: `${url}/1` });
        expect(retained.statusCode, retained.body).toBe(200);
        expect(retained.json()).toMatchObject({ number: 1, manifest: metadata.manifest });
        actionAccountId = reader.id;
        expect((await inject({ url: `${url}/1` })).statusCode).toBe(404);
        actionAccountId = owner.id;
        const unknownBuild = await inject({ method: 'DELETE', url: `${url}/2` });
        expect(unknownBuild.statusCode, unknownBuild.body).toBe(404);
        expect.soft(unknownBuild.json()).toEqual({ error: 'artifact_design_build_not_found' });

        const { number, createdAt, bytes: buildBytes } = retained.json();
        expect.soft(ArtifactDesignBuildStoredV1Schema.safeParse({ number, createdAt, bytes: buildBytes, deleted: true }).success).toBe(false);

        const summary = await inject({ url: `${url}/summaries` });
        expect(summary.statusCode, summary.body).toBe(200);
        expect.soft(summary.json()).toEqual({ builds: [{ number, createdAt, bytes: buildBytes }] });
        await expectNewest(1);
        actionAccountId = reader.id;
        expect((await inject({ url: `${url}/summaries` })).statusCode).toBe(404);
        expect((await inject({ url: newestUrl })).statusCode).toBe(404);
        actionAccountId = owner.id;

        // A live lookup returns only the newest number regardless of history length.
        const existing = await db.artifactDesignBuild.findUniqueOrThrow({ where: { artifactId_number: { artifactId, number: 1 } } });
        for (const number of [2, 20]) {
            const first = number === 2 ? 2 : 3;
            await db.artifactDesignBuild.createMany({ data: Array.from({ length: number - first + 1 }, (_, index) => ({
                artifactId, number: first + index, requestId: randomUUID(), manifest: existing.manifest,
                blobIds: existing.blobIds as string[], storedSizeBytes: existing.storedSizeBytes,
            })) });
            await expectNewest(number);
        }
        expect((await inject({ method: 'DELETE', url: `${url}/20` })).statusCode).toBe(200);
        await expectNewest(19);
        await db.artifactDesignBuild.deleteMany({ where: { artifactId, number: { gt: 1 } } });

        const picture = () => inject({ url: `/v1/artifacts/${artifactId}/blobs/${built.blobId}` });
        const storedPicture = await picture();
        expect(storedPicture.statusCode, storedPicture.body).toBe(200);
        expect(storedPicture.json()).toEqual({ blobId: built.blobId, content: { t: 'plain', v: bytes.toString('base64') } });

        const deleted = await inject({ method: 'DELETE', url: `${url}/1` });
        expect(deleted.statusCode, deleted.body).toBe(200);
        const reopened = await inject({ url: `${url}/1` });
        expect(reopened.statusCode, reopened.body).toBe(410);
        expect(reopened.json()).toEqual({ error: 'artifact_design_build_deleted' });
        const deletedPicture = await picture();
        expect(deletedPicture.statusCode).toBe(404);
        expect(deletedPicture.json()).toEqual({ error: 'Artifact not found' });
        expect((await inject({ url })).json()).toEqual({ builds: [] });
        await expectNewest(null);
        expect(await db.artifactBlob.count({ where: { artifactId } })).toBe(0);
    } finally {
        await app.close();
    }
}, 60_000);

it.each(['plain', 'e2ee'] as const)('preserves a %s Built change record across a newer upload and enforces the Design grant', async mode => {
    const owner = await createEncryptionFixtureAccount(mode);
    const viewer = await createEncryptionFixtureAccount(mode);
    const artifactId = randomUUID();
    const key = randomBytes(32);
    const plain = (value: unknown) => decodeBase64(encodePlainArtifactStoredContent(value));
    const store = (value: unknown) => mode === 'plain' ? plain(value) : sealSessionDataKeyBundleV0(value, key);
    expect(await createArtifact({
        actorUserId: owner.id, artifactId, kind: deriveArtifactStoredKindV1({ kind: DESIGN_WORK_ARTIFACT_KIND_V1 }),
        header: await store({ kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Ledger' }),
        body: await store({ body: 'work' }), ...await artifactKeyFields(mode, owner.id, key),
    })).toMatchObject({ ok: true });
    await db.artifactGrant.create({ data: { artifactId, principalKind: 'account', accountId: viewer.id,
        accessLevel: 'view', createdByAccountId: owner.id } });
    if (mode === 'e2ee') {
        const envelope = await sealEnrolledRecipientKey(viewer.id, key, 'artifact');
        await db.artifactKeyEnvelope.create({ data: { artifactId, recipientAccountId: viewer.id,
            encryptedDataKey: decodeBase64(envelope.encryptedDataKey),
            recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint } });
    }
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==', 'base64');
    const payloadBytes = mode === 'plain' ? bytes : frameSessionDataKeyBundleV0(await sealAesGcmPayloadWebCrypto(bytes, key));
    const references = Array.from({ length: 2 }, () => ({
        blobId: randomUUID(), width: 1, height: 1, mime: 'image/png',
        sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
    }));
    const [reference, built] = references;
    const manifest = { views: [{ reference, built }], pictureBy: 'person' };
    const stored = mode === 'plain' ? { t: 'plain', v: manifest } : { t: 'encrypted', c: encodeBase64(await store(manifest)) };
    const upload = async (pictures: typeof references, envelope: typeof stored) => {
        const metadata = { requestId: randomUUID(), manifest: envelope,
            blobs: pictures.map(({ blobId }) => ({ blobId, upload: {
                t: mode === 'plain' ? 'plain' : 'encrypted', storedSizeBytes: payloadBytes.length,
            } })) };
        const chunks: Uint8Array[] = [];
        for await (const chunk of iterateBinaryUploadFrameV1(metadata,
            pictures.map(() => ({ bytes: payloadBytes, storedSizeBytes: payloadBytes.length })))) chunks.push(chunk);
        return Buffer.concat(chunks);
    };
    const payload = await upload(references, stored);

    let accountId = viewer.id;
    let present = true;
    const { app, inject } = fixtureApp(() => accountId, () => present);
    const url = ARTIFACT_DESIGN_BUILD_UPLOAD_PATH_V1.replace(':id', artifactId);
    const append = (bytes = payload) => inject({ method: 'POST', url,
        headers: { 'content-type': ARTIFACT_UPLOAD_CONTENT_TYPE_V1 }, payload: bytes });
    try {
        expect((await append()).statusCode).toBe(403);
        accountId = owner.id;
        present = false;
        expect((await append()).statusCode).toBe(503);
        expect(await db.artifactDesignBuild.count({ where: { artifactId } })).toBe(0);
        present = true;
        const saved = await append();
        expect(saved.statusCode, saved.body).toBe(200);
        expect(saved.json()).toEqual({ number: 1 });
        const replay = await append();
        expect(replay.statusCode, replay.body).toBe(200);
        expect(replay.json()).toEqual({ number: 1 });
        expect(await db.artifactDesignBuild.count({ where: { artifactId } })).toBe(1);
        const change = { v: 1, decisions: {}, repairs: [{
            kind: 'change', sessionId: randomUUID(), inputId: randomUUID(), observationId: 'wrap', at: 1,
        }] };
        const decisions = mode === 'plain' ? { t: 'plain', v: change } : { t: 'encrypted', c: encodeBase64(await store(change)) };
        const write = () => inject({ method: 'PUT', url: url + '/1/decisions', payload: { expectedVersion: 0, decisions } });
        const recorded = await write();
        expect(recorded.statusCode, recorded.body).toBe(204);

        const pictures = references.map(picture => ({ ...picture, blobId: randomUUID() }));
        const secondManifest = { ...manifest, views: [{ reference: pictures[0], built: pictures[1] }] };
        const secondStored = mode === 'plain' ? { t: 'plain' as const, v: secondManifest }
            : { t: 'encrypted' as const, c: encodeBase64(await store(secondManifest)) };
        const second = await append(await upload(pictures, secondStored));
        expect(second.statusCode, second.body).toBe(200);
        expect(second.json()).toEqual({ number: 2 });

        accountId = viewer.id;
        const refused = await write();
        expect(refused.statusCode, refused.body).toBe(403);
        const opened = await inject({ url: url + '/2?includeDecisions=true' });
        expect(opened.statusCode, opened.body).toBe(200);
        const row = ArtifactDesignBuildStoredV1Schema.parse(opened.json());
        expect(row).toMatchObject({ decisionHistory: { incomplete: false, earlier: [{ number: 1, decisions }] } });
        const read = await openArtifactDesignBuildDecisionData(row, async envelope => {
            if (envelope.t === 'plain') return envelope.v;
            const opened = await openSessionDataKeyBundleV0(decodeBase64(envelope.c), key);
            return opened.status === 'authenticated' ? opened.value : undefined;
        });
        expect(read).toHaveProperty('decisionHistory', { incomplete: false, earlier: [{ number: 1, manifest, decisions: change }] });

        const picture = () => inject({ url: `/v1/artifacts/${artifactId}/blobs/${pictures[1]!.blobId}` });
        const storedPicture = await picture();
        expect(storedPicture.statusCode, storedPicture.body).toBe(200);
        expect(storedPicture.json()).toEqual({ blobId: pictures[1]!.blobId, content: mode === 'plain'
            ? { t: 'plain', v: encodeBase64(payloadBytes) } : { t: 'encrypted', c: encodeBase64(payloadBytes) } });
        await db.artifactGrant.deleteMany({ where: { artifactId, accountId: viewer.id } });
        const revoked = await picture();
        expect(revoked.statusCode).toBe(404);
        expect(revoked.json()).toEqual({ error: 'Artifact not found' });
    } finally {
        await app.close();
    }
}, 60_000);

it('conceals the entire identity of uninspectable Design readers on admission and append', async () => {
    const [owner, editor, stranger] = await Promise.all([
        db.account.create({ data: { encryptionMode: 'plain' } }),
        db.account.create({ data: { encryptionMode: 'plain' } }),
        db.account.create({ data: { encryptionMode: 'plain', username: 'private-build-reader' } }),
    ]);
    const visibleTeam = await db.team.create({ data: { name: 'Build editors' } });
    const foreignTeam = await db.team.create({ data: { name: 'Private build Team' } });
    await db.teamMembership.createMany({ data: [
        { teamId: visibleTeam.id, accountId: owner.id, role: 'owner' },
        { teamId: visibleTeam.id, accountId: editor.id, role: 'member' },
        { teamId: foreignTeam.id, accountId: owner.id, role: 'owner' },
        { teamId: foreignTeam.id, accountId: stranger.id, role: 'member' },
    ] });
    const createSession = (accountId: string) => db.session.create({
        data: { accountId, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', currentStorageState: 'hosted' },
    });
    const [ownerSession, editorSession] = await Promise.all([createSession(owner.id), createSession(editor.id)]);
    const artifactId = randomUUID();
    const stored = (value: unknown) => decodeBase64(encodePlainArtifactStoredContent(value));
    expect(await createArtifact({ artifactId, actorUserId: owner.id,
        owner: { kind: 'team', teamId: visibleTeam.id },
        header: stored({ kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Private audience' }),
        body: stored({ body: 'work' }), dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
    })).toMatchObject({ ok: true });
    const grants = { artifactId, createdByAccountId: owner.id };
    await db.artifactGrant.createMany({ data: [
        { ...grants, principalKind: 'account', accountId: editor.id, accessLevel: 'edit' },
        { ...grants, principalKind: 'account', accountId: stranger.id, accessLevel: 'view' },
        { ...grants, principalKind: 'team', teamId: foreignTeam.id, accessLevel: 'view' },
    ] });
    let actingAccountId = owner.id;
    const { app, inject } = fixtureApp(() => actingAccountId);
    const url = `/v1/artifacts/${artifactId}/design-builds`;
    const requestId = randomUUID();
    const admit = (sessionId: string) => inject({ method: 'POST', url: `${url}/admission`, payload: { sessionId, requestId } });
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==', 'base64');
    const blobIds = [randomUUID(), randomUUID()];
    const chunks: Uint8Array[] = [];
    for await (const chunk of iterateBinaryUploadFrameV1({
        requestId, sessionId: editorSession.id, manifest: { t: 'plain', v: {} },
        blobs: blobIds.map(blobId => ({ blobId, upload: { t: 'plain', storedSizeBytes: bytes.length } })),
    }, blobIds.map(() => ({ bytes, storedSizeBytes: bytes.length })))) chunks.push(chunk);
    try {
        const ownerAnswer = await admit(ownerSession.id);
        expect(ownerAnswer.statusCode, ownerAnswer.body).toBe(409);
        expect(ownerAnswer.json()).toMatchObject({ readers: expect.arrayContaining([
            { principal: { kind: 'account', accountId: stranger.id }, display: { kind: 'person', name: stranger.username } },
            { principal: { kind: 'team', teamId: foreignTeam.id }, display: { kind: 'team', name: foreignTeam.name, memberCount: 2 } },
        ]) });
        actingAccountId = editor.id;
        const editorAnswer = await admit(editorSession.id);
        const append = await inject({ method: 'POST', url,
            headers: { 'content-type': ARTIFACT_UPLOAD_CONTENT_TYPE_V1 }, payload: Buffer.concat(chunks) });
        for (const answer of [editorAnswer, append]) {
            expect(answer.statusCode, answer.body).toBe(409);
            for (const identity of [stranger.id, 'private-build-reader', foreignTeam.id, foreignTeam.name]) {
                expect.soft(answer.body).not.toContain(identity);
            }
            const opaque = { kind: 'opaque', key: expect.stringMatching(/^[0-9a-f]{64}$/) };
            expect.soft(answer.json()).toMatchObject({ readers: expect.arrayContaining([
                { principal: opaque, display: { kind: 'person', name: null, memberCount: 1 } },
                { principal: opaque, display: { kind: 'team', name: null, memberCount: 2 } },
                { principal: { kind: 'team', teamId: visibleTeam.id }, display: { kind: 'team', name: visibleTeam.name, memberCount: 2 } },
            ]) });
        }
        expect(append.json()).toEqual(editorAnswer.json());
        try {
            const previousKey = { id: 'before', secret: 'design-build-test-key-before' };
            vi.stubEnv('HAPPIER_SERVER_AUTH_KEYRING', JSON.stringify({ active: previousKey }));
            const before = await admit(editorSession.id);
            vi.stubEnv('HAPPIER_SERVER_AUTH_KEYRING', JSON.stringify({
                active: { id: 'after', secret: 'design-build-test-key-after' }, previous: [previousKey],
            }));
            const after = await admit(editorSession.id);
            expect(before.statusCode, before.body).toBe(409);
            expect(after.statusCode, after.body).toBe(409);
            const beforeAnswer = ArtifactDesignBuildAudienceWidenedV1Schema.parse(before.json());
            const afterAnswer = ArtifactDesignBuildAudienceWidenedV1Schema.parse(after.json());
            const opaqueReaders = beforeAnswer.readers.filter(reader => reader.principal.kind === 'opaque');
            expect(opaqueReaders).toHaveLength(2);
            expect(afterAnswer.readers.filter(reader => reader.principal.kind === 'opaque').map(reader => reader.display))
                .toEqual(opaqueReaders.map(reader => reader.display));
            for (const { principal } of opaqueReaders) expect(afterAnswer.readers).not.toContainEqual(expect.objectContaining({ principal }));
        } finally {
            vi.unstubAllEnvs();
        }
    } finally {
        await app.close();
    }
}, 60_000);

it.each(['plain', 'e2ee'] as const)('binds a %s signed Build upload to the Design in the original Save Action', async mode => {
    const owner = await createEncryptionFixtureAccount(mode);
    const serverId = await getOrCreateServerIdentityId();
    const keys = installationKeyPairFixture();
    const machine = await db.machine.create({ data: {
        id: randomUUID(), accountId: owner.id, installationId: randomUUID(), installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
        metadata: mode === 'plain' ? encodePlainMachineStoredContent({ host: 'build', platform: 'linux',
            happyCliVersion: 'test', homeDir: '/home/build', happyHomeDir: '/home/build/.happier' }) : 'encrypted',
        dataEncryptionKey: mode === 'plain' ? decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) : null,
        active: true, operationProtocolCapabilitiesRevision: 1,
        operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
    } });
    const session = await db.session.create({ data: {
        accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: mode, currentStorageState: 'hosted',
    } });
    await db.accessKey.create({ data: { accountId: owner.id, machineId: machine.id, sessionId: session.id, data: 'session-key' } });
    const designId = randomUUID();
    const otherDesignId = randomUUID();
    const artifactKey = randomBytes(32);
    const stored = async (value: unknown) => mode === 'plain'
        ? decodeBase64(encodePlainArtifactStoredContent(value))
        : await sealSessionDataKeyBundleV0(value, artifactKey);
    for (const [artifactId, title] of [[designId, 'Intended'], [otherDesignId, 'Other']] as const) {
        expect(await createArtifact({
            actorUserId: owner.id, artifactId, kind: deriveArtifactStoredKindV1({ kind: DESIGN_WORK_ARTIFACT_KIND_V1 }),
            header: await stored({ kind: DESIGN_WORK_ARTIFACT_KIND_V1, title }), body: await stored({ body: 'work' }),
            ...await artifactKeyFields(mode, owner.id, artifactKey),
        })).toMatchObject({ ok: true });
    }

    const requestId = randomUUID();
    const action = { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.builtSave };
    const input = { action, input: { designArtifactRef: { kind: 'artifact', serverId, artifactId: designId },
        requestId, sessionId: session.id, selection: { kind: 'revision', revision: { headerVersion: 1, bodyVersion: 1 } }, views: [] } };
    const binding = { serverIdentityId: serverId, accountId: owner.id, actionId: ACTION_INVOKE_ACTION_ID_V1,
        authentication: { kind: 'account' as const, tokenEpoch: owner.tokenEpoch }, requestId,
        target: { kind: 'session' as const, sessionId: session.id } };
    const envelope = mode === 'plain' ? { v: 1 as const, requestId, target: binding.target, input }
        : sealExternalActionRequestV2({ binding, input,
            writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
            material: { type: 'dataKey', machineKey: randomBytes(32) }, randomBytes,
            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
    const authorization = await auth.mintExternalActionExecutionAuthorization({
        ...binding, machineId: machine.id, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
    }, {
        requestEnvelope: envelope, verifiedPresentAccountCredential: true,
        input: envelope.v === 1 ? envelope.input : { action: envelope.contributedAction },
        contributedAction: envelope.v === 2 ? envelope.contributedAction : undefined,
    });

    await withAuthenticatedTestApp(registerBuildRoutes, async app => {
        const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==', 'base64');
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        const payloadBytes = mode === 'plain' ? bytes : frameSessionDataKeyBundleV0(await sealAesGcmPayloadWebCrypto(bytes, artifactKey));
        const append = async (artifactId: string, blobIds: readonly string[]) => {
            const path = ARTIFACT_DESIGN_BUILD_UPLOAD_PATH_V1.replace(':id', artifactId);
            const [reference, built] = blobIds.map(blobId => ({ blobId, width: 1, height: 1, mime: 'image/png', sizeBytes: bytes.length, sha256 }));
            const manifest = { views: [{ reference, built }] };
            const metadata = { requestId, sessionId: session.id,
                manifest: mode === 'plain' ? { t: 'plain', v: manifest } : { t: 'encrypted', c: encodeBase64(await stored(manifest)) },
                blobs: blobIds.map(blobId => ({ blobId, upload: {
                    t: mode === 'plain' ? 'plain' : 'encrypted', storedSizeBytes: payloadBytes.length,
                } })),
            };
            const signedMetadata = encodeExternalActionHttpBodyV1({
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: binding.actionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(binding.target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                    authorizationToken: authorization.token, effectActionId: binding.actionId, target: binding.target,
                    installationId: authorization.binding.installationId, requestId, method: 'POST', path, body: metadata,
                    privateKey: keys.secretKey,
                }),
            }, metadata);
            if (!signedMetadata) throw new Error('Expected signed Build upload metadata');
            const chunks: Uint8Array[] = [];
            for await (const chunk of iterateBinaryUploadFrameV1(signedMetadata,
                blobIds.map(() => ({ bytes: payloadBytes, storedSizeBytes: payloadBytes.length })))) chunks.push(chunk);
            return app.inject({ method: 'POST', url: path,
                headers: { 'content-type': ARTIFACT_UPLOAD_CONTENT_TYPE_V1 }, payload: Buffer.concat(chunks) });
        };

        const privateFilesCount = async (artifactId: string) => {
            const directory = join(resolveLocalPrivateFilesDir(harness.envBase), 'artifacts', artifactId);
            const entries = await readdir(directory, { recursive: true, withFileTypes: true }).catch(error => {
                if (error.code === 'ENOENT') return [];
                throw error;
            });
            return entries.filter(entry => entry.isFile()).length;
        };
        const actorArtifacts = { artifact: { accountId: owner.id } };
        const refused = await append(otherDesignId, [randomUUID(), randomUUID()]);
        expect.soft(refused.statusCode, refused.body).toBe(403);
        expect.soft(refused.json()).toEqual({ error: 'credential_scope_denied', authorizationRefusal: 'original_target' });
        expect.soft(await db.artifactDesignBuild.count({ where: actorArtifacts })).toBe(0);
        expect.soft(await db.artifactBlob.count({ where: actorArtifacts })).toBe(0);
        expect.soft(await db.uploadedFile.count({ where: { accountId: owner.id } })).toBe(0);
        expect.soft(await privateFilesCount(designId) + await privateFilesCount(otherDesignId)).toBe(0);

        const blobIds = [randomUUID(), randomUUID()];
        const created = await append(designId, blobIds);
        expect(created.statusCode, created.body).toBe(200);
        expect(created.json()).toEqual({ number: 1 });
        const designBuilds = `/v1/artifacts/${designId}/design-builds`;
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const headers = { authorization: `Bearer ${token}` };
        const path = `${designBuilds}/admission`;
        const body = { sessionId: session.id, requestId };
        const signedHeaders = {
            [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
            [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: binding.actionId,
            [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(binding.target),
            [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                authorizationToken: authorization.token, effectActionId: binding.actionId, target: binding.target,
                installationId: authorization.binding.installationId, requestId, method: 'POST', path, body,
                privateKey: keys.secretKey,
            }),
        };
        const receipt = await app.inject({ method: 'POST', url: path, payload: body, headers: signedHeaders });
        expect(receipt.statusCode, receipt.body).toBe(200);
        expect(receipt.json()).toEqual({ readers: [], savedBuildNumber: 1 });
        const opened = await app.inject({ url: `${designBuilds}/1`, headers });
        expect(opened.statusCode, opened.body).toBe(200);
        const { number, createdAt, bytes: buildBytes } = opened.json();
        const summarized = await app.inject({ url: `${designBuilds}/summaries`, headers });
        expect(summarized.statusCode, summarized.body).toBe(200);
        expect(summarized.json()).toEqual({ builds: [{ number, createdAt, bytes: buildBytes }] });
        const replay = await append(designId, blobIds);
        expect(replay.statusCode, replay.body).toBe(200);
        expect(replay.json()).toEqual({ number: 1 });
        expect(await db.artifactDesignBuild.count({ where: { artifactId: designId } })).toBe(1);
        expect(await db.artifactBlob.count({ where: { artifactId: designId } })).toBe(2);
        expect(await privateFilesCount(designId)).toBe(2);
    }, { authentication: 'real' });
});
