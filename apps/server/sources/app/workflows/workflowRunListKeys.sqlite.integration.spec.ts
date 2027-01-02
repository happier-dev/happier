import { fileURLToPath } from "node:url";
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } from "@happier-dev/protocol/actions/externalActionLimits";
import { compilePluginJsonSchema } from "@happier-dev/protocol/plugins/actions/json-schema-validation";
import { StrictJsonValueSchema } from "@happier-dev/protocol/json/strictJsonValue";
import { ASSIGNED_ISSUE_INPUT_V1, ASSIGNMENT_FIX_STARTER_KEY_V1, ASSIGNMENT_RESPONDER_INPUT_V1, getWorkflowStarterExamplesV1 } from "@happier-dev/protocol/workflows/builtins/examples";
import { withIndexedBundledDeclaration } from "../../../../cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs";
import { assertWorkflowRunReviewPage } from "./workflowRunReviewPage.testkit";
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventDeclarationV1';
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { WorkflowRunSummaryV1Schema } from "@happier-dev/protocol/workflows/workflowProgressV1";
import { WorkflowRunRecipientCensusResponseV1Schema } from "@happier-dev/protocol/workflows/workflowRunKeyV1";
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1, sealWorkflowFinalResultStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, sealWorkflowRunAcceptedEnvelopesV1, serializeWorkflowStoredContentEnvelopeV1 } from "@happier-dev/protocol/workflows";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol";
import * as privacyKit from "privacy-kit";
import tweetnacl from "tweetnacl";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests, selectsField } from '@/testkit/observeSqliteRequests';
import { logger } from "@/utils/logging/log";
import { materializeWorkflowAcceptedSnapshotFixture } from "@/testkit/workflowAcceptedSnapshot";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { deriveAccountRecipientEnvelopeReadinessFromRow } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { getWorkflowRun, listWorkflowRunInvocations, listWorkflowRuns, summarizeWorkflowRuns } from "./workflowRunService";
import { applyAutomationRunTerminalEffectsTx } from "@/app/automations/automationRunSucceeded";
import { inTx } from "@/storage/inTx";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerAutomationV3Routes } from "@/app/api/routes/automations/registerAutomationV3Routes";
import { registerWorkflowRunStorageRoutes } from "@/app/api/routes/automations/registerWorkflowRunStorageRoutes";
import { AutomationDefinitionListResponseSchema, AutomationV3RunListResponseSchema } from "@happier-dev/protocol/automations/automationApiV3";
import { buildAutomationPluginEventOccurrenceEvidenceV1, deriveAutomationOccurrenceKeyV1 } from "@happier-dev/protocol/automations/automationOccurrenceV1";
import { deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1, sealAutomationOccurrenceTriggerEvidenceEnvelopeV1 } from '@happier-dev/protocol/automations/automationEventTriggerEvidence';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { FOLDER_FILE_ARRIVED_EVENT_REF_V1 } from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';
import { encodeAutomationRunCause } from "@/app/automations/automationRunCauseCodec";
import { AutomationTriggerIdSchema } from "@happier-dev/protocol/automations/automationTriggerIdentity";
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { buildAutomationTriggerDispositionChangeEntityIdV1 } from '@happier-dev/protocol/changes';
import { appendAutomationTriggerDispositionsInTx, eventOccurrenceDispositionId, filteredEventOccurrenceId } from '@/app/automations/automationTriggerDispositionStore';
import type { Prisma } from "@prisma/client";

// Native database boundary only: all SQL, snapshots, policy and keys stay real.
type NativeDatabaseBoundary = Pick<typeof db, "$transaction" | "$executeRawUnsafe">;
let nativePrototype: NativeDatabaseBoundary | undefined;
let nativeTransaction: NativeDatabaseBoundary["$transaction"] | undefined;
let nativeExecute: NativeDatabaseBoundary["$executeRawUnsafe"] | undefined;
const nativeTransactions: { leases: number; afterCommit?: () => Promise<void> } = { leases: 0 };
async function afterNativeRead() {
    const hook = nativeTransactions.afterCommit;
    nativeTransactions.afterCommit = undefined;
    await hook?.();
}

let harness: LightSqliteHarness;
let previousLogLevel: string;
beforeAll(async () => {
    previousLogLevel = logger.level;
    // Phase observations use the real logging boundary, whose debug gate is explicit.
    logger.level = "debug";
    harness = await createLightSqliteHarness({ tempDirPrefix: "happier-run-list-keys-",
        env: { HAPPIER_WEB_LATENCY_TRACE: "1" } });
    const client: unknown = Reflect.get(db, "_originalClient");
    if (!client || typeof client !== "object") throw new Error("Native Prisma test boundary unavailable");
    const prototype: unknown = Object.getPrototypeOf(client);
    if (!prototype || typeof prototype !== "object" || !("$transaction" in prototype)
        || typeof prototype.$transaction !== "function" || !("$executeRawUnsafe" in prototype)
        || typeof prototype.$executeRawUnsafe !== "function") throw new Error("Native Prisma prototype unavailable");
    // Narrow the validated, actually loaded native client boundary, not a second module instance.
    nativePrototype = prototype as NativeDatabaseBoundary;
    nativeTransaction = nativePrototype.$transaction;
    nativeExecute = nativePrototype.$executeRawUnsafe;
    nativePrototype.$transaction = new Proxy(nativeTransaction, {
        async apply(target, receiver, args) {
            nativeTransactions.leases++;
            let result: unknown;
            try { result = await Reflect.apply(target, receiver, args); }
            finally { nativeTransactions.leases--; }
            await afterNativeRead();
            return result;
        },
    });
    nativePrototype.$executeRawUnsafe = new Proxy(nativeExecute, {
        async apply(target, receiver, args) {
            const sql = typeof args[0] === "string" ? args[0].trim().toUpperCase() : "";
            const result: unknown = await Reflect.apply(target, receiver, args);
            if (sql === "BEGIN DEFERRED;") nativeTransactions.leases++;
            if (sql === "ROLLBACK;") {
                nativeTransactions.leases--;
                await afterNativeRead();
            }
            return result;
        },
    });
}, 180_000);
afterAll(async () => {
    logger.level = previousLogLevel;
    if (nativePrototype && nativeTransaction && nativeExecute) {
        nativePrototype.$transaction = nativeTransaction;
        nativePrototype.$executeRawUnsafe = nativeExecute;
    }
    if (harness) await harness.close();
});

it('reads the REST Run disposition trail only on the first page and preserves its identities on refresh', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const automation = await db.automation.create({ data: { accountId: account.id, name: 'Trigger history',
        targetType: null, templateCiphertext: '{}' } });
    const triggerId = AutomationTriggerIdSchema.parse(crypto.randomUUID());
    const runIds = [crypto.randomUUID(), crypto.randomUUID()];
    const observedAt = new Date(Date.UTC(2026, 10, 1));
    await db.automationRun.createMany({ data: runIds.map((id, index) => {
        const time = new Date(observedAt.getTime() + index);
        return { id, accountId: account.id, linkedAccountId: account.id, automationId: automation.id, originKind: 'automation', state: 'failed',
            ...encodeAutomationRunCause({ kind: 'manual', invokedAt: time.getTime() }),
            createdAt: time, scheduledAt: time, dueAt: time };
    }) });
    await inTx(tx => appendAutomationTriggerDispositionsInTx(tx, { accountId: account.id, observedAt, entries: [
        { automationId: automation.id, triggerId, disposition: 'filter_rejected' },
    ] }));

    const app = createAuthenticatedTestApp();
    registerAutomationV3Routes(app);
    await app.ready();
    let dispositionReads = 0;
    const writes: string[] = [];
    const stop = observeSqliteRequests({ before: request => {
        if (request.action === 'queryRaw' && request.rawSql?.includes('AutomationTriggerDisposition')) dispositionReads++;
        if (request.action === 'executeRaw' || /^(create|update|delete|upsert)/.test(request.action)) writes.push(request.action);
    } });
    const read = async (cursor?: string) => {
        const query = new URLSearchParams({ limit: '1', ...(cursor === undefined ? {} : { cursor }) });
        const response = await app.inject({ method: 'GET', url: `/v3/automations/${automation.id}/runs?${query}`,
            headers: { 'x-test-user-id': account.id } });
        expect(response.statusCode, response.body).toBe(200);
        return AutomationV3RunListResponseSchema.parse(response.json());
    };
    try {
        const first = await read();
        expect(first.runs.map(run => run.id)).toEqual([runIds[1]]);
        expect(first.dispositions).toEqual([expect.objectContaining({ triggerId, disposition: 'filter_rejected' })]);
        expect(dispositionReads).toBe(1);
        if (first.nextCursor === null) throw new Error('Expected the second Run page');

        const second = await read(first.nextCursor);
        expect(second.runs.map(run => run.id)).toEqual([runIds[0]]);
        expect(second.dispositions).toBeUndefined();
        expect(dispositionReads).toBe(1);
        expect((await read()).dispositions).toEqual(first.dispositions);
        expect(dispositionReads).toBe(2);
        expect(writes).toEqual([]);
    } finally {
        stop();
        await app.close();
    }
});

