import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createWorkflowAccountRunActionOwner } from "@happier-dev/protocol";
import { deriveRepositoryWorkflowLookupKeyV1 } from "@happier-dev/protocol/crypto/keyDerivation";
import { WorkflowActionInputSchemasV1, WorkflowActionOutputSchemasV1 } from "@happier-dev/protocol/workflows/actionsV1";
import { WORKFLOW_RUN_STORAGE_HTTP_PATH, type WorkflowRunStorageOperation } from "@happier-dev/protocol/workflows/workflowRunStorageV1";
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1, type WorkflowDefinitionV1, type WorkflowProgressEnvelopeV1 } from "@happier-dev/protocol/workflows";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerWorkflowRunStorageRoutes } from "@/app/api/routes/automations/registerWorkflowRunStorageRoutes";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { materializeWorkflowAcceptedSnapshotFixture } from "@/testkit/workflowAcceptedSnapshot";
import { EMPTY_QA_OVERVIEW, readQaOverview, type QaHostApi, type QaOverview } from "../../../../../packages/plugins/qa/src/overview";
import { listQaNeedsYou, listQaTests } from "../../../../../packages/plugins/qa/src/qaTests";
import { answerQaRead, fileRow, projectRow } from "../../../../../packages/plugins/qa/src/qaFixtures.testSupport";

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: "workflow-qa-repo-", initAuth: true, initEncrypt: true });
}, 180_000);
afterAll(async () => { await harness?.close(); });

