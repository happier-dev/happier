import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import tweetnacl from "tweetnacl";
import { AutomationTriggerIdSchema, buildAutomationConversationOccurrenceEvidenceV1, deriveAutomationOccurrenceKeyV1, PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1, sealAutomationRunResultStoredEnvelopeV1, serializeAutomationRunExecutionRecipeV1 } from "@happier-dev/protocol";
import {
    sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
    sealWorkflowCheckpointStoredEnvelopeV1,
    sealWorkflowProgressStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1,
} from "@happier-dev/protocol/workflows";

import { db } from "@/storage/db";
import { sealEnrolledRecipientKey } from "@/app/deployments/deploymentAccountRecipient.testkit";
import { createEnrolledE2eeFixtureAccount } from "@/testkit/accountEncryption";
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
    maxConcurrentWorkflowInvocationInTx: number;
}> {
    const ops: ObservedRequest[] = [];
    const inFlightByTx = new Map<string, number>();
    const inFlightInvocationsByTx = new Map<string, number>();
    let maxConcurrentInTx = 0;
    let maxConcurrentWorkflowInvocationInTx = 0;
    const stop = observeSqliteRequests({
        before: (req) => {
            ops.push({ model: req.model, action: req.action, transactionId: req.transactionId });
            if (req.transactionId) {
                const next = (inFlightByTx.get(req.transactionId) ?? 0) + 1;
                inFlightByTx.set(req.transactionId, next);
                if (next > maxConcurrentInTx) maxConcurrentInTx = next;
                if (req.model === "WorkflowRunInvocation") {
                    const nextInv = (inFlightInvocationsByTx.get(req.transactionId) ?? 0) + 1;
                    inFlightInvocationsByTx.set(req.transactionId, nextInv);
                    if (nextInv > maxConcurrentWorkflowInvocationInTx) maxConcurrentWorkflowInvocationInTx = nextInv;
                }
            }
        },
        after: (req) => {
            if (req.transactionId) {
                const current = inFlightByTx.get(req.transactionId) ?? 1;
                inFlightByTx.set(req.transactionId, Math.max(0, current - 1));
                if (req.model === "WorkflowRunInvocation") {
                    const currentInv = inFlightInvocationsByTx.get(req.transactionId) ?? 1;
                    inFlightInvocationsByTx.set(req.transactionId, Math.max(0, currentInv - 1));
                }
            }
        },
    });
    try {
        const result = await fn();
        return { result, ops, maxConcurrentInTx, maxConcurrentWorkflowInvocationInTx };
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
                accountId: account.id, linkedAccountId: account.id,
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
                    accountId: account.id, linkedAccountId: account.id,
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

    it("W3U-02: pre-aggregates plain Run usageSummary on opt-in get across >128 invocations without Promise.all-in-tx, skips invocation scans when omitted, and never decrypts e2ee", async () => {
        const plainAccount = await db.account.create({ data: { encryptionMode: "plain" } });
        const machineId = `machine-${randomUUID()}`;
        await createTrustedMachineInstallation({
            accountId: plainAccount.id,
            machineId,
            installationId: `inst-${randomUUID()}`,
            keyPair: tweetnacl.sign.keyPair(),
        });
        const plainWitness = deriveAutomationAccountCurrentnessWitness(
            await db.account.findUniqueOrThrow({ where: { id: plainAccount.id }, select: automationAccountCurrentnessSelect }),
        )!;
        const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
            definition: {
                version: 1,
                inputs: [],
                defaults: { agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.codex", localId: "codex" } } },
                blocks: [{ kind: "step", id: "work", document: { text: "Work", references: [], attachments: [] }, input: [], result: { kind: "text" } }],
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

        // 1. Multi-batch plain Run (1 root without execution + 135 leaf invocations across 2 keyset batches of 128).
        const plainRunId = randomUUID();
        const plainRootId = randomUUID();
        await admitWorkflowRun({
            accountId: plainAccount.id,
            runId: plainRunId,
            origin: { kind: "direct" },
            machineId,
            acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(
                sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                    mode: "plain",
                    binding: { v: 1, purpose: "accepted_snapshot", accountId: plainAccount.id, runId: plainRunId },
                    acceptedSnapshot,
                }),
            ),
            accountCurrentness: plainWitness,
        });
        const claimedPlain = await claimAutomationRun({
            accountId: plainAccount.id,
            machineId,
            leaseDurationMs: 60_000,
            scope: "workflow",
        });
        expect(claimedPlain.run?.id).toBe(plainRunId);
        const initPlain = await initializeWorkflowRunExecution({
            accountId: plainAccount.id,
            runId: plainRunId,
            machineId,
            parentAttempt: claimedPlain.run!.attempt,
            expectedRevision: claimedPlain.run!.revision,
            checkpointEnvelope: serializeWorkflowStoredContentEnvelopeV1(
                sealWorkflowCheckpointStoredEnvelopeV1({
                    mode: "plain",
                    binding: { v: 1, purpose: "checkpoint", accountId: plainAccount.id, runId: plainRunId },
                    checkpoint: { kind: "happier.workflow-checkpoint.v1", rootRecordId: plainRootId, nextSequence: "1", frontier: { nextBlockOrdinal: 0, paused: false } },
                }),
            ),
            rootInvocation: {
                id: plainRootId,
                contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(
                    sealWorkflowProgressStoredEnvelopeV1({
                        mode: "plain",
                        binding: { v: 1, purpose: "invocation_progress", accountId: plainAccount.id, runId: plainRunId, recordId: plainRootId, sequence: "0", parentRecordId: null, memberOrdinal: "0", attempt: "0" },
                        progress: { kind: "happier.workflow-progress.v1", invocationPath: { blockId: "$root", scope: [] }, blockKind: "root", attempt: "0", logicalInvocationRecordId: plainRootId },
                    }),
                ),
            },
            rootLifecycle: "running",
            accountCurrentness: plainWitness,
        });
        const totalLeaves = 135;
        await admitWorkflowInvocations({
            accountId: plainAccount.id,
            runId: plainRunId,
            machineId,
            parentAttempt: claimedPlain.run!.attempt,
            expectedRevision: initPlain.run.revision,
            checkpointEnvelope: serializeWorkflowStoredContentEnvelopeV1(
                sealWorkflowCheckpointStoredEnvelopeV1({
                    mode: "plain",
                    binding: { v: 1, purpose: "checkpoint", accountId: plainAccount.id, runId: plainRunId },
                    checkpoint: { kind: "happier.workflow-checkpoint.v1", rootRecordId: plainRootId, nextSequence: String(totalLeaves + 1), frontier: { nextBlockOrdinal: 0, paused: false } },
                }),
            ),
            accountCurrentness: plainWitness,
            invocations: Array.from({ length: totalLeaves }, (_, i) => {
                const recordId = randomUUID();
                const seq = i + 1;
                return {
                    id: recordId,
                    sequence: BigInt(seq),
                    parentRecordId: plainRootId,
                    memberOrdinal: BigInt(i),
                    lifecycle: "running" as const,
                    contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(
                        sealWorkflowProgressStoredEnvelopeV1({
                            mode: "plain",
                            binding: { v: 1, purpose: "invocation_progress", accountId: plainAccount.id, runId: plainRunId, recordId, sequence: String(seq), parentRecordId: plainRootId, memberOrdinal: String(i), attempt: "0" },
                            progress: {
                                kind: "happier.workflow-progress.v1",
                                invocationPath: { blockId: "work", scope: [] },
                                blockKind: "step",
                                attempt: "0",
                                logicalInvocationRecordId: recordId,
                                execution: { kind: "detached_run", runId: "exec-1", localInputId: `in-${seq}`, runtimeSelection: {} },
                                usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.01 },
                            },
                        }),
                    ),
                };
            }),
        });

        type InjectedJsonResponse = { statusCode: number; body: string; json: () => any };
        await withAuthenticatedTestApp((app) => automationRoutes(app), async (app) => {
            const withoutUsage = await measureSqliteOps(async () =>
                await app.inject({
                    method: "POST",
                    url: "/v3/automations/runs/workflow-storage",
                    headers: { "x-test-user-id": plainAccount.id },
                    payload: { operation: "get", runId: plainRunId },
                }) as InjectedJsonResponse,
            );
            expect(withoutUsage.result.statusCode, withoutUsage.result.body).toBe(200);
            expect(withoutUsage.result.json().run.usageSummary).toBeUndefined();
            const baselineInvocationReads = countReads(withoutUsage.ops, "WorkflowRunInvocation");

            const withUsage = await measureSqliteOps(async () =>
                await app.inject({
                    method: "POST",
                    url: "/v3/automations/runs/workflow-storage",
                    headers: { "x-test-user-id": plainAccount.id },
                    payload: { operation: "get", runId: plainRunId, includeUsage: true },
                }) as InjectedJsonResponse,
            );
            expect(withUsage.result.statusCode, withUsage.result.body).toBe(200);
            expect(withUsage.result.json().run.usageSummary).toEqual({
                inputTokens: 1350,
                outputTokens: 270,
                costUsd: expect.closeTo(1.35, 6),
            });
            // Pre-existing `projectKeysInTx` runs 2 concurrent queries in `withoutUsage` as well; our usage batches stay strictly serial.
            expect(withUsage.maxConcurrentWorkflowInvocationInTx).toBeLessThanOrEqual(1);
            expect(withUsage.maxConcurrentInTx).toBe(withoutUsage.maxConcurrentInTx);
            // 136 total rows -> ceil(136/128) = 2 sequential keyset batch reads on top of the baseline projection reads.
            expect(countReads(withUsage.ops, "WorkflowRunInvocation")).toBe(baselineInvocationReads + 2);
        });

        // 2. E2EE Run omits usageSummary and adds 0 WorkflowRunInvocation usage reads even when includeUsage: true.
        const e2eeAccount = await createEnrolledE2eeFixtureAccount();
        const e2eeMachineId = `machine-e2ee-${randomUUID()}`;
        await createTrustedMachineInstallation({
            accountId: e2eeAccount.id,
            machineId: e2eeMachineId,
            installationId: `inst-e2ee-${randomUUID()}`,
            keyPair: tweetnacl.sign.keyPair(),
        });
        const e2eeWitness = deriveAutomationAccountCurrentnessWitness(
            await db.account.findUniqueOrThrow({ where: { id: e2eeAccount.id }, select: automationAccountCurrentnessSelect }),
        )!;
        const runDataKey = new Uint8Array(32).fill(9);
        const e2eeSeal = { mode: "e2ee" as const, runDataKey, randomBytes: (n: number) => new Uint8Array(n).fill(4) };
        const e2eeRunId = randomUUID();
        const e2eeRootId = randomUUID();
        const e2eeStepId = randomUUID();
        await admitWorkflowRun({
            accountId: e2eeAccount.id,
            runId: e2eeRunId,
            origin: { kind: "direct" },
            machineId: e2eeMachineId,
            acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(
                sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                    ...e2eeSeal,
                    binding: { v: 1, purpose: "accepted_snapshot", accountId: e2eeAccount.id, runId: e2eeRunId },
                    acceptedSnapshot,
                }),
            ),
            recipientKeyEnvelopes: [await sealEnrolledRecipientKey(e2eeAccount.id, runDataKey, "workflow-run")],
            accountCurrentness: e2eeWitness,
        });
        const claimedE2ee = await claimAutomationRun({ accountId: e2eeAccount.id, machineId: e2eeMachineId, leaseDurationMs: 60_000, scope: "workflow" });
        const initE2ee = await initializeWorkflowRunExecution({
            accountId: e2eeAccount.id,
            runId: e2eeRunId,
            machineId: e2eeMachineId,
            parentAttempt: claimedE2ee.run!.attempt,
            expectedRevision: claimedE2ee.run!.revision,
            checkpointEnvelope: serializeWorkflowStoredContentEnvelopeV1(
                sealWorkflowCheckpointStoredEnvelopeV1({
                    ...e2eeSeal,
                    binding: { v: 1, purpose: "checkpoint", accountId: e2eeAccount.id, runId: e2eeRunId },
                    checkpoint: { kind: "happier.workflow-checkpoint.v1", rootRecordId: e2eeRootId, nextSequence: "1", frontier: { nextBlockOrdinal: 0, paused: false } },
                }),
            ),
            rootInvocation: {
                id: e2eeRootId,
                contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(
                    sealWorkflowProgressStoredEnvelopeV1({
                        ...e2eeSeal,
                        binding: { v: 1, purpose: "invocation_progress", accountId: e2eeAccount.id, runId: e2eeRunId, recordId: e2eeRootId, sequence: "0", parentRecordId: null, memberOrdinal: "0", attempt: "0" },
                        progress: { kind: "happier.workflow-progress.v1", invocationPath: { blockId: "$root", scope: [] }, blockKind: "root", attempt: "0", logicalInvocationRecordId: e2eeRootId },
                    }),
                ),
            },
            rootLifecycle: "running",
            accountCurrentness: e2eeWitness,
        });
        await admitWorkflowInvocations({
            accountId: e2eeAccount.id,
            runId: e2eeRunId,
            machineId: e2eeMachineId,
            parentAttempt: claimedE2ee.run!.attempt,
            expectedRevision: initE2ee.run.revision,
            checkpointEnvelope: serializeWorkflowStoredContentEnvelopeV1(
                sealWorkflowCheckpointStoredEnvelopeV1({
                    ...e2eeSeal,
                    binding: { v: 1, purpose: "checkpoint", accountId: e2eeAccount.id, runId: e2eeRunId },
                    checkpoint: { kind: "happier.workflow-checkpoint.v1", rootRecordId: e2eeRootId, nextSequence: "2", frontier: { nextBlockOrdinal: 0, paused: false } },
                }),
            ),
            accountCurrentness: e2eeWitness,
            invocations: [{
                id: e2eeStepId,
                sequence: 1n,
                parentRecordId: e2eeRootId,
                memberOrdinal: 0n,
                lifecycle: "running",
                contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(
                    sealWorkflowProgressStoredEnvelopeV1({
                        ...e2eeSeal,
                        binding: { v: 1, purpose: "invocation_progress", accountId: e2eeAccount.id, runId: e2eeRunId, recordId: e2eeStepId, sequence: "1", parentRecordId: e2eeRootId, memberOrdinal: "0", attempt: "0" },
                        progress: {
                            kind: "happier.workflow-progress.v1",
                            invocationPath: { blockId: "work", scope: [] },
                            blockKind: "step",
                            attempt: "0",
                            logicalInvocationRecordId: e2eeStepId,
                            execution: { kind: "detached_run", runId: "exec-e2ee", localInputId: "in-e2ee", runtimeSelection: {} },
                            usage: { inputTokens: 999, outputTokens: 111, costUsd: 9.99 },
                        },
                    }),
                ),
            }],
        });

        await withAuthenticatedTestApp((app) => automationRoutes(app), async (app) => {
            const e2eeOmitted = await measureSqliteOps(async () =>
                await app.inject({
                    method: "POST",
                    url: "/v3/automations/runs/workflow-storage",
                    headers: { "x-test-user-id": e2eeAccount.id },
                    payload: { operation: "get", runId: e2eeRunId },
                }) as InjectedJsonResponse,
            );
            const e2eeWithUsage = await measureSqliteOps(async () =>
                await app.inject({
                    method: "POST",
                    url: "/v3/automations/runs/workflow-storage",
                    headers: { "x-test-user-id": e2eeAccount.id },
                    payload: { operation: "get", runId: e2eeRunId, includeUsage: true },
                }) as InjectedJsonResponse,
            );
            expect(e2eeWithUsage.result.statusCode, e2eeWithUsage.result.body).toBe(200);
            expect(e2eeWithUsage.result.json().run.usageSummary).toBeUndefined();
            expect(e2eeWithUsage.maxConcurrentWorkflowInvocationInTx).toBeLessThanOrEqual(1);
            expect(e2eeWithUsage.maxConcurrentInTx).toBe(e2eeOmitted.maxConcurrentInTx);
            expect(countReads(e2eeWithUsage.ops, "WorkflowRunInvocation")).toBe(countReads(e2eeOmitted.ops, "WorkflowRunInvocation"));
            await db.automationRun.update({ where: { id: e2eeRunId }, data: { state: "succeeded", finishedAt: new Date() } });
            await db.workflowRunInvocation.update({ where: { id: e2eeStepId }, data: { lifecycle: "failed" } });
            const listMembership = async () => {
                const response = await app.inject({
                    method: "POST",
                    url: "/v3/automations/runs/workflow-storage",
                    headers: { "x-test-user-id": e2eeAccount.id },
                    payload: { operation: "list", request: { runId: e2eeRunId, projection: "membership" }, pageByteLimit: 64_000 },
                });
                expect(response.statusCode).toBe(200);
                return response.json().runs;
            };
            expect(await listMembership()).toMatchObject([{ state: "succeeded", hasFailedSteps: true }]);
            await db.automationRun.update({ where: { id: e2eeRunId }, data: { state: "skipped", errorCode: "no_work" } });
            const quietWithFailure = { state: "skipped", skippedReason: "no_work", hasFailedSteps: true };
            const detail = await app.inject({
                method: "POST",
                url: "/v3/automations/runs/workflow-storage",
                headers: { "x-test-user-id": e2eeAccount.id },
                payload: { operation: "get", runId: e2eeRunId },
            });
            expect(detail.statusCode).toBe(200);
            expect.soft(detail.json().run).toMatchObject(quietWithFailure);
            expect(await listMembership()).toMatchObject([quietWithFailure]);
            await db.workflowRunInvocation.update({ where: { id: e2eeStepId }, data: { lifecycle: "superseded" } });
            const retried = await listMembership();
            expect(retried).toMatchObject([{ state: "skipped", skippedReason: "no_work" }]);
            expect(retried[0]).not.toHaveProperty("hasFailedSteps");
        });
    });
});
