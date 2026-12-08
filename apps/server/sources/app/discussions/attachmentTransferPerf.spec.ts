import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as privacyKit from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import type { AccountEncryptionMigrateDiscussionsDirectiveV1 } from '@happier-dev/protocol/discussions/accountEncryptionMigration';

import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createLocalPrivateFilesBackend } from '@/storage/privateFiles/privateFilesLocal';
import type { SqlTelemetryAccumulator } from '@/utils/sqlTelemetry';
import { runWithWebLatencySqlTelemetry } from '@/utils/webLatencyTrace';
import {
    discussionAttachmentCandidateStorageKey,
    prepareDiscussionAttachmentWrite,
} from './attachmentService';
import {
    discussionConversionAttachmentCustody,
    prepareDiscussionAttachmentAccountEncryptionConversions,
} from './attachmentEncryptionConversion';

describe('Server attachment migration SQL & zero-copy blob IO cost contracts (W20-F)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w20f-attachment-perf-',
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

    it('prepareDiscussionAttachmentAccountEncryptionConversions batches DiscussionAttachment and UploadedFile lookups (2N -> 2 SQL)', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const discussion = await db.discussion.create({
            data: {
                id: randomUUID(),
                creationLocalId: randomUUID(),
                creationEqualityEvidenceV1: {},
                lastMessageAt: new Date(),
                ownerAccountId: account.id,
                encryptionMode: 'plain',
                titleContent: new Uint8Array([1, 2, 3]),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                messageSeq: 1,
            },
        });

        const attachmentCount = 16;
        const directiveMessages: AccountEncryptionMigrateDiscussionsDirectiveV1['items'][number]['messages'] = [];

        for (let i = 0; i < attachmentCount; i += 1) {
            const bytes = new Uint8Array(Buffer.from(`attachment-payload-${i}`, 'utf8'));
            const base64 = privacyKit.encodeBase64(bytes);
            const sha256 = createHash('sha256').update(bytes).digest('hex');
            const blobId = randomUUID();
            const messageId = randomUUID();

            const sourcePrepared = await prepareDiscussionAttachmentWrite({
                accountId: account.id,
                blobId,
                content: { t: 'plain', v: base64 },
            });
            await db.discussionMessage.create({
                data: {
                    id: messageId,
                    discussionId: discussion.id,
                    seq: i + 1,
                    localId: randomUUID(),
                    requestEqualityEvidenceV1: {},
                    authorAccountId: account.id,
                    content: new Uint8Array([1, 2, 3]),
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

            // Stage a conversion candidate uploadedFile + private bytes.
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
            expect(discussionAttachmentCandidateStorageKey(blobId, uploadId)).toBe(targetPrepared.row.storageKey);

            directiveMessages.push({
                id: messageId,
                expectedContent: { t: 'plain', v: { text: `m-${i}` } },
                content: { t: 'encrypted', c: Buffer.from(`cipher-${i}`).toString('base64') },
                attachments: [{
                    blobId,
                    content: { t: 'encrypted', uploadId, contentSha256: targetPrepared.contentSha256 },
                    expectedContentSha256: sha256,
                }],
            });
        }

        const telemetry: SqlTelemetryAccumulator = {
            ormCount: 0,
            sqlCount: 0,
            txCount: 0,
            shapes: new Map(),
        };

        const prepared = await runWithWebLatencySqlTelemetry(telemetry, () =>
            prepareDiscussionAttachmentAccountEncryptionConversions({
                accountId: account.id,
                directive: {
                    items: [{
                        discussionId: discussion.id,
                        expectedDataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                        dataEncryptionKey: Buffer.from('k').toString('base64'),
                        expectedTitleContent: { t: 'plain', v: 'Perf' },
                        titleContent: { t: 'encrypted', c: Buffer.from('t').toString('base64') },
                        messages: directiveMessages,
                        recipientKeyEnvelopes: [],
                    }],
                },
            }),
        );

        expect(prepared.size).toBe(attachmentCount);
        // Before fix: 16 discussionAttachment.findFirst + 16 uploadedFile.findFirst = 32 sequential SQL round-trips!
        // After fix: 1 discussionAttachment.findMany + 1 uploadedFile.findMany = 2 batched SQL queries!
        expect(telemetry.ormCount).toBe(2);
        const shapes = [...telemetry.shapes.entries()];
        expect(shapes.some(([shape, entry]) => shape.startsWith('DiscussionAttachment.findMany') && entry.count === 1)).toBe(true);
        expect(shapes.some(([shape, entry]) => shape.startsWith('UploadedFile.findMany') && entry.count === 1)).toBe(true);
        expect(shapes.some(([shape]) => shape.includes('.findFirst'))).toBe(false);
    });

    it('privateFilesLocal.readPrivateFile returns a zero-copy Uint8Array view without cloning readFile bytes', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-w20f-local-zc-'));
        try {
            const backend = createLocalPrivateFilesBackend({ rootDir: dir });
            await backend.init();
            const payload = new Uint8Array(32 * 1024);
            for (let i = 0; i < payload.length; i += 1) payload[i] = i & 0xff;
            await backend.writePrivateFile('discussions/b1/u1', payload);

            const fromSpy = vi.spyOn(Uint8Array.prototype, 'set');
            const out = await backend.readPrivateFile('discussions/b1/u1');
            expect(out).toEqual(payload);
            expect(Object.getPrototypeOf(out)).toBe(Uint8Array.prototype);
            expect(fromSpy).not.toHaveBeenCalled();
            expect(out.byteLength).toBe(payload.byteLength);
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    it('S3 files backend writes and reads single-chunk blobs with zero redundant Buffer copies', async () => {
        vi.resetModules();
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 403 })));
        let capturedPutBuffer: Buffer | null = null;
        const storedChunk = Buffer.from([10, 20, 30, 40, 50]);

        vi.doMock('minio', () => ({
            Client: vi.fn().mockImplementation(() => ({
                bucketExists: vi.fn().mockResolvedValue(true),
                getBucketPolicy: vi.fn().mockResolvedValue('{"Statement":[]}'),
                putObject: vi.fn(async (_bucket: string, key: string, body: Buffer) => {
                    if (!key.startsWith('.happier-privacy-probe/')) {
                        capturedPutBuffer = body;
                    }
                }),
                getObject: vi.fn(async () => Readable.from([storedChunk])),
                removeObject: vi.fn().mockResolvedValue(undefined),
            })),
        }));

        const files = await import('@/storage/blob/files');
        await files.initFilesS3FromEnv({
            S3_HOST: 'example.com',
            S3_BUCKET: 'public',
            S3_PRIVATE_BUCKET: 'private',
            S3_PUBLIC_URL: 'https://cdn.example.com',
            S3_ACCESS_KEY: 'access',
            S3_SECRET_KEY: 'secret',
        });
        await files.loadFiles();

        const input = new Uint8Array([1, 2, 3, 4, 5]);
        await files.writePrivateFile('discussions/b1/u1', input);
        expect(capturedPutBuffer).not.toBeNull();
        expect(capturedPutBuffer!.buffer).toBe(input.buffer);

        const readBack = await files.readPrivateFile('discussions/b1/u1');
        expect(readBack).toEqual(new Uint8Array([10, 20, 30, 40, 50]));
        expect(readBack.buffer).toBe(storedChunk.buffer);
    });
});
