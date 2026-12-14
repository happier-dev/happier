import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES, verifyAccountMlDsa65 } from '../../crypto/accountMlDsa65.js';
import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import { computeCanonicalDomainSeparatedDigest } from '../../crypto/canonicalDigest.js';
import { ED25519_PUBLIC_KEY_BYTES, ED25519_SIGNATURE_BYTES, isValidEd25519PublicKey, verifyEd25519Signature } from '../../crypto/ed25519.js';
import { MachineRebootResultV1Schema } from '../../actions/specs/machine/reboot.js';
import { MachineMaintenancePolicyV1Schema, MaintenanceWindowDateV1Schema } from '../maintenanceWindowV1.js';
import { decodeCanonicalBase64UrlFixedLength } from '../peer/mediation/strictBase64Url.js';
import { MachineInstallationPublicKeySchema } from '../identity/installationKeySchemas.js';
import { MachineRepairSetupReceiptBodyV1Schema, MachineRepairSetupReceiptV1Schema } from './repairCredentialV1.js';

/** Fixed private endpoint exposed only by the isolated broker's authenticated transport. */
export const MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1 = '/v1/private/machines/repair/credential';
/** Fixed private endpoint for account-signed broker repair operations. */
export const MACHINE_REPAIR_BROKER_PRIVATE_OPERATION_HTTP_PATH_V1 = '/v1/private/machines/repair/operations';
/** Home relay endpoint. Its response is never authority without an installation receipt. */
export const MACHINE_REPAIR_BROKER_LIVE_RELAY_HTTP_PATH_V1 = '/v1/private/machines/repair/live-dispatch';
export const MACHINE_REPAIR_BROKER_LIVE_RPC_METHOD_V1 = 'machines.repair.broker.reboot';
/** Non-effect probe for the exact current daemon incarnation. */
export const MACHINE_REPAIR_BROKER_CHALLENGE_RPC_METHOD_V1 = 'machines.repair.broker.challenge';
export const MACHINE_REPAIR_BROKER_RELAY_RPC_METHODS_V1: readonly string[] = Object.freeze([
  MACHINE_REPAIR_BROKER_CHALLENGE_RPC_METHOD_V1, MACHINE_REPAIR_BROKER_LIVE_RPC_METHOD_V1,
]);
export const MACHINE_REPAIR_BROKER_RELAY_RPC_ORIGIN_V1 = Object.freeze({ kind: 'machine.repair.broker.relay' } as const);
export const MachineRepairBrokerRelayRpcOriginV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal(MACHINE_REPAIR_BROKER_RELAY_RPC_ORIGIN_V1.kind),
}));
export const MACHINE_REPAIR_BROKER_HOME_ENROLLMENT_HTTP_PATH_V1 = '/v1/machines/:id/repair/enrollment';
/** Home relay endpoint for an installed Account's already-signed repair occurrence. */
export const MACHINE_REPAIR_BROKER_HOME_REBOOT_HTTP_PATH_V1 = '/v1/machines/:id/repair/reboot';
export const MACHINE_REPAIR_BROKER_HOME_WITHDRAWAL_HTTP_PATH_V1 = '/v1/machines/:id/repair/withdraw';

const textEncoder = new TextEncoder();
const accountSignatureLength = Math.ceil(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES * 4 / 3);

const canonicalKey = (length: number) => z.string().check(z.refine(value =>
    decodeCanonicalBase64UrlFixedLength(value, length) !== null,
));

const canonicalKeyCheck = (length: number) => z.refine((value: unknown) =>
    typeof value === 'string' && decodeCanonicalBase64UrlFixedLength(value, length) !== null,
);

function decodeFixedPublicKey(value: unknown, length: number): Uint8Array | null {
    const decoded = typeof value === 'string'
        ? decodeCanonicalBase64UrlFixedLength(value, length)
        : value;
    return decoded instanceof Uint8Array && decoded.length === length ? decoded : null;
}

function decodeEd25519PublicKey(value: unknown): Uint8Array | null {
    const decoded = decodeFixedPublicKey(value, ED25519_PUBLIC_KEY_BYTES);
    return decoded !== null && isValidEd25519PublicKey(decoded) ? decoded : null;
}

