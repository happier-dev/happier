import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import { selectMachinePoolSessionComputerInTx, selectMachinePoolSessionComputersInTx } from './machinePoolSessionPlacement';

describe('Session Pool placement after requester and machine admission', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-session-pool-placement-', env: {
            HAPPIER_SQL_TELEMETRY: '1', HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
        } });
    });
    afterAll(async () => { await harness?.close(); });

    async function addActiveSession(accountId: string, machineId: string) {
        const id = randomUUID();
        await db.session.create({ data: { id, tag: id, accountId, metadata: '{}', active: true, runtimeMachineTarget: {
            homeId: `srv_${'c'.repeat(32)}`, accountId, sessionId: id, machineId, installationId: randomUUID(),
        } } });
    }

    it('uses the admitted Pool’s machine answer for a nonowner and gives a press the least-active fallback', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        const studio = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: '{}' } });
        const overflow = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: '{}' } });
        await addActiveSession(requester.id, studio.id);
        const baseline = {
            accountId: requester.id, requestKey: 'step-1', routing: 'least_busy' as const,
            computers: [{ machineId: studio.id, enabled: true, priorityTier: 0 },
                { machineId: overflow.id, enabled: true, priorityTier: 1 }],
            availableMachineIds: new Set([studio.id, overflow.id]),
            presets: [], existingOnly: true, pressPurpose: 'workflow' as const,
        };
        const looserPoolId = randomUUID();
        const stricterPoolId = randomUUID();
        // Stub only the capacity answers normally received from the eligible machines. This test
        // exercises placement and stored Session counts. Daemon sampling and admission run elsewhere.
        const looser = { ...baseline, poolId: looserPoolId, fullMachineIds: new Set([overflow.id]) };
        const stricter = { ...baseline, poolId: stricterPoolId, fullMachineIds: new Set([studio.id, overflow.id]) };
        const place = (request: typeof looser, startOrigin?: 'automatic' | 'press') =>
            inReadSnapshot(tx => selectMachinePoolSessionComputerInTx(tx, { ...request, startOrigin }));

        expect(await place(looser, 'automatic')).toMatchObject({ kind: 'resolved', machineId: studio.id });
        expect(await place(stricter, 'automatic')).toEqual({ kind: 'waiting_for_capacity', poolId: stricterPoolId, blockers: [
            { machineId: studio.id, reason: 'machine_busy' }, { machineId: overflow.id, reason: 'machine_busy' },
        ] });
        expect(await place({ ...looser, fullMachineIds: new Set([studio.id]) }))
            .toMatchObject({ kind: 'resolved', machineId: overflow.id, priorityTier: 1 });
        expect(await place(stricter)).toMatchObject({ kind: 'resolved', machineId: overflow.id, overfull: true });
    });

    it('waits on the rented member’s Session target and uses it once the Session leaves', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const rented = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: '{}' } });
        await addActiveSession(account.id, rented.id);
        const poolId = randomUUID();
        const place = () => inReadSnapshot(tx => selectMachinePoolSessionComputerInTx(tx, {
            accountId: account.id, poolId, requestKey: 'step-1', routing: 'fill_first',
            computers: [{ machineId: rented.id, enabled: true, priorityTier: 0, presetId: 'rental' }],
            availableMachineIds: new Set([rented.id]),
            presets: [{ presetId: 'rental', priorityTier: 0, sessionsPerMachine: 1, maximumMachines: 1 }],
            existingOnly: true, startOrigin: 'automatic',
        }));

        expect(await place()).toEqual({ kind: 'waiting_for_capacity', poolId, blockers: [
            { machineId: rented.id, reason: 'session_target_reached' },
        ] });
        await db.session.updateMany({ where: { accountId: account.id }, data: { active: false } });
        expect(await place()).toMatchObject({ kind: 'resolved', machineId: rented.id });
    });

    it('places 2 or 20 workers from one Session read and counts earlier targets against the next worker’s rental limit', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const first = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: '{}' } });
        const second = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: '{}' } });
        await addActiveSession(account.id, first.id);
        const poolId = randomUUID();
        const placement = {
            accountId: account.id, poolId, routing: 'fill_first' as const,
            computers: [{ machineId: first.id, enabled: true, priorityTier: 0, presetId: 'small' },
                { machineId: second.id, enabled: true, priorityTier: 0, presetId: 'large' }],
            availableMachineIds: new Set([first.id, second.id]),
            presets: [{ presetId: 'small', priorityTier: 0, sessionsPerMachine: 2, maximumMachines: 1 },
                { presetId: 'large', priorityTier: 0, sessionsPerMachine: 19, maximumMachines: 1 }],
            existingOnly: true, startOrigin: 'automatic' as const,
        };

        const place = async (count: number) => {
            let rows = 0;
            const stop = observeSqliteRequests({ after(request, result) {
                if (request.model === 'Session' && Array.isArray(result)) rows += result.length;
            } });
            try {
                const requestKeys = Array.from({ length: count }, (_, index) => `worker-${index}`);
                const { result, summary } = await captureSqlTelemetry(() => inReadSnapshot(tx =>
                    selectMachinePoolSessionComputersInTx(tx, { ...placement, requestKeys })));
                const reads = summary?.sqlFingerprints?.filter(({ verb }) => verb === 'SELECT')
                    .reduce((sum, { count: occurrences }) => sum + occurrences, 0);
                return { result, reads, rows };
            } finally { stop(); }
        };

        for (const count of [2, 20]) {
            const { result, reads, rows } = await place(count);
            expect.soft({ reads, rows }).toEqual({ reads: 1, rows: 1 });
            expect.soft(result).toHaveLength(count);
            expect.soft(result[0]).toMatchObject({ kind: 'resolved', machineId: first.id });
            expect.soft(result.slice(1)).toMatchObject(Array.from({ length: count - 1 }, () => ({
                kind: 'resolved', machineId: second.id,
            })));
        }
        const beyondRoom = await place(22);
        expect(beyondRoom.result).toHaveLength(21);
        expect(beyondRoom.result.at(-1)).toEqual({ kind: 'waiting_for_capacity', poolId, blockers: [
            { machineId: first.id, reason: 'session_target_reached' }, { machineId: second.id, reason: 'session_target_reached' },
        ] });
    });
});
