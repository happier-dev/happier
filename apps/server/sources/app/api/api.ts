import type { ServerRoleVoiceMint } from '@/app/workers/serverRoleWork';
import { REQUEST_ORIGIN_HEADER } from '@happier-dev/protocol/telemetryRequestOrigin';
import { errorCodes, type FastifyBodyParser, type FastifyInstance } from "fastify";
import type { FastifyCorsOptions } from "@fastify/cors";
import { billingRoutes } from "@/app/billing/registerBillingRoutes";
import { SERVER_CONFIG } from "@happier-dev/protocol/serverConfig/registry";
import { ACCOUNT_SETTINGS_REMOTE_ALERT_POLICY_HTTP_HEADER, ACCOUNT_SETTINGS_REMOTE_ALERT_POLICY_STATUS_HTTP_HEADER } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { CHANGES_AFTER_CURSOR_HTTP_HEADER } from '@happier-dev/protocol/changes';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import {
    EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
    EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
    EXTERNAL_ACTION_REVIEWED_CHILD_HEADER,
} from '@happier-dev/protocol/actions/externalActionApi';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { TEAM_OAUTH_INVITATION_HEADER_V1 } from '@happier-dev/protocol/auth/externalOAuth';
import { HOSTED_TERMS_OPT_IN_CONTEXTS_HEADER } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { RESTRICTED_SPAWN_PUBLICATION_PROOF_HEADER } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { DISCUSSION_REVIEWED_AUDIENCE_HEADER_V1 } from '@happier-dev/protocol/discussions/participants';
import { SESSION_SYSTEM_RECORDS_PROTOCOL_HTTP_HEADER } from '@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes';
import { log } from "@/utils/logging/log";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { onShutdown } from "@/utils/process/shutdown";
import { Fastify } from "./types";
import { installHomeIrohIngress } from './irohIngress';
import { resolveConfiguredApiListenPort } from '@/app/runtime/startupReceipt';
import { registerEphemeralRunnerRoutes } from "@/app/ephemeralRunner/routes";
import { authRoutes } from "./routes/auth/authRoutes";
import { pushRoutes } from "./routes/push/pushRoutes";
import { sessionRoutes } from "./routes/session/sessionRoutes";
import { registerDiscussionRoutes } from "./routes/discussions/registerDiscussionRoutes";
import { connectRoutes } from "./routes/connect/connectRoutes";
import { accountRoutes } from "./routes/account/accountRoutes";
import { registerAccountPublicProfileRoutes } from "./routes/account/registerAccountPublicProfileRoutes";
import { registerPublicProfileReadRoutes } from "./routes/account/registerPublicProfileReadRoutes";
import { registerCommunityIndexRoutes } from "./routes/communityIndex/registerCommunityIndexRoutes";
import { homeGovernanceRoutes } from "./routes/home/homeGovernanceRoutes";
import { registerHomeIdentityRoutes } from "./routes/home/homeIdentityRoutes";
import { changesRoutes } from "./routes/changes/changesRoutes";
import { startSocket } from "./socket";
import { machinesRoutes } from "./routes/machines/machinesRoutes";
import { devRoutes } from "./routes/dev/devRoutes";
import { versionRoutes } from "./routes/version/versionRoutes";
import { voiceRoutes } from "./routes/voice/voiceRoutes";
import { artifactsRoutes } from "./routes/artifacts/artifactsRoutes";
import { registerReportRoutes } from "@/app/reports/registerReportRoutes";
import { registerGrowthMediaDeliveryRoute } from "./routes/growthMediaDelivery";
import { growthPlacementRoutes } from "./routes/growthPlacementRoutes";
import { registerCloudScheduledSocialPostRoutes } from '@/app/growth/cloudScheduledSocialPostRoutes';
import { startHostedGrowthMediaDelivery } from "@/app/growth/hostedGrowthMediaDelivery";
import { projectSourceRoutes } from "./routes/projects/projectSourceRoutes";
import { registerDeploymentRoutes } from "./routes/deployments/deploymentRoutes";
import { registerHomeBrokerRoutes } from "./routes/deployments/registerHomeBrokerRoutes";
import { registerBackupVaultRoutes } from "@/app/backupVault/routes";
import { registerHomeEconomicsRoutes } from '@/app/economics/homeEconomicsRoutes';
import { registerProviderOfferRoutes } from '@/app/providerOffers/providerOfferRoutes';
import { registerHostedAnalyticsRoutes } from "./routes/deployments/hostedAnalyticsRoutes";
import { accessKeysRoutes } from "./routes/accessKeys/accessKeysRoutes";
import { enableMonitoring } from "./utils/enableMonitoring";
import { enableErrorHandlers } from "./utils/enableErrorHandlers";
import { enableAuthentication } from "./utils/enableAuthentication";
import { enableSchemaValidation } from "./utils/enableSchemaValidation";
import { enableOptionalStatics } from "./utils/enableOptionalStatics";
import { userRoutes } from "./routes/user/userRoutes";
import { feedRoutes } from "./routes/feed/feedRoutes";
import { kvRoutes } from "./routes/kv/kvRoutes";
import { taskRoutes } from './routes/todos/taskRoutes';
import { publicShareRoutes } from "./routes/share/publicShareRoutes";
import { PUBLIC_SHARE_MESSAGES_ACCESS_TOKEN_HEADER } from './routes/share/publicShareMessageAccessGrant';
import { featuresRoutes } from "./routes/features/featuresRoutes";
import { sessionPendingRoutes } from "./routes/session/pendingRoutes";
import { bugReportDiagnosticsRoutes } from "./routes/diagnostics/bugReportDiagnosticsRoutes";
import { automationRoutes } from "./routes/automations/automationRoutes";
import { enableApiRateLimits } from "./utils/apiRateLimitPolicy";
import { createApiServer } from './apiServer';
import { enableApiCompression } from "./utils/enableApiCompression";
import { liveActivityTargetsRoutes } from "./routes/activity/liveActivityTargetsRoutes";
import { liveActivityRemoteUpdateRoutes } from "./routes/activity/liveActivityRemoteUpdateRoutes";
import { liveActivityHostedRelayRoutes } from "./routes/activity/liveActivityHostedRelayRoutes";
import { registerPeerMediationGrantRoutes } from "./routes/machines/peer/mediation/registerPeerMediationGrantRoutes";
import { registerReviewCommentRoutes } from "@/app/reviews/comments/routes";
import { registerReviewReadRoutes } from "@/app/reviews/readRoutes";
import { registerReviewHumanRoutes } from "@/app/reviews/reviewHumanRoutes";
import { registerReviewHandoverRoutes } from "@/app/reviews/reviewHandoverRoutes";
import { registerPluginPermissionGrantRoutes } from "@/app/plugins/permissions/routes";
import { registerPluginAvailabilityRoutes } from "@/app/plugins/availability/routes";
import { pluginDataRoutes } from "./routes/plugins/data/pluginDataRoutes";
import { registerPluginWebhookDaemonRoutes } from "./routes/plugins/webhooks/registerPluginWebhookDaemonRoutes";
import { registerPluginWebhookIngressRoute } from "./routes/plugins/webhooks/registerPluginWebhookIngressRoute";
import { registerPluginWebhookEndpointRoutes } from "./routes/plugins/webhooks/registerPluginWebhookEndpointRoutes";
import { emitPluginWebhookDeliveryCommittedWakeV1 } from "@/app/plugins/webhooks/wake";
import { createLocalServiceRouteRuntimes, registerLocalServiceRoutes } from "./routes/local/services/registerRoutes";
import { V2_SESSION_LIST_SERVER_TIMING_REQUEST_HEADER } from "@/app/session/listing/timing";
import { registerExternalActionRoutes } from "./routes/actions/registerExternalActionRoutes";
import { registerRemoteMcpRoutes } from "./routes/mcp/registerRemoteMcpRoutes";
import { registerExternalProviderApiRoutes } from "./routes/providers/registerExternalProviderApiRoutes";
import { registerCopiedStockMediaRoutes } from "./routes/mediaSources/registerCopiedStockMediaRoutes";
import { registerUnsplashMediaSourceRoutes } from "./routes/mediaSources/registerUnsplashMediaSourceRoutes";
import { registerKlipyMediaSourceRoutes } from "./routes/mediaSources/registerKlipyMediaSourceRoutes";
import { registerTeamInvitationRoutes } from "@/app/teams/invitations/registerTeamInvitationRoutes";
import { registerTeamGroupRoutes } from "@/app/teams/groups/registerTeamGroupRoutes";
import { registerTeamMemberRoutes } from "@/app/teams/memberships/registerTeamMemberRoutes";
import { registerTeamDirectoryRoutes } from "@/app/teams/directory/registerTeamDirectoryRoutes";
import { registerTeamRoutes } from "@/app/teams/registerTeamRoutes";
import { registerGitHubAppCloneSourcesRoute, registerManagedGitHubAppRoutes } from "@/app/integrations/github/githubManagedAppRoutes";
import { registerGitHubAppCloneCredentialRoute } from "@/app/integrations/github/githubAppCloneCredentialRoute";
import { resolveJoinScreenHomeIdentity } from "@/app/teams/invitations/joinScreenHome";
import { registerAuthEmailApplicationLinkTarget, resolveAuthEmailReadiness } from "@/app/auth/email/resolveAuthEmailDelivery";
import { createHomeAuthEmailDelivery, createHomeMailLinkTargetResolver } from "@/app/auth/email/homeAuthEmailDelivery";
import type { AuthEmailDelivery } from "@/app/auth/email/authEmailDelivery";
import { readHomeConfigEnv, readHomeConfigEnvInTx } from "@/app/home/settings/homeSettings";
import { registerHomeSettingsRoutes } from "./routes/home/homeSettingsRoutes";
import { registerHomePlanEditorRoutes } from "@/app/plans/registerHomePlanEditorRoutes";
import { registerHomeComputeRoutes } from "@/app/sandboxes/registerHomeComputeRoutes";
import { registerHomeRetentionRoutes } from "./routes/home/homeRetentionRoutes";
import { registerHomeReachabilityRoutes } from "./routes/home/homeReachabilityRoutes";
import { startHomeSearchLifecycle, type HomeSearchLifecycle } from "@/app/search/homeSearchLifecycle";
import { readCanonicalSessionMessagesPage } from "@/app/search/homeSearchCanonicalSessionMessages";
import { registerHomeSearchRoutes } from "@/app/search/homeSearchRoutes";
import { resolveHomeSearchRuntimeConfig } from "@/app/search/homeSearchCapability";
import { resolveHomeSearchDbPath } from "@/app/search/homeSearchDb";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";
import { readHomeSearchVisibleSessionConstraints } from '@/app/search/readHomeSearchVisibleSessionConstraints';
import type { Tx } from '@/storage/inTx';
import { authorizeSharedInstallationV1 } from "@/app/plugins/webhooks/sharedInstallationAuthorization";
import { registerSlackSharedInstallationOAuthRoutes } from "./routes/plugins/webhooks/registerSlackSharedInstallationOAuthRoutes";
import { registerDiscordSharedInstallationOAuthRoutes } from "./routes/plugins/webhooks/registerDiscordSharedInstallationOAuthRoutes";
import { registerGithubSharedInstallationOAuthRoutes } from "./routes/plugins/webhooks/registerGithubSharedInstallationOAuthRoutes";
import type { HomeConnectionDescriptorContinuityStore } from '@/app/features/homeConnectionDescriptorContinuity';
import type { ResolveAuthEmailApplicationLinkTarget } from '@/app/auth/email/nativeAuthEmailOperations';
import { readHomeConnectionDescriptor, readPreparedHomeCredentialDestination } from '@/app/features/homeConnectionDescriptorPublication';

