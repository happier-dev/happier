import { createHash, randomBytes } from 'node:crypto';
import fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { z } from 'zod/mini';

import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { createFetchPluginHttpRuntime } from '@happier-dev/cli-common/plugins/http';
import { generatePkceCodes } from '@happier-dev/cli-common/connectedAccounts';
import { buildOAuthAuthorizationCodeUrl } from '@happier-dev/plugin-sdk/connected-accounts';
import { fetchHostedGscSync } from '@happier-dev/plugins-seo/hosted';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { GSC_OAUTH_AUTHORIZE_URL, GSC_OAUTH_SCOPE } from '@happier-dev/plugins-seo/identity';
import {
    openPrivateBrokerCredentialV1, sealPrivateBrokerCredentialV1, type PrivateBrokerPublicKeyV1,
} from '@happier-dev/protocol/crypto/xWingBoxV1';
import { PrivateBrokerCredentialBindingV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import {
    createPrivateGscOAuthSigningInput, PRIVATE_BROKER_GSC_EFFECT_PATH,
    PrivateGscArmConsentSchema, PrivateGscOAuthEnrollmentSchema, PrivateGscWithdrawalResultSchema, SignedPrivateGscOAuthIntentSchema,
} from '@happier-dev/protocol/growth/privateGscOAuth';

import { exchangeGscOAuthGrant, type GscOAuthWebClient } from '@/app/growth/gscOAuth';
import {
    PRIVATE_BROKER_GSC_RUN_PATH, PrivateGscScheduledRunSchema, PrivateGscSyncResultSchema,
    privateGscScheduledScope,
} from '@/app/growth/privateGscScheduledContract';
import { resolveOauthStateAttemptTtlMsFromEnv } from '@/app/api/routes/connect/oauthExternal/oauthExternalConfig';

import type { connectPrivateBrokerStore } from './privateBrokerStore';
import { derivePrivateBrokerOccurrenceIdV1 } from '@happier-dev/protocol/deployments/privateBrokerOccurrenceIdV1';
import { isPrivateBrokerDueOccurrence } from './privateBrokerSchedule';
import { brokerFailure, brokerUnavailable, brokerUncertain, runPrivateBrokerOperation, verifyBrokerRequest } from './runPrivateBrokerOperation';

const CallbackSchema = z.strictObject({
    state: z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/u)),
    code: z.optional(z.string().check(z.minLength(1))),
    error: z.optional(z.string().check(z.minLength(1))),
    scope: z.optional(z.string()),
    authuser: z.optional(z.string()),
    prompt: z.optional(z.string()),
    hd: z.optional(z.string()),
});
const credentialSchema = z.strictObject({
    type: z.literal('oauth'), clientId: z.string(), refreshToken: z.string().check(z.minLength(1)),
});
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest();

export type PrivateGscOAuthSettings = Readonly<{
    redirectUri: string;
    client: GscOAuthWebClient;
    env?: NodeJS.ProcessEnv;
}>;

