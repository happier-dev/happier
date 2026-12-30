import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_WORK_PANE_METRICS, PieceMark } from '@happier-dev/plugin-ui/presentation';

import { useWorkTheme } from '@/components/work/workTheme';
import { t } from '@/text';

import { readBlockState } from './SessionWorkProgress';
import { useSessionWorkSources } from './sessionWorkSources';
import type { WorkPiece } from './workPieces';

/**
 * The pieces one helper is on, one block for each, in the order of the job. A single piece is the row itself, so
 * blocks begin at two.
 */
export function WorkRowPieces(props: Readonly<{ itemKey: string; inset?: boolean;
    /** Nobody works on them now. */
    still?: boolean }>) {
    const pieces = useSessionWorkSources()?.projection.piecesByWorkerKey.get(props.itemKey);
    const theme = useWorkTheme();
    if (pieces === undefined || pieces.length < 2) return null;
    const shut = pieces.filter(piece => piece.pause === 'held');
    const open = pieces.filter(piece => piece.pause !== 'held');
    const done = pieces.filter(piece => piece.group === 'done').length;
    const blocks = (own: readonly WorkPiece[]) => own.map(piece => <PieceMark key={piece.key} state={readBlockState(piece.group)} size={17} theme={theme} />);
    return (
        <View testID={`session-work-pieces:${props.itemKey}`} accessible accessibilityRole="image"
            accessibilityLabel={t('stepIn.ready', { done, total: pieces.length })} style={[styles.blocks, props.inset === false ? null : styles.inset, props.still ? styles.still : null]}>
            {blocks(open)}
            {/* The one under way goes through; nothing behind the gate begins. */}
            {shut.length === 0 ? null : <View testID={`session-work-gate:${props.itemKey}`} style={styles.gate} />}
            {shut.length === 0 ? null : <View style={[styles.blocks, styles.shut]}>{blocks(shut)}</View>}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    inset: {
        paddingLeft: HAPPIER_WORK_PANE_METRICS.rowTitleInsetPx,
        paddingBottom: theme.space.s10,
    },
    still: { opacity: 0.55 },
    blocks: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s4 },
    gate: { width: 2.5, height: 23, borderRadius: 2, marginVertical: -3, marginHorizontal: 2, backgroundColor: theme.colors.text.primary },
    shut: { opacity: 0.55 },
}));
