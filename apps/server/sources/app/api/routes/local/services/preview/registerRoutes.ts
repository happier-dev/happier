import {
    LocalServicePreviewResourceV1Schema,
    localServicePreviewDirectBindingV1,
    type LocalServicePreviewResourceV1,
    type LocalServicePreviewDirectBindingV1,
} from "@happier-dev/protocol/local/services/preview/v1";
import { isDeepStrictEqual } from 'node:util';
import { readLocalServicePreviewAdmission, observeLocalServicePreviewRetirement } from '@/app/local/services/preview/admission';
import { readSessionAccessAuthenticationFromRequest, type SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import { readMachineAvailabilityState } from '@/app/machines/machineStateGuards';
import { LocalServicePreviewAccessRequestV1Schema, LocalServicePreviewServerAccessV1Schema, LocalServicePreviewNativeRegistrationRequestV1Schema } from '@happier-dev/protocol/local/services/preview/nativeDirect';
import type { MachineIrohEndpointAuthorityV1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';

import type { Fastify } from "@/app/api/types";
import { claimHttpUpgrade } from "@/app/api/utils/httpUpgradeOwnership";
import {
    proxyLocalServicePreviewHttpRequest,
    createLocalServicePreviewPortPolicyRefusal,
    type LocalServicePreviewHttpRequest,
    type OpenLocalServicePreviewTunnel,
    type ProxyLocalServicePreviewHttpRequestResult,
} from "@/app/local/services/preview/httpAdapter";
import type { PeerMediationObservabilityEmitter } from "@/app/api/socket/peer/mediation/observability/events";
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
import { sendLocalServicePreviewHttpResponse, type LocalServicePreviewHttpReply } from '../httpResponse';
import { LINK_ENDED_NOTICE, renderPublicLinkNoticeHtml, wantsLinkNotice } from '@/app/api/routes/share/publicShareViewerLanding';
import { readLocalServiceRequestPath } from "@/app/local/services/preview/requestTarget";
import { scopedLocalServiceViewerTokenCookie } from '@/app/local/services/viewerCookie';
import { LOCAL_SERVICE_APPLICATION_HTTP_METHODS, registerLocalServiceHostRoutes } from '../hostRoutes';
import { isLocalServiceUpgradeOriginAdmitted, readLocalServiceRequestHostname, resolveLocalServiceExternalProtocol } from '@/app/local/services/preview/origin';
import { cooperativeProbeRefusalHeaders } from '@/app/local/services/preview/collectorBootstrap';
import type {
    LocalServicePreviewRuntimeRegistrationInput,
    LocalServicePreviewRuntimeRegistrationResult,
    LocalServicePreviewRuntime,
} from "@/app/local/services/preview/runtime";

type PreviewAccessValidationResult =
    | Readonly<{ ok: true }>
    | Readonly<{ ok: false; reasonCode: string }>;

type PreviewAccessExchangeResult =
    | Readonly<{ ok: true; rawToken: string; expiresAt: number | null }>
    | Readonly<{ ok: false; reasonCode: string }>;

export type LocalServicePreviewSessionAccessPurpose = "register" | "proxy" | "unregister";

export type RegisterLocalServicePreviewRoutesOptions = Readonly<{
    resolvePreview: (previewId: string) => LocalServicePreviewResourceV1 | null | undefined;
    resolvePreviewByHost?: (hostname: string) => LocalServicePreviewResourceV1 | null | undefined;
    hostOriginBaseDomain?: string | null;
    externalProtocol?: "http" | "https";
    authorizeSessionAccess?: (input: Readonly<{
        userId: string;
        sessionId: string;
        purpose: LocalServicePreviewSessionAccessPurpose;
        authentication: SessionAccessAuthentication;
    }>) => boolean | Promise<boolean>;
    validateAccess: (input: Readonly<{
        previewId: string;
        rawToken: string | null;
        sessionId: string | undefined;
        machineId: string;
    }>) => PreviewAccessValidationResult;
    exchangeAccessToken?: (input: Readonly<{
        previewId: string;
        rawToken: string | null;
        sessionId: string | undefined;
        machineId: string;
    }>) => PreviewAccessExchangeResult;
    registerPreview?: (input: LocalServicePreviewRuntimeRegistrationInput) => LocalServicePreviewRuntimeRegistrationResult;
    retainMachineAccess: LocalServicePreviewRuntime['retainMachineAccess'];
    isPreviewPortAllowed?: (resource: LocalServicePreviewResourceV1, admittedPreview?: LocalServicePreviewDirectBindingV1) => boolean;
    resolveNativeDirectTarget?: (input: Readonly<{ accountId: string; machineId: string }>) => Promise<MachineIrohEndpointAuthorityV1 | null>;
    mintNativeDirectAccess?: LocalServicePreviewRuntime['mintNativeDirectAccess'];
    nativeDirectEnabled?: (request: object) => boolean | Promise<boolean>;
    openNativeRegistration?: (binding: LocalServicePreviewDirectBindingV1, grantId: string) => Readonly<{ ok: true; signal: AbortSignal; close: () => void } | { ok: false; reasonCode: string }>;
    unregisterPreview?: (previewId: string) => Readonly<{ ok: true } | { ok: false; reasonCode: string }>;
    retainConnection?: (previewId: string, close: () => void, rawToken?: string | null) => () => void;
    openTunnel?: OpenLocalServicePreviewTunnel;
    observability?: PeerMediationObservabilityEmitter;
    resolvePreviewAccountId?: (previewId: string) => string | null | undefined;
    /** Whose Machine it runs on, as its registration was admitted. */
    resolvePreviewCustodianAccountId?: (previewId: string) => string | null | undefined;
    /** The upgrade request being served, so the decision reads that request's Home configuration. */
    featureEnabled?: (request: object) => boolean | Promise<boolean>;
    proxyHttp?: (input: Parameters<typeof proxyLocalServicePreviewHttpRequest>[0]) => Promise<ProxyLocalServicePreviewHttpRequestResult>;
    proxyWebSocket?: (input: ProxyLocalServicePreviewWebSocketUpgradeInput) => Promise<ProxyLocalServicePreviewWebSocketUpgradeResult>;
}>;

type RouteRequest = Readonly<{
    raw?: import('node:http').IncomingMessage;
    method?: string;
    protocol?: string;
    params?: Record<string, unknown>;
    query?: Record<string, unknown>;
    headers?: Record<string, unknown>;
    body?: unknown;
    userId?: string;
    authAuthority?: "present_user" | "account_automation";
    authTokenAuthenticationEvidence?: readonly import("@happier-dev/protocol").AuthTokenAuthenticationEvidenceV1[];
}>;

type RouteReply = LocalServicePreviewHttpReply;

type UpgradeRequest = Readonly<{
    url?: string;
    headers?: Record<string, string | readonly string[] | undefined>;
    rawHeaders?: readonly string[];
    socket?: { encrypted?: boolean };
}>;

type UpgradeSocket = LocalServicePreviewUpgradeSocket;

type PreviewTokenMaterial = Readonly<{
    rawToken: string | null;
    source: "query" | "cookie" | "missing";
}>;

const PREVIEW_ROUTE_PATH = "/v1/local-services/preview/:previewId/*";
const PREVIEW_REGISTRATION_ROUTE_PATH = "/v1/local-services/preview";
const PREVIEW_RESOURCE_ROUTE_PATH = "/v1/local-services/preview/:previewId";
const PREVIEW_UPGRADE_ROUTE_PREFIX = "/v1/local-services/preview/";
const textEncoder = new TextEncoder();

type AbortableRouteReplyRaw = NonNullable<RouteReply["raw"]> & {
    on: NonNullable<NonNullable<RouteReply["raw"]>["on"]>;
};

function isAbortableRouteReplyRaw(raw: RouteReply["raw"]): raw is AbortableRouteReplyRaw {
    return typeof raw?.on === "function";
}

function readString(value: unknown): string | null {
    return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function readPreviewId(request: RouteRequest): string | null {
    return readString(request.params?.previewId);
}

function serializeQuery(query: Record<string, unknown> | undefined): string {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query ?? {})) {
        if (key === "previewToken") continue;
        if (Array.isArray(value)) {
            for (const item of value) {
                if (typeof item !== "undefined" && item !== null) params.append(key, String(item));
            }
            continue;
        }
        if (typeof value !== "undefined" && value !== null) params.set(key, String(value));
    }
    const serialized = params.toString();
    return serialized ? `?${serialized}` : "";
}

function readCookieToken(headers: Record<string, unknown> | undefined): string | null {
    const cookieHeader = headers?.cookie;
    if (typeof cookieHeader !== "string") return null;
    for (const entry of cookieHeader.split(";")) {
        const [rawName, ...rawValue] = entry.trim().split("=");
        if (rawName === "happier_preview_token") {
            const value = rawValue.join("=").trim();
            if (value.length === 0) return null;
            try {
                return decodeURIComponent(value);
            } catch {
                return null;
            }
        }
    }
    return null;
}

function readPreviewTokenMaterial(request: RouteRequest): PreviewTokenMaterial {
    const queryToken = readString(request.query?.previewToken);
    if (queryToken) {
        return { rawToken: queryToken, source: "query" };
    }
    const cookieToken = readCookieToken(request.headers);
    if (cookieToken) {
        return { rawToken: cookieToken, source: "cookie" };
    }
    return { rawToken: null, source: "missing" };
}

function readPreviewTokenFromUrl(url: URL): string | null {
    return readString(url.searchParams.get("previewToken"));
}

function readHostHeader(headers: Record<string, unknown> | undefined): string | null {
    return readLocalServiceRequestHostname(headers);
}

type PreviewHttpRouteTarget = Readonly<{
    previewId: string;
    preview: LocalServicePreviewResourceV1;
    path: string;
    search: string;
    tokenMaterial: PreviewTokenMaterial;
    exchangeCookiePath: string;
    exchangeRedirectLocation: string;
}>;

function resolvePreviewHttpRouteTarget(
    request: RouteRequest,
    options: RegisterLocalServicePreviewRoutesOptions,
): PreviewHttpRouteTarget | Readonly<{ errorStatusCode: number; error: string; reasonCode: string }> {
    const path = readLocalServiceRequestPath(request.params?.["*"]);
    const search = serializeQuery(request.query);
    const tokenMaterial = readPreviewTokenMaterial(request);
    const previewId = readPreviewId(request);
    if (previewId) {
        return { errorStatusCode: 404, error: "preview_not_found", reasonCode: "host_origin_unavailable" };
    }

    const hostname = readHostHeader(request.headers);
    const hostPreview = hostname ? options.resolvePreviewByHost?.(hostname) : null;
    if (!hostPreview) {
        return { errorStatusCode: 404, error: "preview_not_found", reasonCode: "preview_not_found" };
    }
    return {
        previewId: hostPreview.previewId,
        preview: hostPreview,
        path,
        search,
        tokenMaterial,
        exchangeCookiePath: "/",
        exchangeRedirectLocation: `${path}${search}`,
    };
}

function isPreviewHttpRouteError(
    target: PreviewHttpRouteTarget | Readonly<{ errorStatusCode: number; error: string; reasonCode: string }>,
): target is Readonly<{ errorStatusCode: number; error: string; reasonCode: string }> {
    return "errorStatusCode" in target;
}

function redirectPreviewTokenExchange(request: RouteRequest, reply: RouteReply, target: PreviewHttpRouteTarget, rawToken: string, externalProtocol: 'http' | 'https' | undefined): void {
    reply
        .code?.(303)
        .header?.("Set-Cookie", scopedLocalServiceViewerTokenCookie({
            name: 'happier_preview_token',
            path: target.exchangeCookiePath,
            value: rawToken,
            request,
            externalProtocol,
        }))
        .header?.("Location", target.exchangeRedirectLocation)
        .send?.();
}

type PreviewUpgradeRoute = Readonly<{
    previewId: string;
    preview?: LocalServicePreviewResourceV1;
    path: string;
    search: string;
    rawToken: string | null;
}>;

function serializeUrlSearchWithoutPreviewToken(url: URL): string {
    url.searchParams.delete("previewToken");
    const search = url.searchParams.toString();
    return search ? `?${search}` : "";
}

function requestHeadersToRecord(headers: Record<string, string | readonly string[] | undefined> | undefined): Record<string, unknown> {
    return Object.fromEntries(
        Object.entries(headers ?? {}).flatMap(([key, value]) => (
            typeof value === "string" || Array.isArray(value)
                ? [[key, value]]
                : typeof value === "undefined"
                    ? []
                    : [[key, String(value)]]
        )),
    );
}

function parseHostPreviewUpgradeRoute(
    request: UpgradeRequest,
    options: RegisterLocalServicePreviewRoutesOptions,
): PreviewUpgradeRoute | null {
    const url = upgradeUrl(request);
    const hostname = readHostHeader(requestHeadersToRecord(request.headers));
    const preview = hostname ? options.resolvePreviewByHost?.(hostname) : null;
    if (!url || !preview) return null;
    const rawToken = readPreviewTokenFromUrl(url) ?? readCookieToken(requestHeadersToRecord(request.headers));
    return {
        previewId: preview.previewId,
        preview,
        path: url.pathname || "/",
        search: serializeUrlSearchWithoutPreviewToken(url),
        rawToken,
    };
}

async function* bodyChunks(body: unknown): AsyncIterable<Uint8Array> {
    if (typeof body === "undefined" || body === null) return;
    if (typeof body === "string") {
        yield textEncoder.encode(body);
        return;
    }
    if (body instanceof Uint8Array) {
        yield body;
        return;
    }
    if (Symbol.asyncIterator in Object(body)) {
        for await (const chunk of body as AsyncIterable<Uint8Array>) {
            yield chunk;
        }
        return;
    }
    yield textEncoder.encode(JSON.stringify(body));
}

function createDownstreamAbortSignal(reply: RouteReply): AbortSignal | undefined {
    const raw = reply.raw;
    if (!isAbortableRouteReplyRaw(raw)) return undefined;
    const abortableRaw: AbortableRouteReplyRaw = raw;

    const controller = new AbortController();
    if (abortableRaw.destroyed && !abortableRaw.writableEnded) {
        controller.abort();
        return controller.signal;
    }

    let cleaned = false;
    function cleanup(): void {
        if (cleaned) return;
        cleaned = true;
        abortableRaw.off?.("close", abort);
        abortableRaw.off?.("error", abort);
        abortableRaw.removeListener?.("close", abort);
        abortableRaw.removeListener?.("error", abort);
    }
    function abort(): void {
        cleanup();
        if (!controller.signal.aborted) controller.abort();
    }

    abortableRaw.on("close", abort);
    abortableRaw.on("error", abort);
    return controller.signal;
}

function createPreviewHttpRequest(
    request: RouteRequest,
    target: PreviewHttpRouteTarget,
    configuredExternalProtocol: "http" | "https" | undefined,
    signal?: AbortSignal,
): LocalServicePreviewHttpRequest {
    return {
        method: request.method ?? "GET",
        path: target.path,
        search: target.search,
        headers: Object.fromEntries(
            Object.entries(request.headers ?? {}).flatMap(([key, value]) => (
                typeof value === "string" || Array.isArray(value)
                    ? [[key, value]]
                    : typeof value === "undefined"
                        ? []
                        : [[key, String(value)]]
            )),
        ),
        body: request.body === undefined ? undefined : bodyChunks(request.body),
        signal,
        externalProtocol: resolveLocalServiceExternalProtocol({
            requestIsSecure: request.protocol === "https",
            configured: configuredExternalProtocol,
        }),
    };
}

function resolveObservabilityAccountId(
    options: RegisterLocalServicePreviewRoutesOptions,
    previewId: string,
): string | undefined {
    const accountId = options.resolvePreviewAccountId?.(previewId);
    return typeof accountId === "string" && accountId.trim().length > 0 ? accountId.trim() : undefined;
}

async function sendUpgradeError(socket: UpgradeSocket, statusCode: number, statusMessage: string): Promise<void> {
    await writeLocalServicePreviewUpgradeError(socket, statusCode, statusMessage);
}

function upgradeUrl(request: UpgradeRequest): URL | null {
    try {
        const host = readString(request.headers?.host) ?? "localhost";
        return new URL(request.url ?? "", `http://${host}`);
    } catch {
        return null;
    }
}

function sendError(reply: RouteReply, statusCode: number, error: string, reasonCode: string): void {
    reply.code?.(statusCode).send?.({ error, reasonCode });
}

function sendMintRefusal(reply: RouteReply, reasonCode: string, fallback: 'registration' | 'transport'): void {
    const unauthorized = reasonCode === 'session_not_authorized';
    sendError(reply, unauthorized ? 403 : fallback === 'registration' ? 400 : 503,
        unauthorized ? 'preview_access_denied' : fallback === 'registration' ? 'invalid_preview_registration' : 'preview_transport_unavailable', reasonCode);
}

/** A data-plane refusal, readable by the pane's own state probe (see `cooperativeProbeRefusalHeaders`). */
function sendPreviewRefusal(request: RouteRequest, reply: RouteReply, statusCode: number, error: string, reasonCode: string): void {
    let response = reply.code?.(statusCode);
    for (const [name, value] of Object.entries(cooperativeProbeRefusalHeaders(serializeQuery(request.query), request.headers ?? {}) ?? {})) {
        response = response?.header?.(name, value);
    }
    if (statusCode === 404 && wantsLinkNotice(request)) {
        // An ended share's address belongs to nobody, so its guest arrives here.
        response?.header?.('Content-Type', 'text/html; charset=utf-8')?.header?.('Cache-Control', 'no-store')
            ?.send?.(renderPublicLinkNoticeHtml(LINK_ENDED_NOTICE));
        return;
    }
    response?.send?.({ error, reasonCode });
}

async function isSessionAuthorized(
    request: RouteRequest,
    options: RegisterLocalServicePreviewRoutesOptions,
    input: Readonly<{ sessionId: string; purpose: LocalServicePreviewSessionAccessPurpose }>,
): Promise<boolean> {
    const userId = readString(request.userId);
    if (!userId || !options.authorizeSessionAccess) {
        return false;
    }
    return await options.authorizeSessionAccess({
        userId,
        sessionId: input.sessionId,
        purpose: input.purpose,
        authentication: readSessionAccessAuthenticationFromRequest(request),
    });
}

async function isPreviewLifecycleAuthorized(
    request: RouteRequest,
    options: RegisterLocalServicePreviewRoutesOptions,
    preview: LocalServicePreviewResourceV1,
    purpose: LocalServicePreviewSessionAccessPurpose,
): Promise<boolean> {
    const userId = readString(request.userId);
    if (!userId) return false;
    if (preview.serviceTarget) return Boolean(await readLocalServicePreviewAdmission({ accountId: userId, resource: preview }));
    if (preview.owner.kind === 'user' && preview.owner.id !== userId) return false;
    if (preview.owner.kind === 'session' && preview.owner.id !== preview.sessionId) return false;
    if (purpose === 'proxy' && preview.sessionId !== undefined) {
        return isSessionAuthorized(request, options, { sessionId: preview.sessionId, purpose });
    }
    const registeredAccountId = options.resolvePreviewAccountId?.(preview.previewId);
    if (registeredAccountId && registeredAccountId !== userId) return false;
    if (purpose === 'register' && preview.inventoryEntryId && preview.sessionId !== undefined) {
        // The registration route admits this binding against the receiving Machine.
        return isSessionAuthorized(request, options, { sessionId: preview.sessionId, purpose });
    }
    if (await readMachineAvailabilityState({ machineId: preview.machineId, accountId: userId }) !== 'available') return false;
    return preview.sessionId === undefined || await isSessionAuthorized(request, options, {
        sessionId: preview.sessionId, purpose,
    });
}

export async function handleLocalServicePreviewHttpRequest(
    requestInput: unknown,
    replyInput: unknown,
    options: RegisterLocalServicePreviewRoutesOptions,
): Promise<unknown> {
    const request = requestInput as RouteRequest;
    const reply = replyInput as RouteReply;
    if (options.featureEnabled && !await options.featureEnabled(request)) {
        reply.code?.(404).send?.({ error: "not_found" });
        return undefined;
    }
    const target = resolvePreviewHttpRouteTarget(request, options);
    if (isPreviewHttpRouteError(target)) {
        sendPreviewRefusal(request, reply, target.errorStatusCode, target.error, target.reasonCode);
        return undefined;
    }

    if (target.tokenMaterial.source === "query" && target.tokenMaterial.rawToken) {
        const exchanged = options.exchangeAccessToken?.({
            previewId: target.previewId,
            rawToken: target.tokenMaterial.rawToken,
            sessionId: target.preview.sessionId,
            machineId: target.preview.machineId,
        }) ?? { ok: false as const, reasonCode: "preview_token_exchange_unavailable" };
        if (!exchanged.ok) {
            // A reload can still carry the already-consumed admission URL. A valid cookie for
            // this exact registration may remove it without reissuing the cookie.
            const cookieToken = readCookieToken(request.headers);
            if (cookieToken && options.validateAccess({
                previewId: target.previewId, rawToken: cookieToken,
                sessionId: target.preview.sessionId, machineId: target.preview.machineId,
            }).ok) {
                reply.code?.(303).header?.('Location', target.exchangeRedirectLocation).send?.();
                return undefined;
            }
            sendPreviewRefusal(request, reply, 401, "preview_access_denied", exchanged.reasonCode);
            return undefined;
        }
        redirectPreviewTokenExchange(request, reply, target, exchanged.rawToken, options.externalProtocol);
        return undefined;
    }

    const access = options.validateAccess({
        previewId: target.previewId,
        rawToken: target.tokenMaterial.rawToken,
        sessionId: target.preview.sessionId,
        machineId: target.preview.machineId,
    });
    if (!access.ok) {
        sendPreviewRefusal(request, reply, 401, "preview_access_denied", access.reasonCode);
        return undefined;
    }

    const proxyHttp = options.proxyHttp ?? proxyLocalServicePreviewHttpRequest;

    const registration = new AbortController();
    const releaseConnection = options.retainConnection?.(target.previewId, () => {
        registration.abort();
        reply.raw?.destroy?.();
    }, target.tokenMaterial.rawToken);
    if (registration.signal.aborted) { releaseConnection?.(); return undefined; }
    const downstream = createDownstreamAbortSignal(reply);
    const signal = downstream ? AbortSignal.any([registration.signal, downstream]) : registration.signal;
    return sendLocalServicePreviewHttpResponse(reply, async (response) => {
        try {
            return await proxyHttp({
                preview: target.preview,
                request: createPreviewHttpRequest(request, target, options.externalProtocol, signal),
                response,
                openTunnel: options.openTunnel,
                observability: options.observability,
                observabilityAccountId: resolveObservabilityAccountId(options, target.previewId),
            });
        } finally {
            releaseConnection?.();
        }
    });
}

async function handlePreviewWebSocketUpgrade(
    request: UpgradeRequest,
    socket: UpgradeSocket,
    head: Uint8Array,
    options: RegisterLocalServicePreviewRoutesOptions,
): Promise<void> {
    const url = upgradeUrl(request);
    if (!url) return;
    const hostRouteCandidate = parseHostPreviewUpgradeRoute(request, options);
    if (!hostRouteCandidate) {
        if (url.pathname.startsWith(PREVIEW_UPGRADE_ROUTE_PREFIX)) {
            claimHttpUpgrade(request);
            await sendUpgradeError(socket, 404, 'Not Found');
        }
        return;
    }
    claimHttpUpgrade(request);

    if (options.featureEnabled && !await options.featureEnabled(request)) {
        await sendUpgradeError(socket, 404, "Not Found");
        return;
    }

    const parsedRoute = hostRouteCandidate;
    if (!parsedRoute) {
        await sendUpgradeError(socket, 400, "Bad Request");
        return;
    }

    const preview = parsedRoute.preview ?? options.resolvePreview(parsedRoute.previewId);
    if (!preview) {
        await sendUpgradeError(socket, 404, "Not Found");
        return;
    }
    if (!isLocalServiceUpgradeOriginAdmitted(requestHeadersToRecord(request.headers))) {
        await sendUpgradeError(socket, 403, "Forbidden");
        return;
    }

    const access = options.validateAccess({
        previewId: parsedRoute.previewId,
        rawToken: parsedRoute.rawToken,
        sessionId: preview.sessionId,
        machineId: preview.machineId,
    });
    if (!access.ok) {
        await sendUpgradeError(socket, 401, "Unauthorized");
        return;
    }

    const proxyWebSocket = options.proxyWebSocket ?? proxyLocalServicePreviewWebSocketUpgrade;
    if (!options.openTunnel && !options.proxyWebSocket) {
        await sendUpgradeError(socket, 503, "Service Unavailable");
        return;
    }

    const registration = new AbortController();
    const releaseConnection = options.retainConnection?.(parsedRoute.previewId, () => {
        registration.abort();
        socket.destroy?.();
    }, parsedRoute.rawToken);
    if (registration.signal.aborted || socket.destroyed) { releaseConnection?.(); return; }
    try {
        await proxyWebSocket({
            preview,
            request: {
                path: parsedRoute.path,
                search: parsedRoute.search,
                headers: Object.fromEntries(
                    Object.entries(request.headers ?? {}).flatMap(([key, value]) => (
                        typeof value === "string" || Array.isArray(value)
                            ? [[key, value]]
                            : typeof value === "undefined"
                                ? []
                                : [[key, String(value)]]
                    )),
                ),
                rawHeaders: request.rawHeaders ?? [],
                externalProtocol: resolveLocalServiceExternalProtocol({
                    requestIsSecure: request.socket?.encrypted === true,
                    configured: options.externalProtocol,
                }),
                head,
                signal: registration.signal,
                client: createLocalServicePreviewUpgradeClient(socket),
            },
            openTunnel: options.openTunnel as OpenLocalServicePreviewTunnel,
            observability: options.observability,
            observabilityAccountId: resolveObservabilityAccountId(options, parsedRoute.previewId),
        });
    } catch {
        await sendUpgradeError(socket, 502, "Bad Gateway");
    } finally {
        releaseConnection?.();
    }
}

async function handleRegisterPreviewRequest(
    request: RouteRequest,
    reply: RouteReply,
    options: RegisterLocalServicePreviewRoutesOptions,
): Promise<void> {
    if (!options.registerPreview) {
        sendError(reply, 503, "preview_runtime_unavailable", "preview_runtime_unavailable");
        return;
    }

    const parsedResource = LocalServicePreviewResourceV1Schema.safeParse(request.body);
    if (!parsedResource.success) {
        sendError(reply, 400, "invalid_preview_registration", "invalid_preview_resource");
        return;
    }
    const userId = readString(request.userId);
    const mintAccess = (parsedResource.data.serviceTarget || parsedResource.data.inventoryEntryId) && userId ? options.retainMachineAccess({
        machineId: parsedResource.data.machineId,
        accountIds: [userId, parsedResource.data.owner.id],
    }) : undefined;
    try {
        const serviceAdmission = parsedResource.data.serviceTarget && userId
            ? await readLocalServicePreviewAdmission({ accountId: userId, resource: parsedResource.data }) : null;
        if (parsedResource.data.serviceTarget
            ? !serviceAdmission || !options.retainConnection || !options.unregisterPreview
            : !await isPreviewLifecycleAuthorized(request, options, parsedResource.data, 'register')) {
            sendError(reply, 403, "preview_access_denied", "session_not_authorized");
            return;
        }

        if (!userId) {
            sendError(reply, 403, "preview_access_denied", "session_not_authorized");
            return;
        }
        const inventoryAdmission = parsedResource.data.inventoryEntryId
            ? await readLocalServicePreviewAdmission({ accountId: userId, resource: parsedResource.data }) : null;
        if (parsedResource.data.inventoryEntryId && !inventoryAdmission) {
            sendError(reply, 403, "preview_access_denied", "service_unavailable");
            return;
        }

        const custodianAccountId = (serviceAdmission ?? inventoryAdmission)?.custodianAccountId;
        const previous = options.resolvePreview(parsedResource.data.previewId);
        const accountId = serviceAdmission && parsedResource.data.owner.kind === 'user' ? parsedResource.data.owner.id : userId;
        const result = options.registerPreview({
            resource: parsedResource.data,
            accountId,
            custodianAccountId,
            ...(serviceAdmission ? { viewerAccountId: userId } : {}),
            machineAccessSignal: mintAccess?.signal,
            nativeDirectSupported: options.resolveNativeDirectTarget
                ? Boolean(await options.resolveNativeDirectTarget({ accountId: custodianAccountId ?? userId, machineId: parsedResource.data.machineId })) : false,
        });
        if (!result.ok) {
            sendMintRefusal(reply, result.reasonCode, 'registration');
            return;
        }

        if (serviceAdmission && (!previous || !isDeepStrictEqual(localServicePreviewDirectBindingV1(previous), localServicePreviewDirectBindingV1(result.resource)))) {
            const lifetime = new AbortController();
            const binding = localServicePreviewDirectBindingV1(result.resource);
            const release = options.retainConnection?.(result.resource.previewId, () => lifetime.abort());
            const retire = () => {
                const current = options.resolvePreview(result.resource.previewId);
                if (!lifetime.signal.aborted && current && isDeepStrictEqual(localServicePreviewDirectBindingV1(current), binding)) {
                    options.unregisterPreview?.(current.previewId);
                }
            };
            void observeLocalServicePreviewRetirement({ admission: serviceAdmission, resource: result.resource, signal: lifetime.signal })
                .then(retired => { if (retired) retire(); }, () => {
                    // An observation failure cannot manufacture an ended Service.
                    // Access requests continue through current-Service admission.
                }).finally(() => release?.());
        }

        reply.code?.(201).send?.({
            resource: result.resource,
            accessUrl: result.accessUrl,
            expiresAt: result.expiresAt,
            ...(result.nativeDirect ? { nativeDirect: result.nativeDirect } : {}),
            ...(result.accessUnavailableReasonCode ? { accessUnavailableReasonCode: result.accessUnavailableReasonCode } : {}),
        });
    } finally { mintAccess?.release(); }
}

async function handleUnregisterPreviewRequest(
    request: RouteRequest,
    reply: RouteReply,
    options: RegisterLocalServicePreviewRoutesOptions,
): Promise<void> {
    const previewId = readPreviewId(request);
    if (!previewId) {
        sendError(reply, 400, "invalid_preview_request", "missing_preview_id");
        return;
    }
    if (!options.unregisterPreview) {
        sendError(reply, 503, "preview_runtime_unavailable", "preview_runtime_unavailable");
        return;
    }

    const preview = options.resolvePreview(previewId);
    if (!preview) {
        sendError(reply, 404, "preview_not_found", "preview_not_found");
        return;
    }
    if (!await isPreviewLifecycleAuthorized(request, options, preview, 'unregister')) {
        sendError(reply, 403, "preview_access_denied", "session_not_authorized");
        return;
    }

    const result = options.unregisterPreview(previewId);
    if (!result.ok) {
        sendError(reply, 404, "preview_not_found", result.reasonCode);
        return;
    }
    reply.send?.({ ok: true });
}

export function registerLocalServicePreviewRoutes(
    app: Fastify,
    options: RegisterLocalServicePreviewRoutesOptions,
): void {
    app.server?.on?.("upgrade", (request, socket, head) => (
        // Node ignores the listener's Promise; contain admission failures as well as forwarding.
        handlePreviewWebSocketUpgrade(request as UpgradeRequest, socket as UpgradeSocket, head, options)
            .catch(() => { (socket as UpgradeSocket).destroy?.(); })
    ));

    app.post(PREVIEW_REGISTRATION_ROUTE_PATH, {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        await handleRegisterPreviewRequest(request as RouteRequest, reply as RouteReply, options);
        return reply;
    });

    app.delete(PREVIEW_RESOURCE_ROUTE_PATH, {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        await handleUnregisterPreviewRequest(request as RouteRequest, reply as RouteReply, options);
        return reply;
    });

    app.post(`${PREVIEW_RESOURCE_ROUTE_PATH}/access`, { preHandler: app.authenticate }, async (rawRequest, rawReply) => {
        const request = rawRequest as RouteRequest;
        const reply = rawReply as RouteReply;
        const previewId = readPreviewId(request);
        const parsed = LocalServicePreviewAccessRequestV1Schema.safeParse(request.body);
        if (!previewId || !parsed.success) { sendError(reply, 400, 'invalid_preview_request', 'invalid_native_access_request'); return rawReply; }
        const resource = options.resolvePreview(previewId);
        if (!resource) { sendError(reply, 404, 'preview_not_found', 'preview_not_found'); return rawReply; }
        const actorAccountId = readString(request.userId);
        const sessionViewer = !resource.serviceTarget && resource.sessionId !== undefined && actorAccountId
            && options.resolvePreviewAccountId?.(previewId) !== actorAccountId
            ? { accountId: actorAccountId, sessionId: resource.sessionId } : null;
        const mintAccess = resource.serviceTarget && actorAccountId ? options.retainMachineAccess({
            machineId: resource.machineId, accountIds: [actorAccountId, resource.owner.id],
        }) : sessionViewer ? options.retainMachineAccess({
            machineId: resource.machineId, accountIds: [], sessionId: sessionViewer.sessionId,
        }) : undefined;
        const authentication = readSessionAccessAuthenticationFromRequest(request);
        const sessionViewerAdmission = sessionViewer ? { viewerStillAdmitted: async () => Boolean(
            await options.authorizeSessionAccess?.({ userId: sessionViewer.accountId, sessionId: sessionViewer.sessionId,
                purpose: 'proxy', authentication })) } : {};
        try {
            const serviceAdmission = resource.serviceTarget && actorAccountId
                ? await readLocalServicePreviewAdmission({ accountId: actorAccountId, resource }) : null;
            if (resource.serviceTarget ? !serviceAdmission : !await isPreviewLifecycleAuthorized(request, options, resource, 'proxy')) {
                sendError(reply, 403, 'preview_access_denied', 'session_not_authorized');
                return rawReply;
            }
            if (options.resolvePreview(previewId) !== resource) { sendError(reply, 404, 'preview_not_found', 'preview_not_found'); return rawReply; }
            const accountId = options.resolvePreviewAccountId?.(previewId);
            // Inventory registration already verified the daemon's exact binding. Data-plane requests
            // use that immutable occurrence and still go through Session access above.
            // The person whose Machine registered it opens their own server on any port.
            const admittedPreview = serviceAdmission || resource.inventoryEntryId || accountId && accountId === actorAccountId
                ? localServicePreviewDirectBindingV1(resource) : undefined;
            if (options.isPreviewPortAllowed?.(resource, admittedPreview) === false) return reply.code?.(403)
                .send?.(createLocalServicePreviewPortPolicyRefusal(resource.target.port));
            if ('kind' in parsed.data) {
                if (!accountId || !options.registerPreview) { sendError(reply, 503, 'preview_transport_unavailable', 'server_preview_unavailable'); return rawReply; }
                const admission = options.registerPreview({ resource, accountId,
                    ...(serviceAdmission ? { custodianAccountId: serviceAdmission.custodianAccountId } : {}),
                    machineAccessSignal: mintAccess?.signal,
                    ...sessionViewerAdmission,
                    ...((serviceAdmission || sessionViewer) && actorAccountId ? { viewerAccountId: actorAccountId } : {}) });
                if (!admission.ok) { sendMintRefusal(reply, admission.reasonCode, 'transport'); return rawReply; }
                if (!admission.accessUrl || admission.expiresAt === null) { sendError(reply, 503, 'preview_transport_unavailable', 'preview_private_route_unavailable'); return rawReply; }
                return reply.send?.(LocalServicePreviewServerAccessV1Schema.parse({
                    v: 1, kind: 'server_preview', previewId, machineId: resource.machineId,
                    accessUrl: admission.accessUrl, expiresAt: admission.expiresAt,
                }));
            }
            if (!accountId || !options.resolveNativeDirectTarget || !options.mintNativeDirectAccess
                || options.nativeDirectEnabled && !await options.nativeDirectEnabled(request)) { sendError(reply, 503, 'preview_transport_unavailable', 'native_preview_unavailable'); return rawReply; }
            const target = await options.resolveNativeDirectTarget({
                accountId: serviceAdmission?.custodianAccountId ?? options.resolvePreviewCustodianAccountId?.(previewId) ?? accountId, machineId: resource.machineId });
            if (!target) { sendError(reply, 503, 'preview_transport_unavailable', 'machine_iroh_endpoint_unavailable'); return rawReply; }
            // Revoke/replacement during the asynchronous target read cannot mint old authority.
            if (options.resolvePreview(previewId) !== resource) { sendError(reply, 404, 'preview_not_found', 'preview_not_found'); return rawReply; }
            const result = options.mintNativeDirectAccess({ previewId, request: parsed.data, target,
                machineAccessSignal: mintAccess?.signal,
                ...sessionViewerAdmission,
                ...((serviceAdmission || sessionViewer) && actorAccountId ? { actorAccountId } : {}) });
            if (!result.ok) { sendMintRefusal(reply, result.reasonCode, 'transport'); return rawReply; }
            reply.send?.(result.access);
        } finally { mintAccess?.release(); }
        return rawReply;
    });

    app.post(`${PREVIEW_RESOURCE_ROUTE_PATH}/native-registration`, { preHandler: app.authenticate }, async (rawRequest, rawReply) => {
        const request = rawRequest as RouteRequest;
        const reply = rawReply as RouteReply;
        const parsed = LocalServicePreviewNativeRegistrationRequestV1Schema.safeParse(request.body);
        const previewId = readPreviewId(request);
        if (!previewId || !parsed.success || parsed.data.previewId !== previewId) { sendError(reply, 400, 'invalid_preview_request', 'preview_registration_mismatch'); return rawReply; }
        const resource = options.resolvePreview(previewId);
        if (!resource) { sendError(reply, 404, 'preview_not_found', 'preview_not_found'); return rawReply; }
        // The Machine claims a grant for a guest's own program with its owner's sign-in; the guest was admitted when it was minted.
        const machineOwnerId = resource.inventoryEntryId ? options.resolvePreviewCustodianAccountId?.(previewId) : null;
        if (!(machineOwnerId && machineOwnerId === request.userId) && !await isPreviewLifecycleAuthorized(request, options, resource, 'register')) { sendError(reply, 403, 'preview_access_denied', 'session_not_authorized'); return rawReply; }
        const { grantId, ...binding } = parsed.data;
        const lease = options.openNativeRegistration?.(binding, grantId);
        if (!lease?.ok) { sendError(reply, 404, 'preview_not_found', lease?.reasonCode ?? 'preview_registration_unavailable'); return rawReply; }
        const raw = reply.raw;
        if (!raw?.writeHead || !raw.write || !raw.end) { lease.close(); sendError(reply, 503, 'preview_transport_unavailable', 'preview_registration_unavailable'); return rawReply; }
        let finished = false;
        const finish = () => {
            if (finished) return;
            finished = true;
            request.raw?.off('aborted', finish);
            lease.signal.removeEventListener('abort', finish);
            lease.close();
            raw.end?.();
        };
        raw.once?.('close', finish);
        request.raw?.once('aborted', finish);
        lease.signal.addEventListener('abort', finish, { once: true });
        reply.hijack?.();
        raw.writeHead(200, 'OK', { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
        raw.write(textEncoder.encode(`${JSON.stringify({ v: 1, kind: 'preview_registration_admitted', previewId })}\n`));
        if (lease.signal.aborted || request.raw?.aborted) finish();
    });

    app.register(async (dataPlane) => {
        // Data-plane bytes are owned by the upstream application. Control routes above retain
        // their normal JSON parser and API body contract through Fastify encapsulation.
        dataPlane.removeContentTypeParser(["application/json", "text/plain", "*"]);
        dataPlane.addContentTypeParser("*", (_request, payload, done) => done(null, payload));
        for (const method of LOCAL_SERVICE_APPLICATION_HTTP_METHODS) {
            const handler = async (request: unknown, reply: unknown) => {
                await handleLocalServicePreviewHttpRequest(request, reply, options);
            };
            if (method === "GET") {
                dataPlane.get(PREVIEW_ROUTE_PATH, { exposeHeadRoute: false }, handler);
                continue;
            }
            dataPlane[method.toLowerCase() as Lowercase<typeof method>](PREVIEW_ROUTE_PATH, handler);
        }
    });
    registerLocalServiceHostRoutes(app, options.hostOriginBaseDomain,
        (request, reply) => handleLocalServicePreviewHttpRequest(request, reply, options));
}
