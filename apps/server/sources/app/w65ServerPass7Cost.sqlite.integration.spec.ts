import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as privacyKit from "privacy-kit";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol/storage/artifactStoredContent";
import { sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";
import tweetnacl from "tweetnacl";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

import { applySessionArchiveTransitionToManagerInTx } from "@/app/session/follow/sessionManagerService";
import { migrateDiscussionAccountEncryptionInTx } from "@/app/discussions/accountEncryptionMigration";
import { setHomeRoleInTx } from "@/app/home/governance/homeGovernanceService";
import { reconcileMachineRecoveryNoticeRequestsInTx } from "@/app/activity/remoteAlerts/submitMachineRemoteAlerts";
import { readSessionAccessProjectionContextInTx } from "@/app/session/access/sessionAccess";
import { readMachineAvailabilityStates } from "@/app/machines/machineStateGuards";
import { readSessionMessagePageActivity } from "@/app/api/routes/session/readSessionMessagePageActivity";
import {
    readStagedCollectionPreparationPluginIdsTx,
    retirePluginCollectionCandidatePreparationStagesTx,
} from "@/app/plugins/data/collections/candidatePreparationLifecycle";
import { validateUsername, resolveUsernamePolicyFromEnv } from "@/app/social/usernamePolicy";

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
    const withoutStrings = sql.replace(/'(?:''|[^'])*'/g, "''");
    let count = 0;
    for (let i = 0; i < withoutStrings.length; i += 1) {
        if (withoutStrings.charCodeAt(i) === 63) count += 1;
    }
    return count;
}

