import { describe, expect, it } from 'vitest';

import {
  fitWorkflowStepIoPaneWidths,
  resolveWorkflowStepIoPresentation,
  WORKFLOW_STEP_IO_CENTER_MIN_PX,
  WORKFLOW_STEP_IO_COLUMNS_MIN_PX,
  WORKFLOW_STEP_IO_DEFAULT_PANE_WIDTHS,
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
