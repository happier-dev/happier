import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import * as productAnalyticsReads from './productAnalyticsReads';
import { ProductAnalyticsTab } from './ProductAnalyticsTab';

vi.mock('@/components/machines/resources/useMachineServiceResource', () => ({
    useMachineServiceResource: () => null,
}));
vi.mock('./ProductAnalyticsView', () => ({
    ProductAnalyticsView: () => React.createElement('View', { testID: 'mock-product-analytics-view' }),
}));

afterEach(() => {
    vi.restoreAllMocks();
    standardCleanup();
});

describe('ProductAnalyticsTab performance (D4)', () => {
    it('does not re-run 30-day cohort retention scan on every same-day event refreshKey push', async () => {
        vi.spyOn(productAnalyticsReads, 'readProductMarkers').mockResolvedValue([]);
        vi.spyOn(productAnalyticsReads, 'readProductAnalytics').mockResolvedValue({
            data: { readiness: 'receiving', kpis: [] },
            visitors: 10,
        } as any);
        vi.spyOn(productAnalyticsReads, 'readProductFunnel').mockResolvedValue({
            activeFunnelId: null,
            revision: 1,
            funnels: [],
        } as any);
        const retentionSpy = vi.spyOn(productAnalyticsReads, 'readProductRetention').mockResolvedValue({
            cohorts: [],
        } as any);

        const reads = {
            targetMachineId: 'm1',
            analyticsLiveReference: () => null,
        } as any;
        const window = { label: '24 h', ms: 86_400_000 };
        const endpoint = { origin: 'https://app.example.test', path: '/events', hosted: false } as any;
        const dayBase = Date.UTC(2026, 11, 6, 10, 0, 0);

        const renderTab = (refreshKey: number) =>
            React.createElement(ProductAnalyticsTab, {
                reads,
                active: true,
                environmentName: 'Production',
                collectorName: 'Collector',
                window,
                refreshKey,
                collectorReadiness: null,
                endpoint,
                canEditFunnel: false,
            });

        const screen = await renderScreen(renderTab(dayBase));
        try {
            await vi.waitFor(() => {
                expect(retentionSpy).toHaveBeenCalledTimes(1);
            });

            // 5 same-day event timestamp pushes -> 0 extra 30-day cohort retention scans!
            for (const offsetMs of [5_000, 10_000, 15_000, 20_000, 25_000]) {
                await act(async () => {
                    await screen.update(renderTab(dayBase + offsetMs));
                    await Promise.resolve();
                });
            }
            expect(retentionSpy).toHaveBeenCalledTimes(1);

            // Real-change control: next UTC day DOES trigger a fresh cohort retention read!
            await act(async () => {
                await screen.update(renderTab(dayBase + 86_400_000));
            });
            await vi.waitFor(() => {
                expect(retentionSpy).toHaveBeenCalledTimes(2);
            });
        } finally {
            await screen.unmount();
        }
    });
});
