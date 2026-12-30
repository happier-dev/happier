import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@legendapp/list/react-native', async importOriginal => (
    (await import('@/dev/testkit/mocks/legendList')).createCapturingLegendListMock({
        original: await importOriginal<Record<string, unknown>>(),
    }).module
));
// Simulate a failed deferred bundle load while the eagerly available page catalog still works.
vi.mock('../catalog/settingsPageDeclarations', () => { throw new Error('Settings bundle unavailable'); });

afterEach(standardCleanup);

it.each(['rail', 'page'] as const)('shows a failed field index without hiding page matches on %s', async presentation => {
    const { SettingsQueryResults } = await import('./SettingsSearchResults');
    const onOpen = () => {};
    const results = (query: string) => <SettingsQueryResults query={query} presentation={presentation}
        testIDPrefix="results" emptyTestID="empty" onOpen={onOpen} />;
    const screen = await renderScreen(results('profiles.tmuxSession'));
    await vi.waitFor(() => expect(screen.findByTestId('empty')).toBeTruthy());
    expect(screen.getTextContent()).toContain('common.unavailable');
    expect(screen.getTextContent()).not.toContain('common.noMatches');

    await screen.update(results('settings.notifications'));
    expect(screen.findByTestId('results.notifications')).toBeTruthy();
    expect(screen.findByTestId('empty')).toBeNull();
});
