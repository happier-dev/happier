import { config } from '@/config';
import type { CreateHappierSocketParams } from '@happier-dev/sync-client/socket/createHappierSocket';

import { createHomeTransportFetch } from '@/sync/http/createHomeTransportFetch';
import { createDesktopCertificateSocket } from '@/sync/runtime/homeClientCertificates/desktopSocket';
import type { PreparedHomeCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import { HomeClientCertificateTransportError, readHomeClientCertificateFailureCode } from '@/sync/runtime/homeClientCertificates/types';

const localCertificateFailureHeader = 'x-happier-home-client-certificate-failure';

export type SocketIoTransportOptions = Readonly<{
    transports: string[];
    engineOptions?: Readonly<{ tryAllTransports: true }>;
}>;

export function resolveSocketIoTransports(): string[] | undefined {
    if (config.socketForceWebsocketOnly) return ['websocket'];
    // Legacy callers that do not pass `engineOptions` (such as `tryAllTransports`) keep Engine.IO's
    // default polling-first behavior so proxies that block WebSocket upgrades never fail closed.
    return undefined;
}

export function resolveSocketIoTransportsForCarrier(
    carrier: 'https' | 'iroh' | undefined,
    fallback: string[] | undefined = resolveSocketIoTransports(),
): string[] | undefined {
    return carrier === 'iroh' ? ['websocket'] : fallback;
}

/**
 * Canonical v0.3 Socket.IO transport options: connect WebSocket-first to skip HTTP long-polling
 * handshakes while setting `tryAllTransports: true` so Engine.IO automatically falls back to
 * HTTP long-polling when a corporate proxy or gateway refuses WebSocket upgrades.
 */
export function resolveSocketIoTransportOptions(): SocketIoTransportOptions {
    if (config.socketForceWebsocketOnly) {
        return { transports: ['websocket'] };
    }
    return {
        transports: ['websocket', 'polling'],
        engineOptions: { tryAllTransports: true },
    };
}

export function resolveSocketIoTransportOptionsForCarrier(
    carrier: 'https' | 'iroh' | undefined,
): SocketIoTransportOptions {
    if (carrier === 'iroh') {
        return { transports: ['websocket'] };
    }
    return resolveSocketIoTransportOptions();
}

function belongsToCertificateDial(url: unknown, origin: string): boolean {
    if (typeof url !== 'string') return false;
    try { return new URL(url.replace(/^ws:/i, 'http:').replace(/^wss:/i, 'https:')).origin === origin; }
    catch { return false; }
}

function mapCertificateDialResponse(status: unknown, code?: unknown): HomeClientCertificateTransportError | undefined {
    if (status === 400) return new HomeClientCertificateTransportError('http_bad_request');
    if (status !== 502 || typeof code !== 'string') return undefined;
    const failure = readHomeClientCertificateFailureCode(code);
    return failure ? new HomeClientCertificateTransportError(failure.code) : undefined;
}

function mapHomeCertificateSocketError(error: unknown, dialOrigin: string, forwarded: boolean, host = false): unknown {
    if (!(error instanceof Error) || !('type' in error) || error.type !== 'TransportError') return error;
    // Engine.IO supplies an XHR only for the actual polling request that failed.
    const xhr = 'context' in error ? error.context : undefined;
    if (xhr && typeof xhr === 'object' && 'responseURL' in xhr && 'status' in xhr
        && belongsToCertificateDial(xhr.responseURL, dialOrigin)) {
        let code: unknown;
        if (forwarded && xhr.status === 502 && 'getResponseHeader' in xhr && typeof xhr.getResponseHeader === 'function') {
            try { code = xhr.getResponseHeader(localCertificateFailureHeader); }
            catch { return error; }
        }
        return mapCertificateDialResponse(xhr.status, code) ?? error;
    }

    // WebSocket headers are exposed only by the native failure event for the
    // concrete socket. Socket.IO's server-supplied error data is not a source.
    const event = 'description' in error ? error.description : undefined;
    if (host && event instanceof HomeClientCertificateTransportError) return event;
    const failure = event && typeof event === 'object' && 'socketFailure' in event ? event.socketFailure : undefined;
    if (failure && typeof failure === 'object' && 'url' in failure && 'status' in failure
        && belongsToCertificateDial(failure.url, dialOrigin)) {
        const code = forwarded && 'code' in failure ? failure.code : undefined;
        if (host && failure.status === 0 && typeof code === 'string') {
            const typed = readHomeClientCertificateFailureCode(code);
            if (typed) return new HomeClientCertificateTransportError(typed.code);
        }
        return mapCertificateDialResponse(failure.status, code) ?? error;
    }
    return error;
}

/** Keep the stable Home target out of Engine.IO's private loopback dial. */
export function resolveSocketIoDial(
    endpoint: string,
    certificateEndpoint?: PreparedHomeCertificateEndpoint,
    engineOptions?: Readonly<Record<string, unknown> & { extraHeaders?: Readonly<Record<string, string>> }>,
): Readonly<{
    endpoint: string;
    engineOptions?: Readonly<Record<string, unknown>>;
    withCredentials?: false;
    mapTransportError?: (error: unknown) => unknown;
    resolveSocketTransport?: CreateHappierSocketParams['resolveSocketTransport'];
}> {
    if (!certificateEndpoint) return { endpoint, ...(engineOptions ? { engineOptions } : {}) };
    if (certificateEndpoint.endpoint.host) {
        const lease = certificateEndpoint.endpoint;
        const fetchPolling = createHomeTransportFetch(null, undefined, undefined, { certificateEndpoint });
        return {
            endpoint,
            engineOptions,
            withCredentials: false,
            resolveSocketTransport: async signal => {
                signal.throwIfAborted();
                return {
                    pollingFetch(url, init) {
                        lease.requestUrl(url);
                        return fetchPolling(url, init);
                    },
                    websocketFactory(url) {
                        const dial = lease.socketDial(url, engineOptions?.extraHeaders);
                        return createDesktopCertificateSocket(dial.endpoint.replace(/^https:/, 'wss:'), lease.leaseId, dial.extraHeaders);
                    },
                };
            },
            mapTransportError: error => mapHomeCertificateSocketError(error, certificateEndpoint.origin, true, true),
        };
    }
    const dial = certificateEndpoint.endpoint.socketDial(endpoint, engineOptions?.extraHeaders);
    const dialOrigin = new URL(dial.endpoint).origin;
    return {
        endpoint: dial.endpoint,
        withCredentials: false,
        engineOptions: { ...engineOptions, extraHeaders: dial.extraHeaders },
        mapTransportError: error => mapHomeCertificateSocketError(error, dialOrigin, !certificateEndpoint.endpoint.direct),
    };
}
