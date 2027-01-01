import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod/mini';

import { generatePkceCodes } from '@happier-dev/cli-common/connectedAccounts';
import type { createFetchPluginHttpRuntime } from '@happier-dev/cli-common/plugins/http';
import {
    createBrokerEntrySealContextV1, readBrokerEntryHeaderV1, readBrokerScopedEntryHeaderV1, BrokerSealedSecretV1Schema, sameBrokerOwnerV1,
    type BrokerEntryHeaderV1, type BrokerEntryV1, type BrokerScopedEntryHeaderV1, type BrokerScopedEntryV1, type BrokerSealedSecretV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import {
    BROKER_OAUTH_CALLBACK_ROUTE_V1, BROKER_OAUTH_STATE_PLACEHOLDER_V1, computeBrokerOAuthReturnDigestV1,
    computeBrokerOAuthStateDigestV1, formatBrokerOAuthAppReturnV1, readBrokerOAuthAppCallbackV1,
    readBrokerOAuthCallbackV1, resolveBrokerOAuthCallbackV1, sealBrokerOAuthAnswerV1,
    BrokerSignInBindingV1Schema, BrokerSignInCompletedV1Schema, BrokerSignInOutcomeV1Schema, BrokerSignInStartedV1Schema,
    formatBrokerSignInReturnV1, type BrokerSignInOutcomeV1, type BrokerSignInReadV1, type BrokerSignInStartV1,
} from '@happier-dev/protocol/broker/brokerOAuthV1';
import type { BrokerPermissionRefV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { parseOauthAuthorizationResponse } from '@happier-dev/protocol/connect/oauthAuthorizationResponse';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { isJsonObject, sameStrictJsonValue, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';
import { isPluginError } from '@happier-dev/protocol/plugins/errorPredicate';

import { resolveOauthStateAttemptTtlMsFromEnv } from '@/app/api/routes/connect/oauthExternal/oauthExternalConfig';
import { createRequestAbortSignal } from '@/app/api/utils/createRequestAbortSignal';

import { brokerEntrySecret, brokerEntrySecretValues, openBrokerEntrySecret, openBrokerStoredEntrySecret, readBrokerEntryWrappingKey, sealBrokerEntrySecret, type BrokerEntryKeyring } from './privateBrokerEntrySecret';
import { admitPrivateBrokerScopedPermission } from './privateBrokerPermissions';
import type { BrokerSignInAttempt, connectPrivateBrokerStore } from './privateBrokerStore';
import { brokerFailure, brokerUnavailable } from './runPrivateBrokerOperation';

type Values = Readonly<Record<string, string | null>>;
type OAuthCallbackInput = Readonly<{ state: string; callbackUrl: string }>;
type OAuthOptions = Readonly<{
    /** The only source of a provider host that an entry can choose. Its origin decides the callback address. */
    destination: string | null;
    configurationValues: Readonly<Record<string, JsonValue>>;
    http: ReturnType<typeof createFetchPluginHttpRuntime>;
    signal: AbortSignal;
}>;
export type HostedBrokerOAuth = Readonly<{
    begin: (input: OAuthCallbackInput & Readonly<{ pkce: { method: 'S256'; challenge: string }; configurationSecrets: Values }>
        & OAuthOptions) => Promise<{ authorizationUrl: string; form?: Readonly<Record<string, string>>; attemptCredentials: Values }>;
    complete: (input: OAuthCallbackInput & Readonly<{ code: string; pkceVerifier: string; attemptCredentials: Values }>
        & OAuthOptions) => Promise<{ providerAccountId: string | null; providerIssuer?: string; displayName: string | null;
            credentialValues: Values; configurationValues: Values; installation?: JsonValue; details?: JsonValue;
            /** What an administrator signs to replace this credential with one typed in, when the flow itself can't run again. */
            replacement?: Pick<BrokerScopedEntryHeaderV1, 'authenticationModeId' | 'settings'> }>;
}>;

type SignInOptions = OAuthOptions & Readonly<{
    binding: JsonValue;
    owner: BrokerScopedEntryHeaderV1['owner'];
    credentialValues: Values;
    configurationSecrets: Values;
    entryDigest: string;
    homeEntryDigest?: string;
    readRetainedResult(operationId: string): Promise<unknown>;
    openHomeCredential(reference: BrokerPermissionRefV1 & Readonly<{ entryDigest: string }>): Promise<{
        authenticationModeId: string; settings: BrokerScopedEntryHeaderV1['settings']; credentialValues: Values;
    } | null>;
}>;
export type HostedBrokerSignIn = Readonly<{
    actionId: BrokerSignInStartV1['actionId'];
    authenticationModeIds: Readonly<Record<string, readonly string[]>>;
    begin: (input: SignInOptions & OAuthCallbackInput & Readonly<{ pkce: { method: 'S256'; challenge: string } }>) =>
        Promise<{ authorizationUrl: string; attemptCredentials: Values }>;
    complete: (input: SignInOptions & OAuthCallbackInput & Readonly<{ code: string; iss?: string; pkceVerifier: string; attemptCredentials: Values }>) =>
        Promise<BrokerSignInOutcomeV1>;
}>;

const pendingSecret = z.strictObject({ answerKey: z.string(), configurationValues: brokerEntrySecretValues });
const stagedAttempt = z.strictObject({ answerKey: z.string(), attemptCredentials: brokerEntrySecretValues, verifier: z.string() });
const stagedSignIn = z.strictObject({ attemptCredentials: brokerEntrySecretValues, verifier: z.string() });
const settledSignIn = z.union([BrokerSignInCompletedV1Schema, ActionExecuteFailureSchema]);
const encoder = new TextEncoder();
const attemptContext = (entryDigest: string, stateDigest: string) => encoder.encode(createCanonicalJsonSigningInput({
    domain: 'happier:broker:oauth-attempt:v1', entryDigest, stateDigest,
}));

// The stored state names its callback path. A state that arrives on another path finds no attempt.
const callbackStateDigest = (stateDigest: string, path: string) =>
    computeCanonicalDomainSeparatedDigest('happier:broker:oauth-callback-state:v1', [stateDigest, path]);

const signInResultContext = (attemptDigest: string) => encoder.encode(createCanonicalJsonSigningInput({
    domain: 'happier:broker:sign-in-result:v1', attemptDigest,
}));
const newPkce = () => generatePkceCodes({ randomBytes, sha256: value => createHash('sha256').update(value).digest() });

function readSignInSettings(settings: BrokerScopedEntryHeaderV1['settings'], actionId: BrokerSignInStartV1['actionId']) {
    const signIn = settings.signIn;
    if (!isJsonObject(signIn) || !Object.hasOwn(signIn, actionId)) return;
    const parsed = BrokerSignInBindingV1Schema.safeParse(signIn[actionId]);
    if (parsed.success) return parsed.data;
}

export function registerBrokerOAuth(app: FastifyInstance, store: Awaited<ReturnType<typeof connectPrivateBrokerStore>>, settings: Readonly<{
    callbackUrl: string;
    appCallbackUrl: string;
    http: OAuthOptions['http'];
    readContribution: (entry: Pick<BrokerEntryV1, 'ref' | 'authenticationModeId'>) => Promise<HostedBrokerOAuth | undefined>;
    matchesCredentialMode: (scope: BrokerScopedEntryHeaderV1, completed: boolean) => boolean;
    readSignIn: (actionId: BrokerSignInStartV1['actionId']) => Promise<HostedBrokerSignIn | undefined>;
    readRetainedResult(operationId: string): Promise<unknown>;
}> & BrokerEntryKeyring) {
    const { callbackUrl: baseUrl, appCallbackUrl, key, http, readContribution } = settings;
    if (!readBrokerOAuthCallbackV1(baseUrl) || !readBrokerOAuthAppCallbackV1(appCallbackUrl)) {
        throw new Error('Invalid Broker OAuth callback URL');
    }
    const lifetime = resolveOauthStateAttemptTtlMsFromEnv(process.env);

    async function readSignInEntry(admission: BrokerSignInAttempt['admission']) {
        const { entryDigest, owner, homeId, brokerId } = admission;
        const permission = await admitPrivateBrokerScopedPermission(store, { ...admission, ...admission.permission });
        if (!permission.ok) return;
        const row = permission.entry;
        if (!row.scope.owner || !row.envelope || !settings.matchesCredentialMode(row.scope, row.oauth_completed === true)
            || row.scope.homeId !== homeId || row.scope.brokerId !== brokerId || !sameBrokerOwnerV1(owner, row.scope.owner)) return;
        return { scope: row.scope, envelope: row.envelope, entryDigest, owner };
    }

    async function openSignInMode(
        entry: NonNullable<Awaited<ReturnType<typeof readSignInEntry>>>,
        { actionId, homeEntryDigest }: BrokerSignInAttempt['admission'], binding: JsonValue, signal: AbortSignal,
    ) {
        const { scope } = entry;
        if (!('service' in scope.ref) || parseQualifiedPluginActionId(actionId)?.pluginId !== scope.ref.service.pluginId) return;
        const { service } = scope.ref;
        const mode = await settings.readSignIn(actionId);
        if (!mode || !Object.hasOwn(mode.authenticationModeIds, scope.ref.service.localId)
            || !mode.authenticationModeIds[scope.ref.service.localId]?.includes(scope.authenticationModeId)) return;
        const credentials = await openBrokerStoredEntrySecret(settings, scope, entry.envelope, brokerEntrySecret);
        if (!credentials) return;
        const options: SignInOptions = {
            binding, owner: entry.owner, destination: scope.destination, configurationValues: scope.settings,
            credentialValues: credentials.credentialValues, configurationSecrets: credentials.configurationValues, http, signal,
            entryDigest: entry.entryDigest, homeEntryDigest,
            readRetainedResult: settings.readRetainedResult,
            async openHomeCredential(reference) {
                const admitted = await admitPrivateBrokerScopedPermission(store, {
                    ...reference, homeId: scope.homeId, brokerId: scope.brokerId, owner: { kind: 'home' }, actionId,
                });
                if (!admitted.ok) return null;
                const operator = admitted.entry;
                const { ref, authenticationModeId, settings: operatorSettings } = operator.scope;
                if (!operator.envelope || !('service' in ref) || ref.service.pluginId !== service.pluginId
                    || ref.service.localId !== service.localId) return null;
                const secret = await openBrokerStoredEntrySecret(settings, operator.scope, operator.envelope, brokerEntrySecret);
                return secret ? { authenticationModeId, settings: operatorSettings, credentialValues: secret.credentialValues } : null;
            },
        };
        return { mode, options };
    }

    async function startSignIn(input: BrokerSignInStartV1, signal: AbortSignal) {
        const { kind: _kind, binding, ...admission } = input;
        const entry = await readSignInEntry(admission);
        const fixed = entry && readSignInSettings(entry.scope.settings, input.actionId);
        const callback = entry && resolveBrokerOAuthCallbackV1(baseUrl, entry.scope.destination);
        if (!entry || !fixed || !callback || !sameStrictJsonValue(fixed.binding, binding)) return brokerUnavailable();
        try {
            const provider = await openSignInMode(entry, admission, fixed.binding, signal);
            if (!provider) return brokerUnavailable();
            const attemptDigest = randomBytes(32).toString('base64url');
            const returnValue = randomBytes(32).toString('base64url');
            const state = randomBytes(32).toString('base64url');
            const stateDigest = callbackStateDigest(computeBrokerOAuthStateDigestV1(state), callback.pathname);
            const pkce = await newPkce();
            const started = await provider.mode.begin({
                ...provider.options, state, callbackUrl: callback.href, pkce: { method: 'S256', challenge: pkce.challenge },
            });
            const answer = BrokerSignInStartedV1Schema.parse({ ok: true, attemptDigest, returnValue, authorizationUrl: started.authorizationUrl });
            const staged = await sealBrokerEntrySecret(key, attemptContext(attemptDigest, stateDigest), {
                verifier: pkce.verifier, attemptCredentials: started.attemptCredentials,
            });
            const now = Date.now();
            await store.beginSignInOAuth({ admission, attemptDigest, returnUrl: fixed.returnUrl, returnDigest: computeBrokerOAuthReturnDigestV1(returnValue) }, {
                stateDigest, sealed: JSON.stringify(staged), expiresAt: now + lifetime,
            }, now);
            return answer;
        } catch (error) {
            return isPluginError(error) ? brokerFailure(error.code) : brokerUnavailable();
        }
    }

    async function readSignIn(input: BrokerSignInReadV1) {
        const envelope = await store.takeSignInOAuth(input, computeBrokerOAuthReturnDigestV1(input.returnValue), Date.now());
        if (!envelope) return brokerFailure('oauth_state_unavailable');
        const resultKey = readBrokerEntryWrappingKey(settings, envelope.keyId);
        const result = resultKey && await openBrokerEntrySecret(resultKey, signInResultContext(input.attemptDigest), envelope, settledSignIn);
        return result || brokerUnavailable();
    }

    async function finishSignIn(
        attempt: BrokerSignInAttempt, verifier: string, state: string, stateDigest: string, callbackUrl: string,
        code: string | undefined, iss: string | undefined, signal: AbortSignal,
    ) {
        const entry = await readSignInEntry(attempt.admission);
        if (!entry) return brokerFailure('broker_credential_withdrawn');
        if (!code) return brokerFailure('connected_account_oauth_denied');
        try {
            const fixed = readSignInSettings(entry.scope.settings, attempt.admission.actionId);
            const sealed = readSealedAttempt(verifier);
            const attemptKey = sealed.success && readBrokerEntryWrappingKey(settings, sealed.data.keyId);
            if (!fixed || !sealed.success || !attemptKey) return brokerUnavailable();
            const staged = await openBrokerEntrySecret(attemptKey, attemptContext(attempt.attemptDigest, stateDigest), sealed.data, stagedSignIn);
            const provider = await openSignInMode(entry, attempt.admission, fixed.binding, signal);
            if (!staged || !provider) return brokerUnavailable();
            const outcome = await provider.mode.complete({
                ...provider.options, code, state, callbackUrl, pkceVerifier: staged.verifier,
                attemptCredentials: staged.attemptCredentials, ...(iss === undefined ? {} : { iss }),
            });
            return { ok: true as const, ...BrokerSignInOutcomeV1Schema.parse(outcome) };
        } catch (error) {
            return isPluginError(error) ? brokerFailure(error.code) : brokerUnavailable();
        }
    }

    app.get(BROKER_OAUTH_CALLBACK_ROUTE_V1, async (request, reply) => {
        reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');
        const { pathname, href: callbackUrl } = new URL(request.url.split('?', 1)[0]!, baseUrl);
        const answer = parseOauthAuthorizationResponse({ input: request.url, redirectUri: callbackUrl });
        if (answer.kind !== 'callback' || !answer.state || Boolean(answer.code) === Boolean(answer.error)
            || !decodeCanonicalBase64UrlFixedLength(answer.state, 32)) {
            return reply.redirect(appCallbackUrl, 303);
        }
        const stateDigest = callbackStateDigest(computeBrokerOAuthStateDigestV1(answer.state), pathname);
        const attempt = await store.consumeEntryOAuth(stateDigest, Date.now());
        if (!attempt) return reply.redirect(appCallbackUrl, 303);
        if (attempt.sign_in) {
            const signIn = attempt.sign_in;
            const result = await finishSignIn(signIn, attempt.verifier, answer.state, stateDigest, callbackUrl,
                answer.code || undefined, answer.iss, createRequestAbortSignal(reply));
            const envelope = await sealBrokerEntrySecret(key, signInResultContext(signIn.attemptDigest), result);
            await store.settleSignInOAuth(signIn.attemptDigest, envelope, Date.now());
            return reply.redirect(formatBrokerSignInReturnV1(signIn.returnUrl, signIn.attemptDigest), 303);
        }

        const { scope, entry_digest: entryDigest } = attempt;
        if (!entryDigest) return reply.redirect(appCallbackUrl, 303);
        const returnValue = randomBytes(32).toString('base64url');
        const returnUrl = formatBrokerOAuthAppReturnV1(appCallbackUrl, entryDigest, returnValue);
        const refuse = async (code: string) => {
            await store.denyEntryOAuth(entryDigest, code);
            return reply.redirect(returnUrl, 303);
        };
        if (!answer.code) return refuse('connected_account_oauth_denied');

        let answerKey: Uint8Array | null = null;
        try {
            const mode = await readContribution(scope);
            const sealed = readSealedAttempt(attempt.verifier);
            const attemptKey = sealed.success && readBrokerEntryWrappingKey(settings, sealed.data.keyId);
            const staged = mode && sealed.success && attemptKey && await openBrokerEntrySecret(attemptKey,
                attemptContext(entryDigest, stateDigest), sealed.data, stagedAttempt);
            answerKey = staged ? decodeCanonicalBase64UrlFixedLength(staged.answerKey, 32) : null;
            if (!mode || !staged || !answerKey) return refuse(brokerUnavailable().errorCode);

            const result = await mode.complete({ state: answer.state, code: answer.code, callbackUrl, pkceVerifier: staged.verifier,
                attemptCredentials: staged.attemptCredentials, configurationValues: scope.settings, destination: scope.destination, http,
                signal: createRequestAbortSignal(reply) });
            const envelope = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(scope, key.keyId), {
                credentialValues: result.credentialValues, configurationValues: result.configurationValues,
            });
            const { sealedAnswer } = sealBrokerOAuthAnswerV1(answerKey, entryDigest, {
                status: 'connected', providerAccountId: result.providerAccountId, displayName: result.displayName,
                ...(result.details !== undefined ? { details: result.details } : {}),
            }, randomBytes);
            const providerIdentity = result.providerAccountId && result.providerIssuer && 'service' in scope.ref
                ? computeCanonicalDomainSeparatedDigest('happier:broker:oauth-provider-identity:v1',
                    [scope.ref.service.pluginId, scope.ref.service.localId, result.providerIssuer, result.providerAccountId]) : undefined;
            const returnDigest = computeBrokerOAuthReturnDigestV1(returnValue);
            if (!await store.stageEntryOAuth(entryDigest, {
                oauth: 'waiting', sealedAnswer, returnDigest,
                ...(providerIdentity ? { providerIdentity } : {}),
                ...(result.installation !== undefined ? { installation: result.installation } : {}),
                ...(result.replacement ? { replacement: result.replacement } : {}),
            }, envelope, Date.now())) return refuse('oauth_state_unavailable');
            return reply.redirect(returnUrl, 303);
        } catch (error) {
            const failure = isPluginError(error) ? brokerFailure(error.code) : brokerUnavailable();
            return refuse(failure.errorCode);
        } finally {
            answerKey?.fill(0);
        }
    });

    async function beginEnrollment(entry: BrokerEntryV1 | BrokerScopedEntryV1, signature: string, sealedSecret: BrokerSealedSecretV1, entryDigest: string, signal: AbortSignal) {
        const mode = await readContribution(entry);
        const callback = resolveBrokerOAuthCallbackV1(baseUrl, entry.destination);
        if (!mode || !callback || entry.completion?.callbackUrl !== callback.href) return brokerUnavailable();
        if (await store.readEntryOAuth(entryDigest)) return readBrokerOAuthEntry(store, entryDigest);
        const stateDigest = callbackStateDigest(entry.completion.stateDigest, callback.pathname);
        const scope = 'owner' in entry ? readBrokerScopedEntryHeaderV1(entry) : readBrokerEntryHeaderV1(entry);
        const supplied = await openBrokerStoredEntrySecret(settings, scope, sealedSecret, pendingSecret);
        const answerKey = supplied && decodeCanonicalBase64UrlFixedLength(supplied.answerKey, 32);
        if (!supplied || !answerKey) return brokerUnavailable();
        try {
            const pkce = await newPkce();
            const result = await mode.begin({ state: BROKER_OAUTH_STATE_PLACEHOLDER_V1, callbackUrl: callback.href,
                pkce: { method: 'S256', challenge: pkce.challenge }, configurationValues: entry.settings,
                configurationSecrets: supplied.configurationValues, destination: entry.destination, http, signal });
            const staged = await sealBrokerEntrySecret(key, attemptContext(entryDigest, stateDigest), {
                answerKey: supplied.answerKey, verifier: pkce.verifier, attemptCredentials: result.attemptCredentials,
            });
            const started = await store.beginEntryOAuth(scope, entryDigest,
                { stateDigest, sealed: JSON.stringify(staged), expiresAt: Date.now() + lifetime }, signature);
            if (!started) return readBrokerOAuthEntry(store, entryDigest);
            if (!started.ok) return brokerFailure(started.code);
            return sealBrokerOAuthAnswerV1(answerKey, entryDigest, {
                status: 'awaitingOAuth', authorizationUrl: result.authorizationUrl, ...(result.form ? { form: result.form } : {}),
            }, randomBytes);
        } catch (error) {
            return isPluginError(error) ? brokerFailure(error.code) : brokerUnavailable();
        } finally {
            answerKey.fill(0);
        }
    }
    return { beginEnrollment, startSignIn, readSignIn };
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
    activation?: Readonly<{ scope: BrokerEntryHeaderV1 | BrokerScopedEntryHeaderV1; returnValue: string }>, onActivated?: () => Promise<void>,
) {
    const now = Date.now();
    const returnDigest = activation && computeBrokerOAuthReturnDigestV1(activation.returnValue);
    const activated = activation && returnDigest && await store.activateEntryOAuth(activation.scope, entryDigest, returnDigest, now);
    if (typeof activated === 'object') return brokerFailure(activated.code);
    if (activated) await onActivated?.();
    const attempt = await store.readEntryOAuth(entryDigest);
    if (!attempt) return brokerFailure('oauth_state_unavailable');
    const { target } = attempt;
    if (target.oauth === 'denied') return brokerFailure(target.code);
    if (target.oauth === 'connected') {
        if (target.returnDigest && target.returnDigest !== returnDigest) return brokerFailure('oauth_state_unavailable');
        return { ok: true as const, status: 'connected' as const, entryDigest, sealedAnswer: target.sealedAnswer,
            ...(target.installation !== undefined ? { installation: target.installation } : {}) };
    }
    if (!attempt.expires_at || Number(attempt.expires_at) <= now) return brokerFailure('oauth_state_unavailable');
    if (activation && !activated) return brokerFailure('oauth_state_unavailable');
    return { ok: true as const, status: 'awaitingOAuth' as const, entryDigest };
}
