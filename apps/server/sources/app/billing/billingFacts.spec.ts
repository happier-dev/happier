import { describe, expect, it } from "vitest";

import { combineBillingFacts, deriveRevenueCatFacts } from "./billingFacts";
import { deriveBillingFacts } from "./reconcileBilling";
import type { RevenueCatSubscriber } from "./revenueCatClient";

describe("Voice eligibility from verified billing facts", () => {
    const now = new Date("2026-12-03T20:00:00Z");
    const expiry = "2027-01-03T20:00:00Z";
    const monthlyPlan = (id: string, storeProductId: string) => ({
        id, prices: [{ interval: "month" as const, amountMinor: 699, currency: "usd", storeProductId }],
    });
    const plans = [monthlyPlan("pro", "pro-monthly")];

    it("keeps paid plan access and blocks Voice only for past-due Polar subscriptions", () => {
        for (const [status, cancelAtPeriodEnd, blocked] of [
            ["active", false, false], ["trialing", false, false], ["past_due", false, true], ["active", true, false],
        ] as const) {
            const facts = deriveBillingFacts({
                plans, orders: [], subscriptions: [{
                    id: "sub-pro", status, recurring_interval: "month", cancel_at_period_end: cancelAtPeriodEnd,
                    current_period_end: expiry, product: { metadata: { happier_kind: "pro" } },
                }],
            });
            expect(facts.plan).toMatchObject({ planId: "pro", endsAt: new Date(expiry), voiceBillingBlocked: blocked });
        }
    });

    it("retains RevenueCat payment grace for other services without extending Voice eligibility", () => {
        const subscriber: RevenueCatSubscriber = {
            entitlements: { pro: { product_identifier: "pro-monthly" } }, non_subscriptions: {},
            subscriptions: { "pro-monthly": {
                store: "app_store", is_sandbox: false, purchase_date: "2026-11-03T20:00:00Z",
                expires_date: "2026-12-02T20:00:00Z", grace_period_expires_date: expiry,
            } },
        };
        expect(deriveRevenueCatFacts(subscriber, plans, now).plan).toMatchObject({
            planId: "pro", endsAt: new Date(expiry), voiceBillingBlocked: true,
        });
        const subscription = subscriber.subscriptions["pro-monthly"];
        subscription.expires_date = "2026-12-20T20:00:00Z";
        expect(deriveRevenueCatFacts(subscriber, plans, now).plan).toMatchObject({ voiceBillingBlocked: true });
        subscription.expires_date = expiry;
        subscription.grace_period_expires_date = null;
        expect(deriveRevenueCatFacts(subscriber, plans, now).plan).toMatchObject({ voiceBillingBlocked: false });
        subscription.unsubscribe_detected_at = now.toISOString();
        expect(deriveRevenueCatFacts(subscriber, plans, now).plan).toMatchObject({ renews: false, voiceBillingBlocked: false });
    });

    it("preserves the canonical winning billing source and its non-Voice expiry", () => {
        const valid = deriveBillingFacts({ plans, orders: [], subscriptions: [{
            id: "valid", status: "active", recurring_interval: "month", current_period_end: "2026-12-20T20:00:00Z",
            product: { metadata: { happier_kind: "pro" } },
        }] });
        const grace = deriveRevenueCatFacts({ entitlements: { pro: { product_identifier: "pro-monthly" } }, non_subscriptions: {},
            subscriptions: { "pro-monthly": { store: "app_store", is_sandbox: false,
                purchase_date: "2026-11-02T20:00:00Z", expires_date: "2026-12-02T20:00:00Z", grace_period_expires_date: expiry } },
        }, plans, now);
        expect(combineBillingFacts([grace, valid], ["pro"]).plan).toMatchObject({
            source: "app_store", endsAt: new Date(expiry), voiceBillingBlocked: true,
        });
    });

    it.each(["plus", "pro"])("keeps paid %s access and grants the included Supporter Pack", planId => {
        const polar = deriveBillingFacts({
            plans: [{ id: planId, prices: [] }], orders: [], subscriptions: [{
                id: "paid-plan", status: "active", recurring_interval: "month",
                current_period_end: expiry, product: { metadata: { happier_kind: planId } },
            }],
        });
        const revenueCat = deriveRevenueCatFacts({
            entitlements: { [planId]: { product_identifier: "paid-monthly" } }, non_subscriptions: {},
            subscriptions: { "paid-monthly": {
                store: "app_store", is_sandbox: false, purchase_date: now.toISOString(), expires_date: expiry,
            } },
        }, [monthlyPlan(planId, "paid-monthly")], now);
        for (const facts of [polar, revenueCat]) {
            expect(facts.plan?.planId).toBe(planId);
            expect(facts.supporter).toMatchObject({
                earned: true, revoked: false, recurringActive: true,
            });
        }
    });

    it("keeps yearly Plus through its paid term with the offer removed", () => {
        const yearly = {
            id: "sub-yearly-plus", status: "active", recurring_interval: "year", recurring_interval_count: 1,
            product_id: "plus-yearly", current_period_end: expiry, cancel_at_period_end: true,
            product: { metadata: { happier_kind: "plus", happier_interval: "year" } },
        };
        const monthly = monthlyPlan("plus", "plus-monthly");
        const mapped = {
            ...monthly, prices: [...monthly.prices,
                { interval: "year" as const, amountMinor: 6900, currency: "usd", polarProductId: yearly.product_id }],
        };
        for (const plan of [mapped, monthly]) {
            const facts = deriveBillingFacts({ plans: [plan], orders: [], subscriptions: [yearly] });
            expect(facts.plan).toMatchObject({ planId: "plus", source: "polar", endsAt: new Date(expiry), renews: false, interval: "year" });
            expect(facts.subscriberTerms).toEqual([{ planId: "plus", endsAt: new Date(expiry) }]);
            expect(facts.supporter).toMatchObject({ earned: true, recurringActive: true });
        }
        for (const subscription of [
            { ...yearly, recurring_interval_count: 2 },
            { ...yearly, recurring_interval: "quarter" },
            { ...yearly, product: { metadata: { happier_kind: "pro", happier_interval: "year" } } },
            { ...yearly, product: undefined },
        ]) {
            expect(deriveBillingFacts({ plans: [monthly], orders: [], subscriptions: [subscription] }).plan).toBeNull();
        }
    });

    it("blocks unsupported intervals on Polar and keeps RevenueCat monthly-only", () => {
        expect(deriveBillingFacts({
            plans, orders: [], subscriptions: [{
                id: "sub-yearly", status: "active", recurring_interval: "year",
                current_period_end: expiry, product: { metadata: { happier_kind: "pro" } },
            }],
        }).plan).toBeNull();
        expect(deriveBillingFacts({
            plans, orders: [], subscriptions: [{
                id: "sub-missing-interval", status: "active", recurring_interval: null,
                current_period_end: expiry, product: { metadata: { happier_kind: "pro" } },
            }],
        }).plan).toBeNull();
        expect(deriveBillingFacts({
            plans, orders: [], subscriptions: [{
                id: "sub-meta-month-null-interval", status: "active", recurring_interval: null,
                current_period_end: expiry, product: { metadata: { happier_kind: "pro", happier_interval: "month" } },
            }],
        }).plan).toBeNull();
        expect(deriveRevenueCatFacts({
            entitlements: { pro: { product_identifier: "dev.happier.app.pro.yearly" } },
            non_subscriptions: {},
            subscriptions: {
                "dev.happier.app.pro.yearly": {
                    store: "app_store", is_sandbox: false,
                    purchase_date: "2026-11-03T20:00:00Z", expires_date: expiry,
                },
            },
        }, plans, now).plan).toBeNull();
    });

    it.each([3, 12])("does not grant a plan or recurring Supporter access for a %i-month Polar subscription", count => {
        const facts = deriveBillingFacts({
            plans, orders: [], subscriptions: [{
                id: "multimonth", status: "active", recurring_interval: "month", recurring_interval_count: count,
                current_period_end: expiry, product: { metadata: { happier_kind: "pro" } },
            }],
        });
        expect(facts.plan).toBeNull();
        expect(facts.subscriberTerms).toEqual([]);
        expect(facts.supporter).toMatchObject({ earned: false, recurringActive: false });
    });

    it.each(["pro:quarterly", "pro:monthly-3", "pro:monthly-12", "pro:weekly"])(
        "does not grant a plan or recurring Supporter access for RevenueCat SKU %s", productId => {
            const facts = deriveRevenueCatFacts({
                entitlements: { pro: { product_identifier: productId } },
                subscriptions: { [productId]: {
                    store: "play_store", is_sandbox: false, purchase_date: now.toISOString(), expires_date: expiry,
                } },
                non_subscriptions: {},
            }, [monthlyPlan("pro", "pro:monthly")], now);
            expect(facts.plan).toBeNull();
            expect(facts.subscriberTerms).toEqual([]);
            expect(facts.supporter).toMatchObject({ earned: false, recurringActive: false });
        },
    );
});
