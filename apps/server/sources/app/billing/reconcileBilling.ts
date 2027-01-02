import type { AlwaysOnAddOnV1, BillingCheckoutReceiptV1, PlanIntervalV1, PlansConfigV1 } from "@happier-dev/protocol/plans/accountPlanV1";
import type { SupporterKindV1 } from "@happier-dev/protocol";

import { resolveLimitTable } from "@/app/plans/accountLimits";
import { hasActiveAlwaysOnPlanInTx } from "@/app/plans/accountPlanEntitlement";
import {
    lockAlwaysOnCapacityInTx, readAccountPlanAddOnsInTx, writeVerifiedAccountPlanAddOnsInTx,
    type AccountBackupVaultReadback,
} from "@/app/plans/accountPlanAddOns";
import { readBackupVaultConfig, type BackupVaultConfig } from "@/app/plans/backupVaultConfig";
import { markAccountChangedForPlanInTx, writeAccountPlanStateInTx, type AccountPlanColumns, type AccountPlanSource } from "@/app/plans/accountPlanState";
import { admittedAlwaysOnChangePhases, admitLapsedAlwaysOnAddOnRevocationInTx } from "@/app/plans/alwaysOnAddOnChange";
import { inTx, type Tx } from "@/storage/inTx";
import { warn } from "@/utils/logging/log";
import { isPrismaErrorCode } from "@/storage/db";
import { readPolarVoicePackOrders, type PolarPaidOrderNotice } from "@/app/voice/voicePacksConfig";
import { isAccountIdForStorageKey } from "@happier-dev/protocol/auth/accountIdForStorageKey";
import { eraseExpiredBackupVaultForAccount, reconcileVerifiedBackupVaultInTx, revokeBackupVaultKeysForAccount } from "@/app/backupVault/lifecycle";
import { deliverDueBackupVaultLapseNotices } from "@/app/backupVault/lapseNotices";
import { readKnownVoicePackOrderIdsByAccount, reconcileVoicePackOrdersInTx } from "@/app/plans/creditLedgerFacade";

import { recoverPendingPolarAddOnChanges } from "./polarAddOnChange";
import { finishAddOnChangesSeenInBillingSnapshotInTx, type ObservedAlwaysOnAddOnChanges } from "./polarAddOnSnapshot";
import { PolarRequestError, type PolarClient, type PolarOrder, type PolarSubscription } from "./polarClient";
import { hasCompletedPolarCheckoutSubscription, findAccountPolarCheckoutOrder, isPolarOrderOfCustomer, provePolarCustomer, type PaidPolarCheckout } from "./polarCheckoutReceipt";
import { isIdentifiedBackupVaultOrder, isMonthlySubscription, readLiveBackupVaultTier, readPolarAccountPlanFacts, readPolarOrderChargedPeriod, readPolarSubscriptionPayment, resolvePolarBillingProductKind, POLAR_SUPPORTER_PRODUCT_KIND, type PolarAccountPlanRenewalFacts } from './polarProductFacts';
import { applySupporterPurchaseFactsInTx, isSupporterCode, shouldClearSupporterRingAfterGrantLossInTx, transferSupporterRecordInTx, type SupporterPurchaseFacts } from "./supporterRecords";
import { RevenueCatRequestError, type RevenueCatClient, type RevenueCatSubscriber, type RevenueCatSupporterRefund } from "./revenueCatClient";
import {
    hasRevenueCatPurchaseReceiptInTx, matchRevenueCatTransferredPlanGrantsInTx, recordVerifiedPolarOrdersInTx,
    type RevenueCatPaidPeriodHistory, type RevenueCatSubscriptionIdentity,
} from './revenueLedger';
import {
    earnCustomerReferralRewardInTx,
    removeRevokedPolarReferralCredits,
    schedulePlayReferralCredits,
    schedulePolarReferralCreditsForRenewal,
    settlePolarCustomerReferralCreditsInTx,
} from './customerReferralRewards';
import { isReversedPolarReferralOrder } from "./polarOrderCorrections";
import { combineBillingFacts, deriveRevenueCatFacts, readSandboxSupporterRefs, isProductionStorePlan, isStoreRenewalUnresolved, isPolarSubscriptionPastDue, readPolarPlanSubscriptionState, LIVE_SUBSCRIPTION_STATUSES, pickAccountBillingPlan, pickBillingPlan, pickPaidSubscription, qualifiesForSupporterPack, type DerivedPaidPlans, type PaidPlan } from "./billingFacts";
import {
    isNewAccountSubscriberIntake, isOccupyingPolarSubscription, writeConfirmedAccountSubscriberPlanChangeInTx, type SubscriberTerm,
} from "./subscriberIntake";
import { latestDate, settleTransferredSubscriberPeriodInTx } from "./subscriberPeriods";
import { acceptBillingReconcileEpochInTx, clearBillingReconcileEpochInTx, issueBillingReconcileEpochInTx, supersedeBillingReconcileEpochInTx } from "./reconcileEpoch";
import { clearRevenueCatSupporterRefundsInTx, readRevenueCatSupporterRefundsInTx, rememberRevenueCatSupporterRefundInTx } from "./revenueCatSupporterRefunds";
import { markProviderPlanCandidatesUnverifiedInTx, providerPlanProjectionSelect, readProviderPlanCandidatesInTx, readTeamGraceInTx, rememberTeamGraceInTx, writeProviderPlanCandidatesInTx,
    type ProviderPlanProjection, type QueueProviderFacts, type QueueProviderHealth } from "./providerPlanCandidates";

/** A quantity is usable only on live subscriptions for the operator's exact product. */
export function readPolarAddOnSubscription(subscriptions: readonly PolarSubscription[], productId: string) {
    const matches = subscriptions
        .filter(subscription => subscription.product_id === productId && LIVE_SUBSCRIPTION_STATUSES.has(subscription.status))
        .sort((left, right) => (toDate(left.started_at)?.getTime() ?? Infinity) - (toDate(right.started_at)?.getTime() ?? Infinity)
            || left.id.localeCompare(right.id));
    const [primary, ...duplicates] = matches;
    if (!primary) return undefined;
    if (primary.units == null || duplicates.some(subscription => subscription.units == null)) return null;
    const units = matches.reduce((sum, subscription) => sum + (subscription.units ?? 0), 0);
    return { id: primary.id, primaryUnits: primary.units, productId, units, duplicateIds: duplicates.map(subscription => subscription.id) };
}

/** Orders whose money remains paid (a partial refund changes nothing). */
const PAID_ORDER_STATUSES = new Set(["paid", "partially_refunded"]);
const pendingByRef = new Map<string, Promise<Readonly<{ changed: boolean }>>>();

export async function clearAccountBillingReconciliationInTx(tx: Tx, accountId: string): Promise<void> {
    await clearBillingReconcileEpochInTx(tx, accountId);
    await clearRevenueCatSupporterRefundsInTx(tx, accountId);
}

