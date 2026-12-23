import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as privacyKit from "privacy-kit";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from "@happier-dev/protocol";
import { db } from "@/storage/db";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import {
    readWorkflowRunRecipientCensusInTx,
    replaceWorkflowRunKeyEnvelopesInTx,
    resolveWorkflowRunAccessInTx,
    resolveWorkflowRunRecipientAccountIdsInTx,
} from "./workflowRunAccess";
import { ackWorkflowRunOriginDelivery } from "./workflowRunService";

type SqlSummary = Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"];
type SqlFingerprint = NonNullable<NonNullable<SqlSummary>["sqlFingerprints"]>[number];

function countTableSql(
    summary: SqlSummary,
    tableName: string,
    predicate?: (fp: SqlFingerprint) => boolean,
): number {
    const normalized = tableName.toLowerCase();
    return (summary?.sqlFingerprints ?? [])
        .filter((fp) => (fp.table ?? "").toLowerCase() === normalized && (!predicate || predicate(fp)))
        .reduce((total, fp) => total + fp.count, 0);
}

function countRawSqlMatching(statements: readonly string[], pattern: RegExp): number {
    return statements.filter((sql) => pattern.test(sql)).length;
}

const BLOB_COLUMN_RE = /\bworkflowAcceptedSnapshotEnvelope\b/iu;
const ACCOUNT_TABLE_RE = /\b(?:from|join)\s+(?:[`"]?main[`"]?\.)?[`"]?Account[`"]?\b/iu;

describe("W95A-4 workflow run facts select trim & origin delivery ack SQL cost contracts (sqlite)", () => {
    let harness: LightSqliteHarness;
    let activeSqlSink: string[] | null = null;
    let ownerId: string;
    let e2eeOwnerId: string;
    let teamMemberId: string;
    let strangerId: string;
    let teamId: string;
    let sharedArtifactId: string;
    let automationId: string;

    async function captureSql<T>(fn: () => Promise<T>) {
        const statements: string[] = [];
        activeSqlSink = statements;
        try {
            const captured = await captureSqlTelemetry(fn);
            return { ...captured, statements };
        } finally {
            activeSqlSink = null;
        }
    }

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-wf-w95a4-sql-",
            initAuth: false,
            onSqliteStatementAttempt: (sql) => {
                activeSqlSink?.push(sql);
            },
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });

        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const e2eeOwner = await db.account.create({ data: { encryptionMode: "e2ee" } });
        const member = await db.account.create({ data: { encryptionMode: "plain" } });
        const stranger = await db.account.create({ data: { encryptionMode: "plain" } });
        ownerId = owner.id;
        e2eeOwnerId = e2eeOwner.id;
        teamMemberId = member.id;
        strangerId = stranger.id;

        teamId = randomUUID();
        await db.team.create({
            data: {
                id: teamId,
                name: "W95A-4 Team",
            },
        });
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

        automationId = randomUUID();
        await db.automation.create({
            data: {
                id: automationId,
                accountId: ownerId,
                name: "W95A-4 Pre-Seal Automation",
                enabled: true,
                targetType: "new_session",
                templateCiphertext: JSON.stringify({ t: "plain", v: { prompt: "hello" } }),
                workflowDefinitionId: sharedArtifactId,
            },
        });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    it("readRunFactsInTx drops unused workflowAcceptedSnapshotEnvelope blob and Account join for resolveWorkflowRunAccessInTx and resolveWorkflowRunRecipientAccountIdsInTx", async () => {
        const now = new Date();
        const runId = randomUUID();
        await db.automationRun.create({
            data: {
                id: runId,
                accountId: ownerId, linkedAccountId: ownerId,
                originKind: "direct",
                causeKind: null,
                state: "running",
                scheduledAt: now,
                dueAt: now,
                workflowCustodyState: "pending",
                workflowAcceptedSnapshotEnvelope: JSON.stringify({ t: "plain", v: { large: "x".repeat(4096) } }),
            },
        });

        const accessCapture = await captureSql(() =>
            inTx((tx) => resolveWorkflowRunAccessInTx(tx, { actorAccountId: ownerId, runId })),
        );
        expect(accessCapture.result).toEqual({
            ownerAccountId: ownerId,
            level: "owner",
            visibleTeamId: null,
        });
        expect(accessCapture.statements.length).toBeGreaterThan(0);
        expect(countRawSqlMatching(accessCapture.statements, BLOB_COLUMN_RE)).toBe(0);
        expect(countRawSqlMatching(accessCapture.statements, ACCOUNT_TABLE_RE)).toBe(0);
        expect(countTableSql(accessCapture.summary, "Account")).toBe(0);
        expect(countTableSql(accessCapture.summary, "AutomationRun", (fp) => fp.verb === "SELECT")).toBe(1);

        const recipientsCapture = await captureSql(() =>
            inTx((tx) => resolveWorkflowRunRecipientAccountIdsInTx(tx, runId)),
        );
        expect(recipientsCapture.result).toEqual([ownerId]);
        expect(recipientsCapture.statements.length).toBeGreaterThan(0);
        expect(countRawSqlMatching(recipientsCapture.statements, BLOB_COLUMN_RE)).toBe(0);
        expect(countRawSqlMatching(recipientsCapture.statements, ACCOUNT_TABLE_RE)).toBe(0);
        expect(countTableSql(recipientsCapture.summary, "Account")).toBe(0);
        expect(countTableSql(recipientsCapture.summary, "AutomationRun", (fp) => fp.verb === "SELECT")).toBe(1);
    });

    it("preserves account.encryptionMode on replaceWorkflowRunKeyEnvelopesInTx and workflowAcceptedSnapshotEnvelope branching on readWorkflowRunRecipientCensusInTx", async () => {
        const now = new Date();
        const plainRunId = randomUUID();
        await db.automationRun.create({
            data: {
                id: plainRunId,
                accountId: ownerId, linkedAccountId: ownerId,
                originKind: "direct",
                causeKind: null,
                state: "running",
                scheduledAt: now,
                dueAt: now,
                workflowCustodyState: "pending",
                workflowAcceptedSnapshotEnvelope: "{}",
            },
        });

        const replacePlainCapture = await captureSql(() =>
            inTx((tx) =>
                replaceWorkflowRunKeyEnvelopesInTx(tx, {
                    actorAccountId: ownerId,
                    runId: plainRunId,
                    encryptionMode: "plain",
                    expectedDataEncryptionKey: null,
                    recipientKeyEnvelopes: [],
                }),
            ),
        );
        expect(replacePlainCapture.statements.length).toBeGreaterThan(0);
        expect(countRawSqlMatching(replacePlainCapture.statements, BLOB_COLUMN_RE)).toBe(0);
        expect(countRawSqlMatching(replacePlainCapture.statements, ACCOUNT_TABLE_RE)).toBeGreaterThanOrEqual(1);
        expect(countTableSql(replacePlainCapture.summary, "Account")).toBeGreaterThanOrEqual(1);

        const e2eeRunId = randomUUID();
        await db.automationRun.create({
            data: {
                id: e2eeRunId,
                accountId: e2eeOwnerId, linkedAccountId: e2eeOwnerId,
                originKind: "direct",
                causeKind: null,
                state: "running",
                scheduledAt: now,
                dueAt: now,
                workflowCustodyState: "pending",
                workflowAcceptedSnapshotEnvelope: "{}",
            },
        });

        // Proves replaceWorkflowRunKeyEnvelopesInTx still reads account.encryptionMode (e2ee owner without owner key envelope fails closed).
        await expect(
            inTx((tx) =>
                replaceWorkflowRunKeyEnvelopesInTx(tx, {
                    actorAccountId: e2eeOwnerId,
                    runId: e2eeRunId,
                    encryptionMode: "plain",
                    expectedDataEncryptionKey: null,
                    recipientKeyEnvelopes: [],
                }),
            ),
        ).rejects.toMatchObject({ code: "content_unavailable" });

        // Proves readWorkflowRunRecipientCensusInTx still inspects workflowAcceptedSnapshotEnvelope !== null:
        // sealed Team-shared run delegates to readWorkflowRunKeyProjectionInTx (member can read),
        // while unsealed run stays owner-only pre-sealing census (member gets run_not_found, owner gets pre-sealing census).
        const sealedTeamRunId = randomUUID();
        await db.automationRun.create({
            data: {
                id: sealedTeamRunId,
                accountId: ownerId, linkedAccountId: ownerId,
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
        const sealedCensus = await inReadSnapshot((tx) =>
            readWorkflowRunRecipientCensusInTx(tx, {
                actorAccountId: teamMemberId,
                runId: sealedTeamRunId,
                sourceArtifactId: sharedArtifactId,
                visibleTeamId: teamId,
            }),
        );
        expect(sealedCensus.encryptionMode).toBe("plain");
        expect(sealedCensus.recipients.map((r) => r.recipientAccountId).sort()).toEqual([ownerId, teamMemberId].sort());

        const unsealedTeamRunId = randomUUID();
        await db.automationRun.create({
            data: {
                id: unsealedTeamRunId,
                accountId: ownerId, linkedAccountId: ownerId,
                automationId,
                originKind: "automation",
                causeKind: "manual",
                causeOccurredAt: now,
                state: "queued",
                scheduledAt: now,
                dueAt: now,
                sourceArtifactId: sharedArtifactId,
                visibleTeamId: teamId,
                workflowCustodyState: "pending",
                workflowAcceptedSnapshotEnvelope: null,
            },
        });
        await expect(
            inReadSnapshot((tx) =>
                readWorkflowRunRecipientCensusInTx(tx, {
                    actorAccountId: teamMemberId,
                    runId: unsealedTeamRunId,
                    sourceArtifactId: sharedArtifactId,
                    visibleTeamId: teamId,
                }),
            ),
        ).rejects.toMatchObject({ code: "run_not_found" });

        const ownerUnsealedCensus = await inReadSnapshot((tx) =>
            readWorkflowRunRecipientCensusInTx(tx, {
                actorAccountId: ownerId,
                runId: unsealedTeamRunId,
                sourceArtifactId: sharedArtifactId,
                visibleTeamId: teamId,
            }),
        );
        expect(ownerUnsealedCensus.encryptionMode).toBe("plain");
        expect(ownerUnsealedCensus.recipients.map((r) => r.recipientAccountId).sort()).toEqual([ownerId, teamMemberId].sort());
    });

    it("ackWorkflowRunOriginDelivery uses 2 AutomationRun SQL statements on advancing ack, 1 on stale/duplicate ack, handles concurrent race, and preserves typed errors", async () => {
        const now = new Date();
        const runId = randomUUID();
        await db.automationRun.create({
            data: {
                id: runId,
                accountId: ownerId, linkedAccountId: ownerId,
                originKind: "direct",
                causeKind: null,
                state: "succeeded",
                revision: 5,
                originDeliveryAckRevision: 0,
                scheduledAt: now,
                dueAt: now,
                workflowCustodyState: "settled",
                workflowAcceptedSnapshotEnvelope: "{}",
            },
        });

        // 1. Advancing ack (0 -> 3): 1 tx, 2 AutomationRun statements (findFirst + updateMany, 0 trailing findUniqueOrThrow).
        const advanceCapture = await captureSql(() =>
            ackWorkflowRunOriginDelivery({ accountId: ownerId, runId, revision: 3 }),
        );
        expect(advanceCapture.result).toEqual({ acknowledgedRevision: 3 });
        expect(advanceCapture.summary?.txCount).toBe(1);
        expect(countTableSql(advanceCapture.summary, "AutomationRun", (fp) => fp.verb === "SELECT")).toBe(1);
        expect(countTableSql(advanceCapture.summary, "AutomationRun", (fp) => fp.verb === "UPDATE")).toBe(1);
        expect(countTableSql(advanceCapture.summary, "AutomationRun")).toBe(2);
        expect((await db.automationRun.findUniqueOrThrow({ where: { id: runId } })).originDeliveryAckRevision).toBe(3);

        // 2. Duplicate ack (3 <= 3): 1 tx, 1 AutomationRun statement (findFirst only; 0 UPDATE, 0 trailing SELECT).
        const dupCapture = await captureSql(() =>
            ackWorkflowRunOriginDelivery({ accountId: ownerId, runId, revision: 3 }),
        );
        expect(dupCapture.result).toEqual({ acknowledgedRevision: 3 });
        expect(dupCapture.summary?.txCount).toBe(1);
        expect(countTableSql(dupCapture.summary, "AutomationRun", (fp) => fp.verb === "SELECT")).toBe(1);
        expect(countTableSql(dupCapture.summary, "AutomationRun", (fp) => fp.verb === "UPDATE")).toBe(0);
        expect(countTableSql(dupCapture.summary, "AutomationRun")).toBe(1);

        // 3. Stale ack (1 < 3): 1 tx, 1 AutomationRun statement (findFirst only).
        const staleCapture = await captureSql(() =>
            ackWorkflowRunOriginDelivery({ accountId: ownerId, runId, revision: 1 }),
        );
        expect(staleCapture.result).toEqual({ acknowledgedRevision: 3 });
        expect(staleCapture.summary?.txCount).toBe(1);
        expect(countTableSql(staleCapture.summary, "AutomationRun", (fp) => fp.verb === "SELECT")).toBe(1);
        expect(countTableSql(staleCapture.summary, "AutomationRun", (fp) => fp.verb === "UPDATE")).toBe(0);
        expect(countTableSql(staleCapture.summary, "AutomationRun")).toBe(1);

        // 4. Concurrent race (another writer advances originDeliveryAckRevision to 5 between findFirst and updateMany):
        // updateMany returns count === 0 and falls back to findUniqueOrThrow returning the higher committed revision (5).
        const originalTransaction = db.$transaction;
        const mutableDb = db as unknown as { $transaction: typeof db.$transaction };
        mutableDb.$transaction = ((fnOrOps: unknown, options?: unknown) => {
            if (typeof fnOrOps !== "function") {
                return (originalTransaction as (...args: unknown[]) => unknown)(fnOrOps, options);
            }
            return (originalTransaction as unknown as (fn: (tx: typeof db) => Promise<unknown>, opts?: unknown) => Promise<unknown>)(
                async (tx) => {
                    let racedOnce = false;
                    const originalUpdateMany = tx.automationRun.updateMany.bind(tx.automationRun);
                    const raceTx = new Proxy(tx, {
                        get(target, prop, receiver) {
                            if (prop !== "automationRun") return Reflect.get(target, prop, receiver);
                            return new Proxy(target.automationRun, {
                                get(runTarget, runProp, runReceiver) {
                                    if (runProp !== "updateMany") return Reflect.get(runTarget, runProp, runReceiver);
                                    return async (...args: Parameters<typeof originalUpdateMany>) => {
                                        if (!racedOnce) {
                                            racedOnce = true;
                                            await target.automationRun.update({
                                                where: { id: runId },
                                                data: { originDeliveryAckRevision: 5 },
                                            });
                                        }
                                        return originalUpdateMany(...args);
                                    };
                                },
                            });
                        },
                    });
                    return (fnOrOps as (tx: typeof db) => Promise<unknown>)(raceTx);
                },
                options,
            );
        }) as typeof db.$transaction;
        try {
            const raceResult = await ackWorkflowRunOriginDelivery({ accountId: ownerId, runId, revision: 4 });
            expect(raceResult).toEqual({ acknowledgedRevision: 5 });
        } finally {
            mutableDb.$transaction = originalTransaction;
        }
        expect((await db.automationRun.findUniqueOrThrow({ where: { id: runId } })).originDeliveryAckRevision).toBe(5);

        // 5. Invalid, not-found, and cross-account errors remain exact.
        const badRevCapture = await captureSql(async () => {
            await expect(ackWorkflowRunOriginDelivery({ accountId: ownerId, runId, revision: -1 })).rejects.toMatchObject({ code: "invalid_input" });
            await expect(ackWorkflowRunOriginDelivery({ accountId: ownerId, runId, revision: 1.5 })).rejects.toMatchObject({ code: "invalid_input" });
        });
        expect(badRevCapture.summary?.txCount).toBe(0);

        await expect(ackWorkflowRunOriginDelivery({ accountId: ownerId, runId, revision: 6 })).rejects.toMatchObject({ code: "invalid_input" });
        await expect(ackWorkflowRunOriginDelivery({ accountId: strangerId, runId, revision: 5 })).rejects.toMatchObject({ code: "run_not_found" });
        await expect(ackWorkflowRunOriginDelivery({ accountId: ownerId, runId: randomUUID(), revision: 0 })).rejects.toMatchObject({ code: "run_not_found" });

        const nonDeliveryRunId = randomUUID();
        await db.automationRun.create({
            data: {
                id: nonDeliveryRunId,
                accountId: ownerId, linkedAccountId: ownerId,
                originKind: "direct",
                causeKind: null,
                state: "succeeded",
                revision: 2,
                originDeliveryAckRevision: null,
                scheduledAt: now,
                dueAt: now,
                workflowCustodyState: "settled",
                workflowAcceptedSnapshotEnvelope: "{}",
            },
        });
        await expect(ackWorkflowRunOriginDelivery({ accountId: ownerId, runId: nonDeliveryRunId, revision: 1 })).rejects.toMatchObject({ code: "invalid_input" });
    });
});
