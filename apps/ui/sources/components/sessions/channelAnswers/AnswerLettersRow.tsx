import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useLayoutMaxWidthStyle } from '@/components/ui/layout/layout';
import { useViewportClass } from '@/utils/platform/useViewportClass';

/** Consecutive answers of one turn: two beside each other, below each other where two don't fit (lab agents-at-work-1227, story 5). */
export function AnswerLettersRow(props: Readonly<{ messageIds: readonly string[]; renderLetter: (messageId: string) => React.ReactNode }>) {
    const maxWidth = useLayoutMaxWidthStyle();
    const phone = useViewportClass() === 'compact';
    return (
        <View style={styles.centered}>
            <View testID="channel-answers-row" style={[styles.row, maxWidth]}>
                {props.messageIds.map(messageId => <View key={messageId} style={styles.cell}>{props.renderLetter(messageId)}</View>)}
                {/* The last of an odd number keeps its half. */}
                {!phone && props.messageIds.length % 2 === 1 ? <View style={styles.cell} /> : null}
            </View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    centered: { width: '100%', flexDirection: 'row', justifyContent: 'center' },
    row: { flexGrow: 1, flexBasis: 0, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', rowGap: theme.space.s32 },
    // Over a third of the row, so a third letter always starts the next one.
    cell: { flexGrow: 1, flexShrink: 1, flexBasis: '40%', minWidth: 300 },
}));
