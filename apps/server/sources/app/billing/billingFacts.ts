import { isSandboxPlanSource } from "@/app/plans/accountPlanState";

import type { DerivedBillingFacts, DerivedPlanFacts } from "./reconcileBilling";
import type { PolarSubscription } from "./polarClient";
import type { RevenueCatSubscriber } from "./revenueCatClient";
import type { SubscriberTerm } from "./subscriberIntake";

/** Past due retains non-Voice access until Polar ends the subscription. */
export const LIVE_SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set(["active", "trialing", "past_due"]);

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

/** Lite is a paid plan without the Supporter Pack. Standalone purchases still qualify. */
export function qualifiesForSupporterPack(kind: string | null, planOrder: readonly string[]): boolean {
    return kind === "supporter" || (kind !== null && kind !== "lite" && planOrder.includes(kind));
}

/** Monthly-only launch rule: ignore yearly store product identifiers when granting a plan. */
const YEARLY_PRODUCT_IDENTIFIER = /(?:^|[._-])(?:year|yearly|annual)(?:$|[._-])/i;

/** Entitlement ids identify Happier products. Only production purchases earn a permanent number. */
export function deriveRevenueCatFacts(subscriber: RevenueCatSubscriber | null, planOrder: readonly string[], now: Date): DerivedBillingFacts & { subscriberTerms: readonly SubscriberTerm[] } {
    const facts: DerivedBillingFacts[] = [];
    const subscriberTerms: SubscriberTerm[] = [];
    for (const [kind, entitlement] of Object.entries(subscriber?.entitlements ?? {})) {
        const isPlan = planOrder.includes(kind);
        if (!isPlan && kind !== "supporter") continue;
        const subscription = subscriber?.subscriptions[entitlement.product_identifier];
        const qualifies = qualifiesForSupporterPack(kind, planOrder);
        const purchases = qualifies
            ? (subscriber?.non_subscriptions[entitlement.product_identifier] ?? []).filter(item => !item.is_sandbox)
            : [];
        const expiry = subscription?.expires_date ? new Date(subscription.expires_date) : null;
        const grace = subscription?.grace_period_expires_date ? new Date(subscription.grace_period_expires_date) : null;
        const sandbox = subscription?.is_sandbox === true;
        const endsAt = !sandbox && grace && expiry && grace > expiry ? grace : expiry;
        const live = Boolean(subscription && !subscription.refunded_at && (endsAt ? endsAt > now : !sandbox));
        const store = subscription?.store === "play_store" ? "play" : "app_store";
        const productionSubscription = qualifies && subscription && !sandbox ? subscription : null;
        const dates = purchases.map((item) => Date.parse(item.purchase_date));
        if (productionSubscription) dates.push(Date.parse(productionSubscription.purchase_date));
        const currentPlan = isPlan && live && !YEARLY_PRODUCT_IDENTIFIER.test(entitlement.product_identifier);
        if (currentPlan && !sandbox && subscription?.ownership_type?.toLowerCase() !== "family_shared"
            && (expiry === null || expiry > now)) {
            subscriberTerms.push({ planId: kind, endsAt: expiry });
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
                kind: isPlan ? "plan" : subscription ? "supporter_monthly" : "supporter_once",
                firstPurchaseAt: dates.length ? new Date(Math.min(...dates)) : null,
                latestRecurringPurchaseAt: live && productionSubscription ? new Date(productionSubscription.purchase_date) : null,
            },
        });
    }
    return { ...combineBillingFacts(facts, planOrder), subscriberTerms };
}
