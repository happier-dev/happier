import * as React from 'react';
import { Text } from 'react-native';
import { expect, it } from 'vitest';
import { UsageAnalyticsQueryBatchRequestSchema, UsageAnalyticsQueryBatchResponseSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';

import { renderScreenWithHappierUi, standardCleanup } from '@/dev/testkit';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { invalidateUsageQueryResources } from '@/sync/api/account/usageQueryResource';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';

import { useSessionJobUsage } from './useSessionJobUsage';

it('reads a Session job through Usage on its Home and treats usage from another Account as unobserved', async () => {
    const homes = await serveAccountHomes({
        homes: [{ key: 'alpha', serverUrl: 'https://session-job-usage.test', accountId: 'account-alpha' }],
        route(request) {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
                return Response.json(createRootLayoutFeaturesResponse());
            }
            if (request.path !== '/v2/usage/query-batch') {
                return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            }
            const batch = UsageAnalyticsQueryBatchRequestSchema.parse(request.body);
            return Response.json(UsageAnalyticsQueryBatchResponseSchema.parse({ v: 1, results: batch.queries.map(query => ({ query,
                value: { v: 1, totals: { eventCount: 1, tokens: { input: 37, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 37 },
                    cost: { reportedUsd: 2, estimatedUsd: null, currency: 'USD', costSource: 'provider_reported' } },
                coverage: { status: 'complete', reasons: [], missingDimensions: [], range: { complete: true }, ranked: [], sources: [] } } })) }));
        },
    });
    const anotherAccount = { sessionId: 'foreign-session', accountId: 'account-beta', machineId: 'machine-beta' };
    const owned = { sessionId: 'job-session', accountId: 'account-alpha', machineId: 'machine-alpha' };
    const limited = [owned, owned, anotherAccount];
    const foreign = [anotherAccount];
    const limit = { amount: '2', unit: 'cost_usd', basis: 'money_billed', period: { kind: 'job' }, response: 'ask' } as const;
    function Usage({ serverId, onlyForeign }: Readonly<{ serverId: string; onlyForeign?: boolean }>) {
        const usage = useSessionJobUsage({ serverId, accountId: 'account-alpha', jobId: 'job-id', members: onlyForeign ? foreign : limited, limit });
        return <Text testID="job-usage">{JSON.stringify({ tokens: usage.tokens, money: usage.money, excluded: usage.excluded, decision: usage.decision, settled: usage.settled })}</Text>;
    }
    try {
        const { alpha } = homes.homes;
        if (!alpha) throw new Error('The job Usage fixture Home must be available');
        await getServerFeaturesSnapshot({ serverId: alpha.id, force: true });
        const screen = await renderScreenWithHappierUi(<Usage serverId={alpha.id} />);
        const result = () => JSON.parse(screen.findAllHostsByTestId('job-usage')[0]?.props.children ?? '{}');
        await expect.poll(result).toEqual({
            tokens: { amount: 37, bound: 'at_least' },
            money: { amount: 2, bound: 'at_least' },
            excluded: [anotherAccount],
            decision: { status: 'reached', amount: 2, bound: 'at_least', response: 'ask' },
            settled: true,
        });
        const requests = () => homes.httpRequests.filter(request => request.path === '/v2/usage/query-batch');
        expect(requests()).toHaveLength(1);
        expect(UsageAnalyticsQueryBatchRequestSchema.parse(requests()[0]?.body).queries).toEqual([
            expect.objectContaining({ filters: expect.objectContaining({ sessionIds: ['job-session'] }), costMode: 'reported', includeSeries: false }),
        ]);
        await screen.unmount();
        const foreignScreen = await renderScreenWithHappierUi(<Usage serverId={alpha.id} onlyForeign />);
        expect(JSON.parse(foreignScreen.findAllHostsByTestId('job-usage')[0]?.props.children ?? '{}')).toEqual({
            tokens: { amount: null, bound: 'unknown' },
            money: { amount: null, bound: 'unknown' },
            excluded: [anotherAccount],
            decision: { status: 'unresolved', amount: null, bound: 'unknown' },
            settled: true,
        });
        expect(requests()).toHaveLength(1);
        await foreignScreen.unmount();
    } finally {
        standardCleanup();
        invalidateUsageQueryResources();
        await homes.dispose();
    }
});
