import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as privacyKit from "privacy-kit";
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
} from "@happier-dev/protocol";
import {
    deriveArtifactStoredKindV1,
    PROMPT_DOC_ARTIFACT_KIND_V2,
    WORKFLOW_DEFINITION_ARTIFACT_KIND_V1,
} from "@happier-dev/protocol/artifacts/artifactKindV1";
import {
    sealWorkflowCheckpointStoredEnvelopeV1,
    sealWorkflowProgressStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1,
} from "@happier-dev/protocol/workflows";
import { db } from "@/storage/db";
import { inReadSnapshot } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import {
    automationAccountCurrentnessSelect,
    deriveAutomationAccountCurrentnessWitness,
} from "@/app/automations/automationAccountCurrentness";
import {
    readWorkflowRunKeyProjectionInTx,
    resolveWorkflowRunVisibilityScopesInTx,
} from "./workflowRunAccess";
import {
    admitWorkflowInvocations,
    listWorkflowRunInvocations,
    listWorkflowRuns,
    summarizeWorkflowRuns,
    transitionWorkflowRun,
} from "./workflowRunService";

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

describe("W12-J server Workflow SQL portable-bind and cost contracts (sqlite)", () => {
    let harness: LightSqliteHarness;
    let ownerId: string;
    let viewerId: string;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-wf-w12j-sql-",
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

    it("admits N=100 invocations in one batch on SQLite and batches transitionWorkflowRun invocation updates", async () => {
        const accountRow = await db.account.findUniqueOrThrow({
            where: { id: ownerId },
            select: automationAccountCurrentnessSelect,
        });
        const accountCurrentness = deriveAutomationAccountCurrentnessWitness(accountRow);
        expect(accountCurrentness).not.toBeNull();

        const machineId = randomUUID();
        await db.machine.create({
            data: {
                id: machineId,
                accountId: ownerId,
                installationId: randomUUID(),
                metadata: encodePlainMachineStoredContent({
                    host: "wf-w12j",
                    platform: "linux",
                    happyCliVersion: "test",
                    homeDir: "/home/test",
                    happyHomeDir: "/home/test/.happier",
                }),
                metadataVersion: 1,
                dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
            },
        });

        const runId = randomUUID();
        const rootId = randomUUID();
        const now = new Date();
        const initialCheckpoint = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
            mode: "plain",
            binding: { v: 1, purpose: "checkpoint", accountId: ownerId, runId },
            checkpoint: { kind: "happier.workflow-checkpoint.v1", rootRecordId: rootId, nextSequence: "1", frontier: { nextBlockOrdinal: 1, paused: false } },
        }));
        const rootEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: "plain",
            binding: {
                v: 1,
                purpose: "invocation_progress",
                accountId: ownerId,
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
            },
        }));

        await db.automationRun.create({
            data: {
                id: runId,
                accountId: ownerId,
                originKind: "direct",
                causeKind: null,
                state: "running",
                scheduledAt: now,
                dueAt: now,
                startedAt: now,
                claimedByMachineId: machineId,
                attempt: 1,
                revision: 1,
                workflowCustodyState: "pending",
                workflowAcceptedSnapshotEnvelope: "accepted",
                workflowCheckpointEnvelope: initialCheckpoint,
                assignments: { create: { machineId, priority: 0 } },
                workflowInvocations: {
                    create: {
                        id: rootId,
                        sequence: 0n,
                        parentRecordId: null,
                        memberOrdinal: 0n,
                        attempt: 0n,
                        lifecycle: "running",
                        contentEnvelope: rootEnvelope,
                    },
                },
            },
        });

        const invocationCount = 100;
        const invocations = Array.from({ length: invocationCount }, (_, index) => {
            const id = randomUUID();
            const sequence = BigInt(index + 1);
            const memberOrdinal = BigInt(index);
            const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                mode: "plain",
                binding: {
                    v: 1,
                    purpose: "invocation_progress",
                    accountId: ownerId,
                    runId,
                    recordId: id,
                    sequence: sequence.toString(),
                    parentRecordId: rootId,
                    memberOrdinal: memberOrdinal.toString(),
                    attempt: "0",
                },
                progress: {
                    kind: "happier.workflow-progress.v1",
                    invocationPath: { blockId: "fanout", scope: [] },
                    blockKind: "step",
                    attempt: "0",
                    logicalInvocationRecordId: id,
                },
            }));
            return {
                id,
                sequence,
                parentRecordId: rootId,
                memberOrdinal,
                lifecycle: "pending" as const,
                contentEnvelope,
            };
        });

        let maxCreateManyBatchSize = 0;
        let createManyCalls = 0;
        const stopAdmitObserve = observeSqliteRequests({
            before: (req) => {
                if (req.model === "WorkflowRunInvocation" && req.action === "createMany") {
                    const data = (req.args as { data?: unknown[] } | undefined)?.data;
                    if (Array.isArray(data)) {
                        createManyCalls += 1;
                        if (data.length > maxCreateManyBatchSize) maxCreateManyBatchSize = data.length;
                    }
                }
            },
        });
        const admitted = await admitWorkflowInvocations({
            accountId: ownerId,
            runId,
            machineId,
            parentAttempt: 1,
            expectedRevision: 1,
            checkpointEnvelope: initialCheckpoint,
            invocations,
            accountCurrentness: accountCurrentness!,
        }).finally(stopAdmitObserve);
        expect(admitted.disposition).toBe("created");
        expect(admitted.invocations).toHaveLength(invocationCount);
        expect(createManyCalls).toBe(2);
        expect(maxCreateManyBatchSize).toBeLessThanOrEqual(90);

        const transitionCaptured = await captureSqlTelemetry(() =>
            transitionWorkflowRun({
                accountId: ownerId,
                runId,
                machineId,
                parentAttempt: 1,
                expectedRevision: admitted.parentRevision,
                state: "cancelled",
                checkpointEnvelope: initialCheckpoint,
                invocationTransitions: invocations.slice(0, 12).map((inv) => ({
                    id: inv.id,
                    expectedLifecycle: "pending" as const,
                    lifecycle: "cancelled" as const,
                    expectedContentRevision: 0n,
                })),
                accountCurrentness: accountCurrentness!,
            }),
        );
        expect(transitionCaptured.result.state).toBe("cancelled");
        const invocationUpdates = countTableSql(
            transitionCaptured.summary,
            "WorkflowRunInvocation",
            (fp) => fp.verb === "UPDATE",
        );
        expect(invocationUpdates).toBe(1);
    });

    it("filters non-workflow ArtifactGrants and handles >=500 shared workflow artifacts without SQLite bind overflow", async () => {
        const team = await db.team.create({ data: { name: "W12-J Large Artifact Team" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: viewerId, role: "member" } });

        const promptKind = deriveArtifactStoredKindV1({ kind: PROMPT_DOC_ARTIFACT_KIND_V2 });
        const workflowKind = deriveArtifactStoredKindV1({ kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 });
        const headerBytes = new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 })));
        const bodyBytes = new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({})));
        const dekBytes = new Uint8Array(privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER));

        const nonWorkflowIds = Array.from({ length: 120 }, () => randomUUID());
        const workflowIds = Array.from({ length: 510 }, () => randomUUID());

        // Insert in chunks to stay under SQLite bind limits during fixture setup.
        const insertArtifacts = async (ids: readonly string[], kind: string) => {
            for (let i = 0; i < ids.length; i += 80) {
                const slice = ids.slice(i, i + 80);
                await db.artifact.createMany({
                    data: slice.map((id) => ({
                        id,
                        accountId: ownerId,
                        kind,
                        header: headerBytes,
                        body: bodyBytes,
                        dataEncryptionKey: dekBytes,
                    })),
                });
                await db.artifactGrant.createMany({
                    data: slice.map((artifactId) => ({
                        principalKind: "team",
                        artifactId,
                        teamId: team.id,
                        accessLevel: "view",
                        createdByAccountId: ownerId,
                    })),
                });
            }
        };

        await insertArtifacts(nonWorkflowIds, promptKind);
        await insertArtifacts(workflowIds, workflowKind);

        const targetWorkflowId = workflowIds[0]!;
        const machineId = randomUUID();
        await db.machine.create({
            data: {
                id: machineId,
                accountId: ownerId,
                installationId: randomUUID(),
                metadata: encodePlainMachineStoredContent({
                    host: "wf-w12j-artifacts",
                    platform: "linux",
                    happyCliVersion: "test",
                    homeDir: "/home/test",
                    happyHomeDir: "/home/test/.happier",
                }),
                metadataVersion: 1,
                dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
            },
        });
        const now = new Date();
        const runId = randomUUID();
        await db.automationRun.create({
            data: {
                id: runId,
                accountId: ownerId,
                originKind: "direct",
                causeKind: null,
                sourceArtifactId: targetWorkflowId,
                visibleTeamId: team.id,
                state: "succeeded",
                scheduledAt: now,
                dueAt: now,
                startedAt: now,
                finishedAt: now,
                workflowCustodyState: "settled",
                workflowAcceptedSnapshotEnvelope: "accepted",
                assignments: { create: { machineId, priority: 0 } },
            },
        });

        const scopes = await inReadSnapshot((tx) =>
            resolveWorkflowRunVisibilityScopesInTx(tx, { actorAccountId: viewerId }),
        );
        const scopeIds = new Set(scopes.map((s) => s.sourceArtifactId));
        expect(scopeIds.has(targetWorkflowId)).toBe(true);
        expect(scopeIds.has(nonWorkflowIds[0]!)).toBe(false);
        expect(scopes.length).toBe(workflowIds.length);

        const summaries = await summarizeWorkflowRuns({
            accountId: viewerId,
            sourceArtifactIds: [targetWorkflowId],
            recent: 5,
            pageByteLimit: 64_000,
        });
        expect(summaries.summaries).toHaveLength(1);
        expect(summaries.summaries[0]?.lastRun?.runId).toBe(runId);

        const ownRunId = randomUUID();
        const privateRunId = randomUUID();
        const runFacts = { originKind: "direct", causeKind: null, state: "succeeded", scheduledAt: now, dueAt: now,
            startedAt: now, finishedAt: now, sourceArtifactId: targetWorkflowId, workflowCustodyState: "settled",
            workflowAcceptedSnapshotEnvelope: "accepted" } as const;
        await db.automationRun.create({ data: {
            ...runFacts, id: privateRunId, accountId: ownerId, createdAt: new Date(now.getTime() + 2_000),
            assignments: { create: { machineId, priority: 0 } },
        } });
        await db.automationRun.create({ data: {
            ...runFacts, id: ownRunId, accountId: viewerId, createdAt: new Date(0), visibleTeamId: team.id,
            assignments: { create: { machineId, priority: 0 } },
        } });
        const automation = await db.automation.create({ data: {
            accountId: ownerId, name: "Run summary", templateCiphertext: "{}", templateVersion: 1,
        } });
        const automationRunId = randomUUID();
        await db.automationRun.create({ data: {
            ...runFacts, id: automationRunId, accountId: ownerId, visibleTeamId: team.id,
            originKind: "automation", causeKind: "manual", automationId: automation.id, state: "failed",
            causeOccurredAt: now, createdAt: new Date(now.getTime() + 1_000),
            assignments: { create: { machineId, priority: 0 } },
        } });
        const grantReads: string[][] = [];
        const authorityReads: string[] = [];
        const stop = observeSqliteRequests({
            before: request => {
                if (request.model && ["TeamMembership", "Artifact", "ArtifactGrant"].includes(request.model)
                    && request.action.startsWith("find")) authorityReads.push(request.model);
            },
            after: (request, result) => {
                if (request.model === "ArtifactGrant" && request.action === "findMany" && Array.isArray(result)) {
                    grantReads.push(result.flatMap(row => typeof row.artifactId === "string" ? [row.artifactId] : []));
                }
            },
        });
        try {
            const query = { accountId: viewerId, projection: "membership", states: ["succeeded"], limit: 1, pageByteLimit: 64_000 } as const;
            const own = await listWorkflowRuns({ ...query, sourceArtifactId: targetWorkflowId, starter: "current_account" });
            expect(own.runs.map(run => run.id)).toEqual([ownRunId]);
            const full = await listWorkflowRuns({ ...query, projection: undefined, sourceArtifactId: targetWorkflowId, starter: "current_account" });
            expect(full.keyCensusByRunId[ownRunId]?.access).toBe("owner");
            const ownerAuthorityReads = authorityReads.splice(0);
            grantReads.length = 0;
            const first = await listWorkflowRuns(query);
            expect(first.runs.map(run => run.id)).toEqual([runId]);
            expect(first.nextCursor).toBeDefined();
            const queriedGrantSources = [...new Set(grantReads.flat())];
            const next = await listWorkflowRuns({ ...query, cursor: first.nextCursor });
            expect(next.runs.map(run => run.id)).toEqual([ownRunId]);
            grantReads.length = 0;
            const mixedSummary = await summarizeWorkflowRuns({
                accountId: viewerId, sourceArtifactIds: [targetWorkflowId], recent: 1,
                automationIds: [automation.id], pageByteLimit: 64_000,
            });
            expect(mixedSummary.summaries[0]?.recent[0]?.runId).toBe(automationRunId);
            expect(mixedSummary.automationSummaries[0]?.lastRun?.id).toBe(automationRunId);
            const summaryGrantSources = [...new Set(grantReads.flat())];
            await db.teamMembership.updateMany({ where: { accountId: viewerId, teamId: team.id }, data: { status: "suspended" } });
            const revoked = await listWorkflowRuns(query);
            expect(revoked.runs.map(run => run.id)).toEqual([ownRunId]);
            expect({ ownerAuthorityReads, queriedGrantSources, summaryGrantSources }).toEqual({
                ownerAuthorityReads: [], queriedGrantSources: [targetWorkflowId], summaryGrantSources: [targetWorkflowId],
            });
        } finally {
            stop();
        }
    });

    it("resolves key projection for >=150 (and >999) team members on SQLite without bind overflow", async () => {
        const team = await db.team.create({ data: { name: "W12-J Large Member Team" } });
        const memberIds = Array.from({ length: 1_005 }, () => randomUUID());
        for (let i = 0; i < memberIds.length; i += 200) {
            const slice = memberIds.slice(i, i + 200);
            await db.account.createMany({
                data: slice.map((id) => ({ id, encryptionMode: "plain" })),
            });
            await db.teamMembership.createMany({
                data: slice.map((accountId) => ({ teamId: team.id, accountId, role: "member" })),
            });
        }

        const artifactId = randomUUID();
        await db.artifact.create({
            data: {
                id: artifactId,
                accountId: ownerId,
                kind: deriveArtifactStoredKindV1({ kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 }),
                header: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 }))),
                body: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({}))),
                dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)),
            },
        });
        await db.artifactGrant.create({
            data: {
                principalKind: "team",
                artifactId,
                teamId: team.id,
                accessLevel: "view",
                createdByAccountId: ownerId,
            },
        });

        const runId = randomUUID();
        const now = new Date();
        await db.automationRun.create({
            data: {
                id: runId,
                accountId: ownerId,
                originKind: "direct",
                causeKind: null,
                sourceArtifactId: artifactId,
                visibleTeamId: team.id,
                state: "running",
                scheduledAt: now,
                dueAt: now,
                workflowCustodyState: "pending",
                workflowAcceptedSnapshotEnvelope: "accepted",
            },
        });

        const census = await inReadSnapshot((tx) =>
            readWorkflowRunKeyProjectionInTx(tx, { actorAccountId: memberIds[0]!, runId }),
        );
        expect(census.recipients.length).toBe(memberIds.length + 1);
    });

    it("skips reading contentEnvelope blobs for unchanged revisions when knownProgressRevisions is provided", async () => {
        const runId = randomUUID();
        const now = new Date();
        await db.automationRun.create({
            data: {
                id: runId,
                accountId: ownerId,
                originKind: "direct",
                causeKind: null,
                state: "running",
                scheduledAt: now,
                dueAt: now,
                workflowCustodyState: "pending",
                workflowAcceptedSnapshotEnvelope: "accepted",
            },
        });

        const recordIds: string[] = [];
        for (let seq = 0; seq < 10; seq += 1) {
            const id = randomUUID();
            recordIds.push(id);
            const parentRecordId = seq === 0 ? null : recordIds[0]!;
            const memberOrdinal = seq === 0 ? 0 : seq - 1;
            const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                mode: "plain",
                binding: {
                    v: 1,
                    purpose: "invocation_progress",
                    accountId: ownerId,
                    runId,
                    recordId: id,
                    sequence: String(seq),
                    parentRecordId,
                    memberOrdinal: String(memberOrdinal),
                    attempt: "0",
                },
                progress: {
                    kind: "happier.workflow-progress.v1",
                    invocationPath: { blockId: seq === 0 ? "$root" : `step_${seq}`, scope: [] },
                    blockKind: seq === 0 ? "root" : "step",
                    attempt: "0",
                    logicalInvocationRecordId: id,
                },
            }));
            await db.workflowRunInvocation.create({
                data: {
                    id,
                    runId,
                    sequence: BigInt(seq),
                    parentRecordId,
                    memberOrdinal: BigInt(memberOrdinal),
                    attempt: 0n,
                    contentRevision: 0n,
                    lifecycle: "completed",
                    contentEnvelope,
                },
            });
        }

        const allKnown = Object.fromEntries(recordIds.map((id) => [id, "0"]));
        let envelopeSelectCallsAllKnown = 0;
        const stopAllKnown = observeSqliteRequests({
            before: (req) => {
                if (req.model === "WorkflowRunInvocation" && req.action === "findMany") {
                    const select = (req.args as { select?: { contentEnvelope?: boolean } } | undefined)?.select;
                    if (select?.contentEnvelope === true) envelopeSelectCallsAllKnown += 1;
                }
            },
        });
        const allKnownResult = await listWorkflowRunInvocations({
            accountId: ownerId,
            runId,
            progressEnvelopes: true,
            knownProgressRevisions: allKnown,
            pageByteLimit: 64_000,
        }).finally(stopAllKnown);
        expect(allKnownResult.invocations).toHaveLength(10);
        expect(allKnownResult.progressEnvelopesByInvocationId).toEqual({});
        expect(envelopeSelectCallsAllKnown).toBe(0);

        const partialKnown = Object.fromEntries(recordIds.slice(0, 9).map((id) => [id, "0"]));
        let envelopeRowsFetchedPartial = 0;
        const stopPartial = observeSqliteRequests({
            after: (req, res) => {
                if (req.model === "WorkflowRunInvocation" && req.action === "findMany") {
                    const select = (req.args as { select?: { contentEnvelope?: boolean } } | undefined)?.select;
                    if (select?.contentEnvelope === true && Array.isArray(res)) {
                        envelopeRowsFetchedPartial += res.length;
                    }
                }
            },
        });
        const partialResult = await listWorkflowRunInvocations({
            accountId: ownerId,
            runId,
            progressEnvelopes: true,
            knownProgressRevisions: partialKnown,
            pageByteLimit: 64_000,
        }).finally(stopPartial);
        expect(partialResult.invocations).toHaveLength(10);
        expect(Object.keys(partialResult.progressEnvelopesByInvocationId ?? {})).toEqual([recordIds[9]]);
        expect(envelopeRowsFetchedPartial).toBe(1);
    });

    it("retains team-shared legacy coarse kind 'other' Workflow Artifacts in resolveWorkflowRunVisibilityScopesInTx", async () => {
        const team = await db.team.create({ data: { name: "W12-J Legacy Coarse Kind Team" } });
        const legacyViewer = await db.account.create({ data: { encryptionMode: "plain" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: legacyViewer.id, role: "member" } });

        const legacyWorkflowId = randomUUID();
        await db.artifact.create({
            data: {
                id: legacyWorkflowId,
                accountId: ownerId,
                kind: "other",
                header: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 }))),
                body: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({}))),
                dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)),
            },
        });
        await db.artifactGrant.create({
            data: {
                principalKind: "team",
                artifactId: legacyWorkflowId,
                teamId: team.id,
                accessLevel: "view",
                createdByAccountId: ownerId,
            },
        });

        const scopes = await inReadSnapshot((tx) =>
            resolveWorkflowRunVisibilityScopesInTx(tx, { actorAccountId: legacyViewer.id }),
        );
        expect(scopes).toEqual([{ sourceArtifactId: legacyWorkflowId, visibleTeamIds: [team.id] }]);
    });

    it("handles >=986 live teams with sourceArtifactIds in resolveWorkflowRunVisibilityScopesInTx without bind overflow", async () => {
        const heavyViewer = await db.account.create({ data: { encryptionMode: "plain" } });
        const workflowId = randomUUID();
        await db.artifact.create({
            data: {
                id: workflowId,
                accountId: ownerId,
                kind: deriveArtifactStoredKindV1({ kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 }),
                header: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 }))),
                body: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({}))),
                dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)),
            },
        });

        const teamIds = Array.from({ length: 990 }, () => randomUUID());
        for (let i = 0; i < teamIds.length; i += 100) {
            const slice = teamIds.slice(i, i + 100);
            await db.team.createMany({
                data: slice.map((id, idx) => ({ id, name: `W12-J Heavy Team ${i + idx}` })),
            });
            await db.teamMembership.createMany({
                data: slice.map((teamId) => ({ teamId, accountId: heavyViewer.id, role: "member" })),
            });
            await db.artifactGrant.createMany({
                data: slice.map((teamId) => ({
                    principalKind: "team",
                    artifactId: workflowId,
                    teamId,
                    accessLevel: "view",
                    createdByAccountId: ownerId,
                })),
            });
        }

        const scopes = await inReadSnapshot((tx) =>
            resolveWorkflowRunVisibilityScopesInTx(tx, {
                actorAccountId: heavyViewer.id,
                sourceArtifactIds: [workflowId],
            }),
        );
        expect(scopes).toHaveLength(1);
        expect(scopes[0]?.sourceArtifactId).toBe(workflowId);
        expect(scopes[0]?.visibleTeamIds).toHaveLength(teamIds.length);
    });
});
