import { on, once } from 'node:events';
import type { Socket } from 'node:net';

import type { HttpService, PluginWebSocketClose } from '@happier-dev/cli-common/plugins/http/contracts';
import { Agent, buildConnector, WebSocket } from 'undici/index.js';

/** Native byte transport for the one Home Discord connection. Discord owns framing and retry. */
export const openDiscordGatewaySocket: HttpService['openWebSocket'] = async ({ url }, options) => {
    const signal = options?.signal;
    signal?.throwIfAborted();
    let transport: Socket | null = null;
    const connect = buildConnector({});
    const dispatcher = new Agent({
        connect(options, callback) {
            connect(options, (...result) => {
                if (result[0] === null) transport = result[1];
                callback(...result);
            });
        },
    });
    const socket = new WebSocket(url, { dispatcher });
    socket.binaryType = 'arraybuffer';
    let localClose = false;
    const closed = new Promise<PluginWebSocketClose>((resolve) => {
        socket.addEventListener('close', (event) => resolve({
            kind: signal?.aborted ? 'aborted' : localClose ? 'local' : 'remote',
            code: event.code, reason: event.reason, wasClean: event.wasClean,
        }), { once: true });
    });
    const messages = on(socket, 'message', { signal, close: ['close'] });
    const close = ({ code, reason }: { code?: number; reason?: string } = {}) => {
        if (socket.readyState === WebSocket.CLOSING || socket.readyState === WebSocket.CLOSED) return;
        localClose = true;
        socket.close(code, reason);
    };
    const abort = () => close({ code: 1000 });
    signal?.addEventListener('abort', abort, { once: true });
    void closed.then(() => {
        signal?.removeEventListener('abort', abort);
    });

    const opened = new AbortController();
    try {
        await Promise.race([
            once(socket, 'open', { signal: signal ? AbortSignal.any([signal, opened.signal]) : opened.signal }),
            closed.then(() => { throw new Error('Discord Gateway closed before opening'); }),
        ]);
    } catch (error) {
        await dispatcher.destroy();
        throw error;
    } finally {
        opened.abort();
    }
    return {
        url: socket.url,
        protocol: socket.protocol,
        closed,
        async send(message, options) {
            options?.signal?.throwIfAborted();
            if (socket.readyState !== WebSocket.OPEN) throw new Error('Discord Gateway is closed');
            socket.send(message.kind === 'text' ? message.text : Uint8Array.from(message.data));
        },
        async receive(options) {
            options?.signal?.throwIfAborted();
            const message = await messages.next();
            if (message.done) return { kind: 'closed', close: await closed };
            const event = message.value[0] as { data: unknown };
            if (typeof event.data === 'string') return { kind: 'text', text: event.data };
            if (event.data instanceof ArrayBuffer) return { kind: 'binary', data: new Uint8Array(event.data) };
            throw new Error('Discord Gateway returned an unsupported message');
        },
        close,
        async dispose() {
            close({ code: 1000 });
            // An upgraded socket is detached from Undici's dispatcher. The
            // peer cannot hold worker shutdown by ignoring the close frame.
            transport?.destroy();
            await messages.return?.();
            await closed;
            await dispatcher.destroy();
        },
    };
};
