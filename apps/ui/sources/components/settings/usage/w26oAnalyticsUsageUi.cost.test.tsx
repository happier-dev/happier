import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { resolveUsagePageAggregation } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverProfiles';
import {
    isAppliedActiveServerRuntimeAvailable,
    publishAppliedActiveServerRuntimeAvailability,
} from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import {
    formatProductChange,
    formatProductCount,
    formatProductFigure,
    formatProductPoints,
    formatProductShare,
    formatProductWindow,
} from '@/components/projects/deployments/productAnalytics/productAnalyticsFormat';
import { buildMonthRow } from '@/components/plans/planQuotaRows';
import { readUsageWidgetPageScope } from './usageWidgetPageContext';
import { useUsageWidgetPageContext } from './useUsageWidgetPageContext';
import { useUsageWidgetPageFilters } from './useUsageWidgetPageFilters';
import { UsageCoachWidget } from './widgets/UsageCoachWidget';
import type { UsageWidgetBodyModel } from './useUsageWidgetResource';

afterEach(() => {
    vi.restoreAllMocks();
    standardCleanup();
});

describe('W26-O UI analytics, usage & quota performance cost contracts', () => {
    it('caches Intl.NumberFormat instances across repeated Product Analytics and Plan Quota formatting calls', () => {
        const OriginalNumberFormat = Intl.NumberFormat;
        let constructed = 0;
        const SpyNumberFormat = function (
            this: unknown,
            locales?: Intl.LocalesArgument,
            options?: Intl.NumberFormatOptions,
        ) {
            constructed += 1;
            return new OriginalNumberFormat(locales, options);
        } as unknown as typeof Intl.NumberFormat;
        Object.setPrototypeOf(SpyNumberFormat, OriginalNumberFormat);
        SpyNumberFormat.prototype = OriginalNumberFormat.prototype;
        vi.stubGlobal('Intl', { ...Intl, NumberFormat: SpyNumberFormat });

        try {
            // Format 60 rows/cells across Product Analytics and Plan Quota helpers.
            for (let i = 0; i < 30; i++) {
                formatProductFigure('visitors', 25_000 + i * 100, 'en-US');
                formatProductFigure('visitors', 500 + i, 'en-US');
                formatProductFigure('conversionRate', 0.123 + i * 0.001, 'en-US');
                formatProductCount(100_000 + i, 'en-US');
                formatProductShare(0.25 + i * 0.01, 'en-US');
                formatProductShare(0.04 + i * 0.001, 'en-US', true);
                formatProductChange(0.15, 'en-US', 1);
                formatProductPoints(-0.025, 'en-US');
                formatProductWindow(45 * 60_000, 'en-US');
                formatProductWindow(180 * 60_000, 'en-US');
            }
            for (let i = 0; i < 15; i++) {
                buildMonthRow(
                    {
                        metric: 'analytics_events',
                        used: 1_000 + i * 10,
                        limit: 50_000,
                        baseLimit: 50_000,
                        granted: 0,
                    },
                    '2026-12-31T00:00:00.000Z',
                    'en-US',
                );
            }

            // Distinct formatter shapes across the loop are <= 12; uncached code constructs 330+.
            expect(constructed).toBeLessThanOrEqual(12);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('indexes coverage source records once in O(S) instead of O(S^2) scans per source option', async () => {
        const sourceCount = 100;
        const sourceIds = Array.from({ length: sourceCount }, (_, i) => `source-${i}`);
        const query = normalizeUsageQuery({ sources: sourceIds });
        const base = resolveUsagePageAggregation({ queries: [query] }, bundledUsageModelPriceCatalog).results[0]!;
        const coverageSources = sourceIds.map((source) => ({
            source,
            path: 'native' as const,
            status: 'available' as const,
            eventCount: 1,
            displayLocation: 'devbox',
            captureKind: 'measured' as const,
        }));

        let coverageSourcesReads = 0;
        const instrumentedCoverage = {
            status: 'complete' as const,
            reasons: [],
            missingDimensions: [],
            ranked: [],
            range: { complete: true },
            get sources() {
                coverageSourcesReads += 1;
                return coverageSources;
            },
        };
        const slice = {
            ...base,
            accounting: { ...base.accounting!, coverage: instrumentedCoverage },
            sources: sourceIds.map((source) => ({ source, status: 'available' as const })),
        };
        const scope = readUsageWidgetPageScope(query);

        const hook = await renderHook(() => {
            const page = useUsageWidgetPageContext({
                authority: null,
                initialFilters: { period: '7days', metric: 'tokens', costMode: 'auto', focus: null, scope },
            });
            return useUsageWidgetPageFilters(page, [slice], false, getActiveServerSnapshot().serverId);
        });
        try {
            const sourcesFilter = hook.getCurrent().find((f) => f.field === 'sources')!;
            expect(sourcesFilter.options.length).toBeGreaterThanOrEqual(sourceCount);
            // O(S) pre-indexing reads coverage.sources a small constant number of times independent of S
            // (<= 30 across initial renders vs 300+ linear-in-S reads that caused O(S^2) scanning for S=100).
            expect(coverageSourcesReads).toBeLessThanOrEqual(30);
        } finally {
            await hook.unmount();
        }
    });

    it('scopes UsageCoachWidget store subscription so unrelated profile updates never wake it', async () => {
        const query = normalizeUsageQuery({ period: { relative: '7days' } });
        const slice = resolveUsagePageAggregation({ queries: [query] }, bundledUsageModelPriceCatalog).results[0]!;
        const model: UsageWidgetBodyModel = {
            status: 'ready',
            slice,
            refresh: vi.fn(),
        };

        let groupLengthReads = 0;
        const originalState = storage.getState();
        const previousRuntimeAvailable = isAppliedActiveServerRuntimeAvailable();
        publishAppliedActiveServerRuntimeAvailability(true);
        const activeScope = { serverId: getActiveServerSnapshot().serverId, accountId: originalState.profileScope?.accountId ?? 'acc-w26o' };
        const trackedGroups = new Proxy([] as typeof originalState.profile.connectedAccountGroupsV4, {
            get(target, prop, receiver) {
                if (prop === 'length') groupLengthReads += 1;
                return Reflect.get(target, prop, receiver);
            },
        });
        storage.setState((state) => ({
            ...state,
            profileScope: activeScope,
            profile: {
                ...state.profile,
                connectedAccountGroupsV4: trackedGroups,
            },
        }));

        const screen = await renderScreen(
            <UsageCoachWidget
                id="usage_coach"
                testID="w26o-coach"
                serverId={activeScope.serverId}
                query={query}
                slice={slice}
                model={model}
            />,
        );
        try {
            // Confirm activeScope matched on mount and the selector actually read connectedAccountGroupsV4.length.
            expect(groupLengthReads).toBeGreaterThanOrEqual(1);
            groupLengthReads = 0;
            // Mutate unrelated profile field (username) 20 times while keeping connectedAccountGroupsV4 identical.
            await act(async () => {
                for (let i = 0; i < 20; i++) {
                    storage.setState((state) => ({
                        ...state,
                        profile: {
                            ...state.profile,
                            username: `w26o-user-${i}`,
                        },
                    }));
                }
            });
            // Narrow scope `{ profileScope: true, profile: ['connectedAccountGroupsV4'] }` causes 0 selector wakes;
            // unscoped `useStorage(s => ... s.profile.connectedAccountGroupsV4.length)` wakes on every profile change (20+).
            expect(groupLengthReads).toBe(0);
        } finally {
            await screen.unmount();
            publishAppliedActiveServerRuntimeAvailability(previousRuntimeAvailable);
            storage.setState((state) => ({
                ...state,
                profileScope: originalState.profileScope,
                profile: originalState.profile,
            }));
        }
    });
});
