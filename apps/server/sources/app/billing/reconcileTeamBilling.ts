import type { BillingCheckoutReceiptV1 } from "@happier-dev/protocol/plans/accountPlanV1";
import { readTeamSeatPurchaseTermsV1, TEAM_ACTIVE_SUBSCRIPTION_REQUIRED_DETAILS_V1, TEAM_SEAT_PRICE_CONFIRMATION_DETAILS_V1, writeTeamSeatPurchaseTermsV1 } from "@happier-dev/protocol/teams";
import { markAccountChangedForPlanInTx, readTeamPlanStateInTx, writeTeamPlanStateInTx, type TeamPlanState } from "@/app/plans/accountPlanState";
import { isServerFeatureEnabledForRequest } from '@/app/features/catalog/serverFeatureGate';
import { readPlansConfig } from '@/app/plans/plansConfig';
import { selectTeamSeatPrice } from "@/app/plans/teamSeatPrice";
import { hasActiveTeamPlan, readHostedTeamOffer } from "@/app/teams/memberships/teamGrowth";
import { isSeatedTeamRole } from "@/app/teams/memberships/effectiveMembership";
import { assertTeamSeatRequestCanJoinInTx, finalizeConfirmedTeamSeatRequestInTx, fitTeamMembershipsToPurchasedSeatsInTx, TeamSeatAdmissionRefusedError } from "@/app/teams/memberships/membershipService";
import { db } from "@/storage/db";
import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { acquireTeamMutationLockInTx } from "@/app/teams/actorContext";
import { publishTeamChangedInTx } from "@/app/teams/teamChanges";
import { acquireTeamMutationAccountAdmissionInTx } from "@/app/teams/memberships/sessionAccessEffects";
import { readTransactionDatabaseTime } from "@/storage/transactionDatabaseTime";
import { log } from "@/utils/logging/log";

import { changeKeptPolarSubscription } from "./accountPlanSubscription";
import { isPolarSubscriptionPastDue, LIVE_SUBSCRIPTION_STATUSES } from "./billingFacts";
import { extendSubscriberTermInTx, isOccupyingPolarSubscription, TEAM_SUBSCRIBER_OFFER_ID, writeSubscriberTermsInTx } from "./subscriberIntake";
import { latestDate } from "./subscriberPeriods";
import { PolarRequestError, teamCustomerId, type PolarClient, type PolarOrder, type PolarReferralDiscountClient, type PolarTeamClient, type PolarUnitSubscription } from "./polarClient";
import { findTeamPolarCheckoutOrder, hasCompletedPolarCheckoutSubscription, provePolarCustomer, type PaidPolarCheckout } from "./polarCheckoutReceipt";
import { isMonthlySubscription, readPolarSubscriptionPayment, readRemainingPolarPeriodShare } from "./polarProductFacts";
import { acceptBillingReconcileEpochInTx, issueBillingReconcileEpochInTx, supersedeBillingReconcileEpochInTx } from "./reconcileEpoch";
import {
    removeRevokedPolarReferralCredits, schedulePlayReferralCredits, schedulePolarReferralCreditsForRenewal,
} from './customerReferralRewards';
import { isReversedPolarReferralOrder } from './polarOrderCorrections';
import type { RevenueCatClient } from './revenueCatClient';
import { syncPolarSubscriptionUnits } from "./polarSubscriptionQuantity";
import {
    countActiveTeamSeats,
    readTeamSeatApprovalSubscriptionId,
    resolveTeamSubscriptionUnits,
    scheduleNextTeamSeatConfirmationInTx,
    scheduleReleasedTeamSeatInTx,
    writeTeamSeatApprovalSubscription,
} from "./teamSeats";
import { recordVerifiedPolarTeamOrders } from './revenueLedger';
import {
    endTeamPlanInTx, enqueueEndingTeamBillingInTx, enqueueTeamBillingCancellationInTx, isLivePolarTeamSubscription,
    processTeamBillingCancellation, readPendingTeamBillingCancellation,
} from "./teamBillingCancellation";

/** The live monthly Team offer used for seat quotes, invoices and plan reconciliation. */
export function readMonthlyTeamPlanSubscriptions(
    subscriptions: readonly PolarUnitSubscription[], teamId: string, productId: string,
): PolarUnitSubscription[] {
    return subscriptions.filter(subscription => subscription.product_id === productId
        && isLivePolarTeamSubscription(subscription, teamId) && isMonthlySubscription(subscription));
}

