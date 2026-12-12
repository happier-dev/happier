import {
    AccountLimitsV1Schema,
    hasPaidPlanPrices,
    PlanSubscriberCapV1Schema,
    PlansConfigV1Schema,
    type PlansConfigV1,
    type SupporterOfferV1,
} from "@happier-dev/protocol/plans/accountPlanV1";
import { z } from "zod/mini";
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from "@happier-dev/protocol/plans/happierCloudPlansCatalog";

import { readPlansFeatureEnv } from "@/app/features/catalog/readFeatureEnv";

import { readCloudProviderProducts, type CloudProviderProductsFailure } from "./cloudProviderProducts";

export type PlansConfigRead =
    | Readonly<{ ok: true; config: PlansConfigV1 | null }>
    | CloudProviderProductsFailure
    | Readonly<{ ok: false; error: string }>;

export type PlansOverrideValues = Readonly<{
    graceDays?: number;
    plans?: Readonly<Record<string, Readonly<Record<string, number | null>>>>;
    subscriberCaps?: SubscriberCaps;
}>;
const SubscriberCapsSchema = z.strictObject({
    plans: z.optional(z.record(z.string(), PlanSubscriberCapV1Schema)),
    team: z.optional(PlanSubscriberCapV1Schema),
});
type SubscriberCaps = z.infer<typeof SubscriberCapsSchema>;

export type PlansOverrideDocument = Readonly<{
    v: 1;
    active: PlansOverrideValues;
    scheduled?: Readonly<{ effectiveAt: string; values: PlansOverrideValues }>;
}>;

const hasOwn = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);
const isRecord = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
const onlyKeys = (value: Record<string, unknown>, keys: ReadonlySet<string>) =>
    Object.keys(value).every(key => keys.has(key));

export function applyPlansOverrideValues(
    base: PlansConfigV1, values: PlansOverrideValues,
): PlansConfigV1 {
    const { subscriberCaps } = values;
    const planCaps = subscriberCaps?.plans;
    return { ...base,
        graceDays: values.graceDays ?? base.graceDays,
        plans: base.plans.map(plan => ({ ...plan,
            limits: { ...plan.limits, ...values.plans?.[plan.id] },
            ...(planCaps && hasOwn(planCaps, plan.id) && { maxActiveSubscribers: planCaps[plan.id] }),
        })),
        teams: base.teams && subscriberCaps?.team !== undefined
            ? { ...base.teams, maxActiveSubscribers: subscriberCaps.team } : base.teams,
    };
}

/** Closed input boundary for the persisted sparse editor document. */
export function parsePlansOverrideDocument(raw: string, base: PlansConfigV1): PlansOverrideDocument | null {
    let value: unknown;
    try { value = JSON.parse(raw); } catch { return null; }
    if (!isRecord(value) || value.v !== 1 || !onlyKeys(value, new Set(['v', 'active', 'scheduled', 'subscriberCaps']))) return null;
    const planIds = new Set(base.plans.map(plan => plan.id));
    const readCaps = (candidate: unknown): SubscriberCaps | null => {
        const parsed = SubscriberCapsSchema.safeParse(candidate);
        if (!parsed.success || Object.keys(parsed.data.plans ?? {}).some(id => !planIds.has(id))
            || (parsed.data.team !== undefined && base.teams === null)) return null;
        return parsed.data;
    };
    // Older deployments set a single intake policy for both snapshots. Normalize it at read time.
    const legacyCaps = hasOwn(value, 'subscriberCaps') ? readCaps(value.subscriberCaps) : undefined;
    if (legacyCaps === null) return null;
    const limitKeys = new Set(Object.keys(AccountLimitsV1Schema.shape).filter(key => key !== 'managedServers' && key !== 'serverMonitors'));
    const readValues = (candidate: unknown): PlansOverrideValues | null => {
        if (!isRecord(candidate) || !onlyKeys(candidate, new Set(['graceDays', 'plans', 'subscriberCaps']))) return null;
        const { graceDays, plans } = candidate;
        if (graceDays !== undefined && (typeof graceDays !== 'number' || !Number.isInteger(graceDays) || graceDays < 0)) return null;
        if (plans !== undefined && (!isRecord(plans) || !Object.entries(plans).every(([planId, fields]) =>
            planIds.has(planId) && isRecord(fields) && onlyKeys(fields, limitKeys)
            && Object.values(fields).every(field => field === null || typeof field === 'number' && Number.isInteger(field) && field >= 0)))) return null;
        const configuredCaps = hasOwn(candidate, 'subscriberCaps') ? readCaps(candidate.subscriberCaps) : undefined;
        if (configuredCaps === null || (configuredCaps && legacyCaps)) return null;
        const subscriberCaps = configuredCaps ?? legacyCaps;
        return { ...(graceDays !== undefined && { graceDays }),
            ...(plans !== undefined && { plans: plans as PlansOverrideValues['plans'] }), ...(subscriberCaps && { subscriberCaps }) };
    };
    const active = readValues(value.active);
    if (!active || !PlansConfigV1Schema.safeParse(applyPlansOverrideValues(base, active)).success) return null;
    let scheduled: PlansOverrideDocument['scheduled'];
    if (hasOwn(value, 'scheduled')) {
        const entry = value.scheduled;
        if (!isRecord(entry) || !onlyKeys(entry, new Set(['effectiveAt', 'values']))
            || typeof entry.effectiveAt !== 'string' || !Number.isFinite(Date.parse(entry.effectiveAt))
            || new Date(entry.effectiveAt).toISOString() !== entry.effectiveAt) return null;
        const values = readValues(entry.values);
        if (!values || !PlansConfigV1Schema.safeParse(applyPlansOverrideValues(base, values)).success) return null;
        scheduled = { effectiveAt: entry.effectiveAt, values };
    }
    return { v: 1, active, ...(scheduled && { scheduled }) };
}

