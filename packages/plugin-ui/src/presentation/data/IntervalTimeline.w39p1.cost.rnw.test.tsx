import { afterEach, describe, expect, it, vi } from 'vitest';

import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { IntervalTimeline, type IntervalTimelineInterval } from './IntervalTimeline.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('IntervalTimeline packIntervalLanes cost contract (W39-P1)', () => {
  it('avoids O(N^2) per-track array cloning and variadic Math.min/Math.max spreads on large tracks', () => {
    const N = 400;
    const intervals: IntervalTimelineInterval[] = [];
    for (let i = 0; i < N; i += 1) {
      intervals.push({
        id: `seg-${i}`,
        label: `Segment ${i}`,
        lane: 'machine-alpha',
        laneTitle: 'Machine Alpha',
        laneDetail: 'alpha.local',
        track: 'run-main',
        start: i * 10,
        end: i * 10 + 5,
        pattern: i === 0 ? 'hatched' : 'solid',
      });
    }
    // Add an overlapping run on the same lane so packing creates 2 tracks.
    intervals.push({
      id: 'overlap-run',
      label: 'Overlap Run',
      lane: 'machine-alpha',
      track: 'run-overlap',
      start: 50,
      end: 150,
    });

    const origMin = Math.min;
    const origMax = Math.max;
    let maxMinArgCount = 0;
    let maxMaxArgCount = 0;
    vi.spyOn(Math, 'min').mockImplementation((...args: number[]) => {
      if (args.length > maxMinArgCount) maxMinArgCount = args.length;
      return origMin(...args);
    });
    vi.spyOn(Math, 'max').mockImplementation((...args: number[]) => {
      if (args.length > maxMaxArgCount) maxMaxArgCount = args.length;
      return origMax(...args);
    });

    const origMapSet = Map.prototype.set;
    let mapSetCalls = 0;
    vi.spyOn(Map.prototype, 'set').mockImplementation(function (this: Map<unknown, unknown>, k: unknown, v: unknown) {
      if (k === 'machine-alpha' || k === 'run-main' || k === 'run-overlap') mapSetCalls += 1;
      return origMapSet.call(this, k, v);
    });

    const mount = mountThroughReactNativeWeb(
      <IntervalTimeline
        theme={theme}
        label="Runs"
        layout="lanes"
        size="full"
        testID="tl"
        geometry={{ width: 800, height: 400 }}
        domain={{ start: 0, end: N * 10 + 10 }}
        intervals={intervals}
      />,
    );

    try {
      // Exact rendering parity: 1 lane, 2 packed tracks (run-main + run-overlap).
      expect(mount.container.querySelector('[data-testid="tl-lane-0"]')).not.toBeNull();
      expect(mount.container.querySelector('[data-testid="tl-lane-0-track-0"]')).not.toBeNull();
      expect(mount.container.querySelector('[data-testid="tl-lane-0-track-1"]')).not.toBeNull();
      expect(mount.container.querySelector('[data-testid="tl-lane-0-track-2"]')).toBeNull();

      // Hatched interval seg-0 must be sorted after solid intervals inside track-0.
      const track0 = mount.container.querySelector('[data-testid="tl-lane-0-track-0"]')!;
      const renderedBars = Array.from(track0.querySelectorAll('[data-testid^="tl-interval-"]'));
      expect(renderedBars).toHaveLength(N);
      expect(renderedBars[renderedBars.length - 1]!.getAttribute('data-testid')).toBe('tl-interval-seg-0');
    } finally {
      mount.unmount();
    }

    // No variadic Math.min(...marks) / Math.max(...marks) spreads (would be 400+ args on HEAD).
    expect(maxMinArgCount).toBeLessThanOrEqual(2);
    expect(maxMaxArgCount).toBeLessThanOrEqual(2);

    // No repeated lanes.set / lane.set per interval (would be > 800 Map.set calls on HEAD for 1 lane + 2 tracks).
    expect(mapSetCalls).toBe(3);
  });
});
