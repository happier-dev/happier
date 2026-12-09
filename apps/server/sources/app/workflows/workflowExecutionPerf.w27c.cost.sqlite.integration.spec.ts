import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as privacyKit from "privacy-kit";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from "@happier-dev/protocol";
import * as workflowStoredContentV1 from "@happier-dev/protocol/workflows/workflowStoredContentV1";
import { db } from "@/storage/db";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import {
    readWorkflowRunKeyProjectionsInTx,
    readWorkflowRunWithKeyProjectionInTx,
} from "./workflowRunAccess";
import { publishWorkflowRunMachineWakeInTx } from "./workflowRunMachineRouting";
import { assertWorkflowStoredEnvelopeOuterForMode, WorkflowStoredContentError } from "./runs/storedContent";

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

describe("W27-C server workflow execution SQL & validation cost contracts (sqlite)", () => {
    let harness: LightSqliteHarness;
    let ownerId: string;
    let teamMemberId: string;
    let teamId: string;
    let sharedArtifactId: string;
    let machineId: string;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-wf-w27c-sql-",
            initAuth: false,
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const member = await db.account.create({ data: { encryptionMode: "plain" } });
        ownerId = owner.id;
        teamMemberId = member.id;

        const team = await db.team.create({
            data: {
                id: randomUUID(),
                name: "W27-C Team",
            },
        });
        teamId = team.id;
        await db.teamMembership.create({ data: { teamId, accountId: ownerId, role: "owner" } });
        await db.teamMembership.create({ data: { teamId, accountId: teamMemberId, role: "member" } });

        sharedArtifactId = randomUUID();
        await db.artifact.create({
            data: {
                id: sharedArtifactId,
                accountId: ownerId,
                header: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: "workflow-definition.v1" }))),
                body: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({}))),
                dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)),
                grants: {
                    create: {
                        principalKind: "team",
                        teamId,
                        accessLevel: "view",
                        createdByAccountId: ownerId,
                    },
                },
            },
        });

        machineId = randomUUID();
        await db.machine.create({
            data: {
                id: machineId,
                accountId: ownerId,
                installationId: randomUUID(),
                metadata: "{}",
                metadataVersion: 1,
                active: true,
            },
        });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    it("issues 0 WorkflowRunDataKeyEnvelope SQL queries for plain-mode runs in batch key projection", async () => {
        const now = new Date();
        const runIds: string[] = [];
        for (let i = 0; i < 10; i += 1) {
            const id = randomUUID();
            runIds.push(id);
            await db.automationRun.create({
                data: {
                    id,
                    accountId: ownerId,
                    originKind: "direct",
                    causeKind: null,
                    state: "running",
                    scheduledAt: now,
                    dueAt: now,
                    workflowCustodyState: "pending",
                    workflowAcceptedSnapshotEnvelope: "{}",
                },
            });
        }

        const captured = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) => readWorkflowRunKeyProjectionsInTx(tx, { actorAccountId: ownerId, runIds })),
        );

        expect(captured.result.size).toBe(10);
        for (const id of runIds) {
            expect(captured.result.get(id)?.encryptionMode).toBe("plain");
        }
        const envelopeReads = countTableSql(captured.summary, "WorkflowRunDataKeyEnvelope");
        expect(envelopeReads).toBe(0);
    });

    it("avoids duplicate ArtifactGrant query when a Team member reads a Team-shared Run with key projection", async () => {
        const now = new Date();
        const runId = randomUUID();
        await db.automationRun.create({
            data: {
                id: runId,
                accountId: ownerId,
                originKind: "direct",
                causeKind: null,
                state: "running",
                scheduledAt: now,
                dueAt: now,
                sourceArtifactId: sharedArtifactId,
                visibleTeamId: teamId,
                workflowCustodyState: "pending",
                workflowAcceptedSnapshotEnvelope: "{}",
            },
        });

        const captured = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) =>
                readWorkflowRunWithKeyProjectionInTx(tx, { actorAccountId: teamMemberId, runId }, { id: true }),
            ),
        );

        expect(captured.result.run.id).toBe(runId);
        expect(captured.result.keyCensus.recipients.map((r) => r.recipientAccountId)).toEqual([ownerId, teamMemberId].sort());
        // Single-run Team read checks grant at access admission, artifact access, and audience resolution;
        // audienceFromFactsInTx must NOT re-issue readGrantedTeamIdsInTx after accessFromFactsInTx already verified it.
        const grantSelects = countTableSql(captured.summary, "ArtifactGrant", (fp) => fp.verb === "SELECT");
        expect(grantSelects).toBeLessThanOrEqual(3);
    });

    it("resolves assigned Machine wake targets in 1 dialect-neutral JOIN query instead of 2 sequential queries", async () => {
        const now = new Date();
        const runId = randomUUID();
        await db.automationRun.create({
            data: {
                id: runId,
                accountId: ownerId,
                originKind: "direct",
                causeKind: null,
                state: "queued",
                scheduledAt: now,
                dueAt: now,
                workflowCustodyState: "pending",
                workflowAcceptedSnapshotEnvelope: "{}",
                assignments: {
                    create: {
                        machineId,
                        priority: 0,
                    },
                },
            },
        });

        const captured = await captureSqlTelemetry(() =>
            inTx(async (tx) => {
                await publishWorkflowRunMachineWakeInTx(tx, {
                    accountId: ownerId,
                    run: {
                        id: runId,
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

        const selectCount = (captured.summary?.sqlFingerprints ?? [])
            .filter((fp) => fp.verb === "SELECT")
            .reduce((total, fp) => total + fp.count, 0);
        expect(selectCount).toBe(1);
    });

    it("validates an identical immutable workflow stored envelope once across 30 repeated step reads and fails closed on any tamper or binding mismatch", () => {
        const binding = {
            v: 1 as const,
            purpose: "checkpoint" as const,
            accountId: ownerId,
            runId: randomUUID(),
        };
        const validEnvelope = workflowStoredContentV1.serializeWorkflowStoredContentEnvelopeV1(
            workflowStoredContentV1.sealWorkflowCheckpointStoredEnvelopeV1({
                mode: "plain",
                binding,
                checkpoint: {
                    kind: "happier.workflow-checkpoint.v1",
                    rootRecordId: "root-rec-1",
                    nextSequence: "1",
                    frontier: { nextBlockOrdinal: 0, paused: false },
                },
            }),
        );

        const validateSpy = vi.spyOn(workflowStoredContentV1, "validateWorkflowStoredEnvelopeOuterForModeV1");
        try {
            for (let i = 0; i < 30; i += 1) {
                assertWorkflowStoredEnvelopeOuterForMode({ raw: validEnvelope, mode: "plain", binding });
            }
            expect(validateSpy).toHaveBeenCalledTimes(1);

            // Tampered binding or mode must ALWAYS fail closed (never hit cache).
            expect(() =>
                assertWorkflowStoredEnvelopeOuterForMode({
                    raw: validEnvelope,
                    mode: "e2ee",
                    binding,
                }),
            ).toThrow(WorkflowStoredContentError);
            expect(() =>
                assertWorkflowStoredEnvelopeOuterForMode({
                    raw: validEnvelope,
                    mode: "plain",
                    binding: { ...binding, runId: randomUUID() },
                }),
            ).toThrow(WorkflowStoredContentError);
            expect(() =>
                assertWorkflowStoredEnvelopeOuterForMode({
                    raw: validEnvelope.replace("root-rec-1", "root-rec-2"),
                    mode: "plain",
                    binding,
                }),
            ).not.toThrow();
            expect(() =>
                assertWorkflowStoredEnvelopeOuterForMode({
                    raw: "{not-json",
                    mode: "plain",
                    binding,
                }),
            ).toThrow(WorkflowStoredContentError);
        } finally {
            validateSpy.mockRestore();
        }
    });
});