export const DEFAULT_SUPPORTER_PORTAL_URL = "https://polar.sh/happier/portal";

export function hasPaidPlanOffer(config: PlansConfigV1 | null): boolean {
    return config !== null && (config.teams !== null
        || config.plans.some((plan) => hasPaidPlanPrices(plan.prices)));
}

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
export function defaultSupporterOffer(withCheckout = false): SupporterOfferV1 {
    return {
        suggestedMonthlyMinor: 500,
        minimumMinor: 300,
        currency: "usd",
        presets: { monthly: [300, 500, 1000, 2500], once: [1000, 2500, 5000, 10000] },
        checkoutUrls: withCheckout ? {
            monthly: "https://buy.polar.sh/polar_cl_TOkujpwuMQtulowET1d9Qkg7IxKtghB3mArhW1JjzUJ",
            once: "https://buy.polar.sh/polar_cl_b0CXA76oFRP5D9PGYKY840NDvq16RTIKG6Cji0UZRdx",
        } : { monthly: null, once: null },
        ...(withCheckout ? { storeOfferingId: "supporter_once" } : {}),
    };
}

function isCloudCatalogValue(value: string | null): boolean {
    return value?.trim() === "cloud";
}

export function isCloudPlansCatalog(env: NodeJS.ProcessEnv): boolean {
    return isCloudCatalogValue(readPlansFeatureEnv(env).plansConfigRaw);
}

/**
 * The only reader of `HAPPIER_PLANS__CONFIG`.
 *
 * Unset is a valid "nothing to offer" server. Set but malformed is an error the callers surface:
 * the retention rules stop and the `plans` bit turns off, so an operator typo can never put paying
 * people on the deletion clock.
 */
export function readPlansBaselineConfig(env: NodeJS.ProcessEnv): PlansConfigRead {
    const raw = readPlansFeatureEnv(env).plansConfigRaw;
    if (raw === null) return { ok: true, config: null };
    let base: PlansConfigV1;
    if (isCloudCatalogValue(raw)) base = HAPPIER_CLOUD_PLANS_CONFIG_V1;
    else {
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
    const bound = readCloudProviderProducts(env);
    return bound.ok ? { ok: true, config: bound.config ?? base } : bound;
}

export function readPlansConfig(env: NodeJS.ProcessEnv, now: Date = new Date()): PlansConfigRead {
    const baseline = readPlansBaselineConfig(env);
    if (!baseline.ok || !baseline.config) return baseline;
    const plansOverridesRaw = readPlansFeatureEnv(env).plansOverridesRaw;
    if (plansOverridesRaw === null) return baseline;
    const overrides = parsePlansOverrideDocument(plansOverridesRaw, baseline.config);
    if (!overrides) return { ok: false, error: 'HAPPIER_PLANS__OVERRIDES is invalid' };
    const values = overrides.scheduled && Date.parse(overrides.scheduled.effectiveAt) <= now.getTime()
        ? overrides.scheduled.values : overrides.active;
    return { ok: true, config: applyPlansOverrideValues(baseline.config, values) };
}
