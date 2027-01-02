// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { chromium } from 'playwright';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';
import {
  installWebLayoutBridge,
  measureWebLayout,
  resolveChromiumExecutable,
} from '@/dev/testkit/render/measureWebLayout';
import { CustomModal } from '../CustomModal';
import { FLOW_CARD_DIMENSIONS } from './commandSurfaceCard';

// The window is the platform boundary: each case sets the size its layout is judged at.
const windowSize = vi.hoisted(() => ({ width: 1440, height: 900 }));
vi.mock('react-native', async () => {
  const native =
    await vi.importActual<typeof import('react-native-web')>(
      'react-native-web',
    );
  const dimensions = () => ({ ...windowSize, scale: 1, fontScale: 1 });
  return {
    ...native,
    Dimensions: {
      get: dimensions,
      addEventListener: native.Dimensions.addEventListener.bind(
        native.Dimensions,
      ),
    },
    useWindowDimensions: dimensions,
  };
});
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);
// Device safe areas are a platform boundary; jsdom does not resolve CSS var() padding probes.
vi.mock('react-native-safe-area-context', async () => ({
  ...(await vi.importActual<Record<string, unknown>>(
    'react-native-safe-area-context',
  )),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
installWebLayoutBridge();

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

// A list row's highlight runs 16 past the form's edge on each side.
function LongForm() {
  return (
    <View style={{ paddingHorizontal: 24 }}>
      <View testID="field" style={{ height: 40 }} />
      <View testID="row" style={{ height: 44, marginHorizontal: -16 }} />
      <View style={{ height: 1200 }} />
    </View>
  );
}

it('keeps a flow\'s fields on its footer\'s edges beside a scrollbar that takes room, with no room to scroll sideways', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    host.remove();
  });
  await act(async () =>
    root.render(
      <CustomModal
        visible
        onClose={() => {}}
        topPlacementDepth={1}
        config={{
          id: 'flow',
          type: 'custom',
          component: LongForm,
          webPlacement: 'top',
          chrome: {
            kind: 'card',
            header: 'question',
            title: 'Run QA',
            testID: 'sheet',
            scrollHost: 'bounded',
            bodyScroll: 'auto',
            dimensions: FLOW_CARD_DIMENSIONS,
            footer: <View testID="action" style={{ height: 32 }} />,
          },
        }}
      />,
    ),
  );
  // Playwright hides scrollbars; a desktop browser shows them, and they take room.
  const executablePath = resolveChromiumExecutable();
  const browser = await chromium.launch({
    ...(executablePath === undefined ? {} : { executablePath }),
    ignoreDefaultArgs: ['--hide-scrollbars'],
  });
  cleanups.push(() => browser.close());
  const layout = await measureWebLayout(document.body, {
    browser,
    viewport: windowSize,
    settle: (replay) => act(replay),
  });
  const action = layout.rect('action');
  const field = layout.rect('field');
  expect({ left: field.left, right: field.right }).toEqual({ left: action.left, right: action.right });
  // The bar is really there, and the row's highlight ends under it.
  const scroll = layout.rect('modal-card-body-scroll');
  expect(scroll.clientWidth).toBeLessThan(scroll.width);
  expect(layout.rect('row').right).toBeGreaterThan(scroll.left + (scroll.clientWidth ?? scroll.width));
  // Sideways room would let whatever brings a row into view move the whole body off the footer's edges.
  expect(scroll.scrollWidth).toBe(scroll.clientWidth);
});
