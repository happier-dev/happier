import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod/mini';

import { generatePkceCodes } from '@happier-dev/cli-common/connectedAccounts';
import type { createFetchPluginHttpRuntime } from '@happier-dev/cli-common/plugins/http';
import { createBrokerEntrySealContextV1, readBrokerEntryHeaderV1, BrokerSealedSecretV1Schema, type BrokerEntryHeaderV1, type BrokerEntryV1, type BrokerSealedSecretV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import {
    BROKER_OAUTH_CALLBACK_PATH_V1, BROKER_OAUTH_STATE_PLACEHOLDER_V1, computeBrokerOAuthReturnDigestV1,
    computeBrokerOAuthStateDigestV1, formatBrokerOAuthAppReturnV1, readBrokerOAuthAppCallbackV1,
    readBrokerOAuthCallbackV1, sealBrokerOAuthAnswerV1,
} from '@happier-dev/protocol/broker/brokerOAuthV1';
import { parseOauthAuthorizationResponse } from '@happier-dev/protocol/connect/oauthAuthorizationResponse';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';
import { isPluginError } from '@happier-dev/protocol/plugins/errorPredicate';

import { resolveOauthStateAttemptTtlMsFromEnv } from '@/app/api/routes/connect/oauthExternal/oauthExternalConfig';
import { createRequestAbortSignal } from '@/app/api/utils/createRequestAbortSignal';

import { brokerEntrySecretValues, openBrokerEntrySecret, openBrokerStoredEntrySecret, readBrokerEntryWrappingKey, sealBrokerEntrySecret, type BrokerEntryKeyring } from './privateBrokerEntrySecret';
import type { connectPrivateBrokerStore } from './privateBrokerStore';
import { brokerFailure, brokerUnavailable } from './runPrivateBrokerOperation';

type Values = Readonly<Record<string, string | null>>;
type OAuthCallbackInput = Readonly<{ state: string; callbackUrl: string }>;
type OAuthOptions = Readonly<{
    configurationValues: Readonly<Record<string, JsonValue>>;
    http: ReturnType<typeof createFetchPluginHttpRuntime>;
    signal: AbortSignal;
}>;
export type HostedBrokerOAuth = Readonly<{
    begin: (input: OAuthCallbackInput & Readonly<{ pkce: { method: 'S256'; challenge: string }; configurationSecrets: Values }>
        & OAuthOptions) => Promise<{ authorizationUrl: string; attemptCredentials: Values }>;
    complete: (input: OAuthCallbackInput & Readonly<{ code: string; pkceVerifier: string; attemptCredentials: Values }>
        & OAuthOptions) => Promise<{ providerAccountId: string | null; providerIssuer?: string; displayName: string | null;
            credentialValues: Values; configurationValues: Values; installation?: JsonValue }>;
}>;

const pendingSecret = z.strictObject({ answerKey: z.string(), configurationValues: brokerEntrySecretValues });
const stagedAttempt = z.strictObject({ answerKey: z.string(), attemptCredentials: brokerEntrySecretValues, verifier: z.string() });
const encoder = new TextEncoder();
const attemptContext = (entryDigest: string, stateDigest: string) => encoder.encode(createCanonicalJsonSigningInput({
    domain: 'happier:broker:oauth-attempt:v1', entryDigest, stateDigest,
}));

export function registerBrokerOAuth(app: FastifyInstance, store: Awaited<ReturnType<typeof connectPrivateBrokerStore>>, settings: Readonly<{
    callbackUrl: string;
    appCallbackUrl: string;
    http: OAuthOptions['http'];
    readContribution: (entry: Pick<BrokerEntryV1, 'ref' | 'authenticationModeId'>) => Promise<HostedBrokerOAuth | undefined>;
}> & BrokerEntryKeyring) {
    const { callbackUrl, appCallbackUrl, key, http, readContribution } = settings;
    if (!readBrokerOAuthCallbackV1(callbackUrl) || !readBrokerOAuthAppCallbackV1(appCallbackUrl)) {
        throw new Error('Invalid Broker OAuth callback URL');
    }
    const lifetime = resolveOauthStateAttemptTtlMsFromEnv(process.env);

    app.get(BROKER_OAUTH_CALLBACK_PATH_V1, async (request, reply) => {
        reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');
        const answer = parseOauthAuthorizationResponse({ input: request.url, redirectUri: callbackUrl });
        if (answer.kind !== 'callback' || !answer.state || Boolean(answer.code) === Boolean(answer.error)
            || !decodeCanonicalBase64UrlFixedLength(answer.state, 32)) {
            return reply.code(403).send(brokerFailure('oauth_state_unavailable'));
        }
        const stateDigest = computeBrokerOAuthStateDigestV1(answer.state);
        const attempt = await store.consumeEntryOAuth(stateDigest, Date.now());
        if (!attempt) return reply.code(403).send(brokerFailure('oauth_state_unavailable'));
        const { scope, entry_digest: entryDigest } = attempt;
        const returnUrl = (value: string) => formatBrokerOAuthAppReturnV1(appCallbackUrl, entryDigest, value);
        const returnValue = randomBytes(32).toString('base64url');
        if (!answer.code) {
            await store.denyEntryOAuth(entryDigest, 'connected_account_oauth_denied');
            return reply.redirect(returnUrl(returnValue), 303);
        }
        const mode = await readContribution(scope);
        const sealed = readSealedAttempt(attempt.verifier);
        const attemptKey = sealed.success && readBrokerEntryWrappingKey(settings, sealed.data.keyId);
        const staged = mode && sealed.success && attemptKey && await openBrokerEntrySecret(attemptKey,
            attemptContext(entryDigest, stateDigest), sealed.data, stagedAttempt);
        const answerKey = staged && decodeCanonicalBase64UrlFixedLength(staged.answerKey, 32);
        if (!mode || !staged || !answerKey) return reply.code(403).send(brokerUnavailable());
        try {
            const result = await mode.complete({ state: answer.state, code: answer.code, callbackUrl, pkceVerifier: staged.verifier,
                attemptCredentials: staged.attemptCredentials, configurationValues: scope.settings, http,
                signal: createRequestAbortSignal(reply) });
            const envelope = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(scope, key.keyId), {
                credentialValues: result.credentialValues, configurationValues: result.configurationValues,
            });
            const { sealedAnswer } = sealBrokerOAuthAnswerV1(answerKey, entryDigest, {
                status: 'connected', providerAccountId: result.providerAccountId, displayName: result.displayName,
            }, randomBytes);
            const providerIdentity = result.providerAccountId && result.providerIssuer && 'service' in scope.ref
                ? computeCanonicalDomainSeparatedDigest('happier:broker:oauth-provider-identity:v1',
                    [scope.ref.service.pluginId, scope.ref.service.localId, result.providerIssuer, result.providerAccountId]) : undefined;
            const returnDigest = computeBrokerOAuthReturnDigestV1(returnValue);
            if (!await store.stageEntryOAuth(entryDigest, {
                oauth: 'waiting', sealedAnswer, returnDigest,
                ...(providerIdentity ? { providerIdentity } : {}),
                ...(result.installation !== undefined ? { installation: result.installation } : {}),
            }, envelope, Date.now())) return reply.code(403).send(brokerFailure('oauth_state_unavailable'));
            return reply.redirect(returnUrl(returnValue), 303);
        } catch (error) {
            const failure = isPluginError(error) ? brokerFailure(error.code) : brokerUnavailable();
            await store.denyEntryOAuth(entryDigest, failure.errorCode);
            return reply.redirect(returnUrl(returnValue), 303);
        } finally {
            answerKey.fill(0);
        }
    });

    return async function beginBrokerOAuth(entry: BrokerEntryV1, sealedSecret: BrokerSealedSecretV1, entryDigest: string, signal: AbortSignal) {
        const mode = await readContribution(entry);
        if (!mode || entry.completion?.callbackUrl !== callbackUrl) return brokerUnavailable();
        if (await store.readEntryOAuth(entryDigest)) return readBrokerOAuthEntry(store, entryDigest);
        const { stateDigest } = entry.completion;
        const scope = readBrokerEntryHeaderV1(entry);
        const supplied = await openBrokerStoredEntrySecret(settings, scope, sealedSecret, pendingSecret);
        const answerKey = supplied && decodeCanonicalBase64UrlFixedLength(supplied.answerKey, 32);
        if (!supplied || !answerKey) return brokerUnavailable();
        try {
            const pkce = await generatePkceCodes({ randomBytes, sha256: value => createHash('sha256').update(value).digest() });
            const result = await mode.begin({ state: BROKER_OAUTH_STATE_PLACEHOLDER_V1, callbackUrl,
                pkce: { method: 'S256', challenge: pkce.challenge }, configurationValues: entry.settings,
                configurationSecrets: supplied.configurationValues, http, signal });
            const staged = await sealBrokerEntrySecret(key, attemptContext(entryDigest, stateDigest), {
                answerKey: supplied.answerKey, verifier: pkce.verifier, attemptCredentials: result.attemptCredentials,
            });
            if (!await store.beginEntryOAuth(scope, entryDigest, { stateDigest, sealed: JSON.stringify(staged), expiresAt: Date.now() + lifetime })) {
                return readBrokerOAuthEntry(store, entryDigest);
            }
            return sealBrokerOAuthAnswerV1(answerKey, entryDigest, {
                status: 'awaitingOAuth', authorizationUrl: result.authorizationUrl,
            }, randomBytes);
        } catch (error) {
            return isPluginError(error) ? brokerFailure(error.code) : brokerUnavailable();
        } finally {
            answerKey.fill(0);
        }
    };
}

