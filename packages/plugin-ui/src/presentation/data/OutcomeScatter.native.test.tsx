import { act } from 'react';
import { Pressable, Text } from 'react-native';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

// Native primitives are the boundary; scatter layout and its accessible traversal remain real.
vi.mock('react-native', () => ({
  Platform: { OS: 'ios', select: <T,>(options: Readonly<{ ios?: T; native?: T; default?: T }>) => options.ios ?? options.native ?? options.default },
  I18nManager: { isRTL: false }, Pressable: 'Pressable', Text: 'Text', View: 'View',
  StyleSheet: { hairlineWidth: 1, create: <T extends Record<string, unknown>>(styles: T) => styles, flatten: (style: unknown) => style },
}));
vi.mock('react-native-svg', () => ({ Circle: 'Circle', ClipPath: 'ClipPath', Defs: 'Defs', Line: 'Line', Path: 'Path', Svg: 'Svg' }));

import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { HappierUiPlatformProvider } from '../../environment/context.js';
import { ChartPlotHitTarget } from './ChartDatum.js';
import { OutcomeScatter } from './OutcomeScatter.js';

let renderer: ReactTestRenderer | undefined;
afterEach(() => { act(() => renderer?.unmount()); renderer = undefined; });

it('keeps one native adjustable scatter control and advances it through the original point descriptions', () => {
  act(() => { renderer = create(<HappierUiPlatformProvider platform={{ platform: 'ios', colorScheme: 'light' }}>
    <OutcomeScatter theme={theme} testID="native-scatter" label="Samples" xLabel="Cost" yLabel="Merged"
      geometry={{ width: 320, height: 200 }} points={[{ id: 'first', label: 'First', x: 0, y: 0 }, { id: 'second', label: 'Second', x: 1, y: 1 }]} />
  </HappierUiPlatformProvider>); });
  const control = () => renderer!.root.findAllByType(Pressable).find(node => node.props.testID === 'native-scatter-select')!;
  const plot = renderer!.root.findByType(ChartPlotHitTarget);
  expect(control()).toBeDefined();
  expect(control().props.accessibilityLabel).toBe('First, Cost: 0, Merged: 0');
  expect(control().props.accessibilityActions).toEqual([{ name: 'increment' }, { name: 'decrement' }]);
  // At the bottom-left axis, the point's target remains 44 px wide inside the clipped plot.
  expect(plot.props.hitAt(43, plot.props.height - 1)?.key).toBe('first');
  expect(plot.props.hitAt(43, plot.props.height - 1)?.datum.placement).toBe('bottom');
  act(() => control().props.onAccessibilityAction({ nativeEvent: { actionName: 'increment' } }));
  expect(control().props.accessibilityLabel).toBe('Second, Cost: 1, Merged: 1');
  act(() => control().props.onAccessibilityAction({ nativeEvent: { actionName: 'decrement' } }));
  expect(control().props.accessibilityLabel).toBe('First, Cost: 0, Merged: 0');
});

it.each([false, true])('leaves two overlapping axis targets to Exact values (reversed: %s)', (reversed) => {
  const edge = [{ id: 'axis', label: 'On axis', x: 0, y: 0 }, { id: 'near', label: 'Near axis', x: 0, y: 0.4 }];
  const points = [...(reversed ? [...edge].reverse() : edge), { id: 'clear', label: 'Clear', x: 1, y: 1 }];
  act(() => { renderer = create(<HappierUiPlatformProvider platform={{ platform: 'ios', colorScheme: 'light' }}>
    <OutcomeScatter theme={theme} testID="native-edge" label="Samples" xLabel="Cost" yLabel="Merged" valuesLabel="Exact values"
      xDomain={[0, 1]} yDomain={[0, 1]} geometry={{ width: 320, height: 200 }} points={points} />
  </HappierUiPlatformProvider>); });
  const plot = renderer!.root.findByType(ChartPlotHitTarget);
  expect(plot.props.hitAt(plot.props.width - 1, 1)?.key).toBe('clear');
  expect(plot.props.hitAt(2, plot.props.height - 36)).toBeUndefined();
  const values = renderer!.root.findAllByType(Pressable).find(node => node.props.testID === 'native-edge-values-toggle')!;
  act(() => values.props.onPress());
  const text = renderer!.root.findAllByType(Text).map(node => node.props.children);
  expect(text).toEqual(expect.arrayContaining(['On axis', 'Near axis']));
});