const ed25519PublicKey = () => z.string().check(z.refine(value => {
    const decoded = decodeCanonicalBase64UrlFixedLength(value, ED25519_PUBLIC_KEY_BYTES);
    return decoded !== null && isValidEd25519PublicKey(decoded);
}));

const identifier = () => z.string().check(z.trim(), z.minLength(1), z.maxLength(256));
const timestamp = () => z.number().check(z.int(), z.minimum(0));

/**
 * The Account-signed, owner-selected maintenance occurrence. This deliberately
 * contains no asserted live/presence fact: only the independently checked
 * daemon path or the restricted guest can decide whether it may take effect.
 */
export const MachineRepairBrokerRebootRequestV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    operation: z.literal('machine.repair.reboot'),
    brokerId: identifier(),
    bindingId: z.uuid(),
    homeId: identifier(),
    accountId: identifier(),
    machineId: identifier(),
    installationId: identifier(),
    credentialRevision: z.number().check(z.int(), z.minimum(1)),
    operationId: z.uuid(),
    occurrenceStartDate: MaintenanceWindowDateV1Schema,
    policy: MachineMaintenancePolicyV1Schema,
    issuedAt: timestamp(),
    expiresAt: timestamp(),
}).check(z.refine(value => value.expiresAt > value.issuedAt, {
    message: 'Machine repair broker request expiry must follow issuance',
    path: ['expiresAt'],
})));
export type MachineRepairBrokerRebootRequestV1 = z.infer<typeof MachineRepairBrokerRebootRequestV1Schema>;

export const MachineRepairBrokerRebootActionInputV1Schema = lazyZodSchema(() => z.strictObject({
    machineId: identifier(),
    installationId: identifier(),
    occurrenceStartDate: MaintenanceWindowDateV1Schema,
    policy: MachineMaintenancePolicyV1Schema,
}));

export const MachineRepairBrokerWithdrawActionInputV1Schema = lazyZodSchema(() => z.strictObject({
    machineId: identifier(),
    retryCleanup: z.optional(z.boolean()),
}));

export const SignedMachineRepairBrokerOperationV1Schema = lazyZodSchema(() => z.strictObject({
    request: MachineRepairBrokerRebootRequestV1Schema,
    signature: z.string().check(z.length(accountSignatureLength), canonicalKeyCheck(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES)),
}));
export type SignedMachineRepairBrokerOperationV1 = z.infer<typeof SignedMachineRepairBrokerOperationV1Schema>;

export function createMachineRepairBrokerOperationSigningInputV1(
    request: MachineRepairBrokerRebootRequestV1,
): Uint8Array {
    return textEncoder.encode(`happier:machine-repair-broker:operation:v1\0${createCanonicalJsonSigningInput(request)}`);
}

/**
 * Durable replay identity for the Account-signed occurrence. The broker store
 * and dispatch owner must share this exact representation rather than each
 * choosing a similar request digest.
 */
export function computeMachineRepairBrokerOperationDigestV1(
    request: MachineRepairBrokerRebootRequestV1,
): string {
    return computeCanonicalDomainSeparatedDigest('happier:machine-repair-broker:operation-digest:v1', [
        createCanonicalJsonSigningInput(request),
    ]);
}

/** Verify the Account proof only after the broker has loaded its independently pinned signer. */
export async function verifyMachineRepairBrokerOperationV1(input: Readonly<{
    signed: unknown;
    accountSigningPublicKey: string | Uint8Array;
}>): Promise<boolean> {
    const signed = SignedMachineRepairBrokerOperationV1Schema.safeParse(input.signed);
    if (!signed.success) return false;
    const signature = decodeCanonicalBase64UrlFixedLength(
        signed.data.signature,
        ACCOUNT_ML_DSA_65_SIGNATURE_BYTES,
    );
    const publicKey = decodeFixedPublicKey(input.accountSigningPublicKey, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
    return signature !== null && publicKey !== null
        && await verifyAccountMlDsa65(
            createMachineRepairBrokerOperationSigningInputV1(signed.data.request), signature, publicKey,
        );
}

/**
 * A live command is bound to an installation-signed nonce minted by this
 * daemon process. The daemon consumes the nonce before entering its reboot
 * owner, so a Home-held dispatch cannot survive duplicate delivery or a
 * daemon restart.
 */
export const MachineRepairBrokerDaemonChallengeRequestV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    brokerId: identifier(),
    bindingId: z.uuid(),
    homeId: identifier(),
    accountId: identifier(),
    machineId: identifier(),
    installationId: identifier(),
    credentialRevision: z.number().check(z.int(), z.minimum(1)),
    dispatchKeyId: identifier(),
    /** A signed withdrawal asks the current installation to attest this exact removal check. */
    keyRemovalCheckId: z.optional(z.uuid()),
}));
export type MachineRepairBrokerDaemonChallengeRequestV1 = z.infer<typeof MachineRepairBrokerDaemonChallengeRequestV1Schema>;

