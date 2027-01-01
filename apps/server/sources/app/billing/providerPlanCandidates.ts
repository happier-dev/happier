import { z } from "zod/mini";
import { AccountPlanRenewalTargetV1Schema, PlanIntervalV1Schema } from "@happier-dev/protocol/plans/accountPlanV1";

import { isSandboxPlanSource } from "@/app/plans/accountPlanState";
import { readKnownAlwaysOnAddOnAccountIds, readKnownBackupVaultAccountIds } from "@/app/plans/accountPlanAddOns";
import { admittedAlwaysOnChangePhases } from "@/app/plans/alwaysOnAddOnChange";
import { readAccountIdsWithUnexpiredVoicePackPurchases } from "@/app/plans/creditLedgerFacade";
import { db } from "@/storage/db";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks, portableQueryMaxChunkSize } from "@/storage/portableQueryChunks";

import { isProductionStorePlan, isStoreRenewalUnresolved, type readPolarPlanSubscriptionState } from "./billingFacts";
import type { MappedPolarAccountPlanProduct, PolarAccountPlanRenewalFacts } from "./polarProductFacts";
import type { DerivedPlanFacts } from "./reconcileBilling";
import { writeSubscriberTermsInTx, type SubscriberTerm } from "./subscriberIntake";
import { forgetSubscriberInTx, type PaidSubscriptionFacts } from "./subscriberPeriods";
import { isYearlyPlusRenewalNoticeDue, readYearlyPlusRenewalReceipts, yearlyPlusRenewalReceiptKey } from "./yearlyPlusRenewal";

export const providerPlanCandidatesKeyPrefix = "billing.provider-plan-candidates.v1:";
const keyFor = (accountId: string) => `${providerPlanCandidatesKeyPrefix}${accountId}`;
const teamGraceKeyFor = (accountId: string) => `billing.team-plan-grace.v1:${accountId}`;

const CandidateSchema = z.object({
    planId: z.string(),
    source: z.string(),
    endsAtMs: z.nullable(z.number()),
    renews: z.boolean(),
    voiceBillingBlocked: z.boolean(),
    interval: z.optional(PlanIntervalV1Schema),
    nextInterval: z.optional(PlanIntervalV1Schema),
    nextPlan: z.optional(AccountPlanRenewalTargetV1Schema),
    subscriptionId: z.optional(z.string()),
});

const QueueProviderHealthSchema = z.object({
    lastVerifiedAt: z.string(),
    statuses: z.nullable(z.array(z.string())),
    livePlanSubscriptionCount: z.nullable(z.number()),
    pastDue: z.nullable(z.boolean()),
    cancelling: z.nullable(z.boolean()),
    cancelAt: z.nullable(z.string()),
});
export type QueueProviderHealth = z.infer<typeof QueueProviderHealthSchema>;
export type QueueProviderFacts = Readonly<{ polar: QueueProviderHealth | null; revenueCat: QueueProviderHealth | null }>;
const QueueProviderFactsSchema = z.object({ polar: z.nullable(QueueProviderHealthSchema), revenueCat: z.nullable(QueueProviderHealthSchema) });

const SnapshotSchema = z.object({ v: z.literal(1), verified: z.boolean(), candidates: z.array(CandidateSchema),
    queue: z.optional(QueueProviderFactsSchema), subscriberOccupancyVerified: z.optional(z.literal(true)) });

function parseProviderPlanSnapshot(value: string | undefined) {
    if (!value) return null;
    try {
        const snapshot = SnapshotSchema.safeParse(JSON.parse(value));
        if (!snapshot.success || snapshot.data.candidates.some(({ endsAtMs }) =>
            endsAtMs !== null && !Number.isFinite(new Date(endsAtMs).getTime()))) return null;
        return snapshot.data;
    } catch {
        return null;
    }
}

// Each selected Account needs one key binding for the candidate snapshot read.
export const BILLING_RECONCILE_PAGE_SIZE = portableQueryMaxChunkSize({ bindingsPerValue: 1 });