it('names the supplied x readings under the axis in place of the domain\u2019s two ends', () => {
  const scatter = (xTicks?: { value: number; label: string }[]) => <HappierUiPlatformProvider platform={{ platform: 'ios', colorScheme: 'light' }}>
    <OutcomeScatter theme={theme} testID="axis" label="Samples" xLabel="Cost" yLabel="Lines" xDomain={[0, 40]} yDomain={[0, 100]}
      formatX={value => `USD ${value}`} xTicks={xTicks} geometry={{ width: 320, height: 200 }}
      points={[{ id: 'first', label: 'First', x: 1, y: 10 }, { id: 'second', label: 'Second', x: 38, y: 90 }]} />
  </HappierUiPlatformProvider>;
  act(() => { renderer = create(scatter()); });
  const text = () => renderer!.root.findAllByType(Text).map(node => node.props.children);
  expect(text()).toEqual(expect.arrayContaining(['USD 0', 'USD 40']));
  act(() => renderer!.update(scatter([0, 10, 20, 30, 40].map(value => ({ value, label: `$${value}` })))));
  expect(text()).toEqual(expect.arrayContaining(['$0', '$10', '$20', '$30', '$40']));
  expect(text()).not.toContain('USD 40');
});

it('draws the supplied y readings and one line at the supplied rate, named in the legend', () => {
  const scatter = (rate?: { yPerX: number; label: string }) => <HappierUiPlatformProvider platform={{ platform: 'ios', colorScheme: 'light' }}>
    <OutcomeScatter theme={theme} testID="rate" label="Samples" xLabel="Cost" yLabel="Lines" xDomain={[0, 10]} yDomain={[0, 100]}
      yTicks={[{ value: 0, label: '0' }, { value: 100, label: '100' }]} rate={rate} geometry={{ width: 320, height: 200 }}
      points={[{ id: 'first', label: 'First', x: 1, y: 10 }, { id: 'second', label: 'Second', x: 10, y: 90 }]} />
  </HappierUiPlatformProvider>;
  act(() => { renderer = create(scatter({ yPerX: 20, label: 'Your median' })); });
  const text = () => renderer!.root.findAllByType(Text).map(node => node.props.children);
  const line = () => renderer!.root.findAll(node => String(node.type) === 'Line' && node.props.testID === 'rate-rate')[0]?.props;
  expect(text()).toEqual(expect.arrayContaining(['0', '100', 'Your median']));
  // 100 lines are reached at 5 of 10: the line leaves through the top, half way along.
  const plot = renderer!.root.findByType(ChartPlotHitTarget).props;
  expect(line()!.y1).toBeGreaterThan(line()!.y2);
  expect((line()!.x2 - line()!.x1) / plot.width).toBeCloseTo(0.5, 1);
  act(() => renderer!.update(scatter({ yPerX: 0, label: 'Your median' })));
  expect(line()).toBeUndefined();
  expect(text()).not.toContain('Your median');
});

it('leaves dense native readings to Exact values without an arbitrary plot target', () => {
  act(() => { renderer = create(<HappierUiPlatformProvider platform={{ platform: 'ios', colorScheme: 'light' }}>
    <OutcomeScatter theme={theme} testID="native-dense" label="Samples" xLabel="Cost" yLabel="Merged"
      xDomain={[0, 1]} yDomain={[0, 1]} geometry={{ width: 320, height: 200 }}
      points={[{ id: 'first', label: 'First', x: 0, y: 0 }, { id: 'second', label: 'Second', x: 0, y: 0 }]} />
  </HappierUiPlatformProvider>); });
  expect(renderer!.root.findAllByType(ChartPlotHitTarget)).toHaveLength(0);
  const values = renderer!.root.findAllByType(Pressable).find(node => node.props.testID === 'native-dense-values-toggle')!;
  expect(values).toBeDefined();
  act(() => values.props.onPress());
  expect(renderer!.root.findAllByType(Text).some(node => node.props.children === 'First')).toBe(true);
});
