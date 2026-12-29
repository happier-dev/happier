import { AutomationScheduleSchema } from '../automations/automationSchedule.js';
import { AutomationTriggerIdSchema, AutomationTriggerRevisionSchema } from '../automations/automationTriggerIdentity.js';
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES } from '../crypto/accountMlDsa65.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { DeploymentTimestampV1Schema } from '../deployments/deploymentIdentifiersV1.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { decodeCanonicalBase64UrlFixedLength } from '../machines/peer/mediation/strictBase64Url.js';
import { z } from '../zodRuntimePolicy.js';
import {
    BrokerJobV1Schema, BrokerPressV1Schema, BrokerScopedAddressV1Schema, BrokerSealedSecretV1Schema, type BrokerSealedSecretV1,
} from './brokerJobV1.js';

export const BROKER_PERMISSIONS_PATH_V1 = '/v1/private/broker/permissions';
export const BROKER_WITHDRAW_PERMISSION_PATH_V1 = '/v1/private/broker/permissions/withdraw';
export const HOME_BROKER_PERMISSIONS_PATH_V1 = '/v1/broker/permissions';
export const HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1 = '/v1/broker/permissions/withdraw';

const fixedBytes = (size: number) => z.string().check(z.refine(value => decodeCanonicalBase64UrlFixedLength(value, size) !== null));
const publicKey = () => fixedBytes(ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
const signature = () => fixedBytes(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
const scope = () => z.pick(BrokerPressV1Schema, { v: true, brokerId: true, homeId: true });
const timestamp = DeploymentTimestampV1Schema;

export const BrokerPermissionRefV1Schema = lazyZodSchema(() => z.strictObject({
    permissionId: z.uuid(),
    permissionDigest: BrokerPressV1Schema.shape.inputDigest,
}));
export type BrokerPermissionRefV1 = z.output<typeof BrokerPermissionRefV1Schema>;

export const BrokerPermissionV1Schema = lazyZodSchema(() => z.extend(scope(), {
    permissionId: z.uuid(),
    ownerAccountId: BrokerPressV1Schema.shape.requester.shape.accountId,
    entries: BrokerPressV1Schema.shape.entries,
    subject: z.strictObject({
        kind: z.literal('schedule'),
        requester: BrokerPressV1Schema.shape.requester,
        automationId: BrokerPressV1Schema.shape.requester.shape.accountId,
        triggerId: AutomationTriggerIdSchema,
        triggerRevision: AutomationTriggerRevisionSchema,
        schedule: AutomationScheduleSchema,
    }),
    actions: z.array(z.strictObject({
        actionId: BrokerPressV1Schema.shape.actionId,
        rule: z.strictObject({ kind: z.literal('exact'), inputDigest: BrokerPressV1Schema.shape.inputDigest }),
    })).check(z.minLength(1), z.refine(actions => actions.every((action, index) =>
        index === 0 || actions[index - 1]!.actionId < action.actionId))),
    replaces: z.optional(BrokerPermissionRefV1Schema),
    issuedAt: timestamp,
    startsAt: timestamp,
    endsAt: timestamp,
    withdrawalPublicKey: publicKey(),
    receiptPublicKey: publicKey(),
    sealedDelegateDigest: BrokerPressV1Schema.shape.inputDigest,
}).check(z.refine(permission => permission.issuedAt <= permission.startsAt
    && permission.startsAt < permission.endsAt
    && permission.permissionId !== permission.replaces?.permissionId
    && permission.withdrawalPublicKey !== permission.receiptPublicKey)));
export type BrokerPermissionV1 = z.output<typeof BrokerPermissionV1Schema>;

export const BrokerPermissionEnrollmentV1Schema = lazyZodSchema(() => z.strictObject({
    permission: BrokerPermissionV1Schema, signature: signature(), sealedDelegate: BrokerSealedSecretV1Schema,
}));
export type BrokerPermissionEnrollmentV1 = z.output<typeof BrokerPermissionEnrollmentV1Schema>;

export const BrokerScopedPermissionV1Schema = lazyZodSchema(() => z.extend(BrokerScopedAddressV1Schema, {
    permissionId: z.uuid(),
    entryDigest: BrokerPressV1Schema.shape.inputDigest,
    signingPublicKey: publicKey(),
    actions: z.array(BrokerPressV1Schema.shape.actionId).check(z.minLength(1), z.refine(actions =>
        actions.every((action, index) => index === 0 || actions[index - 1]! < action))),
}));
export type BrokerScopedPermissionV1 = z.output<typeof BrokerScopedPermissionV1Schema>;

export const BrokerPermissionAdmissionV1Schema = lazyZodSchema(() => z.union([
    BrokerPermissionEnrollmentV1Schema,
    z.strictObject({ scopedPermission: BrokerScopedPermissionV1Schema, signature: signature() }),
]));

export const BrokerPermissionEnrollmentSuccessV1Schema = lazyZodSchema(() =>
    z.extend(BrokerPermissionRefV1Schema, { ok: z.literal(true) }));

export const BrokerPermissionWithdrawalV1Schema = lazyZodSchema(() => z.extend(scope(), {
    ...BrokerPermissionRefV1Schema.shape,
    ownerAccountId: BrokerPressV1Schema.shape.requester.shape.accountId,
    issuedAt: timestamp,
}));
export type BrokerPermissionWithdrawalV1 = z.output<typeof BrokerPermissionWithdrawalV1Schema>;

export const SignedBrokerPermissionWithdrawalV1Schema = lazyZodSchema(() => z.strictObject({
    request: BrokerPermissionWithdrawalV1Schema, signature: signature(),
}));

const withdrawalReceipt = () => z.extend(scope(), {
    ...BrokerPermissionRefV1Schema.shape,
    state: z.literal('withdrawn'),
});
export const BrokerPermissionWithdrawalReceiptV1Schema = lazyZodSchema(() => z.extend(withdrawalReceipt(), {
    receiptSignature: signature(),
}));
export type BrokerPermissionWithdrawalReceiptV1 = z.output<typeof BrokerPermissionWithdrawalReceiptV1Schema>;

export const BrokerScheduledJobV1Schema = lazyZodSchema(() => z.strictObject({
    occurrence: z.extend(scope(), {
        kind: z.literal('schedule'),
        permission: BrokerPermissionRefV1Schema,
        ownerAccountId: BrokerPressV1Schema.shape.requester.shape.accountId,
        actionId: BrokerPressV1Schema.shape.actionId,
        scheduledFor: timestamp,
    }),
    input: StrictJsonValueSchema,
}));
export type BrokerScheduledJobV1 = z.output<typeof BrokerScheduledJobV1Schema>;
export const BrokerJobRequestWithScheduleV1Schema = lazyZodSchema(() => z.union([BrokerJobV1Schema, BrokerScheduledJobV1Schema]));

const encoder = new TextEncoder();
const canonicalBytes = (value: unknown) => encoder.encode(createCanonicalJsonSigningInput(value));

export function createBrokerPermissionSigningInputV1(permission: BrokerPermissionV1 | BrokerScopedPermissionV1): Uint8Array {
    return canonicalBytes({ domain: 'happier:broker:permission:v1', permission });
}

export function computeBrokerPermissionDigestV1(permission: BrokerPermissionV1 | BrokerScopedPermissionV1): string {
    return computeCanonicalDomainSeparatedDigest('happier:broker:permission-digest:v1', [createBrokerPermissionSigningInputV1(permission)]);
}

export function createBrokerPermissionDelegateContextV1(permission: Omit<BrokerPermissionV1, 'sealedDelegateDigest'>, keyId: string): Uint8Array {
    return canonicalBytes({ domain: 'happier:broker:permission-delegate:v1', permission, keyId });
}

export function computeBrokerPermissionDelegateDigestV1({ keyId, ciphertext }: BrokerSealedSecretV1): string {
    return computeCanonicalDomainSeparatedDigest('happier:broker:permission-delegate-digest:v1', [keyId, ciphertext]);
}

export function createBrokerPermissionWithdrawalSigningInputV1(request: BrokerPermissionWithdrawalV1): Uint8Array {
    return canonicalBytes({ domain: 'happier:broker:permission-withdrawal:v1', request });
}

export function createBrokerPermissionWithdrawalReceiptSigningInputV1(receipt: Omit<BrokerPermissionWithdrawalReceiptV1, 'receiptSignature'>): Uint8Array {
    return canonicalBytes({ domain: 'happier:broker:permission-withdrawal-receipt:v1', receipt });
}
