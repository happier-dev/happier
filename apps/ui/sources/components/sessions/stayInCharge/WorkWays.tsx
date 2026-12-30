import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

import { WorkTimeLines, type WorkTimeLine, type WorkTimeMark } from './WorkTimeLines';

export type WorkWay = Readonly<{
    key: string;
    title: string;
    description: string;
    picture?: Readonly<{ lines: readonly WorkTimeLine[]; marks: readonly WorkTimeMark[]; accessibilityLabel: string }>;
    /** Between its picture and its button, when the way itself has a choice. */
    choice?: React.ReactNode;
    actionLabel: string;
    /** The one way this asks for first. */
    primary?: boolean;
    disabled?: boolean;
    onPress: () => void | Promise<void>;
}>;

/** Two ways on beside each other, each drawn in time. They stand under each other where the host is narrow. */
export const WorkWays = React.memo(function WorkWays({ title, ways, testID }: Readonly<{ title: string; ways: readonly WorkWay[]; testID: string }>) {
    const [width, setWidth] = React.useState(0);
    const stacked = width > 0 && width < 520;
    return <View style={styles.window}>
        <Text accessibilityRole="header" style={styles.windowTitle}>{title}</Text>
        <View testID={testID} onLayout={event => setWidth(Math.round(event.nativeEvent.layout.width))}
        style={[styles.ways, stacked ? styles.stacked : null]}>
        {ways.map(way => <View key={way.key} testID={`${testID}:${way.key}`} style={[styles.way, stacked ? null : styles.wayBeside]}>
            <Text accessibilityRole="header" style={styles.title}>{way.title}</Text>
            <Text style={styles.description}>{way.description}</Text>
            <View style={styles.foot}>
                {/* A narrow host shows whom the choice is about; the others go on either way. */}
                {way.picture ? <WorkTimeLines {...way.picture} lines={stacked ? way.picture.lines.filter(line => !line.apart) : way.picture.lines} /> : null}
                {way.choice}
                <RoundButton testID={`${testID}:${way.key}:choose`} size={stacked ? 'sheet' : 'normal'} display={way.primary ? 'default' : 'secondary'}
                    title={way.actionLabel} disabled={way.disabled} onPress={() => { void way.onPress(); }}
                    style={stacked ? styles.wide : styles.hug} />
            </View>
        </View>)}
        </View>
    </View>;
});

const styles = StyleSheet.create(theme => ({
    window: { gap: theme.space.s14 },
    windowTitle: { ...Typography.variant('lead', 'semiBold'), color: theme.colors.text.primary },
    ways: { flexDirection: 'row', gap: theme.space.s8, width: '100%' },
    stacked: { flexDirection: 'column' },
    way: {
        minWidth: 0, padding: theme.space.s14, borderRadius: theme.borderRadius.lg,
        borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base,
    },
    wayBeside: { flex: 1 },
    title: { ...Typography.variant('label', 'semiBold'), color: theme.colors.text.primary },
    description: { ...Typography.variant('meta'), color: theme.colors.text.secondary, marginTop: theme.space.s2 },
    // Pictures and buttons of both ways end on one line, whatever their sentences need.
    foot: { marginTop: 'auto', paddingTop: theme.space.s4, gap: theme.space.s12 },
    wide: { width: '100%' },
    hug: { alignSelf: 'flex-start' },
}));
