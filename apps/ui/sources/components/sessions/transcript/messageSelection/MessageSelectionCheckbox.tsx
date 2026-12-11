import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { TranscriptSelectableMessageRole } from './_types';
import { formatMessageSelectionRowAccessibilityLabel } from './messageSelectionAccessibility';
import { useOptionalTranscriptSelectionRow } from './TranscriptMessageSelectionContext';
import { useTranscriptMarkdownTextStyle } from '@/components/sessions/transcript/transcriptMarkdownTypography';
import { userMessageBubbleContentPadding } from '@/components/sessions/transcript/UserMessageBubble';
import { ListSelectionMark, SELECTION_CHECK_GLYPH_SIZE_PX } from '@/components/ui/selection/SelectionCheckGlyph';
import { useLayoutMaxWidth, useLayoutMaxWidthStyle } from '@/components/ui/layout/layout';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

/** The hit square around the mark; the mark is centered in it. */
const MARK_HIT_PX = 32;
/** The drawn mark (the shared mark's regular box). */
const MARK_PX = SELECTION_CHECK_GLYPH_SIZE_PX.regular;
/** How far the selected tint reaches past the message's text edge on the side without the mark. */
const TINT_OUTSET_PX = 10;
/** The gap left between two selected messages' tints. */
const TINT_GAP_PX = 4;
/** Beside placement: the space between the text's edge and the mark, and between the mark and the tint's edge. */
const BESIDE_MARK_GAP_PX = 12;
const BESIDE_MARK_EDGE_PX = 8;
/** Beside placement: how far the tint reaches past the text's edge on the mark's side. */
const BESIDE_TINT_OUTSET_PX = BESIDE_MARK_GAP_PX + MARK_PX + BESIDE_MARK_EDGE_PX;
/** Beside placement: the room the tint leaves above and below the message's content, at most. */
const BESIDE_TINT_REACH_PX = 8;

/**
 * Where a message row draws its text: `inset` rows (a prompt) keep the column's gutter as padding, so their
 * text edge is that padding in; `flush` rows (agent text) are already inset by margin, so their box is the text.
 */
export type MessageSelectionEdge = 'inset' | 'flush';

/**
 * Where a message's selection mark sits. `beside`: at the top right, beside the message's first line, in the room
 * the reading column leaves outside the text, with the tint reaching around the content (the lab's look). `band`:
 * at the message's right edge in the band its action row holds outside selection, the only place that covers no
 * text when the text spans the pane (a phone, a narrow pane, the full reading width).
 */
export type MessageSelectionMarkPlacement = 'beside' | 'band';

const MessageSelectionMarkPlacementContext = React.createContext<MessageSelectionMarkPlacement>('band');

/** The transcript list states where its messages' marks sit (`resolveMessageSelectionMarkPlacement`). */
export const MessageSelectionMarkPlacementProvider = MessageSelectionMarkPlacementContext.Provider;

/**
 * `beside` only where the reading column leaves room past the text for the mark and the tint around it: the list is
 * wider than the column by at least what the tint reaches past the column's own text inset. Below that the mark
 * keeps the band, so it never covers text and the list's cells never cut it.
 */
export function resolveMessageSelectionMarkPlacement(input: Readonly<{
    listWidthPx: number;
    contentMaxWidthPx: number;
    space: Readonly<{ s16: number }>;
}>): MessageSelectionMarkPlacement {
    const columnWidthPx = Math.min(input.listWidthPx, input.contentMaxWidthPx);
    const sideRoomPx = (input.listWidthPx - columnWidthPx) / 2;
    return sideRoomPx >= BESIDE_TINT_OUTSET_PX - input.space.s16 ? 'beside' : 'band';
}

const MessageSelectionLeadAboveContext = React.createContext(false);

/**
 * Whether the cell above this row draws the top of its beside tint (`MessageSelectionTintLead`): the row shell says
 * so for a message that has a row above it. Without one (the transcript's first row), the tint starts at the row.
 */
export const MessageSelectionLeadAboveProvider = MessageSelectionLeadAboveContext.Provider;

/** Provides the placement for a transcript list `listWidthPx` wide, whose rows use the reading column (`useLayoutMaxWidth`). */
export function MessageSelectionMarkPlacementHost(props: Readonly<{ listWidthPx: number; children: React.ReactNode }>): React.ReactElement {
    const { theme } = useUnistyles();
    const contentMaxWidthPx = useLayoutMaxWidth();
    const placement = resolveMessageSelectionMarkPlacement({ listWidthPx: props.listWidthPx, contentMaxWidthPx, space: theme.space });
    return <MessageSelectionMarkPlacementContext.Provider value={placement}>{props.children}</MessageSelectionMarkPlacementContext.Provider>;
}

/** The room a beside tint leaves around the content: at most its reach, less where a dense rhythm needs the gap. */
function resolveBesideTintReachPx(messageGap: number): number {
    return Math.max(0, Math.min(BESIDE_TINT_REACH_PX, (messageGap - TINT_GAP_PX) / 2));
}

/** The tint's sides from a row whose text edge sits `textEdgeInset` in from the box the tint is drawn in. */
function tintSides(placement: MessageSelectionMarkPlacement, textEdgeInset: number) {
    return {
        left: textEdgeInset - TINT_OUTSET_PX,
        right: textEdgeInset - (placement === 'beside' ? BESIDE_TINT_OUTSET_PX : TINT_OUTSET_PX),
    };
}

