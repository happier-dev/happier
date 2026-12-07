import { decodeBase64, encodeBase64 } from '@/encryption/base64';

export type WebViewBridgeEnvelopeV1 = Readonly<{
    v: 1;
    type: string;
    payload: unknown;
}>;

export type WebViewBridgeChunkV1 = Readonly<{
    v: 1;
    type: 'chunk';
    payload: Readonly<{
        messageId: string;
        index: number;
        total: number;
        // Base64 (UTF-8 JSON of a WebViewBridgeEnvelopeV1).
        data: string;
    }>;
}>;

export type WebViewBridgeMessageV1 = WebViewBridgeEnvelopeV1 | WebViewBridgeChunkV1;

let cachedUtf8Encoder: TextEncoder | null = null;
let cachedUtf8Decoder: TextDecoder | null = null;

function getUtf8Encoder(): TextEncoder {
    return (cachedUtf8Encoder ??= new TextEncoder());
}

function getUtf8Decoder(): TextDecoder {
    return (cachedUtf8Decoder ??= new TextDecoder('utf-8', { fatal: false }));
}

function decodeUtf8Base64(value: string): string {
    const bytes = decodeBase64(value);
    return getUtf8Decoder().decode(bytes);
}

function chunkString(value: string, maxChunkBytes: number): string[] {
    if (maxChunkBytes <= 0) return [value];
    const out: string[] = [];
    for (let i = 0; i < value.length; i += maxChunkBytes) {
        out.push(value.slice(i, i + maxChunkBytes));
    }
    return out;
}

function encodeChunkMessagesIfNeeded(params: Readonly<{
    encodedJson: string;
    maxChunkBytes: number;
    messageId: string;
}>): WebViewBridgeChunkV1[] | null {
    // Each UTF-16 code unit encodes to at most 3 UTF-8 bytes, and every 3 bytes become 4 base64 chars,
    // so `base64.length <= encodedJson.length * 4`. Skip UTF-8 & base64 encoding entirely when guaranteed to fit.
    if (params.maxChunkBytes > 0 && params.encodedJson.length * 4 <= params.maxChunkBytes) {
        return null;
    }

    const bytes = getUtf8Encoder().encode(params.encodedJson);
    const base64Length = Math.ceil(bytes.byteLength / 3) * 4;
    if (params.maxChunkBytes > 0 && base64Length <= params.maxChunkBytes) {
        return null;
    }

    const base64 = encodeBase64(bytes, 'base64');
    if (base64.length <= params.maxChunkBytes) {
        return null;
    }

    const parts = chunkString(base64, params.maxChunkBytes);
    return parts.map((data, index) => ({
        v: 1,
        type: 'chunk',
        payload: {
            messageId: params.messageId,
            index,
            total: parts.length,
            data,
        },
    }));
}

/**
 * Encodes an envelope as either a single message or a sequence of chunk messages.
 *
 * Chunk payloads are base64-encoded JSON to avoid WebView postMessage UTF-16 edge cases.
 */
export function encodeChunkedEnvelope(params: Readonly<{
    envelope: WebViewBridgeEnvelopeV1;
    maxChunkBytes: number;
    messageId: string;
}>): WebViewBridgeMessageV1[] {
    const encodedJson = JSON.stringify(params.envelope);
    const chunks = encodeChunkMessagesIfNeeded({
        encodedJson,
        maxChunkBytes: params.maxChunkBytes,
        messageId: params.messageId,
    });
    return chunks ?? [params.envelope];
}

/**
 * Serializes an envelope directly into wire JSON strings, avoiding a second
 * `JSON.stringify` pass on the common unchunked fast path.
 */
export function serializeChunkedEnvelope(params: Readonly<{
    envelope: WebViewBridgeEnvelopeV1;
    maxChunkBytes: number;
    messageId: string;
}>): string[] {
    const encodedJson = JSON.stringify(params.envelope);
    const chunks = encodeChunkMessagesIfNeeded({
        encodedJson,
        maxChunkBytes: params.maxChunkBytes,
        messageId: params.messageId,
    });
    if (!chunks) return [encodedJson];
    return chunks.map((chunk) => JSON.stringify(chunk));
}

type PendingChunks = {
    total: number;
    parts: Array<string | null>;
    received: number;
    updatedAtMs: number;
};

