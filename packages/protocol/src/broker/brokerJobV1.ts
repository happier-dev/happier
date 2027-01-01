import { ActionIdSchema } from '../actions/actionIds.js';
import { ApiTokenUuidV4Schema } from '../auth/accountApiTokenCredentialV1.js';
import {
    ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES,
    deriveAccountMlDsa65PublicKey, signAccountMlDsa65, verifyAccountMlDsa65,
} from '../crypto/accountMlDsa65.js';
import { encodeBase64 } from '../crypto/base64.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { deriveApiTokenBrokerSigningSeedV1 } from '../crypto/keyDerivation.js';
import { ACCOUNT_DIRECTORY_ASSERTION_CLOCK_SKEW_MS } from '../auth/accountDirectory.js';
import { HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1 } from '../dataViews/hostedDataViewActionIdsV1.js';
import { DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1 } from '../deployments/deploymentActionIdsV1.js';
import { DeploymentRevisionV1Schema, DeploymentTimestampV1Schema } from '../deployments/deploymentIdentifiersV1.js';
export { deriveBrokerDataViewDeliverySchedulePressOperationIdV1 } from '../deployments/privateBrokerOccurrenceIdV1.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { decodeCanonicalBase64UrlFixedLength } from '../machines/peer/mediation/strictBase64Url.js';
import { parseQualifiedPluginActionId, QualifiedPluginActionIdSchema } from '../plugins/actions/qualifiedActionId.js';
import { TEAM_CREDENTIAL_BROKER_SHARE_VALUE_ACTION_ID_V1 } from '../teams/credentials/actionIdsV1.js';
import { z } from '../zodRuntimePolicy.js';
import { BrokerPermissionPublicKeyV1Schema, BrokerPermissionRefV1Schema } from './brokerPermissionReferenceV1.js';
export { BrokerPermissionRefV1Schema, type BrokerPermissionRefV1 } from './brokerPermissionReferenceV1.js';
import {
    BrokerSavedSecretRefV1Schema,
    brokerBase64UrlSchemaV1 as base64url, brokerCanonicalBytesV1 as canonicalBytes, brokerDigestSchemaV1 as digest,
    brokerIdentifierSchemaV1 as id, brokerScopeFieldsV1 as fields,
    BrokerScopedAddressV1Schema, BrokerScopedEntrySubmissionV1Schema, BrokerEntrySubmissionV1Schema,
    BrokerSealedSecretV1Schema, computeBrokerSealedSecretDigestV1, type BrokerSealedSecretV1,
} from './brokerEntryV1.js';

export {
    BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1, BrokerConnectedAccountCredentialV1Schema, BrokerEntryHeaderV1Schema,
    BrokerEntrySubmissionV1Schema, BrokerEntrySuccessV1Schema, BrokerEntryV1Schema, BrokerSavedSecretRefV1Schema,
    BrokerSealedSecretV1Schema, SignedBrokerEntryV1Schema, computeBrokerEntryDigestV1,
    computeBrokerSealedSecretDigestV1, createBrokerEntrySealContextV1, createBrokerEntrySigningInputV1,
    readBrokerEntryHeaderV1, BrokerScopedAddressV1Schema, BrokerScopedEntryHeaderV1Schema,
    BrokerScopedEntrySubmissionV1Schema, BrokerScopedEntryV1Schema, BrokerScopedOwnerV1Schema, BrokerScopeEndV1Schema,
    readBrokerOwnerV1, readBrokerScopedEntryHeaderV1, sameBrokerOwnerV1,
} from './brokerEntryV1.js';
export type {
    BrokerConnectedAccountCredentialV1, BrokerEntryHeaderV1, BrokerEntrySubmissionV1, BrokerEntryV1,
    BrokerSealedSecretV1, SignedBrokerEntryV1, BrokerScopedAddressV1, BrokerScopedEntryHeaderV1,
    BrokerScopedEntryV1, BrokerScopedOwnerV1, BrokerOwnerV1,
} from './brokerEntryV1.js';

