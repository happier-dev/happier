import type { FastifyInstance, FastifyRequest } from 'fastify';

import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { signEd25519Message } from '@happier-dev/protocol/crypto/ed25519';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationIdentity';
import {
    computeMachineRepairBrokerLiveDispatchDigestV1,
    computeMachineRepairBrokerOperationDigestV1,
    createMachineRepairBrokerLiveDispatchSigningInputV1,
    MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1,
    MACHINE_REPAIR_BROKER_PRIVATE_OPERATION_HTTP_PATH_V1,
    MachineRepairBrokerCredentialRequestV1Schema,
    MachineRepairBrokerLiveRelayResultV1Schema,
    MachineRepairBrokerPublicEnrollmentV1Schema,
    MachineRepairBrokerRebootResultV1Schema,
    MachineRepairBrokerRemoteCleanupV1Schema,
    SignedMachineRepairBrokerKeyRemovalReceiptV1Schema,
    SignedMachineRepairBrokerOperationV1Schema,
    verifyMachineRepairBrokerCredentialMutationV1,
    verifyMachineRepairBrokerDaemonChallengeV1,
    verifyMachineRepairBrokerDaemonReceiptV1,
    verifyMachineRepairBrokerKeyRemovalReceiptV1,
    verifyMachineRepairBrokerOperationV1,
    type MachineRepairBrokerCredentialMutationRequestV1,
    type MachineRepairBrokerLiveDispatchPayloadV1,
    type MachineRepairBrokerLiveRelayRequestV1,
    type MachineRepairBrokerLiveRelayResultV1,
    type MachineRepairBrokerPublicEnrollmentV1,
    type MachineRepairBrokerRebootRequestV1,
    type MachineRepairBrokerRebootResultV1,
} from '@happier-dev/protocol/machines/managed/repairBrokerV1';
import { computeMachineRepairSetupReceiptDigestV1 } from '@happier-dev/protocol/machines/managed/repairCredentialV1';
import { admitMachineMaintenanceJobV1 } from '@happier-dev/protocol/machines/maintenanceWindowV1';

import { brokerFailure, brokerUnavailable, brokerUncertain } from './runPrivateBrokerOperation';
import { connectPrivateRepairBrokerStore, type PrivateRepairBrokerStoredBinding } from './privateRepairBrokerStore';

type PrivateRepairBrokerStore = Awaited<ReturnType<typeof connectPrivateRepairBrokerStore>>;

export type PrivateRepairBrokerDispatchKey = Readonly<{
    publicKey: Uint8Array;
    privateKey: Uint8Array;
}>;

export type PrivateRepairBrokerLiveRelay = (
    request: MachineRepairBrokerLiveRelayRequestV1,
    signal: AbortSignal,
) => Promise<MachineRepairBrokerLiveRelayResultV1>;

export type PrivateRepairBrokerRouteSettings = Readonly<{
    brokerId: string;
    key: PrivateRepairBrokerDispatchKey;
    store: PrivateRepairBrokerStore;
    authenticatedHome: (request: FastifyRequest) => string | undefined;
    relay: PrivateRepairBrokerLiveRelay;
    now?: () => number;
}>;

const unavailable = { ok: false as const, error: 'daemon_reboot_unavailable' as const };
const uncertain = { ok: false as const, error: 'daemon_reboot_outcome_uncertain' as const };
const sshUnavailable = { ok: false as const, error: 'repair_ssh_unavailable' as const };

function signDispatch(dispatch: MachineRepairBrokerLiveDispatchPayloadV1, key: PrivateRepairBrokerDispatchKey) {
    return { dispatch, signature: encodeBase64(signEd25519Message(
        createMachineRepairBrokerLiveDispatchSigningInputV1(dispatch), key.privateKey,
    ), 'base64url') };
}

function matchingBrokerKey(binding: PrivateRepairBrokerStoredBinding, key: PrivateRepairBrokerDispatchKey): boolean {
    const enrollment = publicEnrollment(binding);
    return enrollment !== null && enrollment.brokerDispatchPublicKey === encodeBase64(key.publicKey, 'base64url');
}

