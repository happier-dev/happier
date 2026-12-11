import { AccountLimitsV1Schema, PlanDefinitionV1Schema, PlanPriceV1Schema } from '@happier-dev/protocol/plans/accountPlanV1';
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { z } from 'zod/mini';
import { readSubscriberOffersInTx } from "@/app/billing/subscriberIntake";
import { inReadSnapshot } from "@/storage/inTx";
import type { Fastify } from '@/app/api/types';
import { httpEntityTagOnSend } from '@/app/api/utils/httpEntityTagOnSend';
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

/** The Home's published prices and current limits for anonymous callers. */
export function registerPublicPlansRoute(app: Fastify): void {
    app.get('/v1/plans', {
        onSend: httpEntityTagOnSend,
        schema: {
            querystring: z.object({ availability: z.optional(z.literal('true')) }),
            response: { 200: PublicPlansResponseSchema, 304: z.undefined(), 404: z.object({ error: z.literal('not_found') }) },
        },
    }, async (request, reply) => {
        const env = await readRequestHomeEnv(request);
        if (!isServerFeatureEnabledForRequest('plans', env)) return reply.code(404).send({ error: 'not_found' });
        const limits = resolveLimitTable(env);
        if (!limits.ok) return reply.code(404).send({ error: 'not_found' });
        const includeAvailability = request.query.availability === 'true';
        const availability = includeAvailability
            ? await inReadSnapshot(tx => readSubscriberOffersInTx(tx, limits.config, new Date()), { singleStatementRead: true })
            : undefined;
        const monthlyPrices = (prices: readonly { interval: string; amountMinor: number; currency: string }[]) => prices
            .filter(({ interval }) => interval === 'month')
            .map(({ amountMinor, currency }) => ({ interval: 'month' as const, amountMinor, currency }));
        const plans = [...limits.plans.values()].map(({ id, name, limits: planLimits, prices }) =>
            ({ id, name, limits: planLimits, prices: monthlyPrices(prices), full: availability?.account(id) }));
        const teamConfig = limits.config?.teams;
        const teams = teamConfig && limits.teamPlan ? {
            freeSeats: teamConfig.freeSeats,
            limitsFromPlanId: teamConfig.limitsFromPlanId,
            limits: limits.teamPlan.limits,
            hostedAnalyticsEventsPerMonthPooled: teamConfig.hostedAnalyticsEventsPerMonthPooled,
            seatPrices: monthlyPrices(teamConfig.seatPrices),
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
        const extraManagedServer = limits.config?.alwaysOn ? catalogAddOns.extraManagedServer : null;
        const extraServerMonitors = polar?.webhookSecret
            && limits.config?.alwaysOn?.serverMonitors.amountMinor === catalogAddOns.extraServerMonitors.amountMinor
            ? catalogAddOns.extraServerMonitors : null;
        const addOns = extraManagedServer || extraServerMonitors || voicePack || backupVault.length > 0
            ? { extraManagedServer, extraServerMonitors, voicePack, backupVault } : null;
        reply.header('Cache-Control', includeAvailability ? 'no-store' : 'public, max-age=3600, stale-while-revalidate=3600');
        return reply.send({ v: 1, baseLimits: limits.base, graceDays: limits.graceDays, plans, teams, addOns });
    });
}
