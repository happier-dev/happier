import { describe, expect, it } from "vitest";
import { openReleasedDatabase, type EmbeddedProvider, type ReleasedDatabase } from "./releasedUpgrade.testkit";

// Released 0.2 wrote an immediate Run with scheduledAt === dueAt, and a scheduled
// Run with scheduledAt as the enqueue time and a strictly later dueAt.
async function openReleasedAutomations(provider: EmbeddedProvider): Promise<ReleasedDatabase> {
    const db = await openReleasedDatabase(provider);
    await db.execute(`
        INSERT INTO "Account" ("id", "publicKey", "updatedAt") VALUES ('account', 'account', CURRENT_TIMESTAMP);
        INSERT INTO "Machine" ("id", "accountId", "metadata", "updatedAt") VALUES
            ('machine-enabled', 'account', '{}', CURRENT_TIMESTAMP), ('machine-disabled', 'account', '{}', CURRENT_TIMESTAMP);
        INSERT INTO "Automation" (
            "id", "accountId", "name", "enabled", "scheduleKind", "everyMs", "timezone", "targetType",
            "templateCiphertext", "nextRunAt", "updatedAt"
        ) VALUES ('automation', 'account', 'retained schedule', false, 'interval', 60000, 'UTC',
            'new_session', '{}', '2026-08-27T10:00:00.000Z', CURRENT_TIMESTAMP);
        INSERT INTO "Automation" (
            "id", "accountId", "name", "enabled", "scheduleKind", "targetType",
            "templateCiphertext", "updatedAt"
        ) VALUES ('manual-automation', 'account', 'retained manual', true, 'manual', 'new_session',
            '{}', CURRENT_TIMESTAMP);
        INSERT INTO "AutomationAssignment" ("id", "automationId", "machineId", "enabled", "priority", "updatedAt") VALUES
            ('enabled-assignment', 'automation', 'machine-enabled', true, 7, CURRENT_TIMESTAMP),
            ('disabled-assignment', 'automation', 'machine-disabled', false, 9, CURRENT_TIMESTAMP);
        INSERT INTO "AutomationRun" ("id", "automationId", "accountId", "state", "scheduledAt", "dueAt", "finishedAt", "summaryCiphertext", "updatedAt")
            VALUES ('scheduled-run', 'automation', 'account', 'succeeded', '2026-08-27T10:00:00.000Z', '2026-08-27T10:01:00.000Z', '2026-08-27T10:02:00.000Z', ' exact legacy ', CURRENT_TIMESTAMP);
        INSERT INTO "AutomationRun" ("id", "automationId", "accountId", "state", "scheduledAt", "dueAt", "finishedAt", "updatedAt")
            VALUES ('manual-run', 'automation', 'account', 'succeeded', '2026-08-27T09:30:00.000Z', '2026-08-27T09:30:00.000Z', '2026-08-27T09:31:00.000Z', CURRENT_TIMESTAMP);
        INSERT INTO "AutomationRun" ("id", "automationId", "accountId", "state", "scheduledAt", "dueAt", "finishedAt", "updatedAt") VALUES
            ('cron-dst-run', 'automation', 'account', 'succeeded', '2026-10-25T00:59:00.000Z', '2026-10-25T01:00:00.000Z', '2026-10-25T01:01:00.000Z', CURRENT_TIMESTAMP),
            ('manual-dst-run', 'automation', 'account', 'succeeded', '2026-10-25T01:30:00.000Z', '2026-10-25T01:30:00.000Z', '2026-10-25T01:31:00.000Z', CURRENT_TIMESTAMP);
        INSERT INTO "AutomationRunEvent" ("id", "runId", "type") VALUES ('event', 'scheduled-run', 'queued');
    `);
    return db;
}

const openRun = (db: ReleasedDatabase, id: string, state: string, dueAt: string, attempt: number) => db.execute(`
    INSERT INTO "AutomationRun" ("id", "automationId", "accountId", "state", "scheduledAt", "dueAt", "attempt", "updatedAt")
    VALUES ('${id}', 'automation', 'account', '${state}', '2026-08-27T11:00:00.000Z', '${dueAt}', ${attempt}, CURRENT_TIMESTAMP)`);