function readSealedAttempt(value: string) {
    try {
        return BrokerSealedSecretV1Schema.safeParse(JSON.parse(value));
    } catch {
        return { success: false } as const;
    }
}

export async function readBrokerOAuthEntry(
    store: Awaited<ReturnType<typeof connectPrivateBrokerStore>>, entryDigest: string,
    activation?: Readonly<{ scope: BrokerEntryHeaderV1; returnValue: string }>, onActivated?: () => Promise<void>,
) {
    const now = Date.now();
    const activated = activation && await store.activateEntryOAuth(activation.scope, entryDigest,
        computeBrokerOAuthReturnDigestV1(activation.returnValue), now);
    if (activated) await onActivated?.();
    const attempt = await store.readEntryOAuth(entryDigest);
    if (!attempt) return brokerFailure('oauth_state_unavailable');
    const { target } = attempt;
    if (target.oauth === 'denied') return brokerFailure(target.code);
    if (target.oauth === 'connected') {
        return { ok: true as const, status: 'connected' as const, entryDigest, sealedAnswer: target.sealedAnswer,
            ...(target.installation !== undefined ? { installation: target.installation } : {}) };
    }
    if (!attempt.expires_at || Number(attempt.expires_at) <= now) return brokerFailure('oauth_state_unavailable');
    if (activation && !activated) return brokerFailure('oauth_state_unavailable');
    return { ok: true as const, status: 'awaitingOAuth' as const, entryDigest };
}
