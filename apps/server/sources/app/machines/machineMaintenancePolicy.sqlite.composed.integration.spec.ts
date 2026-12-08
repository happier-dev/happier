import { randomUUID } from 'node:crypto';
import {
    DEFAULT_MACHINE_MAINTENANCE_POLICY_V1,
    MachineMaintenanceFailureV1Schema,
    MachineMaintenanceGetResultV1Schema,
    MachineMaintenanceSetResultV1Schema,
} from '@happier-dev/protocol/machines/maintenanceWindowV1';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import {
    admitMachineMaintenanceForMachineInTx,
    eraseMachineMaintenancePoliciesForAccountInTx,
} from '@/app/machines/machineMaintenancePolicy';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'machine-maintenance-policy-' });
}, 120_000);

afterAll(async () => {
    await harness?.close();
});

it('persists maintenanceWindowV1 and standing grants on Machine, enforces access boundaries, and drives canonical occurrence admission', async () => {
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

        // 3. Read back persisted policy
        const readBack = await app.inject({
            method: 'POST',
            url: '/v1/machines/maintenance/get',
            headers: { 'x-test-user-id': owner.id },
            payload: { machineId },
        });
        expect(readBack.statusCode, readBack.body).toBe(200);
        expect(MachineMaintenanceGetResultV1Schema.parse(readBack.json()).policy).toEqual({
            v: 1,
            window: policyInput.window,
            grants: policyInput.grants,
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

        // 6. Server-side canonical admission helper evaluates persisted policy
        const insideOvernightMs = Date.parse('2026-12-07T01:15:00Z'); // Monday 01:15 UTC -> Sunday 2026-12-06 occurrence
        const admitted = await inTx(tx => admitMachineMaintenanceForMachineInTx(tx, {
            machineId,
            job: 'reboot',
            atMs: insideOvernightMs,
        }));
        expect(admitted).toMatchObject({
            ok: true,
            machineId,
            admission: {
                admitted: true,
                mode: 'automatic',
                occurrenceStartDate: '2026-12-06',
            },
        });

        const secondSameOccurrence = await inTx(tx => admitMachineMaintenanceForMachineInTx(tx, {
            machineId,
            job: 'reboot',
            atMs: insideOvernightMs,
            consumedOccurrenceStartDates: ['2026-12-06'],
        }));
        expect(secondSameOccurrence).toMatchObject({
            ok: true,
            admission: {
                admitted: false,
                mode: 'automatic',
                reason: 'occurrence_already_consumed',
                occurrenceStartDate: '2026-12-06',
            },
        });

        // 7. Account erasure helper clears persisted maintenance policies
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