export const MachineRepairBrokerDaemonChallengePayloadV1Schema = lazyZodSchema(() => z.strictObject({
    ...MachineRepairBrokerDaemonChallengeRequestV1Schema.shape,
    nonce: canonicalKey(32),
}));
export type MachineRepairBrokerDaemonChallengePayloadV1 = z.infer<typeof MachineRepairBrokerDaemonChallengePayloadV1Schema>;

export const SignedMachineRepairBrokerDaemonChallengeV1Schema = lazyZodSchema(() => z.strictObject({
    challenge: MachineRepairBrokerDaemonChallengePayloadV1Schema,
    signature: canonicalKey(ED25519_SIGNATURE_BYTES),
    /** Optional because ordinary daemon-first reboot probes do not inspect SSH key absence. */
    keyRemovalReceipt: z.optional(SignedMachineRepairBrokerKeyRemovalReceiptV1Schema),
}));
export type SignedMachineRepairBrokerDaemonChallengeV1 = z.infer<typeof SignedMachineRepairBrokerDaemonChallengeV1Schema>;

export function createMachineRepairBrokerDaemonChallengeSigningInputV1(
    challenge: MachineRepairBrokerDaemonChallengePayloadV1,
): Uint8Array {
    return textEncoder.encode(`happier:machine-repair-broker:daemon-challenge:v1\0${createCanonicalJsonSigningInput(challenge)}`);
}

export function verifyMachineRepairBrokerDaemonChallengeV1(input: Readonly<{
    signed: unknown;
    installationPublicKey: string | Uint8Array;
}>): boolean {
    const signed = SignedMachineRepairBrokerDaemonChallengeV1Schema.safeParse(input.signed);
    if (!signed.success) return false;
    const signature = decodeCanonicalBase64UrlFixedLength(signed.data.signature, ED25519_SIGNATURE_BYTES);
    const publicKey = decodeEd25519PublicKey(input.installationPublicKey);
    return signature !== null && publicKey !== null
        && verifyEd25519Signature(
            createMachineRepairBrokerDaemonChallengeSigningInputV1(signed.data.challenge), signature, publicKey,
        );
}

/** Narrow broker-to-daemon command, signed by the broker's separately pinned dispatch key. */
export const MachineRepairBrokerLiveDispatchPayloadV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    brokerId: identifier(),
    dispatchKeyId: identifier(),
    request: z.union([MachineRepairBrokerRebootRequestV1Schema, MachineRepairBrokerCredentialMutationRequestV1Schema]),
    challengeNonce: canonicalKey(32),
    dispatchedAt: timestamp(),
    expiresAt: timestamp(),
}).check(z.refine(value => value.expiresAt > value.dispatchedAt, {
    message: 'Machine repair live dispatch expiry must follow dispatch',
    path: ['expiresAt'],
})));
export type MachineRepairBrokerLiveDispatchPayloadV1 = z.infer<typeof MachineRepairBrokerLiveDispatchPayloadV1Schema>;

export const SignedMachineRepairBrokerLiveDispatchV1Schema = lazyZodSchema(() => z.strictObject({
    dispatch: MachineRepairBrokerLiveDispatchPayloadV1Schema,
    signature: canonicalKey(ED25519_SIGNATURE_BYTES),
}));
/** Compatibility name used by relay callers; it is the signed dispatch envelope. */
export const MachineRepairBrokerLiveDispatchV1Schema = SignedMachineRepairBrokerLiveDispatchV1Schema;
export type SignedMachineRepairBrokerLiveDispatchV1 = z.infer<typeof SignedMachineRepairBrokerLiveDispatchV1Schema>;
export type MachineRepairBrokerLiveDispatchV1 = SignedMachineRepairBrokerLiveDispatchV1;

