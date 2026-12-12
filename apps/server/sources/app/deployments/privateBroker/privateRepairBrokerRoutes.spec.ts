import { randomBytes, randomUUID } from 'node:crypto';
import fastify from 'fastify';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';

import { deriveAccountMlDsa65PublicKey, signInitialAccountMlDsa65Proof } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveEd25519KeyPair, signEd25519Message } from '@happier-dev/protocol/crypto/ed25519';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationIdentity';
import {
    computeMachineRepairBrokerLiveDispatchDigestV1,
    createMachineRepairBrokerCredentialMutationSigningInputV1,
    createMachineRepairBrokerDaemonChallengeSigningInputV1,
    createMachineRepairBrokerDaemonReceiptSigningInputV1,
    createMachineRepairBrokerKeyRemovalReceiptSigningInputV1,
    createMachineRepairBrokerOperationSigningInputV1,
    createMachineRepairBrokerPublicEnrollmentSigningInputV1,
    MACHINE_REPAIR_BROKER_PRIVATE_OPERATION_HTTP_PATH_V1,
    MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1,
    verifyMachineRepairBrokerLiveDispatchV1,
    type MachineRepairBrokerLiveRelayRequestV1,
    type MachineRepairBrokerLiveRelayResultV1,
} from '@happier-dev/protocol/machines/managed/repairBrokerV1';
import { computeMachineRepairSetupReceiptDigestV1 } from '@happier-dev/protocol/machines/managed/repairCredentialV1';

import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { registerPrivateRepairBrokerRoutes } from './privateRepairBrokerRoutes';
import { connectPrivateRepairBrokerStore } from './privateRepairBrokerStore';

const now = Date.UTC(2026, 11, 11, 1, 0, 0);
const random = (length: number) => new Uint8Array(randomBytes(length));