it("filters trigger history before paging and binds continuation to that trigger through the storage route", async () => {
    const owner = await db.account.create({ data: { encryptionMode: "plain" } });
    const other = await db.account.create({ data: { encryptionMode: "plain" } });
    const viewer = await db.account.create({ data: { encryptionMode: "plain" } });
    const team = await db.team.create({ data: { name: "Trigger history" } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: viewer.id, role: "member" } });
    const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
        header: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: "workflow-definition.v1" }))),
        body: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({}))),
        dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)) } });
    await db.artifactGrant.create({ data: { principalKind: 'team', artifactId: artifact.id, teamId: team.id,
        accessLevel: "view", createdByAccountId: owner.id } });
    const automation = await db.automation.create({ data: { accountId: owner.id, name: "Trigger history",
        targetType: null, templateCiphertext: "{}" } });
    const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id, metadata: "{}" } });
    const triggerId = AutomationTriggerIdSchema.parse(crypto.randomUUID());
    const siblingTriggerId = AutomationTriggerIdSchema.parse(crypto.randomUUID());
    const runIds = Array.from({ length: 4 }, () => crypto.randomUUID());
    const occurrenceAt = (index: number) => Date.UTC(2026, 10, 1, 0, 0, index);
    const occurrence = (index: number, selectedTriggerId = triggerId) => ({
        triggerId: selectedTriggerId,
        occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: selectedTriggerId,
            evidence: { v: 1, kind: "schedule", scheduledFor: occurrenceAt(index) } }),
    });
    const filtered = filteredEventOccurrenceId(occurrence(6));
    const refusal = eventOccurrenceDispositionId(occurrence(7), 'noEnabledAssignment');
    const bare = eventOccurrenceDispositionId(occurrence(8));
    await db.automationRun.createMany({ data: runIds.map((id, index) => {
        const selectedTriggerId = [triggerId, siblingTriggerId, triggerId, null][index];
        const occurredAt = occurrenceAt(index);
        return { id, accountId: owner.id, linkedAccountId: owner.id, automationId: automation.id, originKind: "automation", state: "failed",
            sourceArtifactId: artifact.id, visibleTeamId: index === 2 ? team.id : null,
            ...encodeAutomationRunCause(selectedTriggerId ? { kind: "trigger", triggerId: selectedTriggerId,
                triggerKind: "schedule", triggerRevision: 0, occurredAt,
                occurrenceKey: occurrence(index, selectedTriggerId).occurrenceKey,
                evidence: { scheduledFor: occurredAt } } : { kind: "manual", invokedAt: occurredAt }),
            createdAt: new Date(occurredAt), scheduledAt: new Date(occurredAt), dueAt: new Date(occurredAt),
            workflowCustodyState: "settled", workflowAcceptedSnapshotEnvelope: "unopened retained content" };
    }) });
    await db.automationRunAssignment.createMany({ data: runIds.map(runId => ({ runId, machineId: machine.id, priority: 0 })) });
    const observedAt = new Date(Date.UTC(2026, 10, 1, 0, 0, 5));
    await inTx(tx => appendAutomationTriggerDispositionsInTx(tx, { accountId: owner.id, observedAt, entries: [
        { automationId: automation.id, triggerId, id: filtered, disposition: 'filter_rejected' },
        { automationId: automation.id, triggerId, id: refusal, disposition: 'source_unavailable', reasonCode: 'noEnabledAssignment' },
        { automationId: automation.id, triggerId, id: bare, disposition: 'no_matching_event' },
        { automationId: automation.id, triggerId, runId: runIds[2]! },
        { automationId: automation.id, triggerId: siblingTriggerId, disposition: 'source_unavailable' },
    ] }));
    const app = createAuthenticatedTestApp();
    registerWorkflowRunStorageRoutes(app);
    await app.ready();
    const read = (request: object, accountId = owner.id) => app.inject({ method: "POST",
        url: "/v3/automations/runs/workflow-storage", headers: { "x-test-user-id": accountId },
        payload: { operation: "list", request: { automationId: automation.id, ...request }, pageByteLimit: 1_000_000 } });
    try {
        let historyQueries = 0;
        const stop = observeSqliteRequests({ before: request => {
            if (request.action === 'queryRaw' && request.rawSql?.includes('AutomationTriggerDisposition')) historyQueries++;
        } });
        const firstResponse = await read({ triggerId, includeTriggerDispositions: true, limit: 1 }).finally(stop);
        expect(firstResponse.statusCode, firstResponse.body).toBe(200);
        expect(historyQueries).toBe(1);
        const first: Awaited<ReturnType<typeof listWorkflowRuns>> = firstResponse.json();
        expect(first.runs.map(run => run.id)).toEqual([runIds[2]]);
        expect(first.triggerDispositions).toHaveLength(4);
        expect(first.triggerDispositions).toEqual(expect.arrayContaining([
            expect.objectContaining({ triggerId, disposition: 'failed', runId: runIds[2], observedAt: observedAt.getTime() }),
            expect.objectContaining({ id: filtered, triggerId, disposition: 'filter_rejected', contentLocked: false }),
        ]));
        for (const [index, retainedId] of [[2, undefined], [6, filtered], [7, refusal], [8, bare], [9, undefined]] as const) {
            const response = await read({ ...occurrence(index), includeTriggerDispositions: true });
            expect(response.statusCode, response.body).toBe(200);
            const exact: Awaited<ReturnType<typeof listWorkflowRuns>> = response.json();
            const retained = first.triggerDispositions?.filter(entry => index === 2 ? entry.runId === runIds[2] : entry.id === retainedId);
            expect.soft(exact.runs.map(run => run.id), `occurrence ${index}`).toEqual(index === 2 ? [runIds[2]] : []);
            expect.soft(exact.triggerDispositions, `occurrence ${index}`).toEqual(retained);
        }
        expect(first.nextCursor).toBeTypeOf("string");
        const secondResponse = await read({ triggerId, limit: 1, cursor: first.nextCursor });
        expect(secondResponse.statusCode, secondResponse.body).toBe(200);
        expect(secondResponse.json()).toMatchObject({ runs: [{ id: runIds[0] }] });
        expect(secondResponse.json().nextCursor).toBeUndefined();
        expect(secondResponse.json().triggerDispositions).toBeUndefined();
        expect((await read({ triggerId: siblingTriggerId })).json()).toMatchObject({ runs: [{ id: runIds[1] }] });
        expect((await read({ triggerId: crypto.randomUUID() })).json()).toMatchObject({ runs: [] });
        expect((await read({ triggerId, includeTriggerDispositions: true }, other.id)).json()).toMatchObject({ runs: [], triggerDispositions: [] });
        const teamResponse = await read({ triggerId, includeTriggerDispositions: true }, viewer.id);
        expect(teamResponse.statusCode, teamResponse.body).toBe(200);
        expect(teamResponse.json().runs.map((run: { id: string }) => run.id)).toEqual([runIds[2]]);
        expect(teamResponse.json().triggerDispositions).toEqual([expect.objectContaining({ triggerId, runId: runIds[2] })]);
        await db.artifactGrant.deleteMany({ where: { principalKind: 'team', artifactId: artifact.id, teamId: team.id } });
        expect((await read({ triggerId, includeTriggerDispositions: true }, viewer.id)).json()).toMatchObject({ runs: [], triggerDispositions: [] });
        expect((await read({})).json().runs.map((run: { id: string }) => run.id)).toEqual([...runIds].reverse());
        expect((await read({ triggerId: siblingTriggerId, cursor: first.nextCursor })).statusCode).toBe(422);
        expect((await read({ cursor: first.nextCursor })).statusCode).toBe(422);
        const runId = runIds[0]!;
        const accepted = await materializeWorkflowAcceptedSnapshotFixture({
            definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: "wait", id: "answer",
                document: { text: "Answer", references: [], attachments: [] }, result: { kind: "text" } }] },
            context: { source: { kind: "inline" }, inputs: {}, machineId: machine.id, executionTarget: { kind: "session" },
                workspaceTarget: { project: { machineId: machine.id, directory: "/repo", checkoutRootPath: "/repo" } },
                origin: { kind: "direct" }, authorization: { principal: { kind: "host" } } },
        });
        const binding = { v: 1 as const, accountId: owner.id, runId };
        const { acceptedEnvelope, displayEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({
            mode: "plain", accountId: owner.id, runId, acceptedSnapshot: accepted,
        });
        const resultEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({
            mode: "plain", binding: { ...binding, purpose: "final_result" },
            finalResult: { kind: "happier.workflow-final-result.v1", result: { kind: "text", value: "kept" },
                producerInvocation: { recordId: "handoff" } },
        }));
        await db.automationRun.update({ where: { id: runId }, data: {
            state: "succeeded", workflowAcceptedSnapshotEnvelope: acceptedEnvelope, workflowDisplaySummaryEnvelope: displayEnvelope, resultEnvelope,
        } });
        const selection = { sourceArtifactId: artifact.id, origin: "automation", triggerId };
        expect((await read(selection)).json()).not.toHaveProperty("assignmentResultEnvelopesByRunId");
        const selected = { ...selection, includeAssignmentLinks: true };
        const linked = await read(selected);
        expect(linked.statusCode, linked.body).toBe(200);
        const expected = { [runId]: resultEnvelope };
        expect(linked.json().acceptedEnvelopesByRunId).toEqual({});
        expect(linked.json().assignmentResultEnvelopesByRunId).toEqual(expected);
        expect((await read({ ...selected, runIds: [runId] })).json()).toMatchObject({
            runs: [{ id: runId }], assignmentResultEnvelopesByRunId: expected,
        });
        expect((await read(selected, other.id)).json()).toMatchObject({ runs: [] });
        expect((await read(selected, other.id)).json()).not.toHaveProperty("assignmentResultEnvelopesByRunId");
        expect((await read({ ...selected, projection: "membership" })).statusCode).toBe(400);
    } finally { await app.close(); }
});

