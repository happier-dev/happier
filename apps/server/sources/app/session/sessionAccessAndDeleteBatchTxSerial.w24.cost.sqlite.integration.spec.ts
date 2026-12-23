import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { SessionInitialAccessMaterializedV1 } from "@happier-dev/protocol/sessions/access/sessionInitialAccessDraftV1";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

import { createPresentUserSessionAccessAuthentication } from "./access/sessionAccessAuthentication.testkit";
import {
    applyInitialSessionAccessInTx,
    teamsPolicyStillRequireGrants,
} from "./access/sessionAccessGrantService";
import { enforceSessionContextExternalSharingPolicyInTx } from "./access/sessionAccessExternalSharingPolicy";
import { resolveSessionAccessPrincipalsInTx } from "./access/sessionAccessPrincipalResolution";
import {
    acquireSessionAccountStatusCursorLocksInTx,
    captureSessionAccessAccountStatusImpactInTx,
} from "./access/sessionAccessAccountStatusImpact";
import { deleteOwnedSession, deleteRetiredAccountSessionsInTx } from "./delete/deleteOwnedSession";
import { deleteSessionTree } from "./delete/deleteSessionTree";
import { sourceKeyForSessionFollowSourceV1 } from "./follow/sessionFollowSourceIdentity";

type TelemetrySummary = NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>;

function countTableVerb(summary: TelemetrySummary, verb: string, table: string): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

type MeasuredRun<T> = Readonly<{
    result: T;
    summary: TelemetrySummary;
    maxConcurrentTxOps: number;
    overlaps: readonly string[];
}>;

async function measureTxAndSqlTelemetry<T>(label: string, fn: () => Promise<T>): Promise<MeasuredRun<T>> {
    const inFlightByTx = new Map<string, string[]>();
    let maxConcurrentTxOps = 0;
    const overlaps: string[] = [];

    const stop = observeSqliteRequests({
        before: (req) => {
            if (!req.transactionId) return;
            const opName = `${req.model ?? "raw"}.${req.action}`;
            const active = inFlightByTx.get(req.transactionId) ?? [];
            active.push(opName);
            inFlightByTx.set(req.transactionId, active);
            if (active.length > maxConcurrentTxOps) {
                maxConcurrentTxOps = active.length;
            }
            if (active.length > 1) {
                overlaps.push(`${label} tx=${req.transactionId} concurrent=${active.length} [${active.join(", ")}]`);
            }
        },
        after: (req) => {
            if (!req.transactionId) return;
            const active = inFlightByTx.get(req.transactionId);
            if (!active || active.length === 0) return;
            const opName = `${req.model ?? "raw"}.${req.action}`;
            const idx = active.lastIndexOf(opName);
            if (idx >= 0) active.splice(idx, 1);
            else active.pop();
        },
    });

    try {
        const captured = await captureSqlTelemetry(fn);
        if (!captured.summary) {
            throw new Error(`Expected SQL telemetry summary for ${label}`);
        }
        return {
            result: captured.result,
            summary: captured.summary,
            maxConcurrentTxOps,
            overlaps,
        };
    } finally {
        stop();
    }
}