export const BROKER_ENTRIES_PATH_V1 = '/v1/private/broker/entries';
export const BROKER_WITHDRAW_ENTRY_PATH_V1 = '/v1/private/broker/entries/withdraw';
export const BROKER_JOBS_PATH_V1 = '/v1/private/broker/jobs';
export const BROKER_PROVIDER_REGISTRATIONS_PATH_V1 = '/v1/private/broker/registrations';
export const BrokerProviderRegistrationChangeV1Schema = lazyZodSchema(() => z.strictObject({
    operation: z.enum(['renew', 'remove']),
    registrationRef: z.uuid(),
}));
export const BrokerProviderRegistrationResultV1Schema = lazyZodSchema(() => z.strictObject({
    registrationRef: z.uuid(),
}));
export const BrokerProviderRegistrationChangeResultV1Schema = lazyZodSchema(() => z.union([
    z.strictObject({ ok: z.literal(true), outcome: z.literal('renewed'), expiresAt: DeploymentTimestampV1Schema }),
    z.strictObject({ ok: z.literal(true), outcome: z.enum(['removed', 'removal_unconfirmed']) }),
]));
export const HOME_BROKER_ENTRIES_PATH_V1 = '/v1/broker/entries';
export const HOME_BROKER_WITHDRAW_ENTRY_PATH_V1 = '/v1/broker/entries/withdraw';
export const HOME_BROKER_JOBS_PATH_V1 = '/v1/broker/jobs';
export const HOME_BROKER_SOCIAL_MEDIA_PATH_V1 = '/v1/broker/social/media';
export const BROKER_BINARY_CONTENT_TYPE_V1 = 'application/octet-stream';

export function encodeBrokerBinaryHeaderV1(value: unknown): readonly [Uint8Array, Uint8Array] {
    const header = new TextEncoder().encode(JSON.stringify(value));
    const prefix = new Uint8Array(4);
    new DataView(prefix.buffer).setUint32(0, header.length);
    return [prefix, header];
}

const time = () => ({ issuedAt: DeploymentTimestampV1Schema, expiresAt: DeploymentTimestampV1Schema });

