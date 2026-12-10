import type { Socket } from 'node:net';
import { Duplex } from 'node:stream';
import type WebSocketType from 'ws';

/** WebSocket framing over a supervised process's private binary stdio. */
export function attachWebSocketFrameReader(params: Readonly<{
    stdout: NodeJS.ReadableStream;
    write: (input: Uint8Array) => Promise<void>;
    onFrame: (frame: string) => void;
    onError: (error: Error) => void;
}>) {
    const stream = new Duplex({
        read() { params.stdout.resume(); },
        write(chunk: Buffer, _encoding, callback) {
            void params.write(chunk).then(() => callback(), error => callback(error instanceof Error ? error : new Error('WebSocket process write failed')));
        },
    });
    const onData = (chunk: Buffer) => { if (!stream.push(chunk)) params.stdout.pause(); };
    const onEnd = () => { stream.push(null); };
    const onError = (error: Error) => { stream.destroy(error); };
    params.stdout.pause();
    params.stdout.on('data', onData);
    params.stdout.once('end', onEnd);
    params.stdout.once('error', onError);

    let disposed = false;
    let socket: WebSocketType | null = null;
    let resolveReady!: () => void;
    let rejectReady!: (error: Error) => void;
    const ready = new Promise<void>((resolve, reject) => {
        resolveReady = resolve;
        rejectReady = reject;
    });
    // Connection failure may precede the first protocol write.
    void ready.catch(() => undefined);

    void import('ws').then((wsModule) => {
        if (disposed) return;
        const WebSocketCtor = (wsModule.default ?? wsModule) as typeof WebSocketType;
        const connected = new WebSocketCtor('ws://localhost/', {
            // ws and Node's HTTP agent accept a Duplex; @types/ws narrows this external boundary to Socket.
            createConnection: () => stream as Socket,
            perMessageDeflate: false,
            // Keep ws's existing transport allocation ceiling. Below that boundary,
            // the JSON-RPC owner rejects oversized responses by correlation.
        });
        socket = connected;
        connected.once('open', () => resolveReady());
        connected.on('message', frame => params.onFrame(frame.toString()));
        connected.on('error', error => {
            rejectReady(error);
            if (!disposed) params.onError(error);
        });
        connected.on('close', () => {
            const error = new Error('WebSocket process transport closed');
            rejectReady(error);
            if (!disposed) params.onError(error);
        });
        params.stdout.resume();
    }, (cause) => {
        const error = cause instanceof Error ? cause : new Error(String(cause));
        rejectReady(error);
        if (!disposed) params.onError(error);
    });

    return {
        async write(frame: string): Promise<void> {
            await ready;
            if (!socket) throw new Error('WebSocket process transport disposed');
            const activeSocket = socket;
            await new Promise<void>((resolve, reject) => {
                activeSocket.send(frame, { binary: false }, error => error ? reject(error) : resolve());
            });
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            rejectReady(new Error('WebSocket process transport disposed'));
            params.stdout.removeListener('data', onData);
            params.stdout.removeListener('end', onEnd);
            params.stdout.removeListener('error', onError);
            socket?.terminate();
            stream.destroy();
        },
    };
}
