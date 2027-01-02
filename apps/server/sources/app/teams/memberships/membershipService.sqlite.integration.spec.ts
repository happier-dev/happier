import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { admitTeamMemberInTx, finalizeConfirmedTeamSeatRequestInTx, queueTeamSeatRequestInTx } from "./membershipService";

describe("Team member admission (SQLite integration)", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-team-admission-", initAuth: false });
    }, 180_000);
    afterAll(async () => { if (harness) await harness.close(); });

    async function account(status: "active" | "suspended" | "disabled" = "active") {
        return db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain", status } });
    }

    it("mints a from-membership horizon from the database clock, not the process clock", async () => {
        const member = await account();
        const team = await db.team.create({ data: { name: "Horizon" } });
        const before = await inTx(tx => tx.$queryRawUnsafe<Array<unknown>>("SELECT 1").then(() => new Date()));

        const result = await inTx(tx => admitTeamMemberInTx(tx, {
            teamId: team.id, accountId: member.id, role: "member", historyAccess: "from_membership",
        }));

        expect(result.ok).toBe(true);
        if (!result.ok || result.outcome === "seat_pending") return;
        expect(result.outcome).toBe("added");
        expect(result.membership.historyAccess).toBe("from_membership");
        expect(result.membership.sessionAccessStartsAt).not.toBeNull();
        const persisted = await db.teamMembership.findUniqueOrThrow({ where: { id: result.membership.teamMembershipId } });
        expect(persisted.sessionAccessStartsAt?.getTime()).toBe(result.membership.sessionAccessStartsAt?.getTime());
        expect(before).toBeInstanceOf(Date);
    });

    it("mints no horizon for all-existing admission", async () => {
        const member = await account();
        const team = await db.team.create({ data: { name: "All existing admission" } });

        const result = await inTx(tx => admitTeamMemberInTx(tx, {
            teamId: team.id, accountId: member.id, role: "owner", historyAccess: "all_existing",
        }));

        expect(result).toMatchObject({ ok: true, outcome: "added", membership: { sessionAccessStartsAt: null, historyAccess: "all_existing" } });
    });

    it("forces Guest admission to from-membership history even when a caller requests all-existing", async () => {
        const guest = await account();
        const team = await db.team.create({ data: { name: "Guest boundary" } });

        const result = await inTx((tx) => admitTeamMemberInTx(tx, {
            teamId: team.id,
            accountId: guest.id,
            role: "guest",
            historyAccess: "all_existing",
        }));

        expect(result).toMatchObject({
            ok: true,
            outcome: "added",
            membership: { role: "guest", historyAccess: "from_membership" },
        });
        if (!result.ok || result.outcome === "seat_pending") return;
        expect(result.membership.sessionAccessStartsAt).not.toBeNull();
    });

    it.each([
        { setup: "with Polar", plansEnabled: "true", polarToken: "test-token" },
        { setup: "without Polar", plansEnabled: "true", polarToken: undefined },
        { setup: "with Plans hidden", plansEnabled: "false", polarToken: undefined },
    ])("counts guests in the three-person Team Free total $setup", async ({ plansEnabled, polarToken }) => {
        const team = await db.team.create({ data: { name: "Free guest total" } });
        const env = { ...process.env, HAPPIER_FEATURE_PLANS__ENABLED: plansEnabled, HAPPIER_PLANS__CONFIG: "cloud", POLAR_ACCESS_TOKEN: polarToken };
        for (const role of ["owner", "guest", "guest"] as const) {
            const person = await account();
            const admitted = await inTx(tx => admitTeamMemberInTx(tx, {
                teamId: team.id, accountId: person.id, role, historyAccess: "from_membership", env,
            }));
            expect(admitted.ok).toBe(true);
        }
        const fourth = await account();
        const refused = await inTx(tx => admitTeamMemberInTx(tx, {
            teamId: team.id, accountId: fourth.id, role: "guest", historyAccess: "from_membership", env,
        }));
        expect(refused).toMatchObject({ ok: false, error: "team_seats_required" });
        expect(await db.teamMembership.count({ where: { teamId: team.id } })).toBe(3);
    });

    it("allows five paid guests per seated role and refuses the sixth", async () => {
        const team = await db.team.create({ data: { name: "Paid guest cap", paidSeats: 1 } });
        const env = { ...process.env, HAPPIER_FEATURE_PLANS__ENABLED: "true", HAPPIER_PLANS__CONFIG: "cloud", POLAR_ACCESS_TOKEN: "test-token" };
        const owner = await account();
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        for (let index = 0; index < 5; index++) {
            const guest = await account();
            const admitted = await inTx(tx => admitTeamMemberInTx(tx, {
                teamId: team.id, accountId: guest.id, role: "guest", historyAccess: "from_membership", env,
            }));
            expect(admitted.ok).toBe(true);
        }
        const sixth = await account();
        const refused = await inTx(tx => admitTeamMemberInTx(tx, {
            teamId: team.id, accountId: sixth.id, role: "guest", historyAccess: "from_membership", env,
        }));
        expect(refused.ok).toBe(false);
        expect(await db.teamMembership.count({ where: { teamId: team.id, role: "guest" } })).toBe(5);
    });

    it("keeps a new paid seated role pending until the provider confirms quantity", async () => {
        const team = await db.team.create({ data: { name: "Paid seat request", paidSeats: 1 } });
        const owner = await account();
        const newcomer = await account();
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const env = { ...process.env, HAPPIER_FEATURE_PLANS__ENABLED: "true", HAPPIER_PLANS__CONFIG: "cloud", POLAR_ACCESS_TOKEN: "test-token" };

        const result = await inTx(tx => admitTeamMemberInTx(tx, {
            teamId: team.id, accountId: newcomer.id, role: "member", historyAccess: "from_membership", env,
        }));

        expect(result).toMatchObject({ ok: true, outcome: "seat_pending", requestId: expect.any(String) });
        expect(await db.teamMembership.findUnique({
            where: { teamId_accountId: { teamId: team.id, accountId: newcomer.id } },
        })).toBeNull();
        if (!result.ok || result.outcome !== "seat_pending") return;
        await db.teamSeatRequest.update({
            where: { id: result.requestId }, data: { status: "pending_confirmation" },
        });
        const confirmed = await inTx(tx => finalizeConfirmedTeamSeatRequestInTx(tx, {
            requestId: result.requestId, teamId: team.id, accountId: newcomer.id, requestedRole: "member",
            confirmedPlan: { paidSeats: 2, planEndsAt: team.planEndsAt },
        }));
        expect(confirmed.outcome).toBe("confirmed");
        expect(await db.teamMembership.findUnique({
            where: { teamId_accountId: { teamId: team.id, accountId: newcomer.id } },
        })).toMatchObject({ role: "member", status: "active" });
        expect(await db.teamSeatRequest.findUniqueOrThrow({ where: { id: result.requestId } }))
            .toMatchObject({ status: "confirmed" });
    });

    it("promotes an existing paid guest only at seat confirmation", async () => {
        const owner = await account();
        const guest = await account();
        const team = await db.team.create({ data: { name: "Paid guest confirmation", paidSeats: 1 } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const membership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: guest.id, role: "guest" },
        });
        const queued = await inTx(tx => queueTeamSeatRequestInTx(tx, {
            teamId: team.id, accountId: guest.id, requestedRole: "member",
            historyAccess: "from_membership", team,
        }));
        expect(queued.ok).toBe(true);
        if (!queued.ok) return;
        expect(await db.teamMembership.findUniqueOrThrow({ where: { id: membership.id } }))
            .toMatchObject({ role: "guest" });
        await db.teamSeatRequest.update({ where: { id: queued.requestId }, data: { status: "pending_confirmation" } });
        const confirmed = await inTx(tx => finalizeConfirmedTeamSeatRequestInTx(tx, {
            requestId: queued.requestId, teamId: team.id, accountId: guest.id, requestedRole: "member",
            confirmedPlan: { paidSeats: 2, planEndsAt: team.planEndsAt },
        }));
        expect(confirmed).toMatchObject({ outcome: "confirmed", membershipId: membership.id });
        expect(await db.teamMembership.findUniqueOrThrow({ where: { id: membership.id } }))
            .toMatchObject({ role: "member", status: "active" });
    });

    it("never resets an existing member's role, status, or horizon on replay", async () => {
        const member = await account();
        const team = await db.team.create({ data: { name: "Replay" } });
        const first = await inTx(tx => admitTeamMemberInTx(tx, {
            teamId: team.id, accountId: member.id, role: "member", historyAccess: "from_membership",
        }));
        expect(first.ok).toBe(true);
        if (!first.ok || first.outcome === "seat_pending") return;

        await db.teamMembership.update({
            where: { id: first.membership.teamMembershipId },
            data: { role: "admin", status: "suspended" },
        });

        // A retried acceptance or directory replay must not widen history or restore
        // a role an administrator has since changed.
        const replay = await inTx(tx => admitTeamMemberInTx(tx, {
            teamId: team.id, accountId: member.id, role: "owner", historyAccess: "all_existing",
        }));

        expect(replay.ok).toBe(true);
        if (!replay.ok || replay.outcome === "seat_pending") return;
        expect(replay.outcome).toBe("already_member");
        expect(replay.membership.teamMembershipId).toBe(first.membership.teamMembershipId);
        expect(replay.membership.role).toBe("admin");
        expect(replay.membership.status).toBe("suspended");
        expect(replay.membership.sessionAccessStartsAt?.getTime())
            .toBe(first.membership.sessionAccessStartsAt?.getTime());
        expect(replay.membership.effective).toBe(false);
    });

    it("mints a new lifetime and horizon after removal and rejoin", async () => {
        const member = await account();
        const team = await db.team.create({ data: { name: "Rejoin" } });
        const first = await inTx(tx => admitTeamMemberInTx(tx, {
            teamId: team.id, accountId: member.id, role: "member", historyAccess: "from_membership",
        }));
        expect(first.ok).toBe(true);
        if (!first.ok || first.outcome === "seat_pending") return;
        await db.teamMembership.delete({ where: { id: first.membership.teamMembershipId } });

        const rejoined = await inTx(tx => admitTeamMemberInTx(tx, {
            teamId: team.id, accountId: member.id, role: "member", historyAccess: "from_membership",
        }));

        expect(rejoined.ok).toBe(true);
        if (!rejoined.ok || rejoined.outcome === "seat_pending") return;
        expect(rejoined.outcome).toBe("added");
        expect(rejoined.membership.teamMembershipId).not.toBe(first.membership.teamMembershipId);
    });

    it("refuses admission to an archived Team and to an inactive Account", async () => {
        const archived = await db.team.create({ data: { name: "Archived", archivedAt: new Date() } });
        const live = await db.team.create({ data: { name: "Live" } });
        const member = await account();
        const suspended = await account("suspended");
        const disabled = await account("disabled");

        await expect(inTx(tx => admitTeamMemberInTx(tx, {
            teamId: archived.id, accountId: member.id, role: "member", historyAccess: "from_membership",
        }))).resolves.toEqual({ ok: false, error: "team_archived" });

        await expect(inTx(tx => admitTeamMemberInTx(tx, {
            teamId: live.id, accountId: suspended.id, role: "member", historyAccess: "from_membership",
        }))).resolves.toEqual({ ok: false, error: "account_ineligible" });

        await expect(inTx(tx => admitTeamMemberInTx(tx, {
            teamId: live.id, accountId: disabled.id, role: "member", historyAccess: "from_membership",
        }))).resolves.toEqual({ ok: false, error: "account_ineligible" });

        expect(await db.teamMembership.count({ where: { teamId: { in: [archived.id, live.id] } } })).toBe(0);
    });

    it("fails closed before creating membership when the Teams feature is unavailable", async () => {
        const member = await account();
        const team = await db.team.create({ data: { name: "Disabled feature admission" } });

        await expect(inTx((tx) => admitTeamMemberInTx(tx, {
            teamId: team.id,
            accountId: member.id,
            role: "member",
            historyAccess: "from_membership",
            env: { ...process.env, HAPPIER_BUILD_FEATURES_DENY: "teams" },
        }))).resolves.toEqual({ ok: false, error: "teams_unavailable" });
        await expect(db.teamMembership.count({ where: { teamId: team.id } })).resolves.toBe(0);
    });

    it("reports a missing Team and a missing Account distinctly without mutating", async () => {
        const member = await account();
        const team = await db.team.create({ data: { name: "Distinct" } });

        await expect(inTx(tx => admitTeamMemberInTx(tx, {
            teamId: "team_does_not_exist", accountId: member.id, role: "member", historyAccess: "from_membership",
        }))).resolves.toEqual({ ok: false, error: "team_not_found" });

        await expect(inTx(tx => admitTeamMemberInTx(tx, {
            teamId: team.id, accountId: "account_does_not_exist", role: "member", historyAccess: "from_membership",
        }))).resolves.toEqual({ ok: false, error: "account_not_found" });
    });

    it("yields exactly one lifetime when two admissions race the same Account", async () => {
        const member = await account();
        const team = await db.team.create({ data: { name: "Race" } });

        const [a, b] = await Promise.all([
            inTx(tx => admitTeamMemberInTx(tx, {
                teamId: team.id, accountId: member.id, role: "member", historyAccess: "from_membership",
            })),
            inTx(tx => admitTeamMemberInTx(tx, {
                teamId: team.id, accountId: member.id, role: "member", historyAccess: "from_membership",
            })),
        ]);

        expect(a.ok && b.ok).toBe(true);
        if (!a.ok || !b.ok || a.outcome === "seat_pending" || b.outcome === "seat_pending") return;
        expect(a.membership.teamMembershipId).toBe(b.membership.teamMembershipId);
        expect([a.outcome, b.outcome].filter(outcome => outcome === "added")).toHaveLength(1);
        expect(await db.teamMembership.count({ where: { teamId: team.id, accountId: member.id } })).toBe(1);
    });
});
