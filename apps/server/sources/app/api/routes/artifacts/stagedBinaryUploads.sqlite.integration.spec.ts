import { createHash, randomBytes, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { type AddressInfo } from 'node:net';
import { join, sep } from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getHappierTempRoot, readHappierTempDirOwner } from '@happier-dev/cli-common/tempDirs';
import { frameSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { sealAesGcmPayloadWebCrypto } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ARTIFACT_UPLOAD_CONTENT_TYPE_V1, ARTIFACT_UPLOAD_PATH_V1, DISCUSSION_UPLOAD_CONTENT_TYPE_V1 } from '@happier-dev/transfers';
import { db } from '@/storage/db';
import { logger } from '@/utils/logging/log';
import { resolveLocalPrivateFilesDir } from '@/storage/privateFiles/privateFilesLocal';
import { decodeBase64 } from 'privacy-kit';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { openArtifactBlobBytes } from '@/app/artifacts/artifactBlobService';
import { openDiscussionAttachmentBytes } from '@/app/discussions/attachmentService';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { uploadDesignCoverFixture } from '@/testkit/designCoverHttp';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { createAttachmentApp } from '../discussions/discussionAttachments.testkit';
import { artifactsRoutes } from './artifactsRoutes';
import { registerArtifactUploadRoutes } from './registerArtifactUploadRoutes';

const staging = vi.hoisted(() => ({
    fullReads: 0, fullStoragePrefix: '', failUploadRemoval: false,
    afterPrivateWrite: undefined as ((path: string) => void) | undefined,
    failRemovalPath: '', failedCandidateRemovals: 0,
}));
vi.mock('node:fs/promises', async importOriginal => {
    const actual = await importOriginal<typeof fs>();
    const readFile: typeof actual.readFile = (async (...args: Parameters<typeof actual.readFile>) => {
        if (String(args[0]).endsWith('.upload')) staging.fullReads += 1;
        return actual.readFile(...args);
    }) as typeof actual.readFile;
    const writeFile: typeof actual.writeFile = async (path, data, options) => {
        if (staging.fullStoragePrefix && String(path).startsWith(staging.fullStoragePrefix)) {
            throw Object.assign(new Error('Storage full'), { code: 'ENOSPC' });
        }
        await actual.writeFile(path, data, options);
        staging.afterPrivateWrite?.(String(path));
    };
    const rm: typeof actual.rm = async (path, options) => {
        if (staging.failUploadRemoval && String(path).endsWith('.upload')) {
            throw Object.assign(new Error('Scratch file busy'), { code: 'EBUSY' });
        }
        if (staging.failRemovalPath && String(path) === staging.failRemovalPath) {
            staging.failedCandidateRemovals += 1;
            throw Object.assign(new Error('Candidate file busy'), { code: 'EBUSY' });
        }
        await actual.rm(path, options);
    };
    return { ...actual, readFile, writeFile, rm };
});

const profile = process.env.HAPPIER_TEST_PROFILE_STAGED_BINARY_UPLOAD;
const chunk = Buffer.alloc(64 * 1024);
for (let index = 0; index < chunk.length; index++) chunk[index] = index % 251;
const CHUNKS = profile ? 400 : 2;
const sizeBytes = chunk.length * CHUNKS + (profile ? 0 : 1);
function* payload() {
    for (let index = 0; index < CHUNKS; index++) yield chunk;
    if (!profile) yield chunk.subarray(0, 1);
}
const sha256 = (() => {
    const hash = createHash('sha256');
    for (const bytes of payload()) hash.update(bytes);
    return hash.digest('hex');
})();

