import { describe, expect, it } from 'vitest';

import {
  designArrangeDeltas,
  type DesignBox,
} from './designGestureGeometry.js';

const chips: DesignBox[] = [
  { x: 20, y: 100, width: 160, height: 32 },
  { x: 140, y: 190, width: 150, height: 32 },
  { x: 60, y: 300, width: 190, height: 32 },
];
const moved = (
  boxes: readonly DesignBox[],
  arrange: Parameters<typeof designArrangeDeltas>[1],
) =>
  designArrangeDeltas(boxes, arrange).map((delta, index) => ({
    ...boxes[index]!,
    x: boxes[index]!.x + delta.dx,
    y: boxes[index]!.y + delta.dy,
  }));

describe('designArrangeDeltas', () => {
  it('aligns each edge and centre to the selection bounds', () => {
    expect(moved(chips, 'left').map((box) => box.x)).toEqual([20, 20, 20]);
    expect(moved(chips, 'right').map((box) => box.x + box.width)).toEqual([
      290, 290, 290,
    ]);
    expect(moved(chips, 'center').map((box) => box.x + box.width / 2)).toEqual([
      155, 155, 155,
    ]);
    expect(moved(chips, 'top').map((box) => box.y)).toEqual([100, 100, 100]);
    expect(moved(chips, 'bottom').map((box) => box.y + box.height)).toEqual([
      332, 332, 332,
    ]);
    expect(moved(chips, 'middle').map((box) => box.y + box.height / 2)).toEqual(
      [216, 216, 216],
    );
    // Aligning on one axis never moves the other.
    expect(
      designArrangeDeltas(chips, 'left').every((delta) => delta.dy === 0),
    ).toBe(true);
    expect(
      designArrangeDeltas(chips, 'top').every((delta) => delta.dx === 0),
    ).toBe(true);
  });

  it('distributes equal gaps while the first and last stay in place', () => {
    const vertical = moved(chips, 'vertical');
    expect(vertical[0]!.y).toBe(100);
    expect(vertical[2]!.y).toBe(300);
    expect(vertical[1]!.y - (vertical[0]!.y + 32)).toBeCloseTo(
      vertical[2]!.y - (vertical[1]!.y + 32),
    );
    // Distribute orders by position, not by selection order.
    const horizontal = moved([chips[1]!, chips[0]!, chips[2]!], 'horizontal');
    expect(horizontal[1]!.x).toBe(20);
    expect(horizontal[0]!.x).toBe(140);
    const gaps = [
      horizontal[2]!.x - (horizontal[1]!.x + 160),
      horizontal[0]!.x - (horizontal[2]!.x + 190),
    ];
    expect(gaps[0]).toBeCloseTo(gaps[1]!);
  });

  it('leaves a selection that is already arranged unmoved, and fewer than three layers undistributed', () => {
    expect(
      designArrangeDeltas(moved(chips, 'left'), 'left').every(
        (delta) => delta.dx === 0 && delta.dy === 0,
      ),
    ).toBe(true);
    expect(
      designArrangeDeltas(chips.slice(0, 2), 'horizontal').every(
        (delta) => delta.dx === 0 && delta.dy === 0,
      ),
    ).toBe(true);
  });
});
