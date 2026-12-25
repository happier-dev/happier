import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createAutomation } from './automationCrudService';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fingerprint) => fingerprint.verb === verb && fingerprint.table === table)
        .reduce((count, fingerprint) => count + fingerprint.count, 0);
}

describe('automation schedule create cursor SQL cost contract (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-automation-schedule-create-cursor-',
            initAuth: false,
            initEncrypt: false,
            env: {
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
                HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
                HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
            },
        });
    }, 120_000);

    afterEach(async () => {
        await db.accountChange.deleteMany();
        await db.automationRun.deleteMany();
        await db.automationAssignment.deleteMany();
        await db.automationTrigger.deleteMany();
        await db.automation.deleteMany();
        await db.machine.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        await harness?.close();
    });

    it('inserts an enabled schedule cursor and returns its projection without cursor catch-up reads', async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });
        const machineId = `machine-${randomUUID()}`;
        await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: '{}' } });
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const scheduledAt = Date.now() + 60_000;

        const measured = await captureSqlTelemetry(() => createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: 'Schedule cursor',
                enabled: true,
                executionRecipe: {
                    v: 1,
                    templateVersion: 1,
                    triggerEvidence: null,
                    target: { kind: 'contributedAction', action: { pluginId: 'com.example.jobs', localId: 'run' } },
                    template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'literal', value: { ok: true } } } },
                },
                assignments: [{ machineId }],
                triggers: [{
                    triggerId,
                    trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt } },
                }],
            },
        }));

        expect(measured.result.triggers).toMatchObject([{ id: triggerId, nextRunAt: new Date(scheduledAt) }]);
        expect(await db.automationRun.count({ where: { automationId: measured.result.id } })).toBe(0);

        const summary = measured.summary!;
        const counts = {
            automationSelects: countTableVerb(summary, 'SELECT', 'Automation'),
            assignmentSelects: countTableVerb(summary, 'SELECT', 'AutomationAssignment'),
            triggerSelects: countTableVerb(summary, 'SELECT', 'AutomationTrigger'),
            triggerUpdates: countTableVerb(summary, 'UPDATE', 'AutomationTrigger'),
        };
        expect(counts, JSON.stringify({ ...counts, sql: summary.sqlCount, orm: summary.ormCount })).toEqual({
            // These reads are the ordinary create/assignment admission. An enabled
            // schedule must add no cursor catch-up reads or mutation after them.
            automationSelects: 2,
            assignmentSelects: 3,
            triggerSelects: 1,
            triggerUpdates: 0,
        });
    });

    it('returns the persisted lifecycle watcher after a scheduled create catches up a terminal source', async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });
        const machineId = `machine-${randomUUID()}`;
        await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: '{}' } });
        const source = await db.automationRun.create({
            data: {
                accountId: account.id, linkedAccountId: account.id,
                originKind: 'direct',
                causeKind: null,
                state: 'succeeded',
                scheduledAt: new Date(),
                dueAt: new Date(),
                workflowCustodyState: 'settled',
                workflowAcceptedSnapshotEnvelope: '{}',
                revision: 1,
            },
        });
        const scheduleTriggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const lifecycleTriggerId = AutomationTriggerIdSchema.parse(randomUUID());

        const created = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: 'Schedule and lifecycle',
                enabled: true,
                executionRecipe: {
                    v: 1,
                    templateVersion: 1,
                    triggerEvidence: null,
                    target: { kind: 'contributedAction', action: { pluginId: 'com.example.jobs', localId: 'run' } },
                    template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'literal', value: { ok: true } } } },
                },
                assignments: [{ machineId }],
                triggers: [
                    { triggerId: scheduleTriggerId,
                        trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: Date.now() + 60_000 } } },
                    { triggerId: lifecycleTriggerId,
                        trigger: { kind: 'runLifecycle', enabled: true,
                            source: { kind: 'workflow_run', runId: source.id }, condition: 'terminal' } },
                ],
            },
        });

        expect(created.triggers).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: lifecycleTriggerId, remainingOccurrences: 0 }),
        ]));
        expect(await db.automationRun.count({ where: { automationId: created.id } })).toBe(1);
    });
});
