import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { Text } from '@/components/ui/text/Text';
import { useDeviceType } from '@/utils/platform/responsive';

import type { SuiteValue } from './suiteStartingStatePresentation';

const CARET_PX = 11;

/** One line of the Starting state: what it is about at the left, its value beside it; above it on a phone. */
export function SuiteStartingStateLine(props: Readonly<{ label: string; first: boolean; testID: string; children: React.ReactNode }>): React.ReactElement {
    const stacked = useDeviceType() === 'phone';
    return (
        <View testID={props.testID} style={[styles.line, stacked ? styles.lineStacked : null, props.first ? null : styles.ruled]}>
            <View style={stacked ? null : styles.label}><Text variant={stacked ? 'meta' : 'body'} numberOfLines={3} style={styles.labelText}>{props.label}</Text></View>
            <View style={styles.value}>{props.children}</View>
        </View>
    );
}

const words = (value: SuiteValue) => (
    <View style={styles.words}>
        <Text variant="label" style={styles.name}>{value.name}</Text>
        {value.detail ? <Text variant="reading" style={styles.detail}>{value.detail}</Text> : null}
    </View>
);

/** The value a line's press changes: its name, quieter words after it, and a small caret. Read only, it is words alone. */
export function SuiteStartingStateValue(props: Readonly<{
    value: SuiteValue;
    label: string;
    editable: boolean;
    expanded?: boolean;
    onPress: () => void;
    testID: string;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    if (!props.editable) return <View testID={props.testID} style={styles.press}>{words(props.value)}</View>;
    return (
        <HappierPressable testID={props.testID} accessibilityRole="button" {...(props.expanded === undefined ? {} : { expanded: props.expanded })} onPress={props.onPress}
            accessibilityLabel={[props.label, [props.value.name, props.value.detail].filter(Boolean).join(' ')].join('. ')}
            style={state => [styles.press, (state as { hovered?: boolean }).hovered || props.expanded ? styles.over : null,
                focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}>
            {words(props.value)}
            <Icon name="caret-down" size={CARET_PX} color={theme.colors.text.tertiary} />
        </HappierPressable>
    );
}

const styles = StyleSheet.create(theme => ({
    line: { flexDirection: 'row', alignItems: 'flex-start', minHeight: 44, paddingVertical: theme.space.s4, marginHorizontal: PAGE_LIST_METRICS.rowPaddingHorizontalPx },
    lineStacked: { flexDirection: 'column', alignItems: 'stretch', paddingTop: theme.space.s8 },
    ruled: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    /** One column for every label: a long one wraps, three lines at most, rather than pushing the values out of line. */
    label: { width: 132, paddingVertical: theme.space.s8, paddingEnd: theme.space.s12 },
    labelText: { color: theme.colors.text.secondary },
    value: { flex: 1, minWidth: 0, justifyContent: 'center' },
    /** Its words stand on the column's edge; the room around them is the press. */
    press: { alignSelf: 'flex-start', maxWidth: '100%', flexDirection: 'row', alignItems: 'center', columnGap: theme.space.s8,
        minHeight: 32, marginVertical: theme.space.s2, marginStart: -theme.space.s8, paddingHorizontal: theme.space.s8, paddingVertical: theme.space.s4, borderRadius: theme.space.s8 },
    words: { flexShrink: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: theme.space.s8 },
    over: { backgroundColor: theme.colors.surface.pressedOverlay },
    name: { color: theme.colors.text.primary, flexShrink: 1 },
    detail: { color: theme.colors.text.secondary, flexShrink: 1 },
}));