const readGrantAccounts = (after: string | undefined) => db.planGrant.groupBy({
    by: ["accountId"],
    ...(after ? { where: { accountId: { gt: after } } } : {}),
    orderBy: { accountId: "asc" },
    take: BILLING_RECONCILE_PAGE_SIZE,
});

/** Local grants can change the plan even when the provider snapshot is still current. */
export async function* readDueLocalPlanGrantAccountIds(now: Date, lastScan?: Date): AsyncGenerator<string> {
    const yielded = new Set<string>();
    // Arm 1: active/newly-started non-revoked grants driven directly from PlanGrant's index.
    const readActiveGrantAccounts = (after: string | undefined) => db.planGrant.groupBy({
        by: ["accountId"],
        where: {
            ...(after ? { accountId: { gt: after } } : {}),
            revokedAt: null,
            startsAt: { lte: now, ...(lastScan ? { gt: lastScan } : {}) },
            OR: [{ endsAt: null }, { endsAt: { gt: now } }],
        },
        orderBy: { accountId: "asc" },
        take: BILLING_RECONCILE_PAGE_SIZE,
    });
    let afterActiveGrantAccountId: string | undefined;
    do {
        const activeGrantAccounts = await readActiveGrantAccounts(afterActiveGrantAccountId);
        for (const { accountId } of activeGrantAccounts) {
            yielded.add(accountId);
            yield accountId;
        }
        afterActiveGrantAccountId = activeGrantAccounts.length === BILLING_RECONCILE_PAGE_SIZE
            ? activeGrantAccounts.at(-1)?.accountId : undefined;
    } while (afterActiveGrantAccountId);

    // Arm 2: expired manual plans that still hold at least one PlanGrant row.
    // Drive from PlanGrant's covering accountId index, then check Account by primary key.
    let afterGrantAccountId: string | undefined;
    do {
        const grantAccounts = await readGrantAccounts(afterGrantAccountId);
        const uncheckedIds = grantAccounts
            .map(({ accountId }) => accountId)
            .filter((accountId) => !yielded.has(accountId));
        for (const ids of portableQueryChunks({ values: uncheckedIds, bindingsPerValue: 1, fixedBindings: 2 })) {
            const expiredManual = await db.account.findMany({
                where: { id: { in: [...ids] }, planSource: "manual", planEndsAt: { lte: now } },
                orderBy: { id: "asc" },
                select: { id: true },
            });
            for (const { id } of expiredManual) {
                yielded.add(id);
                yield id;
            }
        }
        afterGrantAccountId = grantAccounts.length === BILLING_RECONCILE_PAGE_SIZE
            ? grantAccounts.at(-1)?.accountId : undefined;
    } while (afterGrantAccountId);
}

/** The next persisted grant boundary, independent of provider refresh cadence. */
export async function readNextLocalPlanGrantBoundary(now: Date): Promise<number | null> {
    const [start, end] = await Promise.all([
        db.planGrant.findFirst({ where: { revokedAt: null, startsAt: { gt: now } },
            orderBy: { startsAt: "asc" }, select: { startsAt: true } }),
        db.planGrant.findFirst({ where: { revokedAt: null, endsAt: { gt: now },
            account: { planSource: "manual", planEndsAt: { gt: now } } },
            orderBy: { endsAt: "asc" }, select: { endsAt: true } }),
    ]);
    const next = Math.min(start?.startsAt.getTime() ?? Infinity, end?.endsAt?.getTime() ?? Infinity);
    return Number.isFinite(next) ? next : null;
}

export type DiscoveredPolarAccountProduct = (MappedPolarAccountPlanProduct | Readonly<{ productId: string; planId: null }>)
    & ReturnType<typeof readPolarPlanSubscriptionState> & PolarAccountPlanRenewalFacts;

