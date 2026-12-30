import * as React from 'react';
import { CLOUD_TEAM_MEMBER_LIMITS, HAPPIER_CLOUD_PLANS_CATALOG_V1, HAPPIER_CLOUD_YEARLY_PLUS_PRICE_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import type {
    AccountLimitsV1,
    AccountPlanResponseV1,
    PlanDefinitionV1,
    PlanIntervalV1,
} from '@happier-dev/protocol/plans/accountPlanV1';

import { PlanSupporterBody } from '@/components/settings/plans/PlanSupporterScreen';
import type { AccountPlanEntry } from '@/sync/domains/plans/accountPlanResource';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';

export const PLANS_SPECIMEN_STATES = ['plus', 'ended', 'free', 'selfhosted', 'lowering-one', 'lowering-several', 'yearly-offer', 'yearly-monthly', 'yearly', 'yearly-ending', 'yearly-no-estimate', 'yearly-only', 'yearly-granted', 'full'] as const;
export type PlansSpecimenState = (typeof PLANS_SPECIMEN_STATES)[number];

const DAY_MS = 86_400_000;

const limits = (overrides: Partial<AccountLimitsV1>): AccountLimitsV1 => ({
    ...HAPPIER_CLOUD_PLANS_CATALOG_V1.free.limits,
    ...overrides,
});

/** Happier Cloud's offer derived directly from the canonical protocol catalog. */
const CLOUD_PLANS: readonly PlanDefinitionV1[] = HAPPIER_CLOUD_PLANS_CATALOG_V1.config.plans.map((plan) => ({
    ...plan,
    prices: plan.prices.map((price) => ({ ...price, checkoutUrl: 'https://buy.example.test/plan' })),
}));

type Meter = NonNullable<AccountPlanResponseV1['quota']>['meters'][number];
const meter = (metric: Meter['metric'], used: number, limit: number): Meter =>
    ({ metric, used, baseLimit: limit, granted: 0, limit, remaining: Math.max(0, limit - used) });

/**
 * A Pro person with a month in progress whose Home scheduled lower limits for the first day of the month after
 * next: one limit that has a row, or that one, one more, and one that has no row on the page.
 */
function lowering(several: boolean, nowMs: number, cloud: AccountPlanResponseV1): AccountPlanResponseV1 {
    const pro = CLOUD_PLANS.find((plan) => plan.id === 'pro')!;
    const now = new Date(nowMs);
    const monthStart = (offset: number) => Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1);
    return {
        ...cloud,
        plan: { id: pro.id, name: pro.name, via: 'account', source: 'polar', endsAt: nowMs + 26 * DAY_MS, renews: true, graceEndsAt: null, overdue: false },
        // One extra managed server bought beyond the three the plan includes.
        limits: { ...pro.limits, managedServers: 4, serverMonitors: 25 },
        usage: { pinnedSessions: 212, artifactStorageBytes: 1_800_000_000, managedServers: 4, serverMonitors: 11 },
        quota: {
            period: new Date(monthStart(0)).toISOString().slice(0, 7),
            expiresAt: new Date(monthStart(1)).toISOString(),
            live: {
                connectedMachines: 12, concurrentAgents: 7, workflowRuns: 4, activeVoiceSessions: 0,
                extraAlwaysOnServers: 1, sandboxAvailableMillicredits: 20_000, sandboxIncludedMillicredits: 10_000, sandboxPurchasedMillicredits: 10_000, backupVaultBytesEstimate: 38_200_000_000,
                backupVaultMeasuredDay: new Date(nowMs - 2 * DAY_MS).toISOString().slice(0, 10),
            },
            meters: [
                meter('hosted_ingress_events', 14_200, 25_000),
                meter('analytics_events', 182_300, 250_000),
                meter('voice_seconds', 18 * 60, 60 * 60),
                meter('growth_crawl_pages', 1_240, 5_000),
                meter('growth_gsc_syncs', 9, 31),
                meter('growth_social_jobs', 14, 62),
            ],
        },
        upcomingChange: {
            effectiveAt: new Date(monthStart(2) + DAY_MS / 2).toISOString(),
            changes: [
                { path: 'plans.pro.limits.hostedIngressEventsPerMonth', from: 25_000, to: 20_000 },
                ...(several ? [
                    { path: 'plans.pro.limits.includedServerMonitors', from: 25, to: 20 },
                    { path: 'plans.pro.limits.subagentRetentionDays', from: 90, to: 60 },
                ] : []),
            ],
        },
    };
}

