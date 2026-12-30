import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit';
import { initializeAuthRouteRuntimeForTests } from '@/dev/testkit/harness/authRouteRuntimeHarness';
import { getLanguageNativeName } from '@/text/_all';
import { renderSessionSettingsEntryView } from './sessionSettingsEntryTestHelpers';

const languages = vi.hoisted(() => {
    const values = ['xx-YY', 'zh-Hant-TW'];
    vi.stubGlobal('navigator', { languages: values, language: values[0] });
    return values;
});
vi.mock('expo-localization', () => ({ getLocales: () => languages.map(languageTag => ({ languageTag })) }));
vi.mock('socket.io-client', async (original) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
vi.mock('expo-status-bar', () => ({ setStatusBarStyle: vi.fn() }));
vi.mock('expo-system-ui', () => ({ setBackgroundColorAsync: vi.fn() }));

afterEach(() => {
    standardCleanup();
    vi.unstubAllGlobals();
});

it('shows the same supported automatic language in Appearance and Language', async () => {
    Object.defineProperty(navigator, 'languages', { value: languages, configurable: true });
    await initializeAuthRouteRuntimeForTests();
    const { WorkspaceRouteBody: AppearanceScreen } = await import('@/app/(app)/settings/appearance');
    const { LanguageSettingsScreen } = await import('@/app/(app)/settings/language');
    const { t } = await import('@/text');
    const nativeName = getLanguageNativeName('zh-Hant');

    const appearance = await renderSessionSettingsEntryView(<AppearanceScreen />);
    expect.soft(appearance.findRowByTitle(t('settingsLanguage.currentLanguage'))?.props.detail).toContain(nativeName);
    await appearance.unmount();

    const language = await renderSessionSettingsEntryView(<LanguageSettingsScreen />);
    expect(language.findRow('settings-language-option-auto')?.props.subtitle).toContain(nativeName);
});
