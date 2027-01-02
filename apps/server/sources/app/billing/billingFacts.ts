import { readPlanStoreProductId, type PlanIntervalV1, type PlansConfigV1 } from "@happier-dev/protocol/plans/accountPlanV1";

import { isSandboxPlanSource } from "@/app/plans/accountPlanState";

import type { DerivedBillingFacts, DerivedPlanFacts } from "./reconcileBilling";
import type { PolarSubscription } from "./polarClient";
import type { RevenueCatSubscriptionReceiptRange } from "./revenueLedger";
import { awaitsStoreRenewal, type RevenueCatSubscriber, type RevenueCatSupporterRefund } from "./revenueCatClient";
import type { SubscriberTerm } from "./subscriberIntake";
import { latestDate, type PaidSubscriptionFacts } from "./subscriberPeriods";

/** Past due retains non-Voice access until Polar ends the subscription. */
export const LIVE_SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set(["active", "trialing", "past_due"]);

export function isPolarAccountPlanInterval(planId: string, interval: string): interval is PlanIntervalV1 {
    return interval === "month" || (planId === "plus" && interval === "year");
}

export function isPolarSubscriptionPastDue(subscription: Pick<PolarSubscription, "status">): boolean {
    return subscription.status === "past_due";
}

/** The subscription facts stored for a personal Polar plan. */
export function readPolarPlanSubscriptionState(subscription: Pick<PolarSubscription, "id" | "status" | "cancel_at_period_end">) {
    return {
        subscriptionId: subscription.id,
        renews: subscription.cancel_at_period_end !== true,
        voiceBillingBlocked: isPolarSubscriptionPastDue(subscription),
    };
}

export function pickBillingPlan(plans: readonly DerivedPlanFacts[], planOrder: readonly string[]): DerivedPlanFacts | null {
    return plans.reduce<DerivedPlanFacts | null>((current, candidate) => {
        if (!current) return candidate;
        const priority = planOrder.indexOf(candidate.planId) - planOrder.indexOf(current.planId)
            || Number(isSandboxPlanSource(current.source)) - Number(isSandboxPlanSource(candidate.source))
            || (candidate.endsAt?.getTime() ?? Infinity) - (current.endsAt?.getTime() ?? Infinity);
        return priority > 0 ? candidate : current;
    }, null);
}

export function pickActiveProviderBillingPlan(
    candidates: readonly DerivedPlanFacts[], planOrder: readonly string[], now: Date,
): DerivedPlanFacts | null {
    return pickBillingPlan(candidates.filter(candidate => !candidate.endsAt || candidate.endsAt > now), planOrder);
}

/** Provider and active grant coverage use the same winner for billing and its previews. */
export function pickAccountBillingPlan(
    candidates: readonly DerivedPlanFacts[], grant: DerivedPlanFacts | null, planOrder: readonly string[], now: Date,
): DerivedPlanFacts | null {
    const provider = pickActiveProviderBillingPlan(candidates, planOrder, now);
    return pickBillingPlan([provider, grant].filter((plan): plan is DerivedPlanFacts => plan !== null), planOrder);
}

export function combineBillingFacts(facts: readonly DerivedBillingFacts[], planOrder: readonly string[]): DerivedBillingFacts {
    const support = facts.map(({ supporter }) => supporter);
    const earned = support.some((item) => item.earned);
    const revocations = support.filter((item) => item.revoked);
    // A refunded purchase dates the grant only while nothing else earns it.
    const dates = (earned ? support.filter((item) => item.earned) : support).flatMap(({ firstPurchaseAt }) => firstPurchaseAt ? [firstPurchaseAt.getTime()] : []);
    const recurringDates = support.flatMap(({ latestRecurringPurchaseAt }) =>
        latestRecurringPurchaseAt ? [latestRecurringPurchaseAt.getTime()] : []);
    return {
        plan: pickBillingPlan(facts.flatMap(({ plan }) => plan ? [plan] : []), planOrder),
        supporter: {
            earned,
            revoked: !earned && revocations.length > 0,
            ...(!earned && revocations.length > 0 && revocations.every((item) => item.revokesExistingOnly)
                ? { revokesExistingOnly: true as const } : {}),
            ...(support.some((item) => item.refundWithoutPurchaseDate) ? { refundWithoutPurchaseDate: true as const } : {}),
            refundedPolarSupporterPurchaseDates: support.flatMap((item) => item.refundedPolarSupporterPurchaseDates ?? []),
            refundedPeriodStarts: support.flatMap((item) => item.refundedPeriodStarts ?? []),
            storeReceiptRanges: support.flatMap((item) => item.storeReceiptRanges ?? []),
            recurringActive: support.some((item) => item.recurringActive),
            kind: support.find((item) => item.earned && item.kind === "supporter_monthly")?.kind
                ?? support.find((item) => item.earned && item.kind === "supporter_once")?.kind
                ?? support.find((item) => item.earned)?.kind ?? support.find((item) => item.revoked)?.kind ?? "plan",
            firstPurchaseAt: dates.length ? new Date(Math.min(...dates)) : null,
            latestRecurringPurchaseAt: recurringDates.length ? new Date(Math.max(...recurringDates)) : null,
        },
    };
}

