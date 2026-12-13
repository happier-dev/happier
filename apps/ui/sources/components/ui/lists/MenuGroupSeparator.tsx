import * as React from 'react';
import { View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { themeSurfaceDataSet } from '@happier-dev/plugin-ui';
import { useHappierThemeSurfaceOverridesEnabled } from '@happier-dev/plugin-ui/presentation';
import { themeSurfaceStyles } from '@/theme/css/themeSurfaceStyles';
import { MENU_ROW_METRICS } from './itemDensityMetrics';

const styles = StyleSheet.create((theme) => ({
    // The menu's one group separator: on the text edge, inset like the words it parts, in the list-row rule's ink so
    // it reads in dark too (cscomp C2plus, LABPARITY-ACCEPT-C fix 4). The rows' fills stay edge to edge.
    separator: {
        height: StyleSheet.hairlineWidth,
        marginHorizontal: MENU_ROW_METRICS.paddingHorizontalPx,
        marginVertical: MENU_ROW_METRICS.groupSeparatorSpacingPx,
        backgroundColor: theme.colors.border.divider,
    },
}));

/**
 * The hairline between two groups of a menu (a menu's choices, then its operations). Every menu surface draws its
 * group separator through this one component: `ActionListSection`, `SelectableMenuResults` and the `SelectionList`
 * a popover hosts.
 */
export function MenuGroupSeparator(props: Readonly<{
    testID?: string;
    /** Replaces the default spacing when the surrounding section already carries part of it. */
    style?: StyleProp<ViewStyle>;
    onLayout?: (event: LayoutChangeEvent) => void;
}>): React.ReactElement {
    const surfaceOverridesEnabled = useHappierThemeSurfaceOverridesEnabled();
    return (
        <View
            testID={props.testID}
            {...{ dataSet: themeSurfaceDataSet('menu', 'separator', 'default') }}
            style={[styles.separator, props.style, themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'menu', part: 'separator' } : undefined)]}
            onLayout={props.onLayout}
        />
    );
}
