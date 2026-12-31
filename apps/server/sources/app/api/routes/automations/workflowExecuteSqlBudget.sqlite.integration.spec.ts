import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import tweetnacl from "tweetnacl";
import {
    AUTOMATION_V3_WORKFLOW_CLAIM_SNAPSHOT_HEADER,
    PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1,
    WORKFLOW_RUN_STORAGE_HTTP_PATH,
} from "@happier-dev/protocol";
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from "@happier-dev/protocol/actions/actionIds";
import { createWorkflowAccountRunActionOwner } from "@happier-dev/protocol/actions/executor/workflowRunActions";
import {
    WorkflowRunObservationReservationResponseV1Schema,
    WorkflowRunStartRequestV1Schema,
    WorkflowRunSummaryV1Schema,
    sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
    sealWorkflowCheckpointStoredEnvelopeV1,
    sealWorkflowFinalResultStoredEnvelopeV1,
    sealWorkflowProgressStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1,
} from "@happier-dev/protocol/workflows";

import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { materializeWorkflowAcceptedSnapshotFixture } from "@/testkit/workflowAcceptedSnapshot";
import {
    createSignedPluginInstallationPublisherHeader,
    createTrustedMachineInstallation,
} from "@/testkit/pluginInstallationPublisherTestkit";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { enableMonitoring } from "@/app/api/utils/enableMonitoring";
import { automationRoutes } from "@/app/api/routes/automations/automationRoutes";
import {
    automationAccountCurrentnessSelect,
    deriveAutomationAccountCurrentnessWitness,
} from "@/app/automations/automationAccountCurrentness";

function parseSqlCount(header: unknown): number {
    const match = /^orm=(\d+);sql=(\d+);tx=(\d+)$/u.exec(String(header ?? ""));
    if (!match) {
        throw new Error(`Missing or malformed x-happier-sql-stats header: ${String(header)}`);
    }
    return Number(match[2]);
}

