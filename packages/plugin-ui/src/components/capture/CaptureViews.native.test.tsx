import { act } from 'react';
import { StyleSheet } from 'react-native';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import type { DatabaseCaptureSummaryV1 } from '@happier-dev/plugin-sdk/database';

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

import { createHostApiStub, createSurfaceContext } from '../../surfaceFixture.testSupport.js';
import { PluginUiProvider } from '../PluginUiProvider.js';
import { CaptureLogs } from './CaptureViews.js';
import { CapturedLogLines } from './CapturedLogLines.js';

it.each(['environment', 'request'] as const)('leaves the expanded %s log readable outside its native button', async (surface) => {
  const item = {
    id: 'log', kind: 'log', source: 'otlp', worktree: 'workspace', at: 0,
    bodyPrefix: 'Request paused', bodyPrefixTruncated: true,
  } satisfies DatabaseCaptureSummaryV1;
  const message = 'Request paused while draining';
  const readBody = async () => ({ text: message, secretMaskingIncomplete: false });
  const context = createSurfaceContext({ platform: 'ios', reducedMotion: true, screenReaderEnabled: true, textScale: 1.2 });
  const prefix = surface === 'environment' ? 'telemetry.capture' : 'request';
  let renderer!: ReactTestRenderer;
  try {
    act(() => {
      renderer = create(
        <PluginUiProvider context={context} hostApi={createHostApiStub(context)}>
          {surface === 'environment'
            ? <CaptureLogs items={[item]} loading={false} locale="en-GB" readBody={readBody} />
            : <CapturedLogLines logs={[item]} locale="en-GB" readBody={readBody} testIDPrefix={prefix} />}
        </PluginUiProvider>,
      );
    });
    const button = renderer.root.find(node => node.type === 'Pressable' && node.props.testID === `${prefix}.log.log.open`);
    await act(async () => button.props.onPress());
    expect(button.props.accessibilityState.expanded).toBe(true);
    expect(StyleSheet.flatten(button.props.style)).toMatchObject(StyleSheet.absoluteFill);
    expect(button.props.accessibilityLabel).toContain('Request paused…');
    expect(button.findAll(node => node.type === 'Text' && node.children.includes(message))).toHaveLength(0);
    expect(renderer.root.findAll(node => node.type === 'Text' && node.children.includes(message))).toHaveLength(1);
  } finally { act(() => renderer?.unmount()); }
});
