import * as React from 'react';
import { View } from 'react-native';
import type { HappierHitReach } from '@happier-dev/plugin-ui/environment';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet } from 'react-native-unistyles';

import { useLayoutMaxWidthStyle } from '@/components/ui/layout/layout';
import { DisclosureCaret } from '@/components/ui/lists/DisclosureCaret';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import {
    resolveTranscriptRhythmLayout,
    resolveTranscriptRunPitchPx,
} from '@/components/sessions/transcript/messageActions/messageActionNeighbourGap';

/** The caret that ends every transcript fold row; the rows under a fold end in the same column. */
export const TRANSCRIPT_FOLD_CARET_SIZE_PX = 14;
/** The leading glyph column: every fold row and the tool rows under it put their glyph in this width. */
export const TRANSCRIPT_FOLD_GUTTER_PX = 18;

/**
 * One transcript fold row: thinking, the Tool calls header and (later) a plan step. Leading glyph in the
 * gutter, the title, trailing facts (a status, a duration), and the caret ending the row. It draws at the run
 * pitch with no vertical padding, so folded rows stack edge to edge (`messageActionNeighbourGap.ts`), and the
 * whole row is the press target.
 */
export const TranscriptFoldHeader = React.memo(function TranscriptFoldHeader(props: Readonly<{
    testID: string;
    caretTestID?: string;
    accessibilityLabel?: string;
    expanded: boolean;
    /** False while the fold cannot close (a plan step waiting on an approval): the caret's column stays, empty. */
    foldable?: boolean;
    onToggle: () => void;
    /** The glyph (or later a step's state mark), drawn centred in the gutter. */
    leading: React.ReactNode;
    /** The title line: its text and any quiet detail after it. */
    title: React.ReactNode;
    /** Facts before the caret: an outcome, a duration. */
    trailing?: React.ReactNode;
    /** Press feedback: a fill under the row in the activity feed, a dim on a card. */
    pressFeedback: 'fill' | 'dim';
    /** How far the hit area may reach past the row, where a neighbour leaves room for it. */
    hitReach?: HappierHitReach;
}>) {
    return (
        <HappierPressable
            testID={props.testID}
            onPress={props.onToggle}
            disabled={props.foldable === false}
            accessibilityRole="button"
            {...(props.accessibilityLabel === undefined ? {} : { accessibilityLabel: props.accessibilityLabel })}
            expanded={props.expanded}
            {...(props.hitReach === undefined ? {} : { hitReach: props.hitReach })}
            style={({ pressed }) => [
                styles.row,
                pressed && (props.pressFeedback === 'fill' ? styles.pressedFill : styles.pressedDim),
            ]}
        >
            <View style={styles.gutter}>{props.leading}</View>
            <View style={styles.title}>{props.title}</View>
            {props.trailing ? <View style={styles.trailing}>{props.trailing}</View> : null}
            {props.foldable === false
                ? <View style={styles.caretSlot} />
                : <DisclosureCaret testID={props.caretTestID} expanded={props.expanded} size={TRANSCRIPT_FOLD_CARET_SIZE_PX} />}
        </HappierPressable>
    );
});

/**
 * An open fold's body: the rows a plan step holds, indented to the fold's title beside the fold's gutter line (the
 * Tool calls scaffold's 2px line, 10% event ink), on the transcript's one centred column. One rule for every kind of
 * row the row host places in a body (`buildTranscriptFoldBodyHeaders`); each row keeps its own frame inside it. It
 * adds no height, so a row's estimate is unchanged; its narrower width is part of the row's measured identity.
 */
export function TranscriptFoldBody(props: Readonly<{ children: React.ReactNode }>) {
    const columnMaxWidthStyle = useLayoutMaxWidthStyle();
    return (
        <View style={styles.bodyCentered}>
            <View style={[styles.bodyColumn, columnMaxWidthStyle]}>
                <View testID="transcript-fold-body-line" style={styles.bodyLine} />
                <View style={styles.bodyContent}>{props.children}</View>
            </View>
        </View>
    );
}

/** The line's width: the Tool calls scaffold's (`toolCallsGroupChrome.tsx`). */
const FOLD_BODY_LINE_PX = 2;

const styles = StyleSheet.create((theme, rt) => ({
    bodyCentered: {
        width: '100%',
        flexDirection: 'row',
        justifyContent: 'center',
    },
    bodyColumn: {
        flexGrow: 1,
        flexBasis: 0,
    },
    // Centred in the fold header's glyph gutter, on the rows' page margin (`ToolCallsGroupUnitRowFrame`).
    bodyLine: {
        position: 'absolute',
        top: 0,
        bottom: 0,
        left: theme.space.s16 + (TRANSCRIPT_FOLD_GUTTER_PX - FOLD_BODY_LINE_PX) / 2,
        width: FOLD_BODY_LINE_PX,
        borderRadius: FOLD_BODY_LINE_PX,
        backgroundColor: theme.colors.message.event.foreground,
        opacity: 0.1,
    },
    // To the fold's title: its gutter and the header's gap after it (`row.gap`).
    bodyContent: {
        marginLeft: TRANSCRIPT_FOLD_GUTTER_PX + theme.space.s8,
    },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        alignSelf: 'stretch',
        minHeight: resolveTranscriptRunPitchPx(resolveTranscriptRhythmLayout(rt.breakpoint)),
        gap: theme.space.s8,
    },
    pressedFill: {
        backgroundColor: theme.colors.surface.pressedOverlay,
    },
    pressedDim: {
        opacity: motionTokens.press.opacitySubtle,
    },
    gutter: {
        width: TRANSCRIPT_FOLD_GUTTER_PX,
        alignItems: 'center',
        justifyContent: 'center',
    },
    title: {
        flex: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    caretSlot: {
        width: TRANSCRIPT_FOLD_CARET_SIZE_PX,
    },
    trailing: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
    },
}));
