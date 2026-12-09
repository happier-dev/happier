import { randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { MachineRebootInputV1Schema } from '@happier-dev/protocol';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { computeMachineRepairSetupReceiptDigestV1 } from '@happier-dev/protocol/machines/managed/repairCredentialV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { registerMachineMaintenanceRoutes } from '@/app/api/routes/machines/registerMachineMaintenanceRoutes';
import { createSocketRoomDiscoveryHarness } from '@/app/api/testkit/socketHarness';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { setMachineMaintenancePolicyInTx } from '@/app/machines/machineMaintenancePolicy';
import {
    dispatchManagedServerRepairReboot,
} from '@/app/machines/managedServerRepairDispatch';
import {
    activateRepairCredentialInTx,
    eraseManagedServerRepairCredentialsInTx,
    openActiveRepairCredentialInTx,
    readOrCreateRepairPublicKeyInTx,
    revokeRepairCredentialInTx,
    rotateRepairCredentialInTx,
} from '@/app/machines/repairCredential';
import { repairSetupStatusForMachine } from '@/app/machines/repairCredentialState';
import { setManagedServerEnrollmentInTx } from '@/app/plans/accountPlanEntitlement';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'managed-server-repair-', initEncrypt: true });
}, 120_000);

afterAll(async () => {
    await harness?.close();
});

async function createEnrolledServer(options: Readonly<{
    accountId: string;
    address?: string;
    port?: number;
    hostKey?: string;
    activate?: boolean;
}>) {
    const machineId = randomUUID();
    const installationId = randomUUID();
    const installed = tweetnacl.sign.keyPair();
    await db.machine.create({
        data: {
            id: machineId,
            accountId: options.accountId,
            metadata: '{}',
            active: true,
            installationId,
            installationPublicKey: Buffer.from(installed.publicKey),
        },
    });
    const enrollmentFailure = await inTx(tx => setManagedServerEnrollmentInTx(tx, options.accountId, {
        machineIds: [machineId],
        enabled: true,
    }));
    expect(enrollmentFailure).toBeNull();
    const publicKey = await inTx(tx => readOrCreateRepairPublicKeyInTx(tx, machineId));
    expect(publicKey).toMatch(/^ssh-ed25519 /u);

    const address = options.address ?? 'repair.example.test';
    const port = options.port ?? 2202;
    const hostKey = options.hostKey ?? 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXmQhNPw7NtvqN7BA5pjk3OmlG6GgD2uXfMWLNa7z5h';

    const buildReceipt = (key: string) => {
        const body = { machineId, installationId, publicKey: key, address, port, hostKey };
        const proof = signMachineInstallationProof({
            privateKey: installed.secretKey,
            payload: {
                version: 1,
                machineId,
                installationId,
                accountId: options.accountId,
                machineRepairSetup: { requestBodyDigest: computeMachineRepairSetupReceiptDigestV1(body) },
            },
        });
        return { ...body, proof };
    };

    if (options.activate !== false) {
        const activated = await inTx(tx => activateRepairCredentialInTx(tx, options.accountId, buildReceipt(publicKey!)));
        expect(activated).toBe('activated');
    }

    return { machineId, installationId, publicKey: publicKey!, address, port, hostKey, buildReceipt };
}

