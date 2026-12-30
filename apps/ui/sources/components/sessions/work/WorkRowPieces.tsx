import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_WORK_PANE_METRICS, PiecePictureMini, type PiecePictureMark } from '@happier-dev/plugin-ui/presentation';

import { useWorkTheme } from '@/components/work/workTheme';
import { t } from '@/text';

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
    const mark = (piece: WorkPiece): PiecePictureMark => ({ key: piece.key, state: piece.group, step: 0 });
    const shut = React.useMemo(() => (pieces ?? []).filter(piece => piece.pause === 'held').map(mark), [pieces]);
    const open = React.useMemo(() => (pieces ?? []).filter(piece => piece.pause !== 'held').map(mark), [pieces]);
    const marks = [...open, ...shut];
    if (marks.length < 2) return null;
    const done = marks.filter(mark => mark.state === 'done').length;
    return (
        <View testID={`session-work-pieces:${props.itemKey}`} accessible accessibilityRole="image"
            accessibilityLabel={t('stepIn.ready', { done, total: marks.length })} style={[props.inset === false ? null : styles.inset, props.still ? styles.still : null]}>
            {shut.length === 0 ? <PiecePictureMini marks={open} theme={theme} /> : <View style={styles.gated}>
                {open.length > 0 ? <PiecePictureMini marks={open} theme={theme} /> : null}
                {/* The one under way goes through; nothing behind the gate begins. */}
                <View testID={`session-work-gate:${props.itemKey}`} style={styles.gate} />
                <View style={styles.shut}><PiecePictureMini marks={shut} theme={theme} /></View>
            </View>}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    inset: {
        paddingLeft: HAPPIER_WORK_PANE_METRICS.rowTitleInsetPx,
        paddingBottom: theme.space.s10,
    },
    still: { opacity: 0.55 },
    gated: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s6 },
    gate: { width: 2.5, height: 23, borderRadius: 2, marginVertical: -3, backgroundColor: theme.colors.text.primary },
    shut: { opacity: 0.55 },
}));
