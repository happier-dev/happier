import { writeTeamPlanStateInTx } from "@/app/plans/accountPlanState";
import { isServerFeatureEnabledForRequest } from '@/app/features/catalog/serverFeatureGate';
import { readHostedTeamOffer } from "@/app/teams/memberships/teamGrowth";
import { isSeatedTeamRole } from "@/app/teams/memberships/effectiveMembership";
import { finalizeConfirmedTeamSeatRequestInTx } from "@/app/teams/memberships/membershipService";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";

import { isPolarSubscriptionPastDue, LIVE_SUBSCRIPTION_STATUSES } from "./billingFacts";
import { PolarRequestError, type PolarTeamClient, type PolarUnitSubscription } from "./polarClient";
import { syncPolarSubscriptionUnits } from "./polarSubscriptionQuantity";
import { countActiveTeamSeats, resolveTeamSubscriptionUnits, schedulePendingTeamSeatConfirmationInTx } from "./teamSeats";
import { recordVerifiedPolarTeamOrders } from './revenueLedger';

function findTeamSubscription(
    subscriptions: readonly PolarUnitSubscription[], teamId: string, productId: string,
): PolarUnitSubscription | undefined {
    return subscriptions.find(candidate =>
        candidate.metadata?.team_id === teamId
        && candidate.product_id === productId
        && candidate.product?.metadata?.happier_kind === "team"
        && LIVE_SUBSCRIPTION_STATUSES.has(candidate.status));
}

export type TeamSeatConfirmationResult =
    | Readonly<{ ok: true; outcome: "confirmed" | "already_confirmed" }>
    | Readonly<{ ok: false; reason: "request_not_ready" | "waiting_for_prior_request" | "billing_unavailable" | "provider_unavailable" | "admission_unavailable" }>;

/** Confirm Polar quantity before the membership owner publishes a seated role. */
export async function confirmPendingTeamSeatRequest(input: Readonly<{
    teamId: string;
    requestId: string;
    env: NodeJS.ProcessEnv;
    polar: PolarTeamClient;
}>): Promise<TeamSeatConfirmationResult> {
    const request = await db.teamSeatRequest.findUnique({ where: { id: input.requestId } });
    if (!request || request.teamId !== input.teamId || !isSeatedTeamRole(request.requestedRole)) {
        return { ok: false, reason: "request_not_ready" };
    }
    if (request.status === "confirmed") return { ok: true, outcome: "already_confirmed" };
    if (request.status !== "pending_confirmation") return { ok: false, reason: "request_not_ready" };
    const oldest = await db.teamSeatRequest.findFirst({
        where: { teamId: input.teamId, status: "pending_confirmation" },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true },
    });
    if (oldest?.id !== request.id) return { ok: false, reason: "waiting_for_prior_request" };

    const offer = readHostedTeamOffer(input.env);
    if (!offer) return { ok: false, reason: "billing_unavailable" };
    let subscriptions: PolarUnitSubscription[];
    try {
        subscriptions = await input.polar.listSubscriptionsForTeam(input.teamId);
    } catch {
        return { ok: false, reason: "provider_unavailable" };
    }
    const subscription = findTeamSubscription(subscriptions, input.teamId, offer.polarProductId);
    if (!subscription || !["active", "trialing"].includes(subscription.status) || !subscription.units) {
        return { ok: false, reason: "billing_unavailable" };
    }
    const planEndsAt = subscription.current_period_end ? new Date(subscription.current_period_end) : null;
    if (planEndsAt && Number.isNaN(planEndsAt.getTime())) return { ok: false, reason: "provider_unavailable" };
    const desired = resolveTeamSubscriptionUnits(await countActiveTeamSeats(db, input.teamId) + 1);
    let confirmedUnits: number;
    try {
        confirmedUnits = await syncPolarSubscriptionUnits(
            { changeSubscriptionUnits: input.polar.changeTeamSubscriptionUnits },
            { ...subscription, units: subscription.units },
            subscription.pending_update?.units != null ? desired : Math.max(subscription.units, desired),
            true,
        );
    } catch {
        return { ok: false, reason: "provider_unavailable" };
    }
    if (confirmedUnits < desired) return { ok: false, reason: "provider_unavailable" };

    let result: Awaited<ReturnType<typeof finalizeConfirmedTeamSeatRequestInTx>>;
    try {
        result = await inTx(async tx => {
            const finalized = await finalizeConfirmedTeamSeatRequestInTx(tx, {
                requestId: request.id, teamId: input.teamId,
                accountId: request.accountId, requestedRole: request.requestedRole, env: input.env,
            });
            await writeTeamPlanStateInTx(tx, input.teamId, {
                paidSeats: confirmedUnits, planEndsAt, planVoiceBillingBlocked: false,
            });
            const next = await tx.teamSeatRequest.findFirst({
                where: { teamId: input.teamId, status: "pending_confirmation" },
                orderBy: [{ createdAt: "asc" }, { id: "asc" }],
                select: { id: true },
            });
            if (next) schedulePendingTeamSeatConfirmationInTx(tx, { teamId: input.teamId, requestId: next.id });
            return finalized;
        });
    } catch (error) {
        if (error instanceof Error && error.message.startsWith("team_seat_request_")) {
            return { ok: false, reason: "admission_unavailable" };
        }
        throw error;
    }
    return { ok: true, outcome: result.outcome };
}

