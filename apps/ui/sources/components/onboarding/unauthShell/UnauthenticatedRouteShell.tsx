import * as React from 'react';
import type { WelcomePlanetState } from '@happier-dev/brand/planet-placement';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useOptionalAuth } from '@/auth/context/AuthContext';
import { resolveAppShellChromeHost } from '@/components/appShell/resolveAppShellChromeHost';
import { isDesktopHost } from '@/utils/platform/desktopHost';

import { SignedOutWindowControls } from './SignedOutWindowControls';
import { UnauthenticatedSplitShell } from './UnauthenticatedSplitShell';

/**
 * The shell of every signed-out route that is one step rather than the welcome wizard itself: Team
 * invitation and sign-in, standalone recovery (key, lost access, restore, show QR) and terminal
 * sign-in. Each sits in the welcome split's workflow pane at the top, under the compact mark on a
 * phone, so moving between them changes what sits there and never where it starts; a state card
 * does not drift to the middle of the pane.
 */
export function UnauthenticatedRouteShell(props: Readonly<{
    testID: string;
    /** Identifies what the workflow pane presents. */
    stepId: string;
    planet?: WelcomePlanetState;
    onBack?: () => void;
    children: React.ReactNode;
}>) {
    // Signed in, the App's own shell draws the window buttons.
    const chromeHost = resolveAppShellChromeHost({
        isAuthenticated: useOptionalAuth()?.isAuthenticated === true,
        isDesktopHost: isDesktopHost(), isTablet: true, isTerminalConnectRoute: false,
    });
    return (
        <View style={styles.frame}>
            <UnauthenticatedSplitShell
                testID={props.testID}
                stepId={props.stepId}
                isWelcomeStep={false}
                planet={props.planet}
                showMobileWordmark
                onBack={props.onBack}
            >
                {/* Natural height: a state's own centering has nothing to centre in, so it sits at the top. */}
                <View style={styles.top}>{props.children}</View>
            </UnauthenticatedSplitShell>
            {chromeHost === 'unauth-shell' ? <SignedOutWindowControls /> : null}
        </View>
    );
}

const styles = StyleSheet.create(() => ({
    frame: {
        flex: 1,
    },
    top: {
        width: '100%',
    },
}));
