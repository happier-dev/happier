import { readPolarConfig } from "@/app/billing/polarClient";
import { resolveLimitTable } from "@/app/plans/accountLimits";
import { hasPaidPlanOffer } from "@/app/plans/plansConfig";

import { readPlansFeatureEnv } from "./catalog/readFeatureEnv";
import type { FeaturesPayloadDelta } from "./types";

/**
 * `plans`: the operator allows it, the config is readable, and there is something to show (a plan
 * or any non-null base limit, or a Team definition). False on a default server because there is nothing to show.
 * `plans.paid`: the same, and the Home sells something (a paid plan or monthly Team seats). A Home that only
 * shows its base limits sells nothing, so it has no billing or economics to administer.
 * `supporter`: every way of backing Happier (offer, ring, credits, star ask); on unless the operator
 * turns it off.
 */
export function resolvePlansFeature(env: NodeJS.ProcessEnv): FeaturesPayloadDelta {
    const flags = readPlansFeatureEnv(env);
    const table = resolveLimitTable(env);
    const sellsPlans = table.ok && hasPaidPlanOffer(table.config, Boolean(readPolarConfig(env)?.webhookSecret));
    const hasSomethingToShow = table.ok && (table.plans.size > 0 || table.teamPlan !== null
        || Object.values(table.base).some((limit) => limit !== null));
    return {
        features: {
            plans: {
                enabled: flags.plansEnabled && hasSomethingToShow,
                paid: { enabled: flags.plansEnabled && sellsPlans },
            },
            supporter: { enabled: flags.supporterEnabled },
        },
    };
}
