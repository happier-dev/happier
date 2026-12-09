import { mkdtemp, rm } from 'node:fs/promises';
import { connect } from 'node:net';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';

import {
    createBackgroundServiceProcessFrameDecoder,
    encodeBackgroundServiceProcessFrame,
} from './backgroundServiceProcessProtocol';
import {
    encodeLoopbackHandshakeFrame,
    readLoopbackHandshakeFrame,
} from '@/plugins/runtime/exec/loopbackHandshake';
import { serveSessionTargetRelay } from '@/subprocess/supervision/sessionTargetRelay';

describe('O(N) IPC and relay frame buffering cost contracts', () => {
    it('backgroundServiceProcessProtocol decodes a 4MB frame in 1,024x4KB chunks without O(N^2) Buffer.concat', () => {
        const payload = { kind: 'services', message: 'x'.repeat(4 * 1024 * 1024 - 64) };
        const encoded = encodeBackgroundServiceProcessFrame(payload);
        const chunks: Buffer[] = [];
        for (let offset = 0; offset < encoded.byteLength; offset += 4096) {
            chunks.push(encoded.subarray(offset, Math.min(offset + 4096, encoded.byteLength)));
        }
        expect(chunks.length).toBeGreaterThanOrEqual(1024);

        const concatSpy = vi.spyOn(Buffer, 'concat');
        try {
            const decoder = createBackgroundServiceProcessFrameDecoder();
            const t0 = performance.now();
            const decoded: unknown[] = [];
            for (const chunk of chunks) {
                decoded.push(...decoder.push(chunk));
            }
            const elapsedMs = performance.now() - t0;

            expect(decoded).toEqual([payload]);
            expect(concatSpy.mock.calls.length).toBeLessThanOrEqual(1);
            console.log(`[w39a-metric] backgroundServiceProcessProtocol 4MB/1024ch: ${elapsedMs.toFixed(2)}ms, Buffer.concat=${concatSpy.mock.calls.length}`);
        } finally {
            concatSpy.mockRestore();
        }
    });

    it('backgroundServiceProcessProtocol handles 1-byte split headers, multi-frame chunks, and trailing partial frames', () => {
        const decoder = createBackgroundServiceProcessFrameDecoder();
        const f1 = encodeBackgroundServiceProcessFrame({ kind: 'ready', pid: 1 });
        const f2 = encodeBackgroundServiceProcessFrame({ kind: 'settled', id: 'a' });
        const f3 = encodeBackgroundServiceProcessFrame({ kind: 'stop' });

        // Feed f1 one byte at a time (splits 4-byte uint32 header across 4 chunks)
        const out1: unknown[] = [];
        for (let i = 0; i < f1.byteLength; i += 1) {
            out1.push(...decoder.push(f1.subarray(i, i + 1)));
        }
        expect(out1).toEqual([{ kind: 'ready', pid: 1 }]);

        // Feed empty chunk + f2 + first 2 bytes of f3 header in one chunk
        expect(decoder.push(Buffer.alloc(0))).toEqual([]);
        const combined = Buffer.concat([f2, f3.subarray(0, 2)]);
        expect(decoder.push(combined)).toEqual([{ kind: 'settled', id: 'a' }]);
        expect(decoder.push(f3.subarray(2))).toEqual([{ kind: 'stop' }]);
    });

    it('loopbackHandshake reads a 900KB frame in 450x2KB chunks without O(N^2) Buffer.concat', async () => {
        const payload = Buffer.alloc(900 * 1024, 0x61);
        const encoded = encodeLoopbackHandshakeFrame(payload, 'little-endian');
        const chunks: Buffer[] = [];
        for (let offset = 0; offset < encoded.byteLength; offset += 2048) {
            chunks.push(encoded.subarray(offset, Math.min(offset + 2048, encoded.byteLength)));
        }
        expect(chunks.length).toBeGreaterThanOrEqual(450);

        const stdout = new PassThrough();
        const concatSpy = vi.spyOn(Buffer, 'concat');
        try {
            const t0 = performance.now();
            const reading = readLoopbackHandshakeFrame({
                stdout,
                byteOrder: 'little-endian',
                maxFrameBytes: 1024 * 1024,
            });
            for (const chunk of chunks) {
                stdout.write(chunk);
            }
            const result = await reading;
            const elapsedMs = performance.now() - t0;

            expect(result.byteLength).toBe(payload.byteLength);
            expect(Buffer.compare(Buffer.from(result), payload)).toBe(0);
            expect(concatSpy.mock.calls.length).toBeLessThanOrEqual(1);
            console.log(`[w39a-metric] loopbackHandshake 900KB/450ch: ${elapsedMs.toFixed(2)}ms, Buffer.concat=${concatSpy.mock.calls.length}`);
        } finally {
            concatSpy.mockRestore();
            stdout.destroy();
        }
    });

    it('loopbackHandshake handles split 1-byte headers, big-endian, trailing bytes, 0-byte frames, and maxFrameBytes fail-closed', async () => {
        for (const byteOrder of ['little-endian', 'big-endian'] as const) {
            const encoded = encodeLoopbackHandshakeFrame('hello-handshake', byteOrder);
            const stdout = new PassThrough();
            const reading = readLoopbackHandshakeFrame({ stdout, byteOrder, maxFrameBytes: 64 });
            for (let i = 0; i < encoded.byteLength; i += 1) {
                stdout.write(encoded.subarray(i, i + 1));
            }
            stdout.write(Buffer.from('trailing-ignored'));
            const result = await reading;
            expect(Buffer.from(result).toString('utf8')).toBe('hello-handshake');
            stdout.destroy();
        }

        // Zero-byte frame
        const zeroOut = new PassThrough();
        const zeroReading = readLoopbackHandshakeFrame({ stdout: zeroOut, byteOrder: 'big-endian', maxFrameBytes: 64 });
        zeroOut.write(encodeLoopbackHandshakeFrame(new Uint8Array(0), 'big-endian'));
        expect((await zeroReading).byteLength).toBe(0);
        zeroOut.destroy();

        // Exceeds maxFrameBytes rejected immediately upon 4-byte prefix
        const overOut = new PassThrough();
        const overReading = readLoopbackHandshakeFrame({ stdout: overOut, byteOrder: 'little-endian', maxFrameBytes: 16 });
        const prefix = Buffer.alloc(4);
        prefix.writeUInt32LE(32, 0);
        overOut.write(prefix.subarray(0, 2));
        overOut.write(prefix.subarray(2, 4));
        await expect(overReading).rejects.toMatchObject({ code: 'PLUGIN_EXEC_CLIENT_PROTOCOL_ERROR' });
        overOut.destroy();
    });

    it.skipIf(process.platform === 'win32')('sessionTargetRelay buffers a 1MB Unix socket request in 256x4KB chunks without O(N^2) Buffer.concat', async () => {
        const dir = await mkdtemp('/tmp/w39a-relay-');
        const lifetime = new AbortController();
        let observedCommand = '';
        let observedChannelRest = Buffer.alloc(0);
        try {
            const { socketPath } = await serveSessionTargetRelay({
                socketPath: join(dir, 'relay.sock'),
                lifetime: lifetime.signal,
                readTrustedCallerPid: () => process.pid,
                observePeer: async () => ({ pid: process.pid, uid: process.getuid?.() ?? null }),
                operations: {
                    exec: async (command) => {
                        observedCommand = command;
                        return { status: 0, stdout: 'ok', stderr: '' };
                    },
                    openChannel: () => {
                        const duplex = new PassThrough();
                        duplex.on('data', (chunk: Buffer) => {
                            observedChannelRest = Buffer.concat([observedChannelRest, chunk]);
                        });
                        return duplex;
                    },
                },
            });

            const command = 'a'.repeat(1024 * 1024 - 64);
            const wire = Buffer.from(`${JSON.stringify({ op: 'exec', command })}\n`, 'utf8');
            const chunks: Buffer[] = [];
            for (let offset = 0; offset < wire.byteLength; offset += 4096) {
                chunks.push(wire.subarray(offset, Math.min(offset + 4096, wire.byteLength)));
            }
            expect(chunks.length).toBeGreaterThanOrEqual(256);

            const concatSpy = vi.spyOn(Buffer, 'concat');
            try {
                const t0 = performance.now();
                const reply = await new Promise<string>((resolve, reject) => {
                    const client = connect(socketPath);
                    const replyChunks: Buffer[] = [];
                    client.on('data', (chunk: Buffer) => replyChunks.push(chunk));
                    client.once('error', reject);
                    client.once('close', () => resolve(Buffer.concat(replyChunks).toString('utf8')));
                    client.once('connect', () => {
                        let index = 0;
                        const sendNext = () => {
                            if (index >= chunks.length) return;
                            client.write(chunks[index++]!, () => {
                                setImmediate(sendNext);
                            });
                        };
                        sendNext();
                    });
                });
                const elapsedMs = performance.now() - t0;

                expect(JSON.parse(reply)).toEqual({ status: 0, stdout: 'ok', stderr: '' });
                expect(observedCommand).toBe(command);
                // 1 concat in client close handler + <=1 concat in relay readRequest
                expect(concatSpy.mock.calls.length).toBeLessThanOrEqual(2);
                console.log(`[w39a-metric] sessionTargetRelay 1MB/256ch: ${elapsedMs.toFixed(2)}ms, Buffer.concat=${concatSpy.mock.calls.length}`);
            } finally {
                concatSpy.mockRestore();
            }

            // Channel request with trailing bytes in the same chunk preserves exact rest bytes
            await new Promise<void>((resolve, reject) => {
                const client = connect(socketPath);
                client.once('error', reject);
                client.once('connect', () => {
                    client.write(`${JSON.stringify({ op: 'channel', argv: ['cat'] })}\npayload-after-newline`);
                    setTimeout(() => {
                        client.end();
                        resolve();
                    }, 50);
                });
            });
            await expect.poll(() => observedChannelRest.toString('utf8')).toBe('payload-after-newline');

            // Oversized request (> 2 MiB) closes connection cleanly
            const oversizedClosed = await new Promise<boolean>((resolve) => {
                const client = connect(socketPath);
                client.on('error', () => resolve(true));
                client.once('close', () => resolve(true));
                client.once('connect', () => {
                    client.write(Buffer.alloc(2 * 1024 * 1024 + 128, 0x61));
                });
            });
            expect(oversizedClosed).toBe(true);
        } finally {
            lifetime.abort();
            await rm(dir, { recursive: true, force: true });
        }
    });
});
