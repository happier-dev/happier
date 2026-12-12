import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { MachineRebootResultV1Schema } from '@happier-dev/protocol';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { signEd25519Message } from '@happier-dev/protocol/crypto/ed25519';
import {
    computeMachineRepairBrokerLiveDispatchDigestV1,
    createMachineRepairBrokerDaemonChallengeSigningInputV1,
    createMachineRepairBrokerDaemonReceiptSigningInputV1,
    createMachineRepairBrokerKeyRemovalReceiptSigningInputV1,
    MachineRepairBrokerDaemonChallengeRequestV1Schema,
    MachineRepairBrokerGuestEnrollmentPinV1Schema,
    SignedMachineRepairBrokerLiveDispatchV1Schema,
    verifyMachineRepairBrokerLiveDispatchV1,
    verifyMachineRepairBrokerPublicEnrollmentV1,
    type MachineRepairBrokerDaemonReceiptPayloadV1,
    type MachineRepairBrokerGuestEnrollmentPinV1,
    type MachineRepairBrokerKeyRemovalReceiptPayloadV1,
    type MachineRepairBrokerPublicEnrollmentV1,
    type MachineRepairBrokerRebootRequestV1,
} from '@happier-dev/protocol/machines/managed/repairBrokerV1';

export async function readPrivateRepairBrokerGuestEnrollment(
    happierHomeDir: string,
): Promise<MachineRepairBrokerGuestEnrollmentPinV1 | null> {
    try {
        const path = join(happierHomeDir, 'machine-repair-broker-enrollment.json');
        const parsed = MachineRepairBrokerGuestEnrollmentPinV1Schema.safeParse(JSON.parse(await readFile(path, 'utf8')));
        if (!parsed.success) return null;
        const { enrollment, operatorBrokerPublicKey } = parsed.data;
        return verifyMachineRepairBrokerPublicEnrollmentV1({ signed: enrollment, operatorBrokerPublicKey }) ? parsed.data : null;
    } catch {
        return null;
    }
}

type RepairAudience = Pick<MachineRepairBrokerPublicEnrollmentV1,
    'brokerId' | 'bindingId' | 'homeId' | 'accountId' | 'machineId' | 'installationId' | 'credentialRevision'>;

function matchesEnrollment(scope: RepairAudience, enrollment: MachineRepairBrokerPublicEnrollmentV1): boolean {
    return scope.brokerId === enrollment.brokerId && scope.bindingId === enrollment.bindingId
        && scope.homeId === enrollment.homeId && scope.accountId === enrollment.accountId
        && scope.machineId === enrollment.machineId && scope.installationId === enrollment.installationId
        && scope.credentialRevision === enrollment.credentialRevision;
}

