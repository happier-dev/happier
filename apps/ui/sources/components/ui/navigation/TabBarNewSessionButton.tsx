import * as React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { GlassPanel } from '@/components/ui/glass/GlassPanel';
import { Icon } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { readPressFocusReturnTarget } from '@/keyboard/focusReturn';
import { resolveTabBarMetrics } from '@/components/ui/navigation/tabBarMetrics';
import { useSetting } from '@/sync/store/settingsReadHooks';
import { t } from '@/text';
import {
    shouldForceFreshNewSessionEntryFromPressEvent,
} from '@/components/sessions/new/navigation/newSessionOrdinaryEntryRoute';
import { NewSessionScreenEntry } from '@/components/sessions/new/NewSessionScreenEntry';
import { useOpenNewSession } from '@/components/sessions/new/navigation/newSessionEntry';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { usePageCreateAction } from '@/components/navigation/mobile/chrome/pageCreateAction';

/**
 * The "+" capsule that sits beside the floating tab bar on the sessions surface: the phone's one,
 * thumb-reachable way into the new-session flow (the header has no "+" of its own).
 *
 * It is a SIBLING of the bar, never a fifth tab: creating a session is not a navigation
 * destination, it must never take the active-tab highlight, and iOS 26 places its own search button
 * the same way. `FloatingTabBarSurface` gives it a square cell as tall as the bar, so this component
 * only fills that cell (`GlassPanel` `frameStyle`, so the cast shadow and the glass share it) and
 * lets `GlassPanel` paint the same material, rim and cast shadow as the bar.
 */

/** Matches the bar's capsule; both clamp to a full pill at any height. */
const CAPSULE_RADIUS = 999;

const styles = StyleSheet.create({
    capsule: {
        // Fills the square cell `FloatingTabBarSurface` gives its accessory (as wide as the bar is
        // tall), so the tab-bar size setting sizes it and nothing here hardcodes a size.
        flex: 1,
    },
    press: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: CAPSULE_RADIUS,
    },
    pressed: {
        opacity: motionTokens.press.opacitySubtle,
    },
});


export function useTabBarNewSessionPress() {
    const openNewSession = useOpenNewSession();
    return React.useCallback((event?: unknown) => {
        openNewSession({
            forceFresh: shouldForceFreshNewSessionEntryFromPressEvent(event),
            opener: readPressFocusReturnTarget(event),
        });
    }, [openNewSession]);
}

/**
 * The one floating create capsule: the bar's "+" (Sessions' new session, or a main screen's own create action).
 * The glass, its rim and cast shadow, the press and the glyph are one.
 */
function FloatingCreateCapsule(props: Readonly<{
    testID: string;
    accessibilityLabel: string;
    onPress: (event?: unknown) => void;
    frameStyle: StyleProp<ViewStyle>;
    preload?: () => void;
}>) {
    const { theme } = useUnistyles();
    const metrics = resolveTabBarMetrics(useSetting('tabBarSize'), useSetting('tabBarShowLabels'));
    return (
        <GlassPanel radius={CAPSULE_RADIUS} frameStyle={props.frameStyle}>
            <HappierPressable
                testID={props.testID}
                accessibilityLabel={props.accessibilityLabel}
                onPress={props.onPress}
                onPressIn={props.preload}
                onHoverChange={props.preload ? (hovered) => { if (hovered) props.preload?.(); } : undefined}
                // Keep this capsule's hit area out of the neighbouring tab's expanded press area.
                style={(state) => [
                    styles.press,
                    state.pressed ? styles.pressed : null,
                    focusRingStyle({ focused: state.focused, color: theme.colors.border.focus }),
                ]}
            >
                <Icon name="plus" size={metrics.iconSize} color={theme.colors.text.primary} />
            </HappierPressable>
        </GlassPanel>
    );
}

/**
 * The bar's "+" capsule for a main screen's own create action (`usePageCreateAction`): the same capsule as Sessions'
 * new-session "+", running whatever the page in front lends it, and an empty cell while it lends nothing.
 */
export const TabBarPageCreateButton = React.memo(function TabBarPageCreateButton() {
    const action = usePageCreateAction();
    if (!action) return <View />;
    return (
        <FloatingCreateCapsule testID={`tabbar-create:${action.testID}`} accessibilityLabel={action.label}
            onPress={action.onPress} frameStyle={styles.capsule} />
    );
});

export const TabBarNewSessionButton = React.memo(function TabBarNewSessionButton() {
    const handlePress = useTabBarNewSessionPress();
    return (
        <FloatingCreateCapsule
            testID="tabbar-start-new-session"
            accessibilityLabel={t('newSession.title')}
            onPress={handlePress}
            preload={NewSessionScreenEntry.preload}
            frameStyle={styles.capsule}
        />
    );
});
