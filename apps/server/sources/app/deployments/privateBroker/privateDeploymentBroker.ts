import { createWorkosHostedBrokerContribution } from '@/app/integrations/workos/workosHostedBroker';
import { BROKER_JOBS_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { createRequestAbortSignal } from '@/app/api/utils/createRequestAbortSignal';
import { createHash, timingSafeEqual } from 'node:crypto';
import fastify, { type FastifyRequest } from 'fastify';
import { z } from 'zod/mini';

import { readDeploymentTargetInspectionV1 } from '@happier-dev/deployments';
import { isDeploymentRollbackSourceEligibleV1 } from '@happier-dev/deployments/contracts/v1';
import { BROKER_OAUTH_CALLBACK_ROUTE_V1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { verifyAccountPqCurrentBinding } from '@happier-dev/protocol/crypto/accountPqCurrentBinding';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { openPrivateBrokerCredentialV1, type PrivateBrokerPublicKeyV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import {
    createBrokerOperationSigningInputV1, PrivateBrokerCredentialBindingV1Schema,
    DEPLOYMENT_BROKER_PRIVATE_INSPECT_HTTP_PATH_V1, DEPLOYMENT_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1,
    PrivateBrokerTargetPinV1Schema, PRIVATE_VERCEL_BROKER_PLUGIN_ID, SignedPrivateBrokerOperationV1Schema,
    type PrivateBrokerInspectionRequestV1, type PrivateBrokerTargetPinV1,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentRevisionV1Schema } from '@happier-dev/protocol/deployments/deploymentIdentifiersV1';
import { PrivateBrokerDataViewPinV1Schema } from '@happier-dev/protocol/dataViews/privateBrokerDataViewV1';
import {
    DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1, DEPLOYMENT_BROKER_PRIVATE_OBSERVE_HTTP_PATH_V1,
    DEPLOYMENT_BROKER_PRIVATE_CANCEL_HTTP_PATH_V1,
    PrivateBrokerEffectResultV1Schema, PrivateBrokerObserveRequestV1Schema,
    SignedPrivateBrokerEffectV1Schema, createBrokerEffectSigningInputV1, isPrivateBrokerEffectPendingV1,
} from '@happier-dev/protocol/deployments/deploymentBrokerEffectV1';
import { normalizeScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';

import type { HostedBrokerOperatorOptions } from '@/app/plugins/readHostedBrokerContributions';
import { createHostedDeploymentHttp, prepareHostedDeploymentTargetRead } from '@/app/workers/hostedDeploymentTargetRead';
import { DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1, DeploymentBrokerAccountCloseV1Schema,
    DeploymentBrokerGrantCloseV1Schema, DeploymentBrokerGrantEffectV1Schema,
    SignedDeploymentBrokerGrantMutationV1Schema, openDeploymentBrokerGrantCredentialV1 } from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';
import { createPrivateDeploymentPress } from './privateDeploymentJobs';
import { BrokerRentalAccountCloseV1Schema } from './privateBrokerRentalWire';
import { createBrokerRentalAdministration } from './privateBrokerRentalAdministration';
import { registerBrokerMachineRepair } from './privateBrokerMachineRepair';
import { registerBrokerRentalClosePreview } from './privateBrokerRentalControl';
import { createPrivateBrokerSavedSecretWithdrawal } from './privateBrokerSavedSecretWithdrawal';
import { createPrivateBrokerRentalPress } from './privateBrokerRentals';
import { createPrivateDeploymentGrant, digestDeploymentBrokerGrantEffect, projectPrivateVercelGrantEffect } from './privateDeploymentGrant';
import { closeBrokerAccount } from './privateBrokerAccountStore';
import { connectPrivateBrokerStore, type BrokerTargetPin } from './privateBrokerStore';
import { PrivateWebhookBrokerPinSchema } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import { registerPrivateWebhookBroker } from './privateWebhookBroker';
import { createPrivateGscOAuth, type PrivateGscOAuthSettings } from './privateGscOAuth';
import { registerPrivateBrokerJobRoutes, type HostedBrokerContribution } from './privateBrokerJobs';
import { registerPrivateBrokerDataViewRoutes } from './privateBrokerDataView';
import { registerPrivateProvisionBrokerRoutes, type PrivateProvisionBrokerKey } from './privateProvisionBrokerRoutes';
import { connectPrivateProvisionBrokerStore } from './privateProvisionBrokerStore';
import { brokerFailure as failure, brokerUnavailable as unavailable, brokerUncertain as uncertain, runPrivateBrokerOperation, verifyBrokerRequest } from './runPrivateBrokerOperation';
import { readPlatformDeploymentTarget } from '@/app/workers/platformTargetRole';
import {
    cancelPrivateBrokerDeploymentEffect, observePrivateBrokerDeploymentEffect, projectPrivateBrokerVercelInspection,
    runPrivateBrokerDeploymentEffect,
} from '@/app/workers/privateBrokerVercel';

const vercel = `${PRIVATE_VERCEL_BROKER_PLUGIN_ID}/vercel` as const;
const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest();

function matchesDeploymentPin(input: PrivateBrokerTargetPinV1, target: unknown): boolean {
    const { projectSourceId, sourceRevision, providerAccountId, providerProjectId, repository, providerEnvironment } = input;
    return createCanonicalJsonSigningInput({
        projectSourceId, sourceRevision, providerAccountId, providerProjectId, repository, providerEnvironment,
    }) === createCanonicalJsonSigningInput(target);
}

type WorkerBrokerSettings = Readonly<{
    databaseUrl: string;
    brokerId: string;
    submissionTokens: readonly Readonly<{ homeId: string; token: string }>[];
    key: PrivateBrokerPublicKeyV1 & Readonly<{ privateKey: Uint8Array }>;
    /** Only for Workflows people signed while one of these was the current key. */
    previousKeys?: readonly PrivateProvisionBrokerKey[];
    fetchProvider?: typeof fetch;
    resolveProviderAddresses?: import('@/app/net/outboundIdentityFetch').ResolveAddresses;
    gscOAuth?: PrivateGscOAuthSettings;
    oauthCallbackUrl?: string;
    oauthAppCallbackUrl?: string;
    growthMediaEnv?: NodeJS.ProcessEnv;
    restoredAt?: number;
    proofLifetimeMs?: number;
    rentalOperatorSigningPublicKey?: string;
    rentalReceiptSeed?: Uint8Array;
    hostedContributions?: readonly HostedBrokerContribution[];
    operatorApps?: HostedBrokerOperatorOptions['operatorApps'];
    openOperatorWebSocket?: HostedBrokerOperatorOptions['openOperatorWebSocket'];
    analyticsEnv?: NodeJS.ProcessEnv;
    databaseEnv?: NodeJS.ProcessEnv;
    computeEnv?: NodeJS.ProcessEnv;
}>;

const brokerPinFields = {
    binding: PrivateBrokerCredentialBindingV1Schema,
    proofLifetimeMs: DeploymentRevisionV1Schema,
};

const privateBrokerPinSchema = z.union([
    z.strictObject({
        ...brokerPinFields, target: z.union([PrivateBrokerTargetPinV1Schema, PrivateBrokerDataViewPinV1Schema]),
        accountRecoveryPublicKey: z.string(), enrollment: z.unknown(),
    }),
    z.strictObject({
        ...brokerPinFields, target: PrivateWebhookBrokerPinSchema, webhookSigningPublicKey: z.string().check(z.refine(
            key => decodeCanonicalBase64UrlFixedLength(key, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES) !== null,
        )),
    }),
    z.strictObject({
        ...brokerPinFields, target: PrivateBrokerDataViewPinV1Schema, dataViewSigningPublicKey: z.string().check(z.refine(
            key => decodeCanonicalBase64UrlFixedLength(key, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES) !== null,
        )),
    }),
]);

/** Operator-only enrollment, with a signing-only key option for Data Views. */
export async function registerPrivateBrokerCredential(databaseUrl: string, raw: unknown, brokerId?: string) {
    const input = privateBrokerPinSchema.parse(raw);
    const { binding, proofLifetimeMs, target } = input;
    if (brokerId !== undefined && binding.brokerId !== brokerId) throw new Error('Operator package targets another broker');
    const repository = 'repository' in target ? normalizeScmHostingRepositoryIdentity(target.repository) : null;
    if ('repository' in target && !repository) throw new Error('Invalid broker repository pin');
    let accountSigningPublicKey: string;
    if ('dataViewSigningPublicKey' in input) {
        accountSigningPublicKey = input.dataViewSigningPublicKey;
    } else if ('webhookSigningPublicKey' in input) {
        accountSigningPublicKey = input.webhookSigningPublicKey;
    } else {
        const proof = await verifyAccountPqCurrentBinding(input.enrollment, {
            homeId: binding.homeId, accountId: binding.accountId, ed25519Pk: input.accountRecoveryPublicKey,
        });
        if (!proof) throw new Error('Invalid broker Account enrollment proof');
        accountSigningPublicKey = proof.binding.mlDsa65Pk;
    }
    const targetPin = 'repository' in target && repository ? { ...target, repository } : target;
    const store = await connectPrivateBrokerStore(databaseUrl);
    try {
        await store.pin(binding, targetPin, accountSigningPublicKey, proofLifetimeMs);
    } finally {
        await store.close();
    }
    return { binding, target: targetPin, accountSigningPublicKey, proofLifetimeMs };
}

export async function createPrivateDeploymentBroker(settings: WorkerBrokerSettings) {
    if (settings.rentalOperatorSigningPublicKey && !decodeCanonicalBase64UrlFixedLength(
        settings.rentalOperatorSigningPublicKey, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES,
    )) throw new Error('Invalid Broker rental operator Account signing key');
    const tokens = settings.submissionTokens.map(({ homeId, token }) => ({ homeId, digest: hash(token) }));
    if (new Set(settings.submissionTokens.map(({ token }) => token)).size !== tokens.length) {
        throw new Error('Private deployment broker submission tokens must be unique');
    }
    const authenticatedHomes = new WeakMap<FastifyRequest, string>();
    const store = await connectPrivateBrokerStore(settings.databaseUrl);
    const app = fastify({ logger: false });
    let gscOAuth: Awaited<ReturnType<typeof createPrivateGscOAuth>> | undefined;
    app.addHook('onClose', async () => {
        try {
            await gscOAuth?.callback.close();
        } finally {
            await store.close();
        }
    });
    app.addHook('onRequest', (request, reply, done) => {
        if (settings.oauthCallbackUrl && request.method === 'GET' && request.routeOptions.url === BROKER_OAUTH_CALLBACK_ROUTE_V1) {
            done();
            return;
        }
        const auth = request.headers.authorization;
        const submitted = auth?.startsWith('Bearer ') ? hash(auth.slice(7)) : null;
        const authenticated = submitted && tokens.find(({ digest }) => timingSafeEqual(digest, submitted));
        if (!authenticated) {
            void reply.code(403).send(unavailable());
            return;
        }
        authenticatedHomes.set(request, authenticated.homeId);
        done();
    });
    app.setErrorHandler((_error, _request, reply) => reply.code(503).send(unavailable()));
    const authenticatedHome = (request: FastifyRequest) => authenticatedHomes.get(request);
    const grant = createPrivateDeploymentGrant(store, settings);
    registerBrokerRentalClosePreview(app, store, settings.brokerId, authenticatedHome);
    registerPrivateWebhookBroker(app, store, { ...settings, authenticatedHome });
    registerPrivateBrokerDataViewRoutes(app, store, { ...settings, authenticatedHome });
    try {
        const { proofLifetimeMs } = settings;
        const rentals = proofLifetimeMs === undefined ? undefined
            : createPrivateBrokerRentalPress(store, { ...settings, proofLifetimeMs, authenticatedHome });
        let entriesOfHomeChanged: ((homeId: string) => Promise<void>) | undefined;
        if (proofLifetimeMs !== undefined && rentals) {
            rentals.register(app);
            registerBrokerMachineRepair(app, store, { ...settings, proofLifetimeMs, authenticatedHome });
            const deployments = createPrivateDeploymentPress(store, { ...settings, proofLifetimeMs, authenticatedHome });
            app.addHook('preValidation', async request => {
                if (request.method === 'POST' && request.routeOptions.url === BROKER_JOBS_PATH_V1) deployments.unwrapStop(request);
            });
            const rentalAdministration = createBrokerRentalAdministration(store, { ...settings, proofLifetimeMs, authenticatedHome });
            const savedSecretWithdrawal = createPrivateBrokerSavedSecretWithdrawal(store, { ...settings, proofLifetimeMs, authenticatedHome });
            entriesOfHomeChanged = registerPrivateBrokerJobRoutes(app, store, { ...settings, proofLifetimeMs, authenticatedHome,
                runBuiltInPress: (job, request, reply, fetchProvider) => savedSecretWithdrawal(job, request, reply)
                    ?? deployments.press(job, request, reply, fetchProvider)
                    ?? rentalAdministration(job, request, reply, fetchProvider)
                    ?? rentals.press(job, request, reply, fetchProvider),
                runBuiltInScheduled: rentals.scheduled,
                hostedContributions: [createWorkosHostedBrokerContribution(), ...(settings.hostedContributions ?? [])],
            });
        }
        const provisionStore = await connectPrivateProvisionBrokerStore(store.pool);
        registerPrivateProvisionBrokerRoutes(app, { ...settings, store: provisionStore, authenticatedHome });
        if (settings.gscOAuth) {
            gscOAuth = await createPrivateGscOAuth(store, {
                ...settings.gscOAuth, brokerId: settings.brokerId, key: settings.key,
                fetcher: settings.fetchProvider ?? fetch,
            });
            gscOAuth.registerEffects(app, authenticatedHome);
        }
        app.post(DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1, async (request, reply) => {
            const signed = BrokerRentalAccountCloseV1Schema.safeParse(request.body);
            const plain = signed.success ? undefined : DeploymentBrokerAccountCloseV1Schema.safeParse(request.body);
            const close = signed.success ? signed.data : plain?.success ? plain.data : undefined;
            if (!close) return reply.code(400).send(unavailable());
            const { homeId, accountId } = close;
            if (homeId !== authenticatedHome(request)) return reply.code(403).send(unavailable());
            const signal = createRequestAbortSignal(reply);
            const authorized = signed.success ? await rentals?.authorizeClose(signed.data.rentalPress, { homeId, accountId }, signal) : undefined;
            if (signed.success && !authorized?.ok) return reply.code(403).send(authorized ?? unavailable());
            const closed = await closeBrokerAccount(store.pool, { homeId, accountId }, async client => {
                await store.eraseAccountCredentials(client, homeId, accountId);
                await provisionStore.eraseAccountForms(client, homeId, accountId);
            }).then(() => true, () => false);
            if (!closed) return reply.code(503).send(uncertain());
            await entriesOfHomeChanged?.(homeId);
            const deletion = authorized?.ok ? await authorized.deleteNamed().catch(() => uncertain()) : undefined;
            const cleanup = await rentals?.closeAccount(homeId, accountId, signal).catch(() => uncertain());
            if (deletion && (!deletion.ok || !deletion.result.rentals.every(result => 'availability' in result && result.availability === 'absent'))) {
                return reply.code(503).send(deletion.ok ? unavailable() : deletion);
            }
            if (cleanup && !cleanup.ok) return reply.code(503).send(cleanup);
            const rentalCleanupPending = cleanup?.result.rentals.some(result => !('availability' in result && result.availability === 'absent'));
            return { ok: true as const, ...(deletion ? { rentals: deletion } : cleanup ? { rentals: cleanup } : {}),
                ...(rentalCleanupPending ? { rentalCleanupPending: true } : {}) };
        });
    } catch (error) {
        await app.close().catch(() => undefined);
        throw error;
    }

    async function runInspection(input: PrivateBrokerInspectionRequestV1,
        binding: Parameters<typeof store.readActiveCredentialEnvelope>[0], target: BrokerTargetPin, signal: AbortSignal,
    ) {
        const envelope = await store.readActiveCredentialEnvelope(binding, target).catch(() => undefined);
        const credential = envelope && await openPrivateBrokerCredentialV1(settings.key, input, envelope);
        if (!credential || signal.aborted) return unavailable();
        let responseLost = false;
        const read = prepareHostedDeploymentTargetRead(vercel, credential,
            { kind: 'inspect', input: projectPrivateBrokerVercelInspection(input) },
            signal, settings.fetchProvider, () => { responseLost = true; });
        try {
            const output = await read();
            return responseLost ? uncertain() : readDeploymentTargetInspectionV1(output);
        } catch (error) {
            return responseLost ? uncertain() : isPluginError(error) ? failure(error.code) : unavailable();
        }
    }

    for (const [path, inspection] of [[DEPLOYMENT_BROKER_PRIVATE_INSPECT_HTTP_PATH_V1, true], [DEPLOYMENT_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1, false]] as const) {
        app.post(path, async (request, reply) => {
            if (!inspection) {
                const signedGrant = SignedDeploymentBrokerGrantMutationV1Schema.safeParse(request.body);
                const closeGrant = DeploymentBrokerGrantCloseV1Schema.safeParse(request.body);
                const grantMutation = signedGrant.success ? signedGrant.data : closeGrant.success ? closeGrant.data : null;
                if (grantMutation) {
                    const result = await grant.mutate(grantMutation, authenticatedHome(request)).catch(() => null);
                    if (!result) return reply.code(503).send(uncertain());
                    return result.ok ? result : reply.code(result.errorCode === 'broker_signer_unavailable' ? 403 : 409).send(result);
                }
            }
            const parsed = SignedPrivateBrokerOperationV1Schema.safeParse(request.body);
            if (!parsed.success) return reply.code(400).send(unavailable());
            const { request: input, signature } = parsed.data;
            if (input.homeId !== authenticatedHome(request)) return reply.code(403).send(unavailable());
            if ((input.operation === 'vercel.inspect') !== inspection || input.brokerId !== settings.brokerId) {
                return reply.code(400).send(unavailable());
            }
            const binding = await store.read(input.resourceId).catch(() => null);
            if (binding === null) return reply.code(503).send(uncertain());
            if (!binding || input.accountId !== binding.scope.accountId) {
                return reply.code(403).send(failure('broker_signer_unavailable'));
            }
            if (!matchesDeploymentPin(input, binding.target)) {
                return reply.code(403).send(unavailable());
            }
            const message = createBrokerOperationSigningInputV1(input);
            const refusal = await verifyBrokerRequest(binding, input, signature, message);
            if (refusal) return reply.code(refusal.status).send(refusal.result);
            if (input.operation !== 'vercel.inspect') {
                if (input.operation !== 'withdraw' && !await openPrivateBrokerCredentialV1(settings.key, input, input.envelope)) {
                    return reply.code(400).send(unavailable());
                }
                const committed = await store.mutate(input).catch(() => null);
                if (committed === null) return reply.code(503).send(uncertain());
                return committed ? { ok: true, resourceRevision: input.resourceRevision }
                    : reply.code(409).send(unavailable());
            }
            const controller = new AbortController();
            const abort = () => controller.abort();
            reply.raw.once('close', abort);
            if (reply.raw.destroyed) controller.abort();
            try {
                const result = await runInspection(input, { ...binding.scope, resourceRevision: input.resourceRevision },
                    binding.target, controller.signal);
                return 'errorCode' in result ? reply.code(409).send(result) : result;
            } finally {
                reply.raw.off('close', abort);
            }
        });
    }
    app.post(DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1, async (request, reply) => {
        const grantEffect = DeploymentBrokerGrantEffectV1Schema.safeParse(request.body);
        if (grantEffect.success) {
            const controller = new AbortController();
            const abort = () => controller.abort();
            reply.raw.once('close', abort);
            if (reply.raw.destroyed) controller.abort();
            try {
                const result = await grant.deploy(grantEffect.data, authenticatedHome(request), controller.signal);
                return 'errorCode' in result ? reply.code(409).send(result) : result;
            } finally {
                reply.raw.off('close', abort);
            }
        }
        const parsed = SignedPrivateBrokerEffectV1Schema.safeParse(request.body);
        if (!parsed.success || parsed.data.request.brokerId !== settings.brokerId) {
            return reply.code(400).send(unavailable());
        }
        const { request: input, signature } = parsed.data;
        if (input.homeId !== authenticatedHome(request)) return reply.code(403).send(unavailable());
        const binding = await store.read(input.resourceId).catch(() => null);
        if (binding === null) return reply.code(503).send(uncertain());
        if (!binding || input.accountId !== binding.scope.accountId) {
            return reply.code(403).send(failure('broker_signer_unavailable'));
        }
        if (!matchesDeploymentPin(input, binding.target)) {
            return reply.code(403).send(unavailable());
        }
        const message = createBrokerEffectSigningInputV1(input);
        const refusal = await verifyBrokerRequest(binding, input, signature, message);
        if (refusal) return reply.code(refusal.status).send(refusal.result);

        const controller = new AbortController();
        const abort = () => controller.abort();
        reply.raw.once('close', abort);
        if (reply.raw.destroyed) controller.abort();
        try {
            const result = await runPrivateBrokerOperation({
                store, request: input, digest: hash(message).toString('base64url'), signal: controller.signal,
                success: PrivateBrokerEffectResultV1Schema,
                async run(envelope) {
                    let priorProviderDeploymentId;
                    if (input.operation === 'vercel.rollback') {
                        const prior = await store.readOutcome(input.priorDeploymentId);
                        const receipt = PrivateBrokerEffectResultV1Schema.safeParse(prior?.result);
                        if (!receipt.success || prior?.resource_id !== input.resourceId
                            || receipt.data.environmentId !== input.environmentId
                            // A consumed acknowledgement is immutable. Home admits rollback only from retained
                            // serving history, including a deployment that settled after this acknowledgement.
                            || !(isPrivateBrokerEffectPendingV1(receipt.data.result.state)
                                || isDeploymentRollbackSourceEligibleV1(receipt.data.result.state))
                            || !receipt.data.result.providerDeploymentId) return failure('deployment_conflict');
                        priorProviderDeploymentId = receipt.data.result.providerDeploymentId;
                    }
                    const credential = envelope && await openPrivateBrokerCredentialV1(settings.key, input, envelope);
                    if (!credential) return unavailable();
                    const http = createHostedDeploymentHttp(readPlatformDeploymentTarget(vercel), credential,
                        settings.fetchProvider ?? globalThis.fetch);
                    return runPrivateBrokerDeploymentEffect(input, { http, signal: controller.signal, now: Date.now },
                        priorProviderDeploymentId);
                },
            });
            return 'errorCode' in result ? reply.code(409).send(result) : result;
        } finally {
            reply.raw.off('close', abort);
        }
    });
    const registerConsumedEffectLifecycleRoute = (path: string, mode: 'observe' | 'cancel') => {
        app.post(path, async (request, reply) => {
            const parsed = PrivateBrokerObserveRequestV1Schema.safeParse(request.body);
            if (!parsed.success) return reply.code(400).send(unavailable());
            const { effect: input, providerDeploymentId } = parsed.data;
            const isGrant = 'role' in input;
            if (input.homeId !== authenticatedHome(request) || (!isGrant && input.brokerId !== settings.brokerId)) {
                return reply.code(403).send(unavailable());
            }
            // The original effect digest and authenticated Home address the consumed acknowledgement.
            const digest = isGrant ? digestDeploymentBrokerGrantEffect(input)
                : hash(createBrokerEffectSigningInputV1(input)).toString('base64url');
            let retained: Awaited<ReturnType<typeof store.readConsumedEffectCustody>>;
            try {
                retained = await store.readConsumedEffectCustody(input, digest);
            } catch {
                return reply.code(503).send(uncertain());
            }
            const acknowledgement = PrivateBrokerEffectResultV1Schema.safeParse(retained?.result);
            if (!retained || (isGrant && retained.grant_binding?.scope.brokerId !== settings.brokerId)
                || !acknowledgement.success || acknowledgement.data.environmentId !== input.environmentId
                || !isPrivateBrokerEffectPendingV1(acknowledgement.data.result.state)
                || acknowledgement.data.result.providerDeploymentId !== providerDeploymentId) {
                return reply.code(403).send(unavailable());
            }
            if (retained.withdrawn) return reply.code(409).send(failure('broker_credential_withdrawn'));
            if (!retained.envelope) return reply.code(409).send(failure('broker_credential_changed'));
            const binding = retained.grant_binding;
            const custody = isGrant
                ? binding && {
                    effect: projectPrivateVercelGrantEffect(input, binding.target.grant),
                    credential: await openDeploymentBrokerGrantCredentialV1(settings.key,
                        { ...binding.scope, resourceRevision: input.resourceRevision }, binding.target.grant,
                        binding.signing_public_key, retained.envelope),
                }
                : { effect: input, credential: await openPrivateBrokerCredentialV1(settings.key, input, retained.envelope) };
            if (!custody?.credential) return reply.code(409).send(unavailable());

            const controller = new AbortController();
            const abort = () => controller.abort();
            reply.raw.once('close', abort);
            if (reply.raw.destroyed) controller.abort();
            try {
                let responseLost = false;
                const http = createHostedDeploymentHttp(readPlatformDeploymentTarget(vercel), custody.credential,
                    settings.fetchProvider ?? globalThis.fetch, mode === 'observe' ? () => { responseLost = true; } : undefined);
                const result = mode === 'cancel'
                    ? await cancelPrivateBrokerDeploymentEffect(custody.effect, acknowledgement.data.result.providerDeploymentId,
                        { http, signal: controller.signal, now: Date.now })
                    : await observePrivateBrokerDeploymentEffect(custody.effect, acknowledgement.data.result.providerDeploymentId,
                        { http, signal: controller.signal, now: Date.now });
                if (responseLost) return reply.code(503).send(uncertain());
                return 'errorCode' in result ? reply.code(409).send(result) : result;
            } finally {
                reply.raw.off('close', abort);
            }
        });
    };
    registerConsumedEffectLifecycleRoute(DEPLOYMENT_BROKER_PRIVATE_OBSERVE_HTTP_PATH_V1, 'observe');
    registerConsumedEffectLifecycleRoute(DEPLOYMENT_BROKER_PRIVATE_CANCEL_HTTP_PATH_V1, 'cancel');
    return { app, gscOAuth, close: () => app.close() };
}