export function createPrivateRepairBrokerDaemon(deps: Readonly<{
    readPin(): Promise<MachineRepairBrokerGuestEnrollmentPinV1 | null>;
    readInstallation(homeId: string, signal: AbortSignal): Promise<Readonly<{
        homeId: string; accountId: string; machineId: string; installationId: string; privateKey: string;
    }> | null>;
    observeKeyRemoval(enrollment: MachineRepairBrokerPublicEnrollmentV1, signal: AbortSignal): Promise<boolean>;
    removeKey(enrollment: MachineRepairBrokerPublicEnrollmentV1, signal: AbortSignal): Promise<boolean>;
    reboot(request: MachineRepairBrokerRebootRequestV1, signal: AbortSignal): Promise<unknown>;
    now?: () => number;
}>) {
    const newNonce = () => encodeBase64(randomBytes(32), 'base64url');
    let nonce = newNonce();
    const now = deps.now ?? Date.now;
    const match = async (scope: RepairAudience, dispatchKeyId: string, signal: AbortSignal) => {
        if (signal.aborted) return null;
        const enrollment = (await deps.readPin())?.enrollment;
        if (!enrollment || !matchesEnrollment(scope, enrollment) || dispatchKeyId !== enrollment.dispatchKeyId) return null;
        const identity = await deps.readInstallation(enrollment.homeId, signal);
        if (!identity || signal.aborted || identity.homeId !== enrollment.homeId || identity.accountId !== enrollment.accountId
            || identity.machineId !== enrollment.machineId || identity.installationId !== enrollment.installationId) return null;
        return { enrollment, identity };
    };
    const sign = (message: Uint8Array, key: string) => {
        const secret = decodeBase64(key, 'base64url');
        try {
            return encodeBase64(signEd25519Message(message, secret), 'base64url');
        } finally {
            secret.fill(0);
        }
    };
    const signKeyRemoval = (
        enrollment: MachineRepairBrokerPublicEnrollmentV1,
        keyRemovalCheckId: string,
        installationPrivateKey: string,
    ) => {
        const { brokerId, bindingId, machineId, installationId, credentialRevision, repairPublicKey, repairTarget } = enrollment;
        const receipt: MachineRepairBrokerKeyRemovalReceiptPayloadV1 = {
            v: 1, brokerId, bindingId, machineId, installationId, credentialRevision,
            keyRemovalCheckId, repairPublicKey, repairTarget,
        };
        return { receipt, signature: sign(createMachineRepairBrokerKeyRemovalReceiptSigningInputV1(receipt), installationPrivateKey) };
    };
    return {
        async challenge(raw: unknown, signal: AbortSignal) {
            const parsed = MachineRepairBrokerDaemonChallengeRequestV1Schema.safeParse(raw);
            if (!parsed.success) return null;
            const bound = await match(parsed.data, parsed.data.dispatchKeyId, signal);
            if (!bound) return null;
            const challenge = { ...parsed.data, nonce };
            const signed = { challenge, signature: sign(createMachineRepairBrokerDaemonChallengeSigningInputV1(challenge), bound.identity.privateKey) };
            const { keyRemovalCheckId } = parsed.data;
            if (!keyRemovalCheckId) return signed;
            const absent = await deps.observeKeyRemoval(bound.enrollment, signal).catch(() => false);
            if (signal.aborted) return null;
            if (!absent) return signed;
            return { ...signed, keyRemovalReceipt: signKeyRemoval(bound.enrollment, keyRemovalCheckId, bound.identity.privateKey) };
        },
        async dispatch(raw: unknown, signal: AbortSignal) {
            const parsed = SignedMachineRepairBrokerLiveDispatchV1Schema.safeParse(raw);
            if (!parsed.success) return null;
            const { dispatch } = parsed.data;
            const { request } = dispatch;
            const bound = await match(request, dispatch.dispatchKeyId, signal);
            const at = now();
            if (!bound || signal.aborted || dispatch.brokerId !== request.brokerId || dispatch.challengeNonce !== nonce
                || dispatch.dispatchedAt < request.issuedAt
                || dispatch.expiresAt > request.expiresAt || dispatch.expiresAt <= at
                || request.expiresAt !== request.issuedAt + bound.enrollment.proofLifetimeMs
                || !verifyMachineRepairBrokerLiveDispatchV1({ signed: parsed.data, publicKey: bound.enrollment.brokerDispatchPublicKey })) {
                return null;
            }
            // Only the verified command can consume the local incarnation challenge. No await before consumption.
            nonce = newNonce();
            if (request.operation === 'machine.repair.withdraw') {
                const removed = await deps.removeKey(bound.enrollment, signal).catch(() => false);
                return removed && !signal.aborted
                    ? signKeyRemoval(bound.enrollment, request.operationId, bound.identity.privateKey)
                    : null;
            }
            const rebooted = MachineRebootResultV1Schema.safeParse(await deps.reboot(request, signal));
            if (!rebooted.success) return null;
            const receipt: MachineRepairBrokerDaemonReceiptPayloadV1 = {
                v: 1, brokerId: request.brokerId, bindingId: request.bindingId, machineId: request.machineId,
                installationId: request.installationId, operationId: request.operationId,
                occurrenceStartDate: request.occurrenceStartDate, dispatchDigest: computeMachineRepairBrokerLiveDispatchDigestV1(dispatch),
                result: rebooted.data,
            };
            return { receipt, signature: sign(createMachineRepairBrokerDaemonReceiptSigningInputV1(receipt), bound.identity.privateKey) };
        },
    };
}