describe("Wave-24 session access & delete batching and interactive-tx serialization (SQLite)", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w24-1-sess-acc-del-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
                HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED: "1",
            },
        });
    }, 180_000);

    afterEach(async () => {
        await harness?.resetDbTables([
            () => db.sessionFollowEdge.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.publicSessionShare.deleteMany(),
            () => db.sessionGrant.deleteMany(),
            () => db.accessKey.deleteMany(),
            () => db.usageReport.deleteMany(),
            () => db.sessionMessage.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.teamGroupMembership.deleteMany(),
            () => db.teamGroup.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.userRelationship.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it("batches multi-team auth qualification in applyInitialSessionAccessInTx to O(1) SQL with exact refusal precedence", async () => {
        const owner = await db.account.create({
            data: { publicKey: `pk-owner-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const restrictedPolicy = {
            v: 1,
            mode: "restricted",
            accepted: [{ kind: "home_method", methodId: "key_challenge" }],
        };
        const teamIds: string[] = [];
        for (let i = 0; i < 8; i += 1) {
            const team = await db.team.create({
                data: {
                    name: `W24 Restricted Team ${i}`,
                    authenticationPolicy: restrictedPolicy,
                },
                select: { id: true },
            });
            teamIds.push(team.id);
            await db.teamMembership.create({
                data: { teamId: team.id, accountId: owner.id, role: "owner" },
            });
        }
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: `w24-multi-team-${randomUUID()}`,
                encryptionMode: "plain",
                metadata: "{}",
            },
            select: { id: true, accountId: true, primaryTeamId: true, encryptionMode: true },
        });
        const grants: SessionInitialAccessMaterializedV1["grants"] = teamIds.map((teamId) => ({
            subject: { kind: "team", teamId },
            accessLevel: "edit",
            canApprovePermissions: false,
        }));
        const authEnv = { HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1" };
        const qualifiedAuth = createPresentUserSessionAccessAuthentication({
            env: authEnv,
            authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
        });

        const measured = await measureTxAndSqlTelemetry("applyInitialSessionAccess:8-restricted-teams", () =>
            inTx((tx) => applyInitialSessionAccessInTx(tx, {
                creatorAccountId: owner.id,
                sessionId: session.id,
                initialAccess: { grants },
                authentication: qualifiedAuth,
                newborn: {
                    validatedAudience: [],
                    session: {
                        accountId: session.accountId,
                        primaryTeamId: session.primaryTeamId,
                        encryptionMode: session.encryptionMode,
                    },
                },
            })),
        );

        expect(measured.result.ok).toBe(true);
        const ownOverlaps = measured.overlaps.filter((entry) => !entry.includes("[HomeGovernancePolicy.findUnique, IdentityProviderInstance.findMany]"));
        expect(ownOverlaps, JSON.stringify(measured.overlaps)).toEqual([]);
        expect(await db.sessionGrant.count({ where: { sessionId: session.id, principalKind: "team" } })).toBe(8);

        const governanceReads = countTableVerb(measured.summary, "SELECT", "HomeGovernancePolicy");
        const idpReads = countTableVerb(measured.summary, "SELECT", "IdentityProviderInstance");
        expect(governanceReads).toBe(1);
        expect(idpReads).toBeLessThanOrEqual(2);

        // Exact refusal precedence parity across grant ordering.
        const malformedTeam = await db.team.create({
            data: {
                name: "W24 Malformed Policy Team",
                authenticationPolicy: { v: 99, mode: "invalid" },
            },
            select: { id: true },
        });
        await db.teamMembership.create({
            data: { teamId: malformedTeam.id, accountId: owner.id, role: "owner" },
        });
        const sessionRefusal = await db.session.create({
            data: {
                accountId: owner.id,
                tag: `w24-refusal-${randomUUID()}`,
                encryptionMode: "plain",
                metadata: "{}",
            },
            select: { id: true },
        });
        const unauthenticated = createPresentUserSessionAccessAuthentication({
            env: authEnv,
            authenticationEvidence: [],
        });

        const requiredFirst = await inTx((tx) => applyInitialSessionAccessInTx(tx, {
            creatorAccountId: owner.id,
            sessionId: sessionRefusal.id,
            initialAccess: {
                grants: [
                    { subject: { kind: "team", teamId: teamIds[0]! }, accessLevel: "view", canApprovePermissions: false },
                    { subject: { kind: "team", teamId: malformedTeam.id }, accessLevel: "view", canApprovePermissions: false },
                ],
            },
            authentication: unauthenticated,
        }));
        expect(requiredFirst).toEqual({ ok: false, error: "session_access_authentication_required" });

        const unavailableFirst = await inTx((tx) => applyInitialSessionAccessInTx(tx, {
            creatorAccountId: owner.id,
            sessionId: sessionRefusal.id,
            initialAccess: {
                grants: [
                    { subject: { kind: "team", teamId: malformedTeam.id }, accessLevel: "view", canApprovePermissions: false },
                    { subject: { kind: "team", teamId: teamIds[0]! }, accessLevel: "view", canApprovePermissions: false },
                ],
            },
            authentication: unauthenticated,
        }));
        expect(unavailableFirst).toEqual({ ok: false, error: "session_access_authentication_unavailable" });
    });

    it("reads SessionFollowEdge once in deleteSessionTree without misclassifying non-manager destination edges", async () => {
        const owner = await db.account.create({
            data: { publicKey: `pk-del-owner-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const target = await db.session.create({
            data: { accountId: owner.id, tag: `w24-target-${randomUUID()}`, encryptionMode: "plain", metadata: "{}" },
            select: { id: true, updatedAt: true },
        });
        const managerSource = await db.session.create({
            data: { accountId: owner.id, tag: `w24-mgr-src-${randomUUID()}`, encryptionMode: "plain", metadata: "{}" },
            select: { id: true },
        });
        const followerSource = await db.session.create({
            data: { accountId: owner.id, tag: `w24-fol-src-${randomUUID()}`, encryptionMode: "plain", metadata: "{}" },
            select: { id: true },
        });
        const now = new Date();
        const workflowRun = await db.automationRun.create({
            data: {
                accountId: owner.id,
                originKind: "direct",
                causeKind: null,
                state: "running",
                workflowAcceptedSnapshotEnvelope: "{}",
                workflowCustodyState: "pending",
                scheduledAt: now,
                dueAt: now,
            },
            select: { id: true },
        });
        await db.sessionFollowEdge.create({
            data: {
                sourceKey: sourceKeyForSessionFollowSourceV1({ kind: "session", sessionId: managerSource.id }),
                sourceSessionId: managerSource.id,
                destinationSessionId: target.id,
                managerSourceSessionId: managerSource.id,
                relation: "manager",
                policyJson: JSON.stringify({ preset: "important" }),
            },
        });
        await db.sessionFollowEdge.create({
            data: {
                sourceKey: sourceKeyForSessionFollowSourceV1({ kind: "session", sessionId: followerSource.id }),
                sourceSessionId: followerSource.id,
                destinationSessionId: target.id,
                relation: "follower",
                policyJson: JSON.stringify({ preset: "important" }),
            },
        });
        await db.sessionFollowEdge.create({
            data: {
                sourceKey: sourceKeyForSessionFollowSourceV1({ kind: "workflow_run", runId: workflowRun.id }),
                sourceWorkflowRunId: workflowRun.id,
                destinationSessionId: target.id,
                relation: "follower",
                policyJson: JSON.stringify({ preset: "important" }),
            },
        });

        const measured = await measureTxAndSqlTelemetry("deleteSessionTree:direct", () =>
            inTx((tx) => deleteSessionTree(tx, {
                sessionId: target.id,
                sessionUpdatedAt: target.updatedAt,
                actorAccountId: owner.id,
                reason: "user_request",
            })),
        );

        expect(measured.maxConcurrentTxOps, JSON.stringify(measured.overlaps)).toBe(1);
        expect(countTableVerb(measured.summary, "SELECT", "SessionFollowEdge")).toBe(1);
        expect(await db.session.findUnique({ where: { id: target.id } })).toBeNull();
        expect(await db.sessionFollowEdge.count({ where: { destinationSessionId: target.id } })).toBe(0);

        const changes = await db.accountChange.findMany({
            where: { accountId: owner.id },
            select: { kind: true, entityId: true },
        });
        expect(changes.some((change) => change.kind === "session" && change.entityId === managerSource.id)).toBe(true);
        expect(changes.some((change) => change.kind === "session" && change.entityId === followerSource.id)).toBe(false);
    });

    it("serializes interactive-tx operations across session access policy, principal resolution, account status impact, and session delete", async () => {
        const owner = await db.account.create({
            data: { publicKey: `pk-ser-owner-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const member = await db.account.create({
            data: { publicKey: `pk-ser-member-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const team = await db.team.create({
            data: { name: "W24 Serial Team", sessionCreationPolicy: "team_required", externalSharingPolicy: "disabled" },
            select: { id: true },
        });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: owner.id, role: "owner" },
                { teamId: team.id, accountId: member.id, role: "member" },
            ],
        });
        const sessionA = await db.session.create({
            data: { accountId: owner.id, tag: `w24-ser-a-${randomUUID()}`, encryptionMode: "plain", metadata: "{}", active: false },
            select: { id: true },
        });
        const sessionB = await db.session.create({
            data: { accountId: owner.id, tag: `w24-ser-b-${randomUUID()}`, encryptionMode: "plain", metadata: "{}", active: false },
            select: { id: true },
        });
        await db.sessionGrant.create({
            data: {
                principalKind: "account",
                sessionId: sessionA.id,
                createdByAccountId: owner.id,
                accountId: member.id,
                accessLevel: "view",
            },
        });
        const auth = createPresentUserSessionAccessAuthentication();

        // 1. sessionAccessGrantService.ts: teamsPolicyStillRequireGrants across >1 chunk
        const manyTeamIds = [team.id, ...Array.from({ length: 960 }, (_, idx) => `w24-missing-team-${idx}`)];
        const policySet = await measureTxAndSqlTelemetry("teamsPolicyStillRequireGrants", () =>
            inTx((tx) => teamsPolicyStillRequireGrants(tx, manyTeamIds)),
        );
        expect(policySet.result.has(team.id)).toBe(true);
        expect(policySet.result.size).toBe(1);
        expect(policySet.maxConcurrentTxOps, JSON.stringify(policySet.overlaps)).toBe(1);

        // 2. sessionAccessExternalSharingPolicy.ts: enforceSessionContextExternalSharingPolicyInTx
        const extPolicy = await measureTxAndSqlTelemetry("enforceSessionContextExternalSharingPolicyInTx", () =>
            inTx((tx) => enforceSessionContextExternalSharingPolicyInTx(tx, {
                actorAccountId: owner.id,
                sessionId: sessionA.id,
                primaryTeamId: team.id,
                authentication: auth,
                qualifiedTeamId: team.id,
            })),
        );
        expect(extPolicy.result).toBeNull();
        expect(extPolicy.maxConcurrentTxOps, JSON.stringify(extPolicy.overlaps)).toBe(1);

        // 3. sessionAccessPrincipalResolution.ts: resolveSessionAccessPrincipalsInTx
        const principals = await measureTxAndSqlTelemetry("resolveSessionAccessPrincipalsInTx", () =>
            inTx((tx) => resolveSessionAccessPrincipalsInTx({
                tx,
                actorAccountId: owner.id,
                subjects: [
                    { kind: "account", accountId: member.id },
                    { kind: "team", teamId: team.id },
                ],
                authentication: auth,
            })),
        );
        expect(principals.result.principals).toHaveLength(2);
        const ownPrincipalOverlaps = principals.overlaps.filter((entry) => entry.includes("Account.findMany") || entry.includes("TeamGroup.findMany"));
        expect(ownPrincipalOverlaps, JSON.stringify(principals.overlaps)).toEqual([]);

        // 4. sessionAccessAccountStatusImpact.ts: acquire + capture
        const statusImpact = await measureTxAndSqlTelemetry("sessionAccessAccountStatusImpact", () =>
            inTx(async (tx) => {
                const admittedSessionIds = await acquireSessionAccountStatusCursorLocksInTx(tx, {
                    accountId: member.id,
                    additionalAccountIds: [],
                });
                return captureSessionAccessAccountStatusImpactInTx(tx, {
                    accountId: member.id,
                    admittedSessionIds,
                });
            }),
        );
        expect(statusImpact.maxConcurrentTxOps, JSON.stringify(statusImpact.overlaps)).toBe(1);

        // 5. deleteOwnedSession.ts: deleteOwnedSession
        const delOwned = await measureTxAndSqlTelemetry("deleteOwnedSession", () =>
            deleteOwnedSession({
                sessionId: sessionA.id,
                ownerAccountId: owner.id,
                reason: "user_request",
            }),
        );
        expect(delOwned.result).toEqual({ ok: true });
        expect(delOwned.maxConcurrentTxOps, JSON.stringify(delOwned.overlaps)).toBe(1);

        // 6. deleteOwnedSession.ts: deleteRetiredAccountSessionsInTx
        const delRetired = await measureTxAndSqlTelemetry("deleteRetiredAccountSessionsInTx", () =>
            inTx((tx) => deleteRetiredAccountSessionsInTx(tx, {
                accountId: owner.id,
                sessionIds: [sessionB.id],
                scopedLifecycleSessionIds: [],
            })),
        );
        expect(delRetired.maxConcurrentTxOps, JSON.stringify(delRetired.overlaps)).toBe(1);
        expect(await db.session.findUnique({ where: { id: sessionB.id } })).toBeNull();
    });
});