function matchingBindingRequest(binding: PrivateRepairBrokerStoredBinding, request: MachineRepairBrokerRebootRequestV1): boolean {
    return matchingBindingScope(binding, request);
}

function matchingBindingScope(binding: PrivateRepairBrokerStoredBinding, scope: Readonly<{
    brokerId: string;
    bindingId: string;
    homeId: string;
    accountId: string;
    machineId: string;
    installationId: string;
    credentialRevision: number;
}>): boolean {
    return scope.brokerId === binding.brokerId && scope.bindingId === binding.bindingId
        && scope.homeId === binding.homeId && scope.accountId === binding.accountId
        && scope.machineId === binding.machineId && scope.installationId === binding.installationId
        && scope.credentialRevision === binding.credentialRevision;
}

function isCurrentProof(input: Readonly<{ issuedAt: number; expiresAt: number }>, lifetimeMs: number, now: number): boolean {
    return input.expiresAt === input.issuedAt + lifetimeMs && input.issuedAt <= now && input.expiresAt > now;
}

function publicEnrollment(binding: PrivateRepairBrokerStoredBinding): MachineRepairBrokerPublicEnrollmentV1 | null {
    const parsed = MachineRepairBrokerPublicEnrollmentV1Schema.safeParse(binding.enrollment);
    if (!parsed.success) return null;
    const enrollment = parsed.data;
    return enrollment.brokerId === binding.brokerId && enrollment.bindingId === binding.bindingId
        && enrollment.homeId === binding.homeId && enrollment.accountId === binding.accountId
        && enrollment.machineId === binding.machineId && enrollment.installationId === binding.installationId
        && enrollment.credentialRevision === binding.credentialRevision ? enrollment : null;
}

function matchesChallenge(input: Readonly<{
    challenge: unknown;
    binding: PrivateRepairBrokerStoredBinding;
    keyRemovalCheckId?: string;
}>): boolean {
    if (!verifyMachineRepairBrokerDaemonChallengeV1({ signed: input.challenge, installationPublicKey: input.binding.installationPublicKey })) {
        return false;
    }
    const parsed = MachineRepairBrokerLiveRelayResultV1Schema.safeParse({ kind: 'daemon_challenge', challenge: input.challenge });
    if (!parsed.success || parsed.data.kind !== 'daemon_challenge') return false;
    const challenge = parsed.data.challenge.challenge;
    const enrollment = publicEnrollment(input.binding);
    if (!enrollment) return false;
    return matchingBindingScope(input.binding, challenge) && challenge.dispatchKeyId === enrollment.dispatchKeyId
        && challenge.keyRemovalCheckId === input.keyRemovalCheckId;
}

function matchesReceipt(input: Readonly<{
    receipt: unknown;
    binding: PrivateRepairBrokerStoredBinding;
    request: MachineRepairBrokerRebootRequestV1;
    dispatchDigest: string;
}>): MachineRepairBrokerRebootResultV1 | null {
    if (!verifyMachineRepairBrokerDaemonReceiptV1({ signed: input.receipt, installationPublicKey: input.binding.installationPublicKey })) {
        return null;
    }
    const parsed = MachineRepairBrokerLiveRelayResultV1Schema.safeParse({ kind: 'daemon_result', receipt: input.receipt });
    if (!parsed.success || parsed.data.kind !== 'daemon_result') return null;
    const receipt = parsed.data.receipt.receipt;
    if (receipt.brokerId !== input.request.brokerId || receipt.bindingId !== input.binding.bindingId
        || receipt.machineId !== input.binding.machineId || receipt.installationId !== input.binding.installationId
        || receipt.operationId !== input.request.operationId || receipt.occurrenceStartDate !== input.request.occurrenceStartDate
        || receipt.dispatchDigest !== input.dispatchDigest
        || receipt.result.kind === 'accepted' && receipt.result.operation.operationId !== input.request.operationId) {
        return null;
    }
    return receipt.result.kind === 'accepted'
        ? { ok: true, path: 'daemon_reboot', occurrenceStartDate: input.request.occurrenceStartDate }
        : { ok: false, error: 'daemon_reboot_refused', refusal: receipt.result };
}

