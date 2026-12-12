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
    assert.deepEqual(await fetchPublicPlans('https://api-alpha.happier.dev/v1/plans', fetcher), { v: 1, graceDays: 25, voiceFeatures: null });
    assert.deepEqual(calls, ['https://api-alpha.happier.dev/v1/plans']);
    assert.equal(await fetchPublicPlans('https://api.happier.dev/v1/plans', async () => ({ ok: false })), null);
    assert.equal(await fetchPublicPlans('https://api.happier.dev/v1/plans', async () => { throw new Error('offline'); }), null);
});

test('only the production Home can contribute the hosted Voice availability fact', async () => {
    const calls = [];
    const features = { voice: { happierVoice: { enabled: true } } };
    const fetcher = async (url) => {
        calls.push(url);
        return Response.json(url.endsWith('/v1/features') ? { features } : { v: 1, voiceFeatures: features });
    };
    const production = 'https://api.happier.dev/v1/plans';
    const staging = 'https://api-alpha.happier.dev/v1/plans';
    assert.deepEqual(await fetchPublicPlans(staging, fetcher), { v: 1, voiceFeatures: null });
    assert.deepEqual(await fetchPublicPlans(production, fetcher), { v: 1, voiceFeatures: features });
    assert.deepEqual(calls, [staging, production, 'https://api.happier.dev/v1/features']);
    assert.deepEqual(await fetchPublicPlans(production, async (url) => url.endsWith('/v1/features')
        ? new Response(null, { status: 503 }) : Response.json({ v: 1 })), { v: 1, voiceFeatures: null });
});
