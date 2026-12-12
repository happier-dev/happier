import { describe, expect, it } from 'vitest';

import { deriveEd25519KeyPair, signEd25519Message } from '../../crypto/ed25519.js';
import { encodeBase64 } from '../../crypto/base64.js';
import { deriveAccountSigningSeedV2 } from '../../crypto/keyDerivation.js';
import { deriveAccountMlDsa65PublicKey, signInitialAccountMlDsa65Proof } from '../../crypto/accountMlDsa65.js';
import {
    createMachineRepairBrokerCredentialMutationSigningInputV1,
    createMachineRepairBrokerDaemonChallengeSigningInputV1,
    createMachineRepairBrokerKeyRemovalReceiptSigningInputV1,
    createMachineRepairBrokerLiveDispatchSigningInputV1,
    computeMachineRepairBrokerOperationDigestV1,
    MachineRepairBrokerActivationResultV1Schema,
    MachineRepairBrokerLiveRelayResultV1Schema,
    MachineRepairBrokerLiveRelayRequestV1Schema,
    MachineRepairBrokerLiveDispatchV1Schema,
    MachineRepairBrokerOperatorPinV1Schema,
    MachineRepairBrokerPublicEnrollmentResultV1Schema,
    MachineRepairBrokerRebootResultV1Schema,
    MachineRepairBrokerWithdrawalResultV1Schema,
    SignedMachineRepairBrokerDaemonChallengeV1Schema,
    SignedMachineRepairBrokerOperationV1Schema,
    verifyMachineRepairBrokerCredentialMutationV1,
    verifyMachineRepairBrokerDaemonChallengeV1,
    verifyMachineRepairBrokerLiveDispatchV1,
} from './repairBrokerV1.js';

const request = {
    v: 1,
    operation: 'machine.repair.reboot',
    brokerId: 'private-broker',
    bindingId: 'd2a430f6-4f4c-44d8-9d18-c6a1e2b40e73',
    homeId: 'home-a',
    accountId: 'account-a',
    machineId: 'machine-a',
    installationId: 'installation-a',
    credentialRevision: 1,
    operationId: 'a65a7c7d-70da-43ea-b07d-f085a16544c0',
    occurrenceStartDate: '2026-12-11',
    policy: {
        v: 1,
        window: { v: 1, schedule: { kind: 'daily', startTime: '00:00', endTime: '23:59', timeZone: 'UTC' } },
        grants: { reboot: 'automatic', osUpdates: 'ask', happierUpdates: 'ask' },
    },
    issuedAt: 1_797_062_400_000,
    expiresAt: 1_797_066_000_000,
} as const;

