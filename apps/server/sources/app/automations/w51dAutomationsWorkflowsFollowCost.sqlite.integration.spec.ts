import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as privacyKit from "privacy-kit";
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    AutomationRunCauseSchema,
    encodePlainArtifactStoredContent,
} from "@happier-dev/protocol";
import { AutomationRunLifecycleOccurrenceEvidenceV1Schema } from "@happier-dev/protocol/automations/automationRunLifecycle";
import { serializeFollowPolicyV1 } from "@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1";
import { db } from "@/storage/db";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import {
    createWorkflowRunKeyProjectionReader,
    readWorkflowRunKeyProjectionsInTx,
} from "@/app/workflows/workflowRunAccess";
import { getWorkflowPublicationAudienceInTx } from "@/app/workflows/workflowPublicationAudience";
import {
    getSessionManagerOptions,
    removeUnsafeSessionManagerEdgesForAccessChangeInTx,
} from "@/app/session/follow/sessionManagerService";
import {
    removeAccountSessionFollowsOnAccessLossInTx,
    replaceAccountSessionVoiceInclusions,
} from "@/app/session/follow/accountFollowService";
import { sourceKeyForSessionFollowSourceV1 } from "@/app/session/follow/sessionFollowSourceIdentity";
import {
    decodeAutomationRunCause,
    encodeAutomationRunCause,
} from "./automationRunCauseCodec";
import {
    admitWorkflowRunLifecycleAutomationRunsTx,
} from "./automationRunLifecycleAdmission";

const authentication = createPresentUserSessionAccessAuthentication({ env: {} });

function countTableSql(
    summary: Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"],
    tableName: string,
    verb?: string,
): number {
    const normalized = tableName.toLowerCase();
    return (summary?.sqlFingerprints ?? [])
        .filter((fp) => (fp.table ?? "").toLowerCase() === normalized && (verb === undefined || fp.verb === verb))
        .reduce((total, fp) => total + fp.count, 0);
}

function sha256OccurrenceKey(seed: string): string {
    return createHash("sha256").update(seed).digest("base64url");
}

