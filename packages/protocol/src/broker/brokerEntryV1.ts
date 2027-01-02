import { exactAnswerPart } from '../json/storedReadSchema.js';
import { ApiTokenUuidV4Schema } from '../auth/accountApiTokenCredentialV1.js';
import { SavedSecretResourceIdV1Schema } from '../account/settings/savedSecretReferenceV1.js';
import { QualifiedConnectedAccountRefSchema, type QualifiedConnectedAccountRef } from '../connect/qualifiedConnectedAccountPersistence.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema } from '../deployments/deploymentIdentifiersV1.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { MachineInstallationIdentifierSchema, MachineInstallationKeyFingerprintV1Schema } from '../machines/identity/installationKeySchemas.js';
import { BrokerPermissionRefV1Schema } from './brokerPermissionReferenceV1.js';
import { decodeCanonicalBase64UrlFixedLength } from '../machines/peer/mediation/strictBase64Url.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { z } from '../zodRuntimePolicy.js';

// Saved Secrets and Machine content load this module. Keep Action ids and signature checks in brokerJobV1.
export const brokerIdentifierSchemaV1 = DeploymentIdentifierV1Schema;
export const brokerBase64UrlSchemaV1 = z.regex(/^[A-Za-z0-9_-]+$/u);
export const brokerDigestSchemaV1 = z.string().check(z.refine(value => decodeCanonicalBase64UrlFixedLength(value, 32) !== null));
export const brokerScopeFieldsV1 = () => ({ v: z.literal(1), brokerId: brokerIdentifierSchemaV1, homeId: brokerIdentifierSchemaV1 });
const id = brokerIdentifierSchemaV1;
const base64url = brokerBase64UrlSchemaV1;
const digest = brokerDigestSchemaV1;

export const BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1 = 'savedSecret';

export const BrokerSavedSecretReportPurposeV1Schema = z.enum(['data_view_query', 'telegram_automation_result']);

export const BrokerSavedSecretRefV1Schema = lazyZodSchema(() => z.strictObject({
    savedSecret: SavedSecretResourceIdV1Schema, revision: DeploymentRevisionV1Schema,
    // Legacy signed Saved Secret entries omitted purpose and consented only to deployment.
    purpose: z.optional(BrokerSavedSecretReportPurposeV1Schema),
}));

export const BrokerScopedOwnerV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('home') }),
    z.strictObject({ kind: z.literal('team'), teamId: id }),
]));
export type BrokerScopedOwnerV1 = z.output<typeof BrokerScopedOwnerV1Schema>;
export type BrokerOwnerV1 = BrokerScopedOwnerV1 | { kind: 'account'; accountId: string };

export function sameBrokerOwnerV1(left: BrokerOwnerV1, right: BrokerOwnerV1): boolean {
    switch (left.kind) {
        case 'account': return right.kind === 'account' && left.accountId === right.accountId;
        case 'home': return right.kind === 'home';
        case 'team': return right.kind === 'team' && left.teamId === right.teamId;
    }
}

export function readBrokerOwnerV1(scope: { accountId: string } | { owner: BrokerScopedOwnerV1 }): BrokerOwnerV1 {
    return 'owner' in scope ? scope.owner : { kind: 'account', accountId: scope.accountId };
}

const commonEntryHeaderFields = () => ({
    ...brokerScopeFieldsV1(), entryId: z.uuid(), entryVersion: DeploymentRevisionV1Schema,
    ref: z.union([asProtocolZod(QualifiedConnectedAccountRefSchema), BrokerSavedSecretRefV1Schema]),
    authenticationModeId: id, destination: z.nullable(z.string()),
    settings: z.record(z.string(), StrictJsonValueSchema), ownerSigningPublicKey: z.string().check(base64url),
});

const entryHeaderFields = () => ({ ...commonEntryHeaderFields(), accountId: id, replaces: z.optional(digest) });
const scopedHeaderFields = () => ({
    ...commonEntryHeaderFields(), replaces: z.optional(digest), owner: BrokerScopedOwnerV1Schema, ref: asProtocolZod(QualifiedConnectedAccountRefSchema),
});
const isScopedCredential = (entry: { authenticationModeId: string }) =>
    entry.authenticationModeId !== BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1;
export const BrokerScopedEntryHeaderV1Schema = lazyZodSchema(() => z.strictObject(scopedHeaderFields())
    .check(z.refine(isScopedCredential)));
export type BrokerScopedEntryHeaderV1 = z.output<typeof BrokerScopedEntryHeaderV1Schema>;
export const BrokerScopedEntryV1Schema = lazyZodSchema(() => z.strictObject({
    ...scopedHeaderFields(), sealedSecretDigest: digest,
    completion: z.optional(z.strictObject({
        stateDigest: digest, callbackUrl: z.url(), activationSigningPublicKey: z.string().check(base64url),
    })),
}).check(z.refine(isScopedCredential)));
export type BrokerScopedEntryV1 = z.output<typeof BrokerScopedEntryV1Schema>;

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

