import { createHash, randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as privacyKit from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { DiscussionMessageContentV1Schema } from '@happier-dev/protocol/discussions/content';
import type { AccountEncryptionMigrateDiscussionsDirectiveV1 } from '@happier-dev/protocol/discussions/accountEncryptionMigration';
import tweetnacl from 'tweetnacl';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import * as privateFiles from '@/storage/blob/files';
import { deleteAccountPrivateFileUploads } from '@/storage/privateFiles/accountPrivateFileCustody';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import type { SqlTelemetryAccumulator } from '@/utils/sqlTelemetry';
import { runWithWebLatencySqlTelemetry } from '@/utils/webLatencyTrace';
import {
    discussionAttachmentCandidateStorageKey,
    discussionAttachmentRejectedUploadReuseKey,
    prepareDiscussionAttachmentWrite,
    readDiscussionAttachment,
} from './attachmentService';
import {
    discussionConversionAttachmentCustody,
    prepareDiscussionAttachmentAccountEncryptionConversions,
} from './attachmentEncryptionConversion';
import { migrateDiscussionAccountEncryptionInTx } from './accountEncryptionMigration';
import { readArtifactBlob } from '@/app/artifacts/artifactBlobService';
import * as artifactAccessService from '@/app/artifacts/artifactAccessService';

describe('Server attachments, custody GC & blob read cost contracts (W26-S)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w26s-attachments-perf-',
            initAuth: false,
            initEncrypt: true,
            initFiles: true,
            env: { HAPPIER_SQL_TELEMETRY: '1' },
        });
    }, 180_000);

    beforeEach(() => {
        harness.resetEnv();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it('deleteAccountPrivateFileUploads batches UploadedFile custody deletes (32 -> 1 SQL) and retains failed locators', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const uploadCount = 32;
        const uploads: Array<{ id: string; accountId: string; path: string; reuseKey: string }> = [];

        for (let i = 0; i < uploadCount; i += 1) {
            const blobId = randomUUID();
            const path = discussionAttachmentCandidateStorageKey(blobId, randomUUID());
            const reuseKey = discussionAttachmentRejectedUploadReuseKey(blobId);
            await privateFiles.writePrivateFile(path, new Uint8Array([i & 0xff, 1, 2, 3]));
            const row = await db.uploadedFile.create({
                data: { accountId: account.id, path, reuseKey },
            });
            uploads.push({ id: row.id, accountId: account.id, path, reuseKey });
        }

        const telemetry: SqlTelemetryAccumulator = {
            sqlCount: 0,
            ormCount: 0,
            txCount: 0,
            shapes: new Map(),
        };

        await runWithWebLatencySqlTelemetry(telemetry, () => deleteAccountPrivateFileUploads(uploads));

        // Before fix: 32 separate db.uploadedFile.deleteMany calls (32 SQL DELETE statements).
        // After fix: 1 batched deleteMany call (1 SQL DELETE statement).
        expect(telemetry.ormCount).toBe(1);
        expect(telemetry.sqlCount).toBe(1);
        expect(await db.uploadedFile.count({ where: { accountId: account.id } })).toBe(0);

        // Partial physical failure must delete only the succeeded rows in 1 batch and retain the failed locator.
        const partialUploads: Array<{ id: string; accountId: string; path: string; reuseKey: string }> = [];
        for (let i = 0; i < 4; i += 1) {
            const blobId = randomUUID();
            const path = discussionAttachmentCandidateStorageKey(blobId, randomUUID());
            const reuseKey = discussionAttachmentRejectedUploadReuseKey(blobId);
            await privateFiles.writePrivateFile(path, new Uint8Array([9, i]));
            const row = await db.uploadedFile.create({
                data: { accountId: account.id, path, reuseKey },
            });
            partialUploads.push({ id: row.id, accountId: account.id, path, reuseKey });
        }
        const failPath = partialUploads[2]!.path;
        const originalDelete = privateFiles.deletePrivateFile;
        vi.spyOn(privateFiles, 'deletePrivateFile').mockImplementation(async (key: string) => {
            if (key === failPath) throw new Error('simulated_storage_outage');
            return await originalDelete(key);
        });

        const partialTelemetry: SqlTelemetryAccumulator = {
            sqlCount: 0,
            ormCount: 0,
            txCount: 0,
            shapes: new Map(),
        };
        await expect(
            runWithWebLatencySqlTelemetry(partialTelemetry, () => deleteAccountPrivateFileUploads(partialUploads)),
        ).rejects.toThrow('simulated_storage_outage');
        expect(partialTelemetry.ormCount).toBe(1);
        expect(partialTelemetry.sqlCount).toBe(1);
        const remaining = await db.uploadedFile.findMany({ where: { accountId: account.id } });
        expect(remaining.map((r) => r.path)).toEqual([failPath]);
    });

    it('migrateDiscussionAccountEncryptionInTx batches UploadedFile validation and custody deletes (32 -> 2 ORM calls for 16 attachments)', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const titleContent = { t: 'plain' as const, v: { v: 1 as const, title: 'Design review' } };
        const discussion = await db.discussion.create({
            data: {
                id: randomUUID(),
                creationLocalId: randomUUID(),
                creationEqualityEvidenceV1: {},
                lastMessageAt: new Date(),
                ownerAccountId: account.id,
                encryptionMode: 'plain',
                titleContent,
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                messageSeq: 16,
            },
        });

        const attachmentCount = 16;
        const directiveMessages: AccountEncryptionMigrateDiscussionsDirectiveV1['items'][number]['messages'] = [];

        for (let i = 0; i < attachmentCount; i += 1) {
            const bytes = new Uint8Array(Buffer.from(`migration-payload-${i}`, 'utf8'));
            const base64 = privacyKit.encodeBase64(bytes);
            const sha256 = createHash('sha256').update(bytes).digest('hex');
            const blobId = randomUUID();
            const messageId = randomUUID();

            const sourcePrepared = await prepareDiscussionAttachmentWrite({
                accountId: account.id,
                blobId,
                content: { t: 'plain', v: base64 },
            });
            const messageContent = {
                t: 'plain' as const,
                v: DiscussionMessageContentV1Schema.parse({
                    v: 1,
                    parts: [
                        { t: 'text', text: `msg-${i}` },
                        {
                            t: 'attachment',
                            attachment: {
                                kind: 'file',
                                id: blobId,
                                name: `file-${i}.bin`,
                                file: {
                                    blobId,
                                    mime: 'application/octet-stream',
                                    sizeBytes: bytes.byteLength,
                                    sha256,
                                },
                            },
                        },
                    ],
                }),
            };
            await db.discussionMessage.create({
                data: {
                    id: messageId,
                    discussionId: discussion.id,
                    seq: i + 1,
                    localId: randomUUID(),
                    requestEqualityEvidenceV1: {},
                    authorAccountId: account.id,
                    content: messageContent,
                },
            });
            await db.discussionAttachment.create({
                data: {
                    blobId,
                    messageId,
                    storageKey: sourcePrepared.row.storageKey,
                    encryptionMode: 'plain',
                    storedSizeBytes: sourcePrepared.row.storedSizeBytes,
                },
            });
            await db.uploadedFile.deleteMany({
                where: { accountId: account.id, path: sourcePrepared.row.storageKey },
            });

            const targetPrepared = await prepareDiscussionAttachmentWrite({
                accountId: account.id,
                blobId,
                content: { t: 'encrypted', c: base64 },
            });
            await db.uploadedFile.updateMany({
                where: { accountId: account.id, path: targetPrepared.row.storageKey },
                data: { reuseKey: discussionConversionAttachmentCustody(targetPrepared.row) },
            });
            const uploadId = targetPrepared.row.storageKey.split('/').at(-1)!;
            directiveMessages.push({
                id: messageId,
                expectedContent: messageContent,
                content: { t: 'encrypted', c: privacyKit.encodeBase64(new Uint8Array([4, 5, 6, i])) },
                attachments: [
                    {
                        blobId,
                        expectedContentSha256: sha256,
                        content: { t: 'encrypted', uploadId, contentSha256: targetPrepared.contentSha256 },
                    },
                ],
            });
        }

        const keyPair = tweetnacl.box.keyPair();
        const sealedKey = sealEncryptedDataKeyEnvelopeV1({
            purpose: 'discussion',
            suite: 'legacy',
            dataKey: tweetnacl.randomBytes(32),
            recipientPublicKey: keyPair.publicKey,
            randomBytes: tweetnacl.randomBytes,
        });
        const directive: AccountEncryptionMigrateDiscussionsDirectiveV1 = {
            items: [
                {
                    discussionId: discussion.id,
                    expectedDataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    dataEncryptionKey: privacyKit.encodeBase64(sealedKey),
                    expectedTitleContent: titleContent,
                    titleContent: { t: 'encrypted', c: privacyKit.encodeBase64(new Uint8Array([9, 8, 7])) },
                    messages: directiveMessages,
                    recipientKeyEnvelopes: [],
                },
            ],
        };

        const preparedAttachments = await prepareDiscussionAttachmentAccountEncryptionConversions({
            accountId: account.id,
            directive,
        });
        expect(preparedAttachments).not.toBeNull();

        const telemetry: SqlTelemetryAccumulator = {
            sqlCount: 0,
            ormCount: 0,
            txCount: 0,
            shapes: new Map(),
        };

        const result = await runWithWebLatencySqlTelemetry(telemetry, () =>
            inTx(async (tx) =>
                migrateDiscussionAccountEncryptionInTx(tx, {
                    accountId: account.id,
                    fromMode: 'plain',
                    toMode: 'e2ee',
                    directive,
                    preparedAttachments: preparedAttachments!,
                }),
            ),
        );

        expect(result.status).toBe('applied');
        const shapes = [...telemetry.shapes.entries()];
        const countShape = (prefix: string) =>
            shapes.reduce((sum, [shape, entry]) => (shape.startsWith(prefix) ? sum + entry.count : sum), 0);
        // Before fix: 16 UploadedFile.findFirst + 16 UploadedFile.deleteMany = 32 ORM/SQL calls!
        // After fix: 0 UploadedFile.findFirst, 1 UploadedFile.findMany, 1 UploadedFile.deleteMany = 2 calls!
        expect(countShape('UploadedFile.findFirst')).toBe(0);
        expect(countShape('UploadedFile.findMany')).toBe(1);
        expect(countShape('UploadedFile.deleteMany')).toBe(1);
    });

    it('readDiscussionAttachment and readArtifactBlob avoid full-buffer copy before base64 encode, and readArtifactBlob uses bodyless header projection', async () => {
        const account = await db.account.create({
            data: { encryptionMode: 'plain' },
        });
        const payload = new Uint8Array(64 * 1024);
        for (let i = 0; i < payload.byteLength; i += 1) payload[i] = i & 0xff;
        const payloadBase64 = privacyKit.encodeBase64(payload);

        // 1) Discussion attachment read: encodeBase64 receives the exact buffer returned by openPrivateBinaryContent (0 copies).
        const discussion = await db.discussion.create({
            data: {
                id: randomUUID(),
                creationLocalId: randomUUID(),
                creationEqualityEvidenceV1: {},
                lastMessageAt: new Date(),
                ownerAccountId: account.id,
                encryptionMode: 'plain',
                titleContent: { t: 'plain', v: { v: 1, title: 'Blob read test' } },
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                messageSeq: 1,
            },
        });
        const messageId = randomUUID();
        const blobId = randomUUID();
        const prepared = await prepareDiscussionAttachmentWrite({
            accountId: account.id,
            blobId,
            content: { t: 'plain', v: payloadBase64 },
        });
        await db.discussionMessage.create({
            data: {
                id: messageId,
                discussionId: discussion.id,
                seq: 1,
                localId: randomUUID(),
                requestEqualityEvidenceV1: {},
                authorAccountId: account.id,
                content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'hi' }] } },
            },
        });
        await db.discussionAttachment.create({
            data: {
                blobId,
                messageId,
                storageKey: prepared.row.storageKey,
                encryptionMode: 'plain',
                storedSizeBytes: prepared.row.storedSizeBytes,
            },
        });

        let openedBuffer: ArrayBufferLike | null = null;
        const origOpen = (await import('@/storage/privateFiles/privateBinaryContent')).openPrivateBinaryContent;
        const pbc = await import('@/storage/privateFiles/privateBinaryContent');
        vi.spyOn(pbc, 'openPrivateBinaryContent').mockImplementation(async (...args) => {
            const bytes = await origOpen(...args);
            openedBuffer = bytes.buffer;
            return bytes;
        });

        const encodeBuffers: ArrayBufferLike[] = [];
        const origEncode = privacyKit.encodeBase64;
        vi.spyOn(privacyKit, 'encodeBase64').mockImplementation((data: Uint8Array, ...rest) => {
            if (data.byteLength === payload.byteLength) encodeBuffers.push(data.buffer);
            return origEncode(data, ...rest);
        });

        const discRead = await readDiscussionAttachment({
            actorAccountId: account.id,
            authentication: createPresentUserSessionAccessAuthentication(),
            discussionId: discussion.id,
            messageId,
            blobId,
        });
        expect(discRead.ok).toBe(true);
        expect(openedBuffer).not.toBeNull();
        // Before fix: new Uint8Array(bytes) allocated a fresh ArrayBuffer copy!
        // After fix: exact same backing ArrayBuffer passed to encodeBase64.
        expect(encodeBuffers[0]).toBe(openedBuffer);

        // 2) Artifact blob read: uses projection: 'headers' (skips fetching/decrypting Artifact.body) and zero-copy base64.
        const artifactId = randomUUID();
        const artBlobId = randomUUID();
        const artStorageKey = `artifacts/${artifactId}/${artBlobId}/${randomUUID()}`;
        const { preparePrivateBinaryContent } = pbc;
        const { stored } = preparePrivateBinaryContent(['storage', 'artifact', account.id, artifactId, 'blob', artBlobId, 'v1'], {
            t: 'plain',
            v: payloadBase64,
        });
        await privateFiles.writePrivateFile(artStorageKey, stored);
        const { storePlainArtifactDbBytes } = await import('@/app/artifacts/artifactStoredContent');
        const plainHeader = storePlainArtifactDbBytes({
            accountId: account.id,
            artifactId,
            field: 'header',
            content: Buffer.from(JSON.stringify({ t: 'plain', v: { title: 'Test' } })),
        })!;
        const plainBody = storePlainArtifactDbBytes({
            accountId: account.id,
            artifactId,
            field: 'body',
            content: Buffer.from(JSON.stringify({ t: 'plain', v: { body: 'huge-unused-body' } })),
        })!;
        await db.artifact.create({
            data: {
                id: artifactId,
                accountId: account.id,
                header: Buffer.from(plainHeader),
                headerVersion: 1,
                body: Buffer.from(plainBody),
                bodyVersion: 1,
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                currentBlobId: artBlobId,
                seq: 1,
            },
        });
        await db.artifactBlob.create({
            data: {
                id: artBlobId,
                artifactId,
                storageKey: artStorageKey,
                encryptionMode: 'plain',
                storedSizeBytes: BigInt(stored.byteLength),
            },
        });

        encodeBuffers.length = 0;
        openedBuffer = null;
        const readCallerSpy = vi.spyOn(artifactAccessService, 'readArtifactForCallerInTx');

        const artRead = await readArtifactBlob({
            actorAccountId: account.id,
            artifactId,
            blobId: artBlobId,
        });
        expect(artRead.ok).toBe(true);
        // Before fix: projection was omitted (fetched & opened full Artifact.body!).
        // After fix: projection: 'headers' skips Artifact.body read & decrypt.
        expect(readCallerSpy).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ projection: 'headers' }),
        );
        expect(encodeBuffers[0]).toBe(openedBuffer);
    });
});
