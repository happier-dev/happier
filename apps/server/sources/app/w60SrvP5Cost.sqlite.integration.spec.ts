import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

import { deliverDueBackupVaultLapseNotices } from "@/app/backupVault/lapseNotices";
import { clearBackupVaultLapseInTx, readBackupVaultLapsesInTx } from "@/app/backupVault/lifecycle";
import { BACKUP_VAULT_WARNING_MS, backupVaultLapseKey } from "@/app/backupVault/lapseWindow";
import { advanceCaughtUpViewerReadCursorsInTx, stampViewerUnreadEntryInTx } from "@/app/session/personal/readState";
import { listSessionPersonalEventRecipientsInTx } from "@/app/session/personal/eventEligibility";
import { readSessionFinishedTurnsInTx, SESSION_FINISHED_TURN_SELECT } from "@/app/session/awareness/sessionManagerProjection";
import { withdrawDiscussionInputRepliesInTx } from "@/app/session/messages/sessionMessageReply";
import { settleSessionFollowInputFromReceiptInTx } from "@/app/session/follow/sessionFollowRuleProgress";
import { loadRetainedLegacyUsageReports } from "@/app/usage/query/loadUsageEventsForQuery";
import { readNativeUsageImportCoverage } from "@/app/usage/query/readNativeUsageImportCoverage";
import { createAutomationRunRetentionRule } from "@/app/retention/rules/automationRunRetentionRule";
import { runSessionSidechainMessageRetentionRule } from "@/app/retention/rules/sessionSidechainMessageRetentionRule";
import { removeHostedDataViewsForArtifactInTx } from "@/app/dataViews/hostedDataViewRemovalService";
import { recordAccountSettingsSnapshotsForWrite } from "@/app/accountSettings/accountSettingsHistoryRepository";
import { finishAddOnChangesSeenInBillingSnapshotInTx } from "@/app/billing/polarAddOnSnapshot";
import { readAutomationMachinesAssignmentRemovalPublicationAudienceInTx } from "@/app/automations/automationMachineAssignmentRemoval";
import { migrateTargetLinkArtifactGrantsInTx } from "@/app/deployments/deploymentTargetLinkService";
import { readHomeGovernanceChangeAccountIdsInTx } from "@/app/home/governance/governanceChanges";
import {
    prepareProvisionedIdentityRebindForAccountReplacementInTx,
    rebindPreparedProvisionedIdentitiesForAccountReplacementInTx,
} from "@/app/teams/directory/provisionedIdentityBinding";
import { readGitHubAppRegistrationTeamIdsInTx } from "@/app/teams/teamChanges";
import {
    capturePluginCollectionUsageInTx,
    resetPluginCollectionIndexUsageInTx,
} from "@/app/plugins/data/collections/usageTotals";
import { listQualifiedConnectedAccountsInTx } from "@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository";

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

function countSqlBindParameters(sql: string): number {
    // Strip single-quoted SQL string literals so literal '?' characters are not counted as bind params.
    const withoutStrings = sql.replace(/'(?:''|[^'])*'/g, "''");
    let count = 0;
    for (let i = 0; i < withoutStrings.length; i += 1) {
        if (withoutStrings.charCodeAt(i) === 63) count += 1;
    }
    return count;
}

