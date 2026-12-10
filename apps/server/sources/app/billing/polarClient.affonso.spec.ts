import { expect, it, vi } from 'vitest';

import { createPolarClient } from './polarClient';

it('passes an Account referral only in checkout metadata alongside the Account reference', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ url: 'https://buy.polar.sh/session' }));
    const polar = createPolarClient({ accessToken: 'test-token', webhookSecret: null, baseUrl: 'https://api.polar.sh' }, fetchImpl);

    await polar.createCheckout({
        accountId: 'account-1', productId: 'plan-product', successUrl: 'https://cloud.happier.dev/plans',
        affonsoReferral: 'first-referral',
    });

    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual({
        products: ['plan-product'], external_customer_id: 'account-1',
        metadata: { reference_id: 'account-1', affonso_referral: 'first-referral' },
        success_url: 'https://cloud.happier.dev/plans',
        allow_discount_codes: false,
    });
});

it('passes an Account referral to a paid Team checkout without replacing the Team reference', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ url: 'https://buy.polar.sh/team-session' }));
    const polar = createPolarClient({ accessToken: 'test-token', webhookSecret: null, baseUrl: 'https://api.polar.sh' }, fetchImpl);

    await polar.createTeamCheckout({
        teamId: 'team-1', billingAccountId: 'account-1', productId: 'team-product', units: 3, customerIp: '127.0.0.1',
        affonsoReferral: 'first-referral',
    });

    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual({
        products: ['team-product'], units: 3, customer_ip_address: '127.0.0.1',
        external_customer_id: 'team:team-1', allow_discount_codes: false,
        metadata: { team_id: 'team-1', billing_account_id: 'account-1', affonso_referral: 'first-referral' },
    });
});