it("reads only handoff envelopes for 200 finished assignments with the bundled Triage contract", async () => {
    const owner = await db.account.create({ data: { encryptionMode: "plain" } });
    const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id, metadata: "{}" } });
    const sourceArtifactId = crypto.randomUUID();
    const automation = await db.automation.create({ data: {
        accountId: owner.id, name: "Assignment result cost", targetType: null, templateCiphertext: "{}",
    } });
    const triggerId = AutomationTriggerIdSchema.parse(crypto.randomUUID());
    const definition = getWorkflowStarterExamplesV1().find(example => example.key === ASSIGNMENT_FIX_STARTER_KEY_V1)!.definition;
    const manifest = fileURLToPath(new URL("../../../../cli/assets/bundled-plugin-manifests/triage.json", import.meta.url));
    const { inputSchema, outputSchema } = withIndexedBundledDeclaration(manifest, (_, read) => {
        const action = "sessions/run-configured-v1";
        return { inputSchema: StrictJsonValueSchema.parse(read("inputSchema")[action]),
            outputSchema: StrictJsonValueSchema.parse(read("resultSchema")[action]) };
    });
    if (outputSchema === null || typeof outputSchema !== "object") throw new Error("Missing the Triage action result schema");
    const entryRef = { source: { pluginId: "happier.scm.forge.github", localId: "github-issues" }, kindId: "issue",
        collisionScope: "github:123", entryId: "100" };
    const accepted = await materializeWorkflowAcceptedSnapshotFixture({
        definition,
        context: { source: { kind: "automation", automationId: automation.id },
            inputs: { [ASSIGNED_ISSUE_INPUT_V1]: { entryRef }, [ASSIGNMENT_RESPONDER_INPUT_V1]: { kind: "configured" } },
            machineId: machine.id, executionTarget: { kind: "session" },
            workspaceTarget: { project: { machineId: machine.id, directory: "/repo", checkoutRootPath: "/repo" } },
            authorization: { principal: { kind: "host" } } },
        effects: { readActionContract: async () => ({ inputSchema, outputSchema }) },
    });
    const runIds = Array.from({ length: 200 }, () => crypto.randomUUID());
    const sampleRunId = runIds[0]!;
    const sample = sealWorkflowRunAcceptedEnvelopesV1({
        mode: "plain", accountId: owner.id, runId: sampleRunId, acceptedSnapshot: accepted,
    });
    const validateResult = compilePluginJsonSchema(outputSchema);
    for (const [index, runId] of runIds.entries()) {
        const occurredAt = Date.UTC(2026, 10, 1, 0, index);
        const value = { v: 1, handoff: { kind: "sendResult", session: { serverId: "home", sessionId: runId },
            result: { status: "accepted", localId: "assignment-input" } } };
        expect(validateResult(value)).toBe(true);
        const resultEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({
            mode: "plain", binding: { v: 1, purpose: "final_result", accountId: owner.id, runId },
            finalResult: { kind: "happier.workflow-final-result.v1", result: { kind: "json", value },
                producerInvocation: { recordId: "handoff" } },
        }));
        await db.automationRun.create({ data: {
            id: runId, accountId: owner.id, linkedAccountId: owner.id, automationId: automation.id, originKind: "automation",
            workflowCustodyState: "settled", state: "succeeded", sourceArtifactId,
            createdAt: new Date(occurredAt), startedAt: new Date(occurredAt), finishedAt: new Date(occurredAt),
            scheduledAt: new Date(occurredAt), dueAt: new Date(occurredAt),
            ...encodeAutomationRunCause({ kind: "trigger", triggerId, triggerKind: "schedule", triggerRevision: 0, occurredAt,
                occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: "schedule", scheduledFor: occurredAt } }),
                evidence: { scheduledFor: occurredAt } }),
            // Same admitted program with a different plain-envelope Run binding for each row.
            workflowAcceptedSnapshotEnvelope: sample.acceptedEnvelope.replace(sampleRunId, runId),
            workflowDisplaySummaryEnvelope: sample.displayEnvelope.replace(sampleRunId, runId),
            resultEnvelope,
        } });
    }

    let acceptedBytesBefore = 0;
    let resultBytesBefore = 0;
    let resultBytesAfter = 0;
    let programReadsAfter = 0;
    let resultReadsAfter = 0;
    let cursor: string | undefined;
    // The Work client asks for 50 rows. Replay the previous SQL selection for
    // the same rows to measure bytes returned by SQLite, before page trimming.
    const pageSize = 50;
    for (let offset = 0; offset < runIds.length; offset += pageSize) {
        const stop = observeSqliteRequests({ before: request => {
            if (request.model !== "AutomationRun") return;
            if (selectsField(request, "workflowAcceptedSnapshotEnvelope")) programReadsAfter++;
            if (selectsField(request, "resultEnvelope")) resultReadsAfter++;
        } });
        const page = await listWorkflowRuns({ accountId: owner.id, sourceArtifactId, triggerId, origin: "automation",
            includeAssignmentLinks: true, limit: pageSize, cursor, pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
        }).finally(stop);
        expect(page.runs).toHaveLength(pageSize);
        expect(page.acceptedEnvelopesByRunId).toEqual({});
        const handoffs = Object.values(page.assignmentResultEnvelopesByRunId ?? {});
        expect(handoffs).toHaveLength(pageSize);
        resultBytesAfter += handoffs.reduce((bytes, value) => bytes + Buffer.byteLength(value), 0);
        const previous = await db.automationRun.findMany({
            where: { id: { in: page.runs.map(run => run.id) } },
            select: { workflowAcceptedSnapshotEnvelope: true, resultEnvelope: true, resultEnvelopeBytes: true },
        });
        for (const row of previous) {
            acceptedBytesBefore += Buffer.byteLength(row.workflowAcceptedSnapshotEnvelope ?? "");
            resultBytesBefore += Buffer.byteLength(row.resultEnvelope ?? "") + (row.resultEnvelopeBytes?.byteLength ?? 0);
        }
        cursor = page.nextCursor;
    }
    expect(cursor).toBeUndefined();
    expect(programReadsAfter).toBe(0);
    expect(resultReadsAfter).toBe(4);
    expect(resultBytesAfter).toBe(resultBytesBefore);
    console.info("Workflow assignment SQLite selected envelope bytes for 200 finished Runs", {
        acceptedBytesBefore, resultBytesBefore, before: acceptedBytesBefore + resultBytesBefore,
        acceptedBytesAfter: 0, resultBytesAfter, after: resultBytesAfter,
    });
}, 120_000);


it('shows all five bodyless trigger outcomes only to the selected Workflow Team and wakes that Team', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
    const viewer = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
    const other = await db.account.create({ data: { encryptionMode: 'plain' } });
    const team = await db.team.create({ data: { name: 'Selected trigger audience' } });
    const otherTeam = await db.team.create({ data: { name: 'Other Workflow viewers' } });
    await db.teamMembership.createMany({ data: [
        { teamId: team.id, accountId: viewer.id, role: 'member' },
        { teamId: otherTeam.id, accountId: other.id, role: 'member' },
    ] });
    const artifact = await db.artifact.create({ data: {
        id: crypto.randomUUID(), accountId: owner.id, kind: 'workflow-definition.v1', header: new Uint8Array([1]),
        body: new Uint8Array([2]), dataEncryptionKey: new Uint8Array([3]),
    } });
    await db.artifactGrant.createMany({ data: [team.id, otherTeam.id].map(teamId => ({
        principalKind: 'team', artifactId: artifact.id, teamId, accessLevel: 'view', createdByAccountId: owner.id,
    })) });
    const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
        v: 2, templateVersion: 1, workflow: { t: 'encrypted', c: 'retained private recipe' },
        visibleTeamId: team.id, triggerEvidence: null,
    });
    if (recipe.kind !== 'available') throw new Error('Expected the encrypted stored recipe fixture');
    const automation = await db.automation.create({ data: {
        accountId: owner.id, name: 'Watch', workflowDefinitionId: artifact.id, templateCiphertext: recipe.serialized,
    } });
    const triggerId = AutomationTriggerIdSchema.parse(crypto.randomUUID());
    const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(crypto.randomUUID());
    const eventRef = FOLDER_FILE_ARRIVED_EVENT_REF_V1;
    const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id, metadata: 'test' } });
    await db.automationTrigger.create({ data: { id: triggerId, automationId: automation.id, kind: 'pluginEvent',
        eventPluginId: eventRef.pluginId, eventLocalId: eventRef.localId, sourceSelectorId, sourceContractVersion: 1,
        observationTransport: 'checkpointedPull', watcherMachineId: machine.id, watcherMachineInstallationId: 'installation',
        watcherPluginId: eventRef.pluginId, watcherMaterializationId: 'materialization', definitionEnvelope: 'opaque trigger',
    } });
    const observedAt = new Date(Date.UTC(2026, 10, 1));
    const succeededId = crypto.randomUUID();
    const failedId = crypto.randomUUID();
    const privatePath = 'private.pdf';
    const material = { type: 'legacy' as const, secret: tweetnacl.randomBytes(32) };
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });
    const eventCiphertexts: string[] = [];
    await db.automationRun.createMany({ data: [
        { id: succeededId, state: 'succeeded' as const }, { id: failedId, state: 'failed' as const },
    ].map((run, index) => {
        const time = new Date(observedAt.getTime() + index);
        const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({ eventRef, sourceSelectorId,
            occurrenceId: run.id, occurredAt: time.getTime(), payload: { relativePath: privatePath } });
        const envelope = sealAutomationOccurrenceTriggerEvidenceEnvelopeV1({ material, writePolicy, evidence, randomBytes: tweetnacl.randomBytes });
        if (envelope.t !== 'encrypted') throw new Error('Expected encrypted Event evidence');
        eventCiphertexts.push(envelope.c);
        return { ...run, accountId: owner.id, linkedAccountId: owner.id, automationId: automation.id, originKind: 'automation',
            sourceArtifactId: artifact.id, visibleTeamId: team.id,
            ...encodeAutomationRunCause({ kind: 'trigger', triggerId, triggerKind: 'pluginEvent', triggerRevision: 0,
                occurredAt: time.getTime(), evidence: { eventRef, sourceSelectorId },
                occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }) }),
            createdAt: time, scheduledAt: time, dueAt: time, startedAt: time, finishedAt: time,
            triggerEvidenceEnvelope: JSON.stringify(envelope),
            occurrenceEvidenceEqualityTag: deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1({
                material, accountId: owner.id, automationId: automation.id, triggerId, evidence,
            }),
            workflowCustodyState: 'settled', workflowAcceptedSnapshotEnvelope: 'unopened retained content' };
    }) });
    await db.automationRunAssignment.createMany({ data: [succeededId, failedId].map(runId => ({ runId, machineId: machine.id, priority: 0 })) });
    const newDispositionEntries = [
        { automationId: automation.id, triggerId, disposition: 'filter_rejected' as const,
            filterRuleIndex: 1 },
        { automationId: automation.id, triggerId, disposition: 'no_matching_event' as const },
        { automationId: automation.id, triggerId, disposition: 'source_unavailable' as const },
        { automationId: automation.id, triggerId, runId: succeededId },
        { automationId: automation.id, triggerId, runId: failedId },
    ];
    const legacy = await db.automationTriggerDisposition.create({ data: {
        automationId: automation.id, triggerId, observedAt: new Date(observedAt.getTime() - 1),
        disposition: 'source_unavailable', reasonCode: 'legacy_without_recorded_scope',
    } });
    const record = (disposition: 'filter_rejected' | 'source_unavailable') => inTx(tx => appendAutomationTriggerDispositionsInTx(tx, {
        accountId: owner.id, observedAt, sourceMachineId: machine.id, entries: [{ automationId: automation.id, triggerId, disposition }],
    }));
    await inTx(tx => appendAutomationTriggerDispositionsInTx(tx, {
        accountId: owner.id, observedAt, sourceMachineId: machine.id, entries: newDispositionEntries,
    }));

    const app = createAuthenticatedTestApp();
    registerWorkflowRunStorageRoutes(app);
    await app.ready();
    const requestHistory = (accountId: string, machineId?: string) => app.inject({
        method: 'POST', url: '/v3/automations/runs/workflow-storage', headers: { 'x-test-user-id': accountId },
        payload: { operation: 'list', pageByteLimit: 1_000_000,
            request: { automationId: automation.id, triggerId, includeTriggerDispositions: true,
                ...(machineId ? { machineId } : {}) } },
    });
    const read = async (accountId: string, machineId?: string): Promise<Awaited<ReturnType<typeof listWorkflowRuns>>> => {
        const response = await requestHistory(accountId, machineId);
        expect(response.statusCode, response.body).toBe(200);
        return response.json();
    };
    const readWakes = () => db.accountChange.findMany({ where: {
        kind: 'automation', entityId: buildAutomationTriggerDispositionChangeEntityIdV1(triggerId),
    }, orderBy: { accountId: 'asc' }, select: { accountId: true, cursor: true } });
    try {
        const own = await read(owner.id);
        expect(own.runs.map(run => run.id).sort()).toEqual([succeededId, failedId].sort());
        const matching = own.triggerDispositions ?? [];
        expect(matching).toHaveLength(6);
        expect(matching.every(entry => entry.triggerId === triggerId && entry.contentLocked)).toBe(true);
        expect(matching).toEqual(expect.arrayContaining([
            expect.objectContaining({ disposition: 'filter_rejected', filterRuleIndex: 1 }),
            expect.objectContaining({ disposition: 'no_matching_event' }),
            expect.objectContaining({ disposition: 'source_unavailable' }),
            expect.objectContaining({ disposition: 'admitted_ran', runId: succeededId }),
            expect.objectContaining({ disposition: 'failed', runId: failedId }),
        ]));
        const teamRead = await read(viewer.id);
        expect(teamRead.runs.map(run => run.id).sort()).toEqual([succeededId, failedId].sort());
        expect(teamRead.triggerDispositions).toEqual(matching);
        const machineRead = await read(viewer.id, machine.id);
        expect(machineRead.runs.map(run => run.id).sort()).toEqual([succeededId, failedId].sort());
        const originalScope = matching.filter(entry => entry.id !== legacy.id);
        expect(machineRead.triggerDispositions).toEqual(originalScope);
        const unrelatedMachine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id, metadata: 'test' } });
        expect(await read(viewer.id, unrelatedMachine.id)).toMatchObject({ runs: [], triggerDispositions: [] });
        expect(await read(other.id, machine.id)).toMatchObject({ runs: [], triggerDispositions: [] });
        const teamPayload = JSON.stringify(teamRead);
        expect(teamPayload).not.toContain(privatePath);
        expect(eventCiphertexts.some(ciphertext => teamPayload.includes(ciphertext))).toBe(false);
        expect(await read(other.id)).toMatchObject({ runs: [], triggerDispositions: [] });
        const wakes = await readWakes();
        expect(wakes.map(wake => wake.accountId).sort()).toEqual([owner.id, viewer.id].sort());
        expect((await read(viewer.id)).triggerDispositions).toEqual(matching);
        expect(await readWakes()).toEqual(wakes);

        // The trigger stays on the authored Machine even after a retained Run is assigned elsewhere.
        await db.automationRunAssignment.updateMany({ where: { runId: failedId, machineId: machine.id },
            data: { machineId: unrelatedMachine.id } });
        const afterAssignment = await read(viewer.id, machine.id);
        expect(afterAssignment.runs.map(run => run.id)).toEqual([succeededId]);
        expect(afterAssignment.triggerDispositions).toEqual(originalScope.filter(entry => entry.runId !== failedId));
        expect((await read(viewer.id)).triggerDispositions).toEqual(matching);

        await db.automationTrigger.update({ where: { id: triggerId }, data: {
            watcherMachineId: unrelatedMachine.id, revision: { increment: 1 },
        } });
        const afterMove = await read(viewer.id, machine.id);
        expect(afterMove.triggerDispositions).toEqual(originalScope.filter(entry => entry.runId !== failedId));
        const newScope = await read(viewer.id, unrelatedMachine.id);
        expect(newScope.triggerDispositions).toEqual([expect.objectContaining({ runId: failedId })]);

        const newRecipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
            v: 2, templateVersion: 1, workflow: { t: 'encrypted', c: 'retained private recipe' },
            visibleTeamId: otherTeam.id, triggerEvidence: null,
        });
        if (newRecipe.kind !== 'available') throw new Error('Expected the new selected Team');
        await db.automation.update({ where: { id: automation.id }, data: { templateCiphertext: newRecipe.serialized } });
        await inTx(tx => appendAutomationTriggerDispositionsInTx(tx, {
            accountId: owner.id, observedAt: new Date(observedAt.getTime() + 1), sourceMachineId: unrelatedMachine.id,
            entries: [{ automationId: automation.id, triggerId, disposition: 'source_unavailable', reasonCode: 'new_source_scope' }],
        }));
        expect((await read(other.id, unrelatedMachine.id)).triggerDispositions).toEqual([
            expect.objectContaining({ reasonCode: 'new_source_scope' }),
        ]);
        expect((await read(other.id, machine.id)).triggerDispositions).toEqual([]);
        expect((await read(owner.id, machine.id)).triggerDispositions).toEqual(
            originalScope.filter(entry => entry.runId !== failedId),
        );
        expect((await read(viewer.id, machine.id)).triggerDispositions).toEqual([
            expect.objectContaining({ runId: succeededId }),
        ]);

        await db.artifactGrant.deleteMany({ where: { artifactId: artifact.id, teamId: team.id } });
        await record('source_unavailable');
        expect(await read(viewer.id)).toMatchObject({ runs: [], triggerDispositions: [] });
        expect((await readWakes()).find(wake => wake.accountId === viewer.id))
            .toEqual(wakes.find(wake => wake.accountId === viewer.id));
    } finally { await app.close(); }
});