function cleanupStatus(binding: PrivateRepairBrokerStoredBinding) {
    return MachineRepairBrokerRemoteCleanupV1Schema.safeParse(binding.cleanupResult);
}

/** An old signed absence is unusable until it matches this exact withdrawal and binding. */
function matchesKeyRemovalReceipt(input: Readonly<{
    receipt: unknown;
    binding: PrivateRepairBrokerStoredBinding;
    keyRemovalCheckId: string;
}>) {
    if (!verifyMachineRepairBrokerKeyRemovalReceiptV1({ signed: input.receipt,
        installationPublicKey: input.binding.installationPublicKey })) {
        return null;
    }
    const parsed = SignedMachineRepairBrokerKeyRemovalReceiptV1Schema.safeParse(input.receipt);
    if (!parsed.success) return null;
    const receipt = parsed.data.receipt;
    const enrollment = publicEnrollment(input.binding);
    if (!enrollment || receipt.brokerId !== input.binding.brokerId || receipt.bindingId !== input.binding.bindingId
        || receipt.machineId !== input.binding.machineId || receipt.installationId !== input.binding.installationId
        || receipt.credentialRevision !== input.binding.credentialRevision
        || receipt.keyRemovalCheckId !== input.keyRemovalCheckId
        || receipt.repairPublicKey !== enrollment.repairPublicKey
        || createCanonicalJsonSigningInput(receipt.repairTarget) !== createCanonicalJsonSigningInput(input.binding.target)) {
        return null;
    }
    return parsed.data;
}

/**
 * Withdrawal is authoritative before this probe. A missing, malformed, or
 * unreachable daemon observation remains visible as pending rather than
 * letting transport facts assert key removal.
 */
async function settleRemoteCleanup(input: Readonly<{
    settings: PrivateRepairBrokerRouteSettings;
    binding: PrivateRepairBrokerStoredBinding;
    withdrawal: MachineRepairBrokerCredentialMutationRequestV1;
    now: () => number;
    signal: AbortSignal;
}>): Promise<PrivateRepairBrokerStoredBinding> {
    const keyRemovalCheckId = input.binding.cleanupCheckId;
    const enrollment = publicEnrollment(input.binding);
    if (keyRemovalCheckId !== input.withdrawal.operationId || !enrollment || input.signal.aborted) return input.binding;

    let relayed: MachineRepairBrokerLiveRelayResultV1;
    try {
        relayed = await input.settings.relay({ kind: 'probe', probe: {
            v: 1, brokerId: input.binding.brokerId, bindingId: input.binding.bindingId,
            homeId: input.binding.homeId, accountId: input.binding.accountId,
            machineId: input.binding.machineId, installationId: input.binding.installationId,
            credentialRevision: input.binding.credentialRevision, dispatchKeyId: enrollment.dispatchKeyId,
            keyRemovalCheckId,
        } }, input.signal);
    } catch {
        return input.binding;
    }
    if (relayed.kind !== 'daemon_challenge' || !matchesChallenge({ challenge: relayed.challenge,
        binding: input.binding, keyRemovalCheckId })) {
        return input.binding;
    }
    let receipt = relayed.challenge.keyRemovalReceipt;
    if (!receipt) {
        const dispatchedAt = input.now();
        if (input.signal.aborted || input.withdrawal.expiresAt <= dispatchedAt) return input.binding;
        const dispatch = signDispatch({
            v: 1, brokerId: input.binding.brokerId, dispatchKeyId: enrollment.dispatchKeyId,
            request: input.withdrawal, challengeNonce: relayed.challenge.challenge.nonce,
            dispatchedAt, expiresAt: input.withdrawal.expiresAt,
        }, input.settings.key);
        try {
            const delivered = await input.settings.relay({ kind: 'dispatch', dispatch }, input.signal);
            if (delivered.kind !== 'key_removal_result') return input.binding;
            receipt = delivered.receipt;
        } catch {
            return input.binding;
        }
    }
    const verified = matchesKeyRemovalReceipt({ receipt, binding: input.binding, keyRemovalCheckId });
    if (!verified) return input.binding;
    try {
        return await input.settings.store.setCleanupResult({ bindingId: input.binding.bindingId,
            keyRemovalCheckId, result: { kind: 'removed', receipt: verified } })
            ?? await input.settings.store.read(input.binding.bindingId)
            ?? input.binding;
    } catch {
        return input.binding;
    }
}

