import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import tweetnacl from "tweetnacl";
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1, serializeAutomationStoredWorkflowDefinitionRecipeV2 } from "@happier-dev/protocol";
import { WorkflowInvocationFactResultV1Schema } from "@happier-dev/protocol/workflows/workflowProgressV1";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import {
    prepareWorkflowDestinationPublicationV1,
    sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
    sealWorkflowCheckpointStoredEnvelopeV1,
    sealWorkflowProgressStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1,
} from "@happier-dev/protocol/workflows";

import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { materializeWorkflowAcceptedSnapshotFixture } from "@/testkit/workflowAcceptedSnapshot";
import { createSignedPluginInstallationPublisherHeader, createTrustedMachineInstallation } from "@/testkit/pluginInstallationPublisherTestkit";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerWorkflowRunStorageRoutes } from "@/app/api/routes/automations/registerWorkflowRunStorageRoutes";
import { automationAccountCurrentnessSelect, deriveAutomationAccountCurrentnessWitness } from "./automationAccountCurrentness";
import { claimAutomationRun } from "./automationClaimService";
import {
    admitWorkflowInvocations,
    admitWorkflowRun,
    commitWorkflowInvocationFact,
    initializeWorkflowRunExecution,
} from "@/app/workflows/workflowRunService";