it("reports only actually started Runs as last run for Library and Habits, preserving unstarted history", async () => {
    const owner = await db.account.create({ data: { encryptionMode: "plain" } });
    const source = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
        header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
    const [automation, neverStarted] = await Promise.all(["Started", "Never started"].map(name =>
        db.automation.create({ data: { accountId: owner.id, name, targetType: null, templateCiphertext: "{}" } })));
    const createdAt = new Date("2026-10-30T08:00:00.000Z");
    const latestStart = new Date(createdAt.getTime() + 60_000);
    const startedId = crypto.randomUUID();
    const queuedId = crypto.randomUUID();
    // Only public retained metadata is needed; private content must not be opened.
    const retainedRuns = [
        { id: startedId, automationId: automation.id, state: "failed", createdAt, startedAt: latestStart },
        { id: crypto.randomUUID(), automationId: automation.id, state: "succeeded",
            createdAt: new Date(createdAt.getTime() + 1_000), startedAt: new Date(createdAt.getTime() + 30_000) },
        { id: crypto.randomUUID(), automationId: automation.id, state: "cancelled",
            createdAt: new Date(createdAt.getTime() + 90_000), startedAt: null },
        { id: queuedId, automationId: automation.id, state: "queued",
            createdAt: new Date(createdAt.getTime() + 100_000), startedAt: null },
        { id: crypto.randomUUID(), automationId: neverStarted.id, state: "skipped",
            createdAt: new Date(createdAt.getTime() + 120_000), startedAt: null },
    ] satisfies Pick<Prisma.AutomationRunCreateManyInput, "id" | "automationId" | "state" | "createdAt" | "startedAt">[];
    await db.automationRun.createMany({ data: retainedRuns.map(row => ({ ...row, accountId: owner.id, linkedAccountId: owner.id, sourceArtifactId: source.id, originKind: "automation",
        causeKind: "manual", causeOccurredAt: row.createdAt, scheduledAt: row.createdAt, dueAt: row.createdAt,
        workflowCustodyState: row.state === "queued" ? "pending" : "settled",
        workflowAcceptedSnapshotEnvelope: "unopened private content" } satisfies Prisma.AutomationRunCreateManyInput)) });
    const habits = await summarizeWorkflowRuns({ accountId: owner.id,
        automationIds: [automation.id, neverStarted.id], pageByteLimit: 1_000_000 });
    expect(habits.automationSummaries).toMatchObject([
        { automationId: automation.id, lastRun: { id: startedId, state: "failed", startedAt: latestStart.toISOString() } },
        { automationId: neverStarted.id, lastRun: null },
    ]);
    const library = await summarizeWorkflowRuns({ accountId: owner.id, sourceArtifactIds: [source.id],
        recent: 1, pageByteLimit: 1_000_000 });
    expect(library.summaries[0]?.lastRun).toMatchObject({ runId: startedId, state: "failed", startedAt: latestStart.toISOString() });
    expect(library.summaries[0]?.recent).toMatchObject([{ state: "skipped" }]);
});

it("reports a legacy started Run through the same public Automation summary", async () => {
    const owner = await db.account.create({ data: { encryptionMode: "plain" } });
    const automation = await db.automation.create({ data: { accountId: owner.id, name: "Legacy started",
        targetType: null, templateCiphertext: "{}" } });
    const startedAt = new Date("2026-10-30T08:01:00.000Z");
    const run = await db.automationRun.create({ data: { id: crypto.randomUUID(), accountId: owner.id, linkedAccountId: owner.id, automationId: automation.id,
        originKind: "automation", causeKind: "manual", causeOccurredAt: startedAt,
        state: "failed", startedAt, scheduledAt: startedAt, dueAt: startedAt } });
    const result = await summarizeWorkflowRuns({ accountId: owner.id, automationIds: [automation.id], pageByteLimit: 1_000_000 });
    expect(result.automationSummaries).toMatchObject([{ automationId: automation.id,
        lastRun: { id: run.id, state: "failed", workflowCustodyState: null, startedAt: startedAt.toISOString() } }]);
});

it("projects the summary-derived Automation timestamp for existing definition clients", async () => {
    const owner = await db.account.create({ data: { encryptionMode: "plain" } });
    const retainedTimestamp = new Date("2026-10-29T08:00:00.000Z");
    const automation = await db.automation.create({ data: { accountId: owner.id, name: "Existing client",
        targetType: "new_session", templateVersion: 1, lastRunAt: retainedTimestamp,
        templateCiphertext: JSON.stringify({ kind: "happier_automation_template_plain_v1", payload: { prompt: "Legacy work" } }) } });
    const startedAt = new Date("2026-10-30T08:01:00.000Z");
    await db.automationRun.create({ data: { id: crypto.randomUUID(), accountId: owner.id, linkedAccountId: owner.id, automationId: automation.id,
        originKind: "automation", causeKind: "manual", causeOccurredAt: startedAt,
        state: "failed", startedAt, scheduledAt: startedAt, dueAt: startedAt } });
    const app = createAuthenticatedTestApp();
    registerAutomationV3Routes(app);
    await app.ready();
    try {
        const response = await app.inject({ method: "POST", url: "/v3/automations/query",
            headers: { "x-test-user-id": owner.id }, payload: {} });
        expect(response.statusCode, response.body).toBe(200);
        expect(AutomationDefinitionListResponseSchema.parse(response.json()).automations)
            .toMatchObject([{ id: automation.id, lastRunAt: startedAt.getTime() }]);
        expect((await db.automation.findUniqueOrThrow({ where: { id: automation.id } })).lastRunAt).toEqual(retainedTimestamp);
    } finally { await app.close(); }
});

it("applies terminal consequences without rewriting the authored Automation timestamp", async () => {
    const owner = await db.account.create({ data: { encryptionMode: "plain" } });
    const retainedTimestamp = new Date("2026-10-29T08:00:00.000Z");
    const automation = await db.automation.create({ data: { accountId: owner.id, name: "Terminal consequences",
        targetType: null, templateCiphertext: "{}", lastRunAt: retainedTimestamp } });
    const now = new Date("2026-10-30T08:00:00.000Z");
    const run = await db.automationRun.create({ data: { id: crypto.randomUUID(), accountId: owner.id, linkedAccountId: owner.id,
        automationId: automation.id, originKind: "automation", causeKind: "manual", causeOccurredAt: now,
        state: "failed", startedAt: now, finishedAt: now, scheduledAt: now, dueAt: now,
        workflowCustodyState: "settled" } });
    let definitionWrites = 0;
    const stop = observeSqliteRequests({ before: request => {
        if (request.model === "Automation" && ["updateOne", "updateMany"].includes(request.action)) definitionWrites++;
    } });
    try {
        await inTx(tx => applyAutomationRunTerminalEffectsTx({ tx, accountId: owner.id, runId: run.id,
            previousState: "running", state: "failed", now }));
    } finally { stop(); }
    expect(definitionWrites).toBe(0);
    expect(await db.automationRunEvent.findMany({ where: { runId: run.id }, select: { type: true } }))
        .toEqual([{ type: "run_failed" }]);
    expect((await db.automation.findUniqueOrThrow({ where: { id: automation.id } })).lastRunAt)
        .toEqual(retainedTimestamp);
});

