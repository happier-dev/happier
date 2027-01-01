import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { managedComputerNoticeAccountPrefix } from '@/app/activity/managedComputerNoticeEpisodes';
import { randomBytes, randomUUID } from 'node:crypto';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
    computeMachineRepairSetupReceiptDigestV1,
    ManagedRepairPublicKeyV1Schema,
} from '@happier-dev/protocol/machines/managed/repairCredentialV1';
import { MACHINE_REPAIR_ACTION_IDS_V1 } from '@happier-dev/protocol/machines/managed/repairActionIdsV1';
import { executeManagedRepairAction } from './managedRepairActions';
import { beginManagedRepairSetup, finishManagedRepairSetup, readManagedRepairCredentialsForMachines, runAdmittedManagedRepairSsh } from './managedRepairCustody';

const ssh = vi.hoisted(() => ({ command: vi.fn(), remote: vi.fn() }));
vi.mock('@happier-dev/cli-common/ssh', async importOriginal => ({
    ...await importOriginal<typeof import('@happier-dev/cli-common/ssh')>(),
    runOpenSshCommand: ssh.command,
    runOpenSshRemoteCommand: ssh.remote,
}));

import { setManagedServerEnrollmentInTx, managedServerEnrollmentKey } from '@/app/plans/accountPlanEntitlement';
import { claimManagedRepairOccurrenceInTx } from '@/app/machines/machineMaintenancePolicy';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'repair-custody-', initEncrypt: true });
}, 180_000);

afterAll(async () => {
    await harness?.close();
});

it('withdraws managed repair material and preserves the Machine when management is turned off', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const machineId = randomUUID();
    const installationId = randomUUID();
    await db.machine.create({ data: { id: machineId, accountId: owner.id, metadata: '{}', installationId } });
    const enrollment = managedServerEnrollmentKey(owner.id, machineId);
    await db.simpleCache.create({ data: { key: enrollment, value: 'alwaysOn' } });
    expect(db.machineRepairCredential, 'managed repair custody is migrated').toBeDefined();
    await db.machineRepairCredential.create({
        data: {
            machineId, homeId: 'fixture-home', setupId: randomUUID(), installationId,
            address: 'fixture.example', port: 22, repairPublicKey: 'fixture-public', sealedKey: 'fixture-ciphertext',
        },
    });

    const claim = { machineId, installationId, job: 'reboot', occurrenceStartDate: '2026-12-28' } as const;
    expect(await inTx(tx => claimManagedRepairOccurrenceInTx(tx, claim))).toEqual({ ok: true });

    expect(await inTx(tx => setManagedServerEnrollmentInTx(tx, owner.id, { machineIds: [machineId], enabled: false }))).toBeNull();

    expect(await db.machineRepairCredential.findUnique({ where: { machineId } })).toBeNull();
    expect(await db.simpleCache.findUnique({ where: { key: enrollment } })).toBeNull();
    expect(await db.machine.findUnique({ where: { id: machineId } })).not.toBeNull();
    expect(await inTx(tx => claimManagedRepairOccurrenceInTx(tx, claim))).toEqual({
        ok: false, error: 'occurrence_already_consumed',
    });
});

it('allows exactly one concurrent claim for each job and allows the next window', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const machineId = randomUUID();
    const installationId = randomUUID();
    await db.machine.create({ data: { id: machineId, accountId: owner.id, metadata: '{}', installationId } });
    const claim = { machineId, installationId, job: 'service', occurrenceStartDate: '2026-12-28' } as const;
    const takeClaim = () => inTx(tx => claimManagedRepairOccurrenceInTx(tx, claim));
    const results = await Promise.all([takeClaim(), takeClaim()]);
    expect(results).toContainEqual({ ok: true });
    expect(results).toContainEqual({ ok: false, error: 'occurrence_already_consumed' });
    expect(await inTx(tx => claimManagedRepairOccurrenceInTx(tx, { ...claim, job: 'reboot' }))).toEqual({ ok: true });
    expect(await inTx(tx => claimManagedRepairOccurrenceInTx(tx, { ...claim, occurrenceStartDate: '2026-12-29' }))).toEqual({ ok: true });
    expect(await takeClaim()).toEqual({ ok: false, error: 'occurrence_already_consumed' });
    expect(await inTx(tx => claimManagedRepairOccurrenceInTx(tx, { ...claim, installationId: randomUUID() }))).toEqual({
        ok: false, error: 'machine_unavailable',
    });
});