it('rotates, revokes, and erases MachineRepairCredential rows on Account delete while enforcing ownership', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const bystander = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const homeOwner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', homeRole: 'owner' } });
    expect(homeOwner.id).toBeTruthy();

    const server = await createEnrolledServer({ accountId: owner.id });
    const bystanderServer = await createEnrolledServer({ accountId: bystander.id });

    // Cross-account rotation and revocation are refused and leave owner's credential intact.
    const crossRotate = await inTx(tx => rotateRepairCredentialInTx(tx, bystander.id, server.machineId));
    expect(crossRotate).toEqual({ ok: false, error: 'machine_unavailable' });
    const crossRevoke = await inTx(tx => revokeRepairCredentialInTx(tx, bystander.id, server.machineId));
    expect(crossRevoke).toEqual({ ok: false, error: 'machine_unavailable' });
    expect(await db.machineRepairCredential.findUnique({ where: { machineId: server.machineId } })).not.toBeNull();

    // Rotation replaces the key and clears activation until a new signed receipt arrives.
    const rotated = await inTx(tx => rotateRepairCredentialInTx(tx, owner.id, server.machineId));
    expect(rotated).toEqual({ ok: true, publicKey: expect.stringMatching(/^ssh-ed25519 /u) });
    if (!rotated.ok) throw new Error('Expected rotation to succeed');
    expect(rotated.publicKey).not.toBe(server.publicKey);

    const afterRotateRow = await db.machineRepairCredential.findUniqueOrThrow({ where: { machineId: server.machineId } });
    expect(repairSetupStatusForMachine(afterRotateRow, server.installationId)).toBe('needs_setup');
    expect(afterRotateRow.activatedAt).toBeNull();
    expect(afterRotateRow.address).toBeNull();
    expect(afterRotateRow.hostKey).toBeNull();

    // Old public key receipt is refused; fresh receipt for rotated key activates it.
    expect(await inTx(tx => activateRepairCredentialInTx(tx, owner.id, server.buildReceipt(server.publicKey)))).toBe('refused');
    expect(await inTx(tx => activateRepairCredentialInTx(tx, owner.id, server.buildReceipt(rotated.publicKey)))).toBe('activated');
    const opened = await inTx(tx => openActiveRepairCredentialInTx(tx, { accountId: owner.id, machineId: server.machineId }));
    expect(opened).toMatchObject({
        ok: true,
        address: server.address,
        port: server.port,
        trustedHostKey: `[${server.address}]:${server.port} ${server.hostKey}`,
        privateKey: expect.stringContaining('OPENSSH PRIVATE KEY'),
    });

    // Explicit revocation deletes the credential and is idempotent.
    expect(await inTx(tx => revokeRepairCredentialInTx(tx, owner.id, server.machineId))).toEqual({ ok: true, revoked: true });
    expect(await db.machineRepairCredential.findUnique({ where: { machineId: server.machineId } })).toBeNull();
    expect(await inTx(tx => revokeRepairCredentialInTx(tx, owner.id, server.machineId))).toEqual({ ok: true, revoked: false });

    // Recreate and activate a repair credential, then erase the Account via deleteAccountForErasure.
    const secondServer = await createEnrolledServer({ accountId: owner.id });
    expect(await db.machineRepairCredential.count({ where: { machineId: secondServer.machineId } })).toBe(1);

    const erased = await deleteAccountForErasure({ accountId: owner.id });
    expect(erased).toEqual({ status: 'deleted' });
    expect(await db.machineRepairCredential.count({ where: { machineId: secondServer.machineId } })).toBe(0);
    // Bystander's repair credential is untouched.
    expect(await db.machineRepairCredential.count({ where: { machineId: bystanderServer.machineId } })).toBe(1);

    // Direct helper also erases bystander's rows cleanly.
    const erasedCount = await inTx(tx => eraseManagedServerRepairCredentialsInTx(tx, bystander.id));
    expect(erasedCount).toBe(1);
    expect(await db.machineRepairCredential.count({ where: { machineId: bystanderServer.machineId } })).toBe(0);
});