const BrokerEntryPinV1Schema = lazyZodSchema(() => z.strictObject({ entryDigest: digest }));
export const BrokerEntryReplacementDetailsV1Schema = BrokerEntryPinV1Schema;
export const BrokerWithdrawalReplacementDetailsV1Schema = lazyZodSchema(() => z.strictObject({
    sealedAnswer: z.string().check(base64url),
}));
export const BrokerWithdrawalReplacementV1Schema = lazyZodSchema(() => z.strictObject({
    entryId: z.uuid(), entryDigest: digest, entryVersion: DeploymentRevisionV1Schema,
}));
export type BrokerWithdrawalReplacementV1 = z.output<typeof BrokerWithdrawalReplacementV1Schema>;
export const BROKER_WITHDRAWAL_REPLACEMENT_KIND_V1 = 'replaced';
export const BrokerPressV1Schema = lazyZodSchema(() => z.strictObject({
    ...fields(), ...time(), operationId: z.uuid(),
    entries: z.array(BrokerEntryPinV1Schema).check(z.minLength(1), z.refine(pins =>
        pins.every((pin, index) => index === 0 || pins[index - 1]!.entryDigest < pin.entryDigest))),
    actionId: z.union([ActionIdSchema, QualifiedPluginActionIdSchema, z.literal(TEAM_CREDENTIAL_BROKER_SHARE_VALUE_ACTION_ID_V1)]), inputDigest: digest,
    schedulePermission: z.optional(BrokerPermissionRefV1Schema),
    requester: z.strictObject({ accountId: id, sessionId: z.nullable(id) }),
}));
export type BrokerPressV1 = z.output<typeof BrokerPressV1Schema>;
export const SignedBrokerPressV1Schema = lazyZodSchema(() => z.strictObject({
    request: BrokerPressV1Schema, signature: z.string().check(base64url),
}));
export const BrokerApiKeyPressV1Schema = lazyZodSchema(() => z.strictObject({
    request: z.strictObject({
        ...BrokerPressV1Schema.shape,
        entries: z.tuple([BrokerEntryPinV1Schema]),
        requester: z.strictObject({ accountId: id, sessionId: z.null() }),
        schedulePermission: z.optional(z.never()),
    }),
    tokenId: ApiTokenUuidV4Schema,
}));
export type BrokerApiKeyPressV1 = z.output<typeof BrokerApiKeyPressV1Schema>;
export const SignedBrokerApiKeyPressV1Schema = lazyZodSchema(() => z.extend(BrokerApiKeyPressV1Schema, {
    signature: z.string().check(z.refine(value =>
        decodeCanonicalBase64UrlFixedLength(value, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES) !== null)),
}));
export type SignedBrokerApiKeyPressV1 = z.output<typeof SignedBrokerApiKeyPressV1Schema>;
export const BrokerApiKeyPressDetailsV1Schema = lazyZodSchema(() => z.strictObject({
    brokerId: id,
    entries: BrokerApiKeyPressV1Schema.shape.request.shape.entries,
    ...time(),
}));
export const BrokerApiKeyHostedJobV1Schema = lazyZodSchema(() => z.strictObject({
    apiKeyPress: SignedBrokerApiKeyPressV1Schema,
    input: StrictJsonValueSchema,
}));
export const BrokerDataViewDeliverySchedulePressV1Schema = lazyZodSchema(() => z.strictObject({
    ...BrokerPressV1Schema.shape,
    entries: z.tuple([]),
    actionId: z.literal(HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1),
    schedulePermission: BrokerPermissionRefV1Schema,
}));
export type BrokerDataViewDeliverySchedulePressV1 = z.output<typeof BrokerDataViewDeliverySchedulePressV1Schema>;
export const SignedBrokerDataViewDeliverySchedulePressV1Schema = lazyZodSchema(() => z.strictObject({
    request: BrokerDataViewDeliverySchedulePressV1Schema, signature: z.string().check(base64url),
}));
export type SignedBrokerDataViewDeliverySchedulePressV1 = z.output<typeof SignedBrokerDataViewDeliverySchedulePressV1Schema>;
type BrokerPressSigningRequestV1 = BrokerPressV1 | BrokerDataViewDeliverySchedulePressV1;
/** Routing supplied by the authenticated Home after admitting the signed acquisition. */
export const BrokerRentalRoutingV1Schema = lazyZodSchema(() => z.strictObject({
    entryDigest: digest,
    managedId: z.uuid(),
    lease: z.strictObject({ id: z.string().check(z.minLength(1)), endsAt: DeploymentTimestampV1Schema }),
    holdId: z.string().check(z.minLength(1)),
}));
export type BrokerRentalRoutingV1 = z.output<typeof BrokerRentalRoutingV1Schema>;
export type SignedBrokerPressV1 = z.infer<typeof SignedBrokerPressV1Schema>;

export const BrokerJobV1Schema = lazyZodSchema(() => z.strictObject({
    press: SignedBrokerPressV1Schema,
    input: StrictJsonValueSchema,
    rentalRouting: z.optional(BrokerRentalRoutingV1Schema),
    sealedInput: z.optional(BrokerSealedSecretV1Schema),
}).check(z.refine(({ press: { request }, sealedInput }) =>
    request.actionId === TEAM_CREDENTIAL_BROKER_SHARE_VALUE_ACTION_ID_V1
        ? sealedInput !== undefined && request.schedulePermission === undefined
        : sealedInput === undefined || request.actionId === DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1
            || (request.schedulePermission === undefined && parseQualifiedPluginActionId(request.actionId) !== null))));
export type BrokerJobV1 = z.output<typeof BrokerJobV1Schema>;
export const BrokerJobSuccessV1Schema = lazyZodSchema(() => z.strictObject({ ok: z.literal(true), result: StrictJsonValueSchema }));

export const BrokerWithdrawalV1Schema = lazyZodSchema(() => z.strictObject({
    ...fields(), ...time(), accountId: id, entryId: z.uuid(), entryDigest: digest, entryVersion: DeploymentRevisionV1Schema,
    savedSecret: z.optional(BrokerSavedSecretRefV1Schema),
    replacementEntryDigest: z.optional(digest),
    // Development builds signed this shape without a key. The relay and Broker refuse those requests.
    answerKey: z.optional(BrokerSealedSecretV1Schema),
}));
export type BrokerWithdrawalV1 = z.output<typeof BrokerWithdrawalV1Schema>;
export const SignedBrokerWithdrawalV1Schema = lazyZodSchema(() => z.strictObject({
    request: BrokerWithdrawalV1Schema, signature: z.string().check(base64url),
}));

