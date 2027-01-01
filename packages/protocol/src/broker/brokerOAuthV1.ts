import nacl from 'tweetnacl';

import { CONNECTED_ACCOUNT_OAUTH_CALLBACK_PATH_V1 } from '../connect/oauthAuthorizationResponse.js';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { deriveKey } from '../crypto/keyDerivation.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { decodeCanonicalBase64UrlFixedLength } from '../machines/peer/mediation/strictBase64Url.js';
import { z } from '../zodRuntimePolicy.js';
import { QualifiedPluginActionIdSchema } from '../plugins/actions/qualifiedActionId.js';
import { brokerDigestSchemaV1, brokerScopeFieldsV1, BrokerEntrySuccessV1Schema, BrokerScopedAddressV1Schema } from './brokerEntryV1.js';
import { BrokerPermissionRefV1Schema } from './brokerPermissionV1.js';

export const BROKER_OAUTH_STATE_PLACEHOLDER_V1 = 'happier-broker-state';
export const BROKER_OAUTH_CALLBACK_PATH_V1 = '/v1/broker/oauth/callback';

export const BrokerOAuthStartErrorCodeV1Schema = lazyZodSchema(() => z.enum([
    'broker_not_configured',
    'broker_operation_unavailable',
    'broker_operation_outcome_uncertain',
]));
export type BrokerOAuthStartErrorCodeV1 = z.infer<typeof BrokerOAuthStartErrorCodeV1Schema>;

export function readBrokerOAuthStartErrorCodeV1(value: unknown): BrokerOAuthStartErrorCodeV1 | null {
    const candidate = value instanceof Error ? value.message : typeof value === 'string' ? value : null;
    const parsed = BrokerOAuthStartErrorCodeV1Schema.safeParse(candidate);
    return parsed.success ? parsed.data : null;
}

export function readBrokerOAuthCallbackV1(value: string): URL | null {
    try {
        const url = new URL(value);
        return url.href === value && url.protocol === 'https:' && url.pathname === BROKER_OAUTH_CALLBACK_PATH_V1
            && !url.search && !url.hash && !url.username && !url.password ? url : null;
    } catch {
        return null;
    }
}

function readHttpsReturnUrl(value: string): URL | null {
    try {
        const url = new URL(value);
        return url.href === value && url.protocol === 'https:' && !url.search && !url.hash && !url.username && !url.password ? url : null;
    } catch {
        return null;
    }
}

export const BrokerSignInBindingV1Schema = lazyZodSchema(() => z.strictObject({
    binding: StrictJsonValueSchema,
    returnUrl: z.string().check(z.refine(value => readHttpsReturnUrl(value) !== null)),
}));

export const BrokerSignInRequestV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.extend(BrokerScopedAddressV1Schema, {
        kind: z.literal('signIn.start'), entryDigest: brokerDigestSchemaV1, actionId: QualifiedPluginActionIdSchema,
        permission: BrokerPermissionRefV1Schema, binding: StrictJsonValueSchema,
        homeEntryDigest: z.optional(brokerDigestSchemaV1),
    }),
    z.strictObject({
        ...brokerScopeFieldsV1(), kind: z.literal('signIn.read'), attemptDigest: brokerDigestSchemaV1,
        returnValue: brokerDigestSchemaV1,
    }),
]));
export type BrokerSignInRequestV1 = z.output<typeof BrokerSignInRequestV1Schema>;
export type BrokerSignInStartV1 = Extract<BrokerSignInRequestV1, { kind: 'signIn.start' }>;
export type BrokerSignInReadV1 = Extract<BrokerSignInRequestV1, { kind: 'signIn.read' }>;

export const BrokerSignInStartedV1Schema = lazyZodSchema(() => z.strictObject({
    ok: z.literal(true), attemptDigest: brokerDigestSchemaV1, returnValue: brokerDigestSchemaV1, authorizationUrl: z.url(),
}));
const signInIdentityField = () => z.string().check(z.minLength(1));
export const BrokerSignInOutcomeV1Schema = lazyZodSchema(() => z.strictObject({
    identity: z.strictObject({
        issuer: signInIdentityField(), subject: signInIdentityField(),
        displayName: z.optional(signInIdentityField()), login: z.optional(signInIdentityField()),
        email: z.optional(signInIdentityField()), emailVerified: z.optional(z.boolean()),
        organizationId: z.optional(signInIdentityField()), connectionId: z.optional(signInIdentityField()),
        idpId: z.optional(z.nullable(signInIdentityField())),
        groups: z.optional(z.nullable(z.readonly(z.array(signInIdentityField())))),
        groupsIncomplete: z.optional(z.boolean()),
    }),
    membership: z.enum(['allowed', 'denied']),
}));
export type BrokerSignInOutcomeV1 = z.output<typeof BrokerSignInOutcomeV1Schema>;
export const BrokerSignInCompletedV1Schema = lazyZodSchema(() => z.extend(BrokerSignInOutcomeV1Schema, { ok: z.literal(true) }));

