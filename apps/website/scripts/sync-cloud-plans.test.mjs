import assert from 'node:assert/strict';
import { test } from 'node:test';

import { fetchPublicPlans } from './sync-cloud-plans.mjs';

test('build fetch uses the public plans response and falls back when unavailable', async () => {
    const calls = [];
    const fetcher = async (url) => {
        calls.push(url);
        return { ok: true, json: async () => ({ v: 1, graceDays: 25 }) };
    };
    assert.equal(await fetchPublicPlans(undefined, fetcher), null);
    assert.deepEqual(calls, []);
    assert.deepEqual(await fetchPublicPlans('https://api.happier.dev/v1/plans', fetcher), { v: 1, graceDays: 25 });
    assert.deepEqual(calls, ['https://api.happier.dev/v1/plans']);
    assert.equal(await fetchPublicPlans('https://api.happier.dev/v1/plans', async () => ({ ok: false })), null);
    assert.equal(await fetchPublicPlans('https://api.happier.dev/v1/plans', async () => { throw new Error('offline'); }), null);
});