export type SignedBrokerWithdrawalV1 = z.output<typeof SignedBrokerWithdrawalV1Schema>;

export const BrokerWithdrawalReceiptV1Schema = lazyZodSchema(() => z.strictObject({
    ok: z.literal(true), entryDigest: digest, sealedAnswer: z.string().check(base64url),
}));
export type BrokerWithdrawalReceiptV1 = z.output<typeof BrokerWithdrawalReceiptV1Schema>;
export const BROKER_WITHDRAWAL_ANSWER_KIND_V1 = 'withdrawn';
export const BrokerWithdrawalAnswerV1Schema = lazyZodSchema(() => z.strictObject({
    entryDigest: digest,
    removalUnconfirmed: z.optional(z.array(z.string().check(z.minLength(1)))),
}));

export function createBrokerWithdrawalSealContextV1({ answerKey: _, ...request }: BrokerWithdrawalV1, keyId: string): Uint8Array {
    return canonicalBytes({ domain: 'happier:broker:withdrawal-answer-key:v1', keyId, request });
}

export function computeSignedBrokerWithdrawalDigestV1({ request, signature }: SignedBrokerWithdrawalV1): string {
    return computeCanonicalDomainSeparatedDigest('happier:broker:signed-withdrawal:v1', [
        createBrokerWithdrawalSigningInputV1(request), signature,
    ]);
}

export const BrokerEntryKeyPinV1Schema = lazyZodSchema(() => z.extend(BrokerScopedAddressV1Schema, {
    entryDigest: digest, signingPublicKey: z.string().check(base64url),
    replacesSigningKey: z.optional(z.literal(true)),
    addedSigningPublicKey: z.string().check(z.refine(value =>
        decodeCanonicalBase64UrlFixedLength(value, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES) !== null)),
}));
export type BrokerEntryKeyPinV1 = z.output<typeof BrokerEntryKeyPinV1Schema>;
export const BrokerScopedEntryWithdrawalV1Schema = lazyZodSchema(() =>
    z.extend(BrokerScopedAddressV1Schema, { entryDigest: digest }));
export type BrokerScopedEntryWithdrawalV1 = z.output<typeof BrokerScopedEntryWithdrawalV1Schema>;
export const BrokerScopedEntryReadV1Schema = lazyZodSchema(() => z.strictObject({
    read: BrokerScopedEntryWithdrawalV1Schema,
    includeSigner: z.optional(z.literal(true)),
}));
export const BrokerScopedEntryWithSignerV1Schema = lazyZodSchema(() => z.strictObject({
    ok: z.literal(true), entryDigest: digest, signingPublicKey: z.string().check(base64url),
}));
const signerScope = () => ({
    ...fields(), accountId: id, signingPublicKey: BrokerPermissionPublicKeyV1Schema,
});
const confirmedPermissions = () => z.array(digest).check(z.refine(digests => new Set(digests).size === digests.length));

/** An Account's signing key names its successor. Everything the Broker holds under the old key moves with it. */
export const BrokerSignerChangeV1Schema = lazyZodSchema(() => z.strictObject({
    ...signerScope(), nextSigningPublicKey: BrokerPermissionPublicKeyV1Schema,
    /** Digests of the permissions the person kept. The signature binds the choice to this one change. */
    confirmed: confirmedPermissions(),
    issuedAt: DeploymentTimestampV1Schema,
}).check(z.refine(change => change.signingPublicKey !== change.nextSigningPublicKey)));
export type BrokerSignerChangeV1 = z.output<typeof BrokerSignerChangeV1Schema>;

/** The current key allows permissions that the last signer change left paused. */
export const BrokerPermissionConfirmationV1Schema = lazyZodSchema(() => z.strictObject({
    ...signerScope(), confirmed: confirmedPermissions(),
    /** `issuedAt` of the last accepted signer change, so an earlier confirmation by a returning key counts for nothing. */
    signerChangeIssuedAt: DeploymentTimestampV1Schema,
}));
export type BrokerPermissionConfirmationV1 = z.output<typeof BrokerPermissionConfirmationV1Schema>;