describe('staged binary HTTP finalization (SQLite, local private storage)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-staged-binary-http-', initEncrypt: true, initFiles: true,
        });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it('serves a current Design cover to a signed-in reader and releases it as soon as the head moves', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        const artifactId = randomUUID();
        const header = encodePlainArtifactStoredContent({ kind: 'design_work.v1', title: 'Design' });
        const body = encodePlainArtifactStoredContent({ body: 'first version' });
        expect(await createArtifact({ artifactId, actorUserId: owner.id, header: decodeBase64(header),
            body: decodeBase64(body), dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        })).toMatchObject({ ok: true });
        await db.artifactGrant.create({ data: { artifactId, principalKind: 'account', accountId: reader.id,
            accessLevel: 'view', createdByAccountId: owner.id } });
        let actor = owner.id;
        const { app, restoreEnvironment } = createAttachmentApp(() => actor);
        artifactsRoutes(app);
        const get = (version: number) => app.inject({ url: `/v1/artifacts/${artifactId}/cover/${version}` });
        const upload = (bodyVersion = 1) => uploadDesignCoverFixture(app, { artifactId, bodyVersion });
        const usage = async () => {
            const response = await app.inject({ url: '/v1/artifacts/storage/usage' });
            expect(response.statusCode, response.body).toBe(200);
            return response.json<{ usedBytes: number }>().usedBytes;
        };
        try {
            expect((await get(1)).statusCode).toBe(404);
            const before = await db.artifact.findUniqueOrThrow({ where: { id: artifactId },
                select: { updatedAt: true, seq: true, bodyVersion: true } });
            const usageBefore = await usage();
            const { response: saved, bytes: picture, blobId } = await upload();
            expect(saved.statusCode, saved.body).toBe(200);
            expect(saved.json()).toEqual({ status: 'saved' });
            expect((await upload()).response.json()).toEqual({ status: 'not_needed' });
            const stored = await db.artifactBlob.findUniqueOrThrow({ where: { id: blobId } });
            expect(await usage()).toBe(usageBefore + Number(stored.storedSizeBytes));
            expect(await db.artifact.findUnique({ where: { id: artifactId },
                select: { updatedAt: true, seq: true, bodyVersion: true } })).toEqual(before);
            actor = reader.id;
            expect((await get(1)).json()).toMatchObject({ content: { t: 'plain', v: picture.toString('base64') } });
            expect((await app.inject({ url: `/v1/artifacts/${artifactId}/blobs/${blobId}` })).statusCode).toBe(404);
            await db.artifactGrant.deleteMany({ where: { artifactId, accountId: reader.id } });
            expect((await get(1)).statusCode).toBe(404);
            actor = owner.id;
            const update = await app.inject({ method: 'POST', url: `/v1/artifacts/${artifactId}`,
                payload: { body: encodePlainArtifactStoredContent({ body: 'next version' }), expectedBodyVersion: 1 } });
            expect(update.statusCode, update.body).toBe(200);
            expect((await get(1)).statusCode).toBe(404);
            expect((await get(2)).statusCode).toBe(404);
            expect((await upload()).response.json()).toEqual({ status: 'not_needed' });
            expect(await db.artifactBlob.findUnique({ where: { id: blobId } })).toBeNull();
            await expect(openArtifactBlobBytes(owner.id, stored)).rejects.toThrow();

            const next = await upload(2);
            expect(next.response.json()).toEqual({ status: 'saved' });
            const nextStored = await db.artifactBlob.findUniqueOrThrow({ where: { id: next.blobId } });
            const removed = await app.inject({ method: 'DELETE', url: `/v1/artifacts/${artifactId}` });
            expect(removed.statusCode, removed.body).toBe(200);
            expect((await get(2)).statusCode).toBe(404);
            expect(await usage()).toBe(0);
            expect(await db.artifactBlob.findUnique({ where: { id: next.blobId } })).toBeNull();
            await expect(openArtifactBlobBytes(owner.id, nextStored)).rejects.toThrow();
        } finally {
            await app.close();
            restoreEnvironment();
        }
    }, 60_000);

    it('serves a Team Design cover through membership and withdraws it when the member leaves', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Design cover Team' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: reader.id, role: 'member' } });
        const artifactId = randomUUID();
        const stored = (content: unknown) => decodeBase64(encodePlainArtifactStoredContent(content));
        expect(await createArtifact({ artifactId, actorUserId: owner.id, owner: { kind: 'team', teamId: team.id },
            header: stored({ kind: 'design_work.v1', title: 'Team Work' }), body: stored({ body: 'first version' }),
            dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        })).toMatchObject({ ok: true });
        let actor = owner.id;
        const { app, restoreEnvironment } = createAttachmentApp(() => actor);
        artifactsRoutes(app);
        try {
            const cover = await uploadDesignCoverFixture(app, { artifactId });
            expect(cover.response.statusCode, cover.response.body).toBe(200);
            expect(cover.response.json()).toEqual({ status: 'saved' });
            actor = reader.id;
            const read = () => app.inject({ url: `/v1/artifacts/${artifactId}/cover/1` });
            const available = await read();
            expect(available.statusCode, available.body).toBe(200);
            expect(available.json().content).toEqual({ t: 'plain', v: cover.bytes.toString('base64') });
            await db.teamMembership.delete({ where: { id: membership.id } });
            expect((await read()).statusCode).toBe(404);
        } finally {
            await app.close();
            restoreEnvironment();
        }
    }, 60_000);

    it('returns the committed artifact when scratch cleanup fails', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { app, restoreEnvironment } = createAttachmentApp(() => owner.id);
        registerArtifactUploadRoutes(app);
        const artifactId = randomUUID();
        const blobId = randomUUID();
        const metadata = {
            kind: 'create', t: 'plain', artifactId, blobId, sizeBytes,
            header: encodePlainArtifactStoredContent({ title: 'Upload fixture' }),
            body: encodePlainArtifactStoredContent({ body: { blobId, sizeBytes, sha256, mime: 'application/octet-stream' } }),
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        };
        try {
            staging.failUploadRemoval = true;
            const response = await app.inject({ method: 'POST', url: ARTIFACT_UPLOAD_PATH_V1,
                headers: { 'content-type': ARTIFACT_UPLOAD_CONTENT_TYPE_V1 },
                payload: Buffer.concat([Buffer.from(JSON.stringify(metadata) + '\n'), ...payload()]),
            });
            expect(await db.artifact.findUnique({ where: { id: artifactId }, select: { currentBlobId: true } }))
                .toEqual({ currentBlobId: blobId });
            expect(response.statusCode, response.body).toBe(200);
        } finally {
            staging.failUploadRemoval = false;
            await app.close();
            restoreEnvironment();
        }
    }, 60_000);

    it('replaces a shared Team Design Blob for an Agent of its editor', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Design' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: 'owner' } });
        const artifactId = randomUUID();
        expect(await createArtifact({ artifactId, actorUserId: account.id,
            header: decodeBase64(encodePlainArtifactStoredContent({ kind: 'design_work.v1', title: 'Design' })),
            body: decodeBase64(encodePlainArtifactStoredContent({ body: '{}' })),
            dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        })).toMatchObject({ ok: true });
        await db.artifactGrant.create({ data: { artifactId, principalKind: 'team', teamId: team.id,
            accessLevel: 'edit', createdByAccountId: account.id } });
        const { app, restoreEnvironment } = createAttachmentApp(() => account.id, { authenticate: request => { request.authAuthority = 'account_automation'; } });
        artifactsRoutes(app);
        const blobId = randomUUID();
        const body = encodePlainArtifactStoredContent({ body: { blobId, sizeBytes, sha256, mime: 'application/octet-stream' } });
        const metadata = { kind: 'update', t: 'plain', artifactId, blobId, sizeBytes, body, expectedBodyVersion: 1 };
        const upload = () => app.inject({ method: 'POST', url: ARTIFACT_UPLOAD_PATH_V1,
            headers: { 'content-type': ARTIFACT_UPLOAD_CONTENT_TYPE_V1 },
            payload: Buffer.concat([Buffer.from(JSON.stringify(metadata) + '\n'), ...payload()]),
        });
        const list = async (url: string) => {
            const response = await app.inject({ url });
            expect(response.statusCode, response.body).toBe(200);
            return (response.json() as { id: string; hasBinaryBody?: true }[]).find(row => row.id === artifactId);
        };
        try {
            expect(await list('/v1/artifacts?includeBinaryBodyPresence=true')).not.toHaveProperty('hasBinaryBody');
            const response = await upload();
            expect(response.statusCode, response.body).toBe(200);
            expect(await db.artifact.findUnique({ where: { id: artifactId }, select: { currentBlobId: true, bodyVersion: true } }))
                .toEqual({ currentBlobId: blobId, bodyVersion: 2 });
            expect(await list('/v1/artifacts')).not.toHaveProperty('hasBinaryBody');
            const metadataRow = await list('/v1/artifacts?includeBinaryBodyPresence=true');
            expect(metadataRow).toMatchObject({ id: artifactId, hasBinaryBody: true });
            expect(metadataRow).not.toHaveProperty('currentBlobId');
            expect(metadataRow).not.toHaveProperty('body');

            const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: viewer.id, role: 'member' } });
            await db.artifactGrant.updateMany({ where: { artifactId, teamId: team.id }, data: { accessLevel: 'view' } });
            const { app: viewerApp, restoreEnvironment: restoreViewerEnvironment } = createAttachmentApp(() => viewer.id, {
                authenticate: request => { request.authAuthority = 'account_automation'; },
            });
            artifactsRoutes(viewerApp);
            try {
                const rejectedBlobId = randomUUID();
                const denied = await viewerApp.inject({ method: 'POST', url: ARTIFACT_UPLOAD_PATH_V1,
                    headers: { 'content-type': ARTIFACT_UPLOAD_CONTENT_TYPE_V1 },
                    payload: Buffer.concat([Buffer.from(JSON.stringify({ ...metadata, blobId: rejectedBlobId, expectedBodyVersion: 2,
                        body: encodePlainArtifactStoredContent({ body: { blobId: rejectedBlobId, sizeBytes, sha256, mime: 'application/octet-stream' } }),
                    }) + '\n'), ...payload()]),
                });
                expect.soft(denied.statusCode, denied.body).toBe(403);
                expect.soft(denied.json()).toEqual({ error: 'artifact_view_only' });
                expect(await db.artifact.findUnique({ where: { id: artifactId }, select: { currentBlobId: true, bodyVersion: true } }))
                    .toEqual({ currentBlobId: blobId, bodyVersion: 2 });
            } finally {
                await viewerApp.close();
                restoreViewerEnvironment();
            }
        } finally {
            await app.close();
            restoreEnvironment();
        }
    }, 60_000);

    it('preserves the original blob and upload failure across conversion staging and cancellation faults', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const artifactId = randomUUID();
        const blobId = randomUUID();
        let interruptConversion = false;
        const { app, restoreEnvironment } = createAttachmentApp(() => owner.id, {
            authenticate: request => {
                if (!interruptConversion) return;
                const prefix = join(resolveLocalPrivateFilesDir(), 'artifacts', artifactId, blobId) + sep;
                staging.afterPrivateWrite = path => {
                    if (!path.startsWith(prefix)) return;
                    staging.failRemovalPath = path;
                    request.raw.emit('aborted');
                };
            },
        });
        artifactsRoutes(app);
        const original = Buffer.from('original blob');
        const replacement = Buffer.from([2, 1, 2]);
        const warnings = vi.spyOn(logger, 'warn');
        const upload = (metadata: object, bytes: Buffer) => app.inject({ method: 'POST', url: ARTIFACT_UPLOAD_PATH_V1,
            headers: { 'content-type': ARTIFACT_UPLOAD_CONTENT_TYPE_V1 },
            payload: Buffer.concat([Buffer.from(JSON.stringify({ artifactId, blobId, sizeBytes: bytes.length, ...metadata }) + '\n'), bytes]),
        });
        try {
            const created = await upload({
                kind: 'create', t: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                header: encodePlainArtifactStoredContent({ title: 'Source' }),
                body: encodePlainArtifactStoredContent({ body: { blobId, mime: 'application/octet-stream',
                    sizeBytes: original.length, sha256: createHash('sha256').update(original).digest('hex') } }),
            }, original);
            expect(created.statusCode, created.body).toBe(200);
            const convert = () => upload({ kind: 'encryption-conversion', t: 'encrypted' }, replacement);
            const staged = await convert();
            expect(staged.statusCode, staged.body).toBe(200);
            expect((await app.inject({ method: 'DELETE', url: '/v1/artifacts/content/uploads/' + staged.json().uploadId })).statusCode).toBe(200);

            staging.fullStoragePrefix = join(resolveLocalPrivateFilesDir(), 'artifacts', artifactId, blobId) + sep;
            const refused = await convert();
            expect.soft(refused.statusCode, refused.body).toBe(503);
            expect.soft(refused.json()).toEqual({ error: 'private_storage_unavailable', reason: 'backend_unavailable' });

            staging.fullStoragePrefix = '';
            interruptConversion = true;
            const canceled = await convert();
            expect(staging.failedCandidateRemovals).toBeGreaterThan(0);
            expect.soft(canceled.statusCode, canceled.body).toBe(400);
            expect.soft(canceled.json()).toEqual({ error: 'artifact_upload_failed' });
            const entries = warnings.mock.calls.map(([entry]) => entry);
            expect(entries).toEqual(expect.arrayContaining([
                expect.objectContaining({ module: 'artifact-upload',
                    failureCause: expect.objectContaining({ errorCode: 'EBUSY' }) }),
                expect.objectContaining({ module: 'artifact-upload', statusCode: 400,
                    failureCause: expect.objectContaining({ errorCode: null }) }),
            ]));
            const read = await app.inject({ url: '/v1/artifacts/' + artifactId + '/blobs/' + blobId });
            expect(read.statusCode, read.body).toBe(200);
            expect(read.json()).toMatchObject({ blobId, content: { t: 'plain', v: original.toString('base64') } });
        } finally {
            staging.fullStoragePrefix = '';
            staging.afterPrivateWrite = undefined;
            staging.failRemovalPath = '';
            warnings.mockRestore();
            await app.close();
            restoreEnvironment();
        }
    }, 60_000);

    it('returns the Discussion storage refusal for a full store during attachment or conversion finalization', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(owner.id, reader.id);
        const { app, restoreEnvironment } = createAttachmentApp(() => owner.id);
        const blobId = randomUUID();
        const original = Buffer.from('original attachment');
        const replacement = Buffer.from(frameSessionDataKeyBundleV0(
            await sealAesGcmPayloadWebCrypto(original, randomBytes(32)),
        ));
        const create = { operation: 'create', input: { creationLocalId: randomUUID(),
            titleContent: { t: 'plain', v: { v: 1, title: 'Attachment' } },
            participants: [{ kind: 'account', accountId: reader.id }],
            firstMessage: { localId: randomUUID(), mentionedAccountIds: [], attachments: [{ blobId, t: 'plain' }],
                content: { t: 'plain', v: { v: 1, parts: [{ t: 'attachment', attachment: {
                    kind: 'file', id: blobId, name: 'attachment.txt', file: { blobId, mime: 'text/plain',
                        sizeBytes: original.length, sha256: createHash('sha256').update(original).digest('hex') },
                } }] } },
            },
        }, attachments: [{ blobId, t: 'plain', storedSizeBytes: original.length }] };
        const upload = (metadata: object, bytes: Buffer) => app.inject({ method: 'POST', url: '/v1/discussions/upload',
            headers: { 'content-type': DISCUSSION_UPLOAD_CONTENT_TYPE_V1 },
            payload: Buffer.concat([Buffer.from(JSON.stringify(metadata) + '\n'), bytes]),
        });
        const storagePrefix = join(resolveLocalPrivateFilesDir(), 'discussions', blobId) + sep;
        const expectStorageRefusal = (response: Awaited<ReturnType<typeof upload>>) => {
            expect.soft(response.statusCode, response.body).toBe(409);
            expect.soft(response.json()).toEqual({ error: 'discussion_content_unavailable' });
        };
        try {
            staging.fullStoragePrefix = storagePrefix;
            const malformed = await upload(create, original.subarray(0, -1));
            expect(malformed.statusCode).toBe(400);
            expect(malformed.json()).toEqual({ error: 'discussion_invalid_content' });
            expectStorageRefusal(await upload(create, original));
            expect(await db.discussion.count({ where: { ownerAccountId: owner.id } })).toBe(0);
            expect(await db.discussionAttachment.count({ where: { blobId } })).toBe(0);

            staging.fullStoragePrefix = '';
            const created = await upload(create, original);
            expect(created.statusCode, created.body).toBe(200);
            const { discussion, firstMessage } = created.json();
            const conversion = { operation: 'encryption-conversion', input: {
                discussionId: discussion.id, messageId: firstMessage.id, blobId,
            }, attachments: [{ blobId, t: 'encrypted', storedSizeBytes: replacement.length }] };
            staging.fullStoragePrefix = storagePrefix;
            expectStorageRefusal(await upload(conversion, replacement));
            const stored = await db.discussionAttachment.findUniqueOrThrow({ where: { blobId } });
            expect(await openDiscussionAttachmentBytes(stored)).toEqual(new Uint8Array(original));
            expect(await db.uploadedFile.count({ where: { accountId: owner.id } })).toBe(0);
        } finally {
            staging.fullStoragePrefix = '';
            await app.close();
            restoreEnvironment();
        }
    }, 60_000);

    for (const kind of ['artifact', 'discussion'] as const) {
        it.runIf(!profile || profile === kind)(`commits a staged ${kind} upload, retries and cleans up`, async () => {
            staging.fullReads = 0;
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
            await makeShareEligibleForTest(owner.id, reader.id);
            const { app, restoreEnvironment } = createAttachmentApp(() => owner.id);
            registerArtifactUploadRoutes(app);
            const blobId = randomUUID();
            const artifactId = randomUUID();
            const file = { blobId, mime: 'application/octet-stream', sizeBytes, sha256 };
            const metadata = kind === 'artifact' ? {
                kind: 'create', t: 'plain', artifactId, blobId, sizeBytes,
                header: encodePlainArtifactStoredContent({ title: 'Staged upload fixture' }),
                body: encodePlainArtifactStoredContent({ body: file }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            } : {
                operation: 'create', input: { creationLocalId: randomUUID(),
                    titleContent: { t: 'plain', v: { v: 1, title: 'Staged upload fixture' } },
                    participants: [{ kind: 'account', accountId: reader.id }],
                    firstMessage: { localId: randomUUID(), mentionedAccountIds: [], attachments: [{ blobId, t: 'plain' }],
                        content: { t: 'plain', v: { v: 1, parts: [{ t: 'attachment',
                            attachment: { kind: 'file', id: blobId, name: 'fixture.bin', file } }] } },
                    },
                },
                attachments: [{ blobId, t: 'plain', storedSizeBytes: sizeBytes }],
            };
            try {
                await app.listen({ host: '127.0.0.1', port: 0 });
                const port = (app.server.address() as AddressInfo).port;
                const url = `http://127.0.0.1:${port}` + (kind === 'artifact' ? ARTIFACT_UPLOAD_PATH_V1 : '/v1/discussions/upload');
                const send = async (complete: boolean) => {
                    const body = Readable.toWeb(Readable.from((function* () {
                        yield Buffer.from(JSON.stringify(metadata) + '\n');
                        if (complete) yield* payload();
                        else yield chunk;
                    })()));
                    const baseline = process.memoryUsage.rss();
                    let peak = baseline;
                    const sample = setInterval(() => { peak = Math.max(peak, process.memoryUsage.rss()); }, 2);
                    const started = performance.now();
                    try {
                        const response = await fetch(url, { method: 'POST', body, duplex: 'half',
                            headers: { 'content-type': kind === 'artifact' ? ARTIFACT_UPLOAD_CONTENT_TYPE_V1 : DISCUSSION_UPLOAD_CONTENT_TYPE_V1 },
                        } as RequestInit);
                        const responseText = await response.text();
                        if (profile) console.info(JSON.stringify({ kind, complete, sizeBytes, status: response.status,
                            baseline, peak: Math.max(peak, process.memoryUsage.rss()), peakProcessKiB: process.resourceUsage().maxRSS,
                            completionMs: performance.now() - started }));
                        return { status: response.status, responseText };
                    } finally { clearInterval(sample); }
                };
                const truncated = await send(false);
                expect(truncated.status).toBe(400);
                expect(await db.uploadedFile.count({ where: { accountId: owner.id } })).toBe(0);

                const initial = await send(true);
                expect(initial.status, initial.responseText).toBe(200);
                const retry = await send(true);
                expect(retry.status, retry.responseText).toBe(200);
                const verify = async <T extends { storedSizeBytes: bigint }>(rows: T[], open: (row: T) => Promise<Uint8Array>) => {
                    expect(rows).toHaveLength(1);
                    expect(rows[0]!.storedSizeBytes).toBeGreaterThan(BigInt(sizeBytes));
                    if (!profile) expect(createHash('sha256').update(await open(rows[0]!)).digest('hex')).toBe(sha256);
                };
                if (kind === 'artifact') {
                    await verify(await db.artifactBlob.findMany({ where: { id: blobId } }), row => openArtifactBlobBytes(owner.id, row));
                } else {
                    await verify(await db.discussionAttachment.findMany({ where: { blobId } }), openDiscussionAttachmentBytes);
                }
                expect(await db.uploadedFile.count({ where: { accountId: owner.id } })).toBe(0);
                const root = getHappierTempRoot();
                const transferDirectories = (await fs.readdir(root, { withFileTypes: true }))
                    .filter(entry => entry.isDirectory())
                    .map(entry => join(root, entry.name))
                    .filter(directory => {
                        const owner = readHappierTempDirOwner(directory);
                        return owner?.pid === process.pid && owner.purpose === 'file-transfers';
                    });
                expect(transferDirectories.length).toBeGreaterThan(0);
                for (const directory of transferDirectories) expect(await fs.readdir(directory)).toEqual([]);
                expect(staging.fullReads).toBe(0);
            } finally {
                await app.close();
                restoreEnvironment();
            }
        }, 60_000);
    }
});
