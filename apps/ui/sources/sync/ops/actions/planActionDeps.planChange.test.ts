import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import { BILLING_PLAN_CHANGE_ACTION_ID_V1 } from '@happier-dev/protocol/actions';
import { BILLING_PLAN_CHANGE_PATH_V1, BillingPlanChangeInputV1Schema, type AccountPlanResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';

await initializeRealAppRuntimeForTests();

it('refreshes the held Account plan when a billed change is unconfirmed', async () => {
    const { captureLazyActionAccountContext } = await import('./actionAccountContext');
    const { createPlanActionDeps } = await import('./planActionDeps');
    const { getAccountPlanEntry, loadAccountPlan } = await import('@/sync/domains/plans/accountPlanResource');
    let plan: NonNullable<AccountPlanResponseV1['plan']> = {
        id: 'entry', name: 'Entry', via: 'account', source: 'polar',
        subscriptionId: 'sub-plan', interval: 'month', endsAt: Date.UTC(2027, 5, 1),
        renews: true, graceEndsAt: null, overdue: false,
    };
    const fixture = await serveAccountHomes({
        homes: [{ key: 'home', serverUrl: 'https://plan-readback.example.test', accountId: 'plan-account' }],
        route: ({ path, method, body }) => {
            if (path === '/v1/account/plan' && method === 'GET') {
                return Response.json({
                    plan,
                    limits: { sessionRetentionDays: 60, subagentRetentionDays: 7, toolOutputRetentionDays: null, pinnedSessions: 50, artifactStorageBytes: null },
                    usage: { pinnedSessions: 3, artifactStorageBytes: null },
                    supporter: { active: false, since: null, number: null, recurringSince: null },
                    supporterRing: false,
                } satisfies AccountPlanResponseV1);
            }
            if (path === BILLING_PLAN_CHANGE_PATH_V1 && method === 'POST') {
                expect(BillingPlanChangeInputV1Schema.parse(body)).toMatchObject({ offerId: 'plus' });
                plan = { ...plan, id: 'plus', name: 'Plus' };
                return Response.json({ error: 'plan_change_unconfirmed' }, { status: 503 });
            }
        },
    });
    try {
        await loadAccountPlan();
        const shown = getAccountPlanEntry().data?.plan;
        expect(shown?.id).toBe('entry');
        if (!shown?.subscriptionId) throw new Error('The plan did not identify its subscription');
        const account = await captureLazyActionAccountContext(fixture.homes.home!.id);
        try {
            const change = createPlanActionDeps(account)[BILLING_PLAN_CHANGE_ACTION_ID_V1]!;
            const result = await change({
                input: { offerId: 'plus', reviewedSource: {
                    subscriptionId: shown.subscriptionId, planId: shown.id, interval: shown.interval ?? 'month',
                    endsAt: shown.endsAt, renews: shown.renews,
                } },
                context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } },
            });
            expect(result).toMatchObject({ ok: false, errorCode: 'plan_change_unconfirmed' });
            expect(getAccountPlanEntry().data?.plan?.id).toBe('plus');
        } finally {
            account.dispose();
        }
    } finally {
        await fixture.dispose();
    }
});
