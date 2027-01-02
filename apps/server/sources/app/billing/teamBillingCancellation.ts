import { readTeamPlanStateInTx, writeTeamPlanStateInTx, type TeamPlanState } from "@/app/plans/accountPlanState";
import { acquireTeamMutationLockInTx } from "@/app/teams/actorContext";
import { acquireTeamMutationAccountAdmissionInTx } from "@/app/teams/memberships/sessionAccessEffects";
import { db } from "@/storage/db";
import { afterTx, inTx, type Tx } from "@/storage/inTx";
import { readTransactionDatabaseTime } from "@/storage/transactionDatabaseTime";
import { warn } from "@/utils/logging/log";

import { isPolarSubscriptionPastDue, LIVE_SUBSCRIPTION_STATUSES } from "./billingFacts";
import { isMonthlySubscription, isPolarTeamProduct } from "./polarProductFacts";
import { extendSubscriberTermInTx, isOccupyingPolarSubscription, TEAM_SUBSCRIBER_OFFER_ID, writeSubscriberTermsInTx } from "./subscriberIntake";
import { createPolarClient, PolarRequestError, readPolarConfig, type PolarTeamClient, type PolarUnitSubscription } from "./polarClient";

type CancellationClient = Pick<PolarTeamClient, "listSubscriptionsForTeam" | "revokeSubscription" | "cancelSubscriptionAtPeriodEnd">;
type ScheduledSubscription = Readonly<{ subscription: PolarUnitSubscription; endsAt: Date }>;
type CancellationOutcome =
    | Readonly<{ status: "cancelled" | "pending" }>
    | Readonly<{ status: "scheduled"; completedAt: Date; subscriptions?: ReadonlyMap<string, ScheduledSubscription> }>;

/** Match provider-owned product kind and Team metadata, including legacy checkout customers. */
export function isLivePolarTeamSubscription(subscription: PolarUnitSubscription, teamId: string): boolean {
    return subscription.metadata?.team_id === teamId
        && isPolarTeamProduct(subscription.product)
        && LIVE_SUBSCRIPTION_STATUSES.has(subscription.status);
}

export async function readLivePolarTeamSubscriptions(polar: Pick<PolarTeamClient, "listSubscriptionsForTeam">, teamId: string) {
    return (await polar.listSubscriptionsForTeam(teamId)).filter(subscription => isLivePolarTeamSubscription(subscription, teamId));
}

export async function readPendingTeamBillingCancellation(
    reader: Pick<Tx, "teamBillingCancellation">, teamId: string,
) {
    return reader.teamBillingCancellation.findFirst({
        where: { teamId, completedAt: null },
        select: { id: true, teamId: true, immediate: true },
    });
}

/** The Team/lifecycle owner holds admission when recording the cancellable contract. */
export async function enqueueTeamBillingCancellationInTx(tx: Tx, teamId: string, immediate: boolean) {
    const pending = await readPendingTeamBillingCancellation(tx, teamId);
    if (pending) {
        if (immediate && !pending.immediate) {
            await tx.teamBillingCancellation.update({ where: { id: pending.id }, data: { immediate: true }, select: { id: true } });
        }
        return pending;
    }
    return await tx.teamBillingCancellation.create({
        data: { teamId, immediate },
        select: { id: true, teamId: true },
    });
}

/** Preserve the intent to end billing even when the provider is currently unavailable: at once for archive and erasure, else with the paid period. */
export async function enqueueEndingTeamBillingInTx(
    tx: Tx, team: Readonly<{ id: string; paidSeats: number }>, env: NodeJS.ProcessEnv, immediate = true,
): Promise<void> {
    const config = readPolarConfig(env);
    if (!config && team.paidSeats === 0) return;
    const intent = await enqueueTeamBillingCancellationInTx(tx, team.id, immediate);
    if (!config) return;
    afterTx(tx, () => {
        void processTeamBillingCancellation(intent, createPolarClient(config)).catch(() => {
            warn({ module: "billing", reason: "team_cancellation_settlement_failed" }, "Team billing cancellation remains pending");
        });
    });
}

/** End paid access via the same projection writer used by provider reconciliation. */
export async function endTeamPlanInTx(
    tx: Tx, teamId: string, now: Date, endedAt: Date | null = null,
    current?: TeamPlanState,
): Promise<void> {
    await writeSubscriberTermsInTx(tx, "team", teamId, [], { plan: null, endedAt }, now);
    const team = current ?? await readTeamPlanStateInTx(tx, teamId);
    if (!team || team.paidSeats === 0) return;
    await writeTeamPlanStateInTx(tx, teamId, {
        paidSeats: team.paidSeats,
        planEndsAt: team.planEndsAt && team.planEndsAt < now ? team.planEndsAt : now,
        planVoiceBillingBlocked: false,
        planCancellationScheduled: true,
        planSubscriptionId: null,
    }, { current: team });
}

