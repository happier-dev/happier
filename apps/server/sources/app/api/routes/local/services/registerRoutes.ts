import type { Fastify } from "@/app/api/types";
import { createServerAuthPurposeKeyReader, readLegacyServerMasterSecret } from '@/modules/serverKeyring';
import { scopedLocalServiceViewerTokenCookie } from '@/app/local/services/viewerCookie';
import { eventRouter } from '@/app/events/connectionEventRouter';
import { publishLocalServicePublicPreviewChange } from '@/app/local/services/public/changes';
import { log } from '@/utils/logging/log';
import { readLocalServicePreviewAdmission } from '@/app/local/services/preview/admission';
import { readAvailableMachineIrohEndpointAuthority } from '@/app/machines/machineStateGuards';
import { resolveApiTrustProxy } from '@/app/api/utils/apiRateLimitPolicy';
import {
    registerLocalServicePreviewRoutes,
    handleLocalServicePreviewHttpRequest,
    type RegisterLocalServicePreviewRoutesOptions,
    type LocalServicePreviewSessionAccessPurpose,
} from "@/app/api/routes/local/services/preview/registerRoutes";
import { registerLocalServicePublicRoutes, handleLocalServicePublicHttpRequest, type RegisterLocalServicePublicRoutesOptions } from "@/app/api/routes/local/services/public/registerRoutes";
import { registerLocalServiceHostRoutes } from './hostRoutes';
import { readLocalServiceRequestHostname, resolveLocalServiceHostOriginConfiguration } from '@/app/local/services/preview/origin';
import {
    createServerFeatureGatedRouteApp,
    isServerFeatureEnabledForHome,
} from "@/app/features/catalog/serverFeatureGate";
import { readLocalServicesFeatureEnv, readMachineTunnelFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { isPeerTcpTunnelRelayPortAllowed } from '@/app/machines/peer/mediation/tunnel/authorization';
import {
    resolveEffectiveSessionAccess,
    type SessionAccessLevel,
    type SessionCapability,
} from "@/app/session/access/sessionAccess";
import { db } from "@/storage/db";
import type { SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import {
    normalizeHttpUrl,
    resolveConfiguredPublicServerUrl,
} from "@/app/serverUrls/effectiveServerUrls";
import {
    createLocalServicePreviewRuntime,
    type LocalServicePreviewRuntime,
} from "@/app/local/services/preview/runtime";
import {
    createLocalServicePublicRuntime,
    type LocalServicePublicRuntime,
} from "@/app/local/services/public/runtime";
import { createLocalServicePublicAuditRecorder } from "@/app/local/services/public/audit";
import { createLocalServicePublicQuickTunnelOpener } from "@/app/local/services/public/quickTunnel";
import type { CloudflaredExecutableAvailability } from "@happier-dev/cli-common/relayAccess";
import { isLocalServicePublicAudienceEligible, readLocalServicePublicAudienceMembership } from "@/app/local/services/public/peopleAudience";
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { resolveWebappBaseUrlForHome } from '@/app/serverUrls/effectiveServerUrls';
import { createLocalServicePublicRateLimitChecker } from "@/app/local/services/public/rateLimits";
import { LocalServicePublicPreviewExchangeRequestV1Schema, LocalServicePublicPreviewExchangeResponseV1Schema, resolveLocalServicePublicPreviewCreateFailureV1 } from '@happier-dev/protocol/local/services/public/v1';
import { resolvePeerRouteFeatureId } from '@happier-dev/protocol/machines/peer/mediation/routeFeature';
import type { OpenLocalServicePreviewTunnel } from "@/app/local/services/preview/httpAdapter";
import {
    createLocalServicePreviewTunnelOpener,
} from "@/app/local/services/preview/tunnel";
import type { PeerTcpTunnelRelayTransportFactory } from "@/app/machines/peer/mediation/tunnel/peerRelayStreamTransport";
import type { PeerMediationObservabilityEmitter } from "@/app/api/socket/peer/mediation/observability/events";
import {
    localServicePublicTokenCookiePath,
    LOCAL_SERVICE_PUBLIC_TOKEN_COOKIE_NAME,
} from "@/app/local/services/public/accessToken";

export type LocalServiceRouteRuntimes = Readonly<{
    preview: LocalServicePreviewRuntime;
    public: LocalServicePublicRuntime;
}>;

// The share data plane owns every application path below the public exposure prefix.
const PUBLIC_EXCHANGE_ROUTE_PATH = "/v1/local-services/public-access/:exposureId/exchange";

type ExchangeRouteRequest = Readonly<{
    params?: Record<string, unknown>;
    headers?: Record<string, unknown>;
    query?: unknown;
    body?: unknown;
}>;

type ExchangeRouteReply = {
    code?: (statusCode: number) => ExchangeRouteReply;
    header?: (name: string, value: string | readonly string[]) => ExchangeRouteReply;
    send?: (payload?: unknown) => unknown;
};

export type RegisterLocalServiceRoutesOptions = Readonly<{
    env?: NodeJS.ProcessEnv;
    runtimes?: LocalServiceRouteRuntimes;
    authorizeSessionAccess?: LocalServiceRouteSessionAccessAuthorizer;
    openTunnel?: OpenLocalServicePreviewTunnel;
    /** The Home computer's managed cloudflared, for shares from a Home without a public address. */
    resolveCloudflared?: () => Promise<CloudflaredExecutableAvailability>;
}>;

type LocalServiceRouteApp = Fastify & Readonly<{
    createPeerTcpTunnelRelayTransport?: PeerTcpTunnelRelayTransportFactory;
    peerMediationObservability?: PeerMediationObservabilityEmitter;
}>;

export type LocalServiceRouteSessionAccessPurpose =
    | LocalServicePreviewSessionAccessPurpose
    | "public_exposure"
    | "public_revoke"
    | "public_status";

export type LocalServiceRouteSessionAccessAuthorizer = (input: Readonly<{
    userId: string;
    sessionId: string;
    purpose: LocalServiceRouteSessionAccessPurpose;
    authentication: SessionAccessAuthentication;
}>) => boolean | Promise<boolean>;

function firstNonEmpty(...values: readonly (string | undefined)[]): string | null {
    for (const value of values) {
        if (typeof value === "string" && value.trim().length > 0) {
            return value.trim();
        }
    }
    return null;
}

function resolvePublicBaseUrl(env: NodeJS.ProcessEnv): string | null {
    return resolveConfiguredPublicServerUrl(env) ?? normalizeHttpUrl(String(env.PUBLIC_URL ?? ""));
}

function isHttpsUrl(value: string | null): boolean {
    if (!value) return false;
    try {
        return new URL(value).protocol === "https:";
    } catch {
        return false;
    }
}

function resolveLocalServicePublicDnsTlsValid(env: NodeJS.ProcessEnv): boolean {
    const featureEnv = readLocalServicesFeatureEnv(env);
    if (!featureEnv.publicPolicy.dnsTlsRequired && env.NODE_ENV !== "production") {
        return true;
    }
    return resolveLocalServiceHostOriginConfiguration({
        publicBaseUrl: resolvePublicBaseUrl(env) ?? '',
        hostOriginBaseDomain: featureEnv.previewHostOriginBaseDomain,
    }).ok;
}

const readPreviewSigningKeys = createServerAuthPurposeKeyReader('local-service-private-preview');
const readPublicSigningKeys = createServerAuthPurposeKeyReader('local-service-public-preview');

function resolvePreviewTokenSecret(env: NodeJS.ProcessEnv): string | null {
    return firstNonEmpty(
        env.HAPPIER_LOCAL_SERVICES_PREVIEW_TOKEN_SECRET,
        env.HAPPIER_LOCAL_SERVICES_TOKEN_SECRET,
    ) ?? readPreviewSigningKeys(env)?.active.toString('base64url') ?? readLegacyServerMasterSecret(env) ?? null;
}

function resolvePublicTokenSecret(env: NodeJS.ProcessEnv): string | null {
    return firstNonEmpty(
        env.HAPPIER_LOCAL_SERVICES_PUBLIC_PREVIEW_TOKEN_SECRET,
        env.HAPPIER_LOCAL_SERVICES_TOKEN_SECRET,
    ) ?? readPublicSigningKeys(env)?.active.toString('base64url') ?? readLegacyServerMasterSecret(env) ?? null;
}

export function createLocalServiceRouteRuntimes(env: NodeJS.ProcessEnv): LocalServiceRouteRuntimes {
    const featureEnv = readLocalServicesFeatureEnv(env);
    const publicBaseUrl = resolvePublicBaseUrl(env);
    const publicAuditRecorder = createLocalServicePublicAuditRecorder(featureEnv.publicAuditDependency);
    const publicRateLimitChecker = createLocalServicePublicRateLimitChecker(featureEnv.publicRateLimitDependency);

    const preview = createLocalServicePreviewRuntime({
        tokenSecret: resolvePreviewTokenSecret(env),
        publicBaseUrl,
        // The relay carries every private preview page: while it is off, an isolated origin leads nowhere.
        hostOriginBaseDomain: readMachineTunnelFeatureEnv(env).serverRoutedEnabled ? featureEnv.previewHostOriginBaseDomain : null,
        tokenTtlMs: featureEnv.previewTokenTtlMs,
        env,
        onPreviewUnregistered: previewId => publicExposures.retirePreview(previewId),
    });
    const publicExposures = createLocalServicePublicRuntime({
        publicBaseUrl,
        // S-3: public exposures are minted on their own isolated origin under this domain.
        hostOriginBaseDomain: featureEnv.previewHostOriginBaseDomain,
        tokenSecret: resolvePublicTokenSecret(env),
        // Every sharing route asks the live Home setting first; the switch read at start decides nothing here.
        policy: { ...featureEnv.publicPolicy, enabled: true },
        onExposureChanged: change => {
            void publishLocalServicePublicPreviewChange(change).catch(() => {
                log({ module: 'local-service-public-preview', level: 'warn' }, 'Exposure change delivery failed');
            });
        },
        resolvePreview: (previewId) => preview.resolvePreview(previewId),
        peopleAdmission: {
            readAudienceMembership: readLocalServicePublicAudienceMembership,
            // The sharer's Machine admission and the Service's current starter, re-proved once.
            sharerHoldsService: async ({ sharerAccountId, preview: resource }) => Boolean(
                await readLocalServicePreviewAdmission({ accountId: sharerAccountId, resource })),
        },
        ...publicAuditRecorder,
        ...(publicRateLimitChecker ? { checkRateLimit: publicRateLimitChecker } : {}),
    });
    return { preview, public: publicExposures };
}

export function resolveLocalServiceRouteRequiredAccessLevel(
    purpose: LocalServiceRouteSessionAccessPurpose,
): Exclude<SessionAccessLevel, "owner"> {
    if (purpose === "proxy") return "view";
    if (purpose === "public_exposure" || purpose === "public_revoke" || purpose === "public_status") return "admin";
    return "edit";
}

export function createLocalServiceRouteSessionAccessAuthorizer(): LocalServiceRouteSessionAccessAuthorizer {
    return async ({ userId, sessionId, purpose, authentication }) => {
        const access = await resolveEffectiveSessionAccess(db, { accountId: userId, sessionId, authentication });
        if (!access) return false;
        // Local-service purpose policy remains here; capability rules belong to Session access.
        const capabilityByLevel = {
            view: "readTranscript",
            edit: "submitAgentInput",
            admin: "manageAccess",
        } as const satisfies Record<Exclude<SessionAccessLevel, "owner">, SessionCapability>;
        const level = resolveLocalServiceRouteRequiredAccessLevel(purpose);
        const capability = authentication.sessionRuntimePrincipal
            && (purpose === "public_exposure" || purpose === "public_revoke" || purpose === "public_status")
            ? "editSessionRecords"
            : capabilityByLevel[level];
        return access.capabilities[capability];
    };
}

export function registerLocalServiceRoutes(
    app: Fastify,
    options: RegisterLocalServiceRoutesOptions = {},
): void {
    const routeApp = app as LocalServiceRouteApp;
    const env = options.env ?? process.env;
    const featureEnv = readLocalServicesFeatureEnv(env);
    const runtimes = options.runtimes ?? createLocalServiceRouteRuntimes(env);
    const releaseMachineAccessLoss = eventRouter.onMachineAccessLoss(input => {
        runtimes.preview.retireMachineAccess(input);
        runtimes.public.retireMachineAccess(input);
    });
    app.retireSessionPreviewAccess = sessionId => { void runtimes.preview.retireSessionAccess(sessionId); };
    // A Home without a public address gives each share its own quick tunnel to a share-only listener.
    const quickTunnels = createLocalServicePublicQuickTunnelOpener({ target: app.server, env,
        ...(options.resolveCloudflared ? { resolveCloudflared: options.resolveCloudflared } : {}) });
    app.addHook('preClose', async () => {
        releaseMachineAccessLoss();
        runtimes.preview.closeNativeRegistrations();
        await quickTunnels.closeAll();
    });
    const externalProtocol = isHttpsUrl(resolvePublicBaseUrl(env)) ? "https" : "http";
    const authorizeSessionAccess = options.authorizeSessionAccess ?? createLocalServiceRouteSessionAccessAuthorizer();
    const openTunnel = options.openTunnel
        ?? (
            routeApp.createPeerTcpTunnelRelayTransport
                ? createLocalServicePreviewTunnelOpener({
                    env,
                    resolvePreviewAccountId: (previewId) => runtimes.preview.resolvePreviewContext(previewId)?.custodianAccountId ?? null,
                    createRelayTransport: routeApp.createPeerTcpTunnelRelayTransport,
                })
                : undefined
        );

    const previewRouteOptions: RegisterLocalServicePreviewRoutesOptions = {
        isPreviewPortAllowed: (resource, admittedPreview) => {
            const policy = readMachineTunnelFeatureEnv(env);
            return isPeerTcpTunnelRelayPortAllowed({
                port: resource.target.port, grantedPorts: [resource.target.port], serverAllowedPorts: policy.allowedPorts,
                admittedPreview,
            });
        },
        registerPreview: (input) => runtimes.preview.registerPreview(input),
        retainMachineAccess: (input) => runtimes.preview.retainMachineAccess(input),
        mintNativeDirectAccess: (input) => runtimes.preview.mintNativeDirectAccess(input),
        resolveNativeDirectTarget: (input) => readAvailableMachineIrohEndpointAuthority({ ...input, requiredCapability: 'localServicePreviewNativeAccess' }),
        nativeDirectEnabled: (request) => isServerFeatureEnabledForHome(resolvePeerRouteFeatureId({ flowKind: 'tcp_tunnel', routeKind: 'iroh_peer' }), { env, request }),
        openNativeRegistration: (binding, grantId) => runtimes.preview.openNativeRegistration(binding, grantId),
        unregisterPreview: (previewId) => runtimes.preview.unregisterPreview(previewId),
        retainConnection: (previewId, close, rawToken) => runtimes.preview.retainConnection(previewId, close, rawToken),
        resolvePreview: (previewId) => runtimes.preview.resolvePreview(previewId),
        resolvePreviewByHost: (hostname) => runtimes.preview.resolvePreviewByHost(hostname),
        hostOriginBaseDomain: featureEnv.previewHostOriginBaseDomain,
        externalProtocol,
        validateAccess: (input) => runtimes.preview.validateAccess(input),
        exchangeAccessToken: (input) => runtimes.preview.exchangeAccessToken(input),
        authorizeSessionAccess,
        openTunnel,
        observability: routeApp.peerMediationObservability,
        resolvePreviewAccountId: (previewId) => runtimes.preview.resolvePreviewContext(previewId)?.accountId ?? null,
        resolvePreviewCustodianAccountId: (previewId) => runtimes.preview.resolvePreviewContext(previewId)?.custodianAccountId ?? null,
        featureEnabled: (request) => isServerFeatureEnabledForHome("localServices.preview", { env, request }),
    };
    // The aggregate owns the single shared host plane below; this registration
    // retains the private control/prefix routes and raw upgrade handler.
    registerLocalServicePreviewRoutes(createServerFeatureGatedRouteApp(app, "localServices.preview", env), {
        ...previewRouteOptions, hostOriginBaseDomain: null,
    });

    const publicRouteApp = createServerFeatureGatedRouteApp(app, "localServices.publicPreview", env);
    const publicRouteOptions: RegisterLocalServicePublicRoutesOptions = {
        retainMachineAccess: input => runtimes.preview.retainMachineAccess(input),
        resolvePreview: (previewId) => runtimes.preview.resolvePreview(previewId),
        getStatus: (request) => runtimes.public.getSnapshot(request),
        createExposure: (input) => runtimes.public.createExposure(input),
        validateAudience: isLocalServicePublicAudienceEligible,
        resolveLandingBaseUrl: async (request) => resolveWebappBaseUrlForHome(await readRequestHomeEnv(request)),
        admitViewer: (input) => runtimes.public.admitViewer(input),
        resolveExposure: (exposureId) => runtimes.public.resolveExposure(exposureId),
        resolveExposureByHost: (hostname) => runtimes.public.resolveExposureByHost(hostname),
        isServiceLinkPerson: (exposureId, accountId) => runtimes.public.isServiceLinkPerson(exposureId, accountId),
        trustProxy: resolveApiTrustProxy(env),
        externalProtocol,
        retainConnection: (exposureId, close) => {
            const exposure = runtimes.public.resolveExposure(exposureId);
            const releaseExposure = runtimes.public.retainConnection(exposureId, close);
            const releasePreview = exposure ? runtimes.preview.retainConnection(exposure.previewId, close) : undefined;
            return () => { releaseExposure(); releasePreview?.(); };
        },
        revokeExposure: (exposureId, input) => runtimes.public.revokeExposure(exposureId, input),
        validateAccess: (input) => runtimes.public.validateAccess(input),
        exchangeAccessToken: (input) => runtimes.public.exchangeAccessToken(input),
        authorizeSessionAccess,
        authorizeServiceAccess: async ({ userId, preview }) => Boolean(await readLocalServicePreviewAdmission({ accountId: userId, resource: preview })),
        dnsTlsValid: resolveLocalServicePublicDnsTlsValid(env),
        featureEnabled: (request) => isServerFeatureEnabledForHome("localServices.publicPreview", { env, request }),
        temporaryAdmission: async (request) => {
            const homeEnv = await readRequestHomeEnv(request);
            if (!await isServerFeatureEnabledForHome('localServices.temporaryPreview', { env, request })) return null;
            return { maxTtlMs: readLocalServicesFeatureEnv(homeEnv).publicPolicy.maxTtlMs };
        },
        quickTunnel: {
            use: (request) => isServerFeatureEnabledForHome('localServices.temporaryPreview.quickTunnel', { env, request }),
            admit: runtimes.public.admitExposure,
            release: runtimes.public.releaseExposureAdmission,
            open: quickTunnels.open,
        },
        openTunnel,
        observability: routeApp.peerMediationObservability,
    };
    // Every authenticated control uses one typed refusal; public application traffic stays concealed.
    const { statusCode, ...disabledControl } = resolveLocalServicePublicPreviewCreateFailureV1('public_preview_disabled');
    registerLocalServicePublicRoutes(publicRouteApp, publicRouteOptions,
        createServerFeatureGatedRouteApp(app, 'localServices.publicPreview', env, disabledControl, statusCode), app);
    registerLocalServiceHostRoutes(app, featureEnv.previewHostOriginBaseDomain, async (request, reply) => {
        const hostname = readLocalServiceRequestHostname((request as { headers?: Record<string, unknown> }).headers);
        return hostname && runtimes.public.resolveExposureByHost(hostname)
            ? handleLocalServicePublicHttpRequest(request, reply, publicRouteOptions)
            : handleLocalServicePreviewHttpRequest(request, reply, previewRouteOptions);
    });

    // Exchange a secret link for a scoped viewer cookie. The link remains valid
    // for other viewers until the exposure expires or its owner revokes it.
    registerLocalServicePublicExchangeRoute(publicRouteApp, runtimes, env);
}

function readExchangeToken(query: unknown, body: unknown): string | null {
    const fromQuery = query && typeof query === "object"
        ? (query as Record<string, unknown>).publicToken
        : undefined;
    if (typeof fromQuery === "string" && fromQuery.trim().length > 0) {
        return fromQuery;
    }
    const parsedBody = LocalServicePublicPreviewExchangeRequestV1Schema.safeParse(body);
    return parsedBody.success ? parsedBody.data.publicToken : null;
}

function registerLocalServicePublicExchangeRoute(
    app: Fastify,
    runtimes: LocalServiceRouteRuntimes,
    env: NodeJS.ProcessEnv,
): void {
    app.post(PUBLIC_EXCHANGE_ROUTE_PATH, async (request: unknown, reply: unknown) => {
        const typedRequest = request as ExchangeRouteRequest;
        const typedReply = reply as ExchangeRouteReply;
        if (!await isServerFeatureEnabledForHome("localServices.publicPreview", { env, request: typedRequest })) {
            typedReply.code?.(404).send?.({ error: "not_found" });
            return;
        }
        const exposureId = typeof typedRequest.params?.exposureId === "string"
            ? typedRequest.params.exposureId
            : null;
        if (!exposureId || !exposureId.trim()) {
            typedReply.code?.(400).send?.({ error: "invalid_request", reasonCode: "missing_exposure_id" });
            return;
        }
        const rawToken = readExchangeToken(typedRequest.query, typedRequest.body);
        const result = runtimes.public.exchangeAccessToken({ exposureId, rawToken });
        if (!result.ok) {
            typedReply.code?.(403).send?.({ error: "public_preview_access_denied", reasonCode: result.reasonCode });
            return;
        }
        const hostname = readLocalServiceRequestHostname(typedRequest.headers);
        typedReply
            .header?.("Set-Cookie", scopedLocalServiceViewerTokenCookie({
                name: LOCAL_SERVICE_PUBLIC_TOKEN_COOKIE_NAME,
                path: localServicePublicTokenCookiePath(result.exposureId,
                    hostname ? runtimes.public.resolveExposureByHost(hostname) : null),
                value: result.rawToken,
            }))
            .send?.(LocalServicePublicPreviewExchangeResponseV1Schema.parse({
                protocolVersion: 1,
                exposureId: result.exposureId,
                publicToken: result.rawToken,
                expiresAt: result.expiresAt,
            }));
    });
}