import { MACHINE_ACCESS_CLASS_READ_HEADER_V1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { SESSION_LAUNCH_HEADER_V1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { savedSecretMaterialsPredecessorReadV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';

export function resolveApiListenHost(env: Record<string, string | undefined>): string {
    const host = (env.HAPPIER_SERVER_HOST ?? env.HAPPY_SERVER_HOST ?? '').toString().trim();
    return host.length > 0 ? host : '0.0.0.0';
}

export const DEFAULT_API_CORS_MAX_AGE_SECONDS = SERVER_CONFIG.HAPPIER_API_CORS_MAX_AGE_SECONDS.default;
export const API_CORS_ALLOWED_HEADERS = [
    CHANGES_AFTER_CURSOR_HTTP_HEADER,
    'accept', // Parameterized media offers can exceed the CORS safelist limit.
    'authorization',
    'content-type',
    'x-happier-request-purpose',
    REQUEST_ORIGIN_HEADER,
    AUTHORITY_CEILING_HEADER_V1,
    RESTRICTED_SPAWN_PUBLICATION_PROOF_HEADER,
    EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
    EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
    EXTERNAL_ACTION_REVIEWED_CHILD_HEADER,
    ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER,
    DISCUSSION_REVIEWED_AUDIENCE_HEADER_V1,
    MACHINE_ACCESS_CLASS_READ_HEADER_V1,
    savedSecretMaterialsPredecessorReadV1.headerName,
    'idempotency-key',
    'if-none-match',
    V2_SESSION_LIST_SERVER_TIMING_REQUEST_HEADER,
    SESSION_LAUNCH_HEADER_V1,
    SESSION_SYSTEM_RECORDS_PROTOCOL_HTTP_HEADER,
    PUBLIC_SHARE_MESSAGES_ACCESS_TOKEN_HEADER,
    TEAM_OAUTH_INVITATION_HEADER_V1,
    'mcp-protocol-version',
    'mcp-method',
    'mcp-name',
    'mcp-session-id',
];
export const API_CORS_EXPOSED_HEADERS = [
    HOSTED_TERMS_OPT_IN_CONTEXTS_HEADER,
    ACCOUNT_SETTINGS_REMOTE_ALERT_POLICY_HTTP_HEADER,
    ACCOUNT_SETTINGS_REMOTE_ALERT_POLICY_STATUS_HTTP_HEADER,
    CHANGES_AFTER_CURSOR_HTTP_HEADER,
    'server-timing',
    'x-happier-retry-reason',
    'retry-after',
    'x-happier-sql-stats',
    'x-happier-sql-n1',
    'etag',
    'mcp-protocol-version',
    'mcp-session-id',
    'www-authenticate',
];

export function createApiCorsOptions(env: Record<string, string | undefined>): FastifyCorsOptions {
    return {
        origin: '*',
        // Keep permissive defaults for now. Tighten via a proxy/WAF or by
        // changing this list once deployments are stable.
        allowedHeaders: API_CORS_ALLOWED_HEADERS,
        exposedHeaders: API_CORS_EXPOSED_HEADERS,
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        maxAge: resolveApiCorsMaxAgeSeconds(env),
    };
}

export function resolveApiCorsMaxAgeSeconds(env: Record<string, string | undefined>): number {
    const raw = (env.HAPPIER_API_CORS_MAX_AGE_SECONDS ?? env.HAPPY_API_CORS_MAX_AGE_SECONDS ?? '').toString().trim();
    if (!raw) return DEFAULT_API_CORS_MAX_AGE_SECONDS;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_API_CORS_MAX_AGE_SECONDS;
    return parsed;
}

export function enableContentTypeParsers(
    app: Pick<FastifyInstance, 'addContentTypeParser' | 'removeContentTypeParser' | 'getDefaultJsonParser'>,
): void {
    // Released CLIs send bodiless DELETEs with `Content-Type: application/json`; Fastify's default
    // parser rejects those with FST_ERR_CTP_EMPTY_JSON_BODY. Treat an empty JSON body as no body and
    // keep the default parser (incl. prototype/constructor poisoning rejection) for everything else.
    const parseDefaultJson = app.getDefaultJsonParser('error', 'error');
    const parseJsonBody: FastifyBodyParser<string> = (request, body, done) => {
        if (body.length === 0) {
            return done(null, undefined);
        }
        return parseDefaultJson(request, body, done);
    };
    app.removeContentTypeParser('application/json');
    app.addContentTypeParser('application/json', { parseAs: 'string' }, parseJsonBody);

    const parseUnsupportedBody: FastifyBodyParser<string> = (_request, body, done) => {
        if (body.length === 0) {
            return done(null, undefined);
        }
        return done(new errorCodes.FST_ERR_CTP_INVALID_MEDIA_TYPE(), undefined);
    };
    app.addContentTypeParser('*', { parseAs: 'string' }, parseUnsupportedBody);
}

export function registerApiRoutes(typed: Fastify, params: Readonly<{
    voiceBridgeCallbacksReady?: ServerRoleVoiceMint['voiceBridgeCallbacksReady'];
    onHostedVoiceLeaseCommitted?: ServerRoleVoiceMint['onHostedVoiceLeaseCommitted'];
    resolveHomeSearchCapability?: () => ReturnType<HomeSearchLifecycle['capability']> | undefined;
    homeConnectionDescriptorContinuityStore?: HomeConnectionDescriptorContinuityStore | null;
    authEmailDelivery?: AuthEmailDelivery;
    resolveAuthEmailApplicationLinkTarget?: ResolveAuthEmailApplicationLinkTarget;
    localServiceRuntimes?: ReturnType<typeof createLocalServiceRouteRuntimes>;
}> = {}): void {
    const authEmail = {
        // Resolved per send from the Home's effective mail settings (plan §3.3), never captured at
        // startup, so a saved SMTP password is used by the next message.
        delivery: params.authEmailDelivery ?? createHomeAuthEmailDelivery(),
    };
    const hasLifecycleSelectedDescriptorOwner = Object.prototype.hasOwnProperty.call(
        params,
        'homeConnectionDescriptorContinuityStore',
    );
    const resolveHomeConnectionDescriptor = hasLifecycleSelectedDescriptorOwner
        ? async (tx?: Tx, prepared?: HomeConnectionDescriptorV1) => {
            const continuityStore = params.homeConnectionDescriptorContinuityStore;
            if (!continuityStore) return undefined;
            // The live overlay carries a stored or inferred public address (plan §3.2).
            const env = tx ? await readHomeConfigEnvInTx(tx) : await readHomeConfigEnv();
            if (tx) {
                return prepared
                    ? readPreparedHomeCredentialDestination({ env, prepared, continuityStore, tx })
                    : undefined;
            }
            return await readHomeConnectionDescriptor({
                env,
                continuityStore,
                visibility: 'authenticated',
            });
        }
        : undefined;
    const resolveAuthEmailApplicationLinkTarget = params.resolveAuthEmailApplicationLinkTarget
        ?? createHomeMailLinkTargetResolver({ continuityStore: params.homeConnectionDescriptorContinuityStore });
    // The one mail-readiness owner reads the same link target the mail routes render from, for the
    // routes below and for environment-only readers such as Home governance.
    const isAuthEmailReady = async () => await resolveAuthEmailReadiness({
        transportReady: await authEmail.delivery.isReady(),
        resolveApplicationLinkTarget: resolveAuthEmailApplicationLinkTarget,
    });
    registerAuthEmailApplicationLinkTarget(resolveAuthEmailApplicationLinkTarget);
    authRoutes(typed, {
        ...(resolveHomeConnectionDescriptor ? { resolveHomeConnectionDescriptor } : {}),
        isEmailDeliveryReady: isAuthEmailReady,
        authEmailDelivery: authEmail.delivery,
        resolveApplicationLinkTarget: resolveAuthEmailApplicationLinkTarget,
    });
    pushRoutes(typed);
    sessionRoutes(typed);
    registerDiscussionRoutes(typed);
    registerEphemeralRunnerRoutes(typed);
    accountRoutes(typed);
    billingRoutes(typed);
    registerAccountPublicProfileRoutes(typed);
    registerPublicProfileReadRoutes(typed);
    registerCommunityIndexRoutes(typed);
    homeGovernanceRoutes(typed);
    registerHomeIdentityRoutes(typed);
    registerHomeSettingsRoutes(typed, {
        authEmailDelivery: authEmail.delivery,
        homeConnectionDescriptorContinuityStore: params.homeConnectionDescriptorContinuityStore,
    });
    registerHomePlanEditorRoutes(typed);
    registerHomeComputeRoutes(typed);
    registerHomeRetentionRoutes(typed);
    registerHomeReachabilityRoutes(typed);
    registerHomeEconomicsRoutes(typed);
    registerProviderOfferRoutes(typed);
    changesRoutes(typed);
    connectRoutes(typed);
    machinesRoutes(typed, { resolveHomeConnectionDescriptor });
    artifactsRoutes(typed);
    registerReportRoutes(typed);
    growthPlacementRoutes(typed);
    registerCloudScheduledSocialPostRoutes(typed);
    const mediaDelivery = startHostedGrowthMediaDelivery();
    registerGrowthMediaDeliveryRoute(typed, mediaDelivery.delivery);
    projectSourceRoutes(typed, { resolveSetupLinkTarget: async () => await resolveAuthEmailApplicationLinkTarget() });
    registerDeploymentRoutes(typed, registerHostedAnalyticsRoutes(typed));
    registerHomeBrokerRoutes(typed);
    registerBackupVaultRoutes(typed, { env: process.env });
    accessKeysRoutes(typed);
    devRoutes(typed);
    versionRoutes(typed);
    featuresRoutes(typed, {
        resolveHomeSearchCapability: params.resolveHomeSearchCapability,
        homeConnectionDescriptorContinuityStore: params.homeConnectionDescriptorContinuityStore,
        resolveAuthEmailApplicationLinkTarget,
    });
    bugReportDiagnosticsRoutes(typed);
    sessionPendingRoutes(typed);
    voiceRoutes(typed, params.voiceBridgeCallbacksReady ?? (() => false), params.onHostedVoiceLeaseCommitted);
    userRoutes(typed);
    feedRoutes(typed);
    kvRoutes(typed);
    taskRoutes(typed);
    publicShareRoutes(typed);
    automationRoutes(typed);
    liveActivityTargetsRoutes(typed);
    liveActivityRemoteUpdateRoutes(typed);
    liveActivityHostedRelayRoutes(typed);
    registerPeerMediationGrantRoutes(typed);
    registerLocalServiceRoutes(typed, { runtimes: params.localServiceRuntimes });
    registerPluginPermissionGrantRoutes(typed);
    registerPluginAvailabilityRoutes(typed);
    pluginDataRoutes(typed);
    registerPluginWebhookDaemonRoutes(typed);
    registerPluginWebhookEndpointRoutes(typed, undefined, process.env, {
        authorizeSharedInstallation: authorizeSharedInstallationV1,
    });
    registerSlackSharedInstallationOAuthRoutes(typed);
    registerDiscordSharedInstallationOAuthRoutes(typed);
    registerGithubSharedInstallationOAuthRoutes(typed);
    registerPluginWebhookIngressRoute(typed, {
        onCommittedWake: emitPluginWebhookDeliveryCommittedWakeV1,
    });
    registerExternalActionRoutes(typed);
    registerRemoteMcpRoutes(typed);
    registerExternalProviderApiRoutes(typed);
    registerUnsplashMediaSourceRoutes(typed);
    registerKlipyMediaSourceRoutes(typed);
    registerCopiedStockMediaRoutes(typed);
    registerReviewCommentRoutes(typed);
    registerReviewReadRoutes(typed);
    registerReviewHumanRoutes(typed);
    registerReviewHandoverRoutes(typed);
    // Team lifecycle, policy, and branding. These need no composed dependency:
    // the domain owns its own authorization, transaction, and media boundary, and
    // the single `teams` feature gate is applied inside the route module.
    // The member sign-in link on Team Authentication is rendered from the same
    // Home application origin and portable carrier the invitation link uses, so
    // both links address the identical Home.
    registerTeamRoutes(typed, process.env, {
        // One link-target owner for mail, invitation and member sign-in links (Home-effective env).
        resolveMemberSignInLinkTarget: async () => await resolveAuthEmailApplicationLinkTarget(),
    });
    registerManagedGitHubAppRoutes(typed);
    registerGitHubAppCloneSourcesRoute(typed);
    registerGitHubAppCloneCredentialRoute(typed);
    // Team membership and flat Groups. Like Team lifecycle they compose nothing
    // external: the membership owner holds the capability, owner-invariant, and
    // history decisions, and the Group owner holds the contribution union.
    registerTeamMemberRoutes(typed);
    registerTeamGroupRoutes(typed);
    registerTeamDirectoryRoutes(typed);
    // Team invitations compose owners that already exist: the Home identity and
    // storage disclosure, the configured application origin, the Account/email
    // lane's verified-mailbox fact, and the transactional mail boundary. This
    // route family owns none of them.
    registerTeamInvitationRoutes(typed, {
        resolveJoinLinkTarget: async () => await resolveAuthEmailApplicationLinkTarget(),
        resolveJoinScreenHomeIdentity: async () => resolveJoinScreenHomeIdentity(await readHomeConfigEnv()),
        email: {
            delivery: authEmail.delivery,
            isDeliveryReady: isAuthEmailReady,
        },
    });
}

export async function startApi(params: Readonly<Partial<ServerRoleVoiceMint> & {
    homeConnectionDescriptorContinuityStore?: HomeConnectionDescriptorContinuityStore | null;
}> = {}) {

    // Configure
    log('Starting API...');

    // Start API
    const app = createApiServer();
    const irohIngress = installHomeIrohIngress(app);
    enableContentTypeParsers(app);
    await enableApiCompression(app);
    app.register(import('@fastify/cors'), createApiCorsOptions(process.env));
    await enableApiRateLimits(app, process.env);

    enableOptionalStatics(app);

    // Create typed provider
    enableSchemaValidation(app);
    const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as Fastify;

    // Enable features
    enableMonitoring(typed);
    enableErrorHandlers(typed);
    enableAuthentication(typed);

    // Socket relay services must be available before route composition so
    // server HTTP routes can open PMS relay tunnels without a test-only seam.
    const localServiceRuntimes = createLocalServiceRouteRuntimes(process.env);
    startSocket(typed, {
        resolveLocalServicePreviewContext: localServiceRuntimes.preview.resolvePreviewContext,
        homeConnectionDescriptorContinuityStore: params.homeConnectionDescriptorContinuityStore,
    });

    // Home search is I/O-free until an authenticated search demands its visible Session scopes.
    const homeSearchConfig = resolveHomeSearchRuntimeConfig(process.env);
    const homeSearch = homeSearchConfig
        ? startHomeSearchLifecycle({
            dbPath: resolveHomeSearchDbPath(homeSearchConfig.dataDir),
            homeServerIdentityId: async () => await getOrCreateServerIdentityId(process.env),
            storagePolicy: homeSearchConfig.storagePolicy,
            readCanonicalMessagesPage: readCanonicalSessionMessagesPage,
        })
        : null;

    // Routes
    registerApiRoutes(typed, {
        voiceBridgeCallbacksReady: params.voiceBridgeCallbacksReady,
        onHostedVoiceLeaseCommitted: params.onHostedVoiceLeaseCommitted,
        resolveHomeSearchCapability: homeSearch ? () => homeSearch.capability() : undefined,
        homeConnectionDescriptorContinuityStore: params.homeConnectionDescriptorContinuityStore,
        localServiceRuntimes,
    });
    if (homeSearch) {
        registerHomeSearchRoutes(typed, {
            service: homeSearch,
            resolveVisibleSessions: (accountId, authentication, scope) => readHomeSearchVisibleSessionConstraints({ accountId, authentication, scope }),
        });
        onShutdown('home-search', async () => { await homeSearch.stop(); });
    }

    // Start HTTP 
    const port = resolveConfiguredApiListenPort(process.env);
    await app.listen({ port, host: resolveApiListenHost(process.env) });
    await irohIngress.listen().catch(() => {
        log({ module: 'iroh', level: 'warn' }, 'Home Iroh ingress unavailable; ordinary HTTP remains available');
    });
    onShutdown('api:http', async () => {
        await app.close();
    });

    // End
    log('API ready on port http://localhost:' + port);
    return app;
}
