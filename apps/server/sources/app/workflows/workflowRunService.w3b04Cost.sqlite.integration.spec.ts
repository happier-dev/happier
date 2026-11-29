import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import tweetnacl from "tweetnacl";
import {
    AutomationTriggerIdSchema,
    buildAutomationConversationOccurrenceEvidenceV1,
    deriveAutomationOccurrenceKeyV1,
    PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1,
    sealAutomationRunResultStoredEnvelopeV1,
    serializeAutomationRunExecutionRecipeV1,
} from "@happier-dev/protocol";
import {
    sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
    sealWorkflowCheckpointStoredEnvelopeV1,
    sealWorkflowProgressStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1,
} from "@happier-dev/protocol/workflows";

import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { materializeWorkflowAcceptedSnapshotFixture } from "@/testkit/workflowAcceptedSnapshot";
import {
    createSignedPluginInstallationPublisherHeader,
    createTrustedMachineInstallation,
} from "@/testkit/pluginInstallationPublisherTestkit";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { automationRoutes } from "@/app/api/routes/automations/automationRoutes";
import { deriveAutomationAccountCurrentnessWitness, automationAccountCurrentnessSelect } from "@/app/automations/automationAccountCurrentness";
import { claimAutomationRun } from "@/app/automations/automationClaimService";
import {
    admitWorkflowInvocations,
    admitWorkflowRun,
    commitWorkflowInvocationFact,
    completeWorkflowInvocationReview,
    initializeWorkflowRunExecution,
    pauseWorkflowRun,
    publishWorkflowInvocationDraft,
    recordWorkflowRunOriginInputWithdrawn,
    resumeWorkflowRunBoundary,
    transitionWorkflowRun,
} from "./workflowRunService";

type ObservedRequest = Readonly<{
    model: string | undefined;
    action: string;
    transactionId: string | undefined;
}>;

async function measureSqliteOps<T>(fn: () => Promise<T>): Promise<{
    result: T;
    ops: ObservedRequest[];
    maxConcurrentInTx: number;
}> {
    const ops: ObservedRequest[] = [];
    const inFlightByTx = new Map<string, number>();
    let maxConcurrentInTx = 0;
    const stop = observeSqliteRequests({
        before: (req) => {
            ops.push({ model: req.model, action: req.action, transactionId: req.transactionId });
            if (req.transactionId) {
                const next = (inFlightByTx.get(req.transactionId) ?? 0) + 1;
                inFlightByTx.set(req.transactionId, next);
                if (next > maxConcurrentInTx) maxConcurrentInTx = next;
            }
        },
        after: (req) => {
            if (req.transactionId) {
                const current = inFlightByTx.get(req.transactionId) ?? 1;
                inFlightByTx.set(req.transactionId, Math.max(0, current - 1));
            }
        },
    });
    try {
        const result = await fn();
        return { result, ops, maxConcurrentInTx };
    } finally {
        stop();
    }
}

function countReads(ops: readonly ObservedRequest[], model: string): number {
    return ops.filter(
        (o) => o.model === model && (o.action.startsWith("find") || o.action === "count" || o.action === "aggregate" || o.action === "groupBy"),
    ).length;
}

