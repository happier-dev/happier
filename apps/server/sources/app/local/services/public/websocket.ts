import type { ApiProxyTrust } from '@/app/api/utils/apiRateLimitPolicy';
import { claimHttpUpgrade } from '@/app/api/utils/httpUpgradeOwnership';
import { readOptionalPublicAuthDisposition } from "@/app/api/utils/optionalPublicAuth";
import proxyAddr from '@fastify/proxy-addr';
import type { IncomingMessage } from 'node:http';
import type { OpenLocalServicePreviewTunnel } from "@/app/local/services/preview/httpAdapter";
import {
    proxyLocalServicePreviewWebSocketUpgrade,
    type ProxyLocalServicePreviewWebSocketUpgradeInput,
    type ProxyLocalServicePreviewWebSocketUpgradeResult,
} from "@/app/local/services/preview/websocketAdapter";
import {
    createLocalServicePreviewUpgradeClient,
    type LocalServicePreviewUpgradeSocket,
    writeLocalServicePreviewUpgradeError,
} from "@/app/local/services/preview/upgradeClient";
import type { PeerMediationObservabilityEmitter } from "@/app/api/socket/peer/mediation/observability/events";
import type { LocalServicePublicRuntimeAccessResult } from "@/app/local/services/public/runtime";
import { resolveLocalServicePublicHostBindingFailure } from "@/app/local/services/public/runtime";
import {
    readLocalServicePublicQueryToken,
    readLocalServicePublicTokenCookie,
} from "@/app/local/services/public/accessToken";
import { readLocalServicePublicClientKey } from "@/app/local/services/public/accessAuthorization";
import { readLocalServicePublicRelayRequest } from "@/app/local/services/public/relayIngress";
import { readIngressRequestIp } from "@/app/net/requestIngress";
import type { LocalServicePublicExposureV1 } from '@happier-dev/protocol/local/services/public/v1';
import type { LocalServicePreviewResourceV1 } from '@happier-dev/protocol/local/services/preview/v1';
import { isLocalServiceUpgradeOriginAdmitted, readLocalServiceRequestHostname, resolveLocalServiceExternalProtocol } from '@/app/local/services/preview/origin';

type UpgradeRequest = Readonly<{
    url?: string;
    headers?: Record<string, string | readonly string[] | undefined>;
    rawHeaders?: readonly string[];
    socket?: Readonly<{ encrypted?: boolean; remoteAddress?: string }>;
}>;

type UpgradeSocket = LocalServicePreviewUpgradeSocket;

type PublicUpgradeRoute = Readonly<{
    exposureId: string;
    path: string;
    search: string;
    rawToken: string | null;
    hasQueryToken: boolean;
}>;

export type LocalServicePublicWebSocketUpgradeOptions = Readonly<{
    validateAccess: (input: Readonly<{
        exposureId: string;
        rawToken: string | null;
        clientKey: string;
    }>) => LocalServicePublicRuntimeAccessResult;
    resolveExposure?: (exposureId: string) => LocalServicePublicExposureV1 | null | undefined;
    resolveExposureByHost?: (hostname: string) => LocalServicePublicExposureV1 | null | undefined;
    trustProxy?: ApiProxyTrust;
    externalProtocol?: "http" | "https";
    retainConnection?: (exposureId: string, close: () => void) => () => void;
    resolvePreview?: (previewId: string) => LocalServicePreviewResourceV1 | null | undefined;
    openTunnel?: OpenLocalServicePreviewTunnel;
    /** The upgrade request being served, so the decision reads that request's Home configuration. */
    featureEnabled?: (request: object) => boolean | Promise<boolean>;
    observability?: PeerMediationObservabilityEmitter;
    proxyWebSocket?: (input: ProxyLocalServicePreviewWebSocketUpgradeInput) => Promise<ProxyLocalServicePreviewWebSocketUpgradeResult>;
}>;

const PUBLIC_UPGRADE_ROUTE_PREFIX = "/v1/local-services/public/";

