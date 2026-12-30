import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { AutomationRunCauseSchema, MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from "@happier-dev/protocol";
import { AutomationV3RunMutationResponseSchema } from "@happier-dev/protocol/automations/automationApiV3";
import { deriveAutomationOccurrenceKeyV1 } from "@happier-dev/protocol/automations/automationOccurrenceV1";
import { ChangesResponseSchema } from "@happier-dev/protocol/changes";
import { decodeBase64 } from "privacy-kit";
import { WorkflowRunSummaryV1Schema } from "@happier-dev/protocol/workflows/workflowProgressV1";

import { registerAutomationV3Routes } from "@/app/api/routes/automations/registerAutomationV3Routes";
import { registerWorkflowRunStorageRoutes } from "@/app/api/routes/automations/registerWorkflowRunStorageRoutes";
import { changesRoutes } from "@/app/api/routes/changes/changesRoutes";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createAutomationWorkflowRecipeFixture } from "@/testkit/automationWorkflowRecipe";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { planSyncActionsFromChanges } from "../../../../ui/sources/sync/runtime/orchestration/changesPlanner";
import { mergeWorkflowRunBodies, workflowRunRowFromSummary } from "../../../../ui/sources/sync/store/domains/workflowRuns";
import { admitAutomationRunTx } from "./automationRunAdmissionService";

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: "happier-scheduled-workflow-undo-", initEncrypt: true });
}, 120_000);
afterAll(async () => { await harness?.close(); });

it("restores a skipped date in open Workflow History from the Home change feed", async () => {
    const { id: accountId } = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "plain" } });
    const { id: machineId } = await db.machine.create({ data: {
        id: randomUUID(), accountId, installationId: randomUUID(),
        metadata: encodePlainMachineStoredContent({ host: "test", platform: "linux", happyCliVersion: "0.3.0",
            homeDir: "/home/test", happyHomeDir: "/home/test/.happier" }),
        dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
    } });
    const automation = await db.automation.create({ data: {
        accountId, name: "Scheduled Workflow", enabled: true, workflowDefinitionId: "builtin:keep-going",
        templateCiphertext: JSON.stringify(createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: "/repo", prompt: "Work" })),
        templateVersion: 1,
        assignments: { create: { machineId, enabled: true, priority: 0 } },
    } });
    const { id: triggerId } = await db.automationTrigger.create({ data: {
        automationId: automation.id, kind: "schedule", scheduleKind: "interval", everyMs: 60_000,
    } });
    const now = new Date();
    const evidence = { scheduledFor: now.getTime() };
    const admitted = await inTx(tx => admitAutomationRunTx({ tx, accountId, automationId: automation.id, now, cause: AutomationRunCauseSchema.parse({
        kind: "trigger", triggerId, triggerRevision: 0, triggerKind: "schedule", occurredAt: now.getTime(),
        occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: "schedule", ...evidence } }), evidence,
    }) }));
    if (admitted.kind !== "admitted") throw new Error("Expected an admitted Workflow Run");
    const { id: runId, revision } = admitted.run;

    await withAuthenticatedTestApp(app => {
        registerAutomationV3Routes(app);
        registerWorkflowRunStorageRoutes(app);
        changesRoutes(app);
    }, async app => {
        const headers = { "x-test-user-id": accountId };
        const storage = (payload: object) => app.inject({ method: "POST", url: "/v3/automations/runs/workflow-storage", headers, payload });
        const read = async (id: string) => {
            const response = await storage({ operation: "list", request: { runId: id }, pageByteLimit: 64_000 });
            expect(response.statusCode, response.body).toBe(200);
            return WorkflowRunSummaryV1Schema.parse(response.json().runs[0]);
        };

        const stop = await storage({ operation: "cancel", runId, expectedRevision: revision });
        expect(stop.statusCode, stop.body).toBe(200);
        const skipped = await read(runId);
        expect(skipped).toMatchObject({ id: runId, state: "cancelled", wasTaken: false });
        const openHistory = mergeWorkflowRunBodies({}, [workflowRunRowFromSummary(skipped, null)], null);
        const cursor = await app.inject({ url: "/v2/cursor", headers });
        expect(cursor.statusCode, cursor.body).toBe(200);

        const undo = await app.inject({ method: "POST", url: `/v3/automations/runs/${runId}/undo-skip`, headers,
            payload: { expectedRevision: skipped.revision } });
        expect(undo.statusCode, undo.body).toBe(200);
        expect(AutomationV3RunMutationResponseSchema.parse(undo.json()).run).toMatchObject({
            id: runId, revision: skipped.revision + 1, state: "queued", dueAt: now.getTime(), finishedAt: null,
        });

        const changes = await app.inject({ url: `/v2/changes?after=${cursor.json().cursor}`, headers });
        expect(changes.statusCode, changes.body).toBe(200);
        const page = ChangesResponseSchema.parse(changes.json());
        const { workflowRunIdsToRefresh } = planSyncActionsFromChanges(page.changes);
        const currentRows = await Promise.all(workflowRunIdsToRefresh.map(async id => workflowRunRowFromSummary(await read(id), null)));
        const updatedHistory = mergeWorkflowRunBodies(openHistory, currentRows, null);
        expect(updatedHistory[runId]?.summary).toMatchObject({
            id: runId, revision: skipped.revision + 1, state: "queued", origin: skipped.origin, machineId, finishedAt: null,
        });
    });
});
