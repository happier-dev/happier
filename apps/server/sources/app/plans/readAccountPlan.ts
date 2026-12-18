import { readBackupVaultGenerationStartInTx, readBackupVaultReplacementInTx } from '@/app/backupVault/lifecycle';
import type { AccountPlanResponseV1, PlanPriceV1, SupporterOfferV1 } from "@happier-dev/protocol";
import { normalizePlanBillingSource, SERVER_MONITOR_ADD_ON_PACK_SIZE, withoutHostedVoiceAllowance } from "@happier-dev/protocol/plans/accountPlanV1";

import { readArtifactStorageUsageInTx } from "@/app/artifacts/artifactStorageService";
import { readDeploymentCredentialCustody } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { readPrivateRepairBrokerRelayToken } from '@/app/machines/privateRepairBrokerHome';
import { countAccountManagedServersInTx, countAccountServerMonitorsInTx, readAccountManagedServerEnrollmentsInTx, readAccountPlanEntitlementInTx, readAlwaysOnCapacityInTx, resolveHostedAccountLimits, withAlwaysOnLimits } from "./accountPlanEntitlement";
import { readSubscriberOffersInTx } from "@/app/billing/subscriberIntake";
import { isPolarAccountPlanInterval } from "@/app/billing/billingFacts";
import { readProviderPlanCandidatesInTx } from "@/app/billing/providerPlanCandidates";
import { readBillingConfig } from "@/app/billing/readBillingConfig";
import { resolvePolarSupporterProduct } from "@/app/billing/supporterCheckout";
import { hasCustomerReferralPrice } from "@/app/billing/customerReferralEligibility";
import { isActiveSupporterRecord } from "@/app/billing/supporterRecords";
import { countAccountPinsInTx } from "@/app/session/organization/sessionPinLimit";
import type { Tx } from "@/storage/inTx";
import { resolvePublishedHomeDisplayName } from "@/app/teams/invitations/joinScreenHome";

import { resolveLimitTable, UNLIMITED_ACCOUNT_LIMITS } from "./accountLimits";
import { backupVaultCheckoutOfferId, readBackupVaultCheckoutCatalog } from "./backupVaultConfig";
import { DEFAULT_SUPPORTER_PORTAL_URL, defaultSupporterOffer } from "./plansConfig";
import { selectHostedTeamSeatPrice } from "./teamSeatPrice";
import { readAccountQuotaSnapshotInTx } from './planQuotaSnapshot';
import { readScheduledPlanLowering } from './planEditor';

export type PlanDisplayBits = Readonly<{ plans: boolean; supporter: boolean; hostedVoice: boolean }>;

function withoutStorePrice({
    storeProductId: _product, storeProductIds: _products, storeOfferingId: _offering, ...price
}: PlanPriceV1): PlanPriceV1 {
    return price;
}

function publicSupporterOffer({ polarProductIds: _productIds, ...offer }: SupporterOfferV1 & { polarProductIds?: object }): SupporterOfferV1 {
    return offer;
}

function withoutStoreSupporter({ storeOfferingId: _offering, ...offer }: SupporterOfferV1): SupporterOfferV1 {
    return offer;
}

/**
 * Builds `GET /v1/account/plan` for one Account. Offers follow the display bits:
 * plan offers only with `plans`, the Supporter offer only with
 * `supporter` (falling back to public defaults on a server with no configured offer).
 */
