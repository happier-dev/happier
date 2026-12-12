import { expect, it, vi } from 'vitest';

const animatedTelemetry = vi.hoisted(() => ({ valueConstructs: 0 }));

vi.mock('react-native', async () => {
  const actual = await vi.importActual<typeof import('react-native')>('react-native');
  return {
    ...actual,
    Animated: {
      ...actual.Animated,
      Value: class MockAnimatedValue {
        constructor(_value: number) {
          animatedTelemetry.valueConstructs += 1;
        }
        setValue(_value: number) {}
        stopAnimation() {}
      },
    },
  };
});

const [{ StackedSeriesChart }, { mountThroughReactNativeWeb }, { SURFACE_CONTEXT_THEME_FIXTURE: theme }] = await Promise.all([
  import('./StackedSeriesChart.js'),
  import('../../rnwMount.testSupport.js'),
  import('../../../../plugin-sdk/src/ui/surfaceContext.fixture.js'),
]);

it('mounts static bars with zero Animated.Value allocations', () => {
  animatedTelemetry.valueConstructs = 0;
  const mount = mountThroughReactNativeWeb(<StackedSeriesChart theme={theme} label="Orders" testID="static-bars"
    width={200} viewportHeight={100} variant="bar" size="full" reducedMotion
    series={[{ id: 'orders', label: 'Orders', points: [{ id: 'a', x: 'A', y: 10 }, { id: 'b', x: 'B', y: 20 }] }]} />);
  try {
    expect(animatedTelemetry.valueConstructs).toBe(0);
    expect(mount.container.querySelector('[data-testid="static-bars-bar-0-0"]')).toBeTruthy();
    expect(mount.container.querySelector('[data-testid="static-bars-bar-1-0"]')).toBeTruthy();
  } finally { mount.unmount(); }
});

it('draws every recorded gap in an area chart with a shared SVG and hatch', () => {
  const points = Array.from({ length: 90 }, (_, index) => ({ id: String(index), x: index, y: index % 3 < 2 ? index + 1 : null }));
  const gapBucketIds = points.filter(point => point.y === null).map(point => point.id);
  const mount = mountThroughReactNativeWeb(<StackedSeriesChart theme={theme} label="Orders" testID="area"
    width={720} viewportHeight={100} variant="area" size="full" reducedMotion gapBucketIds={gapBucketIds}
    series={[{ id: 'orders', label: 'Orders', points }, { id: 'returns', label: 'Returns', points }]} />);
  try {
    const gaps = [...mount.container.querySelectorAll('[data-testid^="area-gap-"]')];
    expect(gaps).toHaveLength(30);
    const plots = new Set(gaps.map(gap => gap.closest('svg') ?? gap.querySelector('svg')));
    expect(plots.size).toBe(1);
    expect([...plots][0]?.querySelectorAll('pattern')).toHaveLength(1);
  } finally { mount.unmount(); }
});
