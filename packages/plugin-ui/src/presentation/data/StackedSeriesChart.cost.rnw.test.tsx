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