export type PaidPlan = NonNullable<PaidSubscriptionFacts["plan"]>;
export type DerivedPaidPlans = Readonly<{ plans: readonly PaidPlan[]; endedAt: Date | null }>;

type RevenueCatPaidPlan = PaidPlan & Pick<RevenueCatSubscriptionReceiptRange, "productId" | "store" | "latestTransactionId">
    & Readonly<{ endedAt: Date | null; refundedAt: Date | null }>;

/** Somebody who pays for two plans at once is one subscriber: the highest plan counts, from its first start. */
export function pickPaidSubscription(paid: readonly DerivedPaidPlans[], planOrder: readonly string[]): PaidSubscriptionFacts {
    const plan = paid.flatMap(({ plans }) => plans).reduce<PaidPlan | null>((current, candidate) => {
        if (!current) return candidate;
        const priority = planOrder.indexOf(candidate.planId) - planOrder.indexOf(current.planId)
            || (current.startedAt?.getTime() ?? Infinity) - (candidate.startedAt?.getTime() ?? Infinity);
        return priority > 0 ? candidate : current;
    }, null);
    return { plan, endedAt: latestDate(paid.map(({ endedAt }) => endedAt)) };
}

/** Standalone Supporter purchases and configured paid plans qualify. */
export function qualifiesForSupporterPack(kind: string | null, planOrder: readonly string[]): boolean {
    return kind === "supporter" || (kind !== null && planOrder.includes(kind));
}

export function isMonthlyBillingPeriod(interval: string | null | undefined, count: number | null): boolean {
    return interval?.toLowerCase() === "month" && count === 1;
}

type BillingPlan = Pick<PlansConfigV1["plans"][number], "id" | "prices">;

/** RevenueCat v1 exposes the exact store product identifier, including the Play base plan. */
export function isMonthlyRevenueCatPlanProduct(plan: BillingPlan, store: string, productId: string): boolean {
    if (store !== "app_store" && store !== "play_store") return false;
    return plan.prices.some(price => isMonthlyBillingPeriod(price.interval, 1)
        && readPlanStoreProductId(price, store) === productId);
}

export function isProductionStorePlan<T extends { source: string }>(
    plan: T,
): plan is T & { source: "app_store" | "play" } {
    return plan.source === "app_store" || plan.source === "play";
}

export function isLiveProductionStorePlan<T extends { source: string; endsAt: Date | null }>(
    plan: T, now: Date,
): plan is T & { source: "app_store" | "play" } {
    return isProductionStorePlan(plan) && (plan.endsAt === null || plan.endsAt > now);
}

export function isStoreRenewalUnresolved(plan: Readonly<{
    source: string; renews: boolean; endsAt: Date | null;
}>, now: Date): boolean {
    return isProductionStorePlan(plan) && plan.renews && plan.endsAt !== null && plan.endsAt <= now;
}

/** The only reader of `HAPPIER_BILLING__SANDBOX_SUPPORTER_REFS`: comma-separated purchase references (Account ids on a billing server). */
export function readSandboxSupporterRefs(env: NodeJS.ProcessEnv): ReadonlySet<string> {
    return new Set((env.HAPPIER_BILLING__SANDBOX_SUPPORTER_REFS ?? "").split(",").map((ref) => ref.trim()).filter(Boolean));
}

/** When a store subscription stops giving access: its period's end, or a later grace end outside the sandbox. */
export function readStoreCoverageEnd(subscription: RevenueCatSubscriber['subscriptions'][string]): Date | null {
    const expiry = subscription.expires_date ? new Date(subscription.expires_date) : null;
    const grace = subscription.grace_period_expires_date ? new Date(subscription.grace_period_expires_date) : null;
    return !subscription.is_sandbox && grace && expiry && grace > expiry ? grace : expiry;
}