/** The Broker answers under the sealed key, so the Home cannot add a permission to what the person signs. */
export const BrokerPermissionListRequestV1Schema = lazyZodSchema(() => z.strictObject({
    ...signerScope(), ...time(), answerKey: BrokerSealedSecretV1Schema,
}));
export type BrokerPermissionListRequestV1 = z.output<typeof BrokerPermissionListRequestV1Schema>;

export const SignedBrokerSignerChangeV1Schema = lazyZodSchema(() => z.strictObject({
    statement: BrokerSignerChangeV1Schema, signature: z.string().check(base64url),
    /** The next key's signatures over the unchanged permissions. One that the statement does not name is ignored. */
    confirmations: z.array(z.extend(BrokerPermissionRefV1Schema, { signature: z.string().check(base64url) })),
}));
export type SignedBrokerSignerChangeV1 = z.output<typeof SignedBrokerSignerChangeV1Schema>;

export const BrokerSignerChangeRequestV1Schema = lazyZodSchema(() => z.union([
    z.strictObject({ signerChange: SignedBrokerSignerChangeV1Schema }),
    z.strictObject({ permissionConfirmation: z.strictObject({
        statement: BrokerPermissionConfirmationV1Schema, signature: z.string().check(base64url),
    }) }),
    z.strictObject({ permissionList: z.strictObject({
        request: BrokerPermissionListRequestV1Schema, signature: z.string().check(base64url),
    }) }),
]));
export type BrokerSignerChangeRequestV1 = z.output<typeof BrokerSignerChangeRequestV1Schema>;
/** `reconnect` names the entries that could not be opened and stayed behind. */
export const BrokerSignerChangeSuccessV1Schema = lazyZodSchema(() => z.strictObject({ ok: z.literal(true), reconnect: z.array(digest) }));
/** The Home still holds an earlier change that the Broker has not received. Only a new recovery key may follow it. */
export const BROKER_SIGNER_CHANGE_UNDELIVERED_V1 = 'broker_signer_change_undelivered';
/** What the Broker said to the change that travelled with a switch. While it is undelivered, the former key still counts there. */
export const BrokerSignerChangeDeliveryV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('delivered'), reconnect: z.array(digest) }),
    z.strictObject({ status: z.literal('undelivered') }),
    /** Final. Nothing moved, so everything under the former key is connected again. */
    z.strictObject({ status: z.literal('refused'), reason: z.string() }),
]));
export type BrokerSignerChangeDeliveryV1 = z.output<typeof BrokerSignerChangeDeliveryV1Schema>;
/** Only the named permissions that work now. A withdrawn or ended one is missing. */
export const BrokerPermissionConfirmationSuccessV1Schema = lazyZodSchema(() =>
    z.strictObject({ ok: z.literal(true), confirmed: z.array(digest) }));
export const BrokerPermissionListSuccessV1Schema = lazyZodSchema(() =>
    z.strictObject({ ok: z.literal(true), sealedAnswer: z.string().check(base64url) }));

export const BrokerEntryEnrollmentV1Schema = lazyZodSchema(() => z.union([
    BrokerEntrySubmissionV1Schema, BrokerScopedEntrySubmissionV1Schema, BrokerScopedEntryReadV1Schema, z.strictObject({
        pin: BrokerEntryKeyPinV1Schema, signature: z.string().check(base64url),
    }), BrokerSignerChangeRequestV1Schema,
]));
export const BrokerEntryWithdrawalV1Schema = lazyZodSchema(() =>
    z.union([SignedBrokerWithdrawalV1Schema, BrokerScopedEntryWithdrawalV1Schema]));
export const BrokerScopeEndSuccessV1Schema = lazyZodSchema(() =>
    z.strictObject({ ok: z.literal(true), ended: z.literal(true) }));

export function createBrokerEntryPinSigningInputV1(pin: BrokerEntryKeyPinV1): Uint8Array {
    return canonicalBytes({ domain: 'happier:broker:entry-pin:v1', pin });
}

export function createBrokerSignerChangeSigningInputV1(statement: BrokerSignerChangeV1): Uint8Array {
    return canonicalBytes({ domain: 'happier:broker:signer-change:v1', statement });
}

