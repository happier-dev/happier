import * as React from 'react';
import { NavigationContainer, NavigationIndependentTree } from '@react-navigation/native';
import { useGlassNavigationTheme } from '@/components/ui/glass/GlassNavigationThemeProvider';

const DISABLED_NAVIGATION_LINKING = { enabled: false, prefixes: [] };
const DISABLED_DOCUMENT_TITLE = { enabled: false };

/**
 * The cockpit owns a self-contained tab history beneath an Expo route. SDK58
 * reserves the fork's container for ExpoRoot, so this tree stays on the
 * standalone navigation family and receives the app theme at this boundary.
 */
export function SessionCockpitNavigationTree(props: React.PropsWithChildren<Readonly<{
    onStateChange?: (state: unknown) => void;
}>>) {
    const theme = useGlassNavigationTheme();
    return <NavigationIndependentTree>
        <NavigationContainer
            theme={theme}
            linking={DISABLED_NAVIGATION_LINKING}
            documentTitle={DISABLED_DOCUMENT_TITLE}
            onStateChange={props.onStateChange}
        >
            {props.children}
        </NavigationContainer>
    </NavigationIndependentTree>;
}