/** A Plus person's month: a sandbox balance left over, and the voice minutes their plan includes, where it does. */
function plusMonth(plan: AccountLimitsV1, nowMs: number): NonNullable<AccountPlanResponseV1['quota']> {
    const now = new Date(nowMs);
    const voiceMinutes = plan.voiceMinutesPerMonth ?? 0;
    return {
        period: now.toISOString().slice(0, 7),
        expiresAt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString(),
        live: {
            connectedMachines: 2, concurrentAgents: 1, workflowRuns: 0, activeVoiceSessions: 0,
            extraAlwaysOnServers: 0, sandboxAvailableMillicredits: 12_500, sandboxIncludedMillicredits: 0, sandboxPurchasedMillicredits: 12_500,
        },
        meters: voiceMinutes > 0 ? [meter('voice_seconds', 6 * 60, voiceMinutes * 60)] : [],
    };
}

/**
 * Plus sold by the month and the year: to a Free person, a monthly one, a yearly one, and one going back to monthly.
 * Also Plus sold by the year alone, and a person whose Home gave them Plus.
 */
function yearly(state: PlansSpecimenState, nowMs: number): AccountPlanResponseV1 {
    const base = response(state === 'yearly-offer' || state === 'yearly-only' ? 'free' : 'plus', nowMs);
    const { planId, ...price } = HAPPIER_CLOUD_YEARLY_PLUS_PRICE_V1;
    const pays = state === 'yearly' || state === 'yearly-ending' ? 'year' : 'month';
    return {
        ...base,
        plan: base.plan && {
            ...base.plan,
            ...(state === 'yearly-granted' ? { source: 'manual', endsAt: null, renews: false } : { interval: pays }),
            ...(pays === 'year' ? { endsAt: nowMs + 212 * DAY_MS } : {}),
            ...(state === 'yearly-ending' ? { nextInterval: 'month' as const } : {}),
        },
        offers: base.offers && {
            ...base.offers,
            billingReference: 'account',
            plans: base.offers.plans.map((plan) => plan.id === planId
                ? { ...plan, prices: state === 'yearly-only' ? [price] : [...plan.prices, price] } : plan),
        },
    };
}

/** What the Home answers before a change of plan or period, for the states that can make one. */
function estimate(state: PlansSpecimenState, data: AccountPlanResponseV1) {
    return async (planId: string, interval: PlanIntervalV1) => {
        if (state === 'yearly-no-estimate') return null;
        if (interval === 'year') return { amountMinor: 6_201, currency: 'usd' };
        if (planId === data.plan?.id) return { amountMinor: 0, currency: 'usd', startsAt: new Date(data.plan.endsAt!).toISOString() };
        return data.plan?.interval === 'year' ? { amountMinor: 0, currency: 'usd', creditMinor: 2_108 } : { amountMinor: 1_201, currency: 'usd' };
    };
}

const SAMPLE_COSTS_COVERED = { month: '2026-10', percent: 8 } as const;

const refuse = async () => ({ ok: false, errorCode: 'checkout_unavailable', error: 'checkout_unavailable' } as const);

/** A Free person on a Home whose Plus and Team seats take no new subscriptions (plan B "Beta full"). */
function full(nowMs: number): AccountPlanResponseV1 {
    const free = response('free', nowMs);
    return {
        ...free,
        offers: free.offers && {
            ...free.offers,
            plans: free.offers.plans.map((plan) => ({ ...plan, full: true })),
            teams: free.offers.teams && { ...free.offers.teams, full: true },
        },
    };
}

/** A person whose Plus was refunded a day ago: Free again, with Plus history limits for the rest of the grace. */
function ended(nowMs: number): AccountPlanResponseV1 {
    const free = response('free', nowMs);
    const plus = CLOUD_PLANS.find((plan) => plan.id === 'plus')!;
    const { sessionRetentionDays, subagentRetentionDays, toolOutputRetentionDays, pinnedSessions } = plus.limits;
    return {
        ...free,
        plan: { id: plus.id, name: plus.name, via: 'account', source: 'polar', endsAt: nowMs - DAY_MS, renews: false,
            graceEndsAt: nowMs + (HAPPIER_CLOUD_PLANS_CATALOG_V1.config.graceDays - 1) * DAY_MS, overdue: false },
        limits: { ...free.limits, sessionRetentionDays, subagentRetentionDays, toolOutputRetentionDays, pinnedSessions },
    };
}

