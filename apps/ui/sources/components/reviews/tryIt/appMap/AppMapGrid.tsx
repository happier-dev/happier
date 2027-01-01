import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';

/** Lab `qmap`: three across; on a phone two large ones or three small ones. */
const GAPS = { tile: { across: 20, down: 24 }, phoneTile: { across: 14, down: 18 }, mini: { across: 17, down: 14 }, phoneMini: { across: 14, down: 12 } } as const;

/** Equal tiles beside each other. A tile keeps its place in the tree when it moves to another line. */
export function AppMapGrid(props: Readonly<{ columns: number; size: keyof typeof GAPS; children: React.ReactNode;
    /** The first one takes the whole line, so an odd number leaves no hole. */
    firstWide?: boolean }>) {
    const { across, down } = GAPS[props.size];
    return <View style={[styles.grid, { marginHorizontal: -across / 2, rowGap: down }]}>
        {React.Children.map(props.children, (child, index) => <View style={{ width: props.firstWide && index === 0 ? '100%' : `${100 / props.columns}%`, paddingHorizontal: across / 2 }}>{child}</View>)}
    </View>;
}

/** One group a person would name. Features without one stand without a heading. */
export function AppMapSection(props: Readonly<{ title: string | undefined; testID: string; first?: boolean; tight?: boolean; children: React.ReactNode }>) {
    return <View testID={props.testID} accessibilityLabel={props.title} style={[styles.section, props.first ? styles.first : props.tight ? styles.tight : null]}>
        {props.title ? <Text variant="heading" accessibilityRole="header" aria-level={2} style={styles.title}>{props.title}</Text> : null}
        {props.children}
    </View>;
}

const styles = StyleSheet.create(theme => ({
    grid: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start' },
    section: { gap: theme.space.s12, marginTop: theme.space.s32 },
    tight: { marginTop: theme.space.s24 },
    first: { marginTop: 0 },
    title: { color: theme.colors.text.primary },
}));
