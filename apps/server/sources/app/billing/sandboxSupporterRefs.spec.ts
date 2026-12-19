import { describe, expect, it } from "vitest";

import { deriveRevenueCatFacts, readSandboxSupporterRefs } from "./billingFacts";
import type { RevenueCatSubscriber } from "./revenueCatClient";

const NOW = new Date("2026-12-19T12:00:00Z");
const PURCHASED = "2026-12-19T10:00:00Z";

function sandboxPackBuyer(): RevenueCatSubscriber {
    return {
        entitlements: { supporter: { product_identifier: "supporter.once" } },
        subscriptions: {},
        non_subscriptions: {
            "supporter.once": [{ purchase_date: PURCHASED, store: "app_store", is_sandbox: true }],
        },
    } as RevenueCatSubscriber;
}

describe("sandbox Supporter purchases", () => {
    it("earn nothing by default", () => {
        expect(deriveRevenueCatFacts(sandboxPackBuyer(), [], NOW).supporter.earned).toBe(false);
    });

    it("earn Supporter for a named test account", () => {
        const facts = deriveRevenueCatFacts(sandboxPackBuyer(), [], NOW, { sandboxEarnsSupporter: true });

        expect(facts.supporter.earned).toBe(true);
        expect(facts.supporter.firstPurchaseAt).toEqual(new Date(PURCHASED));
        expect(facts.plan).toBeNull();
    });

    it("reads the test accounts from a comma-separated setting and names nobody by default", () => {
        expect(readSandboxSupporterRefs({})).toEqual(new Set());
        expect(readSandboxSupporterRefs({ HAPPIER_BILLING__SANDBOX_SUPPORTER_REFS: " a1 , ,b2 " })).toEqual(new Set(["a1", "b2"]));
    });
});