export function createMachineRepairBrokerLiveDispatchSigningInputV1(
    dispatch: MachineRepairBrokerLiveDispatchPayloadV1,
): Uint8Array {
    return textEncoder.encode(`happier:machine-repair-broker:live-dispatch:v1\0${createCanonicalJsonSigningInput(dispatch)}`);
}

/** Stable receipt binding for the result returned through an untrusted Home relay. */
export function computeMachineRepairBrokerLiveDispatchDigestV1(
    dispatch: MachineRepairBrokerLiveDispatchPayloadV1,
): string {
    return computeCanonicalDomainSeparatedDigest('happier:machine-repair-broker:live-dispatch-digest:v1', [
        createCanonicalJsonSigningInput(dispatch),
    ]);
}

export function verifyMachineRepairBrokerLiveDispatchV1(input: Readonly<{
    signed: unknown;
    publicKey: string | Uint8Array;
}>): boolean {
    const signed = SignedMachineRepairBrokerLiveDispatchV1Schema.safeParse(input.signed);
    if (!signed.success) return false;
    const signature = decodeCanonicalBase64UrlFixedLength(signed.data.signature, ED25519_SIGNATURE_BYTES);
    const publicKey = decodeEd25519PublicKey(input.publicKey);
    return signature !== null && publicKey !== null
        && verifyEd25519Signature(
            createMachineRepairBrokerLiveDispatchSigningInputV1(signed.data.dispatch), signature, publicKey,
        );
}

/** Exact target observed by native setup and pinned by the broker. */
export const MachineRepairBrokerRepairTargetV1Schema = lazyZodSchema(() => z.strictObject({
    address: MachineRepairSetupReceiptBodyV1Schema.shape.address,
    port: MachineRepairSetupReceiptBodyV1Schema.shape.port,
    hostKey: MachineRepairSetupReceiptBodyV1Schema.shape.hostKey,
}));
export type MachineRepairBrokerRepairTargetV1 = z.infer<typeof MachineRepairBrokerRepairTargetV1Schema>;

/** Daemon-owned result which the broker verifies against the enrollment-pinned installation key. */
export const MachineRepairBrokerDaemonReceiptPayloadV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    brokerId: identifier(),
    bindingId: z.uuid(),
    machineId: identifier(),
    installationId: identifier(),
    operationId: z.uuid(),
    occurrenceStartDate: MaintenanceWindowDateV1Schema,
    dispatchDigest: canonicalKey(32),
    result: MachineRebootResultV1Schema,
}));
export type MachineRepairBrokerDaemonReceiptPayloadV1 = z.infer<typeof MachineRepairBrokerDaemonReceiptPayloadV1Schema>;

export const SignedMachineRepairBrokerDaemonReceiptV1Schema = lazyZodSchema(() => z.strictObject({
    receipt: MachineRepairBrokerDaemonReceiptPayloadV1Schema,
    signature: canonicalKey(ED25519_SIGNATURE_BYTES),
}));
export type SignedMachineRepairBrokerDaemonReceiptV1 = z.infer<typeof SignedMachineRepairBrokerDaemonReceiptV1Schema>;

export function createMachineRepairBrokerDaemonReceiptSigningInputV1(
    receipt: MachineRepairBrokerDaemonReceiptPayloadV1,
): Uint8Array {
    return textEncoder.encode(`happier:machine-repair-broker:daemon-receipt:v1\0${createCanonicalJsonSigningInput(receipt)}`);
}

export function verifyMachineRepairBrokerDaemonReceiptV1(input: Readonly<{
    signed: unknown;
    installationPublicKey: string | Uint8Array;
}>): boolean {
    const signed = SignedMachineRepairBrokerDaemonReceiptV1Schema.safeParse(input.signed);
    if (!signed.success) return false;
    const signature = decodeCanonicalBase64UrlFixedLength(signed.data.signature, ED25519_SIGNATURE_BYTES);
    const publicKey = decodeEd25519PublicKey(input.installationPublicKey);
    return signature !== null && publicKey !== null
        && verifyEd25519Signature(
            createMachineRepairBrokerDaemonReceiptSigningInputV1(signed.data.receipt), signature, publicKey,
        );
}

