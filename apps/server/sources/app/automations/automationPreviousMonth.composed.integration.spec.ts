import { randomUUID } from 'node:crypto';
import {
    AUTOMATION_V3_CLAIM_SCHEDULE_ZONE_HEADER,
    AutomationV3WorkerClaimResponseSchema,
} from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationTriggerIdSchema, PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AUTOMATION_WORKER_CLAIM_HTTP_PATH } from '@/app/api/routes/automations/automationWorkerPublisher';
import { automationRoutes } from '@/app/api/routes/automations/automationRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { createSignedPluginInstallationPublisherHeader, createTrustedMachineInstallation } from '@/testkit/pluginInstallationPublisherTestkit';
import { bindAutomationWorkflowInputs } from '../../../../cli/src/daemon/workflows/input';

import { createAutomation, updateAutomationTrigger } from './automationCrudService';
import { runAutomationScheduleWorkerPass } from './automationScheduleWorker';

describe('A scheduled report on the previous calendar month', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-automation-previous-month-' });
    }, 120_000);
    afterAll(async () => await harness.close());

    it.each([
        { timezone: 'Europe/Amsterdam', cron: '30 1 1 * *', storedZone: 'Europe/Amsterdam' },
        { timezone: null, cron: '30 0 1 * *', storedZone: 'UTC' },
        { timezone: 'Europe/Amsterdam', cron: null, storedZone: 'Europe/Amsterdam' },
        { timezone: 'Retained invalid zone', cron: null, storedZone: null },
    ])('binds the period in the original due zone after a schedule edit ($cron; $timezone)', async ({ timezone, cron, storedZone }) => {
        const due = new Date('2027-01-01T00:30:00Z');
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            vi.setSystemTime(new Date(due.getTime() - 3_600_000));
            const accountId = `account-${randomUUID()}`;
            const machineId = `machine-${randomUUID()}`;
            await db.account.create({ data: { id: accountId, encryptionMode: 'plain' } });
            const installationId = randomUUID();
            const keyPair = tweetnacl.sign.keyPair();
            await createTrustedMachineInstallation({ accountId, machineId, installationId, keyPair });
            const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
            const makeSchedule = (zone: string | null) => ({ kind: 'schedule' as const, enabled: true,
                overlapPolicy: 'queue_all' as const,
                schedule: cron === null
                    ? { kind: 'interval' as const, scheduleExpr: null, everyMs: 3_600_000, timezone: zone }
                    : { kind: 'cron' as const, scheduleExpr: cron, everyMs: null, timezone: zone } });
            const created = await createAutomation({ accountId, input: { automationId: randomUUID(),
                name: 'Monthly reporting', enabled: true, executionRecipe: createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/tmp/previous-month', prompt: 'Monthly report' }),
                assignments: [{ machineId, enabled: true, priority: 1 }],
                triggers: [{ triggerId, trigger: makeSchedule(timezone) }] } });
            const automationId = created.id;
            vi.setSystemTime(due);
            await runAutomationScheduleWorkerPass({ now: due });
            const afterDue = new Date(due.getTime() + 60_000);
            vi.setSystemTime(afterDue);
            await updateAutomationTrigger({ accountId, automationId, triggerId, expectedRevision: created.triggers[0]!.revision,
                trigger: makeSchedule('America/Los_Angeles') });
            await runAutomationScheduleWorkerPass({ now: afterDue });
            const { nextRunAt } = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId }, select: { nextRunAt: true } });
            if (nextRunAt === null) throw new Error('Expected the edited schedule to have a next occurrence');
            vi.setSystemTime(nextRunAt);
            await runAutomationScheduleWorkerPass({ now: nextRunAt });
            await withAuthenticatedTestApp(automationRoutes, async app => {
                const payload = { machineId, leaseDurationMs: 30_000, scope: "workflow" };
                const publisherProof = createSignedPluginInstallationPublisherHeader({ keyPair, machineId, installationId,
                    path: AUTOMATION_WORKER_CLAIM_HTTP_PATH, body: payload, nonce: randomUUID() });
                const claim = (headers: Record<string, string> = {}) => app.inject({ method: "POST",
                    url: AUTOMATION_WORKER_CLAIM_HTTP_PATH, payload, headers: { "x-test-user-id": accountId,
                        [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: publisherProof, ...headers } });
                const supportsZone = { [AUTOMATION_V3_CLAIM_SCHEDULE_ZONE_HEADER]: "1" };
                const claimed = await claim(supportsZone);
                expect(claimed.statusCode, claimed.body).toBe(200);
                const claimResult = AutomationV3WorkerClaimResponseSchema.parse(claimed.json());
                const run = claimResult.run;
                const cause = run !== null && run.automationId !== null ? run.cause : undefined;
                if (cause?.kind !== 'trigger' || cause.triggerKind !== 'schedule' || claimResult.admittedScheduleTimezone === undefined) {
                    throw new Error('Expected a claimed schedule occurrence with an admitted zone');
                }
                expect(bindAutomationWorkflowInputs({
                    definition: { inputs: [{ name: 'period', valueType: 'json', required: true,
                        defaultFrom: { kind: 'previous_calendar_month', timeZone: 'America/Los_Angeles' } }] },
                    evidence: {},
                    admittedSchedule: { at: cause.evidence.scheduledFor, timeZone: claimResult.admittedScheduleTimezone },
                })).toEqual({ period: storedZone === null
                    ? { startDate: '2026-11-01', endDate: '2026-11-30' }
                    : { startDate: '2026-12-01', endDate: '2026-12-31' } });
                expect(claimResult).toMatchObject({ admittedScheduleTimezone: storedZone,
                    run: { automationId, cause: { kind: "trigger", triggerKind: "schedule", evidence: { scheduledFor: due.getTime() } } } });
                const replay = await claim(supportsZone);
                expect(replay.statusCode, replay.body).toBe(200);
                expect(replay.json()).toMatchObject({ admittedScheduleTimezone: storedZone, run: claimed.json().run });
                const olderDaemon = await claim();
                expect(olderDaemon.statusCode, olderDaemon.body).toBe(200);
                expect(olderDaemon.json()).toMatchObject({ run: claimed.json().run });
                expect(olderDaemon.json()).not.toHaveProperty("admittedScheduleTimezone");
            });
            await expect(db.automationRun.findMany({ where: { automationId }, orderBy: { causeScheduledFor: 'asc' },
                select: { causeScheduledFor: true, causeScheduleTimezone: true } })).resolves.toEqual([
                { causeScheduledFor: due, causeScheduleTimezone: storedZone },
                { causeScheduledFor: nextRunAt, causeScheduleTimezone: 'America/Los_Angeles' },
            ]);
        } finally { vi.useRealTimers(); }
    });
});