describe("W51-D Automations, Workflows & Follow SQL/Zod cost contracts (SQLite)", () => {
    let harness: LightSqliteHarness;
    let ownerId: string;
    let viewerId: string;
    let outsiderId: string;
    let teamId: string;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w51d-cost-",
            initAuth: false,
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            },
        });
        const [owner, viewer, outsider] = await Promise.all([
            db.account.create({ data: { encryptionMode: "plain" } }),
            db.account.create({ data: { encryptionMode: "plain" } }),
            db.account.create({ data: { encryptionMode: "plain" } }),
        ]);
        ownerId = owner.id;
        viewerId = viewer.id;
        outsiderId = outsider.id;
        const team = await db.team.create({
            data: {
                name: "W51-D Team",
                memberships: {
                    create: [
                        { accountId: ownerId, role: "owner", status: "active" },
                        { accountId: viewerId, role: "member", status: "active" },
                    ],
                },
            },
        });
        teamId = team.id;
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    it("batches access + audience resolution in createWorkflowRunKeyProjectionReader & getWorkflowPublicationAudienceInTx across 12 distinct Workflows and chunks >1000 runIds", async () => {
        const count = 12;
        const runIds: string[] = [];
        const rows: Array<{
            id: string;
            accountId: string;
            workflowCustodyState: "pending";
            sourceArtifactId: string;
            visibleTeamId: string;
            detachedOwnerCurrentness: null;
        }> = [];
        const now = new Date();

        for (let i = 0; i < count; i += 1) {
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
                            principalKind: "team",
                            teamId,
                            accessLevel: "view",
                            createdByAccountId: ownerId,
                        },
                    },
                },
            });
            const runId = randomUUID();
            await db.automationRun.create({
                data: {
                    id: runId,
                    accountId: ownerId,
                    originKind: "direct",
                    causeKind: null,
                    state: "succeeded",
                    scheduledAt: now,
                    dueAt: now,
                    workflowCustodyState: "pending",
                    workflowAcceptedSnapshotEnvelope: "{}",
                    sourceArtifactId: artifactId,
                    visibleTeamId: teamId,
                },
            });
            runIds.push(runId);
            rows.push({
                id: runId,
                accountId: ownerId,
                workflowCustodyState: "pending",
                sourceArtifactId: artifactId,
                visibleTeamId: teamId,
                detachedOwnerCurrentness: null,
            });
        }

        // 1. Foreign viewer key projection across 12 distinct Workflow Definitions
        const viewerCaptured = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) => createWorkflowRunKeyProjectionReader(viewerId)(tx, rows)),
        );
        expect(viewerCaptured.result.size).toBe(count);
        for (const runId of runIds) {
            const census = viewerCaptured.result.get(runId);
            expect(census?.access).toBe("view");
            expect(census?.recipients.map((r) => r.recipientAccountId).sort()).toEqual([ownerId, viewerId].sort());
        }
        const viewerGrantReads = countTableSql(viewerCaptured.summary, "ArtifactGrant", "SELECT");
        const viewerMembershipReads = countTableSql(viewerCaptured.summary, "TeamMembership", "SELECT");
        console.log(`[W51-D METRIC] createWorkflowRunKeyProjectionReader(viewer, 12 workflows) ArtifactGrant=${viewerGrantReads} TeamMembership=${viewerMembershipReads}`);

        // 2. Owner key projection across 12 distinct Workflow Definitions
        const ownerCaptured = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) => createWorkflowRunKeyProjectionReader(ownerId)(tx, rows)),
        );
        expect(ownerCaptured.result.size).toBe(count);
        const ownerGrantReads = countTableSql(ownerCaptured.summary, "ArtifactGrant", "SELECT");
        const ownerMembershipReads = countTableSql(ownerCaptured.summary, "TeamMembership", "SELECT");
        console.log(`[W51-D METRIC] createWorkflowRunKeyProjectionReader(owner, 12 workflows) ArtifactGrant=${ownerGrantReads} TeamMembership=${ownerMembershipReads}`);

        // 3. getWorkflowPublicationAudienceInTx across 12 distinct custody Run authorities
        const audienceCaptured = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) => getWorkflowPublicationAudienceInTx(tx, {
                accountId: ownerId,
                runIds,
                includeWatchers: false,
                includeFollowDestinations: false,
                includeManagedWakes: false,
                includeLegacyPendingInputSessions: false,
            })),
        );
        expect(audienceCaptured.result.accountIds).toContain(ownerId);
        expect(audienceCaptured.result.accountIds).toContain(viewerId);
        expect(audienceCaptured.result.runRecipientsByAuthority?.size).toBe(count);
        const audGrantReads = countTableSql(audienceCaptured.summary, "ArtifactGrant", "SELECT");
        const audMembershipReads = countTableSql(audienceCaptured.summary, "TeamMembership", "SELECT");
        console.log(`[W51-D METRIC] getWorkflowPublicationAudienceInTx(12 custody runs) ArtifactGrant=${audGrantReads} TeamMembership=${audMembershipReads}`);

        expect(viewerGrantReads).toBeLessThanOrEqual(4);
        expect(viewerMembershipReads).toBeLessThanOrEqual(4);
        expect(ownerGrantReads).toBeLessThanOrEqual(3);
        expect(ownerMembershipReads).toBeLessThanOrEqual(3);
        expect(audGrantReads).toBeLessThanOrEqual(3);
        expect(audMembershipReads).toBeLessThanOrEqual(3);

        // 4. readWorkflowRunKeyProjectionsInTx must chunk >1000 runIds without bind-limit errors
        const manyRunIds = Array.from({ length: 1_050 }, (_, idx) => `w51d-missing-run-${idx}`);
        await expect(
            inReadSnapshot((tx) => readWorkflowRunKeyProjectionsInTx(tx, { actorAccountId: ownerId, runIds: manyRunIds })),
        ).rejects.toThrow("run_not_found");
    });

    it("batches pair checks in removeUnsafeSessionManagerEdgesForAccessChangeInTx and chunks >1000 candidates in readManagerCyclesInTx", async () => {
        const managerSession = await db.session.create({
            data: { accountId: ownerId, tag: `w51d-mgr-${randomUUID()}`, metadata: "{}" },
        });
        const workerCount = 12;
        const policyJson = serializeFollowPolicyV1({ preset: "important" });
        for (let i = 0; i < workerCount; i += 1) {
            // Owned by outsiderId without grant to ownerId -> unsafe pair on access check!
            const worker = await db.session.create({
                data: { accountId: outsiderId, tag: `w51d-wrk-${i}-${randomUUID()}`, metadata: "{}" },
            });
            await db.sessionFollowEdge.create({
                data: {
                    sourceKey: sourceKeyForSessionFollowSourceV1({ kind: "session", sessionId: worker.id }),
                    sourceSessionId: worker.id,
                    managerSourceSessionId: worker.id,
                    destinationSessionId: managerSession.id,
                    relation: "manager",
                    policyJson,
                },
            });
        }

        const captured = await captureSqlTelemetry(() =>
            inTx((tx) => removeUnsafeSessionManagerEdgesForAccessChangeInTx(tx, { sessionId: managerSession.id })),
        );
        expect(captured.result).toBe(workerCount);
        const sessionSelects = countTableSql(captured.summary, "Session", "SELECT");
        console.log(`[W51-D METRIC] removeUnsafeSessionManagerEdgesForAccessChangeInTx(12 edges) Session SELECTs=${sessionSelects} totalSql=${captured.summary?.sqlCount}`);
        expect(sessionSelects).toBeLessThanOrEqual(5);

        // >1000 candidateSessionIds in getSessionManagerOptions must not hit SQLite bind overflow
        const manyCandidates = Array.from({ length: 1_050 }, (_, idx) => `w51d-cand-sess-${idx}`);
        const opts = await getSessionManagerOptions({
            accountId: ownerId,
            sessionId: managerSession.id,
            candidateSessionIds: manyCandidates,
            authentication,
        });
        expect(opts.candidates.length).toBe(1_050);
    });

    it("short-circuits empty + chunks >1000 accountIds in removeAccountSessionFollowsOnAccessLossInTx and batches updateMany in replaceAccountSessionVoiceInclusions", async () => {
        const targetSession = await db.session.create({
            data: { accountId: ownerId, tag: `w51d-tgt-${randomUUID()}`, metadata: "{}" },
        });

        // Empty accountIds -> 0 SQL statements
        const emptyCaptured = await captureSqlTelemetry(() =>
            inTx((tx) => removeAccountSessionFollowsOnAccessLossInTx(tx, { sessionId: targetSession.id, accountIds: [] })),
        );
        expect(emptyCaptured.result).toBe(0);
        const emptyFollowSql = countTableSql(emptyCaptured.summary, "AccountSessionFollow");
        console.log(`[W51-D METRIC] removeAccountSessionFollowsOnAccessLossInTx(empty) AccountSessionFollow SQL=${emptyFollowSql}`);

        // 12 existing AccountSessionFollow rows with identical policy -> enable & disable voice via batched updateMany
        const voiceSessions: string[] = [];
        const basePolicy = serializeFollowPolicyV1({ preset: "important" });
        for (let i = 0; i < 12; i += 1) {
            const s = await db.session.create({ data: { accountId: ownerId, tag: `w51d-voice-${i}-${randomUUID()}`, metadata: "{}" } });
            voiceSessions.push(s.id);
            await db.accountSessionFollow.create({
                data: {
                    accountId: ownerId,
                    sessionId: s.id,
                    following: true,
                    hasPersistentFollow: true,
                    includeInVoice: false,
                    followPolicy: basePolicy,
                },
            });
        }

        const enableCaptured = await captureSqlTelemetry(() =>
            replaceAccountSessionVoiceInclusions({
                accountId: ownerId,
                sessionIds: voiceSessions,
                authentication,
            }),
        );
        expect(enableCaptured.result.ok).toBe(true);
        const enableUpdates = countTableSql(enableCaptured.summary, "AccountSessionFollow", "UPDATE");
        console.log(`[W51-D METRIC] replaceAccountSessionVoiceInclusions(enable 12) AccountSessionFollow UPDATEs=${enableUpdates}`);

        const disableCaptured = await captureSqlTelemetry(() =>
            replaceAccountSessionVoiceInclusions({
                accountId: ownerId,
                sessionIds: [],
                authentication,
            }),
        );
        expect(disableCaptured.result.ok).toBe(true);
        const disableUpdates = countTableSql(disableCaptured.summary, "AccountSessionFollow", "UPDATE");
        console.log(`[W51-D METRIC] replaceAccountSessionVoiceInclusions(disable 12) AccountSessionFollow UPDATEs=${disableUpdates}`);

        expect(emptyFollowSql).toBe(0);
        expect(enableUpdates).toBeLessThanOrEqual(2);
        expect(disableUpdates).toBeLessThanOrEqual(2);

        // >1000 accountIds -> must chunk without P2029 bind limit
        const manyAccountIds = Array.from({ length: 1_050 }, (_, idx) => `w51d-acc-${idx}`);
        const chunkedCount = await inTx((tx) =>
            removeAccountSessionFollowsOnAccessLossInTx(tx, { sessionId: targetSession.id, accountIds: manyAccountIds }),
        );
        expect(chunkedCount).toBe(0);
    });

    it("fast-paths canonical automationRunCauseCodec decode/encode with 0 Zod union scans while remaining fail-closed", () => {
        const triggerId = randomUUID();
        const selectorId = randomUUID();
        const occKey = sha256OccurrenceKey("w51d-occ");
        const samples = [
            { kind: "manual" as const, invokedAt: 1_700_000_000_000 },
            { kind: "conversation" as const, triggerId, occurrenceKey: occKey, occurredAt: 1_700_000_000_000 },
            {
                kind: "trigger" as const,
                triggerKind: "schedule" as const,
                triggerId,
                triggerRevision: 3,
                occurrenceKey: occKey,
                occurredAt: 1_700_000_000_000,
                evidence: { scheduledFor: 1_700_000_000_000 },
            },
            {
                kind: "trigger" as const,
                triggerKind: "pluginEvent" as const,
                triggerId,
                triggerRevision: 1,
                occurrenceKey: occKey,
                occurredAt: 1_700_000_000_000,
                evidence: {
                    eventRef: { pluginId: "happier.channel.slack", localId: "message-received" },
                    sourceSelectorId: selectorId,
                },
            },
            {
                kind: "trigger" as const,
                triggerKind: "sessionLifecycle" as const,
                triggerId,
                triggerRevision: 2,
                occurrenceKey: occKey,
                occurredAt: 1_700_000_000_000,
                evidence: {
                    event: "parentTurnCompleted" as const,
                    sourceSessionId: "sess-1",
                    sourceTurnId: "turn-1",
                    policy: { kind: "everyMatch" as const },
                },
            },
            {
                kind: "trigger" as const,
                triggerKind: "runLifecycle" as const,
                triggerId,
                triggerRevision: 4,
                occurrenceKey: occKey,
                occurredAt: 1_700_000_000_000,
                evidence: {
                    source: { kind: "workflow_run" as const, runId: "run-parent-1" },
                    condition: "terminal" as const,
                    sourceRevision: 9,
                },
            },
        ];

        const parseSpy = vi.spyOn(AutomationRunCauseSchema, "parse");
        try {
            for (const sample of samples) {
                const encoded = encodeAutomationRunCause(sample as never);
                const decoded = decodeAutomationRunCause({
                    ...encoded,
                    originKind: "automation",
                    createdAt: new Date(0),
                } as never);
                expect(decoded).toEqual(sample);
            }
            console.log(`[W51-D METRIC] automationRunCauseCodec(6 arms encode+decode) AutomationRunCauseSchema.parse calls=${parseSpy.mock.calls.length}`);
            expect(parseSpy).toHaveBeenCalledTimes(0);

            // Fail-closed parity checks: invalid base64url trailing pad bit (ends with 'B' instead of [AEIMQUYcgkosw048])
            const badPadKey = `${occKey.slice(0, 42)}B`;
            expect(() => encodeAutomationRunCause({
                kind: "conversation",
                occurrenceKey: badPadKey,
                occurredAt: 100,
            } as never)).toThrow();
            expect(() => encodeAutomationRunCause({
                kind: "manual",
                invokedAt: -1,
            } as never)).toThrow();
            expect(() => encodeAutomationRunCause({
                kind: "manual",
                invokedAt: 100,
                extraField: true,
            } as never)).toThrow();
        } finally {
            parseSpy.mockRestore();
        }
    });

    it("avoids per-watcher Zod evidence re-parsing in admitWorkflowRunLifecycleAutomationRunsTx across 10 watchers", async () => {
        const now = new Date();
        const sourceRunId = randomUUID();
        await db.automationRun.create({
            data: {
                id: sourceRunId,
                accountId: ownerId,
                originKind: "direct",
                causeKind: null,
                state: "succeeded",
                revision: 5,
                scheduledAt: now,
                dueAt: now,
                finishedAt: now,
                workflowCustodyState: "pending",
                workflowAcceptedSnapshotEnvelope: "{}",
            },
        });
        const configJson = JSON.stringify({
            kind: "runLifecycle",
            source: { kind: "workflow_run", runId: sourceRunId },
            condition: "terminal",
        });
        for (let i = 0; i < 10; i += 1) {
            const automation = await db.automation.create({
                data: {
                    id: randomUUID(),
                    accountId: ownerId,
                    name: `W51-D Watcher ${i}`,
                    enabled: true,
                    targetType: "new_session",
                    templateCiphertext: JSON.stringify({ t: "plain", v: { prompt: "hi" } }),
                },
            });
            await db.automationTrigger.create({
                data: {
                    id: randomUUID(),
                    automationId: automation.id,
                    kind: "runLifecycle",
                    enabled: true,
                    revision: 1,
                    sourceRunId,
                    remainingOccurrences: 1,
                    runLifecycleConfigurationJson: configJson,
                },
            });
        }

        const parseSpy = vi.spyOn(AutomationRunLifecycleOccurrenceEvidenceV1Schema, "parse");
        try {
            await inTx((tx) => admitWorkflowRunLifecycleAutomationRunsTx(tx, sourceRunId));
            console.log(`[W51-D METRIC] admitWorkflowRunLifecycleAutomationRunsTx(10 watchers) evidenceSchema.parse calls=${parseSpy.mock.calls.length}`);
            expect(parseSpy.mock.calls.length).toBeLessThanOrEqual(2);
        } finally {
            parseSpy.mockRestore();
        }
    });
});
