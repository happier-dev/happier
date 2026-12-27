import { expect, it } from 'vitest';

import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';

import { preparePlanEditorChange, readPlanEditorState } from './planEditor';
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

it('rejects a root-level subscriber cap outside an override snapshot', () => {
    expect(readPlansConfig({
        HAPPIER_PLANS__CONFIG: 'cloud',
        HAPPIER_PLANS__OVERRIDES: JSON.stringify({ v: 1, active: {}, subscriberCaps: { plans: { plus: 0 } } }),
    })).toEqual({ ok: false, error: 'HAPPIER_PLANS__OVERRIDES is invalid' });
});

it('resets the active and scheduled intake policies with the other editable overrides', () => {
    const now = new Date('2027-01-01T00:00:00.000Z');
    const effectiveAt = '2027-02-15T00:00:00.000Z';
    const subscriberCaps = { plans: { plus: 0, pro: null }, team: 18 };
    const env = {
        HAPPIER_PLANS__CONFIG: 'cloud',
        HAPPIER_PLANS__OVERRIDES: JSON.stringify({
            v: 1, active: { graceDays: 2, subscriberCaps },
            scheduled: { effectiveAt, values: { graceDays: 1, subscriberCaps } },
        }),
    };
    const read = readPlanEditorState(env, now);
    expect(read).toMatchObject({ ok: true });
    if (!read.ok) throw new Error(read.error);
    expect(read.state.effective.plans.find(plan => plan.id === 'plus')?.maxActiveSubscribers).toBe(0);
    expect(read.state.effective.plans.find(plan => plan.id === 'pro')?.maxActiveSubscribers).toBeNull();
    expect(read.state.effective.teams?.maxActiveSubscribers).toBe(18);
    const changed = preparePlanEditorChange(read.state, { changes: [
        { path: 'plans.pro.limits.includedManagedServers', value: 10 },
    ], resetAll: true }, now);
    expect(changed).toMatchObject({ ok: true, state: { document: { scheduled: {
        effectiveAt, values: { graceDays: 1, plans: { pro: { includedManagedServers: 10 } } },
    } } } });
    if (!changed.ok) throw new Error(changed.error);
    const after = readPlansConfig({ ...env, HAPPIER_PLANS__OVERRIDES: JSON.stringify(changed.state.document) }, new Date(effectiveAt));
    expect(after).toMatchObject({ ok: true, config: { graceDays: 1 } });
    if (!after.ok || !after.config) throw new Error('Missing effective catalog');
    expect(after.config.plans.map(({ prices }) => prices)).toEqual(HAPPIER_CLOUD_PLANS_CONFIG_V1.plans.map(({ prices }) => prices));
    expect(after.config.plans.find(plan => plan.id === 'plus')?.maxActiveSubscribers).toBeUndefined();
    expect(after.config.teams?.maxActiveSubscribers).toBeUndefined();
});

it('schedules a change at a UTC time written without milliseconds', () => {
    const now = new Date('2027-01-01T00:00:00.000Z');
    const env = { HAPPIER_PLANS__CONFIG: 'cloud' };
    const read = readPlanEditorState(env, now);
    if (!read.ok) throw new Error(read.error);
    const changes = [{ path: 'plans.pro.limits.includedManagedServers', value: 10 }];

    const changed = preparePlanEditorChange(read.state, { changes, effectiveAt: '2027-02-15T03:04:05Z' }, now);
    expect(changed).toMatchObject({ ok: true, state: { document: { scheduled: { effectiveAt: '2027-02-15T03:04:05.000Z' } } } });
    if (!changed.ok) throw new Error(changed.error);
    const saved = { ...env, HAPPIER_PLANS__OVERRIDES: JSON.stringify(changed.state.document) };
    expect(readPlanEditorState(saved, now)).toMatchObject({
        ok: true, state: { scheduled: { effectiveAt: '2027-02-15T03:04:05.000Z' } },
    });

    expect(preparePlanEditorChange(read.state, { changes, effectiveAt: '2026-12-31T00:00:00Z' }, now))
        .toEqual({ ok: false, error: 'invalid_effective_at' });
});

it('inherits inline caps unless the sparse override supplies an explicit null', () => {
    const baseline = HAPPIER_CLOUD_PLANS_CONFIG_V1;
    const env = {
        HAPPIER_PLANS__CONFIG: JSON.stringify({
            ...baseline,
            plans: baseline.plans.map(plan => ({ ...plan, maxActiveSubscribers: 5 })),
            teams: { ...baseline.teams, maxActiveSubscribers: 6 },
        }),
        HAPPIER_PLANS__OVERRIDES: JSON.stringify({ v: 1, active: { subscriberCaps: { plans: { plus: null }, team: null } } }),
    };
    const read = readPlansConfig(env);
    expect(read).toMatchObject({ ok: true, config: { teams: { maxActiveSubscribers: null } } });
    if (!read.ok || !read.config) throw new Error('Missing effective catalog');
    expect(read.config.plans.find(plan => plan.id === 'plus')?.maxActiveSubscribers).toBeNull();
    expect(read.config.plans.find(plan => plan.id === 'pro')?.maxActiveSubscribers).toBe(5);
});
