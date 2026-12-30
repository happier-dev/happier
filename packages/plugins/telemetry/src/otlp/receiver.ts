import {
    deploymentPageFileContentType, deploymentPageFileHeaders, deploymentPageFileRequest,
} from '@happier-dev/protocol/deployments/deploymentPageFileAddressesV1';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { ANALYTICS_INGEST_LIMITS_V1 as limits } from '@happier-dev/plugin-sdk/database';
import { ANALYTICS_BROWSER_SCRIPT_JS } from '../analytics/browserScript.generated.js';
import { createAnalyticsEventNormalizer, parseAnalyticsIngestBatch } from '../analytics/ingest.js';
import { createAnalyticsIngressBudget } from '../analytics/ingressBudget.js';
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

function analyticsJson(response: ServerResponse, status: number, body: object) {
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

function analyticsFailure(response: ServerResponse, status: number, code: string, message: string) {
    analyticsJson(response, status, { ok: false, code, message });
}

function createAnalyticsRequestHandler(analytics: AnalyticsReceiverOptions, maxBytes: number) {
    const visitorSaltSecret = process.env.HAPPIER_ANALYTICS_VISITOR_SALT_SECRET?.trim()
        || process.env.HANDY_MASTER_SECRET?.trim()
        || undefined;
    const normalizeEvents = createAnalyticsEventNormalizer({ visitorSaltSecret });
    const budget = createAnalyticsIngressBudget(process.env);
    // Product events have their own store. A slow analytics body or write cannot hold up OTLP.
    const enqueue = createPayloadQueue();
    return async (request: IncomingMessage, response: ServerResponse, url: URL) => {
        const origin = request.headers.origin;
        response.setHeader('vary', 'Origin');
        if (request.method === 'OPTIONS') {
            if (!origin || !analytics.allowsOrigin(origin)) return failure(response, 403, 'Origin is not assigned', true);
            response.setHeader('access-control-allow-origin', origin);
            response.setHeader('access-control-allow-methods', 'POST');
            response.setHeader('access-control-allow-headers', 'authorization, content-type, idempotency-key');
            response.writeHead(204).end();
            return;
        }
        if (request.method !== 'POST') {
            response.setHeader('allow', 'POST, OPTIONS');
            return failure(response, 405, 'Product events require POST', true);
        }
        try {
            const admitted = await analytics.admit(request, url.searchParams.get('key'));
            if (!admitted.accepted) return analyticsFailure(response, admitted.status, admitted.code ?? 'admission_refused', admitted.message);
            if (admitted.context.origin) {
                response.setHeader('access-control-allow-origin', admitted.context.origin);
                response.setHeader('access-control-expose-headers', 'retry-after');
            }
            if (request.headers.dnt === '1' || request.headers['sec-gpc'] === '1') {
                request.resume();
                return analyticsJson(response, 200, { ok: true, accepted: 0, skipped: 'dnt' });
            }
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
                catch { return analyticsFailure(response, 400, 'invalid_json', 'Invalid product event JSON'); }
                const batch = parseAnalyticsIngestBatch(value);
                if (!batch.ok) return analyticsFailure(response, batch.status, batch.code, batch.message);
                const now = Date.now();
                const { partition } = admitted.context;
                if (!admitted.context.isAssigned()) return analyticsFailure(response, 403, 'assignment_unavailable', 'Product event assignment is unavailable');
                const ip = request.socket.remoteAddress;
                const refusal = budget.consume(partition, batch.events.length, body.byteLength, now, {
                    ...(admitted.context.publicKeyAuth && !admitted.context.browser ? { publicNoOriginIp: ip ?? 'unknown' } : {}),
                });
                if (refusal) {
                    if (batch.events.length) analytics.recordLoss?.(partition, refusal.code, batch.events.length);
                    response.setHeader('retry-after', refusal.retryAfter);
                    return analyticsFailure(response, 429, refusal.code, refusal.message);
                }
                const key = request.headers['idempotency-key'];
                const events = normalizeEvents(batch.events, {
                    now, partition, ip, browser: admitted.context.browser, ua: request.headers['user-agent'],
                    batchId: typeof key === 'string' ? key : undefined,
                });
                const result = await analytics.ingest(partition, events);
                if (result.accepted === false) {
                    return failure(response, 507, 'collector storage full', true);
                }
                response.setHeader('content-type', 'application/json');
                response.end(JSON.stringify(result));
            });
        } catch (error) {
            if (response.destroyed) return;
            if (error instanceof OtlpPayloadTooLargeError) {
                analyticsFailure(response, 413, 'request_too_large', 'Product event request exceeds the ingress byte bound');
            } else if (error instanceof OtlpDecodeError) {
                analyticsFailure(response, 400, 'invalid_body', 'Unreadable product event request body');
            } else failure(response, 503, 'Product event ingestion failed', true);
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
        Math.min(options.maximumRequestBytes ?? limits.bodyBytes, limits.bodyBytes));
    return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
        if (analytics && (request.url === '/v1/analytics/script.js' || request.url?.startsWith('/v1/analytics/script.js?'))) {
            if (request.method !== 'GET' && request.method !== 'HEAD') {
                response.setHeader('allow', 'GET, HEAD');
                failure(response, 405, 'Analytics script requires GET', true);
                return;
            }
            response.setHeader('content-type', 'application/javascript; charset=utf-8');
            response.setHeader('cache-control', 'public, max-age=3600');
            response.writeHead(200);
            response.end(request.method === 'HEAD' ? undefined : ANALYTICS_BROWSER_SCRIPT_JS);
            return;
        }
        if (analytics && (request.url === '/v1/analytics/events' || request.url?.startsWith('/v1/analytics/events?'))) {
            await analytics(request, response, new URL(request.url, 'http://localhost'));
            return;
        }
        const file = (request.method === 'GET' || request.method === 'HEAD') && request.url
            && deploymentPageFileRequest(request.url);
        const read = options.analytics?.readPublicPageFile;
        if (file && read) {
            const abort = new AbortController();
            response.once('close', () => abort.abort());
            try {
                const result = await read(file, abort.signal);
                const contentType = deploymentPageFileContentType(file.filename);
                if (!result.ok || result.headers.get('content-type')?.split(';')[0] !== contentType) {
                    await result.body?.cancel();
                    response.writeHead(result.status === 404 ? 404 : 503, { 'Cache-Control': 'no-store' }).end();
                    return;
                }
                const body = request.method === 'HEAD' ? undefined : Buffer.from(await result.arrayBuffer());
                if (request.method === 'HEAD') await result.body?.cancel();
                response.writeHead(200, { ...deploymentPageFileHeaders, 'Content-Type': contentType! }).end(body);
            } catch {
                if (!response.destroyed) response.writeHead(503, { 'Cache-Control': 'no-store' }).end();
            }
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
                const rejected = batch.invalidRecords + (batch.unsupportedMetricPoints ?? 0) + (result.rejectedRecords ?? 0);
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
