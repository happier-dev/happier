import * as React from 'react';
import { Text } from 'react-native';
import { act } from 'react-test-renderer';
import { expect, it } from 'vitest';
import { UsageAnalyticsQueryBatchRequestSchema, UsageAnalyticsQueryBatchResponseSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';

import { renderScreenWithHappierUi, standardCleanup } from '@/dev/testkit';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { invalidateUsageQueryResources } from '@/sync/api/account/usageQueryResource';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';

import { useSessionUsageValue } from './useSessionUsageValue';

it('keeps a Session’s Usage on screen and asks nothing again when its pane is hidden and shown', async () => {
    const homes = await serveAccountHomes({
        homes: [{ key: 'alpha', serverUrl: 'https://session-usage-value.test', accountId: 'account-alpha' }],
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
                    cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } } } })) }));
        },
    });
    // Every value the Session's About renders while its pane is presented.
    const shown: string[] = [];
    const pane: { setPresented?: (presented: boolean) => void } = {};
    function Usage({ serverId, presented }: Readonly<{ serverId: string; presented: boolean }>) {
        const usage = useSessionUsageValue(serverId, 'usage-session');
        if (presented) shown.push(usage.value);
        return <Text testID="session-usage">{usage.value}</Text>;
    }
    function Pane({ serverId }: Readonly<{ serverId: string }>) {
        const [presented, setPresented] = React.useState(true);
        pane.setPresented = setPresented;
        return <PluginSurfaceFocusEligibilityProvider active presentationActive={presented}>
            <Usage serverId={serverId} presented={presented} />
        </PluginSurfaceFocusEligibilityProvider>;
    }
    try {
        const { alpha } = homes.homes;
        if (!alpha) throw new Error('The Usage fixture Home must be available');
        await getServerFeaturesSnapshot({ serverId: alpha.id, force: true });
        const screen = await renderScreenWithHappierUi(<Pane serverId={alpha.id} />);
        await expect.poll(() => screen.findAllHostsByTestId('session-usage')[0]?.props.children).toEqual(expect.stringContaining('37'));
        const firstShown = shown.length;
        // A tab switch hides the pane and brings it back.
        await act(async () => { pane.setPresented?.(false); });
        await act(async () => { pane.setPresented?.(true); });
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
        expect(shown.slice(firstShown).length).toBeGreaterThan(0);
        expect(shown.slice(firstShown).filter(value => !value.includes('37'))).toEqual([]);
        expect(homes.httpRequests.filter(request => request.path === '/v2/usage/query-batch')).toHaveLength(1);
        await screen.unmount();
    } finally {
        standardCleanup();
        invalidateUsageQueryResources();
        await homes.dispose();
    }
});
