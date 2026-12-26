import { isServerFeatureEnabledForRequest } from "@/app/features/catalog/serverFeatureGate";
import {
    type HomeEconomicsAnalysisInputV1,
    type HomeEconomicsAnalysisV1,
} from '@happier-dev/protocol/home/economics';

import {
    AlwaysOnAddOnV1Schema, NATIVE_PLAN_STORES_V1, readPlanStoreProductId,
} from '@happier-dev/protocol/plans/accountPlanV1';

import { isBackupVaultProductKind, listMappedPolarAccountPlanProducts } from '@/app/billing/polarProductFacts';
import { listBackupVaultPolarProductIds, readBackupVaultConfig } from '@/app/plans/backupVaultConfig';
import { readVoicePacksConfig } from '@/app/voice/voicePacksConfig';
import { readPlansConfig } from '@/app/plans/plansConfig';
import { ACCOUNT_DISPLAY_PROFILE_SELECT, projectAccountDisplayProfileV1 } from '@/app/account/profile/accountDisplayProfile';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

import { readCohortSignupsInTx } from './operatorEconomicsCohorts';
import {
    projectOperatorEconomicsSubjects,
    readOperatorEconomicsAccountsWithPositiveRevenueInTx,
    readOperatorEconomicsPeriodInTx,
} from './operatorEconomicsRead';
import { readSubscriptionMonthsInTx } from './operatorEconomicsSubscriptions';

type Subjects = ReturnType<typeof projectOperatorEconomicsSubjects>;
type Subject = NonNullable<ReturnType<Subjects['get']>>;
type Revenue = Omit<Subject['revenue'][number], 'product'>;
type Product = NonNullable<Subject['revenue'][number]['product']>;
type CostFacts = Pick<Subject, 'cost' | 'costsPartial'>;
type AccountAnalysis = Extract<HomeEconomicsAnalysisV1, { view: 'accounts' }>;
type RankedAccount = AccountAnalysis['accounts'][number];
type IncomparableAccount = NonNullable<AccountAnalysis['incomparable']>[number];

function compareCostsToRevenue(subjects: Subjects, rankedAccounts?: RankedAccount[], incomparable?: IncomparableAccount[]) {
    let accountsAboveRevenue = 0;
    let payingAccountsAboveRevenue = 0;
    let incomparableAccounts = 0;
    let accountsWithPartialCosts = 0;
    let feesEstimated = false;
    for (const subject of subjects.values()) {
        const { accountId, cost, revenue } = subject;
        feesEstimated ||= revenue.some(row => row.feeEstimated);
        if (!accountId) continue;
        if (subject.costsPartial) accountsWithPartialCosts += 1;
        const nonUsd = revenue.some(row => row.currency !== 'usd');
        if (!cost || nonUsd) {
            incomparableAccounts += 1;
            incomparable?.push({ accountId, paying: subject.paying, reason: nonUsd ? 'non_usd_revenue' : 'missing_costs' });
            continue;
        }
        const netRevenue = revenue[0];
        const netRevenueCents = netRevenue?.netCents ?? 0;
        const lossCents = cost.totalCents - netRevenueCents;
        if (lossCents > 0) {
            accountsAboveRevenue += 1;
            if (subject.paying) payingAccountsAboveRevenue += 1;
        }
        rankedAccounts?.push({ accountId, paying: subject.paying, costCents: cost.totalCents, netRevenueCents, lossCents,
            feeEstimated: netRevenue?.feeEstimated ?? false, measuredMask: cost.measuredMask });
    }
    return { accountsAboveRevenue, payingAccountsAboveRevenue, incomparableAccounts, accountsWithPartialCosts, feesEstimated };
}

type PlanGroup = Extract<HomeEconomicsAnalysisV1, { view: 'byPlan' }>['groups'][number];
type CohortGroup = Extract<HomeEconomicsAnalysisV1, { view: 'cohorts' }>['groups'][number];
type GroupKey = Pick<PlanGroup, 'key' | 'attribution'>;
type GroupTotals = Omit<PlanGroup, 'revenue'> & { revenue: Map<string, Revenue> };