type PolarAccountDiscovery = Readonly<{
    accounts: Map<string, DiscoveredPolarAccountProduct[]>;
    planProducts: readonly MappedPolarAccountPlanProduct[];
}>;

const DUE_ACCOUNT_BILLING_SELECT = {
    id: true,
    plan: true,
    planSource: true,
    planRenews: true,
    planEndsAt: true,
    customerReferralRewards: { where: { state: "qualified" }, select: { firstOrderId: true }, take: 1 },
} as const;

type DueAccountBillingRow = Readonly<{
    id: string;
    plan: string | null;
    planSource: string | null;
    planRenews: boolean;
    planEndsAt: Date | null;
    customerReferralRewards: readonly Readonly<{ firstOrderId: string }>[];
}>;

type PaidAccountBillingCursor = Readonly<{ plan: string; id: string }>;

async function selectDueAccountBillingIds(
    accounts: readonly DueAccountBillingRow[],
    nowMs: number,
    canVerifyPolar: boolean,
    discovered: PolarAccountDiscovery | null,
): Promise<string[]> {
    if (accounts.length === 0) return [];
    const rows = await db.simpleCache.findMany({
        where: { key: { in: accounts.map(({ id }) => keyFor(id)) } },
        select: { key: true, value: true },
    });
    const byKey = new Map(rows.map(row => [row.key, row.value]));
    const upcomingRenewals = new Map<string, Array<{ subscriptionId: string; endsAtMs: number }>>();
    const now = new Date(nowMs);
    const accountIds = new Set(accounts.filter(({ id, planSource, planEndsAt, planRenews, customerReferralRewards }) => {
        const snapshot = parseProviderPlanSnapshot(byKey.get(keyFor(id)));
        const products = discovered?.accounts.get(id);
        discovered?.accounts.delete(id);
        // Missing from a complete listing is a reason to read the Account's subscriptions.
        // Only the Account readback can end a subscription in the local billing state.
        if (discovered && snapshot?.verified && snapshot.candidates.some(candidate =>
            candidate.source === "polar" && candidate.subscriptionId
            && (candidate.endsAtMs === null || candidate.endsAtMs > nowMs)
            && discovered.planProducts.some(product => product.planId === candidate.planId
                && product.interval === (candidate.interval ?? "month"))
            && !products?.some(product => product.subscriptionId === candidate.subscriptionId))) return true;
        if (products) {
            const currentPolarPlan = planSource === "polar" && (planEndsAt === null || planEndsAt.getTime() > nowMs);
            const storeOrTeamPlan = planSource === "team" || isProductionStorePlan({ source: planSource ?? "" })
                || isSandboxPlanSource(planSource);
            // Monthly Polar candidates historically omit the interval in the stored snapshot.
            const matches = (currentPolarPlan || storeOrTeamPlan) && products.every(product => product.planId !== null
                && snapshot?.candidates.some(candidate => candidate.source === "polar"
                    && candidate.planId === product.planId && (candidate.interval ?? "month") === product.interval
                    && candidate.nextInterval === product.nextInterval
                    && candidate.nextPlan?.planId === product.nextPlan?.planId && candidate.nextPlan?.interval === product.nextPlan?.interval
                    && (planSource === "team" || (candidate.subscriptionId === product.subscriptionId
                        && candidate.renews === product.renews
                        && candidate.voiceBillingBlocked === product.voiceBillingBlocked))));
            if (!matches) return true;
        }
        if (canVerifyPolar && snapshot?.verified) {
            // A Keep may have cleared a pending switch at Polar without updating this snapshot.
            // Notice delivery uses the verified subscription to decide whether it still renews yearly.
            const yearly = snapshot.candidates.flatMap(candidate => candidate.source === "polar" && candidate.interval === "year"
                && candidate.renews && candidate.endsAtMs !== null
                ? [{ subscriptionId: candidate.subscriptionId ?? "", endsAtMs: candidate.endsAtMs }] : []);
            if (yearly.some(({ endsAtMs }) => isYearlyPlusRenewalNoticeDue(endsAtMs, nowMs))) upcomingRenewals.set(id, yearly);
        }
        if (planRenews && (planSource === "polar" || planSource === "play") && customerReferralRewards.length) return true;
        if (!snapshot?.verified || !snapshot.subscriberOccupancyVerified) return true;
        // Older reconciliations kept only the Account's expired, still-renewing Store projection.
        if (planSource && isStoreRenewalUnresolved({ source: planSource, renews: planRenews, endsAt: planEndsAt }, now)) return true;
        // An expired manual overlay can hide a still-current provider plan.
        if (planSource === "manual" && planEndsAt !== null && planEndsAt.getTime() <= nowMs
            && snapshot.candidates.length > 0) return true;
        return snapshot.candidates.some(candidate => candidate.endsAtMs !== null && candidate.endsAtMs <= nowMs);
    }).map(({ id }) => id));
    if (upcomingRenewals.size > 0) {
        const receipts = await db.simpleCache.findMany({
            where: { key: { in: Array.from(upcomingRenewals.keys(), yearlyPlusRenewalReceiptKey) } },
            select: { key: true, value: true },
        });
        const sentPeriods = new Map(receipts.map(({ key, value }) => [key, value]));
        for (const [id, yearly] of upcomingRenewals) {
            const sent = readYearlyPlusRenewalReceipts(sentPeriods.get(yearlyPlusRenewalReceiptKey(id)), yearly);
            if (yearly.some(({ subscriptionId, endsAtMs }) => isYearlyPlusRenewalNoticeDue(endsAtMs, nowMs)
                && sent.get(subscriptionId) !== endsAtMs)) accountIds.add(id);
        }
    }
    return [...accountIds];
}