export function formatBrokerSignInReturnV1(returnUrl: string, attemptDigest: string): string {
    const url = readHttpsReturnUrl(returnUrl);
    if (!url || !decodeCanonicalBase64UrlFixedLength(attemptDigest, 32)) throw new TypeError('Invalid Broker sign-in return');
    url.searchParams.set('attemptDigest', attemptDigest);
    return url.href;
}

/** One route serves the base callback and the callback of each signed provider origin. */
export const BROKER_OAUTH_CALLBACK_ROUTE_V1 = BROKER_OAUTH_CALLBACK_PATH_V1 + '/:providerOriginDigest?';

/**
 * Each provider origin gets its own redirect address, so a code issued by one
 * provider can't settle an attempt of another. Fixed providers have no signed
 * destination and share the base address.
 */
export function resolveBrokerOAuthCallbackV1(baseUrl: string, destination: string | null): URL | null {
    const callback = readBrokerOAuthCallbackV1(baseUrl);
    if (!callback || destination === null) return callback;
    try {
        const { protocol, origin } = new URL(destination);
        if (protocol !== 'https:') return null;
        callback.pathname += '/' + computeCanonicalDomainSeparatedDigest('happier:broker:oauth-provider-origin:v1', [origin]);
        return callback;
    } catch {
        return null;
    }
}

const returnFragment = 'brokerOAuth';

export function readBrokerOAuthAppCallbackV1(value: string): URL | null {
    try {
        const url = new URL(value);
        return url.href === value && url.protocol === 'https:' && url.pathname.endsWith(CONNECTED_ACCOUNT_OAUTH_CALLBACK_PATH_V1)
            && !url.search && !url.hash && !url.username && !url.password ? url : null;
    } catch {
        return null;
    }
}

export function createBrokerOAuthActivationSigningInputV1(input: Readonly<{ entryDigest: string; returnValue: string }>): Uint8Array {
    return new TextEncoder().encode(createCanonicalJsonSigningInput({
        domain: 'happier:broker:scoped-oauth-activate:v1', entryDigest: input.entryDigest, returnValue: input.returnValue,
    }));
}

export function computeBrokerOAuthReturnDigestV1(returnValue: string): string {
    return computeCanonicalDomainSeparatedDigest('happier:broker:oauth-return:v1', [returnValue]);
}

export function formatBrokerOAuthAppReturnV1(callbackUrl: string, entryDigest: string, returnValue: string): string {
    const url = readBrokerOAuthAppCallbackV1(callbackUrl);
    if (!url || !decodeCanonicalBase64UrlFixedLength(entryDigest, 32) || !decodeCanonicalBase64UrlFixedLength(returnValue, 32)) {
        throw new TypeError('Invalid Broker OAuth return');
    }
    url.hash = returnFragment + '=' + entryDigest + '.' + returnValue;
    return url.href;
}

export function readBrokerOAuthAppReturnV1(value: string, callbackUrl: string): { entryDigest: string; returnValue: string } | null {
    const callback = readBrokerOAuthAppCallbackV1(callbackUrl);
    if (!callback) return null;
    try {
        const url = new URL(value);
        if (url.origin !== callback.origin || url.pathname !== callback.pathname || url.search || url.username || url.password) return null;
        const prefix = '#' + returnFragment + '=';
        if (!url.hash.startsWith(prefix)) return null;
        const [entryDigest, returnValue, ...rest] = url.hash.slice(prefix.length).split('.');
        return rest.length === 0 && entryDigest && returnValue && decodeCanonicalBase64UrlFixedLength(entryDigest, 32)
            && decodeCanonicalBase64UrlFixedLength(returnValue, 32) ? { entryDigest, returnValue } : null;
    } catch {
        return null;
    }
}

const awaitingOAuth = { status: z.literal('awaitingOAuth') };
const connected = { status: z.literal('connected') };
const sealedAnswer = z.string().check(z.regex(/^[A-Za-z0-9_-]+$/u));

export const BrokerOAuthPendingAnswerV1Schema = lazyZodSchema(() => z.extend(BrokerEntrySuccessV1Schema, awaitingOAuth));
export const BrokerOAuthSealedStartAnswerV1Schema = lazyZodSchema(() => z.extend(BrokerEntrySuccessV1Schema, { ...awaitingOAuth, sealedAnswer }));
export const BrokerOAuthSealedCompletionAnswerV1Schema = lazyZodSchema(() => z.extend(BrokerEntrySuccessV1Schema, { ...connected, sealedAnswer, installation: z.optional(StrictJsonValueSchema) }));