function emptyGroup(identity: GroupKey): GroupTotals {
    return { ...identity, observedAccounts: 0, accountsWithPositiveRevenue: 0,
        revenue: new Map(), recordedCostCents: null, costsPartial: false };
}

function addToGroup(group: GroupTotals, accountId: string | null, revenue: readonly Revenue[], costFacts?: CostFacts) {
    if (accountId !== null) {
        group.observedAccounts += 1;
        if (revenue.some(row => row.grossCents > 0)) group.accountsWithPositiveRevenue += 1;
    }
    if (costFacts?.cost) group.recordedCostCents = (group.recordedCostCents ?? 0) + costFacts.cost.totalCents;
    group.costsPartial ||= costFacts?.costsPartial ?? true;
    for (const row of revenue) {
        const previous = group.revenue.get(row.currency);
        group.revenue.set(row.currency, previous ? {
            currency: row.currency,
            grossCents: previous.grossCents + row.grossCents,
            feeCents: previous.feeCents + row.feeCents,
            netCents: previous.netCents + row.netCents,
            feeEstimated: previous.feeEstimated || row.feeEstimated,
        } : row);
    }
}

function finishGroup(group: GroupTotals): PlanGroup {
    return { ...group, revenue: [...group.revenue.values()].sort((a, b) => a.currency.localeCompare(b.currency)) };
}

async function readObservedAccounts(tx: Tx, subjects: ReadonlyMap<string | null, Subject>) {
    const accountIds = [...subjects.keys()].filter((id): id is string => id !== null);
    const accounts = new Map<string, { plan: string | null; createdAt: Date }>();
    for (const ids of portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: 0 })) {
        // oxlint-disable-next-line perf-wall/no-prisma-await-in-loop -- One set read per provider bind-limit chunk.
        const rows = await tx.account.findMany({ where: { id: { in: [...ids] } },
            select: { id: true, plan: true, createdAt: true } });
        for (const { id, ...account } of rows) accounts.set(id, account);
    }
    return accounts;
}

function readPlanGroupResolver(env: NodeJS.ProcessEnv) {
    const read = readPlansConfig(env);
    const config = read.ok ? read.config : null;
    const plans = config?.plans ?? [];
    const polarPlans = new Map(plans.map(plan => [plan.id, plan.id]));
    if (config?.teams) {
        polarPlans.set('team', 'team');
        if (config.teams.polarProductId) polarPlans.set(config.teams.polarProductId, 'team');
    }
    for (const { productId, planId } of listMappedPolarAccountPlanProducts(config)) polarPlans.set(productId, planId);
    const addOns = new Map<string, string>([['supporter', 'supporter']]);
    for (const id of Object.values(config?.supporter?.polarProductIds ?? {})) {
        if (id) addOns.set(id, 'supporter');
    }
    for (const key of AlwaysOnAddOnV1Schema.options) {
        addOns.set(key, key);
        const id = config?.alwaysOn?.[key].polarProductId;
        if (id) addOns.set(id, key);
    }
    const vault = readBackupVaultConfig(env);
    if (vault.ok && vault.config) {
        for (const id of listBackupVaultPolarProductIds(vault.config)) addOns.set(id, 'backup_vault');
    }
    const voice = readVoicePacksConfig(env);
    if (voice.ok) {
        for (const pack of voice.config?.packs ?? []) addOns.set(pack.polarProductId, 'voice_pack');
    }
    const nativePlans = new Map<string, string | null>();
    for (const plan of plans) {
        for (const price of plan.prices) {
            for (const store of NATIVE_PLAN_STORES_V1) {
                const productId = readPlanStoreProductId(price, store);
                if (productId) {
                    const previousPlan = nativePlans.get(productId);
                    nativePlans.set(productId, previousPlan === undefined || previousPlan === plan.id ? plan.id : null);
                }
            }
        }
    }
    return (product: Product | undefined, currentPlan: string | null | undefined): GroupKey => {
        const key = product?.featureKey;
        if (key && product?.provider === 'polar') {
            const plan = polarPlans.get(key);
            if (plan) return { key: plan, attribution: 'paymentPlan' };
            const addOn = addOns.get(key) ?? (isBackupVaultProductKind(key) ? 'backup_vault' : undefined);
            if (addOn) return { key: addOn, attribution: 'addOn' };
        }
        const native = key && product?.provider === 'revenuecat' ? nativePlans.get(key) : undefined;
        return native
            ? { key: native, attribution: 'paymentPlan' }
            : { key: currentPlan ?? null, ...(currentPlan !== undefined ? { attribution: 'currentPlan' } : {}) };
    };
}