/**
 * The relay is transport only. Only an installation-signed result may settle
 * the occurrence. Every other delivery outcome remains uncertain and cannot
 * fall through to SSH.
 */
export const MachineRepairBrokerLiveRelayResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('delivery_unavailable') }),
    z.strictObject({ kind: z.literal('outcome_uncertain') }),
    z.strictObject({ kind: z.literal('daemon_challenge'), challenge: SignedMachineRepairBrokerDaemonChallengeV1Schema }),
    z.strictObject({ kind: z.literal('daemon_result'), receipt: SignedMachineRepairBrokerDaemonReceiptV1Schema }),
    z.strictObject({ kind: z.literal('key_removal_result'), receipt: SignedMachineRepairBrokerKeyRemovalReceiptV1Schema }),
]));
export type MachineRepairBrokerLiveRelayResultV1 = z.infer<typeof MachineRepairBrokerLiveRelayResultV1Schema>;

/** The fixed relay accepts only a no-effect probe or an already-signed dispatch. */
export const MachineRepairBrokerLiveRelayRequestV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('probe'), probe: MachineRepairBrokerDaemonChallengeRequestV1Schema }),
    z.strictObject({ kind: z.literal('dispatch'), dispatch: SignedMachineRepairBrokerLiveDispatchV1Schema }),
]));
export type MachineRepairBrokerLiveRelayRequestV1 = z.infer<typeof MachineRepairBrokerLiveRelayRequestV1Schema>;

/**
 * Safe final projection for the reviewed occurrence caller. The broker decides
 * both maintenance admission and the winning transport; Home presence is never
 * represented in this result.
 */
/** Local broker tmpfs cleanup is reported beside, never instead of, SSH's outcome. */
export const MachineRepairBrokerLocalCleanupFailureV1Schema = z.literal('repair_key_cleanup_failed');
export const MachineRepairBrokerRebootResultV1Schema = lazyZodSchema(() => z.union([
    z.strictObject({
        ok: z.literal(true),
        path: z.literal('daemon_reboot'),
        occurrenceStartDate: MaintenanceWindowDateV1Schema,
    }),
    z.strictObject({
        ok: z.literal(true),
        path: z.literal('ssh_repair'),
        occurrenceStartDate: MaintenanceWindowDateV1Schema,
        cleanupFailure: z.optional(MachineRepairBrokerLocalCleanupFailureV1Schema),
    }),
    z.strictObject({
        ok: z.literal(false),
        error: z.literal('maintenance_not_admitted'),
        reason: z.enum(['policy_off', 'approval_required', 'window_not_configured', 'outside_window', 'occurrence_already_consumed']),
    }),
    z.strictObject({
        ok: z.literal(false),
        error: z.literal('daemon_reboot_refused'),
        refusal: MachineRebootResultV1Schema,
    }).check(z.refine(value => value.refusal.kind !== 'accepted', {
        message: 'A daemon refusal cannot contain an accepted reboot receipt', path: ['refusal'],
    })),
    z.strictObject({
        ok: z.literal(false),
        error: z.enum([
            'daemon_reboot_unavailable',
            'daemon_reboot_outcome_uncertain',
            'repair_ssh_unavailable',
            'ssh_host_key_changed',
        ]),
    }),
    z.strictObject({
        ok: z.literal(false),
        error: z.literal('repair_ssh_failed'),
        cleanupFailure: z.optional(MachineRepairBrokerLocalCleanupFailureV1Schema),
    }),
]));
export type MachineRepairBrokerRebootResultV1 = z.infer<typeof MachineRepairBrokerRebootResultV1Schema>;

