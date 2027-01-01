import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { preloadTranslations, setPreferredLanguageFromSettings } from '@/text';

import { ConnectedServicesSummaryLine } from './ConnectedServicesSummaryLine';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());

describe('ConnectedServicesSummaryLine in its own words', () => {
    afterEach(() => setPreferredLanguageFromSettings('en'));

    it.each([
        ['de', 1, '1 braucht dich'], ['de', 4, '4 brauchen dich'],
        ['pl', 1, '1 wymaga uwagi'], ['pl', 4, '4 wymagają uwagi'], ['pl', 5, '5 wymaga uwagi'],
    ] as const)('agrees the verb with the count (%s, %i)', async (language, needsYouCount, words) => {
        await preloadTranslations(language);
        setPreferredLanguageFromSettings(language);
        const screen = await renderScreen(<ConnectedServicesSummaryLine accountCount={9} needsYouCount={needsYouCount} asOf={null} />);
        expect(screen.getTextContent()).toContain(words);
    });
});