function readString(value: unknown): string | null {
    return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function requestHeadersToRecord(
    headers: Record<string, string | readonly string[] | undefined> | undefined,
): Record<string, string | readonly string[]> {
    const out: Record<string, string | readonly string[]> = {};
    if (!headers) return out;
    for (const key in headers) {
        if (!Object.prototype.hasOwnProperty.call(headers, key)) continue;
        const value = headers[key];
        if (typeof value === "string" || Array.isArray(value)) {
            out[key] = value;
        } else if (typeof value !== "undefined") {
            out[key] = String(value);
        }
    }
    return out;
}

function upgradeUrl(request: UpgradeRequest): URL | null {
    try {
        const rawHost = request.headers?.host;
        const host = Array.isArray(rawHost) ? rawHost[0] : rawHost;
        return new URL(request.url ?? "", `http://${typeof host === "string" ? host : "localhost"}`);
    } catch {
        return null;
    }
}

function serializeUrlSearchWithoutPublicToken(url: URL): string {
    url.searchParams.delete("publicToken");
    const search = url.searchParams.toString();
    return search ? `?${search}` : "";
}

function parsePublicUpgradeRoute(
    url: URL,
    headers: Readonly<Record<string, string | readonly string[]>>,
    options: LocalServicePublicWebSocketUpgradeOptions,
): Readonly<{ route: PublicUpgradeRoute | null; hostname: string | null; hostExposure?: LocalServicePublicExposureV1 }> {
    const hostname = readLocalServiceRequestHostname(headers);
    if (!url.pathname.startsWith(PUBLIC_UPGRADE_ROUTE_PREFIX)) {
        const exposure = hostname ? options.resolveExposureByHost?.(hostname) : null;
        if (!exposure) return { route: null, hostname };
        const hasQueryToken = Boolean(url.searchParams.get('publicToken'));
        return {
            hostname,
            hostExposure: exposure,
            route: {
                exposureId: exposure.exposureId, path: url.pathname,
                search: serializeUrlSearchWithoutPublicToken(url),
                rawToken: readLocalServicePublicTokenCookie(headers),
                hasQueryToken,
            },
        };
    }
    const rest = url.pathname.slice(PUBLIC_UPGRADE_ROUTE_PREFIX.length);
    const [encodedExposureId, ...pathParts] = rest.split("/");
    let decodedExposureId: string | null = null;
    try {
        decodedExposureId = encodedExposureId ? decodeURIComponent(encodedExposureId) : null;
    } catch {
        return { route: null, hostname };
    }
    const exposureId = readString(decodedExposureId);
    if (!exposureId) return { route: null, hostname };
    const queryToken = readLocalServicePublicQueryToken(Object.fromEntries(url.searchParams.entries()));
    return {
        hostname,
        route: {
            exposureId,
            path: `/${pathParts.join("/")}`,
            search: serializeUrlSearchWithoutPublicToken(url),
            rawToken: readLocalServicePublicTokenCookie(headers),
            hasQueryToken: Boolean(queryToken),
        },
    };
}

async function sendUpgradeError(socket: UpgradeSocket, statusCode: number, statusMessage: string): Promise<void> {
    await writeLocalServicePreviewUpgradeError(socket, statusCode, statusMessage);
}

export function createPublicExposureObservabilityEmitter(
    base: PeerMediationObservabilityEmitter | undefined,
    exposureId: string,
): PeerMediationObservabilityEmitter | undefined {
    if (!base) return undefined;
    return {
        emit(event) {
            const { routeGrantId: _routeGrantId, ...flow } = event.flow;
            base.emit({
                ...event,
                scope: {
                    kind: "publicPreview",
                    publicExposureId: exposureId,
                },
                flow: {
                    ...flow,
                    productRef: {
                        kind: "publicExposure",
                        id: exposureId,
                        redacted: false,
                    },
                },
            });
        },
    };
}

export async function handleLocalServicePublicWebSocketUpgrade(
    request: UpgradeRequest,
    socket: UpgradeSocket,
    head: Uint8Array,
    options: LocalServicePublicWebSocketUpgradeOptions,
): Promise<void> {
    const url = upgradeUrl(request);
    if (!url) return;
    const headers = requestHeadersToRecord(request.headers);
    const { route, hostname, hostExposure } = parsePublicUpgradeRoute(url, headers, options);
    if (!route && !url.pathname.startsWith(PUBLIC_UPGRADE_ROUTE_PREFIX)) return;
    claimHttpUpgrade(request);

    if (options.featureEnabled && !await options.featureEnabled(request)) {
        await sendUpgradeError(socket, 404, "Not Found");
        return;
    }

    if (!route) {
        await sendUpgradeError(socket, 400, 'Bad Request');
        return;
    }
    if (options.resolveExposureByHost) {
        const exposure = hostExposure ?? (hostname ? options.resolveExposureByHost(hostname) : null);
        const failure = resolveLocalServicePublicHostBindingFailure(route.exposureId, exposure, options.resolveExposure);
        if (failure === 'exposure_not_found') {
            await sendUpgradeError(socket, 404, 'Not Found');
            return;
        }
        if (failure) {
            await sendUpgradeError(socket, 403, 'Forbidden');
            return;
        }
    }

    if (route.hasQueryToken || !isLocalServiceUpgradeOriginAdmitted(headers)) {
        await sendUpgradeError(socket, 403, "Forbidden");
        return;
    }

    const bearerAuth = await readOptionalPublicAuthDisposition(headers.authorization);
    if (bearerAuth.status === "session_runtime_forbidden") {
        await sendUpgradeError(socket, 403, "Forbidden");
        return;
    }
    // S-5: the WebSocket data plane uses the same viewer cookie and client bucket as HTTP.
    const trustProxy = options.trustProxy;
    const relayed = readLocalServicePublicRelayRequest(request) !== null;
    const access = options.validateAccess({
        exposureId: route.exposureId,
        rawToken: route.rawToken,
        // Same proxy-addr implementation and trust function as Fastify's request.ip.
        // Project Node's prototype-backed headers explicitly at the external library boundary.
        clientKey: readLocalServicePublicClientKey([readIngressRequestIp(request) ?? proxyAddr({ headers: request.headers ?? {}, socket } as IncomingMessage,
            typeof trustProxy === "function" ? trustProxy : () => trustProxy === true)]),
    });
    if (!access.ok) {
        if (access.reasonCode === "exposure_not_found") await sendUpgradeError(socket, 404, "Not Found");
        else await sendUpgradeError(socket, 403, "Forbidden");
        return;
    }

    const proxyWebSocket = options.proxyWebSocket ?? proxyLocalServicePreviewWebSocketUpgrade;
    if (!options.openTunnel && !options.proxyWebSocket) {
        await sendUpgradeError(socket, 503, "Service Unavailable");
        return;
    }

    const registration = new AbortController();
    const releaseConnection = options.retainConnection?.(route.exposureId, () => {
        registration.abort();
        socket.destroy?.();
    });
    if (registration.signal.aborted || socket.destroyed) {
        releaseConnection?.();
        return;
    }
    try {
        await proxyWebSocket({
            preview: access.preview,
            request: {
                path: route.path,
                search: route.search,
                headers,
                rawHeaders: request.rawHeaders ?? [],
                externalProtocol: resolveLocalServiceExternalProtocol({
                    requestIsSecure: request.socket?.encrypted === true || relayed,
                    configured: options.externalProtocol,
                }),
                head,
                signal: registration.signal,
                client: createLocalServicePreviewUpgradeClient(socket),
            },
            openTunnel: options.openTunnel as OpenLocalServicePreviewTunnel,
            observability: createPublicExposureObservabilityEmitter(options.observability, route.exposureId),
        });
    } catch {
        await sendUpgradeError(socket, 502, "Bad Gateway");
    } finally {
        releaseConnection?.();
    }
}