async function createFixture(input: Readonly<{ relay: (request: MachineRepairBrokerLiveRelayRequestV1) => Promise<unknown> }>) {
    const storage = await createBrokerTestDatabase();
    const pool = new Pool({ connectionString: storage.url });
    const store = await connectPrivateRepairBrokerStore(pool);
    const app = fastify();
    const broker = deriveEd25519KeyPair(random(32));
    const installation = deriveEd25519KeyPair(random(32));
    const recoverySecret = random(32);
    const signingSeed = deriveAccountSigningSeedV2(recoverySecret);
    const scope = {
        brokerId: 'private-broker', bindingId: randomUUID(), homeId: 'home-a', accountId: 'account-a',
        machineId: 'machine-a', installationId: 'installation-a', credentialRevision: 1,
    };
    const accountSigningPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url');
    const repairPublicKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXmQhNPw7NtvqN7BA5pjk3OmlG6GgD2uXfMWLNa7z5h';
    const target = {
        address: 'repair.example.test', port: 2202,
        hostKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXmQhNPw7NtvqN7BA5pjk3OmlG6GgD2uXfMWLNa7z5h',
    };
    const enrollmentPayload = {
        v: 1 as const, ...scope, proofLifetimeMs: 60_000, repairPublicKey, repairTarget: target,
        dispatchKeyId: 'repair-dispatch-1', brokerDispatchPublicKey: encodeBase64(broker.publicKey, 'base64url'),
    };
    const enrollment = {
        ...enrollmentPayload,
        signature: encodeBase64(signEd25519Message(
            createMachineRepairBrokerPublicEnrollmentSigningInputV1(enrollmentPayload), broker.secretKey,
        ), 'base64url'),
    };
    await store.pin({
        ...scope, accountSigningPublicKey, installationPublicKey: encodeBase64(installation.publicKey, 'base64url'),
        repairPrivateKey: 'broker-only-fixture-key', enrollment, target,
    });
    registerPrivateRepairBrokerRoutes(app, {
        brokerId: scope.brokerId,
        key: { publicKey: broker.publicKey, privateKey: broker.secretKey },
        store,
        authenticatedHome: request => request.headers['x-private-home'] === scope.homeId ? scope.homeId : undefined,
        // The Home relay is a genuine process boundary. Keep raw fixture output
        // available so route tests can prove the broker validates its receipt.
        relay: async (request, _signal) => input.relay(request) as Promise<MachineRepairBrokerLiveRelayResultV1>,
        now: () => now,
    });
    const signOperation = async (operationId = randomUUID()) => {
        const request = {
            v: 1 as const, operation: 'machine.repair.reboot' as const, ...scope, operationId,
            occurrenceStartDate: '2026-12-11',
            policy: {
                v: 1 as const,
                window: { v: 1 as const, schedule: { kind: 'daily' as const, startTime: '00:00', endTime: '02:00', timeZone: 'UTC' } },
                grants: { reboot: 'automatic' as const, osUpdates: 'ask' as const, happierUpdates: 'ask' as const },
            },
            issuedAt: now - 1_000,
            expiresAt: now + 59_000,
        };
        return {
            request,
            signature: encodeBase64(await signInitialAccountMlDsa65Proof(
                createMachineRepairBrokerOperationSigningInputV1(request), recoverySecret, random,
            ), 'base64url'),
        };
    };
    const signActivationReceipt = () => {
        const body = { machineId: scope.machineId, installationId: scope.installationId, publicKey: repairPublicKey,
            ...target, daemonObservation: { kind: 'dedicated-linux-v1' as const } };
        return {
            ...body,
            proof: signMachineInstallationProof({
                privateKey: installation.secretKey,
                payload: { version: 1, machineId: scope.machineId, installationId: scope.installationId,
                    accountId: scope.accountId, machineRepairSetup: { requestBodyDigest: computeMachineRepairSetupReceiptDigestV1(body) } },
            }),
        };
    };
    return {
        app, store, scope, enrollment, installation, recoverySecret, signingSeed, signOperation, signActivationReceipt,
        async close() {
            recoverySecret.fill(0);
            signingSeed.fill(0);
            await app.close();
            await pool.end();
            await storage.close();
        },
    };
}

function signedChallenge(input: Readonly<{
    probe: Extract<MachineRepairBrokerLiveRelayRequestV1, { kind: 'probe' }>['probe'];
    installationSecretKey: Uint8Array;
}>) {
    const challenge = { ...input.probe, nonce: encodeBase64(new Uint8Array(32).fill(7), 'base64url') };
    return {
        challenge,
        signature: encodeBase64(signEd25519Message(
            createMachineRepairBrokerDaemonChallengeSigningInputV1(challenge), input.installationSecretKey,
        ), 'base64url'),
    };
}

function signedReceipt(input: Readonly<{
    dispatch: Extract<MachineRepairBrokerLiveRelayRequestV1, { kind: 'dispatch' }>['dispatch'];
    installationSecretKey: Uint8Array;
}>) {
    const request = input.dispatch.dispatch.request;
    if (request.operation !== 'machine.repair.reboot') throw new Error('Expected reboot dispatch fixture');
    const receipt = {
        v: 1 as const, brokerId: request.brokerId, bindingId: request.bindingId, machineId: request.machineId,
        installationId: request.installationId, operationId: request.operationId,
        occurrenceStartDate: request.occurrenceStartDate,
        dispatchDigest: computeMachineRepairBrokerLiveDispatchDigestV1(input.dispatch.dispatch),
        result: { kind: 'accepted' as const, operation: { operationId: request.operationId }, bootedAt: now - 1_000 },
    };
    return {
        receipt,
        signature: encodeBase64(signEd25519Message(
            createMachineRepairBrokerDaemonReceiptSigningInputV1(receipt), input.installationSecretKey,
        ), 'base64url'),
    };
}

