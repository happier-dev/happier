import * as React from 'react';
import { expect, it } from 'vitest';
import { UsageAnalyticsQueryBatchRequestSchema, UsageAnalyticsQueryBatchResponseSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';

import { renderScreenWithHappierUi, standardCleanup } from '@/dev/testkit';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { invalidateUsageQueryResources } from '@/sync/api/account/usageQueryResource';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { t } from '@/text';

import { SessionsLibraryUsage } from './SessionsLibraryUsage';

it('keeps same-ID accounting scoped to each Home, preserves a missing result beside its admitted sibling and says — for no recorded usage', async () => {
    const sameSessionId = 'same-session-id';
    const missingSessionId = 'missing-session-id';
    const quietSessionId = 'quiet-session-id';
    const homes = await serveAccountHomes({
        homes: [
            { key: 'alpha', serverUrl: 'https://sessions-usage-alpha.test', accountId: 'account-alpha' },
            { key: 'beta', serverUrl: 'https://sessions-usage-beta.test', accountId: 'account-beta' },
        ],
        route(request) {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
                return Response.json(createRootLayoutFeaturesResponse());
            }
            if (request.path !== '/v2/usage/query-batch') {
                return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            }
            expect(request.accountId).toBe(`account-${request.home}`);
            const batch = UsageAnalyticsQueryBatchRequestSchema.parse(request.body);
            const tokens = request.home === 'alpha' ? 37 : 82;
            return Response.json(UsageAnalyticsQueryBatchResponseSchema.parse({ v: 1, results: batch.queries.map(query => {
                if (query.filters?.sessionIds?.[0] === missingSessionId) return { query, error: 'not_found' };
                if (query.filters?.sessionIds?.[0] === quietSessionId) return { query, value: { v: 1, totals: { eventCount: 0,
                    tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                    cost: { reportedUsd: null, estimatedUsd: null, currency: 'USD' } } } };
                expect(query.filters?.sessionIds).toEqual([sameSessionId]);
                return { query, value: { v: 1, totals: { eventCount: 1,
                    tokens: { input: tokens, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: tokens },
                    cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } } } };
            }) }));
        },
    });
    try {
        const { alpha, beta } = homes.homes;
        if (!alpha || !beta) throw new Error('Both Usage fixture Homes must be available');
        await Promise.all([alpha, beta].map(home => getServerFeaturesSnapshot({ serverId: home.id, force: true })));
        const screen = await renderScreenWithHappierUi(<>
            <SessionsLibraryUsage serverId={alpha.id} accountId="account-alpha" sessionId={sameSessionId} />
            <SessionsLibraryUsage serverId={alpha.id} accountId="account-alpha" sessionId={missingSessionId} />
            <SessionsLibraryUsage serverId={beta.id} accountId="account-beta" sessionId={sameSessionId} />
            <SessionsLibraryUsage serverId={alpha.id} accountId="account-alpha" sessionId={quietSessionId} />
        </>);
        const cells = () => screen.findAllHostsByTestId('sessions-library:usage');
        await expect.poll(() => cells().map(cell => cell.props.children)).toEqual([
            expect.stringContaining('37'), '—', expect.stringContaining('82'), '—',
        ]);
        await expect.poll(() => cells()[1]?.props.accessibilityLabel).toBe(t('usage.board.page.scopeReadRefused'));
        const reads = homes.httpRequests.filter(request => request.path === '/v2/usage/query-batch');
        expect(reads).toHaveLength(2);
        expect(reads.map(read => [read.home, UsageAnalyticsQueryBatchRequestSchema.parse(read.body).queries.length]).sort())
            .toEqual([['alpha', 3], ['beta', 1]]);
    } finally {
        standardCleanup();
        invalidateUsageQueryResources();
        await homes.dispose();
    }
});
