import { HAPPIER_COLLECTION_LIST_METRICS, HAPPIER_PAGE_METRICS, HAPPIER_SHELL_RAIL_GLYPH_PX, HAPPIER_SHELL_RAIL_STEP_PX, resolveHappierTitleRowInsetPx } from '@happier-dev/plugin-ui/presentation';

import {
    DESKTOP_SIDEBAR_CHROME_ICON_GLYPH_SIZE_PX,
    DESKTOP_SIDEBAR_CHROME_TOP_NAV_ICON_TARGET_SIZE_PX,
} from '../desktopChrome/desktopChromeMetrics';

/** The air either side of a rail item. */
const APP_RAIL_SIDE_MARGIN_PX = 8;
/**
 * The visible square of a rail icon button: the page's control (owner, 2026-12-01: 32, was 36). The column headers'
 * controls are the smaller title-row control around the same glyph.
 */
export const APP_RAIL_ITEM_SIZE_PX = HAPPIER_PAGE_METRICS.controlHeightPx;
/**
 * Geometry of the app rail: its items centred with 8 px either side (owner, 2026-12-01: 48 wide, from lab `xrail-R1`'s
 * 56 with 36 items).
 */
export const APP_RAIL_WIDTH_PX = APP_RAIL_ITEM_SIZE_PX + 2 * APP_RAIL_SIDE_MARGIN_PX;
/**
 * Every rail glyph's size, in the item's square: destinations, More, Usage, Machines, Updates, Settings. It is the
 * shell's rail glyph, whose ink top the column titles start on.
 */
export const APP_RAIL_ICON_GLYPH_SIZE_PX = HAPPIER_SHELL_RAIL_GLYPH_PX;
/** One rail row: the button plus the gap to the next (the shell's rail step). The plugin group's overflow counts in these. */
export const APP_RAIL_ITEM_SLOT_PX = HAPPIER_SHELL_RAIL_STEP_PX;
/**
 * How far a rail button's hit area may reach past its drawn square: half the gap to the button above and
 * below (the slot's free space), and the rail's free width beside it. Neighbouring slots' hit areas meet
 * without overlapping.
 */
export const APP_RAIL_ITEM_EDGES_PX = Object.freeze({
    leading: (APP_RAIL_WIDTH_PX - APP_RAIL_ITEM_SIZE_PX) / 2,
    trailing: (APP_RAIL_WIDTH_PX - APP_RAIL_ITEM_SIZE_PX) / 2,
    top: (APP_RAIL_ITEM_SLOT_PX - APP_RAIL_ITEM_SIZE_PX) / 2,
    bottom: (APP_RAIL_ITEM_SLOT_PX - APP_RAIL_ITEM_SIZE_PX) / 2,
});
/** The avatar at the rail's foot. */
export const APP_RAIL_AVATAR_SIZE_PX = 28;
/** The title strip across the window: back, forward, the column toggle, and macOS's traffic lights. */
export const APP_SHELL_TITLE_STRIP_HEIGHT_PX = 40;
/** What stands in the strip's trailing row: when the strip has no more room, its words give way (Voice), never its controls. */
export const APP_SHELL_TITLE_STRIP_TRAILING_ROW = { flexDirection: 'row', alignItems: 'center', flexShrink: 1, minWidth: 0 } as const;
/** Above the rail's first icon: its slot centres on the shell's one title row, level with every column title. */
export const APP_RAIL_PADDING_TOP_PX = resolveHappierTitleRowInsetPx(APP_RAIL_ITEM_SLOT_PX);
/**
 * Where the title strip's controls (back, forward, the column toggle…) start, from the window's leading edge: the
 * first glyph stands on the column's text edge below it, so the strip's controls head the column's title, search
 * field and rows (owner 2026-11-10). Hosts that draw window controls before the logo (macOS) shift the strip.
 */
export const APP_SHELL_TITLE_STRIP_CONTROLS_START_PX = APP_RAIL_WIDTH_PX + HAPPIER_COLLECTION_LIST_METRICS.contentInset
    - (DESKTOP_SIDEBAR_CHROME_TOP_NAV_ICON_TARGET_SIZE_PX - DESKTOP_SIDEBAR_CHROME_ICON_GLYPH_SIZE_PX) / 2;