it('dispatches live-daemon reboot drain, falls back to pinned SSH only on proven disconnect, enforces window consumption and canControlPower', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const server = await createEnrolledServer({ accountId: owner.id });
    const inWindowMs = Date.parse('2026-12-07T01:15:00Z'); // Monday 01:15 UTC -> Sunday 2026-12-06 overnight occurrence
    const outsideWindowMs = Date.parse('2026-12-07T12:00:00Z');

    // Default policy is 'ask' -> refused with approval_required before touching daemon or SSH.
    const liveSpy = vi.fn(async () => ({ ok: true as const }));
    const sshSpy = vi.fn(async () => ({ kind: 'dispatched' as const }));
    const askResult = await dispatchManagedServerRepairReboot({
        accountId: owner.id,
        machineId: server.machineId,
        atMs: inWindowMs,
        readDaemonPresence: async () => 'connected',
        dispatchLiveDaemonReboot: liveSpy,
        runRepairSshReboot: sshSpy,
    });
    expect(askResult).toEqual({
        ok: false,
        error: 'maintenance_not_admitted',
        admission: { admitted: false, mode: 'ask', reason: 'approval_required' },
    });
    expect(liveSpy).not.toHaveBeenCalled();
    expect(sshSpy).not.toHaveBeenCalled();

    // Configure automatic overnight Sunday window (23:00-02:00 UTC).
    const policySet = await inTx(tx => setMachineMaintenancePolicyInTx(tx, {
        actorAccountId: owner.id,
        machineId: server.machineId,
        window: {
            v: 1,
            schedule: {
                kind: 'weekly',
                daysOfWeek: ['sun'],
                startTime: '23:00',
                endTime: '02:00',
                timeZone: 'UTC',
            },
        },
        grants: { reboot: 'automatic', osUpdates: 'ask', happierUpdates: 'off' },
    }));
    expect(policySet.ok).toBe(true);

    // Outside window is refused.
    const outsideResult = await dispatchManagedServerRepairReboot({
        accountId: owner.id,
        machineId: server.machineId,
        atMs: outsideWindowMs,
        readDaemonPresence: async () => 'disconnected',
        dispatchLiveDaemonReboot: liveSpy,
        runRepairSshReboot: sshSpy,
    });
    expect(outsideResult).toMatchObject({
        ok: false,
        error: 'maintenance_not_admitted',
        admission: { admitted: false, reason: 'outside_window' },
    });

    // Requesting provider power control without a power-capable binding returns typed canControlPower refusal.
    const noPower = await dispatchManagedServerRepairReboot({
        accountId: owner.id,
        machineId: server.machineId,
        atMs: inWindowMs,
        requirePowerControl: true,
        readDaemonPresence: async () => 'disconnected',
        dispatchLiveDaemonReboot: liveSpy,
        runRepairSshReboot: sshSpy,
    });
    expect(noPower).toEqual({
        ok: false,
        error: 'power_control_unavailable',
        canControlPower: false,
    });

    // Discovery uncertainty ('unknown') fails closed and NEVER invokes SSH fallback.
    const unknownPresence = await dispatchManagedServerRepairReboot({
        accountId: owner.id,
        machineId: server.machineId,
        atMs: inWindowMs,
        readDaemonPresence: async () => 'unknown',
        dispatchLiveDaemonReboot: liveSpy,
        runRepairSshReboot: sshSpy,
    });
    expect(unknownPresence).toEqual({ ok: false, error: 'daemon_presence_unknown' });
    expect(sshSpy).not.toHaveBeenCalled();

    // Live daemon uses existing machines.reboot drain path and consumes the 2026-12-06 occurrence.
    const liveResult = await dispatchManagedServerRepairReboot({
        accountId: owner.id,
        machineId: server.machineId,
        atMs: inWindowMs,
        readDaemonPresence: async () => 'connected',
        dispatchLiveDaemonReboot: liveSpy,
        runRepairSshReboot: sshSpy,
    });
    expect(liveResult).toEqual({
        ok: true,
        path: 'daemon_reboot',
        occurrenceStartDate: '2026-12-06',
    });
    expect(liveSpy).toHaveBeenCalledTimes(1);
    expect(sshSpy).not.toHaveBeenCalled();

    // Second dispatch in the same occurrence is refused as occurrence_already_consumed.
    const duplicateResult = await dispatchManagedServerRepairReboot({
        accountId: owner.id,
        machineId: server.machineId,
        atMs: inWindowMs,
        readDaemonPresence: async () => 'disconnected',
        dispatchLiveDaemonReboot: liveSpy,
        runRepairSshReboot: sshSpy,
    });
    expect(duplicateResult).toMatchObject({
        ok: false,
        error: 'maintenance_not_admitted',
        admission: {
            admitted: false,
            reason: 'occurrence_already_consumed',
            occurrenceStartDate: '2026-12-06',
        },
    });

    // Next week's occurrence (Sunday 2026-12-13, checked Monday 2026-12-14T01:00Z):
    // 1) Changed host key on proven-disconnected SSH fallback preserves ssh_host_key_changed and does NOT consume occurrence.
    const nextWeekMs = Date.parse('2026-12-14T01:00:00Z');
    sshSpy.mockRejectedValueOnce(Object.assign(new Error('SSH host key changed'), { code: 'ssh_host_key_changed' }));
    const changedHostKey = await dispatchManagedServerRepairReboot({
        accountId: owner.id,
        machineId: server.machineId,
        atMs: nextWeekMs,
        readDaemonPresence: async () => 'disconnected',
        dispatchLiveDaemonReboot: liveSpy,
        runRepairSshReboot: sshSpy,
    });
    expect(changedHostKey).toEqual({ ok: false, error: 'ssh_host_key_changed' });
    expect(sshSpy).toHaveBeenCalledWith(expect.objectContaining({
        address: server.address,
        port: server.port,
        trustedHostKey: `[${server.address}]:${server.port} ${server.hostKey}`,
        privateKey: expect.stringContaining('OPENSSH PRIVATE KEY'),
    }));

    // 2) Subsequent SSH dispatch in the same occurrence succeeds and preserves repair_key_cleanup_failed beside accepted reboot.
    sshSpy.mockResolvedValueOnce({ kind: 'dispatched', cleanupFailure: 'repair_key_cleanup_failed' });
    const sshAccepted = await dispatchManagedServerRepairReboot({
        accountId: owner.id,
        machineId: server.machineId,
        atMs: nextWeekMs,
        readDaemonPresence: async () => 'disconnected',
        dispatchLiveDaemonReboot: liveSpy,
        runRepairSshReboot: sshSpy,
    });
    expect(sshAccepted).toEqual({
        ok: true,
        path: 'ssh_repair',
        occurrenceStartDate: '2026-12-13',
        cleanupFailure: 'repair_key_cleanup_failed',
    });

    // 3) Now 2026-12-13 is consumed.
    const afterSshDuplicate = await dispatchManagedServerRepairReboot({
        accountId: owner.id,
        machineId: server.machineId,
        atMs: nextWeekMs,
        readDaemonPresence: async () => 'disconnected',
        dispatchLiveDaemonReboot: liveSpy,
        runRepairSshReboot: sshSpy,
    });
    expect(afterSshDuplicate).toMatchObject({
        ok: false,
        error: 'maintenance_not_admitted',
        admission: {
            admitted: false,
            reason: 'occurrence_already_consumed',
            occurrenceStartDate: '2026-12-13',
        },
    });
});

