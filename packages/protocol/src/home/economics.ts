import { z } from 'zod/mini';

const cents = z.number().check(z.int());

export const HomeEconomicsPeriodInputV1Schema = z.strictObject({
    fromDay: z.iso.date(),
    toDay: z.iso.date(),
    accountId: z.optional(z.string().check(z.minLength(1))),
});

export const HomeEconomicsPeriodV1Schema = z.strictObject({
    revenue: z.array(z.strictObject({
        accountId: z.nullable(z.string()), currency: z.string(), grossCents: cents,
        feeCents: cents, netCents: cents, feeEstimated: z.boolean(),
    })),
    costs: z.array(z.strictObject({
        accountId: z.nullable(z.string()), voiceCents: cents, analyticsCents: cents,
        growthCents: cents, alwaysOnCents: cents, sandboxCents: cents, storageCents: cents,
        relayCents: cents, resetsEstimatedCents: cents, totalCents: cents,
        measuredMask: z.number().check(z.int(), z.minimum(0)),
    })),
    fixedCosts: z.array(z.strictObject({
        monthKey: z.string(), category: z.string(), amountCents: cents, currency: z.string(),
    })),
});

export type HomeEconomicsPeriodInputV1 = z.infer<typeof HomeEconomicsPeriodInputV1Schema>;
export type HomeEconomicsPeriodV1 = z.infer<typeof HomeEconomicsPeriodV1Schema>;