/** Public installation input that may safely be relayed by Home after operator pinning. */
export const MachineRepairBrokerPublicEnrollmentPayloadV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    brokerId: identifier(),
    bindingId: z.uuid(),
    homeId: identifier(),
    accountId: identifier(),
    machineId: identifier(),
    installationId: identifier(),
    credentialRevision: z.number().check(z.int(), z.minimum(1)),
    /** Broker-pinned request lifetime; the installed signer does not choose this value. */
    proofLifetimeMs: z.number().check(z.int(), z.minimum(1)),
    repairPublicKey: MachineRepairSetupReceiptBodyV1Schema.shape.publicKey,
    /** Compared with the guest's native target before its recipe writes authorized_keys. */
    repairTarget: MachineRepairBrokerRepairTargetV1Schema,
    dispatchKeyId: identifier(),
    brokerDispatchPublicKey: ed25519PublicKey(),
}));
export type MachineRepairBrokerPublicEnrollmentPayloadV1 = z.infer<typeof MachineRepairBrokerPublicEnrollmentPayloadV1Schema>;

export const MachineRepairBrokerPublicEnrollmentV1Schema = lazyZodSchema(() => z.strictObject({
    ...MachineRepairBrokerPublicEnrollmentPayloadV1Schema.shape,
    signature: canonicalKey(ED25519_SIGNATURE_BYTES),
}));
export type MachineRepairBrokerPublicEnrollmentV1 = z.infer<typeof MachineRepairBrokerPublicEnrollmentV1Schema>;

export function createMachineRepairBrokerPublicEnrollmentSigningInputV1(
    enrollment: MachineRepairBrokerPublicEnrollmentPayloadV1,
): Uint8Array {
    return textEncoder.encode(`happier:machine-repair-broker:public-enrollment:v1\0${createCanonicalJsonSigningInput(enrollment)}`);
}

/** Verify against the operator-distributed broker key, never a Home-provided key. */
export function verifyMachineRepairBrokerPublicEnrollmentV1(input: Readonly<{
    signed: unknown;
    operatorBrokerPublicKey: string | Uint8Array;
}>): boolean {
    const signed = MachineRepairBrokerPublicEnrollmentV1Schema.safeParse(input.signed);
    if (!signed.success) return false;
    const signature = decodeCanonicalBase64UrlFixedLength(signed.data.signature, ED25519_SIGNATURE_BYTES);
    const publicKey = decodeEd25519PublicKey(input.operatorBrokerPublicKey);
    return signature !== null && publicKey !== null
        && verifyEd25519Signature(
            createMachineRepairBrokerPublicEnrollmentSigningInputV1((({ signature: _signature, ...enrollment }) => enrollment)(signed.data)),
            signature,
            publicKey,
        );
}

/** Independently delivered local input. Home may relay its enrollment, never this pin. */
export const MachineRepairBrokerGuestEnrollmentPinV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    operatorBrokerPublicKey: ed25519PublicKey(),
    enrollment: MachineRepairBrokerPublicEnrollmentV1Schema,
}));
export type MachineRepairBrokerGuestEnrollmentPinV1 = z.infer<typeof MachineRepairBrokerGuestEnrollmentPinV1Schema>;

/**
 * Operator-only broker input. `repairPrivateKey` never appears in the public
 * enrollment and must be checked against its public key by the broker owner.
 */
export const MachineRepairBrokerOperatorPinV1Schema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('machine_repair'),
    v: z.literal(1),
    operatorBrokerPublicKey: ed25519PublicKey(),
    enrollment: MachineRepairBrokerPublicEnrollmentV1Schema,
    accountSigningPublicKey: canonicalKey(ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES),
    installationPublicKey: MachineInstallationPublicKeySchema,
    repairPrivateKey: z.string().check(z.trim(), z.minLength(1)),
    repairTarget: MachineRepairBrokerRepairTargetV1Schema,
}).check(z.refine(value => createCanonicalJsonSigningInput(value.repairTarget)
    === createCanonicalJsonSigningInput(value.enrollment.repairTarget), {
    message: 'Operator repair target must match public enrollment', path: ['repairTarget'],
})));
export type MachineRepairBrokerOperatorPinV1 = z.infer<typeof MachineRepairBrokerOperatorPinV1Schema>;

