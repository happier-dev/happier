import { Platform } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import type { BrowserIrohStream } from './endpointClient';
import { createBrowserIrohHomeHttpRequester } from './homeTunnelHttp';
import { createBytesPreviewSource } from '@/sync/domains/sessionFilePreviews/createSessionFilePreviewSource';
import { sessionAttachmentsUploadFile, type AttachmentsUploadConfig } from '@/sync/domains/transfers/ops/uploadSessionAttachment';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { SessionAttachmentTransferContext } from '@/sync/domains/transfers/runtime/transferRuntime/families/sessionAttachmentTransfers';

const nativeSinkSpy = vi.hoisted(() => ({
    writtenChunks: [] as Uint8Array[],
}));

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

vi.mock('@/sync/runtime/files/nativeCacheFileSink', () => ({
    createNativeCacheFileSink: async () => ({
        ok: true as const,
        fileUri: 'file:///cache/w34j-preview.pdf',
        writeBytes: async (bytes: Uint8Array) => {
            nativeSinkSpy.writtenChunks.push(bytes);
        },
        close: async () => {},
        cleanup: async () => {},
    }),
}));

const folderSizeProbeMetrics = vi.hoisted(() => ({
    active: 0,
    maxConcurrent: 0,
}));

vi.mock('@/sync/runtime/files/localUploadSourceReader', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/runtime/files/localUploadSourceReader')>();
    return {
        ...actual,
        resolveLocalUploadSourceSizeBytes: async (source: Parameters<typeof actual.resolveLocalUploadSourceSizeBytes>[0]) => {
            folderSizeProbeMetrics.active += 1;
            folderSizeProbeMetrics.maxConcurrent = Math.max(folderSizeProbeMetrics.maxConcurrent, folderSizeProbeMetrics.active);
            try {
                await new Promise((resolve) => setTimeout(resolve, 10));
                return await actual.resolveLocalUploadSourceSizeBytes(source);
            } finally {
                folderSizeProbeMetrics.active -= 1;
            }
        },
    };
});

