import { HomeClientCertificateTransportError, readHomeClientCertificateFailureCode } from '@/sync/runtime/homeClientCertificates/types';
import type { RuntimeFetchAtIssue } from '@/utils/system/runtimeFetch';

import { invokeDesktopHost, isDesktopHost } from '../desktopHost';

function normalizeRequestUrl(input: RequestInfo | URL): string | null {
    if (input instanceof URL) {
        return input.toString();
    }

    if (typeof input === 'string') {
        const value = input.trim();
        return value ? value : null;
    }

    if (typeof Request !== 'undefined' && input instanceof Request) {
        const value = input.url.trim();
        return value ? value : null;
    }

    return null;
}

export function shouldUseTauriRuntimeFetch(input: RequestInfo | URL): boolean {
    const rawUrl = normalizeRequestUrl(input);
    if (!rawUrl) {
        return false;
    }

    if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
        return true;
    }

    try {
        const parsed = new URL(rawUrl);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
        return false;
    }
}

/**
 * Desktop HTTP transport. Both shells implement these commands: Tauri in
 * `src-tauri/src/desktop_http.rs`, Electron in `apps/desktop/src/main/commands/httpTransport.ts`.
 * A request is one `fetch` invoke. It sends one raw frame `[u32 LE head length][head JSON][body bytes]`,
 * so body bytes never become a JSON number array. Its answer is a frame of the same shape that carries
 * status, headers and, for a body the server declared small, the body. Any other body streams through
 * `readBody` into a channel.
 */
export const DESKTOP_HTTP_COMMANDS = {
    fetch: 'desktop_http_fetch',
    readBody: 'desktop_http_read_body',
    cancel: 'desktop_http_cancel',
} as const;

const REQUEST_CANCELLED = 'Request cancelled';
// https://fetch.spec.whatwg.org/#redirect-status
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
// https://fetch.spec.whatwg.org/#null-body-status
const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([101, 103, 204, 205, 304]);
/** Last byte of a body channel message: 0 = a data chunk follows it, 1 = the body ended. */
const CHUNK_END = 1;
const NORMALIZED_HTTP_METHODS: ReadonlySet<string> = new Set(['DELETE', 'GET', 'HEAD', 'OPTIONS', 'POST', 'PUT']);
const sharedTextEncoder = new TextEncoder();
const sharedTextDecoder = new TextDecoder();
let tauriCoreModulePromise: Promise<typeof import('@tauri-apps/api/core')> | null = null;

function loadTauriCoreModule(): Promise<typeof import('@tauri-apps/api/core')> {
    tauriCoreModulePromise ??= import('@tauri-apps/api/core').catch((error) => {
        tauriCoreModulePromise = null;
        throw error;
    });
    return tauriCoreModulePromise;
}

function writeUint32Le(target: Uint8Array, value: number): void {
    target[0] = value & 0xff;
    target[1] = (value >>> 8) & 0xff;
    target[2] = (value >>> 16) & 0xff;
    target[3] = (value >>> 24) & 0xff;
}

function readUint32Le(source: Uint8Array): number {
    return (source[0]! | (source[1]! << 8) | (source[2]! << 16) | (source[3]! << 24)) >>> 0;
}

type DesktopHttpHead = Readonly<{
    status: number;
    statusText: string;
    url: string;
    headers: [string, string][];
    streamed: boolean;
}>;

let nextDesktopRequestId = 1;

function readFrameBytes(value: unknown): Uint8Array {
    if (value instanceof ArrayBuffer || Object.prototype.toString.call(value) === '[object ArrayBuffer]') {
        return new Uint8Array(value as ArrayBuffer);
    }
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    // On macOS, the postMessage IPC fallback serializes raw host responses as a byte array.
    if (Array.isArray(value)) return Uint8Array.from(value);
    throw new Error('desktop_http_fetch answered without a response frame');
}

/** Decodes the host frame `[u32 LE head length][head JSON][body bytes]`. */
function decodeFetchFrame(value: unknown): Readonly<{ head: DesktopHttpHead; body: Uint8Array }> {
    const frame = readFrameBytes(value);
    const headLength = readUint32Le(frame);
    const head = JSON.parse(sharedTextDecoder.decode(frame.subarray(4, 4 + headLength))) as DesktopHttpHead;
    return { head, body: frame.subarray(4 + headLength) };
}

function normalizeFetchMethod(method: string | undefined): string {
    if (!method) return 'GET';
    const upper = method.toUpperCase();
    return NORMALIZED_HTTP_METHODS.has(upper) ? upper : method;
}

type PreparedRequest = Readonly<{
    method: string;
    url: string;
    body: Uint8Array | null;
    defaultContentType?: string | null;
    requestHeaders?: Headers;
}>;

async function prepareRequest(input: RequestInfo | URL, init?: RequestInit): Promise<PreparedRequest> {
    if (typeof input === 'string' || input instanceof URL) {
        const method = normalizeFetchMethod(init?.method);
        const url = input instanceof URL ? input.toString() : input;
        const body = init?.body;
        if (body == null) return { method, url, body: null };
        if (method !== 'GET' && method !== 'HEAD') {
            if (typeof body === 'string') {
                return { method, url, body: sharedTextEncoder.encode(body), defaultContentType: 'text/plain;charset=UTF-8' };
            }
            if (body instanceof ArrayBuffer) return { method, url, body: new Uint8Array(body) };
            if (ArrayBuffer.isView(body)) {
                return { method, url, body: new Uint8Array(body.buffer, body.byteOffset, body.byteLength) };
            }
        }
    }

    const request = new Request(input, init);
    return {
        method: request.method,
        url: request.url,
        body: new Uint8Array(await request.arrayBuffer()),
        requestHeaders: request.headers,
        defaultContentType: request.headers.get('content-type'),
    };
}

