import { assertWorkflowRunReviewPage } from "./workflowRunReviewPage.testkit";
import { randomUUID } from "node:crypto";
import { createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1, encodeSessionOwnerMetadataEnvelopeV1, projectSessionSharedMetadataV1 } from "@happier-dev/protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { measureExternalActionResultResponseEnvelopeUtf8BytesV1, serializeAutomationStoredDefinitionExecutionRecipeV1, serializeAutomationStoredWorkflowDefinitionRecipeV2 } from "@happier-dev/protocol";
import { WorkflowRunInvocationIndexV1Schema } from "@happier-dev/protocol/workflows/workflowProgressV1";
import { openWorkflowProgressStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from "@happier-dev/protocol/workflows";
import { AutomationRunState, AutomationTargetType, db, initDbPostgres } from "@/storage/db";
import { getAutomation } from "@/app/automations/automationCrudService";
import { observePrismaRequests } from "@/testkit/observeSqliteRequests";
import { createAutomationSessionLifecycleFixtureFields } from "@/testkit/automationSessionLifecycleFixture";
import { projectAutomationSessionLifecycleStructuralTrigger, type AutomationSessionLifecycleTrigger } from "@happier-dev/protocol/automations/automationTriggerDefinition";
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from "@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent";
import { encodeAutomationSessionLifecycleConfiguration } from "@/app/automations/automationSessionLifecycleConfigurationCodec";
import { prepareLayout1SessionCreate } from "@/app/session/create/prepareLayout1SessionCreate";
import { createOrRejoinLayout1SessionByTag } from "@/app/session/create/createOrRejoinLayout1SessionByTag";
import { encodeAutomationRunCause } from "@/app/automations/automationRunCauseCodec";
import { deriveAutomationOccurrenceKeyV1 } from "@happier-dev/protocol/automations/automationOccurrenceV1";
import { AutomationTriggerIdSchema } from "@happier-dev/protocol/automations/automationTriggerIdentity";
import { loadAutomationSessionLifecycleStatusProjections } from "@/app/automations/automationSessionLifecycleStatusProjection";
import { applySessionTurnMutation, updateSessionMetadataEnvelopeTuple, updateSessionMetadataEnvelopeTupleInTx, type UpdateSessionMetadataEnvelopeTupleInput } from "@/app/session/sessionWriteService";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerWorkflowRunStorageRoutes } from "@/app/api/routes/automations/registerWorkflowRunStorageRoutes";
import { eventRouter } from "@/app/events/eventRouter";
import type { Socket } from 'socket.io';
import { createFakeSocket } from '@/app/api/testkit/socketHarness';
import { replayWorkflowRunMachineWakes } from './workflowRunMachineRouting';
import { inTx } from '@/storage/inTx';
import { resolveWorkflowRunAdmissionVisibilityInTx } from "./workflowRunAccess";
import { tryClaimAutomationRunInTx } from '@/app/automations/automationRunClaim';
import { admitWorkflowInvocations, commitWorkflowInvocationFact, completeWorkflowInvocationReview, listWorkflowRunInvocations, listWorkflowRuns, listWorkflowRunsForRecovery, recordWorkflowRequesterCustodyUnavailable, summarizeWorkflowRuns } from "./workflowRunService";
import { listStoredWorkflowRuns } from "./runs/listStorage";
import { createDbMaintenanceClient, onDbClientQuery, type PrismaClientType } from "@/storage/prisma";