describe('W34-J Pass 5 UI Media Preview, Folder Upload & Browser Iroh Tunnel cost contracts', () => {
    const originalPlatform = Platform.OS;

    beforeEach(() => {
        nativeSinkSpy.writtenChunks = [];
        folderSizeProbeMetrics.active = 0;
        folderSizeProbeMetrics.maxConcurrent = 0;
    });

    afterEach(() => {
        Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform });
        vi.restoreAllMocks();
    });

    it('avoids copying multi-MB preview chunks on native when retainBytes is false', async () => {
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
        const payload = new Uint8Array(64 * 1024);
        payload.fill(0x2a);

        const result = await createBytesPreviewSource({
            bytes: payload,
            fileName: 'document.pdf',
            mimeType: 'application/pdf',
            maxBytes: 1024 * 1024,
        });
        expect(result.ok).toBe(true);
        expect(nativeSinkSpy.writtenChunks).toHaveLength(1);
        // BEFORE: `const copy = new Uint8Array(bytes)` allocated a fresh full copy even on native with retainBytes=false.
        // AFTER:  passes `bytes` directly to nativeSink.writeBytes with zero intermediate copy.
        expect(nativeSinkSpy.writtenChunks[0]).toBe(payload);
    });

    it('resolves folder attachment entry sizes concurrently instead of 32 serial preflight awaits', async () => {
        const attachmentBytes = new Uint8Array([1, 2, 3, 4]);
        const transferContext: SessionAttachmentTransferContext = {
            kind: 'sessionBound',
            sessionId: 's-w34j',
            call: async <T,>(method: string, request: unknown): Promise<T> => {
                if (method === RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT) {
                    return {
                        success: true,
                        uploadId: 'u1',
                        chunkSizeBytes: 1024,
                        expiresAt: Date.now() + 60_000,
                    } as T;
                }
                if (method === RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK) {
                    const { contentBase64 } = request as { contentBase64: string };
                    expect(decodeBase64(contentBase64)).toEqual(attachmentBytes);
                    return { success: true } as T;
                }
                if (method === RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE) {
                    return {
                        success: true,
                        path: '.happier/uploads/file',
                        sizeBytes: 4,
                        sha256: 'abc',
                        attachmentHandle: { v: 1 as const, sessionId: 's-w34j', id: 'att-1' },
                    } as T;
                }
                return { success: true } as T;
            },
        };
        const config: AttachmentsUploadConfig = {
            uploadLocation: 'workspace',
            workspaceRelativeDir: '.happier/uploads',
            vcsIgnoreStrategy: 'none',
            vcsIgnoreWritesEnabled: false,
            maxFileBytes: 1024 * 1024,
        };
        const entries = Array.from({ length: 32 }, (_, index) => ({
            relativePath: `file-${index}.txt`,
            source: { kind: 'memory' as const, name: `file-${index}.txt`, bytes: attachmentBytes },
        }));

        const result = await sessionAttachmentsUploadFile({
            sessionId: 's-w34j',
            transferContext,
            messageLocalId: 'm-w34j',
            config,
            file: {
                kind: 'folder',
                name: 'batch-folder',
                mimeType: 'inode/directory',
                entries,
            },
        });
        expect(result.success, JSON.stringify(result)).toBe(true);
        // BEFORE: serial `for (const entry of entries)` -> maxConcurrent === 1.
        // AFTER:  bounded concurrent preflight -> maxConcurrent >= 8 (and <= 16).
        expect(folderSizeProbeMetrics.maxConcurrent).toBeGreaterThanOrEqual(8);
        expect(folderSizeProbeMetrics.maxConcurrent).toBeLessThanOrEqual(16);
    });

    it('parses a 200-chunk Browser Iroh HTTP response head and chunked body in O(N) byte copies instead of O(N^2)', async () => {
        const encoder = new TextEncoder();
        const chunks: Uint8Array[] = [];
        chunks.push(encoder.encode('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n'));
        // 160 header chunks spanning many reads (each 64 bytes -> ~10 KB header across 160 reads)
        for (let index = 0; index < 160; index += 1) {
            chunks.push(encoder.encode(`X-Header-${String(index).padStart(3, '0')}: ${'v'.repeat(48)}\r\n`));
        }
        chunks.push(encoder.encode('\r\n'));
        // Chunked body whose size line + payload arrive in small fragments
        const bodyPayload = 'hello-world-'.repeat(40);
        const sizeHex = bodyPayload.length.toString(16);
        chunks.push(encoder.encode(`${sizeHex};ext=`));
        for (let index = 0; index < 40; index += 1) {
            chunks.push(encoder.encode('a'.repeat(32)));
        }
        chunks.push(encoder.encode(`\r\n${bodyPayload}\r\n0\r\n\r\n`));

        let readCursor = 0;
        const stream: BrowserIrohStream = {
            streamId: 'w34j-stream',
            remoteEndpointId: 'endpoint-home',
            observedPath: 'relay',
            read: async () => {
                if (readCursor >= chunks.length) return { bytes: new Uint8Array(0), done: true };
                return { bytes: chunks[readCursor++]!, done: false };
            },
            write: async () => {},
            finishWrite: async () => {},
            cancel: async () => {},
            close: async () => {},
        };

        let copiedBytes = 0;
        const originalSet = Uint8Array.prototype.set;
        const setSpy = vi.spyOn(Uint8Array.prototype, 'set').mockImplementation(function (
            this: Uint8Array,
            array: ArrayLike<number>,
            offset?: number,
        ) {
            copiedBytes += array.length;
            return originalSet.call(this, array, offset);
        });

        try {
            const request = createBrowserIrohHomeHttpRequester({
                openStream: async () => stream,
                expectedRemoteEndpointId: 'endpoint-home',
            });
            const { response } = await request('http://home.test/stream');
            expect(response.status).toBe(200);
            expect(response.headers.get('x-header-159')).toBe('v'.repeat(48));
            expect(await response.text()).toBe(bodyPayload);

            const totalInputBytes = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
            // BEFORE (O(K^2) merge-and-copy on every fill()): ~850,000+ bytes copied (~70x totalInputBytes).
            // AFTER  (O(1) chunk queue, flatten once on terminator): <= 3x totalInputBytes.
            expect(copiedBytes).toBeLessThanOrEqual(totalInputBytes * 3);
        } finally {
            setSpy.mockRestore();
        }
    });
});