async function readPaidAccountBillingPage(
    after: PaidAccountBillingCursor | undefined,
    nowMs: number,
    canVerifyPolar: boolean,
    discovered: PolarAccountDiscovery | null,
) {
    // Ordered by (plan, id) so both SQLite and PostgreSQL seek Account_plan_planEndsAt_idx
    // instead of scanning all free (plan IS NULL) Accounts.
    const accounts = await db.account.findMany({
        where: after
            ? {
                AND: [
                    { plan: { gte: after.plan } },
                    {
                        OR: [
                            { plan: { gt: after.plan } },
                            { plan: after.plan, id: { gt: after.id } },
                        ],
                    },
                ],
            }
            : { plan: { gt: "" } },
        orderBy: [{ plan: "asc" }, { id: "asc" }],
        select: DUE_ACCOUNT_BILLING_SELECT,
        take: BILLING_RECONCILE_PAGE_SIZE,
    });
    const accountIds = await selectDueAccountBillingIds(accounts, nowMs, canVerifyPolar, discovered);
    const last = accounts.length === BILLING_RECONCILE_PAGE_SIZE ? accounts.at(-1) : undefined;
    return {
        accountIds,
        nextAfter: last?.plan ? { plan: last.plan, id: last.id } : undefined,
    };
}

async function* readPendingAlwaysOnAddOnAccountIds(): AsyncGenerator<string> {
    const readPendingAccounts = (after: string | undefined) => db.alwaysOnAddOnChange.groupBy({
        by: ["accountId"],
        where: {
            phase: { in: admittedAlwaysOnChangePhases },
            ...(after ? { accountId: { gt: after } } : {}),
        },
        orderBy: { accountId: "asc" },
        take: BILLING_RECONCILE_PAGE_SIZE,
    });
    let afterId: string | undefined;
    do {
        const accounts = await readPendingAccounts(afterId);
        for (const { accountId } of accounts) yield accountId;
        afterId = accounts.length === BILLING_RECONCILE_PAGE_SIZE ? accounts.at(-1)?.accountId : undefined;
    } while (afterId);
}

