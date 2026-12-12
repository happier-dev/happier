import type { AlwaysOnAddOnV1, BillingCheckoutReceiptV1, PlansConfigV1 } from "@happier-dev/protocol/plans/accountPlanV1";
import type { SupporterKindV1 } from "@happier-dev/protocol";

import { resolveLimitTable } from "@/app/plans/accountLimits";
import { readAccountPlanEntitlementInTx } from "@/app/plans/accountPlanEntitlement";
import {
    lockAlwaysOnCapacityInTx, readAccountBackupVaultInTx, readAccountPlanAddOnsInTx, writeVerifiedAccountBackupVaultInTx, writeVerifiedAccountPlanAddOnsInTx,
    type AccountBackupVaultReadback,
} from "@/app/plans/accountPlanAddOns";
import { readBackupVaultConfig, type BackupVaultConfig } from "@/app/plans/backupVaultConfig";
import { markAccountChangedForPlanInTx, writeAccountPlanStateInTx, type AccountPlanColumns, type AccountPlanSource } from "@/app/plans/accountPlanState";
import { admittedAlwaysOnChangePhases, admitLapsedAlwaysOnAddOnRevocationInTx } from "@/app/plans/alwaysOnAddOnChange";
import { inTx, type Tx } from "@/storage/inTx";
import { isPrismaErrorCode } from "@/storage/db";
import { readPolarVoicePackOrders } from "@/app/voice/voicePacksConfig";
import { isAccountIdForStorageKey } from "@happier-dev/protocol/auth/accountIdForStorageKey";
import { clearBackupVaultLapseInTx, eraseExpiredBackupVaultForAccount, markBackupVaultLapsedInTx,
    readExpiredBackupVaultLapseInTx, revokeBackupVaultKeysForAccount } from "@/app/backupVault/lifecycle";
import { deliverDueBackupVaultLapseNotices } from "@/app/backupVault/lapseNotices";
import { readKnownVoicePackOrderIds, reconcileVoicePackOrdersInTx } from "@/app/plans/creditLedgerFacade";

import { recoverPendingPolarAddOnChanges } from "./polarAddOnChange";
import { finishAddOnChangesSeenInBillingSnapshotInTx, type ObservedAlwaysOnAddOnChanges } from "./polarAddOnSnapshot";
import type { PolarClient, PolarOrder, PolarSubscription } from "./polarClient";
import { findAccountPolarCheckoutOrder, type PaidPolarCheckout } from "./polarCheckoutReceipt";
import { isMonthlySubscription, isPossibleActiveBackupVaultSubscription, readLiveBackupVaultTier, readPolarAccountPlanFacts, resolvePolarBillingProductKind } from './polarProductFacts';
import { applySupporterPurchaseFactsInTx, isSupporterCode, transferSupporterRecordInTx, type SupporterPurchaseFacts } from "./supporterRecords";
import type { RevenueCatClient, RevenueCatSubscriber } from "./revenueCatClient";
import { recordVerifiedPolarOrdersInTx } from './revenueLedger';
import {
    earnCustomerReferralRewardInTx,
    schedulePlayReferralCredits,
    schedulePolarReferralCreditsForRenewal,
    settlePolarCustomerReferralCreditsInTx,
} from './customerReferralRewards';
import { combineBillingFacts, deriveRevenueCatFacts, isMonthlyRevenueCatPlanProduct, isPolarSubscriptionPastDue, LIVE_SUBSCRIPTION_STATUSES, pickActiveProviderBillingPlan, pickBillingPlan, qualifiesForSupporterPack } from "./billingFacts";
import { isOccupyingPolarSubscription, type SubscriberTerm } from "./subscriberIntake";
import { providerPlanProjectionSelect, readProviderPlanCandidatesInTx, readTeamGraceInTx, rememberTeamGraceInTx, writeProviderPlanCandidatesInTx,
    type QueueProviderFacts, type QueueProviderHealth } from "./providerPlanCandidates";

/** A quantity is usable only on live subscriptions for the operator's exact product. */
export function readPolarAddOnSubscription(subscriptions: readonly PolarSubscription[], productId: string) {
    const matches = subscriptions
        .filter(subscription => subscription.product_id === productId && LIVE_SUBSCRIPTION_STATUSES.has(subscription.status))
        .sort((left, right) => (toDate(left.started_at)?.getTime() ?? Infinity) - (toDate(right.started_at)?.getTime() ?? Infinity)
            || left.id.localeCompare(right.id));
    const [primary, ...duplicates] = matches;
    if (!primary) return undefined;
    if (primary.units == null || duplicates.some(subscription => subscription.units == null)) return null;
    const units = matches.reduce((sum, subscription) => sum + (subscription.units ?? 0), 0);
    return { id: primary.id, primaryUnits: primary.units, productId, units, duplicateIds: duplicates.map(subscription => subscription.id) };
}

