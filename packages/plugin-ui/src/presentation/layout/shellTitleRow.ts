import { createContext } from 'react';

import { HAPPIER_PAGE_METRICS } from './pageMetrics.js';

/**
 * The desktop shell's one title row (owner, 2026-11-10): the rail's first icon, every column's title (a
 * sidebar, a list column) and the page title centre on one line, the centre of the band a pane opens with
 * (`paneHeaderHeightPx`), measured from the top of the pane they head. A column title's top margin then
 * matches its left margin (`contentInset`). The title, its controls and the rail's icon all centre on it (owner
 * 2026-11-16, r2 item 2).
 *
 * The top inset that centres a row of this height on that line.
 */
export function resolveHappierTitleRowInsetPx(rowHeightPx: number): number {
  return Math.max(
    0,
    (HAPPIER_PAGE_METRICS.paneHeaderHeightPx - rowHeightPx) / 2,
  );
}

/**
 * A column header control's glyph on the title row (search, filter, view menu, ⋯, +): 16 in its 28 box (owner,
 * 2026-12-01: 18 read too big beside the column title).
 */
export const HAPPIER_SHELL_TITLE_ROW_GLYPH_PX = 16;

/**
 * A rail's glyph (the app rail and the right action rail, and the sidebar's "+" that matches them): 18 in the rail's
 * 32 item (owner, 2026-12-01). The rails centre on the same title row as the column headers.
 */
export const HAPPIER_SHELL_RAIL_GLYPH_PX = 18;

/**
 * The drawn square of a column header's icon button (search, filter, view menu, ⋯, +): the small control, around the
 * title row's glyph, so a column of 320 holds its title and five controls on one line (owner, 2026-12-01: 28 boxes;
 * the rails keep the page's control height).
 */
export const HAPPIER_SHELL_TITLE_ROW_CONTROL_PX = HAPPIER_PAGE_METRICS.smallControlHeightPx;

/** An icon-only control's drawn square and glyph. */
export type HappierTitleRowControl = Readonly<{ sizePx: number; glyphPx: number }>;

/**
 * Set by a row whose icon-only controls are one size (a column header's controls): an icon button or an icon menu
 * trigger that names no size of its own takes this one, so every column's header reads as one row with the rail
 * without each column sizing its buttons (owner, 2026-12-01).
 */
export const HappierTitleRowControlContext = createContext<HappierTitleRowControl | null>(null);

/**
 * The rail's step: one rail item and the gap to the next, centre to centre. A column's rhythm reads it (owner
 * 2026-11-16, r2 item 3): its first row stands one step under the title row, on the rail's second icon, and a group
 * label one step under the row before it, so the header gap and the gap between sections are one gap.
 */
export const HAPPIER_SHELL_RAIL_STEP_PX = 40;

/**
 * Whether the page heads a desktop shell pane, so its title belongs on the shell's title row. The shell
 * provides it around its panes; absent (a phone, a window without the shell) a page keeps its own top air.
 */
export const HappierShellTitleRowContext = createContext(false);

/**
 * A page header whose title line its container already places level with a neighbouring row (an Add dialog's
 * details beside the list's search, owner 2026-11-11): the header adds no top air of its own.
 */
export const HappierPageHeaderFlushTopContext = createContext(false);
