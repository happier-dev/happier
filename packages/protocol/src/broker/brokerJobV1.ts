import { SavedSecretResourceIdV1Schema } from '../account/settings/savedSecretReferenceV1.js';
import { ActionIdSchema } from '../actions/actionIds.js';
import { QualifiedConnectedAccountRefSchema, type QualifiedConnectedAccountRef } from '../connect/qualifiedConnectedAccountPersistence.js';
import {
    ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES, verifyAccountMlDsa65,
} from '../crypto/accountMlDsa65.js';
import { ACCOUNT_DIRECTORY_ASSERTION_CLOCK_SKEW_MS } from '../auth/accountDirectory.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema, DeploymentTimestampV1Schema } from '../deployments/deploymentIdentifiersV1.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { decodeCanonicalBase64UrlFixedLength } from '../machines/peer/mediation/strictBase64Url.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { QualifiedPluginActionIdSchema } from '../plugins/actions/qualifiedActionId.js';
import { z } from '../zodRuntimePolicy.js';

export const BROKER_ENTRIES_PATH_V1 = '/v1/private/broker/entries';
export const BROKER_WITHDRAW_ENTRY_PATH_V1 = '/v1/private/broker/entries/withdraw';
export const BROKER_JOBS_PATH_V1 = '/v1/private/broker/jobs';
export const HOME_BROKER_ENTRIES_PATH_V1 = '/v1/broker/entries';
export const HOME_BROKER_WITHDRAW_ENTRY_PATH_V1 = '/v1/broker/entries/withdraw';
export const HOME_BROKER_JOBS_PATH_V1 = '/v1/broker/jobs';

const id = DeploymentIdentifierV1Schema;
const base64url = z.regex(/^[A-Za-z0-9_-]+$/u);
const digest = z.string().check(z.refine(value => decodeCanonicalBase64UrlFixedLength(value, 32) !== null));
const fields = () => ({ v: z.literal(1), brokerId: id, homeId: id });
const time = () => ({ issuedAt: DeploymentTimestampV1Schema, expiresAt: DeploymentTimestampV1Schema });

export const BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1 = 'savedSecret';

export const BrokerSavedSecretRefV1Schema = lazyZodSchema(() => z.strictObject({
    savedSecret: SavedSecretResourceIdV1Schema, revision: DeploymentRevisionV1Schema,
}));

const entryHeaderFields = () => ({
    ...fields(), accountId: id, entryId: z.uuid(), entryVersion: DeploymentRevisionV1Schema,
    ref: z.union([asProtocolZod(QualifiedConnectedAccountRefSchema), BrokerSavedSecretRefV1Schema]),
    authenticationModeId: id, destination: z.nullable(z.string()), replaces: z.optional(digest),
    settings: z.record(z.string(), StrictJsonValueSchema), ownerSigningPublicKey: z.string().check(base64url),
});

function hasValidSavedSecretEntry(header: Readonly<{
    ref: z.output<typeof BrokerSavedSecretRefV1Schema> | QualifiedConnectedAccountRef;
    authenticationModeId: string;
    destination: string | null;
    settings: object;
    completion?: unknown;
    replaces?: string;
}>): boolean {
    const savedSecretMode = header.authenticationModeId === BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1;
    return 'savedSecret' in header.ref
        ? savedSecretMode && header.destination === null && Object.keys(header.settings).length === 0 && header.completion === undefined
            && header.replaces === undefined
        : !savedSecretMode;
}

export const BrokerEntryHeaderV1Schema = lazyZodSchema(() => z.strictObject(entryHeaderFields())
    .check(z.refine(hasValidSavedSecretEntry)));
export type BrokerEntryHeaderV1 = z.output<typeof BrokerEntryHeaderV1Schema>;

export const BrokerSealedSecretV1Schema = lazyZodSchema(() => z.strictObject({
    keyId: id, ciphertext: z.string().check(base64url),
}));
export type BrokerSealedSecretV1 = z.output<typeof BrokerSealedSecretV1Schema>;
export const BrokerEntryV1Schema = lazyZodSchema(() => z.strictObject({
    ...entryHeaderFields(),
    sealedSecretDigest: digest,
    completion: z.optional(z.strictObject({ stateDigest: digest, callbackUrl: z.url() })),
}).check(z.refine(entry => hasValidSavedSecretEntry(entry) && (entry.replaces === undefined || entry.completion !== undefined))));
export type BrokerEntryV1 = z.output<typeof BrokerEntryV1Schema>;
export const SignedBrokerEntryV1Schema = lazyZodSchema(() => z.strictObject({
    entry: BrokerEntryV1Schema, signature: z.string().check(base64url),
}));
export type SignedBrokerEntryV1 = z.output<typeof SignedBrokerEntryV1Schema>;

