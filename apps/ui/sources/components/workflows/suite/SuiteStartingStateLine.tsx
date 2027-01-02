import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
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

/**
 * The value a line's press changes, and a small caret: a name of its own stands out, the quieter words after it are
 * left to its menu on a phone. `inline`: it goes on with the section's own sentence.
 */
export function SuiteStartingStateValue(props: Readonly<{
    value: SuiteValue;
    label: string;
    editable: boolean;
    /** The press opens a details sheet that also has a read-only view. */
    inspectable?: boolean;
    expanded?: boolean;
    inline?: boolean;
    /** Work on the value is under way: what it is, in place of the way to change it. */
    busy?: string | null;
    onPress: () => void;
    testID: string;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const { inline, value } = props;
    const lines = phone ? undefined : 1;
    const words = (
        <>
            <Text variant="body" numberOfLines={lines} style={[styles.text, value.quiet ? styles.quiet : styles.ink]}>
                {value.named ? <><Text variant="body" style={[styles.ink, styles.named]}>{value.named}</Text>{` ${value.text}`}</> : value.text}
            </Text>
            {value.detail && !phone ? <Text variant="body" numberOfLines={1} style={[styles.text, styles.quiet]}>{value.detail}</Text> : null}
        </>
    );
    const box = [styles.press, phone ? styles.pressPhone : null, inline ? styles.pressInline : null];
    if (props.busy) return <View testID={props.testID} style={box}>{words}<ActivitySpinner size="small" /><Text testID={`${props.testID}-busy`} variant="body" style={[styles.text, styles.quiet]}>{props.busy}</Text></View>;
    if (!props.editable && !props.inspectable) return <View testID={props.testID} style={box}>{words}</View>;
    return (
        <HappierPressable testID={props.testID} accessibilityRole="button" {...(props.expanded === undefined ? {} : { expanded: props.expanded })} onPress={props.onPress}
            accessibilityLabel={[props.label, [value.named, value.text, value.detail].filter(Boolean).join(' ')].join('. ')}
            style={state => [...box, (state as { hovered?: boolean }).hovered || props.expanded ? styles.over : null,
                focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}>
            {words}
            <Icon name="caret-down" size={CARET_PX} color={theme.colors.text.tertiary} />
        </HappierPressable>
    );
}

const LINE_PX = 36;
const styles = StyleSheet.create(theme => ({
    line: { flexDirection: 'row', alignItems: 'flex-start', paddingVertical: theme.space.s4, paddingStart: PAGE_LIST_METRICS.rowPaddingHorizontalPx, paddingEnd: theme.space.s6 },
    lineStacked: { flexDirection: 'column', alignItems: 'stretch', paddingTop: theme.space.s8 },
    ruled: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    /** One column for every label: a long one wraps, three lines at most, rather than pushing the values out of line. */
    label: { width: 122, minHeight: LINE_PX, justifyContent: 'center', paddingEnd: theme.space.s8 },
    labelText: { color: theme.colors.text.secondary },
    value: { flex: 1, minWidth: 0, justifyContent: 'center' },
    /** Its words stand on the column's edge; the room around them is the press. */
    press: { alignSelf: 'flex-start', maxWidth: '100%', flexDirection: 'row', alignItems: 'center', columnGap: theme.space.s8,
        minHeight: 30, marginVertical: 3, marginStart: -theme.space.s8, paddingHorizontal: theme.space.s8, borderRadius: theme.space.s8 },
    pressPhone: { minHeight: LINE_PX, marginVertical: 0, paddingVertical: theme.space.s4 },
    /** It takes no more height than the sentence's own line, and no room it would have to shrink into. */
    pressInline: { minHeight: 26, marginVertical: -4, marginStart: 0, paddingHorizontal: theme.space.s6, paddingVertical: 0 },
    over: { backgroundColor: theme.colors.surface.pressedOverlay },
    text: { flexShrink: 1 },
    ink: { color: theme.colors.text.primary },
    named: { ...Typography.default('medium') },
    quiet: { color: theme.colors.text.secondary },
}));