async function groupByPlan(tx: Tx, subjects: ReadonlyMap<string | null, Subject>, env: NodeJS.ProcessEnv): Promise<PlanGroup[]> {
    const accounts = await readObservedAccounts(tx, subjects);
    const resolveGroup = readPlanGroupResolver(env);
    const groups = new Map<string, GroupTotals>();
    function groupFor(identity: GroupKey) {
        const id = JSON.stringify([identity.key, identity.attribution]);
        const group = groups.get(id) ?? emptyGroup(identity);
        groups.set(id, group);
        return group;
    }
    for (const subject of subjects.values()) {
        const { accountId, revenue, cost } = subject;
        const currentPlan = accountId === null ? undefined : accounts.get(accountId)?.plan;
        type Assigned = { revenue: Revenue[]; costFacts?: CostFacts };
        const assigned = new Map<GroupTotals, Assigned>();
        for (const { product, ...row } of revenue) {
            const group = groupFor(resolveGroup(product, currentPlan));
            const bucket: Assigned = assigned.get(group) ?? { revenue: [] };
            bucket.revenue.push(row);
            assigned.set(group, bucket);
        }
        if (cost) {
            const group = groupFor(resolveGroup(undefined, currentPlan));
            const bucket: Assigned = assigned.get(group) ?? { revenue: [] };
            bucket.costFacts = subject;
            assigned.set(group, bucket);
        }
        for (const [group, assignedFacts] of assigned) addToGroup(group, accountId, assignedFacts.revenue, assignedFacts.costFacts);
    }
    return [...groups.values()].sort((a, b) => (a.key ?? '').localeCompare(b.key ?? '')
        || (a.attribution ?? '').localeCompare(b.attribution ?? '')).map(finishGroup);
}

async function groupByCohort(tx: Tx, subjects: ReadonlyMap<string | null, Subject>, fromDay: string, toDay: string): Promise<CohortGroup[]> {
    const accounts = await readObservedAccounts(tx, subjects);
    const groups = new Map<string | null, GroupTotals>();
    let firstMonth = fromDay.slice(0, 7);
    for (const subject of subjects.values()) {
        const { accountId, revenue } = subject;
        const account = accountId === null ? undefined : accounts.get(accountId);
        const key = account?.createdAt.toISOString().slice(0, 7) ?? null;
        if (key !== null && key < firstMonth) firstMonth = key;
        const group = groups.get(key) ?? emptyGroup({ key });
        addToGroup(group, accountId, revenue, subject);
        groups.set(key, group);
    }
    const signups = await readCohortSignupsInTx(tx, firstMonth, toDay);
    for (const month of signups.keys()) {
        if (!groups.has(month)) groups.set(month, emptyGroup({ key: month }));
    }
    return [...groups.values()].sort((a, b) => (a.key ?? '').localeCompare(b.key ?? '')).map(group => {
        const counts = group.key !== null ? signups.get(group.key) : undefined;
        return {
            ...finishGroup(group),
            ...counts,
            // The ledger records money, and the current entitlement cannot recover past access and renewals.
            churnedAccounts: counts?.convertedAccounts === 0 ? 0 : null,
        };
    });
}

/** Projects the admitted tab from the same corrected period facts as Account detail and CSV.
 * Account rankings include their display profiles from the same read snapshot.
 */
