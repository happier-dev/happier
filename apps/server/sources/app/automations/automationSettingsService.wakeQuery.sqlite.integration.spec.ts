import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { eventRouter } from '@/app/events/eventRouter';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import { updateAutomationSettings } from './automationSettingsService';

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe('automationSettingsService wake query SQL cost contract (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;
    let ioTo: ReturnType<typeof vi.fn>;
    let emit: ReturnType<typeof vi.fn>;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-automation-settings-wake-cost-',
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);

    afterEach(async () => {
        eventRouter.clearIo();
        await db.accountChange.deleteMany();
        await db.automationAssignment.deleteMany();
        await db.automation.deleteMany();
        await db.machine.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('fetches exactly one representative AutomationAssignment per distinct machineId in a single SQL query instead of transferring all A*M rows', async () => {
        ioTo = vi.fn();
        emit = vi.fn();
        ioTo.mockReturnValue({ emit });
        eventRouter.setIo({ to: ioTo } as never);

        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', seq: 0 },
            select: { id: true },
        });
        const machineIds = ['machine-a', 'machine-b', 'machine-c'];
        await db.machine.createMany({
            data: machineIds.map((id) => ({ id, accountId: account.id, metadata: '{}' })),
        });

        const automationCount = 60;
        const automationIds: string[] = [];
        for (let i = 0; i < automationCount; i += 1) {
            const id = `auto-${String(i).padStart(3, '0')}`;
            automationIds.push(id);
        }
        await db.automation.createMany({
            data: automationIds.map((id) => ({
                id,
                accountId: account.id,
                name: `Automation ${id}`,
                enabled: true,
                templateCiphertext: '{}',
                templateVersion: 1,
            })),
        });
        await db.automationAssignment.createMany({
            data: automationIds.flatMap((automationId) =>
                machineIds.map((machineId) => ({
                    automationId,
                    machineId,
                    enabled: true,
                })),
            ),
        });

        const measured = await captureSqlTelemetry(() =>
            updateAutomationSettings({
                accountId: account.id,
                settings: { maxActiveRunsPerMachine: 6, runRetention: 'keepForever' },
            }),
        );

        expect(measured.result).toEqual({ maxActiveRunsPerMachine: 6, runRetention: 'keepForever' });

        // Exactly 1 wake event per distinct machine, each carrying the lowest automationId ('auto-000')
        const assignmentUpdates = emit.mock.calls
            .filter((call) => call[0] === 'update')
            .map((call) => call[1] as { body: { t: string; machineId?: string; automationId?: string; reconcile?: string } })
            .filter((payload) => payload.body.t === 'automation-assignment-updated');
        expect(assignmentUpdates).toHaveLength(3);
        expect(assignmentUpdates.map((p) => p.body.machineId).sort()).toEqual(machineIds);
        for (const payload of assignmentUpdates) {
            expect(payload.body.automationId).toBe('auto-000');
        }

        const summary = measured.summary!;
        // Before fix: Prisma issued a relation-filter findMany executing BOTH SELECT Automation (60 ids)
        // and SELECT AutomationAssignment transferring all 180 (60 * 3) rows into JS for deduplication.
        // After fix: 1 single windowed SQL SELECT joins Automation inside SQL and returns only 3 rows (1 per machine),
        // eliminating the separate Automation SELECT completely.
        expect(countTableVerb(summary, 'SELECT', 'Automation')).toBe(0);
        expect(countTableVerb(summary, 'SELECT', 'AutomationAssignment')).toBe(1);
    });
});
