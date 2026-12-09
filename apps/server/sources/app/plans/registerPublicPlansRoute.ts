import { AccountLimitsV1Schema, PlanDefinitionV1Schema, PlanPriceV1Schema } from '@happier-dev/protocol/plans/accountPlanV1';
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { z } from 'zod/mini';
import type { Fastify } from '@/app/api/types';
import { isServerFeatureEnabledForRequest } from '@/app/features/catalog/serverFeatureGate';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { resolveLimitTable } from './accountLimits';
import { isVoicePackCheckoutReady, readVoicePacksConfig } from '@/app/voice/voicePacksConfig';
import { readPolarConfig } from '@/app/billing/polarClient';
import { readBackupVaultCheckoutCatalog } from './backupVaultConfig';

const PublicPackOfferSchema = z.object({
    amountMinor: z.number(), interval: z.string(), currency: z.string(), unitsPerPack: z.number(),
});

const PublicPlansResponseSchema = z.object({
    v: z.literal(1),
    baseLimits: AccountLimitsV1Schema,
    graceDays: z.number(),
    plans: z.array(PlanDefinitionV1Schema),
    teams: z.nullable(z.object({
        freeSeats: z.number(), limitsFromPlanId: z.string(),
        hostedAnalyticsEventsPerMonthPooled: z.optional(z.number()),
        seatPrices: z.array(PlanPriceV1Schema),
    })),
    addOns: z.nullable(z.object({
        extraManagedServer: z.nullable(PublicPackOfferSchema),
        extraServerMonitors: z.nullable(PublicPackOfferSchema),
        voicePack: z.nullable(z.object({ minutes: z.number(), amountMinor: z.number(), currency: z.string() })),
        backupVault: z.array(z.object({ storageGb: z.number(), amountMinor: z.number(), interval: z.string(), currency: z.string() })),
    })),
});

/** Public Cloud price catalog with the Home's current limits; never reads an Account. */
export function registerPublicPlansRoute(app: Fastify): void {
    app.get('/v1/plans', {
        schema: { response: { 200: PublicPlansResponseSchema, 404: z.object({ error: z.literal('not_found') }) } },
    }, async (request, reply) => {
        const env = await readRequestHomeEnv(request);
        if (!isServerFeatureEnabledForRequest('plans', env)) return reply.code(404).send({ error: 'not_found' });
        const limits = resolveLimitTable(env);
        if (!limits.ok) return reply.code(404).send({ error: 'not_found' });
        const catalog = HAPPIER_CLOUD_PLANS_CATALOG_V1.config;
        const plans = [...limits.plans.values()].map(configured => {
            const catalogPlan = catalog.plans.find(plan => plan.id === configured.id);
            return { id: configured.id, name: configured.name, limits: configured.limits,
                prices: catalogPlan?.prices.map(({ interval, amountMinor, currency }) => ({ interval, amountMinor, currency })) ?? [] };
        });
        const teams = limits.config?.teams && catalog.teams ? {
            freeSeats: limits.config.teams.freeSeats,
            limitsFromPlanId: limits.config.teams.limitsFromPlanId,
            hostedAnalyticsEventsPerMonthPooled: limits.config.teams.hostedAnalyticsEventsPerMonthPooled,
            seatPrices: catalog.teams.seatPrices.map(({ interval, amountMinor, currency }) => ({ interval, amountMinor, currency })),
        } : null;
        const voiceConfig = readVoicePacksConfig(env);
        const vaultConfig = readBackupVaultCheckoutCatalog(env);
        const catalogAddOns = HAPPIER_CLOUD_PLANS_CATALOG_V1.addOns;
        const polar = readPolarConfig(env);
        const voicePack = voiceConfig.ok && isVoicePackCheckoutReady(env) && voiceConfig.config?.packs.some(pack =>
            pack.minutes === catalogAddOns.voicePack.minutes && pack.amountMinor === catalogAddOns.voicePack.amountMinor
            && pack.currency === catalogAddOns.voicePack.currency)
            ? catalogAddOns.voicePack : null;
        const backupVault = vaultConfig.ok ? catalogAddOns.backupVault.filter(offer => vaultConfig.config?.tiers.some(tier =>
            tier.storageBytes === offer.storageGb * 1_000_000_000 && tier.amountMinor === offer.amountMinor
            && tier.currency === offer.currency)) : [];
        const extraManagedServer = limits.config?.alwaysOn ? catalogAddOns.extraManagedServer : null;
        const extraServerMonitors = polar?.webhookSecret
            && limits.config?.alwaysOn?.serverMonitors.amountMinor === catalogAddOns.extraServerMonitors.amountMinor
            ? catalogAddOns.extraServerMonitors : null;
        const addOns = extraManagedServer || extraServerMonitors || voicePack || backupVault.length > 0
            ? { extraManagedServer, extraServerMonitors, voicePack, backupVault } : null;
        reply.header('Cache-Control', 'public, max-age=3600, stale-while-revalidate=3600');
        return reply.send({ v: 1, baseLimits: limits.base, graceDays: limits.graceDays, plans, teams, addOns });
    });
}