/** A verified event identifies the Team. Re-read Polar before granting any paid state. */
export async function reconcileTeamBilling(
    teamId: string,
    input: Readonly<{ env: NodeJS.ProcessEnv; polar: PolarTeamClient; membershipChanged?: boolean }>,
): Promise<void> {
    const offer = readHostedTeamOffer(input.env);
    if (!offer) return;
    const team = await db.team.findUnique({
        where: { id: teamId }, select: { paidSeats: true, planEndsAt: true },
    });
    if (!team || (input.membershipChanged && team.paidSeats === 0)) return;

    const [subscriptions, orders] = await Promise.all([
        input.polar.listSubscriptionsForTeam(teamId),
        isServerFeatureEnabledForRequest('plans', input.env) ? input.polar.listOrdersForTeam?.(teamId) ?? [] : [],
    ]);
    await recordVerifiedPolarTeamOrders(teamId, orders, input.env);
    const subscription = findTeamSubscription(subscriptions, teamId, offer.polarProductId);
    if (!subscription) {
        if (team.paidSeats === 0) return;
        const now = new Date();
        const planEndsAt = team.planEndsAt && team.planEndsAt < now ? team.planEndsAt : now;
        // Keep the last purchased quantity for Team history and storage grace.
        await inTx(tx => writeTeamPlanStateInTx(tx, teamId, { paidSeats: team.paidSeats, planEndsAt, planVoiceBillingBlocked: false }));
        return;
    }

    const periodEnd = subscription.current_period_end ? new Date(subscription.current_period_end) : null;
    if (!subscription.units || (periodEnd && Number.isNaN(periodEnd.getTime()))) {
        throw new PolarRequestError("Invalid Polar Team subscription facts", null);
    }
    const seated = resolveTeamSubscriptionUnits(await countActiveTeamSeats(db, teamId));
    const pendingConfirmation = subscription.units === seated + 1
        ? await db.teamSeatRequest.findFirst({ where: { teamId, status: "pending_confirmation" }, select: { id: true } })
        : null;
    // A PATCH may have committed at Polar before its response reached us. Keep
    // that one confirmed but unpublished seat until the pending request retries.
    const desired = pendingConfirmation ? subscription.units : seated;
    const paidSeats = subscription.cancel_at_period_end ? subscription.units : await syncPolarSubscriptionUnits(
        { changeSubscriptionUnits: input.polar.changeTeamSubscriptionUnits },
        { ...subscription, units: subscription.units },
        desired,
        true,
    );
    // Never write `planEndsAt = null` on `past_due`: keep the period end (or `now` if absent)
    // so an unpaid Team cannot stay entitled forever and downgrades cleanly after grace.
    // An active Team that schedules cancellation keeps its paid Voice until that period ends.
    const pastDue = isPolarSubscriptionPastDue(subscription);
    const planEndsAt = periodEnd ?? (pastDue ? new Date() : null);
    await inTx(tx => writeTeamPlanStateInTx(tx, teamId, { paidSeats, planEndsAt,
        planVoiceBillingBlocked: pastDue }));
}
