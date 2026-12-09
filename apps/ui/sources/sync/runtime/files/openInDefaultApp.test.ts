import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
    createDesktopDownloadFileSink,
    encodeDesktopDownloadWriteFrame,
    openInDefaultApp,
    type DesktopFileInvoke,
} from './openInDefaultApp';

function decodeWriteFrame(frame: Uint8Array): Readonly<{ path: string; bytes: Uint8Array }> {
    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const pathLen = view.getUint32(0, true);
    const path = new TextDecoder().decode(frame.subarray(4, 4 + pathLen));
    return { path, bytes: frame.subarray(4 + pathLen) };
}

describe('desktop download cache handoff', () => {
    it('confines the default-handler permission to the app download temp area', () => {
        const capability: { permissions: Array<string | { identifier: string; allow?: unknown }> } = JSON.parse(
            readFileSync(new URL('../../../../src-tauri/capabilities/default.json', import.meta.url), 'utf8'));
        expect(capability.permissions.filter(permission => typeof permission === 'object'
            && permission.identifier === 'opener:allow-open-path')).toEqual([
            { identifier: 'opener:allow-open-path', allow: [{ path: '$TEMP/happier-downloads/**' }] },
        ]);
        expect(capability.permissions).not.toContain('opener:default');
        expect(capability.permissions).not.toContain('opener:allow-open-path');
    });

    it('streams exact bytes as raw binary frames without JSON byte arrays, closes once, and opens only its owned path before exact cleanup', async () => {
        const path = '/tmp/happier-downloads/file-123/report-ü.pdf';
        const files = new Map<string, number[]>();
        const calls: Array<{ command: string; args?: Record<string, unknown> | Uint8Array }> = [];
        // OS IPC is the only substituted boundary; the sink and opener stay real.
        const invoke: DesktopFileInvoke = async (command, args) => {
            calls.push({ command, args });
            if (command === 'desktop_download_cache_create') { files.set(path, []); return path; }
            if (command === 'desktop_download_cache_write') {
                if (!(args instanceof Uint8Array)) throw new Error('Expected raw binary Uint8Array write frame');
                const decoded = decodeWriteFrame(args);
                if (decoded.path !== path) throw new Error('Invalid native write path');
                files.get(path)!.push(...decoded.bytes);
            }
            if (command === 'desktop_download_cache_remove') files.delete(String((args as Record<string, unknown>)?.path));
        };
        const sink = await createDesktopDownloadFileSink({ fileName: 'report-ü.pdf', invoke });
        await sink.writeBytes(new Uint8Array([0, 255]));
        await sink.writeBytes(new Uint8Array([]));
        await sink.writeBytes(new Uint8Array([42]));
        await sink.close();
        await sink.close();
        await expect(sink.writeBytes(new Uint8Array([99]))).rejects.toThrow();
        expect(files.get(path)).toEqual([0, 255, 42]);
        const writeCalls = calls.filter(call => call.command === 'desktop_download_cache_write');
        expect(writeCalls).toHaveLength(3);
        expect(writeCalls.every(call => call.args instanceof Uint8Array)).toBe(true);
        await openInDefaultApp({ path: sink.fileUri, invoke });
        expect(calls.filter(call => call.command === 'plugin:opener|open_path')).toEqual([
            { command: 'plugin:opener|open_path', args: { path } },
        ]);
        expect(calls.filter(call => call.command === 'desktop_download_cache_close')).toHaveLength(1);
        await sink.cleanup();
        await sink.cleanup();
        expect(files.size).toBe(0);
        expect(calls.filter(call => call.command === 'desktop_download_cache_remove')).toEqual([
            { command: 'desktop_download_cache_remove', args: { path } },
        ]);
    });

    it('encodes binary write frames with little-endian UTF-8 path length prefix and exact trailing payload bytes', () => {
        const path = '/tmp/happier-downloads/file-9/日本語.bin';
        const payload = new Uint8Array([1, 2, 3, 254, 255]);
        const frame = encodeDesktopDownloadWriteFrame(new TextEncoder().encode(path), payload);
        expect(decodeWriteFrame(frame)).toEqual({ path, bytes: payload });
    });

    it('reports a failed exact removal and retains its later cleanup attempt', async () => {
        let removals = 0;
        const sink = await createDesktopDownloadFileSink({ fileName: 'report.pdf', invoke: async command => {
            if (command === 'desktop_download_cache_create') return '/tmp/happier-downloads/file-456/report.pdf';
            if (command === 'desktop_download_cache_remove' && ++removals === 1) throw new Error('File busy');
        } });
        await expect(sink.cleanup()).rejects.toThrow('File busy');
        await sink.cleanup();
        expect(removals).toBe(2);
    });
});
