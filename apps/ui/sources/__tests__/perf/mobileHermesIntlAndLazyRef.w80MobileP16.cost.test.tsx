import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

import { usagePublicOriginalLabels, usageRunLengthLabels } from '@/components/settings/usage/widgets/usageChartLabels';
import { useNavigationFocusReturn } from '@/utils/navigation/useNavigationFocusReturn';
import { createPresentedDetailContext } from '@/components/ui/navigation/createPresentedDetailContext';

describe('W80 Mobile P16 — Hermes-safe cached Intl number formatting & lazy ref initialization cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('usageChartLabels formats numbers via canonical Hermes-safe cached Intl.NumberFormat with <= 1 construction across 200 calls and ctor-swap invalidation', () => {
        const OrigNF = Intl.NumberFormat;
        let constructions = 0;

        const TrackedNF = function (this: unknown, locales?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) {
            constructions += 1;
            return new OrigNF(locales, options);
        } as unknown as typeof Intl.NumberFormat;

        Object.defineProperty(Intl, 'NumberFormat', { value: TrackedNF, configurable: true, writable: true });
        try {
            const runLabels = usageRunLengthLabels('caption');
            const origLabels = usagePublicOriginalLabels({ timeZoneOffsetMinutes: 0 }, '30d');
            for (let i = 0; i < 200; i += 1) {
                expect(runLabels.values.formatCount(500 + i).length).toBeGreaterThan(0);
                expect(origLabels.formatMetric('activeDays', 1000 + i).length).toBeGreaterThan(0);
            }
            expect(constructions).toBe(1);

            let swappedConstructions = 0;
            const SwappedNF = function (this: unknown, locales?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) {
                swappedConstructions += 1;
                return new OrigNF(locales, options);
            } as unknown as typeof Intl.NumberFormat;
            Object.defineProperty(Intl, 'NumberFormat', { value: SwappedNF, configurable: true, writable: true });

            runLabels.values.formatCount(2048);
            expect(swappedConstructions).toBe(1);

            Object.defineProperty(Intl, 'NumberFormat', { value: undefined, configurable: true, writable: true });
            expect(runLabels.values.formatCount(42)).toBeTruthy();
        } finally {
            Object.defineProperty(Intl, 'NumberFormat', { value: OrigNF, configurable: true, writable: true });
        }
    });

    it('useNavigationFocusReturn and createPresentedDetailContext allocate 0 steady-state Maps across 5 rerenders', async () => {
        const OrigMap = globalThis.Map;
        let mapAllocs = 0;
        let tracking = false;

        class TrackedMap<K, V> extends OrigMap<K, V> {
            constructor(entries?: readonly (readonly [K, V])[] | null) {
                super(entries);
                if (tracking) mapAllocs += 1;
            }
        }

        const DetailCtx = createPresentedDetailContext<string>();

        function EmptyProbe(props: Readonly<{ tick: number }>) {
            return React.createElement('EmptyProbe', { tick: props.tick });
        }

        function Probe(props: Readonly<{ tick: number }>) {
            useNavigationFocusReturn();
            return React.createElement(
                DetailCtx.Provider,
                null,
                React.createElement('Probe', { tick: props.tick }),
            );
        }

        const emptyScreen = await renderScreen(<EmptyProbe tick={0} />);
        const screen = await renderScreen(<Probe tick={0} />);

        let baselineMaps = 0;
        (globalThis as any).Map = TrackedMap;
        try {
            tracking = true;
            for (let tick = 1; tick <= 5; tick += 1) {
                await act(async () => {
                    await emptyScreen.update(<EmptyProbe tick={tick} />);
                });
            }
            baselineMaps = mapAllocs;
            mapAllocs = 0;

            for (let tick = 1; tick <= 5; tick += 1) {
                await act(async () => {
                    await screen.update(<Probe tick={tick} />);
                });
            }
            tracking = false;
        } finally {
            (globalThis as any).Map = OrigMap;
        }

        expect(mapAllocs - baselineMaps).toBe(0);
        await screen.unmount();
        await emptyScreen.unmount();
    });
});