/** Apply a provider-confirmed resize and supersede any older provider snapshot. */
export async function applyConfirmedPolarAddOnResizeInTx(tx: Tx, input: Readonly<{
    accountId: string;
    addOns: NonNullable<PlansConfigV1["alwaysOn"]>;
    addOn: AlwaysOnAddOnV1;
    units: number;
    onlyDecrease: boolean;
}>): Promise<void> {
    const { accountId, addOns, addOn, units, onlyDecrease } = input;
    await supersedeBillingReconcileEpochInTx(tx, accountId);
    const readback = await readAccountPlanAddOnsInTx(tx, accountId, addOns);
    const verifiedUnits = readback[addOn]?.units ?? 0;
    if (units === verifiedUnits || (onlyDecrease && units > verifiedUnits)) return;
    const changed = await writeVerifiedAccountPlanAddOnsInTx(tx, accountId, {
        ...readback, [addOn]: units === 0 ? null : { productId: addOns[addOn].polarProductId, units },
    });
    if (changed) await markAccountChangedForPlanInTx(tx, accountId);
}

type ReconcileBillingDeps = Readonly<{
    polar?: PolarClient | null;
    revenueCat?: RevenueCatClient | null;
    supporterRefund?: RevenueCatSupporterRefund;
    storeReceiptCorrected?: boolean;
    correctionSubscription?: RevenueCatSubscriptionIdentity;
    env: NodeJS.ProcessEnv;
    now?: () => Date;
    paidCheckout?: PaidPolarCheckout;
    returnCheckoutReceiptWhileVaultRevocationPending?: boolean;
    paidOrder?: PolarPaidOrderNotice;
    /** Grant writes and start/expiry sweeps use verified persisted facts, without provider HTTP. */
    localOnly?: boolean;
    /** A failed readback after an unconfirmed mutation invalidates the displayed payer facts. */
    markUnverifiedOnProviderError?: boolean;
    recoverAlwaysOnAddOns?: (snapshot: ObservedAlwaysOnAddOnChanges) => Promise<void>;
    onVerifiedYearlyRenewalReadback?: (accountId: string, subscriptions: readonly PolarSubscription[], config: PlansConfigV1) => Promise<void>;
}>;

/** `ref` is what a purchase carries: an Account id on Cloud, a supporter code otherwise. */

export function isBillingRef(ref: string): boolean {
    return isAccountIdForStorageKey(ref) || isSupporterCode(ref);
}

export type DerivedPlanFacts = Readonly<{
    planId: string; source: AccountPlanSource; endsAt: Date | null; renews: boolean; voiceBillingBlocked: boolean;
    interval?: PlanIntervalV1;
    /** The active grant these facts were read from. */
    grantId?: string;
    /** The Polar subscription these facts were read from. */
    subscriptionId?: string;
}> & PolarAccountPlanRenewalFacts;

export type DerivedBillingFacts = Readonly<{
    /** Highest live plan across sources, or null when no plan source is live. */
    plan: DerivedPlanFacts | null;
    supporter: SupporterPurchaseFacts;
}>;

/** Resolve the highest live monthly Backup Vault tier across Polar subscriptions. */
export function readPolarBackupVaultSubscription(
    subscriptions: readonly PolarSubscription[],
    config: BackupVaultConfig,
): AccountBackupVaultReadback | null {
    let best: AccountBackupVaultReadback | null = null;
    for (const subscription of subscriptions) {
        const verified = readLiveBackupVaultTier(config, subscription);
        if (!verified) continue;
        const { tier, productId, pendingTier } = verified;
        if (!best || tier.storageBytes > best.storageBytes) {
            best = { productId, subscriptionId: subscription.id,
                tierId: tier.id, storageBytes: tier.storageBytes,
                nextStorageLimitBytes: pendingTier?.storageBytes,
                renews: subscription.cancel_at_period_end !== true,
                endsAt: toDate(subscription.current_period_end)?.getTime() ?? null };
        }
    }
    return best;
}

function toDate(value: string | null | undefined): Date | null {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
}

function polarPlanCandidate(
    subscription: PolarSubscription,
    plan: NonNullable<ReturnType<typeof readPolarAccountPlanFacts>>,
    endsAt: Date | null,
): DerivedPlanFacts {
    return {
        planId: plan.planId, source: "polar", endsAt, ...readPolarPlanSubscriptionState(subscription),
        ...(plan.interval === "year" && { interval: plan.interval }),
        ...(plan.nextInterval && { nextInterval: plan.nextInterval }),
        ...(plan.nextPlan && { nextPlan: plan.nextPlan }),
    };
}

/**
 * Derives the whole billing state of one `ref` from Polar's current subscriptions and orders.
 * Pure: the event that triggered the read contributes nothing but the `ref`, so duplicates,
 * reordering and replays converge.
 *
 * Plan: a plan is live if any source is live; with several, the highest plan in configured order
 * wins (M6), and its source ending last sets the end date. Supporter: a paid purchase or a live
 * qualifying subscription earns it; a refund that leaves no
 * paid purchase revokes it.
 */