export async function createPrivateGscOAuth(
    store: Awaited<ReturnType<typeof connectPrivateBrokerStore>>,
    settings: PrivateGscOAuthSettings & Readonly<{
        brokerId: string;
        key: PrivateBrokerPublicKeyV1 & Readonly<{ privateKey: Uint8Array }>;
        fetcher: typeof fetch;
    }>,
) {
    const { redirectUri, client, brokerId, key, fetcher } = settings;
    const url = new URL(redirectUri);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.href !== redirectUri) {
        throw new Error('Invalid private Search Console callback URL');
    }
    const stateLifetimeMs = resolveOauthStateAttemptTtlMsFromEnv(settings.env ?? {});
    const callback = fastify({ logger: false });
    callback.addHook('onRequest', async (_request, reply) => {
        reply.header('Cache-Control', 'no-store');
        reply.header('Referrer-Policy', 'no-referrer');
    });
    callback.setErrorHandler((_error, _request, reply) => reply.code(503).send({ ok: false, code: 'gsc_unavailable' }));
    callback.get(url.pathname, async (request, reply) => {
        const input = CallbackSchema.safeParse(request.query);
        if (!input.success || Boolean(input.data.code) === Boolean(input.data.error)) {
            return reply.code(403).send({ ok: false, code: 'oauth_state_unavailable' });
        }
        const { state, code } = input.data;
        const attempt = await store.consumeGscOAuthAttempt(hash(state).toString('base64url'), Date.now());
        if (!attempt) return reply.code(403).send({ ok: false, code: 'oauth_state_unavailable' });
        if (!code) return reply.code(403).send({ ok: false, code: 'gsc_access_denied' });
        // The broker decides the redirect URI at start. The callback never accepts a caller's verifier or redirect.
        const { refreshToken } = await exchangeGscOAuthGrant({
            client, grant: { kind: 'authorizationCode', code, verifier: attempt.verifier, redirectUri }, fetcher,
        });
        const envelope = await sealPrivateBrokerCredentialV1(key, attempt.binding,
            JSON.stringify({ type: 'oauth', clientId: client.clientId, refreshToken }), randomBytes);
        if (!await store.mutate({ ...attempt.binding, operation: 'enroll', envelope })) {
            return reply.code(409).send({ ok: false, code: 'broker_scope_mismatch' });
        }
        return { ok: true };
    });

    async function readCredential(scope: z.output<typeof PrivateBrokerCredentialBindingV1Schema>,
        envelope: NonNullable<Awaited<ReturnType<typeof store.consume>>>['envelope']) {
        const plaintext = envelope && await openPrivateBrokerCredentialV1(key, scope, envelope);
        const value = plaintext ? credentialSchema.safeParse(JSON.parse(plaintext)) : null;
        return value?.success && value.data.clientId === client.clientId ? value.data : null;
    }

    async function sync(scope: z.output<typeof PrivateBrokerCredentialBindingV1Schema>,
        property: string, latestFinalDate: string | undefined, signal: AbortSignal,
        envelope: NonNullable<Awaited<ReturnType<typeof store.consume>>>['envelope']) {
        const value = await readCredential(scope, envelope);
        if (!value || !envelope) return brokerFailure('reconnect_required');
        const { refreshToken } = value;
        try {
            const refreshed = await exchangeGscOAuthGrant({
                client, grant: { kind: 'refreshToken', refreshToken }, fetcher, signal,
            });
            if (refreshed.refreshToken !== refreshToken) {
                const replacement = await sealPrivateBrokerCredentialV1(key, scope,
                    JSON.stringify({ ...value, refreshToken: refreshed.refreshToken }), randomBytes);
                await store.replaceGscRefreshToken(scope, envelope, replacement);
            }
            const snapshot = await fetchHostedGscSync({ gscProperty: property, latestFinalDate,
                accessToken: refreshed.accessToken, http: createFetchPluginHttpRuntime(fetcher), signal });
            return { ok: true as const, snapshot };
        } catch (error) {
            return isPluginError(error) ? brokerFailure(error.code) : brokerUncertain();
        }
    }

    function registerEffects(app: FastifyInstance, authenticatedHome: (request: FastifyRequest) => string | undefined) {
        app.post(PRIVATE_BROKER_GSC_RUN_PATH, async (request, reply) => {
            reply.header('Cache-Control', 'no-store');
            const parsed = PrivateGscScheduledRunSchema.safeParse(request.body);
            if (!parsed.success) return reply.code(400).send(brokerUnavailable());
            const input = parsed.data;
            if (input.homeId !== authenticatedHome(request)) {
                return reply.code(403).send(brokerUnavailable());
            }
            const stored = await store.readStandingSchedule(input).catch(() => null);
            if (stored === null) return reply.code(503).send(brokerUncertain());
            const consent = PrivateGscArmConsentSchema.safeParse(stored?.arm);
            if (!stored || !consent.success) return reply.code(409).send(brokerFailure('gsc_rearm_required'));
            const { scheduledFor, leaseExpiresAt, latestFinalDate, ...scope } = input;
            const arm = consent.data;
            const approvedScope = Object.fromEntries(Object.keys(privateGscScheduledScope).map(key => [key, Reflect.get(arm, key)]));
            const now = Date.now();
            if (arm.brokerId !== brokerId || createCanonicalJsonSigningInput(scope) !== createCanonicalJsonSigningInput(approvedScope)
                || !isPrivateBrokerDueOccurrence(arm, scheduledFor, now) || leaseExpiresAt <= now) {
                return reply.code(409).send(brokerFailure('gsc_occurrence_unavailable'));
            }
            const controller = new AbortController();
            const cancel = () => controller.abort();
            reply.raw.once('close', cancel);
            if (reply.raw.destroyed) cancel();
            try {
                const result = await runPrivateBrokerOperation({ store, success: PrivateGscSyncResultSchema, signal: controller.signal,
                    request: { ...scope, operationId: derivePrivateBrokerOccurrenceIdV1('private-gsc-occurrence-v1', arm.homeId, arm.accountId, arm.triggerId, scheduledFor) },
                    digest: stored.digest, standing: { ...scope, digest: stored.digest, needsCredential: true },
                    run: envelope => sync(arm, arm.property, latestFinalDate, controller.signal, envelope),
                });
                return reply.code(result.ok ? 200 : 409).send(result);
            } finally {
                reply.raw.off('close', cancel);
            }
        });
        app.post(PRIVATE_BROKER_GSC_EFFECT_PATH, async (request, reply) => {
            reply.header('Cache-Control', 'no-store');
            const parsed = SignedPrivateGscOAuthIntentSchema.safeParse(request.body);
            if (!parsed.success) return reply.code(400).send(brokerUnavailable());
            const { request: intent, signature } = parsed.data;
            if (intent.brokerId !== brokerId || intent.homeId !== authenticatedHome(request)) {
                return reply.code(403).send(brokerUnavailable());
            }
            const binding = await store.read(intent.resourceId).catch(() => null);
            if (binding === null) return reply.code(503).send(brokerUncertain());
            if (!binding || !('provider' in binding.target) || binding.target.provider !== 'gsc-oauth') {
                return reply.code(403).send(brokerFailure('broker_signer_unavailable'));
            }
            const target = binding.target;
            const bytes = createPrivateGscOAuthSigningInput(intent);
            const refusal = await verifyBrokerRequest(binding, intent, signature, bytes);
            if (refusal) return reply.code(refusal.status).send(refusal.result);
            if ('property' in intent
                && (target.connectedAccountId !== intent.connectedAccountId || target.property !== intent.property)) {
                return reply.code(403).send(brokerFailure('broker_scope_mismatch'));
            }
            if (intent.operation === 'gsc.arm' || intent.operation === 'gsc.disarm') {
                if (intent.siteId !== binding.scope.projectId) {
                    return reply.code(403).send(brokerFailure('broker_scope_mismatch'));
                }
                const { operationId: _operationId, issuedAt: _issuedAt, expiresAt: _expiresAt, ...consent } = intent;
                if (consent.operation === 'gsc.arm' && !isPrivateBrokerDueOccurrence(consent, consent.startsAt, consent.startsAt)) {
                    return reply.code(400).send(brokerFailure('invalid_gsc_schedule'));
                }
                const digest = hash(createCanonicalJsonSigningInput(consent)).toString('base64url');
                const applied = await store.writeStandingSchedule(consent, digest);
                return applied ? { ok: true, ...applied } : reply.code(409).send(brokerFailure('gsc_rearm_required'));
            }

            const signalController = new AbortController();
            const cancel = () => signalController.abort();
            reply.raw.once('close', cancel);
            if (reply.raw.destroyed) cancel();
            try {
                const signal = signalController.signal;
                const result = await runPrivateBrokerOperation<typeof PrivateGscSyncResultSchema | typeof PrivateGscWithdrawalResultSchema>({ store, request: intent, digest: hash(bytes).toString('base64url'),
                    signal, success: intent.operation === 'gsc.sync' ? PrivateGscSyncResultSchema : PrivateGscWithdrawalResultSchema,
                    async run(envelope) {
                        if (intent.operation === 'gsc.sync') {
                            return sync(intent, target.property, intent.latestFinalDate, signal, envelope);
                        }
                        const value = await readCredential(intent, envelope);
                        if (!value) return brokerFailure('reconnect_required');
                        if (!await store.mutate({ resourceId: intent.resourceId,
                            resourceRevision: intent.resourceRevision + 1, operation: 'withdraw' })) {
                            return brokerFailure('broker_scope_mismatch');
                        }
                        const { refreshToken } = value;
                        try {
                            // Google ends the person's whole grant, which their other properties still use.
                            if (await store.hasGscCredential(intent)) return { ok: true };
                            const response = await fetcher(REVOKE_URL, { method: 'POST', redirect: 'error', signal,
                                headers: { 'content-type': 'application/x-www-form-urlencoded' },
                                body: new URLSearchParams({ token: refreshToken }) });
                            if (response.status === 200) return { ok: true };
                        } catch { /* Local withdrawal has already applied. */ }
                        return { ok: true, cleanup: 'oauth_provider_revoke_uncertain' };
                    },
                });
                return reply.code(result.ok ? 200 : 409).send(result);
            } finally {
                reply.raw.off('close', cancel);
            }
        });
    }

    return {
        callback,
        registerEffects,
        async beginEnrollment(raw: unknown) {
            const input = PrivateGscOAuthEnrollmentSchema.parse(raw);
            if (input.binding.brokerId !== brokerId) throw new Error('Search Console enrollment targets another broker');
            const state = randomBytes(32).toString('base64url');
            const pkce = await generatePkceCodes({ randomBytes, sha256: hash });
            const authorizationUrl = buildOAuthAuthorizationCodeUrl(GSC_OAUTH_AUTHORIZE_URL, {
                state, callbackUrl: redirectUri, pkce: { method: 'S256', challenge: pkce.challenge },
            }, { clientId: client.clientId, scopes: [GSC_OAUTH_SCOPE] }, 'consent');
            if (!authorizationUrl) throw new Error('Invalid Search Console authorization request');
            const authorization = new URL(authorizationUrl);
            authorization.searchParams.set('access_type', 'offline');
            await store.beginGscOAuthAttempt({
                ...input, stateDigest: hash(state).toString('base64url'), verifier: pkce.verifier,
                expiresAt: Date.now() + stateLifetimeMs,
            });
            return authorization.href;
        },
    };
}