describe("W60-SRV-P5 Server Scale-to-500k SQL N+1, Duplicate Reads & SQLite P2029 Cost Contracts (Pass #5)", () => {
    let harness: LightSqliteHarness | undefined;
    let maxObservedBinds = 0;
    let maxObservedSql = "";

    function resetBindTracker() {
        maxObservedBinds = 0;
        maxObservedSql = "";
    }

    function expectPortableBindCeiling(label: string) {
        expect(
            maxObservedBinds,
            `${label} exceeded SQLite 999 bind-parameter ceiling (${maxObservedBinds} binds): ${maxObservedSql.slice(0, 200)}`,
        ).toBeLessThanOrEqual(999);
    }

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w60-srv-p5-",
            initAuth: false,
            initEncrypt: true,
            onSqliteStatementAttempt: (sql) => {
                const binds = countSqlBindParameters(sql);
                if (binds > maxObservedBinds) {
                    maxObservedBinds = binds;
                    maxObservedSql = sql;
                }
            },
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
            },
        });
    }, 180_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("1. Backup Vault lapseNotices (1,050 keys P2029 + duplicate push-token read) and lifecycle (1,050-ID readBackupVaultLapsesInTx + clearLapseRecordsInTx consolidation)", async () => {
        const now = new Date("2026-12-09T18:00:00.000Z");
        const lapsedAt = new Date(now.getTime() - BACKUP_VAULT_WARNING_MS - 60_000).toISOString();

        // 175 lapsed accounts x 6 keys each = 1,050 SimpleCache keys -> crashes SQLite P2029 when unchunked
        const lapses = Array.from({ length: 175 }, (_, i) => ({
            accountId: `w60-bv-lapse-${String(i).padStart(4, "0")}`,
            lapsedAt,
        }));
        resetBindTracker();
        const { summary: noticeBatchSummary } = await captureSqlTelemetry(() =>
            deliverDueBackupVaultLapseNotices({ lapses, now, env: {} }),
        );
        expectPortableBindCeiling("deliverDueBackupVaultLapseNotices(175x6=1050 keys)");
        expect(countTableVerb(noticeBatchSummary!, "SELECT", "SimpleCache")).toBeGreaterThanOrEqual(2);

        // Single account needing push in both read_only and deletion_warning phases -> 1 AccountPushToken SELECT, not 2
        const pushAccount = await db.account.create({
            data: { publicKey: `w60-bv-push-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        await db.simpleCache.createMany({
            data: [
                { key: backupVaultLapseKey(pushAccount.id), value: lapsedAt },
                { key: `backup-vault.notice.v1:${pushAccount.id}:${lapsedAt}:read_only:in_app`, value: "art-1" },
                { key: `backup-vault.notice.v1:${pushAccount.id}:${lapsedAt}:read_only:email`, value: "sent" },
                { key: `backup-vault.notice.v1:${pushAccount.id}:${lapsedAt}:deletion_warning:in_app`, value: "art-2" },
                { key: `backup-vault.notice.v1:${pushAccount.id}:${lapsedAt}:deletion_warning:email`, value: "sent" },
            ],
        });
        const { summary: singlePushSummary } = await captureSqlTelemetry(() =>
            deliverDueBackupVaultLapseNotices({
                lapses: [{ accountId: pushAccount.id, lapsedAt }],
                now,
                env: {},
            }),
        );
        expect(countTableVerb(singlePushSummary!, "SELECT", "AccountPushToken")).toBe(1);

        // readBackupVaultLapsesInTx with 1,050 accountIds -> survives P2029 and returns exact state
        const queryAccountIds = [
            pushAccount.id,
            ...Array.from({ length: 1049 }, (_, i) => `w60-bv-missing-${String(i).padStart(4, "0")}`),
        ];
        resetBindTracker();
        const { result: lapseMap, summary: lapsesSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => readBackupVaultLapsesInTx(tx, queryAccountIds)),
        );
        expectPortableBindCeiling("readBackupVaultLapsesInTx(1050)");
        expect(lapseMap.get(pushAccount.id)?.state).toBe("lapsed");
        expect(lapseMap.get(queryAccountIds[1049]!)?.state).toBe("none");
        expect(countTableVerb(lapsesSummary!, "SELECT", "SimpleCache")).toBeGreaterThanOrEqual(2);

        // clearBackupVaultLapseInTx consolidates 3 single-key deletes into 1 IN-list delete + 1 prefix delete = 2 DELETEs (was 4)
        const { summary: clearSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => clearBackupVaultLapseInTx(tx, pushAccount.id)),
        );
        expect(countTableVerb(clearSummary!, "DELETE", "SimpleCache")).toBe(2);
    });

    it("2a. Session personal readState cursors, eventEligibility, managerProjection & reply withdrawal survive 1,050 IDs on SQLite", async () => {
        const owner = await db.account.create({
            data: { publicKey: `w60-sess-owner-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const lateViewer = await db.account.create({
            data: { publicKey: `w60-sess-viewer-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: `w60-sess-${randomUUID()}`, encryptionMode: "plain", metadata: "{}" },
            select: { id: true },
        });
        await db.accountSessionReadState.createMany({
            data: [
                { accountId: owner.id, sessionId: session.id, lastViewedSessionSeq: 5 },
                { accountId: lateViewer.id, sessionId: session.id, lastViewedSessionSeq: 5 },
            ],
        });

        const followerIds = [
            owner.id,
            ...Array.from({ length: 1048 }, (_, i) => `w60-follower-${String(i).padStart(4, "0")}`),
            lateViewer.id,
        ];

        // advanceCaughtUpViewerReadCursorsInTx at 1,050 accountIds
        resetBindTracker();
        const { result: advancedCount, summary: advanceSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => advanceCaughtUpViewerReadCursorsInTx(tx, {
                sessionId: session.id,
                previousVisibleSeq: 5,
                nextVisibleSeq: 6,
                ownerAccountId: owner.id,
                activelyFollowingAccountIds: followerIds,
            })),
        );
        expectPortableBindCeiling("advanceCaughtUpViewerReadCursorsInTx(1050)");
        expect(advancedCount).toBe(2);
        expect(countTableVerb(advanceSummary!, "UPDATE", "AccountSessionReadState")).toBeGreaterThanOrEqual(2);

        // stampViewerUnreadEntryInTx at 1,050 accountIds
        const stampAt = new Date("2026-12-09T18:05:00.000Z");
        resetBindTracker();
        const { result: stampedCount, summary: stampSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => stampViewerUnreadEntryInTx(tx, {
                sessionId: session.id,
                visibleSessionSeq: 8,
                at: stampAt,
                ownerAccountId: owner.id,
                activelyFollowingAccountIds: followerIds,
            })),
        );
        expectPortableBindCeiling("stampViewerUnreadEntryInTx(1050)");
        expect(stampedCount).toBe(2);
        expect(countTableVerb(stampSummary!, "UPDATE", "AccountSessionReadState")).toBeGreaterThanOrEqual(2);

        // listSessionPersonalEventRecipientsInTx at 1,050 candidateIds
        resetBindTracker();
        const { summary: eligSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => listSessionPersonalEventRecipientsInTx(tx, {
                sessionId: session.id,
                event: "ready",
                targetAccountIds: followerIds,
            })),
        );
        expectPortableBindCeiling("listSessionPersonalEventRecipientsInTx(1050)");
        expect(countTableVerb(eligSummary!, "SELECT", "Account")).toBeGreaterThanOrEqual(2);

        // readSessionFinishedTurnsInTx at 1,050 candidate sessions
        const finishedNowMs = Date.parse("2026-12-09T18:01:00.000Z");
        const finishedBaseSession = await db.session.update({
            where: { id: session.id },
            data: {
                active: true,
                lastActiveAt: new Date(finishedNowMs - 1_000),
                thinking: false,
                latestTurnId: "turn-0",
                latestTurnStatus: "completed",
                latestTurnStatusObservedAt: BigInt(finishedNowMs - 1_000),
                runtimeActivityState: "idle",
                runtimeActivityActiveCount: 0,
                runtimeActivityObservedAt: BigInt(finishedNowMs - 1_000),
                runtimeActivityRevision: 1n,
            },
            select: SESSION_FINISHED_TURN_SELECT,
        });
        const finishedCandidates = Array.from({ length: 1050 }, (_, i) => ({
            ...finishedBaseSession,
            id: i === 0 ? session.id : `w60-fin-sess-${String(i).padStart(4, "0")}`,
            latestTurnId: `turn-${i}`,
        }));
        resetBindTracker();
        const { result: finishedMap, summary: finishedSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => readSessionFinishedTurnsInTx(tx, finishedCandidates, finishedNowMs)),
        );
        expectPortableBindCeiling("readSessionFinishedTurnsInTx(1050)");
        expect(finishedMap.size).toBe(1050);
        expect(countTableVerb(finishedSummary!, "SELECT", "SessionFollowEdge")).toBeGreaterThanOrEqual(2);

        // withdrawDiscussionInputRepliesInTx with 1,050 participant sessions
        const discussion = await db.discussion.create({
            data: {
                ownerAccountId: owner.id,
                encryptionMode: "plain",
                dataEncryptionKey: Buffer.from("plain"),
                creationLocalId: `w60-disc-${randomUUID()}`,
                creationEqualityEvidenceV1: {},
                titleContent: { t: "plain", v: { title: "W60" } },
                lastMessageAt: new Date("2026-12-09T18:00:00.000Z"),
            } as never,
            select: { id: true },
        });
        const extraSessions = Array.from({ length: 1050 }, (_, i) => ({
            id: `w60-disc-sess-${String(i).padStart(4, "0")}-${randomUUID().slice(0, 6)}`,
            accountId: owner.id,
            tag: `w60-ds-${i}-${randomUUID().slice(0, 8)}`,
            encryptionMode: "plain" as const,
            metadata: "{}",
        }));
        for (let i = 0; i < extraSessions.length; i += 150) {
            await db.session.createMany({ data: extraSessions.slice(i, i + 150) });
        }
        for (let i = 0; i < extraSessions.length; i += 150) {
            await db.discussionParticipant.createMany({
                data: extraSessions.slice(i, i + 150).map((s, idx) => ({
                    discussionId: discussion.id,
                    participantSlotId: `slot-${i + idx}`,
                    sessionId: s.id,
                    answerPolicy: "when_addressed",
                })),
            });
        }
        resetBindTracker();
        const { summary: withdrawSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => withdrawDiscussionInputRepliesInTx(tx, { discussionId: discussion.id })),
        );
        expectPortableBindCeiling("withdrawDiscussionInputRepliesInTx(1050)");
        expect(countTableVerb(withdrawSummary!, "SELECT", "SessionPendingMessage")).toBeGreaterThanOrEqual(2);
        expect(countTableVerb(withdrawSummary!, "SELECT", "SessionMessage")).toBeGreaterThanOrEqual(2);
    });

    it("2b. SessionFollowRuleProgress hoists loop-invariant manager findUnique (25->1)", async () => {
        const account = await db.account.create({
            data: { publicKey: `w60-sg-acct-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const sourceSession = await db.session.create({
            data: { accountId: account.id, tag: `w60-src-${randomUUID()}`, encryptionMode: "plain", metadata: "{}" },
            select: { id: true },
        });
        const destSession = await db.session.create({
            data: { accountId: account.id, tag: `w60-dst-${randomUUID()}`, encryptionMode: "plain", metadata: "{}" },
            select: { id: true },
        });
        const attachedAt = new Date("2026-12-09T17:00:00.000Z");
        await db.sessionFollowEdge.create({
            data: {
                sourceKey: `session:${sourceSession.id}`,
                destinationSessionId: destSession.id,
                sourceSessionId: sourceSession.id,
                managerSourceSessionId: sourceSession.id,
                relation: "manager",
                policyJson: JSON.stringify({ v: 1, mode: "all" }),
                attachedAt,
            },
        });
        const followRelations = Array.from({ length: 25 }, (_, i) => ({
            relation: "manager" as const,
            attachedAt: attachedAt.getTime() + (i === 24 ? 0 : i + 1),
        }));
        const { summary: followSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => settleSessionFollowInputFromReceiptInTx(tx, {
                destinationSessionId: destSession.id,
                receipt: {
                    v: 1,
                    followDeliveryV1: {
                        v: 1,
                        original: {
                            kind: "sourceRequests",
                            sourceSessionId: sourceSession.id,
                            sourceRequests: {
                                agentStateVersion: 1,
                                requests: [],
                            },
                        },
                    },
                    followRelations,
                } as unknown as Parameters<typeof settleSessionFollowInputFromReceiptInTx>[1]["receipt"],
            })),
        );
        expect(countTableVerb(followSummary!, "SELECT", "SessionFollowEdge")).toBe(1);
    });

    it("3. Usage loadRetainedLegacyUsageReports and readNativeUsageImportCoverage survive 1,050 IDs with exact ordering and aggregation", async () => {
        const account = await db.account.create({
            data: { publicKey: `w60-usage-acct-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const sessEarly = await db.session.create({
            data: { accountId: account.id, tag: `w60-u-early-${randomUUID()}`, encryptionMode: "plain", metadata: "{}" },
            select: { id: true },
        });
        const sessLate = await db.session.create({
            data: { accountId: account.id, tag: `w60-u-late-${randomUUID()}`, encryptionMode: "plain", metadata: "{}" },
            select: { id: true },
        });
        await db.usageReport.createMany({
            data: [
                {
                    id: "w60-ur-early",
                    accountId: account.id,
                    sessionId: sessEarly.id,
                    key: "k-early",
                    data: { tokens: { total: 10 }, cost: { total: 1 } },
                    createdAt: new Date("2026-12-01T00:00:00.000Z"),
                    updatedAt: new Date("2026-12-01T00:00:00.000Z"),
                },
                {
                    id: "w60-ur-late",
                    accountId: account.id,
                    sessionId: sessLate.id,
                    key: "k-late",
                    data: { tokens: { total: 20 }, cost: { total: 2 } },
                    createdAt: new Date("2026-12-08T00:00:00.000Z"),
                    updatedAt: new Date("2026-12-08T00:00:00.000Z"),
                },
            ],
        });
        const sessionIds = [
            sessEarly.id,
            ...Array.from({ length: 1048 }, (_, i) => `w60-u-pad-${String(i).padStart(4, "0")}`),
            sessLate.id,
        ];
        const { result: reports, summary: reportSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => loadRetainedLegacyUsageReports(tx, account.id, {
                filters: { sessionIds },
            })),
        );
        // Canonical order is updatedAt DESC, createdAt DESC, id DESC -> late chunk row must sort first
        expect(reports.map((r) => r.id)).toEqual(["w60-ur-late", "w60-ur-early"]);
        expect(countTableVerb(reportSummary!, "SELECT", "UsageReport")).toBeGreaterThanOrEqual(2);

        const machineEarly = "w60-m-0000";
        const machineLate = "w60-m-1049";
        await db.usageEvent.createMany({
            data: [
                {
                    id: `w60-ue-1-${randomUUID().slice(0, 8)}`,
                    accountId: account.id,
                    machineId: machineEarly,
                    agentId: "claude",
                    source: "claude_jsonl",
                    scope: "turn",
                    observedAt: new Date("2026-12-02T00:00:00.000Z"),
                    createdAt: new Date("2026-12-02T00:01:00.000Z"),
                    metadata: { captureOrigin: "native" },
                    inputTokens: 100,
                    outputTokens: 50,
                    totalTokens: 150,
                },
                {
                    id: `w60-ue-2-${randomUUID().slice(0, 8)}`,
                    accountId: account.id,
                    machineId: machineLate,
                    agentId: "codex",
                    source: "codex_jsonl",
                    scope: "turn",
                    observedAt: new Date("2026-12-03T00:00:00.000Z"),
                    createdAt: new Date("2026-12-03T00:01:00.000Z"),
                    metadata: { captureOrigin: "native" },
                    inputTokens: 200,
                    outputTokens: 60,
                    totalTokens: 260,
                },
            ],
        });
        // SQLite also retains DateTime cells written as UTC text by SQL defaults.
        await db.$executeRaw`UPDATE "UsageEvent"
            SET "observedAt" = '2026-12-03 00:00:00.345', "createdAt" = '2026-12-03 00:01:00.567'
            WHERE "accountId" = ${account.id} AND "machineId" = ${machineLate}`;
        await db.usageEvent.createMany({
            data: [{ captureOrigin: ['native'] }, { captureOrigin: 'NATIVE' }, { captureOrigin: null }].map(metadata => ({
                accountId: account.id, machineId: machineEarly, agentId: 'claude', source: 'claude_jsonl',
                scope: 'turn', observedAt: new Date("2026-12-05T00:00:00.000Z"), metadata,
            })),
        });
        const machines = [
            machineEarly,
            ...Array.from({ length: 1048 }, (_, i) => `w60-m-pad-${String(i).padStart(4, "0")}`),
            machineLate,
        ];
        const { result: coverage, summary: covSummary } = await captureSqlTelemetry(() =>
            readNativeUsageImportCoverage(account.id, { machines, agents: [], sources: [] }),
        );
        expect(coverage.imports.map((item) => item.machineId)).toEqual([machineEarly, machineLate]);
        expect(countTableVerb(covSummary!, "SELECT", "UsageEvent")).toBe(1);

        resetBindTracker();
        const { result: filtered, summary: filteredSummary } = await captureSqlTelemetry(() =>
            readNativeUsageImportCoverage(account.id, {
                sources: ["claude_jsonl", ...Array.from({ length: 940 }, (_, index) => `w60-source-pad-${index}`), "codex_jsonl"],
                agents: ["claude", "codex", ...Array.from({ length: 10 }, (_, index) => `w60-agent-pad-${index}`)],
                machines: [machineEarly, ...machines.slice(1, 11), machineLate],
            }),
        );
        expect(filtered.imports).toEqual([
            {
                machineId: machineEarly, agentId: "claude", recordCount: 1,
                firstObservedAtMs: Date.parse("2026-12-02T00:00:00.000Z"),
                lastObservedAtMs: Date.parse("2026-12-02T00:00:00.000Z"),
                lastReceivedAtMs: Date.parse("2026-12-02T00:01:00.000Z"),
            },
            {
                machineId: machineLate, agentId: "codex", recordCount: 1,
                firstObservedAtMs: Date.parse("2026-12-03T00:00:00.345Z"),
                lastObservedAtMs: Date.parse("2026-12-03T00:00:00.345Z"),
                lastReceivedAtMs: Date.parse("2026-12-03T00:01:00.567Z"),
            },
        ]);
        expectPortableBindCeiling("readNativeUsageImportCoverage with source, Agent and Machine selectors");
        expect(countTableVerb(filteredSummary!, "SELECT", "UsageEvent")).toBe(1);
    });

    it("4. Retention rules, DataViews, AccountSettings pruning & Billing polarAddOnSnapshot survive 1,050 IDs on SQLite", async () => {
        const account = await db.account.create({
            data: { publicKey: `w60-ret-acct-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const now = new Date("2026-12-09T18:00:00.000Z");
        const expiredAt = new Date("2026-12-01T00:00:00.000Z");

        // 4a. automationRunRetentionRule: 1,050 expired AutomationWorkerClaimReceipt rows
        const receiptRows = Array.from({ length: 1050 }, (_, i) => ({
            id: `w60-rcpt-${String(i).padStart(4, "0")}`,
            accountId: account.id,
            machineId: "w60-mach-1",
            machineInstallationId: "w60-inst-1",
            claimResultJson: "{}",
            expiresAt: expiredAt,
        }));
        for (let i = 0; i < receiptRows.length; i += 120) {
            await db.automationWorkerClaimReceipt.createMany({ data: receiptRows.slice(i, i + 120) });
        }
        const runRule = createAutomationRunRetentionRule();
        resetBindTracker();
        const { result: runRuleResult, summary: runRuleSummary } = await captureSqlTelemetry(() =>
            runRule.run({
                now,
                batchSize: 1050,
                maxDeletesPerRulePerRun: 1050,
                dryRun: false,
                policy: {
                    enabled: true,
                    domains: {
                        automationRuns: { mode: "delete_older_than", days: 30 },
                    },
                } as never,
            }),
        );
        expectPortableBindCeiling("automationRunRetentionRule(1050 receipts)");
        expect(runRuleResult.deleted).toBe(1050);
        expect(countTableVerb(runRuleSummary!, "DELETE", "AutomationWorkerClaimReceipt")).toBeGreaterThanOrEqual(2);

        // 4b. sessionSidechainMessageRetentionRule: 1,050 expired sidechain SessionMessage rows
        const sess = await db.session.create({
            data: { accountId: account.id, tag: `w60-sc-${randomUUID()}`, encryptionMode: "plain", metadata: "{}" },
            select: { id: true },
        });
        const scMessages = Array.from({ length: 1050 }, (_, i) => ({
            id: `w60-scm-${String(i).padStart(4, "0")}`,
            sessionId: sess.id,
            seq: i + 1,
            sidechainId: "sidechain-w60",
            content: { t: "plain", v: { role: "agent", text: "old" } },
            createdAt: expiredAt,
        }));
        for (let i = 0; i < scMessages.length; i += 100) {
            await db.sessionMessage.createMany({ data: scMessages.slice(i, i + 100) as never });
        }
        const { result: scResult, summary: scSummary } = await captureSqlTelemetry(() =>
            runSessionSidechainMessageRetentionRule({
                cutoff: new Date("2026-12-08T00:00:00.000Z"),
                batchSize: 1050,
                maxDeletesPerRulePerRun: 1050,
                maxCandidatesPerRulePerRun: 10,
                dryRun: false,
                startCursor: null,
                persistCursor: false,
            }),
        );
        expect(scResult.deleted).toBe(1050);
        expect(countTableVerb(scSummary!, "DELETE", "SessionMessage")).toBeGreaterThanOrEqual(2);

        // 4c. removeHostedDataViewsForArtifactInTx: 1,050 DataView rows
        const viewArtifact = await db.artifact.create({
            data: {
                id: `w60-dv-art-${randomUUID().slice(0, 8)}`,
                accountId: account.id,
                header: Buffer.from("{}"),
                body: Buffer.from("{}"),
                dataEncryptionKey: Buffer.from("plain"),
            },
            select: { id: true },
        });
        const dataViews = Array.from({ length: 1050 }, (_, i) => ({
            id: `w60-dv-${String(i).padStart(4, "0")}`,
            accountId: account.id,
            viewArtifactId: viewArtifact.id,
            sourceKind: "artifact",
            sourceRef: { artifactId: viewArtifact.id },
            revision: 1,
            hostedSourceCiphertext: Buffer.from("cipher"),
            rowLimit: 100,
            outputBytesLimit: 1024,
            consentedAt: expiredAt,
        }));
        for (let i = 0; i < dataViews.length; i += 70) {
            await db.dataView.createMany({ data: dataViews.slice(i, i + 70) });
        }
        const { summary: dvSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => removeHostedDataViewsForArtifactInTx(tx, {
                viewArtifactId: viewArtifact.id,
                accountId: account.id,
            })),
        );
        expect(await db.dataView.count({ where: { viewArtifactId: viewArtifact.id } })).toBe(0);
        expect(countTableVerb(dvSummary!, "DELETE", "DataView")).toBeGreaterThanOrEqual(2);
        expect(countTableVerb(dvSummary!, "UPDATE", "AutomationRun")).toBeGreaterThanOrEqual(2);

        // 4d. accountSettingsHistoryRepository pruneAccountSettingsSnapshots: 1,050 stale snapshots
        const snapRows = Array.from({ length: 1055 }, (_, i) => ({
            id: `w60-snap-${String(i).padStart(4, "0")}`,
            accountId: account.id,
            version: i + 1,
            settingsDbValue: "{}",
            encryptionMode: "plain" as const,
            contentKind: "plain",
        }));
        for (let i = 0; i < snapRows.length; i += 120) {
            await db.accountSettingsSnapshot.createMany({ data: snapRows.slice(i, i + 120) });
        }
        const { summary: snapSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => recordAccountSettingsSnapshotsForWrite({
                tx,
                previous: { accountId: account.id, version: 1055, settingsDbValue: "{}", encryptionMode: "plain" },
                next: { accountId: account.id, version: 1056, settingsDbValue: "{}", encryptionMode: "plain" },
                env: { HAPPIER_ACCOUNT_SETTINGS_HISTORY_LIMIT: "5" },
            })),
        );
        expect(await db.accountSettingsSnapshot.count({ where: { accountId: account.id } })).toBe(5);
        expect(countTableVerb(snapSummary!, "DELETE", "AccountSettingsSnapshot")).toBeGreaterThanOrEqual(2);

        // 4e. polarAddOnSnapshot finishAddOnChangesSeenInBillingSnapshotInTx: 1,050 finished AlwaysOnAddOnChange rows
        const addOnRows = Array.from({ length: 1050 }, (_, i) => ({
            id: `w60-aoc-${String(i).padStart(4, "0")}`,
            accountId: account.id,
            addOn: "managedServers",
            productId: `prod-addon-${i}`,
            units: 1n,
            phase: "admitted",
            effect: { primaryId: `sub-gone-${i}`, patchPrimary: false, lowering: false, revoke: [] },
        }));
        for (let i = 0; i < addOnRows.length; i += 100) {
            await db.alwaysOnAddOnChange.createMany({ data: addOnRows.slice(i, i + 100) });
        }
        const { summary: aocSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => finishAddOnChangesSeenInBillingSnapshotInTx(tx, {
                accountId: account.id,
                subscriptions: [],
                observedChangeIds: addOnRows.map((r) => r.id),
            })),
        );
        expect(await db.alwaysOnAddOnChange.count({ where: { accountId: account.id } })).toBe(0);
        expect(countTableVerb(aocSummary!, "DELETE", "AlwaysOnAddOnChange")).toBeGreaterThanOrEqual(2);
    });

    it("5. Automations, Deployments grant migration, Home Governance, Teams ProvisionedIdentity & GitHub Registration TeamIds survive P2029", async () => {
        const owner = await db.account.create({
            data: { publicKey: `w60-p5-owner-${randomUUID()}`, encryptionMode: "plain", homeRole: "owner" },
            select: { id: true },
        });

        // 5a. readAutomationMachinesAssignmentRemovalPublicationAudienceInTx with 600 machines (2x binds = 1,200 when bindingsPerValue: 1)
        const machineTargets = Array.from({ length: 600 }, (_, i) => ({
            accountId: owner.id,
            machineId: `w60-auto-m-${String(i).padStart(4, "0")}`,
        }));
        const { summary: autoSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => readAutomationMachinesAssignmentRemovalPublicationAudienceInTx(tx, machineTargets)),
        );
        expect(countTableVerb(autoSummary!, "SELECT", "Automation")).toBeGreaterThanOrEqual(2);

        // 5b. migrateTargetLinkArtifactGrantsInTx with 150 ArtifactGrant rows (150 x 8 = 1,200 binds in createMany -> live P2029 crash!)
        const fromArtifact = await db.artifact.create({
            data: {
                id: `w60-dep-from-${randomUUID().slice(0, 8)}`,
                accountId: owner.id,
                header: Buffer.from("{}"),
                body: Buffer.from("{}"),
                dataEncryptionKey: Buffer.from("plain"),
            },
            select: { id: true },
        });
        const toArtifact = await db.artifact.create({
            data: {
                id: `w60-dep-to-${randomUUID().slice(0, 8)}`,
                accountId: owner.id,
                header: Buffer.from("{}"),
                body: Buffer.from("{}"),
                dataEncryptionKey: Buffer.from("plain"),
            },
            select: { id: true },
        });
        const source = await db.projectSource.create({
            data: {
                id: `w60-ps-${randomUUID().slice(0, 8)}`,
                createdByAccountId: owner.id,
                name: "W60 Source",
                owner: { kind: "account", accountId: owner.id },
                audience: [],
                attachments: [],
            },
            select: { id: true },
        });
        const envRow = await db.deploymentEnvironment.create({
            data: {
                id: `w60-de-${randomUUID().slice(0, 8)}`,
                projectSourceId: source.id,
                createdByAccountId: owner.id,
                protection: "standard",
                purpose: "standard",
                deployerMode: "owner_only",
                contentArtifactId: fromArtifact.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
            select: { id: true },
        });
        const fromLink = await db.deploymentTargetLink.create({
            data: {
                id: `w60-dtl-from-${randomUUID().slice(0, 8)}`,
                environmentId: envRow.id,
                createdByAccountId: owner.id,
                role: "runtime",
                sourceKind: "host",
                hostTargetId: "w60-host-from",
                targetKind: "ownServer",
                state: "configured",
                contentArtifactId: fromArtifact.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
            select: { id: true },
        });
        const toLink = await db.deploymentTargetLink.create({
            data: {
                id: `w60-dtl-to-${randomUUID().slice(0, 8)}`,
                environmentId: envRow.id,
                createdByAccountId: owner.id,
                role: "runtime",
                sourceKind: "host",
                hostTargetId: "w60-host-to",
                targetKind: "ownServer",
                state: "configured",
                contentArtifactId: toArtifact.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
            select: { id: true },
        });
        expect(fromLink.id).toBeTruthy();
        const granteeAccounts: string[] = [];
        for (let i = 0; i < 150; i += 1) {
            const g = await db.account.create({
                data: { publicKey: `w60-grantee-${i}-${randomUUID()}`, encryptionMode: "plain" },
                select: { id: true },
            });
            granteeAccounts.push(g.id);
        }
        await db.artifactGrant.createMany({
            data: granteeAccounts.slice(0, 75).map((accId) => ({
                artifactId: fromArtifact.id,
                principalKind: "account",
                accountId: accId,
                accessLevel: "view",
                createdByAccountId: owner.id,
            })),
        });
        await db.artifactGrant.createMany({
            data: granteeAccounts.slice(75).map((accId) => ({
                artifactId: fromArtifact.id,
                principalKind: "account",
                accountId: accId,
                accessLevel: "view",
                createdByAccountId: owner.id,
            })),
        });
        const { summary: migSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => migrateTargetLinkArtifactGrantsInTx(tx, {
                actorAccountId: owner.id,
                fromArtifactId: fromArtifact.id,
                toArtifactId: toArtifact.id,
                toLinkId: toLink.id,
                owner: { kind: "account", accountId: owner.id },
            })),
        );
        expect(await db.artifactGrant.count({ where: { artifactId: toArtifact.id } })).toBe(150);
        expect(await db.artifactGrant.count({ where: { artifactId: fromArtifact.id } })).toBe(0);
        expect(countTableVerb(migSummary!, "INSERT", "ArtifactGrant")).toBeGreaterThanOrEqual(2);

        // 5c. readHomeGovernanceChangeAccountIdsInTx with 1,050 accountIds
        const govAccountIds = [
            owner.id,
            ...Array.from({ length: 1049 }, (_, i) => `w60-gov-${String(i).padStart(4, "0")}`),
        ];
        const { result: govIds, summary: govSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => readHomeGovernanceChangeAccountIdsInTx(tx, { accountIds: govAccountIds })),
        );
        expect(govIds).toEqual([owner.id]);
        expect(countTableVerb(govSummary!, "SELECT", "Account")).toBeGreaterThanOrEqual(2);

        // 5d. prepareProvisionedIdentityRebindForAccountReplacementInTx with 1,050 memberships
        const memberships = Array.from({ length: 1050 }, (_, i) => ({
            id: `w60-mem-${String(i).padStart(4, "0")}`,
            teamId: `w60-team-${String(i).padStart(4, "0")}`,
        }));
        const { result: rebindPrep, summary: rebindPrepSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => prepareProvisionedIdentityRebindForAccountReplacementInTx(tx, {
                oldAccountId: owner.id,
                memberships,
            })),
        );
        expect(rebindPrep.status).toBe("ready");
        expect(countTableVerb(rebindPrepSummary!, "SELECT", "TeamProvisionedIdentity")).toBeGreaterThanOrEqual(3);

        // 5e. rebindPreparedProvisionedIdentitiesForAccountReplacementInTx with 1,050 identityIds (throws mismatch cleanly without P2029)
        const syntheticIdentityIds = Array.from({ length: 1050 }, (_, i) => `w60-pid-${String(i).padStart(4, "0")}`);
        await expect(
            inTx((tx) => rebindPreparedProvisionedIdentitiesForAccountReplacementInTx(tx, {
                oldAccountId: owner.id,
                replacementAccountId: granteeAccounts[0]!,
                identityIds: syntheticIdentityIds,
            })),
        ).rejects.toThrow("Provisioned identity binding changed during provider Account replacement");

        // 5f. readGitHubAppRegistrationTeamIdsInTx with 1,050 GitHubAppInstallation rows
        const reg = await db.gitHubAppRegistration.create({
            data: {
                id: `w60-ghreg-${randomUUID().slice(0, 8)}`,
                githubHost: "https://github.com",
                githubAppId: 123456n,
                githubClientId: "cid",
                githubAppSlug: "w60-app",
                config: {},
                encryptedSecrets: Buffer.from("secrets"),
                state: "verified",
            },
            select: { id: true },
        });
        const instRows = Array.from({ length: 1050 }, (_, i) => ({
            id: `w60-ghi-${String(i).padStart(4, "0")}`,
            registrationId: reg.id,
            githubInstallationId: BigInt(100_000 + i),
            githubOrganizationId: BigInt(200_000 + i),
            githubOrganizationLogin: `org-${i}`,
            repositorySelection: "all",
            state: "verified",
        }));
        for (let i = 0; i < instRows.length; i += 150) {
            await db.gitHubAppInstallation.createMany({ data: instRows.slice(i, i + 150) });
        }
        const { result: regTeams, summary: regTeamSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => readGitHubAppRegistrationTeamIdsInTx(tx, reg.id)),
        );
        expect(regTeams).toEqual([]);
        expect(countTableVerb(regTeamSummary!, "SELECT", "TeamDirectorySource")).toBeGreaterThanOrEqual(2);
    });

    it("6. Plugin Collection usageTotals (1,050 rowIds & indexStateIds) and QualifiedConnectedAccounts (1,050 services) survive SQLite P2029", async () => {
        const account = await db.account.create({
            data: { publicKey: `w60-p6-acct-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const rowIds = Array.from({ length: 1050 }, (_, i) => `w60-row-${String(i).padStart(4, "0")}`);
        const { result: usageSnap, summary: usageSnapSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => capturePluginCollectionUsageInTx({
                tx,
                accountId: account.id,
                collections: [{ pluginId: "example.plugin", collectionId: "items", rowIds }],
            })),
        );
        expect(usageSnap.rows).toEqual([]);
        expect(countTableVerb(usageSnapSummary!, "SELECT", "PluginCollectionRow")).toBeGreaterThanOrEqual(2);
        expect(countTableVerb(usageSnapSummary!, "SELECT", "PluginCollectionIndexEntry")).toBeGreaterThanOrEqual(2);

        const indexStateIds = Array.from({ length: 1050 }, (_, i) => `w60-idx-${String(i).padStart(4, "0")}`);
        const { summary: idxResetSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => resetPluginCollectionIndexUsageInTx({
                tx,
                accountId: account.id,
                indexStateIds,
            })),
        );
        expect(countTableVerb(idxResetSummary!, "SELECT", "PluginCollectionIndexState")).toBeGreaterThanOrEqual(2);

        const services = Array.from({ length: 1050 }, (_, i) => ({
            pluginId: "example.svc",
            localId: `svc-${String(i).padStart(4, "0")}`,
        }));
        resetBindTracker();
        const { result: connectedRows, summary: connSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => listQualifiedConnectedAccountsInTx(tx, {
                accountId: account.id,
                services,
            })),
        );
        expectPortableBindCeiling("listQualifiedConnectedAccountsInTx(1050 services)");
        expect(connectedRows).toEqual([]);
        expect(countTableVerb(connSummary!, "SELECT", "ServiceAccountToken")).toBeGreaterThanOrEqual(2);
    });
});