export function deriveBillingFacts(input: Readonly<{
    subscriptions: readonly PolarSubscription[];
    orders: readonly PolarOrder[];
    plans: readonly Pick<PlansConfigV1['plans'][number], 'id' | 'prices'>[];
}>): DerivedBillingFacts & {
    planCandidates: readonly DerivedPlanFacts[];
    subscriberTerms: readonly SubscriberTerm[];
    paid: DerivedPaidPlans;
} {
    const planOrder = input.plans.map(plan => plan.id);
    const isSupportKind = (kind: string | null) => qualifiesForSupporterPack(kind, planOrder);
    const subscriptions = input.subscriptions.map(item => {
        const plan = readPolarAccountPlanFacts(item, input.plans);
        return { item, plan, kind: plan?.planId ?? resolvePolarBillingProductKind(item, input.plans),
            payment: readPolarSubscriptionPayment(item) };
    });
    const orders = input.orders.map(item => ({ item, kind: resolvePolarBillingProductKind(item, input.plans) }));

    const livePlans: DerivedPlanFacts[] = [];
    const paidPlans: PaidPlan[] = [];
    const paidEnds: (Date | null)[] = [];
    const subscriberTerms: SubscriberTerm[] = [];
    for (const { item: subscription, plan, payment } of subscriptions) {
        if (!plan) continue;
        if (!LIVE_SUBSCRIPTION_STATUSES.has(subscription.status)) {
            paidEnds.push(toDate(subscription.ended_at));
            continue;
        }
        // Past due still counts as a paid period while Polar retries.
        if (payment.paid) paidPlans.push({ planId: plan.planId, ...payment.paid });
        const endsAt = toDate(subscription.current_period_end);
        if (isOccupyingPolarSubscription(subscription.status) && (endsAt !== null || !subscription.current_period_end)) {
            subscriberTerms.push({ planId: plan.planId, endsAt });
        }
        livePlans.push(polarPlanCandidate(subscription, plan, endsAt));
    }

    const supportSubscriptions = subscriptions.filter(({ item, kind, plan }) => isSupportKind(kind)
        && (plan !== null || (kind === POLAR_SUPPORTER_PRODUCT_KIND && isMonthlySubscription(item))));
    const supportPayments = new Map(supportSubscriptions.map(({ item, payment }) => [item.id, payment] as const));
    // Polar issues a paid, zero-cost checkout invoice for an initial trial.
    const supportOrders = orders.filter(({ item, kind }) => isSupportKind(kind)
        && !(item.billing_reason === "subscription_create" && item.net_amount === 0
            && item.subscription_id && supportPayments.get(item.subscription_id)?.beganWithTrial));
    const liveSupportSubscriptions = supportSubscriptions.filter(({ item, payment }) => payment.paid && LIVE_SUBSCRIPTION_STATUSES.has(item.status));
    const paidOrders = supportOrders.filter(({ item }) => PAID_ORDER_STATUSES.has(item.status));
    const refundedOrders = supportOrders.filter(({ item }) => item.status === "refunded");
    const refundedPolarSupporterPurchaseDates: number[] = [];
    const refundedPeriodStarts: number[] = [];
    let refundWithoutPurchaseDate = false;
    for (const { item } of refundedOrders) {
        const orderedAt = toDate(item.created_at);
        const subscriptionId = item.subscription_id;
        const isInitialOrder = item.billing_reason === "subscription_create";
        const period = subscriptionId && (isInitialOrder || item.billing_reason === "subscription_cycle")
            ? readPolarOrderChargedPeriod(item) : undefined;
        // An older opening order may have no item dates. Its linked subscription supplies the first paid period.
        const paidPeriodStart = period?.startsAt ?? (isInitialOrder && subscriptionId
            ? supportPayments.get(subscriptionId)?.paid?.startedAt : null);
        if (orderedAt) refundedPolarSupporterPurchaseDates.push(orderedAt.getTime());
        if (paidPeriodStart) refundedPeriodStarts.push(paidPeriodStart.getTime());
        if (!orderedAt && !paidPeriodStart) refundWithoutPurchaseDate = true;
    }

    let kind: SupporterKindV1 = "plan";
    if (supportSubscriptions.some(({ kind }) => kind === POLAR_SUPPORTER_PRODUCT_KIND)) kind = "supporter_monthly";
    else if (supportOrders.some(({ kind }) => kind === POLAR_SUPPORTER_PRODUCT_KIND)) kind = "supporter_once";

    const earned = paidOrders.length > 0 || liveSupportSubscriptions.length > 0;
    const purchaseDates = [
        ...(earned ? paidOrders : refundedOrders).map(({ item }) => toDate(item.created_at)),
        ...liveSupportSubscriptions.map(({ payment }) => payment.paid?.startedAt ?? null),
    ].filter((date): date is Date => date !== null);
    const recurringDates = liveSupportSubscriptions.flatMap(({ payment }) => {
        const startedAt = payment.paid?.startedAt;
        return startedAt ? [startedAt.getTime()] : [];
    });

    const plan = pickBillingPlan(livePlans, planOrder);
    return {
        plan,
        // The Home names the winning Polar subscription first, with the others still available for previews.
        planCandidates: plan ? [plan, ...livePlans.filter(candidate => candidate !== plan)] : [],
        subscriberTerms,
        paid: { plans: paidPlans, endedAt: latestDate(paidEnds) },
        supporter: {
            earned,
            revoked: !earned && refundedOrders.length > 0,
            ...(refundWithoutPurchaseDate ? { refundWithoutPurchaseDate: true as const } : {}),
            refundedPolarSupporterPurchaseDates,
            refundedPeriodStarts,
            recurringActive: liveSupportSubscriptions.length > 0,
            kind,
            firstPurchaseAt: purchaseDates.length > 0 ? new Date(Math.min(...purchaseDates.map((date) => date.getTime()))) : null,
            latestRecurringPurchaseAt: recurringDates.length ? new Date(Math.max(...recurringDates)) : null,
        },
    };
}

function derivePolarQueueHealth(
    subscriptions: readonly PolarSubscription[], plans: PlansConfigV1['plans'], verifiedAt: Date,
): QueueProviderHealth {
    const planSubscriptions = subscriptions.filter(subscription => readPolarAccountPlanFacts(subscription, plans) !== null);
    const live = planSubscriptions.filter(subscription => LIVE_SUBSCRIPTION_STATUSES.has(subscription.status));
    const cancelling = live.filter(subscription => subscription.cancel_at_period_end === true);
    const cancelAt = cancelling.map(subscription => toDate(subscription.current_period_end))
        .filter((value): value is Date => value !== null)
        .sort((left, right) => left.getTime() - right.getTime())[0]?.toISOString() ?? null;
    return {
        lastVerifiedAt: verifiedAt.toISOString(), statuses: [...new Set(planSubscriptions.map(subscription => subscription.status))].sort(),
        livePlanSubscriptionCount: live.length,
        pastDue: live.some(isPolarSubscriptionPastDue),
        cancelling: cancelling.length > 0,
        cancelAt,
    };
}

export function activePlanGrantWhere(accountId: string, now: Date) {
    return {
        accountId, revokedAt: null, startsAt: { lte: now },
        OR: [{ endsAt: null }, { endsAt: { gt: now } }],
    };
}

export async function readActivePlanGrantInTx(tx: Tx, accountId: string, planOrder: readonly string[], now: Date): Promise<DerivedPlanFacts | null> {
    const grants = await tx.planGrant.findMany({
        where: activePlanGrantWhere(accountId, now),
        select: { id: true, planId: true, endsAt: true },
    });
    return pickBillingPlan(grants.filter(grant => planOrder.includes(grant.planId)).map(grant => ({
        grantId: grant.id, planId: grant.planId, source: "manual" as const, endsAt: grant.endsAt, renews: false, voiceBillingBlocked: false,
    })), planOrder);
}

function hasUnresolvedStoreRenewal(
    account: Readonly<{ plan: string | null; planSource: string | null }>, candidates: readonly DerivedPlanFacts[], now: Date,
): boolean {
    return candidates.some(candidate => candidate.planId === account.plan && candidate.source === account.planSource
        && isStoreRenewalUnresolved(candidate, now));
}

/** A Store has neither renewed nor ended the plan the extras belong to, so they stay billed even when another plan runs meanwhile. */
function isAlwaysOnRenewalUnresolved(planId: string | null, candidates: readonly DerivedPlanFacts[], now: Date): boolean {
    return candidates.some(candidate => candidate.planId === planId && isStoreRenewalUnresolved(candidate, now));
}

/**
 * The next plan columns for an Account from derived facts. Never writes `plan = null`: with no live
 * source, an existing provider plan ends now (`planEndsAt = min(existing, now)`, not renewing) so
 * grace and notice apply. While its renewal is only unconfirmed, it keeps saying that it renews.
 * Team-derived plans remain with the Team owner.
 */