it.each(["mode", "change-cursor", "deletion"] as const)("retains admitted public latest status through an Account %s change", async change => {
    const owner = await db.account.create({ data: { encryptionMode: "plain" } });
    const automation = await db.automation.create({ data: { accountId: owner.id, name: "Latest status", targetType: null, templateCiphertext: "{}" } });
    const runId = crypto.randomUUID();
    await db.automationRun.create({ data: { id: runId, accountId: owner.id, linkedAccountId: owner.id, automationId: automation.id,
        originKind: "automation", causeKind: "manual", causeOccurredAt: new Date(), state: "failed",
        startedAt: new Date(), scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: "pending", workflowAcceptedSnapshotEnvelope: "unopened" } });
    let changed = false;
    const leases: number[] = [];
    const debug = vi.spyOn(logger, "debug").mockImplementation(record => {
        if (record && typeof record === "object" && "phase" in record && record.phase === "workflow.summaries.materialize") leases.push(nativeTransactions.leases);
    });
    nativeTransactions.afterCommit = async () => {
        changed = true;
        if (change === "deletion") await db.automationRun.delete({ where: { id: runId } });
        else await db.account.update({ where: { id: owner.id }, data: change === "mode" ? { encryptionMode: "e2ee" } : { seq: { increment: 1 } } });
    };
    try {
        const result = await Promise.allSettled([summarizeWorkflowRuns({ accountId: owner.id, automationIds: [automation.id], pageByteLimit: 1_000_000 })]);
        if (!changed && result[0].status === "rejected") throw result[0].reason;
        expect(changed).toBe(true);
        expect(leases).toEqual([0]);
        expect(nativeTransactions.leases).toBe(0);
        expect(result).toMatchObject([{ status: "fulfilled", value: {
            automationSummaries: [{ automationId: automation.id, lastRun: { id: runId, attentionRequired: true } }], remainingAutomationIds: [],
        } }]);
        const next = await summarizeWorkflowRuns({ accountId: owner.id, automationIds: [automation.id], pageByteLimit: 1_000_000 });
        if (change === 'deletion') expect(next.automationSummaries[0]?.lastRun).toBeNull();
        else expect(next.automationSummaries[0]?.lastRun).toMatchObject({ id: runId });
    } finally { nativeTransactions.afterCommit = undefined; debug.mockRestore(); }
});

it("keeps summary queries set-oriented for 1129 requested ids without acquiring private payload columns or imposing a cap", async () => {
    const owner = await db.account.create({ data: { encryptionMode: "plain" } });
    const automationIds = Array.from({ length: 129 }, () => crypto.randomUUID());
    await db.automation.createMany({ data: automationIds.map(id => ({ id, accountId: owner.id, name: "Status", targetType: null, templateCiphertext: "{}" })) });
    await db.automationRun.createMany({ data: automationIds.map(automationId => ({ id: crypto.randomUUID(), automationId, accountId: owner.id, linkedAccountId: owner.id,
        originKind: "automation", causeKind: "manual", causeOccurredAt: new Date(), state: "succeeded", startedAt: new Date(), workflowCustodyState: "settled",
        scheduledAt: new Date(), dueAt: new Date(), workflowAcceptedSnapshotEnvelope: "unopened accepted", workflowCheckpointEnvelope: "unopened checkpoint" })) });
    // Initialize the storage-owned SQLite read connection before observing domain queries.
    await summarizeWorkflowRuns({ accountId: owner.id, automationIds: automationIds.slice(0, 1), pageByteLimit: 1_000_000 });
    const client: unknown = Reflect.get(db, "_originalClient");
    if (!client || typeof client !== "object") throw new Error("Native Prisma boundary unavailable");
    // SQLite's coherent reads use a second native client of this same provider constructor.
    const boundary: unknown = Object.getPrototypeOf(client);
    if (!boundary || typeof boundary !== "object") throw new Error("Native Prisma prototype unavailable");
    const request: unknown = Reflect.get(boundary, "_request");
    if (typeof request !== "function") throw new Error("Native Prisma request boundary unavailable");
    let rawQueries = 0;
    let privatePayloadColumns = 0;
    let keyEnvelopeReads = 0;
    const stop = observeSqliteRequests({ before: request => {
        if (request.model === 'WorkflowRunDataKeyEnvelope') keyEnvelopeReads++;
    } });
    Reflect.set(boundary, "_request", new Proxy(request, { async apply(target, receiver, args) {
        const result: unknown = await Reflect.apply(target, receiver, args);
        if (args[0] && typeof args[0] === "object" && "action" in args[0] && args[0].action === "queryRaw") {
            rawQueries++;
        }
        for (const row of Array.isArray(result) ? result : [result]) if (row && typeof row === "object") {
            for (const field of ["workflowAcceptedSnapshotEnvelope", "workflowCheckpointEnvelope", "contentEnvelope"]) {
                if (Object.hasOwn(row, field)) privatePayloadColumns++;
            }
        }
        return result;
    } }));
    try {
        const one = await summarizeWorkflowRuns({ accountId: owner.id, automationIds: automationIds.slice(0, 1), pageByteLimit: 1_000_000 });
        expect(one.automationSummaries).toHaveLength(1);
        expect(keyEnvelopeReads, 'public status consumes no private Run key census').toBe(0);
        const singleQueries = rawQueries;
        rawQueries = 0;
        const many = await summarizeWorkflowRuns({ accountId: owner.id, automationIds, pageByteLimit: 1_000_000 });
        expect(many.automationSummaries.map(summary => summary.automationId)).toEqual(automationIds);
        expect({ singleQueries, pageQueries: rawQueries, privatePayloadColumns }).toEqual({ singleQueries: 1, pageQueries: 1, privatePayloadColumns: 0 });
        const oversizedIds = [...automationIds, ...Array.from({ length: 1000 }, () => crypto.randomUUID())];
        rawQueries = 0;
        const oversized = await summarizeWorkflowRuns({ accountId: owner.id, automationIds: oversizedIds, pageByteLimit: 1_000_000 });
        expect(oversized.automationSummaries.map(summary => summary.automationId)).toEqual(oversizedIds);
        expect(oversized.remainingAutomationIds).toEqual([]);
        const automationQueries = rawQueries;
        rawQueries = 0;
        const sources = await summarizeWorkflowRuns({ accountId: owner.id, sourceArtifactIds: oversizedIds, recent: 1, pageByteLimit: 1_000_000 });
        expect(sources.summaries.map(summary => summary.sourceArtifactId)).toEqual(oversizedIds);
        expect(sources.summaries.every(summary => summary.lastRun === null)).toBe(true);
        expect(sources.remainingSourceArtifactIds).toEqual([]);
        // The Automation read binds each ID and needs two portable SQL batches for this input.
        expect({ automationQueries, sourceQueries: rawQueries, privatePayloadColumns })
            .toEqual({ automationQueries: 2, sourceQueries: 1, privatePayloadColumns: 0 });
        console.info("PERF-S4-workflow-summary-queries", { singleQueries, pageQueries: 1, requestedIds: oversizedIds.length,
            automationQueries, sourceQueries: rawQueries, privatePayloadColumns });
    } finally { stop(); Reflect.set(boundary, "_request", request); }
});

it("selects no unused checkpoint for public list availability while exact detail retains the frozen bytes", async () => {
    const owner = await db.account.create({ data: { encryptionMode: "plain" } });
    const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id, metadata: "test" } });
    const runId = crypto.randomUUID();
    const checkpoint = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
        mode: "plain", binding: { v: 1, purpose: "checkpoint", accountId: owner.id, runId },
        checkpoint: { kind: "happier.workflow-checkpoint.v1", rootRecordId: "root", nextSequence: "1",
            frontier: { nextBlockOrdinal: 0, paused: false } },
    }));
    const snapshot = await materializeWorkflowAcceptedSnapshotFixture({
        definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: "wait", id: "answer",
            document: { text: "Answer", references: [], attachments: [] }, result: { kind: "text" } }] },
        context: { source: { kind: "inline" }, inputs: {}, machineId: machine.id, executionTarget: { kind: "session" },
            workspaceTarget: { project: { machineId: machine.id, directory: "/repo", checkoutRootPath: "/repo" } },
            origin: { kind: "direct" }, authorization: { principal: { kind: "host" } } },
    });
    const accepted = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: "plain", binding: { v: 1, purpose: "accepted_snapshot", accountId: owner.id, runId }, acceptedSnapshot: snapshot,
    }));
    await db.automationRun.create({ data: { id: runId, accountId: owner.id, linkedAccountId: owner.id, originKind: "direct", causeKind: null,
        state: "paused", scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: "pending",
        workflowAcceptedSnapshotEnvelope: accepted, workflowCheckpointEnvelope: checkpoint,
        assignments: { create: { machineId: machine.id, priority: 0 } } } });
    // Real provider boundary, shared by the storage-owned read client and the exact detail client.
    const client: unknown = Reflect.get(db, "_originalClient");
    if (!client || typeof client !== "object") throw new Error("Native Prisma boundary unavailable");
    const boundary: unknown = Object.getPrototypeOf(client);
    if (!boundary || typeof boundary !== "object") throw new Error("Native Prisma prototype unavailable");
    const request: unknown = Reflect.get(boundary, "_request");
    if (typeof request !== "function") throw new Error("Native Prisma request boundary unavailable");
    let checkpointBytes = 0;
    Reflect.set(boundary, "_request", new Proxy(request, { async apply(target, receiver, args) {
        const result: unknown = await Reflect.apply(target, receiver, args);
        for (const row of Array.isArray(result) ? result : [result]) {
            if (row && typeof row === "object" && "workflowCheckpointEnvelope" in row
                && typeof row.workflowCheckpointEnvelope === "string") checkpointBytes += Buffer.byteLength(row.workflowCheckpointEnvelope);
        }
        return result;
    } }));
    try {
        expect((await getWorkflowRun({ accountId: owner.id, runId })).checkpointEnvelope).toBe(checkpoint);
        expect(checkpointBytes, "real detail acquisition must positively calibrate the observer").toBeGreaterThan(0);
        const detailCheckpointBytes = checkpointBytes;
        checkpointBytes = 0;
        const page = await listWorkflowRuns({ accountId: owner.id, runIds: [runId], pageByteLimit: 1_000_000 });
        expect(page.runs).toEqual([expect.objectContaining({ id: runId, availability: expect.objectContaining({ resumeBoundary: true }) })]);
        console.info("PERF-S4-workflow-checkpoint", { detailCheckpointBytes, listCheckpointBytes: checkpointBytes });
        expect(checkpointBytes, "public availability does not consume the frozen checkpoint").toBe(0);
    } finally { Reflect.set(boundary, "_request", request); }
    expect((await getWorkflowRun({ accountId: owner.id, runId })).checkpointEnvelope).toBe(checkpoint);
});