/** Orders whose money remains paid (a partial refund changes nothing). */
const PAID_ORDER_STATUSES = new Set(["paid", "partially_refunded"]);
const SUPPORTER_PRODUCT_KIND = "supporter";
const RECONCILE_EPOCH_PREFIX = "billing.reconcile-epoch.v1:";
const pendingByRef = new Map<string, Promise<Readonly<{ changed: boolean }>>>();

function parseReconcileEpoch(raw: string | undefined): { issued: number; applied: number } {
    if (!raw) return { issued: 0, applied: 0 };
    try {
        const parsed = JSON.parse(raw) as { issued?: unknown; applied?: unknown };
        const issued = typeof parsed.issued === "number" && Number.isSafeInteger(parsed.issued) && parsed.issued >= 0 ? parsed.issued : 0;
        const applied = typeof parsed.applied === "number" && Number.isSafeInteger(parsed.applied) && parsed.applied >= 0 ? parsed.applied : 0;
        return { issued, applied };
    } catch {
        return { issued: 0, applied: 0 };
    }
}

async function readReconcileEpochInTx(tx: Tx, ref: string) {
    const key = `${RECONCILE_EPOCH_PREFIX}${ref}`;
    const row = await tx.simpleCache.findUnique({ where: { key }, select: { value: true } });
    return parseReconcileEpoch(row?.value);
}

async function writeReconcileEpochInTx(tx: Tx, ref: string, issued: number, applied: number) {
    const key = `${RECONCILE_EPOCH_PREFIX}${ref}`;
    const value = JSON.stringify({ issued, applied });
    await tx.simpleCache.upsert({ where: { key }, create: { key, value }, update: { value } });
}

/** Removes the Account-scoped reconciliation epoch marker during Account erasure. */
export async function clearBillingReconcileEpochInTx(tx: Tx, accountId: string): Promise<void> {
    await tx.simpleCache.deleteMany({ where: { key: `${RECONCILE_EPOCH_PREFIX}${accountId}` } });
}

/** Apply a provider-confirmed decrease and supersede any older provider snapshot. */
export async function applyConfirmedPolarAddOnDecreaseInTx(tx: Tx, input: Readonly<{
    accountId: string;
    addOns: NonNullable<PlansConfigV1["alwaysOn"]>;
    addOn: AlwaysOnAddOnV1;
    units: number;
}>): Promise<void> {
    const { accountId, addOns, addOn, units } = input;
    const state = await readReconcileEpochInTx(tx, accountId);
    const epoch = state.issued + 1;
    await writeReconcileEpochInTx(tx, accountId, epoch, epoch);
    const readback = await readAccountPlanAddOnsInTx(tx, accountId, addOns);
    if (units >= (readback[addOn]?.units ?? 0)) return;
    const changed = await writeVerifiedAccountPlanAddOnsInTx(tx, accountId, {
        ...readback, [addOn]: units === 0 ? null : { productId: addOns[addOn].polarProductId, units },
    });
    if (changed) await markAccountChangedForPlanInTx(tx, accountId);
}

type ReconcileBillingDeps = Readonly<{
    polar?: PolarClient | null;
    revenueCat?: RevenueCatClient | null;
    env: NodeJS.ProcessEnv;
    now?: () => Date;
    paidCheckout?: PaidPolarCheckout;
    /** Grant writes and start/expiry sweeps use verified persisted facts, without provider HTTP. */
    localOnly?: boolean;
    recoverAlwaysOnAddOns?: (snapshot: ObservedAlwaysOnAddOnChanges) => Promise<void>;
    onVerifiedYearlyRenewalReadback?: (accountId: string, subscriptions: readonly PolarSubscription[], config: PlansConfigV1) => Promise<void>;
}>;

/** `ref` is what a purchase carries: an Account id on Cloud, a supporter code otherwise. */

export function isBillingRef(ref: string): boolean {
    return isAccountIdForStorageKey(ref) || isSupporterCode(ref);
}

export type DerivedPlanFacts = Readonly<{
    planId: string; source: AccountPlanSource; endsAt: Date | null; renews: boolean; voiceBillingBlocked: boolean;
    interval?: "month" | "year"; nextInterval?: "month" | "year";
}>;

export type DerivedBillingFacts = Readonly<{
    /** Highest live plan across sources, or null when no plan source is live. */
    plan: DerivedPlanFacts | null;
    supporter: SupporterPurchaseFacts;
}>;

/** Resolve the highest live monthly Backup Vault tier across Polar subscriptions. */
export function readPolarBackupVaultSubscription(
    subscriptions: readonly PolarSubscription[],
    config: BackupVaultConfig,
): AccountBackupVaultReadback | null {
    let best: AccountBackupVaultReadback | null = null;
    for (const subscription of subscriptions) {
        const verified = readLiveBackupVaultTier(config, subscription);
        if (!verified) continue;
        const { tier, productId } = verified;
        if (!best || tier.storageBytes > best.storageBytes) {
            best = { productId, subscriptionId: subscription.id,
                tierId: tier.id, storageBytes: tier.storageBytes };
        }
    }
    return best;
}