/**
 * A message's selection mode marks, drawn over the row and never in its flow, so entering and leaving selection
 * moves nothing (owner 12-01, zero px): the shared list selection mark, and once the message is selected the
 * selection ink behind it. Where the mark sits is the list's placement. Beside, the tint reaches above the row's
 * top, which the list's cells clip, so the cell above draws that part (`MessageSelectionTintLead`); each piece
 * draws the same rounded rectangle and clips itself to its own box, so together they read as one. A row with no
 * row above it starts its tint at its own top.
 */
export function MessageSelectionCheckbox(props: Readonly<{
    messageId: string;
    memberMessageIds?: readonly string[];
    role: TranscriptSelectableMessageRole;
    previewText: string;
    edge: MessageSelectionEdge;
    /** The row's text sits in the prompt bubble, so its first line starts the bubble's padding below the row's top. */
    inBubble?: boolean;
    testID?: string;
}>): React.ReactElement | null {
    const { theme } = useUnistyles();
    const placement = React.useContext(MessageSelectionMarkPlacementContext);
    const leadAbove = React.useContext(MessageSelectionLeadAboveContext);
    const textStyle = useTranscriptMarkdownTextStyle();
    const row = useOptionalTranscriptSelectionRow(props.memberMessageIds ?? props.messageId);
    if (!row.isSelectionMode) return null;

    const accessibilityLabel = formatMessageSelectionRowAccessibilityLabel({
        role: props.role,
        previewText: props.previewText,
    });
    const textEdgeInset = props.edge === 'inset' ? theme.space.s16 : 0;
    const band = theme.transcript.messageGap;
    const sides = tintSides(placement, textEdgeInset);
    const reach = resolveBesideTintReachPx(band);
    const markPosition = placement === 'beside'
        ? {
            top: (props.inBubble === true ? userMessageBubbleContentPadding(theme).paddingVertical : 0)
                + textStyle.lineHeight / 2 - MARK_HIT_PX / 2,
            right: textEdgeInset - BESIDE_MARK_GAP_PX - MARK_PX - (MARK_HIT_PX - MARK_PX) / 2,
        }
        : {
            bottom: band / 2 - MARK_HIT_PX / 2,
            right: textEdgeInset - (MARK_HIT_PX - MARK_PX) / 2,
        };

    return (
        <>
            {row.isSelected ? (
                placement === 'beside' ? (
                    <View
                        testID={props.testID === undefined ? undefined : `${props.testID}:tint`}
                        pointerEvents="none"
                        style={[styles.tintClip, { top: 0, bottom: band - reach, ...sides }]}
                    >
                        <View style={[styles.tint, { top: leadAbove ? -reach : 0, bottom: 0, left: 0, right: 0 }]} />
                    </View>
                ) : (
                    <View
                        testID={props.testID === undefined ? undefined : `${props.testID}:tint`}
                        pointerEvents="none"
                        style={[styles.tint, { top: 0, bottom: TINT_GAP_PX, ...sides }]}
                    />
                )
            ) : null}
            <HappierPressable
                testID={props.testID}
                onPress={row.toggle}
                accessibilityRole="checkbox"
                checked={row.isPartiallySelected ? 'mixed' : row.isSelected}
                accessibilityLabel={accessibilityLabel}
                style={[styles.checkbox, markPosition]}
            >
                <ListSelectionMark selected={row.isSelected} partiallySelected={row.isPartiallySelected} />
            </HappierPressable>
        </>
    );
}

/**
 * The top of a selected message's beside tint, drawn by the transcript cell above it (the row shell, for its newer
 * neighbour): the list's cells contain their paint, so the message's own cell cannot draw above its top. It sits
 * at the bottom of this cell, in the reading column, and draws the message's tint rectangle clipped to this cell.
 */
export function MessageSelectionTintLead(props: Readonly<{ messageId: string; testID?: string }>): React.ReactElement | null {
    const placement = React.useContext(MessageSelectionMarkPlacementContext);
    const row = useOptionalTranscriptSelectionRow(props.messageId);
    // Every row with a message below it mounts this; only a selected one's lead reads the theme and column.
    return placement === 'beside' && row.isSelected ? <SelectedTintLead testID={props.testID} /> : null;
}

function SelectedTintLead(props: Readonly<{ testID?: string }>): React.ReactElement | null {
    const { theme } = useUnistyles();
    const columnMaxWidthStyle = useLayoutMaxWidthStyle();
    const reach = resolveBesideTintReachPx(theme.transcript.messageGap);
    if (reach <= 0) return null;
    return (
        <View pointerEvents="none" style={[styles.leadFrame, { height: reach }]}>
            <View style={[styles.leadColumn, columnMaxWidthStyle]}>
                <View
                    testID={props.testID}
                    style={[styles.tintClip, { top: 0, bottom: 0, ...tintSides('beside', theme.space.s16) }]}
                >
                    <View style={[styles.tint, { top: 0, left: 0, right: 0, height: reach + 2 * theme.parts.userBubble.radius }]} />
                </View>
            </View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    tint: {
        position: 'absolute',
        borderRadius: theme.parts.userBubble.radius,
        backgroundColor: theme.colors.surface.selected,
    },
    tintClip: {
        position: 'absolute',
        overflow: 'hidden',
    },
    leadFrame: {
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: 0,
        alignItems: 'center',
    },
    leadColumn: {
        width: '100%',
        height: '100%',
    },
    checkbox: {
        position: 'absolute',
        zIndex: 2,
        alignItems: 'center',
        justifyContent: 'center',
        width: MARK_HIT_PX,
        height: MARK_HIT_PX,
    },
}));
