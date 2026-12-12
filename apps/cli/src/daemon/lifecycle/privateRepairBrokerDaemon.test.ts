import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';

import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveEd25519KeyPair, signEd25519Message } from '@happier-dev/protocol/crypto/ed25519';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import {
    createMachineRepairBrokerLiveDispatchSigningInputV1,
    createMachineRepairBrokerPublicEnrollmentSigningInputV1,
    SignedMachineRepairBrokerDaemonChallengeV1Schema,
    SignedMachineRepairBrokerKeyRemovalReceiptV1Schema,
    verifyMachineRepairBrokerDaemonChallengeV1,
    verifyMachineRepairBrokerDaemonReceiptV1,
    verifyMachineRepairBrokerKeyRemovalReceiptV1,
    type MachineRepairBrokerLiveDispatchPayloadV1,
} from '@happier-dev/protocol/machines/managed/repairBrokerV1';

import { createPrivateRepairBrokerDaemon } from './privateRepairBrokerDaemon';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';

it('signs the live daemon challenge and consumes it before reboot, including across daemon restarts', async () => {
    const now = Date.UTC(2026, 11, 11, 1);
    const key = (seed: number) => deriveEd25519KeyPair(new Uint8Array(32).fill(seed));
    const installation = key(1);
    const broker = key(2);
    const operator = key(3);
    const publicKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXmQhNPw7NtvqN7BA5pjk3OmlG6GgD2uXfMWLNa7z5h';
    const encoded = (bytes: Uint8Array) => encodeBase64(bytes, 'base64url');
    const scope = { v: 1 as const, homeId: 'home', accountId: 'account', machineId: 'machine',
        installationId: 'installation', brokerId: 'broker', bindingId: randomUUID(), credentialRevision: 1 };
    const pinPayload = { ...scope, dispatchKeyId: 'dispatch', brokerDispatchPublicKey: encoded(broker.publicKey),
        proofLifetimeMs: 60_000, repairPublicKey: publicKey,
        repairTarget: { address: 'guest.example', port: 22, hostKey: publicKey } };
    const pin = { v: 1 as const, operatorBrokerPublicKey: encoded(operator.publicKey), enrollment: {
        ...pinPayload, signature: encoded(signEd25519Message(
            createMachineRepairBrokerPublicEnrollmentSigningInputV1(pinPayload), operator.secretKey)),
    } };
    const received: string[] = [];
    let exactKeyAbsent = false;
    const observedKeys: string[] = [];
    const removedKeys: string[] = [];
    const deps = {
        readPin: async () => pin,
        readInstallation: async () => ({ ...scope, privateKey: encoded(installation.secretKey) }),
        now: () => now,
        observeKeyRemoval: async (enrollment: typeof pin.enrollment) => {
            observedKeys.push(enrollment.repairPublicKey);
            return exactKeyAbsent;
        },
        removeKey: async (enrollment: typeof pin.enrollment) => {
            removedKeys.push(enrollment.repairPublicKey);
            return true;
        },
        reboot: async ({ operationId }: { operationId: string }) => {
            received.push(operationId);
            return { kind: 'accepted' as const, operation: { operationId }, bootedAt: now - 60_000 };
        },
    };
    const daemon = createPrivateRepairBrokerDaemon(deps);
    const probe = { ...scope, dispatchKeyId: 'dispatch' };
    const signal = new AbortController().signal;
    expect(await daemon.challenge({ ...probe, installationId: 'replaced' }, signal)).toBeNull();
    const keyRemovalCheckId = randomUUID();
    expect(await daemon.challenge({ ...probe, keyRemovalCheckId, installationId: 'replaced' }, signal)).toBeNull();
    expect(observedKeys).toEqual([]);
    const keyStillInstalled: unknown = await daemon.challenge({ ...probe, keyRemovalCheckId }, signal);
    expect(verifyMachineRepairBrokerDaemonChallengeV1({
        signed: keyStillInstalled, installationPublicKey: installation.publicKey,
    })).toBe(true);
    expect(keyStillInstalled).not.toHaveProperty('keyRemovalReceipt');
    exactKeyAbsent = true;
    const keyRemoved: unknown = await daemon.challenge({ ...probe, keyRemovalCheckId }, signal);
    expect(keyRemoved).toMatchObject({
        keyRemovalReceipt: { receipt: { keyRemovalCheckId, repairPublicKey: publicKey, installationId: scope.installationId } },
    });
    const removal = SignedMachineRepairBrokerKeyRemovalReceiptV1Schema.parse(
        SignedMachineRepairBrokerDaemonChallengeV1Schema.parse(keyRemoved).keyRemovalReceipt,
    );
    expect(verifyMachineRepairBrokerKeyRemovalReceiptV1({ signed: removal, installationPublicKey: installation.publicKey })).toBe(true);
    expect(verifyMachineRepairBrokerKeyRemovalReceiptV1({
        signed: { ...removal, receipt: { ...removal.receipt, keyRemovalCheckId: randomUUID() } },
        installationPublicKey: installation.publicKey,
    })).toBe(false);
    expect(observedKeys).toEqual([publicKey, publicKey]);
    const challengeMethod = 'machines.repair.broker.challenge';
    const rpc = new RpcHandlerManager({ scopePrefix: scope.machineId, localMachineId: scope.machineId,
        encryptionMode: 'e2ee', encryptionKey: new Uint8Array(32).fill(4), encryptionVariant: 'legacy', logger: () => {},
        authorizeRequest: (raw, source) => authorizeMachineRpcRequest(raw, {
            machineId: scope.machineId, resolveInstallationId: () => scope.installationId,
            resolveCustodianAccountId: async () => scope.accountId, verifyMachineAdmission: async () => false,
        }, source) });
    rpc.registerHandler(challengeMethod, (raw, context) => daemon.challenge(raw, context?.signal ?? signal));
    const relayed = { method: `${scope.machineId}:${challengeMethod}`, params: probe,
        authorization: { kind: 'machine.repair.broker.relay' as const } };
    expect(await rpc.handleRequest(relayed)).toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
    const challenge = await rpc.handleRequest(relayed, undefined, 'authenticated_home_socket');
    expect(verifyMachineRepairBrokerDaemonChallengeV1({ signed: challenge, installationPublicKey: installation.publicKey })).toBe(true);
    const request = { ...scope, operation: 'machine.repair.reboot' as const, operationId: randomUUID(),
        occurrenceStartDate: '2026-12-11', issuedAt: now - 10, expiresAt: now + 59_990, policy: {
            v: 1 as const, window: { v: 1 as const, schedule: { kind: 'daily' as const, startTime: '00:00',
                endTime: '02:00', timeZone: 'UTC' } }, grants: { reboot: 'automatic' as const,
                osUpdates: 'ask' as const, happierUpdates: 'ask' as const },
        } };
    const parsedChallenge = SignedMachineRepairBrokerDaemonChallengeV1Schema.parse(challenge);
    const dispatch: MachineRepairBrokerLiveDispatchPayloadV1 = { v: 1, brokerId: scope.brokerId, dispatchKeyId: 'dispatch',
        request, challengeNonce: parsedChallenge.challenge.nonce, dispatchedAt: now, expiresAt: request.expiresAt };
    const signed = { dispatch, signature: encoded(signEd25519Message(createMachineRepairBrokerLiveDispatchSigningInputV1(dispatch), broker.secretKey)) };
    const forged = { dispatch, signature: encoded(signEd25519Message(createMachineRepairBrokerLiveDispatchSigningInputV1(dispatch), operator.secretKey)) };
    expect(await daemon.dispatch(forged, signal)).toBeNull();
    expect(await createPrivateRepairBrokerDaemon(deps).dispatch(signed, signal)).toBeNull();
    const racing = await Promise.all([daemon.dispatch(signed, signal), daemon.dispatch(signed, signal)]);
    expect(received).toEqual([request.operationId]);
    expect(racing.filter(Boolean)).toHaveLength(1);
    expect(verifyMachineRepairBrokerDaemonReceiptV1({
        signed: racing.find(Boolean), installationPublicKey: installation.publicKey,
    })).toBe(true);

    exactKeyAbsent = false;
    const cleanupChallenge = SignedMachineRepairBrokerDaemonChallengeV1Schema.parse(
        await daemon.challenge({ ...probe, keyRemovalCheckId }, signal),
    );
    expect(cleanupChallenge.keyRemovalReceipt).toBeUndefined();
    expect(removedKeys).toEqual([]);

    const withdrawal: MachineRepairBrokerLiveDispatchPayloadV1 = {
        ...dispatch, challengeNonce: cleanupChallenge.challenge.nonce,
        request: { ...scope, operation: 'machine.repair.withdraw', operationId: keyRemovalCheckId,
            issuedAt: request.issuedAt, expiresAt: request.expiresAt },
    };
    const signWithdrawal = (secretKey: Uint8Array) => ({ dispatch: withdrawal,
        signature: encoded(signEd25519Message(createMachineRepairBrokerLiveDispatchSigningInputV1(withdrawal), secretKey)) });
    expect(await daemon.dispatch(signWithdrawal(operator.secretKey), signal)).toBeNull();
    expect(await createPrivateRepairBrokerDaemon(deps).dispatch(signWithdrawal(broker.secretKey), signal)).toBeNull();
    expect(removedKeys).toEqual([]);

    const withdrawalResults = await Promise.all([
        daemon.dispatch(signWithdrawal(broker.secretKey), signal), daemon.dispatch(signWithdrawal(broker.secretKey), signal),
    ]);
    expect(removedKeys).toEqual([publicKey]);
    const keyRemoval = SignedMachineRepairBrokerKeyRemovalReceiptV1Schema.parse(withdrawalResults.find(Boolean));
    expect(verifyMachineRepairBrokerKeyRemovalReceiptV1({ signed: keyRemoval, installationPublicKey: installation.publicKey })).toBe(true);
    expect(keyRemoval.receipt).toMatchObject({ keyRemovalCheckId, repairPublicKey: publicKey, credentialRevision: scope.credentialRevision });
});
