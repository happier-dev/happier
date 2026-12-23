import { markAccountChangedForPlanInTx, writeTeamPlanStateInTx } from "@/app/plans/accountPlanState";
import { isServerFeatureEnabledForRequest } from '@/app/features/catalog/serverFeatureGate';
import { readPlansConfig } from '@/app/plans/plansConfig';
import { readHostedTeamOffer } from "@/app/teams/memberships/teamGrowth";
import { isSeatedTeamRole } from "@/app/teams/memberships/effectiveMembership";
import { finalizeConfirmedTeamSeatRequestInTx } from "@/app/teams/memberships/membershipService";
import { db } from "@/storage/db";
import { inTx, type Tx } from "@/storage/inTx";
import { acquireTeamMutationLockInTx } from "@/app/teams/actorContext";
import { acquireTeamMutationAccountAdmissionInTx } from "@/app/teams/memberships/sessionAccessEffects";
import { readTransactionDatabaseTime } from "@/storage/transactionDatabaseTime";

import { isPolarSubscriptionPastDue } from "./billingFacts";
import { isOccupyingPolarSubscription, TEAM_SUBSCRIBER_OFFER_ID, writeSubscriberTermsInTx } from "./subscriberIntake";
import { PolarRequestError, teamCustomerId, type PolarClient, type PolarReferralDiscountClient, type PolarTeamClient, type PolarUnitSubscription } from "./polarClient";
import { findTeamPolarCheckoutOrder, provePolarCustomer, type PaidPolarCheckout } from "./polarCheckoutReceipt";
import { isMonthlySubscription } from "./polarProductFacts";
import { acceptBillingReconcileEpochInTx, issueBillingReconcileEpochInTx, supersedeBillingReconcileEpochInTx } from "./reconcileEpoch";
import { schedulePlayReferralCredits, schedulePolarReferralCreditsForRenewal } from './customerReferralRewards';
import type { RevenueCatClient } from './revenueCatClient';
import { syncPolarSubscriptionUnits } from "./polarSubscriptionQuantity";
import { countActiveTeamSeats, resolveTeamSubscriptionUnits, schedulePendingTeamSeatConfirmationInTx } from "./teamSeats";
import { recordVerifiedPolarTeamOrders } from './revenueLedger';
import {
    endTeamPlanInTx, enqueueTeamBillingCancellationInTx, isLivePolarTeamSubscription,
    processTeamBillingCancellation, readPendingTeamBillingCancellation,
} from "./teamBillingCancellation";

function isMonthlyTeamPlanSubscription(subscription: PolarUnitSubscription, teamId: string, productId: string): boolean {
    return subscription.product_id === productId && isLivePolarTeamSubscription(subscription, teamId)
        && isMonthlySubscription(subscription);
}

const TEAM_BILLING_LIFECYCLE_SELECT = {
    archivedAt: true, paidSeats: true, planEndsAt: true,
    memberships: { where: { role: "owner" as const }, select: { id: true }, take: 1 },
} as const;

function isTeamBillingEnded(team: Readonly<{ archivedAt: Date | null; memberships: readonly unknown[] }>) {
    return team.archivedAt !== null || team.memberships.length === 0;
}

function readLatestCancellation(reader: Pick<Tx, "teamBillingCancellation">, teamId: string) {
    return reader.teamBillingCancellation.findFirst({
        where: { teamId }, orderBy: [{ requestedAt: "desc" }, { id: "desc" }],
        select: { id: true, completedAt: true },
    });
}

export type TeamSeatConfirmationResult =
    | Readonly<{ ok: true; outcome: "confirmed" | "already_confirmed" }>
    | Readonly<{ ok: false; reason: "request_not_ready" | "waiting_for_prior_request" | "billing_unavailable" | "provider_unavailable" | "admission_unavailable" }>;

