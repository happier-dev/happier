import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { TranscriptSelectableMessageRole } from './_types';
import { formatMessageSelectionRowAccessibilityLabel } from './messageSelectionAccessibility';
import { useOptionalTranscriptSelectionRow } from './TranscriptMessageSelectionContext';
import { ListSelectionMark, SELECTION_CHECK_GLYPH_SIZE_PX } from '@/components/ui/selection/SelectionCheckGlyph';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

/** The hit square around the mark; the mark is centered in it. */
const MARK_HIT_PX = 32;
/** The drawn mark (the shared mark's regular box), which ends at the message's text edge. */
const MARK_PX = SELECTION_CHECK_GLYPH_SIZE_PX.regular;
/** How far the selected tint reaches past the message's text edge on either side. */
const TINT_OUTSET_PX = 10;
/** The gap left between two selected messages' tints. */
const TINT_GAP_PX = 4;

/**
 * Where a message row draws its text: `inset` rows (a prompt) keep the column's gutter as padding, so their
 * text edge is that padding in; `flush` rows (agent text) are already inset by margin, so their box is the text.
 */
export type MessageSelectionEdge = 'inset' | 'flush';

/**
 * A message's selection mode marks, drawn over the row and never in its flow, so entering and leaving selection
 * moves nothing (owner 12-01): the shared list selection mark at the message's right edge, in the band under the
 * message that its action row holds outside selection (hidden while selecting), so it never covers the text; and,
 * once the message is selected, the selection ink behind the row. Both stay inside the row's own box: each
 * transcript row paints only inside itself.
 */
export function MessageSelectionCheckbox(props: Readonly<{
    messageId: string;
    role: TranscriptSelectableMessageRole;
    previewText: string;
    edge: MessageSelectionEdge;
    testID?: string;
}>): React.ReactElement | null {
    const { theme } = useUnistyles();
    const row = useOptionalTranscriptSelectionRow(props.messageId);
    if (!row.isSelectionMode) return null;

    const accessibilityLabel = formatMessageSelectionRowAccessibilityLabel({
        role: props.role,
        previewText: props.previewText,
    });
    const textEdgeInset = props.edge === 'inset' ? theme.space.s16 : 0;
    const band = theme.transcript.messageGap;

    return (
        <>
            {row.isSelected ? (
                <View
                    testID={props.testID === undefined ? undefined : `${props.testID}:tint`}
                    pointerEvents="none"
                    style={[styles.tint, {
                        top: 0,
                        bottom: TINT_GAP_PX,
                        left: textEdgeInset - TINT_OUTSET_PX,
                        right: textEdgeInset - TINT_OUTSET_PX,
                    }]}
                />
            ) : null}
            <HappierPressable
                testID={props.testID}
                onPress={row.toggle}
                accessibilityRole="checkbox"
                checked={row.isSelected}
                accessibilityLabel={accessibilityLabel}
                style={[styles.checkbox, {
                    bottom: band / 2 - MARK_HIT_PX / 2,
                    right: textEdgeInset - (MARK_HIT_PX - MARK_PX) / 2,
                }]}
            >
                <ListSelectionMark selected={row.isSelected} />
            </HappierPressable>
        </>
    );
}

const styles = StyleSheet.create((theme) => ({
    tint: {
        position: 'absolute',
        borderRadius: theme.parts.userBubble.radius,
        backgroundColor: theme.colors.surface.selected,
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
