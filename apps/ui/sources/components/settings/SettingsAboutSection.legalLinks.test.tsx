import * as React from 'react';
import { Linking } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { installSignedOutAuthForTest } from '@/dev/testkit/fixtures/signedOutAuth';
import { APPLE_STANDARD_EULA_URL, HAPPIER_PRIVACY_POLICY_URL, HAPPIER_TERMS_URL } from '@/constants/legalUrls';
import { t } from '@/text';

const alert = vi.hoisted(() => vi.fn());
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({ Platform: { OS: 'ios' } }));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: { alert } }).module);

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
    alert.mockClear();
});

it.each([
    ['privacyPolicy', HAPPIER_PRIVACY_POLICY_URL],
    ['termsOfService', HAPPIER_TERMS_URL],
    ['eula', APPLE_STANDARD_EULA_URL],
] as const)('shows the existing failure notice when the %s link cannot open', async (key, url) => {
    const restoreAuth = installSignedOutAuthForTest();
    try {
        await import('@/sync/ops/actions/defaultActionExecutor');
        const { useRouter } = await import('@/components/appShell/workspace/destinationRoute');
        const { SettingsAboutSection } = await import('./SettingsAboutSection');
        const { SettingRow } = await import('./shell/SettingRow');
        const { OVERVIEW_SETTINGS } = await import('./overview/overviewSettings');
        function About() {
            const router = useRouter();
            return <SettingsAboutSection appVersion="1.0.0" handleGitHub={() => {}} handleVersionClick={() => {}}
                router={router} showChangelog={false} />;
        }

        const open = vi.spyOn(Linking, 'openURL').mockRejectedValue(new Error('Browser launch refused'));
        const screen = await renderScreen(<About />);
        const row = screen.findAllByType(SettingRow).find(item => item.props.setting === OVERVIEW_SETTINGS.settings[key]);
        expect(row).toBeDefined();
        await act(async () => { await row!.props.onPress(); });
        expect(open).toHaveBeenCalledWith(url);
        expect(alert).toHaveBeenCalledWith(t('common.error'),
            t('connectedServices.oauthPaste.alerts.failedToOpenUrl'), expect.any(Array));
    } finally { restoreAuth(); }
});