describe('machine repair broker protocol', () => {
    it('uses one domain-separated replay digest for the exact signed operation shape', () => {
        const digest = computeMachineRepairBrokerOperationDigestV1(request);
        expect(digest).toMatch(/^[A-Za-z0-9_-]{43}$/u);
        expect(computeMachineRepairBrokerOperationDigestV1({ ...request, operationId: 'dbd510be-ff78-40fc-8111-c43ffab001d4' }))
            .not.toBe(digest);
    });

    it('verifies the independently pinned Account signature on a withdrawal mutation', async () => {
        const recoverySecret = new Uint8Array(32).fill(12);
        const signingSeed = deriveAccountSigningSeedV2(recoverySecret);
        try {
            const accountSigningPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url');
            const mutation = {
                v: 1 as const,
                operation: 'machine.repair.withdraw' as const,
                brokerId: request.brokerId,
                bindingId: request.bindingId,
                homeId: request.homeId,
                accountId: request.accountId,
                machineId: request.machineId,
                installationId: request.installationId,
                credentialRevision: request.credentialRevision,
                operationId: request.operationId,
                issuedAt: request.issuedAt,
                expiresAt: request.expiresAt,
            };
            const signature = encodeBase64(await signInitialAccountMlDsa65Proof(
                createMachineRepairBrokerCredentialMutationSigningInputV1(mutation), recoverySecret,
                length => new Uint8Array(length).fill(13),
            ), 'base64url');
            const signed = { request: mutation, signature };

            await expect(verifyMachineRepairBrokerCredentialMutationV1({ signed, accountSigningPublicKey })).resolves.toBe(true);
            await expect(verifyMachineRepairBrokerCredentialMutationV1({
                signed: { ...signed, request: { ...mutation, machineId: 'substituted-machine' } }, accountSigningPublicKey,
            })).resolves.toBe(false);
            await expect(verifyMachineRepairBrokerCredentialMutationV1({
                signed, accountSigningPublicKey: null as unknown as Uint8Array,
            })).resolves.toBe(false);
        } finally {
            recoverySecret.fill(0);
            signingSeed.fill(0);
        }
    });

    it('refuses a public disconnect assertion instead of treating it as daemon-first proof', () => {
        const signed = { request, signature: 'A'.repeat(4412) };
        expect(SignedMachineRepairBrokerOperationV1Schema.safeParse(signed).success).toBe(true);
        expect(SignedMachineRepairBrokerOperationV1Schema.safeParse({
            ...signed,
            request: { ...request, daemonPresence: 'disconnected' },
        }).success).toBe(false);
    });

    it('binds the daemon-only live dispatch to the broker key and exact signed occurrence', () => {
        const key = deriveEd25519KeyPair(new Uint8Array(32).fill(7));
        const dispatch = {
            v: 1,
            brokerId: request.brokerId,
            dispatchKeyId: 'repair-dispatch-1',
            request,
            challengeNonce: encodeBase64(new Uint8Array(32).fill(6), 'base64url'),
            dispatchedAt: 1_797_062_401_000,
            expiresAt: 1_797_062_461_000,
        } as const;
        const signature = encodeBase64(signEd25519Message(
            createMachineRepairBrokerLiveDispatchSigningInputV1(dispatch), key.secretKey,
        ), 'base64url');
        const signed = { dispatch, signature };

        expect(MachineRepairBrokerLiveDispatchV1Schema.safeParse(signed).success).toBe(true);
        expect(verifyMachineRepairBrokerLiveDispatchV1({ signed, publicKey: key.publicKey })).toBe(true);
        expect(verifyMachineRepairBrokerLiveDispatchV1({ signed: {
            ...signed,
            dispatch: { ...dispatch, request: { ...request, installationId: 'replacement-installation' } },
        }, publicKey: key.publicKey })).toBe(false);
        // The verifier is a public boundary helper. A malformed externally supplied
        // pin must refuse rather than turning a broken pin into a process exception.
        expect(verifyMachineRepairBrokerLiveDispatchV1({
            signed,
            publicKey: null as unknown as Uint8Array,
        })).toBe(false);
        expect(() => verifyMachineRepairBrokerLiveDispatchV1({
            signed,
            publicKey: undefined as unknown as Uint8Array,
        })).not.toThrow();
        expect(verifyMachineRepairBrokerLiveDispatchV1({
            signed,
            publicKey: undefined as unknown as Uint8Array,
        })).toBe(false);
    });

    it('does not disclose private repair material while projecting activation state', () => {
        const brokerKey = encodeBase64(deriveEd25519KeyPair(new Uint8Array(32).fill(8)).publicKey, 'base64url');
        const enrollment = {
            v: 1,
            brokerId: request.brokerId,
            bindingId: request.bindingId,
            homeId: request.homeId,
            accountId: request.accountId,
            machineId: request.machineId,
            installationId: request.installationId,
            credentialRevision: request.credentialRevision,
            proofLifetimeMs: 60_000,
            repairPublicKey: 'ssh-ed25519 Zml4dHVyZS1yZXBhaXIta2V5',
            repairTarget: {
                address: 'repair.example.test',
                port: 2202,
                hostKey: 'ssh-ed25519 Zml4dHVyZS1ob3N0LWtleQ==',
            },
            dispatchKeyId: 'repair-dispatch-1',
            brokerDispatchPublicKey: brokerKey,
            signature: 'A'.repeat(86),
        };
        expect(MachineRepairBrokerPublicEnrollmentResultV1Schema.safeParse({
            kind: 'pending_activation', enrollment,
        }).success).toBe(true);
        expect(MachineRepairBrokerPublicEnrollmentResultV1Schema.safeParse({
            kind: 'active', enrollment, encryptedPrivateKey: 'must-not-leak',
        }).success).toBe(false);
        expect(MachineRepairBrokerActivationResultV1Schema.safeParse({ kind: 'activated' }).success).toBe(true);
    });

    it('binds a one-incarnation daemon challenge before the relay may deliver a reboot', () => {
        const installation = deriveEd25519KeyPair(new Uint8Array(32).fill(9));
        const challenge = {
            v: 1,
            brokerId: request.brokerId,
            bindingId: request.bindingId,
            homeId: request.homeId,
            accountId: request.accountId,
            machineId: request.machineId,
            installationId: request.installationId,
            credentialRevision: request.credentialRevision,
            dispatchKeyId: 'repair-dispatch-1',
            nonce: encodeBase64(new Uint8Array(32).fill(10), 'base64url'),
        } as const;
        const signed = {
            challenge,
            signature: encodeBase64(signEd25519Message(
                createMachineRepairBrokerDaemonChallengeSigningInputV1(challenge), installation.secretKey,
            ), 'base64url'),
        };
        const { nonce: _nonce, ...probe } = challenge;

        expect(SignedMachineRepairBrokerDaemonChallengeV1Schema.safeParse(signed).success).toBe(true);
        expect(verifyMachineRepairBrokerDaemonChallengeV1({ signed, installationPublicKey: installation.publicKey })).toBe(true);
        expect(MachineRepairBrokerLiveRelayRequestV1Schema.safeParse({ kind: 'probe', probe }).success).toBe(true);
        expect(MachineRepairBrokerLiveRelayRequestV1Schema.safeParse({ kind: 'dispatch', dispatch: {
            dispatch: {
                v: 1,
                brokerId: request.brokerId,
                dispatchKeyId: 'repair-dispatch-1',
                request,
                challengeNonce: challenge.nonce,
                dispatchedAt: request.issuedAt,
                expiresAt: request.expiresAt,
            },
            signature: 'A'.repeat(86),
        } }).success).toBe(true);
        expect(MachineRepairBrokerLiveRelayRequestV1Schema.safeParse({
            kind: 'probe', probe: { ...probe, daemonPresence: 'disconnected' },
        }).success).toBe(false);
    });

    it('carries signed exact-key absence only for the withdrawal check that requested it', () => {
        const installation = deriveEd25519KeyPair(new Uint8Array(32).fill(14));
        const keyRemovalCheckId = 'c0e8ddd7-2e12-42a8-9d6d-7708b642ba70';
        const probe = {
            v: 1 as const,
            brokerId: request.brokerId,
            bindingId: request.bindingId,
            homeId: request.homeId,
            accountId: request.accountId,
            machineId: request.machineId,
            installationId: request.installationId,
            credentialRevision: request.credentialRevision,
            dispatchKeyId: 'repair-dispatch-1',
            keyRemovalCheckId,
        };
        const challenge = {
            ...probe,
            nonce: encodeBase64(new Uint8Array(32).fill(15), 'base64url'),
        };
        const signedChallenge = {
            challenge,
            signature: encodeBase64(signEd25519Message(
                createMachineRepairBrokerDaemonChallengeSigningInputV1(challenge), installation.secretKey,
            ), 'base64url'),
        };
        const receipt = {
            v: 1 as const,
            brokerId: request.brokerId,
            bindingId: request.bindingId,
            machineId: request.machineId,
            installationId: request.installationId,
            credentialRevision: request.credentialRevision,
            repairPublicKey: 'ssh-ed25519 Zml4dHVyZS1yZXBhaXIta2V5',
            repairTarget: {
                address: 'repair.example.test',
                port: 2202,
                hostKey: 'ssh-ed25519 Zml4dHVyZS1ob3N0LWtleQ==',
            },
            keyRemovalCheckId,
        };
        const keyRemovalReceipt = {
            receipt,
            signature: encodeBase64(signEd25519Message(
                createMachineRepairBrokerKeyRemovalReceiptSigningInputV1(receipt), installation.secretKey,
            ), 'base64url'),
        };

        expect(MachineRepairBrokerLiveRelayResultV1Schema.safeParse({
            kind: 'daemon_challenge',
            challenge: { ...signedChallenge, keyRemovalReceipt },
        }).success).toBe(true);
    });

    it('keeps broker-private pin material out of public enrollment and exposes pending remote key cleanup', () => {
        const brokerKey = encodeBase64(deriveEd25519KeyPair(new Uint8Array(32).fill(11)).publicKey, 'base64url');
        const enrollment = {
            v: 1,
            brokerId: request.brokerId,
            bindingId: request.bindingId,
            homeId: request.homeId,
            accountId: request.accountId,
            machineId: request.machineId,
            installationId: request.installationId,
            credentialRevision: 1,
            proofLifetimeMs: 60_000,
            repairPublicKey: 'ssh-ed25519 Zml4dHVyZS1yZXBhaXIta2V5',
            repairTarget: { address: 'repair.example.test', port: 2202, hostKey: 'ssh-ed25519 Zml4dHVyZS1ob3N0LWtleQ==' },
            dispatchKeyId: 'repair-dispatch-1',
            brokerDispatchPublicKey: brokerKey,
            signature: 'A'.repeat(86),
        };
        expect(MachineRepairBrokerOperatorPinV1Schema.safeParse({
            kind: 'machine_repair',
            v: 1,
            operatorBrokerPublicKey: brokerKey,
            enrollment,
            accountSigningPublicKey: 'A'.repeat(2603),
            installationPublicKey: brokerKey,
            repairPrivateKey: 'private-key-only-for-broker',
            repairTarget: enrollment.repairTarget,
        }).success).toBe(true);
        expect(MachineRepairBrokerOperatorPinV1Schema.safeParse({
            kind: 'machine_repair',
            v: 1,
            operatorBrokerPublicKey: brokerKey,
            enrollment,
            accountSigningPublicKey: 'A'.repeat(2603),
            installationPublicKey: brokerKey,
            repairPrivateKey: 'private-key-only-for-broker',
            repairTarget: { ...enrollment.repairTarget, address: 'substituted.example.test' },
        }).success).toBe(false);
        expect(MachineRepairBrokerWithdrawalResultV1Schema.safeParse({
            kind: 'withdrawn', remoteCleanup: { kind: 'pending' },
        }).success).toBe(true);
        expect(MachineRepairBrokerPublicEnrollmentResultV1Schema.safeParse({
            kind: 'withdrawn', remoteCleanup: { kind: 'pending' }, enrollment,
        }).success).toBe(true);
        expect(MachineRepairBrokerPublicEnrollmentResultV1Schema.safeParse({
            kind: 'withdrawn', remoteCleanup: { kind: 'pending' },
        }).success).toBe(false);
    });

    it('gives the reviewed occurrence caller one strict broker result rather than a Home-derived presence result', () => {
        expect(MachineRepairBrokerRebootResultV1Schema.safeParse({
            ok: true,
            path: 'daemon_reboot',
            occurrenceStartDate: request.occurrenceStartDate,
        }).success).toBe(true);
        expect(MachineRepairBrokerRebootResultV1Schema.safeParse({
            ok: true,
            path: 'ssh_repair',
            occurrenceStartDate: request.occurrenceStartDate,
            cleanupFailure: 'repair_key_cleanup_failed',
        }).success).toBe(true);
        expect(MachineRepairBrokerRebootResultV1Schema.safeParse({
            ok: true,
            path: 'daemon_reboot',
            occurrenceStartDate: request.occurrenceStartDate,
            cleanupFailure: 'repair_key_cleanup_failed',
        }).success).toBe(false);
        expect(MachineRepairBrokerRebootResultV1Schema.safeParse({
            ok: false,
            error: 'maintenance_not_admitted',
            reason: 'outside_window',
        }).success).toBe(true);
        expect(MachineRepairBrokerRebootResultV1Schema.safeParse({
            ok: true,
            path: 'daemon_reboot',
            occurrenceStartDate: request.occurrenceStartDate,
            daemonPresence: 'disconnected',
        }).success).toBe(false);
        expect(MachineRepairBrokerRebootResultV1Schema.safeParse({
            ok: false,
            error: 'repair_ssh_failed',
            cleanupFailure: 'repair_key_cleanup_failed',
        }).success).toBe(true);
        expect(MachineRepairBrokerRebootResultV1Schema.safeParse({
            ok: false,
            error: 'daemon_reboot_unavailable',
            cleanupFailure: 'repair_key_cleanup_failed',
        }).success).toBe(false);
        // A relay failure after a signed dispatch might have reached the daemon;
        // it must not be collapsed into the pre-effect unavailable result.
        expect(MachineRepairBrokerRebootResultV1Schema.safeParse({
            ok: false,
            error: 'daemon_reboot_outcome_uncertain',
        }).success).toBe(true);
    });
});