export function readOperatorEconomicsAnalysisInTx(
    tx: Tx, input: HomeEconomicsAnalysisInputV1 & { view: 'byPlan' | 'cohorts' }, env: NodeJS.ProcessEnv,
): Promise<Extract<HomeEconomicsAnalysisV1, { view: 'byPlan' | 'cohorts' }>>;
export function readOperatorEconomicsAnalysisInTx(
    tx: Tx, input: HomeEconomicsAnalysisInputV1, env: NodeJS.ProcessEnv,
): Promise<HomeEconomicsAnalysisV1>;
export async function readOperatorEconomicsAnalysisInTx(
    tx: Tx, input: HomeEconomicsAnalysisInputV1, env: NodeJS.ProcessEnv,
): Promise<HomeEconomicsAnalysisV1> {
    const { fromDay, toDay, view } = input;
    if (view === 'overview') {
        const accountsWithPositiveRevenue = await readOperatorEconomicsAccountsWithPositiveRevenueInTx(tx, fromDay, toDay);
        return { view, accountsWithPositiveRevenue };
    }
    const period = await readOperatorEconomicsPeriodInTx(tx, fromDay, toDay, undefined, view === 'byPlan', { includeFixedCosts: false });
    const subjects = projectOperatorEconomicsSubjects(period);
    switch (view) {
        case 'byPlan':
            return { view, groups: await groupByPlan(tx, subjects, env),
                subscriptions: await readSubscriptionMonthsInTx(tx, fromDay, toDay) };
        case 'cohorts':
            return { view, groups: await groupByCohort(tx, subjects, fromDay, toDay) };
        case 'accounts': {
            const accounts: RankedAccount[] = [];
            const incomparable: IncomparableAccount[] = [];
            const { incomparableAccounts } = compareCostsToRevenue(subjects, accounts, incomparable);
            accounts.sort((a, b) => b.lossCents - a.lossCents || a.accountId.localeCompare(b.accountId));
            incomparable.sort((a, b) => a.accountId.localeCompare(b.accountId));
            const orderedIds = [...accounts, ...incomparable].map(account => account.accountId);
            const profiles = new Map<string, NonNullable<RankedAccount['profile']>>();
            const supporterEnabled = isServerFeatureEnabledForRequest('supporter', env);
            for (const ids of portableQueryChunks({ values: orderedIds, bindingsPerValue: 1, fixedBindings: 0 })) {
                // oxlint-disable-next-line perf-wall/no-prisma-await-in-loop -- One set read per provider bind-limit chunk.
                const rows = await tx.account.findMany({
                    where: { id: { in: [...ids] } },
                    select: ACCOUNT_DISPLAY_PROFILE_SELECT,
                });
                for (const row of rows) profiles.set(row.id, projectAccountDisplayProfileV1(row, supporterEnabled));
            }
            const withProfile = <T extends { accountId: string }>(account: T) => {
                const profile = profiles.get(account.accountId);
                return profile ? { ...account, profile } : account;
            };
            return {
                view,
                accounts: accounts.map(withProfile),
                incomparableAccounts,
                ...(incomparable.length > 0 ? { incomparable: incomparable.map(withProfile) } : {}),
            };
        }
        case 'alerts':
            return { view, ...compareCostsToRevenue(subjects) };
    }
}

export function readOperatorEconomicsAnalysis(
    input: HomeEconomicsAnalysisInputV1 & { view: 'byPlan' | 'cohorts' }, env: NodeJS.ProcessEnv,
): Promise<Extract<HomeEconomicsAnalysisV1, { view: 'byPlan' | 'cohorts' }>>;
export function readOperatorEconomicsAnalysis(
    input: HomeEconomicsAnalysisInputV1, env: NodeJS.ProcessEnv,
): Promise<HomeEconomicsAnalysisV1>;
export async function readOperatorEconomicsAnalysis(
    input: HomeEconomicsAnalysisInputV1, env: NodeJS.ProcessEnv,
): Promise<HomeEconomicsAnalysisV1> {
    return await inReadSnapshot(
        tx => readOperatorEconomicsAnalysisInTx(tx, input, env),
        input.view === 'overview' ? { singleStatementRead: true } : undefined,
    );
}