it.each(["membership", "automation-status"] as const)("retains admitted Team %s and refuses its revoked source grant on the next request", async projection => {
    const owner = await db.account.create({ data: { encryptionMode: "plain" } });
    const viewer = await db.account.create({ data: { encryptionMode: "plain" } });
    const team = await db.team.create({ data: { name: "Compact attention" } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: viewer.id, role: "member" } });
    const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
        header: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: "workflow-definition.v1" }))),
        body: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({}))),
        dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)) } });
    await db.artifactGrant.create({ data: { principalKind: 'team', artifactId: artifact.id, teamId: team.id, accessLevel: "edit", createdByAccountId: owner.id } });
    const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id, metadata: "test" } });
    const runId = crypto.randomUUID();
    const automation = await db.automation.create({ data: { accountId: owner.id, name: "Team status", targetType: null, templateCiphertext: "{}" } });
    await db.automationRun.create({ data: { id: runId, accountId: owner.id, linkedAccountId: owner.id, sourceArtifactId: artifact.id, visibleTeamId: team.id,
        originKind: "automation", automationId: automation.id, causeKind: "manual", causeOccurredAt: new Date(), state: "failed", scheduledAt: new Date(), dueAt: new Date(),
        startedAt: new Date(), workflowCustodyState: "pending", workflowAcceptedSnapshotEnvelope: "unopened private content",
        assignments: { create: { machineId: machine.id, priority: 0 } } } });
    const recordId = crypto.randomUUID();
    await db.workflowRunInvocation.create({ data: { id: recordId, runId, sequence: 0n, memberOrdinal: 0n,
        attempt: 0n, lifecycle: 'needs_attention',
        contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: owner.id, runId,
                recordId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
            progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
                blockKind: 'root', attempt: '0', logicalInvocationRecordId: recordId },
        })),
    } });
    let revoked = false;
    nativeTransactions.afterCommit = async () => {
        revoked = true;
        await db.artifactGrant.deleteMany({ where: { principalKind: 'team', artifactId: artifact.id, teamId: team.id } });
    };
    try {
        const read = () => projection === "membership"
            ? listWorkflowRuns({ accountId: viewer.id, attention: "required", projection: "membership", pageByteLimit: 1_000_000 })
            : summarizeWorkflowRuns({ accountId: viewer.id, automationIds: [automation.id], pageByteLimit: 1_000_000 });
        expect(await read()).toMatchObject(projection === 'membership'
            ? { runs: [{ id: runId }] }
            : { automationSummaries: [{ automationId: automation.id, lastRun: { id: runId } }] });
        expect(await read()).toMatchObject(projection === 'membership'
            ? { runs: [] }
            : { automationSummaries: [{ automationId: automation.id, lastRun: null }] });
        expect(revoked).toBe(true);
        expect(nativeTransactions.leases).toBe(0);
    } finally { nativeTransactions.afterCommit = undefined; }
});

it.each(["plain", "e2ee"] as const)("serves access-only %s membership through the route without private reads and observes revocation on the next request", async mode => {
    const [owner, viewer, other] = await Promise.all([0, 1, 2].map(() => db.account.create({ data: {
        encryptionMode: mode, ...(mode === "e2ee" ? createSignedAccountContentBinding() : {}),
    } })));
    const team = await db.team.create({ data: { name: "Access-only membership" } });
    await db.teamMembership.createMany({ data: [viewer, other].map(account => ({
        teamId: team.id, accountId: account.id, role: "member" as const,
    })) });
    const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
        header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
    await db.artifactGrant.create({ data: { principalKind: 'team', artifactId: artifact.id, teamId: team.id,
        accessLevel: "edit", createdByAccountId: owner.id } });
    const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id, metadata: "test" } });
    const runId = crypto.randomUUID();
    await db.automationRun.create({ data: { id: runId, accountId: owner.id, linkedAccountId: owner.id, sourceArtifactId: artifact.id,
        visibleTeamId: team.id, originKind: "direct", causeKind: null, state: "failed",
        workflowCustodyState: "settled", scheduledAt: new Date(), dueAt: new Date(),
        workflowAcceptedSnapshotEnvelope: "unopened retained private content",
        assignments: { create: { machineId: machine.id, priority: 0 } } } });
    // A Team member's attention comes from a real hold, not the owner's unseen failure.
    await db.workflowRunInvocation.create({ data: { id: crypto.randomUUID(), runId, sequence: 0n,
        memberOrdinal: 0n, attempt: 0n, lifecycle: "waiting_for_review", contentEnvelope: "unopened retained hold" } });
    const app = createAuthenticatedTestApp();
    registerWorkflowRunStorageRoutes(app);
    await app.ready();
    const privateReads: string[] = [];
    const stop = observeSqliteRequests({ before: request => {
        if (request.model === "WorkflowRunDataKeyEnvelope") privateReads.push(request.model);
        if (request.args && typeof request.args === "object" && "select" in request.args) {
            const select = request.args.select;
            if (select && typeof select === "object") for (const field of ["workflowAcceptedSnapshotEnvelope", "contentEnvelope",
                "contentPublicKey", "contentPublicKeySig", "publicKey"]) {
                if (Reflect.get(select, field)) privateReads.push(`${request.model}.${field}`);
            }
        }
    } });
    const read = async (accountId = viewer.id, filter: { attention?: "required" } = { attention: "required" }) => {
        const response = await app.inject({ method: "POST", url: "/v3/automations/runs/workflow-storage",
            headers: { "x-test-user-id": accountId }, payload: { operation: "list",
                request: { projection: "membership", ...filter, sourceArtifactId: artifact.id }, pageByteLimit: 1_000_000 } });
        expect(response.statusCode, response.body).toBe(200);
        const page: Awaited<ReturnType<typeof listWorkflowRuns>> = response.json();
        return page;
    };
    let rotated = false;
    nativeTransactions.afterCommit = async () => {
        await db.account.update({ where: { id: other.id }, data: createSignedAccountContentBinding() });
        rotated = true;
    };
    try {
        expect(await read()).toMatchObject({ projection: "membership", runs: [{ id: runId }],
            acceptedEnvelopesByRunId: {}, keyCensusByRunId: {}, rootProgressByRunId: {}, heldProgressByRunId: {} });
        expect(rotated).toBe(true);
        expect(await read(owner.id)).toMatchObject({ runs: [{ id: runId }] });
        await db.teamMembership.update({ where: { teamId_accountId: { teamId: team.id, accountId: viewer.id } }, data: { status: "suspended" } });
        expect(await read()).toMatchObject({ runs: [] });
        await db.teamMembership.update({ where: { teamId_accountId: { teamId: team.id, accountId: viewer.id } }, data: { status: "active" } });
        expect(await read()).toMatchObject({ runs: [{ id: runId }] });
        await db.artifactGrant.deleteMany({ where: { principalKind: 'team', artifactId: artifact.id, teamId: team.id } });
        expect(await read()).toMatchObject({ runs: [] });
        expect(await read(owner.id)).toMatchObject({ runs: [{ id: runId }] });
        const restoredGrant = await db.artifactGrant.create({ data: { principalKind: 'team', artifactId: artifact.id, teamId: team.id,
            accessLevel: "edit", createdByAccountId: owner.id } });
        expect(await read()).toMatchObject({ runs: [{ id: runId }] });

        await db.artifactGrant.update({ where: { id: restoredGrant.id }, data: { accessLevel: "view" } });
        expect(await read()).toMatchObject({ runs: [] });
        expect(await read(viewer.id, {})).toMatchObject({ runs: [{ id: runId }] });
        expect(privateReads).toEqual([]);
    } finally { nativeTransactions.afterCommit = undefined; stop(); await app.close(); }
});

it.each(["plain", "e2ee"] as const)("projects %s collection keys without per-Run reads or crossing Run envelopes", async mode => {
    const owner = await db.account.create({ data: { encryptionMode: mode,
        ...(mode === "e2ee" ? createSignedAccountContentBinding() : {}) } });
    const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id, metadata: "test", metadataVersion: 1 } });
    const runs = Array.from({ length: 12 }, () => ({ id: crypto.randomUUID(), dataKey: tweetnacl.randomBytes(32) }));
    const runIds = runs.map(run => run.id);
    const snapshot = await materializeWorkflowAcceptedSnapshotFixture({
        definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: "wait", id: "answer",
            document: { text: "Answer", references: [], attachments: [] }, result: { kind: "text" } }] },
        context: { source: { kind: "inline" }, inputs: {}, machineId: machine.id, executionTarget: { kind: "session" },
            workspaceTarget: { project: { machineId: machine.id, directory: "/repo", checkoutRootPath: "/repo" } },
            origin: { kind: "direct" }, authorization: { principal: { kind: "host" } } },
    });
    await db.automationRun.createMany({ data: runs.map(({ id, dataKey }) => ({
        id, accountId: owner.id, linkedAccountId: owner.id, originKind: "direct", causeKind: null, state: "queued", scheduledAt: new Date(), dueAt: new Date(),
        workflowAcceptedSnapshotEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
            ...(mode === "plain" ? { mode: "plain" as const }
                : { mode: "e2ee" as const, runDataKey: dataKey, randomBytes: tweetnacl.randomBytes }),
            binding: { v: 1, purpose: "accepted_snapshot", accountId: owner.id, runId: id }, acceptedSnapshot: snapshot,
        })),
        workflowCustodyState: "pending",
    })) });
    await db.automationRunAssignment.createMany({ data: runIds.map(runId => ({ runId, machineId: machine.id, priority: 0 })) });
    const readiness = deriveAccountRecipientEnvelopeReadinessFromRow(owner);
    const envelopes = mode === "plain" ? [] : runs.map(run => {
        if (readiness.status !== "available") throw new Error("Fixture signing binding unavailable");
        return { runId: run.id, recipientAccountId: owner.id,
            recipientContentPublicKeyFingerprint: readiness.binding.contentPublicKeyFingerprint,
            encryptedDataKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'workflow-run', suite: 'legacy', dataKey: run.dataKey,
                recipientPublicKey: readiness.binding.contentPublicKey, randomBytes: tweetnacl.randomBytes })) };
    });
    if (envelopes.length) await db.workflowRunDataKeyEnvelope.createMany({ data: envelopes });
    const keysByRunId = new Map(envelopes.map(row => [row.runId, privacyKit.encodeBase64(row.encryptedDataKey)]));
    const requests: string[] = [];
    const stop = observeSqliteRequests({ before: request => {
        if (request.model) requests.push(`${request.model}.${request.action}`);
    } });
    try {
        const page = await listWorkflowRuns({ accountId: owner.id, runIds, pageByteLimit: 1_000_000 });
        expect(new Set(page.runs.map(run => WorkflowRunSummaryV1Schema.parse(run).id))).toEqual(new Set(runIds));
        for (const id of runIds) {
            const key = keysByRunId.get(id) ?? null;
            expect(WorkflowRunRecipientCensusResponseV1Schema.parse(page.keyCensusByRunId[id])).toMatchObject({
                runId: id, ownerAccountId: owner.id, access: "owner", encryptionMode: mode,
                dataEncryptionKey: key, callerDataEncryptionKey: key,
                recipients: [{ recipientAccountId: owner.id, encryptedDataKey: key }],
            });
        }
        // These are the expensive N+1 reads observed in the live Voice latency trace.
        // The admitted page acquires the E2EE key set once. Plain Runs have no key envelopes.
        expect(requests.filter(request => request === 'WorkflowRunDataKeyEnvelope.findMany')).toHaveLength(mode === "plain" ? 0 : 1);
        expect(requests.filter(request => request === 'AutomationRun.findUnique')).toHaveLength(0);
    } finally { stop(); }
});

