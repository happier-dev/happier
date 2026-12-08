import type { TeamSeatsRequiredDetailsV1 } from "@happier-dev/protocol/teams/errors";
import { HAPPIER_CLOUD_PAID_TEAM_GUESTS_PER_SEAT } from "@happier-dev/protocol/plans/happierCloudPlansCatalog";

import { readPolarConfig } from "@/app/billing/polarClient";
import { readPlansFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { readPlansConfig } from "@/app/plans/plansConfig";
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
    const offer = read.ok ? read.config?.teams : null;
    return offer?.polarProductId ? { ...offer, polarProductId: offer.polarProductId } : null;
}

/** Capacity to admit new memberships ends at lapse. The entitlement owner applies history grace separately. */
export function hasActiveTeamPlan(
    team: Readonly<{ paidSeats: number; planEndsAt: Date | null }>,
    now: Date,
): boolean {
    return team.paidSeats > 0 && (team.planEndsAt === null || team.planEndsAt > now);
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
    const { teamsMaxMembers: max, plansEnabled } = readPlansFeatureEnv(input.env);
    // The free Team limit comes from the Hosted offer even before an operator
    // configures the Polar product ID needed to sell paid seats.
    const config = readPlansConfig(input.env);
    const free = plansEnabled && readPolarConfig(input.env) && config.ok
        ? config.config?.teams?.freeSeats ?? null : null;
    if (max === null && free === null && input.role !== TeamRole.guest) return null;

    const team = free === null && input.role !== TeamRole.guest ? null : input.teamPlan ?? await tx.team.findUnique({
        where: { id: input.teamId },
        select: { paidSeats: true, planEndsAt: true },
    });
    const enforceFree = free !== null && team !== null && !hasActiveTeamPlan(team, input.now);
    const enforcePaidGuestCap = team !== null && hasActiveTeamPlan(team, input.now) && input.role === TeamRole.guest;
    if (max === null && !enforceFree && !enforcePaidGuestCap) return null;

    const pending = input.countPending ? await tx.teamInvitation.count({
        where: { teamId: input.teamId, ...activeTeamInvitationWhere(input.now),
            ...(enforcePaidGuestCap ? { role: TeamRole.guest } : {}) },
    }) : 0;
    const memberships = await tx.teamMembership.groupBy({
        by: ["status", "role"], where: { teamId: input.teamId }, _count: { _all: true },
    });
    // Retained memberships occupy the operator's slots even when suspended.
    const retained = memberships.reduce((sum, bucket) => sum + bucket._count._all, 0) + pending;
    if (input.checkRetainedLimit !== false && max !== null && retained >= max) {
        return { ok: false, error: "team_member_limit_reached" };
    }
    const current = memberships.filter(bucket => bucket.status === "active")
        .reduce((sum, bucket) => sum + bucket._count._all, 0) + pending;
    if (enforceFree && current > 0 && current >= free) {
        return { ok: false, error: "team_seats_required", details: { current, free } };
    }
    if (enforcePaidGuestCap) {
        const seats = memberships.filter(bucket => bucket.status === "active" && isSeatedTeamRole(bucket.role))
            .reduce((sum, bucket) => sum + bucket._count._all, 0);
        const guests = memberships.filter(bucket => bucket.status === "active" && bucket.role === TeamRole.guest)
            .reduce((sum, bucket) => sum + bucket._count._all, 0) + pending;
        const guestLimit = (seats + (input.seatDelta ?? 0)) * HAPPIER_CLOUD_PAID_TEAM_GUESTS_PER_SEAT;
        if (guests + 1 > guestLimit) {
            return { ok: false, error: "team_seats_required", details: { current: guests, free: guestLimit } };
        }
    }
    return null;
}