describe("W3B-04 server review tx safety & query cost contracts (sqlite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w3b04-server-cost-",
            env: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: "1" },
        });
    }, 120_000);

    afterAll(async () => await harness.close());

    it("executes completeWorkflowInvocationReview serially without Promise.all-in-tx and avoids self-re-reads across review, control, transition, and withdrawal", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const machineId = `machine-${randomUUID()}`;
        await createTrustedMachineInstallation({
            accountId: account.id,
            machineId,
            installationId: `inst-${randomUUID()}`,
            keyPair: tweetnacl.sign.keyPair(),
        });
        const session = await db.session.create({
            data: { id: randomUUID(), accountId: account.id, tag: `origin-${randomUUID()}`, metadata: "{}", active: true },
        });
        const witness = deriveAutomationAccountCurrentnessWitness(
            (await db.account.findUniqueOrThrow({ where: { id: account.id }, select: automationAccountCurrentnessSelect })),
        )!;
        const runId = randomUUID();
        const rootId = randomUUID();
        const reviewChildId = randomUUID();
        const leaf1Id = randomUUID();
        const leaf2Id = randomUUID();
        const withdrawChildId = randomUUID();

        const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
            definition: {
                version: 1,
                inputs: [],
                defaults: { agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.codex", localId: "codex" } } },
                blocks: [{ kind: "wait", id: "human", document: { text: "Approve", references: [], attachments: [] } }],
            },
            context: {
                source: { kind: "inline" },
                inputs: {},
                machineId,
                executionTarget: { kind: "session" },
                workspaceTarget: { project: { machineId, directory: "/repo", checkoutRootPath: "/repo" } },
                origin: { kind: "direct", originSessionId: session.id },
                authorization: { principal: { kind: "host" } },
            },
        });
        const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(
            sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                mode: "plain",
                binding: { v: 1, purpose: "accepted_snapshot", accountId: account.id, runId },
                acceptedSnapshot,
            }),
        );
        await admitWorkflowRun({
            accountId: account.id,
            runId,
            origin: { kind: "direct", originSessionId: session.id },
            machineId,
            acceptedEnvelope,
            accountCurrentness: witness,
        });
        const claimed = await claimAutomationRun({
            accountId: account.id,
            machineId,
            leaseDurationMs: 60_000,
            scope: "workflow",
        });
        expect(claimed.run?.id).toBe(runId);

        const checkpoint1 = serializeWorkflowStoredContentEnvelopeV1(
            sealWorkflowCheckpointStoredEnvelopeV1({
                mode: "plain",
                binding: { v: 1, purpose: "checkpoint", accountId: account.id, runId },
                checkpoint: { kind: "happier.workflow-checkpoint.v1", rootRecordId: rootId, nextSequence: "1", frontier: { nextBlockOrdinal: 0, paused: false } },
            }),
        );
        const rootEnvelope = serializeWorkflowStoredContentEnvelopeV1(
            sealWorkflowProgressStoredEnvelopeV1({
                mode: "plain",
                binding: { v: 1, purpose: "invocation_progress", accountId: account.id, runId, recordId: rootId, sequence: "0", parentRecordId: null, memberOrdinal: "0", attempt: "0" },
                progress: { kind: "happier.workflow-progress.v1", invocationPath: { blockId: "$root", scope: [] }, blockKind: "root", attempt: "0", logicalInvocationRecordId: rootId },
            }),
        );
        const init = await initializeWorkflowRunExecution({
            accountId: account.id,
            runId,
            machineId,
            parentAttempt: claimed.run!.attempt,
            expectedRevision: claimed.run!.revision,
            checkpointEnvelope: checkpoint1,
            rootInvocation: { id: rootId, contentEnvelope: rootEnvelope },
            rootLifecycle: "running",
            accountCurrentness: witness,
        });

        const childEnvelope = (recordId: string, sequence: string, ordinal: string, blockId: string, draftText = "draft") =>
            serializeWorkflowStoredContentEnvelopeV1(
                sealWorkflowProgressStoredEnvelopeV1({
                    mode: "plain",
                    binding: { v: 1, purpose: "invocation_progress", accountId: account.id, runId, recordId, sequence, parentRecordId: rootId, memberOrdinal: ordinal, attempt: "0" },
                    progress: { kind: "happier.workflow-progress.v1", invocationPath: { blockId, scope: [] }, blockKind: "wait", attempt: "0", logicalInvocationRecordId: recordId, result: draftText },
                }),
            );

        const checkpoint2 = serializeWorkflowStoredContentEnvelopeV1(
            sealWorkflowCheckpointStoredEnvelopeV1({
                mode: "plain",
                binding: { v: 1, purpose: "checkpoint", accountId: account.id, runId },
                checkpoint: { kind: "happier.workflow-checkpoint.v1", rootRecordId: rootId, nextSequence: "5", frontier: { nextBlockOrdinal: 0, paused: false } },
            }),
        );
        await admitWorkflowInvocations({
            accountId: account.id,
            runId,
            machineId,
            parentAttempt: claimed.run!.attempt,
            expectedRevision: init.run.revision,
            checkpointEnvelope: checkpoint2,
            accountCurrentness: witness,
            invocations: [
                { id: reviewChildId, sequence: 1n, parentRecordId: rootId, memberOrdinal: 0n, lifecycle: "running", contentEnvelope: childEnvelope(reviewChildId, "1", "0", "human", "v0") },
                { id: leaf1Id, sequence: 2n, parentRecordId: rootId, memberOrdinal: 1n, lifecycle: "running", contentEnvelope: childEnvelope(leaf1Id, "2", "1", "s1", "a") },
                { id: leaf2Id, sequence: 3n, parentRecordId: rootId, memberOrdinal: 2n, lifecycle: "running", contentEnvelope: childEnvelope(leaf2Id, "3", "2", "s2", "b") },
                { id: withdrawChildId, sequence: 4n, parentRecordId: rootId, memberOrdinal: 3n, lifecycle: "pending", contentEnvelope: childEnvelope(withdrawChildId, "4", "3", "s3", "c") },
            ],
        });

        // 1. transitionWorkflowRun -> waiting_for_review with invocationTransitions
        const reviewHold = await commitWorkflowInvocationFact({
            accountId: account.id,
            runId,
            machineId,
            parentAttempt: claimed.run!.attempt,
            invocationId: reviewChildId,
            invocationAttempt: 0n,
            expectedContentRevision: 0n,
            expectedLifecycle: "running",
            lifecycle: "waiting_for_review",
            contentEnvelope: childEnvelope(reviewChildId, "1", "0", "human", "v1"),
            accountCurrentness: witness,
        });
        const transitionMeasured = await measureSqliteOps(() =>
            transitionWorkflowRun({
                accountId: account.id,
                runId,
                machineId,
                parentAttempt: claimed.run!.attempt,
                expectedRevision: reviewHold.parentRevision,
                state: "waiting_for_review",
                checkpointEnvelope: checkpoint2,
                invocationTransitions: [
                    { id: leaf1Id, expectedLifecycle: "running", lifecycle: "completed", expectedContentRevision: 0n },
                    { id: leaf2Id, expectedLifecycle: "running", lifecycle: "completed", expectedContentRevision: 0n },
                ],
                accountCurrentness: witness,
            }),
        );
        expect(transitionMeasured.maxConcurrentInTx).toBeLessThanOrEqual(1);
        expect(countReads(transitionMeasured.ops, "AutomationRun")).toBeLessThanOrEqual(1);
        expect(countReads(transitionMeasured.ops, "WorkflowRunInvocation")).toBeLessThanOrEqual(5);

        // 2. publishWorkflowInvocationDraft -> no invocation findUniqueOrThrow, 2 AutomationRun reads (pre-lock access + post-lock row), <=2 invocation reads
        const draftEnvelope = childEnvelope(reviewChildId, "1", "0", "human", "v2-draft");
        const draftMeasured = await measureSqliteOps(() =>
            publishWorkflowInvocationDraft({
                accountId: account.id,
                runId,
                invocationId: reviewChildId,
                invocationAttempt: 0n,
                expectedContentRevision: 1n,
                contentEnvelope: draftEnvelope,
                accountCurrentness: witness,
            }),
        );
        expect(draftMeasured.maxConcurrentInTx).toBeLessThanOrEqual(1);
        expect(countReads(draftMeasured.ops, "AutomationRun")).toBeLessThanOrEqual(2);
        expect(countReads(draftMeasured.ops, "WorkflowRunInvocation")).toBeLessThanOrEqual(2);
        expect(draftMeasured.ops.filter((o) => o.model === "WorkflowRunInvocation" && o.action === "findUnique")).toHaveLength(0);
        const persistedDraft = await db.workflowRunInvocation.findUniqueOrThrow({ where: { id: reviewChildId } });
        expect(draftMeasured.result.invocation.index.updatedAt).toBe(persistedDraft.updatedAt.toISOString());

        // 3. completeWorkflowInvocationReview -> strictly serial in tx (maxConcurrentInTx === 1), 0 invocation self-re-reads, pre-lock + post-lock + wake reads only (<=3 AutomationRun reads)
        const completedEnvelope = childEnvelope(reviewChildId, "1", "0", "human", "v3-final");
        const reviewMeasured = await measureSqliteOps(() =>
            completeWorkflowInvocationReview({
                accountId: account.id,
                runId,
                invocationId: reviewChildId,
                invocationAttempt: 0n,
                expectedContentRevision: 2n,
                contentEnvelope: completedEnvelope,
                accountCurrentness: witness,
                mode: "use_result",
            }),
        );
        expect(reviewMeasured.maxConcurrentInTx).toBe(1);
        expect(countReads(reviewMeasured.ops, "AutomationRun")).toBeLessThanOrEqual(3);
        expect(countReads(reviewMeasured.ops, "WorkflowRunInvocation")).toBeLessThanOrEqual(3);
        expect(reviewMeasured.ops.filter((o) => o.model === "WorkflowRunInvocation" && o.action === "findUnique")).toHaveLength(0);
        expect(reviewMeasured.result.run.state).toBe("queued");
        expect(reviewMeasured.result.run.heldCount).toBe(0);
        expect(reviewMeasured.result.invocation.index.lifecycle).toBe("completed");
        const persistedRunAfterReview = await db.automationRun.findUniqueOrThrow({ where: { id: runId } });
        expect(reviewMeasured.result.run.updatedAt).toBe(persistedRunAfterReview.updatedAt.toISOString());

        // 4. controlWorkflowRun (pauseWorkflowRun + resumeWorkflowRunBoundary) -> <=2 (pause) / <=3 (resume+wake) AutomationRun reads
        const pauseMeasured = await measureSqliteOps(() =>
            pauseWorkflowRun({ accountId: account.id, runId, expectedRevision: reviewMeasured.result.run.revision }),
        );
        expect(countReads(pauseMeasured.ops, "AutomationRun")).toBeLessThanOrEqual(2);
        expect(pauseMeasured.result.run.state).toBe("paused");

        // 5. recordWorkflowRunOriginInputWithdrawn -> 1 AutomationRun read and 0 invocation findUniqueOrThrow self-re-reads
        await db.workflowRunInvocation.update({
            where: { id: withdrawChildId },
            data: { lifecycle: "admitting" },
        });
        const withdrawMeasured = await measureSqliteOps(() =>
            recordWorkflowRunOriginInputWithdrawn({
                accountId: account.id,
                originSessionId: session.id,
                runId,
                invocationRecordId: withdrawChildId,
                expectedRevision: pauseMeasured.result.run.revision,
                accountCurrentness: witness,
            }),
        );
        expect(countReads(withdrawMeasured.ops, "AutomationRun")).toBeLessThanOrEqual(1);
        expect(withdrawMeasured.ops.filter((o) => o.model === "WorkflowRunInvocation" && o.action === "findUnique")).toHaveLength(0);
        expect(withdrawMeasured.result.index.lifecycle).toBe("pending");

        const resumeMeasured = await measureSqliteOps(() =>
            resumeWorkflowRunBoundary({ accountId: account.id, runId, expectedRevision: pauseMeasured.result.run.revision }),
        );
        expect(countReads(resumeMeasured.ops, "AutomationRun")).toBeLessThanOrEqual(3);
        expect(resumeMeasured.result.run.state).toBe("queued");
    });

    it("eliminates duplicate Account reads, post-update Run reloads, and full getAutomationRun DTO reloads on /start and /succeed", async () => {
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
            await db.account.findUniqueOrThrow({ where: { id: account.id }, select: automationAccountCurrentnessSelect }),
        )!;
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const existingSession = await db.session.create({
            data: { id: randomUUID(), accountId: account.id, tag: `sess-${randomUUID()}`, metadata: "{}", active: true },
        });
        const sessionRecipe = serializeAutomationRunExecutionRecipeV1({
            v: 1,
            templateVersion: 1,
            template: { t: "plain", v: { v: 1, prompt: "run" } },
            triggerEvidence: null,
            assignmentMachineIds: [machineId],
            target: {
                kind: "existingSession",
                sessionId: existingSession.id,
            },
        });
        if (sessionRecipe.kind !== "available") throw new Error("Failed to serialize session recipe");

        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: "Scheduled Trigger Run",
                enabled: true,
                targetType: "existing_session",
                templateVersion: 1,
                templateCiphertext: sessionRecipe.serialized,
                assignments: { create: { machineId, enabled: true } },
                triggers: {
                    create: {
                        id: triggerId,
                        kind: "schedule",
                        scheduleKind: "interval",
                        enabled: true,
                        revision: 1,
                        everyMs: 60_000,
                    },
                },
            },
        });
        const now = new Date();
        const triggerRun = await db.automationRun.create({
            data: {
                id: randomUUID(),
                accountId: account.id,
                originKind: "automation",
                automationId: automation.id,
                triggerId,
                causeKind: "trigger",
                causeTriggerKind: "schedule",
                causeTriggerRevision: 1,
                causeOccurredAt: now,
                causeScheduledFor: now,
                occurrenceKey: deriveAutomationOccurrenceKeyV1({
                    triggerId,
                    evidence: { v: 1, kind: "schedule", scheduledFor: now.getTime() },
                }),
                executionInputEnvelope: sessionRecipe.serialized,
                executionDispatchState: "notStarted",
                state: "queued",
                scheduledAt: now,
                dueAt: now,
                assignments: { create: { machineId } },
            },
        });
        await claimAutomationRun({ accountId: account.id, machineId, leaseDurationMs: 30_000 });

        await withAuthenticatedTestApp(automationRoutes, async (app) => {
            type InjectedJsonResponse = Readonly<{ statusCode: number; body: string; json: () => any }>;
            const startPath = `/v3/automations/runs/${encodeURIComponent(triggerRun.id)}/start`;
            const startBody = { machineId, attempt: 1, accountCurrentness: witness };
            const startMeasured = await measureSqliteOps(async () =>
                await app.inject({
                    method: "POST",
                    url: startPath,
                    headers: {
                        "x-test-user-id": account.id,
                        [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                            keyPair,
                            machineId,
                            installationId,
                            path: startPath,
                            body: startBody,
                            nonce: "nonce-start-1",
                        }),
                    },
                    payload: startBody,
                }) as InjectedJsonResponse,
            );
            expect(startMeasured.result.statusCode, startMeasured.result.body).toBe(200);
            expect(startMeasured.result.json().run.triggerRetired).toBe(false);
            expect(countReads(startMeasured.ops, "Account")).toBe(1);
            expect(countReads(startMeasured.ops, "AutomationRun")).toBeLessThanOrEqual(2);
            expect(countReads(startMeasured.ops, "AutomationRunEvent")).toBe(0);
            expect(countReads(startMeasured.ops, "AutomationTrigger")).toBe(1);

            // Soft-delete the trigger before /succeed -> lightweight triggerRetired check must report true
            await db.automationTrigger.update({
                where: { id: triggerId },
                data: {
                    deletedAt: new Date(),
                    enabled: false,
                    scheduleKind: null,
                    everyMs: null,
                    nextRunAt: null,
                },
            });

            const succeedPath = `/v3/automations/runs/${encodeURIComponent(triggerRun.id)}/succeed`;
            const succeedBody = {
                machineId,
                attempt: 1,
                accountCurrentness: witness,
                producedSessionId: existingSession.id,
            };
            const succeedMeasured = await measureSqliteOps(async () =>
                await app.inject({
                    method: "POST",
                    url: succeedPath,
                    headers: {
                        "x-test-user-id": account.id,
                        [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                            keyPair,
                            machineId,
                            installationId,
                            path: succeedPath,
                            body: succeedBody,
                            nonce: "nonce-succeed-1",
                        }),
                    },
                    payload: succeedBody,
                }) as InjectedJsonResponse,
            );
            expect(succeedMeasured.result.statusCode, succeedMeasured.result.body).toBe(200);
            expect(succeedMeasured.result.json().run.triggerRetired).toBe(true);
            expect(countReads(succeedMeasured.ops, "Account")).toBe(1);
            expect(countReads(succeedMeasured.ops, "AutomationRun")).toBeLessThanOrEqual(2);
            expect(countReads(succeedMeasured.ops, "AutomationRunEvent")).toBe(0);
            // 1 read in advanceAutomationScheduleCursorAfterTerminalRunTx + 1 in toCurrentAutomationRunListDto (down from getAutomationRun)
            expect(countReads(succeedMeasured.ops, "AutomationTrigger")).toBe(2);

            // Conversation reply-handoff run on /succeed -> avoids fetchRunForAccount + applyAutomationRunTerminalEffectsTx + findUniqueOrThrow re-reads
            const handoffId = `handoff-${randomUUID()}`;
            const convRunId = randomUUID();
            await db.automationRun.create({
                data: {
                    id: convRunId,
                    accountId: account.id,
                    originKind: "automation",
                    automationId: automation.id,
                    causeKind: "conversation",
                    causeOccurredAt: now,
                    triggerEvidenceEnvelope: JSON.stringify({ t: "plain", v: {} }),
                    occurrenceKey: deriveAutomationOccurrenceKeyV1(
                        buildAutomationConversationOccurrenceEvidenceV1({
                            accountMode: "plain",
                            bindingId: `binding-${randomUUID()}`,
                            occurrenceId: `occ-conv-${randomUUID()}`,
                            occurredAt: now.getTime(),
                            caller: {
                                pluginId: "happier.channels",
                                contributionLocalId: "provider/observation-ingest-v1",
                                machineId,
                            },
                            sender: { id: "sender-1" },
                            text: "Reply please",
                            resultDelivery: {
                                kind: "finalResult",
                                actionRef: {
                                    pluginId: "happier.channels",
                                    localId: "automation/result-deliver-v1",
                                },
                                opaqueContext: { conversationId: "conv-1" },
                            },
                        }),
                    ),
                    executionInputEnvelope: sessionRecipe.serialized,
                    executionDispatchState: "notStarted",
                    replyContextEnvelope: '{"t":"plain","v":{}}',
                    replyHandoffActionPluginId: "happier.channels",
                    replyHandoffActionLocalId: "automation/result-deliver-v1",
                    replyHandoffTargetMachineId: machineId,
                    replyHandoffTargetMachineInstallationId: installationId,
                    replyHandoffTargetMaterializationId: "mat-1",
                    replyHandoffId: handoffId,
                    replyHandoffState: "awaitingResult",
                    state: "running",
                    claimedByMachineId: machineId,
                    attempt: 1,
                    claimedAt: now,
                    startedAt: now,
                    leaseExpiresAt: new Date(Date.now() + 60_000),
                    scheduledAt: now,
                    dueAt: now,
                    assignments: { create: { machineId } },
                },
            });
            const convSucceedPath = `/v3/automations/runs/${encodeURIComponent(convRunId)}/succeed`;
            const convBody = {
                machineId,
                attempt: 1,
                accountCurrentness: witness,
                resultEnvelope: JSON.stringify(
                    sealAutomationRunResultStoredEnvelopeV1({
                        mode: "plain",
                        correspondence: { accountId: account.id, automationId: automation.id, runId: convRunId, handoffId },
                        result: { v: 1, kind: "text", text: "Reply text" },
                    }),
                ),
            };
            const convMeasured = await measureSqliteOps(async () =>
                await app.inject({
                    method: "POST",
                    url: convSucceedPath,
                    headers: {
                        "x-test-user-id": account.id,
                        [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                            keyPair,
                            machineId,
                            installationId,
                            path: convSucceedPath,
                            body: convBody,
                            nonce: "nonce-conv-succeed-1",
                        }),
                    },
                    payload: convBody,
                }) as InjectedJsonResponse,
            );
            expect(convMeasured.result.statusCode, convMeasured.result.body).toBe(200);
            expect(convMeasured.result.json().run.replyHandoffState).toBe("ready");
            expect(countReads(convMeasured.ops, "Account")).toBe(1);
            expect(countReads(convMeasured.ops, "AutomationRun")).toBeLessThanOrEqual(2);
            expect(countReads(convMeasured.ops, "AutomationRunEvent")).toBe(0);
            const persistedConv = await db.automationRun.findUniqueOrThrow({ where: { id: convRunId } });
            expect(persistedConv.replyHandoffState).toBe("ready");
            expect(convMeasured.result.json().run.updatedAt).toBe(persistedConv.updatedAt.getTime());
        });
    });
});