/** Compose the host frame from prepared body bytes and the headers supplied at issuance. */
function encodeRequestFrame(
    requestId: number, prepared: PreparedRequest, redirect: RequestRedirect | undefined,
    init?: RequestInit, certificateLease?: string,
): Uint8Array {
    const headers = new Headers(init?.headers ?? prepared.requestHeaders);
    if (prepared.defaultContentType && !headers.has('content-type')) headers.set('content-type', prepared.defaultContentType);
    const head = sharedTextEncoder.encode(JSON.stringify({
        requestId,
        method: prepared.method,
        url: prepared.url,
        headers: Array.from(headers.entries()),
        ...(certificateLease === undefined ? {} : { certificateLease }),
        // The host reads redirect control from here, not from RequestInit.redirect.
        ...(redirect === 'manual' || redirect === 'error' ? { maxRedirections: 0 } : {}),
    }));
    const frame = new Uint8Array(4 + head.byteLength + (prepared.body?.byteLength ?? 0));
    writeUint32Le(frame, head.byteLength);
    frame.set(head, 4);
    if (prepared.body) frame.set(prepared.body, 4 + head.byteLength);
    return frame;
}

function streamHostBody(requestId: number, signal: AbortSignal | null | undefined, cancelHost: () => void): ReadableStream<Uint8Array> {
    let finished = false;
    let stopAbortWatch = () => {};
    const finish = () => {
        finished = true;
        stopAbortWatch();
    };
    return new ReadableStream<Uint8Array>({
        start: async (controller) => {
            const onAbort = () => {
                if (finished) return;
                finish();
                cancelHost();
                controller.error(new Error(REQUEST_CANCELLED));
            };
            signal?.addEventListener('abort', onAbort, { once: true });
            stopAbortWatch = () => signal?.removeEventListener('abort', onAbort);
            const { Channel } = await loadTauriCoreModule();
            const channel = new Channel<ArrayBuffer | number[]>((message) => {
                if (finished) return;
                const bytes = new Uint8Array(message);
                if (bytes[bytes.byteLength - 1] === CHUNK_END) {
                    finish();
                    controller.close();
                    return;
                }
                controller.enqueue(bytes.subarray(0, -1));
            });
            invokeDesktopHost<null>(DESKTOP_HTTP_COMMANDS.readBody, { requestId, channel }).catch((error: unknown) => {
                if (finished) return;
                finish();
                controller.error(error);
            });
        },
        cancel: () => {
            if (finished) return;
            finish();
            cancelHost();
        },
    });
}

async function desktopHttpFetch(
    input: RequestInfo | URL, init?: RequestInit, onIssued?: () => void, certificateLease?: string,
): Promise<Response> {
    const signal = init?.signal;
    const redirect = init?.redirect ?? (typeof Request !== 'undefined' && input instanceof Request ? input.redirect : undefined);
    if (signal?.aborted) throw new Error(REQUEST_CANCELLED);
    const requestId = nextDesktopRequestId++;
    const prepared = await prepareRequest(input, init);
    if (signal?.aborted) throw new Error(REQUEST_CANCELLED);

    const cancelHost = () => {
        void invokeDesktopHost<null>(DESKTOP_HTTP_COMMANDS.cancel, { requestId }).catch(() => {});
    };
    let decoded: ReturnType<typeof decodeFetchFrame>;
    try {
        decoded = decodeFetchFrame(await invokeDesktopHost<unknown>(DESKTOP_HTTP_COMMANDS.fetch, () => {
            if (signal?.aborted) throw new Error(REQUEST_CANCELLED);
            onIssued?.();
            const frame = encodeRequestFrame(requestId, prepared, redirect, init, certificateLease);
            signal?.addEventListener('abort', cancelHost, { once: true });
            return frame;
        }));
    } catch (error) {
        if (signal?.aborted) throw new Error(REQUEST_CANCELLED);
        if (error === 'desktop_http_connect_failed') throw new TypeError('Failed to fetch');
        const failure = typeof error === 'string' ? readHomeClientCertificateFailureCode(error) : undefined;
        throw failure ? new HomeClientCertificateTransportError(failure.code) : error;
    } finally {
        signal?.removeEventListener('abort', cancelHost);
    }
    const { head, body } = decoded;
    // An abort can race the host's answer; a held body is then released, not returned.
    if (signal?.aborted) {
        if (head.streamed) cancelHost();
        throw new Error(REQUEST_CANCELLED);
    }

    if (redirect === 'error' && REDIRECT_STATUSES.has(head.status)) {
        if (head.streamed) cancelHost();
        throw new TypeError('Failed to fetch');
    }

    const responseBody = NULL_BODY_STATUSES.has(head.status) ? null
        : head.streamed ? streamHostBody(requestId, signal, cancelHost)
        : body;
    const response = new Response(responseBody as BodyInit | null, { status: head.status, statusText: head.statusText });
    // url and headers are read-only on a constructed Response.
    Object.defineProperty(response, 'url', { value: head.url });
    Object.defineProperty(response, 'headers', { value: new Headers(head.headers) });
    return response;
}

export function desktopCertificateFetch(certificateLease: string): RuntimeFetchAtIssue {
    return (input, init, onIssued) => desktopHttpFetch(input, init, onIssued, certificateLease);
}

export async function resolveTauriRuntimeFetch(input: RequestInfo | URL): Promise<RuntimeFetchAtIssue | null> {
    return shouldUseTauriRuntimeFetch(input) && isDesktopHost() ? desktopHttpFetch : null;
}