/** Use the subscription already funding the Team. Only reconciliation may adopt a different one. */
export function selectTeamPlanSubscription(
    candidates: readonly PolarUnitSubscription[], recordedSubscriptionId: string | null | undefined,
    adoption?: Readonly<{ checkoutSubscription?: PolarUnitSubscription }>,
): PolarUnitSubscription | undefined {
    const recorded = candidates.find(candidate => candidate.id === recordedSubscriptionId);
    if (recorded) return recorded;
    if (!adoption) return recordedSubscriptionId == null && candidates.length === 1 ? candidates[0] : undefined;
    if (adoption.checkoutSubscription) return adoption.checkoutSubscription;

    // Older checkouts and unnamed renewals have no receipt to identify the plan.
    // Prefer the earliest start and break ties independently of Polar's list order.
    let earliest: PolarUnitSubscription | undefined;
    let earliestStart = Infinity;
    for (const candidate of candidates) {
        const startedAt = Date.parse(candidate.started_at ?? "");
        const start = Number.isFinite(startedAt) ? startedAt : Infinity;
        if (!earliest || start < earliestStart || (start === earliestStart && candidate.id < earliest.id)) {
            earliest = candidate;
            earliestStart = start;
        }
    }
    return earliest;
}

const TEAM_BILLING_LIFECYCLE_SELECT = {
    archivedAt: true, paidSeats: true, planEndsAt: true, autoApproveSeats: true, planSubscriptionId: true,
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
    | Readonly<{ ok: false; reason: "request_not_ready" | "waiting_for_prior_request" | "payment_failed" | "purchase_not_agreed" | "renewal_not_agreed" | "approved_for_earlier_plan" | "billing_unavailable" | "active_team_subscription_required" | "provider_unavailable" | "subscription_lookup_unavailable" | "admission_unavailable" | "member_limit_reached" }>;

/** The refusal every route gives when an owner's yes did not add the seat; null while it is added or still being added. */
export function readTeamSeatConfirmationRefusal(result: TeamSeatConfirmationResult) {
    if (result.ok || result.reason === "waiting_for_prior_request") return null;
    switch (result.reason) {
        case "payment_failed": return { status: 402, error: "payment_failed" } as const;
        case "subscription_lookup_unavailable": return { status: 502, error: "provider_unavailable", purchaseMayContinue: false } as const;
        case "provider_unavailable": return { status: 502, error: "provider_unavailable", purchaseMayContinue: true } as const;
        case "approved_for_earlier_plan":
        case "purchase_not_agreed":
            return { status: 409, error: "team_seat_request_conflict", details: TEAM_SEAT_PRICE_CONFIRMATION_DETAILS_V1 } as const;
        case "active_team_subscription_required":
            return { status: 409, error: "team_seat_request_conflict", details: TEAM_ACTIVE_SUBSCRIPTION_REQUIRED_DETAILS_V1 } as const;
        case "billing_unavailable":
        case "renewal_not_agreed": return { status: 409, error: "team_seat_request_conflict" } as const;
        case "admission_unavailable": return { status: 409, error: "team_seat_admission_unavailable" } as const;
        case "member_limit_reached": return { status: 409, error: "team_member_limit_reached" } as const;
        case "request_not_ready": return { status: 404, error: "team_not_found" } as const;
    }
}

/** Whether one more person needs a seat, and what it would cost for the rest of the paid period. */
export function readNextTeamSeatQuote(
    subscription: PolarUnitSubscription, input: Readonly<{ seated: number; price: { amountMinor: number; currency: string }; now: Date }>,
): Readonly<{ nextSeatBuysSeat: boolean; nextSeatDueNowMinor?: number; nextSeatPurchase?: string }> | undefined {
    if (!subscription.units || isPolarSubscriptionPastDue(subscription)) return undefined;
    const added = resolveTeamSubscriptionUnits(input.seated + 1) - subscription.units;
    const buysSeat = added > 0;
    const remaining = readRemainingPolarPeriodShare(subscription, input.now);
    const dueNowMinor = buysSeat ? (remaining === null ? undefined : Math.round(added * input.price.amountMinor * remaining)) : 0;
    return {
        nextSeatBuysSeat: buysSeat,
        ...(dueNowMinor !== undefined && {
            nextSeatDueNowMinor: dueNowMinor,
            nextSeatPurchase: writeTeamSeatPurchaseTermsV1({
                subscriptionId: subscription.id, currency: input.price.currency,
                monthlyMinor: input.price.amountMinor, dueNowMinor,
            }),
        }),
    };
}

const readAdmissionRefusalReason = (error: Error) =>
    error instanceof TeamSeatAdmissionRefusedError && error.refusal === "team_member_limit_reached" ? "member_limit_reached" as const : "admission_unavailable" as const;

/** Polar changes no units of a plan that is set to end, so the seat goes back first. False when somebody else joined: that keeps the plan. */
async function releaseSeatOfEndingTeam(
    polar: Pick<PolarTeamClient, "changeTeamSubscriptionUnits">, paid: PolarUnitSubscription & Readonly<{ units: number }>, teamId: string,
    chargedUnits: number, offer: NonNullable<ReturnType<typeof readHostedTeamOffer>>,
): Promise<boolean> {
    if (resolveTeamSubscriptionUnits(await countActiveTeamSeats(db, teamId)) > paid.units) return false;
    try {
        await polar.changeTeamSubscriptionUnits(paid.id, paid.units, "prorate");
    } catch {
        log({ module: "billing", level: "error", teamId, subscriptionId: paid.id }, "A seat nobody took stays charged until the Team's plan ends");
        return true;
    }
    const price = selectTeamSeatPrice(offer);
    const remaining = readRemainingPolarPeriodShare(paid, new Date());
    const creditMinor = price && remaining !== null ? Math.round((chargedUnits - paid.units) * price.amountMinor * remaining) : null;
    log({ module: "billing", level: "error", teamId, subscriptionId: paid.id, creditMinor, currency: price?.currency },
        "A seat nobody took was credited, but the Team's plan ends without another bill: refund it at Polar");
    return true;
}

/** Another confirmation changed the request during the provider call. Use its current outcome. */
async function readChangedTeamSeatConfirmation(
    requestId: string, unavailable: "request_not_ready" | "member_limit_reached" | "admission_unavailable" = "request_not_ready",
): Promise<TeamSeatConfirmationResult> {
    const current = await db.teamSeatRequest.findUnique({ where: { id: requestId }, select: { status: true } });
    if (current?.status === "confirmed") return { ok: true, outcome: "already_confirmed" };
    if (current?.status === "pending_approval") return { ok: false, reason: "purchase_not_agreed" };
    if (current?.status === "pending_confirmation") return { ok: false, reason: "waiting_for_prior_request" };
    return { ok: false, reason: unavailable };
}

/** The person did not join, so the owner is asked again instead of the seat staying half added. */
async function returnTeamSeatRequestToApproval(
    request: Readonly<{ id: string; teamId: string; updatedAt: Date; purchaseAgreed: boolean; purchaseShown: string | null }>,
    reason: "payment_failed" | "purchase_not_agreed" | "renewal_not_agreed" | "approved_for_earlier_plan" | "active_team_subscription_required" | "member_limit_reached" | "admission_unavailable",
    /** The Team was set to end before this seat, and ends again. */
    ending?: Readonly<{ paidSeats: number; env: NodeJS.ProcessEnv }>,
): Promise<TeamSeatConfirmationResult> {
    const returned = await inTx(async tx => {
        if (ending) await enqueueEndingTeamBillingInTx(tx, { id: request.teamId, paidSeats: ending.paidSeats }, ending.env, false);
        const updated = await tx.teamSeatRequest.updateMany({
            where: { id: request.id, status: "pending_confirmation", updatedAt: request.updatedAt,
                purchaseAgreed: request.purchaseAgreed, purchaseShown: request.purchaseShown },
            data: { status: "pending_approval", purchaseAgreed: false, purchaseShown: null },
        });
        if (updated.count === 0) return false;
        await publishTeamChangedInTx(tx, { teamId: request.teamId, discussions: "unchanged" });
        // Nothing changed at Polar before these answers. When the Home had no place, Polar may already hold the seat.
        if (reason === "payment_failed" || reason === "purchase_not_agreed" || reason === "renewal_not_agreed"
            || reason === "approved_for_earlier_plan" || reason === "active_team_subscription_required") await scheduleNextTeamSeatConfirmationInTx(tx, request.teamId);
        else if (!ending) await scheduleReleasedTeamSeatInTx(tx, request.teamId);
        return true;
    });
    if (returned) return { ok: false, reason };
    const refusal = reason === "member_limit_reached" || reason === "admission_unavailable" ? reason : "request_not_ready";
    return await readChangedTeamSeatConfirmation(request.id, refusal);
}

/** Rolls the admission back, so the person is confirmed again against the current number of seats. */
class TeamSeatTakenError extends Error {}

/** Confirm Polar quantity before the membership owner publishes a seated role. */
export async function confirmPendingTeamSeatRequest(input: Readonly<{
    teamId: string;
    requestId: string;
    env: NodeJS.ProcessEnv;
    polar: Pick<PolarTeamClient, "listSubscriptionsForTeam" | "changeTeamSubscriptionUnits" | "resumeSubscription" | "cancelSubscriptionAtPeriodEnd">;
    /** True only for an owner's own yes to a price that said so: nothing else turns the renewal of an ending plan on again. */
    mayRenew?: boolean;
    /** A live owner's yes. A worker continues the approval saved on the request. */
    approval?: Readonly<{ purchaseShown?: string }>;
}>): Promise<TeamSeatConfirmationResult> {
    const request = await db.teamSeatRequest.findUnique({ where: { id: input.requestId } });
    if (!request || request.teamId !== input.teamId || !isSeatedTeamRole(request.requestedRole)) {
        return { ok: false, reason: "request_not_ready" };
    }
    if (request.status === "confirmed") return { ok: true, outcome: "already_confirmed" };
    if (input.approval && request.status === "pending_approval") return { ok: false, reason: "purchase_not_agreed" };
    if (request.status !== "pending_confirmation") return { ok: false, reason: "request_not_ready" };

    const livePurchase = input.approval?.purchaseShown;
    const liveTerms = readTeamSeatPurchaseTermsV1(livePurchase);
    const savedSubscriptionId = readTeamSeatApprovalSubscriptionId(request.purchaseShown);
    const savedTerms = request.purchaseAgreed ? readTeamSeatPurchaseTermsV1(request.purchaseShown) : undefined;
    const queuedSubscriptionId = savedSubscriptionId ?? savedTerms?.subscriptionId;
    const approvedSubscriptionId = liveTerms?.subscriptionId ?? queuedSubscriptionId;

    const recordPurchase = async (purchaseShown: string | null, purchaseAgreed: boolean) => {
        const recorded = await db.teamSeatRequest.updateMany({
            where: { id: request.id, status: "pending_confirmation", updatedAt: request.updatedAt,
                purchaseAgreed: request.purchaseAgreed, purchaseShown: request.purchaseShown },
            // Keep the approval time, even if a replacement subscription started during the lookup.
            data: { purchaseAgreed, purchaseShown, updatedAt: request.updatedAt },
        });
        if (recorded.count === 0) return false;
        request.purchaseAgreed = purchaseAgreed;
        request.purchaseShown = purchaseShown;
        return true;
    };
    if (input.approval) {
        // Keep the approved plan through a lookup failure. Only verified terms can carry consent to buy.
        const withdrawsPrice = !livePurchase && request.purchaseAgreed;
        const changesUnverifiedPlan = !request.purchaseAgreed && approvedSubscriptionId !== queuedSubscriptionId;
        if ((withdrawsPrice || changesUnverifiedPlan)
            && !await recordPurchase(writeTeamSeatApprovalSubscription(approvedSubscriptionId), false)) {
            return await readChangedTeamSeatConfirmation(request.id);
        }
    }

    const oldest = await db.teamSeatRequest.findFirst({
        where: { teamId: input.teamId, status: "pending_confirmation" },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true },
    });
    const waitsForPrior = oldest?.id !== request.id;
    const waitForPrior = async () => {
        // One that got stuck when Polar didn't answer is tried again now, so it doesn't hold up this one.
        await inTx(async tx => { await scheduleNextTeamSeatConfirmationInTx(tx, input.teamId); });
        return { ok: false, reason: "waiting_for_prior_request" } as const;
    };
    if (waitsForPrior && !livePurchase) return await waitForPrior();

    const [team, pendingCancellation] = await Promise.all([
        db.team.findUnique({ where: { id: input.teamId }, select: TEAM_BILLING_LIFECYCLE_SELECT }),
        readPendingTeamBillingCancellation(db, input.teamId),
    ]);
    if (!team || isTeamBillingEnded(team) || pendingCancellation) {
        return { ok: false, reason: "billing_unavailable" };
    }
    const offer = readHostedTeamOffer(input.env);
    if (!offer) return { ok: false, reason: "billing_unavailable" };
    try {
        await inReadSnapshot(tx => assertTeamSeatRequestCanJoinInTx(tx, { requestId: request.id, env: input.env }));
    } catch (error) {
        if (error instanceof TeamSeatAdmissionRefusedError) return await returnTeamSeatRequestToApproval(request, readAdmissionRefusalReason(error));
        throw error;
    }
    let subscriptions: PolarUnitSubscription[];
    try {
        subscriptions = await input.polar.listSubscriptionsForTeam(input.teamId);
    } catch {
        if (waitsForPrior) await waitForPrior();
        return { ok: false, reason: "subscription_lookup_unavailable" };
    }
    const monthlySubscriptions = readMonthlyTeamPlanSubscriptions(subscriptions, input.teamId, offer.polarProductId);
    if (monthlySubscriptions.length === 0) return await returnTeamSeatRequestToApproval(request, "active_team_subscription_required");
    const subscription = selectTeamPlanSubscription(monthlySubscriptions, team.planSubscriptionId);
    if (subscription && isPolarSubscriptionPastDue(subscription)) return await returnTeamSeatRequestToApproval(request, "payment_failed");
    if (!subscription || !["active", "trialing"].includes(subscription.status) || !subscription.units) {
        return { ok: false, reason: "billing_unavailable" };
    }
    const planEndsAt = subscription.current_period_end ? new Date(subscription.current_period_end) : null;
    if (planEndsAt && Number.isNaN(planEndsAt.getTime())) return { ok: false, reason: "provider_unavailable" };
    // The same request can be confirmed twice at once; its person is one seat, whether or not they already joined.
    const seated = await countActiveTeamSeats(db, input.teamId, request.accountId);
    const desired = resolveTeamSubscriptionUnits(seated + 1);
    const current = { ...subscription, units: subscription.units };
    const buysSeat = current.units < desired;
    const automatic = !input.approval && request.purchaseAgreed && savedSubscriptionId !== null;
    const shownTerms = input.approval ? liveTerms : savedTerms;
    if (approvedSubscriptionId && approvedSubscriptionId !== subscription.id) {
        return await returnTeamSeatRequestToApproval(request, "approved_for_earlier_plan");
    }
    const price = shownTerms && (buysSeat || waitsForPrior) ? selectTeamSeatPrice(offer) : null;
    const currentTerms = price
        ? readTeamSeatPurchaseTermsV1(readNextTeamSeatQuote(current, { seated, price, now: new Date() })?.nextSeatPurchase)
        : undefined;
    const shownPurchase = shownTerms && currentTerms && shownTerms.currency === currentTerms.currency
        && currentTerms.monthlyMinor <= shownTerms.monthlyMinor && currentTerms.dueNowMinor <= shownTerms.dueNowMinor;
    if ((!input.approval && !approvedSubscriptionId) || (buysSeat && !automatic && !shownPurchase)) {
        return await returnTeamSeatRequestToApproval(request, "purchase_not_agreed");
    }
    // An ending plan needs no change at Polar for a seat it already paid for, and it still ends.
    const keepsPlan = subscription.cancel_at_period_end === true && buysSeat;
    if (keepsPlan && !input.mayRenew) return await returnTeamSeatRequestToApproval(request, "renewal_not_agreed");
    // A prior request can still take a paid place. Verify the queued owner's price while the live answer is here.
    if (livePurchase && shownPurchase && !await recordPurchase(livePurchase, true)) {
        return await readChangedTeamSeatConfirmation(request.id);
    }
    if (waitsForPrior) return await waitForPrior();
    let confirmedUnits = current.units;
    try {
        if (keepsPlan || !subscription.cancel_at_period_end) {
            // A new seat is paid for when it starts; otherwise ending the plan before the next bill would leave it unpaid.
            confirmedUnits = await changeKeptPolarSubscription(input.polar, subscription, () => syncPolarSubscriptionUnits(
                { changeSubscriptionUnits: input.polar.changeTeamSubscriptionUnits },
                current,
                subscription.pending_update?.units != null ? desired : Math.max(current.units, desired),
                true,
                "invoice",
            ), () => input.polar.listSubscriptionsForTeam(input.teamId));
        }
    } catch (error) {
        if (error instanceof PolarRequestError && error.status === 402) return await returnTeamSeatRequestToApproval(request, "payment_failed");
        return { ok: false, reason: "provider_unavailable" };
    }
    if (confirmedUnits < desired) return { ok: false, reason: "provider_unavailable" };
    const confirmedPlan = {
        paidSeats: confirmedUnits, planEndsAt, planVoiceBillingBlocked: false,
        planCancellationScheduled: subscription.cancel_at_period_end === true && !keepsPlan,
        planSubscriptionId: subscription.id,
    } satisfies TeamPlanState;

    let result: Awaited<ReturnType<typeof finalizeConfirmedTeamSeatRequestInTx>>;
    try {
        result = await inTx(async tx => {
            const finalized = await finalizeConfirmedTeamSeatRequestInTx(tx, {
                requestId: request.id, teamId: input.teamId,
                accountId: request.accountId, requestedRole: request.requestedRole, env: input.env, confirmedPlan,
            });
            if (finalized.outcome === "already_confirmed") return finalized;
            // Membership finalization holds the Team lock through quantity publication.
            // Another approval can take the seat this one was given while Polar answered.
            const plan = await readTeamPlanStateInTx(tx, input.teamId);
            if (!plan || (plan.planSubscriptionId !== team.planSubscriptionId && plan.planSubscriptionId !== confirmedPlan.planSubscriptionId)
                || await countActiveTeamSeats(tx, input.teamId) > confirmedPlan.paidSeats) throw new TeamSeatTakenError();
            await supersedeBillingReconcileEpochInTx(tx, teamCustomerId(input.teamId));
            if (plan.planEndsAt && confirmedPlan.planEndsAt && confirmedPlan.planEndsAt > plan.planEndsAt) {
                await extendSubscriberTermInTx(tx, "team", input.teamId, { planId: TEAM_SUBSCRIBER_OFFER_ID, endsAt: confirmedPlan.planEndsAt });
            }
            await writeTeamPlanStateInTx(tx, input.teamId, confirmedPlan, { current: plan });
            // Filling a seat the Team already paid for changes this person's plan, not the Team's.
            await markAccountChangedForPlanInTx(tx, request.accountId);
            await scheduleNextTeamSeatConfirmationInTx(tx, input.teamId);
            return finalized;
        });
    } catch (error) {
        if (error instanceof TeamSeatTakenError) return await confirmPendingTeamSeatRequest(input);
        if (error instanceof Error && error.message.startsWith("team_seat_request_")) {
            const endsWithoutSeat = keepsPlan && await releaseSeatOfEndingTeam(input.polar, current, input.teamId, confirmedUnits, offer);
            return await returnTeamSeatRequestToApproval(request, readAdmissionRefusalReason(error), endsWithoutSeat ? { paidSeats: current.units, env: input.env } : undefined);
        }
        throw error;
    }
    return { ok: true, outcome: result.outcome };
}

