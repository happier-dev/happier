import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { AnalyticsIngestBatchV1Schema } from '@happier-dev/plugin-sdk/database';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { createDailyAnalyticsVisitorHash, parseAnalyticsUserAgent, resolveAnalyticsDimensions } from '../analytics/uaAndPrivacy.js';
import { createGunzip } from 'node:zlib';
import { decodeOtlpRequest, encodeOtlpError, encodeOtlpResponse } from './codec.js';
import { normalizeOtlpEnvelope, OtlpDecodeError } from './normalization.js';
import { OTLP_HTTP_DEFAULT_MAXIMUM_REQUEST_BYTES, type OtlpReceiverOptions, type AnalyticsReceiverOptions } from './types.js';

function failure(response: ServerResponse, status: number, message: string, json: boolean): void {
    response.statusCode = status;
    response.setHeader('content-type', json ? 'application/json' : 'application/x-protobuf');
    response.end(encodeOtlpError(status, message, json));
}

class OtlpPayloadTooLargeError extends OtlpDecodeError {}

function readBody(request: IncomingMessage, compressed: boolean, maximumBytes: number): Promise<Uint8Array> {
    if (request.aborted || request.destroyed) return Promise.reject(new OtlpDecodeError('Unreadable OTLP body or gzip stream'));
    return new Promise((resolve, reject) => {
        const decoder = compressed ? createGunzip() : undefined;
        const stream = decoder ?? request;
        const chunks: Buffer[] = [];
        let rawBytes = 0, decodedBytes = 0, settled = false;
        const cleanup = () => {
            request.off('data', onRaw);
            request.off('error', onError);
            request.off('aborted', onAborted);
            stream.off('data', onDecoded);
            stream.off('end', onEnd);
            if (decoder) { decoder.off('error', onError); request.unpipe(decoder); }
        };
        const fail = (error: OtlpDecodeError) => {
            if (settled) return;
            settled = true;
            cleanup();
            decoder?.destroy();
            // Drain the rejected HTTP body so its socket can carry the permanent refusal.
            request.resume();
            reject(error);
        };
        const overflow = () => fail(new OtlpPayloadTooLargeError('OTLP request exceeds the ingress byte bound'));
        const onRaw = (chunk: Buffer) => { rawBytes += chunk.length; if (rawBytes > maximumBytes) overflow(); };
        const onDecoded = (chunk: Buffer) => {
            if (settled) return;
            decodedBytes += chunk.length;
            if (decodedBytes > maximumBytes) { overflow(); return; }
            chunks.push(chunk);
        };
        const onError = () => fail(new OtlpDecodeError('Unreadable OTLP body or gzip stream'));
        const onAborted = () => onError();
        const onEnd = () => { if (!settled) { settled = true; cleanup(); resolve(Buffer.concat(chunks)); } };
        request.on('error', onError);
        request.once('aborted', onAborted);
        request.on('data', onRaw);
        stream.on('data', onDecoded);
        stream.once('end', onEnd);
        if (decoder) { decoder.on('error', onError); request.pipe(decoder); }
    });
}