/** Select each Account for one provider reconciliation even when several billing facts are due. */
export async function* readDueAccountBillingIds(
    now: Date, canVerifyPolar: boolean,
    discoverPaidAccounts?: () => Promise<PolarAccountDiscovery | null>,
): AsyncGenerator<string> {
    const visitedAccountIds = new Set<string>();
    if (canVerifyPolar) {
        // Recheck both verified and attached, lapsed Vaults ahead of product discovery.
        for await (const id of readKnownBackupVaultAccountIds(db, BILLING_RECONCILE_PAGE_SIZE)) {
            if (visitedAccountIds.has(id)) continue;
            visitedAccountIds.add(id);
            yield id;
        }
        for await (const id of readPendingAlwaysOnAddOnAccountIds()) {
            if (visitedAccountIds.has(id)) continue;
            visitedAccountIds.add(id);
            yield id;
        }
        for await (const id of readKnownAlwaysOnAddOnAccountIds(db, BILLING_RECONCILE_PAGE_SIZE)) {
            if (visitedAccountIds.has(id)) continue;
            visitedAccountIds.add(id);
            yield id;
        }
        for await (const id of readAccountIdsWithUnexpiredVoicePackPurchases(now, BILLING_RECONCILE_PAGE_SIZE)) {
            if (visitedAccountIds.has(id)) continue;
            visitedAccountIds.add(id);
            yield id;
        }
    }

    const discovered = await discoverPaidAccounts?.() ?? null;
    for (const id of visitedAccountIds) discovered?.accounts.delete(id);
    // Arm 1: Accounts with a non-null plan via Account_plan_planEndsAt_idx.
    let afterPaid: PaidAccountBillingCursor | undefined;
    const nowMs = now.getTime();
    do {
        const page = await readPaidAccountBillingPage(afterPaid, nowMs, canVerifyPolar, discovered);
        for (const id of page.accountIds) {
            if (visitedAccountIds.has(id)) continue;
            visitedAccountIds.add(id);
            yield id;
        }
        afterPaid = page.nextAfter;
    } while (afterPaid);

    // Arm 2: Accounts without a stored plan that hold PlanGrant rows, driven
    // from PlanGrant's covering accountId index and resolved by primary key.
    let afterGrantAccountId: string | undefined;
    do {
        const grantAccounts = await readGrantAccounts(afterGrantAccountId);
        const candidateIds = grantAccounts
            .map(({ accountId }) => accountId)
            .filter((accountId) => !visitedAccountIds.has(accountId));
        for (const ids of portableQueryChunks({ values: candidateIds, bindingsPerValue: 1, fixedBindings: 1 })) {
            const accounts = await db.account.findMany({
                where: { id: { in: [...ids] }, plan: null },
                orderBy: { id: "asc" },
                select: DUE_ACCOUNT_BILLING_SELECT,
            });
            for (const id of await selectDueAccountBillingIds(accounts, nowMs, canVerifyPolar, discovered)) {
                if (visitedAccountIds.has(id)) continue;
                visitedAccountIds.add(id);
                yield id;
            }
        }
        afterGrantAccountId = grantAccounts.length === BILLING_RECONCILE_PAGE_SIZE
            ? grantAccounts.at(-1)?.accountId : undefined;
    } while (afterGrantAccountId);

    // Discovery can find a first checkout before the Home has a plan to page.
    const candidates = [...(discovered?.accounts.keys() ?? [])].filter((id) => !visitedAccountIds.has(id));
    for (const ids of portableQueryChunks({ values: candidates, bindingsPerValue: 1 })) {
        const accounts = await db.account.findMany({ where: { id: { in: [...ids] } }, select: { id: true } });
        for (const { id } of accounts) {
            if (visitedAccountIds.has(id)) continue;
            visitedAccountIds.add(id);
            yield id;
        }
    }
}

const candidatesIn = (value: string | undefined) => JSON.stringify(parseProviderPlanSnapshot(value)?.candidates ?? []);