function toDate(value: string | null | undefined): Date | null {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Derives the whole billing state of one `ref` from Polar's current subscriptions and orders.
 * Pure: the event that triggered the read contributes nothing but the `ref`, so duplicates,
 * reordering and replays converge.
 *
 * Plan: a plan is live if any source is live; with several, the highest plan in configured order
 * wins (M6), and its source ending last sets the end date. Supporter: a paid purchase or a live
 * qualifying subscription earns it; a refund that leaves no
 * paid purchase revokes it.
 */
export function deriveBillingFacts(input: Readonly<{
    subscriptions: readonly PolarSubscription[];
    orders: readonly PolarOrder[];
    plans: readonly Pick<PlansConfigV1['plans'][number], 'id' | 'prices'>[];
}>): DerivedBillingFacts & { subscriberTerms: readonly SubscriberTerm[] } {
    const planOrder = input.plans.map(plan => plan.id);
    const isSupportKind = (kind: string | null) => qualifiesForSupporterPack(kind, planOrder);
    const subscriptions = input.subscriptions.map(item => {
        const plan = readPolarAccountPlanFacts(item, input.plans);
        return { item, plan, kind: plan?.planId ?? resolvePolarBillingProductKind(item, input.plans) };
    });
    const orders = input.orders.map(item => ({ item, kind: resolvePolarBillingProductKind(item, input.plans) }));

    const livePlans: DerivedPlanFacts[] = [];
    const subscriberTerms: SubscriberTerm[] = [];
    for (const { item: subscription, plan } of subscriptions) {
        if (!plan || !LIVE_SUBSCRIPTION_STATUSES.has(subscription.status)) continue;
        const endsAt = toDate(subscription.current_period_end);
        if (isOccupyingPolarSubscription(subscription.status) && (endsAt !== null || !subscription.current_period_end)) {
            subscriberTerms.push({ planId: plan.planId, endsAt });
        }
        livePlans.push({
            planId: plan.planId, source: "polar", endsAt, renews: subscription.cancel_at_period_end !== true,
            voiceBillingBlocked: isPolarSubscriptionPastDue(subscription),
            ...(plan.interval === "year" && { interval: plan.interval }),
            ...(plan.nextInterval && { nextInterval: plan.nextInterval }),
        });
    }

    const supportSubscriptions = subscriptions.filter(({ item, kind, plan }) => isSupportKind(kind)
        && (plan !== null || (kind === SUPPORTER_PRODUCT_KIND && isMonthlySubscription(item))));
    const supportOrders = orders.filter(({ kind }) => isSupportKind(kind));
    const liveSupportSubscriptions = supportSubscriptions.filter(({ item }) => LIVE_SUBSCRIPTION_STATUSES.has(item.status));
    const paidOrders = supportOrders.filter(({ item }) => PAID_ORDER_STATUSES.has(item.status));
    const refundedOrders = supportOrders.filter(({ item }) => item.status === "refunded");

    let kind: SupporterKindV1 = "plan";
    if (supportSubscriptions.some(({ kind }) => kind === SUPPORTER_PRODUCT_KIND)) kind = "supporter_monthly";
    else if (supportOrders.some(({ kind }) => kind === SUPPORTER_PRODUCT_KIND)) kind = "supporter_once";

    const purchaseDates = [
        ...supportOrders.map(({ item }) => toDate(item.created_at)),
        ...supportSubscriptions.map(({ item }) => toDate(item.started_at)),
    ].filter((date): date is Date => date !== null);
    const recurringDates = liveSupportSubscriptions.flatMap(({ item }) => {
        const startedAt = toDate(item.started_at);
        return startedAt ? [startedAt.getTime()] : [];
    });

    return {
        plan: pickBillingPlan(livePlans, planOrder),
        subscriberTerms,
        supporter: {
            earned: paidOrders.length > 0 || liveSupportSubscriptions.length > 0,
            revoked: refundedOrders.length > 0 && paidOrders.length === 0 && liveSupportSubscriptions.length === 0,
            recurringActive: liveSupportSubscriptions.length > 0,
            kind,
            firstPurchaseAt: purchaseDates.length > 0 ? new Date(Math.min(...purchaseDates.map((date) => date.getTime()))) : null,
            latestRecurringPurchaseAt: recurringDates.length ? new Date(Math.max(...recurringDates)) : null,
        },
    };
}

/** Queue health comes from the same raw provider response that Billing just reconciled. */
function deriveQueueProviderFacts(input: Readonly<{
    subscriptions: readonly PolarSubscription[]; subscriber: RevenueCatSubscriber | null;
    polarVerifiedAt: Date | null; revenueCatVerifiedAt: Date | null;
    plans: PlansConfigV1['plans'];
}>): QueueProviderFacts {
    const earliest = (values: readonly (string | null | undefined)[]) => values
        .map(toDate).filter((value): value is Date => value !== null)
        .sort((left, right) => left.getTime() - right.getTime())[0]?.toISOString() ?? null;
    const planSubscriptions = input.subscriptions.filter(subscription => readPolarAccountPlanFacts(subscription, input.plans) !== null);
    const live = planSubscriptions.filter(subscription => LIVE_SUBSCRIPTION_STATUSES.has(subscription.status));
    const polar: QueueProviderHealth | null = input.polarVerifiedAt ? {
        lastVerifiedAt: input.polarVerifiedAt.toISOString(), statuses: [...new Set(planSubscriptions.map(subscription => subscription.status))].sort(),
        livePlanSubscriptionCount: live.length,
        pastDue: live.some(isPolarSubscriptionPastDue),
        cancelling: live.some(subscription => subscription.cancel_at_period_end === true),
        cancelAt: earliest(live.filter(subscription => subscription.cancel_at_period_end === true)
            .map(subscription => subscription.current_period_end)),
    } : null;
    const storeSubscriptions = Object.entries(input.subscriber?.entitlements ?? {})
        .flatMap(([kind, { product_identifier: productId }]) => {
            const plan = input.plans.find(({ id }) => id === kind);
            const subscription = input.subscriber?.subscriptions[productId];
            return plan && subscription && !subscription.is_sandbox && !subscription.refunded_at
                && isMonthlyRevenueCatPlanProduct(plan, subscription.store, productId) ? [subscription] : [];
        });
    const cancellingStore = storeSubscriptions.filter(subscription => subscription.unsubscribe_detected_at);
    const revenueCat: QueueProviderHealth | null = input.revenueCatVerifiedAt ? {
        lastVerifiedAt: input.revenueCatVerifiedAt.toISOString(), statuses: null, livePlanSubscriptionCount: null, pastDue: null,
        cancelling: cancellingStore.length > 0,
        cancelAt: earliest(cancellingStore.map(subscription => subscription.expires_date)),
    } : null;
    return { polar, revenueCat };
}

export function activePlanGrantWhere(accountId: string, now: Date) {
    return {
        accountId, revokedAt: null, startsAt: { lte: now },
        OR: [{ endsAt: null }, { endsAt: { gt: now } }],
    };
}

export async function readActivePlanGrantInTx(tx: Tx, accountId: string, planOrder: readonly string[], now: Date): Promise<DerivedPlanFacts | null> {
    const grants = await tx.planGrant.findMany({
        where: activePlanGrantWhere(accountId, now),
        select: { planId: true, endsAt: true },
    });
    return pickBillingPlan(grants.filter(grant => planOrder.includes(grant.planId)).map(grant => ({
        planId: grant.planId, source: "manual" as const, endsAt: grant.endsAt, renews: false, voiceBillingBlocked: false,
    })), planOrder);
}

/**
 * The next plan columns for an Account from derived facts. Never writes `plan = null`: with no live
 * source, an existing provider plan ends now (`planEndsAt = min(existing, now)`, not renewing) so
 * grace and notice apply. Team-derived plans remain with the Team owner.
 */
function nextPlanColumns(current: Readonly<{ plan: string | null; planSource: string | null; planEndsAt: Date | null }>, plan: DerivedPlanFacts | null, now: Date): Partial<AccountPlanColumns> | null {
    if (plan) return { plan: plan.planId, planSource: plan.source, planEndsAt: plan.endsAt, planRenews: plan.renews,
        planVoiceBillingBlocked: plan.voiceBillingBlocked };
    if (current.plan === null) return null;
    if (current.planSource === "team") return null;
    const endsAt = current.planEndsAt && current.planEndsAt.getTime() < now.getTime() ? current.planEndsAt : now;
    return { planEndsAt: endsAt, planRenews: false, planVoiceBillingBlocked: false };
}

/**
 * The only reader of provider state and the only writer of provider-derived plan and supporter
 * facts (plan 03 M3). Reads each configured provider before applying the derived state.
 * A transfer settles both sides in the same transaction.
 */
export async function reconcileBillingForRef(ref: string, deps: ReconcileBillingDeps, transferFrom: readonly string[] = []): Promise<Readonly<{
    changed: boolean; providerRecoveryNeeded?: boolean; checkoutReceipt?: BillingCheckoutReceiptV1;
}>> {
    if (!isBillingRef(ref)) return { changed: false };
    if (deps.localOnly && !isAccountIdForStorageKey(ref)) return { changed: false };
    const refs: [string, ...string[]] = [ref, ...new Set(transferFrom.filter((id) => id !== ref && isBillingRef(id)))];
    const previous = refs.flatMap((id) => pendingByRef.get(id) ?? []);
    // Queue the read as well as the write so a later reconciliation gets fresh provider state.
    const reconcile = () => deps.localOnly ? readAndApplyLocalBillingFacts(ref, deps) : readAndApplyBillingFacts(refs, deps);
    const pending = previous.length ? Promise.allSettled(previous).then(reconcile) : reconcile();
    for (const id of refs) pendingByRef.set(id, pending);
    try {
        return await pending;
    } finally {
        for (const id of refs) {
            if (pendingByRef.get(id) === pending) pendingByRef.delete(id);
        }
    }
}

/** Local grant projection consumes the last verified provider facts and current owned add-on readback. */
async function readAndApplyLocalBillingFacts(accountId: string, deps: ReconcileBillingDeps): Promise<Readonly<{ changed: boolean; providerRecoveryNeeded?: boolean }>> {
    return await inTx(tx => reconcileLocalBillingInTx(tx, accountId, { env: deps.env, now: deps.now?.() }),
        { isolationLevel: "Serializable" });
}

/** Use inside the grant writer's transaction so the grant, audit, and effective plan change together. */
export async function reconcileLocalBillingInTx(tx: Tx, accountId: string, input: Readonly<{
    env: NodeJS.ProcessEnv; now?: Date;
}>): Promise<Readonly<{ changed: boolean; providerRecoveryNeeded?: boolean }>> {
    const table = resolveLimitTable(input.env);
    if (!table.ok) throw new Error(`Billing reconciliation stopped: ${table.error}`);
    const now = input.now ?? new Date();
    const account = await tx.account.findUnique({ where: { id: accountId },
        select: { id: true, ...providerPlanProjectionSelect } });
    if (!account) return { changed: false };
    if (account.planSource === "team" && account.plan && account.planEndsAt) {
        await rememberTeamGraceInTx(tx, accountId, { planId: account.plan, endsAt: account.planEndsAt,
            voiceBillingBlocked: account.planVoiceBillingBlocked });
    }
    const { hasSnapshot, verified, candidates: knownPaidFloor } = await readProviderPlanCandidatesInTx(tx, accountId, now, account);
    const grant = await readActivePlanGrantInTx(tx, accountId, table.planOrder, now);
    const paidPlan = pickActiveProviderBillingPlan(knownPaidFloor, table.planOrder, now);
    const winner = pickBillingPlan([...(paidPlan ? [paidPlan] : []), ...(grant ? [grant] : [])], table.planOrder);
    const teamGrace = winner ? null : await readTeamGraceInTx(tx, accountId);
    const restoredTeamGrace = teamGrace && teamGrace.endsAt > new Date(now.getTime() - table.graceDays * 86_400_000)
        ? { plan: teamGrace.planId, planSource: "team" as const, planEndsAt: teamGrace.endsAt,
            planRenews: false, planVoiceBillingBlocked: teamGrace.voiceBillingBlocked } : null;
    const plan = await writeAccountPlanStateInTx(tx, accountId, restoredTeamGrace ?? nextPlanColumns(account, winner, now) ?? {});
    const addOnConfig = table.config?.alwaysOn;
    let addOnsChanged = false;
    if (addOnConfig) {
        await lockAlwaysOnCapacityInTx(tx, [accountId]);
        const addOns = await readAccountPlanAddOnsInTx(tx, accountId, addOnConfig);
        const effective = await readAccountPlanEntitlementInTx(tx, accountId, table, now);
        if ((effective?.resolved.plan?.id !== addOnConfig.planId || effective?.resolved.graceEndsAt !== null)
            && (addOns.managedServers || addOns.serverMonitors)) {
            addOnsChanged = await writeVerifiedAccountPlanAddOnsInTx(tx, accountId, {
                managedServers: null, serverMonitors: null,
            });
        }
    }
    // A grant can lapse with a verified empty provider-plan snapshot. Clearing capacity alone
    // would leave its paid add-ons invisible to the provider recovery sweep.
    if ((addOnsChanged && verified) || (!hasSnapshot && knownPaidFloor.length)) {
        await writeProviderPlanCandidatesInTx(tx, accountId, knownPaidFloor, false);
    }
    if (addOnsChanged && !plan.changed) await markAccountChangedForPlanInTx(tx, accountId);
    const providerRecoveryNeeded = !verified || addOnsChanged;
    return { changed: plan.changed || addOnsChanged, ...(providerRecoveryNeeded ? { providerRecoveryNeeded: true } : {}) };
}

async function readAndApplyBillingFacts(refs: readonly [string, ...string[]], deps: ReconcileBillingDeps) {
    const table = resolveLimitTable(deps.env);
    // An unreadable plan config must not turn paying people into unknown-plan rows or end their plan.
    if (!table.ok) throw new Error(`Billing reconciliation stopped: ${table.error}`);
    const backupVaultRead = readBackupVaultConfig(deps.env);
    if (!backupVaultRead.ok) throw new Error(`Billing reconciliation stopped: ${backupVaultRead.error}`);
    const backupVaultConfig = backupVaultRead.config;
    const readClock = deps.now ?? (() => new Date());
    const now = readClock();
    const knownPackOrders = new Map(await Promise.all(refs.map(async id => [id,
        isAccountIdForStorageKey(id) && deps.polar ? await readKnownVoicePackOrderIds(id) : [],
    ] as const)));
    const read = async (id: string) => {
        const addOnConfig = isAccountIdForStorageKey(id) ? table.config?.alwaysOn : undefined;
        const [polarRead, storeRead] = await Promise.all([
            deps.polar ? Promise.all([
                deps.polar.listSubscriptionsForRef(id, addOnConfig ? "units" : undefined),
                deps.polar.listOrdersForRef(id),
            ]).then(([subscriptions, orders]) => ({ subscriptions, orders, verifiedAt: readClock() })) : null,
            deps.revenueCat ? deps.revenueCat.readSubscriber(id)
                .then(subscriber => ({ subscriber, verifiedAt: readClock() })) : null,
        ]);
        const { subscriptions = [], orders = [] } = polarRead ?? {};
        const subscriber = storeRead?.subscriber ?? null;
        const plans = table.config?.plans ?? [];
        const polar = deriveBillingFacts({ subscriptions, orders, plans });
        const revenueCat = deriveRevenueCatFacts(subscriber, plans, now);
        const checkoutOrder = deps.paidCheckout && id === refs[0] ? findAccountPolarCheckoutOrder(deps.paidCheckout, id, orders) : undefined;
        const voicePackOrders = isAccountIdForStorageKey(id) && deps.polar
            ? await readPolarVoicePackOrders(deps.polar, orders, deps.env, knownPackOrders.get(id) ?? [], id, checkoutOrder?.id) : [];
        const addOns = addOnConfig && deps.polar ? {
            managedServers: readPolarAddOnSubscription(subscriptions, addOnConfig.managedServers.polarProductId),
            serverMonitors: readPolarAddOnSubscription(subscriptions, addOnConfig.serverMonitors.polarProductId),
        } : null;
        const backupVault = isAccountIdForStorageKey(id) && backupVaultConfig && deps.polar
            ? readPolarBackupVaultSubscription(subscriptions, backupVaultConfig) : undefined;
        const providerPlans = [polar.plan, revenueCat.plan].filter((plan): plan is DerivedPlanFacts => plan !== null);
        const queue = deriveQueueProviderFacts({ subscriptions, subscriber, plans,
            polarVerifiedAt: polarRead?.verifiedAt ?? null, revenueCatVerifiedAt: storeRead?.verifiedAt ?? null });
        const subscriberTerms = [...polar.subscriberTerms, ...revenueCat.subscriberTerms];
        return { id, revenueCat, subscriberTerms, facts: combineBillingFacts([polar, revenueCat], table.planOrder), providerPlans, queue,
            addOns, backupVault, voicePackOrders, orders, subscriptions, subscriber, checkoutOrder };
    };
    const [first, ...rest] = refs;
    const capacityOwners = table.config?.alwaysOn && deps.polar ? refs.filter(isAccountIdForStorageKey) : [];
    // Allocate a DB-monotonic integer epoch per ref BEFORE calling Polar (immune to same-ms reads & replica clock skew).
    const { issuedEpochByRef, observedChanges } = await inTx(async (tx) => {
        const epochs = new Map<string, number>();
        for (const id of [...refs].sort()) {
            const state = await readReconcileEpochInTx(tx, id);
            const nextEpoch = state.issued + 1;
            await writeReconcileEpochInTx(tx, id, nextEpoch, state.applied);
            epochs.set(id, nextEpoch);
        }
        const observedChanges = new Map<string, string[]>();
        if (capacityOwners.length > 0) {
            const pending = await tx.alwaysOnAddOnChange.findMany({
                where: { accountId: { in: capacityOwners }, phase: { in: admittedAlwaysOnChangePhases } },
                select: { id: true, accountId: true },
            });
            for (const { id, accountId } of pending) {
                const changes = observedChanges.get(accountId) ?? [];
                changes.push(id);
                observedChanges.set(accountId, changes);
            }
        }
        return { issuedEpochByRef: epochs, observedChanges };
    }, { isolationLevel: "Serializable" });
    // Never call Polar while holding the Always-On capacity DB lock.
    const [destination, ...sources] = await Promise.all([read(first), ...rest.map(read)] as const);

    const apply = async () => {
        const lapsedAddOnChanges: ObservedAlwaysOnAddOnChanges[] = [];
        const referralCreditReferrers = new Map<string, readonly PolarSubscription[] | null>();
        const playCreditReferrers = new Map<string, RevenueCatSubscriber | null>();
        const canceledBackupVaultLapses = new Map<string, { lapsedAt: string; orders: PolarOrder[] }>();
        const lapsedBackupVaultAccountIds: string[] = [];
        const result = await inTx(async (tx) => {
            await lockAlwaysOnCapacityInTx(tx, capacityOwners);
            // Cross-replica freshness guard BEFORE any mutation (including Supporter transfer):
            // reject any provider snapshot whose DB-allocated epoch is <= the already-applied epoch.
            const entries = [destination, ...sources];
            const freshEntries: typeof entries = [];
            const freshIds = new Set<string>();
            for (const entry of entries) {
                const epoch = issuedEpochByRef.get(entry.id) ?? 0;
                const state = await readReconcileEpochInTx(tx, entry.id);
                if (state.applied >= epoch) continue;
                await writeReconcileEpochInTx(tx, entry.id, Math.max(state.issued, epoch), epoch);
                freshEntries.push(entry);
                freshIds.add(entry.id);
            }
            const recovery: ObservedAlwaysOnAddOnChanges[] = [];
            if (freshEntries.length === 0) return { changed: false, recovery };

            let movedFrom: string | null = null;
            if (freshIds.has(destination.id) && destination.revenueCat.supporter.earned) {
                for (const source of sources) {
                    if (freshIds.has(source.id) && !source.facts.supporter.earned && await transferSupporterRecordInTx(tx, source.id, destination.id)) {
                        movedFrom = source.id;
                        break;
                    }
                }
            }
            let changed = movedFrom !== null;
            let checkoutReceipt: BillingCheckoutReceiptV1 | undefined;
            let verifiedPolarSubscriptions: readonly PolarSubscription[] | undefined;
            const alwaysOnPlanId = table.config?.alwaysOn?.planId ?? null;
            for (const { id, facts, providerPlans, subscriberTerms, queue, addOns, backupVault, voicePackOrders, orders, subscriptions, subscriber, checkoutOrder } of freshEntries) {
                const account = isAccountIdForStorageKey(id)
                    ? await tx.account.findUnique({ where: { id }, select: { id: true, plan: true, planSource: true, planEndsAt: true } })
                    : null;
                if (!account && !isSupporterCode(id)) continue;
                const supporter = await applySupporterPurchaseFactsInTx(tx, {
                    accountId: account?.id ?? null,
                    code: account ? null : id,
                    facts: facts.supporter,
                    now,
                });
                changed ||= supporter.changed;
                if (!account) continue;
                if (deps.onVerifiedYearlyRenewalReadback && account.id === destination.id) verifiedPolarSubscriptions = subscriptions;
                if (account.planSource === "team" && account.plan && account.planEndsAt) {
                    await rememberTeamGraceInTx(tx, account.id, { planId: account.plan, endsAt: account.planEndsAt,
                        voiceBillingBlocked: false });
                }
                await writeProviderPlanCandidatesInTx(tx, account.id, providerPlans, true, queue, subscriberTerms);
                await recordVerifiedPolarOrdersInTx(tx, orders, account.id, deps.env);
                if (table.config) {
                    await settlePolarCustomerReferralCreditsInTx(tx, account.id, orders, now);
                    const referrer = await earnCustomerReferralRewardInTx(tx, { accountId: account.id, orders, config: table.config });
                    if (referrer?.source === 'polar' && !referralCreditReferrers.has(referrer.id)) referralCreditReferrers.set(referrer.id, null);
                    if (referrer?.source === 'play' && !playCreditReferrers.has(referrer.id)) playCreditReferrers.set(referrer.id, null);
                    if (subscriptions.length) referralCreditReferrers.set(account.id, subscriptions);
                    if (facts.plan?.source === 'play' && subscriber) playCreditReferrers.set(account.id, subscriber);
                }
                const { changed: voicePacksChanged, checkoutCredit } = await reconcileVoicePackOrdersInTx(tx, account.id, voicePackOrders, checkoutOrder?.id);
                if (checkoutOrder) {
                    if (checkoutOrder.status === "refunded" || checkoutCredit?.fullyReversed) {
                        checkoutReceipt = { status: "refused", reason: "checkout_failed" };
                    } else if (checkoutCredit) {
                        checkoutReceipt = { status: "settled", purchasedMinutes: checkoutCredit.purchasedSeconds / 60 };
                    } else if (!voicePackOrders.some(order => order.id === checkoutOrder.id)) {
                        checkoutReceipt = { status: "settled" };
                    }
                }
                const previousVault = backupVault === null && backupVaultConfig
                    ? await readAccountBackupVaultInTx(tx, account.id, backupVaultConfig) : null;
                const verifiedVaultStillLive = previousVault && backupVaultConfig && subscriptions.some(subscription =>
                    isMonthlySubscription(subscription)
                    && isPossibleActiveBackupVaultSubscription(subscription, backupVaultConfig, previousVault));
                const effectiveBackupVault = verifiedVaultStillLive ? previousVault : backupVault;
                const backupVaultChanged = effectiveBackupVault !== undefined
                    && await writeVerifiedAccountBackupVaultInTx(tx, account.id, effectiveBackupVault);
                if (effectiveBackupVault === null && await markBackupVaultLapsedInTx(tx, account.id, now, previousVault ?? undefined)) {
                    lapsedBackupVaultAccountIds.push(account.id);
                }
                if (effectiveBackupVault) await clearBackupVaultLapseInTx(tx, account.id);
                if (effectiveBackupVault === null) {
                    const lapsedAt = await readExpiredBackupVaultLapseInTx(tx, account.id, now);
                    if (lapsedAt) canceledBackupVaultLapses.set(account.id, { lapsedAt, orders });
                }
                const grant = await readActivePlanGrantInTx(tx, account.id, table.planOrder, now);
                const selectedPlan = pickBillingPlan([facts.plan, grant].filter((plan): plan is DerivedPlanFacts => plan !== null), table.planOrder);
                const keepsAlwaysOnPlan = alwaysOnPlanId !== null && (
                    selectedPlan?.planId === alwaysOnPlanId
                    || (account.planSource === "team" && account.plan === alwaysOnPlanId)
                );
                let effectiveAddOns = addOns;
                if (addOns && alwaysOnPlanId !== null && !keepsAlwaysOnPlan) {
                    const revocations: string[] = [];
                    for (const addOn of ["managedServers", "serverMonitors"] as const) {
                        const sub = addOns[addOn];
                        if (!sub) continue;
                        revocations.push(await admitLapsedAlwaysOnAddOnRevocationInTx(tx, {
                            accountId: account.id, addOn, productId: sub.productId,
                            subscriptionIds: [sub.id, ...sub.duplicateIds],
                        }));
                    }
                    if (revocations.length > 0) {
                        lapsedAddOnChanges.push({ accountId: account.id, subscriptions, observedChangeIds: revocations });
                    }
                    effectiveAddOns = { managedServers: null, serverMonitors: null };
                }
                const addOnsChanged = !!effectiveAddOns && await writeVerifiedAccountPlanAddOnsInTx(tx, account.id, effectiveAddOns);
                const observedChangeIds = observedChanges.get(account.id);
                if (effectiveAddOns && observedChangeIds) {
                    const snapshot = { accountId: account.id, subscriptions, observedChangeIds };
                    await finishAddOnChangesSeenInBillingSnapshotInTx(tx, snapshot);
                    if (keepsAlwaysOnPlan && deps.recoverAlwaysOnAddOns) recovery.push(snapshot);
                }
                const planColumns = nextPlanColumns(account, selectedPlan, now);
                const clearRing = (supporter.revokedNow || id === movedFrom)
                    && !await tx.contributorRecord.findUnique({ where: { accountId: account.id }, select: { number: true } });
                const plan = await writeAccountPlanStateInTx(tx, account.id, {
                    ...planColumns, ...(clearRing ? { supporterRing: false } : {}),
                });
                if (!plan.changed && (voicePacksChanged || addOnsChanged || backupVaultChanged || supporter.changed || (movedFrom !== null && (id === movedFrom || id === destination.id)))) {
                    await markAccountChangedForPlanInTx(tx, account.id);
                }
                changed ||= plan.changed || addOnsChanged || backupVaultChanged || voicePacksChanged;
            }
            return { changed, recovery, checkoutReceipt, verifiedPolarSubscriptions };
        }, { isolationLevel: "Serializable" });
        const polar = deps.polar;
        const config = table.config;
        if (polar && config && result.verifiedPolarSubscriptions?.length) {
            await deps.onVerifiedYearlyRenewalReadback?.(destination.id, result.verifiedPolarSubscriptions, config);
        }
        if (config && polar) await schedulePolarReferralCreditsForRenewal(polar, config, referralCreditReferrers, deps.env);
        if (config && deps.revenueCat) await schedulePlayReferralCredits(deps.revenueCat, config, playCreditReferrers, now);
        if (polar) {
            for (const snapshot of lapsedAddOnChanges) {
                await recoverPendingPolarAddOnChanges(snapshot, { polar, env: deps.env });
            }
        }
        for (const [accountId, { lapsedAt, orders }] of canceledBackupVaultLapses) {
            await deliverDueBackupVaultLapseNotices({ lapses: [{ accountId, lapsedAt }], now, env: deps.env,
                polar: { listOrdersForRef: async () => orders } });
            if (await eraseExpiredBackupVaultForAccount(accountId, deps.env, now, deps.polar ?? undefined) === false) {
                throw new Error('backup_vault_b2_cancellation_cleanup_pending');
            }
        }
        for (const accountId of new Set(lapsedBackupVaultAccountIds)) {
            if (canceledBackupVaultLapses.has(accountId)) continue;
            if (!await revokeBackupVaultKeysForAccount(accountId, deps.env)) {
                throw new Error('backup_vault_b2_key_revocation_pending');
            }
        }
        return result;
    };

    let result: Awaited<ReturnType<typeof apply>>;
    try {
        result = await apply();
    } catch (error) {
        // Two first payments racing for the next supporter number: the loser re-reads once.
        if (!isPrismaErrorCode(error, "P2002")) throw error;
        result = await apply();
    }
    if (deps.recoverAlwaysOnAddOns) {
        for (const snapshot of result.recovery) await deps.recoverAlwaysOnAddOns(snapshot);
    }
    return { changed: result.changed, ...(result.checkoutReceipt ? { checkoutReceipt: result.checkoutReceipt } : {}) };
}