function isLiveStoreSubscription(
    subscription: RevenueCatSubscriber["subscriptions"][string], endsAt: Date | null, now: Date,
): boolean {
    return !subscription.refunded_at && (endsAt ? endsAt > now : !subscription.is_sandbox);
}

function isOwnedProductionStoreSubscription(subscription: RevenueCatSubscriber["subscriptions"][string]): boolean {
    return !subscription.is_sandbox && subscription.ownership_type?.toLowerCase() !== "family_shared";
}

function findRevenueCatSupporterRefundPurchase(
    purchases: RevenueCatSubscriber["non_subscriptions"][string], refund: RevenueCatSupporterRefund,
): number {
    let dateMatch = -1;
    for (const [index, purchase] of purchases.entries()) {
        if (purchase.store !== refund.store || purchase.is_sandbox !== refund.sandbox) continue;
        if (purchase.store_transaction_id != null) {
            if (String(purchase.store_transaction_id) === refund.transactionId) return index;
            continue;
        }
        // v1 can omit the store transaction ID and return a purchase date with second precision.
        if (refund.purchasedAtMs === undefined) continue;
        const expected = purchase.purchase_date.includes(".")
            ? refund.purchasedAtMs : Math.floor(refund.purchasedAtMs / 1000) * 1000;
        if (Date.parse(purchase.purchase_date) === expected && (dateMatch === -1 || purchase.refunded_at)) dateMatch = index;
    }
    // A single notice accounts for at most one purchase, even when timestamps collide.
    return dateMatch;
}

type StoreSupporterPurchase = Readonly<{ purchasedAt: number; productId: string; transactionId: string | null }>;

/**
 * Entitlement ids identify Happier products. Only production purchases earn a permanent number.
 * `sandboxEarnsSupporter` is the operator's exception for named test accounts, so the whole
 * purchase flow can be tried from a test build; it changes the Supporter facts only, never the plan.
 */