const pendingByMessageId: Map<string, PendingChunks> = new Map();
const DEFAULT_PENDING_TTL_MS = 30_000;
const DEFAULT_MAX_PENDING_MESSAGES = 32;
const MAX_CHUNK_COUNT = 4_096;
const MAX_CHUNK_DATA_LENGTH = 256 * 1024;

function isValidEnvelopeV1(message: unknown): message is WebViewBridgeEnvelopeV1 {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
        return false;
    }

    const candidate = message as Partial<WebViewBridgeEnvelopeV1>;
    return candidate.v === 1 && typeof candidate.type === 'string' && 'payload' in candidate;
}

function resolveNowMs(nowMs: number | undefined): number {
    return typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
}

function pruneExpiredPendingChunks(nowMs: number, pendingTtlMs: number) {
    if (!(pendingTtlMs > 0)) return;
    const minUpdatedAtMs = nowMs - pendingTtlMs;
    for (const [messageId, pending] of pendingByMessageId) {
        if (pending.updatedAtMs < minUpdatedAtMs) {
            pendingByMessageId.delete(messageId);
        }
    }
}

function pruneExcessPendingChunks(maxPendingMessages: number) {
    if (!(maxPendingMessages > 0)) return;
    while (pendingByMessageId.size > maxPendingMessages) {
        const oldestMessageId = pendingByMessageId.keys().next().value;
        if (typeof oldestMessageId !== 'string') {
            return;
        }
        pendingByMessageId.delete(oldestMessageId);
    }
}

function tryFinalize(messageId: string, pending: PendingChunks): WebViewBridgeEnvelopeV1 | null {
    if (pending.received !== pending.total) return null;
    const merged = pending.parts.map((p) => p ?? '').join('');
    pendingByMessageId.delete(messageId);

    try {
        const json = decodeUtf8Base64(merged);
        const parsed = JSON.parse(json);
        return isValidEnvelopeV1(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

/**
 * Decodes a message that might be chunked. Returns:
 * - the decoded envelope, once all chunks are received
 * - null if more chunks are needed or the message is invalid
 */
export function decodeChunkedEnvelope(params: Readonly<{
    message: unknown;
    nowMs?: number;
    pendingTtlMs?: number;
    maxPendingMessages?: number;
}>): WebViewBridgeEnvelopeV1 | null {
    const message = params.message;
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
        return null;
    }

    const bridgeMessage = message as Partial<WebViewBridgeMessageV1>;
    if (bridgeMessage.type !== 'chunk') {
        return isValidEnvelopeV1(message) ? message : null;
    }

    const payload = bridgeMessage.payload as { messageId?: unknown; index?: unknown; total?: unknown; data?: unknown } | undefined;
    if (!payload || typeof payload !== 'object') return null;

    const messageId = typeof payload.messageId === 'string' ? payload.messageId : null;
    if (!messageId) return null;
    const total = typeof payload.total === 'number' ? payload.total : NaN;
    if (!Number.isFinite(total) || total <= 0 || total > MAX_CHUNK_COUNT) return null;
    const index = typeof payload.index === 'number' ? payload.index : NaN;
    if (!Number.isFinite(index) || index < 0 || index >= total) return null;
    const data = typeof payload.data === 'string' ? payload.data : null;
    if (data === null || data.length > MAX_CHUNK_DATA_LENGTH) return null;
    const nowMs = resolveNowMs(params.nowMs);
    const pendingTtlMs = params.pendingTtlMs ?? DEFAULT_PENDING_TTL_MS;
    const maxPendingMessages = params.maxPendingMessages ?? DEFAULT_MAX_PENDING_MESSAGES;
    if (pendingByMessageId.size > 0) pruneExpiredPendingChunks(nowMs, pendingTtlMs);

    const existing = pendingByMessageId.get(messageId);
    if (!existing) {
        const pending: PendingChunks = {
            total,
            parts: Array.from({ length: total }, () => null),
            received: 0,
            updatedAtMs: nowMs,
        };
        pending.parts[index] = data;
        pending.received = 1;
        pendingByMessageId.set(messageId, pending);
        pruneExcessPendingChunks(maxPendingMessages);
        return tryFinalize(messageId, pending);
    }

    if (existing.total !== total) {
        // Mismatched totals: drop the pending state to avoid memory leaks.
        pendingByMessageId.delete(messageId);
        return null;
    }

    existing.updatedAtMs = nowMs;
    if (existing.parts[index] === null) {
        existing.parts[index] = data;
        existing.received += 1;
    }

    return tryFinalize(messageId, existing);
}
