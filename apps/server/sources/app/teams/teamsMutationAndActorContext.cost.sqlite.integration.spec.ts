import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { acquireAccountSessionOwnerMetadataFencesInTx } from "@/app/encryption/accountSessionOwnerMetadataFence";

import { readActiveTeamMembershipsInTx, resolveTeamActorContextsInTx } from "./actorContext";
import { acquireTeamMutationAccountAdmissionInTx, withTeamSessionAccessEffectsInTx } from "./memberships/sessionAccessEffects";

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>,
    verb: string,
    table: string,
): number {
    const normalizedVerb = verb.toUpperCase();
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb.toUpperCase() === normalizedVerb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe("Teams actorContext, Account SQLite fence, and admission cost contract (SQLite integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w35b-teams-actor-fence-admission-",
            initAuth: false,
        });
    }, 180_000);

    afterEach(async () => {
        await db.teamGroup.deleteMany();
        await db.teamMembership.deleteMany();
        await db.team.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        if (harness) await harness.close();
    });

    it("resolves N=500 active Team membership pairs without P2029 parameter-limit crash and filters cross-product pairs", async () => {
        const pairCount = 500;
        const accountIds: string[] = [];
        const teamIds: string[] = [];
        const accountData = Array.from({ length: pairCount }, (_, index) => {
            const id = `acc-${String(index).padStart(4, "0")}-${randomUUID().slice(0, 6)}`;
            accountIds.push(id);
            return {
                id,
                publicKey: `pk-${id}`,
                status: index % 50 === 0 ? ("suspended" as const) : ("active" as const),
            };
        });
        const teamData = Array.from({ length: pairCount }, (_, index) => {
            const id = `team-${String(index).padStart(4, "0")}-${randomUUID().slice(0, 6)}`;
            teamIds.push(id);
            return { id, name: `Team ${index}` };
        });
        await db.account.createMany({ data: accountData });
        await db.team.createMany({ data: teamData });

        // Each team[i] has account[i] (active except every 25th suspended),
        // PLUS an unrequested cross-product membership (team[i], account[(i+1)%N])
        // to prove the in-memory pair filter rejects unrequested cross-products.
        const membershipsData = Array.from({ length: pairCount }, (_, index) => ({
            teamId: teamIds[index]!,
            accountId: accountIds[index]!,
            role: "member" as const,
            status: index % 25 === 1 ? ("suspended" as const) : ("active" as const),
        }));
        const crossMembershipsData = Array.from({ length: 20 }, (_, index) => ({
            teamId: teamIds[index]!,
            accountId: accountIds[index + 1]!,
            role: "member" as const,
            status: "active" as const,
        }));
        await db.teamMembership.createMany({ data: [...membershipsData, ...crossMembershipsData] });

        const requestedPairs = Array.from({ length: pairCount }, (_, index) => ({
            teamId: teamIds[index]!,
            accountId: accountIds[index]!,
        }));

        const { result, summary } = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) => readActiveTeamMembershipsInTx(tx, { memberships: requestedPairs })),
        );

        let expectedActive = 0;
        for (let index = 0; index < pairCount; index += 1) {
            const shouldBeActive = index % 50 !== 0 && index % 25 !== 1;
            const teamSet = result.get(teamIds[index]!);
            if (shouldBeActive) {
                expectedActive += 1;
                expect(teamSet?.has(accountIds[index]!)).toBe(true);
            } else {
                expect(teamSet?.has(accountIds[index]!) ?? false).toBe(false);
            }
            // Cross-product unrequested membership must NOT leak into the result.
            if (index < 20) {
                expect(teamSet?.has(accountIds[index + 1]!) ?? false).toBe(false);
            }
        }
        expect(expectedActive).toBe(470);
        expect(summary?.ormCount ?? Infinity).toBeLessThanOrEqual(4);
    });

    it("resolves N=50 Team actor contexts with grouped owner counts and bounded O(1) SQL", async () => {
        const ownerIds = Array.from({ length: 4 }, (_, i) => `owner-${i}-${randomUUID().slice(0, 6)}`);
        const suspendedOwnerId = `owner-susp-${randomUUID().slice(0, 6)}`;
        await db.account.createMany({
            data: [
                ...ownerIds.map((id) => ({ id, publicKey: `pk-${id}`, status: "active" as const })),
                { id: suspendedOwnerId, publicKey: `pk-${suspendedOwnerId}`, status: "suspended" as const },
            ],
        });
        const teamIds = Array.from({ length: 50 }, (_, i) => `ctx-team-${i}-${randomUUID().slice(0, 6)}`);
        await db.team.createMany({ data: teamIds.map((id, i) => ({ id, name: `Context Team ${i}` })) });
        await db.teamMembership.createMany({
            data: teamIds.flatMap((teamId, idx) => [
                // Team 0 has no active owners (only a suspended account owner) to verify ownerRequired=true.
                ...(idx === 0
                    ? [{ teamId, accountId: suspendedOwnerId, role: "owner" as const, status: "active" as const }]
                    : ownerIds.map((accountId) => ({
                        teamId,
                        accountId,
                        role: "owner" as const,
                        status: "active" as const,
                    }))),
                ...(idx > 0
                    ? [{ teamId, accountId: suspendedOwnerId, role: "owner" as const, status: "active" as const }]
                    : []),
            ]),
        });

        const { result, summary } = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) => resolveTeamActorContextsInTx(tx, { teamIds, actorAccountId: ownerIds[0]! })),
        );

        expect(result.size).toBe(50);
        expect(result.get(teamIds[0]!)?.activeOwnerCount).toBe(0);
        expect(result.get(teamIds[0]!)?.ownerRequired).toBe(true);
        expect(result.get(teamIds[1]!)?.activeOwnerCount).toBe(4);
        expect(result.get(teamIds[1]!)?.ownerRequired).toBe(false);
        expect(result.get(teamIds[1]!)?.capabilities.manageOwners).toBe(true);
        expect(summary?.ormCount ?? Infinity).toBeLessThanOrEqual(4);
    });

    it("batches SQLite multi-Account write-fence into 1 UPDATE ... RETURNING query while preserving missing accounts and updatedAt", async () => {
        const initialUpdatedAt = new Date("2021-02-03T04:05:06.000Z");
        const accountIds = Array.from({ length: 41 }, (_, i) => `fence-${String(i).padStart(2, "0")}-${randomUUID().slice(0, 6)}`);
        await db.account.createMany({
            data: accountIds.map((id) => ({
                id,
                publicKey: `pk-${id}`,
                settingsVersion: 3,
                updatedAt: initialUpdatedAt,
            })),
        });
        const requested = [...accountIds, "missing-account-1", "missing-account-2"].reverse();

        const { result, summary } = await captureSqlTelemetry(() =>
            inTx((tx) => acquireAccountSessionOwnerMetadataFencesInTx(tx, requested, "content", "sqlite")),
        );

        expect(result).toEqual([...accountIds].sort());
        expect(countTableVerb(summary!, "update", "Account")).toBe(1);
        const sampled = await db.account.findUniqueOrThrow({
            where: { id: accountIds[0]! },
            select: { settingsVersion: true, updatedAt: true },
        });
        expect(sampled).toEqual({ settingsVersion: 3, updatedAt: initialUpdatedAt });
    });

    it("cuts Team mutation Account admission + recheck + nested withTeamSessionAccessEffectsInTx from 83 SQL to <= 18 SQL", async () => {
        const memberCount = 41;
        const memberIds = Array.from({ length: memberCount }, (_, i) => `mbr-${String(i).padStart(2, "0")}-${randomUUID().slice(0, 6)}`);
        await db.account.createMany({
            data: memberIds.map((id) => ({ id, publicKey: `pk-${id}`, status: "active" as const })),
        });
        const team = await db.team.create({ data: { name: `Admission Perf ${randomUUID().slice(0, 6)}` } });
        await db.teamMembership.createMany({
            data: memberIds.map((accountId, idx) => ({
                teamId: team.id,
                accountId,
                role: idx === 0 ? ("owner" as const) : ("member" as const),
            })),
        });
        await db.teamGroup.createMany({
            data: Array.from({ length: 10 }, (_, idx) => ({
                teamId: team.id,
                name: `Group ${idx}`,
            })),
        });

        const admissionOnly = await captureSqlTelemetry(() =>
            inTx(async (tx) => {
                const recheck = await acquireTeamMutationAccountAdmissionInTx(tx, {
                    teamId: team.id,
                    accountIds: [memberIds[0]!],
                    membershipChange: { kind: "teamMembership", teamId: team.id },
                });
                await recheck();
            }),
        );
        // Baseline J5-D4 was 83 SQL (41x UPDATE Account + 3x admission tree).
        expect(countTableVerb(admissionOnly.summary!, "update", "Account")).toBe(1);
        expect(admissionOnly.summary!.sqlCount).toBeLessThanOrEqual(18);
        expect(admissionOnly.summary!.n1).toEqual([]);

        const withNested = await captureSqlTelemetry(() =>
            inTx(async (tx) => {
                const recheck = await acquireTeamMutationAccountAdmissionInTx(tx, {
                    teamId: team.id,
                    accountIds: [memberIds[0]!],
                    membershipChange: { kind: "teamMembership", teamId: team.id },
                });
                await recheck();
                // Nested covering scope must reuse the already-admitted cohort without repeating admission SQL.
                await withTeamSessionAccessEffectsInTx(tx, {
                    teamId: team.id,
                    accountIds: [memberIds[0]!, memberIds[1]!],
                }, async () => undefined);
            }),
        );

        // Baseline was 84x UPDATE Account across outer + nested; now 1 (admission) + 1 (machine impact capture).
        expect(countTableVerb(withNested.summary!, "update", "Account")).toBeLessThanOrEqual(2);
        expect(withNested.summary!.sqlCount).toBeLessThanOrEqual(26);
        expect(withNested.summary!.n1.filter((entry) => !entry.shape.startsWith("TeamGroup.findMany"))).toEqual([]);
    });
});
