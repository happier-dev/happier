import { RAW_INVOKE_BODY_ARG, type HttpFetchInvokeCommand } from '../../shared/bridge';
import type { CommandArgs, CommandContext, CommandHandler } from './types';

/**
 * Host side of the desktop HTTP transport.
 *
 * Every `http(s)` request the app makes on desktop goes through
 * `apps/ui/sources/utils/platform/tauri/transferFetch.ts`; the Tauri target implements the same
 * commands in `apps/ui/src-tauri/src/desktop_http.rs`. Requests run in the main process, which is
 * what exempts them from the renderer's same-origin rules, as Rust does for Tauri.
 *
 *   `desktop_http_fetch`     -> takes one raw request frame and answers one frame, both
 *                               `[u32 LE head length][head JSON][body]`. Small finite bodies fit in the frame. Larger bodies
 *                               and streams are held and the head says `streamed: true`.
 *   `desktop_http_read_body` -> streams a held body into a channel: chunks end with a 0 byte, `[1]`
 *                               ends the body.
 *   `desktop_http_cancel`    -> ends a request in whichever phase it is.
 */

export const DESKTOP_HTTP_COMMANDS = {
    fetch: 'desktop_http_fetch' satisfies HttpFetchInvokeCommand,
    readBody: 'desktop_http_read_body',
    cancel: 'desktop_http_cancel',
} as const;

/** Maximum decoded response body carried in the fetch reply. */
export const INLINE_BODY_LIMIT = 1024 * 1024;

const REQUEST_CANCELLED = 'Request cancelled';
const CHUNK_MORE = 0;
const CHUNK_END = 1;

/** Tauri's own wire form for a `Channel`, produced by its `__TAURI_TO_IPC_KEY__` serializer. */
export const CHANNEL_ARG_PREFIX = '__CHANNEL__:';

/**
 * Reads the callback id out of a `Channel` argument.
 *
 * Tauri serializes a channel to `__CHANNEL__:<id>` through a method on the class prototype. Across
 * Electron's context-isolation boundary a prototype method is not reachable, so a channel arrives
 * as its own enumerable data — `{ id }` — instead. Both are the same value in different clothes,
 * and this is the single place that knows a channel is expected, so both are read here.
 */
export function parseChannelId(value: unknown): number | null {
    if (typeof value === 'string') {
        if (!value.startsWith(CHANNEL_ARG_PREFIX)) return null;
        const id = Number.parseInt(value.slice(CHANNEL_ARG_PREFIX.length), 10);
        return Number.isInteger(id) ? id : null;
    }
    if (value && typeof value === 'object') {
        const id = (value as { id?: unknown }).id;
        return typeof id === 'number' && Number.isInteger(id) ? id : null;
    }
    return null;
}

type ClientConfig = Readonly<{
    method: string;
    url: string;
    headers: readonly (readonly [string, string])[];
    data: Uint8Array<ArrayBuffer> | null;
    maxRedirections?: number;
}>;

export function parseClientConfig(value: unknown): ClientConfig | null {
    if (!value || typeof value !== 'object') return null;
    const record = value as Record<string, unknown>;
    const method = typeof record.method === 'string' ? record.method : '';
    const url = typeof record.url === 'string' ? record.url : '';
    if (!method || !url) return null;

    const headers = Array.isArray(record.headers)
        ? record.headers.flatMap((entry): [string, string][] =>
            Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string'
                ? [[entry[0], entry[1]]]
                : [])
        : [];

    return {
        method,
        url,
        headers,
        data: null,
        ...(typeof record.maxRedirections === 'number' ? { maxRedirections: record.maxRedirections } : {}),
    };
}

/** Decodes the renderer's `[u32 LE head length][head JSON][body bytes]` request; an empty body is no body. */
export function decodeRequestFrame(value: unknown): Readonly<{ requestId: number; config: ClientConfig }> | null {
    if (!(value instanceof Uint8Array) || value.byteLength < 4) return null;
    const bodyStart = 4 + new DataView(value.buffer, value.byteOffset, value.byteLength).getUint32(0, true);
    if (bodyStart > value.byteLength) return null;
    let head: unknown;
    try {
        head = JSON.parse(Buffer.from(value.subarray(4, bodyStart)).toString('utf8'));
    } catch {
        return null;
    }
    const requestId = (head as { requestId?: unknown } | null)?.requestId;
    const config = parseClientConfig(head);
    if (typeof requestId !== 'number' || !Number.isInteger(requestId) || config === null) return null;
    const body = value.slice(bodyStart);
    return { requestId, config: { ...config, data: body.byteLength === 0 ? null : body } };
}

