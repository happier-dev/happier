import { describe, expect, it, vi } from "vitest";

import type { Tx } from "@/storage/inTx";

import { readAccountPlanInTx } from "./readAccountPlan";

describe("readAccountPlanInTx supporter number preview", () => {
    it("previews the local next number only when a billing provider is configured", async () => {
        const aggregate = vi.fn(async () => ({ _max: { number: 12 } }));
        const tx = {
            account: { findUnique: async () => ({
                plan: null, planSource: null, planEndsAt: null, planRenews: false, supporterRing: false,
            }) },
            sessionPin: { count: async () => 0 },
            supporterRecord: { findUnique: async () => null, aggregate },
            contributorRecord: { findUnique: async () => null },
        } as unknown as Tx; // Stub only database calls; plan and billing configuration logic stays real.
        const readPlan = (env: NodeJS.ProcessEnv) => readAccountPlanInTx(tx, {
            accountId: "account-1", env, bits: { plans: true, supporter: true },
        });

        const selfHosted = await readPlan({});
        expect(selfHosted?.offers?.billingReference).toBe("supporter_code");
        expect(selfHosted).not.toHaveProperty("nextSupporterNumber");
        expect(aggregate).not.toHaveBeenCalled();

        for (const env of [{ POLAR_ACCESS_TOKEN: "test-polar" }, { REVENUECAT_SECRET_KEY: "test-revenuecat" }]) {
            expect(await readPlan(env)).toMatchObject({ nextSupporterNumber: 13, offers: { billingReference: "account" } });
        }
    });
});
