import { readPlanStoreProductId, type PlanIntervalV1, type PlansConfigV1 } from "@happier-dev/protocol/plans/accountPlanV1";

import { isSandboxPlanSource } from "@/app/plans/accountPlanState";

import type { DerivedBillingFacts, DerivedPlanFacts } from "./reconcileBilling";
import type { PolarSubscription } from "./polarClient";
import type { RevenueCatSubscriber } from "./revenueCatClient";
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
    const dates = support.flatMap(({ firstPurchaseAt }) => firstPurchaseAt ? [firstPurchaseAt.getTime()] : []);
    const recurringDates = support.flatMap(({ latestRecurringPurchaseAt }) =>
        latestRecurringPurchaseAt ? [latestRecurringPurchaseAt.getTime()] : []);
    return {
        plan: pickBillingPlan(facts.flatMap(({ plan }) => plan ? [plan] : []), planOrder),
        supporter: {
            earned,
            revoked: !earned && support.some((item) => item.revoked),
            recurringActive: support.some((item) => item.recurringActive),
            kind: support.find((item) => item.earned && item.kind === "supporter_monthly")?.kind
                ?? support.find((item) => item.earned && item.kind === "supporter_once")?.kind
                ?? support.find((item) => item.earned || item.revoked)?.kind ?? "plan",
            firstPurchaseAt: dates.length ? new Date(Math.min(...dates)) : null,
            latestRecurringPurchaseAt: recurringDates.length ? new Date(Math.max(...recurringDates)) : null,
        },
    };
}

export type PaidPlan = NonNullable<PaidSubscriptionFacts["plan"]>;
export type DerivedPaidPlans = Readonly<{ plans: readonly PaidPlan[]; endedAt: Date | null }>;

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

/** A store plan whose period is over while the store reports neither its renewal, nor a cancellation, nor a failed payment. */
export function isStorePlanRenewalUnconfirmed(
    subscriber: RevenueCatSubscriber | null, plans: readonly BillingPlan[],
    current: Readonly<{ plan: string | null; planSource: string | null }>, now: Date,
): boolean {
    const plan = plans.find(({ id }) => id === current.plan);
    const productId = plan && subscriber?.entitlements[plan.id]?.product_identifier;
    const subscription = productId ? subscriber?.subscriptions[productId] : undefined;
    return Boolean(plan && productId && subscription?.expires_date && new Date(subscription.expires_date) <= now
        && isMonthlyRevenueCatPlanProduct(plan, subscription.store, productId)
        && current.planSource === (subscription.store === "play_store" ? "play" : "app_store")
        && !subscription.is_sandbox && !subscription.refunded_at && !subscription.unsubscribe_detected_at
        && !subscription.billing_issues_detected_at && !subscription.grace_period_expires_date);
}

/** The only reader of `HAPPIER_BILLING__SANDBOX_SUPPORTER_REFS`: comma-separated purchase references (Account ids on a billing server). */
export function readSandboxSupporterRefs(env: NodeJS.ProcessEnv): ReadonlySet<string> {
    return new Set((env.HAPPIER_BILLING__SANDBOX_SUPPORTER_REFS ?? "").split(",").map((ref) => ref.trim()).filter(Boolean));
}

/**
 * Entitlement ids identify Happier products. Only production purchases earn a permanent number.
 * `sandboxEarnsSupporter` is the operator's exception for named test accounts, so the whole
 * purchase flow can be tried from a test build; it changes the Supporter facts only, never the plan.
 */
export function deriveRevenueCatFacts(
    subscriber: RevenueCatSubscriber | null, plans: readonly BillingPlan[], now: Date,
    options: Readonly<{ sandboxEarnsSupporter?: boolean }> = {},
): DerivedBillingFacts & { subscriberTerms: readonly SubscriberTerm[]; paid: DerivedPaidPlans } {
    const sandboxEarns = options.sandboxEarnsSupporter === true;
    const planOrder = plans.map(({ id }) => id);
    const facts: DerivedBillingFacts[] = [];
    const subscriberTerms: SubscriberTerm[] = [];
    const paidPlans: PaidPlan[] = [];
    const paidEnds: (Date | null)[] = [];
    for (const [kind, entitlement] of Object.entries(subscriber?.entitlements ?? {})) {
        const plan = plans.find(({ id }) => id === kind);
        if (!plan && kind !== "supporter") continue;
        const subscription = subscriber?.subscriptions[entitlement.product_identifier];
        // The native standalone Supporter offer is a one-time purchase.
        if (plan && (!subscription || !isMonthlyRevenueCatPlanProduct(plan, subscription.store, entitlement.product_identifier))) continue;
        const qualifies = qualifiesForSupporterPack(kind, planOrder);
        const purchases = kind === "supporter"
            ? (subscriber?.non_subscriptions[entitlement.product_identifier] ?? []).filter(item => sandboxEarns || !item.is_sandbox)
            : [];
        const expiry = subscription?.expires_date ? new Date(subscription.expires_date) : null;
        const grace = subscription?.grace_period_expires_date ? new Date(subscription.grace_period_expires_date) : null;
        const sandbox = subscription?.is_sandbox === true;
        const endsAt = !sandbox && grace && expiry && grace > expiry ? grace : expiry;
        const live = Boolean(subscription && !subscription.refunded_at && (endsAt ? endsAt > now : !sandbox));
        const store = subscription?.store === "play_store" ? "play" : "app_store";
        const productionSubscription = plan && qualifies && subscription && (sandboxEarns || !sandbox) ? subscription : null;
        const dates = purchases.map((item) => Date.parse(item.purchase_date));
        if (productionSubscription) dates.push(Date.parse(productionSubscription.purchase_date));
        const currentPlan = plan && live;
        const ownPurchase = plan && !sandbox && subscription?.ownership_type?.toLowerCase() !== "family_shared" ? subscription : null;
        if (ownPurchase && live && (expiry === null || expiry > now)) subscriberTerms.push({ planId: kind, endsAt: expiry });
        if (ownPurchase && !live) paidEnds.push(ownPurchase.refunded_at ? new Date(ownPurchase.refunded_at) : endsAt);
        else if (ownPurchase && ownPurchase.period_type !== "trial") {
            paidPlans.push({ planId: kind, startedAt: new Date(ownPurchase.purchase_date),
                firstStartedAt: ownPurchase.original_purchase_date ? new Date(ownPurchase.original_purchase_date) : null });
        }
        facts.push({
            plan: currentPlan ? {
                planId: kind,
                source: sandbox ? `${store}_sandbox` : store,
                endsAt,
                renews: !sandbox && !subscription?.unsubscribe_detected_at,
                voiceBillingBlocked: Boolean(expiry && (expiry <= now || (grace && grace > expiry))),
            } : null,
            supporter: {
                earned: Boolean(productionSubscription && !productionSubscription.refunded_at) || purchases.some((item) => !item.refunded_at),
                revoked: Boolean(productionSubscription?.refunded_at) || purchases.some((item) => item.refunded_at),
                recurringActive: live && productionSubscription !== null,
                kind: plan ? "plan" : "supporter_once",
                firstPurchaseAt: dates.length ? new Date(Math.min(...dates)) : null,
                latestRecurringPurchaseAt: live && productionSubscription ? new Date(productionSubscription.purchase_date) : null,
            },
        });
    }
    return { ...combineBillingFacts(facts, planOrder), subscriberTerms, paid: { plans: paidPlans, endedAt: latestDate(paidEnds) } };
}
