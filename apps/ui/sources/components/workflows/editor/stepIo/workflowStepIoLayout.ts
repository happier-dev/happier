import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import {
  DEFAULT_RIGHT_MIN_PX,
  DEFAULT_RIGHT_PREFERRED_PX,
} from '@/components/ui/panels/paneBreakpoints';

/**
 * The Step I/O overlay's geometry (Plan D `OD-D3`), derived from its owners rather than chosen here.
 *
 * The centre pane holds the Option A label-left rows, so its narrowest is one row of them: the inspector label
 * column, the row's leading gap, a field box at its inline minimum, and the pane's own inset on both sides.
 * The Input and Output panes are side columns, so they keep the shell's side-pane minimum and preferred width.
 * Below the room for all three at their minimums the overlay stacks into one-level tabs, as on a phone.
 * The person works in the centre, so it comes before the sides' own preferred width (`WORKFLOW_STEP_IO_CENTER_PREFERRED_PX`).
 */
export const WORKFLOW_STEP_IO_PANE_INSET_PX =
  HAPPIER_PAGE_METRICS.cardPaddingPx;

export const WORKFLOW_STEP_IO_CENTER_MIN_PX =
  HAPPIER_PAGE_METRICS.inspectorLabelColumnPx +
  HAPPIER_PAGE_METRICS.rowLeadingGapPx +
  HAPPIER_PAGE_METRICS.fieldInlineMinWidthPx +
  2 * WORKFLOW_STEP_IO_PANE_INSET_PX;

/** What the centre gets before a side takes more than its minimum: a label and its control with room for both. */
export const WORKFLOW_STEP_IO_CENTER_PREFERRED_PX =
  HAPPIER_PAGE_METRICS.rowStackBelowWidthPx;

export const WORKFLOW_STEP_IO_SIDE_MIN_PX = DEFAULT_RIGHT_MIN_PX;
export const WORKFLOW_STEP_IO_SIDE_PREFERRED_PX = DEFAULT_RIGHT_PREFERRED_PX;

/** The narrowest overlay that still shows Input | centre | Output side by side. */
export const WORKFLOW_STEP_IO_COLUMNS_MIN_PX =
  2 * WORKFLOW_STEP_IO_SIDE_MIN_PX + WORKFLOW_STEP_IO_CENTER_MIN_PX;

export type WorkflowStepIoPaneWidths = Readonly<{
  input: number;
  output: number;
}>;

export const WORKFLOW_STEP_IO_DEFAULT_PANE_WIDTHS: WorkflowStepIoPaneWidths =
  Object.freeze({
    input: WORKFLOW_STEP_IO_SIDE_PREFERRED_PX,
    output: WORKFLOW_STEP_IO_SIDE_PREFERRED_PX,
  });

/** The room a pane opens in: the page below its tool band. `heightPx` is null until it is measured. */
export type WorkflowStepIoRoom = Readonly<{ widthPx: number; heightPx: number | null }>;

/**
 * The pane's own size as the person left it: its height, and how far each side edge was pulled in. `null` is the
 * default, the lower half at full width.
 */
export type WorkflowStepIoPaneSize = Readonly<{
  height: number | null;
  left: number | null;
  right: number | null;
}>;

/** One header, its column headings and a few rows to work in. */
export const WORKFLOW_STEP_IO_HEIGHT_MIN_PX = 280;
/** What stays of the page above the pane: the open step's card, air above it, and the Canvas's zoom below it. */
export const WORKFLOW_STEP_IO_PAGE_VISIBLE_PX = 136;

/**
 * The pane as it is drawn in the room there is now. It always leaves part of the page visible, which comes before
 * the pane's own minimum in a low window; a narrow room takes back what the side edges gave away.
 */