describe.skipIf(process.env.HAPPIER_DB_PROVIDER !== "postgres")("Workflow narrow reads and publication costs (PostgreSQL)", () => {
    const statements: Prisma.QueryEvent[] = [];
    let client: PrismaClientType;
    let originalTransaction: typeof db.$transaction;
    let transactionAttempts = 0;
    let ownerId: string;
    let machineId: string;
    let runId: string;
    let rootId: string;
    let children: string[];
    let latestId: string;
    const envelopes = new Map<string, string>();

    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error("Use the disposable PostgreSQL DB-contract harness");
        }
        initDbPostgres();
        await db.$connect();
        client = await createDbMaintenanceClient("postgres", undefined, { log: [{ emit: "event", level: "query" }] });
        onDbClientQuery(client, event => statements.push(event));
        await client.$connect();
        originalTransaction = db.$transaction;
        // Observe the real native SQL boundary; storage, policy, envelopes and
        // transaction admission remain production-owned.
        db.$transaction = new Proxy(originalTransaction, { apply(_target, _receiver, args) {
            transactionAttempts += 1;
            return Reflect.apply(client.$transaction, client, args);
        } });
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        ownerId = owner.id;
        machineId = randomUUID();
        runId = randomUUID();
        rootId = randomUUID();
        children = Array.from({ length: 500 }, () => randomUUID());
        latestId = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: ownerId, metadata: "{}" } });
        await db.automationRun.create({ data: { id: runId, accountId: ownerId, linkedAccountId: ownerId, originKind: "direct", causeKind: null,
            state: "running", workflowCustodyState: "pending", workflowAcceptedSnapshotEnvelope: "unopened-accepted",
            claimedByMachineId: machineId, attempt: 1, scheduledAt: new Date(), dueAt: new Date(),
            assignments: { create: { machineId, priority: 0 } } } });
        const row = (id: string, sequence: number, ordinal: number, attempt = 0) => {
            const parentRecordId = sequence === 0 ? null : rootId;
            const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                mode: "plain", binding: { v: 1, purpose: "invocation_progress", accountId: ownerId, runId,
                    recordId: id, sequence: String(sequence), parentRecordId, memberOrdinal: String(ordinal), attempt: String(attempt) },
                progress: { kind: "happier.workflow-progress.v1", invocationPath: { blockId: sequence === 0 ? "$root" : "work", scope: [] },
                    blockKind: sequence === 0 ? "root" : "step", attempt: String(attempt),
                    logicalInvocationRecordId: attempt === 0 ? id : children[7]!,
                    ...(attempt === 0 ? {} : { previousAttemptRecordId: children[7]! }), result: "x".repeat(2048) },
            }));
            envelopes.set(id, contentEnvelope);
            return { id, runId, sequence: BigInt(sequence), parentRecordId, memberOrdinal: BigInt(ordinal),
                attempt: BigInt(attempt), lifecycle: "running" as const, contentEnvelope };
        };
        await db.workflowRunInvocation.createMany({ data: [row(rootId, 0, 0),
            ...children.map((id, index) => row(id, index + 1, index)), row(latestId, 501, 7, 1)] });
    });
    afterAll(async () => {
        if (originalTransaction) db.$transaction = originalTransaction;
        if (ownerId) {
            await db.automationRun.deleteMany({ where: { accountId: ownerId } });
            await db.machine.deleteMany({ where: { accountId: ownerId } });
            await db.account.delete({ where: { id: ownerId } });
        }
        await client?.$disconnect();
        await db.$disconnect();
    });

    it("returns an incomplete answered-review Run and advances to an older Run", assertWorkflowRunReviewPage);

    it("filters known invocation revisions in PostgreSQL before paging or loading historical bodies", async () => {
        const indices = await db.workflowRunInvocation.findMany({ where: { runId }, select: { id: true, contentRevision: true } });
        const knownContentRevisions = Object.fromEntries(indices.filter(row => row.id !== latestId)
            .map(row => [row.id, row.id === children[7] ? "999" : row.contentRevision.toString()]));
        const request = { accountId: ownerId, runId, knownContentRevisions, limit: 1, pageByteLimit: 1_000_000 };
        statements.length = 0;
        const first = await listWorkflowRunInvocations(request);
        expect(first.invocations.map(row => row.id)).toEqual([children[7]]);
        expect(first.nextCursor).toEqual(expect.any(String));
        const second = await listWorkflowRunInvocations({ ...request, cursor: first.nextCursor });
        expect(second.invocations.map(row => row.id)).toEqual([latestId]);
        expect(second.nextCursor).toBeUndefined();
        const selects = statements.filter(event => /^SELECT\b/i.test(event.query.trimStart()) && event.query.includes('"WorkflowRunInvocation"'));
        expect(selects.some(event => event.query.includes('jsonb_to_recordset'))).toBe(true);
        expect(selects.every(event => !event.query.includes('"contentEnvelope"'))).toBe(true);
        const readCosts = costs();
        const selection = selects.find(event => event.query.includes('jsonb_to_recordset'))!;
        type PlanNode = { 'Node Type': string; 'Actual Rows': number; 'Actual Loops': number;
            'Rows Removed by Filter'?: number; 'Rows Removed by Join Filter'?: number; Plans?: PlanNode[] };
        // Native PostgreSQL EXPLAIN JSON is the database instrumentation boundary.
        const explained = await client.$queryRawUnsafe<Array<{ 'QUERY PLAN': { Plan: PlanNode }[] }>>(
            `EXPLAIN (ANALYZE, FORMAT JSON) ${selection.query}`, ...JSON.parse(selection.params));
        const nodes: PlanNode[] = [];
        const visit = (node: PlanNode) => { nodes.push(node); node.Plans?.forEach(visit); };
        visit(explained[0]!['QUERY PLAN'][0]!.Plan);
        console.info('WORKFLOW_INVOCATION_DELTA_POSTGRES_PLAN', nodes.map(node => ({
            type: node['Node Type'], rows: node['Actual Rows'], loops: node['Actual Loops'],
            filtered: node['Rows Removed by Filter'] ?? node['Rows Removed by Join Filter'] ?? 0,
        })));
        // Repeated PK probes examine one retained row; replaying a materialized
        // JSON inventory per history row violates this proportional-work shape.
        for (const node of nodes.filter(node => node['Actual Loops'] > 1)) {
            expect(node['Actual Rows'] + (node['Rows Removed by Filter'] ?? 0) + (node['Rows Removed by Join Filter'] ?? 0)).toBeLessThanOrEqual(1);
        }
        console.info("WORKFLOW_INVOCATION_DELTA_SQL", JSON.stringify({ retained: indices.length,
            returnedRows: first.invocations.length + second.invocations.length, ...readCosts }));
        const app = createAuthenticatedTestApp();
        registerWorkflowRunStorageRoutes(app);
        await app.ready();
        const read = (knownContentRevisions: unknown) => app.inject({ method: "POST", url: "/v3/automations/runs/workflow-storage",
            headers: { "x-test-user-id": ownerId }, payload: { operation: "invocations.list", runId,
                knownContentRevisions, limit: 1, pageByteLimit: 1_000_000 } });
        try {
            const changed = await read(knownContentRevisions);
            expect(changed.statusCode, changed.body).toBe(200);
            expect(changed.json().invocations.map((row: { id: string }) => row.id)).toEqual([children[7]]);
            const empty = await read({});
            expect(empty.statusCode, empty.body).toBe(200);
            expect(empty.json().invocations.map((row: { id: string }) => row.id)).toEqual([rootId]);
            // JSON tuples contain only the non-null strings admitted at the HTTP boundary.
            expect((await read({ [rootId]: null })).statusCode).toBe(400);
            expect((await read({ "": "1" })).statusCode).toBe(400);
        } finally { await app.close(); }
    });

    it("reads an interrupted frontier through one bodyless PostgreSQL index batch", async () => {
        await db.workflowRunInvocation.updateMany({ where: { runId, parentRecordId: { not: null } }, data: { lifecycle: "completed" } });
        await db.workflowRunInvocation.update({ where: { id: children[7]! }, data: { lifecycle: "superseded" } });
        await db.automationRun.update({ where: { id: runId }, data: { state: "interrupted" } });
        try {
            statements.length = 0;
            const listed = await listWorkflowRuns({ accountId: ownerId, runId, projection: "membership", pageByteLimit: 1_000_000 });
            expect(listed.runs).toHaveLength(1);
            expect(listed.runs[0]?.availability.resumeBoundary).toBe(true);
            const metadata = statements.filter(event => /^SELECT\b/i.test(event.query.trimStart())
                && event.query.includes('"WorkflowRunInvocation"')
                && event.query.includes('"parentRecordId"') && event.query.includes('"sequence"'));
            expect(metadata).toHaveLength(1);
            expect(metadata[0]!.query).not.toContain('"contentEnvelope"');
            const explained = await client.$queryRawUnsafe<Array<{ 'QUERY PLAN': { Plan: { 'Actual Rows': number; 'Actual Loops': number } }[] }>>(
                `EXPLAIN (ANALYZE, FORMAT JSON) ${metadata[0]!.query}`, ...JSON.parse(metadata[0]!.params));
            expect(explained[0]!['QUERY PLAN'][0]!.Plan).toMatchObject({ 'Actual Rows': children.length + 2, 'Actual Loops': 1 });
            console.info("WORKFLOW_FRONTIER_POSTGRES_COUNTS", JSON.stringify({ runs: 1, retained: children.length + 2,
                metadataStatements: metadata.length, privateBodies: 0 }));
        } finally {
            await db.automationRun.update({ where: { id: runId }, data: { state: "running" } });
            await db.workflowRunInvocation.updateMany({ where: { runId }, data: { lifecycle: "running" } });
        }
    });

    function costs() {
        const sql = statements.filter(event => !/^(BEGIN|COMMIT|ROLLBACK|SET|SHOW)\b/i.test(event.query.trimStart()));
        const invocationSelects = sql.filter(event => /^SELECT\b/i.test(event.query.trimStart()) && event.query.includes('"WorkflowRunInvocation"'));
        return { totalStatements: statements.length, statements: sql.length, invocationSelects: invocationSelects.length,
            maxBindParameters: Math.max(0, ...sql.flatMap(event => [...event.query.matchAll(/\$(\d+)/g)].map(match => Number(match[1])))) };
    }

    it("preserves the selected executor when an admitted sibling reports missing custody in PostgreSQL", async () => {
        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const sibling = await db.machine.create({ data: { id: randomUUID(), accountId: ownerId, metadata: '{}' } });
        const installationId = randomUUID();
        const siblingInstallationId = randomUUID();
        const selectedRunId = randomUUID();
        const queuedRunId = randomUUID();
        for (const id of [selectedRunId, queuedRunId]) await db.automationRun.create({ data: {
            id, accountId: guest.id, linkedAccountId: guest.id, originKind: 'direct', causeKind: null, state: 'queued',
            workflowCustodyState: 'pending', workflowAcceptedSnapshotEnvelope: 'private accepted content',
            scheduledAt: new Date(), dueAt: new Date(), assignments: { create: [
                { machineId, admittedMachineInstallationId: installationId },
                { machineId: sibling.id, admittedMachineInstallationId: siblingInstallationId },
            ] },
        } });
        try {
            const now = new Date();
            expect(await inTx(tx => tryClaimAutomationRunInTx({ tx, runId: selectedRunId, previousState: 'queued',
                expectedRunRevision: 0, executionInputEnvelope: null, now, machineId,
                leaseExpiresAt: new Date(now.getTime() + 30_000) }))).toEqual({ count: 1 });
            const selected = await db.automationRun.findUniqueOrThrow({ where: { id: selectedRunId } });
            await recordWorkflowRequesterCustodyUnavailable({ runId: selectedRunId, machineId: sibling.id,
                installationId: siblingInstallationId });
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: selectedRunId } })).toEqual(selected);
            await recordWorkflowRequesterCustodyUnavailable({ runId: selectedRunId, machineId, installationId });
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: selectedRunId } })).toMatchObject({
                state: 'failed', errorCode: 'requester_custody_unavailable', claimedByMachineId: machineId,
                attempt: 1, revision: 2, workflowCustodyState: 'settled',
            });
            const queued = await db.automationRun.findUniqueOrThrow({ where: { id: queuedRunId } });
            await recordWorkflowRequesterCustodyUnavailable({ runId: queuedRunId, machineId: sibling.id,
                installationId: 'different-installation' });
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: queuedRunId } })).toEqual(queued);
            await recordWorkflowRequesterCustodyUnavailable({ runId: queuedRunId, machineId: sibling.id,
                installationId: siblingInstallationId });
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: queuedRunId } })).toMatchObject({
                state: 'failed', errorCode: 'requester_custody_unavailable', claimedByMachineId: sibling.id,
                attempt: 1, revision: 2, workflowCustodyState: 'settled',
            });
        } finally {
            await db.automationRun.deleteMany({ where: { accountId: guest.id } });
            await db.machine.delete({ where: { id: sibling.id } });
            await db.account.delete({ where: { id: guest.id } });
        }
    });

    it("replays terminal pending guest custody through the exact-installation PostgreSQL lookup", async () => {
        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const installationId = randomUUID();
        const terminalPendingId = randomUUID();
        const queuedId = randomUUID();
        for (const [id, state, custody, installation] of [
            [terminalPendingId, 'succeeded', 'pending', installationId],
            [queuedId, 'queued', 'pending', installationId],
            [randomUUID(), 'succeeded', 'settled', installationId],
            [randomUUID(), 'succeeded', 'pending', 'different-installation'],
        ] as const) await db.automationRun.create({ data: {
            id, accountId: guest.id, linkedAccountId: guest.id, originKind: 'direct', causeKind: null, state,
            workflowCustodyState: custody, workflowAcceptedSnapshotEnvelope: 'private accepted content',
            scheduledAt: new Date(), dueAt: new Date(), assignments: { create: {
                machineId, admittedMachineInstallationId: installation,
            } },
        } });
        const socket = createFakeSocket();
        let assignmentReads = 0;
        const stop = observePrismaRequests(db, { before(request) {
            if (request.model === 'AutomationRunAssignment' && request.action === 'findMany') assignmentReads += 1;
        } });
        try {
            await replayWorkflowRunMachineWakes({ custodianAccountId: ownerId, machineId, installationId,
                socket: socket as unknown as Socket });
            const wakes = socket.emit.mock.calls.filter(([event]) => event === 'update').map(([, update]) => update.body);
            expect(wakes.map(wake => wake.runId).sort()).toEqual([queuedId, terminalPendingId].sort());
            expect(wakes).toContainEqual(expect.objectContaining({ runId: terminalPendingId, state: 'succeeded',
                requesterScope: { kind: 'workflow_trigger', id: terminalPendingId } }));
            expect(JSON.stringify(wakes)).not.toContain('private accepted content');
            expect(assignmentReads).toBe(1);
        } finally {
            stop();
            await db.automationRun.deleteMany({ where: { accountId: guest.id } });
            await db.account.delete({ where: { id: guest.id } });
        }
    });

    it("filters interleaved trigger history in the paginated PostgreSQL read", async () => {
        const automation = await db.automation.create({ data: { accountId: ownerId, name: "Trigger history",
            targetType: null, templateCiphertext: "{}" } });
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const siblingTriggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const runIds = Array.from({ length: 4 }, () => randomUUID());
        await db.automationRun.createMany({ data: runIds.map((id, index) => {
            const selectedTriggerId = [triggerId, siblingTriggerId, triggerId, null][index];
            const occurredAt = Date.UTC(2026, 10, 1, 0, 0, index);
            return { id, accountId: ownerId, linkedAccountId: ownerId, automationId: automation.id, originKind: "automation", state: "failed",
                ...encodeAutomationRunCause(selectedTriggerId ? { kind: "trigger", triggerId: selectedTriggerId,
                    triggerKind: "schedule", triggerRevision: 0, occurredAt,
                    occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: selectedTriggerId,
                        evidence: { v: 1, kind: "schedule", scheduledFor: occurredAt } }),
                    evidence: { scheduledFor: occurredAt } } : { kind: "manual", invokedAt: occurredAt }),
                createdAt: new Date(occurredAt), scheduledAt: new Date(occurredAt), dueAt: new Date(occurredAt),
                workflowCustodyState: "settled", workflowAcceptedSnapshotEnvelope: "unopened retained content" };
        }) });
        await db.automationRunAssignment.createMany({ data: runIds.map(runId => ({ runId, machineId, priority: 0 })) });
        const request = { accountId: ownerId, automationId: automation.id, triggerId, limit: 1, pageByteLimit: 1_000_000 };
        try {
            statements.length = 0;
            const first = await listWorkflowRuns(request);
            expect(first.runs.map(run => run.id)).toEqual([runIds[2]]);
            expect(first.nextCursor).toBeTypeOf("string");
            const selectedRunReads = statements.filter(event => /^SELECT\b/.test(event.query.trimStart())
                && /FROM\s+"public"\."AutomationRun"(?:\s|$)/.test(event.query) && event.params.includes(triggerId));
            expect(selectedRunReads).toHaveLength(2);
            expect(selectedRunReads[0]?.query).toContain('GROUP BY');
            expect(selectedRunReads[0]?.query).not.toMatch(/"(?:workflowAcceptedSnapshotEnvelope|workflowDisplaySummaryEnvelope)"/);
            expect(selectedRunReads[1]?.query).toMatch(/ORDER BY.*"createdAt"/s);
            const second = await listWorkflowRuns({ ...request, cursor: first.nextCursor });
            expect(second.runs.map(run => run.id)).toEqual([runIds[0]]);
            expect(second.nextCursor).toBeUndefined();
            expect((await listWorkflowRuns({ ...request, triggerId: siblingTriggerId })).runs.map(run => run.id)).toEqual([runIds[1]]);
            await expect(listWorkflowRuns({ ...request, triggerId: siblingTriggerId, cursor: first.nextCursor }))
                .rejects.toMatchObject({ code: "invalid_input" });
        } finally {
            await db.automationRun.deleteMany({ where: { id: { in: runIds } } });
            await db.automation.delete({ where: { id: automation.id } });
        }
    });

    it("pages only custody-blocking Automation Runs after settlement and preserves exact retirement visibility", async () => {
        const automation = await db.automation.create({ data: { accountId: ownerId, name: "Custody history",
            targetType: null, templateCiphertext: "{}" } });
        const stranger = await db.account.create({ data: { encryptionMode: "plain" } });
        const app = createAuthenticatedTestApp();
        registerWorkflowRunStorageRoutes(app);
        await app.ready();
        const activeId = randomUUID();
        const terminalPendingId = randomUUID();
        const settledIds = Array.from({ length: 160 }, () => randomUUID());
        const runIds = [activeId, terminalPendingId, ...settledIds];
        try {
            await db.automationRun.createMany({ data: runIds.map((id, index) => {
                const timestamp = new Date(Date.UTC(2026, 10, 1, 0, index));
                return { id, accountId: ownerId, linkedAccountId: ownerId, automationId: automation.id, originKind: "automation",
                    ...encodeAutomationRunCause({ kind: "manual", invokedAt: timestamp.getTime() }),
                    state: id === activeId ? "queued" : "succeeded",
                    workflowCustodyState: id === activeId || id === terminalPendingId ? "pending" : "settled",
                    createdAt: timestamp, scheduledAt: timestamp, dueAt: timestamp,
                    workflowAcceptedSnapshotEnvelope: "unopened retained content" };
            }) });
            await db.automationRunAssignment.createMany({ data: runIds.map(runId => ({ runId, machineId, priority: 0 })) });
            const operation = { operation: "list", request: { automationId: automation.id, machineId,
                projection: "membership", limit: 2 }, activeOrPendingCustody: true, pageByteLimit: 1_000_000 } as const;

            const selected = await listStoredWorkflowRuns(ownerId, operation);
            expect(selected.runs.map(run => run.id)).toEqual([terminalPendingId, activeId]);
            expect(selected).not.toHaveProperty("nextCursor");

            const read = (accountId: string) => app.inject({ method: "POST", url: "/v3/automations/runs/workflow-storage",
                headers: { "x-test-user-id": accountId }, payload: operation });
            const response = await read(ownerId);
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ runs: [{ id: terminalPendingId }, { id: activeId }] });
            const refusedScope = await read(stranger.id);
            expect(refusedScope.statusCode).toBe(200);
            expect(refusedScope.json()).toMatchObject({ runs: [] });

            // Existing inventory still exposes the newer settled rows.
            const { activeOrPendingCustody: _retirementOnly, ...plainList } = operation;
            const inventory = await listStoredWorkflowRuns(ownerId, plainList);
            expect(inventory.runs.map(run => run.id)).toEqual(settledIds.slice(-2).reverse());
            const inventoryCursor = "nextCursor" in inventory ? inventory.nextCursor : undefined;
            expect(inventoryCursor).toBeTypeOf("string");
            await expect(listStoredWorkflowRuns(ownerId, { ...operation,
                request: { ...operation.request, cursor: inventoryCursor } }))
                .rejects.toMatchObject({ code: "invalid_input" });

            const oneBlocker = { ...operation, request: { ...operation.request, limit: 1 } };
            const first = await listStoredWorkflowRuns(ownerId, oneBlocker);
            expect(first.runs.map(run => run.id)).toEqual([terminalPendingId]);
            const firstCursor = "nextCursor" in first ? first.nextCursor : undefined;
            expect(firstCursor).toBeTypeOf("string");
            const second = await listStoredWorkflowRuns(ownerId, { ...oneBlocker,
                request: { ...oneBlocker.request, cursor: firstCursor } });
            expect(second.runs.map(run => run.id)).toEqual([activeId]);
            expect(second).not.toHaveProperty("nextCursor");
        } finally {
            await app.close();
            await db.automationRun.deleteMany({ where: { id: { in: runIds } } });
            await db.automation.delete({ where: { id: automation.id } });
            await db.account.delete({ where: { id: stranger.id } });
        }
    });

    it("reads one exact invocation and newest parent slot without opening the other 500 progress bodies", async () => {
        const base = { accountId: ownerId, runId, progressEnvelopes: true as const, pageByteLimit: 4_000_000 };
        statements.length = 0;
        const exact = await listWorkflowRunInvocations({ ...base, invocationId: children[7]! });
        const exactCosts = costs();
        console.info("WORKFLOW_EXACT_READ_SQL", JSON.stringify({ historyRows: 502, ...exactCosts,
            returnedRows: exact.invocations.length, progressBodies: Object.keys(exact.progressEnvelopesByInvocationId ?? {}).length }));
        expect(exact.invocations.map(row => row.id)).toEqual([children[7]]);
        expect(exact.progressEnvelopesByInvocationId).toEqual({ [children[7]!]: envelopes.get(children[7]!) });
        statements.length = 0;
        const slot = await listWorkflowRunInvocations({ ...base, parentRecordId: rootId, memberOrdinal: "7" });
        const slotCosts = costs();
        const parentReads = statements.filter(event => /^SELECT\b/i.test(event.query.trimStart())
            && /FROM\s+"public"\."AutomationRun"(?:\s|$)/.test(event.query));
        console.info("WORKFLOW_SLOT_PARENT_READS", parentReads.length);
        expect(parentReads).toHaveLength(1);
        expect(slot.invocations.map(row => row.id)).toEqual([latestId]);
        expect(slot.progressEnvelopesByInvocationId).toEqual({ [latestId]: envelopes.get(latestId) });
        expect(exactCosts.invocationSelects).toBe(1);
        expect(slotCosts.invocationSelects).toBe(1);
        const replacementRoot = randomUUID();
        const rootEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: "plain",
            binding: { v: 1, purpose: "invocation_progress", accountId: ownerId, runId, recordId: replacementRoot,
                sequence: "502", parentRecordId: null, memberOrdinal: "0", attempt: "1" },
            progress: { kind: "happier.workflow-progress.v1", blockKind: "root", invocationPath: { blockId: "$root", scope: [] },
                attempt: "1", logicalInvocationRecordId: rootId, previousAttemptRecordId: rootId } }));
        await db.workflowRunInvocation.create({ data: { id: replacementRoot, runId, sequence: 502n, parentRecordId: null,
            memberOrdinal: 0n, attempt: 1n, lifecycle: "pending", contentEnvelope: rootEnvelope } });
        try {
            statements.length = 0;
            const roots = await listWorkflowRunInvocations({ ...base, parentRecordId: null, memberOrdinal: "0" });
            const rootCosts = costs();
            expect(roots.invocations.map(row => row.id)).toEqual([replacementRoot]);
            expect(roots.progressEnvelopesByInvocationId).toEqual({ [replacementRoot]: rootEnvelope });
            expect(rootCosts.invocationSelects).toBe(1);
            console.info("WORKFLOW_CURRENT_ROOT_SQL", JSON.stringify({ historyRows: 503, ...rootCosts, progressBodies: 1 }));
        } finally { await db.workflowRunInvocation.delete({ where: { id: replacementRoot } }); }
        console.info("WORKFLOW_NARROW_READ_SQL", JSON.stringify({ historyRows: 502, exact: exactCosts, slot: slotCosts,
            exactProgressBodies: Object.keys(exact.progressEnvelopesByInvocationId!).length,
            slotProgressBodies: Object.keys(slot.progressEnvelopesByInvocationId!).length }));
        await expect(listWorkflowRunInvocations({ ...base, invocationId: randomUUID() })).resolves.toMatchObject({ invocations: [], progressEnvelopesByInvocationId: {} });
        await db.workflowRunInvocation.update({ where: { id: children[7] }, data: { lifecycle: "waiting_for_review" } });
        try {
            const held = await listWorkflowRunInvocations({ ...base, parentRecordId: rootId, memberOrdinal: "7", lifecycles: ["waiting_for_review"] });
            expect(held.invocations).toEqual([]);
        } finally { await db.workflowRunInvocation.update({ where: { id: children[7] }, data: { lifecycle: "running" } }); }
    });

    it("reads only control facts and the requested root, without fetching accepted program content", async () => {
        const app = createAuthenticatedTestApp();
        registerWorkflowRunStorageRoutes(app);
        await app.ready();
        const read = (projection: string, accountId = ownerId) => app.inject({ method: "POST", url: "/v3/automations/runs/workflow-storage",
            headers: { "x-test-user-id": accountId }, payload: { operation: "get", runId, projection } });
        const stranger = await db.account.create({ data: { encryptionMode: "plain" } });
        try {
            for (const projection of ["control", "revision"]) {
                statements.length = 0;
                const response = await read(projection);
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toEqual({ run: { state: "running", revision: 0 },
                    ...(projection === "control" ? { rootProgress: { index: expect.objectContaining({ id: rootId }), contentEnvelope: envelopes.get(rootId) } } : {}) });
                const selected = statements.filter(event => /^SELECT\b/i.test(event.query.trimStart()));
                const contentReads = selected.filter(event => /SELECT[^;]*"workflowAcceptedSnapshotEnvelope"[^;]*FROM/s.test(event.query));
                expect(contentReads).toHaveLength(0);
                expect(selected.filter(event => event.query.includes('"WorkflowRunInvocation"'))).toHaveLength(projection === "control" ? 1 : 0);
                const parentReads = selected.filter(event => /FROM\s+"public"\."AutomationRun"(?:\s|$)/.test(event.query));
                console.info("WORKFLOW_CONTROL_READ_SQL", JSON.stringify({ projection, parentReads: parentReads.length,
                    acceptedProgramReads: contentReads.length, ...costs() }));
                expect(parentReads).toHaveLength(1);
            }
            expect((await read("control", stranger.id)).statusCode).not.toBe(200);
            await db.workflowRunInvocation.update({ where: { id: rootId }, data: { contentEnvelope: envelopes.get(children[0]!)! } });
            expect((await read("control")).json()).toMatchObject({ rootProgress: null });
            await db.workflowRunInvocation.update({ where: { id: rootId }, data: { contentEnvelope: envelopes.get(rootId)! } });
            await db.automationRun.update({ where: { id: runId }, data: { state: "pause_requested", revision: { increment: 1 } } });
            expect((await read("control")).json()).toMatchObject({ run: { state: "pause_requested", revision: 1 } });
            await db.account.update({ where: { id: ownerId }, data: { encryptionMode: 'e2ee' } });
            expect((await read("control")).statusCode).not.toBe(200);
        } finally {
            await db.account.update({ where: { id: ownerId }, data: { encryptionMode: 'plain' } });
            await db.workflowRunInvocation.update({ where: { id: rootId }, data: { contentEnvelope: envelopes.get(rootId)! } });
            await db.automationRun.update({ where: { id: runId }, data: { state: "running", revision: 0 } });
            await db.account.delete({ where: { id: stranger.id } });
            await app.close();
        }
    });

    it("discloses byte-bounded parent progress through the real HTTP route and rejects mis-bound reads", async () => {
        const app = createAuthenticatedTestApp();
        registerWorkflowRunStorageRoutes(app);
        await app.ready();
        const read = (input: object) => app.inject({ method: "POST", url: "/v3/automations/runs/workflow-storage",
            headers: { "x-test-user-id": ownerId }, payload: { operation: "invocations.list", runId, pageByteLimit: 5000, ...input } });
        try {
            const response = await read({ parentRecordId: rootId, progressEnvelopes: true });
            expect(response.statusCode, response.body).toBe(200);
            const page: Awaited<ReturnType<typeof listWorkflowRunInvocations>> = response.json();
            expect(page.invocations).toHaveLength(1);
            const index = WorkflowRunInvocationIndexV1Schema.parse(page.invocations[0]);
            expect(page.progressEnvelopesByInvocationId).toEqual({ [page.invocations[0]!.id]: envelopes.get(page.invocations[0]!.id) });
            expect(openWorkflowProgressStoredEnvelopeV1({ mode: "plain", binding: { v: 1, purpose: "invocation_progress", accountId: ownerId,
                runId, recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
                memberOrdinal: index.memberOrdinal, attempt: index.attempt },
                envelope: JSON.parse(page.progressEnvelopesByInvocationId![index.id]!) })).toMatchObject({ kind: "available" });
            expect(measureExternalActionResultResponseEnvelopeUtf8BytesV1(page)).toBeLessThanOrEqual(5000);
            expect(page.nextCursor).toBeTypeOf("string");
            const second = await read({ parentRecordId: rootId, progressEnvelopes: true, cursor: page.nextCursor });
            expect(second.statusCode, second.body).toBe(200);
            const secondPage: Awaited<ReturnType<typeof listWorkflowRunInvocations>> = second.json();
            expect(secondPage.invocations[0]!.id).not.toBe(page.invocations[0]!.id);
            expect((await read({ parentRecordId: rootId, memberOrdinal: "7", progressEnvelopes: true })).json()).toMatchObject({ invocations: [{ id: latestId }] });
            const rootResponse = await read({ parentRecordId: null, memberOrdinal: "0", progressEnvelopes: true });
            expect(rootResponse.statusCode, rootResponse.body).toBe(200);
            const rootPage: Awaited<ReturnType<typeof listWorkflowRunInvocations>> = rootResponse.json();
            expect(rootPage.invocations.map(row => row.id)).toEqual([rootId]);
            expect(rootPage.progressEnvelopesByInvocationId).toEqual({ [rootId]: envelopes.get(rootId) });
            expect(rootPage.nextCursor).toBeUndefined();
            expect((await read({ invocationId: children[7], progressEnvelopes: true })).json()).toMatchObject({ invocations: [{ id: children[7] }] });
            expect((await read({ parentRecordIds: [rootId], progressEnvelopes: true, limit: 1 })).json()).toMatchObject({ invocations: [{ id: children[0] }] });
            // A selector cannot be silently dropped or reused as a broad history cursor.
            expect((await read({ invocationId: children[7], parentRecordId: rootId })).statusCode).toBe(400);
            expect((await read({ invocationId: children[7], cursor: page.nextCursor })).statusCode).toBe(422);
            expect((await read({ invocationId: children[7], runId: randomUUID() })).statusCode).not.toBe(200);
        } finally { await app.close(); }
    });

    it("set-reads directly selected parent histories beyond PostgreSQL's bind count without unrelated root bodies", async () => {
        // Invocation ids are bounded NFC strings, not necessarily UUIDs. This
        // caller set fits the HTTP input byte budget but exceeds 32767 binds.
        const parentRecordIds = [rootId, ...Array.from({ length: 35_000 }, (_, index) => `absent-${index}`)];
        statements.length = 0;
        const page = await listWorkflowRunInvocations({ accountId: ownerId, runId, parentRecordIds,
            progressEnvelopes: true, limit: 1, pageByteLimit: 5000, lifecycles: ["running"] });
        const batchCosts = costs();
        console.info("WORKFLOW_PARENT_BATCH_SQL", JSON.stringify({ requestedParents: parentRecordIds.length,
            requestBytes: Buffer.byteLength(JSON.stringify({ operation: "invocations.list", runId, parentRecordIds,
                progressEnvelopes: true, limit: 1, pageByteLimit: 5000 })), ...batchCosts,
            returnedRows: page.invocations.length, progressBodies: Object.keys(page.progressEnvelopesByInvocationId ?? {}).length }));
        expect(page.invocations.map(row => row.id)).toEqual([children[0]]);
        expect(page.progressEnvelopesByInvocationId).toEqual({ [children[0]!]: envelopes.get(children[0]!) });
        expect(page.nextCursor).toBeTypeOf("string");
        expect(batchCosts.invocationSelects).toBe(2);
        expect(batchCosts.maxBindParameters).toBeLessThan(10);
        const second = await listWorkflowRunInvocations({ accountId: ownerId, runId, parentRecordIds: [...parentRecordIds].reverse(),
            progressEnvelopes: true, limit: 1, cursor: page.nextCursor, pageByteLimit: 5000, lifecycles: ["running"] });
        expect(second.invocations.map(row => row.id)).toEqual([children[1]]);
        await expect(listWorkflowRunInvocations({ accountId: ownerId, runId, parentRecordIds: [rootId],
            cursor: page.nextCursor, pageByteLimit: 5000 })).rejects.toMatchObject({ code: "invalid_input" });
    });

    it("measures summary, membership and changed versus repeated publication without private-body fanout", async () => {
        const sourceIds = Array.from({ length: 500 }, () => randomUUID());
        statements.length = 0;
        const summary = await summarizeWorkflowRuns({ accountId: ownerId, sourceArtifactIds: sourceIds, recent: 3, pageByteLimit: 1_000_000 });
        const summaryCosts = costs();
        expect(summary.summaries).toHaveLength(500);
        const summaryPrivateColumns = statements.some(event => /"(?:workflowAcceptedSnapshotEnvelope|workflowCheckpointEnvelope|contentEnvelope)"/.test(event.query));
        expect(summaryPrivateColumns).toBe(false);
        statements.length = 0;
        expect((await listWorkflowRuns({ accountId: ownerId, attention: "required", projection: "membership", pageByteLimit: 1_000_000 })).runs).toEqual([]);
        const attentionCosts = costs();
        const publication = vi.spyOn(eventRouter, "emitUpdate");
        const input = { accountId: ownerId, runId, machineId, parentAttempt: 1, invocationId: children[0]!, invocationAttempt: 0n,
            expectedContentRevision: 0n, expectedLifecycle: "running" as const, lifecycle: "waiting_for_review" as const,
            contentEnvelope: envelopes.get(children[0]!)!, accountCurrentness: { mode: "plain" as const, version: 0, contentKeyFingerprint: null } };
        try {
            statements.length = 0;
            const changed = await commitWorkflowInvocationFact(input);
            const changedCosts = costs();
            const changedEmissions = publication.mock.calls.length;
            publication.mockClear();
            statements.length = 0;
            const repeated = await commitWorkflowInvocationFact({ ...input, expectedContentRevision: BigInt(changed.contentRevision), expectedLifecycle: "waiting_for_review" });
            const repeatedCosts = costs();
            expect(publication.mock.calls).toHaveLength(0);
            console.info("WORKFLOW_SERVER_COSTS", JSON.stringify({ historyRows: 502, requestedSources: 500,
                summary: summaryCosts, summaryPrivateColumns, attention: attentionCosts,
                changed: { ...changedCosts, socketEmissions: changedEmissions }, repeated: { ...repeatedCosts, socketEmissions: 0 } }));
            expect(changed).toMatchObject({ lifecycle: "waiting_for_review", contentRevision: "1" });
            expect(changedEmissions).toBe(1);
            expect(repeated).toEqual(changed);
            expect(repeatedCosts.statements).toBeLessThanOrEqual(11);
            expect(repeatedCosts.invocationSelects).toBe(2);
            expect(statements.filter(({ query }) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(query)
                && query.includes('"WorkflowRunInvocation"'))).toEqual([]);
            const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ mode: "plain",
                binding: { v: 1, purpose: "checkpoint", accountId: ownerId, runId },
                checkpoint: { kind: "happier.workflow-checkpoint.v1", rootRecordId: rootId, nextSequence: "503",
                    frontier: { nextBlockOrdinal: 1, paused: false } },
            }));
            await db.automationRun.update({ where: { id: runId }, data: { workflowCheckpointEnvelope: checkpointEnvelope } });
            const nextId = randomUUID();
            const nextEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: "plain",
                binding: { v: 1, purpose: "invocation_progress", accountId: ownerId, runId,
                    recordId: nextId, sequence: "502", parentRecordId: rootId, memberOrdinal: "500", attempt: "0" },
                progress: { kind: "happier.workflow-progress.v1", invocationPath: { blockId: "work", scope: [] },
                    blockKind: "step", attempt: "0", logicalInvocationRecordId: nextId },
            }));
            statements.length = 0;
            const admission = await admitWorkflowInvocations({ accountId: ownerId, runId, machineId, parentAttempt: 1,
                expectedRevision: changed.parentRevision, accountCurrentness: input.accountCurrentness, checkpointEnvelope,
                invocations: [{ id: nextId, sequence: 502n, parentRecordId: rootId, memberOrdinal: 500n,
                    lifecycle: "admitting", contentEnvelope: nextEnvelope }] });
            const admissionCosts = costs();
            expect(admission).toMatchObject({ disposition: "created", invocations: [{ id: nextId, lifecycle: "admitting" }] });
            statements.length = 0;
            const { lifecycle: _heldLifecycle, ...reviewInput } = input;
            const resolved = await completeWorkflowInvocationReview({ ...reviewInput,
                expectedContentRevision: BigInt(changed.contentRevision), mode: "use_result" });
            const resolutionCosts = costs();
            expect(resolved.disposition).toBe("completed");
            await db.automationRun.update({ where: { id: runId }, data: { state: "interrupted" } });
            statements.length = 0;
            const recovery = await listWorkflowRunsForRecovery({ accountId: ownerId, machineId, pageByteLimit: 1_000_000 });
            const recoveryCosts = costs();
            expect(recovery.candidates.map(candidate => candidate.run.id)).toEqual([runId]);
            console.info("WORKFLOW_STORAGE_PHASE_SQL", JSON.stringify({ historyRows: 502, admission: admissionCosts,
                holdResolution: resolutionCosts, recoveryEnumeration: recoveryCosts }));
            // The held sibling does not require an attention lookup for this no-origin allocation.
            expect(admissionCosts.invocationSelects).toBeLessThanOrEqual(2);
        } finally { publication.mockRestore(); }
    });

    it("selects exact recovery custody before reading a fleet of pending Runs", async () => {
        const ids = Array.from({ length: 1_000 }, () => randomUUID());
        const createdAt = new Date();
        await db.automationRun.createMany({ data: ids.map(id => ({ id, accountId: ownerId, linkedAccountId: ownerId, originKind: "direct", causeKind: null,
            state: "succeeded", workflowCustodyState: "pending", workflowAcceptedSnapshotEnvelope: "unopened-accepted",
            claimedByMachineId: machineId, attempt: 3, scheduledAt: createdAt, dueAt: createdAt, createdAt })) });
        await db.automationRunAssignment.createMany({ data: ids.map(runId => ({ runId, machineId, priority: 0 })) });
        try {
            statements.length = 0;
            const exact = await listWorkflowRunsForRecovery({ accountId: ownerId, machineId, runId: ids[0]!, pageByteLimit: 1_000_000 });
            const selection = statements.filter(event => /^SELECT\b/i.test(event.query.trimStart()) && event.query.includes('"AutomationRun"'));
            expect(exact.candidates.map(candidate => [candidate.run.id, candidate.parentAttempt])).toEqual([[ids[0], 3]]);
            expect(exact.nextCursor).toBeUndefined();
            expect(selection).toHaveLength(1);
            expect(selection[0]!.params).toContain(ids[0]);
            console.info("WORKFLOW_EXACT_RECOVERY_SQL", JSON.stringify({ pendingRuns: ids.length, returnedRows: exact.candidates.length, ...costs() }));
            const absent = await listWorkflowRunsForRecovery({ accountId: ownerId, machineId, runId: randomUUID(), pageByteLimit: 4096 });
            expect(absent.candidates).toEqual([]);
            const foreignMachine = await listWorkflowRunsForRecovery({ accountId: ownerId, machineId: randomUUID(), runId: ids[0]!, pageByteLimit: 4096 });
            expect(foreignMachine.candidates).toEqual([]);
            const foreignAccount = await db.account.create({ data: { encryptionMode: "plain" } });
            try {
                expect((await listWorkflowRunsForRecovery({ accountId: foreignAccount.id, machineId, runId: ids[0]!, pageByteLimit: 4096 })).candidates).toEqual([]);
            } finally { await db.account.delete({ where: { id: foreignAccount.id } }); }
            await db.automationRun.update({ where: { id: ids[0] }, data: { workflowCustodyState: "settled" } });
            expect((await listWorkflowRunsForRecovery({ accountId: ownerId, machineId, runId: ids[0]!, pageByteLimit: 4096 })).candidates).toEqual([]);
        } finally { await db.automationRun.deleteMany({ where: { id: { in: ids } } }); }
    });

    async function measureBirthCost<T>(phase: string, run: () => Promise<T>): Promise<T> {
        statements.length = 0;
        const beforeAttempts = transactionAttempts;
        const modelReads: Record<string, { queries: number; rows: number }> = {};
        const stop = observePrismaRequests(client, { after(request, result) {
            if (!request.model || !["findMany", "findUnique", "findUniqueOrThrow", "findFirst", "findFirstOrThrow"].includes(request.action)) return;
            const key = `${request.model}.${request.action}`;
            const count = modelReads[key] ??= { queries: 0, rows: 0 };
            count.queries += 1;
            count.rows += Array.isArray(result) ? result.length : result == null ? 0 : 1;
        } });
        try { return await run(); }
        finally {
            stop();
            console.info("WORKFLOW_SESSION_BIRTH_COST", JSON.stringify({ phase, sourceOperations: 1,
                attempts: transactionAttempts - beforeAttempts, ...costs(), modelReads }));
        }
    }

    it("creates a Session and its sessionStarted Run without replaying a stronger Account admission", async () => {
        const tagPrefix = `birth-lifecycle-${randomUUID()}`;
        const create = (tag: string) => {
            const prepared = prepareLayout1SessionCreate({ accountId: ownerId, tag,
                metadata: '{"v":1}', ownerMetadata: { t: "plain", v: { v: 1 } },
                agentState: null, dataEncryptionKey: null, requestedEncryptionMode: undefined,
                requestedStorageState: undefined, organizationPlacement: undefined,
                accountEncryptionMode: "plain", storagePolicy: "optional", defaultAccountMode: "plain",
            });
            if (!prepared.ok) throw new Error(`Unexpected birth fixture refusal: ${prepared.rejection.reason}`);
            return createOrRejoinLayout1SessionByTag(prepared.prepared, createPresentUserSessionAccessAuthentication());
        };
        const automationId = randomUUID();
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        try {
            statements.length = 0;
            const beforeControlAttempts = transactionAttempts;
            expect(await measureBirthCost("no-trigger-create", () => create(`${tagPrefix}-control`))).toMatchObject({ kind: "created" });
            expect(transactionAttempts - beforeControlAttempts).toBe(1);
            const controlAccountLocks = statements.filter(event => event.query.includes('FROM "Account"') && /FOR (?:KEY SHARE|UPDATE)\b/.test(event.query));
            expect(controlAccountLocks.some(event => /FOR KEY SHARE\b/.test(event.query))).toBe(true);
            expect(controlAccountLocks.some(event => /FOR UPDATE\b/.test(event.query))).toBe(false);
            const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
                v: 2, templateVersion: 1, triggerEvidence: null,
                workflow: { t: "plain", v: { workspace: { directory: "/tmp/lifecycle-birth" }, executionTarget: { kind: "session" } } },
            });
            if (recipe.kind !== "available") throw new Error("Birth lifecycle recipe unavailable");
            await db.automation.create({ data: { id: automationId, accountId: ownerId, name: "Birth lifecycle",
                enabled: true, templateVersion: 1, templateCiphertext: recipe.serialized, workflowDefinitionId: "builtin:keep-going",
                assignments: { create: { machineId, enabled: true } },
            } });
            const definition: AutomationSessionLifecycleTrigger = {
                kind: "sessionLifecycle", events: ["sessionArchived"], policy: { kind: "everyMatch" },
            };
            await db.automationTrigger.create({ data: { id: triggerId, automationId, kind: "sessionLifecycle", enabled: true,
                revision: 1, ...encodeAutomationSessionLifecycleConfiguration(projectAutomationSessionLifecycleStructuralTrigger(definition)),
                definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: "plain",
                    binding: { v: 1, automationId, triggerId, triggerRevision: 1, triggerKind: "sessionLifecycle" }, definition })),
            } });
            const beforeArchivedAttempts = transactionAttempts;
            expect(await measureBirthCost("archived-only-create", () => create(`${tagPrefix}-archived-only`)))
                .toMatchObject({ kind: "created" });
            expect(transactionAttempts - beforeArchivedAttempts).toBe(1);
            const archivedAccountLocks = statements.filter(event => event.query.includes('FROM "Account"') && /FOR (?:KEY SHARE|UPDATE)\b/.test(event.query));
            expect(archivedAccountLocks.some(event => /FOR KEY SHARE\b/.test(event.query))).toBe(true);
            expect(archivedAccountLocks.some(event => /FOR UPDATE\b/.test(event.query))).toBe(false);
            expect(await db.automationRun.count({ where: { triggerId } })).toBe(0);
            const startedDefinition: AutomationSessionLifecycleTrigger = { ...definition, events: ["sessionStarted"] };
            await db.automationTrigger.update({ where: { id: triggerId }, data: {
                ...encodeAutomationSessionLifecycleConfiguration(projectAutomationSessionLifecycleStructuralTrigger(startedDefinition)),
                definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: "plain",
                    binding: { v: 1, automationId, triggerId, triggerRevision: 1, triggerKind: "sessionLifecycle" }, definition: startedDefinition })),
            } });
            const beforeAttempts = transactionAttempts;
            const result = await measureBirthCost("demanded-create", () => create(`${tagPrefix}-candidate`)).then(outcome => ({ outcome }), (error: unknown) => ({ error }));
            const attempts = transactionAttempts - beforeAttempts;
            console.info("WORKFLOW_SESSION_BIRTH_ATTEMPTS", JSON.stringify({ attempts,
                error: "error" in result && result.error instanceof Error ? result.error.name : null }));
            expect(attempts).toBe(1);
            expect(result).toMatchObject({ outcome: { kind: "created" } });
            if (!("outcome" in result) || result.outcome.kind !== "created") throw new Error("Birth did not commit");
            expect(await db.automationRun.findMany({ where: { triggerId }, select: { causeSourceSessionId: true, causeSessionLifecycleEvent: true } }))
                .toEqual([{ causeSourceSessionId: result.outcome.session.id, causeSessionLifecycleEvent: "sessionStarted" }]);
            // Restoring this tag publishes Session recency but admits no new lifecycle Run.
            await db.session.update({ where: { id: result.outcome.session.id }, data: { archivedAt: new Date() } });
            statements.length = 0;
            const beforeRejoinAttempts = transactionAttempts;
            const restoreTransactions = new Set<string>();
            const stopRestoreObservation = observePrismaRequests(client, { before(request) {
                // Observe the native persistence boundary, not the API's separate
                // existing-tag read and publication-preparation snapshot.
                if (request.model !== "Session" || !request.args || typeof request.args !== "object") return;
                const data = Reflect.get(request.args, "data");
                if (!data || typeof data !== "object" || !Object.hasOwn(data, "archivedAt")
                    || Reflect.get(data, "archivedAt") !== null) return;
                expect(request.transactionId).toBeTypeOf("string");
                restoreTransactions.add(request.transactionId!);
            } });
            try {
                expect(await measureBirthCost("tag-restore", () => create(`${tagPrefix}-candidate`)))
                    .toMatchObject({ kind: "rejoined", session: { id: result.outcome.session.id, archivedAt: null } });
            } finally { stopRestoreObservation(); }
            expect(restoreTransactions.size).toBe(1);
            console.info("WORKFLOW_SESSION_RESTORE_TRANSACTIONS", JSON.stringify({
                apiTransactions: transactionAttempts - beforeRejoinAttempts, restoreWriteTransactions: restoreTransactions.size,
            }));
            const rejoinAccountLocks = statements.filter(event => event.query.includes('FROM "Account"') && /FOR (?:KEY SHARE|UPDATE)\b/.test(event.query));
            expect(rejoinAccountLocks.some(event => /FOR KEY SHARE\b/.test(event.query))).toBe(true);
            expect(rejoinAccountLocks.some(event => /FOR UPDATE\b/.test(event.query))).toBe(false);
            expect(await db.automationRun.count({ where: { triggerId } })).toBe(1);
        } finally {
            await db.automationRun.deleteMany({ where: { automationId } });
            await db.automation.deleteMany({ where: { id: automationId } });
            await db.session.deleteMany({ where: { accountId: ownerId, tag: { startsWith: tagPrefix } } });
        }
    });

    it.each([
        ["owner", "public"], ["owner", "in_transaction"],
        ["owner_migration", "public"], ["owner_migration", "in_transaction"],
    ] as const)("commits the first user-action Run with a %s tuple through the %s owner entry", async (mode, entry) => {
        const automationId = randomUUID();
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const requestId = randomUUID();
        const turnId = randomUUID();
        const observedAt = Date.now();
        const agentState = { requests: { [requestId]: {
            kind: "user_action", tool: "AskUserQuestion", arguments: {}, createdAt: observedAt,
        } } };
        const agentStateBytes = JSON.stringify(agentState);
        const owner = createSessionOwnerMetadataV1({ metadata: {} });
        if (!owner.ok) throw new Error("Owner metadata fixture refused");
        const ownerMetadata = createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata);
        const sharedBytes = JSON.stringify(projectSessionSharedMetadataV1({ metadata: {}, agentState }));
        const session = await db.session.create({ data: { accountId: ownerId, tag: randomUUID(), encryptionMode: "plain",
            metadataLayoutVersion: mode === "owner_migration" ? 0 : 1,
            metadata: mode === "owner_migration" ? "{}" : sharedBytes,
            ownerMetadata: mode === "owner_migration" ? null : encodeSessionOwnerMetadataEnvelopeV1(ownerMetadata),
            agentState: mode === "owner_migration" ? agentStateBytes : "{}",
        } });
        try {
            const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({ v: 2, templateVersion: 1, triggerEvidence: null,
                workflow: { t: "plain", v: { workspace: { directory: "/tmp/lifecycle-metadata" }, executionTarget: { kind: "session" } } } });
            if (recipe.kind !== "available") throw new Error("Metadata lifecycle recipe unavailable");
            await db.automation.create({ data: { id: automationId, accountId: ownerId, name: "Metadata lifecycle", enabled: true,
                templateVersion: 1, templateCiphertext: recipe.serialized, workflowDefinitionId: "builtin:keep-going",
                assignments: { create: { machineId, enabled: true } } } });
            const definition: AutomationSessionLifecycleTrigger = {
                kind: "sessionLifecycle", events: ["userActionRequired"], policy: { kind: "everyMatch" },
            };
            await db.automationTrigger.create({ data: { id: triggerId, automationId, kind: "sessionLifecycle", enabled: true,
                revision: 1, ...encodeAutomationSessionLifecycleConfiguration(projectAutomationSessionLifecycleStructuralTrigger(definition)),
                definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: "plain",
                    binding: { v: 1, automationId, triggerId, triggerRevision: 1, triggerKind: "sessionLifecycle" }, definition })),
            } });
            expect(await applySessionTurnMutation({ actorUserId: ownerId, authentication: createPresentUserSessionAccessAuthentication(),
                mutation: { v: 1, sessionId: session.id, turnId, action: "begin", mutationId: randomUUID(), observedAt,
                    initiator: "user", workDepth: 0 } })).toMatchObject({ ok: true, didApply: true });
            const activitySummaryV1 = { pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 1,
                pendingRequestNewestCreatedAt: observedAt, newUserActionRequiredOccurrences: [
                    { sourceTurnId: turnId, requestId, requestKind: "user_action" as const, occurredAt: observedAt },
                ] };
            const patch: UpdateSessionMetadataEnvelopeTupleInput = mode === "owner_migration" ? {
                mode, actorUserId: ownerId, sessionId: session.id,
                expectedAccountEncryptionMode: "plain", expectedAccountContentPublicKeyFingerprint: null,
                source: { metadataLayoutVersion: 0, metadata: { version: 0, ciphertext: "{}" }, ownerMetadata: null,
                    agentState: { version: 0, ciphertext: agentStateBytes } },
                target: { metadataLayoutVersion: 1, sharedMetadata: { ciphertext: sharedBytes }, ownerMetadata,
                    agentState: { ciphertext: agentStateBytes } }, activitySummaryV1,
            } : {
                mode, actorUserId: ownerId, sessionId: session.id, metadataLayoutVersion: 1,
                expectedOwnerMetadata: ownerMetadata, ownerMetadata, sharedMetadata: { ciphertext: sharedBytes, expectedVersion: 0 },
                agentState: { ciphertext: agentStateBytes, expectedVersion: 0 }, activitySummaryV1,
            };
            const commit = () => entry === "public" ? updateSessionMetadataEnvelopeTuple(patch)
                : inTx(tx => updateSessionMetadataEnvelopeTupleInTx(tx, patch));
            expect(await measureBirthCost(`metadata-${mode}-${entry}`, commit)).toMatchObject({ ok: true });
            expect(await db.session.findUniqueOrThrow({ where: { id: session.id } }))
                .toMatchObject({ metadataLayoutVersion: 1, pendingUserActionRequestCount: 1 });
            const runs = () => db.automationRun.findMany({ where: { triggerId },
                select: { causeSourceSessionId: true, causeSessionLifecycleEvent: true } });
            expect(await runs()).toEqual([{ causeSourceSessionId: session.id, causeSessionLifecycleEvent: "userActionRequired" }]);
            if (mode === "owner_migration") {
                // Exact migration replay consumes the committed result, and must
                // not turn a retained request into another lifecycle Run.
                expect(await commit()).toMatchObject({ ok: true });
                expect(await runs()).toHaveLength(1);
            }
        } finally {
            await db.automationRun.deleteMany({ where: { automationId } });
            await db.automation.deleteMany({ where: { id: automationId } });
            await db.session.delete({ where: { id: session.id } });
        }
    });

    it("retains content admission for a completed Session turn without lifecycle admission candidates", async () => {
        const session = await db.session.create({ data: {
            accountId: ownerId, tag: `no-lifecycle-${randomUUID()}`, encryptionMode: "plain", metadata: "{}",
        } });
        const authentication = createPresentUserSessionAccessAuthentication();
        const common = { v: 1 as const, sessionId: session.id, turnId: `turn-${randomUUID()}` };
        try {
            expect(await applySessionTurnMutation({ actorUserId: ownerId, authentication,
                mutation: { ...common, action: "begin", mutationId: randomUUID(), observedAt: Date.now(),
                    initiator: "user", workDepth: 0 },
            })).toMatchObject({ ok: true, didApply: true });
            statements.length = 0;
            const beforeAttempts = transactionAttempts;
            const completion = await applySessionTurnMutation({ actorUserId: ownerId, authentication,
                mutation: { ...common, action: "complete", mutationId: randomUUID(), observedAt: Date.now() },
            });
            expect(completion).toMatchObject({ ok: true, didApply: true });
            expect(transactionAttempts - beforeAttempts).toBe(1);
            const accountLocks = statements.filter(event => event.query.includes('FROM "Account"') && /FOR (?:KEY SHARE|UPDATE)\b/.test(event.query));
            expect(accountLocks.some(event => /FOR KEY SHARE\b/.test(event.query))).toBe(true);
            expect(accountLocks.some(event => /FOR UPDATE\b/.test(event.query))).toBe(false);
            console.info("WORKFLOW_NO_LIFECYCLE_COMPLETION_SQL", JSON.stringify(costs()));
        } finally { await db.session.delete({ where: { id: session.id } }); }
    });

    it("reads only the latest applicable lifecycle Run per trigger in one PostgreSQL query regardless of retained history", async () => {
        const sourceSession = await db.session.create({ data: {
            accountId: ownerId, tag: `lifecycle-cost-${randomUUID()}`, encryptionMode: "plain", metadata: "{}",
        } });
        const sourceTurnId = `turn-${randomUUID()}`;
        const authentication = createPresentUserSessionAccessAuthentication();
        const mutateTurn = (action: "begin" | "complete") => {
            const common = { v: 1 as const, sessionId: sourceSession.id, turnId: sourceTurnId,
                mutationId: `${action}-${randomUUID()}`, observedAt: Date.now() };
            return applySessionTurnMutation({ actorUserId: ownerId, authentication,
                mutation: action === "begin"
                    ? { ...common, action, initiator: "user", workDepth: 0 }
                    : { ...common, action },
            });
        };
        const recipe = serializeAutomationStoredDefinitionExecutionRecipeV1({
            v: 1, templateVersion: 1, template: { t: "plain", v: { v: 1, prompt: "Latest lifecycle status" } },
            triggerEvidence: null, target: { kind: "newSession", spawn: {
                executionTarget: { serverId: `server-${machineId}`, machineId },
                directory: { kind: "path", path: "/tmp/lifecycle-cost" },
                agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.codex", localId: "codex" } },
            } },
        });
        const workflowRecipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
            v: 2, templateVersion: 1, triggerEvidence: null,
            workflow: { t: "plain", v: { workspace: { directory: "/tmp/lifecycle-cost" }, executionTarget: { kind: "session" } } },
        });
        if (recipe.kind !== "available" || workflowRecipe.kind !== "available") throw new Error("Lifecycle cost recipe unavailable");
        const automationIds = [randomUUID(), randomUUID()];
        try {
            expect(await mutateTurn("begin")).toMatchObject({ ok: true, didApply: true });
            await db.automation.createMany({ data: automationIds.map((id, index) => ({
                id, accountId: ownerId, name: "Lifecycle read costs", enabled: true, templateVersion: 1,
                targetType: index === 0 ? AutomationTargetType.new_session : null,
                templateCiphertext: index === 0 ? recipe.serialized : workflowRecipe.serialized,
                ...(index === 0 ? {} : { workflowDefinitionId: "builtin:keep-going" }),
            })) });
            await db.automationAssignment.createMany({ data: automationIds.map(automationId => ({
                automationId, machineId, enabled: true,
            })) });
            const createTrigger = async (automationId: string, recurring: boolean, enabled = true) => db.automationTrigger.create({ data: {
                automationId, kind: "sessionLifecycle", enabled,
                ...await createAutomationSessionLifecycleFixtureFields({ automationId: automationId,
                    kind: "sessionLifecycle", sourceSessionId: sourceSession.id, events: ["parentTurnCompleted"],
                    policy: recurring ? { kind: "everyMatch" } : { kind: "currentTurn", sourceTurnId },
                }),
            } });
            const exact = await createTrigger(automationIds[0]!, false);
            const recurring = await createTrigger(automationIds[1]!, true);
            const noRun = await createTrigger(automationIds[1]!, false, false);
            const beforeCompletionAttempts = transactionAttempts;
            const completion = await mutateTurn("complete");
            const completionAttempts = transactionAttempts - beforeCompletionAttempts;
            console.info("WORKFLOW_LIFECYCLE_COMPLETION_ATTEMPTS", JSON.stringify({ completionAttempts, completion }));
            expect(completionAttempts).toBe(1);
            expect(completion).toMatchObject({ ok: true, didApply: true });
            const exactRun = await db.automationRun.findFirstOrThrow({ where: { triggerId: exact.id } });
            const recurringRun = await db.automationRun.findFirstOrThrow({ where: { triggerId: recurring.id } });
            expect(recurringRun.workflowCustodyState).toBe("pending");
            await db.automationRun.update({ where: { id: exactRun.id }, data: { state: AutomationRunState.succeeded } });
            const latestAt = new Date(Date.now() + 1_000);
            const parkedId = `z-${randomUUID()}`;
            const history: Prisma.AutomationRunCreateManyInput[] = [
                ...[exactRun, recurringRun].flatMap(run => Array.from({ length: 40 }, (_, index) => ({
                    ...run, id: randomUUID(), occurrenceKey: `history-${randomUUID()}`,
                    createdAt: new Date(run.createdAt.getTime() - index - 1), state: AutomationRunState.succeeded,
                }))),
                { ...exactRun, id: randomUUID(), occurrenceKey: `other-turn-${randomUUID()}`,
                    createdAt: latestAt, causeSourceTurnId: `other-${sourceTurnId}`, state: AutomationRunState.running },
                { ...recurringRun, id: `a-${randomUUID()}`, occurrenceKey: `tie-${randomUUID()}`,
                    createdAt: latestAt, state: AutomationRunState.succeeded },
                { ...recurringRun, id: parkedId, occurrenceKey: `parked-${randomUUID()}`,
                    createdAt: latestAt, state: AutomationRunState.waiting_for_review },
            ];
            await db.automationRun.createMany({ data: history });
            const automations = await Promise.all(automationIds.map(async automationId => {
                const automation = await getAutomation({ accountId: ownerId, automationId });
                if (!automation) throw new Error("Expected lifecycle Automation fixture");
                return automation;
            }));
            const returnedRunIds: string[] = [];
            let returnedRunRows = 0;
            const read = async (expectedRecurringRunId: string) => {
                const retainedRuns = await db.automationRun.count({ where: { automationId: { in: automationIds } } });
                statements.length = 0;
                returnedRunRows = 0;
                returnedRunIds.length = 0;
                const stop = observePrismaRequests(client, { after(request, rows) {
                    if (request.model === "AutomationRun" && request.action === "findMany"
                        || request.model === undefined && request.action === "queryRaw") {
                        if (Array.isArray(rows)) {
                            returnedRunRows += rows.length;
                            for (const row of rows) {
                                if (row && typeof row === "object" && "id" in row && typeof row.id === "string") returnedRunIds.push(row.id);
                            }
                        }
                    }
                } });
                const statuses = await (async () => {
                    try {
                        return await db.$transaction(tx => loadAutomationSessionLifecycleStatusProjections({ automations, tx }));
                    } finally { stop(); }
                })();
                const runSelects = statements.filter(event => /^SELECT\b/i.test(event.query.trimStart()) && event.query.includes('"AutomationRun"'));
                expect(runSelects).toHaveLength(1);
                expect(returnedRunRows).toBe(2);
                expect(returnedRunIds.sort()).toEqual([exactRun.id, expectedRecurringRunId].sort());
                console.info("WORKFLOW_LIFECYCLE_STATUS_SQL", JSON.stringify({
                    retainedRuns, demandedTriggers: 3, returnedRunRows, runSelects: runSelects.length, ...costs(),
                }));
                return statuses;
            };
            const statuses = await read(parkedId);
            expect(statuses.get(exact.automationId)?.get(exact.id)).toEqual({ state: "finished", runId: exactRun.id });
            expect(statuses.get(recurring.automationId)?.get(recurring.id)).toEqual({ state: "running", runId: parkedId });
            expect(statuses.get(noRun.automationId)?.get(noRun.id)).toEqual({ state: "finished", runId: null });
            const newestId = randomUUID();
            await db.automationRun.create({ data: { ...recurringRun, id: newestId,
                occurrenceKey: `newest-${randomUUID()}`, createdAt: new Date(latestAt.getTime() + 1), state: AutomationRunState.queued } });
            expect((await read(newestId)).get(recurring.automationId)?.get(recurring.id))
                .toEqual({ state: "triggered", runId: newestId });
        } finally {
            await db.automationRun.deleteMany({ where: { automationId: { in: automationIds } } });
            await db.automation.deleteMany({ where: { id: { in: automationIds } } });
            await db.session.delete({ where: { id: sourceSession.id } });
        }
    });

    it("batches granted Team reads for Workflow admission while preserving status and authentication", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const sourceId = randomUUID();
        const selectedTeamId = randomUUID();
        const restrictedTeamId = randomUUID();
        const unreadableTeamId = randomUUID();
        const teamIds = [selectedTeamId, restrictedTeamId, unreadableTeamId];
        await db.artifact.create({ data: { id: sourceId, accountId: ownerId,
            header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
        try {
            await db.team.createMany({ data: teamIds.map(id => ({ id, name: "Workflow grant census" })) });
            await db.teamMembership.createMany({ data: [{ teamId: selectedTeamId, accountId: account.id, role: "member" }] });
            await db.artifactGrant.createMany({ data: teamIds.map(teamId => ({
                artifactId: sourceId, principalKind: "team", teamId, accessLevel: "view", createdByAccountId: ownerId,
            })) });
            const read = (visibleTeamId?: string) => inTx(tx => resolveWorkflowRunAdmissionVisibilityInTx(tx, {
                actorAccountId: account.id, sourceArtifactId: sourceId, visibleTeamId,
            }));
            let actorProjectionReads = 0;
            let totalTeamReads = 0;
            const stop = observePrismaRequests(client, { before: request => {
                if (request.model !== "Team" || (request.action !== "findUnique" && request.action !== "findMany")) return;
                totalTeamReads += 1;
                const args = request.args as { select?: { directorySources?: unknown } } | undefined;
                if (args?.select?.directorySources) actorProjectionReads += 1;
            } });
            try {
                expect(await read(selectedTeamId)).toBe(selectedTeamId);
            } finally { stop(); }
            console.info("WORKFLOW_GRANTED_TEAM_READS", { grants: teamIds.length, actorProjectionReads, totalTeamReads });

            expect(await read()).toBe(selectedTeamId);
            await db.teamMembership.createMany({ data: [{ teamId: restrictedTeamId, accountId: account.id, role: "member" }] });
            await expect(read()).rejects.toMatchObject({ code: "visible_team_not_granted" });
            await expect(read(unreadableTeamId)).rejects.toMatchObject({ code: "visible_team_not_granted" });
            await db.team.update({ where: { id: restrictedTeamId }, select: { id: true }, data: { authenticationPolicy: {
                v: 1, mode: "restricted", accepted: [{ kind: "home_method", methodId: "email_password" }],
            } } });
            await expect(read(selectedTeamId)).resolves.toBe(selectedTeamId);
            await expect(read(restrictedTeamId)).rejects.toMatchObject({ code: "run_access_denied" });
            await expect(read()).rejects.toMatchObject({ code: "run_access_denied" });
            expect(actorProjectionReads).toBe(1);
        } finally {
            await db.artifactGrant.deleteMany({ where: { artifactId: sourceId } });
            await db.artifact.delete({ where: { id: sourceId } });
            await db.team.deleteMany({ where: { id: { in: teamIds } } });
            await db.account.delete({ where: { id: account.id } });
        }
    });

    it("summarizes actual starts with one ranking query per selection and without dropping newer unstarted history", async () => {
        const sourceId = randomUUID();
        const automationId = randomUUID();
        const startedId = randomUUID();
        const unstartedId = randomUUID();
        const createdAt = new Date("2026-10-30T08:00:00.000Z");
        const startedAt = new Date("2026-10-30T08:01:00.000Z");
        await db.artifact.create({ data: { id: sourceId, accountId: ownerId,
            header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
        await db.automation.create({ data: { id: automationId, accountId: ownerId, name: "Summary starts", targetType: null, templateCiphertext: "{}" } });
        try {
            await db.automationRun.createMany({ data: [
                { id: startedId, state: AutomationRunState.failed, createdAt, startedAt },
                { id: unstartedId, state: AutomationRunState.cancelled, createdAt: new Date(startedAt.getTime() + 1_000), startedAt: null },
            ].map(row => ({ ...row, accountId: ownerId, linkedAccountId: ownerId, automationId, sourceArtifactId: sourceId,
                originKind: "automation", causeKind: "manual", causeOccurredAt: createdAt, scheduledAt: createdAt, dueAt: createdAt,
                workflowCustodyState: "settled", workflowAcceptedSnapshotEnvelope: "unopened private content" })) });
            statements.length = 0;
            const automation = await summarizeWorkflowRuns({ accountId: ownerId, automationIds: [automationId], pageByteLimit: 1_000_000 });
            const source = await summarizeWorkflowRuns({ accountId: ownerId, sourceArtifactIds: [sourceId], recent: 1, pageByteLimit: 1_000_000 });
            expect(automation.automationSummaries[0]?.lastRun).toMatchObject({ id: startedId, startedAt: startedAt.toISOString() });
            expect(source.summaries[0]?.lastRun).toMatchObject({ runId: startedId, startedAt: startedAt.toISOString() });
            expect(source.summaries[0]?.recent).toMatchObject([{ runId: unstartedId, state: "cancelled" }]);
            const runReads = () => statements.filter(event => event.query.includes('"AutomationRun"'));
            const candidateReads = () => runReads().filter(event => event.query.includes('GROUP BY'));
            expect(runReads()).toHaveLength(3);
            expect(candidateReads()).toHaveLength(1);
            statements.length = 0;
            const combined = await summarizeWorkflowRuns({
                accountId: ownerId, sourceArtifactIds: [sourceId], recent: 1, automationIds: [automationId], pageByteLimit: 1_000_000,
            });
            expect(combined).toMatchObject({
                summaries: [{ sourceArtifactId: sourceId, lastRun: { runId: startedId, startedAt: startedAt.toISOString() }, recent: [{ runId: unstartedId, state: "cancelled" }] }],
                remainingSourceArtifactIds: [],
                automationSummaries: [{ automationId, lastRun: { id: startedId, startedAt: startedAt.toISOString() } }],
                remainingAutomationIds: [],
            });
            expect(statements.filter(event => event.query.includes('"TeamMembership"'))).toHaveLength(0);
            expect(runReads()).toHaveLength(3);
            expect(candidateReads()).toHaveLength(1);
        } finally {
            await db.automationRun.deleteMany({ where: { automationId } });
            await db.automation.delete({ where: { id: automationId } });
            await db.artifact.delete({ where: { id: sourceId } });
        }
    });

    it("does not read lifecycle watchers when preparing a child of a retained terminal Run", async () => {
        const invocationId = children[1]!;
        const previousRun = await db.automationRun.findUniqueOrThrow({ where: { id: runId }, select: { state: true, finishedAt: true } });
        const previousChild = await db.workflowRunInvocation.findUniqueOrThrow({ where: { id: invocationId },
            select: { lifecycle: true, contentEnvelope: true, contentRevision: true, updatedAt: true } });
        const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: "plain", binding: { v: 1, purpose: "invocation_progress", accountId: ownerId, runId,
                recordId: invocationId, sequence: "2", parentRecordId: rootId, memberOrdinal: "1", attempt: "0" },
            progress: { kind: "happier.workflow-progress.v1", invocationPath: { blockId: "work", scope: [] },
                blockKind: "step", attempt: "0", logicalInvocationRecordId: invocationId, result: "preparing" },
        }));
        await db.automationRun.update({ where: { id: runId }, data: { state: "failed", finishedAt: new Date() } });
        await db.workflowRunInvocation.update({ where: { id: invocationId }, data: { lifecycle: "pending" } });
        try {
            statements.length = 0;
            const result = await commitWorkflowInvocationFact({
                accountId: ownerId, runId, machineId, parentAttempt: 1, invocationId, invocationAttempt: 0n,
                expectedContentRevision: previousChild.contentRevision, expectedLifecycle: "pending", lifecycle: "pending",
                contentEnvelope, accountCurrentness: { mode: "plain", version: 0, contentKeyFingerprint: null },
            });
            expect(result).toMatchObject({ lifecycle: "pending", contentRevision: String(previousChild.contentRevision + 1n) });
            expect(statements.filter(({ query }) => /^\s*SELECT\b/i.test(query) && query.includes('"AutomationTrigger"'))).toHaveLength(0);
        } finally {
            await db.workflowRunInvocation.update({ where: { id: invocationId }, data: previousChild });
            await db.automationRun.update({ where: { id: runId }, data: previousRun });
        }
    });

    // Opt-in regression supplied to the active SRVQ summary owner. Keep the
    // ordinary FIN validation usable while that separate corridor is in flight.
    it.skipIf(process.env.HAPPIER_PERF_FIN_RT_SUMMARY_PROBE !== "1").each(["source", "automation"] as const)(
        "reads %s summaries beyond PostgreSQL's bind boundary", async kind => {
        const ids = Array.from({ length: 35_000 }, (_, index) => `absent-${index}`);
        const request = kind === "source" ? { sourceArtifactIds: ids, recent: 1 } : { automationIds: ids };
        console.info("WORKFLOW_SUMMARY_BIND_BOUNDARY", JSON.stringify({ kind, requestedIds: ids.length,
            requestBytes: Buffer.byteLength(JSON.stringify({ operation: "summaries", request, pageByteLimit: 4_000_000 })) }));
        try {
            const result = await summarizeWorkflowRuns({ accountId: ownerId, ...request, pageByteLimit: 4_000_000 });
            if ("summaries" in result) expect(result.summaries).toHaveLength(ids.length);
            else if ("automationSummaries" in result) expect(result.automationSummaries).toHaveLength(ids.length);
            else throw new Error("Expected an automation or source summary page");
        } catch (error) {
            console.info("WORKFLOW_SUMMARY_BIND_FAILURE", { kind,
                code: error !== null && typeof error === "object" && "code" in error ? error.code : null });
            throw error;
        }
    });
});