/**
 * Registers the repair-only broker authority. Home is only authenticated
 * transport: every effect is bound to the pinned Account, installation and
 * broker identities before its relay is used.
 */
export function registerPrivateRepairBrokerRoutes(app: FastifyInstance, settings: PrivateRepairBrokerRouteSettings): void {
    const now = settings.now ?? Date.now;

    app.post(MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1, async (request, reply) => {
        const parsed = MachineRepairBrokerCredentialRequestV1Schema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send(brokerUnavailable());

        if (parsed.data.operation === 'withdraw_account') {
            const { homeId, accountId } = parsed.data;
            if (homeId !== settings.authenticatedHome(request)) return reply.code(403).send(brokerUnavailable());
            try {
                const pending = await settings.store.withdrawAccount({ brokerId: settings.brokerId, homeId, accountId });
                return reply.send({ kind: 'withdrawn', pending });
            } catch {
                return reply.code(503).send(brokerUncertain());
            }
        }

        if (parsed.data.operation === 'read_public_enrollment') {
            const input = parsed.data;
            if (input.homeId !== settings.authenticatedHome(request)) return reply.code(403).send(brokerUnavailable());
            let binding: PrivateRepairBrokerStoredBinding | undefined;
            try {
                binding = await settings.store.readForMachine({ brokerId: settings.brokerId, homeId: input.homeId,
                    accountId: input.accountId, machineId: input.machineId });
            } catch {
                return reply.code(503).send(brokerUncertain());
            }
            if (!binding) return reply.send({ kind: 'not_enrolled' });
            const enrollment = publicEnrollment(binding);
            if (!enrollment) return reply.code(503).send(brokerUncertain());
            if (binding.withdrawn) {
                const cleanup = cleanupStatus(binding);
                return cleanup.success
                    ? reply.send({ kind: 'withdrawn', remoteCleanup: cleanup.data, enrollment })
                    : reply.code(503).send(brokerUncertain());
            }
            return reply.send(binding.activated
                ? { kind: 'active', enrollment }
                : { kind: 'pending_activation', enrollment });
        }

        if (parsed.data.operation === 'activate') {
            const input = parsed.data;
            if (input.homeId !== settings.authenticatedHome(request)) return reply.code(403).send(brokerUnavailable());
            let binding: PrivateRepairBrokerStoredBinding | undefined;
            try {
                binding = await settings.store.readForMachine({ brokerId: settings.brokerId, homeId: input.homeId,
                    accountId: input.accountId, machineId: input.receipt.machineId });
            } catch {
                return reply.code(503).send(brokerUncertain());
            }
            const enrollment = binding && publicEnrollment(binding);
            const receipt = input.receipt;
            const receiptBody = {
                machineId: receipt.machineId, installationId: receipt.installationId, publicKey: receipt.publicKey,
                address: receipt.address, port: receipt.port, hostKey: receipt.hostKey,
                ...(receipt.daemonObservation ? { daemonObservation: receipt.daemonObservation } : {}),
            };
            if (!binding || !enrollment || binding.withdrawn || receipt.daemonObservation?.kind !== 'dedicated-linux-v1'
                || receipt.machineId !== binding.machineId || receipt.installationId !== binding.installationId
                || receipt.publicKey !== enrollment.repairPublicKey
                || createCanonicalJsonSigningInput({ address: receipt.address, port: receipt.port, hostKey: receipt.hostKey })
                    !== createCanonicalJsonSigningInput(binding.target)
                || !verifyMachineInstallationProof({
                    payload: { version: 1, machineId: binding.machineId, installationId: binding.installationId,
                        accountId: binding.accountId, machineRepairSetup: { requestBodyDigest: computeMachineRepairSetupReceiptDigestV1(receiptBody) } },
                    proof: receipt.proof, publicKey: binding.installationPublicKey,
                })) {
                return reply.code(403).send(brokerFailure('broker_signer_unavailable'));
            }
            try {
                return await settings.store.activate({ bindingId: binding.bindingId, credentialRevision: binding.credentialRevision })
                    ? reply.send({ kind: 'activated' })
                    : reply.code(403).send(brokerUnavailable());
            } catch {
                return reply.code(503).send(brokerUncertain());
            }
        }

        const withdrawal = parsed.data.withdrawal;
        const scope = withdrawal.request;
        if (scope.brokerId !== settings.brokerId || scope.homeId !== settings.authenticatedHome(request)) {
            return reply.code(403).send(brokerUnavailable());
        }
        let binding: PrivateRepairBrokerStoredBinding | undefined;
        try {
            binding = await settings.store.read(scope.bindingId);
        } catch {
            return reply.code(503).send(brokerUncertain());
        }
        if (!binding || !matchingBindingScope(binding, scope) || !matchingBrokerKey(binding, settings.key)
            || !isCurrentProof(scope, binding.enrollment.proofLifetimeMs, now())
            || !await verifyMachineRepairBrokerCredentialMutationV1({ signed: withdrawal, accountSigningPublicKey: binding.accountSigningPublicKey })) {
            return reply.code(403).send(brokerFailure('broker_signer_unavailable'));
        }
        try {
            const changed = await settings.store.beginWithdrawal({ bindingId: binding.bindingId,
                credentialRevision: scope.credentialRevision, keyRemovalCheckId: scope.operationId });
            if (!changed) return reply.code(403).send(brokerUnavailable());
            const controller = new AbortController();
            const abort = () => controller.abort();
            reply.raw.once('close', abort);
            let settled = changed.binding;
            try {
                const existing = cleanupStatus(changed.binding);
                if (!existing.success || existing.data.kind === 'pending') {
                    settled = await settleRemoteCleanup({ settings, binding: changed.binding, withdrawal: scope, now, signal: controller.signal });
                }
            } finally {
                reply.raw.off('close', abort);
            }
            const cleanup = cleanupStatus(settled);
            return cleanup.success
                ? reply.send({ kind: 'withdrawn', remoteCleanup: cleanup.data })
                : reply.code(503).send(brokerUncertain());
        } catch {
            return reply.code(503).send(brokerUncertain());
        }
    });

    app.post(MACHINE_REPAIR_BROKER_PRIVATE_OPERATION_HTTP_PATH_V1, async (request, reply) => {
        const parsed = SignedMachineRepairBrokerOperationV1Schema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send(brokerUnavailable());
        const signed = parsed.data;
        const operation = signed.request;
        if (operation.brokerId !== settings.brokerId || operation.homeId !== settings.authenticatedHome(request)) {
            return reply.code(403).send(brokerUnavailable());
        }
        let binding: PrivateRepairBrokerStoredBinding | undefined;
        try {
            binding = await settings.store.read(operation.bindingId);
        } catch {
            return reply.code(503).send(brokerUncertain());
        }
        const enrollment = binding && publicEnrollment(binding);
        if (!binding || !enrollment || !matchingBindingRequest(binding, operation) || !matchingBrokerKey(binding, settings.key)
            || !isCurrentProof(operation, enrollment.proofLifetimeMs, now())
            || !await verifyMachineRepairBrokerOperationV1({ signed, accountSigningPublicKey: binding.accountSigningPublicKey })) {
            return reply.code(403).send(brokerFailure('broker_signer_unavailable'));
        }
        const admission = admitMachineMaintenanceJobV1({ policy: operation.policy, job: 'reboot', atMs: now() });
        if (!admission.admitted) {
            return reply.send({ ok: false, error: 'maintenance_not_admitted', reason: admission.reason });
        }
        if (admission.occurrenceStartDate !== operation.occurrenceStartDate) {
            return reply.code(400).send(brokerUnavailable());
        }
        const digest = computeMachineRepairBrokerOperationDigestV1(operation);
        let consumed: Awaited<ReturnType<PrivateRepairBrokerStore['consume']>>;
        try {
            consumed = await settings.store.consume({ bindingId: binding.bindingId, credentialRevision: binding.credentialRevision,
                occurrenceStartDate: operation.occurrenceStartDate, operationId: operation.operationId, digest });
        } catch {
            return reply.code(503).send(brokerUncertain());
        }
        if (consumed.kind === 'settled') {
            const result = MachineRepairBrokerRebootResultV1Schema.safeParse(consumed.result);
            return result.success ? reply.send(result.data) : reply.send(uncertain);
        }
        if (consumed.kind === 'uncertain') return reply.send(uncertain);
        if (consumed.kind === 'conflict') {
            return reply.send({ ok: false, error: 'maintenance_not_admitted', reason: 'occurrence_already_consumed' });
        }
        if (consumed.kind === 'unavailable') return reply.send(unavailable);

        const controller = new AbortController();
        const abort = () => controller.abort();
        reply.raw.once('close', abort);
        const settle = async (result: MachineRepairBrokerRebootResultV1) => {
            try {
                await settings.store.settle({ bindingId: consumed.binding.bindingId,
                    occurrenceStartDate: operation.occurrenceStartDate, result });
                return result;
            } catch {
                return uncertain;
            }
        };
        try {
            if (controller.signal.aborted) return reply.send(await settle(unavailable));
            let probed: MachineRepairBrokerLiveRelayResultV1;
            try {
                probed = await settings.relay({ kind: 'probe', probe: {
                    v: 1, brokerId: operation.brokerId, bindingId: operation.bindingId, homeId: operation.homeId,
                    accountId: operation.accountId, machineId: operation.machineId, installationId: operation.installationId,
                    credentialRevision: operation.credentialRevision, dispatchKeyId: enrollment.dispatchKeyId,
                } }, controller.signal);
            } catch {
                return reply.send(await settle(uncertain));
            }
            if (probed.kind === 'delivery_unavailable') return reply.send(await settle(sshUnavailable));
            if (probed.kind !== 'daemon_challenge' || !matchesChallenge({ challenge: probed.challenge,
                binding: consumed.binding })) {
                return reply.send(await settle(uncertain));
            }
            const dispatchedAt = now();
            if (controller.signal.aborted || operation.expiresAt <= dispatchedAt) return reply.send(await settle(unavailable));
            const dispatch = {
                v: 1 as const, brokerId: operation.brokerId, dispatchKeyId: enrollment.dispatchKeyId, request: operation,
                challengeNonce: probed.challenge.challenge.nonce, dispatchedAt, expiresAt: operation.expiresAt,
            };
            const signedDispatch = signDispatch(dispatch, settings.key);
            let delivered: MachineRepairBrokerLiveRelayResultV1;
            try {
                delivered = await settings.relay({ kind: 'dispatch', dispatch: signedDispatch }, controller.signal);
            } catch {
                return reply.send(await settle(uncertain));
            }
            if (delivered.kind !== 'daemon_result') return reply.send(await settle(uncertain));
            const result = matchesReceipt({ receipt: delivered.receipt, binding: consumed.binding, request: operation,
                dispatchDigest: computeMachineRepairBrokerLiveDispatchDigestV1(dispatch) });
            return reply.send(await settle(result ?? uncertain));
        } finally {
            reply.raw.off('close', abort);
        }
    });
}
