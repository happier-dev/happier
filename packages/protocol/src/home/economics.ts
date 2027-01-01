import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { AccountDisplayProfileV1Schema } from '../account/accountDisplayProfileV1.js';

const cents = z.number().check(z.int());
const count = z.number().check(z.int(), z.minimum(0));

export const measuredVoice = 1;
export const measuredArtifactBytes = 2;
export const measuredVaultBytes = 4;
export const measuredStorageCost = 8;
const measuredStorageComponents = measuredArtifactBytes | measuredVaultBytes;
const completeCostMeasurementMask = measuredVoice | measuredStorageCost;

/** Earlier snapshots prove aggregate storage only when both byte measurements are present. */
export function normalizeCostMeasurementMask(mask: number): number {
    return (mask & measuredStorageComponents) === measuredStorageComponents ? mask | measuredStorageCost : mask;
}

export function hasCompleteCostMeasurement(mask: number): boolean {
    return (normalizeCostMeasurementMask(mask) & completeCostMeasurementMask) === completeCostMeasurementMask;
}

const periodDates = {
    fromDay: z.iso.date(),
    toDay: z.iso.date(),
};
export const HomeEconomicsOverviewInputV1Schema = z.strictObject(periodDates);
export const HomeEconomicsPeriodInputV1Schema = z.strictObject({
    ...periodDates,
    accountId: z.optional(z.string().check(z.minLength(1))),
    voiceConversationId: z.optional(z.string().check(z.minLength(1))),
});

const revenueTotals = {
    currency: z.string(), grossCents: cents,
    feeCents: cents, netCents: cents, feeEstimated: z.boolean(),
};
const costTotals = {
    voiceCents: cents, analyticsCents: cents,
    growthCents: cents, alwaysOnCents: cents, sandboxCents: cents, storageCents: cents,
    relayCents: cents, resetsEstimatedCents: cents, totalCents: cents,
    measuredMask: z.number().check(z.int(), z.minimum(0)),
};
const fixedCost = z.strictObject({ monthKey: z.string(), category: z.string(), amountCents: cents, currency: z.string() });

const periodStatus = z.optional(z.strictObject({ open: z.boolean(), pendingRevenue: z.boolean() }));

export const HomeEconomicsPeriodV1Schema = z.strictObject({
    periodStatus,
    voiceConversation: z.optional(z.nullable(z.strictObject({ modelRequestCount: z.nullable(count) }))),
    revenue: z.array(z.strictObject({ accountId: z.nullable(z.string()), ...revenueTotals })),
    costs: z.array(z.strictObject({ accountId: z.nullable(z.string()), ...costTotals })),
    fixedCosts: z.array(fixedCost),
});
export const HomeEconomicsPeriodV1AnswerSchema: typeof HomeEconomicsPeriodV1Schema =
  createAnswerReadSchema(HomeEconomicsPeriodV1Schema);

export const HomeEconomicsOverviewV1Schema = z.strictObject({
    periodStatus,
    revenue: z.array(z.strictObject(revenueTotals)),
    costs: z.nullable(z.strictObject(costTotals)),
    fixedCosts: z.array(fixedCost),
    accountsWithPositiveRevenue: z.optional(count),
});
export const HomeEconomicsOverviewV1AnswerSchema: typeof HomeEconomicsOverviewV1Schema =
  createAnswerReadSchema(HomeEconomicsOverviewV1Schema);

export const HomeEconomicsAnalysisInputV1Schema = z.strictObject({
    ...periodDates,
    view: z.enum(['overview', 'byPlan', 'cohorts', 'accounts', 'alerts']),
});

const economicsGroupFields = {
    key: z.nullable(z.string()),
    observedAccounts: count,
    accountsWithPositiveRevenue: count,
    revenue: z.array(z.strictObject(revenueTotals)),
    recordedCostCents: z.nullable(cents),
    costsPartial: z.boolean(),
};
const byPlanGroup = z.strictObject({
    ...economicsGroupFields,
    attribution: z.optional(z.enum(['paymentPlan', 'currentPlan', 'addOn'])),
});
const month = z.string().check(z.regex(/^\d{4}-(0[1-9]|1[0-2])$/));
/** Payers per month from the first recorded one, `recordedSince`. A Team is one payer. Changing plans is neither a start nor an end. */
const subscriptionMonths = z.strictObject({
    recordedSince: z.nullable(month),
    months: z.array(z.strictObject({
        month,
        plans: z.array(z.strictObject({
            subject: z.enum(['account', 'team']), planId: z.string(), started: count, ended: count,
            /** At the end of the month, or now while it is open. */
            paying: count,
        })),
    })),
});
const cohortGroup = z.strictObject({
    ...economicsGroupFields,
    signupAccounts: z.optional(count),
    convertedAccounts: z.optional(count),
    churnedAccounts: z.optional(z.nullable(count)),
});
const rankedAccount = z.strictObject({
    accountId: z.string(),
    profile: z.optional(AccountDisplayProfileV1Schema),
    costCents: cents,
    netRevenueCents: cents,
    paying: z.optional(z.boolean()),
    lossCents: cents,
    feeEstimated: z.boolean(),
    measuredMask: costTotals.measuredMask,
});

const incomparableAccount = z.strictObject({
    accountId: z.string(),
    profile: z.optional(AccountDisplayProfileV1Schema),
    paying: z.boolean(),
    reason: z.enum(['missing_costs', 'non_usd_revenue']),
});

