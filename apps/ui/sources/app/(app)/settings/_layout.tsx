import * as React from 'react';
import { Stack } from '@/components/appShell/workspace/destinationRoute';
import { useDestinationInstanceKey, useDestinationPathname } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useUnistyles } from 'react-native-unistyles';

import { useOptionalAuth } from '@/auth/context/AuthContext';
import { SettingsShell } from '@/components/settings/shell/SettingsShell';
import { AccountSettingsUpgradeNotice } from '@/components/settings/shell/AccountSettingsUpgradeNotice';
import { NavigationTitleChromeProvider, useNavigationTitleChromeShowsTitle } from '@/components/ui/layout/PageHeader';
import { NavigationLargeTitleProvider, useNavigationPageTopOpen, useNavigationTitleChromePublisher } from '@/components/ui/layout/navigationTitleChrome';
import { RouteModalPortalScope } from '@/components/navigation/RouteModalPortalScope';
import { createAppStackScreenOptions, useAppStackUsesCustomHeader } from '@/components/navigation/createAppStackScreenOptions';
import { getSettingsStackScreenDefinitions } from '@/components/settings/navigation/settingsRouteRegistry';
import { createSettingsLayoutRoute } from '@/components/settings/navigation/createSettingsLayoutRoute';
import { SettingsPresentationRouteKeeper } from '@/components/settings/navigation/SettingsPresentationRouteKeeper';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useHostedVoiceBalanceDemand } from '@/sync/domains/voice/hostedVoiceBalanceResource';
import { useSetting } from '@/sync/store/hooks';
import { useDeviceType } from '@/utils/platform/responsive';
import { t, usePreferredLanguage } from '@/text';

function VoiceSettingsBalanceDemand() {
    const path = useDestinationPathname();
    const presented = useLayoutPresentationActive();
    if (!presented || (path !== SETTINGS_ROUTES.voice && path !== SETTINGS_ROUTES.voiceDictation)) return null;
    return <PresentedVoiceBalanceDemand dictation={path === SETTINGS_ROUTES.voiceDictation} />;
}

function PresentedVoiceBalanceDemand({ dictation }: { dictation: boolean }) {
    const voice = useSetting('voice');
    useHostedVoiceBalanceDemand(dictation || !!voice?.providerId);
    return null;
}

function SettingsLayoutBody() {
    const showAccountNavigation = useOptionalAuth()?.isAuthenticated === true;
    const hosted = useDestinationInstanceKey() !== null;
    const hostedShowsTitle = useNavigationTitleChromeShowsTitle();
    const pageTopOpen = useNavigationPageTopOpen();
    const publisher = useNavigationTitleChromePublisher();
    const { theme } = useUnistyles();
    const preferredLanguage = usePreferredLanguage();

    const deviceType = useDeviceType();
    // On tablet/desktop settings is presented as a modal (there is no bottom tab bar); on
    // phones it is a full-screen tab reached via the bottom tab bar. This uses the same
    // `useDeviceType` signal that drives the tab bar, so the modal card, the header close
    // affordance, and the tab bar stay in lock-step. In modal mode we cap the shell to a
    // centered card and add a close button; on phones neither applies.
    const isModalPresentation = deviceType !== 'phone';
    const shouldUseCustomHeader = useAppStackUsesCustomHeader();
    const screenOptions = React.useMemo(() => createAppStackScreenOptions({
        headerBackTitle: t('common.back'),
        shouldUseCustomHeader,
        theme,
    }), [preferredLanguage, shouldUseCustomHeader, theme]);
    const screenDefinitions = React.useMemo(
        () => getSettingsStackScreenDefinitions(t, { isModalPresentation }),
        [preferredLanguage, isModalPresentation],
    );

    const navigator = <Stack screenOptions={screenOptions}>
        {screenDefinitions.map((definition) => <Stack.Screen key={definition.name}
            name={definition.name} options={definition.options} />)}
    </Stack>;
    return (
        <RouteModalPortalScope>
            {/* Crossing the phone width remounts this navigator; this keeps the page that was open. */}
            {hosted ? null : <SettingsPresentationRouteKeeper deviceType={deviceType} />}
            {/* A phone's bar names the parent and each page names itself with a large title; the modal has no bar. */}
            <NavigationLargeTitleProvider largeTitle={deviceType === 'phone'}>
            <NavigationTitleChromeProvider showsTitle={hosted ? hostedShowsTitle : !isModalPresentation} pageTopOpen={pageTopOpen} publisher={publisher ?? undefined}>
            <SettingsShell showAccountNavigation={showAccountNavigation}>
                <VoiceSettingsBalanceDemand />
                <AccountSettingsUpgradeNotice />
                {navigator}
            </SettingsShell>
            </NavigationTitleChromeProvider>
            </NavigationLargeTitleProvider>
        </RouteModalPortalScope>
    );
}

export default createSettingsLayoutRoute(SettingsLayoutBody);
