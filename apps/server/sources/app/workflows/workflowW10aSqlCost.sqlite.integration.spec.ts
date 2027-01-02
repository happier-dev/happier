import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as privacyKit from "privacy-kit";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from "@happier-dev/protocol";
import { sealWorkflowRunAcceptedEnvelopesV1 } from "@happier-dev/protocol/workflows";
import { db } from "@/storage/db";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { materializeWorkflowAcceptedSnapshotFixture } from "@/testkit/workflowAcceptedSnapshot";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { getWorkflowPublicationAudienceInTx } from "./workflowPublicationAudience";
import { publishWorkflowRunMachineWakeInTx } from "./workflowRunMachineRouting";
import { readWorkflowRunFrontierContinuationsInTx } from "./workflowRunFrontierContinuation";
import { readWorkflowRunAttentionIndexInTx } from "./workflowRunAttention";
import { listWorkflowRunInvocations, listWorkflowRuns } from "./workflowRunService";

function countTableSql(
    summary: Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"],
    tableName: string,
    predicate?: (fp: { verb: string; fingerprint: string }) => boolean,
): number {
    const normalized = tableName.toLowerCase();
    return (summary?.sqlFingerprints ?? [])
        .filter((fp) => (fp.table ?? "").toLowerCase() === normalized && (!predicate || predicate(fp)))
        .reduce((total, fp) => total + fp.count, 0);
}

