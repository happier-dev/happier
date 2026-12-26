import { ACCOUNT_PLAN_CHANGE_ENTITY_ID } from "@happier-dev/protocol/plans/accountPlanV1";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { archiveTeamInTx } from "@/app/teams/lifecycle";
import { resolveLimitTable } from "./accountLimits";
import { endTeamPlanForMembersInTx, readAccountPlanEntitlementInTx } from "./accountPlanEntitlement";
import { writeAccountPlanStatesInTx } from "./accountPlanState";

async function captureQueries<T>(fn: () => Promise<T>): Promise<{ result: T; queries: string[] }> {
    const queries: string[] = [];
    const stop = observeSqliteRequests({
        before: (request) => {
            queries.push(`${request.model ?? "raw"}.${request.action}`);
        },
    });
    try {
        const result = await fn();
        return { result, queries };
    } finally {
        stop();
    }
}

describe("endTeamPlanForMembersInTx batch SQL cost & 1,050-member bind ceiling (SQLite integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-end-team-plan-batch-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 480_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    beforeEach(() => {
        harness.resetEnv();
        vi.stubEnv("HAPPIER_PLANS__CONFIG", "cloud");
        vi.stubEnv("POLAR_ACCESS_TOKEN", undefined);
    });

    afterEach(async () => {
        vi.unstubAllEnvs();
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.simpleCache.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function seedPaidTeamWithMembers(prefix: string, count: number, options?: Readonly<{ planEndsAt?: Date | null }>) {
        const team = await db.team.create({
            data: {
                name: `Team ${prefix}`,
                paidSeats: count,
                ...(options?.planEndsAt !== undefined ? { planEndsAt: options.planEndsAt } : {}),
            },
            select: { id: true },
        });
        const accountIds: string[] = [];
        const accountsData = [];
        for (let i = 0; i < count; i++) {
            const id = `${prefix}_acct_${String(i).padStart(4, "0")}`;
            accountIds.push(id);
            accountsData.push({ id, publicKey: `pk_${id}`, encryptionMode: "plain" as const });
        }
        await db.account.createMany({ data: accountsData });
        await db.teamMembership.createMany({
            data: accountIds.map((accountId, index) => ({
                teamId: team.id,
                accountId,
                role: index === 0 ? "owner" : "member",
                status: "active",
            })),
        });
        return { teamId: team.id, accountIds };
    }

    it("keeps SQL statement count O(1) across member count growth and preserves exact grace/skip semantics", async () => {
        const table = resolveLimitTable(process.env);
        if (!table.ok || !table.teamPlan) throw new Error("cloud paid Team plan fixture unavailable");

        const small = await seedPaidTeamWithMembers("small", 5);
        const large = await seedPaidTeamWithMembers("large", 40);

        // Add one member with an active personal plan (must NOT be overwritten)
        // and one member whose winning team is a different team with more seats (must NOT be overwritten when teamId=large.teamId).
        const personalMemberId = "large_personal_active";
        const otherTeamWinnerId = "large_other_team_winner";
        const otherTeam = await db.team.create({
            data: { name: "Bigger Paid Team", paidSeats: 100 },
            select: { id: true },
        });
        await db.account.createMany({
            data: [
                {
                    id: personalMemberId,
                    publicKey: `pk_${personalMemberId}`,
                    encryptionMode: "plain",
                    plan: "plus",
                    planSource: "manual",
                    planEndsAt: null,
                },
                {
                    id: otherTeamWinnerId,
                    publicKey: `pk_${otherTeamWinnerId}`,
                    encryptionMode: "plain",
                },
            ],
        });
        await db.teamMembership.createMany({
            data: [
                { teamId: large.teamId, accountId: personalMemberId, role: "member", status: "active" },
                { teamId: large.teamId, accountId: otherTeamWinnerId, role: "member", status: "active" },
                { teamId: otherTeam.id, accountId: otherTeamWinnerId, role: "member", status: "active" },
            ],
        });

        const smallRun = await captureQueries(() =>
            inTx((tx) => endTeamPlanForMembersInTx(tx, small.accountIds, small.teamId)),
        );
        const largeAllIds = [...large.accountIds, personalMemberId, otherTeamWinnerId];
        const largeRun = await captureQueries(() =>
            inTx((tx) => endTeamPlanForMembersInTx(tx, largeAllIds, large.teamId)),
        );

        console.info(`[w15-end-team-plan] small=${smallRun.queries.length} large=${largeRun.queries.length} delta=${largeRun.queries.length - smallRun.queries.length}`);
        // O(1) batched SQL: growing from 5 -> 42 members must NOT multiply SQL statements per member.
        expect(largeRun.queries.length).toBeLessThanOrEqual(20);
        expect(largeRun.queries.length - smallRun.queries.length).toBeLessThanOrEqual(2);

        // Verify exact behavioral parity across all 3 member classes:
        const updatedRows = await db.account.findMany({
            where: { id: { in: large.accountIds } },
            select: { id: true, plan: true, planSource: true, planEndsAt: true, planRenews: true, seq: true },
        });
        expect(updatedRows).toHaveLength(40);
        for (const row of updatedRows) {
            expect(row.plan).toBe(table.teamPlan.id);
            expect(row.planSource).toBe("team");
            expect(row.planEndsAt).toBeInstanceOf(Date);
            expect(row.planRenews).toBe(false);
            expect(row.seq).toBeGreaterThanOrEqual(1);
        }

        const personalRow = await db.account.findUniqueOrThrow({
            where: { id: personalMemberId },
            select: { plan: true, planSource: true, planEndsAt: true, seq: true },
        });
        expect(personalRow).toEqual({ plan: "plus", planSource: "manual", planEndsAt: null, seq: 1 });

        const otherWinnerRow = await db.account.findUniqueOrThrow({
            where: { id: otherTeamWinnerId },
            select: { plan: true, planSource: true, planEndsAt: true, seq: true },
        });
        expect(otherWinnerRow).toEqual({ plan: null, planSource: null, planEndsAt: null, seq: 0 });

        // Both grace and personal fallback change the effective plan. The other Team's member stays on their plan.
        const changes = await db.accountChange.findMany({
            where: { accountId: { in: largeAllIds }, kind: "account", entityId: ACCOUNT_PLAN_CHANGE_ENTITY_ID },
            select: { accountId: true },
        });
        expect(changes).toHaveLength(41);
        expect(new Set(changes.map((c) => c.accountId))).toEqual(new Set([...large.accountIds, personalMemberId]));

        // Verify entitlement reads reflect grace after team archive/removal.
        const sampleEntitlement = await inTx((tx) => readAccountPlanEntitlementInTx(tx, large.accountIds[0]!, table, new Date()));
        expect(sampleEntitlement?.account.planSource).toBe("team");
        expect(sampleEntitlement?.resolved.plan?.id).toBe(table.teamPlan.id);
    });

    it("handles 1,050 members cleanly under SQLite 999 bind parameter ceiling in bounded chunked queries", async () => {
        const table = resolveLimitTable(process.env);
        if (!table.ok || !table.teamPlan) throw new Error("cloud paid Team plan fixture unavailable");

        const pastEnd = new Date(Date.now() - 60_000);
        const huge = await seedPaidTeamWithMembers("huge", 1_050, { planEndsAt: pastEnd });

        const run = await captureQueries(() =>
            inTx((tx) => endTeamPlanForMembersInTx(tx, huge.accountIds, huge.teamId)),
        );

        console.info(`[w15-end-team-plan] huge1050=${run.queries.length}`);
        // With portableQueryChunks, 1,050 members complete in bounded chunked batches (~20-40 SQL statements)
        // instead of 7,000+ N+1 queries or SQLite P2029 too-many-bind-variables failure.
        expect(run.queries.length).toBeLessThanOrEqual(60);

        const updatedCount = await db.account.count({
            where: {
                id: { startsWith: "huge_acct_" },
                plan: table.teamPlan.id,
                planSource: "team",
                planEndsAt: pastEnd,
                planRenews: false,
            },
        });
        expect(updatedCount).toBe(1_050);
    }, 60_000);

    it("archives a paid Team end-to-end via archiveTeamInTx preserving grace for seated members only", async () => {
        const table = resolveLimitTable(process.env);
        if (!table.ok || !table.teamPlan) throw new Error("cloud paid Team plan fixture unavailable");

        const { teamId, accountIds } = await seedPaidTeamWithMembers("arch", 12);
        const ownerId = accountIds[0]!;
        const guestId = "arch_guest";
        await db.account.create({
            data: { id: guestId, publicKey: `pk_${guestId}`, encryptionMode: "plain" },
        });
        await db.teamMembership.create({
            data: { teamId, accountId: guestId, role: "guest", status: "active" },
        });

        const archived = await inTx((tx) => archiveTeamInTx(tx, { actorAccountId: ownerId, teamId }));
        expect(archived.ok).toBe(true);

        const ownerEnt = await inTx((tx) => readAccountPlanEntitlementInTx(tx, ownerId, table, new Date()));
        expect(ownerEnt).toMatchObject({
            team: null,
            account: { plan: table.teamPlan.id, planSource: "team", planEndsAt: expect.any(Date), planRenews: false },
            resolved: { plan: { id: table.teamPlan.id }, graceEndsAt: expect.any(Date) },
        });
        const guestEnt = await inTx((tx) => readAccountPlanEntitlementInTx(tx, guestId, table, new Date()));
        expect(guestEnt).toMatchObject({ team: null, account: { plan: null } });
    });

    it("does not collide explicit null with omitted nullable columns (planEndsAt, plan, planSource) in writeAccountPlanStatesInTx", async () => {
        const existingDateA = new Date("2027-01-15T00:00:00.000Z");
        const existingDateB = new Date("2027-06-20T12:30:00.000Z");
        await db.account.createMany({
            data: [
                {
                    id: "null_clear_first_a",
                    publicKey: "pk_null_clear_first_a",
                    encryptionMode: "plain",
                    plan: "plus",
                    planSource: "manual",
                    planEndsAt: existingDateA,
                    planRenews: true,
                },
                {
                    id: "null_clear_first_b",
                    publicKey: "pk_null_clear_first_b",
                    encryptionMode: "plain",
                    plan: "plus",
                    planSource: "manual",
                    planEndsAt: existingDateB,
                    planRenews: true,
                },
                {
                    id: "null_omit_first_a",
                    publicKey: "pk_null_omit_first_a",
                    encryptionMode: "plain",
                    plan: "plus",
                    planSource: "manual",
                    planEndsAt: existingDateA,
                    planRenews: true,
                },
                {
                    id: "null_omit_first_b",
                    publicKey: "pk_null_omit_first_b",
                    encryptionMode: "plain",
                    plan: "plus",
                    planSource: "manual",
                    planEndsAt: existingDateB,
                    planRenews: true,
                },
            ],
        });

        // Order 1: explicit planEndsAt: null comes first; second account leaves its distinct planEndsAt untouched.
        await inTx((tx) =>
            writeAccountPlanStatesInTx(tx, [
                { accountId: "null_clear_first_a", next: { planRenews: false, planEndsAt: null } },
                { accountId: "null_clear_first_b", next: { planRenews: false } },
            ]),
        );

        // Order 2: omitted planEndsAt / plan / planSource comes first; second account explicitly clears all three to null.
        await inTx((tx) =>
            writeAccountPlanStatesInTx(tx, [
                { accountId: "null_omit_first_a", next: { planRenews: false } },
                {
                    accountId: "null_omit_first_b",
                    next: { planRenews: false, plan: null, planSource: null, planEndsAt: null },
                },
            ]),
        );

        const rows = await db.account.findMany({
            where: {
                id: {
                    in: [
                        "null_clear_first_a",
                        "null_clear_first_b",
                        "null_omit_first_a",
                        "null_omit_first_b",
                    ],
                },
            },
            select: { id: true, plan: true, planSource: true, planEndsAt: true, planRenews: true },
        });
        const byId = new Map(rows.map((row) => [row.id, row]));

        expect(byId.get("null_clear_first_a")).toEqual({
            id: "null_clear_first_a",
            plan: "plus",
            planSource: "manual",
            planEndsAt: null,
            planRenews: false,
        });
        expect(byId.get("null_clear_first_b")).toEqual({
            id: "null_clear_first_b",
            plan: "plus",
            planSource: "manual",
            planEndsAt: existingDateB,
            planRenews: false,
        });
        expect(byId.get("null_omit_first_a")).toEqual({
            id: "null_omit_first_a",
            plan: "plus",
            planSource: "manual",
            planEndsAt: existingDateA,
            planRenews: false,
        });
        expect(byId.get("null_omit_first_b")).toEqual({
            id: "null_omit_first_b",
            plan: null,
            planSource: null,
            planEndsAt: null,
            planRenews: false,
        });
    });
});
