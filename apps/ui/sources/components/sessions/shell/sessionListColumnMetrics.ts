import { HAPPIER_COLLECTION_LIST_METRICS, HAPPIER_COLLECTION_LIST_TEXT, HAPPIER_SHELL_TITLE_ROW_CONTROL_PX } from '@happier-dev/plugin-ui/presentation';

import { COMPACT_SEARCH_FIELD_CLOSE_BUTTON_SIZE_PX } from '@/components/ui/forms/CompactSearchField';
import { TITLE_ROW_HEADER_CONTROL, type HeaderControlMetrics } from '@/components/ui/icons/iconButtonGlyphSize';

/** The Sessions header and group rhythm, shared by its paint and column width budget. */
export const SESSION_LIST_COLUMN_METRICS = Object.freeze({
    titleRowHeightPx: HAPPIER_COLLECTION_LIST_METRICS.titleRowHeight,
    iconButtonSizePx: HAPPIER_SHELL_TITLE_ROW_CONTROL_PX,
    iconButtonGapPx: HAPPIER_COLLECTION_LIST_METRICS.headerActionGap,
    /** The narrowest the list title gets before the Projects/Recent segment yields (the shared column floor). */
    titleFloorPx: HAPPIER_COLLECTION_LIST_METRICS.titleFloor,
    fieldCloseButtonSizePx: COMPACT_SEARCH_FIELD_CLOSE_BUTTON_SIZE_PX,
    fieldGapPx: HAPPIER_COLLECTION_LIST_METRICS.headerGap,
    groupLabelPaddingTopPx: HAPPIER_COLLECTION_LIST_METRICS.groupLabelPaddingTop,
    groupLabelPaddingBottomPx: HAPPIER_COLLECTION_LIST_METRICS.groupLabelPaddingBottom,
});

/** The header's controls under a precise pointer (Search, ⋯): the touch size comes from `useHeaderControlMetrics`. */
export const SESSION_LIST_HEADER_CONTROL: HeaderControlMetrics = TITLE_ROW_HEADER_CONTROL;

const list = HAPPIER_COLLECTION_LIST_METRICS;
const firstLabelLineStart = list.groupLabelFirstPaddingTop + list.groupLabelHeight
    - HAPPIER_COLLECTION_LIST_TEXT.groupTitle.lineHeight - list.groupLabelPaddingBottom;

/** Leave one section gap on each side of the Bots slot, counting the space already owned by its neighbours. */
export const SESSION_LIST_BOTS_SLOT_SPACING = Object.freeze({
    marginTop: list.groupLabelPaddingTop - list.headerGap,
    marginBottom: list.groupLabelPaddingTop - firstLabelLineStart,
});
