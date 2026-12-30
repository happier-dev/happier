import { expect, it } from 'vitest';
import { Socket } from 'node:net';
import type { LocalServicePreviewResourceV1 } from '@happier-dev/protocol/local/services/preview/v1';
import { proxyLocalServicePreviewWebSocketUpgrade } from './websocketAdapter.js';
import { createLocalServicePreviewUpgradeClient } from './upgradeClient.js';

it.each([
    { tunnelFailure: 'eof', expectedReasonCode: 'upstream_response_invalid' },
    { tunnelFailure: 'preview_target_unresolved', expectedReasonCode: 'upstream_stream_failed' },
] as const)('closes a refused upgrade without emitting an unhandled downstream socket error ($tunnelFailure)', async ({ tunnelFailure, expectedReasonCode }) => {
    const preview: LocalServicePreviewResourceV1 = {
        previewId: 'preview_1', machineId: 'machine_1', owner: { kind: 'user', id: 'account_1' },
        target: { scheme: 'http', host: '127.0.0.1', port: 5173 }, initialPath: { pathname: '/', search: '' },
        display: { title: 'Preview', addressLabel: 'loopback' }, originMode: 'host',
    };
    const socket = new Socket();
    const socketErrors: Error[] = [];
    // Observe the real Node error event so a regression fails here rather than killing the test worker.
    socket.on('error', error => { socketErrors.push(error); });
    const closed = new Promise<void>(resolve => { socket.once('close', () => resolve()); });
    try {
        const result = await proxyLocalServicePreviewWebSocketUpgrade({
            preview,
            request: { path: '/hmr', search: '', headers: { upgrade: 'websocket', connection: 'Upgrade',
                'sec-websocket-key': 'client-key', 'sec-websocket-version': '13' }, rawHeaders: [],
                client: createLocalServicePreviewUpgradeClient(socket) },
            // Network stream boundary: EOF or the closeFromTunnel refusal reaches the real adapter before HTTP 101.
            openTunnel: async () => ({ tunnelId: 'tunnel', substreamId: 'closed-upgrade',
                write() {}, endWrite() {},
                async *read() {
                    if (tunnelFailure !== 'eof') {
                        throw Object.assign(new Error(tunnelFailure), { reasonCode: tunnelFailure });
                    }
                },
                close() {}, abort() {} }),
        });
        expect(result).toEqual({ ok: false, reasonCode: expectedReasonCode });
        await closed;
        expect(socket.destroyed).toBe(true);
        expect(socketErrors).toEqual([]);
    } finally {
        socket.destroy();
        await closed;
    }
});

it('denies a WebSocket upgrade when the registered method policy excludes GET', async () => {
    const preview: LocalServicePreviewResourceV1 = {
        previewId: 'preview_1', machineId: 'machine_1', owner: { kind: 'user', id: 'account_1' },
        target: { scheme: 'http', host: '127.0.0.1', port: 5173 }, initialPath: { pathname: '/', search: '' },
        display: { title: 'Preview', addressLabel: 'loopback' }, originMode: 'host',
        policy: { allowedMethods: ['POST'], cookiePolicy: 'drop', compressionPolicy: 'identity',
            redirectPolicy: 'preserve_host_origin', maxRequestBodyBytes: 1024, maxResponseBodyBytes: 1024 },
    };
    const output: Uint8Array[] = [];
    const result = await proxyLocalServicePreviewWebSocketUpgrade({
        preview,
        request: { path: '/hmr', search: '', headers: { upgrade: 'websocket', connection: 'Upgrade',
            'sec-websocket-key': 'client-key', 'sec-websocket-version': '13' }, rawHeaders: [],
            client: { async *read() {}, write: (bytes) => { output.push(bytes); }, end() {}, destroy() {} } },
        // The upstream network is a genuine boundary; policy must refuse before dialing it.
        openTunnel: async () => { throw new Error('No registered GET authority'); },
    });
    expect(result).toEqual({ ok: false, reasonCode: 'method_not_allowed' });
    expect(output.map((bytes) => new TextDecoder().decode(bytes)).join('')).toContain('HTTP/1.1 405 Method Not Allowed');
});

it.each(['registration', 'viewer'] as const)('cancels a pending WebSocket handshake when the %s closes', async (owner) => {
    const preview: LocalServicePreviewResourceV1 = {
        previewId: 'preview_1', machineId: 'machine_1', owner: { kind: 'user', id: 'account_1' },
        target: { scheme: 'http', host: '127.0.0.1', port: 5173 }, initialPath: { pathname: '/', search: '' },
        display: { title: 'Preview', addressLabel: 'loopback' }, originMode: 'host',
    };
    const abort = new AbortController();
    let requestSent!: () => void;
    const sent = new Promise<void>((resolve) => { requestSent = resolve; });
    let finishRead!: () => void;
    const finished = new Promise<void>((resolve) => { finishRead = resolve; });
    const viewer = new Socket();
    let released = false;
    const pending = proxyLocalServicePreviewWebSocketUpgrade({
        preview,
        request: { path: '/hmr', search: '', signal: abort.signal,
            headers: { upgrade: 'websocket', connection: 'Upgrade',
                'sec-websocket-key': 'client-key', 'sec-websocket-version': '13' }, rawHeaders: [],
            client: createLocalServicePreviewUpgradeClient(viewer) },
        // The remote socket has accepted the request but has not answered the upgrade.
        openTunnel: async () => ({ tunnelId: 'tunnel', substreamId: 'pending-upgrade',
            write() { requestSent(); }, endWrite() {}, abort: finishRead,
            close() { released = true; finishRead(); },
            async *read() {
                await finished;
                yield new TextEncoder().encode('HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n');
            },
        }),
    });
    try {
        await sent;
        if (owner === 'viewer') viewer.destroy();
        else abort.abort();
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(released).toBe(true);
        await expect(pending).resolves.toMatchObject({ ok: false });
        expect(abort.signal.aborted).toBe(owner === 'registration');
    } finally {
        viewer.destroy();
        finishRead();
        await pending;
    }
});