export function fitWorkflowStepIoPane(
  input: Readonly<{ size: WorkflowStepIoPaneSize; room: WorkflowStepIoRoom; gutterPx: number }>,
): Readonly<{ left: number; right: number; height: number | null; minHeight: number; maxHeight: number }> {
  const { size, room, gutterPx } = input;
  const spare = Math.max(0, room.widthPx - WORKFLOW_STEP_IO_CENTER_MIN_PX - 2 * gutterPx);
  const askedLeft = Math.max(0, (size.left ?? gutterPx) - gutterPx);
  const askedRight = Math.max(0, (size.right ?? gutterPx) - gutterPx);
  const asked = askedLeft + askedRight;
  const share = asked > spare ? spare / asked : 1;
  const sides = {
    left: gutterPx + Math.floor(askedLeft * share),
    right: gutterPx + Math.floor(askedRight * share),
  };
  if (room.heightPx === null) return { ...sides, height: size.height, minHeight: 0, maxHeight: 0 };
  const half = Math.round(room.heightPx / 2);
  const maxHeight = Math.max(half, room.heightPx - WORKFLOW_STEP_IO_PAGE_VISIBLE_PX);
  const minHeight = Math.min(WORKFLOW_STEP_IO_HEIGHT_MIN_PX, maxHeight);
  return {
    ...sides,
    height: Math.min(maxHeight, Math.max(minHeight, size.height ?? half)),
    minHeight,
    maxHeight,
  };
}

/** Columns when the overlay can hold all three panes at their minimums; otherwise one-level tabs. */
export function resolveWorkflowStepIoPresentation(
  input: Readonly<{ compact: boolean; overlayWidthPx: number | null }>,
): 'columns' | 'tabs' {
  if (input.compact) return 'tabs';
  // Before the first measurement a wide host draws columns; a host too narrow for them recomposes once measured.
  if (input.overlayWidthPx === null) return 'columns';
  return input.overlayWidthPx >= WORKFLOW_STEP_IO_COLUMNS_MIN_PX
    ? 'columns'
    : 'tabs';
}

/**
 * The widths drawn for a measured overlay. A side nobody dragged gives way first, Output before Input, so the centre
 * gets its preferred width; a dragged one keeps its width while the centre still has its minimum. A side never goes
 * under its own minimum; the overlay recomposes into tabs before that would happen. A side that isn't `shown` takes no
 * room and keeps what was remembered for it.
 */
export function fitWorkflowStepIoPaneWidths(
  remembered: WorkflowStepIoPaneWidths,
  overlayWidthPx: number,
  shown: Readonly<Record<keyof WorkflowStepIoPaneWidths, boolean>> = { input: true, output: true },
): WorkflowStepIoPaneWidths {
  const sideRoom = Math.max(0, overlayWidthPx - WORKFLOW_STEP_IO_CENTER_MIN_PX);
  const calmRoom = Math.max(0, overlayWidthPx - WORKFLOW_STEP_IO_CENTER_PREFERRED_PX);
  const ask = (side: keyof WorkflowStepIoPaneWidths, roomPx: number) =>
    Math.max(
      WORKFLOW_STEP_IO_SIDE_MIN_PX,
      remembered[side] === WORKFLOW_STEP_IO_DEFAULT_PANE_WIDTHS[side]
        ? Math.min(remembered[side], roomPx)
        : remembered[side],
    );
  if (!shown.input || !shown.output) {
    const alone = (side: keyof WorkflowStepIoPaneWidths) =>
      shown[side]
        ? Math.min(ask(side, calmRoom), Math.max(WORKFLOW_STEP_IO_SIDE_MIN_PX, sideRoom))
        : remembered[side];
    return { input: alone('input'), output: alone('output') };
  }
  const output = ask('output', calmRoom - Math.max(WORKFLOW_STEP_IO_SIDE_MIN_PX, remembered.input));
  const input = ask('input', calmRoom - output);
  if (input + output <= sideRoom)
    return input === remembered.input && output === remembered.output
      ? remembered
      : { input, output };
  // Each side gets its minimum first; the room left over is shared in proportion to what each asked beyond it,
  // so the two sides together never take more than the room there is.
  const min = WORKFLOW_STEP_IO_SIDE_MIN_PX;
  const spare = Math.max(0, sideRoom - 2 * min);
  const inputExtra = input - min;
  const outputExtra = output - min;
  const asked = inputExtra + outputExtra;
  if (asked === 0) return { input: min, output: min };
  return {
    input: min + Math.floor((spare * inputExtra) / asked),
    output: min + Math.floor((spare * outputExtra) / asked),
  };
}

/** The most one side may take now, so a drag never pushes the centre under its minimum. */
export function maxWorkflowStepIoSideWidth(
  overlayWidthPx: number,
  otherSidePx: number,
): number {
  return Math.max(
    WORKFLOW_STEP_IO_SIDE_MIN_PX,
    overlayWidthPx - WORKFLOW_STEP_IO_CENTER_MIN_PX - otherSidePx,
  );
}
