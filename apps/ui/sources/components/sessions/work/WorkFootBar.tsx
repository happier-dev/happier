import * as React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { PieceMark, type PiecePictureMark } from '@happier-dev/plugin-ui/presentation';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { Text } from '@/components/ui/text/Text';
import { useWorkTheme } from '@/components/work/workTheme';
import { shadowLevelStyle } from '@/shadowElevation';
import { t } from '@/text';

const MARKS_MAX = 10;
const MARKS_MIN_WIDTH = 480;

/** The card over the foot of Work that says who gets something and holds what they get. */
export function WorkFootBar(props: React.PropsWithChildren<Readonly<{ testID: string; style?: StyleProp<ViewStyle> }>>) {
    return <View testID={props.testID} style={[styles.bar, props.style]}>{props.children}</View>;
}

/** Who is chosen, who goes on working beside them, and the way out. */
export function WorkChosenHead(props: React.PropsWithChildren<Readonly<{
    marks: readonly Readonly<{ key: string; state: PiecePictureMark['state'] }>[];
    count: number;
    othersWorking: number;
    onEnd: () => void;
}>>) {
    const workTheme = useWorkTheme();
    const [wide, setWide] = React.useState(false);
    return (
        <View style={styles.head} onLayout={event => setWide(event.nativeEvent.layout.width >= MARKS_MIN_WIDTH)}>
            {wide && props.marks.length > 0 ? (
                <View style={styles.marks} accessible={false} importantForAccessibility="no-hide-descendants">
                    {props.marks.slice(0, MARKS_MAX).map(({ key, state }, index) => (
                        <View key={key} style={[styles.mark, index > 0 ? styles.overlap : null]}><PieceMark state={state} size={20} theme={workTheme} /></View>
                    ))}
                </View>
            ) : null}
            <View style={styles.words}>
                <Text variant="label" emphasis="semiBold" style={styles.title}>{t('stepIn.chosen', { count: props.count })}</Text>
                {props.othersWorking > 0 ? <Text variant="meta" style={styles.others}>{t('stepIn.othersWork', { count: props.othersWorking })}</Text> : null}
            </View>
            {props.children}
            <IconButton testID="work-selection-end" iconName="x" variant="plain" accessibilityLabel={t('stepIn.endSelecting')} onPress={props.onEnd} />
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    bar: {
        marginHorizontal: { xs: theme.space.s8, md: theme.space.s12 },
        marginBottom: theme.space.s12,
        paddingBottom: theme.space.s8,
        borderRadius: 18,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.edge.floatingFill,
        ...shadowLevelStyle(theme.colors.shadowLevels[6]),
    },
    marks: { flexDirection: 'row', flexShrink: 0 },
    // The marks are see-through: each one covers the edge of the one before it.
    mark: { borderRadius: 6, backgroundColor: theme.colors.edge.floatingFill },
    overlap: { marginLeft: -5 },
    head: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        paddingLeft: theme.space.s16,
        paddingRight: theme.space.s8,
        paddingTop: theme.space.s10,
    },
    words: { flex: 1, minWidth: 0 },
    title: { color: theme.colors.text.primary },
    others: { color: theme.colors.text.secondary },
}));
