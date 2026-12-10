import { describe, expect, it } from 'vitest';

import type { AccountLimitsV1, PlanDefinitionV1 } from '@happier-dev/protocol';

import { t } from '@/text';

import {
    buildPlanLadder,
    formatMinorAmount,
    formatPlanCheckoutActionError,
    formatPlanRestoreActionError,
    formatStorageBytes,
    monthlyPrice,
    nextPlanUp,
} from './planSurfaceCopy';

const limits = (overrides: Partial<AccountLimitsV1>): AccountLimitsV1 => ({
    sessionRetentionDays: null,
    subagentRetentionDays: null,
    toolOutputRetentionDays: null,
    pinnedSessions: null,
    artifactStorageBytes: null,
    ...overrides,
});

const plan = (id: string, amountMinor: number, pins: number): PlanDefinitionV1 => ({
    id,
    name: id === 'lite' ? 'Lite' : 'Plus',
    limits: limits({ pinnedSessions: pins }),
    prices: [{ interval: 'month', amountMinor, currency: 'usd' }],
});

describe('planSurfaceCopy', () => {
    it('draws exactly the offered plans, with Free only when the server publishes base limits', () => {
        const lite = plan('lite', 299, 100);
        const plus = plan('plus', 699, 500);

        const three = buildPlanLadder({ baseLimits: limits({ pinnedSessions: 50 }), plans: [lite, plus], currentPlanId: null });
        expect(three.map((column) => column.id)).toEqual(['free', 'lite', 'plus']);
        expect(three.map((column) => column.current)).toEqual([true, false, false]);
        expect(three[0]?.limits.pinnedSessions).toBe(50);

        const two = buildPlanLadder({ baseLimits: null, plans: [plus], currentPlanId: 'plus' });
        expect(two.map((column) => [column.id, column.current])).toEqual([['plus', true]]);
    });

    it('offers the next plan up from the current one and none above the top', () => {
        const ladder = buildPlanLadder({
            baseLimits: limits({}),
            plans: [plan('lite', 299, 100), plan('plus', 699, 500)],
            currentPlanId: 'lite',
        });
        expect(nextPlanUp(ladder)?.id).toBe('plus');
        expect(nextPlanUp(buildPlanLadder({ baseLimits: limits({}), plans: [plan('plus', 699, 500)], currentPlanId: 'plus' }))).toBeNull();
    });

    it('formats money from minor units and storage in the app\u2019s decimal units', () => {
        expect(formatMinorAmount(299, 'usd', 'en-US')).toBe('$2.99');
        expect(formatMinorAmount(300, 'usd', 'en-US')).toBe('$3');
        expect(formatMinorAmount(0, 'usd', 'en-US')).toBe('$0');
        expect(formatStorageBytes(500_000_000, 'en-US')).toBe('500\u00A0MB');
        expect(formatStorageBytes(1_000_000_000, 'en-US')).toBe('1\u00A0GB');
        expect(formatStorageBytes(5_000_000_000, 'en-US')).toBe('5\u00A0GB');
        expect(monthlyPrice(plan('plus', 699, 500))?.amountMinor).toBe(699);
    });
});