/**
 * Verified provider candidates are persisted only after their provider snapshot wins Billing's freshness check.
 * Returns whether any subscription changed: the Account columns hold only the effective plan, not a lower one's renewal, end or overdue state.
 */
export async function writeProviderPlanCandidatesInTx(tx: Tx, accountId: string, candidates: readonly DerivedPlanFacts[], verified = true,
    queue?: QueueProviderFacts, subscriber?: Readonly<{ terms: readonly SubscriberTerm[]; paid: PaidSubscriptionFacts; now: Date }>): Promise<boolean> {
    const key = keyFor(accountId);
    const value = JSON.stringify({ v: 1, verified, ...(queue ? { queue } : {}),
        ...(subscriber && { subscriberOccupancyVerified: true }), candidates: candidates.map(candidate => ({
        planId: candidate.planId,
        source: candidate.source,
        endsAtMs: candidate.endsAt?.getTime() ?? null,
        renews: candidate.renews,
        voiceBillingBlocked: candidate.voiceBillingBlocked,
        interval: candidate.interval,
        nextInterval: candidate.nextInterval,
        nextPlan: candidate.nextPlan,
        subscriptionId: candidate.subscriptionId,
    })) });
    if (subscriber) await writeSubscriberTermsInTx(tx, "account", accountId, subscriber.terms, subscriber.paid, subscriber.now);
    const previous = await tx.simpleCache.findUnique({ where: { key }, select: { value: true } });
    if (previous?.value === value) return false;
    await tx.simpleCache.upsert({ where: { key }, create: { key, value }, update: { value } });
    return candidatesIn(previous?.value) !== candidatesIn(value);
}

/** Keep the paid floor while withholding verification until a provider read succeeds. */
export async function markProviderPlanCandidatesUnverifiedInTx(tx: Tx, accountId: string): Promise<void> {
    const key = keyFor(accountId);
    const row = await tx.simpleCache.findUnique({ where: { key }, select: { value: true } });
    const snapshot = parseProviderPlanSnapshot(row?.value);
    if (!snapshot?.verified) return;
    await tx.simpleCache.update({ where: { key }, data: { value: JSON.stringify({ ...snapshot, verified: false }) } });
}

type ProviderQueueFactsProjection = Readonly<{
    state: "verified" | "recovery_needed"; polar: QueueProviderHealth | null; revenueCat: QueueProviderHealth | null;
    hasCandidate: boolean; duplicateSubscriptions: boolean;
}>;

export function projectProviderQueueFacts(value: string | undefined): ProviderQueueFactsProjection {
    const snapshot = parseProviderPlanSnapshot(value);
    const queue = snapshot?.verified && snapshot.queue
        && (snapshot.queue.polar || snapshot.queue.revenueCat) ? snapshot.queue : null;
    const hasCandidate = !!snapshot?.candidates.length;
    if (!queue) return { state: "recovery_needed", polar: null, revenueCat: null, hasCandidate, duplicateSubscriptions: false };
    const polarCount = queue.polar?.livePlanSubscriptionCount ?? 0;
    // Snapshots written before Store counts could demonstrate one live Store plan alongside Polar.
    const storeHealth = queue.revenueCat;
    let storeCount = storeHealth?.livePlanSubscriptionCount ?? 0;
    if (storeHealth && storeHealth.livePlanSubscriptionCount === null) {
        const verifiedAt = Date.parse(storeHealth.lastVerifiedAt);
        storeCount = Number(snapshot?.candidates.some(candidate => isProductionStorePlan(candidate)
            && (candidate.endsAtMs === null || candidate.endsAtMs > verifiedAt)));
    }
    const duplicateSubscriptions = polarCount + storeCount > 1;
    return { state: "verified", polar: queue.polar, revenueCat: queue.revenueCat, hasCandidate, duplicateSubscriptions };
}

export const providerPlanProjectionSelect = {
    plan: true, planSource: true, planEndsAt: true, planRenews: true, planVoiceBillingBlocked: true,
} as const;

