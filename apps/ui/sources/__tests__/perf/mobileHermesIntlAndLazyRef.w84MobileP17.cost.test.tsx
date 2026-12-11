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
    return createTextModuleMock({
        translate: (key, params) => params ? `${key}:${JSON.stringify(params)}` : key,
    });
});

import { formatAutomationNextRun, formatAutomationSourceStatusWarning } from '@/components/automations/list/automationListFormatting';
import { resolveCaptureWindowTextView } from '@/components/screenCapture/window/captureWindowTextView';
import { useEndpointReadinessMap } from '@/components/onboarding/hooks/useEndpointReadinessMap';
import { useTreeDropRegistry } from '@/components/ui/treeDragDrop/registry/useTreeDropRegistry';

describe('W84 Mobile P17 — Hermes-safe cached Intl date/number formatting & steady-state lazy useRef cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('automationListFormatting uses Hermes-safe cached Intl.DateTimeFormat with <= 1 construction across 200 calls, exact date+time parity, and ctor-swap/undefined safety', () => {
        const sampleTs = Date.UTC(2026, 11, 10, 14, 30, 45);
        const expectedDateTime = new Date(sampleTs).toLocaleString();

        const OrigDTF = Intl.DateTimeFormat;
        let constructions = 0;
        const TrackedDTF = function (this: unknown, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
            constructions += 1;
            return new OrigDTF(locales, options);
        } as unknown as typeof Intl.DateTimeFormat;

        Object.defineProperty(Intl, 'DateTimeFormat', { value: TrackedDTF, configurable: true, writable: true });
        try {
            for (let i = 0; i < 200; i += 1) {
                const nextRun = formatAutomationNextRun(sampleTs + i * 1000);
                if (i === 0) {
                    expect(nextRun).toContain(expectedDateTime);
                }
                const warn = formatAutomationSourceStatusWarning({
                    state: 'backingOff',
                    code: 'network',
                    nextRetryAt: sampleTs + i * 1000,
                } as any);
                expect(warn).toBeTruthy();
            }
            expect(constructions).toBe(1);

            let swappedConstructions = 0;
            const SwappedDTF = function (this: unknown, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
                swappedConstructions += 1;
                return new OrigDTF(locales, options);
            } as unknown as typeof Intl.DateTimeFormat;
            Object.defineProperty(Intl, 'DateTimeFormat', { value: SwappedDTF, configurable: true, writable: true });
            formatAutomationNextRun(sampleTs);
            expect(swappedConstructions).toBe(1);

            Object.defineProperty(Intl, 'DateTimeFormat', { value: undefined, configurable: true, writable: true });
            expect(formatAutomationNextRun(sampleTs)).toBeTruthy();
        } finally {
            Object.defineProperty(Intl, 'DateTimeFormat', { value: OrigDTF, configurable: true, writable: true });
        }
    });

    it('captureWindowTextView word-count formatting constructs <= 1 Intl.NumberFormat across 200 calls with ctor-swap and Hermes undefined safety', () => {
        const OrigNF = Intl.NumberFormat;
        let constructions = 0;
        const TrackedNF = function (this: unknown, locales?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) {
            constructions += 1;
            return new OrigNF(locales, options);
        } as unknown as typeof Intl.NumberFormat;

        const disclosure = { included: true, blurCount: 0, showBlurCallout: false, warning: 'acknowledged' as const, restoreAtBlurCount: null };
        const sampleText = Array.from({ length: 1200 }, (_, i) => `word${i}`).join(' ');

        Object.defineProperty(Intl, 'NumberFormat', { value: TrackedNF, configurable: true, writable: true });
        try {
            for (let i = 0; i < 200; i += 1) {
                const view = resolveCaptureWindowTextView({
                    disclosure,
                    read: {
                        status: 'settled',
                        result: {
                            status: 'ready',
                            scope: 'whole_frontmost_window',
                            text: sampleText,
                            source: { appName: 'Terminal', windowTitle: 'zsh' },
                        } as any,
                    },
                    appName: 'Terminal',
                });
                expect(view.preview?.wordCount).toBeTruthy();
            }
            expect(constructions).toBe(1);

            let swappedConstructions = 0;
            const SwappedNF = function (this: unknown, locales?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) {
                swappedConstructions += 1;
                return new OrigNF(locales, options);
            } as unknown as typeof Intl.NumberFormat;
            Object.defineProperty(Intl, 'NumberFormat', { value: SwappedNF, configurable: true, writable: true });
            resolveCaptureWindowTextView({
                disclosure,
                read: {
                    status: 'settled',
                    result: { status: 'ready', scope: 'whole_frontmost_window', text: 'one two three' } as any,
                },
                appName: 'Terminal',
            });
            expect(swappedConstructions).toBe(1);

            Object.defineProperty(Intl, 'NumberFormat', { value: undefined, configurable: true, writable: true });
            const fallbackView = resolveCaptureWindowTextView({
                disclosure,
                read: {
                    status: 'settled',
                    result: { status: 'ready', scope: 'whole_frontmost_window', text: 'one two three' } as any,
                },
                appName: 'Terminal',
            });
            expect(fallbackView.preview?.wordCount).toBe('3');
        } finally {
            Object.defineProperty(Intl, 'NumberFormat', { value: OrigNF, configurable: true, writable: true });
        }
    });

    it('useEndpointReadinessMap and useTreeDropRegistry allocate 0 steady-state Maps across 5 rerenders', async () => {
        const OrigMap = globalThis.Map;
        let mapAllocs = 0;
        let tracking = false;

        class TrackedMap<K, V> extends OrigMap<K, V> {
            constructor(entries?: readonly (readonly [K, V])[] | null) {
                super(entries);
                if (tracking) mapAllocs += 1;
            }
        }

        const EMPTY_ENDPOINTS: readonly string[] = Object.freeze([]);

        function EmptyProbe(props: Readonly<{ tick: number }>) {
            return React.createElement('EmptyProbe', { tick: props.tick });
        }

        function Probe(props: Readonly<{ tick: number }>) {
            useEndpointReadinessMap({ endpoints: EMPTY_ENDPOINTS, enabled: false });
            useTreeDropRegistry();
            return React.createElement('Probe', { tick: props.tick });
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
