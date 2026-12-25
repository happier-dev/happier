import { renderToStaticMarkup } from 'react-dom/server';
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

it('renders a dense run at one X coordinate as a dot', () => {
  const points = Array.from({ length: 150_000 }, (_, i) => ({ id: `dense-${i}`, x: 1, y: 10 }));
  const mount = mountThroughReactNativeWeb(<StackedSeriesChart theme={theme} label="Orders" testID="dense"
    width={320} viewportHeight={100} variant="line" size="inline" reducedMotion
    series={[
      { id: 'extent', label: 'Bounds', points: [{ id: 'first', x: 0, y: 0 }, { id: 'last', x: 2, y: 20 }] },
      { id: 'orders', label: 'Orders', points },
    ]} />);
  try {
    expect(mount.container.querySelector('[data-testid="dense-lone-1-0"]')).toBeTruthy();
    expect(mount.container.querySelector('[data-testid="dense-lone-1-1"]')).toBeNull();
  } finally { mount.unmount(); }
});

it('renders separate stacked runs across a large number of gaps', () => {
  const points = Array.from({ length: 300_001 }, (_, i) => ({ id: String(i), x: i, y: i % 2 === 0 ? 1 : null }));
  // Rendered to text, as jsdom doubles the time. React still makes 150,001 dots, which takes longer than the default limit.
  const html = renderToStaticMarkup(<StackedSeriesChart theme={theme} label="Orders" testID="stack"
    width={320} viewportHeight={100} variant="area" size="inline" reducedMotion gapBucketIds={[]}
    series={[{ id: 'orders', label: 'Orders', points }, { id: 'returns', label: 'Returns', points: [] }]} />);
  expect(html).toContain('data-testid="stack-lone-0-0"');
  expect(html).toContain('data-testid="stack-lone-0-150000"');
  expect(html).not.toContain('data-testid="stack-lone-1-0"');
}, 60_000);
