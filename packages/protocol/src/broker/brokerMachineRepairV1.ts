import { MACHINE_REPAIR_ACTION_IDS_V1 } from '../machines/managed/repairActionIdsV1.js';
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES } from '../crypto/accountMlDsa65.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ManagedRepairHostKeyV1Schema, ManagedRepairPublicKeyV1Schema, MachineRepairEffectResultV1Schema } from '../machines/managed/repairCredentialV1.js';
import { decodeCanonicalBase64UrlFixedLength } from '../machines/peer/mediation/strictBase64Url.js';
import { z } from '../zodRuntimePolicy.js';
import { BrokerPressV1Schema, BrokerSealedSecretV1Schema } from './brokerJobV1.js';

export const BROKER_MACHINE_REPAIR_SETUP_ANSWER_V1 = 'machine-repair-setup';
export const BROKER_MACHINE_REPAIR_SETUP_PATH_V1 = '/v1/broker/machines/repair/setup';
export const HOME_BROKER_MACHINE_REPAIR_SETUP_PATH_V1 = '/v1/home/broker/machines/repair/setup';
export const BROKER_MACHINE_REPAIR_AUTOMATIC_ACTION_ID_V1 = MACHINE_REPAIR_ACTION_IDS_V1.restart;
export const BROKER_MACHINE_REPAIR_RESTART_PATH_V1 = '/v1/broker/machines/repair/restart';
export const HOME_BROKER_MACHINE_REPAIR_RESTART_PATH_V1 = '/v1/home/broker/machines/repair/restart';

const identifier = z.string().check(z.minLength(1));
const scope = { homeId: identifier, accountId: identifier, machineId: identifier };
export type BrokerMachineRepairScopeV1 = { homeId: string; accountId: string; machineId: string };

const signingKey = z.string().check(z.refine(value => decodeCanonicalBase64UrlFixedLength(value, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES) !== null));
const signature = z.string().check(z.refine(value => decodeCanonicalBase64UrlFixedLength(value, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES) !== null));
const press = {
    brokerId: identifier,
    issuedAt: z.int().check(z.positive()),
    expiresAt: z.int().check(z.positive()),
};
const BrokerMachineRepairSetupInputV1Schema = lazyZodSchema(() => z.strictObject({
    ...scope, ...press,
    signingPublicKey: signingKey,
    operationId: BrokerPressV1Schema.shape.operationId,
    sealedOperand: BrokerSealedSecretV1Schema,
}));
export const BrokerMachineRepairSetupV1Schema = lazyZodSchema(() => z.extend(BrokerMachineRepairSetupInputV1Schema, { signature }));
export type BrokerMachineRepairSetupV1 = z.output<typeof BrokerMachineRepairSetupV1Schema>;

export function brokerMachineRepairSetupSigningInputV1(request: Omit<BrokerMachineRepairSetupV1, 'signature'>): Uint8Array {
    return new TextEncoder().encode(createCanonicalJsonSigningInput({
        domain: 'happier:broker:machine-repair-setup-press:v1', request,
    }));
}

export const BrokerMachineRepairSetupOperandV1Schema = lazyZodSchema(() => z.strictObject({
    answerKey: z.string().check(z.refine(value => decodeCanonicalBase64UrlFixedLength(value, 32) !== null)),
}));
export const BrokerMachineRepairSetupAnswerV1Schema = lazyZodSchema(() => z.strictObject({
    ...scope,
    publicKey: ManagedRepairPublicKeyV1Schema,
}));
export const BrokerMachineRepairSetupReplyV1Schema = lazyZodSchema(() => z.strictObject({
    ok: z.literal(true),
    publicKey: ManagedRepairPublicKeyV1Schema,
    sealedAnswer: z.string().check(z.regex(/^[A-Za-z0-9_-]+$/u)),
}));

export function brokerMachineRepairOperandContextV1(
    { homeId, accountId, machineId, operationId, brokerId, signingPublicKey }: Pick<BrokerMachineRepairSetupV1,
        'homeId' | 'accountId' | 'machineId' | 'operationId' | 'brokerId' | 'signingPublicKey'>,
    keyId: string,
): Uint8Array {
    return new TextEncoder().encode(createCanonicalJsonSigningInput({
        domain: 'happier:broker:machine-repair-setup:v1', homeId, accountId, machineId, operationId, brokerId, signingPublicKey, keyId,
    }));
}

export const BrokerMachineRepairTargetV1Schema = lazyZodSchema(() => z.strictObject({
    address: identifier,
    port: z.int().check(z.minimum(1), z.maximum(65535)),
    hostKey: ManagedRepairHostKeyV1Schema,
    fingerprint: z.string().check(z.regex(/^SHA256:[A-Za-z0-9+/]{43}$/u)),
    publicKey: ManagedRepairPublicKeyV1Schema,
}));
export type BrokerMachineRepairTargetV1 = z.output<typeof BrokerMachineRepairTargetV1Schema>;

export const BrokerMachineRepairRestartV1Schema = lazyZodSchema(() => z.strictObject({
    ...scope, ...press,
    operationId: BrokerPressV1Schema.shape.operationId,
    installationId: identifier,
    target: BrokerMachineRepairTargetV1Schema,
    signature,
}));
export type BrokerMachineRepairRestartV1 = z.output<typeof BrokerMachineRepairRestartV1Schema>;

export function brokerMachineRepairRestartSigningInputV1(request: Omit<BrokerMachineRepairRestartV1, 'signature'>): Uint8Array {
    return new TextEncoder().encode(createCanonicalJsonSigningInput({
        domain: 'happier:broker:machine-repair-restart-press:v1', request,
    }));
}

export const BrokerMachineRepairRestartSuccessV1Schema = lazyZodSchema(() =>
    z.strictObject({ ok: z.literal(true), result: z.extend(MachineRepairEffectResultV1Schema, {
        bootedAt: z.optional(z.int().check(z.positive())),
    }) }));
