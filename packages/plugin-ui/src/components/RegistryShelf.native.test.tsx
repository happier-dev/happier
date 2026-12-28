import { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { StyleSheet } from 'react-native';

// Only the React Native SDK is substituted. Package components and state run unchanged.
vi.mock('react-native', () => ({
  Platform: { OS: 'ios', select: <T,>(values: { ios?: T; native?: T; default?: T }) => values.ios ?? values.native ?? values.default },
  Dimensions: { get: () => ({ width: 390, height: 800, scale: 3, fontScale: 1.2 }) },
  useWindowDimensions: () => ({ width: 390, height: 800, scale: 3, fontScale: 1.2 }),
  StyleSheet: {
    hairlineWidth: 0.5,
    absoluteFill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
    create: <T,>(styles: T) => styles,
    flatten: (style: unknown) => Object.assign({}, ...[style].flat(Infinity).filter(Boolean)),
  },
  Easing: { bezier: () => (value: number) => value },
  PanResponder: { create: (handlers: Record<string, unknown>) => ({ panHandlers: handlers }) },
  I18nManager: { isRTL: false },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View',
}));

import { RegistryShelf } from './RegistryShelf.js';
import { PluginUiProvider } from './PluginUiProvider.js';
import { createHostApiStub, createSurfaceContext } from '../surfaceFixture.testSupport.js';

it('keeps sideways paging for an enlarged-text Discover shelf on a phone', () => {
  const context = createSurfaceContext({ platform: 'ios', reducedMotion: true, textScale: 1.2 });
  const items = ['uptime', 'review', 'deploy'];
  const opened = vi.fn();
  let renderer!: ReactTestRenderer;
  try {
    act(() => {
      renderer = create(
        <PluginUiProvider context={context} hostApi={createHostApiStub(context)}>
          <RegistryShelf testID="jobs" columnTitle="Job" title="Browse by job" items={items} loading={false}
            projection={{ keyOf: item => item, title: item => item, description: () => null, testID: item => item }}
            where={() => null} action={() => null} onOpen={opened} />
        </PluginUiProvider>,
      );
    });
    const shelf = renderer.root.find(node => node.type === 'View' && typeof node.props.onLayout === 'function'
      && StyleSheet.flatten(node.props.style).marginHorizontal < 0);
    const layout = { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 600 } } };
    act(() => shelf.props.onLayout(layout));
    const stage = renderer.root.find(node => node.type === 'View' && node.props.testID === 'jobs:stage');
    act(() => stage.props.onLayout(layout));
    const strip = renderer.root.find(node => node.type === 'ScrollView' && node.props.horizontal === true && node.props.pagingEnabled === true);
    for (const item of items) {
      expect(strip.findAll(node => node.type === 'View' && node.props.testID === `jobs.${item}:card`)).toHaveLength(1);
    }
    const last = strip.find(node => node.type === 'Pressable' && node.props.testID === 'jobs.deploy');
    act(() => last.props.onPress());
    expect(opened).toHaveBeenCalledWith('deploy');
  } finally { act(() => renderer?.unmount()); }
});
