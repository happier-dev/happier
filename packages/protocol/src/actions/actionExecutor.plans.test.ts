import { expect, it } from 'vitest';

import { createActionExecutor, type ActionExecutorDeps } from './actionExecutor.js';
import { PLANS_RESET_REDEEM_ACTION_ID } from './actionIds.js';
import { getActionSpec } from './actionSpecs.js';
import { bindHomeDomainActionHttpRequestV1 } from './homeDomainActionFamily.js';
import { AccountPlanResponseV1Schema } from '../plans/accountPlanV1.js';

const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;

it('registers reset redemption as an approved Account Action over the redemption route', () => {
    const spec = getActionSpec(PLANS_RESET_REDEEM_ACTION_ID);
    expect(spec).toMatchObject({ executionPlacement: 'account', requiredAuthority: 'account_automation',
        approval: { result: 'required' },
        serverTransport: { method: 'POST', path: '/v1/account/plan/resets/redeem' } });
    expect(spec.surfaces.agent).toBe(true);
});

it('asks before external MCP can consume a personal plan reset under default policy', async () => {
    const executor = createActionExecutor({} as ActionExecutorDeps);
    await expect(executor.execute(PLANS_RESET_REDEEM_ACTION_ID, { grantId: 'personal-reset' }, {
        surface: 'mcp', authority: 'account_automation',
    })).resolves.toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
});

it('settles local checkout with a typed refusal when the requested offer is unavailable', async () => {
    const executor = createActionExecutor({
        planActions: {
            'billing.checkout.open': async ({ input }) => input.offerId === 'plus'
                ? { opened: true }
                : { ok: false, error: 'checkout_unavailable', errorCode: 'checkout_unavailable' },
        },
    } as ActionExecutorDeps);

    expect(await executor.execute('billing.checkout.open', { offerId: 'plus', interval: 'month' }, context))
        .toEqual({ ok: true, result: { opened: true } });
    expect(await executor.execute('billing.checkout.open', { offerId: 'retired', interval: 'month' }, context))
        .toMatchObject({ ok: false, errorCode: 'checkout_unavailable' });
});

it('reads the requester’s own Account plan through the same Home transport on every surface the UI has', async () => {
    const spec = getActionSpec('account.plan.get');
    expect(spec).toMatchObject({ executionPlacement: 'account', requiredAuthority: 'account_automation',
        sideEffectClass: 'read', serverTransport: { method: 'GET', path: '/v1/account/plan' } });
    expect(spec.surfaces).toMatchObject({ ui: true, agent: true, mcp: true, cli: true });
    const limits = { sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null,
        pinnedSessions: null, artifactStorageBytes: null };
    const plan = { plan: null, limits, usage: { pinnedSessions: 0, artifactStorageBytes: null },
        supporter: { active: false, since: null, number: null, recurringSince: null }, supporterRing: false };
    const requests: unknown[] = [];
    const executor = createActionExecutor({
        homeDomainAction: async ({ actionId, input }) => {
            requests.push(bindHomeDomainActionHttpRequestV1(actionId, input));
            return plan;
        },
    } as ActionExecutorDeps);
    for (const surface of ['ui', 'cli', 'agent', 'mcp'] as const) {
        const ctx = surface === 'ui' || surface === 'cli'
            ? { surface, authority: 'present_user', actionCaller: { kind: 'host' } } as const
            : { surface, authority: 'account_automation' } as const;
        const result = await executor.execute('account.plan.get', {}, ctx);
        expect(result, surface).toEqual({ ok: true, result: AccountPlanResponseV1Schema.parse(plan) });
        // The input names no Account: the Home answers for the authenticated requester only.
        expect(await executor.execute('account.plan.get', { accountId: 'someone-else' }, ctx))
            .toMatchObject({ ok: false });
    }
    expect(requests).toEqual(Array(4).fill({ method: 'GET', path: '/v1/account/plan', body: undefined }));
});
