import { expect, it } from 'vitest';

import { placeLimitMark, readCurveBeyondLimit, readCurveMarks, readCurveRange } from './checkCurve';

const DAY = 86_400_000;

it('fills only the stretch beyond the limit, from where the line crosses it to where it comes back', () => {
    const points = [{ x: 0, y: 0 }, { x: 10, y: 20 }, { x: 20, y: 0 }, { x: 30, y: 20 }];
    expect(readCurveBeyondLimit(points, 10, 'below')).toEqual(['M5.0 10.0L10.0 20.0L15.0 10.0Z', 'M25.0 10.0L30.0 20.0L30.0 10.0Z']);
    expect(readCurveBeyondLimit(points, 30, 'below')).toEqual([]);
    expect(readCurveBeyondLimit(points, 10, 'above')).toEqual(['M0.0 10.0L0.0 0.0L5.0 10.0Z', 'M15.0 10.0L20.0 0.0L25.0 10.0Z']);
});

it('writes dates far enough apart, also right after the first one', () => {
    const from = (day: number, days: number) => Array.from({ length: days }, (_, index) => Date.UTC(2026, 2, day) + index * DAY);
    // 23 March, 1 and 8 April.
    expect(readCurveMarks(from(23, 21), true, 4)).toEqual([0, 9, 16]);
    // The 1st follows a day after the first number, so its date gives way.
    expect(readCurveMarks(from(31, 21), true, 4)).toEqual([0, 8, 15]);
});

it('names the limit where the curve leaves room', () => {
    const plot = { width: 400, top: 0, bottom: 200 };
    const word = { width: 60, height: 18 };
    expect(placeLimitMark([{ x: 0, y: 40 }, { x: 300, y: 40 }], plot, 100, word, 'below')).toEqual({ x: 0, y: 104, right: false });
    // The line begins just under the limit on the left, and ends above it.
    expect(placeLimitMark([{ x: 0, y: 112 }, { x: 80, y: 112 }, { x: 120, y: 40 }, { x: 300, y: 40 }], plot, 100, word, 'below')).toMatchObject({ y: 78 });
    const crowded = placeLimitMark([{ x: 0, y: 90 }, { x: 20, y: 112 }, { x: 80, y: 90 }, { x: 160, y: 20 }, { x: 300, y: 20 }, { x: 330, y: 110 }], plot, 100, word, 'below');
    expect(crowded.x).toBeGreaterThan(80);
});

it('leaves room around the numbers, but none below zero for a count', () => {
    expect(readCurveRange([57, 63], 50)).toEqual({ min: 40.9, max: 72.1 });
    expect(readCurveRange([2, 20], 5).min).toBe(0);
    expect(readCurveRange([5, 5], undefined)).toEqual({ min: 0, max: 10 });
});