export type ProviderPlanProjection = Readonly<{
    plan: string | null;
    planSource: string | null;
    planEndsAt: Date | null;
    planRenews: boolean;
    planVoiceBillingBlocked: boolean;
}>;

/** Preserve paid provider facts from the legacy Account projection until a snapshot is available. */
export async function readProviderPlanCandidatesInTx(
    tx: Tx,
    accountId: string,
    now: Date,
    existingAccount?: ProviderPlanProjection,
): Promise<Readonly<{ hasSnapshot: boolean; verified: boolean; candidates: DerivedPlanFacts[] }>> {
    const row = await tx.simpleCache.findUnique({ where: { key: keyFor(accountId) }, select: { value: true } });
    const snapshot = parseProviderPlanSnapshot(row?.value);
    if (!snapshot) {
        const account = existingAccount ?? await tx.account.findUnique({
            where: { id: accountId }, select: providerPlanProjectionSelect,
        });
        const candidates: DerivedPlanFacts[] = account?.plan && account.planSource
            && account.planSource !== "manual" && account.planSource !== "team"
            && (!account.planEndsAt || account.planEndsAt > now
                || isStoreRenewalUnresolved({ source: account.planSource, endsAt: account.planEndsAt, renews: account.planRenews }, now))
            ? [{ planId: account.plan, source: account.planSource as DerivedPlanFacts["source"],
                endsAt: account.planEndsAt, renews: account.planRenews, voiceBillingBlocked: account.planVoiceBillingBlocked }]
            : [];
        return { hasSnapshot: false, verified: false, candidates };
    }
    const candidates = snapshot.candidates.map((candidate): DerivedPlanFacts => {
        // This cache is written only from typed provider facts in this module.
        return { ...candidate, source: candidate.source as DerivedPlanFacts["source"],
            endsAt: candidate.endsAtMs === null ? null : new Date(candidate.endsAtMs) };
    });
    return { hasSnapshot: true, verified: snapshot.verified, candidates };
}

export async function clearProviderPlanCandidatesInTx(tx: Tx, accountId: string): Promise<void> {
    await tx.planSubscriberOccupancy.deleteMany({ where: { subjectKind: "account", subjectId: accountId } });
    await forgetSubscriberInTx(tx, "account", accountId, new Date());
    await tx.simpleCache.deleteMany({ where: { key: { in: [keyFor(accountId), teamGraceKeyFor(accountId), yearlyPlusRenewalReceiptKey(accountId)] } } });
}

const TeamGraceSchema = z.object({ planId: z.string(), endsAtMs: z.number(), voiceBillingBlocked: z.boolean() });

export async function rememberTeamGraceInTx(tx: Tx, accountId: string, value: Readonly<{
    planId: string; endsAt: Date; voiceBillingBlocked: boolean;
}>): Promise<void> {
    const key = teamGraceKeyFor(accountId);
    const serialized = JSON.stringify({ planId: value.planId, endsAtMs: value.endsAt.getTime(), voiceBillingBlocked: value.voiceBillingBlocked });
    await tx.simpleCache.upsert({ where: { key }, create: { key, value: serialized }, update: { value: serialized } });
}

export async function readTeamGraceInTx(tx: Tx, accountId: string): Promise<Readonly<{
    planId: string; endsAt: Date; voiceBillingBlocked: boolean;
}> | null> {
    const row = await tx.simpleCache.findUnique({ where: { key: teamGraceKeyFor(accountId) }, select: { value: true } });
    if (!row) return null;
    let parsed: unknown;
    try { parsed = JSON.parse(row.value); } catch { return null; }
    const value = TeamGraceSchema.safeParse(parsed);
    if (!value.success) return null;
    const endsAt = new Date(value.data.endsAtMs);
    return Number.isFinite(endsAt.getTime()) ? { planId: value.data.planId, endsAt, voiceBillingBlocked: value.data.voiceBillingBlocked } : null;
}
