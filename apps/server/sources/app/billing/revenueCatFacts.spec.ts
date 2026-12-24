import { describe, expect, it } from "vitest";

import type { RevenueCatSubscriber } from "./revenueCatClient";
import { deriveRevenueCatFacts, readSandboxSupporterRefs } from "./revenueCatFacts";

const NOW = new Date("2026-12-19T12:00:00Z");
const PURCHASED = "2026-12-19T10:00:00Z";
const EXPIRES = "2026-12-20T10:00:00Z";

function sandboxSubscriber(): RevenueCatSubscriber {
    return {
        entitlements: { plus: { product_identifier: "plus.monthly" }, supporter: { product_identifier: "supporter.once" } },
        subscriptions: {
            "plus.monthly": { purchase_date: PURCHASED, expires_date: EXPIRES, store: "app_store", is_sandbox: true },
        },
        non_subscriptions: {
            "supporter.once": [{ purchase_date: PURCHASED, store: "app_store", is_sandbox: true }],
        },
    };
}

describe("deriveRevenueCatFacts", () => {
    it("gives a sandbox purchase the plan but no Supporter grant", () => {
        const facts = deriveRevenueCatFacts(sandboxSubscriber(), ["plus"], NOW);

        expect(facts.plan).toMatchObject({ planId: "plus", source: "app_store_sandbox", renews: false });
        expect(facts.supporter.earned).toBe(false);
        expect(facts.supporter.recurringActive).toBe(false);
    });

    it("lets a named test account earn Supporter from a sandbox purchase, without changing its plan facts", () => {
        const facts = deriveRevenueCatFacts(sandboxSubscriber(), ["plus"], NOW, { sandboxEarnsSupporter: true });

        expect(facts.plan).toMatchObject({ planId: "plus", source: "app_store_sandbox", renews: false });
        expect(facts.supporter.earned).toBe(true);
        expect(facts.supporter.recurringActive).toBe(true);
        expect(facts.supporter.firstPurchaseAt).toEqual(new Date(PURCHASED));
    });

    it("reads the test accounts from a comma-separated setting and names nobody by default", () => {
        expect(readSandboxSupporterRefs({})).toEqual(new Set());
        expect(readSandboxSupporterRefs({ HAPPIER_BILLING__SANDBOX_SUPPORTER_REFS: " a1 , ,b2 " })).toEqual(new Set(["a1", "b2"]));
    });
});
