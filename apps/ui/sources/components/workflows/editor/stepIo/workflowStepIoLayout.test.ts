import { describe, expect, it } from 'vitest';

import {
  fitWorkflowStepIoPane,
  fitWorkflowStepIoPaneWidths,
  resolveWorkflowStepIoPresentation,
  WORKFLOW_STEP_IO_CENTER_MIN_PX,
  WORKFLOW_STEP_IO_COLUMNS_MIN_PX,
  WORKFLOW_STEP_IO_DEFAULT_PANE_WIDTHS,
  WORKFLOW_STEP_IO_HEIGHT_MIN_PX,
  WORKFLOW_STEP_IO_PAGE_VISIBLE_PX,
  WORKFLOW_STEP_IO_SIDE_MIN_PX,
} from './workflowStepIoLayout';

const overlayWithSideRoom = (sideRoomPx: number) =>
  sideRoomPx + WORKFLOW_STEP_IO_CENTER_MIN_PX;

describe('fitWorkflowStepIoPaneWidths', () => {
  it('keeps asymmetric remembered widths inside the room the sides have, each at least its minimum', () => {
    // The audited case (D8): 600 px for the sides, remembered 500 / 260.
    const fitted = fitWorkflowStepIoPaneWidths(
      { input: 500, output: 260 },
      overlayWithSideRoom(600),
    );
    expect(fitted.input + fitted.output).toBeLessThanOrEqual(600);
    expect(fitted.input).toBeGreaterThanOrEqual(WORKFLOW_STEP_IO_SIDE_MIN_PX);
    expect(fitted.output).toBeGreaterThanOrEqual(WORKFLOW_STEP_IO_SIDE_MIN_PX);
    // The wider remembered side keeps the extra room.
    expect(fitted.input).toBeGreaterThan(fitted.output);
  });

  it('holds the sum at the room for every split at the narrowest column overlay', () => {
    const sideRoom =
      WORKFLOW_STEP_IO_COLUMNS_MIN_PX - WORKFLOW_STEP_IO_CENTER_MIN_PX;
    for (const [input, output] of [
      [900, 260],
      [260, 900],
      [700, 700],
      [261, 1200],
    ] as const) {
      const fitted = fitWorkflowStepIoPaneWidths(
        { input, output },
        WORKFLOW_STEP_IO_COLUMNS_MIN_PX,
      );
      expect(fitted.input + fitted.output).toBeLessThanOrEqual(sideRoom);
      expect(fitted.input).toBeGreaterThanOrEqual(WORKFLOW_STEP_IO_SIDE_MIN_PX);
      expect(fitted.output).toBeGreaterThanOrEqual(
        WORKFLOW_STEP_IO_SIDE_MIN_PX,
      );
    }
  });

  it('returns the remembered widths unchanged when they fit', () => {
    const remembered = { input: 420, output: 300 };
    expect(
      fitWorkflowStepIoPaneWidths(remembered, overlayWithSideRoom(1000)),
    ).toBe(remembered);
  });

  it('draws the defaults after a double-click reset on a wide overlay', () => {
    expect(
      fitWorkflowStepIoPaneWidths(
        WORKFLOW_STEP_IO_DEFAULT_PANE_WIDTHS,
        overlayWithSideRoom(1200),
      ),
    ).toBe(WORKFLOW_STEP_IO_DEFAULT_PANE_WIDTHS);
  });
});

describe('resolveWorkflowStepIoPresentation', () => {
  it('recomposes into tabs on a phone and below the three-pane minimum', () => {
    expect(
      resolveWorkflowStepIoPresentation({
        compact: true,
        overlayWidthPx: 2000,
      }),
    ).toBe('tabs');
    expect(
      resolveWorkflowStepIoPresentation({
        compact: false,
        overlayWidthPx: WORKFLOW_STEP_IO_COLUMNS_MIN_PX - 1,
      }),
    ).toBe('tabs');
    expect(
      resolveWorkflowStepIoPresentation({
        compact: false,
        overlayWidthPx: WORKFLOW_STEP_IO_COLUMNS_MIN_PX,
      }),
    ).toBe('columns');
  });
});

describe('fitWorkflowStepIoPane', () => {
  const unsized = { height: null, left: null, right: null };
  const fit = (size: Partial<Record<'height' | 'left' | 'right', number>>, widthPx: number, heightPx: number) =>
    fitWorkflowStepIoPane({ size: { ...unsized, ...size }, room: { widthPx, heightPx }, gutterPx: 16 });

  it('takes the lower half at full width until the person sizes it', () => {
    expect(fit({}, 1440, 800)).toMatchObject({ height: 400, left: 16, right: 16 });
    expect(fit({ height: 520, left: 200 }, 1440, 800)).toMatchObject({ height: 520, left: 200, right: 16 });
  });

  it('leaves part of the page visible in every window, before its own minimum height', () => {
    // A size remembered on a tall display, opened in a low window.
    expect(fit({ height: 900 }, 1440, 500).height).toBe(500 - WORKFLOW_STEP_IO_PAGE_VISIBLE_PX);
    // Half would be too low to work in.
    expect(fit({}, 1440, 460).height).toBe(WORKFLOW_STEP_IO_HEIGHT_MIN_PX);
    expect(fit({}, 1440, 360).height).toBe(360 - WORKFLOW_STEP_IO_PAGE_VISIBLE_PX);
  });

  it('gives a narrow room back what the side edges took, and the remembered size returns with the room', () => {
    const size = { left: 500, right: 300 };
    const narrow = fit(size, 900, 800);
    expect(900 - narrow.left - narrow.right).toBeGreaterThanOrEqual(WORKFLOW_STEP_IO_CENTER_MIN_PX);
    expect(fit(size, 1900, 800)).toMatchObject(size);
  });
});