it.each(['plain', 'e2ee'] as const)('keeps %s repair keys sealed and refuses a late or stale install', async encryptionMode => {
    ssh.command.mockResolvedValue({ status: 0, stdout: '', stderr: '' });
    ssh.remote.mockClear();
    const owner = await db.account.create({ data: { encryptionMode, ...(encryptionMode === 'e2ee' ? createSignedAccountContentBinding() : { publicKey: randomUUID() }) } });
    const outsider = await db.account.create({ data: { publicKey: randomUUID() } });
    const machineId = randomUUID();
    const installationId = randomUUID();
    const keys = installationKeyPairFixture(randomBytes(32));
    await db.machine.create({ data: {
        id: machineId, accountId: owner.id, metadata: '{}', installationId,
        installationMlDsa65PublicKey: Uint8Array.from(keys.publicKey),
    } });
    const enrollment = managedServerEnrollmentKey(owner.id, machineId);
    await db.simpleCache.create({ data: { key: enrollment, value: 'alwaysOn' } });
    const input = {
        actorAccountId: owner.id, machineId, address: 'repair.example', port: 2222, signal: new AbortController().signal,
    };
    expect(await beginManagedRepairSetup({ ...input, actorAccountId: outsider.id })).toMatchObject({
        ok: false, error: 'machine_access_denied',
    });
    vi.stubEnv('HAPPIER_PLANS__CONFIG', 'cloud');
    try {
        expect(await beginManagedRepairSetup({ ...input, address: '127.0.0.1' }))
            .toMatchObject({ ok: false, error: 'target_invalid' });
        expect(ssh.remote).not.toHaveBeenCalled();
    } finally {
        vi.unstubAllEnvs();
    }
    const wrong = await beginManagedRepairSetup(input);
    if (!wrong.ok) throw new Error(wrong.error);
    const begun = await beginManagedRepairSetup({ ...input, address: '10.23.45.67' });
    if (begun.ok) expect(begun.setup.setupId).not.toBe(wrong.setup.setupId);
    if (!begun.ok) throw new Error(begun.error);
    expect(ManagedRepairPublicKeyV1Schema.safeParse(begun.setup.publicKey).success).toBe(true);
    expect(ManagedRepairPublicKeyV1Schema.safeParse(begun.setup.publicKey + '\n').success).toBe(false);
    expect(ManagedRepairPublicKeyV1Schema.safeParse('restrict ' + begun.setup.publicKey).success).toBe(false);
    const sealed = await db.machineRepairCredential.findUniqueOrThrow({ where: { machineId }, select: { sealedKey: true } });
    expect(Buffer.from(sealed.sealedKey, 'base64').includes('-----BEGIN OPENSSH PRIVATE KEY-----')).toBe(false);
    const sign = (binding: typeof begun.setup) => {
        const body = { ...binding, hostKey: begun.setup.publicKey };
        return { body, proof: signMachineInstallationProof({
            privateKey: keys.secretKey,
            payload: { version: 1, installationId: body.installationId, machineId, accountId: owner.id,
                machineRepairSetup: { requestBodyDigest: computeMachineRepairSetupReceiptDigestV1(body) } },
        }) };
    };
    expect(await finishManagedRepairSetup({ ...input, receipt: sign({ ...begun.setup, installationId: randomUUID() }) }))
        .toMatchObject({ ok: false, error: 'setup_stale' });
    expect(ssh.remote).not.toHaveBeenCalled();

    // Withdraw while the Home's pinned status command is already in flight.
    ssh.remote.mockImplementationOnce(async () => {
        await inTx(tx => setManagedServerEnrollmentInTx(tx, owner.id, { machineIds: [machineId], enabled: false }));
        return { status: 0, stdout: '', stderr: '' };
    });
    const receipt = sign(begun.setup);
    expect(await finishManagedRepairSetup({ ...input, receipt })).toMatchObject({ ok: false, error: 'setup_stale' });
    expect(ssh.remote).toHaveBeenCalledOnce();
    expect(ssh.remote).toHaveBeenCalledWith(expect.objectContaining({ target: 'happier-repair@10.23.45.67' }));
    expect(await executeManagedRepairAction(MACHINE_REPAIR_ACTION_IDS_V1.disable, input))
        .toEqual({ ok: true, value: { state: 'off', remove: { kind: 'remove' } } });
    expect(await db.machineRepairCredential.findUnique({ where: { machineId } })).toBeNull();

    await db.simpleCache.create({ data: { key: enrollment, value: 'alwaysOn' } });
    const next = await beginManagedRepairSetup(input);
    if (!next.ok) throw new Error(next.error);
    expect(next.setup.setupId).not.toBe(begun.setup.setupId);
    expect(await finishManagedRepairSetup({ ...input, receipt })).toMatchObject({ ok: false, error: 'setup_stale' });
    expect(ssh.remote).toHaveBeenCalledTimes(1);

    ssh.remote.mockResolvedValueOnce({ status: 0, stdout: '', stderr: '' });
    expect(await finishManagedRepairSetup({ ...input, receipt: sign(next.setup) })).toMatchObject({ ok: true });
    const [credential] = await readManagedRepairCredentialsForMachines([machineId]);
    expect(credential).toBeDefined();
    ssh.remote.mockResolvedValueOnce({ status: 40, stdout: 'BOOTED_AT=1700000000000\n', stderr: '' });
    expect(await runAdmittedManagedRepairSsh({ credential, command: 'restart', signal: input.signal }))
        .toEqual({ outcome: 'service_failed', bootedAt: 1700000000000 });
    ssh.remote.mockResolvedValueOnce({ status: 40, stdout: 'BOOTED_AT=0\n', stderr: '' });
    expect(await runAdmittedManagedRepairSsh({ credential, command: 'restart', signal: input.signal }))
        .toEqual({ outcome: 'uncertain' });
    ssh.remote.mockResolvedValueOnce({ status: 255, stdout: '', stderr: 'WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!' });
    expect(await runAdmittedManagedRepairSsh({ credential, command: 'restart', signal: input.signal }))
        .toEqual({ outcome: 'host_key_changed' });
    expect(await readManagedRepairCredentialsForMachines([machineId])).toEqual([]);
    const episodeCount = () => db.simpleCache.count({
        where: { key: { startsWith: managedComputerNoticeAccountPrefix(owner.id) } },
    });
    const noticeCount = () => db.artifact.count({ where: { accountId: owner.id } });
    expect(await episodeCount()).toBe(1);
    expect(await noticeCount()).toBe(1);
    ssh.remote.mockResolvedValueOnce({ status: 255, stdout: '', stderr: 'WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!' });
    expect(await runAdmittedManagedRepairSsh({ credential, command: 'restart', signal: input.signal }))
        .toEqual({ outcome: 'host_key_changed' });
    expect(await noticeCount()).toBe(1);
    const pair = await beginManagedRepairSetup(input);
    if (!pair.ok) throw new Error(pair.error);
    expect(pair.setup.setupId).not.toBe(next.setup.setupId);
    expect(pair.setup.publicKey === next.setup.publicKey).toBe(false);
    expect(await finishManagedRepairSetup({ ...input, receipt: sign(next.setup) }))
        .toMatchObject({ ok: false, error: 'setup_stale' });
    ssh.remote.mockResolvedValueOnce({ status: 0, stdout: '', stderr: '' });
    expect(await finishManagedRepairSetup({ ...input, receipt: sign(pair.setup) })).toMatchObject({ ok: true });
    const pairedCredentials = await readManagedRepairCredentialsForMachines([machineId]);
    expect(pairedCredentials).toHaveLength(1);
    expect(await episodeCount()).toBe(0);
    expect(await noticeCount()).toBe(1);
    ssh.remote.mockResolvedValueOnce({ status: 255, stdout: '', stderr: 'WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!' });
    expect(await runAdmittedManagedRepairSsh({ credential: pairedCredentials[0]!, command: 'restart', signal: input.signal }))
        .toEqual({ outcome: 'host_key_changed' });
    expect(await episodeCount()).toBe(1);
    expect(await noticeCount()).toBe(2);
    const rotated = await beginManagedRepairSetup(input);
    if (!rotated.ok) throw new Error(rotated.error);
    ssh.remote.mockResolvedValueOnce({ status: 0, stdout: '', stderr: '' });
    expect(await finishManagedRepairSetup({ ...input, receipt: sign(rotated.setup) })).toMatchObject({ ok: true });
    const [oldHomeCredential] = await readManagedRepairCredentialsForMachines([machineId]);
    ssh.remote.mockResolvedValueOnce({ status: 255, stdout: '',
        stderr: 'happier-repair@repair.example: Permission denied (publickey).' });
    expect(await runAdmittedManagedRepairSsh({ credential: oldHomeCredential, command: 'status', signal: input.signal }))
        .toEqual({ outcome: 'authentication_failed' });
    expect(await executeManagedRepairAction(MACHINE_REPAIR_ACTION_IDS_V1.get, input))
        .toEqual({ ok: true, value: { state: 'authentication_failed' } });
    expect(await executeManagedRepairAction(MACHINE_REPAIR_ACTION_IDS_V1.restart, input))
        .toEqual({ ok: false, error: 'authentication_failed' });
    expect(await readManagedRepairCredentialsForMachines([machineId])).toEqual([]);
    expect(await noticeCount()).toBe(2);
    const repairAgain = await beginManagedRepairSetup(input);
    if (!repairAgain.ok) throw new Error(repairAgain.error);
    ssh.remote.mockResolvedValueOnce({ status: 0, stdout: '', stderr: '' });
    expect(await finishManagedRepairSetup({ ...input, receipt: sign(repairAgain.setup) })).toMatchObject({ ok: true });
    expect(await executeManagedRepairAction(MACHINE_REPAIR_ACTION_IDS_V1.get, input))
        .toEqual({ ok: true, value: { state: 'ready' } });
});
