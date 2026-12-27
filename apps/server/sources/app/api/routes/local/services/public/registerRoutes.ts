import type { DaemonLocalServicePublicPreviewCreateRequestV1, DaemonLocalServicePublicPreviewRevokeRequestV1, DaemonLocalServicePublicPreviewStatusRequestV1, LocalServicePublicExposureAudienceV1, LocalServicePublicExposureV1, LocalServicePublicPreviewSnapshotV1 } from '@happier-dev/protocol/local/services/public/v1';
import type { LocalServicePreviewResourceV1 } from '@happier-dev/protocol/local/services/preview/v1';
import { localServicePreviewDirectBindingV1 } from '@happier-dev/protocol/local/services/preview/v1';
import { LocalServiceTemporaryPreviewAdmissionV1Schema, type LocalServiceShareTemporaryProviderV1 } from '@happier-dev/protocol/local/services/public/v1';
import type { LocalServicePreviewRuntime } from '@/app/local/services/preview/runtime';
import { isDeepStrictEqual } from 'node:util';
import { DaemonLocalServicePublicPreviewCreateRequestV1Schema, DaemonLocalServicePublicPreviewRevokeRequestV1Schema, DaemonLocalServicePublicPreviewStatusRequestV1Schema, DaemonLocalServicePublicPreviewStatusResponseV1Schema, isLocalServicePublicPreviewCreateConfirmed, LocalServicePublicPreviewAdmissionResponseV1Schema, resolveLocalServicePublicPreviewCreateFailureV1 } from '@happier-dev/protocol/local/services/public/v1';
import { readSessionAccessAuthenticationFromRequest, type SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";

import {
    SESSION_RUNTIME_PUBLIC_AUTH_FORBIDDEN_ERROR,
} from "@/app/api/utils/apiTokenRouteAdmission";
import { readOptionalPublicAuthDisposition } from "@/app/api/utils/optionalPublicAuth";
import { LINK_ENDED_NOTICE, renderPublicLinkNoticeHtml, wantsLinkNotice } from "@/app/api/routes/share/publicShareViewerLanding";
import type { Fastify } from "@/app/api/types";
import {
    proxyLocalServicePreviewHttpRequest,
    type LocalServicePreviewHttpRequest,
    type LocalServicePreviewHttpResponseHeaders,
    type OpenLocalServicePreviewTunnel,
    type ProxyLocalServicePreviewHttpRequestResult,
} from "@/app/local/services/preview/httpAdapter";
import { sendLocalServicePreviewHttpResponse, type LocalServicePreviewHttpReply } from '../httpResponse';
import { readLocalServiceRequestTarget } from "@/app/local/services/preview/requestTarget";
import { scopedLocalServiceViewerTokenCookie } from '@/app/local/services/viewerCookie';
import { resolveLocalServiceTemporaryPreviewTtlMs } from '@/app/local/services/public/policy';
import { readLocalServicePublicStatus } from './status';
import { LOCAL_SERVICE_APPLICATION_HTTP_METHODS } from '../hostRoutes';
import { isLocalServiceHttpRequestOriginAdmitted, localServiceHostRedirectLocation, readLocalServiceRequestHostname, resolveLocalServiceExternalProtocol } from '@/app/local/services/preview/origin';
import { readLocalServicePublicClientKey } from "@/app/local/services/public/accessAuthorization";
import {
    createPublicExposureObservabilityEmitter,
    handleLocalServicePublicWebSocketUpgrade,
    type LocalServicePublicWebSocketUpgradeOptions,
} from "@/app/local/services/public/websocket";
import type {
    LocalServicePublicRuntime,
    LocalServicePublicRuntimeAccessResult,
    LocalServicePublicRuntimeAdmissionResult,
    LocalServicePublicExposureAdmission,
    LocalServicePublicRuntimeExchangeResult,
} from "@/app/local/services/public/runtime";
import { resolveLocalServicePublicHostBindingFailure } from "@/app/local/services/public/runtime";
import type { LocalServicePublicRelayOrigin, OpenLocalServicePublicRelayOrigin } from "@/app/local/services/public/quickTunnel";
import { readLocalServicePublicRelayRequest } from "@/app/local/services/public/relayIngress";
import {
    localServicePublicTokenCookiePath,
    readLocalServicePublicQueryToken,
    readLocalServicePublicTokenCookie,
    LOCAL_SERVICE_PUBLIC_TOKEN_COOKIE_NAME,
} from "@/app/local/services/public/accessToken";

export type RegisterLocalServicePublicRoutesOptions = Readonly<{
    retainMachineAccess: LocalServicePreviewRuntime['retainMachineAccess'];
    resolvePreview: (previewId: string) => LocalServicePreviewResourceV1 | null | undefined;
    resolveExposure?: (exposureId: string) => LocalServicePublicExposureV1 | null | undefined;
    resolveExposureByHost?: (hostname: string) => LocalServicePublicExposureV1 | null | undefined;
    /** The exposure owner's answer: is this account the Service link's creator or Service owner. */
    isServiceLinkPerson?: (exposureId: string, accountId: string) => boolean;
    authorizeServiceAccess?: (input: Readonly<{
        userId: string;
        preview: LocalServicePreviewResourceV1;
        authentication: SessionAccessAuthentication;
    }>) => boolean | Promise<boolean>;
    authorizeSessionAccess?: (input: Readonly<{
        userId: string;
        sessionId: string;
        purpose: "public_exposure" | "public_revoke" | "public_status";
        authentication: SessionAccessAuthentication;
    }>) => boolean | Promise<boolean>;
    getStatus?: (request: DaemonLocalServicePublicPreviewStatusRequestV1) => LocalServicePublicPreviewSnapshotV1;
    createExposure: LocalServicePublicRuntime["createExposure"];
    /**
     * A Home without a public address reaches its shares through one quick tunnel each. `use` is
     * the request Home's feature decision; `open` starts the tunnel for one share.
     */
    quickTunnel?: Readonly<{
        use: (request: object) => Promise<boolean>;
        /** The runtime's decision for a relayed share, made before its tunnel starts. */
        admit: LocalServicePublicRuntime["admitExposure"];
        release: LocalServicePublicRuntime["releaseExposureAdmission"];
        open: OpenLocalServicePublicRelayOrigin;
    }>;
    /** Share eligibility for a `people` audience, decided by the canonical resource-grant owner. */
    validateAudience?: (input: Readonly<{ actorAccountId: string; ownerAccountId: string; audience: LocalServicePublicExposureAudienceV1 }>) => Promise<boolean>;
    /** The Happier app origin serving the `people` landing, for the request's Home. */
    resolveLandingBaseUrl?: (request: object) => Promise<string | null>;
    admitViewer?: LocalServicePublicRuntime['admitViewer'];
    revokeExposure: LocalServicePublicRuntime['revokeExposure'];
    validateAccess: (input: Readonly<{
        exposureId: string;
        rawToken: string | null;
        clientKey: string;
    }>) => LocalServicePublicRuntimeAccessResult;
    exchangeAccessToken?: (input: Readonly<{
        exposureId: string;
        rawToken: string | null;
    }>) => LocalServicePublicRuntimeExchangeResult;
    dnsTlsValid?: boolean;
    openTunnel?: OpenLocalServicePreviewTunnel;
    /** The request is the one being served, so the decision reads that request's Home configuration. */
    featureEnabled?: (request: object) => boolean | Promise<boolean>;
    temporaryAdmission?: (request: object, provider: LocalServiceShareTemporaryProviderV1) =>
        { maxTtlMs?: number } | null | Promise<{ maxTtlMs?: number } | null>;
    observability?: LocalServicePublicWebSocketUpgradeOptions["observability"];
    proxyHttp?: (input: Parameters<typeof proxyLocalServicePreviewHttpRequest>[0]) => Promise<ProxyLocalServicePreviewHttpRequestResult>;
    proxyWebSocket?: LocalServicePublicWebSocketUpgradeOptions["proxyWebSocket"];
    trustProxy?: LocalServicePublicWebSocketUpgradeOptions["trustProxy"];
    externalProtocol?: LocalServicePublicWebSocketUpgradeOptions["externalProtocol"];
    retainConnection?: LocalServicePublicWebSocketUpgradeOptions["retainConnection"];
}>;

type RouteRequest = Readonly<{
    /** The Node request, which carries a relayed share's ingress facts. */
    raw?: import('node:http').IncomingMessage;
    method?: string;
    protocol?: string;
    ip?: string;
    socket?: Readonly<{ remoteAddress?: string }>;
    params?: Record<string, unknown>;
    query?: Record<string, unknown>;
    headers?: Record<string, unknown>;
    body?: unknown;
    userId?: string;
    authAuthority?: "present_user" | "account_automation";
    authTokenKind?: import("@happier-dev/protocol/auth/authToken").AuthTokenKind;
    sessionRuntimePrincipal?: SessionAccessAuthentication["sessionRuntimePrincipal"];
    authTokenAuthenticationEvidence?: readonly import("@happier-dev/protocol").AuthTokenAuthenticationEvidenceV1[];
}>;

type RouteReply = LocalServicePreviewHttpReply;

const PUBLIC_CONTROL_ROUTE_PATH = "/v1/local-services/public";
const PUBLIC_STATUS_ROUTE_PATH = "/v1/local-services/public/status";
const PUBLIC_RESOURCE_ROUTE_PATH = "/v1/local-services/public/:exposureId";
const PUBLIC_PROXY_ROUTE_PATH = "/v1/local-services/public/:exposureId/*";
// Outside the exposure's path namespace so it never shadows an application path.
const PUBLIC_ADMISSION_ROUTE_PATH = "/v1/local-services/public-admission/:exposureId";
const PUBLIC_RESPONSE_REFERRER_POLICY_HEADER = "Referrer-Policy";
const PUBLIC_RESPONSE_REFERRER_POLICY_VALUE = "no-referrer";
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

function readNumber(value: unknown): number | null {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim().length > 0) {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
}

function readBodyObject(body: unknown): Record<string, unknown> {
    return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
}

function readExposureId(request: RouteRequest): string | null {
    return readString(request.params?.exposureId);
}

function previewMatchesCreateRequest(
    preview: LocalServicePreviewResourceV1,
    request: DaemonLocalServicePublicPreviewCreateRequestV1,
): boolean {
    return preview.previewId === request.previewId
        && preview.machineId === request.machineId
        && preview.sessionId === request.sessionId
        && isDeepStrictEqual(preview.serviceTarget, request.serviceTarget);
}

function exposureMatchesRevokeRequest(
    exposure: LocalServicePublicExposureV1,
    request: DaemonLocalServicePublicPreviewRevokeRequestV1,
): boolean {
    return exposure.exposureId === request.exposureId
        && exposure.previewId === request.previewId
        && exposure.machineId === request.machineId
        && exposure.sessionId === request.sessionId
        && isDeepStrictEqual(exposure.serviceTarget, request.serviceTarget);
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

function withPublicResponsePrivacyHeaders(
    headers: LocalServicePreviewHttpResponseHeaders,
): LocalServicePreviewHttpResponseHeaders {
    const next: Record<string, string | readonly string[]> = {};
    for (const [name, value] of Object.entries(headers)) {
        if (name.toLowerCase() === "referrer-policy") continue;
        next[name] = value;
    }
    next[PUBLIC_RESPONSE_REFERRER_POLICY_HEADER] = PUBLIC_RESPONSE_REFERRER_POLICY_VALUE;
    return next;
}

function applyPublicResponsePrivacyHeaders(reply: RouteReply): void {
    reply.header?.(PUBLIC_RESPONSE_REFERRER_POLICY_HEADER, PUBLIC_RESPONSE_REFERRER_POLICY_VALUE);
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

function createPublicHttpRequest(
    request: RouteRequest,
    target: Readonly<{ path: string; search: string }>,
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
        body: bodyChunks(request.body),
        signal,
        externalProtocol: resolveLocalServiceExternalProtocol({
            // The quick tunnel serves its host over https.
            requestIsSecure: request.protocol === "https" || Boolean(readLocalServicePublicRelayRequest(request.raw)),
            configured: configuredExternalProtocol,
        }),
    };
}

function sendError(reply: RouteReply, statusCode: number, error: string, reasonCode: string): void {
    applyPublicResponsePrivacyHeaders(reply);
    reply.code?.(statusCode).send?.({ error, reasonCode });
}

function sendNotFound(reply: RouteReply): void {
    applyPublicResponsePrivacyHeaders(reply);
    reply.code?.(404).send?.({ error: "not_found" });
}

const GUEST_NOTICES = {
    ended: LINK_ENDED_NOTICE,
    notOpened: { title: "Open this page from its link", body: "This page only opens from the link you were sent. Open that link again, or ask for a new one." },
    limited: { title: "Too many requests", body: "Wait a minute, then load the page again." },
    unavailable: { title: "This page can't open right now", body: "Try again later. If it still doesn't open, tell the person who shared it." },
} as const;

/** What the guest can repair by opening their link again. */
const REOPEN_LINK_REASONS: readonly string[] = ["admission_required", "public_token_missing", "public_token_mismatch",
    "missing_exposure_id", "exposure_binding_mismatch"];

/** A guest's browser gets a readable page; every other request keeps the machine-readable refusal. */
function refuseGuest(request: RouteRequest, reply: RouteReply, statusCode: 400 | 403 | 404, reasonCode: string): void {
    if (wantsLinkNotice(request)) {
        applyPublicResponsePrivacyHeaders(reply);
        reply.header?.("Content-Type", "text/html; charset=utf-8");
        reply.header?.("Cache-Control", "no-store");
        const notice = statusCode === 404 ? "ended" : reasonCode === "rate_limited" ? "limited"
            : REOPEN_LINK_REASONS.includes(reasonCode) ? "notOpened" : "unavailable";
        reply.code?.(statusCode).send?.(renderPublicLinkNoticeHtml(GUEST_NOTICES[notice]));
        return;
    }
    if (statusCode === 404) sendNotFound(reply);
    else sendError(reply, statusCode, statusCode === 400 ? "invalid_public_preview_request" : "public_preview_access_denied", reasonCode);
}

function sendFeatureDisabled(reply: RouteReply): void {
    const refusal = resolveLocalServicePublicPreviewCreateFailureV1('public_preview_disabled');
    sendError(reply, refusal.statusCode, refusal.error, refusal.reasonCode);
}

function publicRedirectLocation(input: Readonly<{
    exposureId: string;
    path: string;
    search: string;
}>): string {
    // `path` always starts with "/": the root lands on `<exposure>/`, so the page's relative
    // links resolve inside the exposure instead of beside it.
    return `${localServicePublicTokenCookiePath(input.exposureId)}${input.path}${input.search}`;
}

function redirectPublicTokenExchange(
    request: RouteRequest,
    reply: RouteReply,
    input: Readonly<{
        exposureId: string;
        path: string;
        search: string;
        rawToken: string;
        hostExposure?: LocalServicePublicExposureV1 | null;
        hostPath?: boolean;
    }>,
    externalProtocol: 'http' | 'https' | undefined,
): void {
    applyPublicResponsePrivacyHeaders(reply);
    reply
        .code?.(303)
        .header?.("Set-Cookie", scopedLocalServiceViewerTokenCookie({
            name: LOCAL_SERVICE_PUBLIC_TOKEN_COOKIE_NAME,
            path: localServicePublicTokenCookiePath(input.exposureId, input.hostExposure),
            value: input.rawToken,
            request,
            externalProtocol,
        }))
        .header?.("Location", input.hostPath
            ? localServiceHostRedirectLocation(`${input.path}${input.search}`, request, externalProtocol)
            : publicRedirectLocation(input))
        .send?.();
}

async function isPublicPreviewFeatureEnabled(options: RegisterLocalServicePublicRoutesOptions, request: object): Promise<boolean> {
    if (!options.featureEnabled) return true;
    try {
        return await options.featureEnabled(request) === true;
    } catch {
        return false;
    }
}

async function isSessionAuthorized(
    request: RouteRequest,
    options: RegisterLocalServicePublicRoutesOptions,
    input: Readonly<{
        sessionId: string;
        machineId: string;
        purpose: "public_exposure" | "public_revoke" | "public_status";
    }>,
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

async function isPreviewAuthorized(
    request: RouteRequest,
    options: RegisterLocalServicePublicRoutesOptions,
    preview: LocalServicePreviewResourceV1,
    purpose: 'public_exposure' | 'public_revoke' | 'public_status',
): Promise<boolean> {
    if (preview.serviceTarget) {
        const userId = readString(request.userId);
        if (!userId || !options.authorizeServiceAccess) return false;
        try {
            return await options.authorizeServiceAccess({ userId, preview, authentication: readSessionAccessAuthenticationFromRequest(request) }) === true;
        } catch { return false; }
    }
    return Boolean(preview.sessionId && await isSessionAuthorized(request, options, {
        sessionId: preview.sessionId, machineId: preview.machineId, purpose,
    }));
}

async function handleGetStatus(
    request: RouteRequest,
    reply: RouteReply,
    options: RegisterLocalServicePublicRoutesOptions,
): Promise<void> {
    if (!await isPublicPreviewFeatureEnabled(options, request)) {
        sendFeatureDisabled(reply);
        return;
    }
    if (!options.getStatus) {
        sendError(reply, 503, "public_preview_status_unavailable", "public_status_unavailable");
        return;
    }

    const parsed = DaemonLocalServicePublicPreviewStatusRequestV1Schema.safeParse(readBodyObject(request.body));
    if (!parsed.success) {
        sendError(reply, 400, "invalid_public_preview_status_request", "invalid_request");
        return;
    }

    const statusRequest = parsed.data;
    const result = await readLocalServicePublicStatus({
        request: statusRequest, userId: request.userId, getStatus: options.getStatus,
        resolvePreview: options.resolvePreview,
        authorizePreview: preview => isPreviewAuthorized(request, options, preview, 'public_status'),
        authorizeSession: sessionId => isSessionAuthorized(request, options, {
            sessionId, machineId: statusRequest.machineId, purpose: 'public_status',
        }),
        isServiceLinkPerson: exposureId => {
            const userId = readString(request.userId);
            return Boolean(userId && options.isServiceLinkPerson?.(exposureId, userId));
        },
    });
    if (!result.ok) {
        sendError(reply, result.statusCode, result.error, result.reasonCode);
        return;
    }
    reply.send?.(DaemonLocalServicePublicPreviewStatusResponseV1Schema.parse({
        protocolVersion: 1,
        snapshot: result.snapshot,
    }));
}

async function handleCreateExposure(
    request: RouteRequest,
    reply: RouteReply,
    options: RegisterLocalServicePublicRoutesOptions,
): Promise<void> {
    const parsed = DaemonLocalServicePublicPreviewCreateRequestV1Schema.safeParse(request.body);
    const temporaryProvider = parsed.success ? parsed.data.temporaryProvider : undefined;
    const temporary = temporaryProvider ? await options.temporaryAdmission?.(request, temporaryProvider) : undefined;
    if (temporaryProvider ? !temporary : !await isPublicPreviewFeatureEnabled(options, request)) {
        sendFeatureDisabled(reply);
        return;
    }

    if (!parsed.success) {
        sendError(reply, 400, "invalid_public_preview_request", "invalid_request");
        return;
    }

    const { data: createRequest } = parsed;
    if (!isLocalServicePublicPreviewCreateConfirmed(createRequest)) {
        sendError(reply, 403, "public_preview_denied", "confirmation_required");
        return;
    }
    const preview = options.resolvePreview(createRequest.previewId);
    if (!preview) {
        sendError(reply, 404, "preview_not_found", "preview_not_found");
        return;
    }
    if (!previewMatchesCreateRequest(preview, createRequest)) {
        sendError(reply, 403, "public_preview_denied", "preview_binding_mismatch");
        return;
    }
    const actorId = readString(request.userId);
    const mintAccess = preview.serviceTarget && actorId ? options.retainMachineAccess({
        machineId: preview.machineId, accountIds: [actorId, preview.owner.id],
    }) : undefined;
    let admission: LocalServicePublicExposureAdmission | undefined;
    try {
        if (!await isPreviewAuthorized(request, options, preview, 'public_exposure')) {
            sendError(reply, 403, "public_preview_denied", "session_not_authorized");
            return;
        }

        if (temporary) {
            const binding = localServicePreviewDirectBindingV1(preview);
            const current = options.resolvePreview(binding.previewId);
            if (!current || mintAccess?.signal.aborted || !isDeepStrictEqual(localServicePreviewDirectBindingV1(current), binding)) {
                sendError(reply, 403, 'public_preview_denied', 'preview_binding_mismatch');
                return;
            }
            reply.code?.(200).send?.(LocalServiceTemporaryPreviewAdmissionV1Schema.parse({
                binding,
                ttlMs: resolveLocalServiceTemporaryPreviewTtlMs(createRequest.ttlMs, temporary.maxTtlMs),
            }));
            return;
        }

        const audience = createRequest.mode === 'people' ? createRequest.audience : undefined;
        if (audience && !(actorId && options.validateAudience
            && await options.validateAudience({ actorAccountId: actorId, ownerAccountId: actorId, audience }).catch(() => false))) {
            const failure = resolveLocalServicePublicPreviewCreateFailureV1('audience_not_eligible');
            sendError(reply, failure.statusCode, failure.error, failure.reasonCode);
            return;
        }
        const landingBaseUrl = createRequest.mode === 'people'
            ? await options.resolveLandingBaseUrl?.(request).catch(() => null) ?? undefined : undefined;

        const shareInput = {
            requestedMode: createRequest.mode,
            requestedTtlMs: createRequest.ttlMs,
            actorId: actorId ?? "unknown",
            sessionAuthorized: true,
            dnsTlsValid: options.dnsTlsValid === true,
            rateLimitProfileId: createRequest.rateLimitProfileId ?? "default",
            machineAccessSignal: mintAccess?.signal,
            ...(audience ? { audience } : {}),
            ...(landingBaseUrl ? { landingBaseUrl } : {}),
        };
        let relayed: Readonly<{ relay: LocalServicePublicRelayOrigin; admission: LocalServicePublicExposureAdmission }> | undefined;
        if (options.quickTunnel && await options.quickTunnel.use(request).catch(() => false)) {
            // A share the policy refuses never starts a tunnel.
            const admitted = options.quickTunnel.admit({ preview, ...shareInput });
            if (!admitted.ok) {
                const failure = resolveLocalServicePublicPreviewCreateFailureV1(admitted.reasonCode);
                sendError(reply, failure.statusCode, failure.error, failure.reasonCode);
                return;
            }
            admission = admitted.admission;
            const downstream = createDownstreamAbortSignal(reply);
            const opened = await options.quickTunnel.open(downstream);
            if (!opened.ok) {
                const failure = resolveLocalServicePublicPreviewCreateFailureV1(opened.reasonCode);
                sendError(reply, failure.statusCode, failure.error, failure.reasonCode);
                return;
            }
            if (downstream?.aborted) {
                opened.relay.close();
                return;
            }
            relayed = { relay: opened.relay, admission };
        }

        const currentPreview = options.resolvePreview(createRequest.previewId);
        if (!currentPreview || !previewMatchesCreateRequest(currentPreview, createRequest)) {
            relayed?.relay.close();
            sendError(reply, 403, 'public_preview_denied', 'preview_binding_mismatch');
            return;
        }

        const result = options.createExposure({ preview: currentPreview, ...shareInput, ...relayed });
        if (!result.ok) {
            const failure = resolveLocalServicePublicPreviewCreateFailureV1(result.reasonCode);
            sendError(reply, failure.statusCode, failure.error, failure.reasonCode);
            return;
        }

        reply.code?.(201).send?.({ exposure: result.exposure,
            ...(options.getStatus ? { snapshot: options.getStatus({
                machineId: createRequest.machineId,
                sessionId: createRequest.sessionId,
                previewId: createRequest.previewId,
                ...(createRequest.serviceTarget ? { serviceTarget: createRequest.serviceTarget } : {}),
            }) } : {}),
        });
    } finally {
        if (admission) options.quickTunnel?.release(admission);
        mintAccess?.release();
    }
}

async function handleRevokeExposure(
    request: RouteRequest,
    reply: RouteReply,
    options: RegisterLocalServicePublicRoutesOptions,
): Promise<void> {
    if (!await isPublicPreviewFeatureEnabled(options, request)) {
        sendFeatureDisabled(reply);
        return;
    }

    const exposureId = readExposureId(request);
    if (!exposureId) {
        sendError(reply, 400, "invalid_public_preview_request", "missing_exposure_id");
        return;
    }
    const parsed = DaemonLocalServicePublicPreviewRevokeRequestV1Schema.safeParse(request.body);
    if (!parsed.success || parsed.data.exposureId !== exposureId) {
        sendError(reply, 400, "invalid_public_preview_request", "invalid_request");
        return;
    }

    const { data: revokeRequest } = parsed;
    const exposure = options.resolveExposure?.(revokeRequest.exposureId);
    if (!exposure) {
        sendError(reply, 404, "public_preview_not_found", "exposure_not_found");
        return;
    }
    if (!exposureMatchesRevokeRequest(exposure, revokeRequest)) {
        sendError(reply, 403, "public_preview_denied", "exposure_binding_mismatch");
        return;
    }
    const preview = options.resolvePreview(exposure.previewId);
    const actorId = readString(request.userId);
    if (!(exposure.serviceTarget
        ? preview && preview.machineId === exposure.machineId && isDeepStrictEqual(preview.serviceTarget, exposure.serviceTarget)
            && await isPreviewAuthorized(request, options, preview, 'public_revoke')
            // A stopped or ended Service admits no one; its own people settle the unreachable link.
            || Boolean(actorId && options.isServiceLinkPerson?.(exposure.exposureId, actorId))
        : exposure.sessionId && await isSessionAuthorized(request, options, {
            sessionId: exposure.sessionId, machineId: exposure.machineId, purpose: 'public_revoke',
        }))) {
        sendError(reply, 403, "public_preview_denied", "session_not_authorized");
        return;
    }

    const result = options.revokeExposure(revokeRequest.exposureId, { actorId: actorId ?? "unknown" });
    if (!result.ok) {
        if (result.reasonCode === "exposure_not_found") {
            sendError(reply, 404, "public_preview_not_found", result.reasonCode);
        } else {
            const failure = resolveLocalServicePublicPreviewCreateFailureV1(result.reasonCode);
            sendError(reply, failure.statusCode, failure.error, failure.reasonCode);
        }
        return;
    }
    const snapshot = options.getStatus?.(revokeRequest);
    // Older daemons consume the withdrawn exposure in the mutation response as confirmation.
    // Ordinary status reads only the live inventory.
    reply.send?.({ ok: true, ...(snapshot ? { snapshot: { ...snapshot, exposures: [result.exposure] } } : {}) });
}

/** A signed-in viewer asks for a one-use admission URL; the runtime decides once. */
async function handleAdmitViewer(
    request: RouteRequest,
    reply: RouteReply,
    options: RegisterLocalServicePublicRoutesOptions,
): Promise<void> {
    if (!await isPublicPreviewFeatureEnabled(options, request)) {
        sendFeatureDisabled(reply);
        return;
    }
    const exposureId = readExposureId(request);
    const viewerAccountId = readString(request.userId);
    if (!exposureId || !viewerAccountId) {
        sendError(reply, 400, "invalid_public_preview_request", "missing_exposure_id");
        return;
    }
    const result = await options.admitViewer?.({ exposureId, viewerAccountId,
        authentication: readSessionAccessAuthenticationFromRequest(request) })
        ?? { ok: false as const, reasonCode: "service_unavailable" as const };
    applyPublicResponsePrivacyHeaders(reply);
    reply.header?.("Cache-Control", "no-store");
    if (!result.ok) {
        const statusCode = result.reasonCode === "exposure_not_found" ? 404
            : result.reasonCode === "service_unavailable" || result.reasonCode === "audit_sink_unavailable" ? 503 : 403;
        reply.code?.(statusCode).send?.({ error: "public_preview_admission_denied", reasonCode: result.reasonCode,
            ...(result.signInTeamId ? { signInTeamId: result.signInTeamId } : {}) });
        return;
    }
    reply.send?.(LocalServicePublicPreviewAdmissionResponseV1Schema.parse({
        protocolVersion: 1, admissionUrl: result.admissionUrl, expiresAt: result.expiresAt,
    }));
}

export async function handleLocalServicePublicHttpRequest(
    requestInput: unknown,
    replyInput: unknown,
    options: RegisterLocalServicePublicRoutesOptions,
): Promise<unknown> {
    const request = requestInput as RouteRequest;
    const reply = replyInput as RouteReply;
    if (!await isPublicPreviewFeatureEnabled(options, request)) {
        refuseGuest(request, reply, 404, "not_found");
        return undefined;
    }
    const hostname = readLocalServiceRequestHostname(request.headers);
    const hostExposure = hostname ? options.resolveExposureByHost?.(hostname) : null;
    const pathExposureId = readExposureId(request);
    const exposureId = pathExposureId ?? hostExposure?.exposureId;
    if (!exposureId) {
        refuseGuest(request, reply, 400, "missing_exposure_id");
        return undefined;
    }
    if (options.resolveExposureByHost && pathExposureId) {
        const failure = resolveLocalServicePublicHostBindingFailure(pathExposureId, hostExposure, options.resolveExposure);
        if (failure === 'exposure_not_found') {
            refuseGuest(request, reply, 404, failure);
            return undefined;
        }
        if (failure) {
            refuseGuest(request, reply, 403, failure);
            return undefined;
        }
    }

    const bearerAuth = await readOptionalPublicAuthDisposition(request.headers?.authorization);
    if (bearerAuth.status === "session_runtime_forbidden") {
        sendError(reply, 403, "public_preview_access_denied", SESSION_RUNTIME_PUBLIC_AUTH_FORBIDDEN_ERROR);
        return undefined;
    }
    const queryToken = readLocalServicePublicQueryToken(request.query);
    const target = readLocalServiceRequestTarget(request.raw?.url, "publicToken", pathExposureId ? "matched" : undefined);
    if (queryToken) {
        const exchanged = options.exchangeAccessToken?.({
            exposureId,
            rawToken: queryToken,
        }) ?? { ok: false as const, reasonCode: "public_token_exchange_unavailable" };
        if (!exchanged.ok) {
            refuseGuest(request, reply, exchanged.reasonCode === "exposure_not_found" ? 404 : 403, exchanged.reasonCode);
            return undefined;
        }
        redirectPublicTokenExchange(request, reply, {
            exposureId,
            ...target,
            rawToken: exchanged.rawToken,
            hostExposure,
            // A share's relay prefixes its routes itself; the browser only ever sees the tunnel host's paths.
            hostPath: !pathExposureId || readLocalServicePublicRelayRequest(request.raw) !== null,
        }, options.externalProtocol);
        return undefined;
    }

    // The isolated cookie carries the secret link or the people admission. S-5: bucket the
    // rate limiter per client, not per exposure.
    const access = options.validateAccess({
        exposureId,
        rawToken: readLocalServicePublicTokenCookie(request.headers),
        clientKey: readLocalServicePublicClientKey([request.ip, request.socket?.remoteAddress]),
    });
    if (!access.ok) {
        refuseGuest(request, reply, access.reasonCode === "exposure_not_found" ? 404 : 403, access.reasonCode);
        return undefined;
    }
    if (!isLocalServiceHttpRequestOriginAdmitted(request.method, request.headers)) {
        refuseGuest(request, reply, 403, "cross_origin_request");
        return undefined;
    }

    const proxyHttp = options.proxyHttp ?? proxyLocalServicePreviewHttpRequest;

    const registration = new AbortController();
    const releaseConnection = options.retainConnection?.(exposureId, () => {
        registration.abort();
        reply.raw?.destroy?.();
    });
    if (registration.signal.aborted) { releaseConnection?.(); return undefined; }
    const downstream = createDownstreamAbortSignal(reply);
    const signal = downstream ? AbortSignal.any([registration.signal, downstream]) : registration.signal;
    return sendLocalServicePreviewHttpResponse(reply, async (response) => {
        try {
            return await proxyHttp({
                preview: access.preview,
                request: createPublicHttpRequest(request, target, options.externalProtocol, signal),
                response,
                openTunnel: options.openTunnel,
                observability: createPublicExposureObservabilityEmitter(options.observability, exposureId),
            });
        } finally {
            releaseConnection?.();
        }
    }, withPublicResponsePrivacyHeaders);
}

export function registerLocalServicePublicRoutes(
    app: Fastify,
    options: RegisterLocalServicePublicRoutesOptions,
    controlApp: Fastify = app,
    createApp: Fastify = controlApp,
): void {
    // Node ignores the listener's Promise; contain admission failures as well as forwarding.
    // Returning the contained Promise still lets registration callers await completion.
    app.server?.on?.("upgrade", (request, socket, head) => (
        handleLocalServicePublicWebSocketUpgrade(request, socket, head, options)
            .catch(() => { socket.destroy?.(); })
    ));

    createApp.post(PUBLIC_CONTROL_ROUTE_PATH, {
        preHandler: app.authenticate,
        config: {
            restrictedCredentialBinding: {
                scope: "session",
                session: "body.sessionId",
                machine: "body.machineId",
            },
        },
    }, async (request, reply) => {
        await handleCreateExposure(request as RouteRequest, reply as RouteReply, options);
        return reply;
    });

    controlApp.post(PUBLIC_ADMISSION_ROUTE_PATH, { preHandler: app.authenticate }, async (request, reply) => {
        await handleAdmitViewer(request as RouteRequest, reply as RouteReply, options);
        return reply;
    });

    controlApp.post(PUBLIC_STATUS_ROUTE_PATH, {
        preHandler: app.authenticate,
        config: {
            restrictedCredentialBinding: {
                scope: "session",
                session: "body.sessionId",
                machine: "body.machineId",
            },
        },
    }, async (request, reply) => {
        await handleGetStatus(request as RouteRequest, reply as RouteReply, options);
        // Handlers send through `reply`; resolving undefined while streamed compression is
        // still pending makes Fastify send a second, empty body.
        return reply;
    });

    controlApp.delete(PUBLIC_RESOURCE_ROUTE_PATH, {
        preHandler: app.authenticate,
        config: {
            restrictedCredentialBinding: {
                scope: "session",
                session: "body.sessionId",
                machine: "body.machineId",
            },
        },
    }, async (request, reply) => {
        await handleRevokeExposure(request as RouteRequest, reply as RouteReply, options);
        return reply;
    });

    app.register(async (dataPlane) => {
        // Only application traffic bypasses API parsing; exposure control requests above
        // keep Fastify's JSON parser in their parent scope.
        dataPlane.removeContentTypeParser(["application/json", "text/plain", "*"]);
        dataPlane.addContentTypeParser("*", (_request, payload, done) => done(null, payload));
        for (const method of LOCAL_SERVICE_APPLICATION_HTTP_METHODS) {
            const handler = async (request: unknown, reply: unknown) => {
                await handleLocalServicePublicHttpRequest(request, reply, options);
            };
            const registerProxyRoute = (path: string) => {
                if (method === "GET") {
                    dataPlane.get(path, { exposeHeadRoute: false }, handler);
                    return;
                }
                dataPlane[method.toLowerCase() as Lowercase<typeof method>](path, handler);
            };
            if (method !== "DELETE") {
                registerProxyRoute(PUBLIC_RESOURCE_ROUTE_PATH);
            }
            registerProxyRoute(PUBLIC_PROXY_ROUTE_PATH);
        }
    });
}
