import assert from 'node:assert/strict';
import { test } from 'node:test';

import { seedUsageQaAccount } from '../usageAnalytics.ts';

test('Usage seeding refuses a signed Profile for a different Account before any write', async (t) => {
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url, init) => {
        const path = new URL(url).pathname;
        calls.push([init?.method, path]);
        if (path === '/v1/account/profile') {
            assert.equal(new Headers(init.headers).get('authorization'), 'Bearer fixture-admitted');
            return Response.json({ id: 'other-fixture-account' });
        }
        return Response.json({ error: 'unexpected_fixture_request' }, { status: 400 });
    });

    await assert.rejects(seedUsageQaAccount({
        baseUrl: 'https://usage-fixture.invalid',
        preset: 'small',
        accountId: 'admitted-fixture-account',
        auth: { token: 'fixture-admitted', accountSigningSeed: new Uint8Array(32), publicKeyBase64: '' },
    }), { code: 'fixture_account_identity_mismatch' });
    assert.deepEqual(calls, [['GET', '/v1/account/profile']]);
});
