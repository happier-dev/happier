import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { pressTestInstanceAsync, renderScreen } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { HubComposerSuggestionList, HubComposerSuggestions } from './HubComposerSuggestions';
import { useHomeComposerSuggestions } from './useHomeComposerSuggestions';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        useWindowDimensions: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }),
    });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
// The HTTP capability probe is unavailable; the actual feature owner therefore excludes automation.
vi.mock('@/sync/api/capabilities/serverFeaturesClient', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/api/capabilities/serverFeaturesClient')>(),
    getServerFeaturesSnapshot: async () => ({ status: 'error', reason: 'network' }),
    observeAuthenticatedServerFeaturesFresh: async () => ({ status: 'error', reason: 'network' }),
}));

describe('HubComposerSuggestions', () => {
    it('allows phone suggestions to swipe and fill a prompt, and disables swiping when the column fits', async () => {
        storage.setState({ isDataReady: true, sessionListRowsByServerId: {} });
        const onFill = vi.fn();
        const screen = await renderScreen(<HubComposerSuggestions onFill={onFill} />);

        expect(screen.findByTestId('hub-composer.suggestion.starter:fixTest')).not.toBeNull();
        const strip = screen.findByTestId('hub-composer.suggestions-scroll')!;
        expect(strip).not.toBeNull();
        expect(strip.props.horizontal).toBe(true);
        expect(strip.props.scrollEnabled).toBe(true);
        await pressTestInstanceAsync(screen.findByTestId('hub-composer.suggestion.starter:fixTest'), 'fix-test');
        expect(onFill).toHaveBeenCalledWith({ prompt: 'homeComposer.starter.fixTest', placement: null });

        await act(async () => {
            screen.findByTestId('hub-composer.suggestions')!.props.onLayout({
                nativeEvent: { layout: { width: 900, height: 100, x: 0, y: 0 } },
            });
        });
        expect(screen.findByTestId('hub-composer.suggestions-scroll')!.props.scrollEnabled).toBe(false);
        await pressTestInstanceAsync(screen.findByTestId('hub-composer.suggestion.starter:explain'), 'explain');
        expect(onFill).toHaveBeenLastCalledWith({ prompt: 'homeComposer.starter.explain', placement: null });
        await screen.unmount();
    });

    // A page section's action tiles become its rows on a narrow column (machine Ask, every tab at 390): a swipe row's
    // three-tile width under them drew each row 728 px wide and cut its words at the screen edge.
    it('lets a page section’s narrow tiles span the column instead of a swipe row wider than the screen', async () => {
        storage.setState({ isDataReady: true, sessionListRowsByServerId: {} });
        const screen = await renderScreen(<ListPresentationProvider value="page"><HubComposerSuggestions onFill={vi.fn()} /></ListPresentationProvider>);
        expect(screen.findByTestId('hub-composer.suggestion.starter:fixTest')).not.toBeNull();
        expect(screen.findByTestId('hub-composer.suggestions-scroll')).toBeNull();
        await screen.unmount();
    });

    // Home's own content is a page list, so the page context alone turned its glass pills into a Machine's outlines.
    it('keeps Home pills one centred glass line inside a page list: only a page section\'s chips become wrapping outlines', async () => {
        storage.setState({ isDataReady: true, sessionListRowsByServerId: {} });
        function PageSectionSuggestions() {
            const suggestions = useHomeComposerSuggestions();
            return <HubComposerSuggestionList suggestions={suggestions} onFill={vi.fn()} presentation="chips" />;
        }
        const read = async (presentation: 'pills' | 'chips') => {
            const screen = await renderScreen(<ListPresentationProvider value="page">
                {presentation === 'chips' ? <PageSectionSuggestions /> : <HubComposerSuggestions onFill={vi.fn()} presentation={presentation} />}
            </ListPresentationProvider>);
            const wraps = screen.findByTestId('hub-composer.suggestions')!.props.style.flat()
                .some((style: unknown) => Boolean(style) && (style as { flexWrap?: string }).flexWrap === 'wrap');
            await screen.unmount();
            return wraps;
        };
        expect(await read('pills')).toBe(false);
        expect(await read('chips')).toBe(true);
    });

    it('keeps atmosphere links and pills on one row: only the suggestions that fit the column stay', async () => {
        storage.setState({ isDataReady: true, sessionListRowsByServerId: {} });
        for (const presentation of ['links', 'pills'] as const) {
            const onFill = vi.fn();
            const screen = await renderScreen(<HubComposerSuggestions onFill={onFill} presentation={presentation} />);
            const explain = screen.findByTestId('hub-composer.suggestion.starter:explain')!;
            expect(screen.getTextContent(explain)).toBe('homeComposer.chip.explain');
            expect(explain.props.accessibilityLabel).toBe('homeComposer.starter.explain');
            await pressTestInstanceAsync(explain, 'explain');
            expect(onFill).toHaveBeenCalledWith({ prompt: 'homeComposer.starter.explain', placement: null });
            const shown = () => new Set(screen.tree.root.findAll((node) => typeof node.props.testID === 'string'
                && node.props.testID.startsWith('hub-composer.suggestion.') && typeof node.props.onPress === 'function')
                .map((node) => node.props.testID as string)).size;
            const all = shown();
            expect(all).toBeGreaterThanOrEqual(2);
            const row = screen.findByTestId('hub-composer.suggestions')!;
            expect(row.props.style).toEqual(expect.arrayContaining([expect.objectContaining({ flexWrap: 'nowrap' })]));
            await act(async () => {
                row.props.onLayout({ nativeEvent: { layout: { width: 200, height: 30, x: 0, y: 0 } } });
            });
            expect(shown()).toBe(1);
            await act(async () => {
                screen.findByTestId('hub-composer.suggestions')!.props.onLayout({ nativeEvent: { layout: { width: 900, height: 30, x: 0, y: 0 } } });
            });
            expect(shown()).toBe(all);
            await screen.unmount();
        }
    });
});