describe("Wave 6A server step lifecycle coalescing (sqlite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w6a-server-coalesce-",
            env: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: "1" },
        });
    }, 120_000);

    afterAll(async () => await harness.close());

    async function seedClaimedRun() {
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
        const runId = randomUUID();
        const rootId = randomUUID();

        const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
            definition: {
                version: 1,
                inputs: [],
                defaults: {},
                blocks: [
                    { kind: "wait", id: "act-1", document: { text: "Step 1", references: [], attachments: [] } },
                    { kind: "wait", id: "act-2", document: { text: "Step 2", references: [], attachments: [] } },
                    { kind: "wait", id: "act-3", document: { text: "Step 3", references: [], attachments: [] } },
                ],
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
            origin: { kind: "direct" },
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

        const sealCheckpoint = (nextSequence: string, nextBlockOrdinal: number) =>
            serializeWorkflowStoredContentEnvelopeV1(
                sealWorkflowCheckpointStoredEnvelopeV1({
                    mode: "plain",
                    binding: { v: 1, purpose: "checkpoint", accountId: account.id, runId },
                    checkpoint: {
                        kind: "happier.workflow-checkpoint.v1",
                        rootRecordId: rootId,
                        nextSequence,
                        frontier: { nextBlockOrdinal, paused: false },
                    },
                }),
            );
        const sealRoot = (completedCount = 0) =>
            serializeWorkflowStoredContentEnvelopeV1(
                sealWorkflowProgressStoredEnvelopeV1({
                    mode: "plain",
                    binding: {
                        v: 1,
                        purpose: "invocation_progress",
                        accountId: account.id,
                        runId,
                        recordId: rootId,
                        sequence: "0",
                        parentRecordId: null,
                        memberOrdinal: "0",
                        attempt: "0",
                    },
                    progress: {
                        kind: "happier.workflow-progress.v1",
                        invocationPath: { blockId: "$root", scope: [] },
                        blockKind: "root",
                        attempt: "0",
                        logicalInvocationRecordId: rootId,
                        stepProgress: { total: 3, completed: completedCount },
                    },
                }),
            );
        const sealChild = (recordId: string, sequence: string, ordinal: string, blockId: string, result?: string) =>
            serializeWorkflowStoredContentEnvelopeV1(
                sealWorkflowProgressStoredEnvelopeV1({
                    mode: "plain",
                    binding: {
                        v: 1,
                        purpose: "invocation_progress",
                        accountId: account.id,
                        runId,
                        recordId,
                        sequence,
                        parentRecordId: rootId,
                        memberOrdinal: ordinal,
                        attempt: "0",
                    },
                    progress: {
                        kind: "happier.workflow-progress.v1",
                        invocationPath: { blockId, scope: [] },
                        blockKind: "action",
                        attempt: "0",
                        logicalInvocationRecordId: recordId,
                        ...(result !== undefined ? { result } : {}),
                    },
                }),
            );

        const init = await initializeWorkflowRunExecution({
            accountId: account.id,
            runId,
            machineId,
            parentAttempt: claimed.run!.attempt,
            expectedRevision: claimed.run!.revision,
            checkpointEnvelope: sealCheckpoint("1", 0),
            rootInvocation: { id: rootId, contentEnvelope: sealRoot(0) },
            rootLifecycle: "running",
            accountCurrentness: witness,
        });

        return {
            account,
            machineId,
            witness,
            installationId,
            keyPair,
            runId,
            rootId,
            parentAttempt: claimed.run!.attempt,
            revision: init.run.revision,
            sealCheckpoint,
            sealRoot,
            sealChild,
        };
    }

    it("skips watcher reads on worker preparation facts and still admits the attention watcher", async () => {
        const ctx = await seedClaimedRun();
        const invocationId = randomUUID();
        await admitWorkflowInvocations({
            accountId: ctx.account.id, runId: ctx.runId, machineId: ctx.machineId, parentAttempt: ctx.parentAttempt,
            expectedRevision: ctx.revision, checkpointEnvelope: ctx.sealCheckpoint("2", 0), accountCurrentness: ctx.witness,
            invocations: [{ id: invocationId, sequence: 1n, memberOrdinal: 0n, parentRecordId: ctx.rootId,
                contentEnvelope: ctx.sealChild(invocationId, "1", "0", "act-1") }],
        });
        const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
            v: 2, templateVersion: 1, triggerEvidence: null, workflow: { t: "plain", v: {
                workspace: { directory: "/repo" }, executionTarget: { kind: "session" },
                inlineDefinition: { version: 1, blocks: [{ kind: "wait", id: "notice",
                    document: { text: "Needs attention", references: [], attachments: [] } }] },
            } },
        });
        if (recipe.kind !== "available") throw new Error("Missing watcher recipe");
        const automation = await db.automation.create({ data: { accountId: ctx.account.id, name: "Watcher",
            enabled: true, templateVersion: 1, templateCiphertext: recipe.serialized } });
        await db.automationAssignment.create({ data: { automationId: automation.id, machineId: ctx.machineId, enabled: true } });
        const watcher = await db.automationTrigger.create({ data: { automationId: automation.id, kind: "runLifecycle",
            enabled: true, sourceRunId: ctx.runId, remainingOccurrences: 1,
            runLifecycleConfigurationJson: JSON.stringify({ kind: "runLifecycle", condition: "needs_attention",
                source: { kind: "workflow_run", runId: ctx.runId } }) } });
        await withAuthenticatedTestApp(app => {
            registerWorkflowRunStorageRoutes(app);
            Object.assign(app, { machineDaemonPresence: { server: { sockets: new Map() } },
                forwardRpcForUser: async () => { throw new Error("Fixture uses an assigned Machine"); } });
        }, async app => {
            const url = "/v3/automations/runs/workflow-storage";
            let watcherReads = 0;
            const stop = observeSqliteRequests({ before: request => {
                if (request.model === "AutomationTrigger" && request.action.startsWith("find")) watcherReads += 1;
            } });
            const fact = async (revision: number, expectedLifecycle: string, lifecycle: string) => {
                const payload = { operation: "invocations.fact", publisherMachineId: ctx.machineId, runId: ctx.runId,
                    parentAttempt: ctx.parentAttempt, accountCurrentness: ctx.witness, invocationId, invocationAttempt: "0",
                    expectedContentRevision: String(revision), expectedLifecycle, lifecycle,
                    contentEnvelope: ctx.sealChild(invocationId, "1", "0", "act-1", lifecycle) };
                const response = await app.inject({ method: "POST", url, payload, headers: {
                    "x-test-user-id": ctx.account.id,
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                        keyPair: ctx.keyPair, machineId: ctx.machineId, installationId: ctx.installationId,
                        path: url, body: payload, nonce: randomUUID(),
                    }),
                } });
                expect(response.statusCode, response.body).toBe(200);
                expect(WorkflowInvocationFactResultV1Schema.parse(response.json()).lifecycle).toBe(lifecycle);
            };
            try {
                await fact(0, "pending", "pending");
                const pendingReads = watcherReads;
                watcherReads = 0;
                await fact(1, "pending", "admitting");
                const admittingReads = watcherReads;
                expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(0);
                watcherReads = 0;
                await fact(2, "admitting", "needs_attention");
                expect(watcherReads).toBeGreaterThan(0);
                expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(1);
                expect((await db.automationTrigger.findUniqueOrThrow({ where: { id: watcher.id } })).remainingOccurrences).toBe(0);

                // A failed parent can retain custody and its assigned Machine
                // while the Machine reconciles a child that is still preparing.
                await db.automationRun.update({ where: { id: ctx.runId }, data: { state: "failed", finishedAt: new Date() } });
                await db.workflowRunInvocation.update({ where: { id: invocationId }, data: { lifecycle: "pending" } });
                watcherReads = 0;
                await fact(3, "pending", "pending");
                expect({ pendingReads, admittingReads, retainedChildReads: watcherReads }).toEqual({
                    pendingReads: 0, admittingReads: 0, retainedChildReads: 0,
                });
            } finally { stop(); }
        });
    });

    it("supports admitting and skipped admit lifecycles, exact 'existing' replay for admitting, and rejects replaces", async () => {
        const ctx = await seedClaimedRun();
        const admittingId = randomUUID();
        const skippedId = randomUUID();
        const admittingEnv = ctx.sealChild(admittingId, "1", "0", "act-1");
        const cp1 = ctx.sealCheckpoint("2", 0);

        const admitRequest = {
            accountId: ctx.account.id,
            runId: ctx.runId,
            machineId: ctx.machineId,
            parentAttempt: ctx.parentAttempt,
            expectedRevision: ctx.revision,
            checkpointEnvelope: cp1,
            accountCurrentness: ctx.witness,
            invocations: [
                {
                    id: admittingId,
                    sequence: 1n,
                    parentRecordId: ctx.rootId,
                    memberOrdinal: 0n,
                    lifecycle: "admitting" as const,
                    contentEnvelope: admittingEnv,
                },
            ],
        };

        const created = await admitWorkflowInvocations(admitRequest);
        expect(created.disposition).toBe("created");
        expect(created.parentRevision).toBe(ctx.revision + 1);
        expect(created.invocations[0]?.lifecycle).toBe("admitting");

        // Exact replay of the admitting admission returns 'existing' without mutating revision.
        const replayed = await admitWorkflowInvocations(admitRequest);
        expect(replayed.disposition).toBe("existing");
        expect(replayed.parentRevision).toBe(ctx.revision + 1);
        expect(replayed.invocations[0]?.lifecycle).toBe("admitting");

        // Replay with a different lifecycle must fail closed with currentness_conflict.
        await expect(admitWorkflowInvocations({
            ...admitRequest,
            invocations: [{ ...admitRequest.invocations[0]!, lifecycle: "pending" }],
        })).rejects.toMatchObject({ code: "currentness_conflict" });

        // Admitting a row directly in 'skipped' lifecycle succeeds cleanly.
        const skippedEnv = ctx.sealChild(skippedId, "2", "1", "act-2");
        const cp2 = ctx.sealCheckpoint("3", 2);
        const skippedCreated = await admitWorkflowInvocations({
            accountId: ctx.account.id,
            runId: ctx.runId,
            machineId: ctx.machineId,
            parentAttempt: ctx.parentAttempt,
            expectedRevision: created.parentRevision,
            checkpointEnvelope: cp2,
            accountCurrentness: ctx.witness,
            invocations: [
                {
                    id: skippedId,
                    sequence: 2n,
                    parentRecordId: ctx.rootId,
                    memberOrdinal: 1n,
                    lifecycle: "skipped",
                    contentEnvelope: skippedEnv,
                },
            ],
        });
        expect(skippedCreated.disposition).toBe("created");
        expect(skippedCreated.invocations[0]?.lifecycle).toBe("skipped");

        // replaces is forbidden for both 'admitting' and 'skipped' lifecycles.
        for (const forbiddenLifecycle of ["admitting", "skipped"] as const) {
            const replacementId = randomUUID();
            await expect(admitWorkflowInvocations({
                accountId: ctx.account.id,
                runId: ctx.runId,
                machineId: ctx.machineId,
                parentAttempt: ctx.parentAttempt,
                expectedRevision: skippedCreated.parentRevision,
                checkpointEnvelope: ctx.sealCheckpoint("4", 2),
                accountCurrentness: ctx.witness,
                invocations: [
                    {
                        id: replacementId,
                        sequence: 3n,
                        parentRecordId: ctx.rootId,
                        memberOrdinal: 0n,
                        lifecycle: forbiddenLifecycle,
                        contentEnvelope: ctx.sealChild(replacementId, "3", "0", "act-1"),
                        replaces: { id: admittingId, attempt: 0n, contentRevision: 0n },
                    },
                ],
            })).rejects.toMatchObject({ code: "invalid_input" });
        }
    });

    it("folds rootProgress on child fact, no-ops on revision miss, rejects bad binding atomically, and refuses observation writes", async () => {
        const ctx = await seedClaimedRun();
        const child1Id = randomUUID();
        const child2Id = randomUUID();
        const child3Id = randomUUID();

        const admitted = await admitWorkflowInvocations({
            accountId: ctx.account.id,
            runId: ctx.runId,
            machineId: ctx.machineId,
            parentAttempt: ctx.parentAttempt,
            expectedRevision: ctx.revision,
            checkpointEnvelope: ctx.sealCheckpoint("4", 0),
            accountCurrentness: ctx.witness,
            invocations: [
                { id: child1Id, sequence: 1n, parentRecordId: ctx.rootId, memberOrdinal: 0n, lifecycle: "admitting", contentEnvelope: ctx.sealChild(child1Id, "1", "0", "act-1") },
                { id: child2Id, sequence: 2n, parentRecordId: ctx.rootId, memberOrdinal: 1n, lifecycle: "admitting", contentEnvelope: ctx.sealChild(child2Id, "2", "1", "act-2") },
                { id: child3Id, sequence: 3n, parentRecordId: ctx.rootId, memberOrdinal: 2n, lifecycle: "admitting", contentEnvelope: ctx.sealChild(child3Id, "3", "2", "act-3") },
            ],
        });

        // 1. Happy path: child1 completes and folds $root stepProgress + destinationWrites in the same tx.
        const rootPublication = prepareWorkflowDestinationPublicationV1({
            mode: "plain",
            accountId: ctx.account.id,
            runId: ctx.runId,
            progress: {
                kind: "happier.workflow-progress.v1",
                invocationPath: { blockId: "$root", scope: [] },
                blockKind: "root",
                attempt: "0",
                logicalInvocationRecordId: ctx.rootId,
                stepProgress: {
                    total: 3,
                    completed: 1,
                    destinations: [{ sourceKey: "$root", blockId: "act-1", sessionIds: [] }],
                },
            },
        });
        const rootWithDestEnvelope = serializeWorkflowStoredContentEnvelopeV1(
            sealWorkflowProgressStoredEnvelopeV1({
                mode: "plain",
                binding: {
                    v: 1,
                    purpose: "invocation_progress",
                    accountId: ctx.account.id,
                    runId: ctx.runId,
                    recordId: ctx.rootId,
                    sequence: "0",
                    parentRecordId: null,
                    memberOrdinal: "0",
                    attempt: "0",
                },
                progress: rootPublication.progress,
            }),
        );
        const folded = await commitWorkflowInvocationFact({
            accountId: ctx.account.id,
            runId: ctx.runId,
            machineId: ctx.machineId,
            parentAttempt: ctx.parentAttempt,
            invocationId: child1Id,
            invocationAttempt: 0n,
            expectedContentRevision: 0n,
            expectedLifecycle: "admitting",
            lifecycle: "completed",
            contentEnvelope: ctx.sealChild(child1Id, "1", "0", "act-1", "done-1"),
            accountCurrentness: ctx.witness,
            rootProgress: {
                invocationId: ctx.rootId,
                invocationAttempt: 0n,
                expectedContentRevision: 0n,
                expectedLifecycle: "running",
                contentEnvelope: rootWithDestEnvelope,
                destinationWrites: rootPublication.destinationWrites,
            },
        });
        expect(folded.lifecycle).toBe("completed");
        expect(folded.rootProgressCommitted?.id).toBe(ctx.rootId);
        expect(folded.rootProgressCommitted?.contentRevision).toBe("1");
        const storedDest = await db.workflowRunDestination.findUnique({
            where: { rootRecordId_ordinal: { rootRecordId: ctx.rootId, ordinal: 0 } },
        });
        expect(storedDest?.contentEnvelope).toBe(rootPublication.destinationWrites[0]?.contentEnvelope);

        // 2. Revision miss (CAS miss): stale expectedContentRevision (0n vs current 1n) commits child cleanly and omits rootProgressCommitted.
        const casMiss = await commitWorkflowInvocationFact({
            accountId: ctx.account.id,
            runId: ctx.runId,
            machineId: ctx.machineId,
            parentAttempt: ctx.parentAttempt,
            invocationId: child2Id,
            invocationAttempt: 0n,
            expectedContentRevision: 0n,
            expectedLifecycle: "admitting",
            lifecycle: "completed",
            contentEnvelope: ctx.sealChild(child2Id, "2", "1", "act-2", "done-2"),
            accountCurrentness: ctx.witness,
            rootProgress: {
                invocationId: ctx.rootId,
                invocationAttempt: 0n,
                expectedContentRevision: 0n,
                expectedLifecycle: "running",
                contentEnvelope: ctx.sealRoot(2),
            },
        });
        expect(casMiss.lifecycle).toBe("completed");
        expect(casMiss.rootProgressCommitted).toBeUndefined();
        const rootAfterMiss = await db.workflowRunInvocation.findUniqueOrThrow({ where: { id: ctx.rootId } });
        expect(rootAfterMiss.contentRevision).toBe(1n);

        // 3. Binding rejection: rootProgress envelope bound to wrong parentRecordId rejects and rolls back child3.
        const badRootEnvelope = serializeWorkflowStoredContentEnvelopeV1(
            sealWorkflowProgressStoredEnvelopeV1({
                mode: "plain",
                binding: {
                    v: 1,
                    purpose: "invocation_progress",
                    accountId: ctx.account.id,
                    runId: ctx.runId,
                    recordId: ctx.rootId,
                    sequence: "0",
                    parentRecordId: child3Id, // invalid: root must have parentRecordId: null
                    memberOrdinal: "0",
                    attempt: "0",
                },
                progress: {
                    kind: "happier.workflow-progress.v1",
                    invocationPath: { blockId: "$root", scope: [] },
                    blockKind: "root",
                    attempt: "0",
                    logicalInvocationRecordId: ctx.rootId,
                },
            }),
        );
        await expect(commitWorkflowInvocationFact({
            accountId: ctx.account.id,
            runId: ctx.runId,
            machineId: ctx.machineId,
            parentAttempt: ctx.parentAttempt,
            invocationId: child3Id,
            invocationAttempt: 0n,
            expectedContentRevision: 0n,
            expectedLifecycle: "admitting",
            lifecycle: "completed",
            contentEnvelope: ctx.sealChild(child3Id, "3", "2", "act-3", "done-3"),
            accountCurrentness: ctx.witness,
            rootProgress: {
                invocationId: ctx.rootId,
                invocationAttempt: 0n,
                expectedContentRevision: 1n,
                expectedLifecycle: "running",
                contentEnvelope: badRootEnvelope,
            },
        })).rejects.toMatchObject({ code: "invalid_input" });
        const child3AfterReject = await db.workflowRunInvocation.findUniqueOrThrow({ where: { id: child3Id } });
        expect(child3AfterReject.lifecycle).toBe("admitting");
        expect(child3AfterReject.contentRevision).toBe(0n);

        // 4. Observation writes must refuse rootProgress at both service and route layers.
        await expect(commitWorkflowInvocationFact({
            accountId: ctx.account.id,
            runId: ctx.runId,
            machineId: ctx.machineId,
            expectedRevision: admitted.parentRevision,
            invocationId: child3Id,
            invocationAttempt: 0n,
            expectedContentRevision: 0n,
            expectedLifecycle: "admitting",
            lifecycle: "completed",
            contentEnvelope: ctx.sealChild(child3Id, "3", "2", "act-3", "obs"),
            accountCurrentness: ctx.witness,
            rootProgress: {
                invocationId: ctx.rootId,
                invocationAttempt: 0n,
                expectedContentRevision: 1n,
                expectedLifecycle: "running",
                contentEnvelope: ctx.sealRoot(3),
            },
        })).rejects.toMatchObject({ code: "invalid_input" });

        await withAuthenticatedTestApp(
            (app) => registerWorkflowRunStorageRoutes(app),
            async (app) => {
                const res = await app.inject({
                    method: "POST",
                    url: "/v3/automations/runs/workflow-storage",
                    headers: { "x-test-user-id": ctx.account.id },
                    payload: {
                        operation: "invocations.fact",
                        publisherMachineId: ctx.machineId,
                        runId: ctx.runId,
                        expectedRevision: admitted.parentRevision,
                        accountCurrentness: ctx.witness,
                        invocationId: child3Id,
                        invocationAttempt: "0",
                        expectedContentRevision: "0",
                        expectedLifecycle: "admitting",
                        lifecycle: "completed",
                        contentEnvelope: ctx.sealChild(child3Id, "3", "2", "act-3", "obs"),
                        rootProgress: {
                            invocationId: ctx.rootId,
                            invocationAttempt: "0",
                            expectedContentRevision: "1",
                            expectedLifecycle: "running",
                            contentEnvelope: ctx.sealRoot(3),
                        },
                    },
                });
                expect(res.statusCode).toBe(400);
            },
        );
    });

    it("advances run frontier on skipped child fact and leaves checkpoint untouched on stale expectedParentRevision", async () => {
        const ctx = await seedClaimedRun();
        const child1Id = randomUUID();
        const child2Id = randomUUID();

        const admitted = await admitWorkflowInvocations({
            accountId: ctx.account.id,
            runId: ctx.runId,
            machineId: ctx.machineId,
            parentAttempt: ctx.parentAttempt,
            expectedRevision: ctx.revision,
            checkpointEnvelope: ctx.sealCheckpoint("3", 0),
            accountCurrentness: ctx.witness,
            invocations: [
                { id: child1Id, sequence: 1n, parentRecordId: ctx.rootId, memberOrdinal: 0n, lifecycle: "pending", contentEnvelope: ctx.sealChild(child1Id, "1", "0", "act-1") },
                { id: child2Id, sequence: 2n, parentRecordId: ctx.rootId, memberOrdinal: 1n, lifecycle: "pending", contentEnvelope: ctx.sealChild(child2Id, "2", "1", "act-2") },
            ],
        });

        const nextCheckpoint = ctx.sealCheckpoint("3", 1);
        const skippedWithFrontier = await commitWorkflowInvocationFact({
            accountId: ctx.account.id,
            runId: ctx.runId,
            machineId: ctx.machineId,
            parentAttempt: ctx.parentAttempt,
            invocationId: child1Id,
            invocationAttempt: 0n,
            expectedContentRevision: 0n,
            expectedLifecycle: "pending",
            lifecycle: "skipped",
            contentEnvelope: ctx.sealChild(child1Id, "1", "0", "act-1"),
            accountCurrentness: ctx.witness,
            frontier: {
                expectedParentRevision: admitted.parentRevision,
                checkpointEnvelope: nextCheckpoint,
            },
        });
        expect(skippedWithFrontier.lifecycle).toBe("skipped");
        expect(skippedWithFrontier.frontierCommitted).toBeDefined();
        expect(skippedWithFrontier.parentRevision).toBe(admitted.parentRevision + 1);
        const runAfterSkip = await db.automationRun.findUniqueOrThrow({ where: { id: ctx.runId } });
        expect(runAfterSkip.revision).toBe(admitted.parentRevision + 1);
        expect(runAfterSkip.workflowCheckpointEnvelope).toBe(nextCheckpoint);

        // Stale expectedParentRevision on skipped frontier commits the skipped row without advancing the run frontier.
        const staleCheckpoint = ctx.sealCheckpoint("3", 2);
        const skippedStaleFrontier = await commitWorkflowInvocationFact({
            accountId: ctx.account.id,
            runId: ctx.runId,
            machineId: ctx.machineId,
            parentAttempt: ctx.parentAttempt,
            invocationId: child2Id,
            invocationAttempt: 0n,
            expectedContentRevision: 0n,
            expectedLifecycle: "pending",
            lifecycle: "skipped",
            contentEnvelope: ctx.sealChild(child2Id, "2", "1", "act-2"),
            accountCurrentness: ctx.witness,
            frontier: {
                expectedParentRevision: admitted.parentRevision, // stale
                checkpointEnvelope: staleCheckpoint,
            },
        });
        expect(skippedStaleFrontier.lifecycle).toBe("skipped");
        expect(skippedStaleFrontier.frontierCommitted).toBeUndefined();
        expect(skippedStaleFrontier.parentRevision).toBe(admitted.parentRevision + 1);
        const runAfterStale = await db.automationRun.findUniqueOrThrow({ where: { id: ctx.runId } });
        expect(runAfterStale.workflowCheckpointEnvelope).toBe(nextCheckpoint);
    });
});