describe("W10-A server Workflow SQL cost and portable-bind contracts (sqlite)", () => {
    let harness: LightSqliteHarness;
    let ownerId: string;
    let viewerId: string;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-wf-w10a-sql-",
            initAuth: false,
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const viewer = await db.account.create({ data: { encryptionMode: "plain" } });
        ownerId = owner.id;
        viewerId = viewer.id;
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    it("batches Artifact audience resolution in getWorkflowPublicationAudienceInTx (12 -> 1 Artifact read) and chunks >1000 triggerIds", async () => {
        const artifactCount = 12;
        const automationIds: string[] = [];
        for (let index = 0; index < artifactCount; index += 1) {
            const artifactId = randomUUID();
            await db.artifact.create({
                data: {
                    id: artifactId,
                    accountId: ownerId,
                    header: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: "workflow-definition.v1" }))),
                    body: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({}))),
                    dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)),
                    grants: {
                        create: {
                            principalKind: "account",
                            accountId: viewerId,
                            accessLevel: "view",
                            createdByAccountId: ownerId,
                        },
                    },
                },
            });
            const automation = await db.automation.create({
                data: {
                    id: randomUUID(),
                    accountId: ownerId,
                    name: `W10-A Batched Audience ${index}`,
                    enabled: true,
                    targetType: "new_session",
                    templateCiphertext: JSON.stringify({ t: "plain", v: { prompt: "hello" } }),
                    workflowDefinitionId: artifactId,
                },
            });
            automationIds.push(automation.id);
        }

        const captured = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) => getWorkflowPublicationAudienceInTx(tx, {
                accountId: ownerId,
                automationIds,
                includeWatchers: false,
                includeFollowDestinations: false,
                includeManagedWakes: false,
            })),
        );

        expect(captured.result.accountIds).toContain(ownerId);
        expect(captured.result.accountIds).toContain(viewerId);
        const artifactReads = countTableSql(captured.summary, "Artifact", (fp) => fp.verb === "SELECT");
        expect(artifactReads).toBeLessThanOrEqual(2);

        const manyTriggerIds = Array.from({ length: 1_050 }, (_, index) => `w10a-trigger-${index}`);
        const chunked = await inReadSnapshot((tx) => getWorkflowPublicationAudienceInTx(tx, {
            accountId: ownerId,
            triggerIds: manyTriggerIds,
            includeWatchers: false,
            includeFollowDestinations: false,
            includeManagedWakes: false,
        }));
        expect(chunked.accountIds).toContain(ownerId);
    });

    it("reads accepted programs only for addressed Runs", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: "test", metadataVersion: 1 } });
        const runId = randomUUID();
        const now = new Date();
        const snapshot = await materializeWorkflowAcceptedSnapshotFixture({
            definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: "wait", id: "answer",
                document: { text: "Answer ".repeat(100_000), references: [], attachments: [] }, result: { kind: "text" } }] },
            context: { source: { kind: "inline" }, inputs: {}, machineId: machine.id, executionTarget: { kind: "session" },
                workspaceTarget: { project: { machineId: machine.id, directory: "/repo", checkoutRootPath: "/repo" } },
                origin: { kind: "direct" }, authorization: { principal: { kind: "host" } } },
        });
        const { acceptedEnvelope, displayEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({
            mode: "plain", accountId: owner.id, runId, acceptedSnapshot: snapshot,
        });
        await db.automationRun.create({ data: {
            id: runId, accountId: owner.id, originKind: "direct", causeKind: null, state: "succeeded", scheduledAt: now, dueAt: now,
            workflowCustodyState: "settled", workflowAcceptedSnapshotEnvelope: acceptedEnvelope, workflowDisplaySummaryEnvelope: displayEnvelope,
        } });
        await db.automationRunAssignment.create({ data: { runId, machineId: machine.id, priority: 0 } });

        const summarylessRunId = randomUUID();
        const summaryless = sealWorkflowRunAcceptedEnvelopesV1({
            mode: "plain", accountId: owner.id, runId: summarylessRunId, acceptedSnapshot: snapshot,
        });
        await db.automationRun.create({ data: {
            id: summarylessRunId, accountId: owner.id, originKind: "direct", causeKind: null, state: "succeeded", scheduledAt: now, dueAt: now,
            workflowCustodyState: "settled", workflowAcceptedSnapshotEnvelope: summaryless.acceptedEnvelope,
        } });
        await db.automationRunAssignment.create({ data: { runId: summarylessRunId, machineId: machine.id, priority: 0 } });

        const prepare = vi.spyOn(DatabaseSync.prototype, "prepare");
        try {
            const readProgramSelects = () => {
                const runSelects = prepare.mock.calls.map(([sql]) => sql).filter(sql =>
                    /^\s*SELECT\b/i.test(sql) && /\bFROM [^\n]*?AutomationRun["`]/i.test(sql));
                expect(runSelects.length).toBeGreaterThan(0);
                return runSelects.filter(sql => /workflowAcceptedSnapshotEnvelope/i.test(sql.split(/\bFROM\b/i, 1)[0]!));
            };
            const request = { accountId: owner.id, pageByteLimit: 24_000_000, runIds: [runId] };
            const variants = [
                {},
                { includeAnsweredReviews: true },
                { invocationProvenance: [{ runId, invocationRecordIds: [randomUUID()] }] },
            ] as const;
            for (const variant of variants) {
                prepare.mockClear();
                const page = await listWorkflowRuns({ ...request, ...variant });
                expect.soft(readProgramSelects()).toHaveLength(0);
                expect.soft(page.runs.map(run => run.id)).toEqual([runId]);
                expect.soft(Object.keys(page.acceptedEnvelopesByRunId)).toEqual([]);
                expect.soft(page.displayEnvelopesByRunId?.[runId] === displayEnvelope).toBe(true);

                prepare.mockClear();
                const mixed = await listWorkflowRuns({ ...request, ...variant, runIds: [runId, summarylessRunId] });
                expect.soft(readProgramSelects()).toHaveLength(0);
                expect.soft(mixed.runs.map(run => run.id).sort()).toEqual([runId, summarylessRunId].sort());
                expect.soft(Object.keys(mixed.acceptedEnvelopesByRunId)).toHaveLength(0);
                expect.soft(mixed.displayEnvelopesByRunId?.[runId] === displayEnvelope).toBe(true);
            }

            prepare.mockClear();
            const addressed = await listWorkflowRuns({ ...request, runIds: [runId, summarylessRunId], addressedSummaries: true });
            expect(readProgramSelects()).toHaveLength(1);
            expect(addressed.runs.map(run => run.id).sort()).toEqual([runId, summarylessRunId].sort());
            expect(addressed.acceptedEnvelopesByRunId[runId] === acceptedEnvelope).toBe(true);
            expect(addressed.acceptedEnvelopesByRunId[summarylessRunId] === summaryless.acceptedEnvelope).toBe(true);
        } finally {
            prepare.mockRestore();
        }
    });

    it("issues 0 Machine SQL queries in publishWorkflowRunMachineWakeInTx when a Run has no assignments", async () => {
        const now = new Date();
        const run = await db.automationRun.create({
            data: {
                id: randomUUID(),
                accountId: ownerId,
                originKind: "direct",
                causeKind: null,
                state: "queued",
                scheduledAt: now,
                dueAt: now,
                workflowCustodyState: "pending",
                workflowAcceptedSnapshotEnvelope: "{}",
            },
        });

        const captured = await captureSqlTelemetry(() =>
            inTx(async (tx) => {
                await publishWorkflowRunMachineWakeInTx(tx, {
                    accountId: ownerId,
                    run: {
                        id: run.id,
                        automationId: null,
                        state: "queued",
                        scheduledAt: now,
                        startedAt: null,
                        finishedAt: null,
                        updatedAt: now,
                        claimedByMachineId: null,
                        attempt: 1,
                    },
                    cursor: { resolveCursor: () => 1 },
                });
            }),
        );

        const machineQueries = countTableSql(captured.summary, "Machine");
        expect(machineQueries).toBe(0);
    });

    it("handles >1000 runIds on SQLite without bind-parameter overflow in frontier continuation and attention readers", async () => {
        const now = new Date();
        const eligibleRunId = randomUUID();
        const attentiveRunId = randomUUID();

        await db.automationRun.create({
            data: {
                id: eligibleRunId,
                accountId: ownerId,
                originKind: "direct",
                causeKind: null,
                state: "interrupted",
                scheduledAt: now,
                dueAt: now,
                workflowCustodyState: "pending",
                workflowAcceptedSnapshotEnvelope: "{}",
            },
        });
        const rootRecordId = randomUUID();
        await db.workflowRunInvocation.createMany({
            data: [
                {
                    id: rootRecordId,
                    runId: eligibleRunId,
                    sequence: 0n,
                    parentRecordId: null,
                    memberOrdinal: 0n,
                    attempt: 0n,
                    lifecycle: "running",
                    contentEnvelope: "{}",
                },
                {
                    id: randomUUID(),
                    runId: eligibleRunId,
                    sequence: 1n,
                    parentRecordId: rootRecordId,
                    memberOrdinal: 0n,
                    attempt: 0n,
                    lifecycle: "completed",
                    contentEnvelope: "{}",
                },
            ],
        });

        await db.automationRun.create({
            data: {
                id: attentiveRunId,
                accountId: ownerId,
                originKind: "direct",
                causeKind: null,
                state: "waiting_for_review",
                scheduledAt: now,
                dueAt: now,
                workflowCustodyState: "pending",
                workflowAcceptedSnapshotEnvelope: "{}",
            },
        });
        await db.workflowRunInvocation.create({
            data: {
                id: randomUUID(),
                runId: attentiveRunId,
                sequence: 0n,
                parentRecordId: null,
                memberOrdinal: 0n,
                attempt: 0n,
                lifecycle: "waiting_for_review",
                contentEnvelope: "{}",
            },
        });

        const fillerIds = Array.from({ length: 1_050 }, (_, index) => `w10a-filler-run-${index}`);
        const frontierRuns = [
            { id: eligibleRunId, state: "interrupted", errorCode: null, workflowCustodyState: "pending" },
            ...fillerIds.map((id) => ({ id, state: "interrupted", errorCode: null, workflowCustodyState: "pending" })),
        ];
        const attentionRuns = [attentiveRunId, ...fillerIds].map(id => ({
            id, accountId: ownerId, originKind: "direct", causeKind: null, state: "interrupted",
        }));

        const [eligible, attentive, holds] = await inReadSnapshot(async (tx) => {
            const continuation = await readWorkflowRunFrontierContinuationsInTx(tx, frontierRuns);
            const { attentionIds, holdIndex } = await readWorkflowRunAttentionIndexInTx(tx, attentionRuns, ownerId);
            return [continuation, attentionIds, holdIndex] as const;
        });

        expect(eligible.has(eligibleRunId)).toBe(true);
        expect(eligible.size).toBe(1);
        expect(attentive.has(attentiveRunId)).toBe(true);
        expect(attentive.size).toBe(1);
        expect(holds).toHaveLength(1);
        expect(holds[0]?.runId).toBe(attentiveRunId);
        expect(holds[0]?.lifecycle).toBe("waiting_for_review");
    });

    it("omits the redundant second groupBy in listWorkflowRunInvocations when lifecycles filter is omitted", async () => {
        const now = new Date();
        const runId = randomUUID();
        const rootId = randomUUID();
        await db.automationRun.create({
            data: {
                id: runId,
                accountId: ownerId,
                originKind: "direct",
                causeKind: null,
                state: "claimed",
                scheduledAt: now,
                dueAt: now,
                workflowCustodyState: "pending",
                workflowAcceptedSnapshotEnvelope: "{}",
            },
        });
        await db.workflowRunInvocation.createMany({
            data: [
                {
                    id: rootId,
                    runId,
                    sequence: 0n,
                    parentRecordId: null,
                    memberOrdinal: 0n,
                    attempt: 0n,
                    lifecycle: "running",
                    contentEnvelope: "{}",
                },
                {
                    id: randomUUID(),
                    runId,
                    sequence: 1n,
                    parentRecordId: rootId,
                    memberOrdinal: 0n,
                    attempt: 0n,
                    lifecycle: "completed",
                    contentEnvelope: "{}",
                },
                {
                    id: randomUUID(),
                    runId,
                    sequence: 2n,
                    parentRecordId: rootId,
                    memberOrdinal: 1n,
                    attempt: 0n,
                    lifecycle: "running",
                    contentEnvelope: "{}",
                },
                {
                    id: randomUUID(),
                    runId,
                    sequence: 3n,
                    parentRecordId: rootId,
                    memberOrdinal: 2n,
                    attempt: 0n,
                    lifecycle: "pending",
                    contentEnvelope: "{}",
                },
            ],
        });

        const captured = await captureSqlTelemetry(() =>
            listWorkflowRunInvocations({
                accountId: ownerId,
                runId,
                parentRecordId: rootId,
                limit: 10,
                pageByteLimit: 1_000_000,
            }),
        );

        expect(captured.result.invocations).toHaveLength(3);
        const invocationReads = countTableSql(
            captured.summary,
            "WorkflowRunInvocation",
            (fp) => fp.verb === "SELECT",
        );
        // Before fix: 3 SELECTs (slots groupBy + redundant overallNewest groupBy + newestRows findMany).
        // After fix: 2 SELECTs (slots groupBy + newestRows findMany).
        expect(invocationReads).toBeLessThanOrEqual(2);
    });
});