describe("W65-SERVER-P7 Scale-to-500k SQL N+1, Redundant Reads, SQLite P2029 & Hot-Path Allocations (Pass #7)", () => {
    let harness: LightSqliteHarness | undefined;
    let maxObservedBinds = 0;
    let maxObservedSql = "";
    const homeId = `srv_${"b".repeat(32)}`;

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
        vi.stubEnv("HAPPIER_SERVER_IDENTITY_ID", homeId);
        vi.stubEnv("HAPPIER_CLOUD_SANDBOX_POOL_ENABLED", "true");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w65-srv-p7-",
            initAuth: true,
            initEncrypt: true,
            initFiles: false,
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
                HAPPIER_SERVER_IDENTITY_ID: homeId,
                HAPPIER_CLOUD_SANDBOX_POOL_ENABLED: "true",
            },
        });
    }, 180_000);

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("1. Manager unarchive batches SessionFollowEdge UPDATEs across 15 managed children (15 -> 1 UPDATE)", async () => {
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        // applySessionArchiveTransitionToManagerInTx with 15 managed children sharing frontier state -> 1 UPDATE (not 15)
        const lead = await db.session.create({
            data: { accountId: account.id, tag: `w65-lead-${randomUUID()}`, encryptionMode: "plain", metadata: "{}" },
            select: { id: true },
        });
        const childIds: string[] = [];
        for (let i = 0; i < 15; i += 1) {
            const child = await db.session.create({
                data: {
                    accountId: account.id,
                    tag: `w65-child-${i}-${randomUUID()}`,
                    encryptionMode: "plain",
                    metadata: "{}",
                    seq: 5,
                    agentStateVersion: 3,
                },
                select: { id: true },
            });
            childIds.push(child.id);
        }
        const attachedAt = new Date();
        await db.sessionFollowEdge.createMany({
            data: childIds.map((sourceSessionId) => ({
                sourceKey: `session:${sourceSessionId}`,
                sourceSessionId,
                destinationSessionId: lead.id,
                relation: "manager",
                managerSourceSessionId: sourceSessionId,
                attachedAt,
                policyJson: JSON.stringify({ v: 1, mode: "all" }),
                deliveredTranscriptSeq: 0,
                deliveredReadyEventSeq: 0,
                deliveredAgentStateVersion: 0,
            })),
        });

        resetBindTracker();
        const { summary: unarchiveSummary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                applySessionArchiveTransitionToManagerInTx(tx, {
                    sessionId: lead.id,
                    wasArchived: true,
                    isArchived: false,
                }),
            ),
        );
        expectPortableBindCeiling("applySessionArchiveTransitionToManagerInTx(15 children)");
        expect(countTableVerb(unarchiveSummary!, "UPDATE", "SessionFollowEdge")).toBe(1);
        const updatedEdges = await db.sessionFollowEdge.findMany({
            where: { destinationSessionId: lead.id, relation: "manager" },
            select: { deliveredTranscriptSeq: true, deliveredAgentStateVersion: true },
        });
        expect(updatedEdges).toHaveLength(15);
        expect(updatedEdges.every((e) => e.deliveredTranscriptSeq === 5 && e.deliveredAgentStateVersion === 2)).toBe(true);
    });

    it("2. Discussion account encryption migration batches DiscussionKeyEnvelope DELETEs across N discussions (N->1)", async () => {
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "e2ee" },
            select: { id: true },
        });
        const keyPair = tweetnacl.box.keyPair();
        const e2eeKeyBytes = sealEncryptedDataKeyEnvelopeV1({
            purpose: "discussion",
            suite: "legacy",
            dataKey: new Uint8Array(32).fill(7),
            recipientPublicKey: keyPair.publicKey,
            randomBytes: (length) => tweetnacl.randomBytes(length),
        });
        const e2eeKeyB64 = privacyKit.encodeBase64(e2eeKeyBytes);
        const discussionIds: string[] = [];
        for (let i = 0; i < 10; i += 1) {
            const d = await db.discussion.create({
                data: {
                    ownerAccountId: account.id,
                    createdByAccountId: account.id,
                    creationLocalId: `w65-disc-${i}-${randomUUID()}`,
                    creationEqualityEvidenceV1: {},
                    encryptionMode: "e2ee",
                    dataEncryptionKey: e2eeKeyBytes,
                    titleContent: { t: "encrypted", c: "Y2lwaGVydGV4dA==" },
                    lastMessageAt: new Date(),
                },
                select: { id: true },
            });
            discussionIds.push(d.id);
        }

        resetBindTracker();
        const { result, summary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                migrateDiscussionAccountEncryptionInTx(tx, {
                    accountId: account.id,
                    fromMode: "e2ee",
                    toMode: "plain",
                    directive: {
                        items: discussionIds.map((discussionId, i) => ({
                            discussionId,
                            expectedDataEncryptionKey: e2eeKeyB64,
                            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                            expectedTitleContent: { t: "encrypted", c: "Y2lwaGVydGV4dA==" },
                            titleContent: { t: "plain", v: { v: 1, title: `Discussion ${i}` } },
                            messages: [],
                            recipientKeyEnvelopes: [],
                        })),
                    },
                }),
            ),
        );
        expect(result.status).toBe("applied");
        expectPortableBindCeiling("migrateDiscussionAccountEncryptionInTx(10 discussions)");
        // Batched across all 10 non-task discussions: 1 DELETE (not 10)
        expect(countTableVerb(summary!, "DELETE", "DiscussionKeyEnvelope")).toBe(1);
    });

    it("3. setHomeRoleInTx reuses Account.update returning row without redundant post-write Account SELECT", async () => {
        const owner = await db.account.create({
            data: { encryptionMode: "plain", homeRole: "owner", status: "active" },
            select: { id: true },
        });
        const member = await db.account.create({
            data: { encryptionMode: "plain", homeRole: "member", status: "active", name: "Alice Member" },
            select: { id: true },
        });

        // Baseline: compare SELECT count on Account for a real role transition vs no-op.
        // Before fix, role change did update() + findUniqueOrThrow() -> 1 extra Account SELECT.
        resetBindTracker();
        const { result: changed, summary: changedSummary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                setHomeRoleInTx(tx, {
                    actorAccountId: owner.id,
                    targetAccountId: member.id,
                    homeRole: "admin",
                    env: process.env,
                    emailDeliveryReady: false,
                }),
            ),
        );
        expect(changed.status).toBe("ok");
        if (changed.status === "ok") {
            expect(changed.result.account.homeRole).toBe("admin");
            expect(changed.result.account.accountId).toBe(member.id);
        }

        // Verify no-op (already admin) still succeeds cleanly
        const { result: noop, summary: noopSummary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                setHomeRoleInTx(tx, {
                    actorAccountId: owner.id,
                    targetAccountId: member.id,
                    homeRole: "admin",
                    env: process.env,
                    emailDeliveryReady: false,
                }),
            ),
        );
        expect(noop.status).toBe("ok");

        // On role change, Account SELECT count must NOT exceed the extra target fetch:
        // update(... select: HOME_ACCOUNT_ROW_SELECT) eliminates the post-write Account.findUniqueOrThrow.
        // Specifically: the no-op path skips ownership check + update + broadcast, so compare directly against
        // exact expected Account SELECTs on role change (actor/target auth + ownership check + active owner count + auth projection <= 5;
        // before fix it is 1 higher because of the unconditional post-write findUniqueOrThrow).
        const changedSelects = countTableVerb(changedSummary!, "SELECT", "Account");
        const noopSelects = countTableVerb(noopSummary!, "SELECT", "Account");
        expect(noopSelects).toBe(7);
        // Eliminating the unconditional post-write Account.findUniqueOrThrow cuts role-change Account SELECTs from 11 -> 10.
        expect(changedSelects).toBeLessThanOrEqual(10);
    });

    it("4. SQLite P2029 (>999 bind parameter) cliffs across 1,050 IDs stay <=999 binds and preserve exact semantics", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
        });
        const ids1050 = Array.from({ length: 1_050 }, (_, i) => `w65-id-${String(i).padStart(4, "0")}`);

        // 4a: submitMachineRemoteAlerts.reconcileMachineRecoveryNoticeRequestsInTx with 1,050 machineIds
        const prefix = `machine-remote-alert:recovery:${JSON.stringify(account.id)}:`;
        const keptKey = `${prefix}${JSON.stringify(ids1050[1_049])}`;
        const staleKey1 = `${prefix}${JSON.stringify("stale-machine-1")}`;
        const staleKey2 = `${prefix}${JSON.stringify("stale-machine-2")}`;
        await db.simpleCache.createMany({
            data: [
                { key: keptKey, value: "pending" },
                { key: staleKey1, value: "pending" },
                { key: staleKey2, value: "pending" },
            ],
        });
        resetBindTracker();
        await inTx((tx) =>
            reconcileMachineRecoveryNoticeRequestsInTx({
                tx,
                accountId: account.id,
                previousPolicy: {
                    v: 1,
                    policy: {
                        machineOffline: { enabled: true, machineIds: ids1050 },
                        attention: { enabled: false },
                    },
                },
                nextPolicy: {
                    machineOffline: { enabled: true, machineIds: ids1050 },
                    attention: { enabled: false },
                } as any,
            }),
        );
        expectPortableBindCeiling("reconcileMachineRecoveryNoticeRequestsInTx(1,050 machineIds)");
        const remainingKeys = (
            await db.simpleCache.findMany({ where: { key: { startsWith: prefix } }, select: { key: true } })
        ).map((r) => r.key);
        expect(remainingKeys).toEqual([keptKey]);

        // 4b: sessionAccess.readSessionAccessProjectionContextInTx with 1,050 accountIds
        const memberAcc = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const team = await db.team.create({ data: { name: `w65-team-${randomUUID()}` }, select: { id: true } });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: memberAcc.id, role: "member", status: "active" },
        });
        resetBindTracker();
        const emptyCtx = await inTx((tx) => readSessionAccessProjectionContextInTx(tx, ids1050));
        expectPortableBindCeiling("readSessionAccessProjectionContextInTx(1,050 non-members)");
        expect(emptyCtx).toEqual({ withoutTeamMemberships: true });

        resetBindTracker();
        const matchedCtx = await inTx((tx) =>
            readSessionAccessProjectionContextInTx(tx, [...ids1050.slice(0, 1_049), memberAcc.id]),
        );
        expectPortableBindCeiling("readSessionAccessProjectionContextInTx(1,050 with match at end)");
        expect(matchedCtx).toEqual({});

        // 4c: machineStateGuards.readMachineAvailabilityStates with 1,050 machineIds
        const liveMachineId = ids1050[1_049]!;
        await db.machine.create({
            data: { id: liveMachineId, accountId: account.id, metadata: "{}", active: true },
        });
        resetBindTracker();
        const states = await readMachineAvailabilityStates({ accountId: account.id, machineIds: ids1050 });
        expectPortableBindCeiling("readMachineAvailabilityStates(1,050 machineIds)");
        expect(states.get(liveMachineId)).toBe("available");
        expect(states.get(ids1050[0]!)).toBe("missing");

        // 4d: readSessionMessagePageActivity with 1,050 localIds
        const sess = await db.session.create({
            data: { accountId: account.id, tag: `w65-act-${randomUUID()}`, encryptionMode: "plain", metadata: "{}" },
            select: { id: true },
        });
        resetBindTracker();
        const activity = await inTx((tx) =>
            readSessionMessagePageActivity(tx, {
                sessionId: sess.id,
                includeActivity: true,
                messages: ids1050.map((localId) => ({ localId })),
            }),
        );
        expectPortableBindCeiling("readSessionMessagePageActivity(1,050 localIds)");
        expect(activity.activity?.pendingCount).toBe(0);
        expect(activity.pendingOwnsTranscriptLocalIds.size).toBe(0);

        // 4e: candidatePreparationLifecycle (readStaged + retire) with 1,050 pluginIds / sourceRowDbIds
        resetBindTracker();
        const stagedPlugins = await inTx((tx) =>
            readStagedCollectionPreparationPluginIdsTx({
                tx,
                accountId: account.id,
                pluginIds: ids1050,
            }),
        );
        expectPortableBindCeiling("readStagedCollectionPreparationPluginIdsTx(1,050 pluginIds)");
        expect(stagedPlugins).toEqual([]);

        resetBindTracker();
        await inTx((tx) =>
            retirePluginCollectionCandidatePreparationStagesTx({
                tx,
                accountId: account.id,
                sourceRowDbIds: ids1050,
            }),
        );
        expectPortableBindCeiling("retirePluginCollectionCandidatePreparationStagesTx(1,050 sourceRowDbIds)");
    });

    it("5. Hot-path usernamePolicy default validation allocates 0 dynamic RegExps", () => {
        const OriginalRegExp = globalThis.RegExp;
        let constructedCount = 0;
        const SpyRegExp = function (pattern: string | RegExp, flags?: string) {
            constructedCount += 1;
            return new OriginalRegExp(pattern, flags);
        } as unknown as RegExpConstructor;
        vi.stubGlobal("RegExp", SpyRegExp);

        for (let i = 0; i < 10; i += 1) {
            const result = validateUsername(`alice_${i}`, {});
            expect(result).toEqual({ ok: true, username: `alice_${i}` });
            const policy = resolveUsernamePolicyFromEnv({});
            expect(policy.minLen).toBe(3);
        }
        // Default env must reuse module-hoisted RegExp literal: 0 dynamic compilations (was 20)
        expect(constructedCount).toBe(0);

        // Custom regex still compiles and enforces accurately
        const customOk = validateUsername("abc", { FRIENDS_USERNAME_REGEX: "^[a-c]+$" });
        const customBad = validateUsername("xyz", { FRIENDS_USERNAME_REGEX: "^[a-c]+$" });
        expect(customOk).toEqual({ ok: true, username: "abc" });
        expect(customBad).toEqual({ ok: false });
        expect(constructedCount).toBe(2);
    });
});
