import { describe, expect, it } from 'vitest';
import { downloadInChunks } from './chunkTransferClient';
import { encodeBase64 } from '@/encryption/base64';

describe('transfer download pipelining', () => {
    it('downloadInChunks pipelines reading chunk i+1 while chunk i is being written when totalChunks is known', async () => {
        const chunkPayloads = [
            new Uint8Array([1, 2, 3, 4]),
            new Uint8Array([5, 6, 7, 8]),
            new Uint8Array([9, 10, 11, 12]),
            new Uint8Array([13, 14, 15, 16]),
        ];
        const requestedIndices: number[] = [];
        let write0Finished = false;
        let read1StartedBeforeWrite0Finished = false;
        const written: Uint8Array[] = [];

        const resultPromise = downloadInChunks({
            totalChunks: chunkPayloads.length,
            init: async () => ({
                success: true as const,
                downloadId: 'dl-pipeline',
                chunkSizeBytes: 4,
                sizeBytes: 16,
            }),
            readChunk: async ({ index }) => {
                requestedIndices.push(index);
                if (index === 1 && !write0Finished) {
                    read1StartedBeforeWrite0Finished = true;
                }
                return {
                    success: true as const,
                    contentBase64: encodeBase64(chunkPayloads[index]!, 'base64'),
                    isLast: index === chunkPayloads.length - 1,
                };
            },
            finalize: async () => ({ success: true as const }),
            writeBytes: async (bytes) => {
                written.push(bytes);
                if (written.length === 1) {
                    await new Promise<void>((resolve) => setTimeout(resolve, 10));
                    write0Finished = true;
                }
            },
        });

        const result = await resultPromise;
        expect(result).toEqual({ ok: true, sizeBytes: 16 });
        // Chunk 1 fetch must already have started before chunk 0 finished writing (1-chunk read-ahead overlap).
        expect(read1StartedBeforeWrite0Finished).toBe(true);
        expect(requestedIndices).toEqual([0, 1, 2, 3]);
        expect(written).toEqual(chunkPayloads);
    });
});