/** A removal receipt is signed after the restricted guest owner checked exact key absence. */
export const MachineRepairBrokerKeyRemovalReceiptPayloadV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    brokerId: identifier(),
    bindingId: z.uuid(),
    machineId: identifier(),
    installationId: identifier(),
    credentialRevision: z.number().check(z.int(), z.minimum(1)),
    /** Binds absence to one owner-signed withdrawal rather than a reusable guest fact. */
    keyRemovalCheckId: z.uuid(),
    repairPublicKey: MachineRepairSetupReceiptBodyV1Schema.shape.publicKey,
    repairTarget: MachineRepairBrokerRepairTargetV1Schema,
}));
export type MachineRepairBrokerKeyRemovalReceiptPayloadV1 = z.infer<typeof MachineRepairBrokerKeyRemovalReceiptPayloadV1Schema>;

export const SignedMachineRepairBrokerKeyRemovalReceiptV1Schema = lazyZodSchema(() => z.strictObject({
    receipt: MachineRepairBrokerKeyRemovalReceiptPayloadV1Schema,
    signature: canonicalKey(ED25519_SIGNATURE_BYTES),
}));
export type SignedMachineRepairBrokerKeyRemovalReceiptV1 = z.infer<typeof SignedMachineRepairBrokerKeyRemovalReceiptV1Schema>;

export function createMachineRepairBrokerKeyRemovalReceiptSigningInputV1(
    receipt: MachineRepairBrokerKeyRemovalReceiptPayloadV1,
): Uint8Array {
    return textEncoder.encode(`happier:machine-repair-broker:key-removal-receipt:v1\0${createCanonicalJsonSigningInput(receipt)}`);
}

export function verifyMachineRepairBrokerKeyRemovalReceiptV1(input: Readonly<{
    signed: unknown;
    installationPublicKey: string | Uint8Array;
}>): boolean {
    const signed = SignedMachineRepairBrokerKeyRemovalReceiptV1Schema.safeParse(input.signed);
    if (!signed.success) return false;
    const signature = decodeCanonicalBase64UrlFixedLength(signed.data.signature, ED25519_SIGNATURE_BYTES);
    const publicKey = decodeEd25519PublicKey(input.installationPublicKey);
    return signature !== null && publicKey !== null
        && verifyEd25519Signature(
            createMachineRepairBrokerKeyRemovalReceiptSigningInputV1(signed.data.receipt), signature, publicKey,
        );
}

export const MachineRepairBrokerRemoteCleanupV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('pending') }),
    z.strictObject({ kind: z.literal('removed'), receipt: SignedMachineRepairBrokerKeyRemovalReceiptV1Schema }),
]));
export type MachineRepairBrokerRemoteCleanupV1 = z.infer<typeof MachineRepairBrokerRemoteCleanupV1Schema>;

/** Withdrawal is authoritative immediately; remote absence has its own typed state. */
export const MachineRepairBrokerWithdrawalResultV1Schema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('withdrawn'),
    remoteCleanup: MachineRepairBrokerRemoteCleanupV1Schema,
}));
export type MachineRepairBrokerWithdrawalResultV1 = z.infer<typeof MachineRepairBrokerWithdrawalResultV1Schema>;

export const MachineRepairBrokerWithdrawActionResultV1Schema = lazyZodSchema(() => z.union([
    MachineRepairBrokerWithdrawalResultV1Schema,
    z.strictObject({ kind: z.literal('not_enrolled') }),
]));

/** A pending-cleanup reader needs the same public binding to create its retry proof. */
export const MachineRepairBrokerPublicWithdrawalResultV1Schema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('withdrawn'),
    remoteCleanup: MachineRepairBrokerRemoteCleanupV1Schema,
    enrollment: MachineRepairBrokerPublicEnrollmentV1Schema,
}));
export type MachineRepairBrokerPublicWithdrawalResultV1 = z.infer<typeof MachineRepairBrokerPublicWithdrawalResultV1Schema>;

/** Safe projection used by Home only to render the existing setup recipe. */
export const MachineRepairBrokerPublicEnrollmentResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('active'), enrollment: MachineRepairBrokerPublicEnrollmentV1Schema }),
    z.strictObject({ kind: z.literal('pending_activation'), enrollment: MachineRepairBrokerPublicEnrollmentV1Schema }),
    MachineRepairBrokerPublicWithdrawalResultV1Schema,
    z.strictObject({ kind: z.literal('not_enrolled') }),
]));
export type MachineRepairBrokerPublicEnrollmentResultV1 = z.infer<typeof MachineRepairBrokerPublicEnrollmentResultV1Schema>;

