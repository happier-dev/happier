import { randomUUID } from '@/platform/randomUUID';
import { invokeDesktopHost } from '@/utils/platform/desktopHost';

type SocketEvent =
    | Readonly<{ type: 'open' | 'close' }>
    | Readonly<{ type: 'text'; data: string }>
    | Readonly<{ type: 'binary'; data: number[] }>
    | Readonly<{ type: 'error'; status: number; code: string | null }>;

export function createDesktopCertificateSocket(
    url: string,
    handle: string,
    headers: Readonly<Record<string, string>>,
) {
    const socketId = randomUUID();
    const close = () => {
        if (socket.readyState >= 2) return;
        socket.readyState = 2;
        void opened.then(() => invokeDesktopHost('desktop_home_certificate_socket_close', { socketId })).catch(() => finish());
    };
    const finish = () => {
        if (socket.readyState === 3) return;
        socket.readyState = 3;
        socket.onclose?.({});
    };
    let pendingWrite = Promise.resolve();
    const socket = {
        binaryType: 'arraybuffer',
        readyState: 0,
        onopen: null as (() => void) | null,
        onclose: null as ((event: object) => void) | null,
        onerror: null as ((event: { socketFailure: { url: string; status: number; code: string | null } }) => void) | null,
        onmessage: null as ((event: { data: string | ArrayBuffer | Blob }) => void) | null,
        send(data: string | ArrayBuffer | ArrayBufferView | Blob) {
            if (socket.readyState !== 1) return;
            pendingWrite = pendingWrite.then(async () => {
                if (socket.readyState !== 1) return;
                const bytes = typeof data === 'string' ? null
                    : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
                        : new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data);
                if (socket.readyState !== 1) return;
                const write = bytes ? { type: 'binary', data: Array.from(bytes) } : { type: 'text', data };
                await invokeDesktopHost('desktop_home_certificate_socket_send', { socketId, write });
            }).catch(error => {
                if (socket.readyState !== 1) return;
                socket.onerror?.({ socketFailure: { url, status: 0, code: typeof error === 'string' ? error : null } });
                close();
            });
        },
        close,
    };

    const opened = import('@tauri-apps/api/core').then(async ({ Channel }) => {
        const channel = new Channel<SocketEvent>(event => {
            if (event.type === 'close') {
                finish();
                return;
            }
            if (socket.readyState >= 2) return;
            switch (event.type) {
                case 'open':
                    socket.readyState = 1;
                    socket.onopen?.();
                    break;
                case 'text':
                    socket.onmessage?.({ data: event.data });
                    break;
                case 'binary': {
                    const bytes = Uint8Array.from(event.data);
                    socket.onmessage?.({ data: socket.binaryType === 'blob' ? new Blob([bytes]) : bytes.buffer });
                    break;
                }
                case 'error':
                    socket.onerror?.({ socketFailure: { url, status: event.status, code: event.code } });
                    break;
            }
        });
        if (socket.readyState !== 0) {
            finish();
            return;
        }
        await invokeDesktopHost('desktop_home_certificate_socket_open', { socketId, handle, url, headers: Object.entries(headers), channel });
    });
    void opened.catch(error => {
        if (socket.readyState < 2) {
            socket.onerror?.({ socketFailure: { url, status: 0, code: typeof error === 'string' ? error : null } });
        }
        finish();
    });
    return socket;
}