describe('plan facts', () => {
    const hosted = (overrides: Partial<AccountLimitsV1>): AccountLimitsV1 => limits({
        sessionRetentionDays: 30,
        pinnedSessions: 50,
        artifactStorageBytes: 500_000_000,
        ...overrides,
    });
    const priced = (id: string, name: string, amountMinor: number, overrides: Partial<AccountLimitsV1>): PlanDefinitionV1 => ({
        id,
        name,
        limits: hosted(overrides),
        prices: [{ interval: 'month', amountMinor, currency: 'usd' }],
    });

    it('prints the same server facts for every plan, with self-host and own key where a plan runs nothing for you', async () => {
        const { planPrintFacts } = await import('./planSurfaceCopy');
        const ladder = buildPlanLadder({
            baseLimits: hosted({}),
            plans: [
                priced('plus', 'Plus', 699, { sessionRetentionDays: 365, artifactStorageBytes: 5_000_000_000 }),
                priced('pro', 'Pro · Always-On', 1900, { sessionRetentionDays: 365, includedManagedServers: 3, voiceMinutesPerMonth: 60 }),
            ],
            currentPlanId: 'plus',
        });
        const facts = planPrintFacts(ladder);
        expect(facts.map((fact) => fact.id)).toEqual(['history', 'files', 'pins', 'servers', 'voice']);
        const values = (columnId: string) => facts.map((fact) => fact.value(ladder.find((column) => column.id === columnId)!.limits));
        expect(values('free')).toEqual(['30 days', '500 MB', '50', 'self-host', 'own key']);
        expect(values('pro')).toEqual(['1 year', '500 MB', '50', '3', '60 min/mo']);
    });

    it('says who every Happier Cloud plan is for, so a new catalog plan cannot ship without its line', async () => {
        const { HAPPIER_CLOUD_PLANS_CONFIG_V1: config, HAPPIER_CLOUD_FREE_LIMITS_V1 } = await import('@happier-dev/protocol/plans/happierCloudPlansCatalog');
        const { planAudienceLine } = await import('./planSurfaceCopy');
        const ladder = buildPlanLadder({ baseLimits: HAPPIER_CLOUD_FREE_LIMITS_V1, plans: config.plans, currentPlanId: null });
        const lines = ladder.map(planAudienceLine);
        expect(lines.every((line) => typeof line === 'string' && line.length > 0)).toBe(true);
        expect(new Set(lines).size).toBe(lines.length);
        expect(planAudienceLine(buildPlanLadder({ baseLimits: null, plans: [plan('studio', 4900, 10)], currentPlanId: null })[0]!)).toBeNull();
    });

    it('leaves out a fact no plan on this server carries, and compares every limit the server sends', async () => {
        const { planCompareRows, planPrintFacts } = await import('./planSurfaceCopy');
        const bare = buildPlanLadder({ baseLimits: limits({ sessionRetentionDays: 60, pinnedSessions: 50 }), plans: [plan('plus', 699, 500)], currentPlanId: null });
        expect(planPrintFacts(bare).map((fact) => fact.id)).toEqual(['history', 'pins']);

        const rich = buildPlanLadder({
            baseLimits: hosted({}),
            plans: [priced('pro', 'Pro', 1900, { includedManagedServers: 3, includedServerMonitors: 25, voiceMinutesPerMonth: 60, toolOutputRetentionDays: 90 })],
            currentPlanId: null,
        });
        expect(planCompareRows(rich).map((row) => row.id)).toEqual(['history', 'subagents', 'toolOutputs', 'pins', 'files', 'servers', 'monitors', 'voice']);
    });

    it('compares the capacity each Happier Cloud plan sends: machines, agents at once, Always-On events, servers and hosted analytics', async () => {
        const { HAPPIER_CLOUD_PLANS_CATALOG_V1: catalog } = await import('@happier-dev/protocol');
        const { planCompareRows } = await import('./planSurfaceCopy');
        const ladder = buildPlanLadder({ baseLimits: catalog.free.limits, plans: catalog.config.plans, currentPlanId: null });
        const rows = planCompareRows(ladder);
        const ids = rows.map((row) => row.id);
        expect(ids).toEqual(expect.arrayContaining(['machines', 'agents', 'servers', 'alwaysOnEvents', 'analytics']));
        const column = (id: string) => rows.map((row) => [row.id, row.value(ladder.find((entry) => entry.id === id)!.limits)]);
        const pro = Object.fromEntries(column('pro'));
        const free = Object.fromEntries(column('free'));
        expect([pro.machines, pro.agents, pro.servers, pro.alwaysOnEvents]).toEqual(['50', '250', '3', '25,000/mo']);
        expect(pro.analytics).toBe(`${catalog.analytics.pro.eventsPerMonth.toLocaleString('en-US')}/mo`);
        // A plan that runs none of a hosted allowance reads self-host, never a zero.
        expect([free.machines, free.agents, free.servers, free.alwaysOnEvents, free.analytics]).toEqual(['15', '30', 'self-host', '1,000/mo', 'self-host']);

        // A server that sends none of these capacities has no rows for them.
        const bare = buildPlanLadder({ baseLimits: limits({ sessionRetentionDays: 60, pinnedSessions: 50 }), plans: [plan('plus', 699, 500)], currentPlanId: null });
        expect(planCompareRows(bare).map((row) => row.id)).not.toEqual(expect.arrayContaining(['machines']));
        expect(planCompareRows(bare).some((row) => ['machines', 'agents', 'alwaysOnEvents', 'analytics'].includes(row.id))).toBe(false);
    });

    it('compares the Growth allowances where a plan includes them, each fact naming the one limit it reads', async () => {
        const { HAPPIER_CLOUD_PLANS_CATALOG_V1: catalog } = await import('@happier-dev/protocol');
        const { planCompareRows, planFacts } = await import('./planSurfaceCopy');
        const ladder = buildPlanLadder({ baseLimits: catalog.free.limits, plans: catalog.config.plans, currentPlanId: null });
        const pro = ladder.find((entry) => entry.id === 'pro')!.limits;
        const growth = planCompareRows(ladder).filter((row) => ['crawl', 'searchConsole', 'social'].includes(row.id));
        expect(growth.map((row) => [row.id, row.limit, row.value(pro)])).toEqual([
            ['crawl', 'growthCrawlPagesPerMonth', `${pro.growthCrawlPagesPerMonth!.toLocaleString('en-US')}/mo`],
            ['searchConsole', 'growthGscSyncsPerMonth', `${pro.growthGscSyncsPerMonth!.toLocaleString('en-US')}/mo`],
            ['social', 'growthSocialJobsPerMonth', `${pro.growthSocialJobsPerMonth!.toLocaleString('en-US')}/mo`],
        ]);
        // No two facts read the same limit: an editor's row is found by its limit.
        const read = Object.values(planFacts()).map((fact) => fact.limit);
        expect(new Set(read).size).toBe(read.length);

        const bare = buildPlanLadder({ baseLimits: limits({ sessionRetentionDays: 60, pinnedSessions: 50 }), plans: [plan('plus', 699, 500)], currentPlanId: null });
        expect(planCompareRows(bare).some((row) => ['crawl', 'searchConsole', 'social'].includes(row.id))).toBe(false);
    });

    it('says what changes between two plans: only limits that differ, the printed facts first and the rest behind the disclosure', async () => {
        const { HAPPIER_CLOUD_PLANS_CATALOG_V1: catalog } = await import('@happier-dev/protocol');
        const { planChangeRows } = await import('./planSurfaceCopy');
        const ladder = buildPlanLadder({ baseLimits: catalog.free.limits, plans: catalog.config.plans, currentPlanId: 'pro' });
        const column = (id: string) => ladder.find((entry) => entry.id === id)!;
        const ids = (rows: readonly { id: string }[]) => rows.map((row) => row.id);

        // Pro and Plus both keep a year of history and 5 GB of files: neither is a change.
        const toPlus = planChangeRows(column('pro'), column('plus'));
        expect(ids(toPlus.atRest)).toEqual(['pins', 'servers', 'voice']);
        expect(ids(toPlus.more)).toEqual(['subagents', 'toolOutputs', 'machines', 'agents', 'monitors', 'alwaysOnEvents', 'voiceSessions', 'automationRuns', 'analytics', 'crawl', 'searchConsole', 'social']);

        const toFree = planChangeRows(column('pro'), column('free'));
        expect(ids(toFree.atRest)).toEqual(['history', 'files', 'pins', 'servers', 'voice']);

        // Where none of the printed facts moves, the changes themselves are the list; one more change is not worth a disclosure.
        const base = column('plus');
        const moreMachines = { ...base, id: 'custom', limits: { ...base.limits, registeredPersistentMachinesMax: 40, concurrentInteractiveRuns: 200 } };
        expect(planChangeRows(base, moreMachines)).toMatchObject({ atRest: [{ id: 'machines' }, { id: 'agents' }], more: [] });
        const onePlus = { ...base, id: 'custom', limits: { ...base.limits, pinnedSessions: 600, registeredPersistentMachinesMax: 40 } };
        expect(ids(planChangeRows(base, onePlus).atRest)).toEqual(['pins', 'machines']);
        expect(planChangeRows(base, onePlus).more).toEqual([]);

        // The same limits change nothing.
        expect(planChangeRows(base, base)).toEqual({ atRest: [], more: [] });
    });
});