it("keeps an unchosen repository test verdict through Home history on first open and refresh", async () => {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: "plain" } });
    const { id: machineId } = await db.machine.create({ data: { id: randomUUID(), accountId, metadata: "{}" } });
    const directory = "/work/ledger";
    const homeId = "srv_00000000-0000-4000-8000-000000000001";
    const suite = fileRow("filters", "suite");
    const open = fileRow("open", "test", { title: "Open" });
    const paid = fileRow("paid", "test", { title: "Paid" });
    const refs = { open: open.workflow, paid: paid.workflow };
    const catalog = {
        projects: [projectRow("ledger", directory)], branches: { [directory]: "main" },
        projectKeys: { [directory]: "ledger" }, files: { [directory]: [suite, open, paid] },
    };
    const lookupKey = deriveRepositoryWorkflowLookupKeyV1({
        homeId, accountId, projectIdentity: "ledger", branch: "main", normalizedRef: suite.workflow,
    }, { mode: "plain" });
    if (!lookupKey) throw new Error("Missing repository lookup key for the plain Account");
    const testBlockIds = ["open", "paid"] as const;
    const child: WorkflowDefinitionV1 = { version: 1, purpose: "test", inputs: [], defaults: {}, blocks: [
        { kind: "wait", id: "check", name: "Check filter", document: { text: "Check filter", references: [], attachments: [] } },
    ] };
    const definition: WorkflowDefinitionV1 = { version: 1, purpose: "suite", inputs: [], defaults: {}, blocks:
        testBlockIds.map(id => ({ kind: "workflow", id, workflowRef: refs[id], input: {}, onFailure: { then: "continue" } })),
    };
    // Persist the accepted program and terminal invocation facts. Home and the Action owner read and project their real answers.
    async function settle(minute: number, openState: "failed" | "completed" | "skipped") {
        const runId = randomUUID();
        const at = new Date(Date.UTC(2026, 11, 29, 10, minute));
        const tests = (openState === "skipped" ? ["paid"] : testBlockIds).map(blockId => ({ blockId }));
        const snapshot = await materializeWorkflowAcceptedSnapshotFixture({
            definition, context: {
                source: { kind: "repo", workflow: suite.workflow, digest: "a".repeat(64), branch: "main" },
                inputs: {}, machineId, executionTarget: { kind: "session" },
                workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } },
                origin: { kind: "direct" }, authorization: { principal: { kind: "host" } },
                testSelection: { tests, testBlockIds: [...testBlockIds], request: { kind: "exact", tests } },
            },
            effects: { readWorkflowDefinition: async ref => ref.kind === "repo" ? { sourceKey: `repo:${ref.path}`, definition: child } : null },
        });
        const workflowAcceptedSnapshotEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
            mode: "plain", binding: { v: 1, purpose: "accepted_snapshot", accountId, runId }, acceptedSnapshot: snapshot,
        }));
        await db.automationRun.create({ data: { id: runId, accountId, linkedAccountId: accountId,
            originKind: "direct", causeKind: null, state: "failed", errorCode: "workflow_tests_failed", workflowCustodyState: "settled",
            createdAt: at, startedAt: at, updatedAt: at, finishedAt: at, scheduledAt: at, dueAt: at,
            repositoryWorkflowLookupKey: lookupKey, workflowAcceptedSnapshotEnvelope,
            assignments: { create: { machineId, priority: 0 } },
        } });
        let ordinal = 0;
        async function append(parentRecordId: string | null, lifecycle: "failed" | "completed" | "skipped",
            blockKind: WorkflowProgressEnvelopeV1["blockKind"], blockId: string, scope: WorkflowProgressEnvelopeV1["invocationPath"]["scope"] = []) {
            const id = randomUUID();
            const sequence = String(ordinal++);
            const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                mode: "plain", binding: { v: 1, purpose: "invocation_progress", accountId, runId, recordId: id,
                    sequence, parentRecordId, memberOrdinal: sequence, attempt: "0" },
                progress: { kind: "happier.workflow-progress.v1", blockKind, invocationPath: { blockId, scope },
                    attempt: "0", logicalInvocationRecordId: id, ...(lifecycle === "failed" ? { reason: { code: "workflow_tests_failed" } } : {}) },
            }));
            await db.workflowRunInvocation.create({ data: { id, runId, parentRecordId, sequence: BigInt(sequence),
                memberOrdinal: BigInt(sequence), attempt: 0n, lifecycle, contentEnvelope, createdAt: at, updatedAt: at } });
            return id;
        }
        const root = await append(null, "failed", "root", "$root");
        for (const id of testBlockIds) {
            const lifecycle = id === "open" ? openState : "failed";
            const invocation = await append(root, lifecycle, "workflow", id);
            if (lifecycle !== "skipped") await append(invocation, lifecycle, "wait", "check", [{ kind: "workflow", blockId: id }]);
        }
        return runId;
    }

    const app = createAuthenticatedTestApp();
    registerWorkflowRunStorageRoutes(app);
    try {
        const storage = { execute: async (operation: WorkflowRunStorageOperation) => {
            const response = await app.inject({ method: "POST", url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
                headers: { "x-test-user-id": accountId }, payload: operation });
            expect(response.statusCode, response.body).toBe(200);
            return response.json();
        } };
        const owner = createWorkflowAccountRunActionOwner({
            storage, randomBytes, normalizeAbsolutePath: path => path, resolveAccountId: async () => accountId, definitions: { get: async () => { throw new Error("Unexpected saved Workflow read"); } },
            resolveEncryption: async () => ({ kind: "available", witness: { mode: "plain", version: 1, contentKeyFingerprint: null } }),
        });
        const context = { surface: "ui", authority: "present_user", serverIdentityId: homeId } as const;
        const executeAction = async (id: string, input: unknown, options?: { externalActionTarget?: { project?: { directory?: string } } }) => {
            if (id === "workflow.run.list") return WorkflowActionOutputSchemasV1[id].parse(
                await owner.execute({ actionId: id, input: WorkflowActionInputSchemasV1[id].parse(input), context }));
            if (id === "workflow.run.summaries") return WorkflowActionOutputSchemasV1[id].parse(
                await owner.execute({ actionId: id, input: WorkflowActionInputSchemasV1[id].parse(input), context }));
            return answerQaRead(catalog, id, input, options?.externalActionTarget?.project?.directory);
        };
        async function read(previous?: QaOverview) {
            let overview = EMPTY_QA_OVERVIEW;
            await readQaOverview({ hostApi: { executeAction } as unknown as QaHostApi, active: true, serverId: "home",
                previous, signal: new AbortController().signal, onChange: next => { overview = next; } });
            expect(listQaNeedsYou(overview).complete).toBe(true);
            return overview;
        }
        const results = (overview: QaOverview) => Object.fromEntries(listQaTests(overview).filter(test => test.purpose === "test")
            .map(test => [test.title, [test.status, test.lastRun?.runId]]));
        const full = await settle(0, "failed");
        const initial = await read();
        expect(results(initial)).toEqual({ Open: ["failed", full], Paid: ["failed", full] });
        const paidOnly = await settle(1, "skipped");
        const addressed = await executeAction("workflow.run.summaries", { runIds: [paidOnly] });
        // The addressed projection omits unchosen members. It supplies no replacement for Open.
        expect(addressed).toMatchObject({ runSummaries: [{ runId: paidOnly, memberResults: [
            { workflowRef: paid.workflow, outcome: "failed" },
        ] }] });
        const refreshed = await read(initial);
        for (const overview of [await read(), refreshed]) {
            expect(results(overview)).toEqual({ Open: ["failed", full], Paid: ["failed", paidOnly] });
        }
        const mixed = await settle(2, "completed");
        for (const overview of [await read(), await read(refreshed)]) {
            expect(results(overview)).toEqual({ Open: ["passed", mixed], Paid: ["failed", mixed] });
            expect(listQaNeedsYou(overview).rows.flatMap(row => row.tests.map(test => test.title))).toEqual(["Paid"]);
        }
    } finally { await app.close(); }
});
