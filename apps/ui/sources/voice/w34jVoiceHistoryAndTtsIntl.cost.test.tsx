import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { Slider } from '@/components/ui/forms/Slider';
import { commitPreferredLanguage } from '@/text/preferredLanguage';
import { createVoiceHistoryConsumer, VOICE_HISTORY_SESSION_READ_CONCURRENCY, type VoiceHistoryConsumerDeps } from './history/voiceHistoryConsumer';
import { LocalNeuralTtsSpeedItem } from './settings/panels/localTts/LocalNeuralTtsSpeedItem';

vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
});

describe('W34-J Pass 5 UI Voice cost contracts (History Parallelism & TTS Speed Intl Cache)', () => {
    it('refreshes 20 Voice History sessions up to the read limit at once and pages them together', async () => {
        const sessionIds = Array.from({ length: 20 }, (_, index) => `voice-session-${index}`);

        let activeRefreshes = 0;
        let maxConcurrentRefreshes = 0;
        let activePages = 0;
        let maxConcurrentPages = 0;

        const deps: VoiceHistoryConsumerDeps = {
            readScopeKey: () => 'server-a/account-a',
            captureScope: async () => ({ key: 'server-a/account-a' }),
            discoverHistorySession: async () => sessionIds,
            refreshSessionMessages: async () => {
                activeRefreshes += 1;
                maxConcurrentRefreshes = Math.max(maxConcurrentRefreshes, activeRefreshes);
                await new Promise((resolve) => setTimeout(resolve, 10));
                activeRefreshes -= 1;
            },
            loadOlderMessages: async () => {
                activePages += 1;
                maxConcurrentPages = Math.max(maxConcurrentPages, activePages);
                await new Promise((resolve) => setTimeout(resolve, 10));
                activePages -= 1;
                return { loaded: 1, hasMore: false, status: 'loaded' as const };
            },
            readMessages: () => [],
            readMessagesRevision: () => 0,
            subscribeHistorySources: () => () => {},
            resolveProviderLabel: () => 'Voice',
            retireLocalSession: () => {},
            runCarrierOperation: async (operation) => await operation(),
            now: () => new Date('2026-12-08T00:00:00.000Z'),
        };

        const consumer = createVoiceHistoryConsumer(deps);
        await consumer.open();
        // One at a time would be 1; all at once would be 20 and flood the Home.
        expect(maxConcurrentRefreshes).toBe(VOICE_HISTORY_SESSION_READ_CONCURRENCY);

        const paged = await consumer.loadOlder();
        expect(paged.hasMore).toBe(false);
        expect(maxConcurrentPages).toBe(20);
    });

    it('reuses a constructor-identity and Hermes-guarded Intl.NumberFormat across 40 TTS slider drag frames', async () => {
        vi.stubGlobal('navigator', { languages: ['de-CH'], language: 'de-CH' });
        commitPreferredLanguage('de');
        const OriginalNumberFormat = Intl.NumberFormat;
        let constructions = 0;
        const TrackedNumberFormat = function (
            this: Intl.NumberFormat,
            locales?: Intl.LocalesArgument,
            options?: Intl.NumberFormatOptions,
        ) {
            constructions += 1;
            return new OriginalNumberFormat(locales, options);
        } as unknown as typeof Intl.NumberFormat;

        Object.defineProperty(Intl, 'NumberFormat', {
            configurable: true,
            writable: true,
            value: TrackedNumberFormat,
        });

        try {
            const onSelect = vi.fn();
            const { tree } = await renderScreen(
                <LocalNeuralTtsSpeedItem speed={1.0} onSelect={onSelect} />,
            );
            const slider = tree.root.findByType(Slider);
            expect(slider.props.formatValueText?.(1.3)).toBe('1.3×');

            for (let tick = 0; tick < 40; tick += 1) {
                const nextSpeed = Number((0.5 + (tick % 16) * 0.1).toFixed(1));
                await act(async () => {
                    slider.props.onValuePreview?.(nextSpeed);
                });
                const formatted = slider.props.formatValueText?.(nextSpeed);
                expect(formatted).toContain('×');
            }

            // BEFORE: 2 constructions per render/drag tick (~81 constructions).
            // AFTER:  1 cached Intl.NumberFormat per (NumberFormatCtor, locale).
            expect(constructions).toBe(1);

            // Constructor-identity guard: replacing Intl.NumberFormat invalidates cache cleanly.
            let secondCtorConstructions = 0;
            const SecondNumberFormat = function (
                this: Intl.NumberFormat,
                locales?: Intl.LocalesArgument,
                options?: Intl.NumberFormatOptions,
            ) {
                secondCtorConstructions += 1;
                return new OriginalNumberFormat(locales, options);
            } as unknown as typeof Intl.NumberFormat;
            Object.defineProperty(Intl, 'NumberFormat', {
                configurable: true,
                writable: true,
                value: SecondNumberFormat,
            });
            expect(slider.props.formatValueText?.(1.3)).toBe('1.3×');
            expect(secondCtorConstructions).toBe(1);

            // Hermes guard: missing/non-function Intl.NumberFormat falls back without throwing.
            Object.defineProperty(Intl, 'NumberFormat', {
                configurable: true,
                writable: true,
                value: undefined,
            });
            expect(slider.props.formatValueText?.(1.5)).toBe('1.5×');
        } finally {
            Object.defineProperty(Intl, 'NumberFormat', {
                configurable: true,
                writable: true,
                value: OriginalNumberFormat,
            });
            commitPreferredLanguage(null);
            vi.unstubAllGlobals();
        }
    });
});
