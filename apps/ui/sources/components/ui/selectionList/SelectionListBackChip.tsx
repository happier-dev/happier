import * as React from 'react';
import { View, Platform } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { Icon } from '@/components/ui/icons/Icon';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { useHappierMaterialColorResolver } from '@happier-dev/plugin-ui/presentation';
import { HappierPressable, type HappierPressableProps } from '@happier-dev/plugin-ui/presentation';

const stylesheet = StyleSheet.create((theme) => ({
    chip: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: theme.space.s8,
        paddingVertical: theme.space.s4,
        borderRadius: 6,
        backgroundColor: theme.colors.surface.pressedOverlay,
    },
    pressed: {
        opacity: motionTokens.press.opacity,
    },
    label: {
        fontSize: Platform.select({ ios: 13, default: 12 }),
        lineHeight: Platform.select({ ios: 16, default: 14 }),
        color: theme.colors.text.primary,
        marginLeft: theme.space.s4,
    },
}));

export type SelectionListBackChipProps = Readonly<{
    label: string;
    onPress: () => void;
    testID?: string;
    controlRef?: HappierPressableProps['controlRef'];
}>;

/**
 * Pill back affordance rendered in the SearchHeader's leading slot when the
 * step stack has more than one entry. The leading-slot swap (search-icon ↔
 * back-chip) is owned by `SelectionListSearchHeader`; this component is a
 * pure pressable.
 */
export function SelectionListBackChip(props: SelectionListBackChipProps): React.ReactElement {
    const { theme } = useUnistyles();
    const paintColor = useHappierMaterialColorResolver();
    const styles = stylesheet;
    return (
        <HappierPressable
            testID={props.testID}
            controlRef={props.controlRef}
            accessibilityRole="button"
            // With no parent name to show (the sheet already says it) the chip is the chevron alone, named Back.
            accessibilityLabel={props.label ? t('selectionList.backTo', { label: props.label }) : t('common.back')}
            onPress={props.onPress}
            style={({ pressed }) => [styles.chip, { backgroundColor: paintColor(theme.colors.surface.pressedOverlay) }, pressed && styles.pressed]}
        >
            <Icon name="caret-left" size={14} color={theme.colors.text.secondary} />
            {props.label ? <Text style={styles.label}>{props.label}</Text> : null}
        </HappierPressable>
    );
}