export async function readAccountPlanInTx(tx: Tx, params: Readonly<{
    accountId: string;
    env: NodeJS.ProcessEnv;
    bits: PlanDisplayBits;
    now?: Date;
    includeQuota?: boolean;
}>): Promise<AccountPlanResponseV1 | null> {
    const now = params.now ?? new Date();
    const table = resolveLimitTable(params.env);
    const [entitlement, pinnedSessions, record, contributor] = await Promise.all([
        readAccountPlanEntitlementInTx(tx, params.accountId, table, now, { includeVoiceBilling: params.includeQuota === true && params.bits.plans }),
        countAccountPinsInTx(tx, params.accountId),
        tx.supporterRecord.findUnique({
            where: { accountId: params.accountId },
            select: { number: true, grantedAt: true, revokedAt: true, recurringSince: true },
        }),
        tx.contributorRecord.findUnique({
            where: { accountId: params.accountId },
            select: { number: true, createdAt: true },
        }),
    ]);
    if (!entitlement) return null;
    const { account, resolved, team } = entitlement;
    const endsAt = (team ? team.planEndsAt : account.planEndsAt)?.getTime() ?? null;
    const renews = !team && account.planRenews;
    const supporterActive = isActiveSupporterRecord(record);
    const config = table.ok ? table.config : null;
    const { billingReference, polar, revenueCat } = readBillingConfig(params.env);
    const teamSeatPrice = selectHostedTeamSeatPrice(config?.teams, Boolean(polar?.webhookSecret));
    const vault = params.bits.plans ? readBackupVaultCheckoutCatalog(params.env) : null;
    const vaultConfig = vault?.ok ? vault.config : null;
    const includeQuota = params.includeQuota === true && params.bits.plans;
    const hasAlwaysOnOffer = table.ok && (table.plans.size === 0 || Boolean(table.config?.alwaysOn));
    const showAlwaysOnOffer = hasAlwaysOnOffer && (table.plans.size === 0 || params.bits.plans);
    const showIncludedMonitors = params.bits.plans && (resolved.limits.includedServerMonitors ?? 0) > 0;
    // Both usage and the offer consume the active enrollment projection.
    const [artifactUsage, alwaysOnCapacity, enrolledMachines, managedServerCount, serverMonitors, vaultGenerationStart] =
        await Promise.all([
            resolved.limits.artifactStorageBytes === null
                ? null : readArtifactStorageUsageInTx(tx, params.accountId, { env: params.env, entitlement }),
            table.ok && (hasAlwaysOnOffer || showIncludedMonitors) ? readAlwaysOnCapacityInTx(tx, params.accountId, table, resolved) : null,
            showAlwaysOnOffer ? readAccountManagedServerEnrollmentsInTx(tx, params.accountId) : undefined,
            !showAlwaysOnOffer && params.bits.plans && table.ok && table.plans.size > 0
                ? countAccountManagedServersInTx(tx, params.accountId) : undefined,
            showAlwaysOnOffer || showIncludedMonitors ? countAccountServerMonitorsInTx(tx, params.accountId) : undefined,
            vaultConfig || includeQuota ? readBackupVaultGenerationStartInTx(tx, params.accountId) : null,
        ]);
    const managedServers = enrolledMachines?.length ?? managedServerCount;
    const [backupVaultReplacement, quota, availability, planCandidates] = await Promise.all([
        vaultConfig ? readBackupVaultReplacementInTx(tx, params.accountId, vaultConfig, vaultGenerationStart) : undefined,
        includeQuota ? readAccountQuotaSnapshotInTx(tx, { accountId: params.accountId, env: params.env, now, vaultGenerationStart,
            ...(table.ok && { entitlement: resolveHostedAccountLimits(table, entitlement,
                table.config?.alwaysOn ? alwaysOnCapacity : null) }),
            ...(alwaysOnCapacity && { extraAlwaysOnServers: alwaysOnCapacity.managedServers.addOnUnits }) }) : null,
        params.bits.plans ? readSubscriberOffersInTx(tx, config, now, params.accountId) : null,
        params.bits.plans && !team && account.planSource === "polar" && resolved.plan
            ? readProviderPlanCandidatesInTx(tx, params.accountId, now, {
                ...account, planVoiceBillingBlocked: account.planVoiceBillingBlocked ?? false,
            }) : null,
    ]);
    const polarPlan = planCandidates?.verified ? planCandidates.candidates.find(candidate =>
        candidate.source === "polar" && candidate.planId === resolved.plan?.id
        && (candidate.endsAt?.getTime() ?? null) === endsAt) : undefined;
    const usesPublicSupporterCheckout = params.bits.supporter && table.ok && config === null && billingReference === "supporter_code";
    const plans = params.bits.plans ? config?.plans.map((plan) => ({
        id: plan.id,
        name: plan.name,
        limits: plan.limits,
        full: availability?.account(plan.id),
        prices: plan.prices
            .filter((price) => price.interval === "month"
                || (polar && price.polarProductId && isPolarAccountPlanInterval(plan.id, price.interval)))
            .map(({ polarProductId: _productId, ...price }) =>
                revenueCat && price.interval === "month" ? price : withoutStorePrice(price)),
    })) ?? [] : [];
    const supporter = params.bits.supporter
        ? publicSupporterOffer(config?.supporter ?? defaultSupporterOffer(usesPublicSupporterCheckout))
        : null;
    const customerReferralsAvailable = params.bits.plans && billingReference === 'account' && Boolean(polar)
        && hasCustomerReferralPrice(config);

    const response: AccountPlanResponseV1 = {
        plan: resolved.plan
            ? {
                id: resolved.plan.id,
                name: resolved.plan.name,
                via: team ? "team" : "account",
                source: team ? "team" : normalizePlanBillingSource(account.planSource),
                endsAt,
                renews,
                ...(polarPlan?.interval && { interval: polarPlan.interval }),
                ...(renews && polarPlan?.nextInterval && { nextInterval: polarPlan.nextInterval }),
                graceEndsAt: resolved.graceEndsAt?.getTime() ?? null,
                overdue: renews && endsAt !== null && endsAt < now.getTime(),
            }
            : null,
        limits: table.ok ? {
            ...withAlwaysOnLimits(resolved.limits, alwaysOnCapacity),
            artifactStorageBytes: artifactUsage?.limitBytes ?? null,
        } : UNLIMITED_ACCOUNT_LIMITS,
        usage: { pinnedSessions, artifactStorageBytes: artifactUsage?.usedBytes ?? null,
            ...(managedServers !== undefined && { managedServers }),
            ...(serverMonitors !== undefined && { serverMonitors }) },
        ...(quota && { quota }),
        ...(customerReferralsAvailable && { customerReferralsAvailable: true as const }),
        ...(params.bits.plans && { upcomingChange: readScheduledPlanLowering(params.env, now, resolved.plan?.id ?? null, team !== null) ?? undefined }),
        supporter: {
            active: supporterActive,
            since: supporterActive ? record.grantedAt?.getTime() ?? null : null,
            number: supporterActive ? record.number : null,
            recurringSince: supporterActive ? record.recurringSince?.getTime() ?? null : null,
        },
        supporterRing: account.supporterRing,
        contributor: contributor ? { number: contributor.number, since: contributor.createdAt.toISOString() } : null,
        ...(backupVaultReplacement && { backupVaultReplacement }),
        offers: {
            deploymentCredentialCustody: readDeploymentCredentialCustody(),
            baseLimits: params.bits.plans && table.ok ? table.base : null,
            graceDays: table.ok ? table.graceDays : 0,
            plans,
            teams: params.bits.plans && config?.teams
                ? {
                    freeSeats: config.teams.freeSeats,
                    full: availability?.team,
                    limitsFromPlanId: config.teams.limitsFromPlanId,
                    hostedAnalyticsEventsPerMonthPooled: config.teams.hostedAnalyticsEventsPerMonthPooled,
                    seatPrices: teamSeatPrice ? [withoutStorePrice(teamSeatPrice)] : [],
                } : null,
            supporter: supporter && {
                ...(revenueCat || billingReference === "supporter_code" ? supporter : withoutStoreSupporter(supporter)),
                ...(billingReference === "account" && { accountCheckoutAvailable: {
                    monthly: Boolean(polar && resolvePolarSupporterProduct(config?.supporter, "monthly").productId),
                    once: Boolean(polar && resolvePolarSupporterProduct(config?.supporter, "once").productId),
                } }),
            },
            portalUrl: config?.portalUrl ?? (usesPublicSupporterCheckout ? DEFAULT_SUPPORTER_PORTAL_URL : null),
            billingReference,
            ...(vault?.ok && vault.config && { backupVault: vault.config.tiers.map(tier => ({
                offerId: backupVaultCheckoutOfferId(tier),
                storageBytes: tier.storageBytes,
                amountMinor: tier.amountMinor,
                currency: tier.currency,
            })) }),
            ...(alwaysOnCapacity && showAlwaysOnOffer && enrolledMachines !== undefined && serverMonitors !== undefined && { alwaysOn: {
                homeKind: alwaysOnCapacity.selfHosted ? "self_hosted" as const : "cloud" as const,
                homeName: resolvePublishedHomeDisplayName(params.env),
                alwaysOn: {
                    status: alwaysOnCapacity.status,
                    ...(alwaysOnCapacity.monthlyOffer ? { planId: alwaysOnCapacity.monthlyOffer.plan.id } : {}),
                    monthlyPriceCents: alwaysOnCapacity.monthlyOffer?.price.amountMinor ?? null,
                    currency: alwaysOnCapacity.monthlyOffer?.price.currency ?? null,
                },
                managedServers: {
                    active: enrolledMachines.length,
                    enrolledMachines,
                    ...(readPrivateRepairBrokerRelayToken(params.env) && { repairAccessSupported: true as const }),
                    included: alwaysOnCapacity.managedServers.included,
                    addOnUnits: alwaysOnCapacity.managedServers.addOnUnits,
                    unitPriceCents: alwaysOnCapacity.monthlyOffer?.addOns.managedServers.amountMinor ?? null,
                },
                serverMonitors: {
                    active: serverMonitors,
                    included: alwaysOnCapacity.serverMonitors.included,
                    addOnPackSize: SERVER_MONITOR_ADD_ON_PACK_SIZE,
                    addOnUnits: alwaysOnCapacity.serverMonitors.addOnUnits,
                    packPriceCents: alwaysOnCapacity.monthlyOffer?.addOns.serverMonitors.amountMinor ?? null,
                },
            } }),
        },
    };
    return params.bits.hostedVoice ? response : withoutHostedVoiceAllowance(response);
}
