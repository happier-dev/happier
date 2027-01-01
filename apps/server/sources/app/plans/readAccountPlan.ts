import { readBackupVaultB2Config } from '@/app/backupVault/b2';
import { readBackupVaultGenerationStartInTx, readBackupVaultReplacementInTx } from '@/app/backupVault/lifecycle';
import type { AccountPlanResponseV1, PlanPriceV1, SupporterOfferV1 } from "@happier-dev/protocol";
import { normalizePlanBillingSource, SERVER_MONITOR_ADD_ON_PACK_SIZE, withoutHostedVoiceAllowance } from "@happier-dev/protocol/plans/accountPlanV1";

import { readArtifactStorageUsageInTx } from "@/app/artifacts/artifactStorageService";
import { readDeploymentCredentialCustody, readPrivateDeploymentBrokerOrigin } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { countAccountManagedServersInTx, countAccountServerMonitorsInTx, readAccountManagedServerEnrollmentsInTx, readAccountPlanEntitlementInTx, readAlwaysOnCapacityInTx, resolveHostedAccountLimits, withAlwaysOnLimits } from "./accountPlanEntitlement";
import { readSubscriberOffersInTx } from "@/app/billing/subscriberIntake";
import { isLiveProductionStorePlan, isPolarAccountPlanInterval } from "@/app/billing/billingFacts";
import { readProviderPlanCandidatesInTx } from "@/app/billing/providerPlanCandidates";
import { readBillingConfig } from "@/app/billing/readBillingConfig";
import { resolvePolarSupporterProduct } from "@/app/billing/supporterCheckout";
import { hasCustomerReferralPrice } from "@/app/billing/customerReferralEligibility";
import { isActiveSupporterRecord } from "@/app/billing/supporterRecords";
import { countAccountPinsInTx } from "@/app/session/organization/sessionPinLimit";
import { CONTRIBUTOR_PASS_SELECT, toContributorPass } from "@/app/supporter/contributorRecords";
import { readWalletConfig } from "@/app/supporter/wallet/walletConfig";
import type { Tx } from "@/storage/inTx";
import { resolveHostedVoicePackOffers } from "@/app/voice/hostedVoiceQuota";
import { resolvePublishedHomeDisplayName } from "@/app/teams/invitations/joinScreenHome";

import { resolveLimitTable, UNLIMITED_ACCOUNT_LIMITS, withTeamAnalyticsPoolLimit } from "./accountLimits";
import { readAccountBackupVaultInTx } from "./accountPlanAddOns";
import { backupVaultCheckoutOfferId, readBackupVaultCheckoutCatalog, readBackupVaultConfig } from "./backupVaultConfig";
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

function hasConfiguredAlwaysOnOffer(table: ReturnType<typeof resolveLimitTable>): boolean {
    return table.ok && (table.plans.size === 0 || Boolean(table.config?.alwaysOn));
}

function readPlanDisplayCapacityInTx(tx: Tx, input: Readonly<{
    accountId: string;
    table: ReturnType<typeof resolveLimitTable>;
    resolved: NonNullable<Awaited<ReturnType<typeof readAccountPlanEntitlementInTx>>>['resolved'];
    showPlans: boolean;
}>) {
    const { accountId, table, resolved, showPlans } = input;
    const showIncludedMonitors = showPlans && (resolved.limits.includedServerMonitors ?? 0) > 0;
    return table.ok && (hasConfiguredAlwaysOnOffer(table) || showIncludedMonitors)
        ? readAlwaysOnCapacityInTx(tx, accountId, table, resolved) : null;
}

type PlanQuotaInput = Readonly<{ accountId: string; env: NodeJS.ProcessEnv; now: Date }>;
type PlanQuotaFacts = Readonly<{
    table: ReturnType<typeof resolveLimitTable>;
    entitlement: NonNullable<Awaited<ReturnType<typeof readAccountPlanEntitlementInTx>>>;
    alwaysOnCapacity: Awaited<ReturnType<typeof readAlwaysOnCapacityInTx>> | null;
    vaultGenerationStart?: string | null;
}>;

