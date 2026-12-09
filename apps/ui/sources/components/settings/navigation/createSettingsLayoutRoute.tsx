import * as React from 'react';
import { Slot, Stack } from 'expo-router';

import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { getSettingsStackScreenDefinitions, type SettingsNestedNavigator } from './settingsRouteRegistry';
import { t } from '@/text';
import { NavigatorSafeAreaBleed } from '@/components/navigation/safeArea/HorizontalSafeArea';
import { renderAppStackScreen } from '@/components/navigation/appStackScreenLayout';

function SettingsLayoutUrlMirror(props: Readonly<{ navigator?: SettingsNestedNavigator | 'prompts' }>) {
    // Prompts is a Slot layout; its child collections each retain their own navigator.
    if (props.navigator === 'prompts') return <Slot />;
    const screens = getSettingsStackScreenDefinitions(t, { navigator: props.navigator, isModalPresentation: true });
    return <NavigatorSafeAreaBleed><Stack screenOptions={{ headerShown: false }} screenLayout={renderAppStackScreen}>
        {screens.map(screen => <Stack.Screen key={screen.name} name={screen.name} options={screen.options} />)}
    </Stack></NavigatorSafeAreaBleed>;
}

/** Keep Expo's route state/serialization without mounting the hosted layout's domain owners twice. */
export const SettingsLayoutRoute = React.memo(function SettingsLayoutRoute(props: Readonly<{
    Body: React.ComponentType;
    navigator?: SettingsNestedNavigator | 'prompts';
}>) {
    const mirror = React.useMemo(
        () => <SettingsLayoutUrlMirror navigator={props.navigator} />,
        [props.navigator],
    );
    return <WorkspaceRouteEntry Body={props.Body} mirror={mirror} />;
});

/** Keep Expo's route state/serialization without mounting the hosted layout's domain owners twice. */
export function createSettingsLayoutRoute(Body: React.ComponentType, navigator?: SettingsNestedNavigator | 'prompts') {
    return React.memo(function SettingsLayoutRouteEntry() {
        return <SettingsLayoutRoute Body={Body} navigator={navigator} />;
    });
}
