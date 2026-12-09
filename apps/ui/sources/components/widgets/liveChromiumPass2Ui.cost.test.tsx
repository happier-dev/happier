import * as React from 'react';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, renderScreen } from '@/dev/testkit';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useGlyphClock } from '@/components/atmosphere/moments/useMomentClock';
import { useSessionPluginRuntime } from '@/components/sessions/plugins/useSessionPluginRuntime';
import * as projectionUnion from '@/sync/domains/plugins/ui/projectionUnion';
import * as usageQueryModule from '@happier-dev/protocol/inputs/usageQuery';
import { projectUsageQueryBatch } from '@/sync/api/account/usageQueryProjection';

afterEach(() => {
    vi.restoreAllMocks();
});

describe('W19-A live Chromium UI pass 2 cost contracts', () => {
    it('skips redundant synchronous GlyphClock repaints when viewport notifications emit unchanged visibility state', async () => {
        let state: 'all' | 'backdrop' | 'hidden' = 'all';
        const listeners = new Set<() => void>();
        const viewport = {
            get: () => state,
            subscribe: (listener: () => void) => {
                listeners.add(listener);
                return () => { listeners.delete(listener); };
            },
        };
        const paint = vi.fn();
        let motion: Parameters<typeof useGlyphClock>[0] = null;
        function Clock() {
            useGlyphClock(motion, 'still', paint, false, viewport, false);
            return null;
        }
        const screen = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active={true}>
                <Clock />
            </PluginSurfaceFocusEligibilityProvider>,
        );
        try {
            expect(paint).toHaveBeenCalledTimes(1);
            // Redundant viewport pings that leave visibility unchanged must trigger 0 synchronous repaints.
            await act(async () => {
                listeners.forEach(listener => listener());
                listeners.forEach(listener => listener());
                listeners.forEach(listener => listener());
            });
            expect(paint).toHaveBeenCalledTimes(1);

            // Returning visible retains the identical still sample without another paint.
            await act(async () => {
                state = 'hidden';
                listeners.forEach(listener => listener());
            });
            expect(paint).toHaveBeenCalledTimes(1);
            await act(async () => {
                state = 'all';
                listeners.forEach(listener => listener());
            });
            expect(paint).toHaveBeenCalledTimes(1);

            // A changed sample after returning visible must reach the painter.
            motion = { kind: 'sequence', readTimeS: () => 1, continues: () => false };
            await screen.update(<PluginSurfaceFocusEligibilityProvider active={true}><Clock /></PluginSurfaceFocusEligibilityProvider>);
            expect(paint).toHaveBeenCalledTimes(2);
            expect(paint).toHaveBeenLastCalledWith(1, 0);
        } finally {
            await screen.unmount();
        }
    });

    it('does 0 projection union publishes when useSessionPluginRuntime is called with address: null', async () => {
        const unionSpy = vi.spyOn(projectionUnion, 'createPluginUiProjectionUnionPublication');
        const installedSpy = vi.spyOn(projectionUnion, 'createInstalledPluginUiProjectionPublication');
        const hook = await renderHook(() => useSessionPluginRuntime({ address: null }));
        try {
            expect(hook.getCurrent().pluginUiProjection).toBeNull();
            expect(hook.getCurrent().interactionEnabled).toBe(false);
            expect(unionSpy).toHaveBeenCalledTimes(0);
            expect(installedSpy).toHaveBeenCalledTimes(0);
        } finally {
            await hook.unmount();
            unionSpy.mockRestore();
            installedSpy.mockRestore();
        }
    });

    it('computes getUsageQueryKey at most once per query across projectUsageQueryBatch', async () => {
        const queries = ['agent-a', 'agent-b', 'agent-c'].map(agent => usageQueryModule.normalizeUsageQuery({
            agents: [agent],
            period: { startMs: 1000, endMs: 2000 },
            includeContributions: false,
            includeComparison: false,
            includeSessionEvidence: false,
            includeTranscriptEvidence: false,
            includeWorkEvidence: false,
            includeActivity: false,
            includeQuota: false,
            includeCoach: false,
        }));
        type Input = Parameters<typeof projectUsageQueryBatch>[0];
        const accounting: Input['accounting'] = new Map(queries.map(query => [
            usageQueryModule.getUsageQueryKey(query),
            {
                query,
                status: 'available',
                asOfMs: 2000,
                value: {
                    v: 1,
                    totals: {
                        eventCount: 1,
                        tokens: { input: 10, output: 5, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 15 },
                        cost: { reportedUsd: 0.01, estimatedUsd: 0, currency: 'USD' },
                    },
                    contributions: [],
                },
            },
        ]));
        const input: Input = {
            context: {
                accountLifetime: {
                    scope: { serverId: 'srv-usage-key-cost', accountId: 'acc-1' },
                    isCurrent: () => true,
                    onRetire: () => ({ dispose() {} }),
                },
            },
            queries,
            accountingNowMs: 2000,
            accounting,
            prepareAccounting: (snapshot, prepare) => prepare(snapshot),
            priorAccounting: new Map(),
            calendarQueryKeys: new Set(),
            previous: undefined,
            admittedPrevious: undefined,
            work: [],
            howYouWork: undefined,
            howYouWorkSourcesByQuery: new Map(),
            settledHowYouWorkQueries: new Set(),
            evidenceQueries: [],
            quota: { status: 'not_loaded' },
            pools: [],
            priorSlices: new Map(),
            mcpCatalog: undefined,
            sourceLocations: [],
        };

        // Prime first projection so subsequent steady-state check measures pure batch projection overhead.
        const first = await projectUsageQueryBatch(input);
        const keySpy = vi.spyOn(usageQueryModule, 'getUsageQueryKey');
        try {
            const second = await projectUsageQueryBatch({ ...input, admittedPrevious: first });
            expect(second).toBe(first);
            // 3 queries -> at most 3 getUsageQueryKey calls (1 per query), NOT 4x per query (12+).
            expect(keySpy.mock.calls.length).toBeLessThanOrEqual(queries.length);
        } finally {
            keySpy.mockRestore();
        }
    });
});