function signedKeyRemovalReceipt(input: Readonly<{
    probe: Extract<MachineRepairBrokerLiveRelayRequestV1, { kind: 'probe' }>['probe'];
    installationSecretKey: Uint8Array;
    keyRemovalCheckId: string;
}>) {
    const receipt = {
        v: 1 as const,
        brokerId: input.probe.brokerId,
        bindingId: input.probe.bindingId,
        machineId: input.probe.machineId,
        installationId: input.probe.installationId,
        credentialRevision: input.probe.credentialRevision,
        repairPublicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXmQhNPw7NtvqN7BA5pjk3OmlG6GgD2uXfMWLNa7z5h',
        repairTarget: {
            address: 'repair.example.test',
            port: 2202,
            hostKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXmQhNPw7NtvqN7BA5pjk3OmlG6GgD2uXfMWLNa7z5h',
        },
        keyRemovalCheckId: input.keyRemovalCheckId,
    };
    return {
        receipt,
        signature: encodeBase64(signEd25519Message(
            createMachineRepairBrokerKeyRemovalReceiptSigningInputV1(receipt), input.installationSecretKey,
        ), 'base64url'),
    };
}

describe('private repair broker routes', () => {
    it('refuses Home-supplied disconnect facts and settles one receipt-backed live occurrence exactly once', async () => {
        const relayed: MachineRepairBrokerLiveRelayRequestV1[] = [];
        let fixture!: Awaited<ReturnType<typeof createFixture>>;
        fixture = await createFixture({
            relay: async request => {
                relayed.push(request);
                if (request.kind === 'probe') {
                    return { kind: 'daemon_challenge', challenge: signedChallenge({
                        probe: request.probe, installationSecretKey: fixture.installation.secretKey,
                    }) };
                }
                return { kind: 'daemon_result', receipt: signedReceipt({
                    dispatch: request.dispatch, installationSecretKey: fixture.installation.secretKey,
                }) };
            },
        });
        try {
            await expect(fixture.store.activate({ bindingId: fixture.scope.bindingId, credentialRevision: 1 })).resolves.toBe(true);
            const signed = await fixture.signOperation();
            const post = (payload: object) => fixture.app.inject({
                method: 'POST', url: MACHINE_REPAIR_BROKER_PRIVATE_OPERATION_HTTP_PATH_V1,
                headers: { 'x-private-home': fixture.scope.homeId }, payload,
            });

            const spoofed = await post({ ...signed, request: { ...signed.request, daemonPresence: 'disconnected' } });
            expect(spoofed.statusCode).toBe(400);
            expect(relayed).toEqual([]);

            const foreignAccountSecret = random(32);
            try {
                const foreign = { ...signed, signature: encodeBase64(await signInitialAccountMlDsa65Proof(
                    createMachineRepairBrokerOperationSigningInputV1(signed.request), foreignAccountSecret, random,
                ), 'base64url') };
                const crossAccount = await post(foreign);
                expect(crossAccount.statusCode).toBe(403);
                expect(relayed).toEqual([]);
            } finally {
                foreignAccountSecret.fill(0);
            }

            const first = await post(signed);
            expect(first.statusCode).toBe(200);
            expect(first.json()).toEqual({ ok: true, path: 'daemon_reboot', occurrenceStartDate: signed.request.occurrenceStartDate });
            expect(relayed.map(request => request.kind)).toEqual(['probe', 'dispatch']);

            const replay = await post(signed);
            expect(replay.statusCode).toBe(200);
            expect(replay.json()).toEqual(first.json());
            expect(relayed.map(request => request.kind)).toEqual(['probe', 'dispatch']);

            const competing = await post(await fixture.signOperation());
            expect(competing.statusCode).toBe(200);
            expect(competing.json()).toEqual({ ok: false, error: 'maintenance_not_admitted', reason: 'occurrence_already_consumed' });
            expect(relayed.map(request => request.kind)).toEqual(['probe', 'dispatch']);
        } finally {
            await fixture.close();
        }
    });

    it('keeps a possibly delivered dispatch uncertain and never invokes an SSH fallback on replay', async () => {
        const relayed: MachineRepairBrokerLiveRelayRequestV1[] = [];
        let fixture!: Awaited<ReturnType<typeof createFixture>>;
        fixture = await createFixture({
            relay: async request => {
                relayed.push(request);
                if (request.kind === 'probe') {
                    return { kind: 'daemon_challenge', challenge: signedChallenge({
                        probe: request.probe, installationSecretKey: fixture.installation.secretKey,
                    }) };
                }
                return { kind: 'outcome_uncertain' };
            },
        });
        try {
            await fixture.store.activate({ bindingId: fixture.scope.bindingId, credentialRevision: 1 });
            const signed = await fixture.signOperation();
            const post = () => fixture.app.inject({
                method: 'POST', url: MACHINE_REPAIR_BROKER_PRIVATE_OPERATION_HTTP_PATH_V1,
                headers: { 'x-private-home': fixture!.scope.homeId }, payload: signed,
            });

            expect((await post()).json()).toEqual({ ok: false, error: 'daemon_reboot_outcome_uncertain' });
            expect((await post()).json()).toEqual({ ok: false, error: 'daemon_reboot_outcome_uncertain' });
            expect(relayed.map(request => request.kind)).toEqual(['probe', 'dispatch']);
        } finally {
            await fixture.close();
        }
    });

    it('activates only a pinned installation receipt and makes owner withdrawal immediately pending cleanup', async () => {
        const fixture = await createFixture({ relay: async () => ({ kind: 'delivery_unavailable' }) });
        try {
            const activate = await fixture.app.inject({
                method: 'POST', url: MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1,
                headers: { 'x-private-home': fixture.scope.homeId },
                payload: { operation: 'activate', homeId: fixture.scope.homeId, accountId: fixture.scope.accountId,
                    receipt: fixture.signActivationReceipt() },
            });
            expect(activate.statusCode).toBe(200);
            expect(activate.json()).toEqual({ kind: 'activated' });

            const withdrawal = {
                v: 1 as const, operation: 'machine.repair.withdraw' as const, ...fixture.scope, operationId: randomUUID(),
                issuedAt: now - 1_000, expiresAt: now + 59_000,
            };
            const signedWithdrawal = {
                request: withdrawal,
                signature: encodeBase64(await signInitialAccountMlDsa65Proof(
                    createMachineRepairBrokerCredentialMutationSigningInputV1(withdrawal),
                    fixture.recoverySecret, random,
                ), 'base64url'),
            };
            const removed = await fixture.app.inject({
                method: 'POST', url: MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1,
                headers: { 'x-private-home': fixture.scope.homeId },
                payload: { operation: 'withdraw', withdrawal: signedWithdrawal },
            });
            expect(removed.statusCode).toBe(200);
            expect(removed.json()).toEqual({ kind: 'withdrawn', remoteCleanup: { kind: 'pending' } });
            const status = await fixture.app.inject({
                method: 'POST', url: MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1,
                headers: { 'x-private-home': fixture.scope.homeId },
                payload: { operation: 'read_public_enrollment', homeId: fixture.scope.homeId,
                    accountId: fixture.scope.accountId, machineId: fixture.scope.machineId },
            });
            expect(status.json()).toEqual({ kind: 'withdrawn', remoteCleanup: { kind: 'pending' }, enrollment: fixture.enrollment });
        } finally {
            await fixture.close();
        }
    });

    it('settles remote key cleanup only from an installation receipt bound to the exact signed withdrawal', async () => {
        let fixture!: Awaited<ReturnType<typeof createFixture>>;
        fixture = await createFixture({
            relay: async request => {
                if (request.kind === 'probe') {
                    return { kind: 'daemon_challenge', challenge: signedChallenge({
                        probe: request.probe, installationSecretKey: fixture.installation.secretKey,
                    }) };
                }
                const command = request.dispatch.dispatch.request;
                expect(command.operation).toBe('machine.repair.withdraw');
                expect((await fixture.store.read(command.bindingId))?.withdrawn).toBe(true);
                expect(verifyMachineRepairBrokerLiveDispatchV1({
                    signed: request.dispatch, publicKey: fixture.enrollment.brokerDispatchPublicKey,
                })).toBe(true);
                return { kind: 'key_removal_result', receipt: signedKeyRemovalReceipt({
                    probe: { ...command, dispatchKeyId: request.dispatch.dispatch.dispatchKeyId },
                    installationSecretKey: fixture.installation.secretKey,
                    keyRemovalCheckId: command.operationId,
                }) };
            },
        });
        try {
            await expect(fixture.store.activate({ bindingId: fixture.scope.bindingId, credentialRevision: 1 })).resolves.toBe(true);
            const withdrawal = {
                v: 1 as const, operation: 'machine.repair.withdraw' as const, ...fixture.scope, operationId: randomUUID(),
                issuedAt: now - 1_000, expiresAt: now + 59_000,
            };
            const signedWithdrawal = {
                request: withdrawal,
                signature: encodeBase64(await signInitialAccountMlDsa65Proof(
                    createMachineRepairBrokerCredentialMutationSigningInputV1(withdrawal), fixture.recoverySecret, random,
                ), 'base64url'),
            };

            const response = await fixture.app.inject({
                method: 'POST',
                url: MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1,
                headers: { 'x-private-home': fixture.scope.homeId },
                payload: { operation: 'withdraw', withdrawal: signedWithdrawal },
            });

            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({
                kind: 'withdrawn',
                remoteCleanup: { kind: 'removed', receipt: { receipt: { keyRemovalCheckId: withdrawal.operationId } } },
            });
        } finally {
            await fixture.close();
        }
    });

    it('keeps cleanup pending when a captured installation receipt names another withdrawal', async () => {
        let fixture!: Awaited<ReturnType<typeof createFixture>>;
        fixture = await createFixture({
            relay: async request => {
                if (request.kind !== 'probe') return { kind: 'outcome_uncertain' };
                const keyRemovalCheckId = (request.probe as unknown as { keyRemovalCheckId?: string }).keyRemovalCheckId;
                const challenge = signedChallenge({ probe: request.probe, installationSecretKey: fixture.installation.secretKey });
                return keyRemovalCheckId
                    ? { kind: 'daemon_challenge', challenge: { ...challenge, keyRemovalReceipt: signedKeyRemovalReceipt({
                        probe: request.probe,
                        installationSecretKey: fixture.installation.secretKey,
                        keyRemovalCheckId: randomUUID(),
                    }) } }
                    : { kind: 'daemon_challenge', challenge };
            },
        });
        try {
            await expect(fixture.store.activate({ bindingId: fixture.scope.bindingId, credentialRevision: 1 })).resolves.toBe(true);
            const withdrawal = {
                v: 1 as const, operation: 'machine.repair.withdraw' as const, ...fixture.scope, operationId: randomUUID(),
                issuedAt: now - 1_000, expiresAt: now + 59_000,
            };
            const signedWithdrawal = {
                request: withdrawal,
                signature: encodeBase64(await signInitialAccountMlDsa65Proof(
                    createMachineRepairBrokerCredentialMutationSigningInputV1(withdrawal), fixture.recoverySecret, random,
                ), 'base64url'),
            };

            const response = await fixture.app.inject({
                method: 'POST',
                url: MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1,
                headers: { 'x-private-home': fixture.scope.homeId },
                payload: { operation: 'withdraw', withdrawal: signedWithdrawal },
            });

            expect(response.statusCode).toBe(200);
            expect(response.json()).toEqual({ kind: 'withdrawn', remoteCleanup: { kind: 'pending' } });
        } finally {
            await fixture.close();
        }
    });
});
