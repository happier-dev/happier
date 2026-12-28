import { randomUUID } from 'node:crypto';
import {
    DEFAULT_MACHINE_MAINTENANCE_POLICY_V1,
    MachineMaintenanceFailureV1Schema,
    MachineMaintenanceGetResultV1Schema,
    MachineMaintenanceSetResultV1Schema,
} from '@happier-dev/protocol/machines/maintenanceWindowV1';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { createAuthenticatedTestApp, withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { eraseMachineMaintenancePoliciesForAccountInTx } from '@/app/machines/machineMaintenancePolicy';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'machine-maintenance-policy-', initAuth: true });
}, 120_000);

afterAll(async () => {
    await harness?.close();
});

it('persists maintenanceWindowV1 and standing grants on Machine, enforces access boundaries, and tells the Machine about a change', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const outsider = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const machineId = randomUUID();
    const revokedMachineId = randomUUID();

    await db.machine.createMany({
        data: [
            { id: machineId, accountId: owner.id, metadata: '{}', active: true },
            { id: revokedMachineId, accountId: owner.id, metadata: '{}', active: false, revokedAt: new Date() },
        ],
    });

    await withAuthenticatedTestApp(app => {
        machinesRoutes(app);
    }, async app => {
        // 1. Fresh machine reads default policy
        const initialGet = await app.inject({
            method: 'POST',
            url: '/v1/machines/maintenance/get',
            headers: { 'x-test-user-id': owner.id },
            payload: { machineId },
        });
        expect(initialGet.statusCode, initialGet.body).toBe(200);
        expect(MachineMaintenanceGetResultV1Schema.parse(initialGet.json())).toEqual({
            ok: true,
            machineId,
            policy: DEFAULT_MACHINE_MAINTENANCE_POLICY_V1,
        });

        // 2. Owner sets overnight weekly window + standing grants
        const policyInput = {
            machineId,
            window: {
                v: 1 as const,
                schedule: {
                    kind: 'weekly' as const,
                    daysOfWeek: ['sun' as const],
                    startTime: '23:00',
                    endTime: '02:00',
                    timeZone: 'UTC',
                },
            },
            grants: {
                reboot: 'automatic' as const,
                osUpdates: 'ask' as const,
                happierUpdates: 'off' as const,
            },
        };
        const setRes = await app.inject({
            method: 'POST',
            url: '/v1/machines/maintenance/set',
            headers: { 'x-test-user-id': owner.id },
            payload: policyInput,
        });
        expect(setRes.statusCode, setRes.body).toBe(200);
        expect(MachineMaintenanceSetResultV1Schema.parse(setRes.json())).toEqual({
            ok: true,
            machineId,
            policy: {
                v: 1,
                window: policyInput.window,
                grants: policyInput.grants,
            },
        });

        // The Machine's daemon carries the policy out, so its own change row moves.
        expect(await db.accountChange.findFirst({ where: { accountId: owner.id, kind: 'machine', entityId: machineId } }))
            .not.toBeNull();

        // 3. Read back persisted policy.
        const readPolicy = async () => {
            const response = await app.inject({
                method: 'POST', url: '/v1/machines/maintenance/get',
                headers: { 'x-test-user-id': owner.id }, payload: { machineId },
            });
            expect(response.statusCode, response.body).toBe(200);
            return MachineMaintenanceGetResultV1Schema.parse(response.json()).policy;
        };
        expect(await readPolicy()).toEqual({ v: 1, window: policyInput.window, grants: policyInput.grants });

        // Both editors opened the policy above. Each sends only the field its person edited.
        const save = async (edit: object) => {
            const response = await app.inject({
                method: 'POST', url: '/v1/machines/maintenance/set',
                headers: { 'x-test-user-id': owner.id }, payload: { machineId, ...edit },
            });
            expect(response.statusCode, response.body).toBe(200);
            return MachineMaintenanceSetResultV1Schema.parse(response.json()).policy;
        };
        await save({ grants: { reboot: 'ask' } });
        await save({ grants: { osUpdates: 'automatic' } });
        expect(await readPolicy()).toEqual({
            v: 1, window: policyInput.window,
            grants: { reboot: 'ask', osUpdates: 'automatic', happierUpdates: 'off' },
        });
        expect(await save({ window: null })).toEqual({
            v: 1, window: null, grants: { reboot: 'ask', osUpdates: 'automatic', happierUpdates: 'off' },
        });
        expect(await save({ grants: { osUpdates: 'off' } })).toEqual({
            v: 1, window: null, grants: { reboot: 'ask', osUpdates: 'off', happierUpdates: 'off' },
        });
        expect(await save({ window: policyInput.window, grants: policyInput.grants })).toEqual({
            v: 1, window: policyInput.window, grants: policyInput.grants,
        });

        // 4. Cross-person refusal for outsider on both get and set
        const outsiderGet = await app.inject({
            method: 'POST',
            url: '/v1/machines/maintenance/get',
            headers: { 'x-test-user-id': outsider.id },
            payload: { machineId },
        });
        expect(outsiderGet.statusCode).toBe(403);
        expect(MachineMaintenanceFailureV1Schema.parse(outsiderGet.json())).toEqual({
            ok: false,
            error: 'machine_access_denied',
        });

        const outsiderSet = await app.inject({
            method: 'POST',
            url: '/v1/machines/maintenance/set',
            headers: { 'x-test-user-id': outsider.id },
            payload: policyInput,
        });
        expect(outsiderSet.statusCode).toBe(403);
        expect(MachineMaintenanceFailureV1Schema.parse(outsiderSet.json())).toEqual({
            ok: false,
            error: 'machine_access_denied',
        });

        // 5. Revoked or missing machine returns typed 404 machine_unavailable
        const revokedGet = await app.inject({
            method: 'POST',
            url: '/v1/machines/maintenance/get',
            headers: { 'x-test-user-id': owner.id },
            payload: { machineId: revokedMachineId },
        });
        expect(revokedGet.statusCode).toBe(404);
        expect(MachineMaintenanceFailureV1Schema.parse(revokedGet.json())).toEqual({
            ok: false,
            error: 'machine_unavailable',
        });

        // 6. Account erasure helper clears persisted maintenance policies
        await inTx(tx => eraseMachineMaintenancePoliciesForAccountInTx(tx, owner.id));
        const afterErase = await app.inject({
            method: 'POST',
            url: '/v1/machines/maintenance/get',
            headers: { 'x-test-user-id': owner.id },
            payload: { machineId },
        });
        expect(afterErase.statusCode).toBe(200);
        expect(MachineMaintenanceGetResultV1Schema.parse(afterErase.json()).policy).toEqual(
            DEFAULT_MACHINE_MAINTENANCE_POLICY_V1,
        );
    });
});