describe('Restore purchases outcome', () => {
    it('says the store could not restore when billing.restore refuses as unavailable, and a check failure otherwise', () => {
        expect(formatPlanRestoreActionError('billing_restore_unavailable')).toBe(t('planSurface.restoreUnavailable'));
        expect(formatPlanRestoreActionError('plans_unavailable')).toBe(t('planSurface.checkFailed'));
        expect(formatPlanRestoreActionError(undefined)).toBe(t('planSurface.checkFailed'));
        expect(t('planSurface.restoreUnavailable')).not.toBe(t('planSurface.checkFailed'));
    });
});

describe('Beta full plans (U3)', () => {
    it('carries a full plan into its ladder column and says a refused checkout is full', () => {
        const ladder = buildPlanLadder({
            baseLimits: null,
            plans: [{ ...plan('plus', 699, 500), full: true }, plan('lite', 299, 100)],
            currentPlanId: null,
        });
        expect(ladder.map((column) => [column.id, column.full])).toEqual([['plus', true], ['lite', false]]);
        expect(formatPlanCheckoutActionError('plan_capacity_reached')).toBe(t('planSurface.planFullRefusal'));
        expect(t('planSurface.planFullRefusal')).not.toBe(formatPlanCheckoutActionError('checkout_open_failed'));
    });
});