/** Read provider truth before every retry. A lost DELETE response needs no second DELETE. */
export async function processTeamBillingCancellation(
    intent: Readonly<{ id: string; teamId: string }>, polar: CancellationClient,
): Promise<CancellationOutcome> {
    const current = await db.teamBillingCancellation.findUniqueOrThrow({
        where: { id: intent.id }, select: { immediate: true, completedAt: true, providerOutcome: true },
    });
    if (current.completedAt !== null) {
        return current.providerOutcome === "scheduled"
            ? { status: "scheduled", completedAt: current.completedAt }
            : { status: "cancelled" };
    }
    const pending = { id: intent.id, completedAt: null, immediate: current.immediate };
    let providerOutcome: "revoked" | "scheduled" | "no_live_subscription";
    const scheduled = new Map<string, ScheduledSubscription>();
    try {
        const subscriptions = await readLivePolarTeamSubscriptions(polar, intent.teamId);
        if (!await db.teamBillingCancellation.findFirst({
            where: pending, select: { id: true },
        })) return { status: "pending" };
        const byId = new Map(subscriptions.map(subscription => [subscription.id, subscription]));
        await Promise.all(Array.from(byId.values(), async subscription => {
            if (current.immediate) return await polar.revokeSubscription(subscription.id);
            const acknowledged = subscription.cancel_at_period_end
                ? subscription : await polar.cancelSubscriptionAtPeriodEnd(subscription.id);
            const endsAt = new Date(acknowledged?.current_period_end ?? "");
            if (acknowledged?.id !== subscription.id || acknowledged.cancel_at_period_end !== true
                || !LIVE_SUBSCRIPTION_STATUSES.has(acknowledged.status) || !Number.isFinite(endsAt.getTime())) {
                throw new PolarRequestError("Invalid Polar Team cancellation response", null);
            }
            // The listing proves which Team and product own the subscription. The acknowledgement carries the current terms.
            scheduled.set(subscription.id, { endsAt, subscription: {
                ...acknowledged, product_id: subscription.product_id, product: subscription.product, metadata: subscription.metadata,
            } });
        }));
        providerOutcome = subscriptions.length === 0 ? "no_live_subscription" : current.immediate ? "revoked" : "scheduled";
    } catch (error) {
        if (!(error instanceof PolarRequestError)) throw error;
        await db.teamBillingCancellation.updateMany({
            where: pending,
            data: { lastProviderFailure: error.status === null ? "request_unconfirmed" : `http_${error.status}` },
        });
        return { status: "pending" };
    }

    return await inTx<CancellationOutcome>(async tx => {
        const recheck = await acquireTeamMutationAccountAdmissionInTx(tx, { teamId: intent.teamId, accountIds: [], intent: "exclusive" });
        await acquireTeamMutationLockInTx(tx, intent.teamId);
        await recheck();
        const now = await readTransactionDatabaseTime(tx);
        const completed = await tx.teamBillingCancellation.updateMany({
            where: pending,
            data: { completedAt: now, providerOutcome, lastProviderFailure: null },
        });
        if (completed.count === 0) return { status: "pending" };
        if (providerOutcome === "scheduled") {
            const team = await readTeamPlanStateInTx(tx, intent.teamId);
            // All qualifying subscriptions can keep the Team's single counted place occupied.
            let latestTermEnd: Date | undefined;
            for (const { subscription, endsAt } of scheduled.values()) {
                if (endsAt > (latestTermEnd ?? now)
                    && isMonthlySubscription(subscription) && isOccupyingPolarSubscription(subscription.status)) {
                    latestTermEnd = endsAt;
                }
            }
            if (team && latestTermEnd) {
                await extendSubscriberTermInTx(tx, "team", intent.teamId, {
                    planId: TEAM_SUBSCRIBER_OFFER_ID, endsAt: latestTermEnd,
                });
            }
            // A Team from before the binding existed is funded by its only subscription.
            const funding = team?.planSubscriptionId ? scheduled.get(team.planSubscriptionId)
                : scheduled.size === 1 ? scheduled.values().next().value : undefined;
            if (team && funding) {
                await writeTeamPlanStateInTx(tx, intent.teamId, {
                    planEndsAt: funding.endsAt,
                    planVoiceBillingBlocked: isPolarSubscriptionPastDue(funding.subscription),
                    planCancellationScheduled: true,
                }, { current: team });
            }
            return { status: "scheduled", completedAt: now, subscriptions: scheduled };
        }
        await endTeamPlanInTx(tx, intent.teamId, now);
        return { status: "cancelled" };
    }, { transactionClass: "billing.team-cancellation.settle", isolationLevel: "ReadCommitted" });
}

/** The billing sweep retries durable intents independently of Team/Account existence. */
export async function drainTeamBillingCancellationOutbox(polar: CancellationClient, shouldStop = () => false) {
    const intents = await db.teamBillingCancellation.findMany({
        where: { completedAt: null },
        orderBy: [{ requestedAt: "asc" }, { id: "asc" }],
        select: { id: true, teamId: true },
    });
    let completed = 0;
    let examined = 0;
    for (const intent of intents) {
        if (shouldStop()) break;
        examined++;
        try {
            if ((await processTeamBillingCancellation(intent, polar)).status !== "pending") completed++;
        } catch {
            warn({ module: "billing", reason: "team_cancellation_settlement_failed" }, "Team billing cancellation remains pending");
        }
    }
    return { examined, completed, pending: examined - completed };
}