describe.each(["sqlite", "postgres"] as const)("released Automations on %s", (provider) => {
    it("keeps schedules, history and waiting Runs, and enforces the final trigger and Run rules", async () => {
        const db = await openReleasedAutomations(provider);
        try {
            await openRun(db, "waiting-queued", "queued", "2026-08-27T11:00:00.000Z", 0);
            await openRun(db, "waiting-reclaimed", "claimed", "2026-08-27T11:01:00.000Z", 3);
            await db.upgrade();
            expect(await db.query(`SELECT "id", "automationId", "kind", "scheduleKind", "everyMs", "timezone",
                CASE WHEN "enabled" THEN 1 ELSE 0 END AS "enabled" FROM "AutomationTrigger"`)).toEqual([{
                id: "automation", automationId: "automation", kind: "schedule", scheduleKind: "interval",
                everyMs: 60_000, timezone: "UTC", enabled: 1,
            }]);
            expect(await db.query('SELECT "id" FROM "Automation" ORDER BY "id"')).toEqual([{ id: "automation" }, { id: "manual-automation" }]);
            const runs = await db.query(`SELECT "id", "state", "attempt", "triggerId", "causeKind", "causeTriggerKind", "causeTriggerRevision",
                "occurrenceKey", "idempotencyKey", "executionInputEnvelope", "resultEnvelope",
                CASE WHEN "causeScheduledFor" = "dueAt" THEN 1 ELSE 0 END AS "scheduledWhenDue"
                FROM "AutomationRun" ORDER BY "id"`);
            const manual = { triggerId: null, causeKind: "manual", causeTriggerKind: null, causeTriggerRevision: null,
                occurrenceKey: null, scheduledWhenDue: 0, idempotencyKey: null, executionInputEnvelope: null };
            const scheduled = { triggerId: "automation", causeKind: "trigger", causeTriggerKind: "schedule", causeTriggerRevision: 0,
                occurrenceKey: expect.stringMatching(/^.{43}$/), scheduledWhenDue: 1, idempotencyKey: null, executionInputEnvelope: null };
            expect(runs).toMatchObject([
                { id: "cron-dst-run", state: "succeeded", attempt: 0, ...scheduled },
                { id: "manual-dst-run", state: "succeeded", attempt: 0, ...manual },
                { id: "manual-run", state: "succeeded", attempt: 0, resultEnvelope: null, ...manual },
                { id: "scheduled-run", state: "succeeded", attempt: 0, ...scheduled },
                { id: "waiting-queued", state: "queued", attempt: 0, ...manual },
                { id: "waiting-reclaimed", state: "claimed", attempt: 3, ...scheduled },
            ]);
            expect(JSON.parse(String(runs[3]!.resultEnvelope))).toEqual({ t: "legacySummaryCiphertext", c: " exact legacy " });
            expect(await db.query('SELECT "runId", "machineId", "priority" FROM "AutomationRunAssignment" ORDER BY "runId"'))
                .toEqual(runs.map(({ id }) => ({ runId: id, machineId: "machine-enabled", priority: 7 })));
            expect(await db.query('SELECT "runId" FROM "AutomationRunEvent" WHERE "id" = \'event\'')).toEqual([{ runId: "scheduled-run" }]);

            const firstTriggerOccurrenceKey = "E".repeat(43);
            const secondTriggerOccurrenceKey = "F".repeat(43);
            await db.execute(`
                INSERT INTO "AutomationTrigger" ("id", "automationId", "kind", "scheduleKind", "everyMs", "updatedAt")
                    VALUES ('second-trigger', 'automation', 'schedule', 'interval', 60000, CURRENT_TIMESTAMP);
                INSERT INTO "AutomationRun" (
                    "id", "automationId", "accountId", "triggerId", "causeKind", "causeTriggerKind",
                    "causeTriggerRevision", "causeOccurredAt", "causeScheduledFor", "occurrenceKey",
                    "executionInputEnvelope", "scheduledAt", "dueAt", "updatedAt"
                ) VALUES
                    ('first-shared-occurrence', 'automation', 'account', 'automation', 'trigger', 'schedule', 0,
                        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, '${firstTriggerOccurrenceKey}', '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
                    ('second-shared-occurrence', 'automation', 'account', 'second-trigger', 'trigger', 'schedule', 0,
                        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, '${secondTriggerOccurrenceKey}', '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
            `);
            await expect(db.execute(`
                INSERT INTO "AutomationRun" (
                    "id", "automationId", "accountId", "triggerId", "causeKind", "causeTriggerKind",
                    "causeTriggerRevision", "causeOccurredAt", "causeScheduledFor", "occurrenceKey",
                    "executionInputEnvelope", "scheduledAt", "dueAt", "updatedAt"
                ) VALUES ('duplicate-trigger-occurrence', 'automation', 'account', 'automation', 'trigger', 'schedule', 0,
                    CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, '${firstTriggerOccurrenceKey}', '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            `)).rejects.toThrow();
            const appOwnedOccurrenceKey = "D".repeat(43);
            await db.execute(`
                INSERT INTO "AutomationRun" (
                    "id", "automationId", "accountId", "causeKind", "causeOccurredAt", "occurrenceKey",
                    "triggerEvidenceEnvelope", "executionInputEnvelope", "replyContextEnvelope",
                    "replyHandoffActionPluginId", "replyHandoffActionLocalId", "replyHandoffTargetMachineId",
                    "replyHandoffTargetMachineInstallationId", "replyHandoffTargetMaterializationId",
                    "replyHandoffId", "replyHandoffState", "scheduledAt", "dueAt", "updatedAt"
                ) VALUES ('app-owned-conversation-key', 'automation', 'account', 'conversation', CURRENT_TIMESTAMP,
                    '${appOwnedOccurrenceKey}', '{"t":"plain","v":{}}', '{}', 'reply context', 'plugin', 'action', 'machine',
                    'installation', 'materialization', 'handoff-d', 'awaitingResult',
                    CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            `);
            const noHandoffOccurrenceKey = "N".repeat(43);
            await db.execute(`
                INSERT INTO "AutomationRun" (
                    "id", "automationId", "accountId", "causeKind", "causeOccurredAt", "occurrenceKey",
                    "triggerEvidenceEnvelope", "executionInputEnvelope", "scheduledAt", "dueAt", "updatedAt"
                ) VALUES ('conversation-no-handoff', 'automation', 'account', 'conversation', CURRENT_TIMESTAMP,
                    '${noHandoffOccurrenceKey}', '{"t":"plain","v":{}}', '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            `);
            await expect(db.execute(`
                INSERT INTO "AutomationRun" (
                    "id", "automationId", "accountId", "causeKind", "causeOccurredAt", "occurrenceKey",
                    "triggerEvidenceEnvelope", "executionInputEnvelope", "replyContextEnvelope",
                    "replyHandoffActionPluginId", "replyHandoffActionLocalId", "replyHandoffTargetMachineId",
                    "replyHandoffTargetMachineInstallationId", "replyHandoffTargetMaterializationId",
                    "replyHandoffId", "replyHandoffState", "scheduledAt", "dueAt", "updatedAt"
                ) VALUES ('duplicate-conversation-key', 'automation', 'account', 'conversation', CURRENT_TIMESTAMP,
                    '${appOwnedOccurrenceKey}', '{"t":"plain","v":{}}', '{}', 'reply context', 'plugin', 'action', 'machine',
                    'installation', 'materialization', 'handoff-duplicate', 'awaitingResult',
                    CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            `)).rejects.toThrow();
            const missingIdentityKey = "C".repeat(43);
            await expect(db.execute(`
                INSERT INTO "AutomationRun" (
                    "id", "automationId", "accountId", "causeKind", "causeOccurredAt", "occurrenceKey",
                    "triggerEvidenceEnvelope", "executionInputEnvelope", "replyHandoffState", "scheduledAt", "dueAt", "updatedAt"
                ) VALUES ('missing-handoff-identity', 'automation', 'account', 'conversation', CURRENT_TIMESTAMP, '${missingIdentityKey}',
                    '{"t":"plain","v":{}}', '{}', 'accepted', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            `)).rejects.toThrow();
            // One Automation-scoped occurrence identity: the same key under a
            // different cause is a duplicate, not a second namespace. A
            // cause-scoped unique would silently admit both of these.
            await expect(db.execute(`
                INSERT INTO "AutomationRun" (
                    "id", "automationId", "accountId", "causeKind", "causeOccurredAt", "occurrenceKey",
                    "executionInputEnvelope", "scheduledAt", "dueAt", "updatedAt"
                ) VALUES ('cross-cause-manual-reuse', 'automation', 'account', 'manual', CURRENT_TIMESTAMP,
                    '${appOwnedOccurrenceKey}', '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            `)).rejects.toThrow();
            await expect(db.execute(`
                INSERT INTO "AutomationRun" (
                    "id", "automationId", "accountId", "triggerId", "causeKind", "causeTriggerKind",
                    "causeTriggerRevision", "causeOccurredAt", "causeScheduledFor", "occurrenceKey",
                    "executionInputEnvelope", "scheduledAt", "dueAt", "updatedAt"
                ) VALUES ('cross-cause-trigger-reuse', 'automation', 'account', 'second-trigger', 'trigger',
                    'schedule', 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, '${appOwnedOccurrenceKey}', '{}',
                    CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            `)).rejects.toThrow();
            // A different Automation still owns a separate occurrence namespace.
            await db.execute(`
                INSERT INTO "AutomationRun" (
                    "id", "automationId", "accountId", "causeKind", "causeOccurredAt", "occurrenceKey",
                    "executionInputEnvelope", "scheduledAt", "dueAt", "updatedAt"
                ) VALUES ('other-automation-same-key', 'manual-automation', 'account', 'manual',
                    CURRENT_TIMESTAMP, '${appOwnedOccurrenceKey}', '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            `);
            // Both released manual shapes are durable: V3 idempotent manual
            // admission stores the derived occurrence key, retained V2 and
            // non-idempotent manual Runs keep it null, and the automation-scoped
            // unique index still fences a repeated manual occurrence.
            const manualOccurrenceKey = "M".repeat(43);
            await db.execute(`
                INSERT INTO "AutomationRun" (
                    "id", "automationId", "accountId", "causeKind", "causeOccurredAt", "occurrenceKey",
                    "executionInputEnvelope", "scheduledAt", "dueAt", "updatedAt"
                ) VALUES ('manual-idempotent-run', 'automation', 'account', 'manual', CURRENT_TIMESTAMP,
                    '${manualOccurrenceKey}', '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            `);
            await db.execute(`
                INSERT INTO "AutomationRun" (
                    "id", "automationId", "accountId", "causeKind", "causeOccurredAt",
                    "executionInputEnvelope", "scheduledAt", "dueAt", "updatedAt"
                ) VALUES ('manual-unkeyed-run', 'automation', 'account', 'manual', CURRENT_TIMESTAMP,
                    '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            `);
            await expect(db.execute(`
                INSERT INTO "AutomationRun" (
                    "id", "automationId", "accountId", "causeKind", "causeOccurredAt", "occurrenceKey",
                    "executionInputEnvelope", "scheduledAt", "dueAt", "updatedAt"
                ) VALUES ('manual-duplicate-occurrence', 'automation', 'account', 'manual', CURRENT_TIMESTAMP,
                    '${manualOccurrenceKey}', '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            `)).rejects.toThrow();
            // The retained V2 legacy column stays the only V2 retry identity.
            await db.execute(`
                INSERT INTO "AutomationRun" (
                    "id", "automationId", "accountId", "causeKind", "causeOccurredAt", "idempotencyKey",
                    "executionInputEnvelope", "scheduledAt", "dueAt", "updatedAt"
                ) VALUES ('manual-legacy-v2-run', 'automation', 'account', 'manual', CURRENT_TIMESTAMP,
                    'released-v2-manual', '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            `);
            // Carrying both retry identities at once is invalid: it would give
            // one manual invocation two competing dedupe owners.
            await expect(db.execute(`
                INSERT INTO "AutomationRun" (
                    "id", "automationId", "accountId", "causeKind", "causeOccurredAt", "occurrenceKey",
                    "idempotencyKey", "executionInputEnvelope", "scheduledAt", "dueAt", "updatedAt"
                ) VALUES ('manual-dual-identity', 'automation', 'account', 'manual', CURRENT_TIMESTAMP,
                    '${"W".repeat(43)}', 'released-v2-dual', '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            `)).rejects.toThrow();
            await expect(db.execute(`
                UPDATE "AutomationRun" SET "idempotencyKey" = 'released-v2-dual'
                WHERE "id" = 'manual-idempotent-run'
            `)).rejects.toThrow();
            // A keyed manual Run never borrows trigger-arm or Conversation-arm
            // evidence: the relaxed key stays inside the manual arm.
            await expect(db.execute(`
                INSERT INTO "AutomationRun" (
                    "id", "automationId", "accountId", "triggerId", "causeKind", "causeOccurredAt",
                    "occurrenceKey", "executionInputEnvelope", "scheduledAt", "dueAt", "updatedAt"
                ) VALUES ('manual-with-trigger-identity', 'automation', 'account', 'automation', 'manual',
                    CURRENT_TIMESTAMP, '${"T".repeat(43)}', '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            `)).rejects.toThrow();
            await expect(db.execute(`
                INSERT INTO "AutomationRun" (
                    "id", "automationId", "accountId", "causeKind", "causeTriggerKind", "causeOccurredAt",
                    "causeScheduledFor", "occurrenceKey", "executionInputEnvelope",
                    "scheduledAt", "dueAt", "updatedAt"
                ) VALUES ('manual-with-schedule-evidence', 'automation', 'account', 'manual', 'schedule',
                    CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, '${"S".repeat(43)}', '{}',
                    CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            `)).rejects.toThrow();
            await expect(db.execute(`
                INSERT INTO "AutomationRun" (
                    "id", "automationId", "accountId", "causeKind", "causeOccurredAt", "occurrenceKey",
                    "triggerEvidenceEnvelope", "executionInputEnvelope", "scheduledAt", "dueAt", "updatedAt"
                ) VALUES ('manual-with-conversation-evidence', 'automation', 'account', 'manual',
                    CURRENT_TIMESTAMP, '${"V".repeat(43)}', '{"t":"plain","v":{}}', '{}',
                    CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            `)).rejects.toThrow();
            await expect(db.execute(`
                INSERT INTO "AutomationTrigger" (
                    "id", "automationId", "kind", "updatedAt"
                ) VALUES ('missing-schedule-discriminant', 'automation', 'schedule', CURRENT_TIMESTAMP)
            `)).rejects.toThrow();
            await expect(db.execute(`
                INSERT INTO "AutomationTrigger" (
                    "id", "automationId", "kind", "sourceSessionId", "sourceTurnId", "updatedAt"
                ) VALUES ('missing-lifecycle-discriminant', 'automation', 'sessionLifecycle',
                    'session', 'turn', CURRENT_TIMESTAMP)
            `)).rejects.toThrow();
            await db.execute(`
                INSERT INTO "AutomationTrigger" (
                    "id", "automationId", "kind", "eventPluginId", "eventLocalId",
                    "sourceSelectorId", "sourceContractVersion", "observationTransport",
                    "definitionEnvelope", "watcherMachineId", "watcherMachineInstallationId",
                    "watcherPluginId", "watcherMaterializationId", "updatedAt"
                ) VALUES ('checkpointed-event', 'automation', 'pluginEvent', 'plugin', 'checkpointed',
                    'checkpointed-source', 1, 'checkpointedPull', '{}', 'machine-enabled', 'installation',
                    'plugin', 'materialization', CURRENT_TIMESTAMP);
                INSERT INTO "AutomationTrigger" (
                    "id", "automationId", "kind", "eventPluginId", "eventLocalId",
                    "sourceSelectorId", "sourceContractVersion", "observationTransport",
                    "definitionEnvelope", "webhookEndpointId", "observationStartsAt", "updatedAt"
                ) VALUES ('durable-event', 'automation', 'pluginEvent', 'plugin', 'durable',
                    'durable-source', 1, 'durablePush', '{}', 'endpoint', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            `);
            await db.execute(`
                UPDATE "AutomationTrigger" SET
                    "enabled" = false,
                    "deletedAt" = CURRENT_TIMESTAMP,
                    "definitionEnvelope" = NULL,
                    "observationTransport" = NULL,
                    "webhookEndpointId" = NULL,
                    "observationStartsAt" = NULL,
                    "watcherMachineId" = NULL,
                    "watcherMachineInstallationId" = NULL,
                    "watcherPluginId" = NULL,
                    "watcherMaterializationId" = NULL
                WHERE "id" IN ('checkpointed-event', 'durable-event')
            `);
            expect(await db.query(`
                SELECT "id", "eventPluginId", "eventLocalId", "sourceSelectorId", "sourceContractVersion",
                    "definitionEnvelope", "observationTransport"
                FROM "AutomationTrigger"
                WHERE "id" IN ('checkpointed-event', 'durable-event')
                ORDER BY "id"
            `)).toEqual([
                {
                    id: "checkpointed-event",
                    eventPluginId: "plugin",
                    eventLocalId: "checkpointed",
                    sourceSelectorId: "checkpointed-source",
                    sourceContractVersion: 1,
                    definitionEnvelope: null,
                    observationTransport: null,
                },
                {
                    id: "durable-event",
                    eventPluginId: "plugin",
                    eventLocalId: "durable",
                    sourceSelectorId: "durable-source",
                    sourceContractVersion: 1,
                    definitionEnvelope: null,
                    observationTransport: null,
                },
            ]);
            await db.execute(`
                INSERT INTO "AutomationRun" (
                    "id", "automationId", "accountId", "state", "causeKind", "causeOccurredAt",
                    "scheduledAt", "dueAt", "updatedAt"
                ) VALUES ('terminal-historical-null-input', 'automation', 'account', 'succeeded', 'manual',
                    CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            `);
            await expect(db.execute(`
                INSERT INTO "AutomationRun" (
                    "id", "automationId", "accountId", "state", "causeKind", "causeOccurredAt",
                    "scheduledAt", "dueAt", "updatedAt"
                ) VALUES ('running-null-input', 'automation', 'account', 'running', 'manual',
                    CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            `)).rejects.toThrow();
            // Empty signed claim outcomes are durable and uniquely fenced.
            const replayFingerprint = "R".repeat(43);
            await db.execute(`
                INSERT INTO "AutomationWorkerClaimReceipt" (
                    "id", "accountId", "machineId", "machineInstallationId", "claimResultJson", "expiresAt"
                ) VALUES ('${replayFingerprint}', 'account', 'machine-enabled',
                    'installation-enabled', '{"v":1,"run":null}', CURRENT_TIMESTAMP)
            `);
            await expect(db.execute(`
                INSERT INTO "AutomationWorkerClaimReceipt" (
                    "id", "accountId", "machineId", "machineInstallationId", "claimResultJson", "expiresAt"
                ) VALUES ('${replayFingerprint}', 'account', 'machine-enabled',
                    'installation-enabled', '{"v":1,"run":null}', CURRENT_TIMESTAMP)
            `)).rejects.toThrow();
            if (provider === "sqlite") expect(await db.query("PRAGMA foreign_key_check")).toEqual([]);
        } finally {
            await db.close();
        }
    }, 60_000);

    it.each([
        ["running", ""],
        ["queued", `UPDATE "AutomationRun" SET "startedAt" = CURRENT_TIMESTAMP WHERE "id" = 'open-run'`],
        ["claimed", `UPDATE "AutomationRun" SET "summaryCiphertext" = 'retained-effect' WHERE "id" = 'open-run'`],
        ["claimed", `INSERT INTO "AutomationRunEvent" ("id", "runId", "type") VALUES ('started-event', 'open-run', 'run_started')`],
    ])("ends a %s Run that had begun (%s) and says why", async (state, effect) => {
        const db = await openReleasedAutomations(provider);
        try {
            await openRun(db, "open-run", state, "2026-08-27T11:00:00.000Z", 2);
            await db.execute(`UPDATE "AutomationRun" SET "claimedByMachineId" = 'machine-enabled', "leaseExpiresAt" = '2026-08-27T11:05:00.000Z' WHERE "id" = 'open-run'`);
            if (effect) await db.execute(effect);
            await db.upgrade();
            expect(await db.query(`SELECT "state", "attempt", "claimedByMachineId", "errorCode", "errorMessage",
                CASE WHEN "finishedAt" = "updatedAt" THEN 1 ELSE 0 END AS "ended" FROM "AutomationRun" WHERE "id" = 'open-run'`)).toEqual([{
                state: "failed", attempt: 2, claimedByMachineId: "machine-enabled", ended: 1,
                errorCode: "interrupted_by_update", errorMessage: "Interrupted by the update to 0.3",
            }]);
        } finally {
            await db.close();
        }
    }, 60_000);
});