it.each((["mode", "change-cursor", "deletion"] as const).flatMap(change => [
    { change, projection: undefined }, { change, projection: "membership" as const },
]))("retains $projection admitted content through an Account $change change", async ({ change, projection }) => {
    const owner = await db.account.create({ data: { encryptionMode: "plain" } });
    const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id, metadata: "test" } });
    const runId = crypto.randomUUID();
    await db.automationRun.create({ data: {
        id: runId, accountId: owner.id, linkedAccountId: owner.id, originKind: "direct", causeKind: null, state: "failed",
        scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: "pending",
        workflowAcceptedSnapshotEnvelope: "malformed retained content",
        assignments: { create: { machineId: machine.id, priority: 0 } },
    } });
    // The native database/diagnostic boundary remains real. Change policy only
    // after its capture closes; this request retains the admitted content.
    let changed = false;
    const materializationLeases: number[] = [];
    const debug = vi.spyOn(logger, "debug").mockImplementation(record => {
        if (record !== null && typeof record === "object" && "phase" in record
            && record.phase === "workflow.list.materialize") materializationLeases.push(nativeTransactions.leases);
    });
    nativeTransactions.afterCommit = async () => {
        changed = true;
        if (change === "deletion") await db.automationRun.delete({ where: { id: runId } });
        else await db.account.update({ where: { id: owner.id }, data: change === "mode"
            ? { encryptionMode: "e2ee" } : { seq: { increment: 1 } } });
    };
    try {
        const result = await Promise.allSettled([listWorkflowRuns({ accountId: owner.id, runIds: [runId], pageByteLimit: 1_000_000,
            ...(projection ? { projection, attention: "required" as const } : {}) })]);
        if (!changed && result[0].status === "rejected") throw result[0].reason;
        expect(changed).toBe(true);
        expect(materializationLeases, "validation and page serialization must run without a native lease").toEqual([0]);
        expect(nativeTransactions.leases).toBe(0);
        expect(result).toMatchObject([{ status: "fulfilled", value: {
            runs: [{ id: runId }], acceptedEnvelopesByRunId: {},
            keyCensusByRunId: projection ? {} : { [runId]: { encryptionMode: "plain" } },
        } }]);
        const next = listWorkflowRuns({ accountId: owner.id, runIds: [runId], pageByteLimit: 1_000_000,
            ...(projection ? { projection, attention: 'required' as const } : {}) });
        if (change === 'mode' && !projection) await expect(next).rejects.toMatchObject({ code: 'content_unavailable' });
        else if (change === 'deletion') expect((await next).runs).toEqual([]);
        else expect((await next).runs.map(run => run.id)).toEqual([runId]);
    } finally {
        nativeTransactions.afterCommit = undefined;
        debug.mockRestore();
    }
});

it.each(['grant', 'mode'] as const)('retains one admitted authority across internal pages after a %s change', async change => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
    const team = await db.team.create({ data: { name: 'Paged admitted workflow' } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: viewer.id, role: 'member' } });
    const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
        header: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1' }))),
        body: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({}))),
        dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)) } });
    await db.artifactGrant.create({ data: { principalKind: 'team', artifactId: artifact.id, teamId: team.id, accessLevel: 'view', createdByAccountId: owner.id } });
    const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id, metadata: 'test' } });
    // Existing continuation coverage establishes 129 Runs crosses the owner's
    // 128-row database transport page without imposing a result limit.
    const runIds = Array.from({ length: 129 }, () => crypto.randomUUID());
    await db.automationRun.createMany({ data: runIds.map(id => ({ id, accountId: owner.id, linkedAccountId: owner.id,
        sourceArtifactId: artifact.id, visibleTeamId: team.id, originKind: 'direct', causeKind: null,
        state: 'queued', scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: 'pending',
        workflowAcceptedSnapshotEnvelope: 'malformed retained content' })) });
    await db.automationRunAssignment.createMany({ data: runIds.map(runId => ({ runId, machineId: machine.id, priority: 0 })) });
    const request = { accountId: viewer.id, runIds, pageByteLimit: 10_000_000 };
    let changed = false;
    const laterAuthorityReads: string[] = [];
    const stop = observeSqliteRequests({ before: request => {
        if (changed && request.model && ['TeamMembership', 'ArtifactGrant', 'Account'].includes(request.model)) {
            laterAuthorityReads.push(`${request.model}.${request.action}`);
        }
    } });
    nativeTransactions.afterCommit = async () => {
        if (change === 'grant') await db.artifactGrant.deleteMany({ where: { principalKind: 'team', artifactId: artifact.id } });
        else await db.account.update({ where: { id: owner.id }, data: { encryptionMode: 'e2ee' } });
        changed = true;
    };
    try {
        const page = await listWorkflowRuns(request);
        expect(changed).toBe(true);
        expect(new Set(page.runs.map(run => run.id))).toEqual(new Set(runIds));
        expect(page.nextCursor).toBeUndefined();
        expect(Object.values(page.keyCensusByRunId).every(census => census.encryptionMode === 'plain')).toBe(true);
        expect(laterAuthorityReads).toEqual([]);
        changed = false;
        if (change === 'grant') expect((await listWorkflowRuns(request)).runs).toEqual([]);
        else await expect(listWorkflowRuns(request)).rejects.toMatchObject({ code: 'content_unavailable' });
    } finally { nativeTransactions.afterCommit = undefined; stop(); }
});

it.each([undefined, "membership"] as const)("keeps %s exact list continuation across native capture batches", async projection => {
    const owner = await db.account.create({ data: { encryptionMode: "plain" } });
    const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id, metadata: "test" } });
    const runIds = Array.from({ length: 129 }, () => crypto.randomUUID());
    await db.automationRun.createMany({ data: runIds.map(id => ({
        id, accountId: owner.id, linkedAccountId: owner.id, originKind: "direct", causeKind: null, state: "failed",
        scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: "pending",
        workflowAcceptedSnapshotEnvelope: "malformed retained content",
    })) });
    await db.automationRunAssignment.createMany({ data: runIds.map(runId => ({ runId, machineId: machine.id, priority: 0 })) });
    const request = { accountId: owner.id, runIds, pageByteLimit: 1_000_000,
        attention: "required" as const, ...(projection ? { projection } : {}) };
    const materializationLeases: number[] = [];
    const debug = vi.spyOn(logger, "debug").mockImplementation(record => {
        if (record !== null && typeof record === "object" && "phase" in record
            && record.phase === "workflow.list.materialize") materializationLeases.push(nativeTransactions.leases);
    });
    try {
        const whole = await listWorkflowRuns(request);
        const first = await listWorkflowRuns({ ...request, limit: 128 });
        const second = await listWorkflowRuns({ ...request, cursor: first.nextCursor });
        expect(whole.runs).toHaveLength(129);
        expect(first.runs).toHaveLength(128);
        expect(second.runs).toHaveLength(1);
        expect(second.nextCursor).toBeUndefined();
        expect([...first.runs, ...second.runs]).toEqual(whole.runs);
        expect(new Set(whole.runs.map(run => run.id))).toEqual(new Set(runIds));
        expect(whole.acceptedEnvelopesByRunId).toEqual({});
        // Whole-page capture crosses the native batch boundary; both CPU phases
        // must release it, as must each of the two separately continued pages.
        expect(materializationLeases).toEqual([0, 0, 0, 0]);
        await expect(listWorkflowRuns({ ...request, cursor: first.nextCursor,
            projection: projection ? undefined : "membership" })).rejects.toMatchObject({ code: "invalid_input" });
    } finally { debug.mockRestore(); }
});