const BrokerOAuthAnswerPayloadV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
    z.strictObject({ ...awaitingOAuth, authorizationUrl: z.url(), form: z.optional(z.record(z.string(), z.string())) }),
    z.strictObject({ ...connected, providerAccountId: z.nullable(z.string().check(z.minLength(1))), displayName: z.nullable(z.string()), details: z.optional(StrictJsonValueSchema) }),
]));

type BrokerOAuthAnswerPayloadV1 = z.output<typeof BrokerOAuthAnswerPayloadV1Schema>;
type BrokerOAuthSealedAnswerV1 = z.output<typeof BrokerOAuthSealedStartAnswerV1Schema | typeof BrokerOAuthSealedCompletionAnswerV1Schema>;

/**
 * Seal an answer to the key in the signed request's sealed operand. The caller
 * supplies the exact request digest or operation ID and an answer kind.
 */
export function sealBrokerAnswerV1(
    answerKey: Uint8Array, bindingId: string, kind: string, answer: unknown, randomBytes: (length: number) => Uint8Array,
): string {
    if (answerKey.byteLength !== nacl.secretbox.keyLength || !bindingId || !kind) {
        throw new TypeError('Invalid Broker answer binding');
    }
    const plaintext = new TextEncoder().encode(createCanonicalJsonSigningInput(answer));
    const key = deriveKey(answerKey, 'Happier Broker OAuth Answer v1', [bindingId, kind]);
    try {
        const nonce = randomBytes(nacl.secretbox.nonceLength);
        const boxed = nacl.secretbox(plaintext, nonce, key);
        const packed = new Uint8Array(nonce.length + boxed.length);
        packed.set(nonce);
        packed.set(boxed, nonce.length);
        return encodeBase64(packed, 'base64url');
    } finally {
        plaintext.fill(0);
        key.fill(0);
    }
}

export function openBrokerAnswerV1<A>(
    answerKey: Uint8Array, bindingId: string, kind: string, sealed: string,
    schema: { safeParse: (input: unknown) => { success: true; data: A } | { success: false } },
): A | null {
    if (answerKey.byteLength !== nacl.secretbox.keyLength || !bindingId || !kind) return null;
    const key = deriveKey(answerKey, 'Happier Broker OAuth Answer v1', [bindingId, kind]);
    try {
        const packed = decodeBase64(sealed, 'base64url');
        if (encodeBase64(packed, 'base64url') !== sealed
            || packed.byteLength < nacl.secretbox.nonceLength + nacl.secretbox.overheadLength) return null;
        const plaintext = nacl.secretbox.open(packed.subarray(nacl.secretbox.nonceLength), packed.subarray(0, nacl.secretbox.nonceLength), key);
        if (!plaintext) return null;
        try {
            const parsed = schema.safeParse(JSON.parse(new TextDecoder().decode(plaintext)));
            return parsed.success ? parsed.data : null;
        } finally {
            plaintext.fill(0);
        }
    } catch {
        return null;
    } finally {
        key.fill(0);
    }
}

export function sealBrokerOAuthAnswerV1<A extends BrokerOAuthAnswerPayloadV1>(
    answerKey: Uint8Array, entryDigest: string, answer: A, randomBytes: (length: number) => Uint8Array,
): { ok: true; entryDigest: string; status: A['status']; sealedAnswer: string } {
    if (!decodeCanonicalBase64UrlFixedLength(entryDigest, 32)) throw new TypeError('Invalid Broker OAuth answer binding');
    const { status } = answer;
    const sealedAnswer = sealBrokerAnswerV1(answerKey, entryDigest, status, BrokerOAuthAnswerPayloadV1Schema.parse(answer), randomBytes);
    return { ok: true, entryDigest, status, sealedAnswer };
}

export function openBrokerOAuthAnswerV1(answerKey: Uint8Array, answer: BrokerOAuthSealedAnswerV1): BrokerOAuthAnswerPayloadV1 | null {
    if (!decodeCanonicalBase64UrlFixedLength(answer.entryDigest, 32)) return null;
    const parsed = openBrokerAnswerV1(answerKey, answer.entryDigest, answer.status, answer.sealedAnswer, BrokerOAuthAnswerPayloadV1Schema);
    return parsed?.status === answer.status ? parsed : null;
}

export function computeBrokerOAuthStateDigestV1(state: string): string {
    return computeCanonicalDomainSeparatedDigest('happier:broker:oauth-state:v1', [state]);
}