export const BrokerSealedSecretV1Schema = exactAnswerPart(lazyZodSchema(() => z.strictObject({
    keyId: id, ciphertext: z.string().check(base64url),
})));
export type BrokerSealedSecretV1 = z.output<typeof BrokerSealedSecretV1Schema>;
export const BrokerEntryV1Schema = lazyZodSchema(() => z.strictObject({
    ...entryHeaderFields(),
    sealedSecretDigest: digest,
    completion: z.optional(z.strictObject({ stateDigest: digest, callbackUrl: z.url() })),
}).check(z.refine(hasValidSavedSecretEntry)));
export type BrokerEntryV1 = z.output<typeof BrokerEntryV1Schema>;
export const SignedBrokerEntryV1Schema = exactAnswerPart(lazyZodSchema(() => z.strictObject({
    entry: BrokerEntryV1Schema, signature: z.string().check(base64url),
})));
export type SignedBrokerEntryV1 = z.output<typeof SignedBrokerEntryV1Schema>;

export const BrokerConnectedAccountCredentialV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    signedEntry: SignedBrokerEntryV1Schema,
    entryDigest: digest,
    machinePermissions: z.optional(z.array(z.strictObject({
        installationId: MachineInstallationIdentifierSchema,
        /** The computer's key that the permission names; the App makes one again when this is missing or another key. */
        installationKeyFingerprint: z.optional(MachineInstallationKeyFingerprintV1Schema),
        permission: BrokerPermissionRefV1Schema,
        receiptPublicKey: z.string().check(base64url),
    })).check(z.refine(permissions => new Set(permissions.map(({ permission }) => permission.permissionId)).size === permissions.length))),
    apiKeyPermissions: z.optional(z.array(z.strictObject({
        tokenId: ApiTokenUuidV4Schema,
        name: z.string().check(z.minLength(1)),
        permission: BrokerPermissionRefV1Schema,
        receiptPublicKey: z.string().check(base64url),
    })).check(z.refine(permissions => new Set(permissions.map(({ permission }) => permission.permissionId)).size === permissions.length))),
    completion: z.optional(z.strictObject({ accountId: z.nullable(z.string().check(z.minLength(1))), displayName: z.nullable(z.string()) })),
}).check(z.refine(credential => (credential.completion === undefined) === (credential.signedEntry.entry.completion === undefined)
    && !('savedSecret' in credential.signedEntry.entry.ref)
    && computeBrokerEntryDigestV1(credential.signedEntry.entry) === credential.entryDigest)));
export type BrokerConnectedAccountCredentialV1 = z.output<typeof BrokerConnectedAccountCredentialV1Schema>;

export const BrokerEntrySubmissionV1Schema = lazyZodSchema(() => z.extend(SignedBrokerEntryV1Schema, {
    sealedSecret: z.optional(BrokerSealedSecretV1Schema),
    returnValue: z.optional(digest),
}).check(z.refine(body => body.sealedSecret === undefined || body.returnValue === undefined)));
export type BrokerEntrySubmissionV1 = z.output<typeof BrokerEntrySubmissionV1Schema>;
export const BrokerScopedEntrySubmissionV1Schema = lazyZodSchema(() => z.strictObject({
    entry: BrokerScopedEntryV1Schema,
    signature: z.string().check(base64url),
    sealedSecret: z.optional(BrokerSealedSecretV1Schema),
    returnValue: z.optional(digest),
    activationSignature: z.optional(z.string().check(base64url)),
}).check(z.refine(body => body.sealedSecret
    ? body.returnValue === undefined && body.activationSignature === undefined
    : Boolean(body.entry.completion && body.returnValue && body.activationSignature))));
export const BrokerScopedAddressV1Schema = lazyZodSchema(() => z.strictObject({
    ...brokerScopeFieldsV1(), owner: BrokerScopedOwnerV1Schema,
}));
export type BrokerScopedAddressV1 = z.output<typeof BrokerScopedAddressV1Schema>;
// Lifecycle callers address the Home's authenticated Broker without importing its private configuration.
export const BrokerScopeEndV1Schema = lazyZodSchema(() => z.extend(BrokerScopedAddressV1Schema, {
    brokerId: z.optional(brokerIdentifierSchemaV1),
}));

export const BrokerEntrySuccessV1Schema = lazyZodSchema(() => z.strictObject({ ok: z.literal(true), entryDigest: digest }));

const encoder = new TextEncoder();
export const brokerCanonicalBytesV1 = (value: unknown) => encoder.encode(createCanonicalJsonSigningInput(value));

export function readBrokerEntryHeaderV1({ sealedSecretDigest: _secretDigest, completion: _completion, ...header }: BrokerEntryV1): BrokerEntryHeaderV1 {
    return header;
}

export function readBrokerScopedEntryHeaderV1({ sealedSecretDigest: _secretDigest, completion: _completion, ...header }: BrokerScopedEntryV1): BrokerScopedEntryHeaderV1 {
    return header;
}

export function createBrokerEntrySigningInputV1(entry: BrokerEntryV1 | BrokerScopedEntryV1): Uint8Array {
    return brokerCanonicalBytesV1({ domain: 'happier:broker:entry:v1', entry });
}

export function computeBrokerSealedSecretDigestV1({ keyId, ciphertext }: BrokerSealedSecretV1): string {
    return computeCanonicalDomainSeparatedDigest('happier:broker:sealed-secret:v1', [keyId, ciphertext]);
}

export function computeBrokerEntryDigestV1(entry: BrokerEntryV1 | BrokerScopedEntryV1): string {
    return computeCanonicalDomainSeparatedDigest('happier:broker:entry-digest:v1', [createBrokerEntrySigningInputV1(entry)]);
}

export function createBrokerEntrySealContextV1(header: BrokerEntryHeaderV1 | BrokerScopedEntryHeaderV1, keyId: string): Uint8Array {
    return brokerCanonicalBytesV1({ domain: 'happier:broker:entry-seal:v1', header, keyId });
}
