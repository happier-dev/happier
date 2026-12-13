import { afterEach, expect, it, vi } from 'vitest';

import { parseFinances } from './publicFinances.js';
import { fetchPublicStat } from './publicWalls';

const month = {
    month: '2026-04',
    chfPerUsd: 0.9,
    costs: { ai: 2, servers: 6, marketing: 0, software: -1 },
    costsTotal: 7,
    incomeReceived: 2,
    earnedUsd: { hosted: 0, supporter: 2 },
    people: null,
};
const goal = { id: 'servers', costUsd: 6, coveredPercent: 33, plusMembersToCover: null };
const report = {
    schemaVersion: 1,
    generatedAt: '2026-05-04T07:00:00Z',
    asOf: '2026-04-30',
    currency: 'USD',
    scope: 'Synthetic example',
    fx: { source: 'Example rate', sourceUrl: 'https://example.com/rates' },
    months: [month],
    goals: [goal],
    estimate: true,
};

afterEach(() => vi.unstubAllGlobals());

it('reads a complete v1 report with additive fields and negative costs', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(report)));

    expect(await fetchPublicStat('finances.json', parseFinances)).toMatchObject({
        asOf: report.asOf,
        currency: 'USD',
        months: [{ costsTotal: 7, earned: 2 }],
    });
});

it.each([
    ['generation time', { ...report, generatedAt: undefined }],
    ['statement date', { ...report, asOf: '2026-04-31' }],
    ['currency', { ...report, currency: 'CHF' }],
    ['rate source', { ...report, fx: undefined }],
    ['monthly rate', { ...report, months: [{ ...month, chfPerUsd: undefined }] }],
    ['goal cost', { ...report, goals: [{ ...goal, costUsd: undefined }] }],
])('discards the entire fetched report when the %s is invalid', async (_field, invalidReport) => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(invalidReport)));

    expect(await fetchPublicStat('finances.json', parseFinances)).toBeNull();
});
