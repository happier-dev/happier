import type { LocalServicePreviewWebSocketClient } from "./websocketAdapter.js";
import {
    onLocalServicePreviewDownstreamClose,
    writeLocalServicePreviewDownstream,
    type LocalServicePreviewWritableDownstream,
} from "./downstream.js";

const textEncoder = new TextEncoder();

export type LocalServicePreviewUpgradeSocket = LocalServicePreviewWritableDownstream & {
    end?: () => unknown;
    destroy?: (error?: Error) => unknown;
    [Symbol.asyncIterator]?: () => AsyncIterator<unknown>;
};

async function* socketChunks(socket: LocalServicePreviewUpgradeSocket): AsyncIterable<Uint8Array> {
    const iterator = socket[Symbol.asyncIterator]?.();
    if (!iterator) {
        return;
    }
    for (;;) {
        const next = await iterator.next();
        if (next.done) {
            return;
        }
        const chunk = next.value;
        yield chunk instanceof Uint8Array ? chunk : textEncoder.encode(String(chunk));
    }
}

export function createLocalServicePreviewUpgradeClient(
    socket: LocalServicePreviewUpgradeSocket,
): LocalServicePreviewWebSocketClient {
    return {
        read: () => socketChunks(socket),
        onClose: (listener) => onLocalServicePreviewDownstreamClose(socket, listener),
        write(chunk) {
            return writeLocalServicePreviewDownstream(socket, chunk);
        },
        end() {
            socket.end?.();
        },
        destroy() {
            // The adapter already reports the failure. Before HTTP 101 no downstream reader
            // owns socket errors, so re-emitting that caught error can terminate the host.
            socket.destroy?.();
        },
    };
}

export async function writeLocalServicePreviewUpgradeError(
    socket: LocalServicePreviewUpgradeSocket,
    statusCode: number,
    statusMessage: string,
): Promise<void> {
    try {
        await writeLocalServicePreviewDownstream(socket, textEncoder.encode([
            `HTTP/1.1 ${statusCode} ${statusMessage}`,
            "Connection: close",
            "Content-Length: 0",
            "",
            "",
        ].join("\r\n")));
    } catch {
        // Upgrade error responses are terminal best-effort writes; close/error before drain is expected.
    } finally {
        socket.destroy?.();
    }
}
