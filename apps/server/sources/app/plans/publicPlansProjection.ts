import { AccountLimitsV1Schema, PlanDefinitionV1Schema, PlanPriceV1Schema } from '@happier-dev/protocol/plans/accountPlanV1';
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { z } from 'zod/mini';

import type { readSubscriberOffersInTx } from '@/app/billing/subscriberIntake';
import { readPolarConfig } from '@/app/billing/polarClient';
import { isVoicePackCheckoutReady, readVoicePacksConfig } from '@/app/voice/voicePacksConfig';
import type { resolveLimitTable } from './accountLimits';
import { readBackupVaultCheckoutCatalog } from './backupVaultConfig';
import { readAlwaysOnMonthlyOffer } from './plansConfig';
import { selectTeamSeatPrice } from './teamSeatPrice';

const PublicPackOfferSchema = z.object({
    amountMinor: z.number(), interval: z.string(), currency: z.string(), unitsPerPack: z.number(),
});

export const PublicPlansResponseSchema = z.object({
    v: z.literal(1),
    baseLimits: AccountLimitsV1Schema,
    graceDays: z.number(),
    plans: z.array(PlanDefinitionV1Schema),
    teams: z.nullable(z.object({
        freeSeats: z.number(), limitsFromPlanId: z.string(),
        limits: AccountLimitsV1Schema,
        hostedAnalyticsEventsPerMonthPooled: z.optional(z.number()),
        seatPrices: z.array(PlanPriceV1Schema),
        full: z.optional(z.boolean()),
    })),
    addOns: z.nullable(z.object({
        extraManagedServer: z.nullable(PublicPackOfferSchema),
        extraServerMonitors: z.nullable(PublicPackOfferSchema),
        voicePack: z.nullable(z.object({ minutes: z.number(), amountMinor: z.number(), currency: z.string() })),
        backupVault: z.array(z.object({ storageGb: z.number(), amountMinor: z.number(), interval: z.string(), currency: z.string() })),
    })),
});

/** Projects public prices and limits for the anonymous route and offline catalog snapshots. */
export function projectPublicPlansV1(
    env: NodeJS.ProcessEnv,
    limits: Extract<ReturnType<typeof resolveLimitTable>, { ok: true }>,
    availability?: Awaited<ReturnType<typeof readSubscriberOffersInTx>>,
): z.infer<typeof PublicPlansResponseSchema> {
    const monthlyPrices = (prices: readonly { interval: string; amountMinor: number; currency: string }[]) => prices
        .filter(({ interval }) => interval === 'month')
        .map(({ amountMinor, currency }) => ({ interval: 'month' as const, amountMinor, currency }));
    const plans = [...limits.plans.values()].map(({ id, name, limits: planLimits, prices }) =>
        ({ id, name, limits: planLimits, prices: monthlyPrices(prices), full: availability?.account(id) }));
    const teamConfig = limits.config?.teams;
    const teamPrice = selectTeamSeatPrice(teamConfig);
    const teams = teamConfig && limits.teamPlan ? {
        freeSeats: teamConfig.freeSeats,
        limitsFromPlanId: teamConfig.limitsFromPlanId,
        limits: limits.teamPlan.limits,
        hostedAnalyticsEventsPerMonthPooled: teamConfig.hostedAnalyticsEventsPerMonthPooled,
        seatPrices: teamPrice ? monthlyPrices([teamPrice]) : [],
        full: availability?.team,
    } : null;
    const voiceConfig = readVoicePacksConfig(env);
    const vaultConfig = readBackupVaultCheckoutCatalog(env);
    const catalogAddOns = HAPPIER_CLOUD_PLANS_CATALOG_V1.addOns;
    const polar = readPolarConfig(env);
    const voicePack = voiceConfig.ok && isVoicePackCheckoutReady(env) && voiceConfig.config?.packs.some(pack =>
        pack.minutes === catalogAddOns.voicePack.minutes && pack.amountMinor === catalogAddOns.voicePack.amountMinor
        && pack.currency === catalogAddOns.voicePack.currency)
        ? catalogAddOns.voicePack : null;
    const backupVault = vaultConfig.ok ? vaultConfig.config?.tiers.map(({ storageBytes, amountMinor, currency }) => ({
        storageGb: storageBytes / 1_000_000_000, amountMinor, currency, interval: 'month',
    })) ?? [] : [];
    const alwaysOnOffer = readAlwaysOnMonthlyOffer(limits.config);
    const extraManagedServer = alwaysOnOffer
        ? { ...catalogAddOns.extraManagedServer, amountMinor: alwaysOnOffer.addOns.managedServers.amountMinor,
            currency: alwaysOnOffer.price.currency }
        : null;
    const extraServerMonitors = polar?.webhookSecret
        && alwaysOnOffer?.addOns.serverMonitors.amountMinor === catalogAddOns.extraServerMonitors.amountMinor
        ? { ...catalogAddOns.extraServerMonitors, currency: alwaysOnOffer.price.currency } : null;
    const addOns = extraManagedServer || extraServerMonitors || voicePack || backupVault.length > 0
        ? { extraManagedServer, extraServerMonitors, voicePack, backupVault } : null;
    return { v: 1, baseLimits: limits.base, graceDays: limits.graceDays, plans, teams, addOns };
}