describe("workflowExecute server SQL budgets (sqlite)", () => {
    let harness: LightSqliteHarness;

    afterEach(() => vi.unstubAllEnvs());

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-wf-exec-sql-budget-",
            env: {
                HAPPIER_FEATURE_AUTOMATIONS__ENABLED: "1",
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    it("measures and bounds physical SQL across workflowExecute claim and workflow-storage calls", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const machineId = `machine-${randomUUID()}`;
        const installationId = `inst-${randomUUID()}`;
        const keyPair = tweetnacl.sign.keyPair();
        await createTrustedMachineInstallation({
            accountId: account.id,
            machineId,
            installationId,
            keyPair,
        });
        const witness = deriveAutomationAccountCurrentnessWitness(
            await db.account.findUniqueOrThrow({
                where: { id: account.id },
                select: automationAccountCurrentnessSelect,
            }),
        )!;
        const runId = randomUUID();
        const rootId = randomUUID();
        const childId = randomUUID();

        const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
            definition: {
                version: 1,
                inputs: [],
                defaults: { agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.codex", localId: "codex" } } },
                blocks: [{ kind: "wait", id: "step_1", document: { text: "Do work", references: [], attachments: [] } }],
            },
            context: {
                source: { kind: "inline" },
                inputs: {},
                machineId,
                executionTarget: { kind: "session" },
                workspaceTarget: { project: { machineId, directory: "/repo", checkoutRootPath: "/repo" } },
                origin: { kind: "direct" },
                authorization: { principal: { kind: "host" } },
            },
        });
        const sealAcceptedEnvelope = (id: string) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
            mode: "plain",
            binding: { v: 1, purpose: "accepted_snapshot", accountId: account.id, runId: id },
            acceptedSnapshot,
        }));
        const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
            mode: "plain",
            binding: { v: 1, purpose: "checkpoint", accountId: account.id, runId },
            checkpoint: { kind: "happier.workflow-checkpoint.v1", rootRecordId: rootId, nextSequence: "1", frontier: { nextBlockOrdinal: 0, paused: false } },
        }));
        const checkpointEnvelope2 = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
            mode: "plain",
            binding: { v: 1, purpose: "checkpoint", accountId: account.id, runId },
            checkpoint: { kind: "happier.workflow-checkpoint.v1", rootRecordId: rootId, nextSequence: "2", frontier: { nextBlockOrdinal: 0, paused: false } },
        }));
        const checkpointEnvelope3 = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
            mode: "plain",
            binding: { v: 1, purpose: "checkpoint", accountId: account.id, runId },
            checkpoint: { kind: "happier.workflow-checkpoint.v1", rootRecordId: rootId, nextSequence: "2", frontier: { nextBlockOrdinal: 1, paused: false } },
        }));
        const rootProgressEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: "plain",
            binding: { v: 1, purpose: "invocation_progress", accountId: account.id, runId, recordId: rootId, sequence: "0", parentRecordId: null, memberOrdinal: "0", attempt: "0" },
            progress: { kind: "happier.workflow-progress.v1", invocationPath: { blockId: "$root", scope: [] }, blockKind: "root", attempt: "0", logicalInvocationRecordId: rootId },
        }));
        const rootProgressEnvelope2 = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: "plain",
            binding: { v: 1, purpose: "invocation_progress", accountId: account.id, runId, recordId: rootId, sequence: "0", parentRecordId: null, memberOrdinal: "0", attempt: "0" },
            progress: { kind: "happier.workflow-progress.v1", invocationPath: { blockId: "$root", scope: [] }, blockKind: "root", attempt: "0", logicalInvocationRecordId: rootId, result: "step_1_done" },
        }));
        const childPendingEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: "plain",
            binding: { v: 1, purpose: "invocation_progress", accountId: account.id, runId, recordId: childId, sequence: "1", parentRecordId: rootId, memberOrdinal: "0", attempt: "0" },
            progress: { kind: "happier.workflow-progress.v1", invocationPath: { blockId: "step_1", scope: [] }, blockKind: "wait", attempt: "0", logicalInvocationRecordId: childId, result: "pending" },
        }));
        const childRunningEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: "plain",
            binding: { v: 1, purpose: "invocation_progress", accountId: account.id, runId, recordId: childId, sequence: "1", parentRecordId: rootId, memberOrdinal: "0", attempt: "0" },
            progress: { kind: "happier.workflow-progress.v1", invocationPath: { blockId: "step_1", scope: [] }, blockKind: "wait", attempt: "0", logicalInvocationRecordId: childId, result: "running" },
        }));
        const childCompletedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: "plain",
            binding: { v: 1, purpose: "invocation_progress", accountId: account.id, runId, recordId: childId, sequence: "1", parentRecordId: rootId, memberOrdinal: "0", attempt: "0" },
            progress: { kind: "happier.workflow-progress.v1", invocationPath: { blockId: "step_1", scope: [] }, blockKind: "wait", attempt: "0", logicalInvocationRecordId: childId, result: "completed" },
        }));

        await withAuthenticatedTestApp(
            (app) => {
                enableMonitoring(app);
                automationRoutes(app);
            },
            async (app) => {
                const postSigned = async (label: string, path: string, payload: Record<string, unknown>, extraHeaders?: Record<string, string>, expectedStatus = 200) => {
                    const header = createSignedPluginInstallationPublisherHeader({
                        machineId,
                        installationId,
                        keyPair,
                        path,
                        body: payload,
                        nonce: randomUUID(),
                    });
                    const response = await app.inject({
                        method: "POST",
                        url: path,
                        headers: {
                            "x-test-user-id": account.id,
                            [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: header,
                            ...extraHeaders,
                        },
                        payload,
                    });
                    expect(response.statusCode, `${label}: ${response.body}`).toBe(expectedStatus);
                    return {
                        body: response.json(),
                        sql: parseSqlCount(response.headers["x-happier-sql-stats"]),
                        stats: String(response.headers["x-happier-sql-stats"]),
                    };
                };

                const admitBody = {
                    operation: "admit",
                    publisherMachineId: machineId,
                    runId,
                    origin: { kind: "direct" },
                    machineId,
                    accountCurrentness: witness,
                    acceptedEnvelope: sealAcceptedEnvelope(runId),
                    hasCleanup: false,
                };
                const admitRes = await postSigned("admit", WORKFLOW_RUN_STORAGE_HTTP_PATH, admitBody);

                const claimRes = await postSigned("claim", "/v3/automations/runs/claim", {
                    machineId,
                    leaseDurationMs: 30_000,
                    scope: "workflow",
                }, {
                    [AUTOMATION_V3_WORKFLOW_CLAIM_SNAPSHOT_HEADER]: "1",
                });
                expect(claimRes.body.run?.id).toBe(runId);
                expect(claimRes.body.workflowSnapshot?.run).toMatchObject({ id: runId, hasCleanup: false });
                const attempt = claimRes.body.run.attempt as number;
                let rev = claimRes.body.run.revision as number;

                vi.stubEnv("HAPPIER_FEATURE_WORKFLOWS__ENABLED", "0");
                const initRes = await postSigned("initialize", WORKFLOW_RUN_STORAGE_HTTP_PATH, {
                    operation: "initialize",
                    publisherMachineId: machineId,
                    runId,
                    parentAttempt: attempt,
                    expectedRevision: rev,
                    accountCurrentness: witness,
                    checkpointEnvelope,
                    rootInvocation: { id: rootId, contentEnvelope: rootProgressEnvelope },
                    rootLifecycle: "running",
                });
                rev = initRes.body.run.revision as number;

                const admitInvRes = await postSigned("invocations.admit", WORKFLOW_RUN_STORAGE_HTTP_PATH, {
                    operation: "invocations.admit",
                    publisherMachineId: machineId,
                    runId,
                    parentAttempt: attempt,
                    expectedRevision: rev,
                    accountCurrentness: witness,
                    checkpointEnvelope: checkpointEnvelope2,
                    invocations: [{
                        id: childId,
                        sequence: "1",
                        parentRecordId: rootId,
                        memberOrdinal: "0",
                        lifecycle: "pending",
                        contentEnvelope: childPendingEnvelope,
                    }],
                });
                rev = admitInvRes.body.parentRevision as number;

                const factRunningRes = await postSigned("invocations.fact(running)", WORKFLOW_RUN_STORAGE_HTTP_PATH, {
                    operation: "invocations.fact",
                    publisherMachineId: machineId,
                    runId,
                    parentAttempt: attempt,
                    accountCurrentness: witness,
                    invocationId: childId,
                    invocationAttempt: "0",
                    expectedContentRevision: "0",
                    expectedLifecycle: "pending",
                    lifecycle: "running",
                    contentEnvelope: childRunningEnvelope,
                });

                const factCompletedRes = await postSigned("invocations.fact(completed+frontier+root)", WORKFLOW_RUN_STORAGE_HTTP_PATH, {
                    operation: "invocations.fact",
                    publisherMachineId: machineId,
                    runId,
                    parentAttempt: attempt,
                    accountCurrentness: witness,
                    invocationId: childId,
                    invocationAttempt: "0",
                    expectedContentRevision: "1",
                    expectedLifecycle: "running",
                    lifecycle: "completed",
                    contentEnvelope: childCompletedEnvelope,
                    frontier: {
                        expectedParentRevision: rev,
                        checkpointEnvelope: checkpointEnvelope3,
                    },
                    rootProgress: {
                        invocationId: rootId,
                        invocationAttempt: "0",
                        expectedContentRevision: "0",
                        expectedLifecycle: "running",
                        contentEnvelope: rootProgressEnvelope2,
                    },
                });
                rev = factCompletedRes.body.parentRevision as number;

                const resultEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({
                    mode: "plain",
                    binding: { v: 1, purpose: "final_result", accountId: account.id, runId },
                    finalResult: {
                        kind: "happier.workflow-final-result.v1",
                        result: { kind: "text", value: "Completed while Workflows were disabled" },
                        producerInvocation: { recordId: rootId },
                    },
                }));
                const transitionRes = await postSigned("transition(succeeded)", WORKFLOW_RUN_STORAGE_HTTP_PATH, {
                    operation: "transition",
                    publisherMachineId: machineId,
                    runId,
                    parentAttempt: attempt,
                    expectedRevision: rev,
                    accountCurrentness: witness,
                    state: "succeeded",
                    checkpointEnvelope: checkpointEnvelope3,
                    resultEnvelope,
                    settleCustodyWhenClear: true,
                    invocationTransitions: [{
                        id: rootId,
                        expectedLifecycle: "running",
                        lifecycle: "completed",
                        expectedContentRevision: "1",
                    }],
                });

                const getRes = await postSigned("get", WORKFLOW_RUN_STORAGE_HTTP_PATH, {
                    operation: "get",
                    runId,
                });

                vi.unstubAllEnvs();
                const emptyClaimRes = await postSigned("claim(empty)", "/v3/automations/runs/claim", {
                    machineId,
                    leaseDurationMs: 30_000,
                    scope: "workflow",
                }, {
                    [AUTOMATION_V3_WORKFLOW_CLAIM_SNAPSHOT_HEADER]: "1",
                });
                expect(emptyClaimRes.body.run).toBeNull();

                // Assert strict post-optimization physical SQL budgets (includes 5-SQL homeSettings middleware per request)
                expect.soft(admitRes.sql, 'admitRes').toBeLessThanOrEqual(25);
                expect.soft(claimRes.sql, 'claimRes').toBeLessThanOrEqual(23);
                expect.soft(initRes.sql, 'initRes').toBeLessThanOrEqual(23);
                expect.soft(admitInvRes.sql, 'admitInvRes').toBeLessThanOrEqual(17);
                expect.soft(factRunningRes.sql, 'factRunningRes').toBeLessThanOrEqual(21);
                expect.soft(factCompletedRes.sql, 'factCompletedRes').toBeLessThanOrEqual(24);
                expect.soft(transitionRes.sql, 'transitionRes').toBeLessThanOrEqual(26);
                // A succeeded Run uses one existence query to project hasFailedSteps.
                expect.soft(getRes.sql, 'getRes').toBeLessThanOrEqual(18);
                expect.soft(emptyClaimRes.sql, 'emptyClaimRes').toBeLessThanOrEqual(14);
                expect(claimRes.body.workflowSnapshot?.keyCensus?.ownerAccountId).toBe(account.id);
                expect(claimRes.body.workflowSnapshot?.keyCensus?.encryptionMode).toBe("plain");
                expect(claimRes.body.workflowSnapshot?.run?.state).toBe("claimed");
                expect(claimRes.body.workflowSnapshot?.run?.revision).toBe(claimRes.body.run.revision);
                expect(initRes.body.run.state).toBe("running");
                expect(transitionRes.body.state).toBe("succeeded");
                expect(transitionRes.body.workflowCustodyState).toBe("settled");
                expect(getRes.body.run.state).toBe("succeeded");
                expect(getRes.body.resultEnvelope).toBe(resultEnvelope);
                expect(getRes.body.run).not.toHaveProperty("hasFailedSteps");

                vi.stubEnv("HAPPIER_FEATURE_WORKFLOWS__ENABLED", "0");
                const freshRunId = randomUUID();
                const refused = await postSigned("admit(disabled)", WORKFLOW_RUN_STORAGE_HTTP_PATH, {
                    ...admitBody, runId: freshRunId, acceptedEnvelope: sealAcceptedEnvelope(freshRunId),
                }, undefined, 409);
                expect(refused.body).toEqual({ error: "feature_disabled" });
                expect(await db.automationRun.findUnique({ where: { id: freshRunId } })).toBeNull();
            },
        );
    }, 60_000);
    it("retains a quiet manual comparison and lets the person bypass it", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const machineId = randomUUID();
        const installationId = randomUUID();
        const keyPair = tweetnacl.sign.keyPair();
        await createTrustedMachineInstallation({ accountId: account.id, machineId, installationId, keyPair });
        const accountCurrentness = deriveAutomationAccountCurrentnessWitness(
            await db.account.findUniqueOrThrow({ where: { id: account.id }, select: automationAccountCurrentnessSelect }),
        );
        if (accountCurrentness?.mode !== "plain" || accountCurrentness.contentKeyFingerprint !== null) {
            throw new Error("Expected an Account without a content key");
        }
        const definition = {
            version: 1,
            inputs: [],
            defaults: {},
            blocks: [{ kind: "wait", id: "observe", document: { text: "Compare this reading", references: [], attachments: [] } }],
            observationFingerprint: { kind: "literal", value: "confirmed" },
        };
        await withAuthenticatedTestApp(automationRoutes, async (app) => {
            async function post(p: string, payload: Record<string, unknown>, expectedStatus: number | "throw" = 200) {
                const header = createSignedPluginInstallationPublisherHeader({
                    machineId, installationId, keyPair, path: p, body: payload, nonce: randomUUID(),
                });
                const response = await app.inject({
                    method: "POST", url: p, payload,
                    headers: {
                        "x-test-user-id": account.id,
                        [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: header,
                        [AUTOMATION_V3_WORKFLOW_CLAIM_SNAPSHOT_HEADER]: "1",
                    },
                });
                if (expectedStatus === "throw" && response.statusCode !== 200) {
                    const { error } = response.json<{ error: string }>();
                    throw Object.assign(new Error(error), { code: error });
                }
                expect(response.statusCode, response.body).toBe(expectedStatus === "throw" ? 200 : expectedStatus);
                return response.json();
            }
            const project = { machineId, directory: "/repo", checkoutRootPath: "/repo" };
            const runs = createWorkflowAccountRunActionOwner({
                resolveAccountId: async () => account.id,
                resolveEncryption: async () => ({
                    kind: "available",
                    witness: { mode: "plain", version: accountCurrentness.version, contentKeyFingerprint: null },
                }),
                definitions: { get: async () => { throw new Error("Expected the inline Workflow"); } },
                normalizeAbsolutePath: path => path.startsWith("/") ? path : null,
                randomBytes: () => { throw new Error("Plain content has no Account key"); },
                prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project } }),
                resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
                storage: { execute: async operation => await post(WORKFLOW_RUN_STORAGE_HTTP_PATH, {
                    ...operation, ...(operation.operation === "admit" ? { publisherMachineId: machineId } : {}),
                }, "throw") },
            });
            async function start(observationComparison: "compare" | "bypass") {
                const runId = randomUUID();
                const input = WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: "inline", definition }, observationComparison });
                await expect(runs.execute({ actionId: WORKFLOW_RUN_START_ACTION_ID_V1, input, context: {
                    surface: "ui", authority: "present_user", callerPermissionMode: "default",
                    externalActionTarget: { kind: "machine", machineId, project },
                } })).resolves.toMatchObject({ admission: "created", run: { id: runId } });
                const claim = await post("/v3/automations/runs/claim", { machineId, leaseDurationMs: 30_000, scope: "workflow" });
                expect(claim.run?.id).toBe(runId);
                expect(claim.workflowSnapshot?.compareObservation).toBe(observationComparison === "compare" ? true : undefined);
                return { runId, parentAttempt: claim.run.attempt as number, expectedRevision: claim.run.revision as number };
            }
            const scope = Buffer.alloc(32, 1).toString("base64url");
            const key = Buffer.alloc(32, 2).toString("base64url");
            const reserve = async (run: Awaited<ReturnType<typeof start>>, comparisonScope = scope, readingKey = key) =>
                WorkflowRunObservationReservationResponseV1Schema.parse(await post(WORKFLOW_RUN_STORAGE_HTTP_PATH, {
                    operation: "observation.reserve", publisherMachineId: machineId, runId: run.runId,
                    parentAttempt: run.parentAttempt, accountCurrentness, key: readingKey, comparisonScope,
                }));
            async function skip(run: Awaited<ReturnType<typeof start>>, errorCode: "no_work" | "unchanged") {
                const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
                    mode: "plain", binding: { v: 1, purpose: "checkpoint", accountId: account.id, runId: run.runId },
                    checkpoint: { kind: "happier.workflow-checkpoint.v1", rootRecordId: randomUUID(), nextSequence: "1",
                        frontier: { nextBlockOrdinal: 0, paused: false } },
                }));
                const result = await post(WORKFLOW_RUN_STORAGE_HTTP_PATH, { operation: "transition", publisherMachineId: machineId,
                    ...run, accountCurrentness, state: "skipped", errorCode, checkpointEnvelope, settleCustodyWhenClear: true });
                expect(WorkflowRunSummaryV1Schema.parse(result)).toMatchObject({ state: "skipped", skippedReason: errorCode });
            }
            const first = await start("compare");
            expect(await reserve(first)).toEqual({ reserved: true, runId: first.runId });
            await skip(first, "no_work");
            const retained = await post(WORKFLOW_RUN_STORAGE_HTTP_PATH, { operation: "get", runId: first.runId });
            expect(retained).toMatchObject({ run: { id: first.runId, skippedReason: "no_work" }, compareObservation: true });

            const bypass = await start("bypass");
            await post(WORKFLOW_RUN_STORAGE_HTTP_PATH, { operation: "observation.reserve", publisherMachineId: machineId,
                runId: bypass.runId, parentAttempt: bypass.parentAttempt, accountCurrentness, key, comparisonScope: scope }, 403);
            await skip(bypass, "no_work");

            const equal = await start("compare");
            expect(await reserve(equal)).toEqual({ reserved: false, runId: first.runId });
            await skip(equal, "unchanged");

            const distinct = await start("compare");
            const differentReaderScope = Buffer.alloc(32, 3).toString("base64url");
            expect(await reserve(distinct, differentReaderScope)).toEqual({ reserved: true, runId: distinct.runId });
            await skip(distinct, "no_work");

            const recovered = await start("compare");
            expect(await reserve(recovered, scope, Buffer.alloc(32, 4).toString("base64url"))).toEqual({ reserved: true, runId: recovered.runId });
            await skip(recovered, "no_work");

            const regressed = await start("compare");
            expect(await reserve(regressed)).toEqual({ reserved: true, runId: regressed.runId });
        });
    });

});
