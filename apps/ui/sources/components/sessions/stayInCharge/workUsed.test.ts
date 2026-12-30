import { describe, expect, it } from 'vitest';
import type { UsageAnalyticsContribution } from '@happier-dev/protocol/usage/usageAnalyticsContracts';

import { layoutWorkUsed, readWorkUsed } from './workUsed';

const shop = { service: { pluginId: 'claude', localId: 'claude' }, accountId: 'shop' } satisfies NonNullable<UsageAnalyticsContribution['connectedAccount']>;
const row = (sessionId: string, total: number, extra: Partial<UsageAnalyticsContribution> = {}): UsageAnalyticsContribution => ({
    id: `${sessionId}-${total}`, observedAtMs: 1, sessionId, turnId: null, agentId: 'claude', modelId: null,
    machineId: null, projectKey: null, workspaceId: null, source: null,
    cost: { reportedUsd: null, estimatedUsd: null, currency: 'USD', costSource: 'none' },
    tokens: { total, input: null, output: null, reasoning: null, cacheRead: null, cacheWrite: null },
    ...extra,
});
const known = { providerAttribution: 'known' } as const;
const workers = [{ key: 'lead', sessionId: 's1' }, { key: 'page', sessionId: 's2' }];

describe('what one job used', () => {
    it('leads each amount from who pays to who used it, and keeps an unrecorded payer apart', () => {
        const { payers, flows } = readWorkUsed([
            row('s1', 10, { ...known, providerSource: 'native', connectedAccount: null }), row('s1', 5, { ...known, connectedAccount: shop }), row('s2', 20, { ...known, connectedAccount: shop }),
            row('s2', 7, { providerSource: 'native' }), row('elsewhere', 100, { connectedAccount: shop }),
            row('s2', 6, { ...known, providerSource: 'provider', providerConnectionId: 'provider-connection' }),
            row('s2', 8, { ...known, providerSource: 'provider' }),
        ], workers);
        expect(payers.map(payer => payer.kind)).toEqual(['unknown', 'account', 'provider']);
        const kind = new Map(payers.map(payer => [payer.key, payer.kind]));
        expect(flows.map(flow => [kind.get(flow.payerKey), flow.workerKey, flow.tokens])).toEqual([
            ['unknown', 'lead', 10], ['account', 'lead', 5], ['unknown', 'page', 15], ['account', 'page', 20], ['provider', 'page', 6],
        ]);
    });

    it('draws amounts to one scale on both sides and gives a tiny one room for its name', () => {
        const drawn = layoutWorkUsed([{ payerKey: 'a', workerKey: 'x', tokens: 999 }, { payerKey: 'a', workerKey: 'y', tokens: 1 }],
            { payer: 60, worker: 40, picture: 200, gap: 8 });
        const [x, y] = drawn.workers;
        expect(drawn.payers[0]!.height).toBeCloseTo(x!.height + y!.height);
        expect(y!.center - x!.center).toBeGreaterThanOrEqual(40);
        expect(drawn.height).toBeGreaterThanOrEqual(y!.center + 20);
    });
});
