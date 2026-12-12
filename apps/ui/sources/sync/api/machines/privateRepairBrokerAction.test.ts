import { afterEach, expect, it, vi } from 'vitest';
import { Platform } from 'react-native';
import { MACHINE_REPAIR_BROKER_REBOOT_ACTION_ID_V1, MACHINE_REPAIR_BROKER_WITHDRAW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { admitMachineMaintenanceJobV1 } from '@happier-dev/protocol/machines/maintenanceWindowV1';
import { verifyMachineRepairBrokerCredentialMutationV1, verifyMachineRepairBrokerOperationV1 } from '@happier-dev/protocol/machines/managed/repairBrokerV1';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

vi.mock('socket.io-client', async importOriginal => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const homes = createHomeGovernanceHarness();
const initialPlatform = Platform.OS;
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');

afterEach(async () => {
    await homes.reset();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: initialPlatform });
});

it.each(['withdraw', 'reboot'] as const)('approves repair %s before the installed Account signs the exact binding', async (operation) => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    const accountId = 'repair-owner';
    const homeId = 'srv_repair_owner';
    const secret = new Uint8Array(32).fill(27);
    const serverId = await homes.addHome({ name: 'Repair owner', serverUrl: 'https://repair-owner.test',
        serverIdentityId: homeId, accountId, currentAccount: true, active: false, accountEncryptionMode: 'e2ee',
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }), secret: encodeBase64(secret, 'base64url') } });
    const { projection } = await makeSignedAccountResourceRecipient({ homeId, accountId, recoverySecret: secret,
        pqSigningSeed: deriveAccountSigningSeedV2(secret) });
    const currentness = { ...createLegacyAccountEncryptionCurrentnessFixture({ secret }), ...projection };
    homes.answer(serverId, 'GET /v1/account/encryption/currentness', { body: currentness });
    homes.answer(serverId, `GET ${ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1}`, { body: currentness });
    const signingKey = projection.signedXWingRecipient.binding.mlDsa65Pk;
    const machineId = 'repair-machine';
    const installationId = 'repair-installation';
    const bindingId = crypto.randomUUID();
    const repairPublicKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXmQhNPw7NtvqN7BA5pjk3OmlG6GgD2uXfMWLNa7z5h';
    const enrollment = { v: 1, brokerId: 'repair-broker', bindingId, homeId, accountId, machineId, installationId,
        credentialRevision: 3, proofLifetimeMs: 60_000, repairPublicKey, dispatchKeyId: 'repair-dispatch',
        brokerDispatchPublicKey: projection.signedXWingRecipient.binding.ed25519Pk,
        repairTarget: { address: 'repair.example', port: 22, hostKey: repairPublicKey },
        signature: encodeBase64(new Uint8Array(64).fill(5), 'base64url') };
    const enrollmentPath = `/v1/machines/${machineId}/repair/enrollment`;
    const effectPath = `/v1/machines/${machineId}/repair/${operation}`;
    const reboot = operation === 'reboot';
    homes.answer(serverId, `GET ${enrollmentPath}`, { body: reboot ? { kind: 'active', enrollment }
        : { kind: 'withdrawn', remoteCleanup: { kind: 'pending' }, enrollment } });
    const now = Date.now();
    const utcTime = (minutes: number) => new Date(now + minutes * 60_000).toISOString().slice(11, 16);
    const policy = { v: 1, window: { v: 1, schedule: { kind: 'daily', startTime: utcTime(-5), endTime: utcTime(5), timeZone: 'UTC' } },
        grants: { reboot: 'automatic', osUpdates: 'ask', happierUpdates: 'ask' } } as const;
    const admission = admitMachineMaintenanceJobV1({ policy, job: 'reboot', atMs: now });
    if (!admission.admitted) throw new Error('Expected fixture maintenance occurrence');
    const { occurrenceStartDate } = admission;
    const effect = reboot ? { ok: true, path: 'daemon_reboot', occurrenceStartDate }
        : { kind: 'withdrawn', remoteCleanup: { kind: 'pending' } };
    homes.answer(serverId, `POST ${effectPath}`, { select: async signed => {
        const verify = reboot ? verifyMachineRepairBrokerOperationV1 : verifyMachineRepairBrokerCredentialMutationV1;
        expect(await verify({ signed, accountSigningPublicKey: signingKey })).toBe(true);
        expect(signed).toMatchObject({ request: { bindingId, homeId, accountId, machineId, installationId,
            ...(reboot ? { policy, occurrenceStartDate } : {}) } });
        return { body: effect };
    } });
    const confirmation = vi.fn(async () => {
        expect(homes.requestsFor(enrollmentPath)).toHaveLength(0);
        expect(homes.requestsFor(effectPath)).toHaveLength(0);
        return true;
    }).mockImplementationOnce(async () => false);
    const { execute } = createDefaultActionExecutor({ presentUserActionConfirmation: confirmation });
    const actionId = reboot ? MACHINE_REPAIR_BROKER_REBOOT_ACTION_ID_V1 : MACHINE_REPAIR_BROKER_WITHDRAW_ACTION_ID_V1;
    const input = reboot ? { machineId, installationId, policy, occurrenceStartDate } : { machineId, retryCleanup: true };
    const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, expectedAccountId: accountId } as const;

    expect(await execute(actionId, input, context)).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
    expect(confirmation).toHaveBeenCalledTimes(1);
    expect(homes.requestsFor(enrollmentPath)).toHaveLength(0);
    expect(await execute(actionId, input, context)).toEqual({ ok: true, result: effect });
    expect(confirmation).toHaveBeenCalledTimes(2);
    expect(await execute(actionId, input, { ...context, expectedAccountId: 'foreign-account' })).toMatchObject({ ok: false });
    expect(homes.requestsFor(enrollmentPath)).toHaveLength(1);
    expect(homes.requestsFor(effectPath)).toHaveLength(1);

    if (!reboot) {
        homes.answer(serverId, `GET ${enrollmentPath}`, { body: { kind: 'active', enrollment } });
        confirmation.mockResolvedValueOnce(true);
        expect(await execute(actionId, input, context)).toMatchObject({ ok: false, errorCode: 'repair_cleanup_not_pending' });
        expect(homes.requestsFor(effectPath)).toHaveLength(1);
    }
});
