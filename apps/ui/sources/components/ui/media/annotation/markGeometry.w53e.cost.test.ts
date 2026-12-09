import type { ImageMarkV1 } from '@happier-dev/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hitTestMarks } from './markGeometry';

describe('Annotator markGeometry hitTestMarks cost contracts (W53-E)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects distant freehand/highlighter strokes in O(1) via cached AABB without solving cubics per segment', () => {
    const strokes: ImageMarkV1[] = Array.from({ length: 20 }, (_, s) => ({
      id: `stroke-${s}`,
      kind: s % 2 === 0 ? 'freehand' : 'highlighter',
      color: 'red',
      size: 'm',
      points: Array.from({ length: 400 }, (_, i) => ({
        x: 50 + (s % 4) * 200 + (i % 100),
        y: 50 + Math.floor(s / 4) * 150 + Math.sin(i * 0.1) * 30,
      })),
    }));
    const shapes: ImageMarkV1[] = Array.from({ length: 20 }, (_, i) => ({
      id: `rect-${i}`,
      kind: 'rectangle',
      color: 'blue',
      size: 's',
      rect: { x: 1000 + i * 20, y: 1000, width: 15, height: 15 },
    }));
    const marks: readonly ImageMarkV1[] = [...strokes, ...shapes];

    // Warm AABB cache once on first pointer move.
    expect(hitTestMarks(marks, { x: 5, y: 5 })).toBeNull();

    const cbrtSpy = vi.spyOn(Math, 'cbrt');
    const hypotSpy = vi.spyOn(Math, 'hypot');

    // A miss outside all bounding boxes must run 0 cubic solves and 0 segment hypot calls
    // (previously ran ~8,000 quadratic-distance cubic solves!).
    for (let i = 0; i < 20; i += 1) {
      expect(hitTestMarks(marks, { x: 5 + i, y: 5 })).toBeNull();
    }
    expect(cbrtSpy).toHaveBeenCalledTimes(0);
    expect(hypotSpy).toHaveBeenCalledTimes(0);

    // Exact hit parity on a point on stroke-0 and a miss inside its bounding box but away from the curve.
    const onCurve = strokes[0]!.kind === 'freehand' ? strokes[0]!.points[10]! : { x: 0, y: 0 };
    expect(hitTestMarks(marks, onCurve)?.id).toBe('stroke-0');
    // Inside a curved stroke AABB but not on the curve still misses accurately.
    const curve: ImageMarkV1 = {
      id: 'curve',
      kind: 'freehand',
      color: 'red',
      size: 's',
      points: [{ x: 0, y: 100 }, { x: 100, y: 0 }, { x: 200, y: 100 }],
    };
    expect(hitTestMarks([curve], { x: 100, y: 25 })).toBe(curve);
    expect(hitTestMarks([curve], { x: 100, y: 0 })).toBeNull();
  });
});