/** Confirm Polar quantity before the membership owner publishes a seated role. */
export async function confirmPendingTeamSeatRequest(input: Readonly<{
    teamId: string;
    requestId: string;
    env: NodeJS.ProcessEnv;
    polar: Pick<PolarTeamClient, "listSubscriptionsForTeam" | "changeTeamSubscriptionUnits">;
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

    const [team, pendingCancellation] = await Promise.all([
        db.team.findUnique({ where: { id: input.teamId }, select: TEAM_BILLING_LIFECYCLE_SELECT }),
        readPendingTeamBillingCancellation(db, input.teamId),
    ]);
    if (!team || isTeamBillingEnded(team) || pendingCancellation) {
        return { ok: false, reason: "billing_unavailable" };
    }
    const offer = readHostedTeamOffer(input.env);
    if (!offer) return { ok: false, reason: "billing_unavailable" };
    let subscriptions: PolarUnitSubscription[];
    try {
        subscriptions = await input.polar.listSubscriptionsForTeam(input.teamId);
    } catch {
        return { ok: false, reason: "provider_unavailable" };
    }
    const subscription = subscriptions.find(candidate => isMonthlyTeamPlanSubscription(candidate, input.teamId, offer.polarProductId));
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
            if (finalized.outcome === "already_confirmed") return finalized;
            // Membership finalization admits its Account effects first. Use the same
            // Team lock as reconciliation before publishing the confirmed quantity.
            await acquireTeamMutationLockInTx(tx, input.teamId);
            await supersedeBillingReconcileEpochInTx(tx, teamCustomerId(input.teamId));
            await writeTeamPlanStateInTx(tx, input.teamId, {
                paidSeats: confirmedUnits, planEndsAt, planVoiceBillingBlocked: false,
            });
            // Filling a seat the Team already paid for changes this person's plan, not the Team's.
            await markAccountChangedForPlanInTx(tx, request.accountId);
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

/** A verified event or checkout identifies the Team. Re-read Polar before granting any paid state. */
export async function reconcileTeamBilling(
    teamId: string,
    input: Readonly<{
        env: NodeJS.ProcessEnv;
        polar: Omit<PolarTeamClient, "createTeamCheckout" | "createTeamCustomerSession"> & Partial<Pick<PolarClient, 'listSubscriptionsForRef' | keyof PolarReferralDiscountClient>>;
        revenueCat?: RevenueCatClient | null;
        membershipChanged?: boolean;
        paidCheckout?: PaidPolarCheckout;
    }>,
) {
    const team = await db.team.findUnique({
        where: { id: teamId }, select: TEAM_BILLING_LIFECYCLE_SELECT,
    });
    if (!team || (input.membershipChanged && team.paidSeats === 0)) return;
    const previousCancellation = await readLatestCancellation(db, teamId);
    if (previousCancellation && previousCancellation.completedAt === null) {
        await processTeamBillingCancellation({ id: previousCancellation.id, teamId }, input.polar);
        return;
    }

    const offer = readHostedTeamOffer(input.env);
    const ended = isTeamBillingEnded(team);
    if (!ended && !offer) return;

    const ref = teamCustomerId(teamId);
    const epoch = ended ? null : await inTx(async tx => {
        await acquireTeamMutationLockInTx(tx, teamId);
        return issueBillingReconcileEpochInTx(tx, ref);
    }, { transactionClass: "billing.team-reconcile-issue", isolationLevel: "ReadCommitted" });
    const [subscriptions, orders] = await Promise.all([
        input.polar.listSubscriptionsForTeam(teamId),
        isServerFeatureEnabledForRequest('plans', input.env) ? input.polar.listOrdersForTeam?.(teamId) ?? [] : [],
    ]);
    const checkoutOrder = input.paidCheckout && findTeamPolarCheckoutOrder(input.paidCheckout, teamId, orders);
    if (input.paidCheckout && !checkoutOrder) return;
    const customer = provePolarCustomer(ref, { checkout: input.paidCheckout, subscriptions, orders });
    const referrers = await recordVerifiedPolarTeamOrders(teamId, orders, input.env, ended ? undefined : offer?.polarProductId, customer);
    if (ended) {
        if (!subscriptions.some(subscription => isLivePolarTeamSubscription(subscription, teamId))) return;
        // A checkout opened before the lifecycle ended can still settle at Polar.
        // Confirm that the Team still ended, then reuse the existing outbox owner.
        const intent = await inTx(async tx => {
            await acquireTeamMutationLockInTx(tx, teamId);
            const current = await tx.team.findUnique({ where: { id: teamId }, select: TEAM_BILLING_LIFECYCLE_SELECT });
            return current && isTeamBillingEnded(current) ? enqueueTeamBillingCancellationInTx(tx, teamId, true) : null;
        }, { transactionClass: "billing.team-cancellation.late-checkout", isolationLevel: "ReadCommitted" });
        if (intent) await processTeamBillingCancellation(intent, input.polar);
        return;
    }
    if (!offer || epoch === null) return;

    const applyProjection = (apply: (tx: Tx) => Promise<void>) => inTx(async tx => {
        const recheck = await acquireTeamMutationAccountAdmissionInTx(tx, { teamId, accountIds: [], intent: "exclusive" });
        await acquireTeamMutationLockInTx(tx, teamId);
        await recheck();
        const currentCancellation = await readLatestCancellation(tx, teamId);
        // A cancellation admitted while Polar answered wins over this stale projection.
        if (currentCancellation?.id !== previousCancellation?.id
            || currentCancellation?.completedAt?.getTime() !== previousCancellation?.completedAt?.getTime()) return false;
        if (!await acceptBillingReconcileEpochInTx(tx, ref, epoch)) return false;
        await apply(tx);
        return true;
    }, { transactionClass: "billing.team-reconcile", isolationLevel: "ReadCommitted" });

    if (referrers?.length) {
        const plans = readPlansConfig(input.env);
        if (plans.ok && plans.config) {
            const polarReferrers = new Map(referrers.filter(({ source }) => source === 'polar').map(({ id }) => [id, null]));
            await schedulePolarReferralCreditsForRenewal(input.polar, plans.config, polarReferrers, input.env);
            if (input.revenueCat) {
                const playReferrers = new Map(referrers.filter(({ source }) => source === 'play').map(({ id }) => [id, null]));
                await schedulePlayReferralCredits(input.revenueCat, plans.config, playReferrers, new Date());
            }
        }
    }
    const monthlySubscriptions = subscriptions.filter(candidate => isMonthlyTeamPlanSubscription(candidate, teamId, offer.polarProductId));
    const [subscription] = monthlySubscriptions;
    if (checkoutOrder && (!subscription || checkoutOrder.subscription_id !== subscription.id)) return;
    if (!subscription) {
        // Keep the last purchased quantity for Team history and storage grace.
        await applyProjection(async tx => endTeamPlanInTx(tx, teamId, await readTransactionDatabaseTime(tx)));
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
    const quantityClient = { changeSubscriptionUnits: input.polar.changeTeamSubscriptionUnits };
    let paidSeats: number | undefined = subscription.units;
    if (pendingConfirmation) {
        // A lost response can leave the pending seat at Polar before membership admission.
        // Keep the paid-seat projection at the last admitted quantity.
        paidSeats = undefined;
    } else if (!subscription.cancel_at_period_end) {
        const admittedUnits = Math.max(seated, team.paidSeats);
        const hasUnpublishedIncrease = team.paidSeats > 0 && subscription.units === admittedUnits + 1;
        const current = hasUnpublishedIncrease
            ? { ...subscription, units: await syncPolarSubscriptionUnits(
                quantityClient, { ...subscription, units: subscription.units }, admittedUnits,
            ), pending_update: null }
            : { ...subscription, units: subscription.units };
        // Reductions for seats the Team already admitted still take effect at renewal.
        paidSeats = await syncPolarSubscriptionUnits(quantityClient, current, seated, true);
    }
    // Never write `planEndsAt = null` on `past_due`: keep the period end (or `now` if absent)
    // so an unpaid Team cannot stay entitled forever and downgrades cleanly after grace.
    // An active Team that schedules cancellation keeps its paid Voice until that period ends.
    const pastDue = isPolarSubscriptionPastDue(subscription);
    const planEndsAt = periodEnd ?? (pastDue ? new Date() : null);
    const subscriberTerms = monthlySubscriptions.flatMap(candidate => {
        if (!isOccupyingPolarSubscription(candidate.status)) return [];
        const endsAt = candidate.current_period_end ? new Date(candidate.current_period_end) : null;
        return endsAt && !Number.isFinite(endsAt.getTime()) ? [] : [{ planId: TEAM_SUBSCRIBER_OFFER_ID, endsAt }];
    });
    return await applyProjection(async tx => {
        await writeSubscriberTermsInTx(tx, "team", teamId, subscriberTerms);
        await writeTeamPlanStateInTx(tx, teamId, { ...(paidSeats !== undefined && { paidSeats }), planEndsAt,
            planVoiceBillingBlocked: pastDue, planCancellationScheduled: subscription.cancel_at_period_end === true });
    });
}