function nextPlanColumns(current: Readonly<{ plan: string | null; planSource: string | null; planEndsAt: Date | null }>, plan: DerivedPlanFacts | null, now: Date, renewalUnconfirmed = false): Partial<AccountPlanColumns> | null {
    if (plan) return { plan: plan.planId, planSource: plan.source, planEndsAt: plan.endsAt, planRenews: plan.renews,
        planVoiceBillingBlocked: plan.voiceBillingBlocked };
    if (current.plan === null) return null;
    if (current.planSource === "team") return null;
    const endsAt = current.planEndsAt && current.planEndsAt.getTime() < now.getTime() ? current.planEndsAt : now;
    return { planEndsAt: endsAt, planRenews: renewalUnconfirmed, planVoiceBillingBlocked: false };
}

/** Publish the plan facts from a successful Polar write in the same epoch order as full readbacks. */
export async function writeConfirmedPolarAccountPlanChange(
    accountId: string,
    previous: PolarSubscription,
    env: NodeJS.ProcessEnv,
    write: () => Promise<PolarSubscription | undefined>,
): Promise<void> {
    const serializable = { isolationLevel: "Serializable" } as const;
    const epoch = await inTx(tx => issueBillingReconcileEpochInTx(tx, accountId), serializable);
    const subscription = await write();
    if (!subscription || subscription.id !== previous.id || typeof subscription.cancel_at_period_end !== "boolean"
        || !LIVE_SUBSCRIPTION_STATUSES.has(subscription.status)) return;
    const table = resolveLimitTable(env);
    if (!table.ok || !table.config) return;
    const plans = table.config.plans;
    const term = readPolarAccountPlanFacts(subscription, plans);
    const endsAt = toDate(subscription.current_period_end);
    if (!term || !endsAt) return;
    const confirmed = polarPlanCandidate(subscription, term, endsAt);
    const previousTerm = readPolarAccountPlanFacts(previous, plans);
    const previousEnd = toDate(previous.current_period_end);
    const changesPlan = previousTerm !== null && term.planId !== previousTerm.planId;
    const now = new Date();
    await inTx(async tx => {
        if (!await acceptBillingReconcileEpochInTx(tx, accountId, epoch)) return;
        const account = await tx.account.findUnique({ where: { id: accountId }, select: { id: true, ...providerPlanProjectionSelect } });
        if (!account) return;
        const { hasSnapshot, candidates } = await readProviderPlanCandidatesInTx(tx, accountId, now, account);
        const remaining = candidates.filter(candidate => candidate.source !== "polar"
            || (candidate.subscriptionId !== previous.id
                // The legacy Account projection has a term but no provider subscription ID.
                && (hasSnapshot || candidate.planId !== previousTerm?.planId || candidate.endsAt?.getTime() !== previousEnd?.getTime())));
        const polar = [confirmed, ...remaining.filter(candidate => candidate.source === "polar")];
        const primary = pickBillingPlan(polar, table.planOrder) ?? confirmed;
        const next = [primary, ...polar.filter(candidate => candidate !== primary),
            ...remaining.filter(candidate => candidate.source !== "polar")];
        const subscriptionsChanged = await writeProviderPlanCandidatesInTx(tx, accountId, next, false);
        if (previousTerm) {
            const extendsTerm = previousEnd !== null && endsAt > previousEnd;
            if (changesPlan || extendsTerm) {
                const remainingEnds = changesPlan
                    ? remaining.filter(candidate => candidate.planId === previousTerm.planId
                        && (candidate.source === "polar" || (isProductionStorePlan(candidate) && !candidate.voiceBillingBlocked)))
                        .map(candidate => candidate.endsAt)
                    : [];
                const remainingEnd = latestDate(remainingEnds);
                const formerOffer = !changesPlan ? undefined
                    : remainingEnds.length === 0 ? { planId: previousTerm.planId }
                    : previousEnd && remainingEnd && !remainingEnds.includes(null)
                        ? { planId: previousTerm.planId, replacement: { previousEnd, endsAt: remainingEnd } }
                        : undefined;
                const occupied = isOccupyingPolarSubscription(subscription.status) ? { planId: term.planId, endsAt } : null;
                const payment = changesPlan ? readPolarSubscriptionPayment(subscription).paid : null;
                const paidPlan = payment && !remaining.some(candidate => isNewAccountSubscriberIntake(plans, candidate.planId, term.planId))
                    ? { planId: term.planId, ...payment } : null;
                await writeConfirmedAccountSubscriberPlanChangeInTx(tx, accountId, { formerOffer, term: occupied, paidPlan }, now);
            }
        }
        const plan = await applyKnownAccountPlanInTx(tx, account, next, table, now);
        if (subscriptionsChanged && !plan.changed) await markAccountChangedForPlanInTx(tx, accountId);
    }, serializable);
}

/**
 * The only reader of provider state and the only writer of provider-derived plan and supporter
 * facts (plan 03 M3). Reads each configured provider before applying the derived state.
 * A transfer settles both sides in the same transaction.
 */
export async function reconcileBillingForRef(ref: string, deps: ReconcileBillingDeps, transferFrom: readonly string[] = []): Promise<Readonly<{
    changed: boolean; providerRecoveryNeeded?: boolean; checkoutReceipt?: BillingCheckoutReceiptV1;
    backupVaultCheckoutEnded?: true; transferReceiptPending?: true;
}>> {
    if (!isBillingRef(ref)) return { changed: false };
    if (deps.localOnly && !isAccountIdForStorageKey(ref)) return { changed: false };
    const refs: [string, ...string[]] = [ref, ...new Set(transferFrom.filter((id) => id !== ref && isBillingRef(id)))];
    const previous = refs.flatMap((id) => pendingByRef.get(id) ?? []);
    // Queue the read as well as the write so a later reconciliation gets fresh provider state.
    const reconcile = () => deps.localOnly ? readAndApplyLocalBillingFacts(ref, deps) : readAndApplyBillingFacts(refs, deps);
    const pending = previous.length ? Promise.allSettled(previous).then(reconcile) : reconcile();
    for (const id of refs) pendingByRef.set(id, pending);
    try {
        return await pending;
    } finally {
        for (const id of refs) {
            if (pendingByRef.get(id) === pending) pendingByRef.delete(id);
        }
    }
}

async function applyKnownAccountPlanInTx(
    tx: Tx,
    account: { id: string } & ProviderPlanProjection,
    knownPaidFloor: readonly DerivedPlanFacts[],
    table: Extract<ReturnType<typeof resolveLimitTable>, { ok: true }>,
    now: Date,
) {
    const { id: accountId } = account;
    if (account.planSource === "team" && account.plan && account.planEndsAt) {
        await rememberTeamGraceInTx(tx, accountId, { planId: account.plan, endsAt: account.planEndsAt,
            voiceBillingBlocked: account.planVoiceBillingBlocked });
    }
    const grant = await readActivePlanGrantInTx(tx, accountId, table.planOrder, now);
    const winner = pickAccountBillingPlan(knownPaidFloor, grant, table.planOrder, now);
    const teamGrace = winner ? null : await readTeamGraceInTx(tx, accountId);
    const restoredTeamGrace = teamGrace && teamGrace.endsAt > new Date(now.getTime() - table.graceDays * 86_400_000)
        ? { plan: teamGrace.planId, planSource: "team" as const, planEndsAt: teamGrace.endsAt,
            planRenews: false, planVoiceBillingBlocked: teamGrace.voiceBillingBlocked } : null;
    return await writeAccountPlanStateInTx(tx, accountId, restoredTeamGrace
        ?? nextPlanColumns(account, winner, now, hasUnresolvedStoreRenewal(account, knownPaidFloor, now)) ?? {});
}

