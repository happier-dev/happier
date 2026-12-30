import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_WORK_PANE_METRICS, PiecePictureMini, type PiecePictureMark } from '@happier-dev/plugin-ui/presentation';

import { useWorkTheme } from '@/components/work/workTheme';
import { t } from '@/text';

import { useSessionWorkSources } from './sessionWorkSources';

/**
 * The pieces one helper is on, one block for each, in the order of the job. A single piece is the row itself, so
 * blocks begin at two.
 */
export function WorkRowPieces(props: Readonly<{ itemKey: string; inset?: boolean;
    /** Nobody works on them now. */
    still?: boolean }>) {
    const pieces = useSessionWorkSources()?.projection.piecesByWorkerKey.get(props.itemKey);
    const theme = useWorkTheme();
    const marks = React.useMemo((): readonly PiecePictureMark[] => (pieces ?? []).map(piece => ({ key: piece.key, state: piece.group, step: 0 })), [pieces]);
    if (marks.length < 2) return null;
    const done = marks.filter(mark => mark.state === 'done').length;
    return (
        <View testID={`session-work-pieces:${props.itemKey}`} accessible accessibilityRole="image"
            accessibilityLabel={t('stepIn.ready', { done, total: marks.length })} style={[props.inset === false ? null : styles.inset, props.still ? styles.still : null]}>
            <PiecePictureMini marks={marks} theme={theme} />
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    inset: {
        paddingLeft: HAPPIER_WORK_PANE_METRICS.rowTitleInsetPx,
        paddingBottom: theme.space.s10,
    },
    still: { opacity: 0.55 },
}));
