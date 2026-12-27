import type { TeamSeatsRequiredDetailsV1 } from "@happier-dev/protocol/teams/errors";
import { paidTeamGuestCapacity } from "@happier-dev/protocol/plans/happierCloudPlansCatalog";

import { readPolarConfig } from "@/app/billing/polarClient";
import { readHomeEffectiveEnv } from "@/app/features/catalog/serverFeatureGate";
import { readPlansFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { readPlansConfig } from "@/app/plans/plansConfig";
import { qualifyHostedTeamProduct } from "@/app/plans/teamSeatPrice";
import type { Tx } from "@/storage/inTx";
import { TeamRole } from "@/storage/enums.generated";
import { activeTeamInvitationWhere } from "../invitations/invitationLifecycle";
import { isSeatedTeamRole } from "./effectiveMembership";

export type TeamGrowthRefusal =
    | Readonly<{ ok: false; error: "team_member_limit_reached" }>
    | Readonly<{ ok: false; error: "team_seats_required"; details: TeamSeatsRequiredDetailsV1 }>;

export function readHostedTeamOffer(env: NodeJS.ProcessEnv) {
    if (!readPolarConfig(env)) return null;
    const read = readPlansConfig(env);
    return qualifyHostedTeamProduct(read.ok ? read.config?.teams : null);
}

export function hasPaidTeamSeats(team: Readonly<{ paidSeats: number }>): boolean {
    return team.paidSeats > 0;
}

/** Capacity to admit new memberships ends at lapse. The entitlement owner applies history grace separately. */
export function hasActiveTeamPlan(
    team: Readonly<{ paidSeats: number; planEndsAt: Date | null }>,
    now: Date,
): boolean {
    return hasPaidTeamSeats(team) && (team.planEndsAt === null || team.planEndsAt > now);
}

/** Paid resources are available to roles that hold a seat. */
export function requiresPaidTeamSeat(
    team: Parameters<typeof hasActiveTeamPlan>[0], role: TeamRole, now: Date,
): boolean {
    return !isSeatedTeamRole(role) && hasActiveTeamPlan(team, now);
}

export async function assertTeamCanGrowInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        env: NodeJS.ProcessEnv;
        now: Date;
        countPending: boolean;
        role: TeamRole;
        /** Reactivation changes active capacity without adding a retained membership. */
        checkRetainedLimit?: boolean;
        /** A seated-to-guest role change also removes one active seat. */
        seatDelta?: number;
        teamPlan?: Readonly<{ paidSeats: number; planEndsAt: Date | null }>;
    }>,
): Promise<TeamGrowthRefusal | null> {
    const { teamsMaxMembers: max } = readPlansFeatureEnv(input.env);
    // The free Team limit comes from the Hosted offer even before an operator
    // configures Polar or when they hide plan offers.
    const config = readPlansConfig(input.env);
    const free = config.ok ? config.config?.teams?.freeSeats ?? null : null;
    if (max === null && free === null && input.role !== TeamRole.guest) return null;

    const team = free === null && input.role !== TeamRole.guest ? null : input.teamPlan ?? await tx.team.findUnique({
        where: { id: input.teamId },
        select: { paidSeats: true, planEndsAt: true },
    });
    const enforceFree = free !== null && team !== null && !hasActiveTeamPlan(team, input.now);
    const enforcePaidGuestCap = team !== null && hasActiveTeamPlan(team, input.now) && input.role === TeamRole.guest;
    if (max === null && !enforceFree && !enforcePaidGuestCap) return null;

    const pendingByRole = input.countPending ? await tx.teamInvitation.groupBy({
        by: ["role"],
        where: { teamId: input.teamId, ...activeTeamInvitationWhere(input.now),
            ...(enforcePaidGuestCap && max === null ? { role: TeamRole.guest } : {}) },
        _count: { _all: true },
    }) : [];
    const pending = pendingByRole.reduce((sum, bucket) => sum + bucket._count._all, 0);
    const memberships = await tx.teamMembership.groupBy({
        by: ["status", "role"], where: { teamId: input.teamId }, _count: { _all: true },
    });
    // Retained memberships occupy the operator's slots even when suspended.
    const retained = memberships.reduce((sum, bucket) => sum + bucket._count._all, 0) + pending;
    if (input.checkRetainedLimit !== false && max !== null && retained >= max) {
        return { ok: false, error: "team_member_limit_reached" };
    }
    const activeMemberships = memberships.filter(bucket => bucket.status === "active");
    const activeMemberCount = activeMemberships.reduce((sum, bucket) => sum + bucket._count._all, 0);
    const current = activeMemberCount + pending;
    if (enforceFree && current > 0 && current >= free) {
        return { ok: false, error: "team_seats_required", details: { current, free } };
    }
    if (enforcePaidGuestCap) {
        const activeGuestCount = activeMemberships.find(bucket => bucket.role === TeamRole.guest)?._count._all ?? 0;
        const pendingGuestCount = pendingByRole.find(bucket => bucket.role === TeamRole.guest)?._count._all ?? 0;
        const guests = activeGuestCount + pendingGuestCount;
        const guestLimit = paidTeamGuestCapacity({ activeMemberCount, activeGuestCount }, input.seatDelta);
        if (guests + 1 > guestLimit) {
            return { ok: false, error: "team_seats_required", details: { current: guests, free: guestLimit } };
        }
    }
    return null;
}

/** A returning member occupies active capacity without adding a retained row. */
export async function assertTeamCanReactivateMemberInTx(
    tx: Tx,
    input: Pick<Parameters<typeof assertTeamCanGrowInTx>[1], "teamId" | "role" | "now" | "teamPlan">,
): Promise<TeamGrowthRefusal | null> {
    return assertTeamCanGrowInTx(tx, {
        ...input,
        env: await readHomeEffectiveEnv({ tx }),
        countPending: false,
        checkRetainedLimit: false,
    });
}