/** Local grant projection consumes the last verified provider facts and current owned add-on readback. */
async function readAndApplyLocalBillingFacts(accountId: string, deps: ReconcileBillingDeps): Promise<Readonly<{ changed: boolean; providerRecoveryNeeded?: boolean }>> {
    return await inTx(tx => reconcileLocalBillingInTx(tx, accountId, { env: deps.env, now: deps.now?.() }),
        { isolationLevel: "Serializable" });
}

/** Use inside the grant writer's transaction so the grant, audit, and effective plan change together. */
export async function reconcileLocalBillingInTx(tx: Tx, accountId: string, input: Readonly<{
    env: NodeJS.ProcessEnv; now?: Date;
}>): Promise<Readonly<{ changed: boolean; providerRecoveryNeeded?: boolean }>> {
    const table = resolveLimitTable(input.env);
    if (!table.ok) throw new Error(`Billing reconciliation stopped: ${table.error}`);
    const now = input.now ?? new Date();
    const account = await tx.account.findUnique({ where: { id: accountId },
        select: { id: true, ...providerPlanProjectionSelect } });
    if (!account) return { changed: false };
    const { hasSnapshot, verified, candidates: knownPaidFloor } = await readProviderPlanCandidatesInTx(tx, accountId, now, account);
    const plan = await applyKnownAccountPlanInTx(tx, account, knownPaidFloor, table, now);
    const addOnConfig = table.config?.alwaysOn;
    let addOnsChanged = false;
    if (addOnConfig) {
        await lockAlwaysOnCapacityInTx(tx, [accountId]);
        const addOns = await readAccountPlanAddOnsInTx(tx, accountId, addOnConfig);
        if ((addOns.managedServers || addOns.serverMonitors) && !isAlwaysOnRenewalUnresolved(addOnConfig.planId, knownPaidFloor, now)
            && !await hasActiveAlwaysOnPlanInTx(tx, accountId, table, now)) {
            addOnsChanged = await writeVerifiedAccountPlanAddOnsInTx(tx, accountId, {
                managedServers: null, serverMonitors: null,
            });
        }
    }
    // A grant can lapse with a verified empty provider-plan snapshot. Clearing capacity alone
    // would leave its paid add-ons invisible to the provider recovery sweep.
    if ((addOnsChanged && verified) || (!hasSnapshot && knownPaidFloor.length)) {
        await writeProviderPlanCandidatesInTx(tx, accountId, knownPaidFloor, false);
    }
    if (addOnsChanged && !plan.changed) await markAccountChangedForPlanInTx(tx, accountId);
    const providerRecoveryNeeded = !verified || addOnsChanged;
    return { changed: plan.changed || addOnsChanged, ...(providerRecoveryNeeded ? { providerRecoveryNeeded: true } : {}) };
}

