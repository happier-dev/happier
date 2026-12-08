import { expect, it } from 'vitest';

import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';

import { readPlansConfig } from './plansConfig';

it('layers a saved limit and grace override over the Cloud catalog without changing prices', () => {
    const baseline = HAPPIER_CLOUD_PLANS_CONFIG_V1;
    const pro = baseline.plans.find(plan => plan.id === 'pro');
    if (!pro) throw new Error('missing Pro catalog plan');
    const result = readPlansConfig({
        HAPPIER_PLANS__CONFIG: 'cloud',
        HAPPIER_PLANS__OVERRIDES: JSON.stringify({ v: 1, active: {
            graceDays: baseline.graceDays + 1,
            plans: { pro: { includedManagedServers: (pro.limits.includedManagedServers ?? 0) + 1 } },
        } }),
    });
    expect(result.ok).toBe(true);
    if (!result.ok || !result.config) return;
    expect(result.config.graceDays).toBe(baseline.graceDays + 1);
    expect(result.config.plans.find(plan => plan.id === 'pro')?.limits.includedManagedServers)
        .toBe((pro.limits.includedManagedServers ?? 0) + 1);
    expect(result.config.plans.find(plan => plan.id === 'pro')?.prices).toEqual(pro.prices);
});

it('uses the scheduled sparse override only at its effective time', () => {
    const raw = JSON.stringify({ v: 1, active: { graceDays: 2 }, scheduled: {
        effectiveAt: '2027-01-05T00:00:00.000Z', values: { graceDays: 1 },
    } });
    const env = { HAPPIER_PLANS__CONFIG: 'cloud', HAPPIER_PLANS__OVERRIDES: raw };
    const before = readPlansConfig(env, new Date('2027-01-04T23:59:59.000Z'));
    const after = readPlansConfig(env, new Date('2027-01-05T00:00:00.000Z'));
    expect(before.ok && before.config?.graceDays).toBe(2);
    expect(after.ok && after.config?.graceDays).toBe(1);
});

it('refuses an override that changes a plan identity or price', () => {
    const result = readPlansConfig({ HAPPIER_PLANS__CONFIG: 'cloud',
        HAPPIER_PLANS__OVERRIDES: JSON.stringify({ v: 1, active: { plans: { pro: { prices: [] } } } }),
    });
    expect(result.ok).toBe(false);
});
