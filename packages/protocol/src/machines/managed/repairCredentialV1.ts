import { computeCanonicalDomainSeparatedDigest } from '../../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { MachineInstallationProofV1Schema } from '../identity/installationKeySchemas.js';
import { BROKER_SSH_CUSTODY_UNVERIFIED } from './managedRefusalCodeV1.js';

export const MANAGED_REPAIR_SSH_USER = 'happier-repair';
export const MANAGED_REPAIR_PUBLIC_KEY_PATTERN = '^ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI[A-P][A-Za-z0-9+/]{42}(?![\\s\\S])';
export const ManagedRepairPublicKeyV1Schema = lazyZodSchema(() =>
    z.string().check(z.regex(new RegExp(MANAGED_REPAIR_PUBLIC_KEY_PATTERN, 'u'))));
export const ManagedRepairHostKeyV1Schema = lazyZodSchema(() =>
    z.string().check(z.regex(/^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)) [A-Za-z0-9+/]+={0,2}(?![\s\S])/u)));

const identifier = () => z.string().check(z.minLength(1));

export const MachineRepairSetupBodyV1Schema = lazyZodSchema(() => z.strictObject({
    homeId: identifier(),
    accountId: identifier(),
    machineId: identifier(),
    installationId: identifier(),
    setupId: identifier(),
    address: identifier(),
    port: z.number().check(z.int(), z.minimum(1), z.maximum(65535)),
    publicKey: ManagedRepairPublicKeyV1Schema,
    hostKey: ManagedRepairHostKeyV1Schema,
}));
export type MachineRepairSetupBodyV1 = z.infer<typeof MachineRepairSetupBodyV1Schema>;

export const MachineRepairSetupReceiptV1Schema = lazyZodSchema(() => z.strictObject({
    body: MachineRepairSetupBodyV1Schema,
    proof: MachineInstallationProofV1Schema,
}));
export type MachineRepairSetupReceiptV1 = z.infer<typeof MachineRepairSetupReceiptV1Schema>;

export function computeMachineRepairSetupReceiptDigestV1(body: MachineRepairSetupBodyV1): string {
    return computeCanonicalDomainSeparatedDigest('happier-machine-repair-setup-v1', [createCanonicalJsonSigningInput(body)]);
}

export const MachineRepairInputV1Schema = lazyZodSchema(() => z.strictObject({ machineId: identifier() }));
export const MachineRepairEffectResultV1Schema = lazyZodSchema(() => z.strictObject({
    outcome: z.enum(['service_active', 'service_failed', 'service_inactive', 'dispatched', 'host_key_changed',
        'authentication_failed', 'ssh_unavailable', 'custody_unavailable', 'uncertain']),
    cleanupWarning: z.optional(z.literal(true)),
}));
export const MachineRepairStateV1Schema = lazyZodSchema(() => z.strictObject({
    state: z.enum(['off', 'pending', 'ready', 'host_key_changed', 'authentication_failed']),
    broker: z.optional(z.strictObject({
        installationId: identifier(),
        target: z.optional(z.strictObject({
            address: identifier(), port: z.int().check(z.minimum(1), z.maximum(65535)),
            hostKey: ManagedRepairHostKeyV1Schema, publicKey: ManagedRepairPublicKeyV1Schema,
        })),
    })),
    awaiting: z.optional(z.enum(['service', 'reboot'])),
    serviceFailureConfirmed: z.optional(z.literal(true)),
    // With no pending repair, this is the deadline of the last explicit repair that missed its return.
    dueAt: z.optional(z.int().check(z.positive())),
}));
export const MachineRepairDisabledV1Schema = lazyZodSchema(() => z.strictObject({
    state: z.literal('off'),
    remove: z.optional(z.strictObject({ kind: z.literal('remove') })),
}));
export const MachineRepairAccessV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('install'), address: identifier(), port: z.int().check(z.minimum(1), z.maximum(65535)) }),
    z.strictObject({ kind: z.literal('remove') }),
]));
export type MachineRepairAccessV1 = z.infer<typeof MachineRepairAccessV1Schema>;

export const MACHINE_REPAIR_SETUP_PATH_V1 = '/v1/machines/setup/repair';
export const MachineRepairSetupBindingV1Schema = lazyZodSchema(() => z.omit(MachineRepairSetupBodyV1Schema, { hostKey: true }));
export const MachineRepairSetupRequestV1Schema = lazyZodSchema(() => z.discriminatedUnion('phase', [
    z.strictObject({ phase: z.literal('prepare'), homeId: identifier(), machineId: identifier(), repair: MachineRepairAccessV1Schema }),
    z.strictObject({ phase: z.literal('complete'), homeId: identifier(), machineId: identifier(), repair: MachineRepairAccessV1Schema, receipt: MachineRepairSetupReceiptV1Schema }),
]));

export const MachineRepairRefusalV1Schema = lazyZodSchema(() => z.strictObject({
    ok: z.literal(false),
    error: z.enum(['broker_unavailable', BROKER_SSH_CUSTODY_UNVERIFIED, 'ssh_unavailable', 'target_invalid', 'machine_unavailable',
        'machine_access_denied', 'repair_off', 'host_key_changed', 'authentication_failed', 'management_off', 'foreign_home',
        'setup_stale', 'setup_proof_invalid', 'custody_unavailable', 'target_mismatch',
        'repair_unavailable', 'daemon_online', 'repair_in_progress', 'service_failure_required', 'policy_off',
        'approval_required', 'window_not_configured', 'outside_window', 'occurrence_already_consumed', 'expired', 'cancelled']),
}));

export const MachineRepairNativeInputV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('install'), repairPublicKey: ManagedRepairPublicKeyV1Schema,
        // A running older daemon may send this field. The elevated helper resolves its own service.
        serviceUnit: z.optional(z.string().check(z.regex(/^[A-Za-z0-9._@-]+\.service$/u))) }),
    z.strictObject({ kind: z.literal('remove') }),
]));
export type MachineRepairNativeInputV1 = z.infer<typeof MachineRepairNativeInputV1Schema>;

export const MachineRepairNativeResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('installed'), hostPublicKey: ManagedRepairHostKeyV1Schema }),
    z.strictObject({ status: z.literal('removed') }),
    z.strictObject({ status: z.literal('refused'), reason: z.enum(['invalid_repair_public_key',
        'unsupported_repair_service', 'unsupported_sshd_configuration', 'sudo_unavailable', 'repair_access_conflict', 'repair_access_apply_failed']),
        detail: z.optional(z.enum(['accept_env', 'match', 'force_command', 'allow_users', 'authentication',
            'authorized_keys_file', 'host_key', 'probe_failed'])) }),
]));
export type MachineRepairNativeResultV1 = z.infer<typeof MachineRepairNativeResultV1Schema>;

export const MachineRepairPrepareResponseV1Schema = lazyZodSchema(() => z.union([
    MachineRepairRefusalV1Schema,
    z.strictObject({ ok: z.literal(true), setup: MachineRepairSetupBindingV1Schema }),
]));
export const MachineRepairCompleteResponseV1Schema = lazyZodSchema(() => z.union([
    MachineRepairRefusalV1Schema,
    z.strictObject({ ok: z.boolean(), result: MachineRepairEffectResultV1Schema }),
]));