async function readAndApplyBillingFacts(refs: readonly [string, ...string[]], deps: ReconcileBillingDeps) {
    const table = resolveLimitTable(deps.env);
    // An unreadable plan config must not turn paying people into unknown-plan rows or end their plan.
    if (!table.ok) throw new Error(`Billing reconciliation stopped: ${table.error}`);
    const backupVaultRead = readBackupVaultConfig(deps.env);
    if (!backupVaultRead.ok) throw new Error(`Billing reconciliation stopped: ${backupVaultRead.error}`);
    const backupVaultConfig = backupVaultRead.config;
    const readClock = deps.now ?? (() => new Date());
    const now = readClock();
    const knownPackOrders = deps.polar
        ? await readKnownVoicePackOrderIdsByAccount(refs.filter(isAccountIdForStorageKey))
        : new Map<string, readonly string[]>();
    const sandboxSupporterRefs = readSandboxSupporterRefs(deps.env);
    const plans = table.config?.plans ?? [];
    const read = async (id: string) => {
        const addOnConfig = isAccountIdForStorageKey(id) ? table.config?.alwaysOn : undefined;
        const [polarRead, storeRead] = await Promise.all([
            deps.polar ? Promise.all([
                deps.polar.listSubscriptionsForRef(id, addOnConfig ? "units" : undefined),
                deps.polar.listOrdersForRef(id),
            ]).then(([subscriptions, orders]) => ({ subscriptions, orders, verifiedAt: readClock() })) : null,
            deps.revenueCat ? deps.revenueCat.readSubscriber(id)
                .then(subscriber => ({ subscriber, verifiedAt: readClock() })) : null,
        ]);
        const { subscriptions = [], orders = [] } = polarRead ?? {};
        const subscriber = storeRead?.subscriber ?? null;
        const paidCheckout = deps.paidCheckout && id === refs[0] ? deps.paidCheckout : null;
        const checkoutOrder = paidCheckout ? findAccountPolarCheckoutOrder(paidCheckout, id, orders) : undefined;
        const knownOrderIds = knownPackOrders.get(id) ?? [];
        const customer = provePolarCustomer(id, { checkout: paidCheckout, subscriptions, orders, creditedOrderIds: knownOrderIds });
        const voicePackOrders = isAccountIdForStorageKey(id) && deps.polar
            ? await readPolarVoicePackOrders(deps.polar, orders, deps.env, knownOrderIds, customer, deps.paidOrder) : [];
        const addOns = addOnConfig && deps.polar ? {
            managedServers: readPolarAddOnSubscription(subscriptions, addOnConfig.managedServers.polarProductId),
            serverMonitors: readPolarAddOnSubscription(subscriptions, addOnConfig.serverMonitors.polarProductId),
        } : null;
        const backupVault = isAccountIdForStorageKey(id) && backupVaultConfig && deps.polar
            ? readPolarBackupVaultSubscription(subscriptions, backupVaultConfig) : undefined;
        const polarHealth = polarRead ? derivePolarQueueHealth(subscriptions, plans, polarRead.verifiedAt) : null;
        const revenueCatVerifiedAt = storeRead?.verifiedAt ?? null;
        return { id, polar: deriveBillingFacts({ subscriptions, orders, plans }), polarHealth, revenueCatVerifiedAt,
            addOns, backupVault, voicePackOrders, orders, subscriptions, subscriber, checkoutOrder, customer };
    };
    const [first, ...rest] = refs;
    const notice = deps.supporterRefund;
    const capacityOwners = table.config?.alwaysOn && deps.polar ? refs.filter(isAccountIdForStorageKey) : [];
    // Allocate a DB-monotonic integer epoch per ref BEFORE calling Polar (immune to same-ms reads & replica clock skew).
    const { issuedEpochByRef, observedChanges } = await inTx(async (tx) => {
        const epochs = new Map<string, number>();
        for (const id of [...refs].sort()) {
            epochs.set(id, await issueBillingReconcileEpochInTx(tx, id));
        }
        if (notice && (!notice.sandbox || sandboxSupporterRefs.has(first))) {
            await rememberRevenueCatSupporterRefundInTx(tx, first, notice);
        }
        const observedChanges = new Map<string, string[]>();
        if (capacityOwners.length > 0) {
            const pending = await tx.alwaysOnAddOnChange.findMany({
                where: { accountId: { in: capacityOwners }, phase: { in: admittedAlwaysOnChangePhases } },
                select: { id: true, accountId: true },
            });
            for (const { id, accountId } of pending) {
                const changes = observedChanges.get(accountId) ?? [];
                changes.push(id);
                observedChanges.set(accountId, changes);
            }
        }
        return { issuedEpochByRef: epochs, observedChanges };
    }, { isolationLevel: "Serializable" });
    // Never call Polar while holding the Always-On capacity DB lock.
    const snapshots = await Promise.all([read(first), ...rest.map(read)]).catch(async (error: unknown) => {
        if (deps.markUnverifiedOnProviderError && isAccountIdForStorageKey(first)
            && (error instanceof PolarRequestError || error instanceof RevenueCatRequestError)) {
            await inTx(async tx => {
                const epoch = issuedEpochByRef.get(first) ?? 0;
                if (await acceptBillingReconcileEpochInTx(tx, first, epoch)) {
                    await markProviderPlanCandidatesUnverifiedInTx(tx, first);
                }
            }, { isolationLevel: "Serializable" });
        }
        throw error;
    });
    const derive = async (tx: Tx, snapshot: Awaited<ReturnType<typeof read>>, readTransferRefunds: boolean) => {
        const { id, polar, subscriber } = snapshot;
        const supporterProduct = subscriber?.entitlements.supporter?.product_identifier;
        const supporterRefunds = readTransferRefunds || (id === first && (notice || rest.length > 0))
            || (supporterProduct && subscriber?.non_subscriptions[supporterProduct]?.length)
            ? await readRevenueCatSupporterRefundsInTx(tx, id) : undefined;
        const revenueCat = deriveRevenueCatFacts(subscriber, plans, now, {
            sandboxEarnsSupporter: sandboxSupporterRefs.has(id),
            supporterRefunds,
        });
        const queue: QueueProviderFacts = {
            polar: snapshot.polarHealth,
            revenueCat: snapshot.revenueCatVerifiedAt ? {
                lastVerifiedAt: snapshot.revenueCatVerifiedAt.toISOString(), statuses: null, pastDue: null, ...revenueCat.queue,
            } : null,
        };
        return { ...snapshot, revenueCat, queue, polarSupporter: polar.supporter,
            subscriberFacts: {
                terms: [...polar.subscriberTerms, ...revenueCat.subscriberTerms],
                paid: pickPaidSubscription([polar.paid, revenueCat.paid], table.planOrder),
                now,
            },
            facts: combineBillingFacts([polar, revenueCat], table.planOrder),
            providerPlans: [...polar.planCandidates, ...revenueCat.planCandidates],
        };
    };

    const apply = async () => {
        const lapsedAddOnChanges: ObservedAlwaysOnAddOnChanges[] = [];
        const revokedReferralOrderIds: string[] = [];
        const referralCreditReferrers = new Map<string, readonly PolarSubscription[] | null>();
        const playCreditReferrers = new Map<string, RevenueCatSubscriber | null>();
        const canceledBackupVaultLapses = new Map<string, { lapsedAt: string; orders: PolarOrder[] }>();
        const lapsedBackupVaultAccountIds: string[] = [];
        const result = await inTx(async (tx) => {
            await lockAlwaysOnCapacityInTx(tx, capacityOwners);
            // Cross-replica freshness guard BEFORE any mutation (including Supporter transfer):
            // reject any provider snapshot whose DB-allocated epoch is <= the already-applied epoch.
            const freshEntries: Awaited<ReturnType<typeof derive>>[] = [];
            for (const snapshot of snapshots) {
                const epoch = issuedEpochByRef.get(snapshot.id) ?? 0;
                if (!await acceptBillingReconcileEpochInTx(tx, snapshot.id, epoch)) {
                    // A partial transfer would strand the number or payer history. Roll back the
                    // accepted epochs too and let the next delivery issue fresh ones for both sides.
                    if (rest.length > 0) throw new RevenueCatRequestError("Store transfer superseded by a newer billing read");
                    continue;
                }
                const restored = freshEntries[0];
                const readTransferRefunds = rest.length === 1 && snapshot.id === rest[0] && restored?.id === first
                    && restored.revenueCat.standaloneSupporterPurchase !== null;
                freshEntries.push(await derive(tx, snapshot, readTransferRefunds));
            }
            const recovery: ObservedAlwaysOnAddOnChanges[] = [];
            if (freshEntries.length === 0) return { changed: false, recovery };

            let movedFrom: string | null = null;
            let transferReceiptPending: true | undefined;
            let transferredStoreHistory: RevenueCatPaidPeriodHistory | undefined;
            let periodTransfer: { from: string; at: Date; destinationPolarPlan: PaidPlan | null } | null = null;
            const [destination, ...verifiedSources] = freshEntries;
            const refundSource = destination?.id === first && rest.length === 1 ? verifiedSources[0] : undefined;
            const transferRefundDates = refundSource && destination ? [
                ...refundSource.revenueCat.refundedStandaloneSupporterPurchaseDates,
                ...destination.revenueCat.refundedStandaloneSupporterPurchaseDates,
            ] : undefined;
            if (destination?.id === first && verifiedSources.length > 0) {
                const { revenueCat, subscriberFacts } = destination;
                const current = subscriberFacts.paid.plan;
                const [onlyPurchase, otherPurchase] = revenueCat.planPurchases;
                const purchase = current ? revenueCat.paid.plans.find(plan => plan === current)
                    : otherPurchase ? undefined : onlyPurchase;
                const [priorPayer, otherPriorPayer] = verifiedSources.filter(source => isAccountIdForStorageKey(source.id));
                const from = priorPayer && !otherPriorPayer && purchase
                    && !priorPayer.revenueCat.paid.plans.some(plan => plan.planId === purchase.planId) ? priorPayer.id : null;
                if (from && purchase && isAccountIdForStorageKey(destination.id)) {
                    const polarPlan = pickPaidSubscription([destination.polar.paid], table.planOrder).plan;
                    const destinationPolarPlan = polarPlan?.planId === purchase.planId ? polarPlan : null;
                    const endedAt = purchase.endedAt && purchase.endedAt <= now ? purchase.endedAt : null;
                    const at = destinationPolarPlan ? endedAt ?? now
                        : await settleTransferredSubscriberPeriodInTx(tx, destination.id, purchase, endedAt, now);
                    periodTransfer = { from, at, destinationPolarPlan };
                }
                if (revenueCat.supporter.earned || (from && revenueCat.supporter.revoked)) {
                    const purchasedAt = purchase?.startedAt;
                    const firstPurchasedAt = purchase?.firstStartedAt ?? purchasedAt;
                    for (const source of verifiedSources) {
                        if (source.facts.supporter.earned) continue;
                        const moved = await transferSupporterRecordInTx(tx, source.id, destination.id, {
                            now,
                            matches: async ({ source: prior, target: restored, retained }) => {
                                // The signed transfer names the predecessor. Match any existing destination grant to the
                                // same Store purchase, and use settled receipts to date the grant that survives.
                                if (destination.polarSupporter.earned) return false;
                                const grantedAt = prior.grantedAt?.getTime();
                                if (prior.kind === "supporter_once" && restored?.kind === "supporter_once") {
                                    const standalonePurchase = revenueCat.standaloneSupporterPurchase;
                                    if (rest.length !== 1 || !standalonePurchase
                                        || restored.grantedAt?.getTime() !== standalonePurchase.purchasedAt) return false;
                                    if (grantedAt === standalonePurchase.purchasedAt) return true;
                                    // A refunded predecessor date alone says nothing about who paid for the surviving purchase.
                                    return grantedAt !== undefined && transferRefundDates?.includes(grantedAt) === true
                                        && standalonePurchase.transactionId !== null
                                        && hasRevenueCatPurchaseReceiptInTx(tx, {
                                            accountId: source.id, transactionId: standalonePurchase.transactionId,
                                            productId: standalonePurchase.productId,
                                        });
                                }
                                if (source.id !== from || prior.kind !== "plan" || (restored && restored.kind !== "plan")
                                    || !purchase || !purchasedAt || !firstPurchasedAt || !retained.grantedAt) return false;
                                const other = retained === prior ? restored : prior;
                                if (other && !other.grantedAt) return false;
                                const match = await matchRevenueCatTransferredPlanGrantsInTx(tx, {
                                    store: purchase.store, productId: purchase.productId, latestTransactionId: purchase.latestTransactionId,
                                    firstPurchaseAt: firstPurchasedAt, latestPurchaseAt: purchasedAt,
                                }, retained.grantedAt, other?.grantedAt ?? null);
                                if (match.kind === 'receipt_pending') transferReceiptPending = true;
                                if (match.kind !== 'matched') return false;
                                transferredStoreHistory = match.history;
                                return true;
                            },
                        });
                        if (moved) {
                            movedFrom = source.id;
                            break;
                        }
                    }
                }
            }
            let changed = movedFrom !== null;
            let checkoutReceipt: BillingCheckoutReceiptV1 | undefined;
            let backupVaultCheckoutEnded: true | undefined;
            let verifiedPolarSubscriptions: readonly PolarSubscription[] | undefined;
            const alwaysOnPlanId = table.config?.alwaysOn?.planId ?? null;
            for (const { id, facts, revenueCat, providerPlans, subscriberFacts, queue, addOns, backupVault, voicePackOrders, orders, subscriptions, subscriber, checkoutOrder, customer } of freshEntries) {
                const account = isAccountIdForStorageKey(id)
                    ? await tx.account.findUnique({ where: { id }, select: { id: true, plan: true, planSource: true, planEndsAt: true } })
                    : null;
                if (!account && !isSupporterCode(id)) continue;
                const supporter = await applySupporterPurchaseFactsInTx(tx, {
                    accountId: account?.id ?? null,
                    code: account ? null : id,
                    facts: facts.supporter,
                    storeReceiptCorrected: id === first && deps.storeReceiptCorrected,
                    correctionSubscription: id === first ? deps.correctionSubscription : undefined,
                    transferredStoreHistory: id === first ? transferredStoreHistory : undefined,
                    refundedStandalonePurchaseDates: id === refundSource?.id || (id === first && movedFrom === refundSource?.id)
                        ? transferRefundDates : revenueCat.refundedStandaloneSupporterPurchaseDates,
                    now,
                });
                changed ||= supporter.changed;
                if (!account) {
                    await recordVerifiedPolarOrdersInTx(tx, orders, null, deps.env);
                    continue;
                }
                if (deps.onVerifiedYearlyRenewalReadback && account.id === first) verifiedPolarSubscriptions = subscriptions;
                if (account.planSource === "team" && account.plan && account.planEndsAt) {
                    await rememberTeamGraceInTx(tx, account.id, { planId: account.plan, endsAt: account.planEndsAt,
                        voiceBillingBlocked: false });
                }
                const paid = subscriberFacts.paid;
                const transferred = id === first && periodTransfer && paid.plan
                    ? { ...paid, plan: periodTransfer.destinationPolarPlan
                        ?? { ...paid.plan, startedAt: periodTransfer.at, firstStartedAt: periodTransfer.at } }
                    : periodTransfer && id === periodTransfer.from && !paid.plan ? { ...paid, endedAt: periodTransfer.at } : paid;
                const subscriptionsChanged = await writeProviderPlanCandidatesInTx(tx, account.id, providerPlans, true, queue,
                    { ...subscriberFacts, paid: transferred });
                await recordVerifiedPolarOrdersInTx(tx, orders, account.id, deps.env, customer);
                if (table.config) {
                    await settlePolarCustomerReferralCreditsInTx(tx, account.id, orders, now, customer);
                    const referrer = await earnCustomerReferralRewardInTx(tx, { accountId: account.id, orders, config: table.config, customer });
                    if (referrer?.source === 'polar' && !referralCreditReferrers.has(referrer.id)) referralCreditReferrers.set(referrer.id, null);
                    if (referrer?.source === 'play' && !playCreditReferrers.has(referrer.id)) playCreditReferrers.set(referrer.id, null);
                    for (const order of orders) {
                        if (isReversedPolarReferralOrder(order) && isPolarOrderOfCustomer(customer, order)) revokedReferralOrderIds.push(order.id);
                    }
                    if (subscriptions.length) referralCreditReferrers.set(account.id, subscriptions);
                    if (facts.plan?.source === 'play' && subscriber) playCreditReferrers.set(account.id, subscriber);
                }
                const { changed: voicePacksChanged, checkoutCredit } = await reconcileVoicePackOrdersInTx(tx, account.id, voicePackOrders, checkoutOrder?.id);
                if (checkoutOrder) {
                    if (checkoutOrder.status === "refunded" || checkoutCredit?.fullyReversed) {
                        checkoutReceipt = { status: "refused", reason: "checkout_failed" };
                    } else if (checkoutCredit) {
                        checkoutReceipt = { status: "settled", purchasedMinutes: checkoutCredit.purchasedSeconds / 60 };
                    } else if (!voicePackOrders.some(order => order.id === checkoutOrder.id)) {
                        const kind = resolvePolarBillingProductKind(checkoutOrder, table.config?.plans ?? []);
                        const waitingForPlan = kind !== null && table.planOrder.includes(kind) && checkoutOrder.subscription_id != null
                            && !hasCompletedPolarCheckoutSubscription(checkoutOrder, subscriptions);
                        if (!waitingForPlan) {
                            checkoutReceipt = { status: "settled" };
                            if (isIdentifiedBackupVaultOrder(checkoutOrder, backupVaultConfig)) {
                                const subscription = subscriptions.find(item => item.id === checkoutOrder.subscription_id);
                                if (subscription?.status === "canceled" && toDate(subscription.ended_at)) backupVaultCheckoutEnded = true;
                            }
                        }
                    }
                }
                let backupVaultChanged = false;
                if (backupVault !== undefined && backupVaultConfig) {
                    const custody = await reconcileVerifiedBackupVaultInTx(tx, {
                        accountId: account.id, config: backupVaultConfig, verified: backupVault, subscriptions, now,
                    });
                    backupVaultChanged = custody.changed;
                    if (custody.attachedAndLapsed) lapsedBackupVaultAccountIds.push(account.id);
                    if (custody.expiredLapse) canceledBackupVaultLapses.set(account.id, { lapsedAt: custody.expiredLapse, orders });
                }
                const grant = await readActivePlanGrantInTx(tx, account.id, table.planOrder, now);
                const selectedPlan = pickAccountBillingPlan(providerPlans, grant, table.planOrder, now) ?? facts.plan;
                const planColumns = nextPlanColumns(account, selectedPlan, now,
                    hasUnresolvedStoreRenewal(account, providerPlans, now));
                const clearRing = (supporter.revokedNow || id === movedFrom)
                    && await shouldClearSupporterRingAfterGrantLossInTx(tx, account.id);
                const ringHint = supporter.revokedNow || (id === first && (supporter.changed || movedFrom !== null)) || id === movedFrom
                    ? { supporterRing: true as const } : undefined;
                const plan = await writeAccountPlanStateInTx(tx, account.id, {
                    ...planColumns, ...(clearRing ? { supporterRing: false } : {}),
                }, ringHint);
                // Keep billed add-ons while Polar confirms renewal, even when a lower plan supplies current limits.
                const keepsAlwaysOnPlan = addOns !== null && (selectedPlan?.planId === alwaysOnPlanId
                    || (facts.plan?.planId === alwaysOnPlanId && facts.plan.renews)
                    || isAlwaysOnRenewalUnresolved(alwaysOnPlanId, providerPlans, now)
                    || await hasActiveAlwaysOnPlanInTx(tx, account.id, table, now));
                let effectiveAddOns = addOns;
                if (addOns && alwaysOnPlanId !== null && !keepsAlwaysOnPlan) {
                    const revocations: string[] = [];
                    for (const addOn of ["managedServers", "serverMonitors"] as const) {
                        const sub = addOns[addOn];
                        if (!sub) continue;
                        revocations.push(await admitLapsedAlwaysOnAddOnRevocationInTx(tx, {
                            accountId: account.id, addOn, productId: sub.productId,
                            subscriptionIds: [sub.id, ...sub.duplicateIds],
                        }));
                    }
                    if (revocations.length > 0) {
                        lapsedAddOnChanges.push({ accountId: account.id, subscriptions, observedChangeIds: revocations });
                    }
                    effectiveAddOns = { managedServers: null, serverMonitors: null };
                }
                const addOnsChanged = !!effectiveAddOns && await writeVerifiedAccountPlanAddOnsInTx(tx, account.id, effectiveAddOns);
                const observedChangeIds = observedChanges.get(account.id);
                if (effectiveAddOns && observedChangeIds) {
                    const snapshot = { accountId: account.id, subscriptions, observedChangeIds };
                    await finishAddOnChangesSeenInBillingSnapshotInTx(tx, snapshot);
                    if (keepsAlwaysOnPlan && deps.recoverAlwaysOnAddOns) recovery.push(snapshot);
                }
                if (!plan.changed && (subscriptionsChanged || voicePacksChanged || addOnsChanged || backupVaultChanged || supporter.changed || (movedFrom !== null && (id === movedFrom || id === first)))) {
                    await markAccountChangedForPlanInTx(tx, account.id, ringHint);
                }
                changed ||= plan.changed || subscriptionsChanged || addOnsChanged || backupVaultChanged || voicePacksChanged;
            }
            return { changed, recovery, checkoutReceipt, backupVaultCheckoutEnded, verifiedPolarSubscriptions, transferReceiptPending };
        }, { isolationLevel: "Serializable" });
        const polar = deps.polar;
        const config = table.config;
        if (polar && config && result.verifiedPolarSubscriptions?.length) {
            await deps.onVerifiedYearlyRenewalReadback?.(first, result.verifiedPolarSubscriptions, config);
        }
        await removeRevokedPolarReferralCredits(polar, revokedReferralOrderIds);
        if (config && polar) await schedulePolarReferralCreditsForRenewal(polar, config, referralCreditReferrers, deps.env);
        if (config && deps.revenueCat) await schedulePlayReferralCredits(deps.revenueCat, config, playCreditReferrers, now);
        if (polar) {
            for (const snapshot of lapsedAddOnChanges) {
                await recoverPendingPolarAddOnChanges(snapshot, { polar, env: deps.env });
            }
        }
        for (const [accountId, { lapsedAt, orders }] of canceledBackupVaultLapses) {
            // Retention retries the persisted lapse or retired prefix independently of the billing result.
            let cleaned: boolean | null;
            try {
                await deliverDueBackupVaultLapseNotices({ lapses: [{ accountId, lapsedAt }], now, env: deps.env,
                    polar: { listOrdersForRef: async () => orders } });
                cleaned = await eraseExpiredBackupVaultForAccount(accountId, deps.env, now, deps.polar ?? undefined);
            } catch {
                cleaned = false;
            }
            if (cleaned === false) {
                warn({ module: 'backup-vault', reason: 'backup_vault_b2_cancellation_cleanup_pending' }, 'Expired Vault cleanup pending');
            }
        }
        let vaultRevocationPending = false;
        for (const accountId of new Set(lapsedBackupVaultAccountIds)) {
            if (canceledBackupVaultLapses.has(accountId)) continue;
            if (!await revokeBackupVaultKeysForAccount(accountId, deps.env)) {
                vaultRevocationPending = true;
                warn({ module: 'backup-vault', accountId, reason: 'backup_vault_b2_key_revocation_pending' }, 'Vault write key revocation pending');
            }
        }
        return { ...result, vaultRevocationPending };
    };

    let result: Awaited<ReturnType<typeof apply>>;
    try {
        result = await apply();
    } catch (error) {
        // Two first payments racing for the next supporter number: the loser re-reads once.
        if (!isPrismaErrorCode(error, "P2002")) throw error;
        result = await apply();
    }
    if (deps.recoverAlwaysOnAddOns) {
        for (const snapshot of result.recovery) await deps.recoverAlwaysOnAddOns(snapshot);
    }
    if (result.vaultRevocationPending
        && !(deps.returnCheckoutReceiptWhileVaultRevocationPending && deps.paidCheckout && result.checkoutReceipt)) {
        throw new Error('backup_vault_b2_key_revocation_pending');
    }
    return {
        changed: result.changed,
        ...(result.checkoutReceipt ? { checkoutReceipt: result.checkoutReceipt } : {}),
        ...(result.backupVaultCheckoutEnded ? { backupVaultCheckoutEnded: result.backupVaultCheckoutEnded } : {}),
        ...(result.transferReceiptPending ? { transferReceiptPending: result.transferReceiptPending } : {}),
    };
}