type TeamBillingReconcileInput = Readonly<{
    env: NodeJS.ProcessEnv;
    polar: Omit<PolarTeamClient, "prepareTeamCustomer" | "createTeamCheckout" | "createTeamCustomerSession" | "resumeSubscription"> & Partial<Pick<PolarClient, 'listSubscriptionsForRef' | keyof PolarReferralDiscountClient>>;
    revenueCat?: RevenueCatClient | null;
    membershipChanged?: boolean;
    paidCheckout?: PaidPolarCheckout;
}>;

/**
 * A verified event or checkout identifies the Team. Re-read Polar before granting any paid state.
 * Orders only feed the revenue ledger and prove a new checkout, so a failed order read doesn't stop the seats from
 * settling; it is still reported, and Polar or the daily sweep then delivers the payment again.
 */
export async function reconcileTeamBilling(teamId: string, input: TeamBillingReconcileInput) {
    let ordersFailure: PolarRequestError | undefined;
    const result = await reconcileTeamSubscription(teamId, input, async () => {
        try {
            return await input.polar.listOrdersForTeam?.(teamId) ?? [];
        } catch (error) {
            if (input.paidCheckout || !(error instanceof PolarRequestError)) throw error;
            ordersFailure = error;
            return [];
        }
    });
    if (ordersFailure) throw ordersFailure;
    return result;
}