/** Installation-signed setup receipt was matched against the broker-pinned binding. */
export const MachineRepairBrokerActivationResultV1Schema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('activated'),
}));
export type MachineRepairBrokerActivationResultV1 = z.infer<typeof MachineRepairBrokerActivationResultV1Schema>;

/** Account-signed lifecycle mutation. Home may relay it but cannot manufacture it. */
export const MachineRepairBrokerCredentialMutationRequestV1Schema = lazyZodSchema(() => z.discriminatedUnion('operation', [
    z.strictObject({
        v: z.literal(1), operation: z.literal('machine.repair.withdraw'),
        brokerId: identifier(), bindingId: z.uuid(), homeId: identifier(), accountId: identifier(),
        machineId: identifier(), installationId: identifier(), credentialRevision: z.number().check(z.int(), z.minimum(1)),
        operationId: z.uuid(), issuedAt: timestamp(), expiresAt: timestamp(),
    }).check(z.refine(value => value.expiresAt > value.issuedAt, {
        message: 'Machine repair withdrawal expiry must follow issuance', path: ['expiresAt'],
    })),
]));
export type MachineRepairBrokerCredentialMutationRequestV1 = z.infer<typeof MachineRepairBrokerCredentialMutationRequestV1Schema>;

export const SignedMachineRepairBrokerCredentialMutationV1Schema = lazyZodSchema(() => z.strictObject({
    request: MachineRepairBrokerCredentialMutationRequestV1Schema,
    signature: z.string().check(z.length(accountSignatureLength), canonicalKeyCheck(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES)),
}));
export type SignedMachineRepairBrokerCredentialMutationV1 = z.infer<typeof SignedMachineRepairBrokerCredentialMutationV1Schema>;

export function createMachineRepairBrokerCredentialMutationSigningInputV1(
    request: MachineRepairBrokerCredentialMutationRequestV1,
): Uint8Array {
    return textEncoder.encode(`happier:machine-repair-broker:credential-mutation:v1\0${createCanonicalJsonSigningInput(request)}`);
}

/** Verify the Account proof only after the broker has loaded its independently pinned signer. */
export async function verifyMachineRepairBrokerCredentialMutationV1(input: Readonly<{
    signed: unknown;
    accountSigningPublicKey: string | Uint8Array;
}>): Promise<boolean> {
    const signed = SignedMachineRepairBrokerCredentialMutationV1Schema.safeParse(input.signed);
    if (!signed.success) return false;
    const signature = decodeCanonicalBase64UrlFixedLength(
        signed.data.signature,
        ACCOUNT_ML_DSA_65_SIGNATURE_BYTES,
    );
    const publicKey = decodeFixedPublicKey(input.accountSigningPublicKey, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
    return signature !== null && publicKey !== null
        && await verifyAccountMlDsa65(
            createMachineRepairBrokerCredentialMutationSigningInputV1(signed.data.request), signature, publicKey,
        );
}

/** Enrollment and repair effects require their own proofs. An authenticated Home may only withdraw its Account's bindings. */
export const MachineRepairBrokerCredentialRequestV1Schema = lazyZodSchema(() => z.discriminatedUnion('operation', [
    z.strictObject({
        operation: z.literal('read_public_enrollment'),
        homeId: identifier(), accountId: identifier(), machineId: identifier(),
    }),
    z.strictObject({
        operation: z.literal('activate'),
        homeId: identifier(), accountId: identifier(), receipt: MachineRepairSetupReceiptV1Schema,
    }),
    z.strictObject({
        operation: z.literal('withdraw'),
        withdrawal: SignedMachineRepairBrokerCredentialMutationV1Schema,
    }),
    z.strictObject({ operation: z.literal('withdraw_account'), homeId: identifier(), accountId: identifier() }),
]));
export type MachineRepairBrokerCredentialRequestV1 = z.infer<typeof MachineRepairBrokerCredentialRequestV1Schema>;

export const MachineRepairBrokerAccountWithdrawalResultV1Schema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('withdrawn'),
    pending: z.number().check(z.int(), z.nonnegative()),
}));
