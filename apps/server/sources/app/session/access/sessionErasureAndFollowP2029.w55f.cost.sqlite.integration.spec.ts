import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

import { eraseSessionAccessGrantsForAccountInTx } from "./sessionAccessGrantService";
import { resolveAccessTransitionProjectionSessionIdsInTx } from "./sessionAccessTransitionEffects";
import {
    projectSessionManagerForRowsInTx,
    readSessionPendingReviewRunCountsInTx,
} from "../awareness/sessionManagerProjection";
import { listQueuedExecutionRunPendingTargetsForSessions } from "../pending/queuedExecutionRunPendingTargets";

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe("W55-F Pillar 2: Session access-grant erasure N+1 & Follow-edge/Pending P2029 cost contracts", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w55f-session-cost-",
            initAuth: false,
            env: {
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });
    }, 180_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("batches eraseSessionAccessGrantsForAccountInTx across team, received direct, and authored direct grants", async () => {
        const owner = await db.account.create({
            data: { publicKey: `w55f-erasure-owner-${randomUUID()}`, encryptionMode: "plain" },
        });
        const erased = await db.account.create({
            data: { publicKey: `w55f-erasure-target-${randomUUID()}`, encryptionMode: "plain" },
        });
        const bystander = await db.account.create({
            data: { publicKey: `w55f-erasure-bystander-${randomUUID()}`, encryptionMode: "plain" },
        });
        const team = await db.team.create({ data: { name: "W55F Session Erasure Team" } });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: owner.id, role: "owner", status: "active" },
                { teamId: team.id, accountId: bystander.id, role: "member", status: "active" },
            ],
        });

        const TEAM_GRANT_SESSIONS = 12;
        const RECEIVED_DIRECT_SESSIONS = 10;
        const AUTHORED_DIRECT_SESSIONS = 6;

        const teamGrantSessionIds: string[] = [];
        for (let i = 0; i < TEAM_GRANT_SESSIONS; i++) {
            const s = await db.session.create({
                data: { accountId: owner.id, tag: `team-s-${i}-${randomUUID()}`, metadata: "{}", encryptionMode: "plain" },
            });
            teamGrantSessionIds.push(s.id);
            await db.sessionGrant.create({
                data: {
                    sessionId: s.id,
                    principalKind: "team",
                    teamId: team.id,
                    createdByAccountId: erased.id,
                    accessLevel: "view",
                    effectiveAt: new Date(),
                },
            });
        }

        const receivedSessionIds: string[] = [];
        for (let i = 0; i < RECEIVED_DIRECT_SESSIONS; i++) {
            const s = await db.session.create({
                data: { accountId: owner.id, tag: `recv-s-${i}-${randomUUID()}`, metadata: "{}", encryptionMode: "plain" },
            });
            receivedSessionIds.push(s.id);
            await db.sessionGrant.create({
                data: {
                    sessionId: s.id,
                    principalKind: "account",
                    accountId: erased.id,
                    createdByAccountId: owner.id,
                    accessLevel: "edit",
                },
            });
        }

        const authoredDirectSessionIds: string[] = [];
        for (let i = 0; i < AUTHORED_DIRECT_SESSIONS; i++) {
            const s = await db.session.create({
                data: { accountId: owner.id, tag: `auth-s-${i}-${randomUUID()}`, metadata: "{}", encryptionMode: "plain" },
            });
            authoredDirectSessionIds.push(s.id);
            await db.sessionGrant.create({
                data: {
                    sessionId: s.id,
                    principalKind: "account",
                    accountId: bystander.id,
                    createdByAccountId: erased.id,
                    accessLevel: "view",
                },
            });
        }

        const t0 = performance.now();
        const { summary } = await captureSqlTelemetry(() =>
            inTx((tx) => eraseSessionAccessGrantsForAccountInTx(tx, { accountId: erased.id })),
        );
        const durationMs = Number((performance.now() - t0).toFixed(2));

        const shareUpdates = countTableVerb(summary!, "UPDATE", "SessionShare");
        const shareDeletes = countTableVerb(summary!, "DELETE", "SessionShare");
        const shareSelects = countTableVerb(summary!, "SELECT", "SessionShare");
        const teamMembershipSelects = countTableVerb(summary!, "SELECT", "TeamMembership");
        const sessionSelects = countTableVerb(summary!, "SELECT", "Session");
        console.log("[W55F-P2-ERASURE]", JSON.stringify({
            durationMs,
            totalQueries: summary!.sqlCount,
            ormQueries: summary!.ormCount,
            shareUpdates,
            shareDeletes,
            shareSelects,
            teamMembershipSelects,
            sessionSelects,
            fingerprints: summary!.sqlFingerprints,
        }));

        // Verify exact semantic preservation
        const remainingTeamGrants = await db.sessionGrant.findMany({
            where: { sessionId: { in: teamGrantSessionIds }, principalKind: "team" },
            select: { createdByAccountId: true },
        });
        expect(remainingTeamGrants).toHaveLength(TEAM_GRANT_SESSIONS);
        expect(remainingTeamGrants.every((g) => g.createdByAccountId === owner.id)).toBe(true);

        const remainingReceived = await db.sessionGrant.findMany({
            where: { sessionId: { in: receivedSessionIds }, principalKind: "account", accountId: erased.id },
        });
        expect(remainingReceived).toHaveLength(0);

        const remainingAuthoredDirect = await db.sessionGrant.findMany({
            where: { sessionId: { in: authoredDirectSessionIds }, principalKind: "account", accountId: bystander.id },
            select: { createdByAccountId: true },
        });
        expect(remainingAuthoredDirect).toHaveLength(AUTHORED_DIRECT_SESSIONS);
        expect(remainingAuthoredDirect.every((g) => g.createdByAccountId === owner.id)).toBe(true);

        // BEFORE: 531 total queries (386 ORM), 18 UPDATE SessionShare, 10 DELETE SessionShare,
        //         60 SELECT SessionShare, 42 SELECT TeamMembership, 108 SELECT Session.
        // AFTER: <= 240 total queries, <= 2 UPDATE SessionShare, 1 DELETE SessionShare,
        //        <= 6 SELECT SessionShare, <= 4 SELECT TeamMembership, <= 50 SELECT Session.
        expect(shareUpdates).toBeLessThanOrEqual(2);
        expect(shareDeletes).toBe(1);
        expect(shareSelects).toBeLessThanOrEqual(6);
        expect(teamMembershipSelects).toBeLessThanOrEqual(4);
        expect(sessionSelects).toBeLessThanOrEqual(50);
        expect(summary!.sqlCount).toBeLessThanOrEqual(240);
    });

    it("handles >500/>1000 session IDs without SQLite P2029 in transition projection, manager projection, review counts, and pending targets", async () => {
        const account = await db.account.create({
            data: { publicKey: `w55f-p2029-sess-${randomUUID()}`, encryptionMode: "plain" },
        });
        const managerSession = await db.session.create({
            data: { accountId: account.id, tag: `mgr-${randomUUID()}`, metadata: "{}", encryptionMode: "plain" },
        });
        const workerSession = await db.session.create({
            data: { accountId: account.id, tag: `wrk-${randomUUID()}`, metadata: "{}", encryptionMode: "plain" },
        });
        await db.sessionFollowEdge.create({
            data: {
                sourceKey: `session:${workerSession.id}`,
                sourceSessionId: workerSession.id,
                destinationSessionId: managerSession.id,
                relation: "manager",
                managerSourceSessionId: workerSession.id,
                policyJson: JSON.stringify({ v: 1, mode: "all" }),
            },
        });
        await db.sessionPendingMessage.create({
            data: {
                sessionId: managerSession.id,
                localId: `pend-${randomUUID()}`,
                content: { t: "plain", v: { text: "hello" } },
                requestedAction: { kind: "send_message" },
                position: 1,
                status: "queued",
                targetExecutionRunId: "run_w55f_test_1",
            },
        });

        // 1,050 session IDs exceeds BOTH the 500-session OR-doubling SQLite P2029 cliff AND the 999 single-IN cliff
        const syntheticIds = Array.from({ length: 1_048 }, (_, i) => `sess_synthetic_w55f_${i}`);
        const allIds = [managerSession.id, workerSession.id, ...syntheticIds];

        const t0 = performance.now();
        const transitionIds = await inTx((tx) => resolveAccessTransitionProjectionSessionIdsInTx(tx, allIds));
        expect(transitionIds).toContain(managerSession.id);
        expect(transitionIds).toContain(workerSession.id);

        const reviewCounts = await inTx((tx) => readSessionPendingReviewRunCountsInTx(tx, allIds));
        expect(reviewCounts.size).toBe(0);

        const managerRows = allIds.map((id) => ({ id, accountId: account.id }));
        const projected = await inTx((tx) =>
            projectSessionManagerForRowsInTx(tx, {
                accountId: account.id,
                authentication: { authority: "present_user", env: process.env, authenticationEvidence: undefined },
                sessions: managerRows,
                accessMode: "legacy_owner_or_direct",
                nowMs: Date.now(),
                ruleReceiverCounts: null,
            }),
        );
        const managerProj = projected.find((row) => row.id === managerSession.id);
        expect(managerProj?.managedSessions?.total).toBe(1);

        const pendingTargets = await listQueuedExecutionRunPendingTargetsForSessions({
            accountId: account.id,
            sessionIds: allIds,
        });
        expect(pendingTargets).toEqual([{ sessionId: managerSession.id, runId: "run_w55f_test_1" }]);
        const durationMs = Number((performance.now() - t0).toFixed(2));
        console.log("[W55F-P2-P2029]", JSON.stringify({
            sessionCount: allIds.length,
            durationMs,
            transitionIdsCount: transitionIds.length,
            managedTotal: managerProj?.managedSessions?.total,
            pendingTargetsCount: pendingTargets.length,
        }));
    });
});
