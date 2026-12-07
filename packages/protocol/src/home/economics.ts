import { z } from 'zod/mini';

const cents = z.number().check(z.int());

const periodDates = {
    fromDay: z.iso.date(),
    toDay: z.iso.date(),
};
export const HomeEconomicsOverviewInputV1Schema = z.strictObject(periodDates);
export const HomeEconomicsPeriodInputV1Schema = z.strictObject({
    ...periodDates,
    accountId: z.optional(z.string().check(z.minLength(1))),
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

export const HomeEconomicsPeriodV1Schema = z.strictObject({
    revenue: z.array(z.strictObject({ accountId: z.nullable(z.string()), ...revenueTotals })),
    costs: z.array(z.strictObject({ accountId: z.nullable(z.string()), ...costTotals })),
    fixedCosts: z.array(fixedCost),
});

export const HomeEconomicsOverviewV1Schema = z.strictObject({
    revenue: z.array(z.strictObject(revenueTotals)),
    costs: z.nullable(z.strictObject(costTotals)),
    fixedCosts: z.array(fixedCost),
});

export const HomeEconomicsCsvV1Schema = z.strictObject({ fileName: z.string(), csv: z.string() });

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

export type HomeEconomicsPeriodInputV1 = z.infer<typeof HomeEconomicsPeriodInputV1Schema>;
export type HomeEconomicsPeriodV1 = z.infer<typeof HomeEconomicsPeriodV1Schema>;
export type HomeEconomicsOverviewInputV1 = z.infer<typeof HomeEconomicsOverviewInputV1Schema>;
export type HomeEconomicsOverviewV1 = z.infer<typeof HomeEconomicsOverviewV1Schema>;
export type HomeEconomicsCsvV1 = z.infer<typeof HomeEconomicsCsvV1Schema>;
export type HomeEconomicsRateCardV1 = z.infer<typeof HomeEconomicsRateCardV1Schema>;
export type HomeEconomicsRatesV1 = z.infer<typeof HomeEconomicsRatesV1Schema>;
export type HomeEconomicsRatesApplyInputV1 = z.infer<typeof HomeEconomicsRatesApplyInputV1Schema>;