/** Observed period facts. Costs and comparable Account losses are denominated in USD. */
export const HomeEconomicsAnalysisV1Schema = z.discriminatedUnion('view', [
    z.strictObject({ view: z.literal('overview'), accountsWithPositiveRevenue: count }),
    z.strictObject({ view: z.literal('byPlan'), groups: z.array(byPlanGroup), subscriptions: z.optional(subscriptionMonths) }),
    z.strictObject({ view: z.literal('cohorts'), groups: z.array(cohortGroup) }),
    z.strictObject({ view: z.literal('accounts'), accounts: z.array(rankedAccount), incomparableAccounts: count,
        incomparable: z.optional(z.array(incomparableAccount)) }),
    z.strictObject({ view: z.literal('alerts'), accountsAboveRevenue: count, payingAccountsAboveRevenue: count,
        incomparableAccounts: count, accountsWithPartialCosts: count, feesEstimated: z.boolean() }),
]);
export const HomeEconomicsAnalysisV1AnswerSchema: typeof HomeEconomicsAnalysisV1Schema =
  createAnswerReadSchema(HomeEconomicsAnalysisV1Schema);

export type HomeEconomicsAnalysisInputV1 = z.infer<typeof HomeEconomicsAnalysisInputV1Schema>;
export type HomeEconomicsAnalysisV1 = z.infer<typeof HomeEconomicsAnalysisV1Schema>;

export const HomeEconomicsCsvInputV1Schema = z.strictObject({
    ...periodDates,
    view: z.optional(z.enum(['byPlan', 'cohorts'])),
});
export type HomeEconomicsCsvInputV1 = z.infer<typeof HomeEconomicsCsvInputV1Schema>;

export const HomeEconomicsCsvV1Schema = z.strictObject({ fileName: z.string(), csv: z.string() });
export const HomeEconomicsCsvV1AnswerSchema: typeof HomeEconomicsCsvV1Schema =
  createAnswerReadSchema(HomeEconomicsCsvV1Schema);

// OperatorFixedCostEntry uses provider String and Int columns.
const costText = z.string().check(z.trim(), z.minLength(1), z.maxLength(191));
const fixedCostEntry = z.strictObject({
    id: costText,
    monthKey: month,
    category: costText,
    amountCents: z.int32().check(z.minimum(0)),
    currency: z.string().check(z.regex(/^[a-z]{3}$/)),
});
export const HomeEconomicsFixedCostsReadInputV1Schema = z.strictObject({ monthKey: month });
export const HomeEconomicsFixedCostsV1Schema = z.strictObject({ entries: z.array(fixedCostEntry) });
export const HomeEconomicsFixedCostsV1AnswerSchema: typeof HomeEconomicsFixedCostsV1Schema =
  createAnswerReadSchema(HomeEconomicsFixedCostsV1Schema);
export const HomeEconomicsFixedCostsApplyInputV1Schema = z.discriminatedUnion('operation', [
    z.strictObject({ operation: z.literal('set'), entry: fixedCostEntry }),
    z.strictObject({ operation: z.literal('remove'), id: costText }),
]);
export const HomeEconomicsFixedCostsApplyResultV1Schema = z.strictObject({ changed: z.boolean() });

const rate = z.number().check(z.minimum(0));
const rateVersion = z.number().check(z.int(), z.minimum(1));
export const HomeEconomicsRateCardV1Schema = z.strictObject({
    v: z.literal(1),
    voice: z.strictObject({
        inputPerMillionTokens: rate,
        cachedInputPerMillionTokens: rate,
        outputPerMillionTokens: rate,
        sttPerMinute: rate,
        ttsPerMillionCharacters: rate,
    }),
    storageUsdPerGiBMonth: rate,
});
export const HomeEconomicsRatesReadInputV1Schema = z.strictObject({});
export const HomeEconomicsRatesApplyInputV1Schema = z.strictObject({
    expectedVersion: z.nullable(rateVersion), rates: HomeEconomicsRateCardV1Schema,
});
export const HomeEconomicsRatesV1Schema = z.strictObject({
    versions: z.array(z.strictObject({ version: rateVersion, effectiveAt: z.iso.datetime(), rates: HomeEconomicsRateCardV1Schema })),
});
export const HomeEconomicsRatesV1AnswerSchema: typeof HomeEconomicsRatesV1Schema =
  createAnswerReadSchema(HomeEconomicsRatesV1Schema);

export type HomeEconomicsPeriodInputV1 = z.infer<typeof HomeEconomicsPeriodInputV1Schema>;
export type HomeEconomicsPeriodV1 = z.infer<typeof HomeEconomicsPeriodV1Schema>;
export type HomeEconomicsOverviewInputV1 = z.infer<typeof HomeEconomicsOverviewInputV1Schema>;
export type HomeEconomicsOverviewV1 = z.infer<typeof HomeEconomicsOverviewV1Schema>;
export type HomeEconomicsCsvV1 = z.infer<typeof HomeEconomicsCsvV1Schema>;
export type HomeEconomicsRateCardV1 = z.infer<typeof HomeEconomicsRateCardV1Schema>;
export type HomeEconomicsRatesV1 = z.infer<typeof HomeEconomicsRatesV1Schema>;
export type HomeEconomicsRatesApplyInputV1 = z.infer<typeof HomeEconomicsRatesApplyInputV1Schema>;
export type HomeEconomicsFixedCostsApplyInputV1 = z.infer<typeof HomeEconomicsFixedCostsApplyInputV1Schema>;
