import { expect, it } from 'vitest';

import { createActionExecutor, type ActionExecutorDeps } from './actionExecutor.js';
import { PLANS_RESET_REDEEM_ACTION_ID } from './actionIds.js';
import { getActionSpec } from './actionSpecs.js';

const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;

it('registers reset redemption as an approved Account Action over the redemption route', () => {
    const spec = getActionSpec(PLANS_RESET_REDEEM_ACTION_ID);
    expect(spec).toMatchObject({ executionPlacement: 'account', requiredAuthority: 'account_automation',
        approval: { result: 'required' },
        serverTransport: { method: 'POST', path: '/v1/account/plan/resets/redeem' } });
    expect(spec.surfaces.agent).toBe(true);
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
