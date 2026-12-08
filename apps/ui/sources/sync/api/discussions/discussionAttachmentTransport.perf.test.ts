import { afterEach, describe, expect, it, vi } from 'vitest';
import { uploadInChunks } from '@happier-dev/transfers';

import * as base64Module from '@/encryption/base64';
import { sealAes256GcmBytes } from '@/encryption/aes256GcmBytes';
import { createBinaryContentEncryption, hashBinaryContent } from '@/sync/encryption/binaryContent';
import { prepareDiscussionAttachmentUpload } from './discussionAttachmentTransport';

afterEach(() => {
    vi.restoreAllMocks();
});

describe('uploads pipeline zero-round-trip, CryptoKey reuse & chunk pipelining contracts', () => {
    it('frames plain and e2ee discussion attachment uploads without base64 encode/decode round-trips', async () => {
        const rawBytes = new Uint8Array(4096);
        for (let i = 0; i < rawBytes.length; i++) rawBytes[i] = i & 0xff;
        const sha256 = hashBinaryContent(rawBytes);
        const blobId = '11111111-1111-4111-8111-111111111111';
        const reference = {
            v: 1 as const,
            blobId,
            kind: 'file' as const,
            name: 'sample.bin',
            mime: 'application/octet-stream',
            sizeBytes: rawBytes.byteLength,
            sha256,
        };
        const source = {
            reference,
            source: {
                kind: 'memory' as const,
                bytes: rawBytes,
                name: 'sample.bin',
                mimeType: 'application/octet-stream',
            },
        };
        const plainPostBody = {
            localId: 'local-1',
            content: { t: 'plain' as const, v: { v: 1 as const, body: 'hello', attachments: [reference] } },
            attachments: [{ blobId, t: 'plain' as const }],
            mentionedAccountIds: [] as string[],
        };
        const e2eePostBody = {
            localId: 'local-2',
            content: { t: 'encrypted' as const, c: 'AA==' },
            attachments: [{ blobId, t: 'encrypted' as const }],
            mentionedAccountIds: [] as string[],
            requestEqualityEvidenceV1: { kind: 'e2eeTag' as const, tag: 'a'.repeat(43) },
        };

        const encodeSpy = vi.spyOn(base64Module, 'encodeBase64');
        const decodeSpy = vi.spyOn(base64Module, 'decodeBase64');

        // Plain mode
        const plainPrepared = prepareDiscussionAttachmentUpload({
            operation: 'post',
            body: plainPostBody,
            discussionId: 'disc-1',
            references: [reference],
            sources: [source as any],
            mode: 'plain',
            encryption: null,
            assertCurrent: () => {},
        });
        const plainChunks: Uint8Array[] = [];
        for await (const chunk of plainPrepared.segments[0]!.bytes as AsyncIterable<Uint8Array>) {
            plainChunks.push(chunk);
        }
        expect(plainChunks).toHaveLength(1);
        expect(plainChunks[0]).toEqual(rawBytes);
        expect(encodeSpy).toHaveBeenCalledTimes(0);
        expect(decodeSpy).toHaveBeenCalledTimes(0);

        // E2EE mode (clear constructor's 32-byte key setup before measuring payload framing)
        const key = new Uint8Array(32).fill(9);
        const encryption = createBinaryContentEncryption(key);
        encodeSpy.mockClear();
        decodeSpy.mockClear();
        const e2eePrepared = prepareDiscussionAttachmentUpload({
            operation: 'post',
            body: e2eePostBody,
            discussionId: 'disc-1',
            references: [reference],
            sources: [source as any],
            mode: 'e2ee',
            encryption,
            assertCurrent: () => {},
        });
        const e2eeChunks: Uint8Array[] = [];
        for await (const chunk of e2eePrepared.segments[0]!.bytes as AsyncIterable<Uint8Array>) {
            e2eeChunks.push(chunk);
        }
        expect(e2eeChunks).toHaveLength(1);
        expect(e2eeChunks[0]!.byteLength).toBe(e2eePrepared.metadata.attachments[0]!.storedSizeBytes);
        expect(encodeSpy).toHaveBeenCalledTimes(0);
        expect(decodeSpy).toHaveBeenCalledTimes(0);
    });

    it('reuses imported WebCrypto CryptoKey across chunks encrypted with the same key', async () => {
        const subtle = globalThis.crypto?.subtle;
        if (!subtle) return;
        const importSpy = vi.spyOn(subtle, 'importKey');
        const key = new Uint8Array(32).fill(42);
        const aad = new Uint8Array([1, 2, 3]);
        const plaintext = new Uint8Array(1024).fill(7);

        for (let i = 0; i < 8; i++) {
            const nonce = new Uint8Array(12);
            nonce[0] = i;
            await sealAes256GcmBytes({ key, nonce, aad, plaintext });
        }

        expect(importSpy).toHaveBeenCalledTimes(1);
    });

    it('pipelines reading and preparing chunk N+1 while chunk N is in flight in uploadInChunks', async () => {
        const events: string[] = [];
        const sentIndices: number[] = [];
        let releaseFirst!: () => void;
        const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });
        let secondPrepared!: () => void;
        const secondPreparedPromise = new Promise<void>(resolve => { secondPrepared = resolve; });

        const uploadPromise = uploadInChunks({
            totalBytes: 12,
            init: async () => ({ success: true, uploadId: 'u-pipe', chunkSizeBytes: 4 }),
            readBytes: async (offset, length) => {
                events.push(`read:${offset}`);
                return new Uint8Array(length).fill(1);
            },
            prepareChunk: async ({ index, bytes }) => {
                events.push(`prepare:${index}`);
                if (index === 1) secondPrepared();
                return { index, bytes };
            },
            sendChunk: async req => {
                sentIndices.push(req.index);
                if (req.index === 0) await firstGate;
                events.push(`send-end:${req.index}`);
                return { success: true };
            },
            finalize: async () => ({ success: true }),
        });

        const pipelined = await Promise.race([
            secondPreparedPromise.then(() => true),
            new Promise<boolean>(resolve => setTimeout(() => resolve(false), 50)),
        ]);
        releaseFirst();
        const result = await uploadPromise;

        expect(result).toEqual({ success: true });
        expect(pipelined).toBe(true);
        expect(sentIndices).toEqual([0, 1, 2]);
        expect(events.indexOf('prepare:1')).toBeLessThan(events.indexOf('send-end:0'));
    });
});
