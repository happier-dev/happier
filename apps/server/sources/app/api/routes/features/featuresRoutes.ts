import { ServerRetentionPolicyV2Schema } from '@happier-dev/protocol/retention/serverRetentionPolicyV2';
import { type HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { type HomeHostFact } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { type HomeSearchCapabilities } from '@happier-dev/protocol/features/payload/capabilities/homeSearchCapabilities';
import { readHomeHostFact } from '@happier-dev/cli-common/process';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { type Fastify } from '../../types';

import { featuresSchema, type FeaturesResponse } from '@/app/features/types';
import { resolveFeaturesFromEnvReadOnly } from '@/app/features/registry';
import { admitImmutableResponse, readPreSerializedResponseJson } from '@/app/api/utils/enableSchemaValidation';
import { makeHttpEntityTag, matchesHttpIfNoneMatch } from '@/app/api/utils/httpEntityTag';
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import {
    applyPublicSignupProvisioningRestrictionsToFeaturesPayload,
} from "@/app/integrations/publicUrl/publicSignupProvisioningPolicy";
import { readCachedServerIdentityIdForHotPath } from "@/app/serverIdentity/serverIdentity";
import { readRetentionPolicyFromEnv } from '@/app/retention/config/readRetentionPolicyFromEnv';
import { retentionPolicyToPublicPolicy } from '@/app/retention/config/retentionPolicyToPublicPolicy';
import type { HomeIrohEndpointState } from '@/app/iroh/homeIrohEndpoint';
import {
    readCommittedHomeConnectionDescriptor,
    readHomeConnectionDescriptor,
} from '@/app/features/homeConnectionDescriptorPublication';
import type { HomeConnectionDescriptorContinuityStore } from '@/app/features/homeConnectionDescriptorContinuity';
import { resolveEffectiveHomeAuthMethods, type EffectiveHomeAuthMethodsResult } from '@/app/auth/methods/effectiveHomeAuthMethods';
import { toPublishedAuthMethods } from '@/app/auth/methods/effectiveAuthMethods';
import { deriveLegacySignupMethodsFromAuthMethods } from '@/app/features/authFeature';
import type { createHomeMailLinkTargetResolver } from '@/app/auth/email/homeAuthEmailDelivery';
import { isAuthEmailTransportConfigured, resolveAuthEmailReadiness } from '@/app/auth/email/resolveAuthEmailDelivery';
import { isRestrictedAuthTokenKind } from '@/app/api/utils/apiTokenRouteAdmission';
import { captureFastifyExceptionForSentry } from '@/app/monitoring/sentry';
import { readRequestHomeEnv, readRequestHomeGovernancePolicy } from '@/app/home/settings/requestHomeEnv';
import { registerServerGuestCliPayloadRoutes } from '@/app/runtime/serverGuestCliPayload';
import { readFileStorageAvailability } from '@/storage/blob/files';
import { createPrivateBrokerOperatorAppFacts } from '@/app/deployments/privateBroker/privateBrokerOperatorAppFacts';

export function featuresRoutes(app: Fastify, params: Readonly<{
    resolveHomeSearchCapability?: () => HomeSearchCapabilities | undefined;
    resolveAuthEmailApplicationLinkTarget?: ReturnType<typeof createHomeMailLinkTargetResolver>;
    /** Narrow injected Home Iroh state resolver for route tests; production reads the live owner. */
    resolveHomeIrohEndpointState?: () => HomeIrohEndpointState | Promise<HomeIrohEndpointState>;
    /** Startup-selected durable owner; null/absent means descriptor publication is unavailable. */
    homeConnectionDescriptorContinuityStore?: HomeConnectionDescriptorContinuityStore | null;
    /** OS boundary override for route tests. */
    resolveHomeHostFact?: (signal: AbortSignal) => Promise<HomeHostFact>;
}> = {}) {
    registerServerGuestCliPayloadRoutes(app);
    const featuresRateLimit = resolveApiHotEndpointRateLimit(process.env, "features");
    const hostFactAbort = new AbortController();
    let currentHomeHostFact: HomeHostFact = { kind: 'unknown' };
    const readBrokerOperatorApps = createPrivateBrokerOperatorAppFacts(process.env, hostFactAbort.signal);
    app.addHook('onClose', () => hostFactAbort.abort());
    void (params.resolveHomeHostFact ?? readHomeHostFact)(hostFactAbort.signal).then(
        (fact) => { currentHomeHostFact = fact; },
        () => { currentHomeHostFact = { kind: 'unknown' }; },
    );

    type AdmittedFeaturesCacheEntry = Readonly<{
        environmentPayload: Readonly<FeaturesResponse>;
        effectiveHomeMethods: EffectiveHomeAuthMethodsResult;
        serverIdentityId: string | null;
        homeHostFact: HomeHostFact | undefined;
        brokerOperatorChannelApps: string[] | undefined;
        homeSearch: HomeSearchCapabilities | undefined;
        fileStorage: ReturnType<typeof readFileStorageAvailability>;
        homeSearchKey: string;
        fileStorageKey: string;
        admittedPayload: FeaturesResponse;
        etag: string;
    }>;
    const admittedFeaturesCache: AdmittedFeaturesCacheEntry[] = [];
    const ADMITTED_FEATURES_CACHE_MAX_ENTRIES = 8;

    const sendFeaturesResponse = async (
        request: FastifyRequest,
        reply: FastifyReply,
        descriptorVisibility: 'public' | 'authenticated',
    ) => {
        let requestHomeEnv = process.env;
        let homeGovernancePolicy: Awaited<ReturnType<typeof readRequestHomeGovernancePolicy>> | undefined;
        let homeConfigSnapshotError: unknown;
        try {
            [requestHomeEnv, homeGovernancePolicy] = await Promise.all([
                readRequestHomeEnv(request),
                readRequestHomeGovernancePolicy(request),
            ]);
        } catch (error: unknown) {
            homeConfigSnapshotError = error;
        }
        const environmentPayload = resolveFeaturesFromEnvReadOnly(requestHomeEnv);
        const serverIdentityId = readCachedServerIdentityIdForHotPath(process.env);
        const homeSearch = params.resolveHomeSearchCapability?.();
        const fileStorage = readFileStorageAvailability();
        const effectiveDescriptorVisibility = descriptorVisibility === 'authenticated'
            && !isRestrictedAuthTokenKind(request.authTokenKind)
            ? 'authenticated'
            : 'public';
        const homeHostFact = effectiveDescriptorVisibility === 'authenticated'
            ? currentHomeHostFact
            : undefined;
        const brokerOperatorChannelApps = effectiveDescriptorVisibility === 'authenticated'
            ? readBrokerOperatorApps() : undefined;
        // Request-time read: the descriptor always reflects the current
        // endpoint lifecycle and is never cached beyond this response.
        const resolvedHomeConnectionDescriptorPromise: Promise<HomeConnectionDescriptorV1 | undefined> =
            params.homeConnectionDescriptorContinuityStore
                ? effectiveDescriptorVisibility === 'public'
                    ? readCommittedHomeConnectionDescriptor({
                        env: requestHomeEnv,
                        continuityStore: params.homeConnectionDescriptorContinuityStore,
                        ...(params.resolveHomeIrohEndpointState
                            ? { resolveIrohEndpointState: params.resolveHomeIrohEndpointState }
                            : {}),
                    })
                    : readHomeConnectionDescriptor({
                        env: requestHomeEnv,
                        continuityStore: params.homeConnectionDescriptorContinuityStore,
                        visibility: effectiveDescriptorVisibility,
                        ...(params.resolveHomeIrohEndpointState
                            ? { resolveIrohEndpointState: params.resolveHomeIrohEndpointState }
                            : {}),
                    })
                : Promise.resolve(undefined);
        const effectiveHomeMethodsPromise: Promise<EffectiveHomeAuthMethodsResult> = homeConfigSnapshotError !== undefined
            ? (() => {
                app.log.error({ err: homeConfigSnapshotError }, 'Failed to resolve the Home authentication policy for public features');
                captureFastifyExceptionForSentry(homeConfigSnapshotError, request);
                return Promise.resolve({ status: 'unavailable' as const });
            })()
            : (async (): Promise<EffectiveHomeAuthMethodsResult> => {
                const resolveLinkTarget = params.resolveAuthEmailApplicationLinkTarget;
                const emailDeliveryReady = await resolveAuthEmailReadiness({
                    transportReady: isAuthEmailTransportConfigured(requestHomeEnv),
                    resolveApplicationLinkTarget: resolveLinkTarget
                        ? () => resolveLinkTarget(requestHomeEnv, () => resolvedHomeConnectionDescriptorPromise)
                        : null,
                });
                return await resolveEffectiveHomeAuthMethods({
                    env: requestHomeEnv,
                    emailDeliveryReady,
                    homeGovernancePolicy,
                });
            })().catch((error: unknown) => {
                app.log.error({ err: error }, 'Failed to resolve the Home authentication policy for public features');
                captureFastifyExceptionForSentry(error, request);
                return { status: 'unavailable' as const };
            });
        const [effectiveHomeMethods, resolvedHomeConnectionDescriptor] = await Promise.all([
            effectiveHomeMethodsPromise,
            resolvedHomeConnectionDescriptorPromise,
        ]);

        const hasPublicProvisionDenyConfig =
            typeof requestHomeEnv.HAPPIER_AUTH_PUBLIC_PROVISION_DENY_METHODS === 'string'
            && requestHomeEnv.HAPPIER_AUTH_PUBLIC_PROVISION_DENY_METHODS.trim().length > 0;
        const canUseAdmittedCache =
            resolvedHomeConnectionDescriptor === undefined
            && !hasPublicProvisionDenyConfig
            && effectiveHomeMethods.status === 'ready';
        let computedHomeSearchKey: string | undefined;
        let computedFileStorageKey: string | undefined;
        const getHomeSearchKey = () => (computedHomeSearchKey ??= homeSearch === undefined ? '' : JSON.stringify(homeSearch));
        const getFileStorageKey = () => (computedFileStorageKey ??= fileStorage === undefined ? '' : JSON.stringify(fileStorage));

        reply.header("Cache-Control", "no-store");
        if (canUseAdmittedCache) {
            for (let i = 0; i < admittedFeaturesCache.length; i += 1) {
                const entry = admittedFeaturesCache[i]!;
                if (
                    entry.environmentPayload === environmentPayload
                    && entry.effectiveHomeMethods === effectiveHomeMethods
                    && entry.serverIdentityId === serverIdentityId
                    && entry.homeHostFact === homeHostFact
                    && entry.brokerOperatorChannelApps === brokerOperatorChannelApps
                    && (entry.homeSearch === homeSearch || entry.homeSearchKey === getHomeSearchKey())
                    && (entry.fileStorage === fileStorage || entry.fileStorageKey === getFileStorageKey())
                ) {
                    if (i > 0) {
                        admittedFeaturesCache.splice(i, 1);
                        admittedFeaturesCache.unshift(entry);
                    }
                    reply.header("ETag", entry.etag);
                    if (matchesHttpIfNoneMatch(request.headers["if-none-match"], entry.etag)) {
                        return reply.code(304).send();
                    }
                    return reply.send(entry.admittedPayload);
                }
            }
        }

        const effectiveDecisions = effectiveHomeMethods.status === 'ready'
            ? effectiveHomeMethods.decisions
            : [];
        // The synchronous assembler only knows the deployment sign-in service;
        // this route publishes the Home's effective value — the same persisted
        // narrowing it already resolves for the method catalog — and withholds
        // the service while the Home policy is unreadable, exactly like auth entry.
        const signInService = effectiveHomeMethods.status === 'ready'
            ? effectiveHomeMethods.signInService ?? undefined
            : undefined;
        const payload = (() => {
                const methods = effectiveHomeMethods.status === 'ready'
                    ? toPublishedAuthMethods(effectiveDecisions)
                    : undefined;
                const isEnabled = (methodId: string, actionId: 'login' | 'provision'): boolean =>
                    effectiveDecisions.some((decision) =>
                        decision.id === methodId && decision.actions.some((action) =>
                            action.id === actionId && action.enabled));
                const priorAuth = environmentPayload.capabilities.auth;
                const priorAuthWithoutStructuredMethods = { ...priorAuth };
                delete priorAuthWithoutStructuredMethods.methods;
                const autoRedirect = priorAuth.ui?.autoRedirect;
                const autoRedirectMethodId = String(autoRedirect?.providerId ?? '').trim().toLowerCase();
                const autoRedirectStillEnabled = autoRedirect?.enabled === true
                    && methods !== undefined
                    && methods.some((method) => method.id === autoRedirectMethodId
                        && method.actions.some((action) => action.enabled
                            && (action.id === 'login' || action.id === 'provision')));
                return {
                    ...environmentPayload,
                    signInService,
                    features: {
                        ...environmentPayload.features,
                        auth: {
                            ...environmentPayload.features.auth,
                            mtls: { enabled: isEnabled('mtls', 'login') },
                            login: {
                                ...environmentPayload.features.auth.login,
                                keyChallenge: { enabled: isEnabled('key_challenge', 'login') },
                            },
                        },
                    },
                    capabilities: {
                        ...environmentPayload.capabilities,
                        ...(brokerOperatorChannelApps && environmentPayload.capabilities.plugins ? {
                            plugins: { ...environmentPayload.capabilities.plugins, brokerOperatorChannelApps },
                        } : {}),
                        auth: {
                            ...priorAuthWithoutStructuredMethods,
                            ...(methods !== undefined ? { methods } : {}),
                            signup: methods === undefined
                                ? priorAuth.signup
                                : {
                                    ...priorAuth.signup,
                                    methods: deriveLegacySignupMethodsFromAuthMethods(
                                        methods,
                                        priorAuth.signup?.methods?.map(({ id }) => id),
                                    ),
                                },
                            login: {
                                ...priorAuth.login,
                                methods: priorAuth.login?.methods?.map(({ id }) => ({
                                    id,
                                    enabled: isEnabled(id, 'login'),
                                })),
                            },
                            ...(autoRedirect ? {
                                ui: {
                                    ...priorAuth.ui,
                                    autoRedirect: {
                                        ...autoRedirect,
                                        enabled: autoRedirectStillEnabled,
                                        providerId: autoRedirectStillEnabled ? autoRedirect.providerId : null,
                                    },
                                },
                            } : {}),
                        },
                    },
                };
            })();
        const assembledResponse = applyPublicSignupProvisioningRestrictionsToFeaturesPayload({
            payload: {
                ...payload,
                ...(resolvedHomeConnectionDescriptor ? { homeConnectionDescriptor: resolvedHomeConnectionDescriptor } : {}),
                ...(homeHostFact ? { homeHostFact } : {}),
                capabilities: {
                    ...payload.capabilities,
                    ...(fileStorage ? { fileStorage } : {}),
                    serverIdentity: { serverIdentityId },
                    ...(homeSearch ? { homeSearch } : {}),
                },
            },
            env: requestHomeEnv,
            requestIp: request.ip,
        });
        if (canUseAdmittedCache) {
            const admittedPayload = admitImmutableResponse(featuresSchema, assembledResponse);
            const etag = makeHttpEntityTag(readPreSerializedResponseJson(admittedPayload) ?? JSON.stringify(admittedPayload));
            admittedFeaturesCache.unshift({
                environmentPayload,
                effectiveHomeMethods,
                serverIdentityId,
                homeHostFact,
                brokerOperatorChannelApps,
                homeSearch,
                fileStorage,
                homeSearchKey: getHomeSearchKey(),
                fileStorageKey: getFileStorageKey(),
                admittedPayload,
                etag,
            });
            if (admittedFeaturesCache.length > ADMITTED_FEATURES_CACHE_MAX_ENTRIES) {
                admittedFeaturesCache.length = ADMITTED_FEATURES_CACHE_MAX_ENTRIES;
            }
            reply.header("ETag", etag);
            if (matchesHttpIfNoneMatch(request.headers["if-none-match"], etag)) {
                return reply.code(304).send();
            }
            return reply.send(admittedPayload);
        }
        const etag = makeHttpEntityTag(JSON.stringify(assembledResponse));
        reply.header("ETag", etag);
        if (matchesHttpIfNoneMatch(request.headers["if-none-match"], etag)) {
            return reply.code(304).send();
        }
        return reply.send(assembledResponse);
    };

    app.get(
        '/v2/retention-policy',
        {
            schema: {
                response: {
                    200: ServerRetentionPolicyV2Schema,
                },
            },
            config: {
                rateLimit: resolveApiHotEndpointRateLimit(process.env, 'features'),
            },
        },
        // The Home's effective rules, the same the worker sweeps with (plan §3.6).
        async (request, reply) => reply.send(
            retentionPolicyToPublicPolicy(readRetentionPolicyFromEnv(await readRequestHomeEnv(request))),
        ),
    );

    app.get(
        '/v1/features',
        {
            schema: {
                response: {
                    200: featuresSchema,
                },
            },
            config: {
                rateLimit: featuresRateLimit,
            },
        },
        async (request, reply) => await sendFeaturesResponse(request, reply, 'public'),
    );

    app.get(
        '/v1/features/authenticated',
        {
            preHandler: app.authenticate,
            schema: {
                response: {
                    200: featuresSchema,
                },
            },
            config: {
                allowApiToken: true,
                restrictedCredentialBinding: { scope: "account" },
                rateLimit: featuresRateLimit,
            },
        },
        async (request, reply) => await sendFeaturesResponse(request, reply, 'authenticated'),
    );
}
