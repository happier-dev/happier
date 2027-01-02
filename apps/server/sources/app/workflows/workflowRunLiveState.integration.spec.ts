import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES, measureExternalActionResultResponseEnvelopeUtf8BytesV1 } from "@happier-dev/protocol";
import { serializeWorkflowStoredContentEnvelopeV1, sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, sealWorkflowInvocationFilmStoredEnvelopeV1, openWorkflowInvocationFilmStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1, type WorkflowDefinitionV1 } from "@happier-dev/protocol/workflows";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { materializeWorkflowAcceptedSnapshotFixture } from "@/testkit/workflowAcceptedSnapshot";
import { automationAccountCurrentnessSelect, deriveAutomationAccountCurrentnessWitness } from "@/app/automations/automationAccountCurrentness";
import * as service from "./workflowRunService";
import { eventRouter } from "@/app/events/eventRouter";

describe("workflow Run live state", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: "happier-workflow-live-" }); }, 120_000);
    afterAll(async () => { await harness?.close(); });
    afterEach(async () => {
        if (!harness) return;
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.managedMachine.deleteMany(),
            () => db.accountChange.deleteMany(), () => db.workflowRunInvocation.deleteMany(),
            () => db.automationRunAssignment.deleteMany(), () => db.automationRun.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.artifactGrant.deleteMany(), () => db.artifact.deleteMany(),
            () => db.machine.deleteMany(), () => db.account.deleteMany(),
        ]);
    });

    async function seed() {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: "{}" } });
        const accountCurrentness = deriveAutomationAccountCurrentnessWitness(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: automationAccountCurrentnessSelect }));
        if (!accountCurrentness) throw new Error("fixture Account currentness unavailable");
        return { accountId: account.id, machineId: machine.id, accountCurrentness };
    }

    async function admit(seeded: Awaited<ReturnType<typeof seed>>, sourceArtifactId?: string) {
        if (sourceArtifactId) {
            const source = await db.artifact.findUnique({ where: { id: sourceArtifactId }, select: { accountId: true } });
            if (!source) {
                await db.artifact.create({ data: {
                    id: sourceArtifactId, accountId: seeded.accountId,
                    // These lean Run reads never open Artifact content; only the real access owner is exercised.
                    header: Buffer.from("opaque-saved-workflow-header"), body: Buffer.from("opaque-saved-workflow-body"),
                    dataEncryptionKey: Buffer.alloc(0),
                } });
            } else if (source.accountId !== seeded.accountId) {
                await db.artifactGrant.upsert({
                    where: { principalKind: 'account', artifactId_accountId: { artifactId: sourceArtifactId, accountId: seeded.accountId } },
                    create: { principalKind: 'account', artifactId: sourceArtifactId, accountId: seeded.accountId, accessLevel: "view", createdByAccountId: source.accountId },
                    update: {},
                });
            }
        }
        const runId = randomUUID();
        const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.test", localId: "test" } } }, blocks: [{ kind: "step", id: "work", document: { text: "Work", references: [], attachments: [] }, input: [], result: { kind: "text" } }] };
        const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
            mode: "plain", binding: { v: 1, purpose: "accepted_snapshot", accountId: seeded.accountId, runId },
            acceptedSnapshot: await materializeWorkflowAcceptedSnapshotFixture({ definition, context: {
                source: sourceArtifactId ? { kind: "saved", definitionId: sourceArtifactId, revision: { headerVersion: 0, bodyVersion: 0 }, savedBy: null } : { kind: "inline" },
                inputs: {}, machineId: seeded.machineId, executionTarget: { kind: "session" },
                workspaceTarget: { project: { machineId: seeded.machineId, directory: "/repo", checkoutRootPath: "/repo" } },
                origin: { kind: "direct" }, authorization: { principal: { kind: "host" } },
            } }),
        }));
        const input = { ...seeded, runId, origin: { kind: "direct" as const }, acceptedEnvelope, sourceArtifactId: sourceArtifactId ?? null };
        return { input, admitted: await service.admitWorkflowRun(input) };
    }

    it("freezes saved source identity at admission and in lean Run projections", async () => {
        const seeded = await seed();
        const sourceArtifactId = randomUUID();
        const { input, admitted } = await admit(seeded, sourceArtifactId);
        expect(admitted.run).toMatchObject({ sourceArtifactId, ownerAccountId: seeded.accountId });
        expect(await service.admitWorkflowRun(input)).toMatchObject({ kind: "existing", run: { sourceArtifactId } });
        await expect(service.admitWorkflowRun({ ...input, sourceArtifactId: randomUUID() })).rejects.toMatchObject({ code: "currentness_conflict" });
    });

    it("publishes an accepted managed assignment to its exact controller before guest claim and suppresses passive or retired work", async () => {
        const seeded = await seed();
        const homeId = `srv_${"b".repeat(32)}`;
        process.env.HAPPIER_SERVER_IDENTITY_ID = homeId;
        const controller = await db.machine.create({ data: { id: randomUUID(), accountId: seeded.accountId,
            metadata: "{}", installationId: "managed-wake-controller" } });
        const managed = await db.managedMachine.create({ data: {
            homeId, custodianAccountId: seeded.accountId, controllerMachineId: controller.id,
            controllerInstallationId: controller.installationId!, enrolledMachineId: seeded.machineId,
            admittedActionRequestId: randomUUID(), admittedInput: {}, allocation: "bound", desired: "stop",
            launch: { provider: { pluginId: "fixture.compute", localId: "compute" }, schemaVersion: 1,
                name: "Retained guest", choices: {} },
            resource: { contributionRef: { pluginId: "fixture.compute", localId: "compute" }, schemaVersion: 1,
                value: { id: "same-native-guest" } }, retention: { kind: "until-delete" }, wakeOnAcceptedMessage: true,
            observation: { observedAt: 1, availability: "present", power: "stopped" },
        } });
        // Socket publication is the external boundary; admission, row policy and current grants stay real.
        const publication = vi.spyOn(eventRouter, "emitUpdate");
        try {
            const { input } = await admit(seeded);
            expect(publication.mock.calls.map(([value]) => value)).toContainEqual(expect.objectContaining({
                userId: seeded.accountId, recipientFilter: { type: "machine-only", machineId: controller.id },
                payload: expect.objectContaining({ body: expect.objectContaining({
                    t: "automation-run-updated", managedWakeTargetV1: expect.objectContaining({
                        managedId: managed.id, enrolledMachineId: seeded.machineId,
                        controller: { machineId: controller.id, installationId: controller.installationId },
                        origin: { kind: "workflow-assignment", runId: input.runId, revision: 0,
                            assignment: { machineId: seeded.machineId } },
                    }),
                }) }),
            }));
            publication.mockClear();
            await service.getWorkflowRun({ accountId: seeded.accountId, runId: input.runId });
            expect(publication.mock.calls).toEqual([]);
            await service.pauseWorkflowRun({ accountId: seeded.accountId, runId: input.runId, expectedRevision: 0 });
            publication.mockClear();
            await db.machine.update({ where: { id: controller.id }, data: { installationId: "replaced-controller" } });
            await service.resumeWorkflowRunBoundary({ accountId: seeded.accountId, runId: input.runId, expectedRevision: 1 });
            expect(publication.mock.calls.map(([value]) => value).some(value =>
                value.recipientFilter?.type === "machine-only" && value.recipientFilter.machineId === controller.id)).toBe(false);
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: input.runId } }))
                .toMatchObject({ state: "queued", claimedByMachineId: null });
        } finally { publication.mockRestore(); }
    });

    it("says that a kept Run of an earlier form can't be read, and still refuses such content as new input", async () => {
        const seeded = await seed();
        const { input } = await admit(seeded);
        const kept = JSON.parse(input.acceptedEnvelope) as { v: { v: number } };
        const earlier = JSON.stringify({ ...kept, v: { ...kept.v, v: 1 } });
        await db.automationRun.update({ where: { id: input.runId }, data: { workflowAcceptedSnapshotEnvelope: earlier } });
        await expect(service.getWorkflowRun({ accountId: seeded.accountId, runId: input.runId }))
            .rejects.toMatchObject({ code: "history_not_readable" });
        await expect(service.admitWorkflowRun({ ...input, runId: randomUUID(), acceptedEnvelope: earlier }))
            .rejects.toMatchObject({ code: "invalid_input" });
        const other = await admit(seeded);
        // Another Run's program isn't an earlier form of this one.
        await db.automationRun.update({ where: { id: input.runId }, data: { workflowAcceptedSnapshotEnvelope: other.input.acceptedEnvelope } });
        await expect(service.getWorkflowRun({ accountId: seeded.accountId, runId: input.runId }))
            .rejects.toMatchObject({ code: "content_unavailable" });
    });

    it("returns the exact opaque root progress with the lean page and excludes child progress", async () => {
        const seeded = await seed();
        const { input } = await admit(seeded);
        const rootId = randomUUID();
        const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: "plain", binding: { v: 1, purpose: "invocation_progress", accountId: seeded.accountId, runId: input.runId,
                recordId: rootId, sequence: "0", parentRecordId: null, memberOrdinal: "0", attempt: "0" },
            progress: { kind: "happier.workflow-progress.v1", invocationPath: { blockId: "$root", scope: [] },
                blockKind: "root", attempt: "0", logicalInvocationRecordId: rootId },
        }));
        await db.workflowRunInvocation.create({ data: { id: rootId, runId: input.runId, sequence: 0n,
            parentRecordId: null, memberOrdinal: 0n, attempt: 0n, lifecycle: "running", contentEnvelope } });
        await db.workflowRunInvocation.create({ data: { id: randomUUID(), runId: input.runId, sequence: 1n,
            parentRecordId: rootId, memberOrdinal: 0n, attempt: 0n, lifecycle: "completed", contentEnvelope: "private-child-result" } });
        const page = await service.listWorkflowRuns({ accountId: seeded.accountId, runId: input.runId, pageByteLimit: 16_384 });
        expect(page).toMatchObject({ rootProgressByRunId: { [input.runId]: {
            index: { id: rootId, runId: input.runId, sequence: "0", parentRecordId: null, memberOrdinal: "0", attempt: "0" },
            contentEnvelope,
        } } });
        expect(JSON.stringify(page)).not.toContain("private-child-result");
        const direct = await service.getWorkflowRun({ accountId: seeded.accountId, runId: input.runId });
        expect(direct).toMatchObject({ rootProgress: page.rootProgressByRunId[input.runId] });
        expect(JSON.stringify(direct)).not.toContain("private-child-result");
        const stranger = await seed();
        expect(await service.listWorkflowRuns({ accountId: stranger.accountId, pageByteLimit: 16_384 }))
            .toMatchObject({ runs: [], rootProgressByRunId: {} });
    });

    it("refreshes interrupted root list progress without granting child or lifecycle authority", async () => {
        const seeded = await seed();
        const { input } = await admit(seeded);
        const rootId = randomUUID();
        const childId = randomUUID();
        const envelope = (id: string, root: boolean, completed: number) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: "plain", binding: { v: 1, purpose: "invocation_progress", accountId: seeded.accountId, runId: input.runId,
                recordId: id, sequence: root ? "0" : "1", parentRecordId: root ? null : rootId, memberOrdinal: "0", attempt: "0" },
            progress: { kind: "happier.workflow-progress.v1", invocationPath: { blockId: root ? "$root" : "work", scope: [] },
                blockKind: root ? "root" : "step", attempt: "0", logicalInvocationRecordId: id,
                ...(root ? { stepProgress: { completed, total: 1 } } : {}) },
        }));
        for (const [id, root] of [[rootId, true], [childId, false]] as const) {
            await db.workflowRunInvocation.create({ data: { id, runId: input.runId, sequence: root ? 0n : 1n,
                parentRecordId: root ? null : rootId, memberOrdinal: 0n, attempt: 0n, lifecycle: "running", contentEnvelope: envelope(id, root, 0) } });
        }
        await db.automationRun.update({ where: { id: input.runId }, data: { state: "interrupted" } });
        const fact = { ...seeded, runId: input.runId, expectedRevision: 0, resolution: "root_list_progress" as const,
            invocationId: rootId, invocationAttempt: 0n, expectedContentRevision: 0n,
            expectedLifecycle: "running" as const, lifecycle: "running" as const, contentEnvelope: envelope(rootId, true, 1) };
        // New request value crosses the real storage owner, not a mocked domain helper.
        await expect(Reflect.apply(service.commitWorkflowInvocationFact, undefined, [fact]))
            .resolves.toMatchObject({ id: rootId, lifecycle: "running", contentRevision: "1" });
        await expect(Reflect.apply(service.commitWorkflowInvocationFact, undefined, [{ ...fact,
            invocationId: childId, contentEnvelope: envelope(childId, false, 0) }])).rejects.toMatchObject({ code: "invalid_input" });
        await expect(Reflect.apply(service.commitWorkflowInvocationFact, undefined, [{ ...fact,
            expectedContentRevision: 1n, lifecycle: "completed" }])).rejects.toMatchObject({ code: "invalid_input" });
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: input.runId }, select: { state: true, revision: true } }))
            .toEqual({ state: "interrupted", revision: 0 });
    });

    it("accepts a recording outcome only on the exact completed root of the passed Run", async () => {
        const seeded = await seed();
        const { input } = await admit(seeded);
        const rootId = randomUUID();
        const envelope = (recordId: string, parentRecordId: string | null, count: number) =>
            serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                mode: "plain", binding: { v: 1, purpose: "invocation_progress", accountId: seeded.accountId, runId: input.runId,
                    recordId, sequence: parentRecordId ? "1" : "0", parentRecordId, memberOrdinal: "0", attempt: "0" },
                progress: { kind: "happier.workflow-progress.v1", invocationPath: { blockId: parentRecordId ? "child" : "$root", scope: [] },
                    blockKind: parentRecordId ? "step" : "root", attempt: "0", logicalInvocationRecordId: recordId,
                    ...(parentRecordId ? {} : { observedAgentTurns: count }) },
            }));
        const childId = randomUUID();
        for (const [id, parentRecordId] of [[rootId, null], [childId, rootId]] as const) {
            await db.workflowRunInvocation.create({ data: { id, runId: input.runId, sequence: parentRecordId ? 1n : 0n,
                parentRecordId, memberOrdinal: 0n, attempt: 0n, lifecycle: "completed", contentEnvelope: envelope(id, parentRecordId, 0) } });
        }
        const fact = { ...seeded, runId: input.runId, invocationAttempt: 0n, expectedRevision: 0,
            expectedContentRevision: 0n,
            resolution: "root_answer_recording" as const, invocationId: rootId, contentEnvelope: envelope(rootId, null, 2),
            expectedLifecycle: "completed" as const, lifecycle: "completed" as const };
        await db.automationRun.update({ where: { id: input.runId }, data: { state: "cancelled", claimedByMachineId: seeded.machineId } });
        const commit = (request: Parameters<typeof service.commitWorkflowInvocationFact>[0]) => service.commitWorkflowInvocationFact(request);
        await expect(commit(fact)).rejects.toMatchObject({ code: "currentness_conflict" });
        await db.automationRun.update({ where: { id: input.runId }, data: { state: "succeeded", workflowCustodyState: "settled" } });
        await expect(commit({ ...fact, invocationId: childId, contentEnvelope: envelope(childId, rootId, 2) }))
            .rejects.toMatchObject({ code: "invalid_input" });
        const binding = { v: 1 as const, purpose: "invocation_film" as const,
            accountId: seeded.accountId, runId: input.runId, recordId: rootId };
        const attachment = (length: number) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowInvocationFilmStoredEnvelopeV1({
            mode: "plain", binding, film: { status: "suite_answers", recording: {
                kind: "suite-answer-recording.v1", serviceId: "outside",
                answers: [{ method: "GET", path: "/quote", headers: {}, status: 200, body: { encoding: "utf8", data: "x".repeat(length) } }],
            } },
        }));
        const remaining = EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES - Buffer.byteLength(attachment(0), "utf8");
        await expect(commit({ ...fact, suiteAnswerRecordingEnvelope: attachment(remaining + 1) }))
            .rejects.toMatchObject({ code: "workflow_suite_answers_too_large" });
        const allowed = attachment(remaining);
        expect(Buffer.byteLength(allowed, "utf8")).toBe(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES);
        await expect(commit({ ...fact, suiteAnswerRecordingEnvelope: allowed }))
            .resolves.toMatchObject({ id: rootId, lifecycle: "completed", contentRevision: "1" });
        const list = await service.listWorkflowRuns({ accountId: seeded.accountId, pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES, runId: input.runId });
        expect(JSON.stringify(list)).toContain(input.runId);
        expect(JSON.stringify(list)).not.toContain("suite-answer-recording");
        const exact = await service.getWorkflowRunInvocation({ accountId: seeded.accountId, runId: input.runId, invocationId: rootId });
        expect(exact.invocation.filmEnvelope === allowed).toBe(true);
        const opened = openWorkflowInvocationFilmStoredEnvelopeV1({ mode: "plain", binding,
            envelope: parseWorkflowStoredContentEnvelopeV1(exact.invocation.filmEnvelope) });
        expect(opened).toMatchObject({ kind: "available", content: { status: "suite_answers", recording: { serviceId: "outside" } } });
        const summary = await service.getWorkflowRun({ accountId: seeded.accountId, runId: input.runId });
        expect(summary).toMatchObject({ run: { state: "succeeded", revision: 0 }, rootProgress: { contentEnvelope: fact.contentEnvelope } });
        expect(JSON.stringify(summary)).not.toContain("suite-answer-recording");
    });

    it("freezes the resolved Automation source once and rejoins after its trigger target changes", async () => {
        const seeded = await seed();
        const sourceArtifactId = randomUUID();
        const automation = await db.automation.create({ data: {
            accountId: seeded.accountId, name: "Saved workflow", workflowDefinitionId: sourceArtifactId,
            templateCiphertext: JSON.stringify({ t: "plain", v: {} }),
        } });
        const { input } = await admit(seeded, sourceArtifactId);
        const definitionEnvelope = JSON.stringify({ t: "plain", v: {} });
        await db.automationRun.update({ where: { id: input.runId }, data: {
            sourceArtifactId: null, originKind: "automation", automationId: automation.id,
            causeKind: "manual", causeOccurredAt: new Date(),
            claimedByMachineId: seeded.machineId, attempt: 1,
            workflowAcceptedSnapshotEnvelope: null, executionInputEnvelope: definitionEnvelope,
        } });
        const request = { ...seeded, runId: input.runId, automationId: automation.id,
            sourceArtifactId: automation.workflowDefinitionId,
            expectedAttempt: 1, expectedRevision: 0, definitionEnvelope, acceptedEnvelope: input.acceptedEnvelope };
        expect(await service.resolveAutomationWorkflowAcceptedSnapshot(request)).toMatchObject({
            disposition: "created", run: { sourceArtifactId },
        });
        await db.automation.update({ where: { id: automation.id }, data: { workflowDefinitionId: randomUUID() } });
        expect(await service.resolveAutomationWorkflowAcceptedSnapshot(request)).toMatchObject({
            disposition: "existing", run: { sourceArtifactId },
        });
        await expect(service.resolveAutomationWorkflowAcceptedSnapshot({
            ...request, sourceArtifactId: randomUUID(),
        })).rejects.toMatchObject({ code: "currentness_conflict" });
    });

    it("returns the same held invocation on exact GET, exact-ID list, and attention reads", async () => {
        const seeded = await seed();
        const stranger = await seed();
        const { input } = await admit(seeded);
        const ids = Array.from({ length: 5 }, () => randomUUID());
        for (const [position, id] of ids.entries()) {
            const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                mode: "plain", binding: { v: 1, purpose: "invocation_progress", accountId: seeded.accountId, runId: input.runId,
                    recordId: id, sequence: String(position), parentRecordId: null, memberOrdinal: String(position), attempt: "0" },
                progress: { kind: "happier.workflow-progress.v1", invocationPath: { blockId: "work", scope: [] },
                    blockKind: "step", attempt: "0", logicalInvocationRecordId: id,
                    ...(position === 4 ? { execution: { kind: "session", sessionId: "child-session", localInputId: "child-input" },
                        sessionPermissionPending: true } : {}) },
            }));
            await db.workflowRunInvocation.create({ data: { id, runId: input.runId, sequence: BigInt(position),
                memberOrdinal: BigInt(position), attempt: 0n, lifecycle: "waiting_for_review", contentEnvelope } });
        }
        const request = { accountId: seeded.accountId, attention: "required" as const, pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES };
        const exactList = { accountId: seeded.accountId, runIds: [input.runId], invocationProvenance: [], pageByteLimit: request.pageByteLimit };
        async function exactRead() {
            const reads: string[] = [];
            const stop = observeSqliteRequests({ before({ model, action }) {
                if (model) reads.push(`${model}.${action}`);
            } });
            try { return { page: await service.listWorkflowRuns(exactList), reads }; }
            finally { stop(); }
        }
        expect(await service.listWorkflowRuns(request)).toMatchObject({ heldProgressByRunId: {
            [input.runId]: { index: { id: ids[0], lifecycle: "waiting_for_review" }, contentEnvelope: expect.any(String) },
        }, runs: [{ id: input.runId, heldCount: 5 }] });
        const review = await service.getWorkflowRun({ accountId: seeded.accountId, runId: input.runId });
        expect(review)
            .toMatchObject({ run: { heldCount: 5 },
                heldProgress: { index: { id: ids[0], lifecycle: "waiting_for_review" }, contentEnvelope: expect.any(String) } });
        const exactReview = await exactRead();
        expect.soft(exactReview.page)
            .toMatchObject({ heldProgressByRunId: { [input.runId]: review.heldProgress } });
        expect(await service.listWorkflowRuns({ ...request, accountId: stranger.accountId })).toMatchObject({ runs: [], heldProgressByRunId: {} });
        await db.workflowRunInvocation.update({ where: { id: ids[0] }, data: { lifecycle: "completed" } });
        expect(await service.listWorkflowRuns(request)).toMatchObject({ heldProgressByRunId: { [input.runId]: { index: { id: ids[1] } } },
            runs: [{ heldCount: 4 }] });
        expect(await service.getWorkflowRun({ accountId: seeded.accountId, runId: input.runId }))
            .toMatchObject({ heldProgress: { index: { id: ids[1] } } });
        await db.workflowRunInvocation.updateMany({ where: { id: { in: ids.slice(1) } }, data: { lifecycle: "completed" } });
        expect(await service.listWorkflowRuns(request)).toMatchObject({ runs: [], heldProgressByRunId: {} });
        expect(await service.listWorkflowRuns({ ...request, attention: undefined })).not.toHaveProperty("heldProgressByRunId");
        expect(await service.getWorkflowRun({ accountId: seeded.accountId, runId: input.runId }))
            .toMatchObject({ run: { heldCount: 0 }, heldProgress: null });
        const exactSettled = await exactRead();
        expect.soft(exactSettled.page).toMatchObject({ heldProgressByRunId: { [input.runId]: null } });

        // The Home can index an approval wait, but only the authorized reader
        // can distinguish a child permission from other sealed approvals.
        const pending = ids.slice(3);
        await db.workflowRunInvocation.updateMany({ where: { id: { in: pending } }, data: { lifecycle: "waiting_for_approval" } });
        const approvalCandidates = pending.map(id => ({ index: { id, lifecycle: "waiting_for_approval" } }));
        const approval = await service.getWorkflowRun({ accountId: seeded.accountId, runId: input.runId });
        expect(approval).toMatchObject({ run: { heldCount: 0 }, heldProgress: approvalCandidates });
        expect(await service.listWorkflowRuns(request)).toMatchObject({ heldProgressByRunId: { [input.runId]: approvalCandidates } });
        const exactPermission = await exactRead();
        expect.soft(exactPermission.page)
            .toMatchObject({ heldProgressByRunId: { [input.runId]: approval.heldProgress } });
        expect(exactReview.reads.toSorted()).toEqual(exactSettled.reads.toSorted());
        expect(exactPermission.reads.toSorted()).toEqual(exactSettled.reads.toSorted());
        expect(exactSettled.reads.filter(read => read.startsWith('WorkflowRunInvocation.')).toSorted())
            .toEqual(['WorkflowRunInvocation.findMany', 'WorkflowRunInvocation.groupBy']);
        const denied = { accountId: stranger.accountId, runId: input.runId };
        await expect(service.getWorkflowRunInvocation({ ...denied, invocationId: pending[0]! })).rejects.toMatchObject({ code: "run_not_found" });
        await expect(service.getWorkflowRun(denied)).rejects.toMatchObject({ code: "run_not_found" });
        expect(await service.listWorkflowRuns({ ...request, accountId: stranger.accountId }))
            .toMatchObject({ runs: [], heldProgressByRunId: {} });
        const deniedPage = await service.listWorkflowRuns({ ...exactList, accountId: stranger.accountId });
        expect.soft(deniedPage.runs).toEqual([]);
        expect.soft(deniedPage.heldProgressByRunId).toEqual({});
    });

    it("keeps per-Run attention and ranks only actionable holds in definition summaries", async () => {
        const seeded = await seed();
        const sourceArtifactId = randomUUID();
        const cases = [
            { state: "cancelled", lifecycle: "cancel_requested", attention: false },
            { state: "cancelled", lifecycle: "waiting_for_review", attention: false },
            { state: "interrupted", lifecycle: "failed", attention: true },
            { state: "interrupted", lifecycle: "cancel_requested", attention: false },
            { state: "interrupted", lifecycle: "needs_attention", attention: true },
            { state: "interrupted", lifecycle: "outcome_uncertain", attention: true },
            { state: "running", lifecycle: "waiting_for_review", attention: true },
            { state: "running", lifecycle: "waiting_for_approval", attention: true },
            { state: "failed", lifecycle: "failed", attention: true },
            { state: "succeeded", lifecycle: "completed", attention: false },
        ] as const;
        const expectedAttentionIds = new Set<string>();
        const expectedHoldIds: string[] = [];
        let failedRunId: string | undefined;
        for (const [position, scenario] of cases.entries()) {
            const { input } = await admit(seeded, sourceArtifactId);
            await db.automationRun.update({ where: { id: input.runId }, data: {
                state: scenario.state, workflowCustodyState: "pending", createdAt: new Date(Date.UTC(2026, 1, position + 1)),
            } });
            await db.workflowRunInvocation.create({ data: {
                id: randomUUID(), runId: input.runId, sequence: 0n, memberOrdinal: 0n,
                lifecycle: scenario.lifecycle, contentEnvelope: "unopened-private-progress",
            } });
            if (scenario.attention) expectedAttentionIds.add(input.runId);
            if (scenario.attention && scenario.lifecycle !== "failed") expectedHoldIds.push(input.runId);
            if (scenario.state === "failed") failedRunId = input.runId;
            const direct = await service.getWorkflowRun({ accountId: seeded.accountId, runId: input.runId });
            expect(direct.run.attentionRequired, JSON.stringify(scenario)).toBe(scenario.attention);
            expect(direct.run.heldCount).toBe(scenario.state !== "cancelled" && scenario.lifecycle === "waiting_for_review" ? 1 : 0);
            const exact = await service.listWorkflowRuns({ accountId: seeded.accountId, runId: input.runId, pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES });
            expect(exact.runs[0].attentionRequired, JSON.stringify(scenario)).toBe(scenario.attention);
            const wait = await service.waitWorkflowRun({ accountId: seeded.accountId, runId: input.runId, timeoutSeconds: 0 });
            expect(wait.observation === "needs_attention", JSON.stringify(scenario)).toBe(scenario.attention);
        }
        const attention = await service.listWorkflowRuns({ accountId: seeded.accountId, sourceArtifactId,
            attention: "required", pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES });
        expect(new Set(attention.runs.map(run => run.id))).toEqual(expectedAttentionIds);
        const summaries = await service.summarizeWorkflowRuns({ accountId: seeded.accountId, sourceArtifactIds: [sourceArtifactId],
            recent: 2, pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES });
        expect(summaries.summaries[0]).toMatchObject({
            needsYouCount: expectedHoldIds.length,
            needsYouRunId: expectedHoldIds.at(-1),
            recent: [expect.objectContaining({ state: "succeeded" }),
                expect.objectContaining({ runId: failedRunId, failureUnseen: true, invocationAttentionRequired: false })],
        });
    });

    it("excludes unacknowledged origin delivery from attention and wait", async () => {
        const seeded = await seed();
        const { input } = await admit(seeded);
        await db.automationRun.update({ where: { id: input.runId }, data: { state: "succeeded", workflowCustodyState: "settled", originDeliveryAckRevision: 0 } });
        const page = await service.listWorkflowRuns({ accountId: seeded.accountId, attention: "required", pageByteLimit: 4096 });
        expect(page.runs).toEqual([]);
        await expect(service.waitWorkflowRun({ accountId: seeded.accountId, runId: input.runId, timeoutSeconds: 0 })).resolves.toMatchObject({ observation: "terminal" });
    });

    it("projects current attention on lean exact Run cards without opening invocation content", async () => {
        const seeded = await seed();
        const { input } = await admit(seeded);
        const request = { accountId: seeded.accountId, runId: input.runId, pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES };
        expect((await service.listWorkflowRuns(request)).runs[0]).toMatchObject({ attentionRequired: false });
        await db.workflowRunInvocation.create({ data: {
            id: randomUUID(), runId: input.runId, sequence: 0n, memberOrdinal: 0n,
            lifecycle: "waiting_for_approval", contentEnvelope: "unopened-private-progress",
        } });
        expect((await service.listWorkflowRuns(request)).runs[0]).toMatchObject({ attentionRequired: true, revision: 0 });
        await db.workflowRunInvocation.updateMany({ where: { runId: input.runId }, data: { lifecycle: "completed" } });
        await db.automationRun.update({ where: { id: input.runId }, data: {
            state: "succeeded", workflowCustodyState: "settled", originDeliveryAckRevision: 0,
        } });
        expect((await service.listWorkflowRuns(request)).runs[0]).toMatchObject({ attentionRequired: false });
    });

    it("filters own workflow history and refuses cursors for another source or Account", async () => {
        const seeded = await seed();
        const stranger = await seed();
        const sourceArtifactId = randomUUID();
        const first = await admit(seeded, sourceArtifactId);
        const second = await admit(seeded, sourceArtifactId);
        await admit(seeded, randomUUID());
        await admit(stranger, sourceArtifactId);
        const request = { accountId: seeded.accountId, sourceArtifactId, limit: 1, pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES };
        const page = await service.listWorkflowRuns(request);
        expect(page.runs).toHaveLength(1);
        expect([first.input.runId, second.input.runId]).toContain(page.runs[0].id);
        expect(page.nextCursor).toBeDefined();
        await expect(service.listWorkflowRuns({ ...request, sourceArtifactId: randomUUID(), cursor: page.nextCursor })).rejects.toMatchObject({ code: "invalid_input" });
        await expect(service.listWorkflowRuns({ ...request, underSessionId: "another-root", cursor: page.nextCursor })).rejects.toMatchObject({ code: "invalid_input" });
        await expect(service.listWorkflowRuns({ ...request, accountId: stranger.accountId, cursor: page.nextCursor })).rejects.toMatchObject({ code: "invalid_input" });
        const next = await service.listWorkflowRuns({ ...request, cursor: page.nextCursor });
        expect(new Set([...page.runs, ...next.runs].map((run) => run.id))).toEqual(new Set([first.input.runId, second.input.runId]));
        expect((await service.listWorkflowRuns({ accountId: stranger.accountId, pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES })).runs).toHaveLength(1);
    });

    it("summarizes three workflow histories with the same attention membership and byte continuation", async () => {
        // This assertion makes a missing operation an observable contract RED,
        // rather than a named-export failure before test collection.
        expect('summarizeWorkflowRuns' in service).toBe(true);
        const seeded = await seed();
        const stranger = await seed();
        const sourceArtifactIds = [randomUUID(), randomUUID(), randomUUID()];
        const records = [];
        for (const sourceArtifactId of sourceArtifactIds) {
            for (const state of ["interrupted", "succeeded", "running"] as const) {
                const { input } = await admit(seeded, sourceArtifactId);
                const createdAt: Date = new Date(Date.UTC(2026, 0, records.length + 1));
                const startedAt = new Date(createdAt.getTime() + 1_000);
                await db.automationRun.update({ where: { id: input.runId }, data: { state, createdAt, startedAt, workflowCustodyState: state === "succeeded" ? "settled" : "pending", originDeliveryAckRevision: state === "succeeded" ? 0 : null } });
                if (state === "running" || state === "interrupted") {
                    await db.workflowRunInvocation.create({ data: {
                        id: randomUUID(), runId: input.runId, sequence: 0n, memberOrdinal: 0n,
                        // Unopenable DB-boundary content proves this lean read uses public lifecycle facts only.
                        lifecycle: state === "running" ? "waiting_for_approval" : "needs_attention", contentEnvelope: "unopened-private-progress",
                    } });
                    const unchanged = await db.automationRun.findUniqueOrThrow({ where: { id: input.runId }, select: { revision: true } });
                    expect(unchanged.revision).toBe(0);
                    await expect(service.waitWorkflowRun({ accountId: seeded.accountId, runId: input.runId, timeoutSeconds: 0 })).resolves.toMatchObject({ observation: "needs_attention" });
                }
                records.push({ runId: input.runId, sourceArtifactId, state, startedAt });
            }
        }
        await admit(stranger, sourceArtifactIds[0]);
        const request = { accountId: seeded.accountId, sourceArtifactIds, recent: 2, pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES };
        const result = await service.summarizeWorkflowRuns(request);
        expect(result.remainingSourceArtifactIds).toEqual([]);
        for (const summary of result.summaries) {
            const own = records.filter((row) => row.sourceArtifactId === summary.sourceArtifactId).reverse();
            expect(summary.lastRun).toMatchObject({
                runId: own[0].runId, state: own[0].state, startedAt: own[0].startedAt.toISOString(),
            });
            expect(summary.recent).toEqual(own.slice(0, 2).map(({ runId, state }) => ({ runId, state,
                workflowCustodyState: state === "succeeded" ? "settled" : "pending",
                attentionRequired: state !== "succeeded", failureUnseen: false, invocationAttentionRequired: state !== "succeeded",
            })));
            const attention = await service.listWorkflowRuns({ accountId: seeded.accountId, sourceArtifactId: summary.sourceArtifactId, attention: "required", pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES });
            expect(summary.needsYouCount).toBe(attention.runs.length);
            expect(summary.needsYouCount).toBe(2);
            expect(summary.needsYouRunId).toBe(attention.runs[0]?.id ?? null);
        }
        const byteLimit = measureExternalActionResultResponseEnvelopeUtf8BytesV1({ summaries: [result.summaries[0]], remainingSourceArtifactIds: sourceArtifactIds.slice(1) });
        const first = await service.summarizeWorkflowRuns({ ...request, pageByteLimit: byteLimit });
        expect(first.summaries).toHaveLength(1);
        expect(first.remainingSourceArtifactIds).toEqual(sourceArtifactIds.slice(1));
        expect(measureExternalActionResultResponseEnvelopeUtf8BytesV1(first)).toBeLessThanOrEqual(byteLimit);
        const rest = await service.summarizeWorkflowRuns({ ...request, sourceArtifactIds: first.remainingSourceArtifactIds });
        expect([...first.summaries, ...rest.summaries]).toEqual(result.summaries);
        const empty = await service.summarizeWorkflowRuns({ ...request, accountId: stranger.accountId, sourceArtifactIds: [sourceArtifactIds[1]] });
        expect(empty.summaries).toEqual([{ sourceArtifactId: sourceArtifactIds[1], lastRun: null, recent: [], needsYouCount: 0, needsYouRunId: null }]);
        // The first actionable Run may be older than the entire recent strip.
        // Settling the newest child row must not make that history invisible.
        await db.workflowRunInvocation.updateMany({ where: { lifecycle: "waiting_for_approval" }, data: { lifecycle: "completed" } });
        const olderAttention = await service.summarizeWorkflowRuns(request);
        for (const summary of olderAttention.summaries) {
            const interrupted = records.find((row) => row.sourceArtifactId === summary.sourceArtifactId && row.state === "interrupted");
            expect(summary.needsYouCount).toBe(1);
            expect(summary.needsYouRunId).toBe(interrupted?.runId);
            expect(summary.recent.map((run) => run.runId)).not.toContain(summary.needsYouRunId);
        }
    });
});