it("pages only selected parent histories through SQLite JSON membership, retaining retry history and cursor scope", async () => {
    const owner = await db.account.create({ data: { encryptionMode: "plain" } });
    const runId = crypto.randomUUID();
    const rootId = crypto.randomUUID();
    const firstParentId = crypto.randomUUID();
    const secondParentId = crypto.randomUUID();
    const firstReply = crypto.randomUUID();
    const secondReply = crypto.randomUUID();
    const retriedReply = crypto.randomUUID();
    await db.automationRun.create({ data: { id: runId, accountId: owner.id, linkedAccountId: owner.id, originKind: "direct", causeKind: null,
        state: "running", scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: "pending",
        workflowAcceptedSnapshotEnvelope: "unopened accepted" } });
    const rows = [[rootId, null, 0], [firstParentId, rootId, 1], [secondParentId, rootId, 2],
        [firstReply, firstParentId, 3], [secondReply, secondParentId, 4], [retriedReply, firstParentId, 5]] as const;
    const envelopes = new Map<string, string>();
    for (const [id, parentRecordId, sequence] of rows) {
        const attempt = id === retriedReply ? 1 : 0;
        const memberOrdinal = id === secondParentId ? 1 : 0;
        const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: "plain", binding: { v: 1, purpose: "invocation_progress", accountId: owner.id, runId,
                recordId: id, sequence: String(sequence), parentRecordId, memberOrdinal: String(memberOrdinal), attempt: String(attempt) },
            progress: { kind: "happier.workflow-progress.v1", invocationPath: { blockId: sequence === 0 ? "$root" : "work", scope: [] },
                blockKind: sequence === 0 ? "root" : "step", attempt: String(attempt), logicalInvocationRecordId: attempt ? firstReply : id,
                ...(attempt ? { previousAttemptRecordId: firstReply } : {}) },
        }));
        envelopes.set(id, contentEnvelope);
        await db.workflowRunInvocation.create({ data: { id, runId, parentRecordId, sequence: BigInt(sequence),
            memberOrdinal: BigInt(memberOrdinal), attempt: BigInt(attempt), lifecycle: id === firstReply ? "superseded" : "completed", contentEnvelope } });
    }
    const request = { accountId: owner.id, runId, parentRecordIds: [secondParentId, firstParentId],
        limit: 1, progressEnvelopes: true as const, pageByteLimit: 1_000_000 };
    const first = await listWorkflowRunInvocations(request);
    const second = await listWorkflowRunInvocations({ ...request, parentRecordIds: [...request.parentRecordIds].reverse(), cursor: first.nextCursor });
    const third = await listWorkflowRunInvocations({ ...request, cursor: second.nextCursor });
    expect([first, second, third].flatMap(page => page.invocations.map(row => row.id))).toEqual([firstReply, secondReply, retriedReply]);
    expect(first.progressEnvelopesByInvocationId).toEqual({ [firstReply]: envelopes.get(firstReply) });
    expect(third.nextCursor).toBeUndefined();
    await expect(listWorkflowRunInvocations({ ...request, parentRecordIds: [firstParentId], cursor: first.nextCursor }))
        .rejects.toMatchObject({ code: "invalid_input" });
    expect((await listWorkflowRunInvocations({ ...request, parentRecordIds: ["absent"] })).invocations).toEqual([]);
    const current = await listWorkflowRunInvocations({ ...request, parentRecordIds: undefined,
        parentRecordId: firstParentId, memberOrdinal: "0" });
    expect(current.invocations.map(row => row.id)).toEqual([retriedReply]);
    const { accountId, ...selection } = request;
    const app = createAuthenticatedTestApp();
    registerWorkflowRunStorageRoutes(app);
    try {
        const payload = { ...selection, operation: "invocations.list", lifecycles: ["superseded", "completed"] };
        const readPage = (body: Readonly<Record<string, unknown>>) => app.inject({
            method: "POST", url: "/v3/automations/runs/workflow-storage", headers: { "x-test-user-id": accountId },
            payload: body,
        });
        const incumbent = await readPage(payload);
        expect(incumbent.statusCode).toBe(200);
        expect(incumbent.json().progressEnvelopesByInvocationId).toEqual({ [firstReply]: envelopes.get(firstReply) });

        const filtered = await readPage({ ...payload, knownProgressRevisions: { [firstReply]: "0" } });
        expect(filtered.statusCode, filtered.body).toBe(200);
        expect(filtered.json()).toMatchObject({
            invocations: incumbent.json().invocations, nextCursor: incumbent.json().nextCursor,
            parentRevision: incumbent.json().parentRevision,
        });
        expect(filtered.json().progressEnvelopesByInvocationId).toEqual({});
        const next = await readPage({ ...payload, cursor: filtered.json().nextCursor });
        expect(next.statusCode).toBe(200);
        expect(next.json().invocations.map((row: { id: string }) => row.id)).toEqual([secondReply]);
        expect(next.json().progressEnvelopesByInvocationId).toEqual({ [secondReply]: envelopes.get(secondReply) });
    } finally { await app.close(); }
});

it("SQL-filters projection 'activity' to activity-eligible Runs and pages cleanly without empty pages behind queued Runs", async () => {
    const owner = await db.account.create({ data: { encryptionMode: "plain" } });
    const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
        header: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: "workflow-definition.v1" }))),
        body: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({}))),
        dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)) } });
    const automation = await db.automation.create({ data: { accountId: owner.id, name: "Activity paging",
        targetType: null, templateCiphertext: "{}" } });
    const triggerId = AutomationTriggerIdSchema.parse(crypto.randomUUID());
    const baseMs = Date.parse("2026-11-29T10:00:00.000Z");
    const runLifecycleEvidence = { v: 1 as const, kind: "runLifecycle" as const,
        source: { kind: "workflow_run" as const, runId: crypto.randomUUID() }, condition: "terminal" as const,
        sourceRevision: 1, occurredAt: baseMs + 1_000 };
    const sessionLifecycleEvidence = { v: 1 as const, kind: "sessionLifecycle" as const,
        event: "sessionStarted" as const, sourceSessionId: crypto.randomUUID(), occurredAt: baseMs + 2_000 };
    const scheduleEvidence = { v: 1 as const, kind: "schedule" as const, scheduledFor: baseMs + 3_000 };
    const eligibleIds: string[] = [];
    const createdRuns: Array<{ id: string; createdAt: Date; state: "queued" | "running" | "succeeded" | "failed";
        finishedAt: Date | null; originKind: "direct" | "automation"; automationId: string | null;
        cause: ReturnType<typeof encodeAutomationRunCause> | null }> = [];
    // Older eligible runs sit behind many newer queued/running non-event runs.
    const terminalOlderId = crypto.randomUUID();
    eligibleIds.push(terminalOlderId);
    createdRuns.push({ id: terminalOlderId, createdAt: new Date(baseMs + 1_000), state: "succeeded",
        finishedAt: new Date(baseMs + 1_500), originKind: "direct", automationId: null, cause: null });
    const runLifecycleChildId = crypto.randomUUID();
    eligibleIds.push(runLifecycleChildId);
    createdRuns.push({ id: runLifecycleChildId, createdAt: new Date(baseMs + 2_000), state: "queued",
        finishedAt: null, originKind: "automation", automationId: automation.id,
        cause: encodeAutomationRunCause({ kind: "trigger", triggerKind: "runLifecycle", triggerId, triggerRevision: 1,
            occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: runLifecycleEvidence }),
            occurredAt: runLifecycleEvidence.occurredAt, evidence: { source: runLifecycleEvidence.source,
                condition: runLifecycleEvidence.condition, sourceRevision: runLifecycleEvidence.sourceRevision } }) });
    const sessionLifecycleChildId = crypto.randomUUID();
    eligibleIds.push(sessionLifecycleChildId);
    createdRuns.push({ id: sessionLifecycleChildId, createdAt: new Date(baseMs + 3_000), state: "running",
        finishedAt: null, originKind: "automation", automationId: automation.id,
        cause: encodeAutomationRunCause({ kind: "trigger", triggerKind: "sessionLifecycle", triggerId, triggerRevision: 1,
            occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: sessionLifecycleEvidence }),
            occurredAt: sessionLifecycleEvidence.occurredAt, evidence: { event: sessionLifecycleEvidence.event,
                sourceSessionId: sessionLifecycleEvidence.sourceSessionId, policy: { kind: "everyMatch" } } }) });
    const terminalNewestId = crypto.randomUUID();
    eligibleIds.push(terminalNewestId);
    createdRuns.push({ id: terminalNewestId, createdAt: new Date(baseMs + 4_000), state: "failed",
        finishedAt: new Date(baseMs + 4_500), originKind: "direct", automationId: null, cause: null });
    // 6 newer non-event runs (queued direct, running direct, queued schedule-triggered) sit ahead of all eligible runs.
    for (let index = 0; index < 6; index++) {
        const scheduled = index % 2 === 0;
        createdRuns.push({ id: crypto.randomUUID(), createdAt: new Date(baseMs + 10_000 + index * 1_000),
            state: index % 3 === 0 ? "running" : "queued", finishedAt: null,
            originKind: scheduled ? "automation" : "direct", automationId: scheduled ? automation.id : null,
            cause: scheduled ? encodeAutomationRunCause({ kind: "trigger", triggerKind: "schedule", triggerId, triggerRevision: 1,
                occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { ...scheduleEvidence, scheduledFor: baseMs + 10_000 + index * 1_000 } }),
                occurredAt: baseMs + 10_000 + index * 1_000, evidence: { scheduledFor: baseMs + 10_000 + index * 1_000 } }) : null });
    }
    const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id, metadata: "{}" } });
    for (const row of createdRuns) {
        await db.automationRun.create({ data: {
            id: row.id, accountId: owner.id, linkedAccountId: owner.id, sourceArtifactId: artifact.id, originKind: row.originKind,
            automationId: row.automationId, state: row.state, scheduledAt: row.createdAt, dueAt: row.createdAt,
            createdAt: row.createdAt, updatedAt: row.createdAt, finishedAt: row.finishedAt,
            workflowCustodyState: "settled", workflowAcceptedSnapshotEnvelope: "unopened retained content",
            ...(row.cause ?? { causeKind: null }),
        } });
    }
    await db.automationRunAssignment.createMany({ data: createdRuns.map(row => ({ runId: row.id, machineId: machine.id, priority: 0 })) });
    const page1 = await listWorkflowRuns({ accountId: owner.id, sourceArtifactId: artifact.id,
        projection: "activity", limit: 2, pageByteLimit: 1_000_000 });
    expect(page1.runs.map(run => run.id)).toEqual([terminalNewestId, sessionLifecycleChildId]);
    expect(page1.nextCursor).toBeDefined();

    const page2 = await listWorkflowRuns({ accountId: owner.id, sourceArtifactId: artifact.id,
        projection: "activity", limit: 2, cursor: page1.nextCursor, pageByteLimit: 1_000_000 });
    expect(page2.runs.map(run => run.id)).toEqual([runLifecycleChildId, terminalOlderId]);
    expect(page2.nextCursor).toBeUndefined();
});

it("bounds listWorkflowRuns when limit is omitted instead of scanning unbounded Run history", async () => {
    const owner = await db.account.create({ data: { encryptionMode: "plain" } });
    const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
        header: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: "workflow-definition.v1" }))),
        body: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({}))),
        dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)) } });
    const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id, metadata: "{}" } });
    const baseMs = Date.parse("2026-11-29T11:00:00.000Z");
    const totalRuns = 135;
    const boundedRunIds = Array.from({ length: totalRuns }, (_, index) => `bounded-run-${String(index).padStart(3, "0")}`);
    await db.automationRun.createMany({ data: boundedRunIds.map((id, index) => {
        const at = new Date(baseMs + index * 1_000);
        return {
            id,
            accountId: owner.id, linkedAccountId: owner.id, sourceArtifactId: artifact.id, originKind: "direct", causeKind: null,
            state: "succeeded" as const, scheduledAt: at, dueAt: at, createdAt: at, updatedAt: at, finishedAt: at,
            workflowCustodyState: "settled" as const, workflowAcceptedSnapshotEnvelope: "unopened retained content",
        };
    }) });
    await db.automationRunAssignment.createMany({ data: boundedRunIds.map(runId => ({ runId, machineId: machine.id, priority: 0 })) });
    const first = await listWorkflowRuns({ accountId: owner.id, sourceArtifactId: artifact.id,
        projection: "membership", pageByteLimit: 24_000_000 });
    expect(first.runs.length).toBe(128);
    expect(first.nextCursor).toBeDefined();

    const second = await listWorkflowRuns({ accountId: owner.id, sourceArtifactId: artifact.id,
        projection: "membership", cursor: first.nextCursor, pageByteLimit: 24_000_000 });
    expect(second.runs.length).toBe(totalRuns - 128);
    expect(second.nextCursor).toBeUndefined();
    expect(new Set([...first.runs, ...second.runs].map(run => run.id)).size).toBe(totalRuns);
});

it("returns an incomplete answered-review Run and advances to an older Run", assertWorkflowRunReviewPage);
