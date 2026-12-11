import { createHash } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { describe, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { migrateDiscussionAccountEncryptionInTx } from './accountEncryptionMigration';
import {
    discussionConversionAttachmentCustody,
    discussionConversionAttachmentKey,
    type PreparedDiscussionAttachmentConversions,
} from './attachmentEncryptionConversion';
import { discussionAttachmentCandidateStorageKey } from './attachmentService';

vi.mock('./access', () => ({
    resolveDiscussionAudiencesInTx: vi.fn(async (_tx: unknown, ids: readonly string[]) =>
        new Map(ids.map((id) => [id, ['acct-1'] as const]))),
}));

vi.mock('./changes', () => ({
    markDiscussionAudiencesChangedInTx: vi.fn(async () => []),
}));

vi.mock('@/app/expressions/messageReactions', () => ({
    classifyReactionRepresentation: vi.fn(() => null),
    readMessageReactionsForTargetsInTx: vi.fn(async () => new Map()),
}));

describe('W84 discussion account encryption migration SQL cost contract', () => {
    it('batches source uploadedFile tombstones without N+1 upserts and uses narrow select on discussion/message updates', async () => {
        const accountId = 'acct-1';
        const discussionId = 'disc-1';
        const messageId = 'msg-1';
        const sourceKeyBytes = new Uint8Array(ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES).fill(7);
        sourceKeyBytes[0] = 0; // ENCRYPTED_DATA_KEY_LEGACY_TAG (0x00)
        const sourceKeyB64 = privacyKit.encodeBase64(sourceKeyBytes);
        const plainKeyBytes = privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER);
        const attachmentCount = 12;

        const sourceAttachments = Array.from({ length: attachmentCount }, (_, i) => {
            const blobId = `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
            const sha = createHash('sha256').update(`src-${i}`).digest('hex');
            const targetSha = createHash('sha256').update(`dst-${i}`).digest('hex');
            const uploadId = `10000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
            const sourceStorageKey = `discussions/source/${blobId}`;
            const targetStorageKey = discussionAttachmentCandidateStorageKey(blobId, uploadId);
            return {
                blobId,
                sha,
                targetSha,
                uploadId,
                sourceStorageKey,
                targetStorageKey,
                sizeBytes: 128 + i,
            };
        });

        const sourceMessageContent = {
            t: 'encrypted' as const,
            c: privacyKit.encodeBase64(new Uint8Array([1, 2, 3, 4])),
        };
        const targetMessageContent = {
            t: 'plain' as const,
            v: {
                v: 1 as const,
                parts: [
                    { t: 'text' as const, text: 'hello' },
                    ...sourceAttachments.map((a) => ({
                        t: 'attachment' as const,
                        attachment: {
                            kind: 'file' as const,
                            id: a.blobId,
                            name: `file-${a.blobId.slice(-4)}.bin`,
                            file: {
                                blobId: a.blobId,
                                mime: 'application/octet-stream',
                                sizeBytes: a.sizeBytes,
                                sha256: a.targetSha,
                            },
                        },
                    })),
                ],
            },
        };
        const sourceTitleContent = { t: 'encrypted' as const, c: privacyKit.encodeBase64(new Uint8Array([5, 6, 7])) };
        const targetTitleContent = { t: 'plain' as const, v: { v: 1 as const, title: 'Title' } };

        const preparedAttachments = new Map<string, PreparedDiscussionAttachmentConversions extends ReadonlyMap<string, infer V> ? V : never>();
        const uploadedCustody = new Map<string, string>();
        for (const a of sourceAttachments) {
            const targetRow = {
                blobId: a.blobId,
                messageId,
                storageKey: a.targetStorageKey,
                encryptionMode: 'plain' as const,
                storedSizeBytes: BigInt(a.sizeBytes),
            };
            preparedAttachments.set(discussionConversionAttachmentKey(messageId, a.blobId), {
                source: {
                    blobId: a.blobId,
                    messageId,
                    storageKey: a.sourceStorageKey,
                    encryptionMode: 'e2ee',
                    storedSizeBytes: BigInt(a.sizeBytes + 32),
                },
                sourceSizeBytes: a.sizeBytes + 32,
                expectedContentSha256: a.sha,
                target: {
                    accountId,
                    candidate: true,
                    row: targetRow,
                    sizeBytes: a.sizeBytes,
                    contentSha256: a.targetSha,
                },
            } as never);
            uploadedCustody.set(a.targetStorageKey, discussionConversionAttachmentCustody(targetRow));
        }

        const counts = {
            uploadedFileUpsert: 0,
            uploadedFileCreateMany: 0,
            discussionUpdateSelects: [] as unknown[],
            messageUpdateSelects: [] as unknown[],
        };

        const tx = {
            discussion: {
                findMany: vi.fn(async () => [{
                    id: discussionId,
                    encryptionMode: 'e2ee',
                    dataEncryptionKey: Buffer.from(sourceKeyBytes),
                    titleContent: sourceTitleContent,
                    _count: { grants: 0 },
                    messages: [{
                        id: messageId,
                        content: sourceMessageContent,
                        attachments: sourceAttachments.map((a) => ({
                            blobId: a.blobId,
                            messageId,
                            storageKey: a.sourceStorageKey,
                            encryptionMode: 'e2ee',
                            storedSizeBytes: BigInt(a.sizeBytes + 32),
                            removedByAccountId: null,
                        })),
                    }],
                    keyEnvelopes: [],
                }]),
                update: vi.fn(async (args: { select?: unknown }) => {
                    counts.discussionUpdateSelects.push(args.select);
                    return { id: discussionId };
                }),
            },
            discussionMessage: {
                update: vi.fn(async (args: { select?: unknown }) => {
                    counts.messageUpdateSelects.push(args.select);
                    return { id: messageId };
                }),
            },
            uploadedFile: {
                findMany: vi.fn(async (args: { where: { path: { in: string[] } } }) =>
                    args.where.path.in
                        .filter((p) => uploadedCustody.has(p))
                        .map((p) => ({ path: p, reuseKey: uploadedCustody.get(p)! }))),
                upsert: vi.fn(async () => {
                    counts.uploadedFileUpsert += 1;
                    return { id: 'u' };
                }),
                createMany: vi.fn(async (args: { data: unknown[] }) => {
                    counts.uploadedFileCreateMany += 1;
                    return { count: args.data.length };
                }),
                update: vi.fn(async () => ({ id: 'u' })),
                deleteMany: vi.fn(async (args: { where: { path: { in: string[] } } }) => ({
                    count: args.where.path.in.length,
                })),
            },
            discussionAttachment: {
                updateMany: vi.fn(async () => ({ count: 1 })),
            },
            discussionKeyEnvelope: {
                deleteMany: vi.fn(async () => ({ count: 0 })),
                createMany: vi.fn(async () => ({ count: 0 })),
            },
        };

        const result = await migrateDiscussionAccountEncryptionInTx(tx as never, {
            accountId,
            fromMode: 'e2ee',
            toMode: 'plain',
            preparedAttachments,
            directive: {
                v: 1,
                items: [{
                    discussionId,
                    expectedDataEncryptionKey: sourceKeyB64,
                    dataEncryptionKey: privacyKit.encodeBase64(plainKeyBytes),
                    expectedTitleContent: sourceTitleContent,
                    titleContent: targetTitleContent,
                    recipientKeyEnvelopes: [],
                    messages: [{
                        id: messageId,
                        expectedContent: sourceMessageContent,
                        content: targetMessageContent,
                        attachments: sourceAttachments.map((a) => ({
                            blobId: a.blobId,
                            expectedContentSha256: a.sha,
                            content: {
                                t: 'plain' as const,
                                uploadId: a.uploadId,
                                contentSha256: a.targetSha,
                            },
                        })),
                    }],
                }],
            } as never,
        });

        expect(result.status).toBe('applied');
        expect(counts.uploadedFileUpsert).toBe(0);
        expect(counts.uploadedFileCreateMany).toBe(1);
        expect(counts.discussionUpdateSelects).toEqual([{ id: true }]);
        expect(counts.messageUpdateSelects).toEqual([{ id: true }]);
    });
});