export function deriveRevenueCatFacts(
    subscriber: RevenueCatSubscriber | null, plans: readonly BillingPlan[], now: Date,
    options: Readonly<{ sandboxEarnsSupporter?: boolean; supporterRefunds?: readonly RevenueCatSupporterRefund[] }> = {},
): DerivedBillingFacts & {
    planCandidates: readonly DerivedPlanFacts[]; subscriberTerms: readonly SubscriberTerm[];
    paid: Omit<DerivedPaidPlans, "plans"> & Readonly<{ plans: readonly RevenueCatPaidPlan[] }>; planPurchases: readonly RevenueCatPaidPlan[];
    standaloneSupporterPurchase: StoreSupporterPurchase | null;
    refundedStandaloneSupporterPurchaseDates: readonly number[];
    queue: Readonly<{ livePlanSubscriptionCount: number; cancelling: boolean; cancelAt: string | null }>;
} {
    const sandboxEarns = options.sandboxEarnsSupporter === true;
    const planOrder = plans.map(({ id }) => id);
    const facts: DerivedBillingFacts[] = [];
    const planCandidates: DerivedPlanFacts[] = [];
    const lastPeriodByStore = new Map<string, number>();
    const subscriberTerms: SubscriberTerm[] = [];
    // One entitlement can name only one of several live store purchases.
    const liveOwnedStores = new Set<string>();
    for (const [productId, subscription] of Object.entries(subscriber?.subscriptions ?? {})) {
        const { store } = subscription;
        if (!isOwnedProductionStoreSubscription(subscription)) continue;
        const plan = plans.find(plan => isMonthlyRevenueCatPlanProduct(plan, store, productId));
        if (!plan || !isLiveStoreSubscription(subscription, readStoreCoverageEnd(subscription), now)) continue;
        liveOwnedStores.add(store);
        const paidEnd = subscription.expires_date ? new Date(subscription.expires_date) : null;
        if (paidEnd === null || paidEnd > now) subscriberTerms.push({ planId: plan.id, endsAt: paidEnd });
    }
    let cancelling = false;
    let cancelAt: Date | null = null;
    const paidPlans: RevenueCatPaidPlan[] = [];
    const planPurchases: RevenueCatPaidPlan[] = [];
    let standaloneSupporterPurchase: StoreSupporterPurchase | null = null;
    const refundedStandaloneSupporterPurchaseDates: number[] = [];
    const paidEnds: (Date | null)[] = [];
    const refunds = options.supporterRefunds?.filter(notice => !notice.reversed
        && (sandboxEarns || !notice.sandbox) && !subscriber?.subscriptions[notice.productId]) ?? [];
    const entitlements = Object.entries(subscriber?.entitlements ?? {});
    const refundProducts = new Set(refunds.map(refund => refund.productId));
    for (const productId of refundProducts) {
        if (subscriber?.entitlements.supporter?.product_identifier !== productId) {
            entitlements.push(["supporter", { product_identifier: productId }]);
        }
    }
    for (const [kind, entitlement] of entitlements) {
        const plan = plans.find(({ id }) => id === kind);
        if (!plan && kind !== "supporter") continue;
        const subscription = subscriber?.subscriptions[entitlement.product_identifier];
        // The native standalone Supporter offer is a one-time purchase.
        if (plan && (!subscription || !isMonthlyRevenueCatPlanProduct(plan, subscription.store, entitlement.product_identifier))) continue;
        const qualifies = qualifiesForSupporterPack(kind, planOrder);
        const supporterRefunds = kind === "supporter" ? refunds.filter(refund => refund.productId === entitlement.product_identifier) : [];
        const listedPurchases = kind === "supporter" ? subscriber?.non_subscriptions[entitlement.product_identifier] ?? [] : [];
        const refundedIndexes = new Set<number>();
        let refundWithoutPurchaseDate = false;
        for (const refund of supporterRefunds) {
            const index = findRevenueCatSupporterRefundPurchase(listedPurchases, refund);
            if (index !== -1) {
                refundedIndexes.add(index);
                continue;
            }
            const purchasedAt = refund.purchasedAtMs;
            if (purchasedAt === undefined) {
                refundWithoutPurchaseDate = true;
                continue;
            }
            // The Store can drop a refunded purchase from its list; the notice still names it, and the list dates to the second.
            refundedStandaloneSupporterPurchaseDates.push(purchasedAt, Math.floor(purchasedAt / 1000) * 1000);
        }
        for (const [index, purchase] of listedPurchases.entries()) {
            if ((!sandboxEarns && purchase.is_sandbox) || !(purchase.refunded_at || refundedIndexes.has(index))) continue;
            const purchasedAt = Date.parse(purchase.purchase_date);
            if (Number.isFinite(purchasedAt)) refundedStandaloneSupporterPurchaseDates.push(purchasedAt);
            else refundWithoutPurchaseDate = true;
        }
        const purchases = listedPurchases.filter((item, index) => !refundedIndexes.has(index) && (sandboxEarns || !item.is_sandbox));
        const activePurchases = purchases.filter(item => !item.refunded_at);
        if (kind === "supporter" && activePurchases.length === 1) {
            const purchase = activePurchases[0]!;
            const purchasedAt = Date.parse(purchase.purchase_date);
            if (Number.isFinite(purchasedAt)) standaloneSupporterPurchase = {
                purchasedAt, productId: entitlement.product_identifier,
                transactionId: purchase.store_transaction_id == null ? null : String(purchase.store_transaction_id),
            };
        }
        const expiry = subscription?.expires_date ? new Date(subscription.expires_date) : null;
        const grace = subscription?.grace_period_expires_date ? new Date(subscription.grace_period_expires_date) : null;
        const sandbox = subscription?.is_sandbox === true;
        const endsAt = subscription ? readStoreCoverageEnd(subscription) : null;
        const live = Boolean(subscription && isLiveStoreSubscription(subscription, endsAt, now));
        const store = subscription?.store === "play_store" ? "play" : "app_store";
        const productionSubscription = plan && qualifies && subscription && (sandboxEarns || !sandbox) ? subscription : null;
        const dates = (activePurchases.length > 0 ? activePurchases : purchases).map((item) => Date.parse(item.purchase_date));
        if (productionSubscription) dates.push(Date.parse(productionSubscription.purchase_date));
        // A production period can finish before the Store confirms its renewal. Retain its
        // existing period for recovery, while only a live period may grant access.
        const renewing = Boolean(subscription && !sandbox && !subscription.unsubscribe_detected_at);
        const candidate: DerivedPlanFacts | null = plan ? {
            planId: kind,
            source: sandbox ? `${store}_sandbox` : store,
            endsAt,
            renews: renewing,
            voiceBillingBlocked: Boolean(expiry && (expiry <= now || (grace && grace > expiry))),
        } : null;
        const unconfirmed = subscription && awaitsStoreRenewal(subscription, now);
        if (candidate && (live || unconfirmed)) planCandidates.push(candidate);
        if (candidate && endsAt) lastPeriodByStore.set(candidate.source, Math.max(endsAt.getTime(), lastPeriodByStore.get(candidate.source) ?? 0));
        const ownPurchase = plan && subscription && isOwnedProductionStoreSubscription(subscription) ? subscription : null;
        if (plan && live && !sandbox && subscription?.unsubscribe_detected_at) {
            cancelling = true;
            if (endsAt && (!cancelAt || endsAt < cancelAt)) cancelAt = endsAt;
        }
        const receiptIdentity = {
            store: subscription?.store === "play_store" ? "PLAY_STORE" : "APP_STORE",
            productId: entitlement.product_identifier,
            latestTransactionId: ownPurchase?.store_transaction_id == null ? null : String(ownPurchase.store_transaction_id),
        } as const;
        if (ownPurchase) {
            const refundedAt = ownPurchase.refunded_at ? new Date(ownPurchase.refunded_at) : null;
            const endedAt = live ? null : refundedAt ?? endsAt;
            if (!live) paidEnds.push(endedAt);
            if (ownPurchase.period_type !== "trial") {
                const purchase: RevenueCatPaidPlan = {
                    planId: kind, ...receiptIdentity,
                    endedAt: !live && !refundedAt ? expiry : null,
                    refundedAt,
                    startedAt: new Date(ownPurchase.purchase_date),
                    firstStartedAt: ownPurchase.original_purchase_date ? new Date(ownPurchase.original_purchase_date) : null,
                };
                planPurchases.push(purchase);
                if (live) paidPlans.push(purchase);
            }
        }
        const firstStorePurchaseAt = ownPurchase?.original_purchase_date ? new Date(ownPurchase.original_purchase_date) : null;
        const latestStorePurchaseAt = ownPurchase ? new Date(ownPurchase.purchase_date) : null;
        // The original date bounds the Store receipt search. Only the receipts prove which periods paid.
        const storeReceiptRange: RevenueCatSubscriptionReceiptRange | null =
            firstStorePurchaseAt && latestStorePurchaseAt && firstStorePurchaseAt < latestStorePurchaseAt
                ? { ...receiptIdentity, firstPurchaseAt: firstStorePurchaseAt, latestPurchaseAt: latestStorePurchaseAt }
                : null;
        const snapshotRevoked = Boolean(productionSubscription?.refunded_at) || purchases.some((item) => item.refunded_at);
        facts.push({
            plan: live ? candidate : null,
            supporter: {
                earned: Boolean(productionSubscription && !productionSubscription.refunded_at) || activePurchases.length > 0,
                revoked: snapshotRevoked || supporterRefunds.length > 0,
                ...(supporterRefunds.length > 0 && !snapshotRevoked ? { revokesExistingOnly: true as const } : {}),
                ...(refundWithoutPurchaseDate ? { refundWithoutPurchaseDate: true as const } : {}),
                ...(productionSubscription?.refunded_at
                    ? { refundedPeriodStarts: [Date.parse(productionSubscription.purchase_date)] } : {}),
                ...(storeReceiptRange ? { storeReceiptRanges: [storeReceiptRange] } : {}),
                recurringActive: live && productionSubscription !== null,
                kind: plan ? "plan" : "supporter_once",
                firstPurchaseAt: dates.length ? new Date(Math.min(...dates)) : null,
                latestRecurringPurchaseAt: live && productionSubscription ? new Date(productionSubscription.purchase_date) : null,
            },
        });
    }
    // A plan the person left for another one in the same Store can end without a cancellation. Only the Store's last period can still renew.
    const currentCandidates = planCandidates.filter(candidate => !isStoreRenewalUnresolved(candidate, now)
        || candidate.endsAt?.getTime() === lastPeriodByStore.get(candidate.source));
    return {
        ...combineBillingFacts(facts, planOrder), planCandidates: currentCandidates, subscriberTerms,
        paid: { plans: paidPlans, endedAt: latestDate(paidEnds) }, planPurchases, standaloneSupporterPurchase,
        refundedStandaloneSupporterPurchaseDates,
        queue: { livePlanSubscriptionCount: liveOwnedStores.size, cancelling, cancelAt: cancelAt?.toISOString() ?? null },
    };
}