export const BrokerConnectedAccountCredentialV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    signedEntry: SignedBrokerEntryV1Schema,
    entryDigest: digest,
    completion: z.strictObject({ accountId: z.nullable(z.string().check(z.minLength(1))), displayName: z.nullable(z.string()) }),
}).check(z.refine(credential => credential.signedEntry.entry.completion !== undefined
    && !('savedSecret' in credential.signedEntry.entry.ref)
    && computeBrokerEntryDigestV1(credential.signedEntry.entry) === credential.entryDigest)));
export type BrokerConnectedAccountCredentialV1 = z.output<typeof BrokerConnectedAccountCredentialV1Schema>;

export const BrokerEntrySubmissionV1Schema = lazyZodSchema(() => z.extend(SignedBrokerEntryV1Schema, {
    sealedSecret: z.optional(BrokerSealedSecretV1Schema),
    returnValue: z.optional(digest),
}).check(z.refine(body => body.sealedSecret === undefined || body.returnValue === undefined)));
export type BrokerEntrySubmissionV1 = z.output<typeof BrokerEntrySubmissionV1Schema>;

const BrokerEntryPinV1Schema = lazyZodSchema(() => z.strictObject({ entryDigest: digest }));
export const BrokerPressV1Schema = lazyZodSchema(() => z.strictObject({
    ...fields(), ...time(), operationId: z.uuid(),
    entries: z.array(BrokerEntryPinV1Schema).check(z.minLength(1), z.refine(pins =>
        pins.every((pin, index) => index === 0 || pins[index - 1]!.entryDigest < pin.entryDigest))),
    actionId: z.union([ActionIdSchema, QualifiedPluginActionIdSchema]), inputDigest: digest,
    requester: z.strictObject({ accountId: id, sessionId: z.nullable(id) }),
}));
export type BrokerPressV1 = z.output<typeof BrokerPressV1Schema>;
export const SignedBrokerPressV1Schema = lazyZodSchema(() => z.strictObject({
    request: BrokerPressV1Schema, signature: z.string().check(base64url),
}));
export type SignedBrokerPressV1 = z.infer<typeof SignedBrokerPressV1Schema>;

export const BrokerJobV1Schema = lazyZodSchema(() => z.strictObject({
    press: SignedBrokerPressV1Schema,
    input: StrictJsonValueSchema,
}));
export type BrokerJobV1 = z.output<typeof BrokerJobV1Schema>;
export const BrokerJobSuccessV1Schema = lazyZodSchema(() => z.strictObject({ ok: z.literal(true), result: StrictJsonValueSchema }));
export const BrokerEntrySuccessV1Schema = lazyZodSchema(() => z.strictObject({ ok: z.literal(true), entryDigest: digest }));

export const BrokerWithdrawalV1Schema = lazyZodSchema(() => z.strictObject({
    ...fields(), ...time(), accountId: id, entryId: z.uuid(), entryDigest: digest, entryVersion: DeploymentRevisionV1Schema,
}));
export type BrokerWithdrawalV1 = z.output<typeof BrokerWithdrawalV1Schema>;
export const SignedBrokerWithdrawalV1Schema = lazyZodSchema(() => z.strictObject({
    request: BrokerWithdrawalV1Schema, signature: z.string().check(base64url),
}));

const encoder = new TextEncoder();
const canonicalBytes = (value: unknown) => encoder.encode(createCanonicalJsonSigningInput(value));

export function readBrokerEntryHeaderV1({ sealedSecretDigest: _secretDigest, completion: _completion, ...header }: BrokerEntryV1): BrokerEntryHeaderV1 {
    return header;
}

export function createBrokerEntrySigningInputV1(entry: BrokerEntryV1): Uint8Array {
    return canonicalBytes({ domain: 'happier:broker:entry:v1', entry });
}

export function computeBrokerSealedSecretDigestV1({ keyId, ciphertext }: BrokerSealedSecretV1): string {
    return computeCanonicalDomainSeparatedDigest('happier:broker:sealed-secret:v1', [keyId, ciphertext]);
}

export function computeBrokerEntryDigestV1(entry: BrokerEntryV1): string {
    return computeCanonicalDomainSeparatedDigest('happier:broker:entry-digest:v1', [createBrokerEntrySigningInputV1(entry)]);
}

export function createBrokerEntrySealContextV1(header: BrokerEntryHeaderV1, keyId: string): Uint8Array {
    return canonicalBytes({ domain: 'happier:broker:entry-seal:v1', header, keyId });
}

export function createBrokerPressSigningInputV1(request: BrokerPressV1): Uint8Array {
    return canonicalBytes({ domain: 'happier:broker:press:v1', request });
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