/** The Happier logo at the head of the title strip: its mark, and the inset its pressable box adds around it. */
export const APP_SHELL_TITLE_STRIP_LOGO_PX = 20;
export const APP_SHELL_TITLE_STRIP_LOGO_INSET_PX = 8;
/** The air between the logo's pressable box and the first control's box where the column stands alone. */
const TITLE_STRIP_LOGO_TO_CONTROLS_PX = 8;
const RAIL_LOGO_START_PX = (APP_RAIL_WIDTH_PX - APP_SHELL_TITLE_STRIP_LOGO_PX) / 2;
/**
 * The title strip's leading edge in each navigation placement, from the window's leading edge. Over the rail the logo
 * centres on the rail's icons and the first control's glyph stands on the column's text edge. Without the rail (the
 * destinations in the column) the logo stands on the column's text edge, where the title, the group labels and each
 * row's glyph start below it, and the controls follow the logo's box (design lab `shell-top-1212`).
 */
export const APP_SHELL_TITLE_STRIP_LEADING = Object.freeze({
    rail: Object.freeze({ logoStartPx: RAIL_LOGO_START_PX, controlsStartPx: APP_SHELL_TITLE_STRIP_CONTROLS_START_PX }),
    column: Object.freeze({
        logoStartPx: HAPPIER_COLLECTION_LIST_METRICS.contentInset,
        // The column toggle follows the logo's pressable box (design lab `shell-top-1212`: logo box at 16, toggle at 52).
        controlsStartPx: HAPPIER_COLLECTION_LIST_METRICS.contentInset - APP_SHELL_TITLE_STRIP_LOGO_INSET_PX / 2
            + APP_SHELL_TITLE_STRIP_LOGO_PX + APP_SHELL_TITLE_STRIP_LOGO_INSET_PX + TITLE_STRIP_LOGO_TO_CONTROLS_PX,
    }),
});

/**
 * Where the strip's first control stands where macOS draws the window buttons itself (design lab `shell-top-1212`): the
 * buttons run from 12 to 72 (`window_chrome.rs`), so the sidebar button's box starts at 84, and the Happier logo is not
 * drawn. In full screen, with no buttons, it starts at 16.
 */
export const APP_SHELL_TITLE_STRIP_MAC_CONTROLS_START_PX = 84;
export const APP_SHELL_TITLE_STRIP_MAC_FULL_SCREEN_CONTROLS_START_PX = 16;
/** Back and forward stand against the end of the navigation column, this far inside it. */
export const APP_SHELL_TITLE_STRIP_HISTORY_END_INSET_PX = 16;

const GLYPH_RIGHT_PX = APP_RAIL_WIDTH_PX / 2 + APP_RAIL_ICON_GLYPH_SIZE_PX / 2;
const GLYPH_TOP_PX = APP_RAIL_ITEM_SLOT_PX / 2 - APP_RAIL_ICON_GLYPH_SIZE_PX / 2;
/** How far a badge's ringed box reaches back over the glyph's top-right corner. */
export const APP_RAIL_BADGE_OVERLAP_PX = 7;
/**
 * The one rail badge geometry (`AppRailBadge`), relative to a rail slot: a count or a dot whose ringed
 * box starts just inside the glyph box's top-right corner, so it reads as the glyph's without covering
 * it, and grows rightward into the slot's free space (never clipped by the rail).
 */
export const APP_RAIL_BADGE = Object.freeze({
    anchorLeftPx: GLYPH_RIGHT_PX - APP_RAIL_BADGE_OVERLAP_PX,
    anchorTopPx: GLYPH_TOP_PX - APP_RAIL_BADGE_OVERLAP_PX,
    /** A count's pill height (and minimum width) inside its ring. */
    countSizePx: 14,
    countFontSizePx: 9,
    /** Small and quiet (owner 2026-11-10): the dot marks "something to read", the count "needs you". */
    dotSizePx: 6,
    /** The ring in the rail's own colour that lifts the badge off the glyph. */
    ringPx: 2,
});