it('wires POST /v1/machines/:id/repair/reboot through dispatchManagedServerRepairReboot for live daemon drain and pinned SSH fallback', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const outsider = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const server = await createEnrolledServer({ accountId: owner.id });

    const setPolicy = await inTx(tx => setMachineMaintenancePolicyInTx(tx, {
        actorAccountId: owner.id,
        machineId: server.machineId,
        window: {
            v: 1,
            schedule: {
                kind: 'daily',
                startTime: '00:00',
                endTime: '23:59',
                timeZone: 'UTC',
            },
        },
        grants: {
            reboot: 'automatic',
            osUpdates: 'ask',
            happierUpdates: 'off',
        },
    }));
    expect(setPolicy.ok).toBe(true);

    let daemonPresenceMode: 'connected' | 'disconnected' | 'method-absent' | 'unknown' = 'connected';
    const acceptedRebootReply = {
        kind: 'accepted' as const,
        operation: { operationId: 'op_reboot_1' },
        bootedAt: 1_765_000_000_000,
    };
    const forwardRpcSpy = vi.fn(async (_input: unknown): Promise<{ ok: true; result: unknown }> => ({
        ok: true as const,
        result: acceptedRebootReply,
    }));
    const sshSpy = vi.fn(async () => ({ kind: 'dispatched' as const }));
    const daemonSocket = {
        id: 'sock-1',
        data: {
            clientType: 'machine-scoped',
            machineId: server.machineId,
            rpcMethods: [`${server.machineId}:${RPC_METHODS.MACHINES_REBOOT}`],
        },
    };
    const daemonSocketWithoutReboot = {
        id: 'sock-2',
        data: {
            clientType: 'machine-scoped',
            machineId: server.machineId,
            rpcRegisteredMethods: [],
        },
    };
    const fakeIo = createSocketRoomDiscoveryHarness(async (room) => {
        if (daemonPresenceMode === 'unknown') throw new Error('presence_census_unavailable');
        if (daemonPresenceMode === 'method-absent') {
            return room.startsWith('machine:') ? [daemonSocketWithoutReboot] : [];
        }
        return daemonPresenceMode === 'connected' ? [daemonSocket] : [];
    });

    const expectedServerId = await getOrCreateServerIdentityId(process.env);

    await withAuthenticatedTestApp(app => {
        app.decorate('machineDaemonPresence', fakeIo as unknown as typeof app.machineDaemonPresence);
        app.decorate('forwardRpcForUser', forwardRpcSpy as unknown as typeof app.forwardRpcForUser);
        registerMachineMaintenanceRoutes(app, { runRepairSshReboot: sshSpy });
    }, async app => {
        // Outsider is refused with repair_not_enrolled (403)
        const crossRes = await app.inject({
            method: 'POST',
            url: `/v1/machines/${server.machineId}/repair/reboot`,
            headers: { 'x-test-user-id': outsider.id },
            payload: {},
        });
        expect(crossRes.statusCode, crossRes.body).toBe(403);
        expect(crossRes.json()).toEqual({ ok: false, error: 'repair_not_enrolled' });

        // requirePowerControl without provider power binding -> 409 power_control_unavailable
        const noPowerRes = await app.inject({
            method: 'POST',
            url: `/v1/machines/${server.machineId}/repair/reboot`,
            headers: { 'x-test-user-id': owner.id },
            payload: { requirePowerControl: true },
        });
        expect(noPowerRes.statusCode, noPowerRes.body).toBe(409);
        expect(noPowerRes.json()).toEqual({ ok: false, error: 'power_control_unavailable', canControlPower: false });

        // Connected daemon without machines.reboot method -> 409 daemon_reboot_unsupported (occurrence NOT consumed)
        daemonPresenceMode = 'method-absent';
        const unsupportedRes = await app.inject({
            method: 'POST',
            url: `/v1/machines/${server.machineId}/repair/reboot`,
            headers: { 'x-test-user-id': owner.id },
            payload: {},
        });
        expect(unsupportedRes.statusCode, unsupportedRes.body).toBe(409);
        expect(unsupportedRes.json()).toEqual({ ok: false, error: 'daemon_reboot_unsupported' });

        // Uncertain daemon presence -> 503 daemon_presence_unknown (occurrence NOT consumed)
        daemonPresenceMode = 'unknown';
        const unknownRes = await app.inject({
            method: 'POST',
            url: `/v1/machines/${server.machineId}/repair/reboot`,
            headers: { 'x-test-user-id': owner.id },
            payload: {},
        });
        expect(unknownRes.statusCode, unknownRes.body).toBe(503);
        expect(unknownRes.json()).toEqual({ ok: false, error: 'daemon_presence_unknown' });
        daemonPresenceMode = 'connected';

        // Typed daemon MachineRebootResultV1 refusals pass through as 409 daemon_reboot_refused and do NOT consume the occurrence
        for (const replyPayload of [
            { kind: 'blocked', reasons: ['session'] },
            { kind: 'failed', reasonCode: 'not_preauthorized' },
            { kind: 'unavailable', reason: 'daemon_draining' },
        ] as const) {
            forwardRpcSpy.mockResolvedValueOnce({ ok: true as const, result: replyPayload });
            const refusedRes = await app.inject({
                method: 'POST',
                url: `/v1/machines/${server.machineId}/repair/reboot`,
                headers: { 'x-test-user-id': owner.id },
                payload: {},
            });
            expect(refusedRes.statusCode, refusedRes.body).toBe(409);
            expect(refusedRes.json()).toEqual({
                ok: false,
                error: 'daemon_reboot_refused',
                refusal: replyPayload,
            });
        }

        // Malformed daemon replies or RPC transport failures remain 502 daemon_reboot_failed and do NOT consume the occurrence
        forwardRpcSpy.mockResolvedValueOnce({ ok: true as const, result: { accepted: true } });
        const malformedRes = await app.inject({
            method: 'POST',
            url: `/v1/machines/${server.machineId}/repair/reboot`,
            headers: { 'x-test-user-id': owner.id },
            payload: {},
        });
        expect(malformedRes.statusCode, malformedRes.body).toBe(502);
        expect(malformedRes.json()).toEqual({
            ok: false,
            error: 'daemon_reboot_failed',
            cause: 'invalid_reboot_result',
        });

        forwardRpcSpy.mockResolvedValueOnce({ ok: false, error: 'rpc_timeout' } as unknown as { ok: true; result: unknown });
        const transportFailRes = await app.inject({
            method: 'POST',
            url: `/v1/machines/${server.machineId}/repair/reboot`,
            headers: { 'x-test-user-id': owner.id },
            payload: {},
        });
        expect(transportFailRes.statusCode, transportFailRes.body).toBe(502);
        expect(transportFailRes.json()).toEqual({
            ok: false,
            error: 'daemon_reboot_failed',
            cause: 'rpc_timeout',
        });

        // Subsequent accepted reboot in the same occurrence still succeeds and sends valid MachineRebootInputV1Schema payload
        const liveRes = await app.inject({
            method: 'POST',
            url: `/v1/machines/${server.machineId}/repair/reboot`,
            headers: { 'x-test-user-id': owner.id },
            payload: {},
        });
        expect(liveRes.statusCode, liveRes.body).toBe(200);
        expect(liveRes.json()).toMatchObject({ ok: true, path: 'daemon_reboot', occurrenceStartDate: expect.any(String) });
        const lastCall = forwardRpcSpy.mock.calls.at(-1)?.[0] as { userId: string; method: string; params: unknown };
        expect(lastCall.userId).toBe(owner.id);
        expect(lastCall.method).toBe(`${server.machineId}:${RPC_METHODS.MACHINES_REBOOT}`);
        expect(MachineRebootInputV1Schema.parse(lastCall.params)).toEqual({
            serverId: expectedServerId,
            machineId: server.machineId,
            expectedInstallationId: server.installationId,
        });
        expect(sshSpy).not.toHaveBeenCalled();

        // Duplicate request in the same occurrence -> 409 occurrence_already_consumed
        const dupRes = await app.inject({
            method: 'POST',
            url: `/v1/machines/${server.machineId}/repair/reboot`,
            headers: { 'x-test-user-id': owner.id },
            payload: {},
        });
        expect(dupRes.statusCode, dupRes.body).toBe(409);
        expect(dupRes.json()).toMatchObject({
            ok: false,
            error: 'maintenance_not_admitted',
            admission: { admitted: false, reason: 'occurrence_already_consumed' },
        });

        // Disconnected daemon on a second enrolled server -> falls back to pinned SSH repair reboot
        const sshServer = await createEnrolledServer({ accountId: owner.id });
        const setSshPolicy = await inTx(tx => setMachineMaintenancePolicyInTx(tx, {
            actorAccountId: owner.id,
            machineId: sshServer.machineId,
            window: {
                v: 1,
                schedule: { kind: 'daily', startTime: '00:00', endTime: '23:59', timeZone: 'UTC' },
            },
            grants: { reboot: 'automatic', osUpdates: 'ask', happierUpdates: 'off' },
        }));
        expect(setSshPolicy.ok).toBe(true);
        daemonPresenceMode = 'disconnected';
        const sshRes = await app.inject({
            method: 'POST',
            url: `/v1/machines/${sshServer.machineId}/repair/reboot`,
            headers: { 'x-test-user-id': owner.id },
            payload: {},
        });
        expect(sshRes.statusCode, sshRes.body).toBe(200);
        expect(sshRes.json()).toMatchObject({ ok: true, path: 'ssh_repair', occurrenceStartDate: expect.any(String) });
        expect(sshSpy).toHaveBeenCalledTimes(1);
    });
});
