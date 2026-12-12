import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { MODAL_CARD_ASIDE_WIDTH_PX } from '@/modal/components/card/ModalCardFrame';
import { useIsBottomSheet } from '@/modal/components/card/sheetDragDismiss';
import { useWindowWidthAtLeast } from '@/utils/platform/useViewportClass';

/** The pass's width: in the sheet's rail, and folded into a narrow sheet's head. */
export const SUPPORTER_SHEET_PASS_WIDTH = { wide: 210, compact: 112 } as const;

/** The window that holds the flow sheet, its rail and the 40 px the card keeps on both sides. */
const RAIL_MIN_WINDOW_PX = HAPPIER_PAGE_METRICS.dialogWidthPx.wide + MODAL_CARD_ASIDE_WIDTH_PX + 2 * 40;

/** Whether the Supporter sheet draws its pass in the card's rail (a wide window) or folds it into the flow (a phone). */
export function useSupporterSheetRail(): boolean {
    const wide = useWindowWidthAtLeast(RAIL_MIN_WINDOW_PX);
    return !useIsBottomSheet() && wide;
}
