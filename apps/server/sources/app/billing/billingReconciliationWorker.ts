import { isAccountIdForStorageKey } from "@happier-dev/protocol/auth/accountIdForStorageKey";
import { readHomeEffectiveEnv } from "@/app/features/catalog/serverFeatureGate";
import type { AuthEmailDelivery } from "@/app/auth/email/authEmailDelivery";
import { createHomeAuthEmailDelivery } from "@/app/auth/email/homeAuthEmailDelivery";
import { listBackupVaultPolarProductIds, readBackupVaultConfig } from "@/app/plans/backupVaultConfig";
import { readPlansConfig } from "@/app/plans/plansConfig";
import { readHostedTeamOffer } from "@/app/teams/memberships/teamGrowth";
import { subscribeHomeWorkerWake } from "@/app/workers/homeWorkerWake";
import { db } from "@/storage/db";
import { acquireGlobalLock, MIN_GLOBAL_LOCK_TTL_MS, readGlobalLockExpiryMs, startGlobalLockLeaseMaintenance } from "@/storage/globalLock";
import { inTx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { log } from "@/utils/logging/log";

import { LIVE_SUBSCRIPTION_STATUSES, readPolarPlanSubscriptionState } from "./billingFacts";
import { recoverPendingPolarAddOnChanges } from "./polarAddOnChange";
import { createPolarClient } from "./polarClient";
import { listMappedPolarAccountPlanProducts, readPolarAccountPlanRenewalFacts, type MappedPolarAccountPlanProduct } from "./polarProductFacts";
import { BILLING_RECONCILE_PAGE_SIZE, readDueAccountBillingIds, readDueLocalPlanGrantAccountIds, readNextLocalPlanGrantBoundary, type DiscoveredPolarAccountProduct } from "./providerPlanCandidates";
import { readBillingConfig } from "./readBillingConfig";
import { reconcileBillingForRef, reconcileLocalBillingInTx } from "./reconcileBilling";
import { reconcileTeamBilling } from "./reconcileTeamBilling";
import { createRevenueCatClient } from "./revenueCatClient";
import { drainTeamBillingCancellationOutbox } from "./teamBillingCancellation";
import { deliverYearlyPlusRenewalNotice } from "./yearlyPlusRenewal";

const UTC_DAY_MS = 86_400_000;
const BILLING_SWEEP_LOCK_KEY = "server.billing.daily-reconciliation";

function utcDayStartMs(nowMs: number): number {
    return Math.floor(nowMs / UTC_DAY_MS) * UTC_DAY_MS;
}

/** Re-read due billing facts once per UTC day across the Home's runtime workers. */
export function startBillingReconciliationWorker(input: Readonly<{
    env?: NodeJS.ProcessEnv;
    fetchImpl?: typeof fetch;
    redisEnabled?: boolean;
    mailDelivery?: AuthEmailDelivery;
}> = {}): { stop: () => Promise<void> } {
    const { polar: polarConfig, revenueCat: revenueCatConfig } = readBillingConfig(input.env ?? process.env);
    const polar = polarConfig ? createPolarClient(polarConfig, input.fetchImpl) : null;
    const revenueCat = revenueCatConfig ? createRevenueCatClient(revenueCatConfig.secret, input.fetchImpl) : null;
    const mailDelivery = input.mailDelivery ?? createHomeAuthEmailDelivery();

    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active: Promise<void> | undefined;
    let localTimer: ReturnType<typeof setTimeout> | undefined;
    let activeLocal: Promise<void> | undefined;
    let localWakePending = false;
    let lastLocalScan: Date | undefined;

    function wakeLocal(): void {
        if (stopped) return;
        if (activeLocal) {
            localWakePending = true;
            return;
        }
        clearTimeout(localTimer);
        const now = new Date();
        const nextDay = utcDayStartMs(now.getTime()) + UTC_DAY_MS;
        activeLocal = (async () => {
            // A daily scan recovers any grant write missed while a wake subscriber was unavailable.
            const since = lastLocalScan && utcDayStartMs(lastLocalScan.getTime()) === utcDayStartMs(now.getTime())
                ? lastLocalScan : undefined;
            const accounts = readDueLocalPlanGrantAccountIds(now, since);
            let env: NodeJS.ProcessEnv | undefined;
            for await (const id of accounts) {
                if (stopped) return;
                env ??= await readHomeEffectiveEnv({ env: input.env });
                const effectiveEnv = env;
                await inTx(tx => reconcileLocalBillingInTx(tx, id, { env: effectiveEnv, now }),
                    { isolationLevel: "Serializable" });
            }
            lastLocalScan = now;
            const boundary = await readNextLocalPlanGrantBoundary(now);
            return Math.min(boundary ?? nextDay, nextDay);
        })().catch((error: unknown) => {
            log({ module: "billing", level: "warn" }, "Local plan grant reconciliation deferred",
                error instanceof Error ? error.name : "Error");
            return Date.now() + MIN_GLOBAL_LOCK_TTL_MS;
        }).then((wakeAtMs) => {
            activeLocal = undefined;
            if (stopped || wakeAtMs === undefined) return;
            const delay = localWakePending ? 0 : Math.max(0, wakeAtMs - Date.now());
            localWakePending = false;
            localTimer = setTimeout(wakeLocal, delay);
            localTimer.unref();
        });
    }

    const reconcile = async (now: Date, shouldStop: () => boolean): Promise<boolean> => {
        const env = await readHomeEffectiveEnv({ env: input.env });
        if (shouldStop()) return false;

        const apply = async (kind: "account" | "team", id: string, reconcile: () => Promise<unknown>) => {
            try {
                await reconcile();
            } catch (error) {
                log({ module: "billing", level: "warn", kind, id },
                    "Daily billing reconciliation deferred", error instanceof Error ? error.name : "Error");
            }
        };

        if (!polar && !revenueCat) return !shouldStop();

        let sweepComplete = true;
        if (polar) {
            try {
                await drainTeamBillingCancellationOutbox(polar, shouldStop);
            } catch (error) {
                sweepComplete = false;
                log({ module: "billing", level: "warn" }, "Daily Team billing cancellation drain deferred",
                    error instanceof Error ? error.name : "Error");
            }
            // Teams first: a member's extras end with the seat, so a renewal the Home missed must be known before them.
            let teamAfterId: string | undefined;
            do {
                const teams: { id: string }[] = await db.team.findMany({
                    where: { ...(teamAfterId ? { id: { gt: teamAfterId } } : {}), archivedAt: null, paidSeats: { gt: 0 } },
                    orderBy: { id: "asc" },
                    select: { id: true },
                    take: BILLING_RECONCILE_PAGE_SIZE,
                });
                for (const { id } of teams) {
                    if (shouldStop()) return false;
                    await apply("team", id, () => reconcileTeamBilling(id, { env, polar, revenueCat }));
                }
                teamAfterId = teams.length === BILLING_RECONCILE_PAGE_SIZE ? teams.at(-1)?.id : undefined;
            } while (teamAfterId && !shouldStop());
            if (shouldStop()) return false;
        }

        const vault = polar ? readBackupVaultConfig(env) : null;
        const plans = polar ? readPlansConfig(env, now) : null;
        const accountProducts = new Map<string, MappedPolarAccountPlanProduct | null>();
        const planProducts = plans?.ok ? listMappedPolarAccountPlanProducts(plans.config) : [];
        for (const product of planProducts) {
            accountProducts.set(product.productId, product);
        }
        for (const productId of vault?.ok ? listBackupVaultPolarProductIds(vault.config) : []) {
            accountProducts.set(productId, null);
        }
        const discoverPaidAccounts = polar && accountProducts.size > 0 ? async () => {
            const accounts = new Map<string, DiscoveredPolarAccountProduct[]>();
            try {
                const subscriptions = await polar.listSubscriptionOwnersForProducts(
                    [...accountProducts.keys()], "reference_id", LIVE_SUBSCRIPTION_STATUSES, shouldStop,
                );
                if (shouldStop()) return null;
                for (const subscription of subscriptions) {
                    const { productId, ownerId, pendingProductId } = subscription;
                    const product = accountProducts.get(productId);
                    if (product === undefined || !isAccountIdForStorageKey(ownerId)) continue;
                    const products = accounts.get(ownerId) ?? [];
                    products.push({
                        ...(product ?? { productId, planId: null }),
                        ...readPolarPlanSubscriptionState(subscription),
                        ...(product && pendingProductId && readPolarAccountPlanRenewalFacts(product, accountProducts.get(pendingProductId))),
                    });
                    accounts.set(ownerId, products);
                }
            } catch (error) {
                sweepComplete = false;
                log({ module: "billing", level: "warn" }, "Daily Account product discovery deferred",
                    error instanceof Error ? error.name : "Error");
                return null;
            }
            return { accounts, planProducts };
        } : undefined;
        for await (const id of readDueAccountBillingIds(now, polar !== null, discoverPaidAccounts)) {
            if (shouldStop()) return false;
            await apply("account", id, () => reconcileBillingForRef(id, {
                env, polar, revenueCat,
                recoverAlwaysOnAddOns: polar ? snapshot => recoverPendingPolarAddOnChanges(snapshot, { env, polar }) : undefined,
                onVerifiedYearlyRenewalReadback: async (accountId, subscriptions, config) => {
                    if (shouldStop()) return;
                    try {
                        await deliverYearlyPlusRenewalNotice({ accountId, subscriptions, config, mailDelivery });
                    } catch (error) {
                        log({ module: 'billing', level: 'warn' }, 'Yearly Plus renewal notice deferred',
                            error instanceof Error ? error.name : 'Error');
                    }
                },
            }));
        }

        if (!polar) return true;
        if (shouldStop()) return false;
        const offer = readHostedTeamOffer(env);
        if (!offer) return sweepComplete;
        try {
            // Recover a paid first checkout when its webhook never established a local paid plan.
            const discovered = await polar.listSubscriptionOwnersForProducts(
                [offer.polarProductId], "team_id", LIVE_SUBSCRIPTION_STATUSES, shouldStop,
            );
            const ownerIds = [...new Set(discovered.map(({ ownerId }) => ownerId))];
            for (const teamIds of portableQueryChunks({ values: ownerIds, bindingsPerValue: 1, fixedBindings: 1 })) {
                if (shouldStop()) return false;
                const teams = await db.team.findMany({
                    where: {
                        id: { in: [...teamIds] },
                        OR: [{ paidSeats: 0 }, { archivedAt: { not: null } }],
                    },
                    select: { id: true },
                });
                for (const { id } of teams) {
                    if (shouldStop()) return false;
                    await apply("team", id, () => reconcileTeamBilling(id, { env, polar }));
                }
            }
        } catch (error) {
            log({ module: "billing", level: "warn" }, "Daily first Team payment discovery deferred",
                error instanceof Error ? error.name : "Error");
            return false;
        }
        return sweepComplete && !shouldStop();
    };

    const run = async (): Promise<number> => {
        // Drain local work already due before starting provider I/O. Deadlines keep their own timer.
        await activeLocal;
        if (stopped) return Date.now();
        const now = new Date();
        const dayEndsAtMs = utcDayStartMs(now.getTime()) + UTC_DAY_MS;
        const lease = await acquireGlobalLock({ key: BILLING_SWEEP_LOCK_KEY, now, ttlMs: MIN_GLOBAL_LOCK_TTL_MS });
        if (!lease) return await readGlobalLockExpiryMs(BILLING_SWEEP_LOCK_KEY) ?? Date.now();

        const maintenance = startGlobalLockLeaseMaintenance(lease);
        const shouldStop = () => stopped || maintenance.signal.aborted;
        let sealed = false;
        try {
            if (!await reconcile(now, shouldStop) || shouldStop()) return lease.expiresAtMs;
            if (Date.now() >= dayEndsAtMs) return dayEndsAtMs;
            // A fully visited sweep holds today's slot without a live owner. If
            // we stop or the process dies earlier, the short lease can be retried.
            maintenance.abort();
            sealed = await lease.sealUntil(new Date(dayEndsAtMs));
            return sealed ? dayEndsAtMs : lease.expiresAtMs;
        } finally {
            maintenance.abort();
            if (!sealed) await lease.release();
        }
    };

    const tick = () => {
        active = run().catch((error: unknown) => {
            log({ module: "billing", level: "warn" },
                "Daily billing sweep deferred", error instanceof Error ? error.name : "Error");
            return Date.now() + MIN_GLOBAL_LOCK_TTL_MS;
        }).then((wakeAtMs) => {
            if (stopped) return;
            timer = setTimeout(tick, Math.max(0, wakeAtMs - Date.now()));
            timer.unref();
        });
    };
    const unsubscribe = subscribeHomeWorkerWake('billing-grants', wakeLocal, input.redisEnabled ?? false);
    wakeLocal();
    if (polar || revenueCat) tick();
    return {
        async stop() {
            stopped = true;
            unsubscribe();
            clearTimeout(localTimer);
            clearTimeout(timer);
            await Promise.all([active, activeLocal]);
        },
    };
}