function createAnalyticsRequestHandler(analytics: AnalyticsReceiverOptions, maxBytes: number) {
    const visitorHash = createDailyAnalyticsVisitorHash();
    // Product events have their own store. A slow analytics body or write cannot hold up OTLP.
    const enqueue = createPayloadQueue();
    return async (request: IncomingMessage, response: ServerResponse, url: URL) => {
        const origin = request.headers.origin;
        response.setHeader('vary', 'Origin');
        if (request.method === 'OPTIONS') {
            if (!origin || !analytics.allowsOrigin(origin)) return failure(response, 403, 'Origin is not assigned', true);
            response.setHeader('access-control-allow-origin', origin);
            response.setHeader('access-control-allow-methods', 'POST');
            response.setHeader('access-control-allow-headers', 'authorization, content-type');
            response.writeHead(204).end();
            return;
        }
        if (request.method !== 'POST') {
            response.setHeader('allow', 'POST, OPTIONS');
            return failure(response, 405, 'Product events require POST', true);
        }
        try {
            const admitted = await analytics.admit(request, url.searchParams.get('key'));
            if (!admitted.accepted) return failure(response, admitted.status, admitted.message, true);
            if (admitted.context.origin) response.setHeader('access-control-allow-origin', admitted.context.origin);
            const contentType = request.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase();
            const encoding = request.headers['content-encoding'];
            if ((contentType !== 'application/json' && contentType !== 'text/plain') ||
                (encoding !== undefined && encoding !== 'identity' && encoding !== 'gzip')) {
                return failure(response, 415, 'Unsupported product event content type or encoding', true);
            }
            await enqueue(async () => {
                if (response.destroyed) return;
                const body = await readBody(request, encoding === 'gzip', maxBytes);
                let value: unknown;
                try { value = JSON.parse(Buffer.from(body).toString('utf8')); }
                catch { return failure(response, 400, 'Invalid product event JSON', true); }
                const batch = AnalyticsIngestBatchV1Schema.safeParse(value);
                if (!batch.success) return failure(response, 400, 'Invalid product event batch', true);
                const now = Date.now();
                const ua = request.headers['user-agent'];
                const browser = ua && admitted.context.browser ? parseAnalyticsUserAgent(ua) : undefined;
                const ip = request.socket.remoteAddress;
                const { partition } = admitted.context;
                const pseudonym = ip && admitted.context.browser ? visitorHash(now, partition, ip, ua ?? '') : undefined;
                const events = batch.data.events.map(event => {
                    const { appVersion, ...dimensions } = resolveAnalyticsDimensions(browser, event.properties);
                    return {
                        ...event, ...dimensions, id: event.id ?? randomUUID(), at: Math.min(event.at ?? now, now),
                        path: event.path?.split(/[?#]/u, 1)[0] ?? null,
                        referrer: event.referrer?.split(/[?#]/u, 1)[0] ?? null,
                        actorId: event.actorId ?? pseudonym ?? null,
                        serviceVersion: event.serviceVersion ?? appVersion,
                    };
                });
                if (!admitted.context.isAssigned()) return failure(response, 503, 'Product event assignment is unavailable', true);
                const result = await analytics.ingest(partition, events);
                response.setHeader('content-type', 'application/json');
                response.end(JSON.stringify(result));
            });
        } catch (error) {
            if (response.destroyed) return;
            if (isPluginError(error) && error.code === 'daemon_database_quota_exceeded') {
                return failure(response, 507, 'collector storage full', true);
            }
            failure(response, error instanceof OtlpPayloadTooLargeError ? 413 : error instanceof OtlpDecodeError ? 400 : 503,
                error instanceof OtlpDecodeError ? error.message : 'Product event ingestion failed', true);
        }
    };
}

function createPayloadQueue() {
    // Keep at most one authenticated payload resident for this store.
    let payloads = Promise.resolve();
    return (consume: () => Promise<void>) => {
        const operation = payloads.then(consume);
        payloads = operation.catch(() => {});
        return operation;
    };
}

export function createOtlpRequestHandler<Context>(options: OtlpReceiverOptions<Context>) {
    const enqueue = createPayloadQueue();
    const analytics = options.analytics && createAnalyticsRequestHandler(options.analytics,
        options.maximumRequestBytes ?? OTLP_HTTP_DEFAULT_MAXIMUM_REQUEST_BYTES);
    return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
        if (analytics && (request.url === '/v1/analytics/events' || request.url?.startsWith('/v1/analytics/events?'))) {
            await analytics(request, response, new URL(request.url, 'http://localhost'));
            return;
        }
        const contentType = request.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase();
        const json = contentType !== 'application/x-protobuf';
        const signal = request.url === '/v1/traces' ? 'traces' : request.url === '/v1/logs' ? 'logs' : request.url === '/v1/metrics' ? 'metrics' : undefined;
        if (!signal) { failure(response, 404, 'Unknown OTLP signal', json); return; }
        if (request.method !== 'POST') { response.setHeader('allow', 'POST'); failure(response, 405, 'OTLP requires POST', json); return; }
        try {
            const admission = options.admit ? await options.admit(request, signal) : { accepted: true as const, context: options.context };
            if (!admission.accepted) { failure(response, admission.status, admission.message, json); return; }
            if (contentType !== 'application/json' && contentType !== 'application/x-protobuf') { failure(response, 415, 'Unsupported OTLP content type', json); return; }
            const encoding = request.headers['content-encoding'];
            if (encoding !== undefined && encoding !== 'identity' && encoding !== 'gzip') { failure(response, 415, 'Unsupported OTLP content encoding', json); return; }
            const consume = async () => {
                if (response.destroyed) return;
                const refusal = options.checkWriter?.(admission.context);
                if (refusal) { failure(response, refusal.status, refusal.message, json); return; }
                const body = await readBody(request, encoding === 'gzip', options.maximumRequestBytes ?? OTLP_HTTP_DEFAULT_MAXIMUM_REQUEST_BYTES);
                const batch = normalizeOtlpEnvelope(signal, decodeOtlpRequest(signal, body, json), options.normalizeStatement);
                const result = await options.onBatch(batch, admission.context);
                if (!result.accepted) { failure(response, result.status ?? (result.retryable ? 503 : 400), result.message, json); return; }
                const rejected = batch.rejectedRecords + (result.rejectedRecords ?? 0);
                response.statusCode = 200;
                response.setHeader('content-type', json ? 'application/json' : 'application/x-protobuf');
                response.end(encodeOtlpResponse(signal, rejected, result.message ?? batch.rejectionMessage ?? (rejected > 0 ? 'Invalid telemetry records were rejected' : undefined), json));
            };
            if (options.checkWriter) await enqueue(consume);
            else await consume();
        } catch (error) {
            if (response.destroyed) return;
            failure(response, error instanceof OtlpPayloadTooLargeError ? 413 : error instanceof OtlpDecodeError ? 400 : 503,
                error instanceof OtlpDecodeError ? error.message : 'OTLP ingestion failed', json);
        }
    };
}

/** Bind only the port/interface assigned by the launch owner; default placements stay loopback. */
export async function startOtlpReceiver<Context>(options: OtlpReceiverOptions<Context> & {
    port: number;
    host?: '127.0.0.1' | '::1' | '0.0.0.0';
}): Promise<{ url: string; close: () => Promise<void> }> {
    const handler = createOtlpRequestHandler(options);
    const server = createServer((request, response) => { void handler(request, response); });
    const host = options.host ?? '127.0.0.1';
    await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => reject(error);
        server.once('error', onError);
        server.listen(options.port, host, () => { server.off('error', onError); resolve(); });
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('OTLP listener has no TCP address');
    return {
        url: `http://${host === '::1' ? '[::1]' : host}:${address.port}`,
        close: () => new Promise<void>((resolve, reject) => {
            server.close(error => error ? reject(error) : resolve());
            server.closeIdleConnections();
        }),
    };
}
