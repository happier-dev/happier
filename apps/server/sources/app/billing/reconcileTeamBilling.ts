import { writeTeamPlanStateInTx } from "@/app/plans/accountPlanState";
import { isServerFeatureEnabledForRequest } from '@/app/features/catalog/serverFeatureGate';
import { readHostedTeamOffer } from "@/app/teams/memberships/teamGrowth";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";

import { isPolarSubscriptionPastDue, LIVE_SUBSCRIPTION_STATUSES } from "./billingFacts";
import { PolarRequestError, type PolarTeamClient } from "./polarClient";
import { syncPolarSubscriptionUnits } from "./polarSubscriptionQuantity";
import { countActiveTeamSeats, resolveTeamSubscriptionUnits } from "./teamSeats";
import { recordVerifiedPolarTeamOrders } from './revenueLedger';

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
    const subscription = subscriptions.find(candidate =>
        candidate.metadata?.team_id === teamId
        && candidate.product_id === offer.polarProductId
        && candidate.product?.metadata?.happier_kind === "team"
        && LIVE_SUBSCRIPTION_STATUSES.has(candidate.status));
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
    const desired = resolveTeamSubscriptionUnits(await countActiveTeamSeats(db, teamId));
    const paidSeats = await syncPolarSubscriptionUnits(
        { changeSubscriptionUnits: (id, units) => input.polar.changeTeamSubscriptionUnits(id, units) },
        { id: subscription.id, units: subscription.units },
        desired,
    );
    // Never write `planEndsAt = null` on `past_due`: keep the period end (or `now` if absent)
    // so an unpaid Team cannot stay entitled forever and downgrades cleanly after grace.
    // An active Team that schedules cancellation keeps its paid Voice until that period ends.
    const pastDue = isPolarSubscriptionPastDue(subscription);
    const planEndsAt = periodEnd ?? (pastDue ? new Date() : null);
    await inTx(tx => writeTeamPlanStateInTx(tx, teamId, { paidSeats, planEndsAt,
        planVoiceBillingBlocked: pastDue }));
}