function encodeFrame(head: Readonly<Record<string, unknown>>, chunks: readonly Uint8Array[], length: number): Uint8Array {
    const encodedHead = Buffer.from(JSON.stringify(head), 'utf8');
    const frame = new Uint8Array(4 + encodedHead.byteLength + length);
    new DataView(frame.buffer).setUint32(0, encodedHead.byteLength, true);
    frame.set(encodedHead, 4);
    let offset = 4 + encodedHead.byteLength;
    for (const chunk of chunks) {
        frame.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return frame;
}

function canBufferBody(headers: Headers): boolean {
    const contentLength = headers.get('content-length');
    if (contentLength !== null && /^\d+$/.test(contentLength.trim())) return Number(contentLength) <= INLINE_BODY_LIMIT;
    // Keep headers-first delivery for open-ended bodies such as NDJSON and SSE.
    const contentType = headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
    return contentType === 'application/json' || contentType?.endsWith('+json') === true;
}

type PendingBody = Readonly<{
    reader: ReadableStreamDefaultReader<Uint8Array>;
    prefix: Uint8Array[];
}>;

type InFlight = {
    senderId: number;
    controller: AbortController;
    pendingBody: PendingBody | null;
};

export class HttpTransportState {
    private readonly requests = new Map<string, InFlight>();

    private static key(context: CommandContext, requestId: number): string {
        return `${context.sender.id}:${requestId}`;
    }

    async fetch(requestId: number, config: ClientConfig, context: CommandContext): Promise<Uint8Array> {
        const key = HttpTransportState.key(context, requestId);
        const entry: InFlight = { senderId: context.sender.id, controller: new AbortController(), pendingBody: null };
        this.requests.set(key, entry);
        try {
            const body = config.data;
            const response = await fetch(config.url, {
                method: config.method,
                headers: config.headers.map((header) => [header[0], header[1]]),
                ...(body ? { body } : {}),
                signal: entry.controller.signal,
                redirect: config.maxRedirections === 0 ? 'manual' : 'follow',
            });
            const head = {
                status: response.status,
                statusText: response.statusText,
                url: response.url || config.url,
                headers: [...response.headers.entries()],
            };
            const bodyReader = response.body?.getReader();
            if (!bodyReader) {
                this.requests.delete(key);
                return encodeFrame({ ...head, streamed: false }, [], 0);
            }
            const prefix: Uint8Array[] = [];
            // Keep the same reader and its buffered prefix if the decoded body
            // exceeds the inline budget (including compressed responses).
            entry.pendingBody = { reader: bodyReader, prefix };
            let length = 0;
            if (canBufferBody(response.headers)) {
                for (;;) {
                    const { done, value } = await bodyReader.read();
                    entry.controller.signal.throwIfAborted();
                    if (done) {
                        bodyReader.releaseLock();
                        this.requests.delete(key);
                        return encodeFrame({ ...head, streamed: false }, prefix, length);
                    }
                    prefix.push(value);
                    length += value.byteLength;
                    if (length > INLINE_BODY_LIMIT) break;
                }
            }
            return encodeFrame({ ...head, streamed: true }, [], 0);
        } catch (error) {
            if (this.requests.get(key) === entry) this.requests.delete(key);
            entry.pendingBody?.reader.releaseLock();
            if (entry.controller.signal.aborted) throw new Error(REQUEST_CANCELLED);
            throw error;
        }
    }

    async readBody(requestId: number, channelId: number, context: CommandContext): Promise<null> {
        const key = HttpTransportState.key(context, requestId);
        const entry = this.requests.get(key);
        const body = entry?.pendingBody ?? null;
        if (!entry || body === null) {
            throw new Error(`${DESKTOP_HTTP_COMMANDS.readBody}: no streamed body for request ${requestId}`);
        }
        entry.pendingBody = null;

        let index = 0;
        const send = (message: Uint8Array) => {
            context.sendCallback(channelId, { index, message });
            index += 1;
        };
        const sendChunk = (chunk: Uint8Array) => {
            const message = new Uint8Array(chunk.byteLength + 1);
            message.set(chunk);
            message[chunk.byteLength] = CHUNK_MORE;
            send(message);
        };
        const { reader, prefix } = body;
        try {
            for (const chunk of prefix) sendChunk(chunk);
            prefix.length = 0;
            for (;;) {
                const chunk = await reader.read();
                entry.controller.signal.throwIfAborted();
                if (chunk.done) break;
                sendChunk(chunk.value);
            }
            send(Uint8Array.of(CHUNK_END));
            context.sendCallback(channelId, { index, end: true });
            return null;
        } catch (error) {
            if (entry.controller.signal.aborted) throw new Error(REQUEST_CANCELLED);
            throw error;
        } finally {
            reader.releaseLock();
            if (this.requests.get(key) === entry) this.requests.delete(key);
        }
    }

    cancel(requestId: number, context: CommandContext): null {
        const key = HttpTransportState.key(context, requestId);
        this.abort(key);
        return null;
    }

    releaseSender(senderId: number): void {
        for (const [key, request] of this.requests) {
            if (request.senderId === senderId) this.abort(key);
        }
    }

    private abort(key: string): void {
        this.requests.get(key)?.controller.abort();
        this.requests.delete(key);
    }

    /** Requests between their fetch and the end of their body. */
    get inFlightCount(): number {
        return this.requests.size;
    }
}

function readRequestId(args: CommandArgs): number {
    const requestId = args.requestId;
    if (typeof requestId !== 'number' || !Number.isInteger(requestId)) {
        throw new Error('desktop_http commands require a numeric requestId');
    }
    return requestId;
}

export function registerHttpTransportCommands(
    registry: Map<string, CommandHandler>,
    state: HttpTransportState,
): void {
    registry.set(DESKTOP_HTTP_COMMANDS.fetch, (args, context) => {
        const request = decodeRequestFrame(args[RAW_INVOKE_BODY_ARG]);
        if (request === null) {
            throw new Error(`${DESKTOP_HTTP_COMMANDS.fetch} requires a request frame with a requestId, method and url`);
        }
        return state.fetch(request.requestId, request.config, context);
    });

    registry.set(DESKTOP_HTTP_COMMANDS.readBody, (args, context) => {
        const channelId = parseChannelId(args.channel);
        if (channelId === null) {
            throw new Error(`${DESKTOP_HTTP_COMMANDS.readBody} requires a serialized channel`);
        }
        return state.readBody(readRequestId(args), channelId, context);
    });

    registry.set(DESKTOP_HTTP_COMMANDS.cancel, (args, context) => state.cancel(readRequestId(args), context));
}