function response(state: PlansSpecimenState, nowMs: number): AccountPlanResponseV1 {
    if (state.startsWith('yearly')) return yearly(state, nowMs);
    if (state === 'full') return full(nowMs);
    if (state === 'ended') return ended(nowMs);
    if (state === 'lowering-one' || state === 'lowering-several') {
        return lowering(state === 'lowering-several', nowMs, response('free', nowMs));
    }
    const supporterOffer = {
        ...HAPPIER_CLOUD_PLANS_CATALOG_V1.config.supporter!,
        checkoutUrls: { monthly: 'https://buy.example.test/monthly', once: 'https://buy.example.test/once' },
    };
    if (state === 'selfhosted') {
        return {
            plan: null,
            limits: limits({ sessionRetentionDays: null, pinnedSessions: null, artifactStorageBytes: null }),
            usage: { pinnedSessions: 12, artifactStorageBytes: null },
            supporter: { active: false, since: null, number: null, recurringSince: null },
            nextSupporterNumber: 43,
            supporterRing: false,
            offers: { baseLimits: null, graceDays: 0, plans: [], teams: null, supporter: supporterOffer, portalUrl: null },
        };
    }
    const plus = state === 'plus' ? CLOUD_PLANS.find((plan) => plan.id === 'plus')! : null;
    return {
        plan: plus
            ? { id: plus.id, name: plus.name, via: 'account', source: 'polar', endsAt: nowMs + 30 * DAY_MS, renews: true, graceEndsAt: null, overdue: false }
            : null,
        limits: plus ? { ...plus.limits, serverMonitors: plus.limits.includedServerMonitors } : limits({}),
        usage: { pinnedSessions: 31, artifactStorageBytes: 1_200_000_000, ...(plus?.limits.includedServerMonitors ? { serverMonitors: 2 } : {}) },
        ...(plus ? { quota: plusMonth(plus.limits, nowMs) } : {}),
        supporter: plus
            ? { active: true, since: nowMs - 200 * DAY_MS, number: 43, recurringSince: nowMs - 200 * DAY_MS }
            : { active: false, since: null, number: null, recurringSince: null },
        ...(plus ? {} : { nextSupporterNumber: 43 }),
        supporterRing: plus !== null,
        offers: {
            baseLimits: limits({}),
            graceDays: HAPPIER_CLOUD_PLANS_CATALOG_V1.config.graceDays,
            plans: [...CLOUD_PLANS],
            teams: HAPPIER_CLOUD_PLANS_CATALOG_V1.config.teams
                ? {
                    freeSeats: HAPPIER_CLOUD_PLANS_CATALOG_V1.config.teams.freeSeats,
                    paidSeatLimits: {
                        ...CLOUD_PLANS.find((plan) => plan.id === 'pro')!.limits,
                        ...CLOUD_TEAM_MEMBER_LIMITS,
                        hostedAnalyticsEventsPerMonth: HAPPIER_CLOUD_PLANS_CATALOG_V1.config.teams.hostedAnalyticsEventsPerMonthPooled,
                    },
                    limitsFromPlanId: HAPPIER_CLOUD_PLANS_CATALOG_V1.config.teams.limitsFromPlanId,
                    hostedAnalyticsEventsPerMonthPooled: HAPPIER_CLOUD_PLANS_CATALOG_V1.config.teams.hostedAnalyticsEventsPerMonthPooled,
                    seatPrices: [...HAPPIER_CLOUD_PLANS_CATALOG_V1.config.teams.seatPrices],
                }
                : null,
            supporter: supporterOffer,
            portalUrl: 'https://billing.example.test/portal',
        },
    };
}

/**
 * Settings › Plans with fixture plan reads (a self-hosted repo-dev has no Cloud offer to draw). Mounts the real page
 * body; the upgrade and Supporter sheets open from its own buttons.
 */
export function PlansSpecimen(props: Readonly<{ state: PlansSpecimenState }>) {
    const { state } = props;
    const { entry, loadSwitchEstimate } = React.useMemo(() => {
        const nowMs = Date.now();
        const fixture = response(state, nowMs);
        const data = fixture.plan?.source === 'polar'
            ? { ...fixture, plan: { ...fixture.plan, subscriptionId: 'sample-subscription' } }
            : fixture;
        return { entry: { data, status: 'ready', readAtMs: nowMs } satisfies AccountPlanEntry, loadSwitchEstimate: estimate(state, data) };
    }, [state]);
    // Sample prices must not start a change of the signed-in Account's own plan.
    const actions = React.useMemo(() => ({ ...createDefaultActionExecutor(), execute: refuse, executeConfirmed: refuse }), []);
    const paidPlans = state !== 'selfhosted';
    return <PlanSupporterBody plans={paidPlans} supporter entry={entry} loadSwitchEstimate={loadSwitchEstimate} actions={actions}
        paidPlans={paidPlans} isOfficialCloud={paidPlans} supporterRingVisible={entry.data.supporterRing} costsCovered={SAMPLE_COSTS_COVERED} />;
}
