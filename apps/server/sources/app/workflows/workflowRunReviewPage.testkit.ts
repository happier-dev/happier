import { expect } from "vitest";
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from "@happier-dev/protocol/workflows";
import { db } from "@/storage/db";
import { materializeWorkflowAcceptedSnapshotFixture } from "@/testkit/workflowAcceptedSnapshot";
import { listWorkflowRuns } from "./workflowRunService";

export async function assertWorkflowRunReviewPage() {
    for (const byteLimit of [() => 16_000, (envelope: string) => Buffer.byteLength(envelope) + 1_000]) {
        await assertReviewPage(byteLimit);
    }
}

async function assertReviewPage(byteLimit: (envelope: string) => number) {
    const owner = await db.account.create({ data: { encryptionMode: "plain" } });
    const runIds = [crypto.randomUUID(), crypto.randomUUID()];
    const timestamps = [new Date("2026-11-02T10:00:00Z"), new Date("2026-11-01T10:00:00Z")];
    const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id, metadata: "test", metadataVersion: 1 } });
    const snapshot = await materializeWorkflowAcceptedSnapshotFixture({
        definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: "wait", id: "answer",
            document: { text: "Answer", references: [], attachments: [] }, result: { kind: "text" } }] },
        context: { source: { kind: "inline" }, inputs: {}, machineId: machine.id, executionTarget: { kind: "session" },
            workspaceTarget: { project: { machineId: machine.id, directory: "/repo", checkoutRootPath: "/repo" } },
            origin: { kind: "direct" }, authorization: { principal: { kind: "host" } } },
    });
    const completed = runIds.map((runId, i) => {
        const id = crypto.randomUUID();
        const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: "plain", binding: { v: 1, purpose: "invocation_progress", accountId: owner.id, runId,
                recordId: id, sequence: "1", parentRecordId: null, memberOrdinal: "1", attempt: "0" },
            progress: { kind: "happier.workflow-progress.v1", blockKind: i === 0 ? "step" : "wait",
                invocationPath: { blockId: "work", scope: [] }, attempt: "0", logicalInvocationRecordId: id,
                result: i === 0 ? "x".repeat(32_000) : "Cup" },
        }));
        return { id, runId, sequence: 1n, parentRecordId: null, memberOrdinal: 1n, attempt: 0n,
            lifecycle: "completed" as const, contentEnvelope };
    });
    try {
        await db.automationRun.createMany({ data: runIds.map((id, i) => ({
            id, accountId: owner.id, linkedAccountId: owner.id, originKind: "direct", causeKind: null, state: "succeeded",
            workflowCustodyState: "settled", createdAt: timestamps[i], scheduledAt: timestamps[i]!, dueAt: timestamps[i]!,
            workflowAcceptedSnapshotEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                mode: "plain", binding: { v: 1, purpose: "accepted_snapshot", accountId: owner.id, runId: id }, acceptedSnapshot: snapshot,
            })),
        })) });
        await db.automationRunAssignment.createMany({ data: runIds.map(runId => ({ runId, machineId: machine.id, priority: 0 })) });
        await db.workflowRunInvocation.createMany({ data: completed });
        const request = { accountId: owner.id, includeAnsweredReviews: true as const, limit: 1, pageByteLimit: byteLimit(completed[0]!.contentEnvelope) };
        const first = await listWorkflowRuns(request);
        expect(first.runs.map(run => run.id)).toEqual([runIds[0]]);
        expect(first.invocationProgressByRunId?.[runIds[0]!]).toBeNull();
        expect(first.nextCursor).toEqual(expect.any(String));
        const second = await listWorkflowRuns({ ...request, cursor: first.nextCursor });
        expect(second.runs.map(run => run.id)).toEqual([runIds[1]]);
        expect(second.invocationProgressByRunId?.[runIds[1]!]).toMatchObject([{ index: { id: completed[1]!.id } }]);
        expect(second.nextCursor).toBeUndefined();
        const stored = await db.automationRun.findUniqueOrThrow({ where: { id: runIds[1]! }, select: { workflowAcceptedSnapshotEnvelope: true } });
        expect(second.acceptedEnvelopesByRunId).toEqual({ [runIds[1]!]: stored.workflowAcceptedSnapshotEnvelope });
    } finally {
        await db.automationRun.deleteMany({ where: { accountId: owner.id } });
        await db.machine.delete({ where: { id: machine.id } });
        await db.account.delete({ where: { id: owner.id } });
    }
}
