import { PlansConfigV1Schema, type PlansConfigV1, type SupporterOfferV1 } from "@happier-dev/protocol";
import { z } from "zod";

import { readPlansFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { MAX_HOSTED_USAGE_BUCKET_UNITS } from "./hostedUsageBucket";

const growthLimit = z.number().int().min(0).max(MAX_HOSTED_USAGE_BUCKET_UNITS);
const hostedGrowthLimitsSchema = z.record(z.string(), z.strictObject({
    growth_crawl_pages: growthLimit.optional(),
    growth_gsc_syncs: growthLimit.optional(),
    growth_social_jobs: growthLimit.optional(),
}));

export type HostedGrowthMetric = keyof z.infer<typeof hostedGrowthLimitsSchema>[string];

/** Server-only Growth allocations keyed by the plan IDs in the billing catalog. */
export function readHostedGrowthPlanLimits(env: NodeJS.ProcessEnv, planId: string | null) {
    const raw = env.HAPPIER_PLANS__GROWTH_LIMITS;
    if (!raw) return { ok: true, limits: undefined } as const;
    let value: unknown;
    try {
        value = JSON.parse(raw);
    } catch {
        return { ok: false, error: 'plan_config_unavailable' } as const;
    }
    const parsed = hostedGrowthLimitsSchema.safeParse(value);
    if (!parsed.success) return { ok: false, error: 'plan_config_unavailable' } as const;
    return { ok: true, limits: planId && Object.hasOwn(parsed.data, planId) ? parsed.data[planId] : undefined } as const;
}

export type PlansConfigRead =
    | Readonly<{ ok: true; config: PlansConfigV1 | null }>
    | Readonly<{ ok: false; error: string }>;

export const DEFAULT_SUPPORTER_PORTAL_URL = "https://polar.sh/happier/portal";

/** Plan identity and monthly price come from the same operator catalog as checkout. */
export function readAlwaysOnMonthlyOffer(config: PlansConfigV1 | null) {
    const addOns = config?.alwaysOn;
    if (!addOns) return null;
    const plan = config?.plans.find(({ id }) => id === addOns.planId);
    const price = plan?.prices.find(({ interval }) => interval === "month");
    return plan && price ? { plan, price, addOns } : null;
}

/**
 * Public Supporter offer used when the operator has not configured one, so a plain self-hosted
 * server can still show Supporter (with the `supporter` bit on). These are public values, not a
 * limit. Amounts are minor units (USD cents).
 */
export function defaultSupporterOffer(withCheckout: boolean): SupporterOfferV1 {
    return {
        suggestedMonthlyMinor: 500,
        minimumMinor: 300,
        currency: "usd",
        presets: { monthly: [300, 500, 1000, 2500], once: [1000, 2500, 5000, 10000] },
        checkoutUrls: withCheckout ? {
            monthly: "https://buy.polar.sh/polar_cl_TOkujpwuMQtulowET1d9Qkg7IxKtghB3mArhW1JjzUJ",
            once: "https://buy.polar.sh/polar_cl_b0CXA76oFRP5D9PGYKY840NDvq16RTIKG6Cji0UZRdx",
        } : { monthly: null, once: null },
    };
}

/**
 * The only reader of `HAPPIER_PLANS__CONFIG`.
 *
 * Unset is a valid "nothing to offer" server. Set but malformed is an error the callers surface:
 * the retention rules stop and the `plans` bit turns off, so an operator typo can never put paying
 * people on the deletion clock.
 */
export function readPlansConfig(env: NodeJS.ProcessEnv): PlansConfigRead {
    const raw = readPlansFeatureEnv(env).plansConfigRaw;
    if (raw === null) return { ok: true, config: null };
    let json: unknown;
    try {
        json = JSON.parse(raw);
    } catch {
        return { ok: false, error: "HAPPIER_PLANS__CONFIG is not valid JSON" };
    }
    const parsed = PlansConfigV1Schema.safeParse(json);
    if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const where = issue?.path.length ? issue.path.join(".") : "(root)";
        return { ok: false, error: `HAPPIER_PLANS__CONFIG is invalid at ${where}: ${issue?.message ?? "unknown"}` };
    }
    return { ok: true, config: parsed.data };
}
