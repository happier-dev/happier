import React from 'react';
import renderer from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { installNavigationShellCommonModuleMocks } from './navigationShellTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const localSettings = vi.hoisted(() => ({ headerLogoConnectionStatus: false }));

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));

installNavigationShellCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Platform: { OS: 'android' },
            View: 'View',
            Text: 'Text',
            Pressable: 'Pressable',
            ActivityIndicator: 'ActivityIndicator',
        });
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ router: { push: async () => {} }, pathname: '/' }).module;
    },
    storage: async (importOriginal) => {
        const { createPartialStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
        return createPartialStorageModuleMock(importOriginal, {
            useFriendRequests: () => [],
            useSocketStatus: () => ({ status: 'connected' }),
            useRealtimeStatus: () => ({ status: 'idle' }),
            useLocalSetting: (name: string) => {
                if (name === 'headerLogoConnectionStatus') return localSettings.headerLogoConnectionStatus;
                throw new Error(`Unexpected local setting: ${name}`);
            },
            useLocalSettingMutable: (name: string) => {
                if (name === 'sessionsListStorageTab') return ['persisted', vi.fn()] as const;
                throw new Error(`Unexpected local setting: ${name}`);
            },
            useSetting: (key: string) => {
                if (key === 'serverSelectionGroups') return [];
                if (key === 'serverSelectionActiveTargetKind') return 'main_selection';
                if (key === 'serverSelectionActiveTargetId') return '';
                return null;
            },
            useSettings: () => ({}),
        });
    },
});

vi.mock('@/hooks/session/useVisibleSessionListViewData', () => ({
    useVisibleSessionListViewData: () => [],
    useHasHiddenInactiveSessions: () => false,
    countVisibleSessionListSessions: () => 0,
}));
vi.mock('@/utils/platform/responsive', () => ({ useIsTablet: () => false }));
vi.mock('@/hooks/server/useFriendsEnabled', () => ({ useFriendsEnabled: () => true }));
vi.mock('@/hooks/server/useFriendsIdentityReadiness', () => ({ useFriendsIdentityReadiness: () => ({ ready: true }) }));
vi.mock('@/hooks/server/useAutomationsSupport', () => ({ useAutomationsSupport: () => ({ enabled: true }) }));
vi.mock('@/hooks/server/useFeatureEnabled', () => ({ useFeatureEnabled: () => false }));
vi.mock('@/hooks/server/useFeatureDecision', () => ({
    useFeatureDecision: () => ({
        state: 'disabled', blockerCode: 'feature_disabled', blockedBy: 'local_policy', diagnostics: [],
        evaluatedAt: 0, featureId: 'sessions.direct', scope: { scopeKind: 'main_selection' },
    }),
}));
vi.mock('@/hooks/ui/useTabState', () => ({
    useTabState: () => ({ activeTab: 'sessions', setActiveTab: async () => {}, isLoading: false }),
}));
vi.mock('@react-navigation/native', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return createReactNavigationNativeMock();
});
vi.mock('@/components/sessions/guidance/SessionGettingStartedGuidance', () => ({ SessionGettingStartedGuidance: 'SessionGettingStartedGuidance' }));
vi.mock('@/components/sessions/shell/SessionsList', () => ({ SessionsList: 'SessionsList' }));
vi.mock('@/components/ui/buttons/FABWide', () => ({ FABWide: 'FABWide' }));
vi.mock('@/components/ui/navigation/TabBar', () => ({ TabBar: 'TabBar' }));
vi.mock('@/components/navigation/shell/InboxView', () => ({ InboxView: 'InboxView' }));
vi.mock('@/components/sessions/shell/SessionsListWrapper', () => ({ SessionsListWrapper: 'SessionsListWrapper' }));
vi.mock('@/components/navigation/Header', () => ({ Header: 'Header' }));
vi.mock('@/components/ui/navigation/HeaderLogo', () => ({ HeaderLogo: 'HeaderLogo' }));
vi.mock('@/components/voice/surface/VoiceSurface', () => ({ VoiceSurface: 'VoiceSurface' }));
vi.mock('@/components/sessions/usage/ProviderUsageStrip', () => ({ ProviderUsageStrip: 'ProviderUsageStrip' }));
vi.mock('@/sync/domains/server/serverConfig', () => ({ isUsingCustomServer: () => false }));
vi.mock('@/track', () => ({ trackFriendsSearch: () => {} }));
// The connection menu has its own tests; here only its placement in the header matters.
vi.mock('@/components/navigation/ConnectionStatusControl', () => ({ ConnectionStatusControl: 'ConnectionStatusControl' }));

async function renderPhoneHeader() {
    const { MainView } = await import('./MainView');
    const tree: renderer.ReactTestRenderer = (await renderScreen(<MainView variant="phone" />)).tree;
    const header = tree.root.findByType('Header' as never);
    const left = await renderScreen(<>{header.props.headerLeft()}</>);
    const title = await renderScreen(<>{header.props.title}</>);
    const controls = (screen: Awaited<ReturnType<typeof renderScreen>>) => screen.tree.root
        .findAllByType('ConnectionStatusControl' as never).map((node) => node.props.variant);
    return {
        leftControls: controls(left),
        leftHasPlainLogo: left.tree.root.findAllByType('HeaderLogo' as never).length > 0,
        titleControls: controls(title),
        titleText: title.getTextContent(),
    };
}

describe('MainView phone header logo connection status', () => {
    beforeEach(() => { localSettings.headerLogoConnectionStatus = false; });

    it('keeps the plain logo with the tab title and connection text when the option is off', async () => {
        const header = await renderPhoneHeader();
        expect(header.leftHasPlainLogo).toBe(true);
        expect(header.leftControls).toEqual([]);
        expect(header.titleControls).toEqual(['header']);
        expect(header.titleText).toContain('tabs.sessions');
    });

    it('shows connection status on the logo, which opens the connection menu, and drops the text beside it', async () => {
        localSettings.headerLogoConnectionStatus = true;
        const header = await renderPhoneHeader();
        expect(header.leftHasPlainLogo).toBe(false);
        expect(header.leftControls).toEqual(['logo']);
        expect(header.titleControls).toEqual([]);
        expect(header.titleText).not.toContain('tabs.sessions');
    });
});
