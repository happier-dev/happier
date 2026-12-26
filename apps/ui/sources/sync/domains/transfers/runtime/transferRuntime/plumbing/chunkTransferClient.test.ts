import { describe, expect, it, vi } from 'vitest';
import { uploadInChunks } from '@happier-dev/transfers';

import * as base64Module from '@/encryption/base64';
import { downloadInChunks } from './chunkTransferClient';
import { uploadBulkPayloadFromFile } from './uploadBulkPayloadFromFile';

// This suite intentionally lives alongside the transferRuntime plumbing internals so feature code
// cannot reach chunk-transfer plumbing outside the canonical boundary.
describe('chunkTransferClient', () => {
    it('uploads data in chunks, reporting progress and finalizing', async () => {
        const bytes = new TextEncoder().encode('hello');
        const initSpy = vi.fn(async () => ({
            success: true as const,
            uploadId: 'u1',
            chunkSizeBytes: 2,
        }));
        const chunkSpy = vi.fn(async (_req: {
            uploadId: string;
            index: number;
            contentBase64: string;
        }) => ({ success: true as const }));
        const finalizeSpy = vi.fn(async (_req: { uploadId: string }) => ({ success: true as const, path: 'file.txt' }));
        const abortSpy = vi.fn(async (_req: { uploadId: string }) => ({ success: true as const }));
        const progressSpy = vi.fn();

        const res = await uploadBulkPayloadFromFile({
            fileReader: {
                sizeBytes: bytes.byteLength,
                readBytes: async (offset, length) => bytes.slice(offset, offset + length),
                close: async () => {},
            },
            init: initSpy,
            sendChunk: chunkSpy,
            finalize: finalizeSpy,
            abort: abortSpy,
            onProgress: progressSpy,
        });

        expect(res).toMatchObject({ success: true, path: 'file.txt' });
        expect(initSpy).toHaveBeenCalledTimes(1);
        expect(chunkSpy.mock.calls.map(([request]) => request)).toEqual([
            { uploadId: 'u1', index: 0, contentBase64: 'aGU=' },
            { uploadId: 'u1', index: 1, contentBase64: 'bGw=' },
            { uploadId: 'u1', index: 2, contentBase64: 'bw==' },
        ]);
        expect(finalizeSpy).toHaveBeenCalledTimes(1);
        expect(abortSpy).not.toHaveBeenCalled();
        expect(progressSpy.mock.calls.map((call) => call[0])).toEqual([
            { uploadedBytes: 2, totalBytes: 5 },
            { uploadedBytes: 4, totalBytes: 5 },
            { uploadedBytes: 5, totalBytes: 5 },
        ]);
    });

    it('resumes uploads at a global chunk index without duplicating or skipping bytes', async () => {
        const bytes = new TextEncoder().encode('hello');
        const readBytes = vi.fn(async (offset: number, length: number) => bytes.slice(offset, offset + length));
        const sendChunk = vi.fn(async (_chunk: { index: number; bytes: Uint8Array }) => ({ success: true as const }));
        const onProgress = vi.fn();

        await expect(uploadInChunks({
            totalBytes: bytes.byteLength,
            initialChunkIndex: 1,
            readBytes,
            init: async () => ({ success: true, uploadId: 'resumed', chunkSizeBytes: 2 }),
            prepareChunk: async ({ index, bytes }) => ({ index, bytes }),
            sendChunk,
            finalize: async () => ({ success: true }),
            onProgress,
        })).resolves.toEqual({ success: true });

        expect(readBytes.mock.calls).toEqual([[2, 2], [4, 1]]);
        expect(sendChunk.mock.calls.map(([chunk]) => ({
            index: chunk.index,
            text: new TextDecoder().decode(chunk.bytes),
        }))).toEqual([
            { index: 1, text: 'll' },
            { index: 2, text: 'o' },
        ]);
        expect(onProgress.mock.calls.map(([progress]) => progress)).toEqual([
            { uploadedBytes: 4, totalBytes: 5 },
            { uploadedBytes: 5, totalBytes: 5 },
        ]);
    });

    it('aborts uploads when the signal is canceled', async () => {
        const bytes = new TextEncoder().encode('hello');
        const initSpy = vi.fn(async () => ({
            success: true as const,
            uploadId: 'u1',
            chunkSizeBytes: 2,
        }));
        const chunkSpy = vi.fn(async (_req: {
            uploadId: string;
            index: number;
            contentBase64: string;
        }) => ({ success: true as const }));
        const finalizeSpy = vi.fn(async (_req: { uploadId: string }) => ({ success: true as const, path: 'file.txt' }));
        const abortSpy = vi.fn(async (_req: { uploadId: string }) => ({ success: true as const }));

        const controller = new AbortController();
        const res = await uploadBulkPayloadFromFile({
            fileReader: {
                sizeBytes: bytes.byteLength,
                readBytes: async (offset, length) => bytes.slice(offset, offset + length),
                close: async () => {},
            },
            init: initSpy,
            sendChunk: chunkSpy,
            finalize: finalizeSpy,
            abort: abortSpy,
            signal: controller.signal,
            onProgress: (progress) => {
                if (progress.uploadedBytes >= 2) {
                    controller.abort();
                }
            },
        });

        expect(res).toMatchObject({ success: false, error: 'Upload canceled' });
        expect(chunkSpy).toHaveBeenCalledTimes(1);
        expect(finalizeSpy).not.toHaveBeenCalled();
        expect(abortSpy).toHaveBeenCalledWith({ uploadId: 'u1' });
    });

    it('does not finalize when cancellation happens after the final upload chunk', async () => {
        const bytes = new TextEncoder().encode('x');
        const controller = new AbortController();
        const finalizeSpy = vi.fn(async (_req: { uploadId: string }) => ({ success: true as const }));
        const abortSpy = vi.fn(async (_req: { uploadId: string }) => ({ success: true as const }));

        const result = await uploadBulkPayloadFromFile({
            fileReader: {
                sizeBytes: bytes.byteLength,
                readBytes: async (offset, length) => bytes.slice(offset, offset + length),
                close: async () => {},
            },
            init: async () => ({
                success: true as const,
                uploadId: 'one-chunk-upload',
                chunkSizeBytes: bytes.byteLength,
            }),
            sendChunk: async () => ({ success: true as const }),
            finalize: finalizeSpy,
            abort: abortSpy,
            signal: controller.signal,
            onProgress: () => controller.abort(),
        });

        expect(result).toEqual({ success: false, error: 'Upload canceled' });
        expect(finalizeSpy).not.toHaveBeenCalled();
        expect(abortSpy).toHaveBeenCalledWith({ uploadId: 'one-chunk-upload' });
    });

    it('downloads data in chunks, reporting progress and finalizing', async () => {
        const initSpy = vi.fn(async () => ({ success: true as const, downloadId: 'd1', chunkSizeBytes: 2, sizeBytes: 5, name: 'file.txt' }));
        const chunkSpy = vi.fn(async (req: { downloadId: string; index: number }) => {
            if (req.index === 0) {
                return {
                    success: true as const,
                    contentBase64: 'aGU=',
                    isLast: false,
                };
            }
            if (req.index === 1) {
                return {
                    success: true as const,
                    contentBase64: 'bGw=',
                    isLast: false,
                };
            }
            return {
                success: true as const,
                contentBase64: 'bw==',
                isLast: true,
            };
        });
        const finalizeSpy = vi.fn(async (_req: { downloadId: string }) => ({ success: true as const }));
        const abortSpy = vi.fn(async (_req: { downloadId: string }) => ({ success: true as const }));
        const progressSpy = vi.fn();

        const chunks: Uint8Array[] = [];
        const res = await downloadInChunks({
            init: initSpy,
            readChunk: chunkSpy,
            finalize: finalizeSpy,
            abort: abortSpy,
            onProgress: progressSpy,
            writeBytes: async (chunk) => {
                chunks.push(chunk);
            },
        });

        expect(res).toEqual({ ok: true, sizeBytes: 5 });
        expect(finalizeSpy).toHaveBeenCalledTimes(1);
        expect(abortSpy).not.toHaveBeenCalled();
        expect(new TextDecoder().decode(Uint8Array.from(chunks.flatMap((c) => Array.from(c))))).toBe('hello');
        expect(progressSpy.mock.calls.map((call) => call[0])).toEqual([
            { downloadedBytes: 2, totalBytes: 5 },
            { downloadedBytes: 4, totalBytes: 5 },
            { downloadedBytes: 5, totalBytes: 5 },
        ]);
    });

    it('aborts downloads when the signal is canceled', async () => {
        const initSpy = vi.fn(async () => ({ success: true as const, downloadId: 'd1', chunkSizeBytes: 2, sizeBytes: 5, name: 'file.txt' }));
        const chunkSpy = vi.fn(async (req: { downloadId: string; index: number }) => {
            if (req.index === 0) {
                return {
                    success: true as const,
                    contentBase64: 'aGU=',
                    isLast: false,
                };
            }
            if (req.index === 1) {
                return {
                    success: true as const,
                    contentBase64: 'bGw=',
                    isLast: false,
                };
            }
            return {
                success: true as const,
                contentBase64: 'bw==',
                isLast: true,
            };
        });
        const finalizeSpy = vi.fn(async (_req: { downloadId: string }) => ({ success: true as const }));
        const abortSpy = vi.fn(async (_req: { downloadId: string }) => ({ success: true as const }));

        const controller = new AbortController();
        const res = await downloadInChunks({
            init: initSpy,
            readChunk: chunkSpy,
            finalize: finalizeSpy,
            abort: abortSpy,
            signal: controller.signal,
            onProgress: (progress) => {
                if (progress.downloadedBytes >= 2) {
                    controller.abort();
                }
            },
            writeBytes: async () => {},
        });

        expect(res).toEqual({ ok: false, error: 'Download canceled' });
        expect(finalizeSpy).not.toHaveBeenCalled();
        expect(abortSpy).toHaveBeenCalledWith({ downloadId: 'd1' });
    });

    it('does not finalize when cancellation happens after the final download chunk', async () => {
        const controller = new AbortController();
        const finalizeSpy = vi.fn(async (_req: { downloadId: string }) => ({ success: true as const }));
        const abortSpy = vi.fn(async (_req: { downloadId: string }) => ({ success: true as const }));

        const result = await downloadInChunks({
            init: async () => ({
                success: true as const,
                downloadId: 'one-chunk-download',
                chunkSizeBytes: 1,
                sizeBytes: 1,
                name: 'file.txt',
            }),
            readChunk: async () => ({
                success: true as const,
                contentBase64: Buffer.from('x').toString('base64'),
                isLast: true,
            }),
            finalize: finalizeSpy,
            abort: abortSpy,
            signal: controller.signal,
            onProgress: () => controller.abort(),
            writeBytes: async () => {},
        });

        expect(result).toEqual({ ok: false, error: 'Download canceled' });
        expect(finalizeSpy).not.toHaveBeenCalled();
        expect(abortSpy).toHaveBeenCalledWith({ downloadId: 'one-chunk-download' });
    });

    it('fails closed when a non-final chunk has no content', async () => {
        const initSpy = vi.fn(async () => ({ success: true as const, downloadId: 'd1', chunkSizeBytes: 2, sizeBytes: 1, name: 'file.txt' }));
        const chunkSpy = vi.fn(async (req: { downloadId: string; index: number }) => {
            if (req.index === 0) {
                return {
                    success: true as const,
                    isLast: false,
                };
            }

            return {
                success: true as const,
                contentBase64: Buffer.from('x').toString('base64'),
                isLast: true,
            };
        });
        const finalizeSpy = vi.fn(async (_req: { downloadId: string }) => ({ success: true as const }));
        const abortSpy = vi.fn(async (_req: { downloadId: string }) => ({ success: true as const }));

        await expect(downloadInChunks({
            init: initSpy,
            readChunk: chunkSpy,
            finalize: finalizeSpy,
            abort: abortSpy,
            writeBytes: async () => {},
        })).resolves.toEqual({ ok: false, error: 'Download chunk returned no content' });

        expect(chunkSpy).toHaveBeenCalledTimes(1);
        expect(finalizeSpy).not.toHaveBeenCalled();
        expect(abortSpy).toHaveBeenCalledWith({ downloadId: 'd1' });
    });

    it('returns a download error shape when decoding a plaintext chunk throws', async () => {
        const initSpy = vi.fn(async () => ({ success: true as const, downloadId: 'd1', chunkSizeBytes: 2, sizeBytes: 2, name: 'file.txt' }));
        const chunkSpy = vi.fn(async (_req: { downloadId: string; index: number }) => ({
            success: true as const,
            contentBase64: Buffer.from('ok').toString('base64'),
            isLast: true,
        }));
        const finalizeSpy = vi.fn(async (_req: { downloadId: string }) => ({ success: true as const }));
        const abortSpy = vi.fn(async (_req: { downloadId: string }) => ({ success: true as const }));
        const decodeSpy = vi.spyOn(base64Module, 'decodeBase64').mockImplementation(() => {
            throw new Error('decode failed');
        });

        try {
            await expect(downloadInChunks({
                init: initSpy,
                readChunk: chunkSpy,
                finalize: finalizeSpy,
                abort: abortSpy,
                writeBytes: async () => {},
            })).resolves.toEqual({ ok: false, error: 'Download chunk decode failed' });
        } finally {
            decodeSpy.mockRestore();
        }

        expect(finalizeSpy).not.toHaveBeenCalled();
        expect(abortSpy).toHaveBeenCalledWith({ downloadId: 'd1' });
    });

    it('fails when completed chunks do not match the expected download size', async () => {
        const initSpy = vi.fn(async () => ({ success: true as const, downloadId: 'd1', chunkSizeBytes: 4, sizeBytes: 5, name: 'file.txt' }));
        const chunkSpy = vi.fn(async (_req: { downloadId: string; index: number }) => ({
            success: true as const,
            contentBase64: Buffer.from('four').toString('base64'),
            isLast: true,
        }));
        const finalizeSpy = vi.fn(async (_req: { downloadId: string }) => ({ success: true as const }));
        const abortSpy = vi.fn(async (_req: { downloadId: string }) => ({ success: true as const }));

        await expect(downloadInChunks({
            init: initSpy,
            readChunk: chunkSpy,
            finalize: finalizeSpy,
            abort: abortSpy,
            writeBytes: async () => {},
        })).resolves.toEqual({ ok: false, error: 'Downloaded size did not match expected size' });

        expect(finalizeSpy).not.toHaveBeenCalled();
        expect(abortSpy).toHaveBeenCalledWith({ downloadId: 'd1' });
    });
});