type TeamCheckoutReceiptResult = Readonly<{
    checkoutReceipt: BillingCheckoutReceiptV1;
    checkoutRefunded?: true;
}>;

async function reconcileTeamSubscription(
    teamId: string, input: TeamBillingReconcileInput, listOrders: () => Promise<PolarOrder[]>,
): Promise<TeamCheckoutReceiptResult | undefined> {
    const team = await db.team.findUnique({
        where: { id: teamId }, select: TEAM_BILLING_LIFECYCLE_SELECT,
    });
    if (!team || (input.membershipChanged && team.paidSeats === 0)) return;
    const previousCancellation = await readLatestCancellation(db, teamId);
    const shouldReadOrders = !input.membershipChanged && isServerFeatureEnabledForRequest('plans', input.env);
    const offer = readHostedTeamOffer(input.env);
    const lifecycleEnded = isTeamBillingEnded(team);
    const ref = teamCustomerId(teamId);
    const epoch = lifecycleEnded || !offer ? null : await inTx(async tx => {
        await acquireTeamMutationLockInTx(tx, teamId);
        return issueBillingReconcileEpochInTx(tx, ref);
    }, { transactionClass: "billing.team-reconcile-issue", isolationLevel: "ReadCommitted" });
    let subscriptionRead: Promise<PolarUnitSubscription[]> | undefined;
    const readSubscriptions = () => subscriptionRead ??= input.polar.listSubscriptionsForTeam(teamId);
    const cancellation = previousCancellation?.completedAt === null
        ? await processTeamBillingCancellation({ id: previousCancellation.id, teamId }, {
            listSubscriptionsForTeam: readSubscriptions,
            revokeSubscription: id => input.polar.revokeSubscription(id),
            cancelSubscriptionAtPeriodEnd: id => input.polar.cancelSubscriptionAtPeriodEnd(id),
        })
        : undefined;
    const scheduled = cancellation?.status === "scheduled" ? cancellation : undefined;
    const ended = lifecycleEnded || (cancellation !== undefined && !scheduled);
    if (cancellation && (input.paidCheckout || (!scheduled && !shouldReadOrders))) return;
    if (!cancellation && !ended && !offer) return;

    const [listedSubscriptions, orders] = await Promise.all([
        readSubscriptions(),
        shouldReadOrders ? listOrders() : [],
    ]);
    const subscriptions = listedSubscriptions.map(subscription =>
        scheduled?.subscriptions?.get(subscription.id)?.subscription ?? subscription);
    const checkoutOrder = input.paidCheckout && findTeamPolarCheckoutOrder(input.paidCheckout, teamId, orders);
    if (input.paidCheckout && !checkoutOrder) return;
    // The exact order determines the refund. The subscription still determines the Team's plan.
    const refundedReceipt: TeamCheckoutReceiptResult | undefined = checkoutOrder?.status === "refunded"
        ? { checkoutReceipt: { status: "refused", reason: "checkout_failed" }, checkoutRefunded: true }
        : undefined;
    const customer = provePolarCustomer(ref, { checkout: input.paidCheckout, subscriptions, orders });
    const referrers = await recordVerifiedPolarTeamOrders(teamId, orders, input.env, ended ? undefined : offer?.polarProductId, customer);
    await removeRevokedPolarReferralCredits(input.polar, orders.flatMap(order =>
        order.metadata?.team_id === teamId && isReversedPolarReferralOrder(order) ? [order.id] : []));
    if (cancellation && ended) return;
    if (ended) {
        if (!subscriptions.some(subscription => isLivePolarTeamSubscription(subscription, teamId))) return refundedReceipt;
        // A checkout opened before the lifecycle ended can still settle at Polar.
        // Confirm that the Team still ended, then reuse the existing outbox owner.
        const intent = await inTx(async tx => {
            await acquireTeamMutationLockInTx(tx, teamId);
            const current = await tx.team.findUnique({ where: { id: teamId }, select: TEAM_BILLING_LIFECYCLE_SELECT });
            return current && isTeamBillingEnded(current) ? enqueueTeamBillingCancellationInTx(tx, teamId, true) : null;
        }, { transactionClass: "billing.team-cancellation.late-checkout", isolationLevel: "ReadCommitted" });
        if (intent) await processTeamBillingCancellation(intent, input.polar);
        return refundedReceipt;
    }
    if (!offer || epoch === null) return refundedReceipt;

    const applyProjection = (apply: (tx: Tx, current: TeamPlanState) => Promise<void>,
        changesRoles = false) => inTx(async tx => {
        const recheck = await acquireTeamMutationAccountAdmissionInTx(tx, {
            teamId, accountIds: [], intent: "exclusive",
            ...(changesRoles && { membershipChange: { kind: "teamRole", teamId } }),
        });
        await acquireTeamMutationLockInTx(tx, teamId);
        await recheck();
        const currentCancellation = await readLatestCancellation(tx, teamId);
        // A cancellation admitted while Polar answered wins over this stale projection.
        if (currentCancellation?.id !== previousCancellation?.id
            || currentCancellation?.completedAt?.getTime() !== (scheduled?.completedAt ?? previousCancellation?.completedAt)?.getTime()) return false;
        const current = await readTeamPlanStateInTx(tx, teamId);
        if (!current) return false;
        if (current.planSubscriptionId !== team.planSubscriptionId) return "subscription_changed" as const;
        if (!await acceptBillingReconcileEpochInTx(tx, ref, epoch)) return false;
        await apply(tx, current);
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
    const monthlySubscriptions = readMonthlyTeamPlanSubscriptions(subscriptions, teamId, offer.polarProductId);
    const checkoutSubscription = checkoutOrder && monthlySubscriptions.find(candidate => candidate.id === checkoutOrder.subscription_id);
    if (checkoutOrder && !checkoutSubscription) {
        if (refundedReceipt) return refundedReceipt;
        // An old receipt has no work to do on the current Team plan.
        const historical = subscriptions.filter(candidate => !LIVE_SUBSCRIPTION_STATUSES.has(candidate.status));
        if (hasCompletedPolarCheckoutSubscription(checkoutOrder, historical)) return { checkoutReceipt: { status: "settled" } };
        return;
    }
    const subscription = selectTeamPlanSubscription(monthlySubscriptions, team.planSubscriptionId, { checkoutSubscription });
    if (!subscription) {
        // Keep the last purchased quantity for Team history and storage grace.
        const endedAt = latestDate(subscriptions.filter(candidate => candidate.product_id === offer.polarProductId)
            .map(candidate => candidate.ended_at ? new Date(candidate.ended_at) : null));
        const applied = await applyProjection(async (tx, current) =>
            endTeamPlanInTx(tx, teamId, await readTransactionDatabaseTime(tx), endedAt, current));
        if (applied === "subscription_changed") return await reconcileTeamSubscription(teamId, input, listOrders);
        const pendingConfirmation = await db.teamSeatRequest.findFirst({
            where: { teamId, status: "pending_confirmation" },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        });
        if (pendingConfirmation) await returnTeamSeatRequestToApproval(pendingConfirmation, "active_team_subscription_required");
        return;
    }

    const periodEnd = subscription.current_period_end ? new Date(subscription.current_period_end) : null;
    const purchasedUnits = subscription.units;
    if (!purchasedUnits || (periodEnd && Number.isNaN(periodEnd.getTime()))) {
        throw new PolarRequestError("Invalid Polar Team subscription facts", null);
    }
    const continuing = team.planSubscriptionId === subscription.id;
    // A paid legacy Team with exactly one eligible subscription can recover an interrupted approval.
    const legacy = team.planSubscriptionId === null && monthlySubscriptions.length === 1;
    const converting = (!continuing && !legacy) || !hasActiveTeamPlan(team, new Date());
    const activeSeats = resolveTeamSubscriptionUnits(await countActiveTeamSeats(db, teamId));
    // The verified subscription carries the approved purchase. Free joins cannot increase it.
    const seated = converting ? Math.min(activeSeats, purchasedUnits) : activeSeats;
    // Only an increase beyond the seats already paid for can be a pending seat whose answer was lost.
    const pendingConfirmation = !converting && purchasedUnits === seated + 1 && purchasedUnits > team.paidSeats
        ? await db.teamSeatRequest.findFirst({ where: { teamId, status: "pending_confirmation" }, select: { id: true } })
        : null;
    let quantityChanged = false;
    const quantityClient = {
        async changeSubscriptionUnits(...args: Parameters<PolarTeamClient["changeTeamSubscriptionUnits"]>) {
            const result = await input.polar.changeTeamSubscriptionUnits(...args);
            quantityChanged = true;
            return result;
        },
    };
    let paidSeats: number | undefined = purchasedUnits;
    if (pendingConfirmation) {
        // A lost response can leave the pending seat at Polar before membership admission.
        // Keep the paid-seat projection at the last admitted quantity.
        paidSeats = undefined;
    } else if (!subscription.cancel_at_period_end) {
        const admittedUnits = Math.max(seated, team.paidSeats);
        const hasUnpublishedIncrease = !converting && team.paidSeats > 0 && purchasedUnits === admittedUnits + 1;
        const current = hasUnpublishedIncrease
            ? { ...subscription, units: await syncPolarSubscriptionUnits(
                quantityClient, { ...subscription, units: purchasedUnits }, admittedUnits,
            ), pending_update: null }
            : { ...subscription, units: purchasedUnits };
        // Reductions for seats the Team already admitted still take effect at renewal.
        // An existing binding can repair a provider quantity after an admitted seat change.
        // On adoption the current provider quantity is the ceiling, even for a paid legacy Team.
        paidSeats = await syncPolarSubscriptionUnits(quantityClient, current, continuing ? seated : Math.min(seated, current.units), true);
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
    const { paid: payment } = readPolarSubscriptionPayment(subscription);
    const paid = { plan: payment ? { planId: TEAM_SUBSCRIBER_OFFER_ID, ...payment } : null, endedAt: null };
    const fitsRoster = converting || (!continuing && activeSeats > purchasedUnits);
    const applied = await applyProjection(async (tx, current) => {
        if (fitsRoster) {
            await fitTeamMembershipsToPurchasedSeatsInTx(tx, { teamId, purchasedSeats: purchasedUnits });
        }
        await writeSubscriberTermsInTx(tx, "team", teamId, subscriberTerms, paid, new Date());
        await writeTeamPlanStateInTx(tx, teamId, { ...(paidSeats !== undefined && { paidSeats }), planEndsAt,
            planVoiceBillingBlocked: pastDue, planCancellationScheduled: subscription.cancel_at_period_end === true,
            planSubscriptionId: subscription.id,
        }, { billingQuantityChanged: quantityChanged, current });
        await scheduleNextTeamSeatConfirmationInTx(tx, teamId);
    }, fitsRoster);
    // The epoch protects the Home's projection. A quantity write that reached Polar after a seat
    // confirmation also needs a fresh comparison so an older decrease cannot stay on the next bill.
    if (applied === "subscription_changed" || (!applied && quantityChanged)) {
        return await reconcileTeamSubscription(teamId, input, listOrders);
    }
    return refundedReceipt ?? (checkoutOrder && applied ? { checkoutReceipt: { status: "settled" } } : undefined);
}