/** Resolve only the inputs consumed by the Account quota response. */
export async function readAccountPlanQuotaInTx(tx: Tx, input: PlanQuotaInput, loaded?: PlanQuotaFacts) {
    const { accountId, env, now } = input;
    const table = loaded?.table ?? resolveLimitTable(env);
    if (!table.ok) return null;
    const entitlement = loaded?.entitlement ?? await readAccountPlanEntitlementInTx(tx, accountId, table, now, {
        includeVoiceBilling: true,
    });
    if (!entitlement) return null;
    const capacity = loaded ? loaded.alwaysOnCapacity : await readPlanDisplayCapacityInTx(tx, {
        accountId, table, resolved: entitlement.resolved, showPlans: true,
    });
    return await readAccountQuotaSnapshotInTx(tx, { accountId, env, now,
        vaultGenerationStart: loaded?.vaultGenerationStart,
        entitlement: resolveHostedAccountLimits(table, entitlement, table.config?.alwaysOn ? capacity : null),
        ...(capacity && { extraAlwaysOnServers: capacity.managedServers.addOnUnits }),
    });
}

export function readHomePlanOffers() {
    return {
        deploymentCredentialCustody: readDeploymentCredentialCustody(),
        privateBrokerConfigured: readPrivateDeploymentBrokerOrigin() !== undefined,
    };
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
    const includeQuota = params.includeQuota === true && params.bits.plans;
    const includeVoiceOffers = params.bits.plans && params.bits.hostedVoice && table.ok;
    const entitlement = await readAccountPlanEntitlementInTx(tx, params.accountId, table, now);
    const pinnedSessions = await countAccountPinsInTx(tx, params.accountId);
    const record = await tx.supporterRecord.findUnique({
        where: { accountId: params.accountId },
        select: { number: true, grantedAt: true, revokedAt: true, recurringSince: true },
    });
    const contributor = await tx.contributorRecord.findUnique({
        where: { accountId: params.accountId },
        select: CONTRIBUTOR_PASS_SELECT,
    });
    if (!entitlement) return null;
    const { account, resolved, team } = entitlement;
    const endsAt = (team ? team.planEndsAt : account.planEndsAt)?.getTime() ?? null;
    // The Team cancellation flag covers scheduled and immediate ends. A late renewal can still be open.
    const renews = team
        ? !team.planCancellationScheduled && endsAt !== null
        : account.planRenews;
    const supporterActive = isActiveSupporterRecord(record);
    const wallet = readWalletConfig(params.env);
    const config = table.ok ? table.config : null;
    const { billingReference, polar, revenueCat } = readBillingConfig(params.env);
    const teamSeatPrice = selectHostedTeamSeatPrice(config?.teams, Boolean(polar?.webhookSecret));
    const vault = params.bits.plans ? readBackupVaultCheckoutCatalog(params.env) : null;
    const vaultConfig = vault?.ok ? vault.config : null;
    const vaultRegion = readBackupVaultB2Config(params.env)?.region;
    const vaultBillingConfig = params.bits.plans ? readBackupVaultConfig(params.env) : null;
    const paidVault = vaultBillingConfig?.ok && vaultBillingConfig.config
        ? await readAccountBackupVaultInTx(tx, params.accountId, vaultBillingConfig.config)
        : null;
    const showAlwaysOnOffer = table.ok && hasConfiguredAlwaysOnOffer(table) && (table.plans.size === 0 || params.bits.plans);
    const showIncludedMonitors = params.bits.plans && (resolved.limits.includedServerMonitors ?? 0) > 0;
    // Both usage and the offer consume the active enrollment projection.
    const artifactUsage = resolved.limits.artifactStorageBytes === null
        ? null : await readArtifactStorageUsageInTx(tx, params.accountId, { env: params.env, entitlement });
    const alwaysOnCapacity = await readPlanDisplayCapacityInTx(tx, { accountId: params.accountId, table, resolved, showPlans: params.bits.plans });
    const enrolledMachines = showAlwaysOnOffer ? await readAccountManagedServerEnrollmentsInTx(tx, params.accountId) : undefined;
    const managedServerCount = !showAlwaysOnOffer && params.bits.plans && table.ok && table.plans.size > 0
        ? await countAccountManagedServersInTx(tx, params.accountId) : undefined;
    const serverMonitors = showAlwaysOnOffer || showIncludedMonitors ? await countAccountServerMonitorsInTx(tx, params.accountId) : undefined;
    const vaultGenerationStart = vaultConfig || includeQuota ? await readBackupVaultGenerationStartInTx(tx, params.accountId) : null;
    const managedServers = enrolledMachines?.length ?? managedServerCount;
    const backupVaultReplacement = vaultConfig
        ? await readBackupVaultReplacementInTx(tx, params.accountId, vaultConfig, vaultGenerationStart) : undefined;
    const quota = includeQuota
        ? await readAccountPlanQuotaInTx(tx, { accountId: params.accountId, env: params.env, now }, {
            table, entitlement, alwaysOnCapacity, vaultGenerationStart,
        }) : null;
    const availability = params.bits.plans ? await readSubscriberOffersInTx(tx, config, now, params.accountId) : null;
    const showsPolarContract = !team && account.planSource === "polar" && resolved.plan !== null;
    const planCandidates = params.bits.plans
        ? await readProviderPlanCandidatesInTx(tx, params.accountId, now, {
            ...account, planVoiceBillingBlocked: account.planVoiceBillingBlocked ?? false,
        }) : null;
    const effectivePolarContract = showsPolarContract ? planCandidates?.candidates.find(candidate =>
        candidate.source === "polar" && candidate.planId === resolved.plan?.id
        && (candidate.endsAt?.getTime() ?? null) === endsAt) : undefined;
    const personalSubscriptions = planCandidates?.candidates.flatMap(candidate => {
        let source: "app_store" | "play" | "polar";
        if (candidate.source === "polar") {
            const periodEnded = candidate.endsAt !== null && candidate.endsAt <= now;
            if (candidate === effectivePolarContract || (periodEnded && !candidate.renews && !candidate.voiceBillingBlocked)) return [];
            source = candidate.source;
        } else if (revenueCat && isLiveProductionStorePlan(candidate, now)) {
            source = candidate.source;
        } else {
            return [];
        }
        const { planId: id, renews, subscriptionId, interval, nextInterval } = candidate;
        const endsAt = candidate.endsAt?.getTime() ?? null;
        return [{
            id, name: table.ok ? table.plans.get(id)?.name ?? id : id, source, endsAt, renews,
            overdue: candidate.voiceBillingBlocked || (renews && endsAt !== null && endsAt < now.getTime()),
            ...(source === "polar" && subscriptionId && { subscriptionId }),
            ...(source === "polar" && interval && { interval }),
            ...(source === "polar" && (renews || planCandidates.verified) && nextInterval && { nextInterval }),
            ...(source === "polar" && planCandidates.verified && candidate.nextPlan && { nextPlan: candidate.nextPlan }),
        }];
    });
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

    const voicePacks = includeVoiceOffers && table.ok
        ? resolveHostedVoicePackOffers(params.env, resolveHostedAccountLimits(table, entitlement, null)).packOffers
        : [];
    const response: AccountPlanResponseV1 = {
        plan: resolved.plan
            ? {
                id: resolved.plan.id,
                name: resolved.plan.name,
                via: team ? "team" : "account",
                source: team ? "team" : normalizePlanBillingSource(account.planSource),
                endsAt,
                renews,
                ...(effectivePolarContract?.interval && { interval: effectivePolarContract.interval }),
                ...((renews || planCandidates?.verified) && effectivePolarContract?.nextInterval && { nextInterval: effectivePolarContract.nextInterval }),
                ...(planCandidates?.verified && effectivePolarContract?.nextPlan && { nextPlan: effectivePolarContract.nextPlan }),
                graceEndsAt: resolved.graceEndsAt?.getTime() ?? null,
                // A failed renewal already carries the next period's end while the provider may try again.
                overdue: renews && endsAt !== null
                    && (endsAt < now.getTime() || (team ?? account).planVoiceBillingBlocked === true),
                ...(effectivePolarContract?.subscriptionId && { subscriptionId: effectivePolarContract.subscriptionId }),
            }
            : null,
        ...(personalSubscriptions && { personalSubscriptions }),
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
        contributor: contributor ? toContributorPass(contributor) : null,
        walletAvailable: { apple: wallet.apple !== null, google: wallet.google !== null },
        ...(paidVault && { backupVaultSubscription: {
            subscriptionId: paidVault.subscriptionId, storageBytes: paidVault.storageBytes,
            nextStorageLimitBytes: paidVault.nextStorageLimitBytes, renews: paidVault.renews, endsAt: paidVault.endsAt,
        } }),
        ...(backupVaultReplacement && { backupVaultReplacement }),
        offers: {
            ...readHomePlanOffers(),
            voicePacks,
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
                    ...(teamSeatPrice && table.ok && table.teamPlan && {
                        paidSeatLimits: withTeamAnalyticsPoolLimit(table, table.teamPlan.limits, false),
                    }),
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
                region: vaultRegion,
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