it('lets a Restricted computer read its own maintenance choices, and neither change them nor read another computer', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const signIn = await db.accountSignIn.create({ data: { accountId: owner.id, kind: 'terminal' } });
    const [machineId, otherMachineId, installationId] = [randomUUID(), randomUUID(), randomUUID()];
    const chosen = { v: 1 as const, window: { v: 1 as const, schedule: { kind: 'weekly' as const, daysOfWeek: ['sun' as const],
        startTime: '23:00', endTime: '02:00', timeZone: 'UTC' } },
    grants: { reboot: 'automatic' as const, osUpdates: 'automatic' as const, happierUpdates: 'off' as const } };
    await db.machine.createMany({ data: [
        { id: machineId, accountId: owner.id, signInId: signIn.id, installationId, accessClass: 'restricted', metadata: '{}',
            active: true, maintenancePolicyV1: chosen },
        { id: otherMachineId, accountId: owner.id, metadata: '{}', active: true, maintenancePolicyV1: chosen },
    ] });
    const authorization = `Bearer ${await auth.createToken(owner.id, {
        restrictedMachine: { v: 1, homeId: await getOrCreateServerIdentityId(), machineId, installationId },
    }, { kind: 'restricted_machine', authority: 'account_automation', signIn: { existing: signIn.id } })}`;
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    try {
        machinesRoutes(app);
        await app.ready();
        const ask = (operation: 'get' | 'set', payload: object) => app.inject({ method: 'POST',
            url: `/v1/machines/maintenance/${operation}`, headers: { authorization }, payload });
        const own = await ask('get', { machineId });
        expect(own.statusCode, own.body).toBe(200);
        expect(MachineMaintenanceGetResultV1Schema.parse(own.json()).policy).toEqual(chosen);
        expect((await ask('get', { machineId: otherMachineId })).statusCode).toBe(403);
        expect((await ask('set', { machineId, window: null, grants: chosen.grants })).statusCode).toBe(403);
    } finally {
        await app.close();
    }
});