export function createBrokerPermissionConfirmationSigningInputV1(statement: BrokerPermissionConfirmationV1): Uint8Array {
    return canonicalBytes({ domain: 'happier:broker:permission-confirmation:v1', statement });
}

export function createBrokerPermissionListSigningInputV1(request: BrokerPermissionListRequestV1): Uint8Array {
    return canonicalBytes({ domain: 'happier:broker:permission-list:v1', request });
}

export function createBrokerPermissionListSealContextV1({ answerKey: _, ...request }: Omit<BrokerPermissionListRequestV1, 'answerKey'>
    & { answerKey?: BrokerSealedSecretV1 }, keyId: string): Uint8Array {
    return canonicalBytes({ domain: 'happier:broker:permission-list-answer-key:v1', keyId, request });
}

/** Binds the sealed answer to this one signed request. */
export function computeBrokerPermissionListDigestV1(request: BrokerPermissionListRequestV1): string {
    return computeCanonicalDomainSeparatedDigest('happier:broker:permission-list-digest:v1', [createBrokerPermissionListSigningInputV1(request)]);
}

export function createBrokerPressSigningInputV1(request: BrokerPressSigningRequestV1, sealedInput?: BrokerSealedSecretV1): Uint8Array {
    return canonicalBytes({
        domain: 'happier:broker:press:v1',
        request,
        ...(sealedInput === undefined ? {} : { sealedInputDigest: computeBrokerSealedSecretDigestV1(sealedInput) }),
    });
}

export function createBrokerApiKeyPressSigningInputV1(
    { request, tokenId }: BrokerApiKeyPressV1,
): Uint8Array {
    return canonicalBytes({
        domain: 'happier:broker:api-key-press:v1', request, tokenId,
    });
}

export async function deriveBrokerApiKeySigningPublicKeyV1(tokenSecret: Uint8Array): Promise<string> {
    const seed = deriveApiTokenBrokerSigningSeedV1(tokenSecret);
    try {
        return encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url');
    } finally {
        seed.fill(0);
    }
}

export async function signBrokerApiKeyPressV1(
    press: BrokerApiKeyPressV1, tokenSecret: Uint8Array, randomBytes: (length: number) => Uint8Array,
): Promise<string> {
    const seed = deriveApiTokenBrokerSigningSeedV1(tokenSecret);
    try {
        const signature = await signAccountMlDsa65(createBrokerApiKeyPressSigningInputV1(press), seed, randomBytes);
        return encodeBase64(signature, 'base64url');
    } finally {
        seed.fill(0);
    }
}

export function createBrokerPressSealContextV1(request: BrokerPressV1, keyId: string): Uint8Array {
    return canonicalBytes({ domain: 'happier:broker:press-operand:v1', request, keyId });
}

export function createBrokerWithdrawalSigningInputV1(request: BrokerWithdrawalV1): Uint8Array {
    return canonicalBytes({ domain: 'happier:broker:withdrawal:v1', request });
}

export async function verifyBrokerOwnerSignatureV1(ownerKey: string, signature: string, message: Uint8Array): Promise<boolean> {
    const key = decodeCanonicalBase64UrlFixedLength(ownerKey, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
    const signed = decodeCanonicalBase64UrlFixedLength(signature, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
    return key !== null && signed !== null && await verifyAccountMlDsa65(message, signed, key);
}

export type BrokerPressTimeSettings = Readonly<{ proofLifetimeMs: number; restoredAt?: number }>;

export function hasValidBrokerPressTime(
    { issuedAt, expiresAt }: Pick<BrokerPressV1, 'issuedAt' | 'expiresAt'>, now: number,
    { proofLifetimeMs, restoredAt }: BrokerPressTimeSettings,
): boolean {
    const lifetime = expiresAt - issuedAt;
    return isAfterBrokerRestore(issuedAt, restoredAt) && lifetime > 0 && lifetime <= proofLifetimeMs
        && issuedAt <= now + ACCOUNT_DIRECTORY_ASSERTION_CLOCK_SKEW_MS && expiresAt > now;
}

export function isAfterBrokerRestore(issuedAt: number, restoredAt?: number): boolean {
    return restoredAt === undefined || issuedAt > restoredAt + ACCOUNT_DIRECTORY_ASSERTION_CLOCK_SKEW_MS;
}
